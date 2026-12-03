import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MATCH } from '../engine/config.ts';
import { arenaRelay as relay, enterArena, seatKey, useWinnings } from './arenaApi.ts';
import { openDeposit } from './Deposit.tsx';
import { purse, refreshPurse, watchPurse } from './purse.ts';

/*
 * FILL & GO's lobby — 14 Nov 2026, on the owner's call, laid out as TOURNEY's (the hub): the rooms down the left as
 * the title's menu, the chosen room's seats in the middle, and on the right what it is and the button that takes a
 * seat. Four rooms of ten by entry: FREE, $1, $10, $100. The room starts the moment its tenth seat is taken, and the
 * page opens the match by itself. Ten rounds, no playoff, and the best balance after the tenth bell takes the pool
 * less our share.
 *
 * Asked every second while open (a page that stops asking is stood up by the relay). Paid since 14 Nov 2026: a seat
 * in a $1, $10 or $100 room takes its entry from the balance, given back if the seat is let go before the room
 * fills, and the winner's pool is credited after the match. The FREE room needs no wallet. Empty seats are taken
 * by the platform's bots, said to be bots.
 */
type Room = { entry: number; seated: number; bots?: number; size: number; me: boolean; pool: number };
type FillView = { ok: true; now: number; rooms: Room[]; playing: boolean };

const label = (e: number) => (e ? `$${e}` : 'FREE');

export function FillGo({ onBack, signedIn, onConnect }: { onBack: () => void; signedIn: boolean; onConnect: () => void }) {
  // Back from a match that paid: the coins fly to the corners and they count up.
  useWinnings();
  const pur = useSyncExternalStore(watchPurse, purse);
  const [key] = useState(seatKey);
  const [v, setV] = useState<FillView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [sel, setSel] = useState(0);
  const gone = useRef(false);
  /*
   * The match opens by itself only for a seat this page watched fill (16 Nov 2026, reported: back in the lobby out of a
   * match still on, the page threw the player straight back into it). Arriving while already playing, the panel offers
   * the match instead.
   */
  const sawSeat = useRef(false);
  /*
   * A Join pressed on this page counts as well (16 Nov 2026, reported: joining as the eighth or ninth, the room filled
   * before any answer showed the seat, and the panel offered `Back to the match` instead of opening it).
   */
  const joined = useRef(false);
  const kick = useRef<() => void>(() => {});
  const picked = useRef(false);

  // The rooms, every second: sequential, so a slow answer is never overtaken by the next question.
  useEffect(() => {
    let dead = false, timer = 0, asking = false;
    const ask = async () => {
      clearTimeout(timer);
      if (asking || dead) return;
      asking = true;
      const r = await relay<FillView>('GET', '/match/fill', { key });
      asking = false;
      if (dead) return;
      if (r.ok) {
        setFailed(false);
        setV(r);
        if (r.playing && (sawSeat.current || joined.current) && !gone.current) { gone.current = true; enterArena(); return; }
        sawSeat.current = !r.playing && r.rooms.some((x) => x.me);
        // Seated: the game's code, fetched while the room fills.
        if (r.rooms.some((x) => x.me)) void import('./PerpsArena.tsx');
      } else setFailed(true);
      timer = window.setTimeout(ask, 1_000);
    };
    kick.current = () => { void ask(); };
    const wake = () => { if (!document.hidden) void ask(); };
    document.addEventListener('visibilitychange', wake);
    void ask();
    return () => { dead = true; clearTimeout(timer); document.removeEventListener('visibilitychange', wake); };
  }, [key]);

  const rooms: Room[] = v?.rooms ?? MATCH.FILL_ENTRIES.map((e) => ({ entry: e, seated: 0, bots: 0, size: MATCH.FILL_SIZE, me: false, pool: 0 }));
  const seated = rooms.find((r) => r.me) ?? null;
  // The room the page opens on: the one this player sits in, once the first answer says so.
  useEffect(() => {
    if (picked.current || !v) return;
    picked.current = true;
    const i = v.rooms.findIndex((r) => r.me);
    if (i >= 0) setSel(i);
  }, [v]);
  const room = rooms[sel] ?? rooms[0]!;

  // A paid room asks for a wallet, and for the entry on the balance (the relay checks both again).
  const shortOf = (entry: number) => entry > 0 && pur.creditMicro !== null && pur.creditMicro < entry * 1_000_000;
  const join = useCallback(async (entry: number) => {
    if (entry > 0 && !signedIn) { onConnect(); return; }
    if (shortOf(entry)) { openDeposit(); return; }
    setBusy(true); setNotice(null);
    const r = await relay<{ ok: true }>('POST', '/match/fill/join', { key, entry: String(entry) });
    setBusy(false);
    if (!r.ok) setNotice(r.reason);
    else joined.current = true;
    // The entry left the balance (or came back, moving from a paid room): the corner says so.
    void refreshPurse({ force: true });
    kick.current();
  }, [key, signedIn, onConnect, pur.creditMicro]);
  const leave = useCallback(async () => {
    joined.current = false;
    setBusy(true); setNotice(null);
    await relay('POST', '/match/fill/leave', { key });
    setBusy(false);
    void refreshPurse({ force: true });
    kick.current();
  }, [key]);
  // Back gives the seat up: nobody is left sitting in a room they walked out of.
  const back = useCallback(() => { if (seated) void leave(); onBack(); }, [seated, leave, onBack]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : rooms.length - 1)) % rooms.length);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (playing) enterArena();
        else if (!busy) void (room.me ? leave() : join(room.entry));
      } else if (e.key === 'Escape') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const backLink = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    back();
  };

  const left = room.size - room.seated;
  const playing = !!v?.playing;
  return (
    <div className="ph-body fg-body">
      <h1 className="ph-sr">FILL &amp; GO — {label(room.entry)} room</h1>
      <nav className="ph-menu" aria-label="FILL & GO">
        <ul className="title-menu">
          <li>
            <button type="button" className="title-item on" aria-current="page" onClick={() => { if (!busy) void (room.me ? leave() : join(room.entry)); }}>
              <span className="title-mark" aria-hidden="true">&#9654;</span>
              <span className="title-item-name mono">FILL &amp; GO</span>
              <span className="title-item-line">rooms of ten · starts when full</span>
            </button>
          </li>
          <li className="ph-back">
            <a className="title-item" href="/" onClick={backLink}>
              <span className="title-mark" aria-hidden="true">&#9664;</span>
              <span className="title-item-name mono">BACK</span>
              <span className="title-item-line">to the main screen</span>
            </a>
          </li>
        </ul>
      </nav>

      {/* The rooms as cards, two by two, in the middle (14 Nov 2026, asked for): the entry, a ring of ten seats, the prize. */}
      <main className="ph-stage fg-stage">
        <div className="fg-cards" role="listbox" aria-label="Rooms">
          {rooms.map((r, i) => (
            <button key={r.entry} type="button" role="option" aria-selected={i === sel}
              className={`fg-card${i === sel ? ' on' : ''}${r.me ? ' me' : ''}`} style={{ '--c': tone(r.entry) } as React.CSSProperties}
              onClick={() => setSel(i)} aria-label={`${label(r.entry)} room, ${r.seated} of ${r.size} seated`}>
              {r.me && <span className="fg-in mono">you're in</span>}
              <span className="fg-card-top">
                <span className="fg-prize">
                  {r.entry > 0 && <span className="fg-prize-cap mono">prize pool</span>}
                  <span className="fg-entry">{r.entry ? `$${fullPool(r)}` : 'FREE'}</span>
                </span>
                <SeatRing n={r.seated} size={r.size} />
              </span>
              <span className="fg-card-foot mono">
                <span className={r.entry ? 'fg-cost' : 'fg-free'}>{r.entry ? `entry $${r.entry}` : 'practice'}</span>
                <span className="fg-count">{r.seated}/{r.size}</span>
              </span>
            </button>
          ))}
        </div>
        {failed && <p className="ma-lobby-line mono">reconnecting to the match server…</p>}
      </main>

      <aside className="ph-panel fg-panel" key={room.entry} style={{ '--c': tone(room.entry) } as React.CSSProperties}>
        <p className="ph-panel-tag mono">{room.entry ? `$${room.entry} entry · winner takes the pool less 10%` : 'no entry · no wallet · winner takes all'}</p>
        <h2 className="ph-panel-name">{room.entry ? <>Prize pool <em>${fullPool(room)}</em></> : 'Free room'}</h2>
        {/* The room filling up: ten seats, the taken ones lit, and how many are still free. */}
        <div className="fg-gauge" aria-label={`${room.seated} of ${room.size} seated`}>
          <div className="fg-gauge-bar">
            {Array.from({ length: room.size }, (_, k) => <i key={k} className={k < room.seated ? 'in' : ''} style={{ animationDelay: `${k * 40}ms` }} />)}
          </div>
          <div className="fg-gauge-line mono">
            <span><b>{room.seated}</b>/{room.size} players</span>
            <span>{left === 1 ? '1 seat left' : `${left} seats left`}</span>
          </div>
        </div>
        {/* Seated: told to stay, and that the match starts by itself when the room is full (14 Nov 2026, asked for back). */}
        {/* Always there, so the panel keeps its height when a seat is taken (14 Nov 2026: it grew and jumped). */}
        <p className={`fg-waiting${room.me || playing ? ' in' : ''}`} role="status"><i aria-hidden="true" />
          {playing ? <span><b>You're in a match.</b> It is still on — go back to it.</span>
            : room.me
            ? <span><b>You're in.</b> Waiting for {left === 1 ? '1 more player' : `${left} more players`} — stay on this page: the match starts by itself when the room is full.</span>
            : <span>Take a seat and stay on this page: the match starts by itself the moment the room is full.</span>}
        </p>
        {notice && <p className="ph-err mono" role="alert">{notice}</p>}
        {playing ? (
          <button type="button" className="ph-go" onClick={enterArena}>Back to the match<kbd>enter</kbd></button>
        ) : room.me ? (
          <button type="button" className="ph-go fg-leave" disabled={busy} onClick={() => void leave()}>{room.entry ? 'Leave · entry back' : 'Leave room'}</button>
        ) : (
          <button type="button" className="ph-go" disabled={busy || !v} onClick={() => void join(room.entry)}>
            {busy ? 'Joining…' : room.entry > 0 && !signedIn ? 'Connect wallet' : shortOf(room.entry) ? 'Deposit to play'
              : `${seated ? 'Move here' : 'Join'}${room.entry ? ` · $${room.entry}` : ''}`}<kbd>enter</kbd>
          </button>
        )}
      </aside>
    </div>
  );
}

/** A room's colour: FREE in the ink, $1 mint, $10 the brand, $100 gold. */
const tone = (e: number) => (e >= 100 ? '#ffd36b' : e >= 10 ? '#ff6f86' : e >= 1 ? '#7df0ce' : '#e7d6d6');
/** The prize pool as the room shows it: every seat's entry, in full (the winner is paid it less our 10%). */
const fullPool = (r: Room) => (r.entry * r.size).toLocaleString('en-US');

/** Ten seats round a ring, the taken ones lit in the room's colour. */
function SeatRing({ n, size }: { n: number; size: number }) {
  const r = 17, c = 2 * Math.PI * r, seg = c / size;
  const lit = Array.from({ length: n }, () => `${seg - 3} 3`).join(' ') + ` 0 ${c}`;
  return (
    <svg className="fg-ring" viewBox="0 0 44 44" aria-hidden="true">
      <circle cx="22" cy="22" r={r} className="fg-ring-bg" strokeDasharray={`${seg - 3} 3`} />
      {n > 0 && <circle cx="22" cy="22" r={r} className="fg-ring-on" strokeDasharray={lit} />}
      <text x="22" y="26" textAnchor="middle" className="fg-ring-n">{n}</text>
    </svg>
  );
}
