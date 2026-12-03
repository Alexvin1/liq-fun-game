import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createGame } from '../src/engine/game.ts';
import { CONFIG as LIVE, PRACTICE as LIVE_PRACTICE } from '../src/engine/config.ts';

// These tests are about the mark, the barrier, the bell and the referee, not
// about when an order fills, so they pin the fill to the press. The delayed
// fill has tests of its own in fill.test.ts.
const CONFIG = { ...LIVE, FILL_DELAY_MS: 0 };
const PRACTICE = { ...LIVE_PRACTICE, FILL_DELAY_MS: 0 };
import { barrierFor, createVolState, volPushTick, volSigma, leverageForRound, prettyLeverage, warmupSecondsFor } from '../src/engine/vol.ts';
import { bestAchievable } from '../src/engine/counterfactual.ts';
import { createSanitizer } from '../src/feed/sanitize.ts';
import { feed, feedUntil, near, roundEndT, warmedGame, T0, PX0 } from './helpers.ts';

const CONFIG_NO_LADDER = { ...CONFIG, LEVERAGE_BY_ROUND: undefined };

// --- volatility and barrier ---------------------------------------------------

test('a constant price gives σ=0 and the barrier sits at the lower clamp', () => {
  const v = createVolState();
  for (let i = 0; i < 3000; i++) volPushTick(v, T0 + i * 100, PX0);
  assert.equal(volSigma(v), 0);
  assert.equal(barrierFor(0), CONFIG.B_MIN);
});

test('σ recovers the amplitude of one-second returns it was given', () => {
  const v = createVolState();
  const sigma = 0.0004;
  let px = PX0;
  let seed = 42;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  // Box–Muller on a deterministic LCG.
  for (let s = 0; s < 4000; s++) {
    const u = Math.max(1e-12, rnd());
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
    px *= Math.exp(sigma * z);
    volPushTick(v, T0 + s * 1000, px);
  }
  const est = volSigma(v);
  assert.ok(est > sigma * 0.7 && est < sigma * 1.4, `σ=${est} vs ${sigma}`);
});

test('the barrier is clamped at both ends', () => {
  assert.equal(barrierFor(1), CONFIG.B_MAX);
  assert.equal(barrierFor(0), CONFIG.B_MIN);
});

test('leverage rounds down to a tidy number', () => {
  assert.equal(prettyLeverage(1 / 2100), 2000);
  assert.equal(prettyLeverage(1 / 900), 800);
  // A narrow barrier must not hit the ceiling of the display scale.
  assert.equal(prettyLeverage(0.00005), 20000);
  assert.ok(prettyLeverage(CONFIG.B_MAX) >= 100);
});

test('a gap longer than the threshold is not zero-filled and does not deflate σ', () => {
  const v = createVolState();
  for (let s = 0; s < 200; s++) volPushTick(v, T0 + s * 1000, PX0 * (1 + 0.0005 * (s % 2)));
  const before = volSigma(v);
  const secs = v.seconds;
  volPushTick(v, T0 + 200_000 + 600_000, PX0); // a ten-minute hole
  assert.equal(v.seconds, secs, 'the hole added no phantom seconds');
  assert.equal(volSigma(v), before);
});

// --- warm-up --------------------------------------------------------------------

test('no round starts before the warm-up the barrier actually needs', () => {
  /*
   * Driven with the adaptive barrier, which is the only mode that needs a
   * warm-up at all. A scheduled barrier is 1/L and never reads σ, so its wait
   * is now zero — asserting a gate against that config would assert nothing.
   */
  const cfg = { ...CONFIG, LEVERAGE_BY_ROUND: undefined };
  const need = warmupSecondsFor(cfg);
  const g = createGame({ cfg, computeCounterfactual: false });
  feed(g, T0, need - 5, () => PX0);
  assert.equal(g.state().phase, 'WARMUP');
  assert.ok(g.state().warmupLeftS > 0);
  feed(g, T0 + (need - 5) * 1000, 7, () => PX0);
  assert.equal(g.state().phase, 'ROUND');
});

test('a scheduled barrier waits for nothing at all', () => {
  // The other half, and the one a paying player meets: with no `startAt`
  // the first live tick opens round one, because there is no σ to estimate
  // and the chart is already filled from the relay's snapshot.
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  g.dispatch({ kind: 'tick', t: T0, px: PX0 });
  assert.equal(g.state().phase, 'ROUND', 'straight in');
  assert.equal(g.state().warmupLeftS, 0);
});

test('round one waits for startAt, and opens on the tick that reaches it', () => {
  /*
   * The count into round one is a wall-clock overlay; what makes it honest is
   * that the engine will not open the round before the instant the count
   * ends. `start` carries that instant in game time. The referee is handed
   * the same value through `GameOptions.startAt`, so both paths are pinned.
   */
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  g.dispatch({ kind: 'start', at: T0 + 5_000 });
  for (let t = T0; t < T0 + 5_000; t += 200) {
    g.dispatch({ kind: 'tick', t, px: PX0 });
    assert.equal(g.state().phase, 'WARMUP', `${t - T0} ms: not yet`);
  }
  g.dispatch({ kind: 'tick', t: T0 + 5_000, px: PX0 });
  assert.equal(g.state().phase, 'ROUND', 'on the tick that reaches it');

  const r = createGame({ cfg: CONFIG, computeCounterfactual: false, startAt: T0 + 5_000 });
  r.dispatch({ kind: 'tick', t: T0 + 4_999, px: PX0 });
  assert.equal(r.state().phase, 'WARMUP');
  r.dispatch({ kind: 'tick', t: T0 + 5_100, px: PX0 });
  assert.equal(r.state().phase, 'ROUND', 'the option form gates the same way');

  // A late `start` changes nothing: the round has opened.
  r.dispatch({ kind: 'start', at: T0 + 60_000 });
  assert.equal(r.state().phase, 'ROUND');
});

test('a scheduled barrier does not wait for a volatility estimate', () => {
  // The full warm-up exists to measure σ. With LEVERAGE_BY_ROUND the barrier
  // is 1/L and σ never enters it, so the wait would be a toll on the player.
  assert.equal(warmupSecondsFor({ ...CONFIG, LEVERAGE_BY_ROUND: [1000] }),
    CONFIG.WARMUP_S_SCHEDULED);
  assert.equal(warmupSecondsFor({ ...CONFIG, LEVERAGE_BY_ROUND: undefined }),
    CONFIG.WARMUP_S);
  assert.ok(CONFIG.WARMUP_S_SCHEDULED < CONFIG.WARMUP_S);
  // Practice is scheduled too now, so it waits for nothing either. The
  // 120-second wait existed only to measure sigma, and there is no sigma in a
  // barrier of 1/L. The count into round one is `startAt`, not a warm-up.
  assert.equal(warmupSecondsFor(PRACTICE), CONFIG.WARMUP_S_SCHEDULED);
});

test('a long hole with the price unchanged does not void the round', () => {
  /*
   * `bbo` fires when the top of book changes, so no message means no movement:
   * the position was marked correctly through the whole silence and nothing
   * was missed. Voiding on duration alone could not tell that from a dead
   * feed, and on a quiet market — this file has measured the top of book
   * standing still for 33 seconds — it took rounds away for nothing. Reported
   * as the notice appearing constantly.
   */
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  let now = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0);
  assert.equal(g.state().phase, 'ROUND');

  now += 8 * CONFIG.FEED_GAP_VOID_MS;
  g.dispatch({ kind: 'tick', t: now, px: PX0 });
  assert.equal(g.state().phase, 'ROUND', 'a still market is not an outage');
  assert.equal(g.state().rounds.length, 0, 'and the round is still running');
});

test('the same hole with a jump across it still voids', () => {
  // The other half of the rule, so neither can be broken without a failure:
  // a move across the silence is what nobody could have reacted to.
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  let now = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0);
  const b = g.state().b;
  assert.ok(b > 0, 'a round has a barrier to measure against');

  now += CONFIG.FEED_GAP_VOID_MS + 1_000;
  g.dispatch({ kind: 'tick', t: now, px: PX0 * (1 + b * 2) });
  assert.ok(g.state().rounds[0]?.voided, 'a jump across the hole voids it');
  assert.equal(g.state().rounds[0].voidReason, 'tick-gap');
});

test('an outage demands a re-warm proportional to the hole', () => {
  /*
   * Driven with the adaptive barrier rather than the shipped schedule.
   *
   * The claim is that a round waits for σ to be re-earned, and it can only be
   * *tested* while the re-warm is the longest thing in the way. With a
   * scheduled barrier the warm-up is five seconds against a fifteen-second
   * break, so the break would be what held the round back and the assertion
   * would pass while proving nothing.
   */
  const cfg = { ...CONFIG, LEVERAGE_BY_ROUND: undefined };
  const g = createGame({ cfg, computeCounterfactual: false });
  let now = feed(g, T0, warmupSecondsFor(cfg) + 2, () => PX0);
  assert.equal(g.state().phase, 'ROUND');

  /*
   * A 30-second hole mid-round *with the price moved across it*: the round is
   * void and a re-warm is owed.
   *
   * The jump is load-bearing since a quiet hole stopped voiding — see the test
   * below. What this one is about is the debt, which is owed on the duration
   * either way, because σ cannot be estimated from samples that do not exist.
   */
  now += 30_000;
  g.dispatch({ kind: 'tick', t: now, px: PX0 * 1.01 });
  assert.ok(g.state().rounds[0].voided);
  // The debt is the hole, capped at whatever warm-up this barrier needs — a
  // scheduled one does not owe two minutes for a σ it will never read.
  const owed = Math.min(30, warmupSecondsFor(cfg));
  assert.ok(g.state().warmupLeftS >= owed - 1, `debt ${g.state().warmupLeftS}`);

  // The break is over, but no round starts until fresh seconds accumulate.
  now = feed(g, now + 100, Math.max(1, owed - 4), () => PX0);
  assert.equal(g.state().phase, 'INTERMISSION', 'a round must not start on a stale σ');
  now = feed(g, now + 100, owed + 4, () => PX0);
  assert.equal(g.state().phase, 'ROUND', 'after the re-warm the round starts');
});

test('the re-warm debt never exceeds a full warm-up', () => {
  const v = createVolState();
  for (let s2 = 0; s2 < 300; s2++) volPushTick(v, T0 + s2 * 1000, PX0);
  volPushTick(v, T0 + 300_000 + 3_600_000, PX0); // an hour of silence
  assert.equal(v.debt, warmupSecondsFor(CONFIG));
});

test('a scheduled leverage is displayed exactly, not snapped to a round number', () => {
  const cfg = { ...CONFIG, LEVERAGE_BY_ROUND: [1000, 7000, 9000] };
  // prettyLeverage has no 7000 or 9000 on its ladder, so it reports the rung
  // below. That is right for a barrier derived from σ and wrong for one that
  // was chosen: rounds seven and nine of the shipped schedule read 6000x and
  // 8000x on screen.
  assert.equal(prettyLeverage(1 / 7000), 6000);
  assert.equal(prettyLeverage(1 / 9000), 8000);
  assert.equal(leverageForRound(1 / 7000, 1, cfg), 7000);
  assert.equal(leverageForRound(1 / 9000, 2, cfg), 9000);
  // With no schedule it still snaps, which is what a continuous barrier wants.
  assert.equal(leverageForRound(1 / 4137, 0, CONFIG_NO_LADDER), 4000);
});

// --- multiplier and liquidation -------------------------------------------------

test('M = 1 + pnl/b, both sides', () => {
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 + b) });
  near(g.state().position?.m ?? 0, 2, 'M at one barrier of profit');
  g.dispatch({ kind: 'stop' });
  near(g.state().returned, CONFIG.STAKE * 2, 'returned');
  near(g.state().balance, CONFIG.BANK_START + CONFIG.STAKE, 'profit of one stake');

  const { g: g2, t: t2 } = warmedGame();
  g2.dispatch({ kind: 'open', dir: -1 });
  g2.dispatch({ kind: 'tick', t: t2 + 100, px: PX0 * (1 - b) });
  assert.equal(g2.state().position?.m, 2);
});

test('a tick exactly on the barrier: M is zero and that is a liquidation', () => {
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  const barrierPx = PX0 * (1 - b);
  g.dispatch({ kind: 'tick', t: t + 100, px: barrierPx });
  const st = g.state();
  assert.equal(st.position, null);
  assert.ok(st.liquidatedThisRound);
  assert.equal(st.returned, 0);
  assert.equal(st.balance, CONFIG.BANK_START - CONFIG.STAKE, 'a liquidation costs the whole stake');
  assert.equal(st.atRisk, 0);
});

test('a hair short of the barrier the position is still alive', () => {
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - b * 0.999) });
  assert.ok(g.state().position);
  assert.ok(g.state().position!.m > 0 && g.state().position!.m < 0.01);
});

test('a liquidation costs an entry but not the round: the next one opens after the cooldown', () => {
  // This is the shipped tournament rule. It used to be the opposite, so the
  // flag is still exercised both ways — the test below pins the other branch.
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - b) });
  assert.ok(g.state().liquidatedThisRound);

  g.dispatch({ kind: 'open', dir: -1 });
  assert.equal(g.state().position, null, 'not during the cooldown');
  assert.match(g.state().blockReason ?? '', /cooldown/);

  const after = feed(g, t + 200, CONFIG.COOLDOWN_MS / 1000 + 0.5, () => PX0);
  g.dispatch({ kind: 'open', dir: -1 });
  assert.ok(g.state().position, 'the round is still open for entries');
  assert.equal(g.state().entriesLeft, CONFIG.MAX_ENTRIES - 2, 'and the cap still counts it');
  assert.ok(after > t);
});

test('with LOCKOUT_AFTER_LIQUIDATION the round closes instead', () => {
  const cfg = { ...CONFIG, LOCKOUT_AFTER_LIQUIDATION: true };
  const { g, t } = warmedGame(PX0, cfg);
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - b) });
  feed(g, t + 200, cfg.COOLDOWN_MS / 1000 + 0.5, () => PX0);
  g.dispatch({ kind: 'open', dir: -1 });
  assert.equal(g.state().position, null, 'a new entry must not open');
  assert.match(g.state().blockReason ?? '', /liquidated/);
});

test('a liquidation starts the cooldown, exactly as a voluntary close does', () => {
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - b) });
  assert.equal(
    g.state().cooldownLeftMs,
    CONFIG.COOLDOWN_MS,
    'the full cooldown, not zero — tournament hides this behind the lockout, ' +
      'but practice has none and the next entry must not land on the last one',
  );
  // …and it runs down on ticks like any other.
  g.dispatch({ kind: 'tick', t: t + 100 + CONFIG.COOLDOWN_MS, px: PX0 });
  assert.equal(g.state().cooldownLeftMs, 0);
});

test('a liquidation on the final second is a liquidation, not an auto-close', () => {
  const { g } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  const end = roundEndT(g);
  feedUntil(g, end, () => PX0); // walk to the last tick at a safe price…
  assert.equal(g.state().phase, 'ROUND');
  // …then drop onto the barrier with the tick that also closes the round.
  g.dispatch({ kind: 'tick', t: end, px: PX0 * (1 - b) });
  const r = g.state().rounds[0];
  assert.ok(r, 'the round must close');
  assert.equal(r.returned, 0);
  assert.equal(r.pnl, -CONFIG.STAKE);
  assert.ok(r.liquidated);
  assert.equal(r.positions[0].liquidated, true);
  assert.equal(g.state().phase, 'INTERMISSION');
});

test('the round bell closes an open position and signals it like a manual close', () => {
  const { g } = warmedGame();
  g.dispatch({ kind: 'open', dir: 1 });
  const b = g.state().b;
  const end = roundEndT(g);
  // Walk to the bell at a price a little in the player's favour, so the close
  // is a win and the figure is something other than the stake.
  const px = PX0 * (1 + b * 0.5);
  feedUntil(g, end, () => px);
  const before = g.state().signals.at(-1)?.seq ?? 0;
  g.dispatch({ kind: 'tick', t: end, px });

  const fresh = g.state().signals.filter((x) => x.seq > before);
  const locked = fresh.find((x) => x.kind === 'locked');
  assert.ok(locked, 'the auto-close must announce itself — the UI flash and the sound hang off it');
  assert.equal(
    Math.round(locked.value ?? 0),
    Math.round(CONFIG.STAKE * 1.5),
    'and carry what came back, so the flash can show it',
  );
  assert.deepEqual(fresh.map((x) => x.kind), ['locked', 'roundEnd']);
  assert.equal(g.state().rounds[0].positions[0].liquidated, false);
});

test('liquidation and round end on one tick emit both events', () => {
  const { g } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  const end = roundEndT(g);
  feedUntil(g, end, () => PX0);
  const before = g.state().signals.at(-1)?.seq ?? 0;
  g.dispatch({ kind: 'tick', t: end, px: PX0 * (1 - b) });
  const fresh = g.state().signals.filter((x) => x.seq > before).map((x) => x.kind);
  assert.deepEqual(fresh, ['liquidated', 'roundEnd'], 'the liquidation sound must not be lost');
});

test('a banked exit carries the amount, a liquidation carries nothing', () => {
  // The cash sound is played only when money actually came back, so the
  // amount has to travel with the signal rather than be re-derived later.
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 + b * 0.5) }); // M = 1.5
  g.dispatch({ kind: 'stop' });
  const banked = g.state().signals.filter((x) => x.kind === 'locked').at(-1);
  assert.equal(banked?.value, CONFIG.STAKE * 1.5);

  // A liquidation must not look like a payout.
  feed(g, g.state().now + 100, 4.2, () => PX0);
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: g.state().now + 100, px: PX0 * (1 - b) });
  const killed = g.state().signals.filter((x) => x.kind === 'liquidated').at(-1);
  assert.ok(killed, 'a liquidation must be signalled');
  assert.ok(!killed!.value, 'a liquidation carries no amount');
});

test('the event queue does not grow without bound', () => {
  const { g } = warmedGame();
  let now = g.state().now;
  for (let i = 0; i < 3; i++) {
    g.dispatch({ kind: 'open', dir: 1 });
    g.dispatch({ kind: 'stop' });
    now = feed(g, now + 100, 4.2, () => PX0);
  }
  assert.ok(g.state().signals.length <= 8);
  const seqs = g.state().signals.map((s) => s.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b2) => a - b2), 'ascending order');
});

// --- banking, cooldown, entry limit ---------------------------------------------

test('stop banks the points for good, then a 4 s cooldown', () => {
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 + b * 0.5) });
  g.dispatch({ kind: 'stop' });
  assert.equal(g.state().returned, CONFIG.STAKE * 1.5);
  assert.equal(g.state().balance, CONFIG.BANK_START + CONFIG.STAKE * 0.5);

  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().position, null, 'the cooldown must block');
  assert.match(g.state().blockReason ?? '', /cooldown/);

  feed(g, t + 200, 4.1, () => PX0);
  g.dispatch({ kind: 'open', dir: 1 });
  assert.ok(g.state().position, 'after the cooldown an entry is allowed');

  // Money already taken survives even if the next position is liquidated.
  g.dispatch({ kind: 'tick', t: g.state().now + 100, px: PX0 * (1 - b) });
  assert.equal(g.state().returned, CONFIG.STAKE * 1.5);
  assert.equal(g.state().balance, CONFIG.BANK_START - CONFIG.STAKE * 0.5);
});

test('the entry cap still binds when a mode sets one', () => {
  /*
   * The tournament no longer sets one, so this drives an explicit config. The
   * rule is still in the engine and is still a decision a mode can make; it is
   * tested here rather than through whatever the shipped config happens to be,
   * which is how it used to be tested and is why it broke when that changed.
   */
  const cfg = { ...CONFIG, MAX_ENTRIES: 3 };
  const { g, t } = warmedGame(PX0, cfg);
  let now = t;
  for (let i = 0; i < cfg.MAX_ENTRIES; i++) {
    g.dispatch({ kind: 'open', dir: 1 });
    assert.ok(g.state().position, `entry ${i + 1} must go through`);
    g.dispatch({ kind: 'stop' });
    now = feed(g, now + 100, 4.2, () => PX0);
  }
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().position, null);
  assert.match(g.state().blockReason ?? '', /out of entries/);
  assert.equal(g.state().entriesLeft, 0);
});

test('the shipped tournament lets a round run past the old cap of three', () => {
  const { g, t } = warmedGame();
  let now = t;
  for (let i = 0; i < 5; i++) {
    g.dispatch({ kind: 'open', dir: 1 });
    assert.ok(g.state().position, `entry ${i + 1} must go through with no cap`);
    g.dispatch({ kind: 'stop' });
    now = feed(g, now + 100, 4.2, () => PX0);
  }
  assert.equal(g.state().entriesUsed, 5);
  assert.equal(g.state().blockReason ?? '', '');
});

test('an open position auto-closes at the last tick of the round', () => {
  const { g } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  const end = roundEndT(g);
  feedUntil(g, end, () => PX0 * (1 + b * 0.5));
  assert.equal(g.state().phase, 'ROUND');
  g.dispatch({ kind: 'tick', t: end, px: PX0 * (1 + b) });
  const r = g.state().rounds[0];
  near(r.returned, CONFIG.STAKE * 2, 'closed at the last tick price');
  near(r.pnl, CONFIG.STAKE, 'pnl');
  assert.equal(r.positions[0].liquidated, false);
  assert.equal(g.state().phase, 'INTERMISSION');
});

// --- feed outage ----------------------------------------------------------------

test('a gap longer than the threshold voids the round and awards nothing', () => {
  const { g, t } = warmedGame();
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 + b) }); // M=2, one stake of profit
  g.dispatch({ kind: 'stop' });
  near(g.state().returned, CONFIG.STAKE * 2, 'returned before the void');
  g.dispatch({ kind: 'tick', t: t + 200 + CONFIG.FEED_GAP_VOID_MS + 1, px: PX0 });
  const r = g.state().rounds[0];
  assert.ok(r.voided);
  assert.equal(r.voidReason, 'tick-gap');
  assert.ok(r.voidGapMs > CONFIG.FEED_GAP_VOID_MS);
  assert.equal(r.returned, 0);
  assert.equal(r.pnl, 0);
  // A void is not the player's fault, so the stake comes back too.
  assert.equal(g.state().balance, CONFIG.BANK_START, 'a voided round is rolled back');
});

test('a stall voids the round without waiting for a reconnect', () => {
  const { g } = warmedGame();
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'stall', ms: CONFIG.FEED_GAP_VOID_MS + 500, reason: 'socket' });
  assert.ok(g.state().rounds[0].voided);
  assert.equal(g.state().rounds[0].voidReason, 'socket');
  assert.equal(g.state().balance, CONFIG.BANK_START, 'the stake is refunded');
});

test('efficiency is the share of the upside the entries taken could have won', () => {
  // The counterfactual is what this measures against, so it has to be on.
  const g = createGame({ cfg: CONFIG, computeCounterfactual: true });
  const t = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0) + 100;
  const b = g.state().b;
  // One entry, closed at half the best move the round will offer.
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 + b) }); // M = 2
  g.dispatch({ kind: 'stop' });
  // The round then goes twice as far, so a perfect single trade was M = 3.
  const end = roundEndT(g);
  feedUntil(g, end, () => PX0 * (1 + 2 * b));
  g.dispatch({ kind: 'tick', t: end, px: PX0 * (1 + 2 * b) });

  const r = g.state().rounds[0];
  assert.equal(r.entries, 1);
  near(r.bestM, 3, 'best single trade', 1e-3);
  // Took one stake of profit where two were available to a single entry.
  near(r.efficiency, 0.5, 'half the upside', 1e-3);
  assert.ok(r.efficiency <= 1, 'never above 100%');
});

test('a round that loses is 0% efficient, however much it lost', () => {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: true });
  const t = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0) + 100;
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - b) }); // liquidated
  const end = roundEndT(g);
  feedUntil(g, end, () => PX0 * (1 + b));
  g.dispatch({ kind: 'tick', t: end, px: PX0 * (1 + b) });

  const r = g.state().rounds[0];
  assert.ok(r.liquidated);
  assert.equal(r.efficiency, 0, 'none of the upside was taken');
});

// --- money -----------------------------------------------------------------------

test('the balance is exactly bank minus stakes plus returns', () => {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  let now = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0) + 100;
  let expected = CONFIG.BANK_START;
  for (let r = 0; r < CONFIG.ROUNDS; r++) {
    assert.equal(g.state().phase, 'ROUND', `round ${r + 1} must be running`);
    // Re-read: with a leverage ladder each round has its own barrier, and a
    // value cached before the first one aims at the wrong price after it.
    const b = g.state().b;
    g.dispatch({ kind: 'open', dir: 1 });
    g.dispatch({ kind: 'tick', t: now + 100, px: PX0 * (1 + b) }); // M = 2
    g.dispatch({ kind: 'stop' });
    expected += CONFIG.STAKE; // staked one, got two back
    now = feed(g, now + 200, 61, () => PX0);
    now = feed(g, now + 100, 16, () => PX0) + 100;
  }
  assert.equal(g.state().phase, 'FINISHED');
  assert.equal(g.state().rounds.length, CONFIG.ROUNDS);
  near(g.state().balance, expected, 'bank minus stakes plus returns');
  assert.equal(g.state().eliminated, false);
  assert.ok(g.state().rounds.every((r) => r.returned >= 0));
});

test('running out of money ends the session early', () => {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  let now = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0) + 100;
  const b = g.state().b;
  // Three liquidations a round burn the bank fast.
  for (let r = 0; r < CONFIG.ROUNDS && g.state().phase === 'ROUND'; r++) {
    g.dispatch({ kind: 'open', dir: 1 });
    g.dispatch({ kind: 'tick', t: now + 100, px: PX0 * (1 - b) }); // liquidated
    now = feed(g, now + 200, 61, () => PX0);
    if (g.state().phase === 'INTERMISSION') now = feed(g, now + 100, 16, () => PX0) + 100;
  }
  const st = g.state();
  assert.equal(st.phase, 'FINISHED');
  assert.ok(st.eliminated, 'the player should be out of money');
  assert.ok(st.balance < CONFIG.STAKE, `balance ${st.balance}`);
  assert.ok(st.rounds.length <= CONFIG.ROUNDS);
});

test('an entry is refused when the balance cannot cover a stake', () => {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  const raw = g.raw();
  feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0);
  raw.balance = CONFIG.STAKE - 1;
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().position, null);
  assert.match(g.state().blockReason ?? '', /balance/);
});

// --- counterfactual -------------------------------------------------------------

test('the achievable maximum accounts for the side and finds the best entry', () => {
  const b = 0.001;
  const t = [0, 1, 2, 3].map((i) => i * 1000);
  const px = [100, 99, 105, 100];
  const cf = bestAchievable(t, px, b);
  // Best: long from 99 to 105 = +6.06% → M = 1 + 0.0606/0.001
  assert.equal(cf.bestDir, 1);
  assert.equal(cf.bestEntryT, 1000);
  assert.equal(cf.bestExitT, 2000);
  assert.ok(Math.abs(cf.bestM - (1 + (6 / 99) / b)) < 1e-9);
});

test('the achievable maximum cannot sneak through a liquidation', () => {
  const b = 0.01;
  const t = [0, 1, 2].map((i) => i * 1000);
  // An entry at 100 dies at 98 (-2% with b=1%) before the price reaches 130.
  const px = [100, 98, 130];
  const cf = bestAchievable(t, px, b);
  assert.equal(cf.bestEntryT, 1000, 'the entry must come after the dip');
  assert.ok(Math.abs(cf.bestM - (1 + (32 / 98) / b)) < 1e-9);
});

test('efficiency is measured against the achievable maximum', () => {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: true });
  let now = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0) + 100;
  const b = g.state().b;
  g.dispatch({ kind: 'open', dir: 1 });
  now = feed(g, now, 30, (i) => PX0 * (1 + b * i * 0.01));
  g.dispatch({ kind: 'stop' });
  now = feed(g, now + 100, 31, () => PX0);
  const r = g.state().rounds[0];
  assert.ok(r.bestM >= r.yourBestM, 'the achievable maximum is not below yours');
  assert.ok(r.efficiency > 0 && r.efficiency <= 1.0001, `efficiency ${r.efficiency}`);
});

// --- sanitizer ------------------------------------------------------------------

test('the sanitizer cuts feed garbage', () => {
  const s = createSanitizer();
  assert.ok(s.accept(T0, 100));
  assert.equal(s.accept(T0 + 100, 0), null, 'zero price');
  assert.equal(s.accept(T0 + 200, -5), null, 'negative price');
  assert.equal(s.accept(T0 + 300, 110), null, 'a 10% jump');
  assert.equal(s.accept(T0 - 50, 100.1), null, 'time going backwards');
  assert.ok(s.accept(T0 + 400, 104), 'a 4% jump passes');
});

test('after a long pause the jump filter does not block the feed forever', () => {
  const s = createSanitizer();
  s.accept(T0, 100);
  assert.ok(s.accept(T0 + 60_000, 130), 'in a minute the price was free to move');
});

// --- reproducibility ------------------------------------------------------------

test('one tape plus one action script yields the same score', () => {
  const path = (i: number) => PX0 * (1 + 0.0004 * Math.sin(i / 37) + 0.0002 * Math.sin(i / 7));
  const run = () => {
    const g = createGame({ cfg: CONFIG, computeCounterfactual: true });
    let now = T0;
    for (let i = 0; i < 12_000; i++) {
      now = T0 + i * 100;
      g.dispatch({ kind: 'tick', t: now, px: path(i) });
      if (i % 1000 === 250) g.dispatch({ kind: 'open', dir: i % 2000 === 250 ? 1 : -1 });
      if (i % 1000 === 700) g.dispatch({ kind: 'stop' });
    }
    return g.state();
  };
  const a = run();
  const b2 = run();
  assert.equal(a.balance, b2.balance);
  assert.deepEqual(
    a.rounds.map((r) => [r.returned, r.pnl, r.bestM, r.efficiency]),
    b2.rounds.map((r) => [r.returned, r.pnl, r.bestM, r.efficiency]),
  );
  assert.ok(a.rounds.some((r) => r.entries > 0), 'the scenario should trade something');
});

test('the opened signal carries its direction, both ways', () => {
  for (const dir of [1, -1] as const) {
    const { g } = warmedGame();
    g.dispatch({ kind: 'open', dir });
    const sig = g.state().signals.find((x) => x.kind === 'opened');
    assert.ok(sig, 'no opened signal');
    // Read off the signal, not off the state: a position can be opened and
    // liquidated inside one batch, and the UI walks the signals afterwards.
    assert.equal(sig.dir, dir);
  }
});

test('the direction survives an open and a liquidation in the same batch', () => {
  const { g, t } = warmedGame();
  g.dispatch({ kind: 'open', dir: 1 });
  const b = g.state().position?.b ?? 0;
  assert.ok(b > 0);
  // One tick straight through the barrier: the position is gone by the time
  // anything reads the state, but the signal still knows which way it went.
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - b * 2) });
  const st = g.state();
  assert.equal(st.position, null);
  assert.equal(st.signals.find((x) => x.kind === 'opened')?.dir, 1);
  assert.ok(st.signals.some((x) => x.kind === 'liquidated'));
});
