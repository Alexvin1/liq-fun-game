/**
 * Coins: one for every dollar of profit, summed over every tournament a player
 * has finished.
 *
 * Its own module because three screens format it — the corner, the board, and
 * the end of a session — and `parts.tsx` cannot be one of them: it renders the
 * corner, so a page or a menu importing back from it closes a cycle, and an
 * import cycle in a bundled build is a blank screen rather than a warning.
 * This file imports nothing.
 */

/**
 * A total can be negative, because a losing session subtracts. It is written
 * with its sign rather than floored: a number that quietly clamps is one
 * nobody can check against their own history.
 */
export function fmtCoins(n: number): string {
  const rounded = Math.round(n);
  const sign = rounded < 0 ? '−' : '';
  return `${sign}${Math.abs(rounded).toLocaleString('en-US')}`;
}

/**
 * The last total we were told, per account.
 *
 * The corner used to fall back to the player's name while the figure was in
 * flight, so every reload flashed an email address and then replaced it with a
 * number — reported as exactly that. Remembering the last one shows something
 * true immediately and corrects it when the server answers, which is what a
 * balance anywhere else does.
 *
 * It is a display cache and nothing more: the server is the only authority on
 * this number, and a stale one is visible for the length of one request.
 */
const KEY = 'liq.coins';

export function cachedCoins(playerId: string): number | null {
  try {
    const raw = localStorage.getItem(`${KEY}.${playerId}`);
    if (raw === null) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

export function cacheCoins(playerId: string, coins: number): void {
  try {
    localStorage.setItem(`${KEY}.${playerId}`, String(coins));
  } catch {
    /* private mode: the corner just waits for the request instead */
  }
}

/**
 * What the corner is currently showing.
 *
 * The corner used to own this number outright, which was fine while the only
 * thing that could change it was a request finishing. Collecting at the end of
 * a session drives it from the other side of the screen, so it moved out here:
 * one value, the corner subscribes to it, and the summary animates it. A
 * second copy of a number that is being animated is a number that ends up
 * disagreeing with itself.
 *
 * `null` means unknown rather than zero — no relay, a failed request, or
 * nobody signed in — and the corner draws that as a dash rather than as a
 * total it cannot stand behind.
 *
 * It lives for the length of the page. The server is still the only authority:
 * this is what is on screen, `cacheCoins` is what survives a reload, and the
 * next answer from `/coins` overwrites both.
 */
let shown: number | null = null;
const watchers = new Set<() => void>();

export function coinsShown(): number | null {
  return shown;
}

export function showCoins(n: number | null): void {
  if (n === shown) return;
  shown = n;
  for (const w of watchers) w();
}

/** Subscribe in the shape `useSyncExternalStore` wants. */
export function watchCoins(onChange: () => void): () => void {
  watchers.add(onChange);
  return () => { watchers.delete(onChange); };
}

/**
 * Freeze the figure against anything but the animation.
 *
 * The relay has already scored the session by the time the summary is on
 * screen — `bye` goes with the last round — so a request finishing here would
 * jump the corner straight to the new total and there would be nothing left to
 * collect. Held, the corner keeps the total the session started with until the
 * collection walks it up to the same number by hand.
 */
let held = false;

export function holdCoins(on: boolean): void {
  if (on === held) return;
  held = on;
  // Watchers are told, because the corner reads this to know whether coins are
  // landing on it. Without the notification it would keep whatever it happened
  // to see on the last frame — and the last frame of a collection is the one
  // that lands the total, which is exactly the wrong one to be stuck on.
  for (const w of watchers) w();
}

export function coinsHeld(): boolean {
  return held;
}
