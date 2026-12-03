/**
 * ARENA's host — 9 Nov 2026. Runs the hourly match on the relay's own quotes: the registration for the next one,
 * the rounds and their ladder, every player's position, the bots that fill the empty seats, the bell, and who is out.
 * The rules themselves are `src/engine/match.ts`; this is the clock and the state around them.
 *
 * In memory only, and free: nothing here touches a balance in the database. A relay restart ends the match in
 * progress, which costs nobody anything while matches are free.
 *
 * Match time is the relay's clock less `lagMs` (the browser's `GAME_DELAY_MS`): the browser draws the price that
 * far behind the newest quote, so a press is filled at the price the screen was showing, near enough, and the bell
 * rings when the screen's clock reaches it. Bots read the same delayed price, so they see nothing a player cannot.
 */
import { createHash, randomBytes } from 'node:crypto';
import { MATCH } from '../src/engine/config.ts';
import { advance, arrivals, bracketPath, deal, dealSnake, leverageFor, liqPrice, mulberry32, multiple, nextStart, passOf, prizeShares, roundMsOf, stageOf, type Dir, type Stage } from '../src/engine/match.ts';
import type { Quote } from '../src/engine/candles.ts';
import { shortAddress } from '../src/auth/address.ts';
import { banterLine, cleanChat, replyLine, type Mood } from './banter.ts';

type Pos = { dir: Dir; frac: number; stake: number; entry: number; at: number; lev: number; liq: number };
type Last = { kind: 'open' | 'close' | 'liq' | 'bell'; at: number; dir: Dir; m: number; value: number };
/** An open on its way: pressed at `at`, filled at `fillAt` at the price then. */
type Order = { dir: Dir; frac: number; at: number; fillAt: number };
/**
 * How a bot trades. `act` is how often it opens once it is ready (per second); `follow` how likely it is to go with
 * the last few seconds' move rather than against it; `think` how long it takes to get going in a round and to come
 * back after a close (ms, the low end of a spread). The rest is when it lets go: a target, a stop, a time.
 */
type BotMind = { act: number; tp: number; sl: number; hold: number; fw: readonly number[]; follow: number; think: number };
type Player = {
  pid: string; name: string; bot: BotMind | null; balance: number; tie: number;
  alive: boolean; place: number | null; outRound: number | null;
  pos: Pos | null; coolUntil: number; last: Last | null; trades: number;
  /** An open that has been pressed and not yet filled. */
  pending: Order | null;
  /** A bot does nothing before this: settling into a round, or looking again after a close. */
  wake: number;
  /** The balance the round opened on, so the break knows how the round went. */
  startBal: number;
  /** Place in the room at the last bell, by balance: what the count after it tells the player. */
  roomRank: number;
  /** The paid entry this player came in on (its row in the relay's book), and whether it has been settled. */
  entry: number | null; paid: boolean;
  /** For the record (18 Nov 2026, the admin's analytics): what this player was paid and minted, and when they joined. */
  prize: number; liq: number; joinedAt: number;
};
/** `sys` marks a line the room itself wrote: somebody came in, or went out at the bell. */
type Chat = { id: number; pid: string; name: string; text: string; at: number; sys?: 'join' | 'out' };
/**
 * The count a break opens with from the last group round on: how many played the round and how many go through,
 * room by room (`size * 16 + through`, in the rooms' own order), and the road to the final from there.
 */
type Count = { before: number; after: number; rooms: number[]; path: number[] };
type Snap = { id: string; phase: 'round' | 'break' | 'done'; round: number; px: number | null; order: Player[]; rank: Map<Player, number>; alive: number };
type Match = {
  /** A TOURNEY (rooms, playoff, final) or a FILL & GO room of ten (ten rounds, one winner); `entry` is the room's entry in dollars. */
  kind: 'tourney' | 'fillgo'; entry: number;
  /** The ranking worked out at the last step (see `rank`), and, with instant starts, since when no person is still playing it. */
  snap: Snap | null; idleSince: number | null;
  id: string; startAt: number; rnd: () => number; players: Map<string, Player>; byKey: Map<string, Player>;
  round: number; phase: 'round' | 'break' | 'done'; endsAt: number; lastT: number;
  /** What the round being played is, when it began, and what the next one will be (set at the bell). */
  stage: Stage; roundAt: number; nextStage: Stage;
  /** The first three of the final, best first — fewer when fewer were left solvent, none when nobody was. */
  podium: string[];
  roomOf: Map<string, number>; rooms: string[][]; total: number; humans: number;
  outLast: number; finishedAt: number | null; winner: string | null;
  /** How many began the round being played, and how many of them have gone broke in it so far. */
  field: number; broke: number;
  /**
   * The break's chat, room by room, and the bots' lines still to come. Dealt from a generator of its own, so what
   * is said changes nothing about how the match plays out.
   */
  chat: Map<number, Chat[]>; queue: { at: number; room: number; pid: string; text: string; sys?: 'join' | 'out' }[];
  /** In a break from the last group round on: when the new rooms form (0 once they have), and the count shown before. */
  regroupAt: number; count: Count | null;
  /** The new rooms have formed in this break and are filling up; `cameIn` is when each member walks in. */
  forming: boolean; cameIn: Map<string, number>;
  chatRnd: () => number; chatSeq: number; said: Map<string, { n: number; at: number }>;
  used: Map<number, Set<string>>; replies: Map<number, number>;
  /** Written to the relay's record once (`opts.record`), when it is done or let go. */
  recorded: boolean;
};

/**
 * A match as the admin's analytics keep it — 18 Nov 2026: written once, when it is done or let go. The people in it
 * one by one; the bots only counted, and what they won of the pool.
 */
export type MatchRecord = {
  id: string; kind: 'tourney' | 'fillgo'; entry: number; startedAt: number; endedAt: number; ended: 'done' | 'abandoned';
  rounds: number; stage: string; seats: number; humans: number; bots: number; poolMicro: number; botPrizeMicro: number;
  winnerBot: boolean | null;
  people: { pid: string; name: string; entryId: number | null; place: number | null; outRound: number | null; broke: boolean;
    trades: number; balance: number; prizeMicro: number; liq: number; waitMs: number }[];
};
export type MatchPos = { dir: Dir; frac: number; stake: number; entry: number; at: number; lev: number; liq: number };
/*
 * Nothing an answer carries says who is a bot — 10 Nov 2026, on the owner's call, with the label gone from the
 * screen: no flag on a seat or on the winner, no count of people in the match, and a bot's id is shaped like a
 * player's. Free matches only; see CLAUDE.md for what has to be settled before a paid one.
 */
export type MatchSeat = {
  /** `balance` is cash; `equity` adds what an open position is worth at the price now — what the cut is judged on. */
  pid: string; name: string; balance: number; equity: number; alive: boolean; place: number | null;
  /** A bot of the platform's, filling a seat nobody took — said on every screen (14 Nov 2026, paid matches). */
  bot: boolean;
  /** Place in the whole match now: the players still in by equity, then those out by where they went out. */
  rank: number;
  pos: MatchPos | null; last: Last | null; me: boolean;
};
/** A line in the room's chat during the break. */
export type MatchChat = { id: number; pid: string; name: string; text: string; at: number; me: boolean; bot: boolean; sys?: 'join' | 'out' };
export type MatchCount = Count & { mine: number | null };
export type MatchView = {
  ok: true;
  /** Match time now — the relay's clock less the lag — for the screen's countdowns. */
  now: number;
  /** The next TOURNEY: who has registered (`bots` of them the platform's), its entry and the pool it pays. */
  next: { startAt: number; registered: number; bots: number; joined: boolean; entry: number; pool: number };
  /** Matches start the moment somebody joins (and each is the joiner's own), or wait for a slot. */
  instant: boolean;
  /** How far apart the slots are, ms: the lobby draws the hours after the next from it. */
  every: number;
  join: 'now' | 'wait';
  match: null | {
    id: string; startAt: number; phase: 'round' | 'break' | 'done'; round: number; lev: number; nextLev: number;
    endsAt: number; alive: number; total: number; outLast: number; final: boolean;
    /** The stage of the round being played, and in a break of the one to come. */
    stage: Stage; nextStage: Stage;
    /**
     * How many of your room go through at the bell of the round being played — in a break, of the round to come.
     * 0: nobody is cut for their place (a group round before the last, or the final).
     */
    pass: number;
    /** The first three's share of the prize, best first. */
    prize: readonly number[];
    /** TOURNEY or FILL & GO; a FILL & GO room's entry and the pool its winner takes, in dollars (0 in a FREE room). */
    kind: 'tourney' | 'fillgo'; entry: number; pool: number;
    me: null | (MatchSeat & {
      rank: number; coolUntil: number; outRound: number | null; trades: number; roomRank: number;
      /** Your open on its way to its fill, so a page reloaded in that second shows it. */
      pending: { dir: Dir; frac: number; at: number; fillAt: number } | null;
    });
    room: MatchSeat[];
    /** The room's chat: only in the break, only for a player in the room. */
    chat: MatchChat[];
    /**
     * A break from the last group round on is in two halves. Until `regroupAt` the count is shown (`count`: who
     * went through, room by room, `mine` your room's index in it), and `room` is still the room just played; from
     * then `room` is the new one, filling up, and `count` is gone. Both null in an ordinary break and in a round.
     */
    regroupAt: number | null;
    count: MatchCount | null;
    /** The second half of such a break: `room` is the new room, its members walking in one by one. */
    forming: boolean;
    top: MatchSeat[];
    winner: null | { name: string; balance: number; bot: boolean };
    /** Once done: the final's first three, best first, each with its share of the prize. Empty: nobody won. */
    podium: (MatchSeat & { share: number })[];
  };
};

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** A made-up wallet for a bot, shortened as the site shortens a real one. */
function botName(rnd: () => number): string {
  let s = '';
  for (let i = 0; i < 44; i++) s += B58[Math.floor(rnd() * B58.length)];
  return shortAddress(s);
}
/**
 * A guest's name in the FREE room (15 Nov 2026): a made-up wallet drawn from a hash of the seat key, in Solana's own
 * base58 (no 0, O, I or l), so a guest reads as every other seat does.
 */
export function guestName(key: string): string {
  const h = createHash('sha256').update(`guest:${key}`).digest();
  let s = '';
  for (let i = 0; i < 44; i++) s += B58[h[i % h.length]! % B58.length];
  return shortAddress(s);
}
/** The public id of a player: a hash of the browser's secret key, so the key itself is never shown to anyone. */
const pidOf = (key: string) => createHash('sha256').update(`match:${key}`).digest('hex').slice(0, 12);
export const isMatchKey = (k: unknown): k is string => typeof k === 'string' && /^[A-Za-z0-9-]{16,64}$/.test(k);

/** The newest quote at or before `t`, by binary search; null before the first. */
function pxAt(q: readonly Quote[], t: number, maxAge = Infinity): number | null {
  let lo = 0, hi = q.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (q[mid]!.t <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (at < 0 || t - q[at]!.t > maxAge) return null;
  return q[at]!.px;
}

export function createMatchHost(opts: {
  quotes: () => readonly Quote[];
  now?: () => number;
  /** How far behind the relay's clock a match plays — the browser's `GAME_DELAY_MS`. */
  lagMs?: number;
  every?: number;
  /** People registered before a match starts; with fewer it is skipped. None by default: a match always runs. */
  minHumans?: number;
  /**
   * A match starts the moment somebody joins it — 13 Nov 2026, asked for while it is tested, after a player waited
   * on a slot that a match still on had pushed back: with nobody still playing the one on, it is dropped and the
   * new one begins after a short count. With a person still playing it, a joiner waits for the next slot as before.
   * Scheduled slots then start only with somebody registered.
   */
  instant?: boolean;
  seed?: () => number;
  log?: (s: string) => void;
  /**
   * A local test only: people open on this many times the bank, so one player can be walked through the playoff
   * and the final to look at their screens. The relay passes it only with `MATCH_FAST` and `MATCH_HEADSTART` set.
   */
  headStart?: number;
  /**
   * Paid matches (14 Nov 2026): what to do with an entry the host lets go unplayed (give it back), one a match
   * started with, and one settled — what it won, where it finished, the LIQ a broke player earns. The host only
   * reports; the relay keeps the book.
   */
  pay?: {
    gone(entry: number): void;
    started(matchId: string, entries: number[]): void;
    settled(r: { entry: number; matchId: string; place: number | null; prizeMicro: number; liq: number }): void;
  };
  /** Every match, once, when it is done or let go — for the admin's analytics. */
  record?: (r: MatchRecord) => void;
}) {
  const clock = opts.now ?? Date.now;
  const lag = opts.lagMs ?? 0;
  const every = opts.every ?? MATCH.EVERY_MS;
  const instant = !!opts.instant;
  const minHumans = opts.minHumans ?? 0;
  const seed = opts.seed ?? (() => randomBytes(4).readUInt32LE(0));
  const log = opts.log ?? ((s: string) => console.log(`[match] ${s}`));
  const mt = () => clock() - lag;

  /*
   * The next match: who has registered, and when its bots will have (10 Nov 2026, on the owner's call). Their number
   * is dealt for every match, and each has a moment in the wait at which it counts as registered — set against the
   * whole wait before the start, not against when this was opened, so a relay restarted halfway shows the count it
   * would have shown. `shown` is how many of those moments have passed.
   */
  type Reg = { pid: string; name: string; entry?: number | null; at?: number };
  type Next = { startAt: number; reg: Map<string, Reg>; bots: number[]; shown: number };
  const openNext = (startAt: number): Next => {
    const rnd = mulberry32((seed() ^ 0x51ed270b) >>> 0);
    const [lo, hi] = MATCH.BOTS;
    const n = lo + Math.floor(rnd() * (hi - lo + 1));
    const span = Math.max(0, every - MATCH.REG_CLOSE_MS);
    return { startAt, reg: new Map(), bots: arrivals(n, rnd).map((f) => startAt - every + f * span), shown: 0 };
  };
  let next = openNext(nextStart(mt(), every));
  /*
   * Matches under way, oldest first. With the slots there is at most one running at a time (the one before it may
   * still be here, done, for its result). With instant starts (13 Nov 2026) every join begins a match of its own, so
   * nobody waits for anybody else's: they play beside each other.
   */
  const matches: Match[] = [];
  // The latest TOURNEY: FILL & GO rooms run beside them and are found by their players' keys.
  const latest = () => { for (let i = matches.length - 1; i >= 0; i--) if (matches[i]!.kind === 'tourney') return matches[i]!; return null; };
  const humansAlive = (m: Match) => [...m.byKey.values()].some((p) => p.alive);
  /** The match a key plays in: the one still on, else the last it played. */
  const matchOf = (key: string): Match | null => {
    for (let i = matches.length - 1; i >= 0; i--) if (matches[i]!.byKey.has(key) && matches[i]!.phase !== 'done') return matches[i]!;
    for (let i = matches.length - 1; i >= 0; i--) if (matches[i]!.byKey.has(key)) return matches[i]!;
    return null;
  };
  /*
   * The quotes as of the last step, and the ranking worked out then. Every browser asks twice a second, so with a
   * couple of thousand players that is thousands of answers a second: each must be a lookup, not a sort of the whole
   * field and a copy of the price history. Both are at most a step (200 ms) old; the match time a press fills at is
   * the relay's clock less the game delay, so the price it needs is always already in hand.
   */
  let q: readonly Quote[] = [];
  const equity = (p: Player, px: number | null) =>
    p.balance + (p.pos ? p.pos.stake * (px === null ? 1 : multiple(p.pos.dir, p.pos.lev, p.pos.entry, px)) : 0);
  const seat = (p: Player, meKey: Player | null, px: number | null, sn: Snap | null): MatchSeat => ({
    pid: p.pid, name: p.name, bot: !!p.bot, balance: Math.round(p.balance * 100) / 100, rank: sn?.rank.get(p) ?? 0,
    equity: Math.round(equity(p, px) * 100) / 100, alive: p.alive, place: p.place,
    pos: p.pos ? { ...p.pos } : null, last: p.last, me: p === meKey,
  });
  const aliveOf = (m: Match) => [...m.players.values()].filter((p) => p.alive);
  const ranked = (m: Match, px: number | null) => [...m.players.values()].sort((a, b) =>
    Number(b.alive) - Number(a.alive) || (a.alive ? equity(b, px) - equity(a, px) || b.tie - a.tie : (a.place ?? 0) - (b.place ?? 0)));

  function start(at: number, countMs: number, reg: ReadonlyMap<string, Reg>, botCount: number,
    fill?: { entry: number; bots: readonly { pid: string; name: string }[] }): Match {
    const s = seed();
    const rnd = mulberry32(s);
    const m: Match = {
      kind: fill ? 'fillgo' : 'tourney', entry: fill ? fill.entry : MATCH.ENTRY_USD,
      snap: null, idleSince: null,
      id: `${at}-${s.toString(36)}`, startAt: at, rnd, players: new Map(), byKey: new Map(),
      // Dealt now, played from `START_MS` on: the count before round one is a break before it (round 0).
      round: 0, phase: 'break', endsAt: at + countMs, lastT: at,
      stage: 'group', roundAt: at + countMs, nextStage: 'group', podium: [],
      roomOf: new Map(), rooms: [], total: 0, humans: 0, outLast: 0, finishedAt: null, winner: null,
      field: 0, broke: 0,
      chat: new Map(), queue: [], chatRnd: mulberry32((s ^ 0x9e3779b9) >>> 0), chatSeq: 0, said: new Map(),
      used: new Map(), replies: new Map(), regroupAt: 0, count: null, forming: false, cameIn: new Map(), recorded: false,
    };
    const add = (pid: string, name: string, bot: BotMind | null, entry: number | null = null, joinedAt = at) => {
      const p: Player = {
        pid, name, bot, balance: MATCH.BANK, tie: rnd(), alive: true, place: null, outRound: null,
        pos: null, coolUntil: 0, last: null, trades: 0, pending: null, wake: 0, startBal: MATCH.BANK, roomRank: 0,
        entry, paid: false, prize: 0, liq: 0, joinedAt,
      };
      m.players.set(pid, p);
      return p;
    };
    for (const [key, r] of reg) m.byKey.set(key, add(r.pid, r.name, null, r.entry ?? null, r.at ?? at));
    const paidIn = [...m.byKey.values()].map((p) => p.entry).filter((e): e is number => e !== null);
    if (paidIn.length) opts.pay?.started(m.id, paidIn);
    if (opts.headStart && opts.headStart > 1) for (const p of m.byKey.values()) { p.balance = MATCH.BANK * opts.headStart; p.startBal = p.balance; }
    m.humans = m.byKey.size;
    // Every bot that registered plays: the match is as large as the lobby said.
    const bots = fill ? fill.bots.length : botCount;
    for (let i = 0; i < bots; i++) {
      const pick = rnd();
      // Most bots stake a quarter or a half; some go all in.
      const fw = pick < 0.35 ? [0, 4, 3, 1, 1] : pick < 0.75 ? [0, 2, 4, 2, 1] : pick < 0.92 ? [0, 1, 2, 3, 2] : [0, 0, 1, 2, 5];
      // An id shaped like a player's own — twelve hex characters — and unique by its last four, which run through
      // every value once as `i` counts up.
      const id = Math.floor(rnd() * 0x1_0000_0000).toString(16).padStart(8, '0') + ((i * 40_503 + 0x9e37) & 0xffff).toString(16).padStart(4, '0');
      add(fill ? fill.bots[i]!.pid : id, fill ? fill.bots[i]!.name : botName(rnd), {
        act: 0.06 + rnd() * 0.4, tp: 1.15 + rnd() * rnd() * 4, sl: rnd() < 0.4 ? 0 : 0.25 + rnd() * 0.5,
        hold: 6_000 + rnd() * 50_000, fw, follow: 0.35 + rnd() * 0.5, think: 2_500 + rnd() * 6_000,
      });
    }
    m.total = m.players.size;
    m.field = m.total;
    // The rooms' members walk in as round one opens, as they always did; the count before it shows the room whole.
    formRooms(m, at + countMs, true);
    matches.push(m);
    log(`${m.id} started${fill ? ` (FILL & GO $${fill.entry})` : ''}: ${m.humans} players + ${bots} bots`);
    return m;
  }

  /** A round opens: people look at the chart before they press anything, and not all at once. */
  function openRound(m: Match) {
    const roundAt = m.roundAt;
    for (const p of m.players.values()) {
      if (p.bot) p.wake = roundAt + p.bot.think * (0.6 + m.rnd() * 1.4);
      p.startBal = p.balance;
    }
    m.field = aliveOf(m).length;
    m.broke = 0;
    // The break's talk ends with the break. What is still to come is who walks into a room just formed.
    m.forming = false;
    m.chat.clear();
    m.queue = m.queue.filter((k) => k.sys === 'join' && k.at >= roundAt);
  }

  /**
   * Rooms for everybody still in. The match opens with a random deal, which stands through the group stage. From
   * then they are seated anew in the second half of every break: a playoff round by balance, back and forth across
   * the rooms, so each has its share of the large balances; the final in one room. Each member
   * walks in a moment apart over the next few seconds, and the room's chat says so; only in rooms with a person in
   * them, since nobody reads the others.
   */
  function formRooms(m: Match, at: number, first = false) {
    const best = aliveOf(m).sort((a, b) => b.balance - a.balance || b.tie - a.tie).map((p) => p.pid);
    m.rooms = first ? deal(best, m.rnd) : m.nextStage === 'playoff' ? dealSnake(best) : [best];
    m.roomOf.clear();
    m.rooms.forEach((r, i) => { for (const pid of r) m.roomOf.set(pid, i); });
    m.chat.clear(); m.queue = []; m.used.clear(); m.replies.clear();
    const rnd = m.chatRnd;
    m.cameIn.clear();
    m.rooms.forEach((pids, room) => {
      if (!pids.some((pid) => !m.players.get(pid)!.bot)) return;
      for (const pid of pids) {
        const when = at + 300 + rnd() * 6_200;
        m.cameIn.set(pid, when);
        m.queue.push({ at: when, room, pid, text: 'joined the room', sys: 'join' });
      }
    });
    m.queue.sort((a, b) => a.at - b.at);
  }

  function settle(m: Match, p: Player, at: number, px: number, kind: Last['kind']) {
    const pos = p.pos!;
    const mult = kind === 'liq' ? 0 : multiple(pos.dir, pos.lev, pos.entry, px);
    const value = Math.round(pos.stake * mult * 100) / 100;
    p.balance = Math.round((p.balance + value) * 100) / 100;
    p.pos = null;
    p.coolUntil = at + MATCH.COOLDOWN_MS;
    p.last = { kind: kind === 'close' && mult === 0 ? 'liq' : kind, at, dir: pos.dir, m: mult, value };
    // After a close a person takes a moment — longer after a loss — before the next one.
    if (p.bot) p.wake = at + MATCH.COOLDOWN_MS + p.bot.think * (mult < 1 ? 0.8 + m.rnd() * 1.6 : 0.3 + m.rnd());
    /*
     * Nothing left to stake is out at once — 12 Nov 2026, reported: liquidated on the whole balance, a player stayed
     * in the round until its bell with the buttons live, and a press came back refused. Out now, in the place of
     * the last still in: whoever goes broke first finishes lowest. The bell's own closes are judged by the bell.
     */
    if (kind !== 'bell' && p.alive && p.balance < MATCH.MIN_BALANCE) {
      p.place = aliveOf(m).length;
      p.alive = false;
      p.outRound = m.round;
      p.pending = null;
      m.broke += 1;
      payOut(m, p);
    }
  }

  function bell(m: Match) {
    const px = pxAt(q, m.endsAt);
    // An open still on its way dies with the round.
    for (const p of m.players.values()) p.pending = null;
    for (const p of m.players.values()) if (p.alive && p.pos) settle(m, p, m.endsAt, px ?? p.pos.entry, 'bell');
    const before = aliveOf(m);
    // A FILL & GO room cuts nobody for their place: only the broke go out, round after round.
    const pass = m.kind === 'fillgo' ? 0 : passOf(m.stage, m.round);
    // Room by room: the broke are out, and where places are cut so is everybody below the room's first `pass`.
    const out: Player[] = [];
    const tally: number[] = [];
    for (const pids of m.rooms) {
      const all = pids.map((pid) => m.players.get(pid)!);
      const members = all.filter((p) => p.alive);
      // Out already, broke in this round: last in the room, and counted among those who played it.
      const gone = all.filter((p) => !p.alive && p.outRound === m.round);
      const r = advance(members, pass);
      [...r.through, ...r.out, ...gone].forEach((p, i) => { p.roomRank = i + 1; });
      out.push(...r.out);
      tally.push((members.length + gone.length) * 16 + r.through.length);
    }
    // Places from the bottom of those still in at the bell: the smallest balance last. (Those who went broke
    // in the round already hold the places below.)
    out.sort((a, b) => a.balance - b.balance || a.tie - b.tie);
    out.forEach((p, i) => { p.alive = false; p.place = before.length - i; p.outRound = m.round; });
    for (const p of out) payOut(m, p);
    m.outLast = out.length + m.broke;
    const left = before.length - out.length;
    const bellAt = m.endsAt;
    if (m.stage === 'final' || left <= 1 || (m.kind === 'fillgo' && m.round >= MATCH.GROUP_ROUNDS)) { finish(m, bellAt); return; }
    m.phase = 'break';
    m.nextStage = stageOf(m.round + 1, left);
    m.said.clear(); m.replies.clear(); m.used.clear();
    if (m.round >= MATCH.GROUP_ROUNDS) {
      // The count first; the new rooms, and what is said in them, in the break's second half.
      // The break, its last seconds the count into the round (16 Nov 2026: inside it, no longer on top of it).
      m.endsAt += MATCH.PLAYOFF_BREAK_MS;
      m.regroupAt = bellAt + Math.min(MATCH.COUNT_MS, MATCH.PLAYOFF_BREAK_MS - 4_000);
      m.count = { before: m.field, after: left, rooms: tally, path: bracketPath(left) };
      return;
    }
    m.endsAt += MATCH.BREAK_MS;
    // The room stays as it is: it hears who went out at this bell, and then itself.
    m.rooms.forEach((pids, room) => {
      const members = pids.map((pid) => m.players.get(pid)!);
      if (!members.some((p) => !p.bot && (p.alive || p.outRound === m.round))) return;
      for (const p of members) if (p.outRound === m.round) post(m, room, p, 'was liquidated', bellAt, 'out');
    });
    // The room talks until the count into the next round, the break's last seconds.
    banter(m, bellAt + 1_200, m.endsAt - MATCH.ROUND_COUNT_MS - 1_000);
  }

  /**
   * The match is over: places by balance among those left solvent, the first three the podium. Nobody left means
   * no winner — in the final everybody went broke, and the prize is not paid.
   */
  function finish(m: Match, at: number) {
    const left = aliveOf(m).sort((a, b) => b.balance - a.balance || b.tie - a.tie);
    left.forEach((p, i) => { p.place = i + 1; });
    m.winner = left[0]?.pid ?? null;
    m.podium = left.slice(0, m.kind === 'fillgo' ? 1 : MATCH.PRIZE_SPLIT.length).map((p) => p.pid);
    m.phase = 'done';
    m.finishedAt = at;
    // The podium paid its shares of the pool; everybody else in it settled with nothing (the broke with their LIQ).
    const shares = m.kind === 'fillgo' ? [1] : prizeShares(m.podium.length);
    const pot = poolOf(m);
    left.forEach((p, i) => payOut(m, p, i < m.podium.length ? Math.floor(pot * (shares[i] ?? 0) * 1_000_000) : 0));
    for (const p of m.byKey.values()) payOut(m, p);
    record(m, 'done', at);
    const w = left[0] ?? null;
    log(`${m.id} done after round ${m.round} (${m.stage}): ${w ? `${w.name}${w.bot ? ' (bot)' : ''} $${w.balance}` : 'no winner'}`);
  }

  function post(m: Match, room: number, p: Player, text: string, at: number, sys?: 'join' | 'out') {
    let list = m.chat.get(room);
    if (!list) m.chat.set(room, list = []);
    list.push(sys ? { id: ++m.chatSeq, pid: p.pid, name: p.name, text, at, sys } : { id: ++m.chatSeq, pid: p.pid, name: p.name, text, at });
    if (list.length > MATCH.CHAT_ROOM_MAX) list.shift();
  }
  const usedIn = (m: Match, room: number) => {
    let u = m.used.get(room);
    if (!u) m.used.set(room, u = new Set());
    return u;
  };

  /**
   * What the bots say in the break — 10 Nov 2026, asked for: a line or two a room, each from a bot that was in it,
   * about its own round or at the expense of somebody who had it worse. Only in rooms where a person is there to
   * read it. Decided at the bell and said over the break, a few seconds apart, as people type.
   */
  function banter(m: Match, from: number, to: number) {
    const rnd = m.chatRnd;
    const roundAt = m.roundAt;
    const nextLev = `${leverageFor(m.round + 1).toLocaleString('en-US')}x`;
    m.rooms.forEach((pids, room) => {
      const members = pids.map((pid) => m.players.get(pid)!);
      if (!members.some((p) => !p.bot && p.alive)) return;
      // Liquidated is out of the match, and the room is not theirs to talk in any more (13 Nov 2026, asked for):
      // only bots still in speak. Whoever went out at this bell can be named, but says nothing.
      const bots = members.filter((p) => p.bot && p.alive);
      if (!bots.length) return;
      const alive = members.filter((p) => p.alive).sort((a, b) => b.balance - a.balance);
      const liqd = (p: Player) => p.last?.kind === 'liq' && p.last.at >= roundAt;
      // Shuffled, so who speaks is not always who was dealt first.
      for (let i = bots.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [bots[i], bots[j]] = [bots[j]!, bots[i]!]; }
      const n = Math.min(bots.length, 1 + Math.floor(rnd() * 3));
      const used = usedIn(m, room);
      for (let i = 0; i < n; i++) {
        const b = bots[i]!;
        const mood: Mood = !b.alive ? 'out' : liqd(b) && b.balance < b.startBal ? 'liq'
          : b.balance > b.startBal ? (alive[0] === b ? 'top' : 'won') : b.balance < b.startBal ? 'lost' : 'idle';
        // Somebody who had it worse: out at this bell, liquidated, or last in the room and down.
        const worse = members.filter((p) => p !== b && (p.outRound === m.round || (p.alive && liqd(p)) || (p === alive[alive.length - 1] && p.balance < p.startBal && alive.length > 1)));
        const victim = worse.length ? worse[Math.floor(rnd() * worse.length)]! : null;
        const text = banterLine({ mood, victim: victim?.name ?? null, nextLev: m.phase === 'break' ? nextLev : null, rnd, used });
        if (!text) continue;
        // Nobody speaks in a room before walking into it.
        const at = Math.max(from + rnd() * Math.max(500, to - from), (m.cameIn.get(b.pid) ?? 0) + 900);
        if (at < m.endsAt - 300) m.queue.push({ at, room, pid: b.pid, text });
      }
    });
    m.queue.sort((a, b) => a.at - b.at);
  }

  /*
   * The match's last three rounds (16 Nov 2026, asked for): FILL & GO's eighth to tenth; in TOURNEY the final and
   * the playoff rounds with at most two more to come after them (the road to the final counts them).
   */
  const lateRounds = (m: Match) => m.kind === 'fillgo' ? m.round > MATCH.GROUP_ROUNDS - 3
    : m.stage === 'final' || (m.stage === 'playoff' && bracketPath(aliveOf(m).length).length <= 3);
  /** A player's place in their own room by what they hold at this price, 1 for the best. */
  const roomPlace = (m: Match, p: Player, px: number) => {
    const room = m.rooms[m.roomOf.get(p.pid) ?? -1] ?? [];
    const mine = equity(p, px);
    let place = 1;
    for (const pid of room) {
      const o = m.players.get(pid);
      if (!o || o === p || !o.alive) continue;
      const e = equity(o, px);
      if (e > mine || (e === mine && o.tie > p.tie)) place++;
    }
    return place;
  };

  function botsThink(m: Match, t: number, dt: number) {
    const px = pxAt(q, t, 2_000);
    if (px === null) return;
    const late = lateRounds(m);
    for (const p of m.players.values()) {
      const b = p.bot;
      if (!b || !p.alive) continue;
      if (p.pos) {
        const mult = multiple(p.pos.dir, p.pos.lev, p.pos.entry, px);
        if ((b.sl > 0 && mult <= b.sl) || mult >= b.tp || t - p.pos.at >= b.hold) settle(m, p, t, px, 'close');
        continue;
      }
      if (p.pending) continue;
      if (t < p.coolUntil || t < p.wake || p.balance < MATCH.MIN_BALANCE || m.endsAt - t < 2_000) continue;
      // Ready, a bot still waits for something to look at: a move over the last few seconds makes it likelier to act.
      const ago = pxAt(q, t - 3_000);
      const move = ago === null ? 0 : (px - ago) / ago;
      const urge = 1 + Math.min(3, Math.abs(move) * leverageFor(m.round) * 4);
      if (m.rnd() >= b.act * urge * dt / 1000) continue;
      const total = b.fw.reduce((a, x) => a + x, 0);
      let r = m.rnd() * total, i = 0;
      while (i < b.fw.length - 1 && (r -= b.fw[i]!) >= 0) i++;
      let frac = MATCH.FRACTIONS[i]!;
      if (process.env.MATCH_CLIP === '1') frac = 0.1;   // filming only (local): timid bots, so the filmed player can lead the room
      // A bot in the room's first three places in the match's last three rounds never stakes it all: 75% at most.
      if (late && frac >= 1 && roomPlace(m, p, px) <= 3) frac = 0.75;
      // With the move, mostly; against it sometimes; a coin when the price has not moved.
      const withMove: Dir = move > 0 ? 1 : -1;
      const dir: Dir = move === 0 ? (m.rnd() < 0.5 ? 1 : -1) : m.rnd() < b.follow ? withMove : (-withMove as Dir);
      // A bot's open waits for its fill as a player's does.
      p.pending = { dir, frac, at: t, fillAt: t + MATCH.ENTRY_FILL_MS };
    }
  }

  /** Opens whose moment has come, each at the price of that moment; one that can no longer be filled is dropped. */
  function fillDue(m: Match, upTo: number) {
    const lev = leverageFor(m.round);
    for (const p of m.players.values()) {
      const o = p.pending;
      if (!o || o.fillAt > upTo) continue;
      p.pending = null;
      if (!p.alive || p.pos || p.balance < MATCH.MIN_BALANCE) continue;
      const px = pxAt(q, o.fillAt, 2_000);
      if (px !== null) openAt(p, o.dir, o.frac, o.fillAt, px, lev);
    }
  }

  function openAt(p: Player, dir: Dir, frac: number, t: number, px: number, lev: number) {
    const stake = frac >= 1 ? p.balance : Math.floor(p.balance * frac * 100) / 100;
    p.balance = Math.round((p.balance - stake) * 100) / 100;
    p.pos = { dir, frac, stake, entry: px, at: t, lev, liq: liqPrice(dir, lev, px) };
    p.last = { kind: 'open', at: t, dir, m: 1, value: stake };
    p.trades += 1;
  }

  /*
   * When a press counts — 10 Nov 2026, reported as closes and liquidations arriving late. The screen settles a press
   * the moment it is made, at the price it is drawing, and says when that was; the relay fills it then rather than
   * when the request lands, so the two agree. Never in the future, never before 'floor' (the round's start, or the
   * position's own entry), and never more than LOOKBACK_MS back: a press stamped earlier is filled that far
   * back, so nobody can reach for a better price a second ago.
   */
  function pressed(atRaw: unknown, now: number, floor: number): number {
    const a = Number(atRaw);
    if (atRaw === undefined || atRaw === null || atRaw === '' || !Number.isFinite(a)) return now;
    return Math.min(now, Math.max(a, now - MATCH.LOOKBACK_MS, floor));
  }

  /*
   * FILL & GO's rooms — 14 Nov 2026, on the owner's call. One open room per entry; whoever joins takes a seat, and
   * the room starts the moment its tenth is taken, as a match of its own. Bots take seats in the FREE, $1 and $10
   * rooms one at a time, after gaps dealt different every time, and now and then one gets up again, the way people
   * come and go; the $100 room has none. A room filled by bots alone simply starts out of sight and a new one opens,
   * a few seats already taken. A person whose page has stopped asking is stood up.
   */
  type FillSeat = { key: string | null; pid: string; name: string; seen: number; entry: number | null; at?: number };
  type FillRoom = { entry: number; seats: FillSeat[]; nextBot: number };
  const fillRnd = mulberry32((seed() ^ 0x2545f491) >>> 0);
  const botsSit = (entry: number) => MATCH.FILL_BOT_ENTRIES.includes(entry);
  const botGap = (entry: number) => (MATCH.FILL_BOT_GAP_MS[entry] ?? 6_000) * (0.3 + fillRnd() * 1.4) * (fillRnd() < 0.12 ? 2.5 : 1);
  const botSeat = (t: number): FillSeat => ({
    key: null, seen: t, entry: null, name: botName(fillRnd),
    pid: Math.floor(fillRnd() * 0x1_0000_0000).toString(16).padStart(8, '0') + Math.floor(fillRnd() * 0x10000).toString(16).padStart(4, '0'),
  });
  const newRoom = (entry: number, t: number): FillRoom => {
    const r: FillRoom = { entry, seats: [], nextBot: t + botGap(entry) };
    if (botsSit(entry)) for (let i = Math.floor(fillRnd() * 4); i > 0; i--) r.seats.push(botSeat(t));
    return r;
  };
  const fillRooms = new Map<number, FillRoom>(MATCH.FILL_ENTRIES.map((e) => [e, newRoom(e, mt())]));
  const fillPool = (entry: number, seats: number) => Math.floor(entry * seats * (1 - MATCH.FILL_FEE) * 100) / 100;
  const seatedIn = (key: string) => [...fillRooms.values()].find((r) => r.seats.some((x) => x.key === key)) ?? null;

  function launch(room: FillRoom, t: number) {
    fillRooms.set(room.entry, newRoom(room.entry, t));
    const people = room.seats.filter((x) => x.key);
    if (!people.length) return;
    const reg = new Map(people.map((x) => [x.key!, { pid: x.pid, name: x.name, entry: x.entry, at: x.at ?? t }]));
    const m = start(t, MATCH.START_MS, reg, 0, { entry: room.entry, bots: room.seats.filter((x) => !x.key).map((x) => ({ pid: x.pid, name: x.name })) });
    rank(m, t);
  }

  function fillStep(t: number) {
    for (const room of [...fillRooms.values()]) {
      for (const x of room.seats) if (x.key && t - x.seen >= MATCH.FILL_SEAT_STALE_MS && x.entry) opts.pay?.gone(x.entry);
      room.seats = room.seats.filter((x) => !x.key || t - x.seen < MATCH.FILL_SEAT_STALE_MS);
      if (botsSit(room.entry)) {
        while (t >= room.nextBot && room.seats.length < MATCH.FILL_SIZE) {
          const bots = room.seats.filter((x) => !x.key);
          if (bots.length > 2 && fillRnd() < 0.08) room.seats.splice(room.seats.indexOf(bots[Math.floor(fillRnd() * bots.length)]!), 1);
          else room.seats.push(botSeat(room.nextBot));
          room.nextBot += botGap(room.entry);
        }
      }
      if (room.seats.length >= MATCH.FILL_SIZE) launch(room, t);
    }
  }

  /*
   * The pools and the book — 14 Nov 2026, paid matches. A FILL & GO room pays its ten entries less our share to its
   * winner. A TOURNEY pays its entries less our share — every seat counts, the platform's bots too — and never less
   * than the guaranteed `PRIZE_USD`, split 50/25/12/8/5 between the first five. A prize won by a bot stays with the
   * platform. A player is settled once, the moment their result is final: out on the cut or broke (with their LIQ
   * if broke: a hundred for every dollar of the entry), or at the end on their place.
   */
  const tourneyPool = (seats: number) => Math.max(MATCH.PRIZE_USD, Math.floor(seats * MATCH.ENTRY_USD * (1 - MATCH.FILL_FEE) * 100) / 100);
  const poolOf = (m: Match) => (m.kind === 'fillgo' ? fillPool(m.entry, m.total) : tourneyPool(m.total));
  function payOut(m: Match, p: Player, prizeMicro = 0) {
    if (p.paid || p.entry === null || p.bot) return;
    p.paid = true;
    const broke = !p.pos && p.balance < MATCH.MIN_BALANCE;
    const liq = broke ? Math.round(m.entry * MATCH.LIQ_PER_ENTRY_USD) : 0;
    p.prize = prizeMicro; p.liq = liq;
    opts.pay?.settled({ entry: p.entry, matchId: m.id, place: p.place, prizeMicro, liq });
  }

  /** The match into the relay's record, once: when it is done, or when it is let go unfinished. */
  function record(m: Match, ended: 'done' | 'abandoned', at: number) {
    // Matches of bots alone (the hourly TOURNEY nobody joined) are not recorded: they would only skew the rooms' numbers.
    if (m.recorded || !opts.record || m.humans === 0) return;
    m.recorded = true;
    const pot = poolOf(m), shares = m.kind === 'fillgo' ? [1] : prizeShares(m.podium.length);
    let botPrizeMicro = 0;
    if (ended === 'done') m.podium.forEach((pid, i) => { if (m.players.get(pid)?.bot) botPrizeMicro += Math.floor(pot * (shares[i] ?? 0) * 1_000_000); });
    const people = [...m.byKey.values()].map((p) => ({
      pid: p.pid, name: p.name, entryId: p.entry, place: p.place, outRound: p.outRound,
      broke: !p.alive && p.balance < MATCH.MIN_BALANCE, trades: p.trades, balance: Math.round(p.balance * 100) / 100,
      prizeMicro: p.prize, liq: p.liq, waitMs: Math.max(0, m.startAt - p.joinedAt),
    }));
    const w = m.winner ? m.players.get(m.winner) : null;
    try {
      opts.record({
        id: m.id, kind: m.kind, entry: m.entry, startedAt: m.startAt, endedAt: at, ended, rounds: m.round, stage: m.stage,
        seats: m.total, humans: m.humans, bots: m.total - m.humans, poolMicro: Math.round(pot * 1_000_000), botPrizeMicro,
        winnerBot: w ? !!w.bot : null, people,
      });
    } catch (e) { log(`${m.id} not recorded: ${String(e)}`); }
  }

  function step() {
    const t = mt();
    q = opts.quotes();
    while (next.shown < next.bots.length && next.bots[next.shown]! <= t) next.shown++;
    if (!instant) scheduled(t);
    fillStep(t);
    for (const m of [...matches]) stepMatch(m, t);
    // With instant starts a match nobody is still playing is let go a couple of minutes after the last person went
    // out (long enough for their card and a look at the rest), and a finished one after its result has been read.
    for (const m of [...matches]) {
      const gone = m.phase === 'done' ? m !== latest() && t - (m.finishedAt ?? t) > MATCH.RESULT_MS
        : (instant || m.kind === 'fillgo') && m.idleSince !== null && t - m.idleSince > MATCH.IDLE_MS;
      if (gone) { for (const p of m.byKey.values()) payOut(m, p); record(m, 'abandoned', t); matches.splice(matches.indexOf(m), 1); if (m.phase !== 'done') log(`${m.id} let go in round ${m.round}: nobody still playing it`); }
    }
  }

  /*
   * The slots — when matches are not instant. A match with nobody in it gives way (10 Nov 2026, reported: the lobby's
   * clock ran out and nothing started): one made of bots alone was still on when the next was due, so the player who
   * had joined waited for it to end. It is dropped the moment people are due to play. And the same once every person
   * in it is out. A match with a person still in it is never cut short; the next still waits for it.
   */
  function scheduled(t: number) {
    const on = latest();
    if (on && on.phase !== 'done' && next.reg.size > 0 && t >= next.startAt && !humansAlive(on)) {
      log(`${on.id} dropped in round ${on.round}: nobody still playing it, and ${next.reg.size} waiting`);
      for (const p of on.byKey.values()) payOut(on, p);
      record(on, 'abandoned', t);
      matches.splice(matches.indexOf(on), 1);
    }
    const cur = latest();
    if ((!cur || cur.phase === 'done') && t >= next.startAt) {
      const at = next.startAt;
      const humans = next.reg.size;
      // Late by more than a step — the match before ran over, or the relay was busy — it starts now, so its first
      // round is not already over.
      if (humans >= minHumans) start(t > at + 1_000 ? t : at, MATCH.START_MS, next.reg, next.bots.length);
      else if (humans) { log(`skipped the match at ${new Date(at).toISOString()}: ${humans} registered, ${minHumans} needed`); for (const r of next.reg.values()) if (r.entry) opts.pay?.gone(r.entry); }
      next = openNext(nextStart(Math.max(t, at), every));
    }
  }

  /** One match, a step on. */
  function stepMatch(m: Match, t: number) {
    if (m.phase === 'done') { if (m.snap?.phase !== 'done') rank(m, t); return; }
    if (humansAlive(m)) m.idleSince = null; else if (m.idleSince === null) m.idleSince = t;
    // Opens that are due, at their own moments — before the bell, which closes whatever was filled in time.
    if (m.phase === 'round') fillDue(m, Math.min(t, m.endsAt));
    // Liquidations, quote by quote, so a spike and its retrace cannot both be missed between two steps.
    let lo = 0, hi = q.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (q[mid]!.t <= m.lastT) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < q.length && q[i]!.t <= t; i++) {
      const k = q[i]!;
      if (m.phase !== 'round' || k.t > m.endsAt) break;
      for (const p of m.players.values()) {
        // Only quotes after the position's own entry: one filled in this step began partway through it.
        if (p.alive && p.pos && k.t > p.pos.at && multiple(p.pos.dir, p.pos.lev, p.pos.entry, k.px) <= 0) settle(m, p, k.t, k.px, 'liq');
      }
    }
    // The final is over the moment no more than one player can still trade: nobody is left to pass them.
    if (m.phase === 'round' && m.stage === 'final' && t < m.endsAt
      && aliveOf(m).filter((p) => p.pos || p.balance >= MATCH.MIN_BALANCE).length <= 1) m.endsAt = Math.max(m.roundAt, t);
    while ((m.phase as Match['phase']) !== 'done' && t >= m.endsAt) {
      if (m.phase === 'round') bell(m);
      else {
        // A break that was to form new rooms and was stepped over whole (a slow step) still forms them.
        if (m.regroupAt) { formRooms(m, m.endsAt); m.regroupAt = 0; m.count = null; }
        m.round += 1; m.phase = 'round'; m.stage = m.nextStage; m.roundAt = m.endsAt;
        m.endsAt += roundMsOf(m.stage); openRound(m);
      }
    }
    if ((m.phase as Match['phase']) === 'round') botsThink(m, t, Math.min(1_000, t - m.lastT));
    if ((m.phase as Match['phase']) === 'break') {
      if (m.regroupAt && t >= m.regroupAt) {
        const at = m.regroupAt;
        m.regroupAt = 0;
        m.count = null;
        m.forming = true;
        formRooms(m, at);
        banter(m, at + 2_500, m.endsAt - MATCH.ROUND_COUNT_MS - 1_000);
      }
    }
    // Lines whose moment has come — in a round too: who walked into the rooms the match opened with.
    while (m.queue.length && m.queue[0]!.at <= t) {
      const k = m.queue.shift()!;
      post(m, k.room, m.players.get(k.pid)!, k.text, k.at, k.sys);
    }
    m.lastT = t;
    rank(m, t);
  }

  /** The field in order and each player's place in it — once a step, for every answer to read. */
  function rank(m: Match, t: number) {
    const px = pxAt(q, t);
    const order = ranked(m, px);
    const rankOf = new Map<Player, number>();
    order.forEach((p, i) => rankOf.set(p, i + 1));
    const alive = order.filter((p) => p.alive);
    m.snap = { id: m.id, phase: m.phase, round: m.round, px, order, rank: rankOf, alive: alive.length };
  }

  return {
    step,

    /**
     * Register for the next match — from the lobby, or straight after going out of the one being played (it used to
     * answer yes to anyone in the running match and register nobody). The next match cannot start before this one
     * ends, so a player still in it can register too.
     */
    join(key: string, name: string, entry: number | null = null): { ok: true } | { ok: false; reason: string } {
      if (instant) {
        /*
         * Instant starts: the match begins the moment somebody joins, after a short count — 13 Nov 2026, asked for,
         * after players waited on slots that matches still on had pushed back. It is theirs: others who join start
         * their own. Somebody still playing one is not given a second.
         */
        const mine = matchOf(key);
        if (mine && mine.phase !== 'done' && mine.byKey.get(key)!.alive) return { ok: false, reason: 'you are already in a match' };
        if (matches.filter((m) => m.phase !== 'done').length >= MATCH.MAX_LIVE) return { ok: false, reason: 'a lot of matches are on right now, try again in a minute' };
        const t = mt();
        const [lo, hi] = MATCH.BOTS;
        const bots = lo + Math.floor(mulberry32((seed() ^ 0x51ed270b) >>> 0)() * (hi - lo + 1));
        const m = start(t, MATCH.ROUND_COUNT_MS, new Map([[key, { pid: pidOf(key), name: name.slice(0, 24), entry, at: t }]]), bots);
        // Ranked now, not at the next step, so the answer to the joiner's very next question already has the match.
        rank(m, t);
        return { ok: true };
      }
      if (!next.reg.has(key) && next.reg.size >= MATCH.MAX_PLAYERS) return { ok: false, reason: 'this match is full' };
      next.reg.set(key, { pid: pidOf(key), name: name.slice(0, 24), entry, at: mt() });
      log(`${name} joined the match at ${new Date(next.startAt).toISOString()} (${next.reg.size} people)`);
      return { ok: true };
    },

    leave(key: string) { const r = next.reg.get(key); if (r?.entry) opts.pay?.gone(r.entry); next.reg.delete(key); },

    /** Registered for the next TOURNEY already: a second join takes no second entry. */
    registered: (key: string) => next.reg.has(key),
    /** The FILL & GO room this key sits in, by its entry, or null. */
    fillSeatOf: (key: string) => seatedIn(key)?.entry ?? null,

    /** FILL & GO: a seat in the room of this entry (from another room, the seat moves). It starts when the tenth sits down. */
    fillJoin(key: string, name: string, entryRaw: unknown, paid: number | null = null): { ok: true } | { ok: false; reason: string } {
      const entry = Number(entryRaw);
      if (!MATCH.FILL_ENTRIES.includes(entry)) return { ok: false, reason: 'no such room' };
      const mine = matchOf(key);
      if (mine && mine.phase !== 'done' && mine.byKey.get(key)!.alive) return { ok: false, reason: 'you are already in a match' };
      if (matches.filter((m) => m.phase !== 'done').length >= MATCH.MAX_LIVE) return { ok: false, reason: 'a lot of matches are on right now, try again in a minute' };
      const t = mt();
      const was = seatedIn(key);
      if (was?.entry === entry) return { ok: true };
      if (was) { for (const x of was.seats) if (x.key === key && x.entry) opts.pay?.gone(x.entry); was.seats = was.seats.filter((x) => x.key !== key); }
      const room = fillRooms.get(entry)!;
      room.seats.push({ key, pid: pidOf(key), name: name.slice(0, 24), seen: t, entry: paid, at: t });
      if (room.seats.length >= MATCH.FILL_SIZE) launch(room, t);
      return { ok: true };
    },

    /** What is on right now, for the admin (18 Nov 2026): matches in play and who is in them, FILL & GO's rooms filling. */
    adminLive() {
      const live = matches.filter((m) => m.phase !== 'done').map((m) => ({
        id: m.id, kind: m.kind, entry: m.entry, round: m.round, stage: m.stage, phase: m.phase, startedAt: m.startAt,
        seats: m.total, humans: m.humans, humansAlive: [...m.byKey.values()].filter((p) => p.alive).length, alive: aliveOf(m).length,
      }));
      const rooms = [...fillRooms.values()].map((r) => ({ entry: r.entry, humans: r.seats.filter((x) => x.key).length, bots: r.seats.filter((x) => !x.key).length }));
      return { live, rooms, tourneyRegistered: next.reg.size };
    },

    fillLeave(key: string) {
      const r = seatedIn(key);
      if (!r) return;
      for (const x of r.seats) if (x.key === key && x.entry) opts.pay?.gone(x.entry);
      r.seats = r.seats.filter((x) => x.key !== key);
    },

    /** FILL & GO's lobby: every room, how full, what its winner takes, where this key sits, and whether its match is on. */
    fillView(key: string | null) {
      const t = mt();
      const at = key ? seatedIn(key) : null;
      if (at) for (const x of at.seats) if (x.key === key) x.seen = t;
      const m = key ? matchOf(key) : null;
      return {
        ok: true as const, now: t,
        rooms: MATCH.FILL_ENTRIES.map((e) => {
          const r = fillRooms.get(e)!;
          return { entry: e, seated: r.seats.length, bots: r.seats.filter((x) => !x.key).length, size: MATCH.FILL_SIZE, me: r === at, pool: fillPool(e, MATCH.FILL_SIZE) };
        }),
        playing: !!(m && key && m.kind === 'fillgo' && m.phase !== 'done' && m.byKey.get(key)!.alive),
      };
    },


    open(key: string, dirRaw: unknown, fracRaw: unknown, atRaw?: unknown): { ok: true } | { ok: false; reason: string } {
      const m = matchOf(key);
      const p = m?.byKey.get(key);
      if (!m || !p || m.phase === 'done') return { ok: false, reason: 'you are not in a match' };
      if (!p.alive) return { ok: false, reason: 'you are out of this match' };
      if (m.phase !== 'round') return { ok: false, reason: 'the next round has not started' };
      const dir = Number(dirRaw), frac = Number(fracRaw);
      if (dir !== 1 && dir !== -1) return { ok: false, reason: 'LONG or SHORT' };
      if (!MATCH.FRACTIONS.includes(frac)) return { ok: false, reason: '10, 25, 50, 75% or MAX' };
      const t = mt();
      if (p.pos || p.pending) return { ok: false, reason: 'close the position you have first' };
      // The browser holds the full cooldown; this one is loose by the press's own trip.
      if (t < p.coolUntil - 500) return { ok: false, reason: 'cooldown' };
      if (p.balance < MATCH.MIN_BALANCE) return { ok: false, reason: 'nothing left to stake' };
      const at = pressed(atRaw, t, m.roundAt);
      if (pxAt(q, at, 2_000) === null) return { ok: false, reason: 'no price right now' };
      // Taken now, filled `ENTRY_FILL_MS` after the press at the price then (`fillDue`).
      p.pending = { dir: dir as Dir, frac, at, fillAt: at + MATCH.ENTRY_FILL_MS };
      return { ok: true };
    },

    close(key: string, atRaw?: unknown): { ok: true } | { ok: false; reason: string } {
      const m = matchOf(key);
      const p = m?.byKey.get(key);
      if (!m || !p?.pos) return { ok: false, reason: 'no open position' };
      const t = pressed(atRaw, mt(), p.pos.at);
      const px = pxAt(q, t);
      if (px === null) return { ok: false, reason: 'no price right now' };
      settle(m, p, t, px, 'close');
      return { ok: true };
    },

    /**
     * A line in the room's chat. Only in the break, only from somebody who was in a room this round, a few a break
     * and not faster than people type. Now and then a bot in the room answers.
     */
    say(key: string, raw: unknown): { ok: true } | { ok: false; reason: string } {
      const m = matchOf(key);
      const p = m?.byKey.get(key);
      if (!m || !p) return { ok: false, reason: 'you are not in a match' };
      if (m.phase !== 'break') return { ok: false, reason: 'the chat is open between rounds' };
      const room = m.roomOf.get(p.pid);
      if (room === undefined) return { ok: false, reason: 'you are not in a room' };
      const text = cleanChat(raw, MATCH.CHAT_MAX_LEN);
      if (!text) return { ok: false, reason: 'nothing to say' };
      const t = mt();
      const s = m.said.get(p.pid) ?? { n: 0, at: -Infinity };
      if (s.n >= MATCH.CHAT_PER_BREAK) return { ok: false, reason: 'that is enough for one break' };
      if (t - s.at < MATCH.CHAT_GAP_MS) return { ok: false, reason: 'slower' };
      m.said.set(p.pid, { n: s.n + 1, at: t });
      post(m, room, p, text, t);
      // Somebody in the room has something to say back, sometimes — twice a break at most.
      const rnd = m.chatRnd;
      const answered = m.replies.get(room) ?? 0;
      const bots = (m.rooms[room] ?? []).map((pid) => m.players.get(pid)!).filter((b) => b.bot && b.alive);
      const at = t + 1_300 + rnd() * 1_900;
      if (bots.length && answered < 2 && at < m.endsAt - 500 && rnd() < 0.55) {
        const line = replyLine(rnd, usedIn(m, room));
        if (line) {
          m.replies.set(room, answered + 1);
          m.queue.push({ at, room, pid: bots[Math.floor(rnd() * bots.length)]!.pid, text: line });
          m.queue.sort((a, b) => a.at - b.at);
        }
      }
      return { ok: true };
    },

    view(key: string | null): MatchView {
      const t = mt();
      const joined = !!key && next.reg.has(key);
      const base = {
        ok: true as const, now: t,
        next: { startAt: next.startAt, registered: next.reg.size + next.shown, bots: next.shown, joined, entry: MATCH.ENTRY_USD, pool: tourneyPool(next.reg.size + next.bots.length) },
        instant, join: (instant ? 'now' : 'wait') as 'now' | 'wait', every,
      };
      // The match this key plays in (or last played); for anybody else the latest one, for the lobby's line about it.
      const m = (key ? matchOf(key) : null) ?? (instant ? null : latest());
      const sn = m?.snap ?? null;
      if (!m || !sn || sn.id !== m.id) return { ...base, match: null };
      const me = key ? m.byKey.get(key) ?? null : null;
      const px = sn.px;
      const room = me && me.alive ? (m.rooms[m.roomOf.get(me.pid) ?? -1] ?? []) : (m.rooms[0] ?? []);
      const winner = m.winner ? m.players.get(m.winner)! : null;
      return {
        ...base,
        match: {
          id: m.id, startAt: m.startAt, phase: m.phase, round: m.round, lev: leverageFor(m.round),
          nextLev: leverageFor(m.round + 1), endsAt: m.endsAt, alive: sn.alive, total: m.total,
          outLast: m.outLast, final: (m.phase === 'break' ? m.nextStage : m.stage) === 'final',
          stage: m.stage, nextStage: m.phase === 'break' ? m.nextStage : m.stage,
          pass: m.kind === 'fillgo' ? 0 : m.phase === 'break' ? passOf(m.nextStage, m.round + 1) : passOf(m.stage, m.round),
          prize: m.kind === 'fillgo' ? [1] : MATCH.PRIZE_SPLIT,
          kind: m.kind, entry: m.entry, pool: poolOf(m),
          me: me ? { ...seat(me, me, px, sn), rank: sn.rank.get(me) ?? 0, coolUntil: me.coolUntil, outRound: me.outRound, trades: me.trades, roomRank: me.roomRank, pending: me.pending } : null,
          room: room.map((pid) => seat(m.players.get(pid)!, me, px, sn)),
          chat: me && m.phase === 'break'
            ? (m.chat.get(m.roomOf.get(me.pid) ?? -1) ?? []).map((c) => ({ ...c, me: c.pid === me.pid, bot: !!m.players.get(c.pid)?.bot }))
            : [],
          regroupAt: m.phase === 'break' && m.regroupAt ? m.regroupAt : null,
          count: m.phase === 'break' && m.regroupAt && m.count ? { ...m.count, mine: me ? m.roomOf.get(me.pid) ?? null : null } : null,
          forming: m.phase === 'break' && m.forming,
          top: sn.order.slice(0, 10).map((p) => seat(p, me, px, sn)),
          winner: winner ? { name: winner.name, balance: winner.balance, bot: !!winner.bot } : null,
          podium: m.phase === 'done' ? m.podium.map((pid, i) => ({ ...seat(m.players.get(pid)!, me, px, sn), share: m.kind === 'fillgo' ? 1 : prizeShares(m.podium.length)[i] ?? 0 })) : [],
        },
      };
    },

    /** For tests and the admin: the match in progress, raw. */
    current: () => latest(),
    nextStartAt: () => next.startAt,
  };
}
