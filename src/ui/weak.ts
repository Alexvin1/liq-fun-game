/**
 * The weak-connection strip's rule, shared by the game (`useGame`) and the
 * fly's page (`useFly`) so the two cannot come to disagree about what a weak
 * link is. The reasoning and the measurements are at `weakLink` in `useGame`.
 *
 * Two kinds of event feed it: a gap of more than `WEAK_GAP_MS` between quote
 * arrivals (the relay publishes every 200 ms), and a quote arriving more than
 * `WEAK_LATE_MS` after the chart has already drawn past its moment. Events
 * within `WEAK_MERGE_MS` are one hiccup, and the strip needs `WEAK_NEED`
 * hiccups inside `WEAK_WINDOW_MS`. Never while the tab is hidden.
 */
export const WEAK_LATE_MS = 250;
export const WEAK_GAP_MS = 800;
export const WEAK_MERGE_MS = 2_000;
export const WEAK_WINDOW_MS = 20_000;
export const WEAK_NEED = 3;

export function createWeakTracker() {
  let events: number[] = [];
  let last = 0;
  return {
    note(now = Date.now()) {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (now - last > WEAK_MERGE_MS) events.push(now);
      last = now;
    },
    /** A gap between two arrivals; the first quote and a tab just woken are not evidence. */
    gap(prevWall: number, wall: number) {
      const d = wall - prevWall;
      if (prevWall && d > WEAK_GAP_MS && d < 15_000) this.note(wall);
    },
    reset() { events = []; },
    /** Whether the strip should show now. */
    weak(now = Date.now()): boolean {
      events = events.filter((t) => now - t < WEAK_WINDOW_MS);
      return events.length >= WEAK_NEED;
    },
  };
}
