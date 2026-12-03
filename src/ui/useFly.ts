/**
 * The live view of the fly — 22 Oct 2026.
 *
 * A model of the whole fruit fly brain trades $PUMP on paper on its own machine
 * (`scripts/fly/`) and reports to the relay (`server/fly.ts`). This is the
 * page's half: the same feed and the same 380 ms delayed clock the game draws
 * with, a copy of the engine that replays the fly's orders tick for tick — so
 * the chart shows its entry, liquidation line and blast exactly as it shows a
 * player's — and the fly's own reports for everything the chart cannot know:
 * its balance, its record and what its brain just did.
 *
 * The copy of the engine is for drawing only. The fly's balance is the one it
 * reports; a page opened mid-trade shows that trade in the panel and draws
 * positions on the chart from the next one.
 */
import { useEffect, useRef, useState } from 'react';
import { createGame } from '../engine/game.ts';
import { PRACTICE } from '../engine/config.ts';
import { FLY } from '../fly.ts';
import { createRelayFeed } from '../feed/RelayFeed.ts';
import { DEFAULT_COIN } from '../feed/hyperliquid.ts';
import type { FeedStatus, Tick } from '../feed/types.ts';
import type { GameState } from '../engine/types.ts';
import { createSound } from '../audio/sound.ts';
import { gameEdge, trackClock } from './edge.ts';
import { createWeakTracker, WEAK_LATE_MS } from './weak.ts';
import type { FlashEvent } from './useGame.ts';

export type FlyThink = {
  at: number; t: number; px: number; move: number; sweet: number; bitter: number;
  mn9: number; want: -1 | 0 | 1; action: '' | 'buy' | 'sell' | 'close';
  /** What fired in the window, for `FlyBrain` (`decodeNet`). */
  net?: string;
};
export type FlyTrade = {
  at: number; dir: 1 | -1; stake: number; returned: number; pnl: number;
  result: 'won' | 'lost' | 'liquidated'; heldMs: number; balance: number;
};
export type FlyState = {
  at: number; bank: number; stake: number; since: number; lives: number; balance: number; decisions: number;
  tally: { opened: number; won: number; lost: number; liquidated: number };
  position: { dir: 1 | -1; pxEntry: number; tEntry: number; liqPx: number | null } | null;
  trades: FlyTrade[];
};
type Order = { t: number; op: 'open' | 'stop'; dir?: 1 | -1 };

/** How much drawn history to keep: the chart's 60 s scale window and some. */
const KEEP_MS = 72_000;
/** The fly has gone quiet when no report has come for this long. */
const ASLEEP_MS = 20_000;

export function useFly(relayUrl: string) {
  const history = useRef<Tick[]>([]);
  const clockOffset = useRef(0);
  const clockTarget = useRef(0);
  const pending = useRef<Tick[]>([]);
  const orders = useRef<Order[]>([]);
  // A bank no stake can exhaust: the engine here never refuses what the fly's
  // own engine took. The stake is the fly's, so the chart's tag reads the same.
  const game = useRef(createGame({ cfg: { ...PRACTICE, BANK_START: 1e12, STAKE: FLY.stake }, computeCounterfactual: false }));
  const getState = useRef((): GameState => game.current.state()).current;

  const [feedStatus, setFeedStatus] = useState<FeedStatus>('connecting');
  const [state, setState] = useState<FlyState | null>(null);
  const [thinks, setThinks] = useState<FlyThink[]>([]);
  const [heardAt, setHeardAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  // The game's weak-connection strip, by the game's own rule (`weak.ts`).
  const weak = useRef(createWeakTracker()).current;
  const lastArrival = useRef(0);
  const [weakLink, setWeakLink] = useState(false);
  // The fly's trades sound and flash the way a player's do, read off the
  // copy of the engine's signals — the same moments the chart draws.
  const sound = useRef<ReturnType<typeof createSound> | null>(null);
  if (!sound.current) sound.current = createSound();
  const [soundOn, setSoundOn] = useState(() => sound.current!.enabled);
  const [flash, setFlash] = useState<FlashEvent | null>(null);
  const lastSignal = useRef(0);
  const lastDanger = useRef(0);

  // ---- the market, drawn and released exactly as the game does it ----------
  useEffect(() => {
    const live = (tick: Tick) => {
      const wall = Date.now();
      weak.gap(lastArrival.current, wall);
      lastArrival.current = wall;
      // A quote whose moment the chart has already drawn past arrived late.
      const h = history.current;
      if (h.length) {
        const edge = gameEdge(performance.now(), clockOffset.current, h[h.length - 1].t);
        if (edge - tick.t > WEAK_LATE_MS) weak.note(wall);
      }
    };
    const draw = (tick: Tick) => {
      clockTarget.current = tick.t - performance.now();
      const h = history.current;
      h.push(tick);
      const cut = tick.t - KEEP_MS;
      let n = 0;
      while (n < h.length && h[n].t < cut) n++;
      if (n) h.splice(0, n);
    };
    const link = createRelayFeed({
      url: relayUrl, coin: DEFAULT_COIN, src: 'agg',
      onStatus: setFeedStatus,
      onHistory: (past) => past.forEach(draw),
    });
    const off = link.subscribe((tick) => { live(tick); draw(tick); pending.current.push(tick); });
    return off;
  }, [relayUrl]);

  /** A player's sounds and flashes, from the replayed engine's signals (`useGame`'s rule). */
  const hear = (st: GameState) => {
    const snd = sound.current!;
    for (const sig of st.signals) {
      if (sig.seq <= lastSignal.current) continue;
      lastSignal.current = sig.seq;
      if (sig.kind === 'liquidated') {
        snd.liquidate();
        setFlash({ kind: 'liquidated', seq: sig.seq });
      } else if (sig.kind === 'locked') {
        const banked = sig.value ?? 0;
        const profit = banked - (sig.stake ?? FLY.stake);
        snd.lock(profit);
        if (profit > 0) setFlash({ kind: 'win', banked, seq: sig.seq });
        else if (profit < 0) {
          snd.cutLoss();
          setFlash({ kind: 'loss', banked, danger: lastDanger.current, seq: sig.seq });
        }
      } else if (sig.kind === 'ordered' && sig.dir) snd.open(sig.dir);
    }
    snd.update({ active: !!st.position, m: st.position?.m ?? 1, distance: st.distance });
    // After the signals, so a close still reads the value from before it.
    if (st.position) lastDanger.current = 1 - Math.max(0, Math.min(1, st.distance));
  };

  // A page reached by a link has had no gesture yet; the first touch unlocks the audio.
  useEffect(() => {
    if (navigator.userActivation?.hasBeenActive) sound.current?.resume();
    const unlock = () => sound.current?.resume();
    addEventListener('pointerdown', unlock, { once: true });
    addEventListener('keydown', unlock, { once: true });
    return () => {
      removeEventListener('pointerdown', unlock);
      removeEventListener('keydown', unlock);
      sound.current?.update({ active: false, m: 1, distance: 1 });
    };
  }, []);

  const toggleSound = () => {
    const on = sound.current!.toggle();
    if (on) sound.current!.resume();
    setSoundOn(on);
  };

  useEffect(() => {
    const STEP = 16;
    const id = setInterval(() => {
      const h = history.current;
      if (!h.length) return;
      clockOffset.current = trackClock(clockOffset.current, clockTarget.current, STEP);
      const edge = gameEdge(performance.now(), clockOffset.current, h[h.length - 1].t);
      const p = pending.current;
      const o = orders.current;
      const apply = (x: Order) => game.current.dispatch(x.op === 'open' ? { kind: 'open', dir: x.dir ?? 1 } : { kind: 'stop' });
      let n = 0;
      // An order belongs after every tick at or before its time and before
      // the first one after it — the rule the referee scores by.
      while (n < p.length && p[n].t <= edge) {
        while (o.length && o[0].t < p[n].t) apply(o.shift()!);
        game.current.dispatch({ kind: 'tick', t: p[n].t, px: p[n].px });
        n++;
      }
      if (n) p.splice(0, n);
      const released = game.current.state().now;
      while (o.length && o[0].t <= released) apply(o.shift()!);
      hear(game.current.state());
    }, STEP);
    return () => clearInterval(id);
  }, []);

  // ---- the fly's own reports ------------------------------------------------
  useEffect(() => {
    const http = relayUrl.replace(/^ws/, 'http').replace(/\/+$/, '');
    const es = new EventSource(`${http}/fly/stream`);
    es.onmessage = (ev) => {
      let m: { kind?: string } & Record<string, unknown>;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.kind === 'snapshot') {
        if (m.state) { setState(m.state as FlyState); setHeardAt(Date.now()); }
        setThinks(((m.thinks as FlyThink[]) ?? []).slice(-40));
      } else if (m.kind === 'state') {
        setState(m as unknown as FlyState);
        setHeardAt(Date.now());
      } else if (m.kind === 'think') {
        setThinks((xs) => [...xs.slice(-39), m as unknown as FlyThink]);
        setHeardAt(Date.now());
      } else if (m.kind === 'order' && (m.op === 'open' || m.op === 'stop')) {
        const o = { t: Number(m.t), op: m.op, dir: m.dir === -1 ? -1 : 1 } as Order;
        if (Number.isFinite(o.t)) {
          orders.current.push(o);
          orders.current.sort((a, b) => a.t - b.t);
        }
      } else if (m.kind === 'trade') {
        const t = m as unknown as FlyTrade;
        setState((s) => (s ? { ...s, balance: t.balance, trades: [...s.trades.slice(-29), t] } : s));
      }
    };
    return () => es.close();
  }, [relayUrl]);

  useEffect(() => {
    const id = setInterval(() => { const t = Date.now(); setNow(t); setWeakLink(weak.weak(t)); }, 1000);
    return () => clearInterval(id);
  }, []);

  const awake = heardAt > 0 && now - heardAt < ASLEEP_MS;
  return {
    history, clockOffset, getState, feedStatus, state, thinks, think: thinks[thinks.length - 1] ?? null, awake, now, weakLink,
    flash, soundOn, toggleSound,
  };
}
