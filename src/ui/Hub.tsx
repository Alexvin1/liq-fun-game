import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { LIQ_PER_USDC, MONEY, PRACTICE } from '../engine/config.ts';
import { leverageText, shownLeverage } from '../engine/fees.ts';
import { MATCH } from '../engine/config.ts';
import { openDeposit } from './Deposit.tsx';
import { purse, refreshPurse, watchPurse } from './purse.ts';
import { arenaClock, arenaStore, enterArena, useArenaLobby, useWinnings } from './arenaApi.ts';

/*
 * FLASH PERPS' hub, laid out as LIQ ARENA's lobby — 2 Nov 2026, on the owner's call ("make it as stylish as the
 * arena's"). Three columns on one floor line: the market bottom left, as the title lists its doors; the stage in the
 * middle — 25 seconds of the real $PUMP price replayed as a LONG with its liquidation line, and the market's numbers
 * under it, where the arena shows its gun; and bottom right the panel — what the trade is played for, as one switch,
 * a sentence, a line of facts and the green button with the enter key on it. Left and right move the switch, enter
 * starts, escape goes back. Test builds only, behind `ARENA`.
 */

export type HubMode = 'practice' | 'tournament';

type Run = {
  id: HubMode;
  name: string;
  blurb: string;
  what: string;
  go: string;
};

const PERPS_SHOWN = shownLeverage(PRACTICE.LEVERAGE_BY_ROUND?.[0] ?? 3000, PRACTICE.FEES);
const MONEY_SHOWN = shownLeverage(MONEY.LEVERAGE_CHOICES?.[0] ?? 3000, MONEY.FEES);
const [STAKE_MIN, STAKE_MAX] = MONEY.STAKE_RANGE ?? [1, 100];
/** The liquidation distance in basis points: one over the shown leverage. */
const bp = (shown: number) => {
  const v = 1e4 / shown;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} bp`;
};

/*
 * One way in — 3 Nov 2026, on the owner's call: FREE RUN is gone, and FREE is the stake slider's first stop in the
 * game itself, played for nothing with the wins shown as multiples. The panel says so and opens the game.
 */
const RUNS: Run[] = [
  {
    id: 'tournament', name: 'Flash perps',
    blurb: `Trade the real $PUMP price at 10,000x. Pick FREE on the stake to trade for nothing, or stake real USDC: a win is paid in USDC, and every dollar liquidated mints ${LIQ_PER_USDC} LIQ.`,
    what: `FREE, or $${STAKE_MIN}–$${STAKE_MAX} · USDC on Solana`,
    go: 'Trade',
  },
];

/*
 * Two ways in, listed down the left as PREDICTIONS lists CANDLES and UP/DOWN — 4 Nov 2026: FLASH PERPS, and since
 * 9 Nov ARENA, where TOURNAMENT (coming soon) stood: player against player, a match every hour.
 *
 * ARENA's page here is its lobby — 12 Nov 2026, asked for: the time to the next match, how many have registered and
 * the button that joins it stand on this page, with no card of their own over the game. Joined, a player stays
 * here; when the match is dealt the page opens it by itself, on the count before round one.
 */
type Pick = 'perps' | 'arena';
const PICKS: { id: Pick; name: string; line: (lev: string) => string }[] = [
  { id: 'perps', name: 'FLASH PERPS', line: (lev) => `$PUMP at ${lev} · real price, real time` },
  { id: 'arena', name: 'ARENA', line: () => 'player vs player · every hour' },
];
/**
 * FLASH PERPS is hidden, not deleted — 14 Nov 2026, on the owner's call: the site is tournaments only. With it off
 * this hub is the TOURNEY lobby alone; setting it back brings the FLASH PERPS page and its title door back.
 */
export const PERPS_LISTED = false;
const SHOWN_PICKS = PERPS_LISTED ? PICKS
  : PICKS.filter((x) => x.id === 'arena').map((x) => ({ ...x, name: 'TOURNEY', line: () => '10 rounds · playoff · final' }));
/** A tournament's hour as the lobby writes it. */
const hhmm = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function Hub({ onBack, onGo, notice, signedIn, onConnect }: {
  onBack: () => void;
  /** Signed in with a wallet: a TOURNEY entry is paid from the balance, so joining asks for one (14 Nov 2026). */
  signedIn: boolean;
  onConnect: () => void;
  onGo: (mode: HubMode) => void;
  /** A line from the menu about the last press — a refused sign-in, an unreachable relay. */
  notice?: string | null;
}) {
  const [sel, setSel] = useState(0);
  // The page looked at last is the page opened next, as PREDICTIONS remembers its own.
  const [pick, setPick] = useState<Pick>(() => (!PERPS_LISTED || arenaStore.get('liq.perps.pick') === 'arena' ? 'arena' : 'perps'));
  useEffect(() => arenaStore.set('liq.perps.pick', pick), [pick]);
  const lobby = useArenaLobby(pick === 'arena');
  // Back from a match that paid this player: the coins fly to the corners and they count up.
  useWinnings();
  const lv = lobby.v;
  const lm = lv?.match ?? null;
  const next = lv?.next ?? null;
  const running = !!lm && lm.phase !== 'done';
  const inMatch = running && !!lm?.me?.alive;
  // The slot has come while the match before it is still on: it starts when that one ends.
  const late = !!next && running && next.startAt - lobby.t <= 0;
  /*
   * Joined here, the match opens by itself: the one this player registered for, once it is dealt. Somebody who walked
   * here out of a match they are still in is not thrown back into it; the button offers it.
   */
  const joinedFor = useRef<number | null>(null);
  /** When Join was last pressed here: an answer asked before it, still showing no seat, does not undo it. */
  const joinedAt = useRef(0);
  useEffect(() => {
    if (!lv) return;
    if (lv.match && lv.match.phase !== 'done' && lv.match.me?.alive && joinedFor.current !== null && lv.match.startAt >= joinedFor.current) {
      joinedFor.current = null;
      enterArena();
      return;
    }
    if (lv.next.joined) {
      joinedFor.current = lv.next.startAt;
      // The game's code, fetched while the player waits.
      void import('./PerpsArena.tsx');
    } else if (Date.now() - joinedAt.current > 5_000) joinedFor.current = null;
  }, [lv]);
  const pur = useSyncExternalStore(watchPurse, purse);
  const entryUsd = next?.entry ?? MATCH.ENTRY_USD;
  // Short of the entry: the deposit window, not a refusal (the relay checks it again).
  const short = signedIn && pur.creditMicro !== null && pur.creditMicro < entryUsd * 1_000_000;
  const arenaGo = () => {
    if (inMatch) enterArena();
    else if (!next?.joined && !signedIn) onConnect();
    else if (!next?.joined && short) openDeposit();
    else if (lv && !next?.joined && !lobby.busy) {
      // Joined with nobody still playing the match on, the match starts at once (13 Nov 2026): straight into it.
      void lobby.join().then((r) => {
        void refreshPurse({ force: true });
        if (r?.match && r.match.phase !== 'done' && r.match.me?.alive) { enterArena(); return; }
        if (r?.next.joined) { joinedAt.current = Date.now(); joinedFor.current = r.next.startAt; }
      });
    }
  };
  const now = lv?.join === 'now';
  const m = RUNS[sel];
  const shown = m.id === 'practice' ? PERPS_SHOWN : MONEY_SHOWN;
  const lev = leverageText(shown);

  // The cabinet keys: left and right move the switch, enter starts, escape goes back.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (PERPS_LISTED) setPick((p) => (p === 'perps' ? 'arena' : 'perps'));
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        setSel((s) => (s + (e.key === 'ArrowRight' ? 1 : RUNS.length - 1)) % RUNS.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (pick === 'perps') onGo(RUNS[sel].id);
        else arenaGo();
      } else if (e.key === 'Escape') {
        onBack();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, pick, onGo, onBack, inMatch, lv, lobby.busy]);

  const back = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    onBack();
  };

  return (
    <div className={`ph-body${pick === 'arena' ? ' fg-body' : ''}`}>
      <h1 className="ph-sr">{PERPS_LISTED ? `FLASH PERPS — ${pick === 'perps' ? m.name : 'Arena'}` : 'TOURNEY'}</h1>
      <nav className="ph-menu" aria-label={PERPS_LISTED ? 'FLASH PERPS' : 'TOURNEY'}>
        <ul className="title-menu">
          {SHOWN_PICKS.map((x) => (
            <li key={x.id}>
              <button type="button" className={`title-item${pick === x.id ? ' on' : ''}`} aria-current={pick === x.id ? 'page' : undefined}
                onClick={() => (pick === x.id ? (x.id === 'perps' ? onGo(m.id) : arenaGo()) : setPick(x.id))}>
                <span className="title-mark" aria-hidden="true">&#9654;</span>
                <span className="title-item-name mono">{x.name}</span>
                <span className="title-item-line">{x.line(lev)}</span>
              </button>
            </li>
          ))}
          <li className="ph-back">
            <a className="title-item" href="/" onClick={back}>
              <span className="title-mark" aria-hidden="true">&#9664;</span>
              <span className="title-item-name mono">BACK</span>
              <span className="title-item-line">to the main screen</span>
            </a>
          </li>
        </ul>
      </nav>

      {pick === 'perps' ? (
        <>
        {/* UP/DOWN's stage: the leverage large in mint, what it means in chips, one line under it (4 Nov 2026, asked
            for in place of the replayed tape). */}
        <main className="ph-stage cd-hub-stage ud-hub-stage">
          <p className="ph-rules mono">flash perps · $PUMP · long or short</p>
          <div className="ud-hub-pay" aria-label={`${lev} leverage`}>
            <b>{lev}</b>
            <span className="mono">leverage · the real $PUMP price</span>
          </div>
          <div className="ud-hub-windows mono" aria-label="The terms">
            <span>{bp(shown)} to liquidation</span><span>LONG or SHORT</span><span>FREE–${STAKE_MAX}</span>
          </div>
          <p className="cd-board-note">A position lasts seconds: close it before the price moves {bp(shown)} against you. Every dollar liquidated mints {LIQ_PER_USDC} LIQ.</p>
        </main>

        <aside className="ph-panel" key={m.id}>
          <p className="ph-panel-tag mono">01 · $PUMP · {lev}</p>
          <h2 className="ph-panel-name">{m.name}</h2>
          <p className="ph-panel-blurb">{m.blurb}</p>
          <p className="ph-short">Trade $PUMP at {lev}, long or short. Close before a {bp(shown).replace(' ', '\u00a0')} move against you.</p>
          <p className="ph-what">{m.what}</p>
          {notice && <p className="ph-err mono" role="alert">{notice}</p>}
          <button type="button" className="ph-go" onClick={() => onGo(m.id)}>{m.go}<kbd>enter</kbd></button>
        </aside>
        </>
      ) : (
        <>
          {/* TOURNEY's lobby: the next tournament, one card, and how long to its start (14 Nov 2026, asked for — one an
              hour needs no more than one). */}
          <main className="ph-stage fg-stage">
            <div className={`fg-card fg-next${next?.joined ? ' me' : ''}`} style={{ '--c': '#ff6f86' } as React.CSSProperties}
              role="timer" aria-label={next ? `The next tournament, at ${hhmm(next.startAt)}` : 'The next tournament'}>
              {next?.joined && <span className="fg-in mono">you're in</span>}
              <span className="fg-next-tag mono">next tournament{next ? ` · ${hhmm(next.startAt)}` : ''}</span>
              <span className="fg-next-clock">{!next ? '—' : late ? 'soon' : arenaClock(next.startAt - lobby.t)}</span>
              <span className="fg-next-sub mono">{!next ? 'connecting…' : late ? 'starts when the one on now ends' : 'to the start'}</span>
              <span className="fg-card-foot mono">
                <span className="fg-win">${Math.floor(next?.pool ?? MATCH.PRIZE_USD).toLocaleString('en-US')}</span>
                <span className="fg-count">{next?.registered ?? 0} players</span>
              </span>
            </div>
          </main>
          <aside className="ph-panel fg-panel" key="arena" style={{ '--c': '#ffd36b' } as React.CSSProperties}>
            <p className="ph-panel-tag mono">TOURNEY · every hour · ${entryUsd} entry</p>
            <h2 className="ph-panel-name">Prize <em>${Math.floor(next?.pool ?? MATCH.PRIZE_USD).toLocaleString('en-US')}</em></h2>
            {/* Always one line here, so the panel keeps its height whatever it says. */}
            <p className={`fg-waiting${inMatch || next?.joined ? ' in' : ''}`} role="status"><i aria-hidden="true" />
              {lobby.failed ? <span>Reconnecting to the match server…</span>
                : inMatch && lm ? <span><b>You're in a match.</b> Round {lm.round} · {lm.alive} of {lm.total} left — go back to it.</span>
                : !next ? <span>Connecting…</span>
                : next.joined ? <span><b>You're in.</b> Stay on this page: the {hhmm(next.startAt)} tournament opens here by itself.</span>
                : <span>Starts {late ? 'when the one on now ends' : `at ${hhmm(next.startAt)}`} · ${entryUsd} entry · {next.registered} registered — join and stay on this page.</span>}
            </p>
            {lobby.notice && <p className="ph-err mono" role="alert">{lobby.notice}</p>}
            {inMatch ? (
              <button type="button" className="ph-go" onClick={arenaGo}>Back to the match<kbd>enter</kbd></button>
            ) : next?.joined ? (
              <button type="button" className="ph-go fg-leave" disabled={lobby.busy} onClick={() => { lobby.leave(); window.setTimeout(() => void refreshPurse({ force: true }), 800); }}>Leave · entry back</button>
            ) : (
              <button type="button" className="ph-go" disabled={lobby.busy || !lv} onClick={arenaGo}>{lobby.busy ? 'Joining…' : !signedIn ? 'Connect wallet' : short ? 'Deposit to play' : `${now ? 'Play now' : 'Join'} · $${entryUsd}`}<kbd>enter</kbd></button>
            )}
          </aside>
        </>
      )}
    </div>
  );
}
