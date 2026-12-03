import { test } from 'node:test';
import assert from 'node:assert/strict';

import { liqDistance, payoutMultiple, shownLeverage, type Fees } from '../src/engine/fees.ts';
import { createGame } from '../src/engine/game.ts';
import { PRACTICE } from '../src/engine/config.ts';
import { warmupSecondsFor } from '../src/engine/vol.ts';
import { feed, near, T0, PX0 } from './helpers.ts';

const FEES = PRACTICE.FEES!;
const NOFEE: Fees = { ...FEES, winFee: 0 };

test('with no fee model the multiple is the plain game, both ways', () => {
  const b = 1 / 1000;
  near(payoutMultiple(0.0005, b, null), 1.5);
  near(payoutMultiple(-0.0005, b, null), 0.5);
  assert.equal(liqDistance(b, null), b);
});

/*
 * Pinned against the numbers Papertrade publishes for its BTC parameters, the
 * ones used here: "a 1% move keeps about 88% of the raw gain and a 0.1% move
 * about 74%", deadband counted, before the win fee. If this drifts, the curve
 * no longer describes the product it was taken from.
 */
test('the haircut matches the figures Papertrade publishes', () => {
  const L = 1000, b = 1 / L;
  const kept = (move: number) => (payoutMultiple(move, b, NOFEE) - 1) / (move * L);
  near(kept(0.01), 0.88, '1% move', 0.006);
  near(kept(0.001), 0.74, '0.1% move', 0.01);
});

test('the screen figure is the payout: a 2x move at 10000x pays 1.21x, not 2x', () => {
  near(payoutMultiple(1 / 10_000, 1 / 10_000, FEES), 1.21, 'on screen this is what comes back', 0.01);
  near(payoutMultiple(1 / 1000, 1 / 1000, FEES), 1.72, '1000x keeps most of it', 0.01);
});

test('on the way down the bar empties exactly where the position dies', () => {
  for (const L of [1000, 2000, 10_000]) {
    const b = 1 / L, d = liqDistance(b, FEES);
    near(d, b * 0.30, `${L}x liquidates 30% of the way to the barrier (buffer 0.70 since 18 Oct 2026)`);
    near(payoutMultiple(-d, b, FEES), 0, `${L}x reads 0 at the liquidation`);
    near(payoutMultiple(-d / 2, b, FEES), 0.5, `${L}x reads half at half the distance`);
  }
});

test('the multiple is continuous through the entry and never below 1 on a small win', () => {
  const b = 1 / 2000;
  near(payoutMultiple(0, b, FEES), 1);
  near(payoutMultiple(1e-9, b, FEES), 1, 'inside the deadband a win is no win');
  assert.ok(payoutMultiple(-1e-9, b, FEES) < 1);
});

// These test the payout, not the fill: opens fill on the press here, so the
// FREE RUN entry-delay trial (`ENTRY_FILL_DELAY_MS`) does not move them.
const PRACTICE_NOW = { ...PRACTICE, ENTRY_FILL_DELAY_MS: 0 };

test('practice liquidates at the buffered distance and draws its line there', () => {
  const g = createGame({ cfg: PRACTICE_NOW, computeCounterfactual: false });
  const t = feed(g, T0, warmupSecondsFor(PRACTICE_NOW) + 2, () => PX0);
  g.dispatch({ kind: 'open', dir: 1 });
  const p = g.state().position!;
  const d = liqDistance(p.b, FEES);
  near(g.state().liqPx!, PX0 * (1 - d), 'the chart line is where it dies, not at the barrier');

  // Short of the buffered point: alive, and the bar reads what a close pays.
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 - d * 0.9) });
  assert.ok(g.state().position, 'alive at 90% of the distance');
  near(g.state().position!.m, 0.1);
  // At it: gone, though the plain barrier is still twice as far.
  g.dispatch({ kind: 'tick', t: t + 200, px: PX0 * (1 - d) });
  assert.equal(g.state().position, null);
});

test('a winning close in practice pays the net figure the bar showed', () => {
  const g = createGame({ cfg: PRACTICE_NOW, computeCounterfactual: false });
  const t = feed(g, T0, warmupSecondsFor(PRACTICE_NOW) + 2, () => PX0);
  g.dispatch({ kind: 'open', dir: 1 });
  const before = g.state().balance;
  const b = g.state().position!.b;
  g.dispatch({ kind: 'tick', t: t + 100, px: PX0 * (1 + b) });   // raw 2x
  const shown = g.state().position!.m;
  assert.ok(shown < 2 && shown > 1, `the bar shows the net, got ${shown}`);
  g.dispatch({ kind: 'stop' });
  near(g.state().balance, before + PRACTICE.STAKE * shown, 'paid exactly what was shown', 1e-6);
});

test('the shown leverage is one over the liquidation distance: 3000x shows 10000x', () => {
  assert.equal(shownLeverage(3000, FEES), 10_000);
  assert.equal(shownLeverage(3000, null), 3000, 'no fees, no buffer, the engine\'s own figure');
  near(liqDistance(1 / 3000, FEES), 1e-4, 'liquidated after 1 bp');
});
