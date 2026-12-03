import { useCallback, useEffect, useRef, useState } from 'react';
import type { MatchView } from '../../server/match.ts';
import { authHeaders, payUrl } from './pay.ts';
import { navigate, replaceInPage } from './nav.ts';
import { diag } from './diag.ts';
import { flyCoins } from './fly.ts';
import { holdWinnings, releaseWinnings, winningsReady } from './purse.ts';

/*
 * What ARENA's lobby (the FLASH PERPS hub) and its match screen share: this browser's seat, the calls to the relay,
 * and the lobby's own view of the next match. Kept out of `PerpsArena.tsx` so the hub does not load the game to
 * show a countdown.
 */

export type ArenaView = MatchView;

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};
export const arenaStore = store;

/** This browser's seat: a random key kept in storage. The relay shows others only a hash of it. */
export function seatKey(): string {
  let k = store.get('liq.arena.key');
  if (!k || !/^[A-Za-z0-9-]{16,64}$/.test(k)) {
    k = (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g, '');
    store.set('liq.arena.key', k);
  }
  return k;
}

export async function arenaRelay<T>(method: 'GET' | 'POST', path: string, params: Record<string, string>, body?: string): Promise<T | { ok: false; reason: string }> {
  const url = payUrl(location.search, path, params);
  if (!url) return { ok: false, reason: 'no relay to play against' };
  try {
    const headers: Record<string, string> = method === 'POST' ? { ...(await authHeaders()) } : {};
    if (body !== undefined) headers['content-type'] = 'text/plain;charset=UTF-8';
    /*
     * A call that hears nothing is given up on — 13 Nov 2026, reported: a player who had joined the next match saw
     * `up next` stand past its time. The relay's log showed the match started on its slot with them in it and their
     * page asking nothing from 13:19:35 to 13:20:26: the poll loop waits for each answer before it asks again, a
     * request lost on the way never answers, and the page sat on its last answer while the clock ran on.
     */
    const ctl = new AbortController();
    const kill = window.setTimeout(() => ctl.abort(), 6_000);
    const began = performance.now();
    try {
      const res = await fetch(url, { method, cache: 'no-store', headers, body, signal: ctl.signal });
      return (await res.json().catch(() => null) as T | null) ?? { ok: false, reason: `the relay answered ${res.status}` };
    } catch (e) {
      // Recorded where it can be read after a reload: how long it ran and what the browser said.
      diag.stall('fetch', performance.now() - began, `${method} ${path} ${e instanceof Error ? e.name : 'error'}`);
      throw e;
    } finally { clearTimeout(kill); }
  } catch { return { ok: false, reason: 'could not reach the relay' }; }
}

export const arenaClock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
    : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/*
 * The lobby is the hub's ARENA page — 12 Nov 2026, asked for: the next match's time and the button that joins it
 * stand there, with no card of their own. The hub is a step of the title screen with no address, so the way back to
 * it from a match is a note left for the menu: it opens the hub on ARENA when it finds one.
 */
const LOBBY_NOTE = 'liq.hub.open';
const WIN_NOTE = 'liq.hub.win';
/**
 * Back to the lobby. `win` is what the match paid this player — a prize in micro-USDC and the LIQ a liquidation
 * earned — which the relay has already credited (14 Nov 2026, paid matches): it is held off the corner here and the
 * lobby throws the coins for it, so the balance counts up as they land.
 */
export function openArenaLobby(win: { micro: number; liq: number } = { micro: 0, liq: 0 }, where: 'arena' | 'fillgo' = 'arena'): void {
  try {
    sessionStorage.setItem(LOBBY_NOTE, where);
    if (win.micro > 0 || win.liq > 0) sessionStorage.setItem(WIN_NOTE, JSON.stringify(win)); else sessionStorage.removeItem(WIN_NOTE);
  } catch { /* private window: the title screen, then */ }
  holdWinnings(win.micro, win.liq);
  // The query rides along, as it does between the menu's screens: a development relay is named there.
  replaceInPage(`/${location.search}`);
}
/** Into the match from its lobby, the query kept. */
export const enterArena = () => navigate(`/arena${location.search}`);
function takeWin(peek = false): { micro: number; liq: number } {
  try {
    const raw = sessionStorage.getItem(WIN_NOTE);
    if (!peek) sessionStorage.removeItem(WIN_NOTE);
    const v = JSON.parse(raw ?? 'null') as { micro?: number; liq?: number } | null;
    const micro = Number(v?.micro), liq = Number(v?.liq);
    return { micro: Number.isFinite(micro) && micro > 0 ? micro : 0, liq: Number.isFinite(liq) && liq > 0 ? liq : 0 };
  } catch { return { micro: 0, liq: 0 }; }
}
/**
 * The lobby's half: a second after it is up, once the relay's balance holding the winnings is in (or four seconds
 * have passed), the coins fly — dollars to the balance, LIQ to its corner — and the hold is let go, so each corner
 * counts up as they land. The note is read once, so a reload afterwards is an ordinary lobby.
 */
export function useWinnings() {
  useEffect(() => {
    // Peeked here and taken when it fires, so a development double-mount does not lose it.
    const w = takeWin(true);
    if (!w.micro && !w.liq) return undefined;
    const began = Date.now();
    let id = 0;
    const fire = () => {
      if (!winningsReady() && Date.now() - began < 4_000) { id = window.setTimeout(fire, 150); return; }
      const got = takeWin();
      if (got.micro) flyCoins('usd', got.micro);
      if (got.liq) flyCoins('liq', got.liq, got.micro ? 350 : 0);
      releaseWinnings();
    };
    id = window.setTimeout(fire, 900);
    return () => clearTimeout(id);
  }, []);
}
/** Read by the menu as it mounts; `take` clears it, so a reload afterwards is an ordinary title screen. */
export function lobbyNote(take = false): 'arena' | 'fillgo' | null {
  try {
    const v = sessionStorage.getItem(LOBBY_NOTE);
    const on = v === 'arena' || v === 'fillgo' ? v : null;
    if (on && take) sessionStorage.removeItem(LOBBY_NOTE);
    return on;
  } catch { return null; }
}

/**
 * The lobby's view of ARENA: asked every two seconds, twice a second once the start is near, only while `on`.
 * `t` is the relay's match clock as this browser has it.
 */
export function useArenaLobby(on: boolean) {
  const [key] = useState(seatKey);
  const [v, setV] = useState<ArenaView | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const skew = useRef(0);
  const [, setTick] = useState(0);
  /** The line on screen is about the connection: the next answer that arrives takes it away (13 Nov 2026, reported as `could not reach the relay` left burning). */
  const netNotice = useRef(false);
  const poll = useCallback(async () => {
    const r = await arenaRelay<ArenaView>('GET', '/match/state', { key });
    if (!r.ok) { setFailed(true); return null; }
    skew.current = r.now - Date.now();
    setFailed(false);
    if (netNotice.current) { netNotice.current = false; setNotice(null); }
    setV(r);
    return r;
  }, [key]);
  useEffect(() => {
    if (!on) return;
    let dead = false, timer = 0, asking = false;
    const loop = async () => {
      if (asking) return;
      asking = true;
      let r: ArenaView | null = null;
      try { r = await poll(); } finally { asking = false; }
      if (dead) return;
      const soon = !!r && (r.next.startAt - r.now < 8_000 || (!!r.match && r.match.phase !== 'done' && r.match.round === 0));
      timer = window.setTimeout(loop, soon ? 500 : 2_000);
    };
    void loop();
    const id = setInterval(() => setTick((x) => x + 1), 250);
    // Back on the page after a while away — a tab put to sleep keeps no timers — it asks at once.
    const wake = () => { if (document.visibilityState === 'visible') { clearTimeout(timer); void loop(); } };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => { dead = true; clearTimeout(timer); clearInterval(id); document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake); };
  }, [on, poll]);
  const act = useCallback(async (path: '/match/join' | '/match/leave'): Promise<ArenaView | null> => {
    setBusy(true);
    const r = await arenaRelay<{ ok: true }>('POST', path, { key });
    setBusy(false);
    setNotice(r.ok ? null : r.reason);
    netNotice.current = !r.ok && r.reason === 'could not reach the relay';
    return poll();
  }, [key, poll]);
  return {
    v, failed, busy, notice, t: Date.now() + skew.current,
    join: () => act('/match/join'), leave: () => void act('/match/leave'),
  };
}
