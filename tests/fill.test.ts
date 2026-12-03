import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createGame } from '../src/engine/game.ts';
import { CONFIG as LIVE } from '../src/engine/config.ts';
import { warmupSecondsFor } from '../src/engine/vol.ts';
import type { Dir } from '../src/engine/types.ts';
import type { Tick } from '../src/feed/types.ts';
import { scoreSession, type Decision } from '../server/score.ts';
import { feed, near, T0, PX0 } from './helpers.ts';

/*
 * The fill a second after the press. Pinned on its own config rather than on
 * the live one, so these keep testing the mechanism if the live delay is ever
 * set back to 0.
 */
const CFG = { ...LIVE, FILL_DELAY_MS: 1_000, LEVERAGE_BY_ROUND: [1000] };
const D = CFG.FILL_DELAY_MS;

/** A game in round one, flat at PX0, with the time of the last tick. */
function inRound() {
  const g = createGame({ cfg: CFG, computeCounterfactual: false });
  const t = feed(g, T0, warmupSecondsFor(CFG) + 2, () => PX0);
  assert.equal(g.state().phase, 'ROUND');
  return { g, t };
}

const kinds = (g: ReturnType<typeof createGame>) => g.state().signals.map((s) => s.kind);

test('an open fills on the first tick a second after the press, at that tick, not at the press', () => {
  const { g, t } = inRound();
  const before = g.state().balance;
  g.dispatch({ kind: 'open', dir: 1 });

  // Pressed: announced, but nothing has happened to the money or the position.
  assert.equal(g.state().position, null);
  assert.equal(g.state().pending?.kind, 'open');
  assert.equal(g.state().balance, before, 'no stake is taken for a position that does not exist yet');
  assert.equal(g.state().canOpen, false);
  assert.equal(g.state().blockReason, 'opening');
  assert.ok(kinds(g).includes('ordered'));
  assert.ok(!kinds(g).includes('opened'));

  // The price moves during the second; a tick just short of it fills nothing.
  g.dispatch({ kind: 'tick', t: t + D - 1, px: PX0 * 1.0001 });
  assert.equal(g.state().position, null);

  // The first tick at or after the moment fills, at its own price.
  g.dispatch({ kind: 'tick', t: t + D, px: PX0 * 1.0002 });
  const p = g.state().position!;
  assert.ok(p, 'filled');
  assert.equal(p.pxEntry, PX0 * 1.0002);
  assert.equal(p.tEntry, t + D);
  assert.equal(p.m, 1, 'a position starts at exactly M = 1 on its fill tick');
  assert.equal(g.state().pending, null);
  assert.equal(g.state().balance, before - CFG.STAKE);
  assert.ok(kinds(g).includes('opened'));
});

test('a close fills a second later, and the position is alive and marked in between', () => {
  const { g, t } = inRound();
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + D, px: PX0 });
  const b = g.state().position!.b;

  g.dispatch({ kind: 'tick', t: t + D + 100, px: PX0 * (1 + b) });   // M = 2
  g.dispatch({ kind: 'stop' });
  assert.equal(g.state().pending?.kind, 'stop');
  assert.ok(g.state().position, 'still open until the close fills');

  // The market keeps going in the player's favour before the fill...
  g.dispatch({ kind: 'tick', t: t + D + 600, px: PX0 * (1 + 3 * b) }); // M = 4
  near(g.state().position!.m, 4);
  // ...and the close takes the price at its own moment, not the one pressed on.
  const balanceBefore = g.state().balance;
  g.dispatch({ kind: 'tick', t: t + D + 100 + D, px: PX0 * (1 + 2 * b) }); // M = 3
  assert.equal(g.state().position, null);
  assert.equal(g.state().pending, null);
  near(g.state().balance, balanceBefore + CFG.STAKE * 3, 'filled at M = 3', 1e-6 * CFG.STAKE);
});

test('a close still in flight loses to the barrier', () => {
  const { g, t } = inRound();
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'tick', t: t + D, px: PX0 });
  const b = g.state().position!.b;
  const balance = g.state().balance;

  g.dispatch({ kind: 'stop' });
  // The price reaches the barrier before the close's moment comes.
  g.dispatch({ kind: 'tick', t: t + D + 300, px: PX0 * (1 - b) });
  assert.equal(g.state().position, null);
  assert.equal(g.state().pending, null, 'the close dies with the position');
  assert.ok(kinds(g).includes('liquidated'));
  assert.equal(g.state().balance, balance, 'a liquidation returns nothing');
});

test('an open still in flight when the round ends takes nothing and opens nothing', () => {
  const { g } = inRound();
  const st = g.state();
  // Press in the last moment of the round, so the bell comes before the fill.
  feed(g, st.now + 100, (st.phaseEndT - st.now - 500) / 1000, () => PX0);
  const balance = g.state().balance;
  g.dispatch({ kind: 'open', dir: -1 });
  assert.equal(g.state().pending?.kind, 'open');
  feed(g, g.state().now + 100, 2, () => PX0);
  assert.notEqual(g.state().phase, 'ROUND');
  assert.equal(g.state().position, null);
  assert.equal(g.state().pending, null);
  assert.equal(g.state().balance, balance);
});

test('a second press while an order is in flight is refused', () => {
  const { g, t } = inRound();
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'open', dir: -1 });
  g.dispatch({ kind: 'tick', t: t + D, px: PX0 });
  assert.equal(g.state().position!.dir, 1, 'the first press is the one that fills');
  assert.equal(g.state().entriesUsed, 1);
});

test('with the delay at 0 a press is a fill, exactly as before', () => {
  const g = createGame({ cfg: { ...CFG, FILL_DELAY_MS: 0 }, computeCounterfactual: false });
  const t = feed(g, T0, warmupSecondsFor(CFG) + 2, () => PX0);
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().pending, null);
  assert.equal(g.state().position!.tEntry, t);
  assert.ok(kinds(g).includes('ordered') && kinds(g).includes('opened'));
});

/*
 * The invariant the leaderboard rests on, with the delay on: the referee
 * replays the decisions at the times the browser sent them, through the same
 * engine, and must fill them on the same ticks.
 */
test('the referee reproduces a delayed-fill session from its decisions alone', () => {
  const ticks: Tick[] = [];
  for (let i = 0; i < 9_000; i++) {
    ticks.push({ t: T0 + i * 100, px: PX0 * (1 + 0.0006 * Math.sin(i / 41) + 0.0003 * Math.sin(i / 11) + 0.00008 * Math.sin(i / 3)) });
  }
  const g = createGame({ cfg: CFG, computeCounterfactual: true });
  const decisions: Decision[] = [];
  // The script presses on a clock, not on the state, so some presses are
  // refused by the client too — a close after a liquidation, an open in a
  // break. Those are counted here the same way the referee counts them.
  let clientRefused = 0;
  const press = (dec: Decision) => {
    const seq = g.state().signals.at(-1)?.seq ?? 0;
    g.dispatch(dec.kind === 'open' ? { kind: 'open', dir: dec.dir } : { kind: 'stop' });
    if (!g.state().signals.some((x) => x.seq > seq && x.kind === 'ordered')) clientRefused += 1;
    decisions.push(dec);
  };
  ticks.forEach((tick, i) => {
    g.dispatch({ kind: 'tick', t: tick.t, px: tick.px });
    if (i < 1_400) return;
    if (i % 700 === 0) press({ t: g.state().now, kind: 'open', dir: (i % 1400 === 0 ? 1 : -1) as Dir });
    else if (i % 700 === 380) press({ t: g.state().now, kind: 'stop' });
  });
  const client = g.state();
  assert.ok(client.rounds.length > 0);
  assert.ok(client.rounds.some((r) => r.entries > 0), 'the scenario should actually trade');

  const server = scoreSession(ticks, decisions, CFG);
  assert.equal(server.balance, client.balance);
  assert.ok(clientRefused < decisions.length, 'most presses should be accepted');
  assert.equal(server.rejected, clientRefused, 'the referee refuses exactly what the client refused');
  assert.deepEqual(server.rounds.map((r) => r.entries), client.rounds.map((r) => r.entries));
  const opened = client.rounds.reduce((n, r) => n + r.entries, 0);
  assert.equal(server.entries.length, opened, 'every fill is in the audit list, at its own price');
});

test('an entry-only delay holds the open and fills the close on the press', () => {
  const cfg = { ...LIVE, FILL_DELAY_MS: 0, ENTRY_FILL_DELAY_MS: 1_000, LEVERAGE_BY_ROUND: [1000] };
  const g = createGame({ cfg, computeCounterfactual: false });
  const t = feed(g, T0, warmupSecondsFor(cfg) + 2, () => PX0);
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().pending?.kind, 'open');
  assert.equal(g.state().position, null);
  g.dispatch({ kind: 'tick', t: t + 1_000, px: PX0 * 1.0002 });
  assert.equal(g.state().position!.pxEntry, PX0 * 1.0002, 'filled a second on, at that tick');
  g.dispatch({ kind: 'tick', t: t + 1_100, px: PX0 * 1.0003 });
  g.dispatch({ kind: 'stop' });
  assert.equal(g.state().position, null, 'the close fills at once');
  assert.equal(g.state().pending, null);
});

test('COIN RUN fills opens a second on, as FREE RUN does', async () => {
  const { PRACTICE, MONEY } = await import('../src/engine/config.ts');
  assert.equal(MONEY.ENTRY_FILL_DELAY_MS, 1_000);
  assert.equal(PRACTICE.ENTRY_FILL_DELAY_MS, 1_000);
  assert.equal(MONEY.FILL_DELAY_MS, 0, 'closes fill on the press');
});
