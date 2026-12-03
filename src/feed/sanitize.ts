import type { Tick } from './types.ts';

/** A jump larger than this between neighbouring ticks is feed garbage. */
export const MAX_JUMP = 0.05;
/**
 * Beyond this pause the jump filter is not applied: after a long outage the
 * price was legitimately free to move far, and comparing against a stale tick
 * would block the feed forever.
 */
export const JUMP_FILTER_MAX_DT = 5_000;

/**
 * Garbage filter. The same one for live and for replay: tapes are recorded raw
 * and cleaned on the way into the game, so a recording and the live feed
 * travel identical paths.
 */
export function createSanitizer() {
  let last: Tick | null = null;

  return {
    /** Returns the tick if it is valid, otherwise null. */
    accept(t: number, px: number): Tick | null {
      if (!Number.isFinite(px) || px <= 0) return null;
      if (!Number.isFinite(t)) return null;
      if (last) {
        if (t < last.t) return null; // not monotonic — drop it
        const dt = t - last.t;
        if (dt <= JUMP_FILTER_MAX_DT && Math.abs(px - last.px) / last.px > MAX_JUMP) {
          return null;
        }
        if (t === last.t && px === last.px) return null; // duplicate
      }
      const tick: Tick = { t, px };
      last = tick;
      return tick;
    },
    get last() {
      return last;
    },
  };
}
