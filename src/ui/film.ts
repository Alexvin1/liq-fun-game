import { fromLedger } from './purse.ts';

/**
 * Development only: a screen set up to be filmed — 6 Nov 2026. `window.__film` gives the corners a balance and a
 * LIQ total as if signed in, and `tape` replays a recorded stretch as if it were live (the quotes before `from` as
 * history). PERPS then trades its stake on screen with the corners moving and the coins flying, and nothing is sent
 * to the relay. Never read in a production build.
 */
export type Film = { creditMicro: number; liq: number; stake?: number; tape?: { url: string; from: number } };

export function film(): Film | undefined {
  if (!import.meta.env.DEV) return undefined;
  return (window as unknown as { __film?: Film }).__film;
}

let seeded = false;
/** Put the film's balance in the purse, once. */
export function seedFilm() {
  const f = film();
  if (!f || seeded) return;
  seeded = true;
  fromLedger({ creditMicro: f.creditMicro, liq: f.liq }, null);
}
