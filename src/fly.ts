/**
 * The fly's numbers, read by the fly itself (`scripts/fly/host.ts`) and by its
 * page (`src/ui/Fly.tsx`), so the two cannot describe different flies.
 *
 * Chosen 22 Oct 2026, on the owner's call, from a backtest of five tempers on
 * 37 minutes of recorded $PUMP (20 runs each, the brain's measured MN9 answers
 * drawn per taste level). Every one lost; closing on the first contrary
 * signal lost slowest — 12 cents in every dollar staked and 12% of trades
 * liquidated, against 28 cents and 38% for closing on the second, which is
 * what the fly ran with for an afternoon. A $1 stake on a $1,000 bank is the
 * owner's, so one life lasts most of a day rather than under an hour.
 */
export const FLY = {
  bank: 1000,
  stake: 1,
  /** Contrary signals in a row that close a position. */
  closeAfter: 1,
  /** MN9 rate, Hz: above `longHz` the fly buys, under `shortHz` it sells. */
  longHz: 50,
  shortHz: 16,
  /** The taste: sugar when the last second rose, bitter when it fell. */
  lookbackMs: 1000,
  tasteBp: 0.5,
  sweetBase: 90,
  sweetMax: 150,
  bitterMax: 200,
  /** Of brain time, per decision. */
  windowMs: 200,
} as const;
