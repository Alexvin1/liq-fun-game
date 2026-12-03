import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createGame } from '../src/engine/game.ts';
import { configFor, PRACTICE, MONEY, CONFIG } from '../src/engine/config.ts';
import { warmupSecondsFor } from '../src/engine/vol.ts';
import { feed, T0, PX0 } from './helpers.ts';

// Several leverages on offer, as the operator can set it; the shipped default
// is 3000x alone since 17 Oct 2026.
// Fills on the press: these test the stake, the leverage and the cap, and the
// entry fill delay (`tests/fill.test.ts`) would only put a second between.
const PICKS = { ...MONEY, ENTRY_FILL_DELAY_MS: 0, LEVERAGE_CHOICES: [1000, 1500, 2000, 2500, 3000] };

/*
 * The header's two pickers, 12 Oct 2026: a stake of $1-$10 and a leverage of
 * 1000-3000x for the next entry, opening on 2000x, in FREE RUN and in COIN RUN
 * as real money. The ten-round ladder (`CONFIG`) has neither and is kept for
 * the day the tournament format comes back.
 */
test('both modes pick a stake from $1 to $100, opening on $20; leverage is 3000x', () => {
  assert.equal(configFor('practice', 'PUMP'), PRACTICE);
  assert.equal(configFor('tournament', 'PUMP'), MONEY);
  assert.equal(PRACTICE.LEVERAGE_CHOICES, undefined, 'FREE RUN\'s leverage is fixed');
  assert.deepEqual(PRACTICE.STAKE_RANGE, [1, 100], 'FREE RUN picks a paper stake since 17 Oct 2026');
  assert.equal(PRACTICE.STAKE, 20, 'the centre of the slider');
  assert.deepEqual(PRACTICE.LEVERAGE_BY_ROUND, [3000]);
  assert.ok(PRACTICE.FEES, 'FREE RUN keeps the fee model');
  for (const cfg of [MONEY]) {
    assert.deepEqual(cfg.LEVERAGE_CHOICES, [3000], '3000x only since 17 Oct 2026');
    assert.deepEqual(cfg.LEVERAGE_BY_ROUND, [3000], 'the default pick, 3000x since 14 Oct 2026');
    assert.deepEqual(cfg.STAKE_RANGE, [1, 100], 'any whole dollar from $1 to $100, since 17 Oct 2026');
    assert.deepEqual(cfg.STAKE_CHOICES, [1, 5, 10, 25, 50, 100], 'the presets');
    assert.equal(cfg.STAKE, 20, 'the default stake, the centre of the slider');
    assert.ok(cfg.FEES, 'both carry the fee model');
  }
  assert.equal(CONFIG.LEVERAGE_CHOICES, undefined);
  assert.equal(CONFIG.STAKE_CHOICES, undefined);
  assert.equal(MONEY.PAYOUT_CAP, null, 'the cap is off until the owner turns it on');
});

function flat(cfg: typeof MONEY = PICKS) {
  const g = createGame({ cfg, computeCounterfactual: false });
  feed(g, T0, warmupSecondsFor(cfg) + 2, () => PX0);
  assert.equal(g.state().phase, 'ROUND');
  return g;
}

test('the pick sets the next position\'s barrier and the leverage shown', () => {
  const g = flat();
  assert.equal(g.state().leverage, 3000, 'default before any pick');
  g.dispatch({ kind: 'leverage', lev: 1000 });
  assert.equal(g.state().leverage, 1000, 'flat, the header previews the pick');
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().position!.b, 1 / 1000);
  assert.equal(g.state().leverage, 1000);
});

test('a pick during a trade applies to the next one, not the open position', () => {
  const g = flat();
  g.dispatch({ kind: 'leverage', lev: 1500 });
  g.dispatch({ kind: 'stake', stake: 5 });
  g.dispatch({ kind: 'open', dir: 1 });
  g.dispatch({ kind: 'leverage', lev: 2500 });
  g.dispatch({ kind: 'stake', stake: 10 });
  assert.equal(g.state().position!.b, 1 / 1500);
  assert.equal(g.state().position!.stake, 5);
  assert.equal(g.state().leverage, 1500, 'the header shows the open position\'s');
  assert.equal(g.state().stake, 5);
  g.dispatch({ kind: 'stop' });
  assert.equal(g.state().leverage, 2500, 'and the picks once flat');
  assert.equal(g.state().stake, 10);
});

test('a leverage or a stake the config does not offer is ignored', () => {
  const g = flat();
  g.dispatch({ kind: 'leverage', lev: 10_000 });
  g.dispatch({ kind: 'stake', stake: 101 });
  assert.equal(g.state().leverage, 3000);
  assert.equal(g.state().stake, 20);
  g.dispatch({ kind: 'stake', stake: 2.5 });
  assert.equal(g.state().stake, 20, 'whole dollars only');
});

test('any whole dollar in the range is a stake, not only a preset', () => {
  const g = flat();
  g.dispatch({ kind: 'stake', stake: 77 });
  assert.equal(g.state().stake, 77);
  g.dispatch({ kind: 'stake', stake: 100 });
  assert.equal(g.state().stake, 100, 'the top of the range');
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().position!.stake, 100);
});

test('the stake is what a position risks and what a close multiplies', () => {
  const g = flat();
  const before = g.state().balance;
  g.dispatch({ kind: 'stake', stake: 10 });
  g.dispatch({ kind: 'open', dir: 1 });
  assert.equal(g.state().balance, before - 10);
  const open = g.state().signals.find((s) => s.kind === 'opened')!;
  assert.equal(open.stake, 10, 'the signal carries the stake');
  // Move the price up and close: the close pays 10 x M, M from the fee model.
  const b = g.state().position!.b;
  feed(g, g.state().now + 100, 0.2, () => PX0 * (1 + b * 0.6));
  const m = g.state().position!.m;
  assert.ok(m > 1);
  g.dispatch({ kind: 'stop' });
  const locked = g.state().signals.find((s) => s.kind === 'locked')!;
  assert.equal(locked.stake, 10);
  assert.ok(Math.abs(locked.value! - 10 * m) < 1e-9);
  assert.ok(Math.abs(g.state().balance - (before - 10 + 10 * m)) < 1e-9);
});

test('a liquidation names its stake, so a ledger knows what was lost', () => {
  const g = flat();
  g.dispatch({ kind: 'stake', stake: 2 });
  g.dispatch({ kind: 'open', dir: 1 });
  const b = g.state().position!.b;
  feed(g, g.state().now + 100, 0.2, () => PX0 * (1 - b));
  const liq = g.state().signals.find((s) => s.kind === 'liquidated')!;
  assert.equal(liq.stake, 2);
  assert.equal(g.state().position, null);
});

test('a payout cap closes the position at exactly the cap', () => {
  const g = flat({ ...MONEY, ENTRY_FILL_DELAY_MS: 0, PAYOUT_CAP: 3 });
  g.dispatch({ kind: 'stake', stake: 5 });
  g.dispatch({ kind: 'open', dir: 1 });
  const b = g.state().position!.b;
  feed(g, g.state().now + 100, 0.2, () => PX0 * (1 + 20 * b));
  assert.equal(g.state().position, null, 'closed by the cap');
  const locked = g.state().signals.find((s) => s.kind === 'locked')!;
  assert.equal(locked.value, 15, 'stake x cap, not stake x M');
});

test('the picks survive a reset', () => {
  const g = flat();
  g.dispatch({ kind: 'leverage', lev: 2500 });
  g.dispatch({ kind: 'stake', stake: 5 });
  g.dispatch({ kind: 'reset' });
  feed(g, g.state().now + 100, warmupSecondsFor(PRACTICE) + 2, () => PX0);
  assert.equal(g.state().leverage, 2500);
  assert.equal(g.state().stake, 5);
});

test('a COIN RUN session has no clock: no bell a tab left open could reach', () => {
  // It inherited FREE RUN's six-hour round, and a tab left open past it drew
  // the ladder's summary with the engine's out-of-the-way bank as a score.
  assert.ok(MONEY.ROUND_MS >= 365 * 24 * 60 * 60 * 1000);
  const g = flat();
  assert.ok(g.state().phaseEndT - g.state().now > 7 * 60 * 60 * 1000, 'well past seven hours');
});
