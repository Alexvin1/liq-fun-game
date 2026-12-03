import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CONFIG as LIVE } from '../src/engine/config.ts';

// These tests are about the mark, the barrier, the bell and the referee, not
// about when an order fills, so they pin the fill to the press. The delayed
// fill has tests of its own in fill.test.ts.
const CONFIG = { ...LIVE, FILL_DELAY_MS: 0 };
import { warmupSecondsFor } from '../src/engine/vol.ts';
import { createGame } from '../src/engine/game.ts';
import { feed, T0, PX0 } from './helpers.ts';

/*
 * This file used to also pin `ranks()`, the local best-score comparator, and
 * that went with `src/ui/records.ts` — a record nothing read any more. What is
 * left is the invariant the comparator rested on, and it outlives it: the
 * summary's `Out of money` heading, the `Eliminated` word in place of a figure
 * and the engine's own stop condition are all the same statement, so if the
 * two ever drift apart three things say different things about one session.
 */
test('the engine keeps elimination and balance consistent', () => {
  const g = createGame({ cfg: CONFIG, computeCounterfactual: false });
  // The warm-up this mode actually has. It used to feed `WARMUP_S`, which is
    // the adaptive one — 120 s against a scheduled 30 — so it landed somewhere
    // in the middle of round two by accident and only looked deliberate.
    let now = feed(g, T0, warmupSecondsFor(CONFIG) + 2, () => PX0) + 100;
  for (let r = 0; r < CONFIG.ROUNDS && g.state().phase === 'ROUND'; r++) {
    for (let e = 0; e < CONFIG.MAX_ENTRIES; e++) {
      g.dispatch({ kind: 'open', dir: 1 });
      // Half price: past any barrier, whatever σ happens to be. Aiming exactly
      // at `b` used to work and no longer does — under the realised estimator
      // this loop's own down-and-back move feeds the volatility estimate, so
      // the barrier runs away from the shot chasing it. What is being tested
      // here is elimination against balance, so the cleanest fix is to stop
      // depending on the barrier at all.
      g.dispatch({ kind: 'tick', t: now + 100, px: PX0 * 0.5 }); // liquidated
      now = feed(g, now + 200, 4.2, () => PX0);
      if (g.state().phase !== 'ROUND') break;
    }
    if (g.state().phase !== 'ROUND') break;
    now = feed(g, now + 100, 61, () => PX0);
    if (g.state().phase === 'INTERMISSION') now = feed(g, now + 100, 16, () => PX0) + 100;
  }
  const st = g.state();
  assert.ok(st.eliminated, 'losing every stake must end the session');
  assert.equal(st.eliminated, st.balance < CONFIG.STAKE,
    'eliminated must mean exactly "cannot cover a stake"');
});
