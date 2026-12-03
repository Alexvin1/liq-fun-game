import type { Dir } from '../src/engine/types.ts';
import type { Coin, RawQuote } from '../src/feed/hyperliquid.ts';

/**
 * What the relay says to a browser.
 *
 * JSON for now. The wire format is the one lever that matters for fan-out
 * cost — measured at today's ~160 bytes and 8 messages a second, a million
 * concurrent players would be about 10 Gbit/s, and binary deltas cut that
 * roughly eightfold. It is not worth doing before there is anyone to serve,
 * and this file is where it will happen when there is.
 */
export type ServerMessage =
  /**
   * Whether this session is paid for. Sent only when it is not, because a
   * player whose run will not be scored has to be told while it is happening
   * rather than discovering it from a missing result.
   */
  | { type: 'entry'; ok: false; reason: string }
  /** Sent once on connect: the window the relay already holds. */
  | { type: 'snapshot'; coin: Coin; quotes: RawQuote[]; serverTime: number }
  | { type: 'quote'; coin: Coin; q: RawQuote }
  /**
   * Proof the link is alive when the market is not.
   *
   * `bbo` fires when the top of book changes, so a still market is a silent
   * one — measured, the top of book held for up to 33 s in a single session.
   * A browser cannot see WebSocket ping frames, so without this a client has
   * no way to tell a quiet market from a connection that died half-open, and
   * has to guess at a duration. With it, silence past a few beats means the
   * link, not the market.
   *
   * ~30 bytes every few seconds against 652 B/s of quotes: under 1%.
   */
  | { type: 'heartbeat'; t: number }
  /**
   * The relay lost its own upstream. Told plainly rather than by going quiet,
   * because a silent relay and a quiet market look identical to a browser and
   * the game treats them very differently — one is a void, the other is not.
   */
  | { type: 'upstream'; coin: Coin; up: boolean; reason?: string }
  /** A session was opened. `from` is the tape origin it will be scored from. */
  | { type: 'session'; id: string; from: number }
  /**
   * Whether a decision was recorded, and why not.
   *
   * Acknowledged rather than assumed. The player's own engine has already
   * acted; if the server did not record the decision, the two will disagree at
   * the end, and the player has to be told rather than quietly scored
   * differently.
   */
  | { type: 'ack'; seq: number; ok: boolean; reason?: string }
  /** Whether the `start` the client sent was taken — refused means the scores will disagree. */
  | { type: 'start'; ok: boolean; reason?: string }
  /** The operator's COIN RUN rules, sent once when a ledger attaches. */
  | { type: 'rules'; stakeMin: number; stakeMax: number; stakes: number[]; leverages: number[]; defaultLeverage: number; payoutCap: number | null; entryFillMs?: number }
  /** New positions refused (closing still works) — on attach, and to every money socket when it changes. */
  | { type: 'paused'; paused: boolean }
  /**
   * The live ledger's word on this player's money: the balance it holds, the
   * LIQ earned, and what just happened, if anything. Sent on attach and after
   * every trade it settles — COIN RUN only, signed in only.
   */
  | {
      type: 'ledger';
      creditMicro: number;
      liq: number;
      event?:
        | { kind: 'opened'; stakeMicro: number }
        | { kind: 'closed'; stakeMicro: number; payoutMicro: number }
        | { kind: 'liquidated'; stakeMicro: number; liq: number }
        | { kind: 'refused'; reason: string };
    };

/**
 * A session is opened before the first decision and pins the origin of the
 * tape it will be scored against. It has to: the barrier comes from a
 * volatility estimate built *before* the round, so a replay from a later
 * origin gets a different barrier and a different answer — which is pinned by
 * a test in `tests/score.test.ts`.
 */
export type ClientMessage =
  /**
   * `token` is the Supabase access token, when the player signed in. The relay
   * verifies it with Supabase rather than believing it — see `identity.ts`.
   * Absent means anonymous, which free play always is and which a tournament
   * will stop being once sign-in is required.
   *
   * `mode` is what the entry fee turns on: only a tournament costs anything.
   *
   * A client could of course claim `practice` and play a tournament for
   * nothing — and gain nothing by it, because a session opened as practice is
   * never scored and never becomes coins. The lie costs the liar their score,
   * which is the only thing worth having here.
   */
  | {
      type: 'hello';
      token?: string;
      mode?: 'practice' | 'tournament';
      /**
       * The invite code this browser arrived with, if any. Attributed once,
       * to a player who has not yet finished a run — see `attributeInvite`.
       */
      invite?: string;
      /**
       * This bundle fills a COIN RUN open after the delay the rules carry
       * (`entryFillMs`). Without it the relay refuses opens and asks for a
       * reload: an older bundle would draw an entry the ledger never took.
       */
      fill?: 1;
    }
  /**
   * One decision, sent when it happens rather than batched at the end.
   *
   * Batched, it could be backdated with hindsight — see the spike at 14:02:10,
   * claim an entry at 14:02:03. Sent live, the server knows when it really
   * arrived, and `seq` lets a reconnect resend without being counted twice.
   *
   * `t` is game time: the delayed edge the player was looking at, not their
   * wall clock and not arrival. Two players on different continents pressing
   * at the same point in the market must get the same price.
   */
  | {
      type: 'decision'; seq: number; kind: 'open' | 'stop'; dir?: Dir; t: number;
      /** COIN RUN's money: the stake in dollars and the leverage for this entry. */
      stake?: number; lev?: number;
    }
  /**
   * The player is walking out, and means it.
   *
   * Sent on the ways out we own — the mark in the corner, signing out of a
   * run, the leave dialog — and best-effort when the tab goes. It is what
   * separates leaving from losing the connection, which look identical
   * otherwise: a paid run stays resumable after a drop, and is consumed
   * outright by this.
   *
   * A client can of course not send it. That buys only the bounded re-roll a
   * dropped socket already allows, and costs the honest majority nothing.
   */
  | { type: 'quit' }
  | { type: 'bye' }
  /**
   * Round one opens on the first tick at or after `at`, in game time.
   *
   * The browser counts 5-4-3-2-1 on its wall clock from the moment the screen
   * appears, and fixes `at` when it releases its first live tick. The relay's
   * engine gates on the same value, so both open round one on the same tick.
   * Bounded to a few seconds past the session origin — see `acceptStart` —
   * because a client that could place the start anywhere could place it with
   * hindsight.
   */
  | { type: 'start'; at: number };

export const encode = (m: ServerMessage): string => JSON.stringify(m);
