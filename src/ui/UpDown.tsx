import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { UPDOWN } from '../engine/config.ts';
import { priceAt } from '../engine/candles.ts';
import { newTrade, outcome, type Dir, type Outcome, type Trade } from '../engine/updown.ts';
import { DEFAULT_COIN } from '../feed/hyperliquid.ts';
import { createSound, soundEnabled } from '../audio/sound.ts';
import { GridFloor } from './GridFloor.tsx';
import { Chart, type ChartMark } from './Chart.tsx';
import { FlyLayer } from './FlyLayer.tsx';
import { Corners, EventFlash, FeedBadge } from './parts.tsx';
import { WinSparks } from './WinSparks.tsx';
import { trackClock } from './edge.ts';
import { EntryCountdown, useEntryCountdown } from './EntryCountdown.tsx';
import { usePumpFeed } from './pumpFeed.ts';
import { CANDLES_PATHS, navigate, replaceInPage } from './nav.ts';
import type { FlashEvent } from './useGame.ts';
import type { MenuPage } from './pages.tsx';
import { session, watchSession } from '../auth/supabase.ts';
import { openDeposit } from './Deposit.tsx';
import { authHeaders, payUrl } from './pay.ts';
import { arenaSettled, fromLedger, purse, refreshPurse, watchPurse } from './purse.ts';
import { PAY_LAUNCH_MS, flyCoins, onBurst } from './fly.ts';

/*
 * UP/DOWN — 4 Nov 2026, on the owner's brief: the trading game's line chart, a window of 10-60 s and UP or DOWN. The
 * entry is the price a second after the press (the button drains over that second, as a PERPS open does); at the
 * bell, the right side of the entry pays 1.8x, the wrong side nothing, and a tie is a loss, as in CANDLES. Trades
 * overlap freely: the only spacing is the cooldown between presses, as PERPS'.
 *
 * FREE is played here and moves nothing. A stake goes to the relay (`server/updown.ts`), which takes it, stamps the
 * trade with its own clock and settles it on its own quotes; the screen draws the trade at the relay's times. The
 * flash and its sound land on the bell as the screen sees it; the coins fly — dollars to the balance on a win, LIQ to
 * its corner on a loss — once the relay has said so, and the corner counts up as they land.
 */

const W = UPDOWN.WINDOWS_S;
/** How long a settled trade stays in the list after the bell, for the chart to see its result. */
const LINGER_MS = 2_000;

type Live = Trade & {
  o: Outcome; heard: boolean; stake: number; landed?: boolean;
  /** A staked trade: the relay's id once it took it, what it settled, and whether its coins have flown. */
  srv?: string; sent?: boolean; final?: { status: 'won' | 'lost' | 'void'; payoutMicro: number; liq: number }; thrown?: boolean;
  /** When the screen heard the bell, so the coins leave as long after it as a PERPS payout's do. */
  heardAt?: number;
};
type ServerTrade = {
  id: string; dir: Dir; windowS: number; stakeMicro: number; pressAt: number; fillAt: number; endAt: number;
  status: 'open' | 'won' | 'lost' | 'void'; payoutMicro: number; liq: number;
};
type Ledger = { creditMicro: number; liqTotal: number };
/** The stake slider's stops: FREE, then $1-$100, as CANDLES and PERPS offer. */
const STOPS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 75, 80, 90, 100];
const money = (x: number) => `$${x.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(x) ? 0 : 2, maximumFractionDigits: 2 })}`;
const stakeLabel = (s: number) => (s === 0 ? 'FREE' : money(s));

const store = {
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* private window */ } },
};
async function relay<T>(method: 'GET' | 'POST', path: string, params: Record<string, string> = {}): Promise<T | { ok: false; reason: string }> {
  const url = payUrl(location.search, path, params);
  if (!url) return { ok: false, reason: 'no relay to trade against' };
  try {
    const res = await fetch(url, { method, cache: 'no-store', headers: await authHeaders() });
    return (await res.json().catch(() => null) as T | null) ?? { ok: false, reason: `the relay answered ${res.status}` };
  } catch { return { ok: false, reason: 'could not reach the relay' }; }
}
const onPage = (id: MenuPage) => (id === 'blog' ? location.assign('/blog') : replaceInPage(`/${id}`));
/** A multiple as the game writes it: two decimals, `1.80x`. */
const mult = (x: number) => `${x.toFixed(2)}x`;

/** What PREDICTIONS' hub shows on its stage when UP/DOWN is picked. */
export function UpDownHubStage() {
  return (
    <main className="ph-stage cd-hub-stage ud-hub-stage">
      <p className="ph-rules mono">a prediction market · up or down · 10 to 60 seconds</p>
      <div className="ud-hub-pay" aria-label={`A right call pays ${mult(UPDOWN.PAYOUT)}`}>
        <b>{mult(UPDOWN.PAYOUT)}</b>
        <span className="mono">right at the bell · stake included</span>
      </div>
      <div className="ud-hub-windows mono" aria-label="Windows">
        {W.map((s) => <span key={s}>{s}s</span>)}
      </div>
      <p className="cd-board-note">A trade lasts 10 to 60 seconds: be on the right side of the price you entered at when the bell rings.</p>
    </main>
  );
}

export default function UpDownGame({ relayUrl }: { relayUrl: string }) {
  const { quotes, offset, target, feed, edgeNow } = usePumpFeed(relayUrl);

  const [windowS, setWindowS] = useState(() => {
    const k = Number(store.get('liq.updown.window'));
    return W.includes(k) ? k : UPDOWN.WINDOW_S;
  });
  useEffect(() => store.set('liq.updown.window', String(windowS)), [windowS]);
  const [stakeAt, setStakeAt] = useState(() => {
    // A remembered stake if there is one; else $20 signed in, FREE signed out — as CANDLES and PERPS open.
    const i = STOPS.indexOf(Number(store.get('liq.updown.stake') ?? NaN));
    return i >= 0 ? i : session() ? STOPS.indexOf(20) : 0;
  });
  const stake = STOPS[stakeAt]!;
  useEffect(() => store.set('liq.updown.stake', String(stake)), [stake]);

  const who = useSyncExternalStore(watchSession, session);
  const pur = useSyncExternalStore(watchPurse, purse);
  const balance = pur.creditMicro === null ? null : pur.creditMicro / 1e6;
  useEffect(() => { if (who) void refreshPurse(); }, [who]);
  const [notice, setNotice] = useState<string | null>(null);

  // Trades, kept in a ref for the drawing loop; the screen re-renders on a 100 ms tick.
  const trades = useRef<Live[]>([]);
  const nextId = useRef(1);
  const lastPress = useRef(-Infinity);
  const [flash, setFlash] = useState<FlashEvent | null>(null);
  const [flashText, setFlashText] = useState<string | undefined>(undefined);
  const [, setTick] = useState(0);

  // The relay's balance and LIQ for settled trades, held until their coins have flown, so the corner counts up as
  // they land rather than before (the CANDLES rule).
  const pendingLedger = useRef<Ledger | null>(null);
  const applyLedger = useCallback(() => {
    const l = pendingLedger.current;
    if (!l) return;
    if (trades.current.some((t) => t.final && !t.thrown)) return;
    pendingLedger.current = null;
    fromLedger({ creditMicro: l.creditMicro, liq: l.liqTotal }, null);
    arenaSettled(l.liqTotal);
  }, []);
  useEffect(() => () => { for (const t of trades.current) t.thrown = true; applyLedger(); }, [applyLedger]);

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
    landAt.forEach((at, i) => { const q = n > 1 ? i / (n - 1) : 1; if (f.to === 'liq') sound.liqCoin(q, i, at); else sound.coin(q, i, at); });
    const last = landAt[n - 1]!;
    if (f.to === 'liq') sound.liqCoinsDone(last); else sound.coinsDone(last);
  }), [sound]);

  // A staked trade is the relay's: its open ones are picked up on a reload, and every one is followed to its end.
  const adopt = useCallback((v: ServerTrade) => {
    let t = trades.current.find((x) => x.srv === v.id);
    if (!t && v.status === 'open') {
      t = { id: nextId.current++, dir: v.dir, windowMs: v.windowS * 1000, pressAt: v.pressAt, fillAt: v.fillAt, endAt: v.endAt,
        o: { status: 'filling' }, heard: false, stake: v.stakeMicro / 1e6, srv: v.id, sent: true };
      trades.current.push(t);
    }
    if (t && v.status !== 'open' && !t.final) t.final = { status: v.status, payoutMicro: v.payoutMicro, liq: v.liq };
  }, []);
  useEffect(() => {
    if (!who) return;
    let dead = false;
    const poll = async () => {
      const r = await relay<{ ok: true; trades: ServerTrade[] } & Ledger>('GET', '/updown/trades');
      if (dead || !r.ok) return;
      for (const v of r.trades) adopt(v);
      pendingLedger.current = { creditMicro: r.creditMicro, liqTotal: r.liqTotal };
      applyLedger();
    };
    void poll();
    const id = setInterval(() => {
      // Asked for only while a staked trade is waiting on the relay's word.
      if (trades.current.some((t) => t.srv && !t.final)) void poll();
    }, 700);
    return () => { dead = true; clearInterval(id); };
  }, [who, adopt, applyLedger]);

  // What the chart draws: every filled trade, PERPS' entry dot and tag — its seconds left — and its result once settled.
  const marks = useCallback((): ChartMark[] => {
    const edge = edgeNow();
    const out: ChartMark[] = [];
    for (const t of trades.current) {
      const o = t.o;
      if (!('entry' in o) || o.entry === undefined) continue;
      const now = priceAt(quotes.current, edge, Infinity) ?? o.entry;
      out.push({
        key: t.id, tEntry: t.fillAt, pxEntry: o.entry, dir: t.dir, text: stakeLabel(t.stake), endAt: t.endAt,
        dim: o.status === 'open' && (now - o.entry) * t.dir <= 0,
        result: o.status === 'open' ? undefined : o.status === 'won' ? 'won' : 'lost',
      });
    }
    return out;
  }, [edgeNow, quotes]);

  useEffect(() => {
    let raf = 0; let last = performance.now(); let seq = 0;
    const frame = (now: number) => {
      const dt = Math.min(100, now - last); last = now;
      offset.current = trackClock(offset.current, target.current, dt);
      const edge = edgeNow();
      for (const t of trades.current) {
        t.o = outcome(t, quotes.current, edge);
        // The press is PERPS' chirp; the trade landing — its tag and lines appearing — is a tap, as if put down.
        if (!t.landed && t.o.status !== 'filling') { t.landed = true; if (t.o.status === 'open') sound.put(); }
        if (t.heard || (t.o.status === 'filling' || t.o.status === 'open')) continue;
        t.heard = true;
        const o = t.o;
        t.heardAt = now;
        const staked = !!t.srv;
        if (o.status === 'won') {
          sound.lock(Math.max(0.01, t.stake * (UPDOWN.PAYOUT - 1)));
          setFlashText(t.stake ? money(Math.round(t.stake * UPDOWN.PAYOUT * 100) / 100) : mult(UPDOWN.PAYOUT));
          setFlash({ kind: 'win', banked: t.stake * UPDOWN.PAYOUT, seq: ++seq, pays: staked });
        } else if (o.status === 'lost') {
          sound.liquidate(false);
          const liq = staked ? Math.round(t.stake * UPDOWN.LIQ_PER_LOST_USDC) : 0;
          setFlash(liq > 0 ? { kind: 'liquidated', seq: ++seq, liq } : { kind: 'liquidated', seq: ++seq });
        }
      }
      // A staked trade's coins fly once the screen has heard its bell and the relay has settled it — dollars to the
      // balance on a win, LIQ to its corner on a loss — as long after the flash as a PERPS payout's leave it.
      for (const t of trades.current) {
        if (!t.final || t.thrown || !t.heard) continue;
        t.thrown = true;
        const wait = Math.max(0, PAY_LAUNCH_MS - (now - (t.heardAt ?? now)));
        if (t.final.status === 'won' && t.final.payoutMicro > 0) flyCoins('usd', t.final.payoutMicro, wait);
        else if (t.final.status === 'lost' && t.final.liq > 0) flyCoins('liq', t.final.liq, wait);
        applyLedger();
      }
      trades.current = trades.current.filter((t) => !t.heard || (t.srv && !t.thrown) || t.endAt > edge - LINGER_MS);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    const t = setInterval(() => setTick((x) => x + 1), 100);
    return () => { cancelAnimationFrame(raf); clearInterval(t); };
  }, [sound, edgeNow, offset, target, quotes, applyLedger]);

  const edge = edgeNow();
  const coolLeft = Math.max(0, lastPress.current + UPDOWN.COOLDOWN_MS - edge);
  const live = feed === 'live' && quotes.current.length > 0;
  const filling = trades.current.find((t) => t.o.status === 'filling');

  const local = stake === 0;
  const broke = !local && balance !== null && balance < stake;
  const press = useCallback((dir: Dir) => {
    const at = edgeNow();
    if (!live || counting > 0 || at < lastPress.current + UPDOWN.COOLDOWN_MS) return;
    if (!local && !who) { location.href = '/?signin=connect'; return; }
    if (broke) { openDeposit(); return; }
    setNotice(null);
    lastPress.current = at;
    const t: Live = { ...newTrade(nextId.current++, dir, windowS, at), o: { status: 'filling' }, heard: false, stake };
    trades.current.push(t);
    sound.open(dir);
    setTick((x) => x + 1);
    if (local) return;
    // A stake: the relay takes it and stamps the trade; the screen moves the trade to the relay's times.
    void relay<{ ok: true; trade: ServerTrade } & Ledger>('POST', '/updown/start', { dir: String(dir), window: String(windowS), stake: String(stake) })
      .then((r) => {
        if (!r.ok) {
          trades.current = trades.current.filter((x) => x !== t);
          setNotice(r.reason);
          return;
        }
        Object.assign(t, { srv: r.trade.id, sent: true, pressAt: r.trade.pressAt, fillAt: r.trade.fillAt, endAt: r.trade.endAt });
        fromLedger({ creditMicro: r.creditMicro, liq: r.liqTotal }, null);
      });
  }, [edgeNow, live, windowS, sound, stake, counting, local, who, broke]);

  // Keys: up/down arrows trade, 1-6 pick a window, escape goes back to the hub.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowUp') { e.preventDefault(); press(1); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); press(-1); }
      else if (/^[1-6]$/.test(e.key)) setWindowS(W[Number(e.key) - 1]!);
      else if (e.key === 'Escape') navigate(CANDLES_PATHS.hub);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  const block = filling || counting > 0 ? null : !live ? 'waiting for a price' : coolLeft > 0 ? `cooldown ${(coolLeft / 1000).toFixed(1)}s` : null;
  const disabled = !live || coolLeft > 0 || counting > 0;
  const blur = (e: { currentTarget: HTMLButtonElement }) => e.currentTarget.blur();

  return (
    <div className="app cd-app ud-app">
      <GridFloor animated />
      <Corners soundOn={soundOn} onToggleSound={() => setSoundOn(sound.toggle())} onLeave={() => navigate(CANDLES_PATHS.hub)} onPage={onPage} />
      <div className="stage">
        <div className="banners">
          {feed === 'reconnecting' && <div className="banner warnbanner">Reconnecting to the price feed…</div>}
          {notice && <div className="banner err">{notice}</div>}
        </div>
        <Chart history={quotes} clockOffset={offset} marks={marks} aheadMs={(Math.max(...W) + 2) * 1000} coin={DEFAULT_COIN} />
      </div>
      <div className="controls ud-controls">
        <div className="ud-windows" role="radiogroup" aria-label="Window">
          {W.map((s, i) => (
            <button key={s} type="button" role="radio" aria-checked={s === windowS} className={`ud-window mono${s === windowS ? ' on' : ''}`}
              onClick={(e) => { blur(e); setWindowS(s); }} title={`${s} seconds — ${i + 1}`}>
              {s}s
            </button>
          ))}
        </div>
        <div className="stakedock" style={{ ['--f' as string]: String(stakeAt / (STOPS.length - 1)) }}>
          <div className="stakedock-inner">
            <input type="range" min={0} max={STOPS.length - 1} step={1} value={stakeAt}
              aria-label="Stake" aria-valuetext={stakeLabel(stake)}
              onChange={(e) => { const i = Number(e.target.value); if (i !== stakeAt) sound.stakeTick(i / (STOPS.length - 1)); setStakeAt(i); }} />
            <span className="stake-line" aria-hidden />
            <span className="stake-thumb mono" aria-hidden>{stakeLabel(stake)}</span>
          </div>
        </div>
        {!local && !who ? (
          <button type="button" className="btn long" onClick={(e) => { blur(e); location.href = '/?signin=connect'; }}>CONNECT WALLET</button>
        ) : broke ? (
          // Short of the stake: FLASH PERPS' own plate, which opens the deposit window.
          <button type="button" className="btn deposit-plate mono" onClick={(e) => { blur(e); openDeposit(); }}>deposit to trade</button>
        ) : (
        <div className="controls-row">
          <button className={`btn long${filling?.dir === 1 ? ' filling' : ''}`} disabled={disabled} onClick={(e) => { blur(e); press(1); }}>
            {filling?.dir === 1 ? 'filling…' : 'UP'}
            {filling?.dir === 1 && <Drain key={filling.id} until={filling.fillAt} now={edge} />}
          </button>
          <button className={`btn short${filling?.dir === -1 ? ' filling' : ''}`} disabled={disabled} onClick={(e) => { blur(e); press(-1); }}>
            {filling?.dir === -1 ? 'filling…' : 'DOWN'}
            {filling?.dir === -1 && <Drain key={filling.id} until={filling.fillAt} now={edge} />}
          </button>
          {block && <span className="controls-block warn mono">{block}</span>}
        </div>
        )}
        <div className="controls-meta">
          <FeedBadge status={feed} silentMs={0} label={DEFAULT_COIN} />
        </div>
      </div>
      <EntryCountdown n={counting} left={`$${DEFAULT_COIN}`} right={`${UPDOWN.PAYOUT.toFixed(2)}x`} />
      <FlyLayer />
      {flash && <EventFlash key={flash.seq} event={flash} text={flash.kind === 'win' ? flashText : undefined} />}
      {flash?.kind === 'win' && <WinSparks key={`s${flash.seq}`} />}
    </div>
  );
}

/** The pressed button's colour running out over the second to the fill — PERPS' `Drain`, read once at the press. */
function Drain({ until, now }: { until: number; now: number }) {
  const [ms] = useState(() => Math.max(0, until - now));
  return <span className="drain" style={{ ['--drain-ms' as string]: `${ms}ms` }} aria-hidden>filling…</span>;
}
