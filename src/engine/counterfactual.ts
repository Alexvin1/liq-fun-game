import type { Dir } from './types.ts';

export type Counterfactual = {
  /** Best multiplier reachable in the round with a perfect entry and side. */
  bestM: number;
  bestDir: Dir | null;
  bestEntryT: number | null;
  bestExitT: number | null;
};

/**
 * The maximum M reachable in a round: every entry moment and both sides,
 * accounting for the fact that a position dies at the barrier and may not
 * survive to reach the peak.
 *
 * The honesty of this number is the only reason the between-rounds screen
 * teaches anything: it comes from the real price, not from a flattering guess.
 */
export function bestAchievable(t: number[], px: number[], b: number): Counterfactual {
  const n = px.length;
  const out: Counterfactual = { bestM: 1, bestDir: null, bestEntryT: null, bestExitT: null };
  if (n === 0 || b <= 0) return out;

  for (const dir of [1, -1] as Dir[]) {
    for (let i = 0; i < n; i++) {
      const pxE = px[i];
      for (let j = i + 1; j < n; j++) {
        const m = 1 + (dir * (px[j] - pxE)) / pxE / b;
        if (m <= 0) break; // liquidated — nothing further to see from this entry
        if (m > out.bestM) {
          out.bestM = m;
          out.bestDir = dir;
          out.bestEntryT = t[i];
          out.bestExitT = t[j];
        }
      }
    }
  }
  // Entering and closing immediately always yields exactly 1 — that is the
  // floor, not zero.
  if (out.bestDir === null && n > 0) {
    out.bestEntryT = t[0];
    out.bestExitT = t[0];
  }
  return out;
}
