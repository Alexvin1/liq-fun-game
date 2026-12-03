/**
 * CANDLES on the relay — 3 Nov 2026, the owner's brief.
 *
 * A call is ten colours and a stake. `start` takes the stake off the balance
 * and records the call with the moment it was accepted, after which neither
 * can change; the game then plays out here, on the relay's own quotes, whether
 * or not the browser is still there. At each 10-second boundary every open
 * game whose candle has closed is moved on, by the same rules the browser
 * draws with (`src/engine/candles.ts`): a hit adds one to the streak, a miss or
 * a tie ends the game, ten hits end it with the top prize. The payout — the
 * stake times the table's multiple for the final streak, by the table the call
 * was taken under — is credited at once.
 *
 * Two ways a game is voided and the whole stake given back, fee included: a
 * boundary with no quote within `ORACLE_GAP_MS` before it, and a relay restart,
 * since the quotes a game was being judged on live in memory only.
 *
 * The feed's own candles are counted as they close, whether anyone played them
 * or not, so the tie rate on the rules page is the market's and not a sample.
 */
import { randomUUID } from 'node:crypto';
import { CANDLES } from '../src/engine/config.ts';
import {
  colorOf, firstCandleAt, gameEndsAt, houseFeeMicro, liqForMiss, parseCalls, payoutMultiple, priceAt, progress,
  type CandleResult, type Call, type Quote,
} from '../src/engine/candles.ts';
import type { CandleGameRow } from './store.ts';

type Store = {
  candleStart(g: {
    id: string; playerId: string; calls: string; stakeMicro: number; feeMicro: number;
    version: number; table: readonly number[]; lockAt: number; firstAt: number;
  }): 'ok' | 'busy' | 'broke';
  candleSettle(id: string, r: { status: 'won' | 'lost' | 'void'; streak: number; payoutMicro: number; candles: unknown; liq?: number }): number | null;
  candleGame(id: string): CandleGameRow | null;
  candleLatest(playerId: string): CandleGameRow | null;
  openCandleGames(): CandleGameRow[];
  countCandle(tied: boolean): void;
};

export type CandleView = {
  id: string; calls: string; stakeMicro: number; feeMicro: number; table: number[];
  lockAt: number; firstAt: number; endsAt: number;
  status: 'open' | 'won' | 'lost' | 'void'; streak: number; payoutMicro: number; candles: CandleResult[];
  /** The LIQ a liquidated game minted. */
  liq: number;
};

type Live = { row: CandleGameRow; calls: Call[]; candles: CandleResult[]; streak: number };

export function createCandles(store: Store, opts: {
  /** The main room's quotes, oldest first. */
  quotes: () => readonly Quote[];
  /** New calls refused — the operator's pause. */
  paused?: () => boolean;
  now?: () => number;
  /** How far behind the clock a boundary is judged, so its last quote is in hand. */
  lagMs?: number;
}) {
  const now = opts.now ?? Date.now;
  const lag = opts.lagMs ?? 300;
  const C = CANDLES.CANDLE_MS;
  const live = new Map<string, Live>();

  // Games left open by the last relay were being judged on quotes it no longer holds.
  for (const g of store.openCandleGames()) store.candleSettle(g.id, { status: 'void', streak: 0, payoutMicro: 0, candles: [] });

  let lastBoundary = Math.floor((now() - lag) / C) * C;

  const view = (row: CandleGameRow, l?: Live): CandleView => ({
    id: row.id, calls: row.calls, stakeMicro: row.stakeMicro, feeMicro: row.feeMicro, table: row.table,
    lockAt: row.lockAt, firstAt: row.firstAt, endsAt: gameEndsAt(row.firstAt, row.calls.length),
    status: row.status, streak: l ? l.streak : (row.streak ?? 0), payoutMicro: row.payoutMicro,
    candles: l ? l.candles : ((row.candles as CandleResult[] | null) ?? []),
    liq: row.liq,
  });

  /** Move every open game on to `at`, and count the feed's candles that closed by it. */
  function step(): void {
    const at = now() - lag;
    const b = Math.floor(at / C) * C;
    if (b <= lastBoundary) return;
    const qs = opts.quotes();
    for (let e = lastBoundary + C; e <= b; e += C) {
      const o = priceAt(qs, e - C), c = priceAt(qs, e);
      if (o !== null && c !== null) store.countCandle(colorOf(o, c) === 'T');
    }
    lastBoundary = b;
    for (const l of live.values()) {
      const p = progress(l.calls, l.row.firstAt, qs, at);
      l.candles = p.candles;
      l.streak = p.streak;
      if (!p.done) continue;
      const status = p.void ? 'void' : payoutMultiple(p.streak, l.row.table) > 0 ? 'won' : 'lost';
      const payoutMicro = p.void ? 0 : Math.floor(l.row.stakeMicro * payoutMultiple(p.streak, l.row.table));
      const liq = status === 'lost' ? liqForMiss(p.streak, l.row.stakeMicro / 1e6, l.row.table) : 0;
      const minted = store.candleSettle(l.row.id, { status, streak: p.streak, payoutMicro, candles: p.candles, liq }) ?? 0;
      live.delete(l.row.id);
      console.log(`[candles] ${l.row.playerId.slice(0, 8)} ${l.row.id.slice(0, 8)} ${l.row.calls} → ${status} streak ${p.streak} paid ${payoutMicro / 1e6}${minted ? ` minted ${minted} LIQ` : ''}`);
    }
  }

  return {
    step,

    start(playerId: string, callsRaw: unknown, stakeRaw: unknown):
      { ok: true; game: CandleView } | { ok: false; reason: string } {
      if (opts.paused?.()) return { ok: false, reason: 'the game is paused — try again soon' };
      const calls = parseCalls(callsRaw);
      if (!calls) return { ok: false, reason: `call all ${CANDLES.COUNT} candles` };
      const stake = Number(stakeRaw);
      const [lo, hi] = CANDLES.STAKE_RANGE;
      if (!Number.isInteger(stake) || stake < lo || stake > hi) return { ok: false, reason: `the stake is $${lo}-$${hi}` };
      const stakeMicro = stake * 1_000_000;
      const lockAt = now();
      const row: CandleGameRow = {
        id: randomUUID(), playerId, calls: calls.join(''), stakeMicro, feeMicro: houseFeeMicro(stakeMicro),
        version: CANDLES.PAYTABLE_VERSION, table: [...CANDLES.PAYTABLE], lockAt, firstAt: firstCandleAt(lockAt),
        status: 'open', streak: 0, payoutMicro: 0, candles: null, finishedAt: null, liq: 0, game: 'candles',
      };
      const r = store.candleStart({ ...row });
      if (r === 'busy') return { ok: false, reason: 'you already have a game running' };
      if (r === 'broke') return { ok: false, reason: 'not enough balance — deposit to play' };
      const l: Live = { row, calls, candles: [], streak: 0 };
      live.set(row.id, l);
      console.log(`[candles] ${playerId.slice(0, 8)} called ${row.calls} for $${stake}, candle 1 at ${new Date(row.firstAt).toISOString().slice(11, 19)}`);
      return { ok: true, game: view(row, l) };
    },

    /** One game, the player's own; with the candles settled so far if it is still running. */
    game(playerId: string, id: string): CandleView | null {
      const l = live.get(id);
      if (l) return l.row.playerId === playerId ? view(l.row, l) : null;
      const row = store.candleGame(id);
      return row && row.playerId === playerId ? view(row) : null;
    },

    /** The player's open game, else their newest — what a reload resumes. */
    latest(playerId: string): CandleView | null {
      const row = store.candleLatest(playerId);
      if (!row) return null;
      return view(row, live.get(row.id));
    },
  };
}
