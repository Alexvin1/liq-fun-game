import type { ClientMessage } from '../../server/protocol.ts';
import { microPrice, type Coin, type RawQuote } from './hyperliquid.ts';
import { createSanitizer } from './sanitize.ts';
import type { FeedStatus, PriceFeed, Tick } from './types.ts';

export type RelayFeedOptions = {
  /** Origin of the relay, e.g. `ws://localhost:8787`. */
  url: string;
  onStatus?: (s: FeedStatus) => void;
  coin?: Coin;
  /**
   * Which upstream to ask the relay for: the exchange's own book, or Pyth.
   *
   * A room per pair, not per coin — see `server/pyth.ts`. Two sources for one
   * asset are two different markets and must not share a history or a tape.
   * Absent means the exchange, so nothing written before this changes.
   */
  src?: 'hl' | 'pyth' | 'binance' | 'agg';
  /**
   * Called when the relay says its own upstream died.
   *
   * Kept separate from `onStatus`, which reports *our* socket. The two are
   * genuinely different failures and the game treats them differently: our
   * socket dropping is a reconnect, the exchange going quiet behind a healthy
   * relay is a feed outage and may void a round.
   */
  onUpstream?: (up: boolean, reason?: string) => void;
  /**
   * The relay refused this room — a policy close, not a dropped connection.
   *
   * Separate from `onUpstream` because the two need opposite responses: an
   * upstream outage is waited out and may void a round, while a refusal has
   * nothing to wait for. Folding them together was the first attempt and it
   * showed no message at all, since the outage path deliberately says nothing
   * until the silence has lasted long enough to mean something.
   */
  onRefused?: (reason: string) => void;
  /** The relay opened a session; `from` is the tape origin it will score from. */
  onSession?: (id: string, from: number) => void;
  /**
   * Whether the relay recorded a decision.
   *
   * Surfaced rather than swallowed: the player's own engine acted the moment
   * they pressed, so a decision the server did not record means the two will
   * disagree at the end. That has to be visible, not discovered afterwards.
   */
  onAck?: (seq: number, ok: boolean, reason?: string) => void;
  /**
   * A frame of any kind arrived — a quote, a heartbeat, anything.
   *
   * This is the proof of life that separates a quiet market from a dead link.
   * The relay beats every five seconds whether or not the price moves, so
   * silence here means the link and never the market — which is exactly what
   * the old warning could not tell apart, and warned about anyway.
   *
   * Only a relay can offer this. A direct exchange socket has no beat, so
   * nothing calls it and the game falls back to guessing from price silence.
   */
  onAlive?: () => void;
  /**
   * The snapshot: everything the relay was holding when we joined.
   *
   * Handed over as history rather than as ticks, because the two are not the
   * same thing and treating them as one broke the tournament. The engine's
   * clock runs on `tick.t`, so three minutes of snapshot advanced the schedule
   * by three minutes and the game opened in **round three** — measured, not
   * inferred: 30 s of warm-up plus two rounds and two breaks is exactly the
   * 180 s window. The referee, replaying its own sixteen-minute tape from the
   * oldest tick it held, had finished the whole tournament before the player's
   * first decision arrived.
   *
   * With this callback the caller decides. It is still the right thing to draw
   * and to warm a volatility estimate from; it is not play.
   *
   * Left unset, the snapshot arrives as ordinary ticks, which is what every
   * caller used to get.
   */
  onHistory?: (ticks: Tick[]) => void;
  /**
   * The relay will not score this run, and says why.
   *
   * Today that is an unpaid entry. It is surfaced rather than swallowed for
   * the same reason a refused decision is: the player is already playing, and
   * finding out from a missing result would read as the game cheating them.
   */
  onEntry?: (ok: boolean, reason: string) => void;
  /** The relay's answer to `start`: refused means the referee opens round one on a different tick. */
  onStart?: (ok: boolean, reason?: string) => void;
  /** The operator's COIN RUN rules, sent once when the ledger attaches. */
  onRules?: (r: { stakeMin: number; stakeMax: number; stakes: number[]; leverages: number[]; defaultLeverage: number; payoutCap: number | null; entryFillMs: number }) => void;
  /** New positions paused or resumed by the operator; closing is never paused. */
  onPaused?: (paused: boolean) => void;
  /** The live ledger's word on this player's money — COIN RUN, signed in. */
  onLedger?: (u: {
    creditMicro: number; liq: number;
    event?: { kind: 'opened' | 'closed' | 'liquidated' | 'refused'; stakeMicro?: number; payoutMicro?: number; liq?: number; reason?: string };
  }) => void;
};

/**
 * A feed that can also talk back.
 *
 * It is a `PriceFeed`, so everything that consumes one is unchanged; `send` is
 * the extra channel the game needs to commit its decisions as they happen.
 */
export type RelayLink = PriceFeed & {
  send(m: ClientMessage): void;
};

/**
 * The feed as served by our own relay.
 *
 * It exists for one hard reason: **Hyperliquid allows 10 WebSocket connections
 * per IP.** Mobile carriers put thousands of subscribers behind one NAT
 * address, so direct connections start failing at hundreds of players, not at
 * millions. One upstream connection fanned out is the fix.
 *
 * Two things it gives that a direct connection cannot:
 *
 * - **A snapshot on connect.** The relay has been listening all along, so the
 *   chart opens with market on it instead of empty. The quotes arrive through
 *   the same sanitizer and in order, so nothing downstream can tell them from
 *   live ones — which is the point, since the volatility estimate is built
 *   from them.
 * - **Upstream state, said out loud.** A silent relay and a quiet market look
 *   identical from here otherwise, and one is a void while the other is not.
 *
 * Reconnection is deliberately simpler than the exchange client's: this is our
 * own server on a normal network path, not a rate-limited public endpoint, so
 * a flat retry is enough and the backoff subtleties that client needed do not
 * apply. The one lesson kept from it is that every event is checked against
 * the socket it came from, because a stale `onopen` on a dead connection is
 * how that bug started.
 */
export function createRelayFeed(opts: RelayFeedOptions): RelayLink {
  let live: WebSocket | null = null;
  /**
   * Messages written while the socket was down are dropped, not queued.
   *
   * Queueing them would deliver decisions late, and a late decision carrying
   * an old timestamp is exactly the backdating that committing live exists to
   * prevent. Losing them is the honest failure, and the round it belongs to
   * should be voided — the rule the game already has for a feed outage.
   */
  const send = (m: ClientMessage) => {
    if (live && live.readyState === WebSocket.OPEN) live.send(JSON.stringify(m));
  };

  return {
    send,
    subscribe(cb: (tick: Tick) => void) {
      const sanitizer = createSanitizer();
      let sock: WebSocket | null = null;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      /** When anything last arrived — a quote, a heartbeat, anything. */
      let lastMsgAt = 0;

      /*
       * A silent link is not the same as a silent market, and only the relay's
       * heartbeat can tell them apart.
       *
       * Reported as "No price update for 36s. Connection is open." — which was
       * exactly true and exactly the problem. The relay pings its clients and
       * drops the dead ones; nothing did the reverse, so a connection that
       * died half-open (WiFi roaming, a sleeping laptop, a carrier dropping
       * the session) left the browser holding a socket in `OPEN` with no data
       * on it, waiting for an `onclose` that only arrives when the OS finally
       * gives up. Meanwhile the game showed a frozen chart.
       *
       * A browser cannot see WebSocket ping frames, so the relay sends an
       * application-level beat every 5 s and this gives up after 15 — three
       * missed beats, past any jitter and far short of the 33 s the top of
       * book has been measured holding still. Closing here lands in `onclose`
       * and takes the existing retry path, so there is one reconnect
       * mechanism rather than two.
       */
      const staleCheck = setInterval(() => {
        if (stopped || !sock || lastMsgAt === 0) return;
        if (Date.now() - lastMsgAt <= STALE_MS) return;
        lastMsgAt = 0; // do not fire again until the next socket reports in
        try {
          sock.close();
        } catch {
          /* already gone; onclose will still run */
        }
      }, STALE_CHECK_MS);

      const emit = (q: RawQuote) => {
        const clean = sanitizer.accept(q.t, microPrice(q));
        if (clean) cb(clean);
      };

      const open = () => {
        if (stopped) return;
        opts.onStatus?.('connecting');
        const base = opts.url.replace(/\/+$/, '');
        const q = new URLSearchParams();
        if (opts.coin) q.set('coin', opts.coin);
        // Always named, never left to a default. The relay has its own idea of
        // which room is the main one and the two are set independently; asking
        // for the room by name is what makes a mismatch visible as the wrong
        // feed rather than invisible as an unscored run.
        if (opts.src) q.set('src', opts.src);
        const qs = q.toString();
        const s = new WebSocket(`${base}/feed${qs ? `?${qs}` : ''}`);
        sock = s;

        s.onopen = () => {
          if (stopped || sock !== s) return;
          live = s;
          lastMsgAt = Date.now();
          opts.onStatus?.('live');
        };
        s.onmessage = (ev) => {
          if (stopped || sock !== s) return;
          // Every frame counts as proof of life, including one we do not
          // otherwise act on — that is what the heartbeat is.
          lastMsgAt = Date.now();
          opts.onAlive?.();
          let m: unknown;
          try {
            m = JSON.parse(String(ev.data));
          } catch {
            return; // a malformed frame is not worth tearing the feed down for
          }
          const msg = m as {
            type?: string; q?: RawQuote; quotes?: RawQuote[];
            up?: boolean; reason?: string; id?: string; from?: number;
            seq?: number; ok?: boolean;
          };
          if (msg.type === 'quote' && msg.q) emit(msg.q);
          else if (msg.type === 'snapshot' && Array.isArray(msg.quotes)) {
            if (opts.onHistory) {
              /*
               * Sanitised all the same, and in order, so the filter's notion
               * of the last price is the snapshot's last price and the first
               * live quote is judged against it rather than against nothing.
               */
              const past: Tick[] = [];
              for (const q of msg.quotes) {
                const clean = sanitizer.accept(q.t, microPrice(q));
                if (clean) past.push(clean);
              }
              opts.onHistory(past);
            } else {
              for (const q of msg.quotes) emit(q);
            }
          } else if (msg.type === 'upstream') {
            opts.onUpstream?.(!!msg.up, msg.reason);
          } else if (msg.type === 'session' && typeof msg.id === 'string') {
            opts.onSession?.(msg.id, Number(msg.from));
          } else if (msg.type === 'entry') {
            opts.onEntry?.(false, String(msg.reason ?? ''));
          } else if (msg.type === 'ack') {
            opts.onAck?.(Number(msg.seq), !!msg.ok, msg.reason);
          } else if (msg.type === 'start') {
            opts.onStart?.(!!msg.ok, msg.reason);
          } else if (msg.type === 'rules') {
            const r = m as { stakeMin?: number; stakeMax?: number; stakes?: number[]; leverages?: number[]; defaultLeverage?: number; payoutCap?: number | null; entryFillMs?: number };
            if (Array.isArray(r.stakes) && Array.isArray(r.leverages)) {
              // A relay from before the range sends only the list: its ends are the range.
              const stakeMin = Number.isInteger(r.stakeMin) ? r.stakeMin! : Math.min(...r.stakes);
              const stakeMax = Number.isInteger(r.stakeMax) ? r.stakeMax! : Math.max(...r.stakes);
              opts.onRules?.({ stakeMin, stakeMax, stakes: r.stakes, leverages: r.leverages, defaultLeverage: Number(r.defaultLeverage), payoutCap: r.payoutCap ?? null,
                // Absent from a relay that fills on the press, and so 0.
                entryFillMs: typeof r.entryFillMs === 'number' && r.entryFillMs >= 0 && r.entryFillMs <= 5_000 ? r.entryFillMs : 0 });
            }
          } else if (msg.type === 'paused') {
            opts.onPaused?.(!!(m as { paused?: boolean }).paused);
          } else if (msg.type === 'ledger') {
            const l = m as { creditMicro?: number; liq?: number; event?: { kind: 'opened' | 'closed' | 'liquidated' | 'refused' } };
            opts.onLedger?.({ creditMicro: Number(l.creditMicro ?? 0), liq: Number(l.liq ?? 0), event: l.event });
          }
        };
        const retry = () => {
          if (stopped || sock !== s) return;
          sock = null;
          live = null;
          opts.onStatus?.('reconnecting');
          timer = setTimeout(open, RETRY_MS);
        };
        /*
         * A refusal is not a dropped connection, and retrying one is a loop.
         *
         * The relay closes with 1008 and `unknown feed` when a room does not
         * exist — a deliberate answer, not a failure — and this used to read
         * every close the same way and try again a second later, forever. A
         * stale `?coin=` link was therefore a chart that never drew and never
         * explained itself, which is why the coin switch was reduced to one
         * answer rather than fixed. Fixed here instead: policy closes stop and
         * say so, and everything else still reconnects.
         */
        s.onclose = (e: CloseEvent) => {
          if (e.code === 1008) {
            if (stopped || sock !== s) return;
            sock = null;
            live = null;
            stopped = true;
            opts.onRefused?.(e.reason || 'unknown feed');
            opts.onStatus?.('ended');
            return;
          }
          retry();
        };
        s.onerror = retry;
      };

      open();
      return () => {
        stopped = true;
        clearInterval(staleCheck);
        if (timer) clearTimeout(timer);
        try {
          sock?.close();
        } catch {
          /* already gone */
        }
        opts.onStatus?.('ended');
      };
    },
  };
}

const RETRY_MS = 1_000;
/** Silence past this means the link, not the market. Three missed heartbeats. */
const STALE_MS = 15_000;
const STALE_CHECK_MS = 2_000;
