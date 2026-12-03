/**
 * Counters for diagnosing "it is lagging" without guessing.
 *
 * Three things look identical from outside and have nothing to do with each
 * other: a pause on the wall clock (which may only mean the tab was
 * backgrounded), a hole between exchange timestamps (a genuine gap in the
 * data), and a slow frame (the renderer). Reported separately, because the
 * fix for each is different and two of the three are not bugs.
 *
 * Read it from the console with `__hl.dump()`.
 *
 * The frame counters are aggregates on purpose — buckets and maxima, no
 * arrays and no allocation — because they are incremented inside the draw
 * loop and a diagnostic that costs frames cannot measure frames.
 */
type Diag = {
  ticks: number;
  maxWallGap: number;
  maxTickGap: number;
  wallOver2s: number;
  tickOver2s: number;
  /** Recent large pauses: [wall clock, exchange time]. */
  worst: [number, number][];
  lastTickT: number;
  /** Frames drawn, and how long each took the main thread. */
  frames: number;
  drawSum: number;
  drawMax: number;
  /** Gap between frames, bucketed: <20, <35, <60, <120, <400, >=400 ms. */
  gapBuckets: number[];
  gapMax: number;
  /** How long the page has spent hidden, where the browser stops animating. */
  hiddenMs: number;
  hiddenSince: number;
  /**
   * Ticks that arrived after the drawn edge had already passed their
   * timestamp, and by how much at worst.
   *
   * They are the one thing `GAME_DELAY_MS` exists to prevent, and on a direct
   * connection there were none. Through the relay they are a couple of percent
   * — the extra hop's tail jitter eats the budget — and each one used to add a
   * vertex inside the finished part of the line. They are now drawn at the
   * edge instead, so this counts how often that rescue fires rather than a
   * fault; a number climbing far past a few a minute means the link, not the
   * feed.
   */
  lateTicks: number;
  lateMaxMs: number;
  /**
   * Stalls worth explaining, kept across a reload (13 Nov 2026, asked for after a page froze for 20 s and was
   * reloaded, which cleared every counter above): a frame that came after more than 3 s with the page in view, a task
   * that held the main thread for over half a second, a call to the relay that failed and how long it ran. Newest
   * last, at most 40, in `localStorage['liq.diag.stalls']`.
   */
  stall(kind: 'frame' | 'longtask' | 'fetch' | 'feed', ms: number, what?: string): void;
  stalls(): { at: string; kind: string; ms: number; what?: string; visible: boolean; focus: boolean }[];
  note(wallGap: number, tickT: number): void;
  late(byMs: number): void;
  frame(gapMs: number, drawMs: number): void;
  dump(): unknown;
};

const GAP_EDGES = [20, 35, 60, 120, 400];

export const diag: Diag = {
  ticks: 0,
  maxWallGap: 0,
  maxTickGap: 0,
  wallOver2s: 0,
  tickOver2s: 0,
  worst: [],
  lastTickT: 0,
  frames: 0,
  drawSum: 0,
  drawMax: 0,
  gapBuckets: [0, 0, 0, 0, 0, 0],
  gapMax: 0,
  hiddenMs: 0,
  hiddenSince: 0,
  lateTicks: 0,
  lateMaxMs: 0,

  stall(kind, ms, what) {
    try {
      const all = this.stalls();
      all.push({ at: new Date().toISOString().slice(11, 23), kind, ms: Math.round(ms), what, visible: !document.hidden, focus: document.hasFocus() });
      localStorage.setItem('liq.diag.stalls', JSON.stringify(all.slice(-40)));
    } catch { /* private window or no storage: the counters above still work */ }
  },

  stalls() {
    try { return JSON.parse(localStorage.getItem('liq.diag.stalls') ?? '[]') as ReturnType<Diag['stalls']>; } catch { return []; }
  },

  late(byMs) {
    this.lateTicks += 1;
    if (byMs > this.lateMaxMs) this.lateMaxMs = byMs;
  },

  note(wallGap, tickT) {
    const tickGap = this.lastTickT ? tickT - this.lastTickT : 0;
    this.lastTickT = tickT;
    this.ticks += 1;
    if (this.ticks === 1) return; // the first gap would be measured from zero

    if (wallGap > this.maxWallGap) this.maxWallGap = wallGap;
    if (tickGap > this.maxTickGap) this.maxTickGap = tickGap;
    if (wallGap > 2000) this.wallOver2s += 1;
    if (tickGap > 2000) this.tickOver2s += 1;
    if (wallGap > 1500 || tickGap > 1500) {
      this.worst.push([wallGap, tickGap]);
      if (this.worst.length > 20) this.worst.shift();
    }
  },

  frame(gapMs, drawMs) {
    this.frames += 1;
    this.drawSum += drawMs;
    if (drawMs > this.drawMax) this.drawMax = drawMs;
    if (gapMs > this.gapMax) this.gapMax = gapMs;
    // A frame that took over 3 s to come with the page in view is a freeze, not a backgrounded tab.
    if (gapMs > 3000 && !document.hidden && !this.hiddenSince) this.stall('frame', gapMs);
    let i = 0;
    while (i < GAP_EDGES.length && gapMs >= GAP_EDGES[i]) i += 1;
    this.gapBuckets[i] += 1;
  },

  dump() {
    const hidden = this.hiddenMs + (this.hiddenSince ? performance.now() - this.hiddenSince : 0);
    const [b20, b35, b60, b120, b400, bSlow] = this.gapBuckets;
    return {
      // The renderer. `drawAvg` and `drawMax` are main-thread milliseconds
      // inside the chart's own draw; if these are small and frames are still
      // missing, the cost is not here.
      frames: this.frames,
      drawAvg: this.frames ? +(this.drawSum / this.frames).toFixed(2) : 0,
      drawMax: +this.drawMax.toFixed(2),
      // Frame spacing. A backgrounded tab lands almost everything in the last
      // bucket, which is the single most common cause of "it froze".
      frameGaps: { '<20ms': b20, '<35': b35, '<60': b60, '<120': b120, '<400': b400, '400+': bSlow },
      frameGapMax: +this.gapMax.toFixed(1),
      hiddenS: +(hidden / 1000).toFixed(1),
      ticks: this.ticks,
      maxWallGap: this.maxWallGap,
      maxTickGap: this.maxTickGap,
      wallOver2s: this.wallOver2s,
      tickOver2s: this.tickOver2s,
      // Ticks the delay budget did not cover, and the worst by how much. On a
      // direct exchange connection these were zero; through the relay a couple
      // of percent is normal and they are drawn at the edge rather than behind
      // it. Far more than a few a minute means the link.
      lateTicks: this.lateTicks,
      lateMaxMs: this.lateMaxMs,
      worst: this.worst,
      stalls: this.stalls(),
    };
  },
};

// Hidden time is tracked always, not only in dev: it is the first thing to
// rule out when the picture is reported as freezing, and the report comes from
// a built game.
if (typeof document !== 'undefined') {
  const onVisibility = () => {
    if (document.hidden) diag.hiddenSince = performance.now();
    else if (diag.hiddenSince) {
      diag.hiddenMs += performance.now() - diag.hiddenSince;
      diag.hiddenSince = 0;
    }
  };
  document.addEventListener('visibilitychange', onVisibility);
  if (document.hidden) diag.hiddenSince = performance.now();
  // Anything that held the main thread for over half a second, while the page was in view.
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) if (e.duration >= 500 && !document.hidden) diag.stall('longtask', e.duration);
    }).observe({ entryTypes: ['longtask'] });
  } catch { /* not every browser reports long tasks */ }
}

/*
 * Exposed in the built game as well as in dev, and that is the whole point of
 * it: the reports this answers arrive from production, and a diagnostic only
 * the developer's machine carries cannot answer them.
 *
 * It said "dev only: a global has no business in the built game" and was
 * wrong twice over. This file's own note upstairs says hidden time is tracked
 * in the built game because it is the first thing to rule out and the report
 * comes from the build — which was a claim about behaviour the code did not
 * have. And when the tick rate came off the feed badge, the detail was said to
 * have gone to `__hl.dump()`, which in production did not exist: a measurement
 * was removed from the screen and replaced with a pointer at nothing.
 *
 * The cost is one read-only global holding counters this file computes anyway.
 */
if (typeof window !== 'undefined') {
  (window as unknown as { __hl: Diag }).__hl = diag;
}
