/**
 * UP/DOWN on the relay — 4 Nov 2026, the owner's brief.
 *
 * A trade is a direction, a window of 10-60 s and a stake. `start` takes the stake off the balance and records the
 * trade at the moment it was accepted — the relay's own clock, never the browser's — after which nothing about it can
 * change. Its entry is the price a second later and its close the price at the bell, by the same rules the browser
 * draws with (`src/engine/updown.ts`): the right side of the entry pays `UPDOWN.PAYOUT` (stake included), the wrong
 * side or a tie nothing, and a lost trade — a liquidation — mints LIQ. It plays out here whether or not the browser
 * is still there.
 *
 * Trades overlap freely, as the owner asked; `COOLDOWN_MS` between a player's presses is the only spacing, checked
 * here as well as in the browser. Voided, the whole stake comes back, fee included: no quote within `ORACLE_GAP_MS`
 * of the entry or the bell, or a relay restart (the quotes a trade was judged on live in memory only).
 */
import { randomUUID } from 'node:crypto';
import { UPDOWN } from '../src/engine/config.ts';
import { houseFeeMicro, type Quote } from '../src/engine/candles.ts';
import { newTrade, outcome, type Dir, type Trade } from '../src/engine/updown.ts';
import type { CandleGameRow } from './store.ts';

type Store = {
  updownStart(t: { id: string; playerId: string; calls: string; stakeMicro: number; feeMicro: number; payout: number; pressAt: number; fillAt: number }): 'ok' | 'broke';
  updownTrades(playerId: string, since: number): CandleGameRow[];
  openUpdownTrades(): CandleGameRow[];
  candleSettle(id: string, r: { status: 'won' | 'lost' | 'void'; streak: number; payoutMicro: number; candles: unknown; liq?: number }): number | null;
};

export type UpdownView = {
  id: string; dir: Dir; windowS: number; stakeMicro: number; feeMicro: number; payout: number;
  pressAt: number; fillAt: number; endAt: number;
  status: 'open' | 'won' | 'lost' | 'void'; payoutMicro: number; entry: number | null; close: number | null;
  /** The LIQ a lost trade minted. */
  liq: number;
};

/** `U30` → up for 30 s. */
const parseCalls = (c: string): { dir: Dir; windowS: number } => ({ dir: c[0] === 'D' ? -1 : 1, windowS: Number(c.slice(1)) });

export const liqForLoss = (stakeUsd: number) => Math.round(stakeUsd * UPDOWN.LIQ_PER_LOST_USDC);

export function createUpdown(store: Store, opts: {
  /** The main room's quotes, oldest first. */
  quotes: () => readonly Quote[];
  /** New trades refused — the operator's pause. */
  paused?: () => boolean;
  now?: () => number;
  /** How far behind the clock a bell is judged, so its last quote is in hand. */
  lagMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const lag = opts.lagMs ?? 300;
  const live = new Map<string, { row: CandleGameRow; trade: Trade }>();
  const lastPress = new Map<string, number>();

  // Trades left open by the last relay were being judged on quotes it no longer holds.
  for (const t of store.openUpdownTrades()) store.candleSettle(t.id, { status: 'void', streak: 0, payoutMicro: 0, candles: null });

  const view = (row: CandleGameRow): UpdownView => {
    const { dir, windowS } = parseCalls(row.calls);
    const c = (row.candles ?? null) as { entry?: number; close?: number } | null;
    return {
      id: row.id, dir, windowS, stakeMicro: row.stakeMicro, feeMicro: row.feeMicro, payout: row.table[1] ?? UPDOWN.PAYOUT,
      pressAt: row.lockAt, fillAt: row.firstAt, endAt: row.firstAt + windowS * 1000,
      status: row.status, payoutMicro: row.payoutMicro, entry: c?.entry ?? null, close: c?.close ?? null, liq: row.liq,
    };
  };

  /** Settle every open trade whose bell has rung. */
  function step(): void {
    if (!live.size) return;
    const at = now() - lag;
    const qs = opts.quotes();
    for (const { row, trade } of live.values()) {
      if (trade.endAt > at) continue;
      const o = outcome(trade, qs, at, row.table[1] ?? UPDOWN.PAYOUT);
      if (o.status === 'filling' || o.status === 'open') continue;
      const won = o.status === 'won';
      const status = o.status === 'void' ? 'void' : won ? 'won' : 'lost';
      const payoutMicro = won ? Math.floor(row.stakeMicro * o.multiple) : 0;
      const liq = status === 'lost' ? liqForLoss(row.stakeMicro / 1e6) : 0;
      const candles = { entry: 'entry' in o ? o.entry ?? null : null, close: 'close' in o ? o.close : null };
      const minted = store.candleSettle(row.id, { status, streak: won ? 1 : 0, payoutMicro, candles, liq }) ?? 0;
      live.delete(row.id);
      console.log(`[updown] ${row.playerId.slice(0, 8)} ${row.id.slice(0, 8)} ${row.calls} $${row.stakeMicro / 1e6} → ${status}${payoutMicro ? ` paid ${payoutMicro / 1e6}` : ''}${minted ? ` minted ${minted} LIQ` : ''}`);
    }
  }

  return {
    step,

    start(playerId: string, dirRaw: unknown, windowRaw: unknown, stakeRaw: unknown):
      { ok: true; trade: UpdownView } | { ok: false; reason: string } {
      if (opts.paused?.()) return { ok: false, reason: 'trading is paused — try again soon' };
      const dirN = Number(dirRaw);
      if (dirN !== 1 && dirN !== -1) return { ok: false, reason: 'pick UP or DOWN' };
      const windowS = Number(windowRaw);
      if (!UPDOWN.WINDOWS_S.includes(windowS)) return { ok: false, reason: `the window is ${UPDOWN.WINDOWS_S.join(', ')} s` };
      const stake = Number(stakeRaw);
      const [lo, hi] = UPDOWN.STAKE_RANGE;
      if (!Number.isInteger(stake) || stake < lo || stake > hi) return { ok: false, reason: `the stake is $${lo}-$${hi}` };
      const pressAt = now();
      // The cooldown, a little loose for the press's own trip; the browser holds the full four seconds.
      if (pressAt - (lastPress.get(playerId) ?? -Infinity) < UPDOWN.COOLDOWN_MS - 500) return { ok: false, reason: 'cooldown — a few seconds between trades' };
      const stakeMicro = stake * 1_000_000;
      const id = randomUUID();
      const trade = newTrade(0, dirN as Dir, windowS, pressAt);
      const calls = `${dirN === 1 ? 'U' : 'D'}${windowS}`;
      const r = store.updownStart({ id, playerId, calls, stakeMicro, feeMicro: houseFeeMicro(stakeMicro), payout: UPDOWN.PAYOUT, pressAt, fillAt: trade.fillAt });
      if (r === 'broke') return { ok: false, reason: 'not enough balance — deposit to trade' };
      lastPress.set(playerId, pressAt);
      const row: CandleGameRow = {
        id, playerId, calls, stakeMicro, feeMicro: houseFeeMicro(stakeMicro), version: 1, table: [0, UPDOWN.PAYOUT],
        lockAt: pressAt, firstAt: trade.fillAt, status: 'open', streak: 0, payoutMicro: 0, candles: null, finishedAt: null, liq: 0, game: 'updown',
      };
      live.set(id, { row, trade });
      console.log(`[updown] ${playerId.slice(0, 8)} ${calls} for $${stake}`);
      return { ok: true, trade: view(row) };
    },

    /** The player's open trades and those settled in the last five minutes, oldest first. */
    trades(playerId: string): UpdownView[] {
      return store.updownTrades(playerId, now() - 5 * 60_000).map(view);
    },
  };
}
