/**
 * Binance's book as a third price source — the free answer to Pyth.
 *
 * **Why.** Pyth's line was the one that looked right, and it costs $500 a
 * month. What made it right was measured rather than admired: its median step
 * was 0.000578 against Hyperliquid's 0.000043, which sounds backwards until
 * you see the distribution. `bbo` moves in whole ticks with sub-tick
 * microprice wiggle between them — invisible dither punctuated by visible
 * jumps, which is exactly what a staircase is. Pyth's steps were all the same
 * modest size, which is what a curve is.
 *
 * The cause is the tick grid, and it is not a property of oracles. Measured on
 * free public feeds, ticks per barrier and the median step as a share of the
 * drawn height:
 *
 * | feed              | msg/s | tick   | ticks/barrier | step p50 |
 * |-------------------|------:|-------:|--------------:|---------:|
 * | **Binance BTC**   | 467   | $0.05  | **311**       | **0.70%** |
 * | OKX BTC           | 25.7  | $0.10  | 156           | 7.26%    |
 * | OKX HYPE          | 10.3  | $0.0005| 33            | 6.53%    |
 * | Hyperliquid HYPE  | 5.8   | $0.001 | 27            | —        |
 * | Bybit HYPE        | 8.9   | $0.005 | 3             | 26%      |
 *
 * Binance's 0.70% sits on Pyth's 0.62%. A tick twenty times finer than
 * Hyperliquid's $1 on BTC is the whole of it, and it costs nothing.
 *
 * **Thinned to 200 ms, and that number is measured too.** 467 messages a
 * second is the same fault Pyth had at 50 ms: the steps were never too big,
 * there were too many of them, and at that rate the eye reads a price as
 * dither. Pyth at 200 ms landed on the exchange's own pace — 5.0 quotes a
 * second against 4.7, step p90 6.11% against 6.40%, two direction changes a
 * second against 2.3 — so 200 ms is where this is sampled as well.
 *
 * Sample and hold, not average. Averaging would invent a price nobody quoted,
 * and the barrier is judged on this number.
 *
 * **A real book, unlike Pyth.** `bookTicker` carries both sizes, so
 * `microPrice` does its proper job here rather than degenerating to the
 * midpoint — sub-tick movement on a grid that is already fine.
 *
 * No key, no account, no cost. Reachable from the relay in Helsinki, checked
 * before this was written: 359 messages a second from the box. Binance's REST
 * API refuses some locations while the stream does not, so a REST check is not
 * evidence either way.
 *
 * ---
 *
 * **BUILT, MEASURED, AND IT DOES NOT WORK. Kept for the reasoning.**
 *
 * Side by side with Pyth on BTC at the same moment and the same 200 ms
 * cadence, this draws four flat plateaus and three vertical cliffs — a worse
 * staircase than the exchange it was meant to replace.
 *
 * **The tick size was the wrong theory, and the raw book says why.** Binance's
 * BTC spread is pinned at exactly one tick, $0.10, because it is the most
 * liquid book there is. So the top of book sits at 77926.4 / 77926.5 for
 * seconds at a time and the microprice wanders inside that dime by fractions
 * of a cent — invisible — and then the whole level moves at once. A fine tick
 * buys nothing when the price does not visit the ticks.
 *
 * | | biggest single step, share of the 60 s range |
 * |---|---:|
 * | BTC Pyth | **13.5%** |
 * | HYPE Pyth | 16.8% |
 * | HYPE `bbo` | 26.0% |
 * | BTC Binance | **29.4%** |
 *
 * Distinct price levels per quote were 0.82-0.99 for all four, so that is not
 * the discriminator either. What separates them is how much of the drawn
 * height one step covers, and on that Binance is last.
 *
 * **So a single venue's book cannot do this, however fine its grid.** What
 * makes Pyth continuous is that it is an *average of venues*: every publisher
 * that moves shifts the aggregate, and the result lies on no exchange's grid
 * at all. The free version of that is our own average over Binance, OKX,
 * Bybit and Hyperliquid — all public, all unauthenticated — and it is the only
 * route left that does not cost $500 a month. Not built.
 *
 * This client stays because that aggregate needs it as one of its inputs, and
 * because the negative result is worth more written down than re-derived.
 */
import { WebSocket } from 'ws';
import type { Coin, RawQuote } from '../src/feed/hyperliquid.ts';

/**
 * Only what has been verified to exist and stream.
 *
 * BTC and nothing else: Binance's REST `exchangeInfo` is refused from here, so
 * a symbol cannot be checked before subscribing, and a subscription to a
 * symbol that does not exist is silent — no error, no data. Guessing at
 * `hypeusdt` would be exactly the mistake this project keeps re-learning.
 */
export const BINANCE_SYMBOLS: Partial<Record<Coin, string>> = { BTC: 'btcusdt' };

/** See the note above: the same 200 ms that settled Pyth. */
export const BINANCE_THIN_MS = Number(process.env.BINANCE_THIN_MS ?? 200);

type Handlers = {
  coin: Coin;
  onQuote: (q: RawQuote) => void;
  onClose?: (reason: string) => void;
};

/** `bookTicker`: best bid and ask with their sizes, on every book change. */
type BookTicker = { E?: number; b?: string; B?: string; a?: string; A?: string };

export function connectBinance(h: Handlers): () => void {
  const symbol = BINANCE_SYMBOLS[h.coin];
  if (!symbol) return () => { /* nothing to disconnect */ };

  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;

  /*
   * The newest quote seen, and the newest one published. Two variables rather
   * than one because the tick has to be dropped when nothing new has arrived:
   * republishing the last quote would repeat its timestamp, and the engine's
   * clock runs on `tick.t` and must only ever go forward. A market that has
   * genuinely stopped therefore produces a gap, which is what it should.
   */
  let latest: RawQuote | null = null;
  let sentT = 0;

  const drain = setInterval(() => {
    if (!latest || latest.t <= sentT) return;
    sentT = latest.t;
    h.onQuote(latest);
  }, BINANCE_THIN_MS);

  const open = () => {
    if (stopped) return;
    const sock = new WebSocket(`wss://fstream.binance.com/ws/${symbol}@bookTicker`);
    ws = sock;

    sock.on('message', (raw) => {
      if (ws !== sock) return;
      let m: BookTicker;
      try { m = JSON.parse(String(raw)) as BookTicker; } catch { return; }
      const bidPx = Number(m.b), askPx = Number(m.a);
      const bidSz = Number(m.B), askSz = Number(m.A);
      const t = Number(m.E);
      if (!(bidPx > 0 && askPx > 0 && Number.isFinite(t))) return;
      // The backoff resets on a price, not on the socket opening: a server
      // that accepts and immediately drops would otherwise hold the delay at
      // its floor forever. The exchange client learned that one the hard way.
      attempt = 0;
      latest = { t, bidPx, bidSz, askPx, askSz };
    });

    const gone = (reason: string) => {
      if (ws !== sock) return;
      ws = null;
      h.onClose?.(reason);
      if (stopped) return;
      attempt += 1;
      retry = setTimeout(open, Math.min(500 * 2 ** Math.min(attempt, 5), 15_000));
    };
    sock.on('close', () => gone('closed'));
    sock.on('error', (e) => gone(e instanceof Error ? e.message : 'error'));
  };

  open();
  return () => {
    stopped = true;
    clearInterval(drain);
    if (retry) clearTimeout(retry);
    try { ws?.close(); } catch { /* already gone */ }
    ws = null;
  };
}
