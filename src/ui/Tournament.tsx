import { useEffect, useRef, useState } from 'react';
import type { AuthSession } from '../auth/supabase.ts';
import { shortAddress } from '../auth/address.ts';
import { TOURNEY, X_URL, coinsLabel, inviteLink, shortCoins } from '../tourney.ts';
import { claimTicket, fetchTourney, type TourneyStatus } from './tourney.ts';

/**
 * The announced tournament: two tasks, one button, and a ticket.
 *
 * A panel rather than a page of prose, asked for in those terms on 9 Sep
 * 2026. What it shows is where this player stands against the two
 * conditions — coins on the balance, friends invited who hold the same — and
 * the button under them comes alive only when both hold. Pressing it asks
 * the relay for a ticket; the relay decides, inside a transaction, and the
 * ticket that comes back is drawn in the game's own style and kept: a player
 * who holds one opens straight onto it.
 *
 * Signed out there is nothing to measure, so the button signs in instead,
 * and the panel comes back here afterwards rather than to the title.
 */
export function Tournament({ who, onClose, onSignIn }: {
  who: AuthSession | null;
  onClose: () => void;
  onSignIn: () => void;
}) {
  const [st, setSt] = useState<TourneyStatus | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let live = true;
    setError(null);
    fetchTourney()
      .then((r) => { if (live) setSt(r); })
      .catch((e) => { if (live) { setSt(null); setError(e instanceof Error ? e.message : String(e)); } });
    return () => { live = false; };
  }, [who?.userId]);

  const threshold = st?.threshold ?? TOURNEY.coins;
  const friends = st?.friends ?? TOURNEY.friends;
  const prize = st?.prize ?? TOURNEY.prize;
  const cap = st?.cap ?? TOURNEY.tickets;
  const signedIn = !!who && !!st?.signedIn;
  const coinsDone = signedIn && (st?.coins ?? 0) >= threshold;
  const friendsDone = signedIn && (st?.qualified ?? 0) >= friends;
  const ready = coinsDone && friendsDone;
  const link = st?.code ? inviteLink(st.code, location.origin) : null;

  const claim = async () => {
    if (claiming) return;
    setClaiming(true);
    setError(null);
    const r = await claimTicket();
    setClaiming(false);
    if (!r.ok) { setError(r.reason); return; }
    setFresh(true);
    setSt((s) => (s ? { ...s, ticket: { no: r.no, at: r.at } } : s));
  };

  /*
   * Copy by the API where the page is allowed it, and by the old command
   * where it is not; the label says "copied" only when one of them reported
   * success. Both are refused under automation and ordinary in a real
   * browser, which is the same limit the pairing screen's copy button has.
   */
  const copy = async () => {
    if (!link) return;
    let ok = false;
    try { await navigator.clipboard.writeText(link); ok = true; } catch { /* fall through */ }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = link;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
    }
    if (ok) { setCopied(true); setTimeout(() => setCopied(false), 1600); }
  };

  const ticket = st?.ticket ?? null;

  return (
    <div className="board tourney">
      <button className="panel-close" onClick={onClose} aria-label="Close" title="Close">
        &#10005;
      </button>
      <h2 className="board-title mono">tournament</h2>
      <p className="tourney-prize">
        <span className="tourney-prize-n mono">{prize}</span>
        <span className="tourney-prize-sub">prize pool · free entry · date to be announced</span>
        {/* The limit is the one number said everywhere: tickets that will
            ever exist, and how many of them are gone. */}
        <span className="tourney-cap mono">
          {coinsLabel(cap)} tickets only
          {st && st.issued > 0 ? ` · ${coinsLabel(Math.max(0, cap - st.issued))} left` : ''}
        </span>
      </p>

      {ticket ? (
        <TicketView no={ticket.no} holder={who?.address ?? null} prize={prize} fresh={fresh} />
      ) : (
        <>
          <ol className="tasks">
            <Task
              done={coinsDone}
              n={1}
              name={`Hold ${shortCoins(threshold)} LIQ`}
              note="earned from liquidations in COIN RUN"
              progress={signedIn ? `${coinsLabel(st?.coins ?? 0)} / ${coinsLabel(threshold)}` : null}
              fill={signedIn ? Math.min(1, (st?.coins ?? 0) / threshold) : 0}
            />
            <Task
              done={friendsDone}
              n={2}
              name={`Invite ${friends} friends`}
              note={
                signedIn && st
                  ? `${st.invited} invited · ${st.qualified} count · a friend counts with ${shortCoins(threshold)} LIQ`
                  : `a friend counts once they hold ${shortCoins(threshold)} LIQ too`
              }
              progress={signedIn ? `${st?.qualified ?? 0} / ${friends}` : null}
              fill={signedIn ? Math.min(1, (st?.qualified ?? 0) / friends) : 0}
            >
              {signedIn && link && (
                <div className="invite">
                  <code className="invite-link mono">{link}</code>
                  <button className="invite-copy mono" onClick={copy} type="button">
                    {copied ? 'copied' : 'copy'}
                  </button>
                </div>
              )}
            </Task>
          </ol>

          {st === undefined && !error && <p className="board-empty">Loading…</p>}
          {st === null && !error && (
            <p className="board-empty">Nothing is being counted in this build.</p>
          )}
          {error && <p className="signin-error">{error}</p>}

          {/*
            * Signed in and still asking the relay: the ticket button, disabled,
            * rather than `Sign in to take part` for the second before the
            * answer lands (13 Oct 2026, reported as a sign-in button flashing
            * at somebody already signed in). The sign-in button is for a
            * browser with no session, or one the relay did not accept.
            */}
          {!signedIn && !(who && st === undefined) ? (
            <button className="btn ticket-btn" onClick={onSignIn} type="button">
              Sign in to take part
            </button>
          ) : (
            <button className="btn ticket-btn" onClick={claim} disabled={!ready || claiming} type="button">
              {claiming ? 'Issuing…' : 'Get your ticket'}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function Task({ done, n, name, note, progress, fill, children }: {
  done: boolean; n: number; name: string; note: string;
  progress: string | null; fill: number; children?: React.ReactNode;
}) {
  return (
    <li className={'task' + (done ? ' done' : '')}>
      <span className="task-check mono" aria-hidden="true">{done ? '✓' : n}</span>
      <div className="task-body">
        <div className="task-row">
          <span className="task-name">{name}</span>
          {progress && <span className="task-prog mono">{progress}</span>}
        </div>
        <div className="task-bar"><div className="task-fill" style={{ width: `${fill * 100}%` }} /></div>
        <span className="task-note">{note}</span>
        {children}
      </div>
    </li>
  );
}

/**
 * The ticket, in the game's own treatment: the panel's dark, the brand's
 * pink, the mono face, a perforation between stub and body. `fresh` is the
 * one just issued, which arrives with a wash and a pop; a ticket opened
 * later simply sits there, since the moment has passed.
 */
function TicketView({ no, holder, prize, fresh }: {
  no: number; holder: string | null; prize: string; fresh: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div className={'ticket-wrap' + (fresh ? ' fresh' : '')}>
      {fresh && <div className="ticket-wash" aria-hidden="true" />}
      <div className="ticket" ref={ref} role="img" aria-label={`Tournament ticket number ${no}`}>
        <div className="ticket-body">
          <div className="ticket-top">
            <span className="ticket-brand mono">liq.fun</span>
            <span className="ticket-kind mono">TOURNAMENT</span>
          </div>
          <div className="ticket-no mono">№ {String(no).padStart(6, '0')}</div>
          <div className="ticket-prize">{prize} prize pool</div>
          <div className="ticket-meta mono">
            <span>{holder ? shortAddress(holder) : 'holder'}</span>
            <span>one of {coinsLabel(TOURNEY.tickets)} · date TBA</span>
          </div>
        </div>
        <div className="ticket-stub">
          <span className="ticket-stub-text mono">ADMIT ONE</span>
        </div>
      </div>
      <p className="ticket-line">
        {fresh ? 'You are in.' : 'Your ticket.'} Follow{' '}
        <a className="ticket-x" href={X_URL} target="_blank" rel="noopener noreferrer">liq.fun on X</a>
        {' '}so you do not miss the start.
      </p>
    </div>
  );
}
