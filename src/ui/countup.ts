import { useEffect, useRef, useState } from 'react';
import { landingWindow, type FlyTarget } from './fly.ts';

/**
 * A number that counts up to its target rather than jumping, the way the
 * COIN RUN collection always did — and drops straight to a lower one, since a
 * stake leaving is not an event worth animating (see the balance-settle note
 * in CLAUDE.md). `null` passes through.
 *
 * Eased (`1 - (1-f)^3`), on animation frames, and skipped under reduced
 * motion, where the number simply lands.
 */
export function useCountUp(target: number | null, ms = 1400, corner?: FlyTarget): number | null {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (target === null || shown === null || target <= shown
      || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setShown(target);
      from.current = target;
      return undefined;
    }
    /*
     * When coins are flying to this corner, the count waits for the first to
     * land and finishes with the last, so number, coins and strikes are one
     * event. Otherwise it starts now over `ms`.
     */
    const w = corner ? landingWindow(corner) : null;
    const start = w ? w.start : performance.now();
    const dur = w ? Math.max(200, w.end - w.start + 120) : ms;
    const a = shown;
    let raf = 0;
    const step = (now: number) => {
      if (now < start) { raf = requestAnimationFrame(step); return; }
      const f = Math.min(1, (now - start) / dur);
      const e = 1 - (1 - f) ** 3;
      setShown(a + (target - a) * e);
      if (f < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // `shown` is read at the start of each run only, deliberately.
  }, [target, ms, corner]);
  return shown;
}
