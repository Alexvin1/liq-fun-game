import { createSanitizer } from './sanitize.ts';
import type { Tape } from './tape.ts';
import type { PriceFeed, Tick } from './types.ts';

export type ReplayOptions = {
  /** 1 / 4 / 16 */
  speed?: number;
  /** Start at this second of the tape. */
  startAtSec?: number;
  onEnd?: () => void;
};

/**
 * Plays back a recorded tape. Ticks carry their original timestamps, so the
 * engine's clock is identical at 1x and at 16x — only the wall-clock wait
 * changes.
 */
export function createReplayFeed(tape: Tape, opts: ReplayOptions = {}): PriceFeed {
  const speed = opts.speed ?? 1;
  const startAtSec = opts.startAtSec ?? 0;

  return {
    subscribe(cb: (tick: Tick) => void) {
      const sanitizer = createSanitizer();
      const ticks = tape.ticks;
      const t0 = ticks.length ? ticks[0][0] + startAtSec * 1000 : 0;
      let i = 0;
      while (i < ticks.length && ticks[i][0] < t0) i += 1;

      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const wallStart = Date.now();

      const pump = () => {
        if (stopped) return;
        const elapsedTape = (Date.now() - wallStart) * speed;
        while (i < ticks.length && ticks[i][0] - t0 <= elapsedTape) {
          const [t, px] = ticks[i];
          i += 1;
          const clean = sanitizer.accept(t, px);
          if (clean) cb(clean);
        }
        if (i >= ticks.length) {
          opts.onEnd?.();
          return;
        }
        const nextIn = (ticks[i][0] - t0 - elapsedTape) / speed;
        timer = setTimeout(pump, Math.max(0, Math.min(nextIn, 250)));
      };

      pump();

      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      };
    },
  };
}

/**
 * Synchronous walk over a tape — for calibration and tests, no timers.
 * The same sanitizer the game uses: calibration numbers describe the same
 * price the player will see.
 */
export function* iterateTape(tape: Tape, fromSec = 0): Generator<Tick> {
  const sanitizer = createSanitizer();
  const t0 = tape.ticks.length ? tape.ticks[0][0] + fromSec * 1000 : 0;
  for (const [t, px] of tape.ticks) {
    if (t < t0) continue;
    const clean = sanitizer.accept(t, px);
    if (clean) yield clean;
  }
}
