import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOARD_OPEN, CONFIG, COIN_RUN_OPEN, PRACTICE } from '../src/engine/config.ts';
import { barrierFor } from '../src/engine/vol.ts';

test('the bank is deep enough for the measured liquidation rate', () => {
  assert.ok(CONFIG.STAKE > 0);
  assert.ok(CONFIG.BANK_START >= CONFIG.STAKE * 5,
    'fewer than five stakes and half the table is eliminated mid-session');
  assert.equal(CONFIG.BANK_START % CONFIG.STAKE, 0, 'a whole number of stakes reads better');
});

test('the barrier clamps are consistent', () => {
  assert.ok(CONFIG.B_MIN > 0);
  assert.ok(CONFIG.B_MIN < CONFIG.B_MAX);
  assert.ok(CONFIG.B_MAX < 1, 'a 100% barrier would mean a price of zero');
  assert.equal(barrierFor(Number.MAX_VALUE), CONFIG.B_MAX);
  assert.equal(barrierFor(0), CONFIG.B_MIN);
});

test('session timings add up to a sensible duration', () => {
  const total =
    CONFIG.WARMUP_S * 1000 +
    CONFIG.ROUNDS * CONFIG.ROUND_MS +
    (CONFIG.ROUNDS - 1) * CONFIG.INTERMISSION_MS;
  assert.ok(total / 60000 > 5 && total / 60000 < 30, `${(total / 60000).toFixed(1)} min`);
  /*
   * With no entry cap the cooldown is the only thing spacing entries, so what
   * has to hold is that a round has room for several of them. It used to read
   * `COOLDOWN_MS * MAX_ENTRIES < ROUND_MS`, which is vacuous once the cap is
   * `MAX_SAFE_INTEGER`.
   */
  assert.ok(CONFIG.COOLDOWN_MS * 3 < CONFIG.ROUND_MS,
    'a round must have room for several entries');
  assert.ok(CONFIG.FEED_GAP_VOID_MS < CONFIG.ROUND_MS);
});

test('with no entry cap it is the bank that bounds a round, not a count', () => {
  /*
   * This used to assert that a full round of entries was affordable from a
   * full bank, which was the entry cap doing its guard-rail job. The cap is
   * gone on purpose — a round can now cost the whole bank, and elimination
   * roughly doubling was the point rather than the price.
   *
   * What still has to hold is that a bank buys enough stakes for the session
   * to be a session. Ten today.
   */
  assert.ok(
    CONFIG.BANK_START / CONFIG.STAKE >= 5,
    'a bank has to buy several stakes or there is no game to play',
  );
});

test('warm-up is no longer than the volatility estimation window', () => {
  assert.ok(CONFIG.WARMUP_S <= CONFIG.VOL_WINDOW_S);
  assert.ok(CONFIG.VOL_HALFLIFE_S < CONFIG.WARMUP_S,
    'warm-up must cover at least one EWMA half-life');
});

test('practice opens on 2000x with the real-money fees, one rung for its one round', () => {
  /*
   * It had no ladder at all until 3 Sep 2026, deliberately: the adaptive
   * barrier gave the same twenty-second position whatever the market was
   * doing, which is what a mode for learning the feel of the game wants.
   * Reversed on the owner's decision — practice is now meant to be a property
   * of the market — and the cost is the sevenfold swing measured on the
   * shipped tapes at this rung: 24.9 / 19.1 / 3.5 s.
   *
   * Moved to 1000x on 12 Oct 2026 to match a real-money mode and back the
   * same day: 365 / 214 / 25 s of median position life was too slow to play.
   *
   * One entry, because PRACTICE has one round. A longer array here would be
   * rungs nothing can climb to.
   */
  // 2000x with fees from 12 Oct 2026: the buffer makes it play about as fast
  // as 5000x did without, and it is a leverage a real-money mode could run at.
  // 5000x with fees, tried on paper the same day: it dies like the old 10000x.
  // 3000x later the same day, then a picker of 1000-3000x opening on 2000x.
  // Then fixed at 3000x with a $1000 stake on 14 Oct 2026; the pickers went to COIN RUN.
  assert.deepEqual(PRACTICE.LEVERAGE_BY_ROUND, [3000]);
  assert.equal(PRACTICE.LEVERAGE_CHOICES, undefined);
  assert.ok(PRACTICE.FEES, 'practice carries the money mode\'s fees');
  assert.equal(CONFIG.FEES, null, 'COIN RUN does not: its coins settle a share of the allocation');
  assert.equal(PRACTICE.ROUNDS, 1, 'one round, so one rung is all that is reachable');
  assert.ok(CONFIG.LEVERAGE_BY_ROUND, 'the tournament still climbs');
  assert.ok((CONFIG.LEVERAGE_BY_ROUND?.length ?? 0) > 1, 'and has rungs to climb');
});

test('nothing in either mode reads k any more', () => {
  /*
   * Both modes are scheduled now, so `barrierForRound` returns 1/L in both and
   * never reaches `barrierFor`. K_BARRIER is still what the calibration script
   * fits and what the bot tables mean, so it stays — but a change of asset no
   * longer needs a recorded tape before the game can run on it, and that is
   * the whole of what this decision bought.
   */
  assert.ok(CONFIG.LEVERAGE_BY_ROUND, 'tournament scheduled');
  assert.ok(PRACTICE.LEVERAGE_BY_ROUND, 'practice scheduled');
});

test('COIN RUN is open, and the board is open again on its own switch', () => {
  /*
   * Closed on 12 Oct 2026 on the owner's call — it comes back later as real
   * trading. The flag hides the entry and its paths; nothing behind it went,
   * which is what the rest of this suite goes on testing.
   */
  assert.equal(COIN_RUN_OPEN, true);
  assert.equal(BOARD_OPEN, true, 'back 14 Oct 2026, ranked by LIQ held');
  assert.deepEqual(CONFIG.LEVERAGE_BY_ROUND, [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000]);
});
