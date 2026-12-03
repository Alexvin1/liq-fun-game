/**
 * ARENA's rules, pure — no clock, no feed, no React — so the relay that runs a match and the screen that draws it
 * cannot disagree about a number. The numbers are `MATCH` in `config.ts`.
 */
import { MATCH } from './config.ts';

export type Dir = 1 | -1;

/** The round's leverage: the ladder, then its last rung for every round after it. */
export const leverageFor = (round: number): number =>
  MATCH.LADDER[Math.min(Math.max(1, round), MATCH.LADDER.length) - 1]!;

/**
 * The share of the prize each of the first `n` finishers still solvent takes — 13 Nov 2026, on the owner's call: a
 * place nobody filled does not leave its share in the pool; it is divided equally among those who did place.
 * With five (`PRIZE_SPLIT`) it is the split itself; with one it is all of it; with none, nothing is paid.
 */
export function prizeShares(n: number): number[] {
  const k = Math.min(Math.floor(n), MATCH.PRIZE_SPLIT.length);
  if (k <= 0) return [];
  const vacant = MATCH.PRIZE_SPLIT.slice(k).reduce((a, x) => a + x, 0);
  return MATCH.PRIZE_SPLIT.slice(0, k).map((x) => Math.round((x + vacant / k) * 1e6) / 1e6);
}

/** What a position returns per dollar staked at `px`: 1 at the entry, 0 at the liquidation, never below 0. */
export const multiple = (dir: Dir, lev: number, entry: number, px: number): number =>
  Math.max(0, 1 + dir * lev * (px / entry - 1));

/** Where a position is liquidated: one over the leverage against it. */
export const liqPrice = (dir: Dir, lev: number, entry: number): number => entry * (1 - dir / lev);

/**
 * The stage a round is, from its number and how many are in at its start: the group rounds first; then a final once
 * no more than `FINAL_SIZE` are left, and a playoff round otherwise.
 */
export type Stage = 'group' | 'playoff' | 'final';
export function stageOf(round: number, n: number): Stage {
  if (round <= MATCH.GROUP_ROUNDS) return 'group';
  if (n <= MATCH.FINAL_SIZE) return 'final';
  return 'playoff';
}

export const roundMsOf = (stage: Stage): number =>
  stage === 'final' ? MATCH.FINAL_MS : stage === 'group' ? MATCH.ROUND_MS : MATCH.PLAYOFF_MS;

/**
 * How many of a room go through at this round's bell. 0 means nobody is cut for their place: the group rounds
 * before the last, where only the broke go out, and the final, which nobody goes through.
 */
export function passOf(stage: Stage, round: number): number {
  if (stage === 'final') return 0;
  if (stage === 'group') return round === MATCH.GROUP_ROUNDS ? MATCH.PASS : 0;
  return MATCH.PASS;
}

/**
 * One room at the bell: the broke are out; of the rest the best `pass` by balance go through and the others are
 * out (`pass` 0: all of the rest go through). Ties on balance are broken by `tie`, dealt once per match. Both
 * lists best first.
 */
export function advance<T extends { balance: number; tie: number }>(room: readonly T[], pass: number): { through: T[]; out: T[] } {
  const best = [...room].sort((a, b) => b.balance - a.balance || b.tie - a.tie);
  const solvent = best.filter((p) => p.balance >= MATCH.MIN_BALANCE);
  const through = pass > 0 ? solvent.slice(0, pass) : solvent;
  const keep = new Set(through);
  return { through, out: best.filter((p) => !keep.has(p)) };
}

/**
 * Rooms for a playoff round, from the players best first: dealt back and forth across the rooms (first to room one,
 * second to room two … then back the other way), so every room has its share of the large balances and of the
 * small. As even as they come, like `deal`.
 */
export function dealSnake<T>(ranked: readonly T[], size: number = MATCH.ROOM): T[][] {
  const rooms = Math.max(1, Math.ceil(ranked.length / size));
  const out: T[][] = Array.from({ length: rooms }, () => []);
  ranked.forEach((p, i) => {
    const lap = Math.floor(i / rooms), k = i % rooms;
    out[lap % 2 ? rooms - 1 - k : k]!.push(p);
  });
  return out;
}

/**
 * The road to the final from `n` players, if every room sends all it may: the field at the start of each round
 * still to play, the final's last. Seats burn when a room has fewer left than may go through, so the real road
 * is this or shorter.
 */
export function bracketPath(n: number): number[] {
  const out = [n];
  for (let guard = 0; n > MATCH.FINAL_SIZE && guard < 60; guard++) {
    const rooms = Math.ceil(n / MATCH.ROOM);
    const base = Math.floor(n / rooms), extra = n % rooms;
    n = extra * Math.min(MATCH.PASS, base + 1) + (rooms - extra) * Math.min(MATCH.PASS, base);
    out.push(n);
  }
  return out;
}

/** Rooms of at most `size`, as even as they come: 13 is 5 + 4 + 4, never 5 + 5 + 3. */
export function deal<T>(players: readonly T[], rnd: () => number, size: number = MATCH.ROOM): T[][] {
  const a = [...players];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  const rooms = Math.max(1, Math.ceil(a.length / size));
  const out: T[][] = [];
  let at = 0;
  for (let r = 0; r < rooms; r++) {
    const n = Math.floor(a.length / rooms) + (r < a.length % rooms ? 1 : 0);
    out.push(a.slice(at, at + n));
    at += n;
  }
  return out;
}

/**
 * When `n` bots register for a match, as shares of the wait before it, in order: few early, most near the end.
 */
export function arrivals(n: number, rnd: () => number, curve: number = MATCH.REG_CURVE): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(1 - Math.pow(rnd(), curve));
  return out.sort((a, b) => a - b);
}

/** The next match's start at or after `now`: on the hour (or every `every` ms), on the relay's clock. */
export const nextStart = (now: number, every: number = MATCH.EVERY_MS): number => Math.ceil((now + 1) / every) * every;

/** A small seeded generator, so a match's deals and bots can be replayed from its seed in a test. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
