/**
 * Raw client for the public Hyperliquid WebSocket.
 *
 * Subscription is `bbo` on BTC, price = midpoint of best bid and ask.
 * The reasoning behind that choice and the measured rates are in README,
 * section "Price feed".
 *
 * There are no private calls, signatures or keys here, and there must not be.
 */
export const HL_WS_URL = 'wss://api.hyperliquid.xyz/ws';

/**
 * Assets the game will connect to. An allowlist rather than a free string:
 * the coin arrives from the query string, and a typo should fall back to the
 * default rather than open a subscription that never delivers a tick.
 */
/*
 * `LIT` is Lighter's own token and is here as a **test room**, not as a game.
 * `k` is fitted on HYPE, so the adaptive barrier is the wrong number on it —
 * see `isBench` on the relay, which is what stops a run there being charged or
 * stored.
 */
/*
 * `PUMP` is a test room from 12 Oct 2026: the one liquid meme measured as more
 * volatile than LIT at the one-second scale (1.32x on 1-minute closes over a
 * day). Free and unscored by the same `isBench` rule, there to be compared.
 */
export const COINS = ['BTC', 'HYPE', 'LIT', 'PUMP'] as const;
export type Coin = (typeof COINS)[number];
/**
 * HYPE, not BTC.
 *
 * Measured side by side: HYPE carries slightly fewer messages a second (6.8
 * against 7.9) but its price actually *moves* on about three times as many of
 * them, and the barrier spans 79 price steps against BTC's 24 — so the line
 * has something to draw and the distance bar has resolution. BTC's mid also
 * kept running into the `B_MIN` clamp on a quiet market; HYPE does not.
 *
 * **LIT since 3 Sep 2026**, and the paragraph above is the case for HYPE, kept
 * because it is what this decision overrules rather than what it forgot.
 *
 * Lighter is Robinhood's perps partner — Robinhood took part in its 2025
 * round, Vlad Tenev advises it, and eligible users trade perps inside Robinhood
 * Wallet with the revenue split 50/50 — so LIT is the asset a move toward that
 * audience moves to. Measured against HYPE in one window through the relay:
 * step p90/p50 of 6.6 against 24.9, and it reproduced across two days and two
 * machines where HYPE's own figure did not.
 *
 * **One constant, deliberately, because two would be a silent fault.** The
 * relay reads this same export for `coins[0]` and the browser for its default,
 * and a disagreement between them does not error — it puts every player in a
 * room that is never charged and never scored. Overridable by `COIN=` on the
 * relay, which is then the only place the two can drift apart.
 *
 * `k` is fitted on neither and is now read by nothing: both modes set the
 * barrier from a schedule. That is what made this a config edit rather than a
 * recording, a fit and a re-calibration.
 */
/*
 * **PUMP since 12 Oct 2026**, on the owner's call after playing it as a test
 * room: the one liquid meme livelier than LIT at the one-second scale (1.57x
 * per-second σ in one shared window), carried by all five venues, and about
 * six times LIT's volume. LIT is a bench now, the way HYPE became one.
 */
export const DEFAULT_COIN: Coin = 'PUMP';

export function parseCoin(value: string | null | undefined): Coin {
  const up = (value ?? '').toUpperCase();
  return (COINS as readonly string[]).includes(up) ? (up as Coin) : DEFAULT_COIN;
}

export type RawQuote = {
  t: number;
  bidPx: number;
  bidSz: number;
  askPx: number;
  askSz: number;
};

/** Plain midpoint. Quantised to half the tick size, so it stands still a lot. */
export function midPrice(q: RawQuote): number {
  return (q.bidPx + q.askPx) / 2;
}

/**
 * Size-weighted mid — the "microprice" of market microstructure.
 *
 * A thick bid against a thin ask means the true price sits nearer the ask, so
 * weighting each side by the *opposite* queue is the standard estimator. It
 * moves whenever the queues move, which is constantly, while carrying the same
 * one-second volatility as the plain mid — measured 3.73e-5 against 3.74e-5,
 * with 481 distinct values a minute instead of 18.
 */
export function microPrice(q: RawQuote): number {
  const total = q.bidSz + q.askSz;
  if (!(total > 0)) return midPrice(q);
  return (q.bidPx * q.askSz + q.askPx * q.bidSz) / total;
}

type Handlers = {
  onQuote: (q: RawQuote) => void;
  onOpen?: () => void;
  onClose?: (reason: string) => void;
  /** Which asset to subscribe to. Defaults to BTC. */
  coin?: Coin;
};

const BACKOFF_BASE = 500;
const BACKOFF_MAX = 15000;

export function connectHyperliquid(h: Handlers): () => void {
  const coin: Coin = h.coin ?? DEFAULT_COIN;
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let ping: ReturnType<typeof setInterval> | null = null;

  const open = () => {
    if (stopped) return;
    // Captured per connection. Events from a socket we have already given up on
    // can still be delivered, and acting on them installs a second ping timer
    // on a dead connection.
    const sock = new WebSocket(HL_WS_URL);
    ws = sock;

    sock.onopen = () => {
      if (stopped || ws !== sock) return;
      // `attempt` is NOT reset here. An `open` event only means the TCP and
      // upgrade succeeded; a server that accepts the connection and drops it a
      // moment later would hold the backoff at its minimum forever and hammer
      // the endpoint. It is reset when data actually arrives, below.
      try {
        if (sock.readyState !== 1) throw new Error('not open');
        sock.send(
          JSON.stringify({ method: 'subscribe', subscription: { type: 'bbo', coin } }),
        );
      } catch {
        // The socket closed between the event being queued and it running.
        // Throwing here would escape the event handler and kill the process —
        // which is exactly how a 150-minute recording was lost.
        down('subscribe failed');
        return;
      }
      // The server drops silent connections; keep this one alive.
      ping = setInterval(() => {
        try {
          if (sock.readyState === 1) sock.send(JSON.stringify({ method: 'ping' }));
        } catch {
          /* onclose will pick it up */
        }
      }, 30000);
      h.onOpen?.();
    };

    sock.onmessage = (ev: MessageEvent) => {
      if (ws !== sock) return;
      let msg: any;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg?.channel !== 'bbo') return;
      // Data flowing is what proves the connection works, so this is where the
      // backoff resets.
      attempt = 0;
      const d = msg.data;
      if (d?.coin !== coin) return;
      const b = d?.bbo?.[0];
      const a = d?.bbo?.[1];
      const bidPx = Number(b?.px);
      const askPx = Number(a?.px);
      if (!Number.isFinite(bidPx) || !Number.isFinite(askPx)) return;
      h.onQuote({
        t: Number(d.time),
        bidPx,
        askPx,
        bidSz: Number(b?.sz) || 0,
        askSz: Number(a?.sz) || 0,
      });
    };

    let downed = false;
    const down = (reason: string) => {
      if (downed || ws !== sock) return; // one teardown per connection
      downed = true;
      if (ping) { clearInterval(ping); ping = null; }
      try { sock.close(); } catch { /* already dead */ }
      if (stopped) return;
      h.onClose?.(reason);
      const wait = Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** attempt);
      attempt += 1;
      timer = setTimeout(open, wait);
    };

    sock.onclose = () => down('closed');
    sock.onerror = () => down('error');
  };

  open();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (ping) clearInterval(ping);
    try { ws?.close(); } catch { /* already dead */ }
  };
}
