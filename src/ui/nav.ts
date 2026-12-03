/**
 * Moving between the title and LIQ ARENA without a reload — 29 Oct 2026, asked for as a quick way there and
 * back. `navigate` pushes the address and tells `App`, which swaps the screen in place, so the document — and
 * the music, the audio unlock, the decoded figures and the arena's code — carry across. The back button arrives
 * as a `popstate`, which `App` reads the same way.
 */
export const NAV_EVENT = 'liq:nav';

export const isArenaPath = (p: string) => p === '/trenches' || p === '/margin-call';

/**
 * CANDLES' screens — 3 Nov 2026: PREDICTIONS, the hub, and the game itself (one since FREE became a stake). Swapped in place like the arena; here rather
 * than in `Candles.tsx` so `App` can tell them apart without loading the game.
 */
export type CandlesView = 'hub' | 'play' | 'updown';
export const CANDLES_PATHS: Record<CandlesView, string> = {
  hub: '/predictions', play: '/candles', updown: '/updown',
};
export const candlesViewOf = (path: string): CandlesView | null =>
  (Object.keys(CANDLES_PATHS) as CandlesView[]).find((k) => CANDLES_PATHS[k] === path) ?? null;

export function navigate(path: string): void {
  if (location.pathname + location.search === path) return;
  history.pushState(null, '', path);
  window.dispatchEvent(new Event(NAV_EVENT));
}

/** The same, replacing the current entry: a game walked out of is not a place Back should lead to. */
export function replaceInPage(path: string): void {
  history.replaceState(null, '', path);
  window.dispatchEvent(new Event(NAV_EVENT));
}
