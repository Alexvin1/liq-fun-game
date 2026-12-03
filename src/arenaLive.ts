/**
 * Whether this build carries LIQ ARENA — 2 Nov 2026. The public copy (About,
 * Terms, the crawler pages, llms.txt) says how the arena mints LIQ only where
 * the arena exists: the test builds. In the browser Vite defines `__ARENA__`;
 * in Node — the build writing the crawler HTML, or the relay writing llms.txt —
 * the build flags are read from the environment, and the relay has neither.
 */
declare const __ARENA__: boolean | undefined;

/**
 * LIQ ARENA is hidden — 3 Nov 2026, on the owner's call, "hide it for now, do not delete it": off the title screen
 * and out of the public copy, while its code, its build and its addresses stay. Setting this back is the whole of
 * showing it again.
 */
export const ARENA_LISTED = false;

export const ARENA_LIVE: boolean = ARENA_LISTED && (
  (typeof __ARENA__ !== 'undefined' && __ARENA__ === true)
  || (typeof process !== 'undefined' && !!process.env && (process.env.VITE_TRENCHES === '1' || process.env.VITE_MARGINCALL === '1')));
