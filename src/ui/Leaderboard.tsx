import { useEffect, useState } from 'react';
import { session } from '../auth/supabase.ts';
import { fmtCoins } from './coins.ts';
import { boardUrl, fetchBoard, fetchRank, type BoardRow } from './leaderboard.ts';

/**
 * The high-score screen.
 *
 * Every figure here was recomputed by the relay from its own tape, out of
 * nothing but the direction and the two timestamps the player's browser sent
 * as they pressed. A balance the browser reported is a claim, and no claim is
 * stored — which is the only reason a public board is worth showing at all.
 *
 * **Ranked on coins: the total, not the best run.** One per dollar of profit,
 * summed over every complete tournament. A best-of board asks how good someone
 * once was; a total asks how much they have made, which is the question an
 * allocation gets settled from.
 *
 * Losing sessions subtract, and a negative total is shown as it is rather than
 * floored — a board that quietly clamps is one nobody can check against their
 * own history.
 */
/** How many places the board shows before it shows yours. */
const TOP = 100; // 14 Oct 2026, from 10

export function Leaderboard({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<BoardRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Where the player stands, when they are signed in and have finished a run. */
  const [mine, setMine] = useState<{ rank: number; row: BoardRow } | null>(null);
  const url = boardUrl(location.search);
  const me = session()?.userId ?? null;

  /*
   * Ten rows, and one more — 5 Sep 2026, on the owner's call.
   *
   * Fifty rows was a scroll through people nobody was looking for. The board
   * now shows the top ten, and if the player is signed in and not among them,
   * their own row sits underneath with their real place — 11th or 400th — so
   * the screen answers the two questions it is opened for: who is winning,
   * and where am I. The place comes from the server rather than from
   * counting, since the rows to count are the ones deliberately not fetched.
   */
  useEffect(() => {
    if (!url) return;
    let live = true;
    fetchBoard(url, TOP)
      .then((r) => { if (live) setRows(r); })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    if (me) void fetchRank(url, me).then((r) => { if (live) setMine(r); });
    return () => { live = false; };
  }, [url, me]);

  const inTop = !!me && !!rows?.some((r) => r.playerId === me);
  const tail = mine && !inTop && mine.rank > TOP ? mine : null;

  return (
    <div className="board">
      {/* The same cross the panels carry. It was a `back` button under the
          table, which on a full board is below the fold — the way out of a
          screen must not be something you have to scroll to find. */}
      <button className="panel-close" onClick={onClose} aria-label="Close" title="Close">
        &#10005;
      </button>
      <h2 className="board-title mono">leaderboard</h2>
      {/* Five lines of how the scoring works used to sit here. The menu line
          already says `coins from finished runs`, About says the rest, and a
          board is read, not studied — so it says what it is and stops. */}
      <p className="board-note">Top {TOP} by LIQ</p>

      {/*
        * No relay means no board, and saying so beats an empty table: with the
        * browser talking to the exchange directly, or replaying a tape, there
        * is nothing recording scores anywhere for this screen to show.
        */}
      {!url && <p className="board-empty">No scores are being recorded in this build.</p>}
      {url && error && <p className="signin-error">Could not load the board — {error}</p>}
      {url && !error && !rows && <p className="board-empty">Loading…</p>}
      {rows?.length === 0 && (
        <p className="board-empty">Nobody has earned LIQ yet. Be the first.</p>
      )}

      {rows && rows.length > 0 && (
        <ol className="board-list">
          {rows.map((r, i) => (
            <li
              key={r.playerId ?? `anon-${i}`}
              className={'board-row' + (r.playerId && r.playerId === me ? ' me' : '')}
            >
              <span className="board-rank mono">{i + 1}</span>
              <span className="board-who mono">{r.handle}</span>
              {/*
                * Coins, not the best run. A total can be negative — losing
                * sessions subtract — and it is shown as it is rather than
                * floored, because a board that quietly clamps is one nobody
                * can check against their own history.
                */}
              <span className="board-pnl board-liq mono">{fmtCoins(r.coins)}</span>
            </li>
          ))}
        </ol>
      )}
      {/* The viewer's own place, held under the list rather than at the end of
          a hundred rows, where nobody would scroll to find it. */}
      {rows && rows.length > 0 && tail && (
        <ol className="board-list board-mine">
          <li className="board-row me board-tail" key="me">
            <span className="board-rank mono">{tail.rank}</span>
            <span className="board-who mono">{tail.row.handle}</span>
            <span className="board-pnl board-liq mono">{fmtCoins(tail.row.coins)}</span>
          </li>
        </ol>
      )}

    </div>
  );
}
