import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { CANDLES, UPDOWN } from '../engine/config.ts';
import {
  firstCandleAt, gameEndsAt, liqForMiss, payoutMultiple, priceAt, progress,
  type CandleResult, type Call, type Quote,
} from '../engine/candles.ts';
import { DEFAULT_COIN } from '../feed/hyperliquid.ts';
import { createSound, setSoundEnabled, soundEnabled } from '../audio/sound.ts';
import { refreshMusic } from '../audio/music.ts';
import { session, watchSession } from '../auth/supabase.ts';
import { AccountMenu } from './AccountMenu.tsx';
import { openDeposit } from './Deposit.tsx';
import { GridFloor, GRID_VH } from './GridFloor.tsx';
import { FlyLayer } from './FlyLayer.tsx';
import { Logo } from './Logo.tsx';
import { Corners, EventFlash, FeedBadge, LiqCount, fmtPx } from './parts.tsx';
import { WinSparks } from './WinSparks.tsx';
import { trackClock } from './edge.ts';
import { EntryCountdown, useEntryCountdown } from './EntryCountdown.tsx';
import { usePumpFeed } from './pumpFeed.ts';
import UpDownGame, { UpDownHubStage } from './UpDown.tsx';
import { authHeaders, payUrl } from './pay.ts';
import { arenaSettled, fromLedger, refreshPurse, purse, watchPurse } from './purse.ts';
import { PAY_LAUNCH_MS, flyCoins, onBurst } from './fly.ts';
import { CANDLES_PATHS, navigate, replaceInPage, type CandlesView } from './nav.ts';
import type { FlashEvent } from './useGame.ts';
import type { MenuPage } from './pages.tsx';

/*
 * CANDLES — 3 Nov 2026, on the owner's brief: a candle chart of $PUMP in 10-second candles, ten calls of green or
 * red, a stake of $1-$100, and a streak from the first candle paid by the table in `CANDLES`. Two screens, as FLASH
 * PERPS has: PREDICTIONS, the hub at `/predictions` (the market, the table, the way in), and the game itself at
 * `/candles`, in the trading game's own frame — corners, a full-width chart, and
 * the controls at the foot. The chart moves a bar at a time: the forming candle stays in its column and the whole
 * chart slides one bar left when the next one opens.
 *
 * A FREE game is played in the browser by the same rules and moves no money; a staked one is taken and settled by the relay
 * (`server/candles.ts`) and the screen only draws it — a game goes on to its end if the tab is closed, and is picked
 * up again on return.
 */

type Run = 'free' | 'coin';
type Final = { status: 'won' | 'lost' | 'void'; streak: number; payout: number; candles: CandleResult[]; liq?: number };
type Game = {
  run: Run; id?: string; calls: Call[]; stake: number; lockAt: number; firstAt: number; table: readonly number[];
  final?: Final;
};
type ServerGame = {
  id: string; calls: string; stakeMicro: number; table: number[]; lockAt: number; firstAt: number; endsAt: number;
  status: 'open' | 'won' | 'lost' | 'void'; streak: number; payoutMicro: number; candles: CandleResult[]; liq?: number;
};

const C = CANDLES.CANDLE_MS;
const N = CANDLES.COUNT;
const [S_MIN, S_MAX] = CANDLES.STAKE_RANGE;
/** The slider's stops: FREE first — a game for nothing, its wins shown as multiples — then the dollars. */
const STOPS = [0, ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 75, 80, 90, 100].filter((v) => v >= S_MIN && v <= S_MAX)];
const TOP = CANDLES.PAYTABLE[N]!;
/** The rows of the table that pay: a streak and its multiple. */
const PAYING = CANDLES.PAYTABLE.map((m, k) => ({ k, m })).filter((r) => r.m > 0);
/** The columns right of the forming candle: the ten called (the tenth runs past the edge for the 2 s before a candle opens). */
const AHEAD = N;

/** A stake as the slider writes it. */
const stakeLabel = (s: number) => (s === 0 ? 'FREE' : money(s));
const money = (x: number) => `$${x.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(x) ? 0 : 2, maximumFractionDigits: 2 })}`;
const fromServer = (g: ServerGame): Game => ({
  run: 'coin', id: g.id, calls: g.calls.split('') as Call[], stake: g.stakeMicro / 1e6, lockAt: g.lockAt, firstAt: g.firstAt, table: g.table,
  final: g.status === 'open' ? undefined : { status: g.status, streak: g.streak, payout: g.payoutMicro / 1e6, candles: g.candles, liq: g.liq },
});

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};

async function relay<T>(method: 'GET' | 'POST', path: string, params: Record<string, string> = {}): Promise<T | { ok: false; reason: string }> {
  const url = payUrl(location.search, path, params);
  if (!url) return { ok: false, reason: 'no relay to play against' };
  try {
    const res = await fetch(url, { method, cache: 'no-store', headers: await authHeaders() });
    return (await res.json().catch(() => null) as T | null) ?? { ok: false, reason: `the relay answered ${res.status}` };
  } catch { return { ok: false, reason: 'could not reach the relay' }; }
}

/*
 * What a right call looks like — 4 Nov 2026: of five built to compare, the owner kept the sparks — thrown off the
 * candle as it closes right, a few on candle 1 and a firework by candle 9 — and ten in a row is a fireworks show over
 * the whole chart with its own long chime (`sound.jackpot`).
 */
/** A right call on the chart: its candle's index, when the screen heard it, and the streak it made. */
type HitMark = { i: number; at: number; streak: number; slow?: number };

const goHome = (e: React.MouseEvent) => {
  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate('/');
};
const onPage = (id: MenuPage) => (id === 'blog' ? location.assign('/blog') : replaceInPage(`/${id}`));

export default function CandlesPage({ relayUrl, view }: { relayUrl: string; view: CandlesView }) {
  useEffect(() => { document.title = view === 'hub' ? 'PREDICTIONS · liq.fun' : view === 'updown' ? 'UP/DOWN · liq.fun' : 'CANDLES · liq.fun'; }, [view]);
  return view === 'hub' ? <CandlesHub /> : view === 'updown' ? <UpDownGame relayUrl={relayUrl} /> : <CandlesGame relayUrl={relayUrl} />;
}

// --- the hub -------------------------------------------------------------------------------------------------------

type Pick = 'candles' | 'updown';
const PICKS: { id: Pick; name: string; line: string; path: string }[] = [
  // UP/DOWN first, CANDLES second — 4 Nov 2026, on the owner's call.
  { id: 'updown', name: 'UP/DOWN', line: `up or down in 10-60 seconds · ${UPDOWN.PAYOUT.toFixed(2)}x`, path: CANDLES_PATHS.updown },
  { id: 'candles', name: 'CANDLES', line: 'predict the next 10 candles of $PUMP', path: CANDLES_PATHS.play },
];

function CandlesHub() {
  const [soundOn, setSoundOn] = useState(soundEnabled);
  const [pick, setPick] = useState<Pick>(() => (store.get('liq.predictions.pick') === 'candles' ? 'candles' : 'updown'));
  useEffect(() => store.set('liq.predictions.pick', pick), [pick]);
  const go = useCallback(() => navigate(PICKS.find((x) => x.id === pick)!.path), [pick]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') { e.preventDefault(); go(); }
      else if (e.key === 'Escape') navigate('/');
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setPick((p) => (p === 'candles' ? 'updown' : 'candles')); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);
  return (
    <div className="ph cd-hub">
      <GridFloor animated />
      <FlyLayer />
      <AccountMenu
        onConnect={() => { location.href = '/?signin=connect'; }}
        soundOn={soundOn}
        onToggleSound={() => { setSoundEnabled(!soundOn); setSoundOn(!soundOn); refreshMusic(); }}
        onPage={onPage}
      />
      <a className="corner-logo" href="/" onClick={goHome} aria-label="Back to the title screen"><Logo size={26} /><LiqCount /></a>
      <div className="ph-body">
        <h1 className="ph-sr">PREDICTIONS — CANDLES and UP/DOWN</h1>
        <nav className="ph-menu" aria-label="PREDICTIONS">
          <ul className="title-menu">
            {PICKS.map((x) => (
              <li key={x.id}>
                <button type="button" className={`title-item${pick === x.id ? ' on' : ''}`} aria-current={pick === x.id ? 'page' : undefined}
                  onClick={() => (pick === x.id ? go() : setPick(x.id))}>
                  <span className="title-mark" aria-hidden="true">&#9654;</span>
                  <span className="title-item-name mono">{x.name}</span>
                  <span className="title-item-line">{x.line}</span>
                </button>
              </li>
            ))}
            <li className="ph-back">
              <a className="title-item" href="/" onClick={goHome}>
                <span className="title-mark" aria-hidden="true">&#9664;</span>
                <span className="title-item-name mono">BACK</span>
                <span className="title-item-line">to the main screen</span>
              </a>
            </li>
          </ul>
        </nav>

        {pick === 'candles' ? (
          <main className="ph-stage cd-hub-stage">
            <p className="ph-rules mono">a prediction market · the next 10 candles · 10 s each</p>
            <table className="cd-board" aria-label="What a streak pays">
              <thead><tr><th className="mono">in a row</th><th className="mono">pays</th></tr></thead>
              <tbody>
                {PAYING.map(({ k, m: x }) => (
                  <tr key={k} className={k === N ? 'top' : ''} style={{ ['--w' as string]: `${((Math.log2(x) + 1) / (Math.log2(TOP) + 1)) * 100}%` }}>
                    <td className="cd-board-k">{k === N ? `all ${N}` : k}</td>
                    <td className="cd-board-m"><span className="cd-board-bar" aria-hidden />{x}x</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="cd-board-note">A game lasts about two minutes: three right in a row returns your stake. A game liquidated mints {CANDLES.LIQ_BY_MISS[0]} to {CANDLES.LIQ_BY_MISS[CANDLES.LIQ_BY_MISS.length - 1]} LIQ a dollar.</p>
          </main>
        ) : <UpDownHubStage />}

        {pick === 'candles' ? (
          <section className="ph-panel" key="candles">
            <p className="ph-panel-tag mono">02 · $PUMP · 10 candles of 10 s</p>
            <h2 className="ph-panel-name">Candles</h2>
            <p className="ph-short">Predict the next 10 candles of $PUMP green or red. Three in a row returns your stake.</p>
            <p className="ph-panel-blurb">Predict the next 10 candles of $PUMP: green or red. Every right call extends your streak — three in a row returns your stake, all ten pays {TOP}x. Trade FREE for nothing, or stake real USDC, settled on the live price.</p>
            <p className="ph-what">FREE, or ${S_MIN}–${S_MAX} · USDC on Solana</p>
            <button type="button" className="ph-go" onClick={go}>Trade<kbd>enter</kbd></button>
          </section>
        ) : (
          <section className="ph-panel" key="updown">
            <p className="ph-panel-tag mono">01 · $PUMP · 10-60 s</p>
            <h2 className="ph-panel-name">Up/Down</h2>
            <p className="ph-short">Pick 10 to 60 seconds and UP or DOWN. Right at the bell pays {UPDOWN.PAYOUT.toFixed(2)}x your stake.</p>
            <p className="ph-panel-blurb">Pick a window of 10 to 60 seconds and UP or DOWN. The entry is the price a second after you press; if the price at the bell is on your side, it pays {UPDOWN.PAYOUT.toFixed(2)}x your stake. Open as many as you like, a few seconds apart.</p>
            <p className="ph-what">FREE, or ${UPDOWN.STAKE_RANGE[0]}–${UPDOWN.STAKE_RANGE[1]} · USDC on Solana</p>
            <button type="button" className="ph-go" onClick={go}>Trade<kbd>enter</kbd></button>
          </section>
        )}
      </div>
    </div>
  );
}

// --- the game ------------------------------------------------------------------------------------------------------

function CandlesGame({ relayUrl }: { relayUrl: string }) {
  // The feed: the relay's quotes, its clock, and the edge the chart draws to.
  const { quotes, offset, target, feed, serverNow, edgeNow } = usePumpFeed(relayUrl);

  // The player's choices.
  const [calls, setCalls] = useState<Call[]>(() => {
    const s = store.get('liq.candles.calls');
    return s && /^[GR]{10}$/.test(s) ? (s.split('') as Call[]) : (Array(N).fill('G') as Call[]);
  });
  useEffect(() => store.set('liq.candles.calls', calls.join('')), [calls]);
  const [stakeAt, setStakeAt] = useState(() => {
    // A remembered stake if there is one; else $20 signed in, FREE signed out — as the trading game opens.
    const kept = store.get('liq.candles.stake');
    const i = kept === null ? -1 : STOPS.indexOf(Number(kept));
    return i >= 0 ? i : session() ? STOPS.indexOf(CANDLES.STAKE) : 0;
  });
  const stake = STOPS[stakeAt]!;
  useEffect(() => store.set('liq.candles.stake', String(stake)), [stake]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<FlashEvent | null>(null);
  /** What a win's flash reads: dollars, or the multiple when the game was played for nothing. */
  const [flashText, setFlashText] = useState<string | undefined>(undefined);

  const who = useSyncExternalStore(watchSession, session);
  const p = useSyncExternalStore(watchPurse, purse);
  const balance = p.creditMicro === null ? null : p.creditMicro / 1e6;
  useEffect(() => { if (who) void refreshPurse(); }, [who]);

  // The game: one at a time, kept in a ref for the drawing loop.
  const [game, setGameState] = useState<Game | null>(null);
  const gameRef = useRef<Game | null>(null);
  const setGame = useCallback((g: Game | null) => { gameRef.current = g; setGameState(g); }, []);
  const running = !!game && !game.final;

  // The relay's figures for a settled game, held until its coins are thrown (see the poll below).
  const pendingLedger = useRef<{ id: string; creditMicro: number; liq: number } | null>(null);
  const applyLedger = useCallback(() => {
    const p = pendingLedger.current;
    if (!p) return;
    pendingLedger.current = null;
    fromLedger({ creditMicro: p.creditMicro, liq: p.liq }, null);
    arenaSettled(p.liq);
  }, []);

  // Leaving the screen with a result still held lets it in, rather than leaving the corners behind.
  useEffect(() => () => applyLedger(), [applyLedger]);

  // A COIN RUN game outlives the tab: on return, the relay's open one is picked up again.
  useEffect(() => {
    if (!who || gameRef.current) return;
    void relay<{ ok: true; game: ServerGame | null }>('GET', '/candles/latest').then((r) => {
      if (r.ok && r.game && r.game.status === 'open' && !gameRef.current) setGame(fromServer(r.game));
    });
  }, [who, setGame]);

  // Its result is the relay's: asked for once a second while it runs.
  useEffect(() => {
    if (!game || game.run !== 'coin' || game.final || !game.id) return;
    const id = game.id;
    const t = setInterval(() => {
      void relay<{ ok: true; game: ServerGame; creditMicro: number; liqTotal: number }>('GET', '/candles/game', { id }).then((r) => {
        const g = gameRef.current;
        if (!r.ok || !g || g.id !== id || g.final) return;
        if (r.game.status !== 'open') {
          setGame(fromServer(r.game));
          /*
           * The relay's balance and LIQ wait for the coins — 3 Nov 2026, reported as coins flying while the figure
           * stood still. The relay often answers before the screen has drawn the candle that ended the game, and a
           * corner told then counts up at once, before a coin has left. So its figures are held until the loop has
           * thrown the coins, and the corner, told then, counts up as they land (`useCountUp`'s landing window).
           */
          pendingLedger.current = { id, creditMicro: r.creditMicro, liq: r.liqTotal };
          if (heard.current.id === `${g.lockAt}` && heard.current.thrown) applyLedger();
        }
      });
    }, 1000);
    return () => clearInterval(t);
  }, [game, setGame]);

  // Sound: the trading game's own.
  const sound = useMemo(() => createSound(), []);
  const [soundOn, setSoundOn] = useState(soundEnabled);
  useEffect(() => {
    const unlock = () => sound.resume();
    // The press that opened the game counts, as in PERPS: a document already touched may start its audio at once.
    if (navigator.userActivation?.hasBeenActive) sound.resume();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); sound.close(); };
  }, [sound]);
  // PERPS' way in: 5-4-3-2-1 over the chart while it loads, and no press until it is over.
  const counting = useEntryCountdown(sound);

  // The coins' strikes, each at the instant its coin lands — the trading game's own wiring.
  useEffect(() => onBurst((f, landAt) => {
    const n = landAt.length;
    landAt.forEach((at, i) => {
      const p = n > 1 ? i / (n - 1) : 1;
      if (f.to === 'liq') sound.liqCoin(p, i, at); else sound.coin(p, i, at);
    });
    const last = landAt[n - 1]!;
    if (f.to === 'liq') sound.liqCoinsDone(last); else sound.coinsDone(last);
  }), [sound]);

  // The loop: the clock, the chart, the free game's settlement, and the sounds and flash of each candle.
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const heard = useRef({ id: '', n: 0, tick: -1, over: false, liq: false, thrown: false });
  const hits = useRef<HitMark[]>([]);
  // Development only: `__cdHit(streak)` throws a right call's chart effects onto the last closed candle, to look at;
  // `__cdDemo(k)` starts a FREE game whose first k calls are the k candles just closed, so a streak of k plays out.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    (window as unknown as { __cdDemo?: (k?: number) => void }).__cdDemo = (k = 3) => {
      const first = (Math.floor(edgeNow() / C) - k) * C;
      const cs = Array.from({ length: N }, (_, i) => {
        if (i >= k) return (i % 2 ? 'R' : 'G') as Call;
        const o = priceAt(quotes.current, first + i * C, Infinity) ?? 0, c = priceAt(quotes.current, first + (i + 1) * C, Infinity) ?? 0;
        return (c > o ? 'G' : 'R') as Call;
      });
      setGame({ run: 'free', calls: cs, stake: 0, lockAt: first - 3000, firstAt: first, table: CANDLES.PAYTABLE });
    };
    // `__cdRig()`, with a tape replaying (`__cdTape`), sets the ten calls to what the tape says the next ten candles
    // will do, for a press now — so a ten-in-a-row can be filmed on real recorded prices.
    (window as unknown as { __cdRig?: () => number }).__cdRig = () => {
      const ticks = (window as unknown as { __cdTape?: { ticks?: [number, number][] } }).__cdTape?.ticks ?? [];
      const all = ticks.map(([t, px]) => ({ t, px }));
      const first = firstCandleAt(serverNow());
      const cs = Array.from({ length: N }, (_, i) => {
        const o = priceAt(all, first + i * C, Infinity) ?? 0, c = priceAt(all, first + (i + 1) * C, Infinity) ?? 0;
        return (c > o ? 'G' : 'R') as Call;
      });
      setCalls(cs);
      return serverNow() % C;
    };
    (window as unknown as { __cdServerMod?: () => number }).__cdServerMod = () => serverNow() % C;
    (window as unknown as { __cdHit?: (n?: number, slow?: number) => void }).__cdHit = (n = 1, slow = 1) => {
      hits.current.push({ i: Math.floor(edgeNow() / C) - 1, at: performance.now(), streak: n, slow });
    };
  }, [edgeNow, serverNow]);
  const callsRef = useRef(calls);
  callsRef.current = calls;
  const [, setTick] = useState(0);
  useEffect(() => {
    let raf = 0; let last = performance.now();
    const view: View = { lo: 0, hi: 0, idx: 0, shiftAt: 0 };
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let seq = 0;
    const frame = (now: number) => {
      const dt = Math.min(100, now - last); last = now;
      offset.current = trackClock(offset.current, target.current, dt);
      const edge = edgeNow();
      const g = gameRef.current;
      const prog = g ? progress(g.calls, g.firstAt, quotes.current, edge) : null;
      if (g && prog) {
        if (heard.current.id !== `${g.lockAt}`) heard.current = { id: `${g.lockAt}`, n: 0, tick: -1, over: false, liq: false, thrown: false };
        const hh = heard.current;
        // The last five seconds before candle 1 tick; candle 1 opens on the gong.
        const left = Math.ceil((g.firstAt - edge) / 1000);
        if (!g.final && left >= 1 && left <= 5 && left !== hh.tick) { hh.tick = left; sound.countdown(1 - (left - 1) / 5); }
        if (!g.final && left <= 0 && hh.tick > 0) { hh.tick = 0; sound.roundStart(); }
        const shown = g.final?.candles.length ? g.final.candles : prog.candles;
        while (hh.n < shown.length) {
          const c = shown[hh.n]!;
          hh.n++;
          if (c.hit) {
            sound.coin(hh.n / N, hh.n);
            hits.current.push({ i: Math.round(g.firstAt / C) + hh.n - 1, at: performance.now(), streak: hh.n });
            if (hh.n === N) sound.jackpot();
          }
          else if (payoutMultiple(hh.n - 1, g.table) === 0) {
            // A miss that leaves nothing to pay is a liquidation, said as the trading game says it: the klaxon
            // and `liquidated`, on the candle that ended it rather than when the relay's answer lands.
            // A staked game mints LIQ for it — 10, 20 or 30 a dollar by the candle — shown and flown to the corner
            // now, as FLASH PERPS does, and confirmed by the relay's total when it settles.
            hh.liq = true;
            sound.liquidate();
            const liq = g.run === 'coin' ? liqForMiss(hh.n - 1, g.stake, g.table) : 0;
            setFlash(liq > 0 ? { kind: 'liquidated', seq: ++seq, liq } : { kind: 'liquidated', seq: ++seq });
            if (liq > 0) flyCoins('liq', liq, PAY_LAUNCH_MS);
            hh.thrown = true;
            applyLedger();
          }
        }
        // FREE RUN settles here, on the rules the relay uses.
        if (g.run === 'free' && !g.final && prog.done) {
          const status = prog.void ? 'void' : payoutMultiple(prog.streak, g.table) > 0 ? 'won' : 'lost';
          const payout = prog.void ? g.stake : g.stake * payoutMultiple(prog.streak, g.table);
          setGame({ ...g, final: { status, streak: prog.streak, payout: prog.void ? 0 : payout, candles: prog.candles } });
        }
        if (g.final && !hh.over) {
          hh.over = true;
          if (g.final.status === 'void') { hh.thrown = true; applyLedger(); }
          if (g.final.status !== 'void') {
            const m = payoutMultiple(g.final.streak, g.table);
            if (m > 0) sound.lock(Math.max(0.01, g.final.payout - g.stake));
            if (g.final.streak === N) sound.coinsDone();
            if (m > 0) {
              setFlashText(g.stake === 0 ? `${m}x` : money(g.final.payout));
              setFlash({ kind: 'win', banked: g.final.payout, seq: ++seq, pays: g.run === 'coin' });
              // A staked win flies its dollars to the balance, as FLASH PERPS does; the count waits for them.
              if (g.run === 'coin') flyCoins('usd', Math.round(g.final.payout * 1e6), PAY_LAUNCH_MS);
              hh.thrown = true;
              applyLedger();
            }
            else if (!hh.liq) {
              hh.liq = true;
              sound.liquidate();
              setFlash(g.final.liq ? { kind: 'liquidated', seq: ++seq, liq: g.final.liq } : { kind: 'liquidated', seq: ++seq });
              if (g.final.liq) flyCoins('liq', g.final.liq, PAY_LAUNCH_MS);
              hh.thrown = true;
              applyLedger();
            }
            // Whatever else ended it (a liquidation already flown), the relay's figures are free to land now.
            if (!hh.thrown) { hh.thrown = true; applyLedger(); }
          }
        }
      }
      const cv = canvas.current;
      if (hits.current.length) hits.current = hits.current.filter((x) => now - x.at < fxLife(x) * (x.slow ?? 1));
      if (cv) draw(cv, quotes.current, edge, g, prog?.candles ?? [], callsRef.current, view, reduced, hits.current);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const t = setInterval(() => setTick((x) => x + 1), 250);
    return () => { cancelAnimationFrame(raf); clearInterval(t); };
  }, [sound, setGame, applyLedger]);

  // Playing.
  // FREE moves no money: it is played here, by the same rules, and its wins read as multiples. A stake goes to the relay.
  const local = stake === 0;
  const broke = stake > 0 && balance !== null && balance < stake;
  const play = async () => {
    if (running || busy || counting > 0) return;
    setNotice(null);
    if (local) {
      const lockAt = serverNow();
      sound.open(1);
      setGame({ run: 'free', calls: [...calls], stake, lockAt, firstAt: firstCandleAt(lockAt), table: CANDLES.PAYTABLE });
      return;
    }
    if (!who) { location.href = '/?signin=connect'; return; }
    if (broke) { openDeposit(); return; }
    setBusy(true);
    const r = await relay<{ ok: true; game: ServerGame; creditMicro: number; liqTotal: number }>('POST', '/candles/start', { calls: calls.join(''), stake: String(stake) });
    setBusy(false);
    if (!r.ok) { setNotice(r.reason); return; }
    sound.open(1);
    fromLedger({ creditMicro: r.creditMicro, liq: r.liqTotal ?? purse().liq ?? 0 }, null);
    setGame(fromServer(r.game));
  };

  // Keys: 1-0 flip a call, enter plays, escape goes back to the hub.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.isContentEditable)) return;
      if (/^[0-9]$/.test(e.key) && !running) {
        const i = e.key === '0' ? 9 : Number(e.key) - 1;
        setCalls((cs) => cs.map((c, j) => (j === i ? (c === 'G' ? 'R' : 'G') : c)));
      } else if (e.key === 'Enter') { e.preventDefault(); void play(); }
      else if (e.key === 'Escape') navigate(CANDLES_PATHS.hub);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // What the controls say now.
  const edge = edgeNow();
  const prog = game ? progress(game.calls, game.firstAt, quotes.current, edge) : null;
  const streak = game?.final?.streak ?? prog?.streak ?? 0;
  const results = game?.final?.candles.length ? game.final.candles : (prog?.candles ?? []);
  const status = !running || !game ? null
    : edge < game.firstAt ? `candle 1 in ${Math.max(1, Math.ceil((game.firstAt - edge) / 1000))}s`
    : edge >= gameEndsAt(game.firstAt) ? 'settling…'
    : `candle ${Math.min(N, Math.floor((edge - game.firstAt) / C) + 1)} of ${N} · streak ${streak}`;
  const shownStake = game && running ? game.stake : stake;
  const nextMult = running && game ? payoutMultiple(streak + 1, game.table) : 0;
  // The game's own calls and marks while it runs, and after it until a call is changed.
  const mine = !!game && (running || game.calls.join('') === calls.join(''));
  // The candle being played now (0-based), or the first one while it is still to open — its box pulses.
  const liveAt = running && game && edge < gameEndsAt(game.firstAt)
    ? Math.max(0, Math.floor((edge - game.firstAt) / C)) : -1;
  const waiting = running && !!game && edge < game.firstAt;
  const table = mine && game ? game.table : CANDLES.PAYTABLE;
  const flip = (i: number) => { if (!running) setCalls((cs) => cs.map((c, j) => (j === i ? (c === 'G' ? 'R' : 'G') : c))); };
  const goLabel = !local && !who ? 'CONNECT WALLET' : 'TRADE';
  /** What a streak is worth on screen: dollars at a stake, the multiple when free. */
  const worth = (m: number) => (shownStake === 0 ? `${m}x` : money(m * shownStake));

  return (
    <div className="app cd-app">
      <GridFloor animated />
      <Corners
        soundOn={soundOn}
        onToggleSound={() => setSoundOn(sound.toggle())}
        onLeave={() => navigate(CANDLES_PATHS.hub)}
        onPage={onPage}
      />
      <div className="stage">
        <div className="banners">
          {feed === 'reconnecting' && <div className="banner warnbanner">Reconnecting to the price feed…</div>}
          {notice && <div className="banner err">{notice}</div>}
          {game?.final?.status === 'void' && <div className="banner warnbanner">The price feed dropped at a candle — the game is void and the stake is back.</div>}
        </div>
        <canvas ref={canvas} className="chart cd-chart" />
      </div>
      <div className="controls cd-controls">
        <div className={'stakedock' + (running ? ' away' : '')} aria-hidden={running} style={{ ['--f' as string]: String(stakeAt / (STOPS.length - 1)) }}>
          <div className="stakedock-inner">
            <input type="range" min={0} max={STOPS.length - 1} step={1} value={stakeAt} disabled={running} tabIndex={running ? -1 : 0}
              aria-label="Stake" aria-valuetext={stakeLabel(stake)}
              onChange={(e) => { const i = Number(e.target.value); if (i !== stakeAt) sound.stakeTick(i / (STOPS.length - 1)); setStakeAt(i); }} />
            <span className="stake-line" aria-hidden />
            <span className="stake-thumb mono" aria-hidden>{stakeLabel(stake)}</span>
          </div>
        </div>
        <div className="cd-calls" role="group" aria-label="Your ten calls">
          {calls.map((c, i) => {
            const r = mine ? results[i] : undefined;
            const dead = mine && results.some((x) => !x.hit) && i >= results.length;
            const shownCall = mine ? game!.calls[i]! : c;
            return (
              <button key={i} type="button"
                className={`cd-call ${shownCall === 'G' ? 'g' : 'r'}${r ? (r.hit ? ' hit' : ' miss') : ''}${dead ? ' dead' : ''}${
                  running && !r && i === streak && table[i + 1]! > 0 ? ' due' : ''}${
                  !r && i === liveAt ? (waiting ? ' soon' : ' live') : ''}`}
                aria-current={!r && i === liveAt && !waiting ? 'step' : undefined}
                onClick={(e) => { e.currentTarget.blur(); flip(i); }} disabled={running}
                aria-label={`Candle ${i + 1}: ${shownCall === 'G' ? 'green' : 'red'}${r ? (r.hit ? ', right' : ', wrong') : ''}${
                  table[i + 1]! > 0 ? `, ${i + 1} in a row pays ${table[i + 1]}x` : ''}`}>
                <span className="cd-call-no mono">{i + 1}</span>
                <span className="cd-call-mark mono" aria-hidden="true">{r ? (r.hit ? '✓' : '✗') : shownCall === 'G' ? '▲' : '▼'}</span>
                {/* What a streak reaching this candle pays — the ladder that ran along the top, moved onto its chips. */}
                <span className="cd-call-x mono" aria-hidden="true">{table[i + 1]! > 0 ? `${table[i + 1]}x` : '–'}</span>
              </button>
            );
          })}
        </div>
        {running ? (
          // Until candle 1 opens it counts down; from then the chart and the chips say it all, and it fades, keeping its
          // room so nothing jumps (4 Nov 2026, asked for).
          <div className={`btn cd-status mono${waiting ? '' : ' gone'}`} role="status" aria-hidden={!waiting}>
            <span>{status}</span>
            {nextMult > 0 && <span className="cd-status-next">next right call → {worth(nextMult)}</span>}
          </div>
        ) : !local && who && broke ? (
          // Short of the stake: FLASH PERPS' own plate, which opens the deposit window.
          <button type="button" className="btn deposit-plate mono cd-play" onClick={(e) => { e.currentTarget.blur(); openDeposit(); }}>
            deposit to trade
          </button>
        ) : (
          <button type="button" className="btn long cd-play" disabled={busy || counting > 0}
            onClick={(e) => { e.currentTarget.blur(); void play(); }}>
            {busy ? 'SENDING…' : goLabel}
          </button>
        )}
        <div className="controls-meta">
          <FeedBadge status={feed} silentMs={0} label={DEFAULT_COIN} />
        </div>
      </div>
      <EntryCountdown n={counting} left={`$${DEFAULT_COIN}`} right={`${TOP}x`} />
      <FlyLayer />
      {flash && <EventFlash key={flash.seq} event={flash} text={flash.kind === 'win' ? flashText : undefined} />}
      {flash?.kind === 'win' && <WinSparks key={`s${flash.seq}`} />}
    </div>
  );
}

// --- the chart -----------------------------------------------------------------------------------------------------

type View = { lo: number; hi: number; idx: number; shiftAt: number };
/** How long the chart takes to slide one bar left when a candle opens. */
const SHIFT_MS = 280;
const slideEase = (t: number) => 1 - (1 - t) ** 3;
/** Whether called columns run past the right edge: the last call lies further ahead than the columns shown. */
const callsRunPast = (firstIdx: number, idx: number, ahead: number) => firstIdx + N - 1 > idx + ahead;

/**
 * The candle chart, a bar at a time: the forming candle stands in a fixed column with the ten called ones to its
 * right, and when the next candle opens everything slides one bar left. The candles stand above
 * the floor's horizon, and the calls' marks sit on a row at its edge.
 */
/** How long a right call's sparks last; ten in a row, its fireworks. */
const fxLife = (h: HitMark) => (h.streak >= N ? 4_400 : 1_400);

/** A small seeded random, so a burst of sparks is the same burst on every frame it is drawn. */
const seeded = (a: number, b: number) => {
  let x = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 1, 0xc2b2ae35);
  x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d); x ^= x >>> 12;
  return (x >>> 0) / 2 ** 32;
};

/**
 * Ten in a row: nine rockets climb from the floor and burst across the chart over about four seconds, in mint, ours,
 * white and gold, each burst a ring of sparks falling as it fades. Closed form in `age`, seeded by the candle, so every
 * frame draws the same show.
 */
const FW_COLOURS = ['#7df0ce', '#ff6f86', '#ffffff', '#ffd479'];
function fireworks(ctx: CanvasRenderingContext2D, age: number, seed: number, w: number, top: number, bottom: number) {
  const BURSTS = 9, RISE = 380, LIFE = 1_500, PARTS = 60;
  for (let b = 0; b < BURSTS; b++) {
    const t0 = 120 + b * 330 + seeded(seed, 1000 + b) * 160;
    const bx = w * (0.12 + 0.76 * seeded(seed, 2000 + b));
    const by = top + (bottom - top) * (0.1 + 0.38 * seeded(seed, 3000 + b));
    const colour = FW_COLOURS[b % FW_COLOURS.length]!;
    const e = age - t0;
    if (e < -RISE || e > LIFE) continue;
    if (e < 0) {
      // The rocket climbing, a short bright trail behind it.
      const f = 1 + e / RISE;
      const ry = bottom + (by - bottom) * (1 - (1 - f) ** 2);
      ctx.globalAlpha = 0.9; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(bx, ry); ctx.lineTo(bx, ry + 14); ctx.stroke();
      continue;
    }
    const tt = e / 1000;
    const fade = 1 - e / LIFE;
    if (e < 90) { // the flash of the burst
      ctx.globalAlpha = 1 - e / 90; ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(bx, by, 10 + e / 6, 0, Math.PI * 2); ctx.fill();
    }
    for (let j = 0; j < PARTS; j++) {
      const a = (j / PARTS) * Math.PI * 2 + seeded(seed + b, j) * 0.2;
      const v = 110 + 70 * seeded(seed + b, j + 500);
      const drag = 1 - Math.exp(-tt * 2.2);
      const px = bx + Math.cos(a) * v * drag / 2.2, py = by + Math.sin(a) * v * drag / 2.2 + 90 * tt * tt;
      ctx.globalAlpha = fade * (j % 3 === 0 ? 1 : 0.8);
      ctx.fillStyle = j % 5 === 0 ? '#ffffff' : colour;
      ctx.fillRect(px - 1.2, py - 1.2, 2.4, 2.4);
    }
  }
}

function draw(cv: HTMLCanvasElement, qs: readonly Quote[], edge: number, g: Game | null, done: CandleResult[], preview: Call[],
  view: View, reduced: boolean, hits: readonly HitMark[] = []) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  // Nothing to draw yet: the entry countdown says what the screen is doing, as PERPS' chart leaves it to its own.
  if (!qs.length) return;
  // Under the page's corners — the mark and LIQ on the left, the balance on the right, drawn over the canvas's top —
  // since the ladder strip went and the chart starts right under them (4 Nov 2026, reported): the columns, the
  // forming candle's seconds and its frame begin below them.
  const cvTop = cv.getBoundingClientRect().top;
  const top = 14 + Math.max(0, 52 - cvTop);
  const horizon = innerHeight * (1 - GRID_VH) - cvTop;
  const labels = Math.min(h - 6, Math.max(top + 130, horizon + 12));
  const bottom = labels - 20;

  // Columns: the forming candle, the columns ahead of it, and as much history as the width allows. A phone shows
  // three ahead rather than all ten: the ten calls are in the
  // boxes under the chart, and the rest come into view a bar at a time, so the width goes to the chart itself.
  const phone = w < 520;
  const tagW = phone ? 66 : 84; // the price tag's margin on the right, clear of the last column
  const ahead = phone ? 3 : AHEAD;
  const cols = Math.max(ahead + 7, Math.min(36, Math.round((w - tagW) / (phone ? 24 : 44))));
  const colW = (w - tagW) / cols;
  const nowCol = cols - ahead - 1;
  const plotW = w - tagW;
  const idx = Math.floor(edge / C);
  if (idx !== view.idx) { view.shiftAt = view.idx && idx === view.idx + 1 && !reduced ? performance.now() : 0; view.idx = idx; }
  const t = view.shiftAt ? Math.min(1, (performance.now() - view.shiftAt) / SHIFT_MS) : 1;
  const lag = (1 - slideEase(t)) * colW;
  const X = (i: number) => (nowCol + (i - idx) + 0.5) * colW + lag;

  // The calls drawn: the game's while it runs and a few seconds after, else the next game as if played now.
  const showGame = !!g && (!g.final || edge < g.firstAt + Math.max(1, g.final.candles.length) * C + 4000);
  const first = showGame ? g!.firstAt : firstCandleAt(edge);
  const calls = showGame ? g!.calls : preview;
  const firstIdx = Math.round(first / C);
  const missAt = showGame ? done.findIndex((d) => !d.hit) : -1;

  // Candles, bucket by bucket.
  type K = { i: number; o: number; c: number; hi: number; lo: number };
  const ks: K[] = [];
  let j = 0;
  for (let i = idx - nowCol - 2; i <= idx; i++) {
    const s = i * C, e = Math.min(s + C, edge);
    const o = priceAt(qs, s, Infinity);
    if (o === null) continue;
    while (j < qs.length && qs[j]!.t <= s) j++;
    let hi = o, lo = o, last = o, k = j;
    while (k < qs.length && qs[k]!.t <= e) { const px = qs[k]!.px; if (px > hi) hi = px; if (px < lo) lo = px; last = px; k++; }
    ks.push({ i, o, c: last, hi, lo });
  }
  if (!ks.length) return;
  let lo = Infinity, hi = -Infinity;
  for (const k of ks) { lo = Math.min(lo, k.lo); hi = Math.max(hi, k.hi); }
  const mid = (lo + hi) / 2;
  const span = Math.max(hi - lo, mid * 4e-4);
  const tlo = mid - span * 0.62, thi = mid + span * 0.62;
  // The range opens fast and closes slowly, and never leaves a candle off the plot.
  if (!view.hi) { view.lo = tlo; view.hi = thi; } else {
    view.lo += (tlo - view.lo) * (tlo < view.lo ? 0.35 : 0.06);
    view.hi += (thi - view.hi) * (thi > view.hi ? 0.35 : 0.06);
    view.lo = Math.min(view.lo, lo); view.hi = Math.max(view.hi, hi);
  }
  const Y = (px: number) => top + (1 - (px - view.lo) / (view.hi - view.lo)) * (bottom - top);

  const mint = '#7df0ce', red = '#ff6f86';
  const small = colW > 30 ? 11 : 9;
  ctx.textAlign = 'center';

  // Columns past the plot's right edge are not drawn into the tag's margin.
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, plotW, h); ctx.clip();
  // The ten called: a tinted column each, dashed while still ahead. In the 2 s before a candle opens the next one is
  // too close to call, so the game starts a column later and that column stays empty.
  for (let n = 1; n <= calls.length; n++) {
    const i = firstIdx + n - 1, x = X(i);
    if (x < -colW || x > w + colW) continue;
    const col = calls[n - 1] === 'G' ? mint : red;
    const res = showGame ? done[n - 1] : undefined;
    const dead = missAt >= 0 && n - 1 > missAt;
    const a = (showGame ? 1 : 0.6) * (dead ? 0.28 : 1);
    /*
     * The column being played blinks as its chip does — 0.9 s, its fill brighter and a solid glowing frame in its
     * colour — and the first one, while the game waits for it, breathes its frame on 1.6 s (4 Nov 2026, asked for).
     */
    const running = showGame && !g!.final;
    const live = running && !res && i === idx && edge >= g!.firstAt;
    const soon = running && n === 1 && edge < g!.firstAt;
    const beat = (ms: number) => (reduced ? 1 : 0.5 - 0.5 * Math.cos((2 * Math.PI * performance.now()) / ms));
    const pulse = live ? beat(900) : soon ? beat(1600) : 0;
    ctx.globalAlpha = a * (live ? 0.07 + 0.16 * pulse : 0.07); ctx.fillStyle = col;
    ctx.fillRect(x - colW / 2 + 1, top, colW - 2, bottom - top);
    ctx.globalAlpha = a;
    if (live || soon) {
      ctx.strokeStyle = col; ctx.lineWidth = 1.2;
      ctx.globalAlpha = a * (live ? 0.55 + 0.45 * pulse : 0.35 + 0.65 * pulse);
      if (!reduced) { ctx.shadowColor = col; ctx.shadowBlur = (live ? 18 : 12) * pulse; }
      ctx.strokeRect(x - colW / 2 + 1.5, top + 0.5, colW - 3, bottom - top - 1);
      ctx.shadowBlur = 0;
      ctx.globalAlpha = a;
    } else if (i > idx && !res) {
      ctx.strokeStyle = col; ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
      ctx.strokeRect(x - colW / 2 + 1.5, top + 0.5, colW - 3, bottom - top - 1);
      ctx.setLineDash([]);
    }
    // Under each column its call's triangle and nothing else: the numbers and the ✓/✗ are on the chips below.
    ctx.fillStyle = col; ctx.font = `${small}px Menlo, monospace`;
    ctx.fillText(calls[n - 1] === 'G' ? '▲' : '▼', x, labels);
    ctx.globalAlpha = 1;
  }

  // The candles themselves; the forming one glows.
  const bw = Math.max(3, colW * 0.58);
  for (const k of ks) {
    const x = X(k.i);
    if (x < -colW || x > w + colW) continue;
    const up = k.c > k.o, flat = k.c === k.o;
    const col = flat ? 'rgba(231,214,214,.6)' : up ? mint : red;
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, Y(k.hi)); ctx.lineTo(Math.round(x) + 0.5, Y(k.lo)); ctx.stroke();
    const y0 = Y(Math.max(k.o, k.c)), y1 = Y(Math.min(k.o, k.c));
    if (k.i === idx) { ctx.shadowColor = col; ctx.shadowBlur = 12; }
    ctx.fillRect(x - bw / 2, y0, bw, Math.max(1.5, y1 - y0));
    ctx.shadowBlur = 0;
  }

  // A right call throws sparks off its candle's close, more, faster and longer-lived the longer the streak: a few on
  // candle 1, a firework by candle 9. Ten in a row is a fireworks show over the whole chart.
  if (!reduced) {
    const nowMs = performance.now();
    for (const hm of hits) {
      const age = (nowMs - hm.at) / (hm.slow ?? 1);
      const k = ks.find((q) => q.i === hm.i);
      if (k) {
        const x = X(k.i), yc = Y(k.c);
        const n = Math.min(90, 8 + 9 * hm.streak);
        const life = 650 + 45 * hm.streak;
        const sp = 1 + 0.14 * hm.streak;
        for (let j = 0; j < n; j++) {
          const lj = life * (0.6 + 0.4 * seeded(hm.i, j * 3));
          if (age > lj) continue;
          const tt = age / 1000;
          const a = -Math.PI / 2 + (seeded(hm.i, j * 3 + 1) - 0.5) * Math.PI * (hm.streak >= 6 ? 2 : 1.5);
          const v = (70 + 130 * seeded(hm.i, j * 3 + 2)) * sp;
          const px = x + Math.cos(a) * v * tt, py = yc + Math.sin(a) * v * tt + 260 * tt * tt;
          const vx = Math.cos(a) * v, vy = Math.sin(a) * v + 520 * tt;
          ctx.globalAlpha = 1 - age / lj;
          ctx.strokeStyle = j % 4 === 0 ? '#ffffff' : mint; ctx.lineWidth = j % 4 === 0 ? 1.2 : 1.6;
          ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px - vx * 0.018, py - vy * 0.018); ctx.stroke();
        }
      }
      if (hm.streak >= N) fireworks(ctx, age, hm.i, plotW, top, bottom);
      ctx.globalAlpha = 1;
    }
  }

  // Calls still to come past the edge fade out there, which says the row goes on.
  if (callsRunPast(firstIdx, idx, ahead)) {
    ctx.globalCompositeOperation = 'destination-out';
    const fade = ctx.createLinearGradient(plotW - colW * 0.9, 0, plotW, 0);
    fade.addColorStop(0, 'rgba(0,0,0,0)'); fade.addColorStop(1, 'rgba(0,0,0,1)');
    ctx.fillStyle = fade; ctx.fillRect(plotW - colW * 0.9, 0, colW * 0.9, h);
    ctx.globalCompositeOperation = 'source-over';
  }
  ctx.restore();

  // The price now: a dashed line from the forming candle to the right edge, its tag, and the candle's seconds left.
  const now = ks[ks.length - 1]!.c;
  const xe = X(idx) + bw / 2 + 3, ye = Y(now);
  ctx.strokeStyle = 'rgba(231,214,214,.35)'; ctx.setLineDash([2, 4]);
  ctx.beginPath(); ctx.moveTo(xe, ye); ctx.lineTo(w - tagW + 4, ye); ctx.stroke(); ctx.setLineDash([]);
  const label = fmtPx(now);
  ctx.font = '11px Menlo, monospace';
  const tw = ctx.measureText(label).width + 10;
  // Never past the right edge: `0.0043987` is a 70 px tag against the 60 px a phone's margin leaves.
  const tx = Math.min(w - tagW + 6, w - 2 - tw);
  ctx.fillStyle = 'rgba(231,214,214,.92)';
  ctx.beginPath(); ctx.roundRect(tx, ye - 9, tw, 18, 4); ctx.fill();
  ctx.fillStyle = '#0b0608'; ctx.textAlign = 'left'; ctx.fillText(label, tx + 5, ye + 4);
  const left = Math.max(1, Math.ceil(((idx + 1) * C - edge) / 1000));
  ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(231,214,214,.5)'; ctx.font = '10px Menlo, monospace';
  ctx.fillText(`${left}`, X(idx), top - 2);
}
