/**
 * The feed relay.
 *
 * One connection to Hyperliquid, fanned out to every browser. It exists
 * because the exchange allows **10 WebSocket connections per IP** and mobile
 * carriers put thousands of subscribers behind one NAT address — so direct
 * connections break at hundreds of players, not at millions.
 *
 * Having to exist, it also becomes the referee: it holds the canonical record
 * of what the feed said and when, which is the only thing a leaderboard can be
 * checked against. That part is not built yet; this is the fan-out.
 *
 *   npm run relay
 *
 * `ws` is a dependency, and the project takes those reluctantly. Node has a
 * WebSocket *client* built in but no server, and hand-rolling RFC 6455 framing,
 * masking, ping and close is exactly the kind of code that produced the three
 * stacked bugs already documented in the exchange client. This is the same
 * reasoning that put Pillow in the icon generator.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { WebSocketServer, type WebSocket as Sock } from 'ws';

import {
  DEFAULT_COIN,
  connectHyperliquid,
  microPrice,
  parseCoin,
  type Coin,
  type RawQuote,
} from '../src/feed/hyperliquid.ts';
import { History } from './history.ts';
import { encode, type ClientMessage, type ServerMessage } from './protocol.ts';
import { acceptDecision, acceptStart, createSession, decisionsOf, type Session } from './session.ts';
import { assess } from './review.ts';
import { scoreSession } from './score.ts';
import { CONFIG, MONEY, configFor } from '../src/engine/config.ts';
import { createLedger, type Ledger } from './ledger.ts';
import { attemptStatus, attemptWallet, codePage, confirmCode, isQrWallet, landingPage, onConnect, onSign, startAttempt } from './phantom.ts';
import { KEYED, MIN_GAS, NotSent, forgetCapacity, hotAddress, limits, payable, payoutCapacity, sendWithdrawal, withdrawChains } from './withdraw.ts';
import { alert, alertsConfigured } from './alerts.ts';
import { depositAddressOf, initSettings, rulesOf, saveSettings, setTradingPaused, settings, type Settings } from './settings.ts';
import { TOURNEY } from '../src/tourney.ts';
import { openStore } from './store.ts';
import { verifyToken } from './identity.ts';
import { CHAINS, ENTRY_MICRO, chainById, normaliseAddress, runsFor } from './pay.ts';
import { nativeBalance, startWatchers, tokenBalance } from './chain.ts';
import { connectPyth, PYTH_CHANNEL } from './pyth.ts';
import { BINANCE_SYMBOLS, BINANCE_THIN_MS, connectBinance } from './binance.ts';
import { AGG_EMIT_MS, AGG_SYMBOLS, aggVenues, connectAggregate } from './aggregate.ts';
import { ADMIN_HTML, adminOk, ceilings, PER_CLIENT_BPS } from './admin.ts';
import { buildUsdcTransfer } from './solana-tx.ts';
import { ipOf, limiter } from './limits.ts';
import { createFlyHub } from './fly.ts';
import { BLOG_CSS, checkPost, openBlog, renderPostBody, siteRouter } from './blog.ts';
import { SHARE_MAX_BYTES, openShares, sharePage } from './share.ts';
import { EARN } from '../src/earn.ts';
import { createArena } from './arena.ts';
import { createCandles } from './candles.ts';
import { createUpdown } from './updown.ts';
import { createMatchHost, guestName, isMatchKey } from './match.ts';
import { MATCH } from '../src/engine/config.ts';
import { GAME_DELAY_MS } from '../src/ui/edge.ts';
import { shortAddress } from '../src/auth/address.ts';
import { CANDLES } from '../src/engine/config.ts';
import { returnToPlayer } from '../src/engine/candles.ts';

/*
 * Last-resort handlers — 13 Oct 2026, from the security audit. Node exits on
 * an uncaught exception or an unhandled rejection, and one bad message used to
 * take down every room, every ledger and every socket — and a restart refunds
 * every open stake, which made a crash a free option for a losing player.
 * Logged and survived; the real fixes are at each cause.
 */
process.on('uncaughtException', (e) => { console.error('[fatal-caught] uncaught exception', e); });
process.on('unhandledRejection', (e) => { console.error('[fatal-caught] unhandled rejection', e); });

/** Per-IP request budgets: everything, and the routes that cost us a call out. */
const httpAll = limiter(25, 150);
const httpCostly = limiter(6, 60);
const httpPhantomStart = limiter(0.2, 6);
/*
 * The blog's pages arrive from Cloudflare's own addresses, a few of them
 * carrying every crawler's requests — and they are rendered once and kept —
 * so they get a bucket of their own rather than sharing the players' one.
 */
const httpSite = limiter(60, 600);
/** A card upload is a write to the main domain: a few a minute from one address. */
const httpShare = limiter(0.1, 6);
/*
 * ARENA has budgets of its own — 13 Nov 2026. A player polls `/match/state` once or twice a second, so the general
 * 25 a second per address allowed some fifteen players behind one — and a carrier's NAT, an office or a campus puts
 * hundreds there; the rest would have been answered `429` and shown `Lost the match server` with the relay in perfect
 * health. Two budgets each for the state and for the actions (join, leave, open, close, chat): one per address, high
 * enough for a NAT's worth of players, and one per seat key, which is what stops a single client hammering — a seat
 * asks at most twice a second, so three a second with a burst of twelve is never met by an honest one.
 * `LOAD_TEST=1` lifts the address budgets, for a local run where every simulated player comes from one address.
 */
const LOAD_TEST = process.env.LOAD_TEST === '1';
const matchStateIp = limiter(LOAD_TEST ? 1e9 : 1_500, LOAD_TEST ? 1e9 : 8_000);
const matchActIp = limiter(LOAD_TEST ? 1e9 : 150, LOAD_TEST ? 1e9 : 900);
const matchStateKey = limiter(3, 12);
const matchActKey = limiter(4, 12);
function matchBudget(path: string, url: string, ip: string): boolean {
  const key = /[?&]key=([A-Za-z0-9-]{16,64})/.exec(url)?.[1];
  if (path === '/match/state' || path === '/match/fill') return matchStateIp(ip) && (!key || matchStateKey(key));
  return matchActIp(ip) && (!key || matchActKey(key));
}
const COSTLY = ['/balance', '/solana-tx', '/entries', '/tournament', '/earn', '/withdraw', '/withdrawals', '/claim', '/phantom/', '/arena/'];
/** Sockets: at most this many in all, and this many from one address. */
const MAX_SOCKETS = 8_000;
const MAX_SOCKETS_PER_IP = 60;
const socketsByIp = new Map<string, number>();
/** WebSocket messages, per socket: a person sends a handful a minute. */
const wsMessages = limiter(10, 40);
/** `/balance` answers, briefly remembered. */
const balanceCache = new Map<string, { micro: number; at: number }>();
let boardCache: { n: number; at: number; body: string } | null = null;
let earnBoardCache: { at: number; rows: ReturnType<typeof store.earnBoard> } | null = null;
const statsCache = new Map<string, { at: number; body: string }>();

const PORT = Number(process.env.PORT ?? 8787);
/**
 * Loopback by default.
 *
 * In production the relay sits behind a proxy that terminates TLS — a page
 * served over https cannot open a plain `ws://`, browsers block the mixed
 * connection outright, so the public port has to be 443 and it cannot be this
 * process. Binding every interface would leave an unencrypted copy of the same
 * service reachable from the internet beside the encrypted one, which is not a
 * thing to leave lying around because the default was convenient.
 *
 * `HOST=0.0.0.0` for the cases that genuinely want it.
 */
const HOST = process.env.HOST ?? '127.0.0.1';
/**
 * How long the relay sits on a quote before anyone sees it.
 *
 * **This is not the anti-cheat, and an earlier version of this comment said it
 * was.** A player who patches their build to release ticks immediately sees
 * the market `GAME_DELAY_MS` before an honest one — and that gap is the delay
 * the *browser* holds, which cancels out of any delay held here. Adding time
 * at the relay costs everyone lag and closes nothing.
 *
 * The browser's share cannot go to zero either: the chart's smooth edge is
 * drawn toward a tick it has not shown yet, so it must hold data ahead of the
 * display. Measured, cutting that hold from 1000 ms to 500 takes the share of
 * time the line spends stepping instead of interpolating from 1.7% to 8.8% on
 * a quiet market.
 *
 * What contains a patched client is the referee — the server prices decisions
 * from its own tape — and, after that, the decision log, where consistently
 * better-than-possible timing is an anomaly rather than an invisible edge.
 *
 * The hold is kept because it caps how fresh anyone's data can be, which is
 * worth something against outside information even though it changes nothing
 * between players. Off by default.
 */
const DELAY_MS = Number(process.env.RELAY_DELAY_MS ?? 0);
/** How often the hold queue is drained. Cheap, and finer than a tick gap. */
const DRAIN_MS = 20;
/**
 * Two windows, and conflating them is a bug waiting to happen.
 *
 * `SNAPSHOT_MS` is what a newcomer is handed: enough to fill the chart and to
 * warm the volatility estimate, and no more — every arriving player pays for
 * it in bandwidth.
 *
 * `TAPE_MS` is what the referee scores against, and it has to cover a whole
 * session: fourteen minutes of tournament plus the warm-up before it. Scoring
 * from a later origin gets a different barrier and a different answer, which
 * `tests/score.test.ts` pins.
 *
 * The cost of the longer one is nothing: sixteen minutes at eight ticks a
 * second is about eight thousand quotes, a megabyte a coin.
 */
/**
 * How often to tell every client the link is alive.
 *
 * Five seconds against a client that gives up after fifteen: three beats have
 * to be missed before a reconnect, so a single dropped frame or a moment of
 * scheduling jitter cannot cause one.
 */
const HEARTBEAT_MS = 5_000;

const SNAPSHOT_MS = 180_000;
const TAPE_MS = 16 * 60_000;
/** A socket that has not answered a ping by the next one is gone. */
const PING_MS = 30_000;
/**
 * A COIN RUN socket is pinged far more often, because a position lives only
 * while its player is connected and a dead link must close it within seconds,
 * not after half a minute — 13 Oct 2026, asked for as "a few seconds".
 *
 * Pinged every 2 s and given up after 6 s without a pong: three missed
 * answers, so one lost frame or a moment of jitter on a phone does not close
 * anybody's position. The browser answers pings itself, below the page, so a
 * busy or backgrounded desktop tab still answers; a phone that has put the
 * page to sleep does not, and its position closes — which is the rule.
 */
const MONEY_PING_MS = 2_000;
const MONEY_DEAD_MS = 6_000;
/**
 * Stop writing to a client whose kernel buffer is this far behind.
 *
 * Fan-out has one failure mode that matters: a slow reader. Without a cap the
 * server buffers on their behalf until it runs out of memory, and one bad
 * mobile connection takes the relay down for everyone. Dropping ticks for that
 * client is the right answer — the game already survives gaps in the feed, and
 * this one is honest about it by reporting upstream state separately.
 */
const MAX_BUFFERED = 1 << 18; // 256 KiB — at 1 MiB, 5,000 slow phones could pin 5 GB

const coins: Coin[] = [parseCoin(process.env.COIN ?? DEFAULT_COIN)];
/**
 * The exchange's own book as a room of its own — a bench, and off by default.
 *
 * It was the game until the venue average measured better, and it stayed on
 * afterwards as a baseline to compare against. That comparison is done, and an
 * upstream connection nobody reaches is not a baseline, it is a socket. The
 * aggregate keeps its own connection to Hyperliquid regardless: this room is
 * the extra one, not the necessary one.
 *
 * `HL_ROOM=1` brings it back for a side-by-side.
 */
const HL_ROOM = process.env.HL_ROOM === '1';
/** `:memory:` keeps a dev run from leaving a file behind. */
const store = openStore(process.env.DB ?? 'data/liq.db');
/** LIQ ARENA's COIN RUN: paid matches replayed and paid in LIQ — see `arena.ts`. */
const arena = createArena(store);
setInterval(() => { try { arena.sweep(); } catch (e) { console.error('[arena] sweep', e); } }, 30_000).unref();
/** CANDLES: ten 10-second calls, settled here on the main room's quotes — see `candles.ts`. */
const candles = createCandles(store, {
  quotes: () => (rooms.get(roomKey(DEFAULT_SOURCE, coins[0]!))?.history.all() ?? []).map((q) => ({ t: q.t, px: microPrice(q) })),
  paused: () => settings().tradingPaused,
  lagMs: 300 + DELAY_MS,
});
setInterval(() => { try { candles.step(); } catch (e) { console.error('[candles] step', e); } }, 200).unref();
/** UP/DOWN: a direction and a window of 10-60 s, settled here on the same quotes — see `updown.ts`. */
const updown = createUpdown(store, {
  quotes: () => (rooms.get(roomKey(DEFAULT_SOURCE, coins[0]!))?.history.all() ?? []).map((q) => ({ t: q.t, px: microPrice(q) })),
  paused: () => settings().tradingPaused,
  lagMs: 300 + DELAY_MS,
});
setInterval(() => { try { updown.step(); } catch (e) { console.error('[updown] step', e); } }, 200).unref();
/**
 * ARENA: FLASH PERPS player against player, a match every hour — see `match.ts`. Free while it is tested.
 * `MATCH_EVERY_MIN` shortens the hour for a local test.
 */
// `MATCH_FAST=1`, a local test only: three group rounds of 15 s, playoff rounds of 20 s, a final of 30 s and some forty players, so a whole match — the
// count, the playoff, the final and its podium — plays out in a few minutes. `MATCH_HEADSTART=N` with it opens people on N times the bank.
if (process.env.MATCH_FAST === '1') Object.assign(MATCH, { ROUND_MS: 15_000, BREAK_MS: 12_000, GROUP_ROUNDS: 3, PLAYOFF_MS: 20_000, FINAL_MS: 30_000, PLAYOFF_BREAK_MS: 22_000, COUNT_MS: 11_000, BOTS: [34, 44] });
// `MATCH_FILM=1` with it, for filming a final (16 Nov 2026): a TOURNEY seat without a wallet or an entry, a $2,000
// pool (the first's half is $1,000 — what 223 seats would make) and a 40 s final. Never set on the box.
// `MATCH_CLIP=1`, also local only, for filming a minute of the group (19 Nov 2026): the same free seat, a first round of
// 70 s that starts on the 5,000x rung, and `MATCH_HEADSTART` read with it.
const CLIP = process.env.MATCH_CLIP === '1';
const FILM = (process.env.MATCH_FAST === '1' && process.env.MATCH_FILM === '1') || CLIP;
if (FILM && !CLIP) Object.assign(MATCH, { PRIZE_USD: 2_000, FINAL_MS: 40_000 });
if (CLIP) Object.assign(MATCH, { ROUND_MS: 70_000, LADDER: [5000, 6000, 7000, 8000, 9000, 10_000] });
const match = createMatchHost({
  quotes: () => (rooms.get(roomKey(DEFAULT_SOURCE, coins[0]!))?.history.all() ?? []).map((q) => ({ t: q.t, px: microPrice(q) })),
  lagMs: GAME_DELAY_MS,
  headStart: process.env.MATCH_FAST === '1' || CLIP ? Number(process.env.MATCH_HEADSTART) || undefined : undefined,
  // A match starts when somebody joins (13 Nov 2026, while it is tested); `MATCH_SCHEDULED=1` keeps it to the slots.
  instant: process.env.MATCH_SCHEDULED !== '1',
  every: Number(process.env.MATCH_EVERY_MIN) > 0 ? Number(process.env.MATCH_EVERY_MIN) * 60_000 : undefined,
  // Paid entries (14 Nov 2026): the host reports, the book here keeps the money — see `matchEntry*` in the store.
  pay: {
    gone: (entry) => { try { store.matchEntryRefund(entry); } catch (e) { console.error('[match] refund', entry, e); } },
    started: (id, entries) => { try { store.matchEntriesStart(entries, id); } catch (e) { console.error('[match] start', id, e); } },
    settled: (r) => {
      try {
        store.matchEntrySettle(r.entry, r.place, r.prizeMicro, r.liq);
        if (r.prizeMicro > 0) console.log(`[match] ${r.matchId}: entry ${r.entry} won $${(r.prizeMicro / 1e6).toFixed(2)} (#${r.place})`);
      } catch (e) { console.error('[match] settle', r.entry, e); }
    },
  },
  // Every match into the record for the admin's analytics (18 Nov 2026).
  record: (r) => { try { store.recordMatch(r); } catch (e) { console.error('[match] record', r.id, e); } },
});
// Entries a restart left unsettled lived in the matches it just lost: given back.
{ const n = store.voidOpenMatchEntries(); if (n) console.log(`[match] gave back ${n} entries a restart left open`); }
setInterval(() => { try { match.step(); } catch (e) { console.error('[match] step', e); } }, 200).unref();
let candleRulesCache: { at: number; body: string } | null = null;
initSettings(store);
/** The blog, its sitemap and llms.txt — served to `liq.fun` through a Pages Function. */
const blog = openBlog(store.db);
const site = siteRouter(blog);
/** Shared liquidation cards — see `share.ts`. */
const shares = openShares(store.db);

type Room = {
  coin: Coin;
  /**
   * Which upstream this room's prices come from.
   *
   * Rooms used to be keyed on the coin alone, which was right while there was
   * one place to get a price from. Two sources for one asset are two different
   * markets — different tick behaviour, different sigma, and a `k` fitted on
   * one that means nothing on the other — so they must not share a history, a
   * snapshot or a tape.
   */
  src: Source;
  /** Released quotes only — see `pending`. */
  history: History;
  /**
   * Quotes received but not yet due, with the local time each may go out.
   *
   * Kept apart from `history` on purpose: the snapshot handed to a newcomer
   * is `history`, so a player cannot reconnect to peek at data the stream has
   * not reached yet. That would have been a one-line cheat.
   */
  pending: { due: number; q: RawQuote }[];
  clients: Set<Sock>;
  up: boolean;
  ticks: number;
  dropped: number;
};

/**
 * `HYPE`, or `pyth:BTC`. The bare coin stays the Hyperliquid room, so every
 * client written before this keeps working untouched.
 */
type Source = 'hl' | 'pyth' | 'binance' | 'agg';
const SOURCES: Source[] = ['hl', 'pyth', 'binance', 'agg'];

/**
 * Which room is the game, and which rooms are benches.
 *
 * "Main" is a property of the configuration rather than of a name. Everything
 * that separates a real run from a test — the entry being charged, the result
 * being stored, the sign-in being asked for — keys on *this*, not on `hl`,
 * because the answer to "which feed is the game played on" has now changed
 * once and will change again.
 *
 * `FEED_SOURCE=hl` puts it back. The browser has to agree, since it is the one
 * that asks for a room, and it defaults to the same value in `useGame.ts`.
 */
const DEFAULT_SOURCE: Source =
  (SOURCES as string[]).includes(process.env.FEED_SOURCE ?? '')
    ? (process.env.FEED_SOURCE as Source)
    : 'agg';

const roomKey = (src: Source, coin: Coin) => (src === 'hl' ? coin : `${src}:${coin}`);
const parseSource = (v: string | null): Source =>
  ((SOURCES as string[]).includes(v ?? '') ? (v as Source) : DEFAULT_SOURCE);
/** A room nobody is charged for and nothing is stored from. */
/**
 * The one room the game is played on. Everything else is a bench.
 *
 * **A pair, not a source.** This compared `src` alone until 3 Sep 2026, which
 * was true while the only benches were other *sources* — and became a hole the
 * moment a second coin was added on the main source. `agg:LIT` would have been
 * charged for and stored, on a feed whose barrier comes from a `k` fitted on
 * HYPE: a real dollar for a run that cannot mean anything, and a leaderboard
 * mixing two different games.
 *
 * The main coin is `coins[0]`, which is what the boot check below already
 * treats as the main room — the check knew this was a pair before `isBench`
 * did.
 */
const isBench = (src: Source, coin: Coin) => src !== DEFAULT_SOURCE || coin !== coins[0];

const rooms = new Map<string, Room>();

const newRoom = (src: Source, coin: Coin): Room => {
  const room: Room = {
    coin, src, history: new History(TAPE_MS), pending: [],
    clients: new Set(), up: false, ticks: 0, dropped: 0,
  };
  rooms.set(roomKey(src, coin), room);
  return room;
};

/**
 * Everything a source has to do once a quote is in hand — which is the same
 * for both of them. The difference between the two feeds is entirely upstream
 * of here, which is what makes adding one a matter of a client rather than a
 * second copy of the delay, the history and the broadcast.
 */
function feedRoom(room: Room) {
  return {
    onQuote(q: RawQuote) {
      if (!room.up) {
        room.up = true;
        broadcast(room, { type: 'upstream', coin: room.coin, up: true });
      }
      room.ticks += 1;
      // Held by arrival time, not by the exchange stamp: the delay is a
      // guarantee about what this server has published, and mapping clocks
      // first would only add a source of error to a promise that does not
      // need one.
      room.pending.push({ due: Date.now() + DELAY_MS, q });
      release(room);
    },
    onClose(reason: string) {
      if (!room.up) return;
      room.up = false;
      // Said out loud. A silent relay and a quiet market look identical from a
      // browser, and the game treats them very differently.
      broadcast(room, { type: 'upstream', coin: room.coin, up: false, reason });
      // Our failure, and the only kind we can prove. Remembered per socket so
      // a refund at the end of the session can tell it from a player leaving.
      for (const sock of room.clients) if (paidBy.has(sock)) ourFault.set(sock, true);
    },
  };
}

/**
 * The newest tick each client was handed in its snapshot.
 *
 * Kept per connection because it is what separates that client's history from
 * its play, and a session opened later has to be scored from it.
 */
const snapshotEnd = new WeakMap<Sock, number>();

/** The rooms as the admin view reports them. */
const rooms_ = () => [...rooms.values()].map((r) => ({
  id: roomKey(r.src, r.coin), up: r.up, clients: r.clients.size,
  ticks: r.ticks, tape: r.history.size, dropped: r.dropped,
}));

function broadcast(room: Room, msg: ServerMessage): void {
  // Serialised once, not once per client: at a thousand clients that is the
  // difference between one JSON encode a tick and a thousand.
  const payload = encode(msg);
  for (const sock of room.clients) {
    if (sock.readyState !== sock.OPEN) continue;
    if (sock.bufferedAmount > MAX_BUFFERED) {
      room.dropped += 1;
      continue;
    }
    sock.send(payload);
  }
}

if (HL_ROOM) {
  for (const coin of coins) {
    connectHyperliquid({ coin, ...feedRoom(newRoom('hl', coin)) });
  }
  console.log(`[hl] ${coins.join(', ')} — bench`);
}

/*
 * Pyth Pro beside it, when a key is configured — unset is a normal state, the
 * same shape sign-in and paid entry have. What it buys and what it does not is
 * measured in `pyth.ts`, along with the warning that `k` is fitted on the
 * exchange's microprice and means nothing on this feed.
 */
/*
 * Empty means none, and it did not.
 *
 * Without the filter, `PYTH_COIN=` splits to `['']` and `parseCoin('')` falls
 * back to the default coin — so the one obvious way to switch a room off
 * turned it on instead, quietly, on a different asset. Binance's list has had
 * the filter all along; this one was written without it.
 */
const PYTH_COINS: Coin[] = process.env.PYTH_API_KEY
  ? (process.env.PYTH_COIN ?? '').split(',').map((c) => c.trim()).filter(Boolean)
    .map((c) => parseCoin(c))
  : [];
for (const coin of PYTH_COINS) {
  connectPyth({ coin, ...feedRoom(newRoom('pyth', coin)) });
}
if (PYTH_COINS.length) {
  console.log(`[pyth] ${PYTH_COINS.join(', ')} on ${PYTH_CHANNEL}`);
}

/*
 * Binance beside them, and this one needs no key at all — see `binance.ts`
 * for why a free venue reproduces what the paid oracle was bought for. On by
 * default for the coins it has a verified symbol for; `BINANCE_COIN=` off.
 */
/*
 * Off unless asked for. Binance is an *input to the aggregate* and reaches it
 * through `aggregate.ts`'s own connection, not through this room — the
 * standalone room existed to be compared against and lost, measurably. See the
 * note in `binance.ts`, which is kept for the reasoning rather than the code.
 */
const BINANCE_COINS: Coin[] = (process.env.BINANCE_COIN ?? '')
  .split(',').map((c) => c.trim()).filter(Boolean)
  .map((c) => parseCoin(c))
  .filter((c) => BINANCE_SYMBOLS[c]);
for (const coin of BINANCE_COINS) {
  connectBinance({ coin, ...feedRoom(newRoom('binance', coin)) });
}
if (BINANCE_COINS.length) {
  console.log(`[binance] ${BINANCE_COINS.join(', ')} thinned to ${BINANCE_THIN_MS}ms`);
}

/*
 * And our own average across venues, which is the free half of what Pyth
 * sells — see `aggregate.ts` for why a single book cannot do this however fine
 * its tick, and for the basis problem that makes de-biasing compulsory.
 */
const AGG_COINS: Coin[] = (process.env.AGG_COIN ?? 'BTC')
  .split(',').map((c) => c.trim()).filter(Boolean)
  .map((c) => parseCoin(c))
  .filter((c) => AGG_SYMBOLS[c]);
for (const coin of AGG_COINS) {
  connectAggregate({ coin, ...feedRoom(newRoom('agg', coin)) });
}
if (AGG_COINS.length) {
  for (const coin of AGG_COINS) {
    console.log(`[agg] ${coin} across ${aggVenues(coin).join(' + ')} every ${AGG_EMIT_MS}ms`);
  }
}
console.log(`[feed] main source is ${DEFAULT_SOURCE}; the rest are benches`);
if (!rooms.has(roomKey(DEFAULT_SOURCE, coins[0]!))) {
  // Nothing would be charged or stored, and every player would land on a
  // bench without being told why. Said loudly rather than discovered.
  console.error(`[feed] WARNING: no room for the main source ${DEFAULT_SOURCE}`);
}

/** Publishes everything now due, oldest first. Order is never disturbed. */
function release(room: Room): void {
  const now = Date.now();
  let n = 0;
  while (n < room.pending.length && room.pending[n].due <= now) n += 1;
  if (n === 0) return;
  for (let i = 0; i < n; i++) {
    const { q } = room.pending[i];
    room.history.push(q);
    broadcast(room, { type: 'quote', coin: room.coin, q });
    const ls = roomLedgers.get(room);
    if (ls) for (const l of ls) l.tick(q.t, microPrice(q));
  }
  room.pending.splice(0, n);
}

if (DELAY_MS > 0) {
  // A drain loop as well as the push above, because with nothing arriving
  // there is nothing to trigger a release and the last few quotes would sit
  // in the queue until the market moved again.
  setInterval(() => {
    for (const room of rooms.values()) release(room);
  }, DRAIN_MS).unref();

}

/*
 * The heartbeat runs unconditionally, and putting it inside the drain's
 * `if (DELAY_MS > 0)` was a bug that shipped for one deploy: production runs
 * with no hold at all, so the block never executed and no client ever saw a
 * beat. The comment there even said this has to keep beating when there is
 * nothing to drain, which is precisely the branch it had been placed in.
 */
setInterval(() => {
  const t = Date.now();
  for (const room of rooms.values()) broadcast(room, { type: 'heartbeat', t });
}, HEARTBEAT_MS).unref();

/**
 * The two GET endpoints are readable from anywhere, and that is deliberate.
 *
 * The game is served from `liq.fun` while this is `relay.liq.fun`, so every
 * leaderboard fetch is cross-origin and a browser will refuse it without this
 * header. An allow-list of our own origins was the first instinct and buys
 * nothing here: both endpoints are public read-only JSON, no cookie or
 * credential is involved, and `curl` was never subject to CORS in the first
 * place — so a list would inconvenience a future front end of ours without
 * withholding anything from anyone else.
 *
 * What keeps this safe is upstream of the header: the leaderboard publishes a
 * derived handle rather than the email behind it (see `publicHandle`), and
 * `/health` reports counts rather than who anyone is.
 */
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  /*
   * Without this a browser refuses any request carrying `Authorization` — the
   * preflight is answered, the header is not on the allow list, and the fetch
   * never happens. Which is exactly what went wrong: `/entries` failed
   * silently in the browser while `curl` was perfectly happy, because curl was
   * never subject to CORS in the first place.
   */
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
};

/** The fruit fly trading on paper — see `fly.ts`. Off without `FLY_TOKEN`. */
const fly = createFlyHub();

const http = createServer((req, res) => {
  try {
    const path = (req.url ?? '').split('?')[0]!;
    const ip = ipOf(req);
    const costly = COSTLY.some((p) => path.startsWith(p));
    const ok = (path.startsWith('/site/') ? httpSite(ip) : path.startsWith('/match/') ? matchBudget(path, req.url ?? '', ip) : httpAll(ip))
      && (!costly || httpCostly(ip))
      && (path !== '/phantom/start' || httpPhantomStart(ip))
      && (path !== '/share' || req.method !== 'POST' || httpShare(ip));
    if (!ok) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '5', ...CORS });
      res.end(JSON.stringify({ ok: false, reason: 'too many requests — wait a few seconds' }));
      return;
    }
    route(req, res);
  } catch (e) {
    console.error('[http] handler', req.url, e);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify({ ok: false, reason: 'server error' }));
  }
});

function route(req: IncomingMessage, res: ServerResponse): void {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS).end();
    return;
  }
  /*
   * The blog, the sitemap and llms.txt, as `liq.fun` shows them — 19 Oct 2026.
   * `liq.fun/blog/x` is a Pages Function that asks for `/site/blog/x` here
   * (`deploy/pages-proxy.js`) and marks the request `x-liq-proxy`; asked
   * directly, the answer says `noindex`, so the relay's copy never competes
   * with the real address. No script runs on these pages, and the policy
   * says so.
   */
  const sitePath = (req.url ?? '').split('?')[0]!;
  if (sitePath === '/fly/event' && req.method === 'POST') { fly.post(req, res, CORS); return; }
  if (sitePath === '/fly/stream' && req.method === 'GET') { fly.stream(res, ipOf(req), CORS); return; }
  if (sitePath === '/fly/state' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS });
    res.end(JSON.stringify(fly.snapshot()));
    return;
  }
  /*
   * A shared liquidation card, uploaded by the browser that drew it.
   */
  if (sitePath === '/share' && req.method === 'POST') {
    const q = new URL(req.url ?? '', 'http://x').searchParams;
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= SHARE_MAX_BYTES) { chunks.push(c); return; }
      // Answered rather than cut off: a reset reaches the browser as a CORS
      // failure with no reason in it, which is how this was first seen.
      if (!over) {
        over = true;
        res.writeHead(413, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify({ ok: false, reason: 'card too large' }));
      }
    });
    req.on('end', () => {
      if (over) return;
      try {
        const id = shares.save(Buffer.concat(chunks), q.get('invite'), q.get('t'), q.get('liq'), q.get('x'));
        res.writeHead(id ? 200 : 400, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify(id ? { ok: true, id } : { ok: false, reason: 'not a card' }));
      } catch (e) {
        console.error('[share]', e);
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify({ ok: false }));
      }
    });
    return;
  }
  const shareMatch = /^\/site\/s\/([A-Za-z0-9]{10})(\.jpg)?$/.exec(sitePath);
  if (shareMatch && (req.method === 'GET' || req.method === 'HEAD')) {
    const s = shares.get(shareMatch[1]!);
    if (!s) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
    if (shareMatch[2]) {
      res.writeHead(200, {
        'content-type': 'image/jpeg', 'content-length': String(s.img.length),
        'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff',
      });
      res.end(req.method === 'HEAD' ? undefined : s.img);
      return;
    }
    // The address the person is on, from the Pages Function; only ours.
    const asked = String(req.headers['x-liq-origin'] ?? '');
    const origin = /^https:\/\/([a-z0-9-]+\.)?liq-fun\.pages\.dev$|^https:\/\/liq\.fun$|^http:\/\/localhost(:\d+)?$/.test(asked) ? asked : 'https://liq.fun';
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300', 'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      'x-robots-tag': 'noindex',
    });
    // The picture from the relay itself, not through liq.fun's proxy — see `sharePage`.
    const host = String(req.headers.host ?? '');
    const relayOrigin = process.env.RELAY_ORIGIN
      ?? (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? `http://${host}` : 'https://relay.liq.fun');
    res.end(req.method === 'HEAD' ? undefined : sharePage(origin, shareMatch[1]!, s, `${relayOrigin}/site/s`));
    return;
  }
  if (sitePath.startsWith('/site/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const r = site.get(sitePath.slice('/site'.length));
    const headers: Record<string, string> = {
      'content-type': r.type,
      'cache-control': r.status === 301 ? 'public, max-age=3600' : 'public, max-age=60',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src 'self' https: data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    };
    if (r.location) headers.location = r.location;
    if (!req.headers['x-liq-proxy']) headers['x-robots-tag'] = 'noindex';
    res.writeHead(r.status, headers);
    res.end(req.method === 'HEAD' ? undefined : r.body);
    return;
  }
  // The relay's own address is not a site: nothing here is for an index.
  if (sitePath === '/robots.txt') {
    // …except the shared cards' pictures, which link-preview fetchers must
    // reach and which honour this file (Twitterbot does, for images).
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end('User-agent: *\nAllow: /site/s/\nDisallow: /\n');
    return;
  }
  if (req.url?.startsWith('/leaderboard')) {
    const asked = Math.trunc(Number(new URL(req.url, 'http://x').searchParams.get('limit') ?? 50));
    const limit = Number.isFinite(asked) ? asked : 50;
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    /*
     * The board is for the room being played. Coins earned on another asset
     * came from another barrier and another market, so ranking them together
     * ranks two games — see `leaderboard` in the store.
     */
    // LIQ held since 14 Oct 2026; remembered 10 s, since it is the same answer
    // for everybody and the query reads every player.
    const n = Math.min(200, Math.max(1, limit));
    if (!boardCache || boardCache.n !== n || boardCache.at < Date.now() - 10_000) {
      boardCache = { n, at: Date.now(), body: JSON.stringify(store.liqBoard(n), null, 1) };
    }
    res.end(boardCache.body);
    return;
  }
  /*
   * One player's coin total, for the corner of their own screen.
   *
   * Public in the same way the board is — it is the same number, reached by
   * id instead of by rank, and asking for it tells nobody anything the board
   * would not already show.
   */
  /*
   * One player's place on the board. Public the way `/coins` is: it is a row
   * the board itself would show, reached by id instead of by scrolling.
   */
  /*
   * Public trading figures — 16 Oct 2026, for DefiLlama's dimension adapters.
   * `?from=&to=` in unix seconds, the window they ask for; the last 24 h by
   * default. Remembered a minute per window, since an adapter backfilling
   * day by day asks for the same answers more than once.
   */
  if (req.url?.startsWith('/stats')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const now = Math.floor(Date.now() / 1000);
    const num = (k: string, d: number) => {
      const v = Math.trunc(Number(q.get(k) ?? d));
      return Number.isFinite(v) ? v : d;
    };
    /*
     * `?all=1` is everything ever closed, for the public Stats page, which
     * asks every few seconds from every open tab: one key, five seconds, so
     * the table is summed at most once per five seconds however many watch.
     */
    const all = q.get('all') === '1';
    const to = all ? now : Math.min(now, Math.max(0, num('to', now)));
    const from = all ? 0 : Math.min(to, Math.max(0, num('from', to - 86_400)));
    const key = all ? 'all' : `${from}:${to}`;
    let hit = statsCache.get(key);
    if (!hit || hit.at < Date.now() - (all ? 5_000 : 60_000)) {
      if (statsCache.size > 500) statsCache.clear();
      hit = { at: Date.now(), body: JSON.stringify(store.publicStats(from * 1000, to * 1000)) };
      statsCache.set(key, hit);
    }
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(hit.body);
    return;
  }
  if (req.url?.startsWith('/rank')) {
    const id = new URL(req.url, 'http://x').searchParams.get('player') ?? '';
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(id ? store.liqRankOf(id) : null));
    return;
  }
  /*
   * The announced tournament: where a player stands, and the ticket.
   *
   * Both need the bearer token, because both are about one account —
   * signed out, the status answers only the bar, so the panel can still say
   * what it is for. The ticket is issued by the store inside a transaction
   * and never twice; the relay only names the room, since coins are counted
   * per room and the bar is against the main one.
   */
  /*
   * Phantom on a phone from a computer, by QR — see `phantom.ts`. Public, like
   * the other pre-sign-in routes: nothing here is trusted, Supabase verifies
   * the signature the computer finally presents.
   */
  if (req.url?.startsWith('/phantom/')) {
    const u = new URL(req.url, 'http://x');
    /*
     * Pinned rather than read from the Host header, which a client sets: the
     * origin goes into the links Phantom sends the phone back to. Local
     * development still gets its own host.
     */
    const host = String(req.headers.host ?? '');
    const relayOrigin = process.env.RELAY_ORIGIN
      ?? (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? `http://${host}` : 'https://relay.liq.fun');
    if (u.pathname === '/phantom/start' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
      req.on('end', () => {
        let b: { domain?: string; uri?: string; wallet?: string } = {};
        try { b = JSON.parse(raw || '{}'); } catch { /* answered below */ }
        const domain = String(b.domain ?? '');
        const appUrl = `${domain.startsWith('localhost') ? 'http' : 'https'}://${domain}`;
        const wallet = isQrWallet(b.wallet) ? b.wallet : 'phantom';
        const r = startAttempt({ domain, uri: String(b.uri ?? `${appUrl}/`), relayOrigin, appUrl, wallet });
        res.writeHead(r.ok ? 200 : 400, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify(r));
      });
      return;
    }
    if (u.pathname === '/phantom/status') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS });
      res.end(JSON.stringify(attemptStatus(u.searchParams.get('id') ?? '')));
      return;
    }
    const page = (html: string) => {
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex',
        'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.end(html);
    };
    if (u.pathname === '/phantom/cb/connect') {
      const r = onConnect(u.searchParams, relayOrigin);
      // Connected: the code from the computer comes next, then the signature.
      return page(r.ok ? codePage(u.searchParams.get('id') ?? '') : landingPage('not signed in', r.reason));
    }
    if (u.pathname === '/phantom/cb/confirm') {
      const id = u.searchParams.get('id') ?? '';
      const r = confirmCode(id, u.searchParams.get('code') ?? '');
      const name = attemptWallet(id);
      if (r.ok) return page(landingPage('one more step', `${name} will ask you to sign in — it moves no money.`, r.signUrl, name));
      return page(r.again ? codePage(id, r.reason) : landingPage('not signed in', r.reason));
    }
    if (u.pathname === '/phantom/cb/sign') {
      const r = onSign(u.searchParams);
      return page(r.ok
        ? landingPage('signed in', 'Go back to your computer — liq.fun is ready there.')
        : landingPage('not signed in', r.reason));
    }
    res.writeHead(404).end('not found');
    return;
  }

  /*
   * Withdrawals — 12 Oct 2026. `POST /withdraw?chain=&amount=` queues one to
   * the wallet the player signed in with (never an address from the request),
   * within the limits; `GET /withdrawals` lists their recent ones. Both need
   * the bearer token. Off unless a hot-wallet key is installed — see
   * `withdraw.ts`.
   */
  if (req.url?.startsWith('/withdraw')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    const q = new URL(req.url, 'http://x').searchParams;
    void (async () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify(body));
      };
      const who = token ? await verifyToken(token) : null;
      if (!who) return send(401, { ok: false, reason: 'sign in first' });
      store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
      if (req.url!.startsWith('/withdrawals')) return send(200, { items: store.withdrawalsOf(who.userId) });
      if (req.method !== 'POST') return send(405, { ok: false, reason: 'POST only' });
      if (store.isBlocked(who.userId)) return send(403, { ok: false, reason: 'this account is on hold — contact support' });
      // The review (review.ts): nothing is debited, trading goes on.
      if (underReview(who.userId)) {
        console.log(`[review] withdrawal held for ${who.userId.slice(0, 8)}: ${Number(q.get('amount')) / 1e6} USDC`);
        return send(403, {
          ok: false,
          reason: 'your withdrawal is waiting for a quick review — your balance and your trading are untouched, and we will look at it within a day',
        });
      }
      const chain = withdrawChains().find((c) => c.id === q.get('chain'));
      if (!chain) return send(400, { ok: false, reason: 'withdrawals are not open on that network' });
      if (!who.wallet || who.wallet.chain !== chain.kind) {
        return send(400, { ok: false, reason: `sign in with a ${chain.kind === 'solana' ? 'Solana' : 'EVM'} wallet to withdraw on ${chain.label}` });
      }
      /*
       * The payout wallet checked before anything is debited, so a request it
       * cannot pay is turned away in words and the balance never flickers.
       * It counts what is already queued against the wallet. A chain that
       * does not answer lets the request through: the sender checks again.
       */
      const want = Math.trunc(Number(q.get('amount')));
      const cap = await payoutCapacity(chain);
      const owed = store.queuedWithdrawals(chain.id);
      if (!payable(cap, owed, want)) {
        void alert(`funds:${chain.id}`,
          `a ${(want / 1e6).toFixed(2)} USDC withdrawal on ${chain.label} was turned away — payout wallet holds `
          + `${((cap.micro ?? 0) / 1e6).toFixed(2)} USDC with ${(owed / 1e6).toFixed(2)} already queued`
          + `${cap.gasOk === false ? ', and too little gas' : ''}. Top it up.`);
        return send(503, {
          ok: false,
          // What the check is: the payout wallet cannot cover it right now, and it is topped up by hand. Said as that
          // since 19 Nov 2026 (the owner's call: the game is paid by fees now, and the old sentence blamed the LP pool).
          reason: 'withdrawals are paused for a short while as the payout wallet is topped up. Your balance is safe — please try again later',
        });
      }
      const r = store.requestWithdrawal({
        playerId: who.userId, chain: chain.id, address: who.wallet.address,
        amountMicro: Number(q.get('amount')), ...limits(),
      });
      if (r.ok) console.log(`[withdraw] #${r.id} queued: ${Number(q.get('amount')) / 1e6} on ${chain.id} for ${who.userId.slice(0, 8)}`);
      return send(r.ok ? 200 : 400, r.ok ? { ok: true, id: r.id, creditMicro: store.creditOf(who.userId) } : r);
    })();
    return;
  }

  /*
   * LIQ ARENA's COIN RUN — 2 Nov 2026, see `arena.ts`. All three need the
   * bearer token: `POST /arena/start?mode=&skin=&weapon=` takes the dollar and
   * deals the seed and side, `POST /arena/log?id=` takes a chunk of inputs as
   * `{ from, data }`, and `POST /arena/finish?id=` replays the match and mints.
   */
  /*
   * CANDLES — 3 Nov 2026, see `candles.ts`. `GET /candles/rules` is public: the
   * table, its return at a fair coin, and what has actually happened — turnover,
   * payouts, the feed's tie rate. The rest need the bearer token:
   * `POST /candles/start?calls=GRGG…&stake=20` takes the stake and the call,
   * `GET /candles/game?id=` is one game, `GET /candles/latest` the open or newest.
   */
  if (req.url?.startsWith('/candles/')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    const u = new URL(req.url, 'http://x');
    void (async () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS });
        res.end(JSON.stringify(body));
      };
      if (u.pathname === '/candles/rules') {
        if (!candleRulesCache || Date.now() - candleRulesCache.at > 10_000) {
          const st = store.candleStats();
          candleRulesCache = { at: Date.now(), body: JSON.stringify({
            candleMs: CANDLES.CANDLE_MS, count: CANDLES.COUNT, stakeMin: CANDLES.STAKE_RANGE[0], stakeMax: CANDLES.STAKE_RANGE[1],
            houseFee: CANDLES.HOUSE_FEE, version: CANDLES.PAYTABLE_VERSION, table: CANDLES.PAYTABLE, rtp: returnToPlayer(CANDLES.PAYTABLE),
            played: { games: st.games, stakeUsd: st.stakeMicro / 1e6, paidUsd: st.payoutMicro / 1e6, tens: st.tens },
            ties: { candles: st.seen, tied: st.tied },
          }) };
        }
        res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'public, max-age=10', ...CORS });
        res.end(candleRulesCache.body);
        return;
      }
      const who = token ? await verifyToken(token) : null;
      if (!who) return send(401, { ok: false, reason: 'sign in first' });
      store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
      if (u.pathname === '/candles/start') {
        if (req.method !== 'POST') return send(405, { ok: false, reason: 'POST only' });
        if (store.isBlocked(who.userId)) return send(403, { ok: false, reason: 'this account is on hold — contact support' });
        const r = candles.start(who.userId, u.searchParams.get('calls'), u.searchParams.get('stake'));
        return send(r.ok ? 200 : 400, r.ok ? { ...r, creditMicro: store.creditOf(who.userId), liqTotal: store.liqOf(who.userId) } : r);
      }
      if (u.pathname === '/candles/game') {
        const g = candles.game(who.userId, u.searchParams.get('id') ?? '');
        return send(g ? 200 : 404, g ? { ok: true, game: g, creditMicro: store.creditOf(who.userId), liqTotal: store.liqOf(who.userId) } : { ok: false, reason: 'no such game' });
      }
      if (u.pathname === '/candles/latest') {
        return send(200, { ok: true, game: candles.latest(who.userId), creditMicro: store.creditOf(who.userId) });
      }
      return send(404, { ok: false, reason: 'not found' });
    })();
    return;
  }

  /*
   * UP/DOWN — 4 Nov 2026, see `updown.ts`. `POST /updown/start?dir=1&window=30&stake=20` takes the stake and the trade,
   * `GET /updown/trades` the player's open trades and those settled in the last five minutes, with the balance.
   */
  if (req.url?.startsWith('/updown/')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    const u = new URL(req.url, 'http://x');
    void (async () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS });
        res.end(JSON.stringify(body));
      };
      const who = token ? await verifyToken(token) : null;
      if (!who) return send(401, { ok: false, reason: 'sign in first' });
      store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
      const purse = () => ({ creditMicro: store.creditOf(who.userId), liqTotal: store.liqOf(who.userId) });
      if (u.pathname === '/updown/start') {
        if (req.method !== 'POST') return send(405, { ok: false, reason: 'POST only' });
        if (store.isBlocked(who.userId)) return send(403, { ok: false, reason: 'this account is on hold — contact support' });
        const r = updown.start(who.userId, u.searchParams.get('dir'), u.searchParams.get('window'), u.searchParams.get('stake'));
        return send(r.ok ? 200 : 400, r.ok ? { ...r, ...purse() } : r);
      }
      if (u.pathname === '/updown/trades') return send(200, { ok: true, trades: updown.trades(who.userId), ...purse() });
      return send(404, { ok: false, reason: 'not found' });
    })();
    return;
  }

  /*
   * ARENA — 9 Nov 2026, see `match.ts`. No account needed while matches are free: the browser holds a secret `key`,
   * and a signed-in player is named by their wallet. `GET /match/state`, `POST /match/join|leave|open|close|chat`.
   */
  if (req.url?.startsWith('/match/')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    const u = new URL(req.url, 'http://x');
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS });
      res.end(JSON.stringify(body));
    };
    const keyRaw = u.searchParams.get('key');
    const key = isMatchKey(keyRaw) ? keyRaw : null;
    if (u.pathname === '/match/state') return send(200, match.view(key));
    if (u.pathname === '/match/fill') return send(200, match.fillView(key));
    if (req.method !== 'POST') return send(405, { ok: false, reason: 'POST only' });
    if (!key) return send(400, { ok: false, reason: 'no key' });
    if (u.pathname === '/match/open') { const r = match.open(key, u.searchParams.get('dir'), u.searchParams.get('frac'), u.searchParams.get('at') ?? undefined); return send(r.ok ? 200 : 400, r); }
    if (u.pathname === '/match/close') { const r = match.close(key, u.searchParams.get('at') ?? undefined); return send(r.ok ? 200 : 400, r); }
    if (u.pathname === '/match/leave') { match.leave(key); return send(200, { ok: true }); }
    if (u.pathname === '/match/fill/leave') { match.fillLeave(key); return send(200, { ok: true }); }
    // The room's chat in the break. The line is the request's body, so it is in no address and no access log.
    if (u.pathname === '/match/chat') {
      let body = '';
      let over = false;
      req.setEncoding('utf8');
      req.on('data', (c: string) => { if (body.length + c.length > 600) over = true; else body += c; });
      req.on('end', () => {
        const r = over ? { ok: false as const, reason: 'too long' } : match.say(key, body);
        send(r.ok ? 200 : 400, r);
      });
      req.on('error', () => send(400, { ok: false, reason: 'bad request' }));
      return;
    }
    /*
     * Paid entries (14 Nov 2026): a TOURNEY costs `ENTRY_USD`, a FILL & GO room its entry, taken from the balance
     * when the seat is taken and given back if it is let go unplayed. The FREE room needs no wallet at all.
     */
    const payer = async (): Promise<{ id: string; name: string } | { reason: string }> => {
      const who = token ? await verifyToken(token) : null;
      if (!who?.wallet?.address) return { reason: 'sign in with a wallet to take a paid seat' };
      store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet.address);
      if (store.isBlocked(who.userId)) return { reason: 'this account is on hold — contact support' };
      if (settings().tradingPaused) return { reason: 'paid games are paused' };
      return { id: who.userId, name: shortAddress(who.wallet.address) };
    };
    if (u.pathname === '/match/join') {
      void (async () => {
        if (match.registered(key)) return send(200, { ok: true });
        if (FILM) { const r = match.join(key, guestName(key), null); return send(r.ok ? 200 : 400, r); }
        const pay = await payer();
        if ('reason' in pay) return send(400, { ok: false, reason: pay.reason });
        const entry = store.matchEntryTake(pay.id, 'tourney', MATCH.ENTRY_USD * 1_000_000);
        if (entry === null) return send(400, { ok: false, reason: `not enough balance: the entry is $${MATCH.ENTRY_USD} — deposit to play` });
        const r = match.join(key, pay.name, entry);
        if (!r.ok) store.matchEntryRefund(entry);
        send(r.ok ? 200 : 400, r);
      })();
      return;
    }
    // FILL & GO: a seat in a room by its entry (`entry` 0, 1, 10 or 100).
    if (u.pathname === '/match/fill/join') {
      void (async () => {
        const entryUsd = Number(u.searchParams.get('entry'));
        if (!MATCH.FILL_ENTRIES.includes(entryUsd)) return send(400, { ok: false, reason: 'no such room' });
        if (match.fillSeatOf(key) === entryUsd) return send(200, { ok: true });
        if (entryUsd === 0) {
          // The FREE room: no wallet, no entry.
          const who = token ? await verifyToken(token) : null;
          const name = who?.wallet?.address ? shortAddress(who.wallet.address) : guestName(key);
          const r = match.fillJoin(key, name, 0, null);
          return send(r.ok ? 200 : 400, r);
        }
        const pay = await payer();
        if ('reason' in pay) return send(400, { ok: false, reason: pay.reason });
        const entry = store.matchEntryTake(pay.id, 'fillgo', entryUsd * 1_000_000);
        if (entry === null) return send(400, { ok: false, reason: `not enough balance: the entry is $${entryUsd} — deposit to play` });
        const r = match.fillJoin(key, pay.name, entryUsd, entry);
        if (!r.ok) store.matchEntryRefund(entry);
        send(r.ok ? 200 : 400, r);
      })();
      return;
    }
    return send(404, { ok: false, reason: 'not found' });
  }

  if (req.url?.startsWith('/arena/')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    const u = new URL(req.url, 'http://x');
    void (async () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS });
        res.end(JSON.stringify(body));
      };
      if (req.method !== 'POST') return send(405, { ok: false, reason: 'POST only' });
      const who = token ? await verifyToken(token) : null;
      if (!who) return send(401, { ok: false, reason: 'sign in first' });
      store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
      if (u.pathname === '/arena/start') {
        if (store.isBlocked(who.userId)) return send(403, { ok: false, reason: 'this account is on hold — contact support' });
        const r = arena.start(who.userId, u.searchParams.get('mode') ?? '', u.searchParams.get('skin') ?? '', u.searchParams.get('weapon') ?? '');
        return send(r.ok ? 200 : 400, r.ok ? { ...r, creditMicro: store.creditOf(who.userId) } : r);
      }
      const id = u.searchParams.get('id') ?? '';
      if (u.pathname === '/arena/log') {
        const body = await new Promise<{ from?: unknown; data?: unknown } | null>((ok) => {
          let raw = '';
          req.on('data', (c) => { raw += c; if (raw.length > 60_000) req.destroy(); });
          req.on('end', () => { try { ok(JSON.parse(raw || '{}')); } catch { ok(null); } });
        });
        if (!body || typeof body.data !== 'string' || !Number.isInteger(body.from)) return send(400, { ok: false, reason: 'bad chunk' });
        const r = arena.log(who.userId, id, body.from as number, body.data);
        return send(r.ok ? 200 : 400, r);
      }
      if (u.pathname === '/arena/finish') {
        const r = await arena.finish(who.userId, id);
        return send(r.ok ? 200 : 400, r.ok ? { ...r, creditMicro: store.creditOf(who.userId), liqTotal: store.liqOf(who.userId) } : r);
      }
      return send(404, { ok: false, reason: 'not found' });
    })();
    return;
  }

  if (req.url?.startsWith('/tournament')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    const wantTicket = req.method === 'POST' && req.url.startsWith('/tournament/ticket');
    void (async () => {
      const bar = {
        threshold: TOURNEY.coins, friends: TOURNEY.friends, prize: TOURNEY.prize,
        cap: TOURNEY.tickets, issued: store.ticketsIssued(),
      };
      const who = token ? await verifyToken(token) : null;
      if (!who) {
        res.writeHead(wantTicket ? 401 : 200, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify({ signedIn: false, ...bar }));
        return;
      }
      store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
      if (wantTicket) {
        const r = store.issueTicket(who.userId, coins[0]!, TOURNEY.coins, TOURNEY.friends);
        if (r.ok) console.log(`[tourney] ticket ${r.no} to ${who.userId.slice(0, 8)}`);
        res.writeHead(200, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify(r));
        return;
      }
      const st = store.tourneyStatus(who.userId, coins[0]!, TOURNEY.coins);
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ signedIn: true, ...bar, ...st }));
    })();
    return;
  }

  /*
   * Share to Earn — test, 19 Oct 2026: the plan, the top partners, and with a
   * bearer token the player's own link and what their friends' trades paid.
   */
  if (req.url?.startsWith('/earn')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    void (async () => {
      if (!earnBoardCache || earnBoardCache.at < Date.now() - 30_000) earnBoardCache = { at: Date.now(), rows: store.earnBoard(EARN.liqToJoin, EARN.top) };
      const who = token ? await verifyToken(token) : null;
      let me = null;
      if (who) {
        store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
        me = store.earnStatus(who.userId, EARN.liqToJoin);
      }
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ plan: EARN, board: earnBoardCache.rows, me }));
    })().catch((e) => {
      console.error('[earn]', e);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json', ...CORS });
      res.end('{}');
    });
    return;
  }

  if (req.url?.startsWith('/coins')) {
    const id = new URL(req.url, 'http://x').searchParams.get('player') ?? '';
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(id ? store.coinsFor(id, coins[0]!) : { coins: 0, sessions: 0 }));
    return;
  }
  /*
   * What a player owes and where to send it.
   *
   * Identity comes from the bearer token, verified with Supabase rather than
   * believed — the same rule the socket follows. Without one this answers with
   * the addresses and nothing else, which is what an unauthenticated payment
   * screen needs.
   */
  if (req.url?.startsWith('/entries')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    /*
     * Which room the player is about to enter, because a bench is free.
     *
     * The client used to ask this without saying where it was going, so the
     * answer was the same everywhere — and a test room would have shown a
     * payment screen for a run the relay then refused to charge for. The
     * server decides, as it does for everything else about money; the browser
     * only says which door it is standing at.
     */
    const want = parseCoin(new URL(req.url, 'http://x').searchParams.get('coin'));
    const bench = isBench(DEFAULT_SOURCE, want);
    void (async () => {
      let runs = 0;
      let creditMicro = 0;
      let playerId: string | null = null;
      /*
       * Two shapes of answer, and which one comes back is the whole flow.
       *
       * A player with a linked wallet is asked for a round dollar and told
       * which wallet to send it from. Anybody else is quoted an odd amount
       * once, which links them and gives them a free first run. `null` when
       * every amount is spoken for.
       *
       * **Neither depends on how many runs they have in hand.** It used to:
       * a quote was reserved only for somebody with nothing, on the reasoning
       * that a player who has already paid is not about to send anything and
       * holding a slot for them takes it from someone who is. That was right
       * while the odd amount was a price. It is wrong now that it is a link —
       * an unlinked player will want to link whatever they hold, and a linked
       * one buying a second run needs to be told the same round dollar as the
       * first. The profile screen is where both of those are asked from, and
       * it is not reached by being turned away.
       */
      let linked: string | null = null;
      if (token) {
        const who = await verifyToken(token);
        if (who) {
          playerId = who.userId;
          store.upsertPlayer(who.userId, who.provider, who.userId, who.wallet?.address ?? null);
          /*
           * The same binding `hello` does, because this endpoint is reached
           * first: the runs page asks it before any socket has opened, and a
           * player whose wallet was not yet recorded would be told to link one
           * they had already signed in with.
           */
          if (who.wallet) bind(who.userId, who.wallet.chain, who.wallet.address);
          /*
           * The invite this browser arrived with, attributed at sign-in rather
           * than only at the first COIN RUN `hello` — 14 Oct 2026. A friend
           * who signed in and had not yet opened COIN RUN did not show on the
           * inviter's panel at all. Same rule as `hello`: only a player with
           * no trade and no finished run, set once.
           */
          const inv = new URL(req.url!, 'http://x').searchParams.get('invite');
          if (inv && store.attributeInvite(who.userId, inv)) {
            console.log(`[tourney] ${who.userId.slice(0, 8)} was invited`);
          }
          creditMicro = store.creditOf(who.userId);
          runs = runsFor(creditMicro);
          linked = store.walletOf(who.userId, 'evm') ?? store.walletOf(who.userId, 'solana');
        }
      }
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({
        /*
         * One price and no quote. The odd amount existed to identify a payment
         * from somebody we could not otherwise name; a signed-in wallet names
         * itself, so every run is a plain round dollar from it.
         */
        paidEntry: paidEntry() && !bench, runs, creditMicro, playerId,
        rules: rulesOf(),
        liq: playerId ? store.liqOf(playerId) : 0,
        /*
         * What withdrawing would allow, so the browser can draw the window
         * honestly: the networks it is open on, and the limits.
         */
        withdraw: withdrawChains().length ? {
          chains: withdrawChains().map((c) => c.id),
          minMicro: limits().minMicro, maxMicro: limits().maxMicro,
          leftMicro: playerId ? store.withdrawLeft(playerId, limits().dailyMicro) : limits().dailyMicro,
        } : null,
        askMicro: linked ? ENTRY_MICRO : null, askLeftMs: 0,
        linked, ...payInfo(),
      }));
    })();
    return;
  }

  /*
   * What a wallet holds, so the payment screen can say so.
   *
   * Here rather than in the browser because the Solana endpoint carries an API
   * key, and a key in the bundle is a key given away. Public in the same sense
   * the leaderboard is — a token balance is on a chain and anybody may read
   * it — so no token is required, and the address is the caller's to name.
   *
   * `null` when we could not tell, never zero. Telling somebody they hold
   * nothing when we simply failed to look is the one answer worse than none.
   */
  if (req.url?.startsWith('/balance')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const spec = chainById(q.get('chain') ?? '');
    const address = (q.get('address') ?? '').trim();
    void (async () => {
      let micro: number | null = null;
      if (spec && address && address.length <= 64) {
        // Remembered for 10 s per wallet and network, so a page asking on
        // every render costs us one RPC call, not one per ask.
        const key = `${spec.id}:${address}`;
        const hit = balanceCache.get(key);
        if (hit && hit.at > Date.now() - 10_000) micro = hit.micro;
        else {
          const url = process.env[spec.rpcEnv] ?? spec.defaultRpc;
          micro = await tokenBalance(url, spec, normaliseAddress(spec.kind, address));
          if (balanceCache.size > 20_000) balanceCache.clear();
          if (micro !== null) balanceCache.set(key, { micro, at: Date.now() });
        }
      }
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ micro }));
    })();
    return;
  }

  /*
   * The transfer a Solana wallet is asked to sign, built here and unsigned.
   *
   * Solana Pay was the first attempt and reached only phones: `solana:` is a
   * deep-link scheme, and a desktop extension that has not registered it does
   * nothing at all when the link is pressed. Reported from Solflare exactly
   * that way. So the transaction is composed instead, the way the EVM one is,
   * and the wallet either signs it or refuses.
   *
   * No key is involved and none could be: what goes back has no signatures on
   * it, the fee payer is the player, and every account that can lose anything
   * is theirs.
   */
  if (req.url?.startsWith('/solana-tx')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const spec = chainById('solana');
    const payer = (q.get('payer') ?? '').trim();
    // Only while Solana is offered, and to the operator's deposit address.
    const to = spec && settings().payChains.includes('solana') ? depositAddressOf('solana') : '';
    /*
     * Any deposit from 12 Oct 2026, not just one entry: the amount the player
     * chose, in micro-USDC, bounded to a sane range. Absent is one entry, so a
     * browser from before this asks for what it always asked for.
     */
    const asked = Math.trunc(Number(q.get('amount') ?? ENTRY_MICRO));
    const amountMicro = Number.isFinite(asked) && asked >= 100_000 && asked <= 10_000_000_000 ? asked : ENTRY_MICRO;
    void (async () => {
      let tx: string | null = null;
      if (spec && payer && to && payer.length <= 64) {
        tx = await buildUsdcTransfer({
          rpc: process.env[spec.rpcEnv] ?? spec.defaultRpc,
          mint: spec.token,
          payer,
          recipient: to,
          amountMicro,
        });
      }
      res.writeHead(200, { 'content-type': 'application/json', ...CORS });
      res.end(JSON.stringify({ tx }));
    })();
    return;
  }

  /*
   * Claiming a payment that arrived from an address we did not know.
   *
   * The player pastes the transaction reference once; from then on the address
   * is remembered and their payments credit themselves. The reference is the
   * proof — we have already seen the transfer on the chain and recorded it, so
   * this call only decides *who* it belongs to, and only if nobody has it yet.
   */
  if (req.url?.startsWith('/claim')) {
    const token = (req.headers.authorization ?? '').replace(/^Bearer /i, '');
    // Hex hashes are matched in lower case; a Solana signature is base58 and
    // case-sensitive, so it is tried as given first.
    const rawRef = (new URL(req.url, 'http://x').searchParams.get('ref') ?? '').trim();
    void (async () => {
      const send = (code: number, body: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json', ...CORS });
        res.end(JSON.stringify(body));
      };
      const who = token ? await verifyToken(token) : null;
      if (!who) return send(401, { ok: false, reason: 'sign in first' });
      if (!rawRef) return send(400, { ok: false, reason: 'no transaction reference' });

      const pay = store.payment(rawRef) ?? store.payment(rawRef.toLowerCase());
      const ref = pay?.ref ?? rawRef;
      // Not an error the player can do anything about except wait: the watcher
      // may simply not have reached that block yet.
      if (!pay) return send(404, { ok: false, reason: 'not seen yet — give it a minute and try again' });
      if (pay.credited) {
        return send(409, {
          ok: false,
          reason: pay.playerId === who.userId ? 'already credited to you' : 'already claimed',
        });
      }
      /*
       * Only the wallet that sent it — 13 Oct 2026, from the security audit.
       * Transaction hashes are public, so "name the hash and it is yours" let
       * anybody watching our deposit address take an unclaimed payment first.
       * A payment from a wallet the player did not sign in with waits for the
       * operator, who can credit it by hand from the admin page.
       */
      const spec = chainById(pay.chain);
      const mine = !!who.wallet && !!spec
        && normaliseAddress(spec.kind, who.wallet.address) === normaliseAddress(spec.kind, pay.from);
      if (!mine) {
        return send(403, { ok: false, reason: 'only the wallet that sent it can claim it — contact support' });
      }
      if (!store.creditPayment(ref, who.userId)) {
        return send(409, { ok: false, reason: 'already claimed' });
      }
      /*
       * No sender is remembered here any more. Binding the address a payment
       * came from is what handed one player an exchange's hot wallet and the
       * next player's dollar with it; amounts identify payments now, and this
       * path is only the fallback for a plain 1.00 or an expired quote.
       */
      const creditMicro = store.creditOf(who.userId);
      console.log(`[pay] claimed ${pay.chain} ${(pay.amount / 1e6).toFixed(6)} USDC by ${who.userId}`);
      send(200, { ok: true, runs: runsFor(creditMicro), creditMicro });
    })();
    return;
  }

  /*
   * The admin view. Two routes, both behind one token, and both 404 when no
   * token is configured — an endpoint that answers 401 tells an anonymous
   * caller that there is something here to guess at.
   *
   * No CORS header, deliberately. The two public GETs send `*` because they
   * carry nothing private; this one returns wallets in full and must not be
   * readable from a page the operator did not open themselves.
   */
  /*
   * The admin's working routes — 12 Oct 2026. All behind the same token and
   * the same 404, POST bodies as JSON:
   *   GET  /admin/settings          the operator's settings
   *   POST /admin/settings          replace them (validated, all or nothing)
   *   POST /admin/action            { kind: 'credit', player, deltaMicro, note }
   *                                 { kind: 'block', player, blocked }
   *                                 { kind: 'review-clear', player }
   *                                 { kind: 'withdrawal', id, outcome: 'confirmed'|'refund', note }
   *   GET  /admin/wallets           live balances of the deposit and hot wallets
   * Every action is logged with what it did.
   */
  if (req.url?.startsWith('/admin/') && !req.url.startsWith('/admin/data')) {
    if (!process.env.ADMIN_TOKEN || !adminOk(req.headers.authorization)) { res.writeHead(404).end('not found'); return; }
    const reply = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const readBody = (limit = 100_000) => new Promise<unknown>((ok) => {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > limit) req.destroy(); });
      req.on('end', () => { try { ok(JSON.parse(raw || '{}')); } catch { ok(null); } });
    });
    void (async () => {
      if (req.url === '/admin/settings' && req.method === 'GET') {
        return reply(200, {
          settings: settings(),
          chains: CHAINS.map((c) => ({ id: c.id, label: c.label, kind: c.kind, symbol: c.symbol, envAddress: process.env[c.addressEnv] ?? '' })),
          // The payout wallets' public addresses — never the keys, which live in .env.
          hot: { solana: hotAddress('solana'), evm: hotAddress('evm') },
          alertsConfigured: alertsConfigured(),
        });
      }
      /*
       * The blog's editor — 19 Oct 2026. Every save clears the rendered
       * pages, so the sitemap, the feed and llms.txt follow at once.
       */
      if (req.url === '/admin/blog' && req.method === 'GET') return reply(200, { posts: blog.all() });
      if (req.url === '/admin/blog/save' && req.method === 'POST') {
        const checked = checkPost(await readBody(600_000));
        if (!checked.ok) return reply(400, checked);
        const r = blog.save(checked.post);
        if (r.ok) {
          site.clear();
          console.log(`[admin] blog post ${r.post.id} saved: /blog/${r.post.slug} ${r.post.published ? 'published' : 'draft'}`);
        }
        return reply(r.ok ? 200 : 400, r);
      }
      if (req.url === '/admin/blog/delete' && req.method === 'POST') {
        const b = await readBody() as { id?: unknown } | null;
        const id = Number(b?.id);
        if (!Number.isInteger(id) || !blog.remove(id)) return reply(400, { ok: false, reason: 'no such post' });
        site.clear();
        console.log(`[admin] blog post ${id} deleted`);
        return reply(200, { ok: true });
      }
      if (req.url === '/admin/blog/render' && req.method === 'POST') {
        const b = await readBody(600_000) as Record<string, unknown> | null;
        const str = (k: string) => (typeof b?.[k] === 'string' ? b[k] as string : '');
        const r = renderPostBody({ title: str('title'), description: str('description'), body: str('body'), cover: str('cover'), publishedAt: null, updatedAt: Date.now() });
        return reply(200, { css: BLOG_CSS, html: r.html, words: r.words });
      }
      if (req.url === '/admin/settings' && req.method === 'POST') {
        const body = await readBody() as Settings | null;
        if (!body) return reply(400, { ok: false, reason: 'not JSON' });
        const r = saveSettings(body);
        if (r.ok) console.log(`[admin] settings saved: ${JSON.stringify(settings())}`);
        return reply(r.ok ? 200 : 400, r.ok ? { ok: true, settings: settings() } : r);
      }
      if (req.url === '/admin/action' && req.method === 'POST') {
        const b = await readBody() as Record<string, unknown> | null;
        if (!b) return reply(400, { ok: false, reason: 'not JSON' });
        if (b.kind === 'credit') {
          const note = String(b.note ?? '').trim();
          const delta = Math.trunc(Number(b.deltaMicro));
          if (!note) return reply(400, { ok: false, reason: 'a note is required' });
          if (!Number.isFinite(delta) || delta === 0) return reply(400, { ok: false, reason: 'an amount is required' });
          const r = store.adjustCredit(String(b.player), delta, note);
          console.log(`[admin] credit ${delta / 1e6} to ${String(b.player).slice(0, 8)}: ${note} -> ${r.ok ? 'ok' : 'refused'}`);
          return reply(r.ok ? 200 : 400, r.ok ? r : { ok: false, reason: 'unknown player, or that would take the balance below zero' });
        }
        if (b.kind === 'block') {
          const ok = store.setBlocked(String(b.player), !!b.blocked);
          console.log(`[admin] ${b.blocked ? 'blocked' : 'unblocked'} ${String(b.player).slice(0, 8)}`);
          return reply(ok ? 200 : 400, { ok });
        }
        if (b.kind === 'review-clear') {
          const ok = store.clearReview(String(b.player));
          console.log(`[admin] review cleared for ${String(b.player).slice(0, 8)} -> ${ok ? 'ok' : 'refused'}`);
          return reply(ok ? 200 : 400, { ok });
        }
        if (b.kind === 'withdrawal') {
          const outcome = b.outcome === 'confirmed' ? 'confirmed' : b.outcome === 'refund' ? 'refund' : null;
          const note = String(b.note ?? '').trim();
          if (!outcome || !note) return reply(400, { ok: false, reason: 'an outcome and a note are required' });
          const ok = store.resolveWithdrawal(Number(b.id), outcome, note);
          console.log(`[admin] withdrawal #${b.id} resolved ${outcome}: ${note} -> ${ok ? 'ok' : 'refused'}`);
          return reply(ok ? 200 : 400, ok ? { ok } : { ok: false, reason: 'not found, or already final' });
        }
        if (b.kind === 'pause') {
          const paused = b.paused === true;
          setTradingPaused(paused);
          console.log(`[admin] new positions ${paused ? 'PAUSED' : 'resumed'}`);
          // Every COIN RUN socket hears it now, not at its next session.
          const frame = encode({ type: 'paused', paused });
          for (const room of rooms.values()) {
            for (const s of room.clients) if (ledgers.has(s)) { try { s.send(frame); } catch { /* gone */ } }
          }
          return reply(200, { ok: true, paused });
        }
        if (b.kind === 'test-alert') {
          const ok = await alert('test', 'test alert from the admin page — alerts reach you.', true);
          return reply(ok ? 200 : 400, ok ? { ok } : { ok: false, reason: alertsConfigured() ? 'Telegram refused the message — check the bot token and chat id' : 'not configured — add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to .env' });
        }
        return reply(400, { ok: false, reason: 'unknown action' });
      }
      if (req.url === '/admin/wallets' && req.method === 'GET') {
        const rows = await Promise.all(CHAINS.map(async (c) => {
          const url = process.env[c.rpcEnv] ?? c.defaultRpc;
          const dep = depositAddressOf(c.id);
          const hot = hotAddress(c.kind);
          const [depTok, hotTok, hotNative] = await Promise.all([
            dep ? tokenBalance(url, c, dep) : null,
            hot ? tokenBalance(url, c, hot) : null,
            hot ? nativeBalance(url, c, hot) : null,
          ]);
          return {
            id: c.id, label: c.label, symbol: c.symbol, offered: settings().payChains.includes(c.id),
            deposit: dep || null, depositMicro: depTok,
            hot, hotMicro: hotTok, hotNative, nativeUnit: c.kind === 'solana' ? 'SOL' : 'ETH',
            nativeDecimals: c.kind === 'solana' ? 9 : 18,
          };
        }));
        return reply(200, { wallets: rows, withdrawOpen: withdrawChains().map((c) => c.id) });
      }
      return reply(404, { ok: false, reason: 'not found' });
    })();
    return;
  }

  if (req.url === '/admin' || req.url?.startsWith('/admin/data')) {
    if (!process.env.ADMIN_TOKEN) { res.writeHead(404).end('not found'); return; }
    if (req.url === '/admin') {
      // The page itself carries no data and asks for the token on arrival.
      /*
       * The admin page can move money, so it may not be framed and may talk to
       * nobody but this origin — 13 Oct 2026, from the audit. Its script and
       * handlers are inline, so script-src still allows inline; everything
       * else is shut.
       */
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex', 'cache-control': 'no-store',
        'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data: https:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      });
      res.end(ADMIN_HTML);
      return;
    }
    if (!adminOk(req.headers.authorization)) { res.writeHead(404).end('not found'); return; }
    const rooms = rooms_();
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({
      now: Date.now(),
      days: 14,
      load: {
        uptimeS: Math.round(process.uptime()),
        rooms,
        clients: rooms.reduce((a, r) => a + r.clients, 0),
        dropped: rooms.reduce((a, r) => a + r.dropped, 0),
        egressBps: rooms.reduce((a, r) => a + r.clients, 0) * PER_CLIENT_BPS,
        rssBytes: process.memoryUsage.rss(),
        ceilings: ceilings(),
      },
      ...store.analytics(14, 200, coins[0]!),
      money: store.moneyOverview(),
      arena: { ...store.tournamentAnalytics(14), live: match.adminLive() },
      paused: settings().tradingPaused,
      trades: store.recentTrades(150),
      candleGames: [...store.recentCandleGames(150, 'updown'), ...store.recentCandleGames(150, 'candles')],
      usage: { all: store.usage(0), d7: store.usage(Date.now() - 7 * 86_400_000), d1: store.usage(Date.now() - 86_400_000) },
      deposits: store.recentPayments(100),
      withdrawals: store.recentWithdrawals(100),
      adjustments: store.recentAdjustments(50),
    }));
    return;
  }

  if (req.url === '/health') {
    const body = {
      ok: [...rooms.values()].every((r) => r.up),
      rooms: [...rooms.values()].map((r) => ({
        coin: roomKey(r.src, r.coin),
        upstream: r.up,
        clients: r.clients.size,
        ticks: r.ticks,
        tape: r.history.size,
        held: r.pending.length,
        droppedSends: r.dropped,
      })),
      delayMs: DELAY_MS,
      uptimeS: Math.round(process.uptime()),
    };
    res.writeHead(200, { 'content-type': 'application/json', ...CORS });
    res.end(JSON.stringify(body, null, 1));
    return;
  }
  res.writeHead(404).end();
}

/*
 * 4 KB a frame: the largest thing a client sends is a hello with a token.
 * The library's default is 100 MiB, which a few frames turn into an out-of-
 * memory on a 2 GB box.
 */
const wss = new WebSocketServer({ server: http, path: '/feed', maxPayload: 4096 });
const alive = new WeakSet<Sock>();
/** When each socket last answered a ping, for the COIN RUN watch below. */
const lastPong = new WeakMap<Sock, number>();

/**
 * One session per socket, for now.
 *
 * Kept on the connection rather than in a table because a dropped socket is
 * exactly the case that has to be handled anyway: the client keeps playing
 * locally while its decisions cannot be committed, and queueing them to send
 * later is the backdating this whole design exists to prevent. Voiding is the
 * right answer and it is the rule the game already has for a feed outage —
 * not implemented here yet, which is why this stays simple.
 */
const sessions = new WeakMap<Sock, Session>();
/**
 * COIN RUN as real money: one live ledger per signed-in socket, and the set of
 * them per room so released quotes reach them. See `ledger.ts`.
 *
 * On whenever COIN RUN plays the `MONEY` config — the ten-round ladder, when
 * it comes back, goes through the referee and the entry fee below instead.
 */
const LIVE_LEDGER = configFor('tournament') === MONEY;
const ledgers = new WeakMap<Sock, Ledger>();
/** Sockets that have said hello: once each. */
const helloed = new WeakSet<Sock>();
/**
 * Sockets whose browser fills a COIN RUN open after the rules' delay — it says
 * so in its hello (`fill: 1`). A bundle from before 19 Oct 2026 fills on the
 * press, so its screen would show an entry the ledger never took; its opens
 * are refused with a line telling the player to reload.
 */
const fillsDelayed = new WeakSet<Sock>();
const roomLedgers = new Map<Room, Set<Ledger>>();
setInterval(() => {
  for (const [room, set] of roomLedgers) {
    const newest = room.history.newest;
    if (!newest) continue;
    for (const l of set) {
      // One ledger's fault must not stop every other ledger, or the relay.
      try { l.step(newest.t); } catch (e) { console.error('[ledger] step', e); }
    }
  }
}, 100).unref();
/*
 * A trade still open when the relay last stopped was never watched to its
 * end, so its outcome is unknown and the stake goes back. Said at boot.
 */
{
  const n = store.refundOpenTrades();
  if (n) console.log(`[ledger] refunded ${n} trade(s) left open by the last run`);
  const w = store.strandedWithdrawals();
  if (w) console.log(`[withdraw] ${w} withdrawal(s) were mid-send when the relay stopped — marked unknown, check them by hand`);
}

/*
 * The payout wallet watched for running low, every five minutes, against the
 * operator's thresholds — an alert before players are turned away rather than
 * after.
 */
setInterval(() => {
  if (!(KEYED.solana || KEYED.evm)) return;
  const al = settings().alerts;
  for (const c of withdrawChains()) {
    void payoutCapacity(c).then((cap) => {
      if (cap.micro !== null && cap.micro < al.lowUsdcMicro) {
        void alert(`low-usdc:${c.id}`, `payout wallet on ${c.label} is low: ${(cap.micro / 1e6).toFixed(2)} ${c.symbol} left (alert below ${(al.lowUsdcMicro / 1e6).toFixed(2)}).`);
      }
      const gasFloor = c.kind === 'solana' ? Math.max(al.lowSolLamports, MIN_GAS.solana) : MIN_GAS.evm;
      if (cap.gas !== null && cap.gas < gasFloor) {
        void alert(`low-gas:${c.id}`, c.kind === 'solana'
          ? `payout wallet on ${c.label} is low on SOL for fees: ${(cap.gas / 1e9).toFixed(4)} SOL left.`
          : `payout wallet on ${c.label} is low on gas.`);
      }
    });
  }
}, 5 * 60_000).unref();

/*
 * The sender: one withdrawal at a time, oldest first. One at a time is the
 * point — a hot wallet's nonce (EVM) and balance are shared state, and two
 * sends racing for them is how one fails after the other succeeded.
 */
let sending = false;
let shuttingDown = false;
setInterval(() => {
  if (sending || shuttingDown || !(KEYED.solana || KEYED.evm)) return;
  const w = store.claimWithdrawal();
  if (!w) return;
  sending = true;
  // Any keyed chain, even if the operator has since closed it: a withdrawal
  // already queued and debited is owed, and is sent rather than stranded.
  const chain = CHAINS.find((c) => c.id === w.chain && (c.kind === 'solana' ? KEYED.solana : KEYED.evm));
  void (async () => {
    try {
      if (!chain) throw new NotSent('network no longer open');
      const r = await sendWithdrawal(chain, w.address, w.amountMicro, (ref) => store.markWithdrawalSent(w.id, ref));
      forgetCapacity(chain.id);
      if (r.confirmed) {
        store.finishWithdrawal(w.id, 'confirmed');
        console.log(`[withdraw] #${w.id} confirmed ${r.ref}`);
      } else if (r.failedOnChain) {
        store.failWithdrawal(w.id, 'failed on chain');
        console.log(`[withdraw] #${w.id} failed on chain ${r.ref} — refunded`);
      } else {
        store.finishWithdrawal(w.id, 'unknown', 'sent, not confirmed in time');
        console.log(`[withdraw] #${w.id} sent ${r.ref} but not confirmed — check by hand`);
      }
    } catch (e) {
      if (e instanceof NotSent) {
        store.failWithdrawal(w.id, e.message);
        console.log(`[withdraw] #${w.id} not sent (${e.message}) — refunded`);
        if (/payout wallet/.test(e.message)) void alert(`funds-send:${w.chain}`, `withdrawal #${w.id} could not be sent: ${e.message}. Refunded to the player. Top the payout wallet up.`);
      } else {
        store.finishWithdrawal(w.id, 'unknown', e instanceof Error ? e.message : String(e));
        console.log(`[withdraw] #${w.id} ended unclearly — check by hand`);
      }
    } finally {
      sending = false;
    }
  })();
}, 3_000).unref();

/*
 * The withdrawal review — 17 Oct 2026, see review.ts. Asked at every
 * withdrawal request and by a sweep every five minutes over whoever traded
 * lately, so the operator hears of a record before the player asks for the
 * money. Flagging is once; the alert is once an hour per player.
 */
function underReview(playerId: string): string | null {
  const open = store.reviewOf(playerId);
  if (open) return open;
  const why = assess(store.tradingProfile(playerId));
  if (!why) return null;
  if (store.flagReview(playerId, why)) {
    console.log(`[review] ${playerId.slice(0, 8)} flagged: ${why}`);
    void alert(`review:${playerId}`, `player ${playerId.slice(0, 8)} is held for review before withdrawing: ${why}. Clear or hold them on the admin page.`);
  }
  return why;
}
setInterval(() => {
  try {
    for (const id of store.recentTraders(Date.now() - 15 * 60_000)) underReview(id);
  } catch (e) { console.error('[review] sweep', e); }
}, 5 * 60_000).unref();
// Once at boot over everybody who ever traded, so a record from before the
// review existed is on the admin page now rather than at its next withdrawal.
setTimeout(() => {
  try { for (const id of store.recentTraders(0)) underReview(id); } catch (e) { console.error('[review] boot sweep', e); }
}, 10_000).unref();

function attachLedger(room: Room, sock: Sock, playerId: string, from: number, startAt: number | null): void {
  if (ledgers.has(sock)) return;
  // The fast watch starts now: count from here, not from a pong that the
  // thirty-second loop may have last asked for long before sign-in finished.
  lastPong.set(sock, Date.now());
  /*
   * COIN RUN plays by the operator's rules as they stand when the socket
   * attaches — the same rules the browser is sent in the next line, so the two
   * engines agree for the life of the session. A change in the admin page
   * applies to sessions that start after it.
   */
  const r = rulesOf();
  const cfg = {
    ...MONEY, STAKE: r.stakeMin, STAKE_CHOICES: r.stakes, STAKE_RANGE: [r.stakeMin, r.stakeMax] as const,
    LEVERAGE_CHOICES: r.leverages,
    LEVERAGE_BY_ROUND: [r.defaultLeverage], PAYOUT_CAP: r.payoutCap,
  };
  // The entry fill delay rides with the rules: the browser's engine fills
  // opens on the same tick only if it waits exactly as long as the ledger.
  try { sock.send(encode({ type: 'rules', ...r, entryFillMs: cfg.ENTRY_FILL_DELAY_MS ?? cfg.FILL_DELAY_MS })); } catch { /* gone */ }
  try { sock.send(encode({ type: 'paused', paused: settings().tradingPaused })); } catch { /* gone */ }
  const l = createLedger({
    playerId, coin: room.coin, cfg, from, store,
    notify: (u) => {
      // A refusal is logged with its reason: it is the one outcome the player
      // may not understand, and the log is where it gets explained.
      if (u.event?.kind === 'refused') console.log(`[ledger] ${playerId.slice(0, 8)} open refused: ${u.event.reason}`);
      try { sock.send(encode({ type: 'ledger', ...u })); } catch { /* socket gone */ }
    },
  });
  if (startAt !== null) l.start(startAt);
  // The quotes released between the session opening and Supabase answering
  // were play already; hand them over so the ledger sees what the browser saw.
  for (const q of room.history.since(from)) l.tick(q.t, microPrice(q));
  ledgers.set(sock, l);
  let set = roomLedgers.get(room);
  if (!set) roomLedgers.set(room, set = new Set());
  set.add(l);
  l.hello();
}

function detachLedger(room: Room, sock: Sock): void {
  const l = ledgers.get(sock);
  if (!l) return;
  try { l.close(); } catch (e) { console.error('[ledger] close', e); }
  ledgers.delete(sock);
  roomLedgers.get(room)?.delete(l);
}
/** Verified player behind a socket, when there is one. */
const players = new WeakMap<Sock, string>();
/**
 * Sessions that took an entry, and are owed it back if we break them.
 *
 * A run interrupted by a dropped socket or by a bug of ours is not a run, and
 * the player should not have paid for it. The refund is a credit — nothing
 * here can send USDC anywhere, and nothing ever should.
 */
const paidBy = new WeakMap<Sock, string>();
/** Sockets that said they are playing a tournament, so the fee applies. */
const wantsEntry = new WeakMap<Sock, true>();
/**
 * Sessions this relay is itself to blame for spoiling.
 *
 * Set when our own upstream drops while somebody is playing. It is the only
 * evidence we have that a broken run was our doing rather than a player
 * closing the tab, and it is what a refund now turns on.
 */
const ourFault = new WeakMap<Sock, true>();

/**
 * How long a paid run stays resumable, and how many sockets may attach.
 *
 * A tournament is under thirteen minutes, so twenty leaves room for a bad
 * connection without leaving the run lying around. The count is the real
 * bound: reconnecting two or three times is a flaky phone, and a player
 * re-rolling a run that went badly runs out of attempts rather than getting an
 * unlimited supply for one dollar.
 */
const RUN_WINDOW_MS = 20 * 60_000;
const RUN_MAX_SESSIONS = 3;

/**
 * Which chains are configured to take money.
 *
 * Empty means paid entry is off and the tournament runs free, which is a
 * normal state and the one development runs in — the same shape as sign-in
 * being unconfigured.
 */
/*
 * The networks offered for money: the operator's choice (Solana only by
 * default since 12 Oct 2026) among those with a deposit address. Asked every
 * time rather than fixed at boot, so the admin page takes effect at once.
 */
const payChains = () => CHAINS.filter((c) => settings().payChains.includes(c.id) && !!depositAddressOf(c.id));
const paidEntry = () => payChains().length > 0;

/** The addresses to show a player, and what a run costs. */
/**
 * Bind, and say so when the binding found money waiting. Both places that
 * bind go through here so the log line cannot be written twice differently.
 */
const bind = (playerId: string, kind: 'evm' | 'solana', address: string) => {
  const swept = store.bindWallet(playerId, kind, address);
  if (swept) console.log(`[pay] ${swept} waiting payment(s) from ${address} -> ${playerId}`);
};

const payInfo = () => ({
  priceMicro: ENTRY_MICRO,
  /*
   * Told to the browser so it can send the signature and the transfer back to
   * back: money arriving a moment before the session is swept to it on bind.
   * A browser talking to a relay that does not say this must keep the two in
   * order, or a dollar lands from a wallet nobody has claimed.
   */
  claimsOnBind: true,
  chains: payChains().map((c) => ({
    id: c.id,
    label: c.label,
    kind: c.kind,
    address: depositAddressOf(c.id),
    /*
     * The token and the network, so the browser can build the payment itself
     * rather than ask the player to. Both are public — a USDC contract is on
     * every explorer — and sending them means the page and the watcher agree
     * on the token by construction rather than by two lists staying in step.
     */
    token: c.token,
    symbol: c.symbol,
    evmChainId: c.evmChainId,
  })),
});

/**
 * Close a session and score it from the relay's own tape.
 *
 * Logged, not stored — there is nowhere to store it yet. The point of doing it
 * here at all is that the number a leaderboard would use is produced by the
 * server from its own record, and never accepted from the browser.
 */
function closeSession(room: Room, sock: Sock, why: 'bye' | 'socket closed'): void {
  const session = sessions.get(sock);
  if (!session || session.closedAt !== null) return;
  session.closedAt = Date.now();
  /*
   * A money session has nothing to score: every trade was settled as it
   * happened, and the trades table is its record. Leaving closes any open
   * position at the market.
   */
  if (ledgers.has(sock)) {
    detachLedger(room, sock);
    console.log(`session ${session.id.slice(0, 8)} ${why} [ledger]`);
    return;
  }
  /*
   * Only a goodbye means the session was whole.
   *
   * A dropped socket also ends it, but the balance carries across all ten
   * rounds, so scoring the part that happened is not a smaller score — it is
   * not a score. The decisions after the drop were never committed and the
   * client, meanwhile, voids its round and reconnects into a *new* session.
   * One browser run can therefore produce several server sessions and only a
   * `bye` one is a result.
   */
  /*
   * While COIN RUN is settled live there is nothing to score here, and a
   * session nobody signed into is not worth a row — 13 Oct 2026, from the
   * audit: an anonymous socket looping hello / bye replayed the whole tape
   * and wrote a session each time, as fast as it could send.
   */
  if (LIVE_LEDGER && !players.get(sock)) return;
  const complete = why === 'bye';
  /*
   * A run we broke costs nothing.
   *
   * Only a `bye` is a result; anything else is a session that ended without
   * finishing, and the player should not have paid for it. Given back as
   * credit, never as money — the server has no key and could not send USDC
   * anywhere if it wanted to.
   */
  /*
   * A refund is for a run **we** broke, and nothing else.
   *
   * It used to go to every session that did not end with a goodbye, which
   * made leaving free: a player could abandon any run that was going badly,
   * take the entry back and try again, since only a finished run is scored and
   * only a bad one is worth abandoning. An unlimited re-roll for a dollar.
   *
   * We cannot tell a crash from a closed tab, so we do not try. What we can
   * tell is when our own upstream died underneath somebody, and that is the
   * only thing that now pays out. A player who walks away keeps their run
   * open for the window — which lets them come back to it, at most a few
   * times — and then it expires, spent.
   */
  const payer = paidBy.get(sock);
  if (payer) {
    if (complete) {
      store.closeRun(payer);
    } else if (ourFault.get(sock)) {
      store.refundEntry(payer, ENTRY_MICRO);
      store.closeRun(payer);
      console.log(`[pay] refunded an entry to ${payer}: our feed dropped under them`);
    }
  }
  paidBy.delete(sock);
  ourFault.delete(sock);
  /*
   * Strictly after the origin: `session.from` is the last tick the client got
   * as history, and its engine never played that one either.
   */
  const ticks = room.history.all()
    .filter((q) => q.t > session.from)
    .map((q) => ({ t: q.t, px: microPrice(q) }));
  const result = scoreSession(ticks, decisionsOf(session), CONFIG, session.startAt);
  /*
   * Stored either way, ranked only when complete.
   *
   * An interrupted session is not a score, but it is evidence: it is how a
   * dropped connection is told apart from a quiet exit, and how a dispute
   * about a missing result is answered at all.
   *
   * `playerId` is null until there is auth. The foreign key means a session
   * can only name a player who exists, so signing in has to create the row
   * before the session closes.
   */
  /*
   * A run on a test feed is never stored, however it ended.
   *
   * `k` is fitted on Hyperliquid's microprice with the realised estimator, so
   * on any other source the barrier is simply the wrong number — the referee
   * would be replaying decisions against a game nobody played. Storing that
   * beside real results would poison the leaderboard and the coin total with
   * figures that mean nothing, and there is no way to tell them apart later.
   *
   * The player is told at `hello` rather than here, so they know before they
   * spend thirteen minutes rather than after.
   */
  if (isBench(room.src, room.coin)) {
    console.log(`session ${session.id.slice(0, 8)} ${why} [${roomKey(room.src, room.coin)} test feed, not stored]`);
    return;
  }
  store.saveSession(session, result, {
    coin: room.coin,
    complete,
    playerId: players.get(sock) ?? null,
  });
  // The spread between when a player says they acted and when the message
  // landed. Not enforced yet — this is the data that will set the tolerance.
  const lag = session.decisions.map((d) => d.arrivedAt - d.t).sort((a, b) => a - b);
  console.log(
    `session ${session.id.slice(0, 8)} ${why}`,
    complete ? '[complete]' : '[interrupted, not a result]',
    `balance ${result.balance.toFixed(0)}`,
    `rounds ${result.rounds.length} entries ${result.entries.length}`,
    `rejected ${result.rejected} of ${session.decisions.length} decisions`,
    result.entries.map((e) => `${e.dir === 1 ? 'long' : 'short'}@${e.px.toFixed(3)}`).join(' '),
    lag.length ? `| commit lag ${lag[0]}..${lag[lag.length - 1]}ms` : '',
  );
}

/** A stable key per socket for the message budget. */
const sockIds = new WeakMap<Sock, string>();
let nextSockId = 0;
const sockId = (s: Sock): string => {
  let id = sockIds.get(s);
  if (!id) { id = String(++nextSockId); sockIds.set(s, id); }
  return id;
};

wss.on('connection', (sock, req) => {
  // Caps before anything is spent on the socket: a snapshot is ~100 KB.
  const ip = ipOf(req);
  let total = 0;
  for (const r of rooms.values()) total += r.clients.size;
  const fromIp = socketsByIp.get(ip) ?? 0;
  if (total >= MAX_SOCKETS || fromIp >= MAX_SOCKETS_PER_IP) {
    sock.close(1013, 'busy — try again shortly');
    return;
  }
  socketsByIp.set(ip, fromIp + 1);
  sock.once('close', () => {
    const n = (socketsByIp.get(ip) ?? 1) - 1;
    if (n <= 0) socketsByIp.delete(ip); else socketsByIp.set(ip, n);
  });
  const url = new URL(req.url ?? '/feed', 'http://localhost');
  const coin = parseCoin(url.searchParams.get('coin'));
  const src = parseSource(url.searchParams.get('src'));
  const room = rooms.get(roomKey(src, coin));
  if (!room) {
    // Asking for a source nobody configured is not the same mistake as asking
    // for nonsense, but from here it has the same answer: there is no room.
    // Named, because this sentence is what the player will be shown and
    // "unknown feed" tells them nothing they could act on or report.
    sock.close(1008, `no feed for ${roomKey(src, coin)}`);
    return;
  }

  room.clients.add(sock);
  alive.add(sock);
  lastPong.set(sock, Date.now());
  sock.on('pong', () => { alive.add(sock); lastPong.set(sock, Date.now()); });
  sock.on('close', () => {
    room.clients.delete(sock);
    // Scored on a dropped socket as well as on a polite goodbye: a browser can
    // simply vanish, and a session that never scores is a lost result rather
    // than a protected one.
    closeSession(room, sock, 'socket closed');
  });
  // A thrown error in a socket handler ends the process in Node, and one bad
  // client must not take the relay with it.
  sock.on('error', () => room.clients.delete(sock));

  // The whole point of relaying: a newcomer starts with market in hand rather
  // than with an empty chart and a warm-up to sit through.
  // The snapshot window, not the scoring one: nobody needs sixteen minutes to
  // start drawing, and every connect would pay for it.
  const newest = room.history.newest;
  sock.send(encode({
    type: 'snapshot',
    coin,
    quotes: newest ? room.history.since(newest.t - SNAPSHOT_MS) : [],
    serverTime: Date.now(),
  }));
  /*
   * Where this client's play begins: the last tick it was handed as history.
   *
   * Everything up to here it received as the past — the browser draws it and
   * does not play it — so the referee must start after it, or the two engines
   * run different tournaments. 0 when the relay holds nothing yet, which means
   * "score from the beginning", there being no history to exclude.
   */
  snapshotEnd.set(sock, newest ? newest.t : 0);
  sock.send(encode({ type: 'upstream', coin, up: room.up }));

  sock.on('message', (raw) => {
    try { onMessage(raw); } catch (e) { console.error('[ws] message', e); }
  });
  const onMessage = (raw: unknown) => {
    // A flood is closed rather than served: nothing a person does sends ten
    // messages a second for long.
    if (!wsMessages(sockId(sock))) { sock.close(1008, 'too many messages'); return; }
    let msg: ClientMessage;
    try {
      msg = JSON.parse(String(raw)) as ClientMessage;
    } catch {
      return; // a malformed frame is not worth closing a connection over
    }
    // `null`, a number or an array parse fine and then threw on `.type`,
    // killing the process: a four-byte message took the relay down.
    if (!msg || typeof msg !== 'object' || typeof (msg as { type?: unknown }).type !== 'string') return;

    if (msg.type === 'hello') {
      /*
       * One hello per socket — 13 Oct 2026, from the security audit. A second
       * one opened a second session and re-pointed `players` at whatever token
       * it carried, while the ledger stayed bound to the first account: a held
       * player could send a friend's token and go on trading their own balance
       * past the hold. A socket is one account for its whole life; a client
       * that repeats itself (a status flapping back to live) is simply ignored,
       * and a reconnect is a new socket with a hello of its own.
       */
      if (helloed.has(sock)) return;
      helloed.add(sock);
      if ((msg as { fill?: unknown }).fill === 1) fillsDelayed.add(sock);
      // Verified out of band: the session opens immediately so the game is not
      // held up by a round trip, and the identity is attached when it lands.
      // A session that closes before then is stored as anonymous, which is the
      // honest record of what was actually proven.
      // Only a tournament costs anything. A client that lies about this plays
      // free and is never scored, which is a bad trade for the liar.
      if (msg.mode === 'tournament') {
        wantsEntry.set(sock, true);
        /*
         * Said immediately, and reusing the channel that already exists for
         * "this run will not count". A test feed costs nothing and earns
         * nothing, and the player has to know which of the two they are in.
         */
        if (isBench(room.src, room.coin)) {
          sock.send(encode({
            type: 'entry',
            ok: false,
            reason: `this is the ${roomKey(room.src, room.coin)} test feed — free, and not scored`,
          }));
        }
      }
      if (msg.token) {
        void verifyToken(msg.token).then((id) => {
          if (!id) return;
          store.upsertPlayer(id.userId, id.provider, id.userId, id.wallet?.address ?? null);
          players.set(sock, id.userId);
          /*
           * The invite this browser arrived with. Attributed here rather than
           * at sign-in because here is the first moment a run is about to be
           * played, and the rule is that an invite counts only for a player
           * who has finished none — see `attributeInvite`. Idempotent, so a
           * client that sends it on every `hello` costs one refused update.
           */
          if (typeof msg.invite === 'string' && store.attributeInvite(id.userId, msg.invite)) {
            console.log(`[tourney] ${id.userId.slice(0, 8)} was invited`);
          }
          /*
           * Signing in *is* linking the wallet, so the binding happens here
           * rather than through a transfer somebody has to make.
           *
           * Supabase verified the signature; this only records what it said.
           * Idempotent, so it costs one statement per session and re-affirms
           * the address every time rather than trusting a row written once.
           */
          if (id.wallet) bind(id.userId, id.wallet.chain, id.wallet.address);
          /*
           * COIN RUN as real money: no entry fee, a live ledger instead. The
           * session was opened synchronously at `hello`, so its origin is
           * known; a start that arrived before this is carried across.
           */
          if (LIVE_LEDGER && wantsEntry.get(sock) && !isBench(room.src, room.coin)) {
            const s = sessions.get(sock);
            if (s && s.closedAt === null) attachLedger(room, sock, id.userId, s.from, s.startAt);
            return;
          }
          /*
           * The fee is taken here rather than at `hello`, because who this is
           * is not known until Supabase answers — and charging needs a name.
           *
           * The session has already opened, deliberately: the game must not
           * wait on a round trip. So a player who has not paid is told, and
           * their session is simply never stored as a result. They are not cut
           * off mid-round; they are playing something that will not count, and
           * they are told that while it is happening rather than afterwards.
           */
          if (!paidEntry() || !wantsEntry.get(sock)) return;
          /*
           * A test feed is never charged for. See the note by `saveSession`:
           * `k` is fitted on Hyperliquid's microprice, so a barrier computed
           * on any other source is wrong and a result scored against it is
           * meaningless. Taking a dollar for a run that cannot count would be
           * the worst of both.
           */
          if (isBench(room.src, room.coin)) return;
          /*
           * Attach first, charge second.
           *
           * A reconnect is a fresh `hello`, and charging on every one made a
           * dropped connection cost a second dollar. The run this player has
           * already paid for stays open for a window, so coming back is free —
           * and bounded, so an open run cannot become an endless supply of
           * fresh tournaments.
           */
          if (store.attachRun(id.userId, RUN_WINDOW_MS, RUN_MAX_SESSIONS)) {
            paidBy.set(sock, id.userId);
            return;
          }
          if (store.spendEntry(id.userId, ENTRY_MICRO)) {
            paidBy.set(sock, id.userId);
            store.openRun(id.userId);
          } else {
            sock.send(encode({
              type: 'entry',
              ok: false,
              reason: store.hasOpenRun(id.userId)
                ? 'that run has already been started too many times'
                : 'no entry paid for',
            }));
          }
        });
      }
      // The origin is pinned to the oldest tick the relay still holds, which
      // is what `scoreSession` will be replayed from.
      //
      // That is `TAPE_MS` — sixteen minutes — and not `SNAPSHOT_MS`, which is
      // the three-minute window a newcomer is handed. The two exist precisely
      // so they can differ: every arriving player pays for the snapshot in
      // bandwidth, while the referee needs a whole session plus its warm-up.
      // This comment said three minutes and was left behind when the second
      // window was introduced; a tournament runs fourteen, so it read as a
      // known limitation that no longer existed.
      /*
       * The origin is the end of this client's snapshot, not the start of the
       * relay's tape.
       *
       * It used to be the oldest tick still held — sixteen minutes of it — and
       * that put the referee into a tournament the player was never in. A
       * tournament runs 12.75 minutes, so replaying sixteen finished it before
       * the first decision arrived: measured on a synthetic tape at exactly
       * this rate, a 16-minute replay scores `entries 0, rejected 2,
       * balance $10,000` for a session that really opened one position and
       * closed it in profit. At 13 minutes it scored $14,083, at 5 minutes
       * $14,505 — a number set by how much history happened to be lying
       * around rather than by anything the player did.
       *
       * Pinned to the snapshot instead, both engines see the same first tick
       * and the same warm-up, and the balance the browser shows is the balance
       * the server computes.
       */
      const session = createSession(randomUUID(), snapshotEnd.get(sock) ?? 0, Date.now());
      sessions.set(sock, session);
      sock.send(encode({ type: 'session', id: session.id, from: session.from }));
      return;
    }

    if (msg.type === 'decision') {
      /*
       * A money session decides through its ledger, which refuses what it
       * cannot honour — late, unaffordable, or a stake nobody offers — and the
       * refusal goes back on the ack so the browser can say so.
       */
      if (LIVE_LEDGER && wantsEntry.get(sock)) {
        const l = ledgers.get(sock);
        const who = players.get(sock);
        const r = !l
          ? { ok: false as const, reason: 'not signed in' }
          : msg.kind === 'open' && who && store.isBlocked(who)
            ? { ok: false as const, reason: 'this account is on hold — contact support' }
            : msg.kind === 'open' && settings().tradingPaused
              ? { ok: false as const, reason: 'trading is paused — you can still close' }
              : msg.kind === 'open' && !fillsDelayed.has(sock)
                ? { ok: false as const, reason: 'the game was updated — reload the page' }
              : l.decide({ t: Number(msg.t), kind: msg.kind, dir: msg.dir, stake: msg.stake, lev: msg.lev });
        if (!r.ok) console.log(`[ledger] ${(who ?? 'anon').slice(0, 8)} ${msg.kind} decision refused: ${r.reason} (t ${msg.t})`);
        sock.send(encode({ type: 'ack', seq: msg.seq, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) }));
        return;
      }
      const session = sessions.get(sock);
      if (!session) {
        sock.send(encode({ type: 'ack', seq: msg.seq, ok: false, reason: 'no session' }));
        return;
      }
      const r = acceptDecision(session, msg, Date.now());
      sock.send(encode({
        type: 'ack',
        seq: msg.seq,
        ok: r.ok,
        ...(r.ok ? {} : { reason: r.reason }),
      }));
      return;
    }

    /*
     * Where round one opens. The browser fixes it from the countdown it is
     * showing and the referee gates on the same value; refused, the two
     * engines would open round one on different ticks, so the answer goes
     * back and the client counts it beside refused decisions.
     */
    if (msg.type === 'start') {
      const session = sessions.get(sock);
      const r = session ? acceptStart(session, Number(msg.at)) : { ok: false as const, reason: 'no session' };
      if (r.ok) ledgers.get(sock)?.start(Number(msg.at));
      if (!r.ok) console.log(`[session] start refused: ${r.reason}`);
      sock.send(encode({ type: 'start', ok: r.ok, ...(r.ok ? {} : { reason: r.reason }) }));
      return;
    }

    if (msg.type === 'bye') closeSession(room, sock, 'bye');

    /*
     * Walking out. The run is spent, here and now.
     *
     * A dropped socket leaves a paid run resumable, because a bad connection
     * must not cost a second dollar. Leaving deliberately is the other thing
     * entirely, and the two are indistinguishable unless the client says so —
     * which on the ways out we own, it does. Consumed before the session is
     * closed, so nothing can attach to it afterwards.
     */
    if (msg.type === 'quit') {
      const payer = paidBy.get(sock);
      if (payer) {
        store.closeRun(payer);
        console.log(`[pay] ${payer} left their run; it is spent`);
      }
      closeSession(room, sock, 'socket closed');
    }
  };
});

setInterval(() => {
  for (const room of rooms.values()) {
    for (const sock of room.clients) {
      if (!alive.has(sock)) {
        sock.terminate();
        room.clients.delete(sock);
        continue;
      }
      alive.delete(sock);
      sock.ping();
    }
  }
}, PING_MS).unref();

/*
 * The fast watch over sockets with a live ledger. Terminating one runs the
 * ordinary close path — `closeSession` → `detachLedger` — which closes any open
 * position at the market.
 */
setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    for (const sock of room.clients) {
      if (!ledgers.has(sock)) continue;
      if (now - (lastPong.get(sock) ?? now) > MONEY_DEAD_MS) {
        console.log(`[ledger] ${(players.get(sock) ?? 'anon').slice(0, 8)} link dead for ${Math.round((now - (lastPong.get(sock) ?? now)) / 1000)}s — closing`);
        sock.terminate();
        continue;
      }
      try { sock.ping(); } catch { /* closing already */ }
    }
  }
}, MONEY_PING_MS).unref();

/*
 * Start watching for money.
 *
 * Read-only and opt-in: with no address configured this does nothing at all
 * and the tournament stays free, which is how development runs. The watchers
 * hold no key and could not spend what they see.
 */
/*
 * Every chain is watched that has a deposit address, offered or not: money
 * sent to an address we once advertised is still credited, and a network the
 * operator closes for new deposits does not strand what is in flight.
 */
if (CHAINS.some((c) => depositAddressOf(c.id))) {
  startWatchers(store, CHAINS, console.log, (c) => depositAddressOf(c.id));
} else {
  console.log('[pay] no payment address configured — COIN RUN is free');
}

http.listen(PORT, HOST, () => {
  console.log(
    `relay on ${HOST}:${PORT}  ws /feed  health /health  leaderboard /leaderboard`,
    `coins ${coins.join(',')}  delay ${DELAY_MS}ms  db ${process.env.DB ?? 'data/liq.db'}`,
  );
});

/*
 * A deploy's `systemctl restart`, handled — 13 Oct 2026, from the audit. The
 * process used to die at once: every open position was then refunded at its
 * stake on boot, whatever it was worth (a free option on every deploy), and a
 * withdrawal mid-send was left for a person to resolve. Now: stop taking
 * connections, close every open position at the market through the ordinary
 * leaving path, let a withdrawal in flight finish (bounded at 30 s), then go.
 */
/*
 * Hourly snapshots of the database — 13 Oct 2026, from the audit: real
 * balances lived in one file with two hand-made copies from weeks before.
 * `VACUUM INTO` writes a consistent copy without stopping writes. The last
 * 48 hours are kept, and one a day for 14 days. They sit on the same disk, so
 * they guard against a bad write or a bad deploy, not against losing the box:
 * copying them off it is the operator's (see deploy/README.md).
 */
const BACKUP_DIR = (process.env.DB ?? 'data/liq.db').replace(/[^/]+$/, '') + 'backups';
function backup(): void {
  try {
    mkdirSync(BACKUP_DIR, { recursive: true });
    const d = new Date();
    const stamp = d.toISOString().slice(0, 13).replace(/[-T]/g, '');
    const file = `${BACKUP_DIR}/liq-${stamp}.db`;
    if (!existsSync(file)) store.backupTo(file);
    const files = readdirSync(BACKUP_DIR).filter((f) => /^liq-\d{10}\.db$/.test(f)).sort();
    const now = Date.now();
    for (const f of files) {
      const t = Date.UTC(+f.slice(4, 8), +f.slice(8, 10) - 1, +f.slice(10, 12), +f.slice(12, 14));
      const age = now - t;
      const keep = age < 48 * 3600_000 || (age < 14 * 86_400_000 && f.slice(12, 14) === '00');
      if (!keep) unlinkSync(`${BACKUP_DIR}/${f}`);
    }
  } catch (e) { console.error('[backup]', e); }
}
setTimeout(backup, 60_000).unref();
setInterval(backup, 3600_000).unref();

process.on('SIGTERM', () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('[relay] SIGTERM — closing positions and stopping');
  http.close();
  for (const room of rooms.values()) {
    for (const sock of [...room.clients]) {
      try { closeSession(room, sock, 'socket closed'); } catch (e) { console.error('[relay] shutdown close', e); }
      try { sock.close(1012, 'restarting'); } catch { /* gone */ }
    }
  }
  const until = Date.now() + 30_000;
  const t = setInterval(() => {
    if (!sending || Date.now() > until) { clearInterval(t); process.exit(0); }
  }, 200);
});
