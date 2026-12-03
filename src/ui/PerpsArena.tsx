import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { MATCH } from '../engine/config.ts';
import { bracketPath, liqPrice, multiple } from '../engine/match.ts';
import { priceAt } from '../engine/candles.ts';
import type { GameState, Signal } from '../engine/types.ts';
import type { MatchCount, MatchPos, MatchView } from '../../server/match.ts';
import { DEFAULT_COIN } from '../feed/hyperliquid.ts';
import { createSound, soundEnabled } from '../audio/sound.ts';
import { GridFloor } from './GridFloor.tsx';
import { Chart, type ChartAvatar } from './Chart.tsx';
import { avatarUrl } from './avatar.ts';
import { Corners, EventFlash, FeedBadge, fmtMoney } from './parts.tsx';
import { WinSparks } from './WinSparks.tsx';
import { Confetti } from './Confetti.tsx';
import { trackClock } from './edge.ts';
import { usePumpFeed } from './pumpFeed.ts';
import { navigate, replaceInPage } from './nav.ts';
import { LiqLaugh } from './LiqLaugh.tsx';
import { arenaClock as clock, arenaRelay as relay, arenaStore as store, openArenaLobby, seatKey } from './arenaApi.ts';
import type { FlashEvent } from './useGame.ts';
import type { MenuPage } from './pages.tsx';

/*
 * ARENA — FLASH PERPS player against player, 9 Nov 2026, on the owner's brief. A match every hour on the relay
 * (`server/match.ts`): a group stage on the old ten-round ladder, 1,000x up to 10,000x, a playoff and a final of
 * up to ten, the first five of it paid. The chart is FLASH PERPS' own, with the others in your room drawn on it as discs at their entries; your
 * position is drawn as a PERPS position, and its button is PERPS' exit bar.
 *
 * This screen is a match and nothing else (12 Nov 2026): the lobby — the next match's time and the button that
 * joins it — is the FLASH PERPS hub's ARENA page (`Hub.tsx`), and with no match this player is in, this screen
 * sends them there.
 *
 * Free while it is tested: the browser keeps a secret key that is its seat, so no sign-in is needed, and nothing
 * here moves money. The relay decides everything; this screen asks it twice a second and draws what it says.
 */

type View = MatchView;
const onPage = (id: MenuPage) => (id === 'blog' ? location.assign('/blog') : replaceInPage(`/${id}`));
const lev = (x: number) => `${x.toLocaleString('en-US')}x`;
const pct = (f: number) => (f >= 1 ? 'MAX' : `${Math.round(f * 100)}%`);
/** Two characters for a disc: a wallet's first two, a guest's tag. */
const initials = (name: string) => (name.startsWith('guest ') ? name.slice(6, 8) : name.replace(/^0x/, '').slice(0, 2));
const hueOf = (pid: string) => [...pid].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
/** A name short enough for the plate: a wallet's first four, a guest's tag. */
const tag = (name: string) => (name.includes('...') ? name.split('...')[0]! : name.replace(/^guest /, ''));
/** A player's face (`avatar.ts`): drawn from their id, the same for a bot as for a person. */
const Face = ({ pid }: { pid: string }) => <img className="ma-face" src={avatarUrl(pid)} alt="" width={22} height={22} />;

export default function PerpsArena({ relayUrl }: { relayUrl: string }) {
  const { quotes, offset, target, feed, edgeNow, weakLink } = usePumpFeed(relayUrl);
  const key = useMemo(seatKey, []);
  useEffect(() => { document.title = 'ARENA · FLASH PERPS · liq.fun'; }, []);
  const [v, setV] = useState<View | null>(null);
  const vRef = useRef<View | null>(null);
  /** The relay's match clock less ours, for the lobby's countdown before a price has arrived. */
  const skew = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimer = useRef(0);
  const [frac, setFrac] = useState(() => {
    const f = Number(store.get('liq.arena.frac'));
    return MATCH.FRACTIONS.includes(f) ? f : 0.5;
  });
  useEffect(() => store.set('liq.arena.frac', String(frac)), [frac]);
  /** Gone to the lobby: nothing more is asked or drawn here. */
  const left = useRef(false);
  /** The round whose gong has been struck, so the count's clock and the relay's answer do not both strike it. */
  const gong = useRef(-1);
  /**
   * What the match paid this player, carried to the lobby where the coins fly for it (14 Nov 2026, paid matches: the
   * relay has credited it by then): the prize their place took, micro-USDC, and the LIQ a liquidation earned.
   */
  const prizeRef = useRef(0);
  const liqRef = useRef(0);
  const fails = useRef(0);
  /** The match server has stopped answering: what is on screen is the last thing it said. */
  const [offline, setOffline] = useState(false);
  // Back to the lobby the match came from: a FILL & GO room's, or TOURNEY's.
  const toLobby = useCallback(() => { if (left.current) return; left.current = true; openArenaLobby({ micro: prizeRef.current, liq: liqRef.current }, vRef.current?.match?.kind === 'fillgo' ? 'fillgo' : 'arena'); }, []);
  const [flash, setFlash] = useState<FlashEvent | null>(null);
  const [flashText, setFlashText] = useState<string | undefined>(undefined);
  const [, setTick] = useState(0);
  /** Development only: `__arenaParty()` throws the winner's confetti without a match being won. */
  const [party, setParty] = useState(0);
  const sigs = useRef<Signal[]>([]);
  /** The room's positions that have just closed, kept on the chart for their ending to play. */
  const gone = useRef<(ChartAvatar & { until: number })[]>([]);
  const seq = useRef(0);
  /** Rival positions seen to end on screen already (`pid:at`): the relay's word on them, a poll later, is not played again. */
  const ended = useRef<Set<string>>(new Set());
  /*
   * The screen moves first — 10 Nov 2026, reported as closes and liquidations arriving late. Waiting for the relay
   * cost two trips (the press, then the answer that shows it) on a long path: half a second and more. So a press opens
   * or closes here at once, at the price on screen, and a liquidation is caught here quote by quote, as the relay
   * catches it; the relay is told when the press was made and fills it then (`pressed` in `server/match.ts`), and
   * its next answer replaces what was guessed. `opened` is a position the relay has not shown yet; `shut` one it still
   * shows that has ended here; `announced` the entry times whose end has been flashed, so it is not flashed twice.
   */
  const opened = useRef<{ pos: MatchPos; since: number } | null>(null);
  /**
   * An open on its way — 12 Nov 2026, asked for as FLASH PERPS has it: pressed at `at`, it fills `ENTRY_FILL_MS`
   * later at the price then, here and on the relay alike. The pressed button drains over the wait; nothing is drawn
   * on the chart until the fill, since the entry is not known before it.
   */
  const filling = useRef<{ dir: 1 | -1; frac: number; at: number; fillAt: number; id: number } | null>(null);
  const shut = useRef<{ posAt: number; value: number; since: number } | null>(null);
  const announced = useRef<number[]>([]);
  const coolLocal = useRef(0);
  const checked = useRef<{ posAt: number; t: number } | null>(null);
  /** One position, by its entry time, whichever side stamped it: the relay may fill a press up to its lookback back. */
  const samePos = (a: number, b: number) => Math.abs(a - b) <= MATCH.LOOKBACK_MS + 400;
  /** Your position as it stands on this screen: the relay's, unless it has ended here, or one opened here first. */
  const myPos = useCallback((): MatchPos | null => {
    const sp = vRef.current?.match?.me?.pos ?? null;
    const sh = shut.current;
    if (sp && sh && samePos(sp.at, sh.posAt)) return null;
    if (sp) return sp;
    const op = opened.current?.pos ?? null;
    if (op && sh && samePos(op.at, sh.posAt)) return null;
    return op;
  }, []);

  const now = useCallback(() => (quotes.current.length ? edgeNow() : Date.now() + skew.current), [edgeNow, quotes]);

  // Sound: the trading game's own.
  const sound = useMemo(() => createSound(), []);
  const [soundOn, setSoundOn] = useState(soundEnabled);
  useEffect(() => {
    const unlock = () => sound.resume();
    if (navigator.userActivation?.hasBeenActive) sound.resume();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); sound.close(); };
  }, [sound]);

  /** A position's end, flashed and heard once whichever side saw it first. */
  const announce = useCallback((posAt: number | null, m: number, value: number, left = Infinity) => {
    if (posAt !== null) {
      if (announced.current.some((x) => samePos(x, posAt))) return;
      announced.current = [...announced.current.slice(-8), posAt];
    }
    const n = ++seq.current;
    if (m <= 0) {
      // The game's klaxon on every liquidation, the last of the balance included (19 Nov 2026, reported: with Liq's
      // laugh silent, the final one had no sound at all). Liq laughs on the out card after it.
      sound.liquidate(false);
      sigs.current = [...sigs.current.slice(-4), { seq: n, kind: 'liquidated' } as Signal];
      // The one that takes the whole balance has no flash (19 Nov 2026, asked for): the out card comes up at once under
      // the klaxon, and its own heading is the word.
      if (left >= MATCH.MIN_BALANCE) setFlash({ kind: 'liquidated', seq: n });
    } else if (m > 1) {
      sound.lock(Math.max(0.01, value - value / m));
      // The multiple the close made, as before (13 Nov 2026, asked for back from the money figures).
      setFlashText(`${m.toFixed(2)}x`);
      setFlash({ kind: 'win', banked: value, seq: n });
    } else {
      sound.cutLoss();
      setFlash({ kind: 'loss', banked: value, danger: Math.max(0, Math.min(1, 1 - m)), seq: n, label: `${m.toFixed(2)}x` });
    }
  }, [sound]);

  /** What changed for this player between two answers: a close, a liquidation, the bell, a new round, the cut. */
  const react = useCallback((prev: View | null, next: View) => {
    const a = prev?.match, b = next.match;
    if (!b || !b.me) return;
    const pm = a?.id === b.id ? a.me : null;
    const last = b.me.last;
    if (last && last.kind !== 'open' && (!pm?.last || pm.last.at !== last.at || pm.last.kind !== last.kind)) {
      // The end of the position the last answer showed, or of one opened here that the relay never got to show.
      const posAt = pm?.pos?.at ?? opened.current?.pos.at ?? null;
      announce(posAt, last.kind === 'liq' ? 0 : last.m, last.value, b.me.balance);
    }
    if (a?.id === b.id && b.phase === 'round' && (a.phase !== 'round' || a.round !== b.round)) {
      // Already struck on the count's own clock, when the last digit went.
      if (gong.current !== b.round) sound.roundStart();
      gong.current = b.round;
    }
    /*
     * The others in the room, heard and seen as you are (9 Nov 2026, asked for): a new position pops in with a small
     * blip, a liquidation blows its marker apart with a short klaxon, a win sends a ring off it with a coin, a loss a
     * small thud. Judged between two answers, so only within one match and one room; the bell's closes are silent,
     * the round's end being its own sound. At most two of their sounds an answer, the loudest news first.
     */
    if (a?.id === b.id && a.phase === 'round' && b.me.alive) {
      const before = new Map(a.room.map((s) => [s.pid, s]));
      const heard: { rank: number; play: () => void }[] = [];
      for (const s of b.room) {
        if (s.me) continue;
        const p = before.get(s.pid);
        if (!p) continue;
        if (s.pos && p.pos?.at !== s.pos.at) heard.push({ rank: 2, play: () => sound.rival('open', s.pos!.dir) });
        const l = s.last;
        if (p.pos && l && l.kind !== 'open' && l.kind !== 'bell' && l.at !== p.last?.at) {
          const result = l.kind === 'liq' ? 'liq' : l.m > 1 ? 'won' : 'lost';
          // On the chart the ending is the multiple, or `liq` for a liquidation (13 Nov 2026, asked for).
          // Already seen to be liquidated on screen, as the price crossed it: nothing more to play.
          if (ended.current.has(`${s.pid}:${p.pos.at}`)) continue;
          gone.current.push({
            key: `${s.pid}:${p.pos.at}`, tEntry: p.pos.at, pxEntry: p.pos.entry, dir: p.pos.dir,
            label: initials(s.name), hue: hueOf(s.pid), seed: s.pid, result, text: result === 'liq' ? 'liq' : `${l.m.toFixed(2)}x`, until: Date.now() + 1_500,
          });
          heard.push({ rank: result === 'liq' ? 4 : result === 'won' ? 3 : 1, play: () => sound.rival(result, p.pos!.dir) });
        }
      }
      heard.sort((x, y) => y.rank - x.rank).slice(0, 2).forEach((h, i) => setTimeout(h.play, i * 90));
    }
    if (pm?.alive && !b.me.alive) {
      // Out at a bell that is counted: the count says so when it reaches your room, not before. Out in the middle
      // of a round is a liquidation on the whole balance, heard already as the position ended.
      if (!b.count && b.phase !== 'round') sound.liquidate(true);
    }
    // FILL & GO has one winner and the rest lost (16 Nov 2026, reported: third place got the party): the jackpot is
    // the winner's there; in TOURNEY everybody who sees the card hears it.
    if (a?.id === b.id && a.phase !== 'done' && b.phase === 'done' && b.winner
      && (b.kind !== 'fillgo' || (b.me?.alive && b.me.place === 1))) sound.jackpot();
  }, [sound, announce]);

  // Ask the relay: twice a second in a match, every two seconds in the lobby.
  const poll = useCallback(async () => {
    if (left.current) return;
    const r = await relay<View>('GET', '/match/state', { key });
    if (left.current) return;
    if (!r.ok) {
      // Nothing to show and nobody answering: the lobby says so. With a match on screen it is said over it, so a
      // clock that has run out on stale figures is not taken for a match that did not start (13 Nov 2026, reported).
      if (++fails.current >= 3 && !vRef.current) toLobby();
      else if (fails.current >= 2) setOffline(true);
      return;
    }
    fails.current = 0;
    setOffline(false);
    /*
     * This screen is a match — 12 Nov 2026, asked for: the time to the next one and the button that joins it are the
     * lobby's (the FLASH PERPS hub), with no card of their own here. So with no match this player is in, the lobby
     * opens. A result still on screen stays until it is closed, whatever has started since.
     */
    if (!r.match?.me) {
      const was = vRef.current?.match;
      if (!(was?.me && was.phase === 'done')) toLobby();
      return;
    }
    skew.current = r.now - Date.now();
    react(vRef.current, r);
    vRef.current = r;
    // The relay has caught up with what was done here: its answer stands from now on.
    const sp = r.match?.me?.pos ?? null;
    const t0 = Date.now();
    if (opened.current && (sp || t0 - opened.current.since > 3_000)) opened.current = null;
    // The relay shows the position: the order is filled. And a page reloaded mid-wait takes the order up again.
    if (sp) filling.current = null;
    const sf = r.match?.me?.pending ?? null;
    if (sf && !sp && !filling.current && !opened.current && sf.fillAt > r.now) filling.current = { ...sf, id: sf.at };
    if (shut.current && ((!sp && !opened.current) || (sp && !samePos(sp.at, shut.current.posAt)) || t0 - shut.current.since > 3_000)) shut.current = null;
    setV(r);
  }, [key, react, toLobby]);
  useEffect(() => {
    let dead = false, timer = 0, busy = false;
    const loop = async () => {
      clearTimeout(timer);
      if (busy) return;
      busy = true;
      await poll();
      busy = false;
      if (dead) return;
      const m = vRef.current?.match;
      /*
       * Twice a second while the page is looked at; a page in the background asks every two seconds — its timers are
       * throttled anyway, and a second tab on the same seat key (the lobby, a match left open) must not eat the
       * relay's per-seat budget (3 a second) and turn this one into `Lost the match server` (13 Nov 2026, reported
       * on coming back to a tab). A failed answer is retried in a second, not at once.
       */
      const hidden = typeof document !== 'undefined' && document.hidden;
      timer = window.setTimeout(loop, fails.current > 0 ? 1_000 : hidden ? 2_000 : m && m.phase !== 'done' ? 500 : 2_000);
    };
    // Coming back to the page, or the network coming back: ask at once rather than at the end of a throttled wait.
    const wake = () => { if (!document.hidden) void loop(); };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('focus', wake);
    void loop();
    return () => {
      dead = true; clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('focus', wake);
    };
  }, [poll]);

  // The drawing clock, and the last ten seconds of a round ticking as in the old ladder.
  const lastTick = useRef(-1);
  const shut0 = useRef(-1);
  useEffect(() => {
    let raf = 0, last = performance.now();
    const frame = (t: number) => {
      const dt = Math.min(100, t - last); last = t;
      offset.current = trackClock(offset.current, target.current, dt);
      const m = vRef.current?.match;
      // An open whose second is up: filled here at the price of that moment, as the relay fills it.
      const f = filling.current;
      if (f) {
        const edge = now();
        if (!m?.me?.alive || m.phase !== 'round' || f.fillAt > m.endsAt) { filling.current = null; setTick((x) => x + 1); }
        else if (edge >= f.fillAt) {
          filling.current = null;
          const px = priceAt(quotes.current, f.fillAt, 2_000);
          if (px !== null && !myPos()) {
            const cash = m.me.balance;
            const stake = f.frac >= 1 ? cash : Math.floor(cash * f.frac * 100) / 100;
            opened.current = { pos: { dir: f.dir, frac: f.frac, stake, entry: px, at: f.fillAt, lev: m.lev, liq: liqPrice(f.dir, m.lev, px) }, since: Date.now() };
            shut.current = null;
          }
          setTick((x) => x + 1);
        }
      }
      // A liquidation caught here, quote by quote as the relay checks them, on the frame the line reaches it.
      const p = myPos();
      if (p && m?.phase === 'round') {
        const edge = now();
        const from = checked.current && samePos(checked.current.posAt, p.at) ? checked.current.t : p.at;
        const q = quotes.current;
        let hit = false;
        for (let i = q.length - 1; i >= 0 && q[i]!.t > from; i--) {
          if (q[i]!.t <= edge && multiple(p.dir, p.lev, p.entry, q[i]!.px) <= 0) { hit = true; break; }
        }
        checked.current = { posAt: p.at, t: Math.max(from, edge) };
        if (hit) {
          shut.current = { posAt: p.at, value: 0, since: Date.now() };
          coolLocal.current = edge + MATCH.COOLDOWN_MS;
          announce(p.at, 0, 0, cashRef.current);
        }
      }
      if (m && m.phase === 'round' && m.me?.alive) {
        const left = Math.ceil((m.endsAt - now()) / 1000);
        if (left >= 1 && left <= 10 && left !== lastTick.current) { lastTick.current = left; sound.countdown(1 - (left - 1) / 10); }
      }
      // The count into a round: the break's last seconds, a tick a second, rising, then the round's gong.
      if (m && m.phase === 'break' && m.me?.alive) {
        const from = m.round === 0 ? Math.ceil(MATCH.START_MS / 1000) : Math.ceil(MATCH.ROUND_COUNT_MS / 1000);
        const edge = now();
        /*
         * Struck early by the time a sound takes to be heard (16 Nov 2026, reported: the count not heard and the gong
         * late) — on Bluetooth that is 150-250 ms — and on the same clock the break's window goes by, not on the
         * relay's clock less a trip: the ticks land on the seconds and the gong as the window goes.
         */
        const heard = edge + sound.latencyMs();
        const left = Math.ceil((m.endsAt - heard) / 1000);
        if (left >= 1 && left <= from && left !== lastTick.current) { lastTick.current = left; sound.countdown(1 - (left - 1) / from, true); }
        if (heard >= m.endsAt && gong.current !== m.round + 1) { gong.current = m.round + 1; sound.roundStart(); }
        // The window goes on this frame, not at the next of the page's 200 ms redraws.
        if (edge >= m.endsAt && shut0.current !== m.round + 1) { shut0.current = m.round + 1; setTick((x) => x + 1); }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const id = setInterval(() => setTick((x) => x + 1), 200);
    return () => { cancelAnimationFrame(raf); clearInterval(id); };
  }, [offset, target, now, sound, myPos, announce]);

  /*
   * The sound of an open position, as in the game played alone — 10 Nov 2026, asked for: the tone that rises with
   * the multiple, and the pulse that quickens toward the liquidation. On a timer, not on frames: a tab in the
   * background draws none, and a tone left on there would never stop.
   */
  useEffect(() => {
    const id = setInterval(() => {
      const p = vRef.current?.match?.phase === 'round' ? myPos() : null;
      const px = p ? priceAt(quotes.current, now(), Infinity) : null;
      if (!p || px === null) { sound.update({ active: false, m: 1, distance: 1 }); return; }
      const mult = multiple(p.dir, p.lev, p.entry, px);
      sound.update({ active: true, m: mult, distance: Math.min(1, mult) });
    }, 40);
    return () => clearInterval(id);
  }, [sound, myPos, now, quotes]);

  // The chart: your position as a PERPS position, the room's others as discs.
  const getState = useCallback((): GameState => {
    const pos = myPos();
    const px = quotes.current.at(-1)?.px ?? 0;
    if (!pos) return { position: null, liqPx: null, signals: sigs.current, pending: null, px } as unknown as GameState;
    const cur = priceAt(quotes.current, edgeNow(), Infinity) ?? pos.entry;
    return {
      position: { dir: pos.dir, tEntry: pos.at, pxEntry: pos.entry, stake: pos.stake, m: multiple(pos.dir, pos.lev, pos.entry, cur) },
      liqPx: pos.liq, signals: sigs.current, pending: null, px,
    } as unknown as GameState;
  }, [edgeNow, quotes, myPos]);
  // Your stake on the chart is the share of your balance it took, not the dollars.
  const stakeText = useCallback(() => {
    const p = myPos();
    return p ? pct(p.frac) : null;
  }, [myPos]);
  const avatars = useCallback((): ChartAvatar[] => {
    const m = vRef.current?.match;
    if (!m) return [];
    const now = Date.now();
    const edge = edgeNow();
    const q = quotes.current;
    const live: ChartAvatar[] = [];
    for (const s of m.room) {
      const pos = s.pos;
      if (!pos || s.me) continue;
      const key = `${s.pid}:${pos.at}`;
      if (ended.current.has(key)) continue;
      /*
       * A rival's liquidation is caught here as ours is, on the frame the line reaches it (13 Nov 2026, reported as
       * arriving late): the relay's word on it comes with the next answer, up to half a second and a trip later. The
       * price they are liquidated on is the one on screen, so the crossing is seen the instant it is drawn.
       */
      if (m.phase === 'round') {
        let hit = false;
        for (let i = q.length - 1; i >= 0 && q[i]!.t > pos.at; i--) {
          if (q[i]!.t <= edge && multiple(pos.dir, pos.lev, pos.entry, q[i]!.px) <= 0) { hit = true; break; }
        }
        if (hit) {
          ended.current.add(key);
          if (ended.current.size > 400) ended.current = new Set([key]);
          gone.current.push({
            key, tEntry: pos.at, pxEntry: pos.entry, dir: pos.dir, label: initials(s.name), hue: hueOf(s.pid), seed: s.pid,
            result: 'liq', text: 'liq', until: now + 1_500,
          });
          sound.rival('liq', pos.dir);
          continue;
        }
      }
      live.push({ key, tEntry: pos.at, pxEntry: pos.entry, dir: pos.dir, label: initials(s.name), hue: hueOf(s.pid), seed: s.pid, frac: pos.frac });
    }
    gone.current = gone.current.filter((g) => g.until > now);
    return [...live, ...gone.current];
  }, [edgeNow, quotes, sound]);

  // Development only: `__arenaFx('won' | 'liq' | 'lost')` plays a rival's ending on the chart, on the
  // price now, so each can be looked at without waiting for a bot to oblige.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __arenaFx?: (kind: 'won' | 'liq' | 'lost', dir?: 1 | -1) => void; __arenaParty?: () => void };
    w.__arenaParty = () => setParty((x) => x + 1);
    w.__arenaFx = (kind, dir = 1) => {
      const at = edgeNow() - 2_500;
      const px = priceAt(quotes.current, at, Infinity) ?? 0;
      const k = `fx${Date.now()}-${++seq.current}`;
      gone.current.push({ key: k, tEntry: at, pxEntry: px, dir, label: 'fx', hue: 200, seed: k, result: kind, text: kind === 'won' ? '1.70x' : kind === 'liq' ? 'liq' : '0.92x', until: Date.now() + 1_500 });
    };
    return () => { delete w.__arenaFx; delete w.__arenaParty; };
  }, [edgeNow, quotes]);

  const m = v?.match ?? null;
  const me = m?.me ?? null;
  const t = now();
  const live = feed === 'live' && quotes.current.length > 0;
  const playing = !!(m && me && me.alive && m.phase !== 'done');
  const pos = myPos();
  const cur = pos ? (priceAt(quotes.current, t, Infinity) ?? pos.entry) : null;
  const mult = pos && cur !== null ? multiple(pos.dir, pos.lev, pos.entry, cur) : 1;
  const coolLeft = me ? Math.max(0, Math.max(me.coolUntil, coolLocal.current) - t) : 0;
  /*
   * The balance as this screen has it: the relay's cash, with what has been done here and not yet confirmed — a stake
   * taken by an open it has not shown, a close it has not settled — and the open position at the price now.
   */
  const sp = me?.pos ?? null;
  const shown = !me ? 0 : me.balance
    + (sp && shut.current && samePos(sp.at, shut.current.posAt) ? shut.current.value : 0)
    + (!sp && opened.current && !(shut.current && samePos(opened.current.pos.at, shut.current.posAt)) ? -opened.current.pos.stake : 0)
    + (pos ? pos.stake * mult : 0);

  // The room as it stands at the price now, for the plate in the top row: each member's cash and open position.
  const pxNow = quotes.current.length ? priceAt(quotes.current, t, Infinity) : null;
  const roomNow: RollerSeat[] = !m || !me ? [] : m.room.map((s) => ({
    pid: s.pid, name: s.name, bot: s.bot, me: s.me, alive: s.alive, place: s.place,
    equity: s.me ? (s.alive ? shown : s.balance)
      : s.balance + (s.pos && s.alive ? s.pos.stake * (pxNow === null ? 1 : multiple(s.pos.dir, s.pos.lev, s.pos.entry, pxNow)) : 0),
  }));

  /*
   * Nothing left to stake — 12 Nov 2026, reported: liquidated on the whole balance, the buttons stayed and a press
   * came back refused a moment later. The relay puts such a player out at once; this screen does not wait for it to
   * say so: with no position, none on its way and under a dollar left, the buttons are gone and the card is up.
   */
  // What is left outside the open position: a liquidation that leaves under a dollar is the end of the match for this player.
  const cashRef = useRef(Infinity);
  cashRef.current = shown - (pos ? pos.stake * mult : 0);
  const broke = playing && m!.phase === 'round' && !pos && !filling.current && shown < MATCH.MIN_BALANCE;
  const brokeRef = useRef(false);
  brokeRef.current = broke;
  /** A line to the room in the break; the reason it was refused, or null. */
  const say = useCallback(async (text: string): Promise<string | null> => {
    const r = await relay<{ ok: true }>('POST', '/match/chat', { key }, text);
    if (!r.ok) return r.reason;
    void poll();
    return null;
  }, [key, poll]);
  /** A trade sent without holding the buttons: the screen has already moved; a refusal takes the guess back. */
  const trade = useCallback(async (path: string, params: Record<string, string>) => {
    let r = await relay<{ ok: true }>('POST', path, { key, ...params });
    /*
     * A press that never reached the relay is sent once more (13 Nov 2026, reported: `could not reach the relay`
     * standing on the screen). It carries the moment it was made, which the relay fills at whatever time it arrives, so
     * a second try costs nothing. If that one is refused, the first most likely did arrive, and the next answer from
     * the relay settles it: no banner for that.
     */
    let retried = false;
    if (!r.ok && r.reason === 'could not reach the relay') {
      retried = true;
      await new Promise((ok) => setTimeout(ok, 600));
      r = await relay<{ ok: true }>('POST', path, { key, ...params });
    }
    if (!r.ok && !(retried && r.reason !== 'could not reach the relay')) {
      setNotice(r.reason);
      // A line about the connection or a refusal is not left standing: it goes by itself.
      window.clearTimeout(noticeTimer.current);
      noticeTimer.current = window.setTimeout(() => setNotice(null), 5_000);
      if (path === '/match/open') { opened.current = null; filling.current = null; }
      else shut.current = null;
    } else setNotice(null);
    await poll();
  }, [key, poll]);
  const open = useCallback((dir: 1 | -1) => {
    const mm = vRef.current?.match;
    const at = now();
    if (!live || !mm?.me?.alive || mm.phase !== 'round' || myPos() || filling.current || brokeRef.current) return;
    if (Math.max(mm.me.coolUntil, coolLocal.current) > at) return;
    if (priceAt(quotes.current, at, 2_000) === null) return;
    // Taken at once — the button drains — and filled a second on, at the price then; the relay does the same.
    filling.current = { dir, frac, at, fillAt: at + MATCH.ENTRY_FILL_MS, id: ++seq.current };
    sound.open(dir);
    setTick((x) => x + 1);
    void trade('/match/open', { dir: String(dir), frac: String(frac), at: String(Math.round(at)) });
  }, [live, frac, trade, sound, now, myPos, quotes]);
  const fill = filling.current;
  const close = useCallback(() => {
    const p = myPos();
    if (!p) return;
    const at = now();
    const px = priceAt(quotes.current, at, Infinity) ?? p.entry;
    const m2 = multiple(p.dir, p.lev, p.entry, px);
    const value = Math.round(p.stake * m2 * 100) / 100;
    // Closed here at once, at the price on screen; the relay is told when.
    shut.current = { posAt: p.at, value, since: Date.now() };
    coolLocal.current = at + MATCH.COOLDOWN_MS;
    announce(p.at, m2, value);
    setTick((x) => x + 1);
    void trade('/match/close', { at: String(Math.round(at)) });
  }, [trade, now, myPos, quotes, announce]);

  // Development only: `__arenaFilm()` tells a filming script where the match and the own position stand.
  if (import.meta.env.DEV) {
    (window as unknown as { __arenaFilm?: () => unknown }).__arenaFilm = () => {
      const mm = vRef.current?.match;
      const p = myPos();
      const px = p ? priceAt(quotes.current, now(), Infinity) ?? p.entry : null;
      return { stage: mm?.stage, nextStage: mm?.nextStage, phase: mm?.phase, round: mm?.round, left: mm ? mm.endsAt - now() : 0, alive: mm?.me?.alive,
        balance: mm?.me?.balance, pos: p && px !== null ? multiple(p.dir, p.lev, p.entry, px) : null, pending: !!fill };
    };
  }

  // Keys: up LONG, down SHORT, space closes, 1-5 the share, escape leaves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Typing in the break's chat is typing: space, digits and escape are not the game's there.
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return;
      if (e.key === 'ArrowUp') { e.preventDefault(); open(1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); open(-1); }
      else if (e.key === ' ') { e.preventDefault(); close(); }
      else if (/^[1-5]$/.test(e.key)) setFrac(MATCH.FRACTIONS[Number(e.key) - 1]!);
      else if (e.key === 'Escape') navigate('/');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  const blur = (e: { currentTarget: HTMLButtonElement }) => e.currentTarget.blur();
  // Cut at this bell, and the whole match's standing is still up: it is shown that before the card that says so.
  const cutNow = !!(m && me && !me.alive && me.outRound === m.round && m.phase === 'break' && m.count);
  // Out of money, for good: told so as a loss, with a sad trombone, after the klaxon (14 Nov 2026, asked for).
  // Development only: `__arenaLose()` shows the out card (`liquidated`, Liq laughing) over a match, to look at.
  const [devLost, setDevLost] = useState(false);
  useEffect(() => { if (import.meta.env.DEV) (window as unknown as { __arenaLose?: () => void }).__arenaLose = () => setDevLost(true); }, []);
  const lostCard = !!(m && me && m.phase !== 'done' && (devLost || ((!me.alive || broke) && !cutNow && (broke || me.balance < MATCH.MIN_BALANCE))));
  // The LIQ a loss earns: a hundred for every dollar of the entry, so nothing in a FREE room — and only for going
  // broke, not for going out on one's place.
  const lostLiq = !m ? 0 : Math.round(m.entry * MATCH.LIQ_PER_ENTRY_USD);
  if (lostCard && m) liqRef.current = lostLiq;
  // What the room's line is drawn under: how many go through at this round's bell, or the final's three prizes.
  const stageNow = m ? (m.phase === 'break' ? m.nextStage : m.stage) : 'group';
  // A FILL & GO room: one line, under the first — only the first takes the pool.
  const lineAt = !m ? 0 : m.kind === 'fillgo' ? 1 : stageNow === 'final' ? MATCH.PRIZE_SPLIT.length : stageNow === 'group' ? MATCH.PASS : m.pass;
  const danger = pos && cur !== null ? Math.max(0, Math.min(1, 1 - Math.abs(cur - pos.liq) / Math.abs(pos.entry - pos.liq))) : 0;
  /*
   * The count into a round — round one's is the whole wait after the match is dealt; every other round's is the
   * last `ROUND_COUNT_MS` of its break (13 Nov 2026, asked for), over the chart with the leverage and how many are
   * still in. Only for somebody still playing; the break's card gives way to it.
   */

  // The link's warning: the price feed reconnecting, or a weak link (quotes late or with gaps). Yellow, at the top.
  const linkWarn = feed === 'reconnecting' ? 'Reconnecting to the price feed…'
    : feed === 'live' && (weakLink || (import.meta.env.DEV && (window as unknown as { __arenaWeak?: boolean }).__arenaWeak)) ? 'Weak connection · prices late' : null;
  const inRoomHud = !!(m && me && m.phase !== 'done' && roomNow.some((s) => s.me));
  return (
    <div className={`app cd-app ud-app ma-app${m && m.phase !== 'done' ? ' ma-live' : ''}`}>
      <GridFloor animated />
      <Corners soundOn={soundOn} onToggleSound={() => setSoundOn(sound.toggle())} onLeave={() => navigate('/')} onPage={onPage} />
      {/* Above the chart, in a row of its own: the leverage, the clock and the balance (9 Nov 2026, asked for), moved
          off the chart the next day — floating over it, it covered the line (reported with a screenshot). */}
      {m && me && m.phase !== 'done' && (
        <div className="ma-hud mono">
          {/* The plate stands dead centre (12 Nov 2026, asked for): the clock hangs off its right side, outside the
              row's own width, and the leverage is not shown here at all — the liquidation line on the chart says it. */}
          {roomNow.some((s) => s.me) ? (
            <span className="ma-hudmid">
              {/* A slow link, said at the very top (16 Nov 2026, asked for): in yellow over the room's row above yours. */}
              {linkWarn && <span className="ma-linkwarn" role="status">{linkWarn}</span>}
              {/* Hung off the left side as the clock is off the right: the leverage through the group stage, where
                  it climbs; after it, where it stands at the ladder's top, the stage — PLAYOFF or FINAL (16 Nov 2026,
                  asked for: how many are left and your place in the match are in the break's window). */}
              <span className={`ma-roundno${stageNow === 'group' ? '' : ' ma-left'}`} title={m.phase === 'round' ? `Round ${m.round} · ${lev(m.lev)}` : `Round ${m.round + 1} is next · ${lev(m.nextLev)}`}>
                {stageNow === 'group' ? `${m.phase === 'round' ? m.lev : m.nextLev}x` : stageNow === 'final' ? 'FINAL' : 'PLAYOFF'}
              </span>
              {/* No line in FILL & GO (15 Nov 2026, asked for): only first place takes anything, and the break says so in gold. */}
              <Roller seats={roomNow} line={m?.kind === 'fillgo' ? 0 : lineAt} />
              <span className={`ma-clock${m.phase === 'round' ? (m.endsAt - t < 10_000 ? ' warn' : '') : ' rest'}`} title={m.phase === 'round' ? 'Time left in the round' : 'The next round starts in'}>
                {/* A break reads the whole time to the next round, as its card does: the count is heard in its last five seconds. */}
                {clock(m.endsAt - t)}
              </span>
            </span>
          ) : (
            <>
              <span className={m.phase === 'round' && m.endsAt - t < 10_000 ? 'warn' : ''}>{m.phase === 'round' ? clock(m.endsAt - t) : `next in ${clock(m.endsAt - t)}`}</span>
              <b>{fmtMoney(shown)}</b>
            </>
          )}
        </div>
      )}
      <div className="stage">
        <div className="banners">
          {offline && <div className="banner err">Lost the match server — what you see is old. Reconnecting…</div>}
          {linkWarn && !inRoomHud && <div className="banner warnbanner">{linkWarn}</div>}
          {notice && <div className="banner err">{notice}</div>}
        </div>
        <Chart history={quotes} clockOffset={offset} getState={getState} avatars={avatars} stakeText={stakeText} coin={DEFAULT_COIN} />
        {/* No table while a round plays (9 Nov 2026, asked for): the standing is the break's, in a popup. */}
      </div>

      <div className="controls ud-controls">
        <div className="ud-windows ma-fracs" role="radiogroup" aria-label="Share of your balance">
          {MATCH.FRACTIONS.map((f, i) => (
            <button key={f} type="button" role="radio" aria-checked={f === frac} className={`ud-window mono${f === frac ? ' on' : ''}`}
              onClick={(e) => { blur(e); setFrac(f); }} title={`${f >= 1 ? 'Your whole balance' : `${pct(f)} of your balance`} — ${i + 1}`}>
              {pct(f)}
            </button>
          ))}
        </div>
        {playing && pos ? (
          <button className="btn stopbar" onClick={(e) => { blur(e); close(); }}
            title={`Close at ${mult.toFixed(2)}x for ${fmtMoney(pos.stake * mult)} — space`}
            style={{ '--danger': danger.toFixed(3), '--danger-pct': `${(danger * 100).toFixed(1)}%`, '--pulse': `${Math.round(1400 - 1100 * danger)}ms` } as CSSProperties}>
            <span className="stopbar-label"><b className="mono">{mult.toFixed(2)}x</b></span>
            <span className="stopbar-fill" style={{ width: `${(1 - danger) * 100}%` }}>
              <span className="stopbar-ghost" style={{ width: danger < 0.999 ? `${100 / (1 - danger)}%` : '100%' }}>
                <b className="mono">{mult.toFixed(2)}x</b>
              </span>
            </span>
          </button>
        ) : (
          <div className="controls-row">
            {/* The pressed button empties over the second to the fill, as in FLASH PERPS; the other waits. */}
            <button className={`btn long${fill?.dir === 1 ? ' filling' : ''}`} disabled={!playing || broke || m?.phase !== 'round' || !live || coolLeft > 0 || !!fill} onClick={(e) => { blur(e); open(1); }}>
              {fill?.dir === 1 ? 'filling…' : 'LONG'}
              {fill?.dir === 1 && <Drain key={fill.id} until={fill.fillAt} now={t} />}
            </button>
            <button className={`btn short${fill?.dir === -1 ? ' filling' : ''}`} disabled={!playing || broke || m?.phase !== 'round' || !live || coolLeft > 0 || !!fill} onClick={(e) => { blur(e); open(-1); }}>
              {fill?.dir === -1 ? 'filling…' : 'SHORT'}
              {fill?.dir === -1 && <Drain key={fill.id} until={fill.fillAt} now={t} />}
            </button>
            {playing && !broke && m?.phase === 'round' && coolLeft > 0 && <span className="controls-block warn mono">cooldown {(coolLeft / 1000).toFixed(1)}s</span>}
          </div>
        )}
        <div className="controls-meta">
          <FeedBadge status={feed} silentMs={0} label={DEFAULT_COIN} />
        </div>
      </div>

      {/*
        * The break's window stays up to the very start of the next round (16 Nov 2026, asked for, in place of the digits
        * over the chart): its last five seconds are heard, a tick a second rising and the gong, and the window goes the
        * instant the clock runs out, so the game is there at once. Before round one the same window shows who is in
        * the room. Gone on our own clock, not the relay's answer, which comes up to a poll and a trip later.
        */}
      {m && me && m.phase === 'break' && (me.alive || cutNow) && t < m.endsAt && (
        <Break key={`${m.id}:${m.round}`} m={m} t={t} onSay={say}
          onTick={(f) => sound.countdown(f)} onVerdict={(ok, broke) => { if (ok) sound.through(); else if (broke) sound.liquidate(true); else sound.cutLoss(); }} />
      )}
      {m?.phase === 'done' && me && <Winner m={m} onLobby={toLobby} prize={prizeRef} />}
      {/* Out: told so at once, in the game's own word, with the way back to the lobby (12 Nov 2026, asked for) —
          after the standing, when the bell's count is still up. */}
      {m && me && m.phase !== 'done' && (lostCard || ((!me.alive || broke) && !cutNow)) && (
        <div className="overlay ma-overlay">
          <div className="panel ma-card">
            {lostCard && <LiqLaugh />}
            <p className="ma-tag mono">ARENA · round {me.outRound ?? m.round}</p>
            {/* Out of money is a loss; out on your place in the room, with money left, is eliminated. */}
            <h2 className={`ma-big ma-out ma-liqd${lostCard ? ' mono ma-word' : ''}`}>{lostCard ? 'liquidated' : 'ELIMINATED'}</h2>
            <p className="ma-line">
              {me.alive ? <>Your balance is gone: you are out of the match.</> : (
                <>
                  {me.balance >= MATCH.MIN_BALANCE && me.roomRank > 0 && <>#{me.roomRank} in your room · </>}
                  You are out of the match: <b>#{me.place}</b> of {m.total}{me.balance >= MATCH.MIN_BALANCE ? <> · balance {fmtMoney(me.balance)}</> : null}
                </>
              )}
            </p>
            {lostCard && lostLiq > 0 && <p className="ma-line">You lost, but earned <b className="ma-liq-earned">{lostLiq.toLocaleString('en-US')} LIQ</b></p>}
            <p className="ma-note">{m.alive} still in. {lostCard && lostLiq > 0 ? 'The LIQ is credited as you go back to the lobby.' : 'The next match is in the lobby.'}</p>
            <button type="button" className="ph-go" onClick={toLobby}>Lobby</button>
          </div>
        </div>
      )}

      {party > 0 && <Confetti key={party} />}
      {flash && <EventFlash key={flash.seq} event={flash} text={flash.kind === 'win' ? flashText : undefined} />}
      {flash?.kind === 'win' && <WinSparks key={`s${flash.seq}`} />}
    </div>
  );
}

/** The pressed button's colour running out over the wait to the fill — FLASH PERPS' drain, timed once at the press. */
function Drain({ until, now }: { until: number; now: number }) {
  const [ms] = useState(() => Math.max(0, until - now));
  return <span className="drain" style={{ ['--drain-ms' as string]: `${ms}ms` }} aria-hidden>filling…</span>;
}

/** How long a new order of the room has to stand before the plate moves to it. */
const ROLL_HOLD_MS = 450;
type RollerSeat = { pid: string; name: string; bot: boolean; me: boolean; alive: boolean; place: number | null; equity: number };
/**
 * Your balance and your place in the room, in the top row — 12 Nov 2026, the owner's idea after six boards of the
 * whole room were tried and taken out: one plate like a row of the tape, yours, with the plate of the player just
 * ahead showing half above it and the one just behind half below, both fading out at the cut edge. So the place,
 * who you are chasing and who is chasing you are read in one glance, in the space of a single row. The room's
 * members are one list ordered by what each holds at the price now, moved so that your row is in the window: a
 * change of place rolls it, as a counter turns.
 *
 * And a change of place is said in colour (12 Nov 2026, asked for): up a place, your plate lights mint and a `▲`
 * stands where the number is; down one, it lights in ours with a `▼` there; then the number is back (13 Nov 2026:
 * the triangle replaces the place for the move, where it had stood beside it). Within one room only — a new room
 * or a new match is not a place gained or lost. Each change gets its own flash (keyed), so two in a row both play.
 */
function Roller({ seats: all, line = 0 }: { seats: RollerSeat[]; line?: number }) {
  // Liquidated is out of the match: a roommate with nothing left is not a neighbour on the plate (13 Nov 2026, reported
  // as a rival at $0 in the plate after everybody was out).
  const seats = all.filter((s) => s.alive || s.me);
  const live = [...seats].sort((a, b) =>
    Number(b.alive) - Number(a.alive)
    || (a.alive ? b.equity - a.equity : (a.place ?? 99) - (b.place ?? 99))
    || (a.pid < b.pid ? -1 : 1));
  const stable = [...seats].sort((a, b) => (a.pid < b.pid ? -1 : 1));
  const roomKey = stable.map((s) => s.pid).join(',');
  /*
   * The order on screen follows the order by balance once it has stood for a moment (`ROLL_HOLD_MS`), asked for as
   * smoother movement: two players level with each other, both in a position, change places several times a second,
   * and a plate that set off on every one of those never finished a move before the next began.
   */
  const liveKey = live.map((s) => s.pid).join(',');
  const [order, setOrder] = useState({ room: roomKey, key: liveKey });
  const pending = useRef<{ key: string; since: number } | null>(null);
  useEffect(() => {
    if (order.room !== roomKey) { pending.current = null; setOrder({ room: roomKey, key: liveKey }); return; }
    if (order.key === liveKey) { pending.current = null; return; }
    const now = performance.now();
    if (pending.current?.key !== liveKey) { pending.current = { key: liveKey, since: now }; return; }
    if (now - pending.current.since >= ROLL_HOLD_MS) { pending.current = null; setOrder({ room: roomKey, key: liveKey }); }
  });
  const byPid = new Map(seats.map((s) => [s.pid, s]));
  const held = order.room === roomKey ? order.key.split(',').map((p) => byPid.get(p)).filter((s): s is RollerSeat => !!s) : [];
  const ranked = held.length === seats.length ? held : live;
  const at = new Map(ranked.map((s, i) => [s.pid, i]));
  const mine = ranked.findIndex((s) => s.me);
  const was = useRef<{ key: string; at: number } | null>(null);
  const [move, setMove] = useState<{ dir: 'up' | 'down'; n: number } | null>(null);
  useEffect(() => {
    const p = was.current;
    was.current = { key: roomKey, at: mine };
    if (!p || p.key !== roomKey || p.at === mine) return;
    setMove((m) => ({ dir: mine < p.at ? 'up' : 'down', n: (m?.n ?? 0) + 1 }));
  }, [roomKey, mine]);
  // Development only: `__arenaPlace('up' | 'down')` plays the change without waiting for one.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __arenaPlace?: (dir: 'up' | 'down') => void };
    w.__arenaPlace = (dir) => setMove((m) => ({ dir, n: (m?.n ?? 0) + 1 }));
    return () => { delete w.__arenaPlace; };
  }, []);
  return (
    <div className="ma-roller" role="img" aria-label={`Your balance ${fmtMoney(ranked[mine]!.equity)}, place ${mine + 1} of ${seats.length} in your room`}>
      <div className={`ma-roller-list${line > 0 && (mine === line - 1 || mine === line) ? ' bubble' : ''}`} style={{ transform: `translate3d(0, calc(${-mine} * var(--step)), 0)` }}>
        {/* The line the room is cut at (12 Nov 2026): the first `line` go through — or, in the final, are paid. */}
        {line > 0 && line < ranked.length && <i className="ma-roller-line" style={{ transform: `translate3d(0, calc(${line} * var(--step)), 0)` }} />}
        {stable.map((s) => {
          const i = at.get(s.pid)!;
          return (
            <div key={s.pid} className={`ma-roller-row${s.me ? ' me' : ''}${s.alive ? '' : ' out'}`} style={{ transform: `translate3d(0, calc(${i} * var(--step)), 0)` }}>
              {s.me && move && <i key={move.n} className={`ma-roller-flash ${move.dir}`} />}
              {s.me && move
                ? <span key={`p${move.n}`} className={`ma-roller-place moved ${move.dir}`}><em className="n">#{i + 1}</em><i className="tri" aria-hidden="true">{move.dir === 'up' ? '▲' : '▼'}</i></span>
                : <span className="ma-roller-place">#{i + 1}</span>}
              <Face pid={s.pid} />
              <span className="ma-roller-who">{s.me ? 'you' : tag(s.name)}</span>
              <b className="ma-roller-bal">{fmtMoney(s.equity)}</b>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** A list of players by their place in the match: the top ten on the winner card. Nobody is marked a bot (10 Nov 2026, on the owner's call). */

/**
 * The 20-second break between rounds, as a popup (9 Nov 2026, asked for; reworked the next day, asked for).
 *
 * Through round nine the room is the one the match opened with: one line for where you stand in the whole match,
 * the room by its own places, its chat, and what the next bell does. From round ten the break is in two halves
 * (asked for the same day): first the whole match's standing — who goes on above the line, who is out below it —
 * and then the new room, its members appearing as they walk in, each announced in the chat. The chat is open only
 * here; a line is shown at once and the relay's copy replaces it. Enter puts the cursor in it.
 */
function Break({ m, t, onSay, onTick, onVerdict }: {
  m: NonNullable<View['match']>; t: number; onSay: (text: string) => Promise<string | null>;
  onTick: (f: number) => void; onVerdict: (through: boolean, broke: boolean) => void;
}) {
  const room = [...m.room].sort((a, b) => Number(b.alive) - Number(a.alive) || b.equity - a.equity);
  // The round to come: what it is, and how many of the room its bell lets through (in the final, how many are paid).
  const next = m.nextStage;
  const lineAt = m.kind === 'fillgo' ? 1 : next === 'final' ? MATCH.PRIZE_SPLIT.length : next === 'group' ? MATCH.PASS : m.pass;
  const road = bracketPath(m.alive);
  // The second half of a break from round ten on: the room is new, and still filling.
  const forming = m.forming;
  // Before round one: the room as the match deals it, and the count into the first round.
  const first = m.round === 0;
  const [text, setText] = useState('');
  const [sent, setSent] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  // The room's list and its chat are two tabs of one card (13 Nov 2026, asked for), so the card does not scroll.
  const [tab, setTab] = useState<'room' | 'chat'>('room');
  const wantFocus = useRef(false);
  const seenN = useRef(0);
  const said = m.chat.filter((c) => !(forming && c.me && c.sys === 'join'));
  const mine = said.filter((c) => c.me && !c.sys).length;
  const here = new Set(m.chat.filter((c) => c.sys === 'join').map((c) => c.pid));
  const lines = [
    // You are in the new room the moment it forms; the others walk in after you.
    ...(forming && m.me ? [{ key: 'me-in', pid: m.me.pid, name: 'you', text: 'joined the room', me: true, bot: false, wait: false, sys: 'join' as const }] : []),
    ...said.map((c) => ({ key: `s${c.id}`, pid: c.pid, name: c.me ? 'you' : c.name, text: c.text, me: c.me, bot: c.bot, wait: false, sys: c.sys })),
    ...sent.slice(mine).map((x, i) => ({ key: `p${mine + i}`, pid: m.me?.pid ?? '', name: 'you', text: x, me: true, bot: false, wait: true, sys: undefined })),
  ];
  // Lines from others since the chat was last looked at: a number on its tab.
  const heard = lines.filter((c) => !c.me && !c.sys).length;
  if (tab === 'chat') seenN.current = heard;
  const unread = Math.max(0, heard - seenN.current);
  useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [lines.length, tab]);
  useEffect(() => {
    if (tab === 'chat' && wantFocus.current) { wantFocus.current = false; input.current?.focus(); }
  }, [tab]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && input.current && document.activeElement !== input.current) {
        e.preventDefault();
        // Enter opens the chat and puts the cursor in it.
        if (tab !== 'chat') { wantFocus.current = true; setTab('chat'); } else input.current.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab]);
  const send = async () => {
    const line = text.replace(/\s+/g, ' ').trim().slice(0, MATCH.CHAT_MAX_LEN);
    if (!line) return;
    setText('');
    setErr(null);
    setSent((a) => [...a, line]);
    const why = await onSay(line);
    if (why) {
      setSent((a) => { const k = a.lastIndexOf(line); return k < 0 ? a : [...a.slice(0, k), ...a.slice(k + 1)]; });
      setErr(why);
    }
  };
  if (m.count) return <Tally m={m} count={m.count} t={t} onTick={onTick} onVerdict={onVerdict} />;
  // A new room lists who has walked in so far, placed among themselves.
  const shown = forming ? room.filter((s) => s.me || here.has(s.pid)) : room;
  const waiting = room.length - shown.length;
  return (
    <div className="overlay ma-overlay ma-popup" role="dialog" aria-label={forming ? 'Your new room' : `Round ${m.round} over`}>
      <div className="panel ma-card ma-break-card mono">
        {/* The tabs are the top of the window (13 Nov 2026, asked for). */}
        <div className="ma-tabs" role="tablist" aria-label="Room or chat">
          <button type="button" role="tab" aria-selected={tab === 'room'} className={tab === 'room' ? 'on' : ''} onClick={() => setTab('room')}>{forming ? 'NEW ROOM' : 'YOUR ROOM'}</button>
          <button type="button" role="tab" aria-selected={tab === 'chat'} className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>CHAT{unread > 0 && <b className="ma-tab-n">{unread}</b>}</button>
        </div>
        <p className={`ma-break-head${forming && next === 'final' ? ' ma-final-head' : ''}`}>{forming ? (next === 'final' ? 'THE FINAL' : 'NEW ROOM') : first ? `ROUND 1 · ${lev(m.nextLev)}` : `ROUND ${m.round} OVER`}</p>
        {/* Not in FILL & GO (15 Nov 2026, asked for): ten seats, all of them in the list under it. */}
        {first ? <p className="ma-break-sub">{m.kind === 'fillgo' ? `${m.entry ? `$${m.entry}` : 'FREE'} room · ` : ''}{nextLine(m)}</p>
          : m.kind !== 'fillgo' && <p className="ma-break-sub">
          {forming && next === 'final' ? <>{clock(MATCH.FINAL_MS)} · {lev(m.nextLev)} · the broke win nothing</>
            : forming ? <><b>{m.alive}</b> left · {road.length > 2 ? `up to ${road.length - 1} rounds to the final` : 'the next round is the last before the final'}</>
            : <>you are <b>#{m.me?.rank}</b> of <b>{m.alive}</b></>}
        </p>}
        <div className="ma-standings" hidden={tab !== 'room'}>
          <ol className="ma-break-list ma-roomlist">
            {shown.map((s, i) => (
              <li key={s.pid} className={`${s.me ? 'me' : ''}${s.alive ? '' : ' out'}${forming ? ' in' : ''}${!first && m.kind !== 'fillgo' && s.alive && i === lineAt && room.filter((x) => x.alive).length > lineAt ? ' below' : ''}${m.kind === 'fillgo' && m.round + 1 >= MATCH.GROUP_ROUNDS && s.alive && i === 0 ? ' lead' : ''}${next === 'final' && s.alive && i < MATCH.PRIZE_SPLIT.length ? ' paid' : ''}`}
                data-line={m.kind === 'fillgo' ? 'only the first takes the pool' : next === 'final' ? 'no prize below this line' : next === 'group' ? `after round ${MATCH.GROUP_ROUNDS}: out below this line` : 'out below this line'}>
                {s.alive ? <span className="ma-break-place">{i + 1}</span> : <span className="ma-break-place ma-liq">liq</span>}
                <span className="ma-name"><Face pid={s.pid} />{s.me ? 'you' : s.name}</span>
                {next === 'final' && s.alive && i < MATCH.PRIZE_SPLIT.length && <span className="ma-share">{Math.round(MATCH.PRIZE_SPLIT[i]! * 100)}%</span>}
                <span className="ma-bal">{fmtMoney(s.equity)}</span>
              </li>
            ))}
            {waiting > 0 && <li className="ma-room-wait">{waiting === 1 ? 'one more on the way…' : `${waiting} more on the way…`}</li>}
          </ol>
        </div>
        <div className="ma-chat" hidden={tab !== 'chat'}>
          <div className="ma-chat-list" ref={list} aria-live="polite">
            {lines.length === 0 && <p className="ma-chat-empty">room chat · open until the next round</p>}
            {lines.map((c) => (
              <p key={c.key} className={`ma-chat-line${c.me ? ' me' : ''}${c.wait ? ' wait' : ''}${c.sys ? ` sys ${c.sys}` : ''}`}>
                <Face pid={c.pid} /><b>{c.name}</b><span>{c.text}</span>
              </p>
            ))}
          </div>
          <form className="ma-chat-form" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <input ref={input} className="ma-chat-input mono" value={text} maxLength={MATCH.CHAT_MAX_LEN} placeholder="say something to the room" aria-label="Message to your room"
              autoComplete="off" enterKeyHint="send"
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.currentTarget.blur(); } }} />
            <button type="submit" className="ma-chat-send" disabled={!text.trim()}>Send</button>
          </form>
          {err && <p className="ma-chat-err" role="alert">{err}</p>}
        </div>
        {/* The time to the next round in big digits at the foot (13 Nov 2026, asked for): the break's own 30 seconds,
            as the clock over the chart reads them. The count of five that follows is the chart's, and this card gives
            way to it as the figure reaches zero (it first read 35 and was reported). */}
        <div className="ma-break-clock" role="timer" aria-label="Time to the next round">
          <span>{first ? 'the match starts in' : next === 'final' ? 'the final starts in' : next === 'playoff' ? 'the next playoff round in' : 'next round in'}</span>
          <b className={m.endsAt - t <= MATCH.ROUND_COUNT_MS ? 'ma-break-clock-go' : ''}>{clock(m.endsAt - t)}</b>
        </div>
      </div>
    </div>
  );
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
/**
 * How far along the line from the first point to the last the match is (14 Nov 2026, asked for): the first half of it
 * fills as the ten rounds are played, the second as the playoff rounds are — the share of them already behind, out of
 * those behind and those still to come to the final (`alive` is the field the next round starts with).
 */
function stageProgress(round: number, next: 'group' | 'playoff' | 'final', alive: number): number {
  if (next === 'group') return clamp01(round / MATCH.GROUP_ROUNDS) / 2;
  if (next === 'final') return 1;
  const done = Math.max(0, round - MATCH.GROUP_ROUNDS), rem = Math.max(1, bracketPath(alive).length - 1);
  return 0.5 + 0.5 * done / (done + rem);
}
/** The road to the final as bars: the field at each round still to play, the one being seated lit. */
/**
 * Where the match is, as three points (13 Nov 2026, asked for in place of the bars of the road to the final):
 * QUALIFIERS, PLAYOFF, FINAL, joined by a line. The stage that is next — the one about to be played — is lit, those
 * behind it are marked done, the final is gold.
 */
function Stages({ stage, first = 'QUALIFIERS', progress = 0, from }: { stage: 'group' | 'playoff' | 'final'; first?: string; progress?: number; from?: number }) {
  // Mounted anew for every count, so the line starts where the last one left it and runs on to where it stands now.
  const [w, setW] = useState(from ?? progress);
  useEffect(() => { const id = requestAnimationFrame(() => setW(progress)); return () => cancelAnimationFrame(id); }, [progress]);
  const at = stage === 'group' ? 0 : stage === 'playoff' ? 1 : 2;
  const names = [first, 'PLAYOFF', 'FINAL'];
  return (
    <ol className="ma-stages" aria-label={`Stage: ${names[at]!.toLowerCase()}`}>
      <span className="ma-stages-track" aria-hidden="true"><i style={{ width: `${Math.round(clamp01(w) * 100)}%` }} /></span>
      {names.map((n, i) => (
        <li key={n} className={`${i < at ? 'done' : i === at ? 'now' : ''}${i === 2 ? ' end' : ''}`} aria-current={i === at ? 'step' : undefined}>
          <i aria-hidden="true">{i < at ? '✓' : ''}</i>
          <span>{n}</span>
        </li>
      ))}
    </ol>
  );
}

/** What the round to come is, in a line under the break's heading: what its bell does to the room. */
function nextLine(m: NonNullable<View['match']>): string {
  const fill = m.kind === 'fillgo';
  return fill ? (m.round === 0 ? `${MATCH.GROUP_ROUNDS} rounds · ${m.pool ? `the best balance takes $${Math.floor(m.pool)}` : 'the best balance wins'}`
      : m.round + 1 === MATCH.GROUP_ROUNDS ? 'the last round: the best balance takes the pool' : 'only the broke go out')
    : m.round === 0 ? `${m.total} players · only the broke go out in the first ${MATCH.GROUP_ROUNDS} rounds`
    : m.nextStage === 'final' ? `the first ${MATCH.PRIZE_SPLIT.length} are paid · the broke win nothing`
    : m.nextStage === 'playoff' ? `playoff · the top ${MATCH.PASS} of your room go through`
    : m.round + 1 === MATCH.GROUP_ROUNDS ? `the last of the qualifiers: the top ${MATCH.PASS} of your room go through`
    : 'only the broke go out';
}

/**
 * The count — 12 Nov 2026, asked for: after the last group round and after every playoff round the break opens on
 * who went through, counted where the player can watch it. Every room of the round is a cluster of dots; they are
 * opened one after another, faster as it goes, each ticking: those through light mint, the rest go dark, and the
 * figure above runs down from how many played to how many are left. Your own room is opened last, and only then
 * are you told: through, with your place in the room, or out. Then the road to the final from here.
 *
 * It runs on its own clock from when it appears, over about half of the count's time, so a slow answer from the
 * relay does not hurry or stall it. Under reduced motion everything is shown at once.
 */
function Tally({ m, count, t, onTick, onVerdict }: {
  m: NonNullable<View['match']>; count: MatchCount; t: number;
  onTick: (f: number) => void; onVerdict: (through: boolean, broke: boolean) => void;
}) {
  const me = m.me;
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rooms = count.rooms.length;
  /*
   * The rooms are opened in their own order, one to the last, and yours when its number comes (13 Nov 2026, asked for:
   * it was always counted last, which read as staged — and with real players in every room it would have been a
   * show). The result was fixed at the bell either way; the count only shows it, so it shows it as it is: room by room,
   * nobody's first or last for any reason but its number.
   */
  const order = useMemo(() => count.rooms.map((_, i) => i), [count.rooms]);
  const SPAN = Math.min(7_000, MATCH.COUNT_MS * 0.5);
  const born = useRef(performance.now());
  const [f, setF] = useState(reduced ? 1.2 : 0);
  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => setF((performance.now() - born.current) / SPAN), 50);
    return () => clearInterval(id);
  }, [reduced, SPAN]);
  // Faster as it goes: half the rooms take the first 70% of the time.
  const opened = f >= 1 ? rooms : Math.min(rooms - 1, Math.floor(Math.pow(Math.max(0, f), 1.8) * rooms));
  const done = f >= 1;
  const openedSet = new Set(order.slice(0, opened));
  // Told when your own room is opened — or, with no room of yours in this count, once it is over.
  const verdict = count.mine === null ? f >= 1.12 : openedSet.has(count.mine) || done;
  const left = count.before - order.slice(0, opened).reduce((a, i) => a + ((count.rooms[i]! >> 4) - (count.rooms[i]! & 15)), 0);
  const ticked = useRef(0);
  useEffect(() => {
    if (reduced || opened === ticked.current) return;
    ticked.current = opened;
    if (opened < rooms) onTick(opened / Math.max(1, rooms));
  }, [opened, rooms, reduced, onTick]);
  // The grid shows only so many rooms: follow the one being opened, then rest on your own.
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const g = grid.current;
    if (!g) return;
    const i = done ? (count.mine ?? 0) : Math.max(0, opened - 1);
    const el = g.children[i] as HTMLElement | undefined;
    if (el) g.scrollTop = Math.max(0, el.offsetTop - g.offsetTop - (g.clientHeight - el.offsetHeight) / 2);
  }, [opened, done, count.mine]);
  const told = useRef(false);
  useEffect(() => {
    if (!verdict || told.current || !me) return;
    told.current = true;
    onVerdict(me.alive, me.balance < MATCH.MIN_BALANCE);
  }, [verdict, me, onVerdict]);
  // Many rooms: one square a room rather than a dot a player.
  const dense = rooms > 72;
  const first = m.round === MATCH.GROUP_ROUNDS;
  return (
    <div className="overlay ma-overlay ma-popup" role="dialog" aria-label={`Round ${m.round} over: the count`}>
      <div className="panel ma-card ma-break-card ma-tally mono">
        <p className="ma-break-head">{first ? 'QUALIFIERS OVER' : `ROUND ${m.round} OVER`}</p>
        <p className="ma-tally-count" aria-live="off">
          <span>{count.before}</span><i aria-hidden="true">→</i><b className={done ? 'done' : ''}>{done ? count.after : left}</b>
        </p>
        <p className="ma-break-sub">{done ? `${count.after} go through · ${count.before - count.after} out` : `counting the rooms… ${opened} of ${rooms}`}</p>
        <div className="ma-tally-bar" aria-hidden="true"><i style={{ width: `${done ? 100 : Math.round((opened / Math.max(1, rooms)) * 100)}%` }} /></div>
        <div ref={grid} className={`ma-dots${dense ? ' dense' : ''}`} aria-hidden="true">
          {count.rooms.map((x, i) => {
            const size = x >> 4, through = x & 15;
            const open = openedSet.has(i) || done;
            const mine = i === count.mine;
            if (dense) return <i key={i} className={`ma-dotroom${open ? ` open t${Math.min(3, through)}` : ''}${mine ? ' mine' : ''}`} />;
            return (
              <span key={i} className={`ma-dotroom${open ? ' open' : ''}${mine ? ' mine' : ''}`}>
                <em>{mine ? `ROOM ${i + 1} · YOU` : `ROOM ${i + 1}`}</em>
                <span className="ma-seats">{Array.from({ length: size }, (_, k) => <i key={k} className={open ? (k < through ? 'in' : 'out') : ''} />)}</span>
              </span>
            );
          })}
        </div>
        {me && (
          <p className={`ma-verdict ${verdict ? (me.alive ? 'on' : 'off') : 'wait'}`}>
            {!verdict ? 'waiting for your room…'
              : me.alive ? <>YOU&apos;RE THROUGH · <b>#{me.roomRank}</b> in your room</>
              : me.balance < MATCH.MIN_BALANCE ? <>LIQUIDATED · out of the match</>
              : <>ELIMINATED · <b>#{me.roomRank}</b> in your room</>}
          </p>
        )}
        <div className={`ma-road-wrap${done ? ' on' : ''}`}>
          <Stages stage={m.nextStage} progress={stageProgress(m.round, m.nextStage, count.after)} from={stageProgress(Math.max(0, m.round - 1), m.nextStage, count.after)} />
          <p className="ma-standings-title">{count.path.length > 1 ? `up to ${count.path.length - 1} ${count.path.length === 2 ? 'round' : 'rounds'} to the final` : 'the final is next'}</p>
        </div>
        <p className="ma-break-next">
          {me && !me.alive ? 'the match plays on without you' : m.nextStage === 'final' ? 'next: the final' : 'next: new rooms, seated by balance'}
          {m.regroupAt !== null && <b> · in {clock(m.regroupAt - t)}</b>}
        </p>
      </div>
    </div>
  );
}

/**
 * The end of a match: who won and with what, your place, the top ten, and the next match (9 Nov 2026, asked for).
 * Won, it is yours: the heading in gold, and confetti over the whole screen (10 Nov 2026, asked for by the first
 * player to win one). It also says that this is a test match and no prize is paid: the balance on it is match
 * money, and a card that reads `YOU WON · $262,102,672` beside a real balance in the corner reads as a payout.
 */
function Winner({ m, onLobby, prize }: { m: NonNullable<View['match']>; onLobby: () => void; prize: { current: number } }) {
  const me = m.me;
  // First place is the winner's only while they are still in: with everybody broke the best of them is placed
  // first of the final and has won nothing.
  const won = !!me && me.alive && me.place === 1;
  const mine = m.podium.find((x) => x.me) ?? null;
  const paid = !!mine;
  // What each place pays: its share of the prize, down to the cent.
  // A FILL & GO room's pool is its entries less our share; a FREE room has none.
  const pot = m.pool;
  // As the relay pays it: down to the micro-dollar, never overstated.
  const micro = (share: number) => Math.floor(pot * share * 1_000_000);
  const usd = (share: number) => Math.floor(micro(share) / 10_000) / 100;
  // Whole dollars (13 Nov 2026, asked for: `$50`, not `$50.00`, which ran out of its row): rounded down, never overstated.
  const money = (v: number) => `$${Math.floor(v).toLocaleString('en-US')}`;
  // Match money, written out to the dollar until it will not fit a row: from a billion on it is `$2.61B`.
  const pts = (v: number) => {
    const a = Math.abs(v);
    if (a < 1e9) return fmtMoney(v);
    const [d, u] = a >= 1e15 ? [1e15, 'Qa'] : a >= 1e12 ? [1e12, 'T'] : [1e9, 'B'];
    const x = a / (d as number);
    return `${v < 0 ? '−' : ''}$${x >= 100 ? x.toFixed(0) : x >= 10 ? x.toFixed(1) : x.toFixed(2)}${u}`;
  };
  prize.current = mine && !mine.bot ? micro(mine.share) : 0;
  // FILL & GO pays one place, so a room's loser is not shown a party: no confetti, no gold, their place as the
  // heading (16 Nov 2026, reported). TOURNEY keeps the party for everybody who sees the card.
  const party = !!m.winner && (m.kind !== 'fillgo' || won);
  const lostFill = m.kind === 'fillgo' && !!m.winner && !won;
  return (
    <div className="overlay ma-overlay ma-popup ma-winner-overlay" role="dialog" aria-label="Match over">
      {/* Everybody who sees this card gets the party, not only first place (13 Nov 2026, asked for). */}
      {party && <Confetti />}
      <div className={`panel ma-card ma-winner mono${party ? ' ma-won' : ''}`}>
        <p className="ma-tag">{m.kind === 'fillgo' ? `FILL & GO · ${m.entry ? `$${m.entry}` : 'FREE'} room` : 'ARENA'} · match over · {m.round} rounds</p>
        <h2 className={`ma-big${won ? ' ma-champ' : lostFill ? ' ma-out' : m.winner ? ' ma-gold' : ' ma-out'}`}>{won ? 'YOU WON' : lostFill ? `#${me?.place ?? '—'} OF ${m.total}` : m.winner ? 'WINNER' : 'NO WINNER'}</h2>
        {m.winner ? (
          mine ? (
            pot > 0 ? <p className="ma-prize"><span>you won</span><b>{money(usd(mine.share))}</b></p>
              : <p className="ma-prize none"><span>FREE room</span><b>no prize</b></p>
          ) : (
            lostFill ? <p className="ma-prize none"><span>{m.entry ? 'the pool went to the winner' : 'the room went to the winner'}</span><b>no prize</b></p>
              : <p className="ma-prize none"><span>no prize this time</span><b>#{me?.place} of {m.total}</b></p>
          )
        ) : (
          <p className="ma-line">{m.kind === 'fillgo' ? 'Everybody in the room was liquidated. Nobody takes the pool.' : 'Everybody in the final was liquidated. Nobody takes the prize: it stays in the pool.'}</p>
        )}
        {mine && <p className="ma-line">{won ? <>First of <b>{m.total}</b>.</> : <>You placed <b>#{me?.place}</b> of {m.total}.</>}</p>}
        {/* The winners, and nobody else: the final's first five still solvent, each with what their place pays. */}
        {m.podium.length > 0 && (
          <ol className="ma-podium">
            {m.podium.map((x, i) => (
              <li key={x.pid} className={`${x.me ? 'me' : ''} p${i + 1}`}>
                <b className="ma-prz">{pot > 0 ? money(usd(x.share)) : '—'}</b>
                <span className="ma-name"><Face pid={x.pid} />{x.me ? 'you' : x.name}</span>
                <span className="ma-bal">{pts(x.balance)}</span>
              </li>
            ))}
          </ol>
        )}
        {m.podium.length > 0 && m.podium.length < m.prize.length && (
          <p className="ma-note">Only {m.podium.length} of the final {m.podium.length === 1 ? 'is' : 'are'} left: the shares of the empty places are divided equally between {m.podium.length === 1 ? 'the winner' : 'the winners'}.</p>
        )}
        {paid && pot > 0 && <p className="ma-note">Your prize is credited to your balance as you go back to the lobby.</p>}
        {/* The next match is the lobby's: its time and the button that joins it stand there. Above the standings,
            so it is on screen without scrolling the card. */}
        <button type="button" className="ph-go" onClick={onLobby}>Lobby</button>
      </div>
    </div>
  );
}
