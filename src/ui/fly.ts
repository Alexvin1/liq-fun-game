/**
 * Coins flying to a corner: USDC to the right, LIQ to the left.
 *
 * A tiny event bus, so the thing that knows a win happened (the game's signal
 * walk) does not have to know where the corners are drawn, and the layer that
 * draws the coins does not have to know about trades.
 */
export type FlyTarget = 'usd' | 'liq';
/** `thrownAt` is the page clock at the throw; coin i lands at thrownAt + delay + FLY_MS + i·STAGGER_MS. */
export type Fly = { id: number; to: FlyTarget; amount: number; count: number; delay: number; thrownAt: number };

/** One coin's flight, and the gap between coins — shared by the layer that
 *  draws them and the corner that counts up, so the number climbs exactly
 *  while the coins land and each strike is heard as its coin arrives. */
export const FLY_MS = 520;
export const STAGGER_MS = 45;

/**
 * When a payout's coins leave: once the flash's figure has risen and come to
 * rest — 13 Oct 2026, asked for as "not at once, but when the number has
 * risen and stopped". `.eventflash.pays` in styles.css rises from 520 ms and
 * stops at 1400 ms; the coins leave from the figure 50 ms after that, and the
 * figure fades as they go. Change one and the other has to move with it.
 */
export const PAY_LAUNCH_MS = 1450;

/** How many coins a burst throws: bigger amounts throw more, within reason. */
export function coinsFor(to: FlyTarget, amount: number): number {
  const size = to === 'usd' ? amount / 1e6 : amount / 100;
  return Math.max(6, Math.min(16, Math.round(6 + Math.log2(1 + size) * 2)));
}

/** When the current burst to each corner lands: first coin, last coin. */
const windows: Record<FlyTarget, { start: number; end: number } | null> = { usd: null, liq: null };
export function landingWindow(to: FlyTarget): { start: number; end: number } | null {
  const w = windows[to];
  return w && w.end > performance.now() ? w : null;
}

let next = 1;
const subs = new Set<(f: Fly) => void>();

export function onFly(f: (f: Fly) => void): () => void {
  subs.add(f);
  return () => { subs.delete(f); };
}

/** `amount` is micro-USDC for `usd`, LIQ for `liq` — only used to size the burst. */
export function flyCoins(to: FlyTarget, amount: number, delayMs = 0): void {
  const count = coinsFor(to, amount);
  const now = performance.now();
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  // The window is recorded now, launch delay included, so the corner already
  // knows to hold its count while the figure is still rising.
  const at = now + delayMs + FLY_MS;
  windows[to] = reduced ? null : { start: at, end: at + (count - 1) * STAGGER_MS };
  const f = { id: next++, to, amount, count, delay: delayMs, thrownAt: now };
  for (const s of subs) s(f);
  // Every landing time is known now, so the strikes can be scheduled now —
  // ahead of the sound's output latency rather than behind it.
  const w = windows[to];
  if (w) {
    const times = Array.from({ length: count }, (_, i) => w.start + i * STAGGER_MS);
    for (const s of burstSubs) s(f, times);
  }
}

/** A burst's landing instants on the page clock, announced at the throw. */
const burstSubs = new Set<(f: Fly, landAt: number[]) => void>();
export function onBurst(f: (fly: Fly, landAt: number[]) => void): () => void {
  burstSubs.add(f);
  return () => { burstSubs.delete(f); };
}

/** Each coin that reaches its corner — the corner's bump. */
const landSubs = new Set<(f: Fly, index: number, count: number) => void>();
export function onLand(f: (fly: Fly, index: number, count: number) => void): () => void {
  landSubs.add(f);
  return () => { landSubs.delete(f); };
}
export function landed(fly: Fly, index: number, count: number): void {
  for (const s of landSubs) s(fly, index, count);
}
