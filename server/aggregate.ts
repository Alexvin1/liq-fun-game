/**
 * Our own price, averaged across venues — the free half of what Pyth sells.
 *
 * **Why an average and not a better exchange.** Two single books were tried
 * and both draw a staircase: Hyperliquid's, and Binance's, whose tick is
 * twenty times finer and which came out *worse*. The raw book said why — its
 * BTC spread is pinned at one tick, so the top of book sits at
 * `77926.4 / 77926.5` for seconds and the microprice wanders inside that dime
 * invisibly, then the whole level moves at once. A fine grid buys nothing when
 * the price does not visit it.
 *
 * What makes Pyth continuous is not the oracle, it is the averaging: every
 * venue that moves shifts the result, and a mean of several grids lies on none
 * of them. That is reproducible from public feeds nobody charges for.
 *
 * **The basis is real and is why de-biasing is not optional.** Measured within
 * one minute: Bybit 77885.95, Hyperliquid ~77926, OKX ~77987. Tens of dollars
 * apart, because these are different perpetuals with different funding. A
 * plain mean would therefore *jump* by the basis the moment a venue drops out
 * or rejoins — a step of tens of dollars, on a barrier of about thirty-five,
 * which is a liquidation caused by a socket.
 *
 * So each venue carries a slow EWMA of its own distance from the median, and
 * that offset is removed before averaging. Joining and leaving then cost
 * nothing, and the level stays anchored on the median, which no single venue
 * can drag.
 *
 * **Median for robustness, mean for smoothness.** The median decides what is
 * an outlier and where the level is; the mean of the survivors is what gets
 * published, because a median snaps to one venue's value and stays on that
 * venue's grid — the very thing this exists to escape.
 *
 * **No book, so bid and ask carry the same number**, as with Pyth: there is no
 * spread to invent, and `microPrice` degenerates to exactly this price, so
 * everything downstream stays as it is.
 *
 * **Measured: it works on HYPE and not on BTC.** Step p90 divided by step p50
 * is the number that separates a curve from a staircase — a staircase is
 * invisible wiggle most of the time with rare large jumps, so the percentiles
 * are far apart, while a curve has steps all of a size:
 *
 * | feed | p90 / p50 |
 * |---|---:|
 * | BTC Pyth | 5.7 |
 * | HYPE Pyth | 9.8 |
 * | **HYPE aggregate** | **13.4** |
 * | HYPE `bbo` | 18.4 |
 * | BTC aggregate | 100 |
 * | BTC Binance | ~inf |
 *
 * BTC's venues are arbitraged to within a tick of one another and every one is
 * pinned at a one-tick spread, so averaging *cancels* their noise. HYPE's are
 * thinner, less locked together, and on genuinely different grids — $0.001 on
 * Hyperliquid, $0.0005 on OKX, $0.005 on Bybit — so a mean across them lands
 * on none of them, and somewhere new nearly every tick. The aggregate repeats
 * a value 0% of the time against Pyth's 26%.
 *
 * A happy accident of the asset the game already uses.
 *
 * `k` is fitted on Hyperliquid's microprice and means nothing here either.
 */
import { WebSocket } from 'ws';
import { connectHyperliquid, microPrice, type Coin, type RawQuote } from '../src/feed/hyperliquid.ts';

/** How often the average is recomputed and published. See `binance.ts`: 200 ms
 *  is where Pyth landed on the exchange's own pace, and this matches it. */
export const AGG_EMIT_MS = Number(process.env.AGG_EMIT_MS ?? 200);
/** A venue silent for longer than this is not part of the average. */
const STALE_MS = 3_000;
/** Further than this from the median and a venue is ignored for that tick. */
const OUTLIER = 0.005;
/** Time constant of each venue's basis estimate. Slow: the basis is funding,
 *  which moves over hours, and a fast one would chase the price itself. */
const OFFSET_TAU_MS = 60_000;

type Venue = {
  name: string;
  /** Latest price and when it arrived, or 0 for never. */
  px: number;
  at: number;
  /** EWMA of this venue's distance from the median — its basis. */
  offset: number;
  seeded: boolean;
  stop: () => void;
};

type Handlers = {
  coin: Coin;
  onQuote: (q: RawQuote) => void;
  onClose?: (reason: string) => void;
};

/** Symbols verified to stream, by connecting and counting. A wrong symbol is
 *  silent on every one of these — no error, no data — so none is guessed. */
export const AGG_SYMBOLS: Partial<Record<Coin, {
  binance: string; okx: string; bybit: string;
}>> = {
  BTC: { binance: 'btcusdt', okx: 'BTC-USDT-SWAP', bybit: 'BTCUSDT' },
  HYPE: { binance: 'hypeusdt', okx: 'HYPE-USDT-SWAP', bybit: 'HYPEUSDT' },
  /*
   * Verified by connecting and counting, 30 s each: Hyperliquid 5.07/s,
   * Binance 29.67, OKX 13.27, Bybit 8.37 — and all four quoting 3.536-3.539,
   * which is what rules out the ticker colliding with Litentry's LIT, an
   * unrelated token trading in cents. Four prices agreeing to 0.08% are four
   * prices for one asset.
   */
  LIT: { binance: 'litusdt', okx: 'LIT-USDT-SWAP', bybit: 'LITUSDT' },
  /*
   * Verified from the relay box on 12 Oct 2026 by connecting and counting,
   * 30 s each: Hyperliquid 5.50/s, Binance 46.60, OKX 12.53, Bybit 8.10,
   * Lighter 9.57 — all five quoting 0.0057345-0.0057415, within 0.12%. Bybit
   * lists it as PUMPFUNUSDT; `PUMPUSDT` there answers an empty list, silently.
   */
  PUMP: { binance: 'pumpusdt', okx: 'PUMP-USDT-SWAP', bybit: 'PUMPFUNUSDT' },
};

/**
 * Lighter's market ids, read from `mainnet.zklighter.elliot.ai/api/v1/orderBooks`
 * rather than recalled. Same class of magic number as Pyth's feed ids: a wrong
 * one subscribes to a different asset and fails silently, so both are pinned by
 * a test.
 *
 * Why a fifth venue at all. This file already explains that HYPE aggregates
 * well because its venues sit on genuinely different grids — $0.001 on
 * Hyperliquid, $0.0005 on OKX, $0.005 on Bybit — so a mean across them lands on
 * none of them. Lighter quotes HYPE to **four decimals**, a $0.0001 grid, ten
 * times finer than the exchange the game is named after and finer than anything
 * else in the average.
 */
export const LIGHTER_MARKETS: Partial<Record<Coin, number>> = { BTC: 1, HYPE: 24, LIT: 120, PUMP: 45 };

/*
 * Each of these was watched before being trusted, because an id that resolves
 * to nothing is silent: the average would run on four venues while the boot
 * log named five. Measured over 60 s against Hyperliquid's own top —
 * HYPE 18.15 usable tops a second, basis +1.73 bps; LIT 9.53 and −3.07 — both
 * far inside the 0.5% outlier filter, so both really do reach the mean.
 */

const mid = (b: number, a: number, bs: number, as: number) =>
  (bs + as > 0 ? (b * as + a * bs) / (bs + as) : (b + a) / 2);

/**
 * Lighter sends a book, not a top of book, so the top has to be kept here.
 *
 * `subscribed/order_book` is a full snapshot — about 1900 levels on HYPE — and
 * every `update/order_book` after it carries only what changed, with
 * `size: "0.00"` meaning the level is gone. Deleting on zero is not tidiness:
 * kept, those levels stay in the map forever and the best bid drifts to a price
 * nobody is offering.
 *
 * State lives in the closure, which is what lets this ride the same reconnecting
 * `venue()` helper as the other three. A reconnect re-subscribes and the fresh
 * snapshot clears the book, so a resumed socket cannot inherit a stale one.
 */
function lighterTop(): (m: Record<string, unknown>) => number | null {
  const bids = new Map<number, number>();
  const asks = new Map<number, number>();
  const apply = (side: Map<number, number>, rows?: { price: string; size: string }[]) => {
    for (const r of rows ?? []) {
      const px = Number(r.price); const sz = Number(r.size);
      if (!(px > 0)) continue;
      if (sz > 0) side.set(px, sz); else side.delete(px);
    }
  };
  const best = (side: Map<number, number>, want: (a: number, b: number) => boolean) => {
    let px = 0; let sz = 0;
    for (const [p, s] of side) if (!px || want(p, px)) { px = p; sz = s; }
    return [px, sz] as const;
  };
  return (m) => {
    const ob = m.order_book as
      { bids?: { price: string; size: string }[]; asks?: { price: string; size: string }[] } | undefined;
    if (!ob) return null;
    if (m.type === 'subscribed/order_book') { bids.clear(); asks.clear(); }
    apply(bids, ob.bids);
    apply(asks, ob.asks);
    const [bidPx, bidSz] = best(bids, (a, b) => a > b);
    const [askPx, askSz] = best(asks, (a, b) => a < b);
    // A crossed book is a book mid-update, not a price. Wait for the next frame.
    if (!(bidPx > 0 && askPx > bidPx)) return null;
    return mid(bidPx, askPx, bidSz, askSz);
  };
}

/** One reconnecting socket, reporting the latest price it has seen. */
function venue(
  url: string,
  sub: unknown,
  pick: (m: Record<string, unknown>) => number | null,
  set: (px: number) => void,
): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  const open = () => {
    if (stopped) return;
    const sock = new WebSocket(url);
    ws = sock;
    sock.on('open', () => { if (ws === sock && sub) { try { sock.send(JSON.stringify(sub)); } catch { /* retried */ } } });
    sock.on('message', (raw) => {
      if (ws !== sock) return;
      try {
        const px = pick(JSON.parse(String(raw)) as Record<string, unknown>);
        if (px && px > 0) { attempt = 0; set(px); }
      } catch { /* not a quote */ }
    });
    const gone = () => {
      if (ws !== sock) return;
      ws = null;
      if (stopped) return;
      attempt += 1;
      retry = setTimeout(open, Math.min(500 * 2 ** Math.min(attempt, 5), 15_000));
    };
    sock.on('close', gone);
    sock.on('error', gone);
  };
  open();
  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    try { ws?.close(); } catch { /* already gone */ }
    ws = null;
  };
}

/**
 * Which venues the average will use — one answer, read by the code that
 * connects them and by the line that announces them at boot.
 *
 * The boot log used to carry the literal string `across 4 venues`, which stayed
 * exactly as true as it had been the day it was written and said nothing at all
 * about a fifth being added. A count that cannot be wrong is worth the function.
 *
 * Lighter is off unless asked for, and the flag is read here rather than at
 * import so one process can build the average both ways and measure the
 * difference — which is how the table in CLAUDE.md exists. A venue changes the
 * price every player trades on; it does not go live by being written.
 */
export function aggVenues(coin: Coin): string[] {
  const names = ['hyperliquid', 'binance', 'okx', 'bybit'];
  if (process.env.AGG_LIGHTER === '1' && LIGHTER_MARKETS[coin] !== undefined) names.push('lighter');
  return names;
}

export function connectAggregate(h: Handlers): () => void {
  const sym = AGG_SYMBOLS[h.coin];
  if (!sym) return () => { /* nothing to connect */ };

  const vs: Venue[] = [];
  const add = (name: string, start: (set: (px: number) => void) => () => void) => {
    const v: Venue = { name, px: 0, at: 0, offset: 0, seeded: false, stop: () => {} };
    v.stop = start((px) => { v.px = px; v.at = Date.now(); });
    vs.push(v);
  };

  add('hyperliquid', (set) => connectHyperliquid({
    coin: h.coin, onQuote: (q) => set(microPrice(q)),
  }));
  add('binance', (set) => venue(
    `wss://fstream.binance.com/ws/${sym.binance}@bookTicker`, null,
    (m) => (m.b ? mid(Number(m.b), Number(m.a), Number(m.B), Number(m.A)) : null), set));
  add('okx', (set) => venue(
    'wss://ws.okx.com:8443/ws/v5/public',
    { op: 'subscribe', args: [{ channel: 'bbo-tbt', instId: sym.okx }] },
    (m) => {
      const d = (m.data as { bids?: string[][]; asks?: string[][] }[] | undefined)?.[0];
      const b = d?.bids?.[0]; const a = d?.asks?.[0];
      return b && a ? mid(Number(b[0]), Number(a[0]), Number(b[1]), Number(a[1])) : null;
    }, set));
  add('bybit', (set) => venue(
    'wss://stream.bybit.com/v5/public/linear',
    { op: 'subscribe', args: [`orderbook.1.${sym.bybit}`] },
    (m) => {
      const d = m.data as { b?: string[][]; a?: string[][] } | undefined;
      const b = d?.b?.[0]; const a = d?.a?.[0];
      return b && a ? mid(Number(b[0]), Number(a[0]), Number(b[1]), Number(a[1])) : null;
    }, set));

  const market = LIGHTER_MARKETS[h.coin];
  if (aggVenues(h.coin).includes('lighter') && market !== undefined) {
    add('lighter', (set) => venue(
      'wss://mainnet.zklighter.elliot.ai/stream',
      { type: 'subscribe', channel: `order_book/${market}` },
      lighterTop(), set));
  }

  let up = false;
  let lastT = 0;

  const tick = setInterval(() => {
    const now = Date.now();
    const live = vs.filter((v) => v.px > 0 && now - v.at < STALE_MS);
    if (live.length === 0) {
      if (up) { up = false; h.onClose?.('every venue is silent'); }
      return;
    }

    // The median is the anchor: robust, and no single venue can drag it.
    const sorted = live.map((v) => v.px).sort((x, y) => x - y);
    const median = sorted.length % 2
      ? sorted[sorted.length >> 1]!
      : (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;

    const good = live.filter((v) => Math.abs(v.px - median) / median <= OUTLIER);
    if (good.length === 0) return;

    /*
     * Each venue's basis, learned slowly. Seeded on first sight rather than
     * eased up from zero: a venue starting tens of dollars out and converging
     * over a minute would drag the published price the whole way.
     */
    const a = 1 - Math.exp(-AGG_EMIT_MS / OFFSET_TAU_MS);
    let sum = 0;
    for (const v of good) {
      const d = v.px - median;
      if (!v.seeded) { v.offset = d; v.seeded = true; } else { v.offset += (d - v.offset) * a; }
      sum += v.px - v.offset;
    }
    const px = sum / good.length;
    if (!(px > 0)) return;

    /*
     * Our own clock, because this price is ours: it is computed here, now,
     * from whatever had arrived. A venue's stamp would describe one input.
     * Guarded to move forward only — the engine's clock runs on `tick.t`.
     */
    const t = Math.max(now, lastT + 1);
    lastT = t;
    if (!up) { up = true; }
    h.onQuote({ t, bidPx: px, bidSz: 1, askPx: px, askSz: 1 });
  }, AGG_EMIT_MS);

  return () => {
    clearInterval(tick);
    for (const v of vs) v.stop();
  };
}
