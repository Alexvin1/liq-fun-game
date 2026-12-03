/**
 * UP/DOWN — the rules, pure: no clock, no feed, no React, so the relay can settle by the same code the browser
 * draws by when a staked version comes. The numbers are `UPDOWN` in `config.ts`.
 *
 * A trade is pressed at `pressAt` (game time, the relay's clock). Its entry is the price at `fillAt`, a second
 * later; its close the price at `endAt`, the window after the entry. "The price at" is the newest quote at or
 * before the moment, as CANDLES reads a boundary.
 */
import { UPDOWN } from './config.ts';
import { priceAt, type Quote } from './candles.ts';

export type Dir = 1 | -1;
export type Trade = { id: number; dir: Dir; windowMs: number; pressAt: number; fillAt: number; endAt: number };
export type Outcome =
  | { status: 'filling' }
  | { status: 'open'; entry: number }
  | { status: 'won' | 'lost'; entry: number; close: number; multiple: number }
  | { status: 'void'; entry?: number; multiple: number };

export function newTrade(id: number, dir: Dir, windowS: number, pressAt: number, fillMs: number = UPDOWN.FILL_DELAY_MS): Trade {
  const fillAt = pressAt + fillMs;
  return { id, dir, windowMs: windowS * 1000, pressAt, fillAt, endAt: fillAt + windowS * 1000 };
}

/** Where a trade stands at `edge`. `multiple` is what comes back, stake included: 1.8, 0, or 1 for a void. A tie is a loss. */
export function outcome(t: Trade, quotes: readonly Quote[], edge: number, payout: number = UPDOWN.PAYOUT): Outcome {
  if (edge < t.fillAt) return { status: 'filling' };
  const entry = priceAt(quotes, t.fillAt, UPDOWN.ORACLE_GAP_MS);
  if (entry === null) return { status: 'void', multiple: 1 };
  if (edge < t.endAt) return { status: 'open', entry };
  const close = priceAt(quotes, t.endAt, UPDOWN.ORACLE_GAP_MS);
  if (close === null) return { status: 'void', entry, multiple: 1 };
  // A tie — the close equal to the entry within `TIE_REL` — is a loss, as a tied candle is a miss in CANDLES.
  const tie = Math.abs(close - entry) <= UPDOWN.TIE_REL * entry;
  const won = !tie && (close > entry) === (t.dir === 1);
  return { status: won ? 'won' : 'lost', entry, close, multiple: won ? payout : 0 };
}

/** What a trade returns at a fair coin: half the payout. */
export const returnToPlayer = (payout: number = UPDOWN.PAYOUT) => payout / 2;
