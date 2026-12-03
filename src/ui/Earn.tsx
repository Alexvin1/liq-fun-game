import { useEffect, useState } from 'react';
import { EARN } from '../earn.ts';
import { coinsLabel, inviteLink } from '../tourney.ts';
import { authHeaders, payUrl } from './pay.ts';

/**
 * Join Team — test, 19 Oct 2026, in the title menu's place where TOURNAMENT
 * stood (the ticket page stays at `/tournament` for its holders). It was
 * EARN for an hour; JOIN TEAM on the owner's call, at half the fees, with the
 * top ten joining the team for life.
 *
 * A partner brings traders through their link — the link they copy here, or
 * the one riding on every liquidation they share — and is ranked by how many
 * of those traders hold 1,000 LIQ themselves. The ten at the top join the
 * team, 1% of all house fees each.
 *
 * Every figure is from `EARN` and the relay's `/earn`. **Nothing is paid
 * today**, and the page says so under the table: the numbers are counted,
 * the payout terms come before the first payout.
 */
type Me = { code: string; liq: number; invited: number; trading: number; qualified: number; rank: number | null };
type Row = { handle: string; invited: number; qualified: number };

const pct = (x: number) => `${+(x * 100).toFixed(1)}%`;

export function JoinTeam({ signedIn, onClose, onSignIn }: { signedIn: boolean; onClose: () => void; onSignIn: () => void }) {
  const [me, setMe] = useState<Me | null>(null);
  const [board, setBoard] = useState<Row[] | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const url = payUrl(location.search, '/earn');
    if (!url) { setBoard([]); return; }
    let live = true;
    (async () => {
      try {
        const r = await fetch(url, { cache: 'no-store', headers: await authHeaders() });
        const j = await r.json() as { board?: Row[]; me?: Me | null };
        if (!live) return;
        setBoard(Array.isArray(j.board) ? j.board : []);
        setMe(j.me ?? null);
      } catch { if (live) setBoard([]); }
    })();
    return () => { live = false; };
  }, [signedIn]);

  const link = me ? inviteLink(me.code, location.origin) : null;
  const copy = async () => {
    if (!link) return;
    let ok = false;
    try { await navigator.clipboard.writeText(link); ok = true; } catch { /* fall through */ }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = link; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1600); }
  };

  const holds = (me?.liq ?? 0) >= EARN.liqToJoin;

  return (
    <div className="board earn">
      <button className="panel-close" onClick={onClose} aria-label="Close" title="Close">&#10005;</button>
      <h2 className="board-title mono">join team</h2>
      <p className="earn-lede">
        Bring traders to liq.fun with your link. The top {EARN.top} join the liq.fun team, with
        lifetime payouts: <b className="mono">{pct(EARN.memberShare)}</b> of all house fees each.
      </p>

      {/* Where one dollar of fees goes, drawn to scale. */}
      <div className="earn-split" aria-label="Where every fee goes">
        <div className="earn-seg burn" style={{ flexGrow: EARN.burnShare }}><b className="mono">{pct(EARN.burnShare)}</b><span>buyback &amp; burn $LIQ</span></div>
        <div className="earn-seg house" style={{ flexGrow: EARN.houseShare }}><b className="mono">{pct(EARN.houseShare)}</b><span>liq.fun</span></div>
        <div className="earn-seg you" style={{ flexGrow: Math.max(EARN.teamShare, 0.16) }}><b className="mono">{pct(EARN.teamShare)}</b><span>team</span></div>
      </div>
      <p className="earn-split-note">of every house fee · the team is the top {EARN.top}, {pct(EARN.memberShare)} each</p>

      {me && link ? (
        <>
          <div className="invite earn-invite">
            <code className="invite-link mono">{link}</code>
            <button className="invite-copy mono" onClick={copy} type="button">{copied ? 'copied' : 'copy'}</button>
          </div>
          <div className="stats-grid earn-stats">
            <div className="stats-tile"><span className="stats-k mono">INVITED</span><span className="stats-v mono">{coinsLabel(me.invited)}</span></div>
            <div className="stats-tile"><span className="stats-k mono">TRADING</span><span className="stats-v mono">{coinsLabel(me.trading)}</span></div>
            <div className="stats-tile"><span className="stats-k mono">WITH {coinsLabel(EARN.liqToJoin)} LIQ</span><span className="stats-v mono">{coinsLabel(me.qualified)}</span></div>
            <div className={`stats-tile${me.rank !== null && me.rank <= EARN.top ? ' up' : ''}`}><span className="stats-k mono">YOUR PLACE</span><span className="stats-v mono">{me.rank === null ? '—' : `#${me.rank}`}</span></div>
          </div>
        </>
      ) : signedIn ? (
        <p className="board-empty">Loading…</p>
      ) : (
        <button className="btn earn-signin" onClick={onSignIn}>Connect wallet to get your link</button>
      )}

      <h3 className="earn-h mono">how it works</h3>
      <ol className="tasks">
        <li className={'task' + (holds ? ' done' : '')}>
          <span className="task-check mono" aria-hidden="true">{holds ? '✓' : 1}</span>
          <div className="task-body">
            <div className="task-row">
              <span className="task-name">Hold {coinsLabel(EARN.liqToJoin)} LIQ</span>
              {me && <span className="task-prog mono">{coinsLabel(me.liq)} / {coinsLabel(EARN.liqToJoin)}</span>}
            </div>
            <span className="task-note">earned by getting liquidated in COIN RUN — $10 of stakes</span>
          </div>
        </li>
        <li className="task">
          <span className="task-check mono" aria-hidden="true">2</span>
          <div className="task-body">
            <div className="task-row"><span className="task-name">Share your link</span></div>
            <span className="task-note">or a liquidation — every card you share carries it</span>
          </div>
        </li>
        <li className="task">
          <span className="task-check mono" aria-hidden="true">3</span>
          <div className="task-body">
            <div className="task-row"><span className="task-name">Bring traders</span></div>
            <span className="task-note">a friend counts once they hold {coinsLabel(EARN.liqToJoin)} LIQ too</span>
          </div>
        </li>
        <li className="task">
          <span className="task-check mono" aria-hidden="true">4</span>
          <div className="task-body">
            <div className="task-row"><span className="task-name">Make the top {EARN.top}</span></div>
            <span className="task-note">the {EARN.top} partners with the most friends holding {coinsLabel(EARN.liqToJoin)} LIQ join the team: {pct(EARN.memberShare)} of all house fees each, lifetime payouts in USDC</span>
          </div>
        </li>
      </ol>

      <h3 className="earn-h mono">top {EARN.top} · the team</h3>
      {board === null ? <p className="board-empty">Loading…</p> : board.length === 0 ? (
        <p className="board-empty">No friend has reached {coinsLabel(EARN.liqToJoin)} LIQ yet — all {EARN.top} places are open.</p>
      ) : (
        <ol className="earn-board">
          {board.map((r, i) => (
            <li key={r.handle}>
              <span className="earn-rank mono">{i + 1}</span>
              <span className="earn-handle mono">{r.handle}</span>
              <span className="earn-inv mono">{r.invited} in</span>
              <span className="earn-fees mono">{coinsLabel(r.qualified)}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="earn-note">
        Payouts are not live yet: what you see is counted now, and the payout terms will be
        published before the first one.
      </p>
    </div>
  );
}
