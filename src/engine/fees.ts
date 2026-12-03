/**
 * The fee model of a real-money mode, and the one rule that makes it honest:
 * the multiplier on the screen is the money that comes back.
 *
 * Adapted from Papertrade, which takes its cut in two places rather than as a
 * fee on notional, because at these leverages no fee on notional could be
 * borne:
 *
 *  - **A liquidation buffer.** The position dies before its margin is gone,
 *    `buffer` of the way in from the barrier. Kept as a share of the barrier
 *    rather than Papertrade's fixed 5 bp, which at 2000x is the whole distance
 *    and liquidates at the entry.
 *  - **A haircut on wins**, sized by the price move rather than the position:
 *    steepest on small moves, easing toward `1 - baseRate` as the move grows,
 *    then a flat `winFee` off what is left. Losses pay nothing extra.
 *
 * **The screen shows the net figure, on both sides.** Papertrade shows the raw
 * multiple and settles a smaller one, so at 10000x a screen reading 2x pays
 * 1.21x — a player who sees $1,000 of profit and is handed $210 has been told
 * something false. Here M is the payout itself:
 *
 *  - winning, M = 1 + the gain after the haircut and the fee;
 *  - losing, M falls from 1 to exactly 0 at the liquidation point, so the bar
 *    empties where the position actually dies rather than at 0.48 and then
 *    vanishing. A voluntary close at a loss pays this same M, so the buffer
 *    counts there too — otherwise the bar would read less than the close paid.
 *
 * The consequence worth saying out loud: on the way down the position behaves
 * like leverage L / (1 - buffer). At 2000x on screen with a 48% buffer it is
 * liquidated after a 2.6 bp move, which is the distance of 3,846x. The label
 * still names the notional, as every exchange's does; the bar names the truth.
 *
 * With `fees` null every function here is the plain game: M = 1 + move / b,
 * liquidation at the barrier.
 */

export type Fees = {
  /** Share of the barrier the liquidation is brought in by. 0.48 = Papertrade at 1000x. */
  buffer: number;
  /** A win is measured as if the exit were this much less favourable, as a share of price. */
  deadband: number;
  /** The most a win can keep is 1 - baseRate of its gain, before the fee. */
  baseRate: number;
  rateMultiplier: number;
  referenceNotional: number;
  positionMultiplier: number;
  /** Taken off the scaled gain of every winning close. */
  winFee: number;
};

/**
 * The leverage a player is shown — 18 Oct 2026, on the owner's call: one over
 * the liquidation distance, the leverage the position actually dies at. With
 * the 70% buffer the engine's 3000x liquidates after 1 bp, so the game says
 * 10000x; the win side is still paid at 3000x through the haircut. Without
 * fees it is the engine's own figure.
 */
export function shownLeverage(lev: number, fees: Fees | null): number {
  return fees ? Math.round(1 / liqDistance(1 / lev, fees)) : lev;
}

/**
 * A leverage as the player reads it: `10,000x`, `3,000x` — 19 Oct 2026, asked
 * for, because `10000x` beside `1000x` is a count of zeroes. Every shown
 * leverage goes through here, the posts and the link card included.
 */
export const leverageText = (lev: number): string => `${lev.toLocaleString('en-US')}x`;

/** How far the price can move against a position before it is liquidated, as a share. */
export function liqDistance(b: number, fees: Fees | null): number {
  return fees ? b * (1 - fees.buffer) : b;
}

/**
 * What one stake returns at a given price move, as a multiple — the number the
 * exit bar shows and the number a close pays.
 *
 * `move` is signed in the position's favour: positive is profit.
 */
export function payoutMultiple(move: number, b: number, fees: Fees | null): number {
  if (!fees) return 1 + move / b;
  if (move <= 0) return 1 + move / liqDistance(b, fees);
  const m = move - fees.deadband;
  if (m <= 0) return 1;
  const leverage = 1 / b;
  const scale = (1 - fees.baseRate)
    / (1 + 1 / (m * fees.rateMultiplier) + fees.referenceNotional / (1e6 * m * fees.positionMultiplier));
  return 1 + m * leverage * scale * (1 - fees.winFee);
}
