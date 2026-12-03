import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { CONFIG as LIVE } from '../src/engine/config.ts';

// These tests are about the mark, the barrier, the bell and the referee, not
// about when an order fills, so they pin the fill to the press. The delayed
// fill has tests of its own in fill.test.ts.
const CONFIG = { ...LIVE, FILL_DELAY_MS: 0 };
const scoreSession = (t: Tick[], d: Decision[], cfg = CONFIG, startAt: number | null = null) =>
  scoreLive(t, d, cfg, startAt);
import { warmupSecondsFor } from '../src/engine/vol.ts';
import { createGame } from '../src/engine/game.ts';
import type { Dir } from '../src/engine/types.ts';
import type { Tick } from '../src/feed/types.ts';
import { scoreSession as scoreLive, type Decision } from '../server/score.ts';
import { T0, PX0 } from './helpers.ts';

/*
 * Tick indices are derived from the warm-up rather than written down.
 *
 * They used to be constants chosen when the scheduled warm-up was 30 s, so
 * shortening it moved every round boundary under them and a decision written
 * to land mid-round landed in an intermission instead. Ticks are 100 ms apart,
 * so this converts seconds to indices.
 */
const TICKS_PER_S = 10;
const WARM_TICKS = warmupSecondsFor(CONFIG) * TICKS_PER_S;
/** `n` seconds into round one. */
const inRound1 = (s: number) => WARM_TICKS + s * TICKS_PER_S;
/*
 * Trades here are kept short on purpose. Round one at 1000x has a barrier of
 * 0.1% and this tape swings almost that far, so a position held for tens of
 * seconds may or may not survive depending on where in the wave the round
 * happens to begin — which moved the moment the warm-up changed. These tests
 * are about whether a decision was *accepted*, and a liquidation in the middle
 * only makes them fail for the wrong reason.
 */
const SHORT_TRADE_S = 2;

/** A tape with enough movement to open, profit, lose and get liquidated on. */
function tape(n: number): Tick[] {
  const out: Tick[] = [];
  for (let i = 0; i < n; i++) {
    const px = PX0 * (1
      + 0.0006 * Math.sin(i / 41)
      + 0.0003 * Math.sin(i / 11)
      + 0.00008 * Math.sin(i / 3));
    out.push({ t: T0 + i * 100, px });
  }
  return out;
}

/**
 * Plays a session the way the browser does — ticks, then a click — and records
 * exactly what the client would send: the decisions and their game times.
 */
function playLikeAClient(ticks: Tick[], script: (i: number) => Decision['kind'] | null) {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: true });
  const decisions: Decision[] = [];
  let dir: Dir = 1;
  ticks.forEach((tick, i) => {
    g.dispatch({ kind: 'tick', t: tick.t, px: tick.px });
    const want = script(i);
    if (!want) return;
    if (want === 'open') {
      dir = (i % 2 === 0 ? 1 : -1) as Dir;
      g.dispatch({ kind: 'open', dir });
      decisions.push({ t: tick.t, kind: 'open', dir });
    } else {
      g.dispatch({ kind: 'stop' });
      decisions.push({ t: tick.t, kind: 'stop' });
    }
  });
  return { state: g.state(), decisions };
}

test('a session rebuilt from its decisions scores exactly what the client scored', () => {
  const ticks = tape(9_000);
  const { state, decisions } = playLikeAClient(ticks, (i) => {
    if (i < 1_400) return null;                 // warm-up
    if (i % 700 === 0) return 'open';
    if (i % 700 === 380) return 'stop';
    return null;
  });
  assert.ok(decisions.length > 10, `the scenario should trade, got ${decisions.length}`);
  assert.ok(state.rounds.length > 0, 'the scenario should finish rounds');

  const server = scoreSession(ticks, decisions, CONFIG);

  // The claim the whole leaderboard rests on: decisions plus the tape are
  // enough, and the browser is not needed to reproduce the number.
  assert.equal(server.balance, state.balance);
  assert.equal(server.eliminated, state.eliminated);
  assert.deepEqual(
    server.rounds.map((r) => [r.returned, r.pnl, r.entries, r.bestM]),
    state.rounds.map((r) => [r.returned, r.pnl, r.entries, r.bestM]),
  );
});

test('a decision stamped on a tick lands after it, as it does in the browser', () => {
  const ticks = tape(4_000);
  const at = ticks[2_000].t;
  const px = (t: number) => scoreSession(ticks, [{ t, kind: 'open', dir: 1 }]).entries[0]?.px;
  // The entry price is where the rule is observable. On the tick must equal a
  // hair after it — both fall after the same tick and before the next — and
  // must differ from a hair before, which lands on the previous one.
  assert.equal(px(at), ticks[2_000].px, 'entered at the tick it was stamped on');
  assert.equal(px(at), px(at + 1), 'a hair later is still the same tick');
  assert.equal(px(at), px(at + 99), 'right up to the next one');
  assert.equal(px(at - 1), ticks[1_999].px, 'a hair earlier is the previous tick');
  assert.notEqual(px(at), px(at - 1));
});

test('order of arrival does not matter; the timestamps do', () => {
  const ticks = tape(9_000);
  const decisions: Decision[] = [
    { t: ticks[2_000].t, kind: 'open', dir: 1 },
    { t: ticks[2_300].t, kind: 'stop' },
    { t: ticks[3_000].t, kind: 'open', dir: -1 },
    { t: ticks[3_400].t, kind: 'stop' },
  ];
  const inOrder = scoreSession(ticks, decisions, CONFIG);
  const shuffled = scoreSession(ticks, [decisions[2], decisions[0], decisions[3], decisions[1]]);
  assert.equal(shuffled.balance, inOrder.balance);
  assert.deepEqual(shuffled.rounds.map((r) => r.pnl), inOrder.rounds.map((r) => r.pnl));
});

test('what the engine refuses is counted, not quietly dropped', () => {
  const ticks = tape(9_000);
  const t = (i: number) => ticks[i].t;
  // Two entries a tick apart: the second is inside the cooldown and refused.
  const spam = scoreSession(ticks, [
    { t: t(inRound1(10)), kind: 'open', dir: 1 },
    { t: t(inRound1(10) + 1), kind: 'open', dir: 1 },
    { t: t(8_999) + 1_000, kind: 'stop' },   // past the last tick
  ]);
  assert.equal(spam.rejected, 2, 'the cooldown entry and the one past the tape');
  // A clean pair is refused nothing.
  const clean = scoreSession(ticks, [
    { t: t(inRound1(10)), kind: 'open', dir: 1 },
    { t: t(inRound1(10 + SHORT_TRADE_S)), kind: 'stop' },
  ]);
  assert.equal(clean.rejected, 0);
  assert.equal(clean.entries.length, 1, 'and the entry really was taken');
});

test('scoring from a later origin is a different answer, so the tape must match', () => {
  // The barrier comes out of a volatility estimate built before the round. A
  // replay that starts late has not seen that history and cannot agree.
  const ticks = tape(9_000);
  const decisions: Decision[] = [
    { t: ticks[4_000].t, kind: 'open', dir: 1 },
    { t: ticks[4_300].t, kind: 'stop' },
  ];
  const full = scoreSession(ticks, decisions, CONFIG);
  const cropped = scoreSession(ticks.slice(3_500), decisions, CONFIG);
  assert.notDeepEqual(cropped.rounds.map((r) => r.pnl), full.rounds.map((r) => r.pnl));
});

/*
 * History is not play.
 *
 * The relay hands a newcomer a snapshot and keeps a much longer tape for
 * scoring. Both were being fed to an engine whose clock runs on `tick.t`, so
 * each side ran a different tournament: the browser opened in round three
 * (30 s of warm-up plus two rounds and two breaks is exactly the 180 s
 * snapshot), and the referee, replaying sixteen minutes, had finished all ten
 * rounds before the first decision arrived.
 *
 * The rule that fixes it is that a session is scored from the end of the
 * client's snapshot, strictly after it, because that tick was history too.
 */

/** As the relay does it: everything the client did not receive as history. */
const afterOrigin = (ticks: Tick[], from: number) => ticks.filter((t) => t.t > from);

test('a session scores the same however much tape the relay happens to hold', () => {
  // The player's own ticks: what arrives after they joined.
  const play = tape(9_000);
  const script = (i: number) =>
    (i === inRound1(10)
      ? 'open' as const
      : i === inRound1(10 + SHORT_TRADE_S) ? 'stop' as const : null);
  const { decisions, state } = playLikeAClient(play, script);
  assert.equal(decisions.length, 2, 'the script has to actually trade');
  assert.ok(state.balance !== CONFIG.BANK_START, 'and the trade has to move the balance');

  // The same play, with more and more of the market that came before it. The
  // origin is the last tick the client got as history, so the extra never
  // reaches the engine and the answer cannot move.
  for (const before of [0, 1_800, 9_600]) {
    const history: Tick[] = [];
    for (let i = before; i > 0; i--) {
      history.push({ t: play[0].t - i * 100, px: PX0 });
    }
    const from = history.length ? history[history.length - 1].t : play[0].t - 1;
    const whole = [...history, ...play];
    const r = scoreSession(afterOrigin(whole, from), decisions);
    assert.equal(
      r.balance,
      state.balance,
      `${before} ticks of history before the session must not change the score`,
    );
    assert.equal(r.rejected, 0, `${before} ticks of history must not get decisions refused`);
  }
});

test('scoring from the start of a long tape is what broke it, and stays broken', () => {
  /*
   * The old rule, kept as a test so the fix cannot be quietly undone: pinning
   * the origin to the oldest tick the relay still holds. A tournament runs
   * 12.75 minutes and the tape is sixteen, so the replay reaches the end of
   * the schedule before the player's decisions and refuses them.
   */
  const play = tape(9_000);
  const script = (i: number) =>
    (i === inRound1(10)
      ? 'open' as const
      : i === inRound1(10 + SHORT_TRADE_S) ? 'stop' as const : null);
  const { decisions, state } = playLikeAClient(play, script);

  const history: Tick[] = [];
  for (let i = 9_600; i > 0; i--) history.push({ t: play[0].t - i * 100, px: PX0 });
  const fromTapeStart = scoreSession([...history, ...play], decisions);

  assert.notEqual(
    fromTapeStart.balance,
    state.balance,
    'if this ever matches, the bug was not what we thought it was',
  );
  assert.ok(
    fromTapeStart.rejected > 0,
    'the old rule refuses decisions because the schedule has run out',
  );
});

/*
 * The referee gates round one on the start the client sent, so a decision
 * stamped inside the count is refused — the engine in the browser refused it
 * too, having been given the same instant — and the round opens on the tick
 * that reaches the start rather than on the first tick.
 */
test('a session with a start opens round one there, and refuses what came before', () => {
  const ticks = tape(3_000);
  const startAt = T0 + 5_000;
  const early: Decision[] = [{ t: T0 + 2_000, kind: 'open', dir: 1 }];
  const r1 = scoreSession(ticks, early, CONFIG, startAt);
  assert.equal(r1.rejected, 1, 'inside the count there is no round to enter');
  assert.equal(r1.entries.length, 0);

  const later: Decision[] = [
    { t: startAt + 1_000, kind: 'open', dir: 1 },
    { t: startAt + 1_000 + SHORT_TRADE_S * 1000, kind: 'stop' },
  ];
  const r2 = scoreSession(ticks, later, CONFIG, startAt);
  assert.equal(r2.rejected, 0);
  assert.equal(r2.entries.length, 1);

  // Without a start the same early decision lands in round one.
  const r3 = scoreSession(ticks, early, CONFIG);
  assert.equal(r3.rejected, 0);
});
