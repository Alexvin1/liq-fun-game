import { parseFeedMode } from './useGame.ts';

/**
 * One row of the public board.
 *
 * Deliberately not the same shape as the server's internal record: `handle` is
 * derived on the box from the identity provider's display string, and the
 * email behind it never crosses the wire. See `publicHandle` in
 * `server/store.ts` for why that derivation lives there and not here.
 */
export type BoardRow = {
  playerId: string | null;
  handle: string;
  /** One per dollar of profit, summed over every complete tournament. */
  coins: number;
  sessions: number;
  /** The best single session behind that total. */
  best: number;
  closedAt: number;
};

/**
 * Where to ask, derived from the feed rather than configured twice.
 *
 * The board and the feed are served by the same process, so a second
 * environment variable would only be a way for the two to disagree. `wss://`
 * becomes `https://` and `ws://` becomes `http://`, which is the whole of the
 * translation.
 *
 * `null` means there is no relay — the browser is talking to the exchange
 * directly or replaying a tape, and in both cases no scores are being recorded
 * anywhere for a board to show.
 */
export function boardUrl(search: string): string | null {
  const mode = parseFeedMode(search);
  if (mode.kind !== 'relay') return null;
  try {
    return new URL('/leaderboard', mode.url.replace(/^ws/, 'http')).toString();
  } catch {
    return null;
  }
}

/**
 * Fetch the board.
 *
 * No caching and no retry. It is a screen the player opened on purpose, so a
 * failure should be visible immediately rather than papered over with a stale
 * copy — and the fix for a failure is to press back and try again, which costs
 * one request.
 */
export async function fetchBoard(url: string, limit = 50): Promise<BoardRow[]> {
  const res = await fetch(`${url}?limit=${limit}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`the board answered ${res.status}`);
  const rows = (await res.json()) as BoardRow[];
  if (!Array.isArray(rows)) throw new Error('the board answered something else');
  return rows;
}

/**
 * One player's place, with their row, for the line under the top ten.
 *
 * `null` when the ask fails or they have no finished run here — then there is
 * simply no eleventh row, which is also what a signed-out board shows.
 */
export async function fetchRank(
  boardUrl: string,
  playerId: string,
): Promise<{ rank: number; row: BoardRow } | null> {
  try {
    const url = new URL('/rank', boardUrl);
    url.searchParams.set('player', playerId);
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const j = (await res.json()) as { rank?: number; row?: BoardRow } | null;
    if (!j || typeof j.rank !== 'number' || !j.row) return null;
    return { rank: j.rank, row: j.row };
  } catch {
    return null;
  }
}

/**
 * One player's own total.
 *
 * Same origin and same freshness rules as the board — it is the same number,
 * reached by id rather than by rank. `null` when there is no relay to ask or
 * the ask fails: the corner then shows nothing rather than a zero it cannot
 * stand behind.
 */
export async function fetchCoins(
  boardUrl: string,
  playerId: string,
): Promise<{ coins: number; sessions: number } | null> {
  try {
    const url = new URL('/coins', boardUrl);
    url.searchParams.set('player', playerId);
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const j = (await res.json()) as { coins?: number; sessions?: number };
    if (typeof j.coins !== 'number') return null;
    return { coins: j.coins, sessions: Number(j.sessions ?? 0) };
  } catch {
    return null;
  }
}
