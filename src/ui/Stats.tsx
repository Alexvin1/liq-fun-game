import { useEffect, useState } from 'react';
import { parseFeedMode } from './useGame.ts';

/**
 * The public figures, live — 19 Oct 2026, asked for.
 *
 * Read from the relay's own `/stats?all=1`, the endpoint DefiLlama's adapters
 * read, so the page and the listing cannot disagree: every trade ever closed
 * (refunds left out), the pool's net on them, the liquidations and the LIQ
 * minted.
 * Asked again every five seconds while the page is open, which is also how
 * long the relay keeps the answer.
 *
 * Volume is the real money staked, PERPS and CANDLES together (3 Nov 2026,
 * on the owner's call) — not the notional, stake x leverage, that the adapters
 * report as `volumeUsd`. A CANDLES stake counts once the call is taken, even
 * if the game is later voided; FREE trades and games never reach the relay. House
 * fees add CANDLES' 2% of every stake. The pool figure is the LP's all-time
 * net on PERPS and CANDLES, which are against the same pool, after the house's
 * fees: positive when players have lost to it, negative when it has paid out.
 */
type Live = {
  stakedUsd: number; stakesUsd?: number; lpNetUsd: number; feesUsd: number;
  players: number; liqMinted: number;
  candles?: { feeUsd: number };
};

const POLL_MS = 5_000;

function statsUrl(search: string): string | null {
  const mode = parseFeedMode(search);
  if (mode.kind !== 'relay') return null;
  try { return new URL('/stats?all=1', mode.url.replace(/^ws/, 'http')).toString(); } catch { return null; }
}

const whole = (n: number) => Math.round(n).toLocaleString('en-US');
/** $84.09M, $12.4K, $930 — a volume is read by its size, not its cents. */
function compactUsd(n: number): string {
  const a = Math.abs(n);
  const f = a >= 1e9 ? `${(a / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e4 ? `${(a / 1e3).toFixed(1)}K` : whole(a);
  return `${n < 0 ? '−' : ''}$${f}`;
}
const signedUsd = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}$${whole(Math.abs(n))}`;

export function Stats({ onClose }: { onClose: () => void }) {
  const url = statsUrl(location.search);
  const [s, setS] = useState<Live | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!url) return;
    let live = true;
    const load = () => fetch(url)
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<Live>; })
      .then((j) => { if (live) { setS(j); setError(null); } })
      .catch((e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    void load();
    const id = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, POLL_MS);
    return () => { live = false; clearInterval(id); };
  }, [url]);

  // Bare figures under their names — 19 Oct 2026, on the owner's call: the
  // `live` line and the captions under each figure came off. The names are
  // written in the case they are read in (`LP PnL`), so nothing uppercases them.
  const tiles: { k: string; v: string; tone?: 'up' | 'down' | 'liq' }[] = s ? [
    // In pairs, the owner's order: size, money, outcomes.
    // A relay from before CANDLES answers without `stakesUsd`.
    { k: 'VOLUME', v: compactUsd(s.stakesUsd ?? s.stakedUsd) },
    // Accounts signed in at least once.
    { k: 'USERS', v: whole(s.players) },
    { k: 'LP PnL', v: signedUsd(s.lpNetUsd), tone: s.lpNetUsd >= 0 ? 'up' : 'down' },
    // The house's two fees — the win fee and its share of losses — as the
    // admin page sums them (`HOUSE_SQL`).
    { k: 'HOUSE FEES', v: compactUsd(s.feesUsd + (s.candles?.feeUsd ?? 0)) },
    { k: '$LIQ MINTED', v: whole(s.liqMinted), tone: 'liq' },
  ] : [];

  return (
    <div className="board stats">
      <button className="panel-close" onClick={onClose} aria-label="Close" title="Close">&#10005;</button>
      <h2 className="board-title mono">stats</h2>
      {!url && <p className="board-empty">No relay in this build, so nothing to count.</p>}
      {url && error && !s && <p className="signin-error">Could not load the figures — {error}</p>}
      {url && !error && !s && <p className="board-empty">Loading…</p>}
      {s && (
        <div className="stats-grid">
          {tiles.map((t) => (
            <div className={`stats-tile${t.tone ? ` ${t.tone}` : ''}`} key={t.k}>
              <span className="stats-k mono">{t.k}</span>
              <span className="stats-v mono">{t.v}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
