/**
 * Pyth Pro as a price source, beside Hyperliquid's own book.
 *
 * **Why it exists.** Hyperliquid's `bbo` is a real order book, so its price
 * moves in whole ticks and stands still between them — measured on HYPE, the
 * top of book holds for 40% of a quiet session, and the drawn line is a
 * staircase. Pyth aggregates many venues and publishes with an exponent of
 * -8, so it is not on anybody's tick grid.
 *
 * Measured on BTC through their playground, one minute at `fixed_rate@50ms`:
 *
 * |                       | Pyth Pro @50ms | Hyperliquid `bbo` |
 * |-----------------------|---------------:|------------------:|
 * | updates a second      |          20.02 |              5.98 |
 * | gap p50 / p90 / worst |  50 / 50 / **50 ms** | 120 / — / **1380 ms** |
 * | value unchanged       |          12.9% |         0% (micro) |
 * | median step           |         $0.234 |    $1 (venue tick) |
 * | step, share of frame  |          0.65% |             ~2.8% |
 * | sigma1                |        5.28e-5 |           7.34e-5 |
 *
 * The metronome is the surprise: p50, p90 and the *maximum* gap are all
 * exactly 50 ms, where the exchange's worst gap in the same minute was 1380.
 * Those gaps are what draw the flat runs, and here they cannot happen.
 *
 * **What it does not fix**, and this is worth saying beside the table: the
 * flat line on a quiet market is a property of the *frame*, not the feed.
 * `b = k * sigma * sqrt(T)` scales with volatility whatever the source, so a
 * quiet market squashes the picture identically. That one is the leverage
 * ladder's doing.
 *
 * **No book, so bid and ask are the same number.** Pyth publishes a price and
 * nothing else, and `RawQuote` is the shape everything downstream speaks —
 * the history, the snapshot, the referee and `microPrice` itself. With
 * `bidPx === askPx` and equal sizes the microprice degenerates to exactly the
 * published price, so nothing has to learn about a second kind of quote. No
 * spread is invented: there is none to invent.
 *
 * **Off unless `PYTH_API_KEY` is set**, the same shape sign-in and paid entry
 * have. The key lives here and never in the bundle — their own documentation
 * says frontends should not embed it, and this relay already holds the Helius
 * key for the same reason.
 *
 * `k` is fitted on Hyperliquid's microprice and means nothing on this feed.
 * Running the game here is a look at the picture, not a calibrated game.
 */
import { WebSocket } from 'ws';
import type { Coin, RawQuote } from '../src/feed/hyperliquid.ts';

/**
 * Three endpoints, and their documentation says to connect to all of them so
 * a deployment on their side does not take the feed with it. One is enough to
 * look at a chart; the note is here so the next person knows what was skipped.
 */
export const PYTH_URLS = [
  'wss://pyth-lazer-0.dourolabs.app/v1/stream',
  'wss://pyth-lazer-1.dourolabs.app/v1/stream',
  'wss://pyth-lazer-2.dourolabs.app/v1/stream',
];

/**
 * Feed ids and exponents, read from their public symbols endpoint rather than
 * recalled — `history.pyth-lazer.dourolabs.app/history/v1/symbols`. Both are
 * magic numbers with no local way to check them, so both are pinned by a test:
 * a wrong id subscribes to a different asset and a wrong exponent moves the
 * decimal point, and neither fails loudly.
 */
export const PYTH_FEEDS: Partial<Record<Coin, { id: number; exponent: number }>> = {
  BTC: { id: 1, exponent: -8 },
  HYPE: { id: 110, exponent: -8 },
};

/**
 * 200 ms, and it was 50 until a player called the line dithery.
 *
 * At 50 ms this delivers 20 quotes a second against the exchange's six, and
 * that turned out to be the problem rather than the point. Measured on the
 * *same asset*, Pyth's step is 2.7x **smaller** relative to the drawn height
 * (2.97% at p90 against `bbo`'s 8.00%) — it simply takes 2.5x as many of them,
 * and at twenty a second the eye reads that as dither rather than as a price.
 *
 * At 200 ms it lands on the exchange's own pace almost exactly: 5.0 quotes a
 * second against 4.7, step p90 6.11% against 6.40%, two changes of direction a
 * second against 2.3. Same rhythm, no staircase — the values stay continuous.
 *
 * `real_time` and `fixed_rate@1ms` are offered and are further the wrong way.
 */
export const PYTH_CHANNEL = process.env.PYTH_CHANNEL ?? 'fixed_rate@200ms';

type Handlers = {
  coin: Coin;
  onQuote: (q: RawQuote) => void;
  onClose?: (reason: string) => void;
};

type ParsedUpdate = {
  type?: string;
  parsed?: {
    timestampUs?: string;
    priceFeeds?: { priceFeedId: number; price: string }[];
  };
};

/**
 * Connect and stay connected, in the shape the exchange client already uses.
 *
 * The lessons that client learned the hard way are kept: every event is
 * checked against the socket it came from, so a late `open` on a connection
 * already given up on cannot install a second timer; the backoff resets on the
 * first *price*, not on the socket opening, because a server that accepts and
 * immediately drops would otherwise hold the delay at its floor forever; and
 * every `send` is guarded, since an `InvalidStateError` thrown out of an event
 * handler ends the process in Node.
 */
export function connectPyth(h: Handlers): () => void {
  /*
   * `Partial`, and refused rather than guessed when an asset is missing.
   * `LIT` has no id here because nobody has read one off their symbols
   * endpoint — and a wrong id subscribes to a different asset in silence,
   * which is the whole reason these two numbers are pinned by a test.
   */
  const feed = PYTH_FEEDS[h.coin];
  if (!feed) return () => { /* no feed id for this coin */ };
  const token = process.env.PYTH_API_KEY ?? '';
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const open = () => {
    if (stopped) return;
    const url = PYTH_URLS[attempt % PYTH_URLS.length]!;
    const sock = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    ws = sock;

    sock.on('open', () => {
      if (ws !== sock) return;
      try {
        sock.send(JSON.stringify({
          type: 'subscribe',
          subscriptionId: 1,
          priceFeedIds: [feed.id],
          properties: ['price'],
          /*
           * Empty, and the field is required — leaving it out is refused with
           * `invalid request: missing field 'formats'`, which is how this was
           * found rather than by reading.
           *
           * What it asks for is the signed on-chain payload, several hundred
           * hex bytes per update at twenty a second, for a verification
           * nothing here performs. Measured: 145 bytes a message empty against
           * 358 with `solana`, so declining it is 60% of what this feed would
           * otherwise cost on the wire.
           */
          formats: [],
          deliveryFormat: 'json',
          channel: PYTH_CHANNEL,
          parsed: true,
          ignoreInvalidFeeds: true,
        }));
      } catch { /* the close handler will retry */ }
    });

    sock.on('message', (raw) => {
      if (ws !== sock) return;
      let m: ParsedUpdate;
      try { m = JSON.parse(String(raw)) as ParsedUpdate; } catch { return; }
      if (m.type !== 'streamUpdated') return;
      const p = m.parsed?.priceFeeds?.find((f) => f.priceFeedId === feed.id);
      const us = Number(m.parsed?.timestampUs);
      if (!p || !Number.isFinite(us)) return;
      const px = Number(p.price) * 10 ** feed.exponent;
      if (!(px > 0)) return;
      attempt = 0;
      /*
       * One price in both slots. See the note at the top: this is what lets
       * every consumer downstream — history, snapshot, referee, `microPrice`
       * — stay exactly as it is.
       */
      h.onQuote({ t: Math.round(us / 1000), bidPx: px, bidSz: 1, askPx: px, askSz: 1 });
    });

    const gone = (reason: string) => {
      if (ws !== sock) return;
      ws = null;
      h.onClose?.(reason);
      if (stopped) return;
      attempt += 1;
      const wait = Math.min(500 * 2 ** Math.min(attempt, 5), 15_000);
      timer = setTimeout(open, wait);
    };
    sock.on('close', () => gone('closed'));
    sock.on('error', (e) => gone(e instanceof Error ? e.message : 'error'));
  };

  open();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    try { ws?.close(); } catch { /* already gone */ }
    ws = null;
  };
}
