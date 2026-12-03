/**
 * The edge of the game world in feed time.
 *
 * Extracted as a pure function for the same reason `watchdog.ts` was: it is a
 * decision the whole game hangs off, it has awkward boundary cases, and it can
 * be tested without a browser.
 */
/**
 * How far behind the live feed the whole game runs, ms.
 *
 * Delaying only the drawing was incoherent: the entry marker appeared a second
 * after the click, and a position could be liquidated before the chart showed
 * the price reaching the barrier. The engine now consumes the same delayed
 * stream the chart draws, so what the player sees is what the game acts on —
 * they enter at the price under the dot, and liquidation lands exactly when
 * the line crosses the barrier.
 *
 * The delay is what makes the chart smooth at all: with a tick on both sides of
 * the edge the price *at* the edge is interpolated, so the picture moves
 * continuously instead of stepping 4-8 times a second. It is sized from the
 * measured arrival spread — see RENDER_DELAY notes in CLAUDE.md.
 *
 * Nothing about fairness changes: the player has no access to an undelayed
 * feed inside the game. Someone watching HYPE elsewhere would see a second
 * ahead of it, which does not matter for a local single-player prototype but
 * would for a leaderboard.
 *
 * **500 ms since 12 Oct 2026, from 1000.** The second was sized for
 * Hyperliquid's own book, whose quotes arrived with gaps of 1-3 s. The
 * five-venue average publishes on a fixed 200 ms timer, so only network jitter
 * is left to absorb: replayed through this file's own clock against 893 live
 * quotes, no late ticks and no held-then-stepped frames at 300 ms and above,
 * breaking only at the 200 ms cadence itself.
 *
 * **300 ms since 13 Oct 2026, on the owner's call, and the reason is bots.**
 * A client reading the relay's stream sees the market this far ahead of the
 * price a press fills at. Simulated on a live PUMP recording, the LP pool
 * against a bot that times its exits with that foresight went from about −1%
 * at 500 ms to +5% at 300 ms at 2000x. 300 ms is the lowest value the
 * replay above found clean; a phone's last mile may show the occasional
 * held-then-stepped frame.
 *
 * **400 ms, the same day**, after the owner noticed the chart stalling now
 * and then at 300: a compromise between a smooth picture and a narrow window
 * for bots. On the same PUMP simulation the LP against a 400 ms bot is +2.2%
 * at 2000x (+5.3% at 300, −1.0% at 500), +4.3% at 1000x and −1.2% at 3000x.
 *
 * **380 ms, after that — because foresight comes in whole quotes.** The
 * average is published every 200 ms (199-202 ms apart on the PUMP tape), so a
 * bot sees one quote ahead at any delay under about 398 ms and two from 400.
 * 300, 350 and 380 all measured +5.3% at 2000x; 400 fell to +2.2%. 380 keeps
 * the one-quote window with almost all of 400's room for a late tick, and
 * stays clear of two 199 ms gaps (398 ms). Do not round it up to 400.
 */
export const GAME_DELAY_MS = 380;

/** Offset easing, ms. Long: it tracks real clock skew, not per-packet jitter. */
export const CLOCK_TRACK_MS = 4_000;

/**
 * The edge of the game world in feed time: the moment the engine has advanced
 * to, and the right edge of the chart. One function so the two cannot drift.
 *
 * **It is allowed past the newest tick, and that is the point.** Clamping it
 * to the last message froze the whole picture whenever the feed went quiet for
 * longer than the delay — measured gaps run to 1005 ms at p99 and 2906 ms at
 * worst, so a one-second stall was a regular event and read as the chart
 * hanging. Carrying on is also honest: `bbo` fires when the top of book
 * changes, so no message means the price has not moved, and the flat segment
 * the chart draws to the edge is what actually happened.
 *
 * Only the lower clamp remains: a replay runs feed time far faster than the
 * wall clock, and a suspended tab resumes with a stale offset. Both would
 * otherwise leave the edge stranded minutes behind the data.
 */
export function gameEdge(nowPerf: number, offset: number, newestT: number): number {
  const raw = nowPerf + offset - GAME_DELAY_MS;
  return Math.max(newestT - GAME_DELAY_MS * 3, raw);
}

/**
 * One step of clock tracking: ease `offset` toward `target` over `dtMs`.
 *
 * `target` must be sampled **when a message arrives** (`tick.t - now`), never
 * recomputed between them. That is the whole content of this function, and it
 * is why it is a function rather than three lines inline.
 *
 * The edge advances at `1 + (target - offset) / CLOCK_TRACK_MS` per unit of
 * real time. So a target that decays on its own — as `newestT - now` does the
 * moment the feed goes quiet, at exactly 1 ms per ms — drags the whole picture
 * backwards in speed for as long as the silence lasts. Measured on 401 live
 * ticks that ran the scroll at 0.66 to 1.10 of real time, 6.1% of frames below
 * 0.9, in runs that matched the gaps. Held, it is 0.95 to 1.02 and nothing
 * below 0.9.
 */
export function trackClock(offset: number, target: number, dtMs: number): number {
  if (!offset) return target;
  return offset + (target - offset) * (1 - Math.exp(-dtMs / CLOCK_TRACK_MS));
}
