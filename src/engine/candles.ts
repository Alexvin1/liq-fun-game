/**
 * CANDLES — the rules, shared by the relay that settles a game and the browser
 * that draws it, so the two cannot disagree about a candle. Pure: no clock, no
 * feed, no React. The numbers are `CANDLES` in `config.ts`.
 *
 * Candles sit on the relay's clock at whole multiples of `CANDLE_MS` (:00, :10,
 * :20 … UTC). A candle's open is the price at its start boundary and its close
 * the price at its end boundary, so each opens where the last closed. "The
 * price at a boundary" is the last quote stamped at or before it — the relay
 * stamps every quote with its own clock — and none within `ORACLE_GAP_MS`
 * before it is an oracle failure.
 *
 * A call is taken at `lockAt`. Candle 1 is the next candle to open, if it opens
 * at least `MIN_LEAD_MS` after the call — else the one after it — so nobody can
 * call a candle whose start they have already seen; candles 2 to `COUNT` follow.
 */
import { CANDLES } from './config.ts';

export type Call = 'G' | 'R';
export type Color = 'G' | 'R' | 'T';
export type Quote = { t: number; px: number };

/** Ten calls as a string, `GRGG…`, checked. */
export function parseCalls(s: unknown, count: number = CANDLES.COUNT): Call[] | null {
  if (typeof s !== 'string' || s.length !== count || !/^[GR]+$/.test(s)) return null;
  return s.split('') as Call[];
}

/** Start of candle 1 for a call taken at `lockAt`: the next boundary at least `lead` away. */
export function firstCandleAt(lockAt: number, ms: number = CANDLES.CANDLE_MS, lead: number = CANDLES.MIN_LEAD_MS): number {
  const next = (Math.floor(lockAt / ms) + 1) * ms;
  return next - lockAt >= lead ? next : next + ms;
}

/** Start boundary of candle `i` (1-based). */
export const candleStart = (first: number, i: number, ms: number = CANDLES.CANDLE_MS) => first + (i - 1) * ms;

/** When the last candle closes. */
export const gameEndsAt = (first: number, count: number = CANDLES.COUNT, ms: number = CANDLES.CANDLE_MS) => first + count * ms;

/**
 * The price at boundary `b`: the newest quote at or before it, or null when the
 * newest is older than `gapMs` (or there is none) — an oracle failure.
 * `quotes` oldest first.
 */
export function priceAt(quotes: readonly Quote[], b: number, gapMs: number = CANDLES.ORACLE_GAP_MS): number | null {
  let lo = 0, hi = quotes.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (quotes[mid]!.t <= b) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (at < 0) return null;
  const q = quotes[at]!;
  return b - q.t <= gapMs ? q.px : null;
}

export function colorOf(open: number, close: number, tieRel: number = CANDLES.TIE_REL): Color {
  if (Math.abs(close - open) <= tieRel * open) return 'T';
  return close > open ? 'G' : 'R';
}

export type CandleResult = { i: number; open: number; close: number; color: Color; hit: boolean };

/**
 * Where a game stands once the clock is at `now` and the quotes in hand cover
 * it. `done` with `void` for an oracle failure, else with the final streak;
 * otherwise `candles` holds every candle settled so far.
 */
export type Progress = {
  candles: CandleResult[];
  streak: number;
  done: boolean;
  void: boolean;
};

export function progress(
  calls: readonly Call[], first: number, quotes: readonly Quote[], now: number,
  ms: number = CANDLES.CANDLE_MS, gapMs: number = CANDLES.ORACLE_GAP_MS,
): Progress {
  const candles: CandleResult[] = [];
  let streak = 0;
  for (let i = 1; i <= calls.length; i++) {
    const s = candleStart(first, i, ms), e = s + ms;
    if (e > now) return { candles, streak, done: false, void: false };
    const open = priceAt(quotes, s, gapMs), close = priceAt(quotes, e, gapMs);
    if (open === null || close === null) return { candles, streak, done: true, void: true };
    const color = colorOf(open, close);
    const hit = color === calls[i - 1];
    candles.push({ i, open, close, color, hit });
    if (!hit) return { candles, streak, done: true, void: false };
    streak++;
  }
  return { candles, streak, done: true, void: false };
}

/** The multiple of the stake a final streak pays, the stake included. */
export const payoutMultiple = (streak: number, table: readonly number[] = CANDLES.PAYTABLE) => table[streak] ?? 0;

/**
 * The share of stakes a table returns when each candle is called right with
 * probability `p` and a miss ends the game: Σ multiple(k) · P(final streak = k).
 */
export function returnToPlayer(table: readonly number[] = CANDLES.PAYTABLE, p = 0.5): number {
  const n = table.length - 1;
  let s = 0;
  for (let k = 0; k < n; k++) s += (table[k] ?? 0) * p ** k * (1 - p);
  return s + (table[n] ?? 0) * p ** n;
}

/**
 * The LIQ a liquidated game mints: a game that ended with nothing paid, by the candle its miss came on — the final
 * streak is that candle's index from 0 — times the stake in dollars. Zero for a game that paid anything.
 */
export function liqForMiss(streak: number, stakeUsd: number, table: readonly number[] = CANDLES.PAYTABLE,
  rates: readonly number[] = CANDLES.LIQ_BY_MISS): number {
  if (payoutMultiple(streak, table) > 0 || streak >= rates.length) return 0;
  return Math.floor(stakeUsd * rates[streak]!);
}

/** The house's fee on a stake, in micro-dollars, rounded down. */
export const houseFeeMicro = (stakeMicro: number, fee: number = CANDLES.HOUSE_FEE) => Math.floor(stakeMicro * fee);
