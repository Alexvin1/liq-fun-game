/**
 * The live ledger: COIN RUN as real money, settled by the relay as it happens.
 *
 * Until 12 Oct 2026 the browser computed the balance and the relay replayed a
 * finished run from its own tape at the end. That is fine for points and
 * useless for money: a balance that moves on every trade, and that a player
 * can spend and later withdraw, has to be the server's from the first trade to
 * the last. So each signed-in COIN RUN socket gets one of these — an engine of
 * its own, fed the relay's own quotes, that decides every position the player
 * opens and moves real credit when it does.
 *
 * **It runs a fixed lag behind the newest quote.** The browser plays half a
 * second behind the feed and stamps each decision with the game time it was
 * looking at, so a decision always arrives describing a moment the relay has
 * already seen. Running the ledger `LAG_MS` behind means the decision is in
 * hand before the ledger reaches its moment, and it lands on exactly the tick
 * the browser filled it on — the rule `scoreSession` already uses: a decision
 * belongs after every tick at or before its time. One that arrives later than
 * the ledger has got is refused rather than filled at a price the player did
 * not see.
 *
 * **Money moves in two statements and never in the engine.** The stake is
 * debited when a position opens — atomically, and refused if the balance
 * cannot cover it — and `stake x M` is credited when it closes. A liquidation
 * credits nothing and awards LIQ instead: `LIQ_PER_USDC` for every dollar of
 * stake it took. The engine's own bank is set out of the way (`MONEY`) and is
 * never the thing that refuses an entry.
 *
 * Every trade is a row, open to close, with both prices — the audit trail a
 * dispute about money is settled from.
 */
import { createGame } from '../src/engine/game.ts';
import { LIQ_PER_USDC, stakeAllowed, type Config } from '../src/engine/config.ts';
import type { Dir } from '../src/engine/types.ts';
import { GAME_DELAY_MS } from '../src/ui/edge.ts';

/** How far behind the newest quote the ledger settles. See the header. */
export const LAG_MS = 2_500;

/**
 * How far before the newest quote a decision may fill — 13 Oct 2026, from the
 * security audit. The only bound used to be "not before what the ledger has
 * settled", which trails the newest quote by `LAG_MS`: a patched client could
 * watch the live price and stamp an open or a stop 2.4 s in the past, or, on
 * a socket left open for minutes before signing in, far further. A decision
 * now fills no earlier than the game's own delay behind the newest quote the
 * relay has, plus slack for the edge falling between quotes and for the
 * press's own trip here. A backdated decision gains at most the slack.
 *
 * **The slack was 120 ms for an afternoon and that was too tight.** An honest
 * press is stamped about the game delay behind the newest quote *on the
 * player's screen*; by the time it reaches the relay the newest quote here is
 * further on by the player's one-way latency and up to one 200 ms quote step.
 * At 120 ms most phones were clamped, so a close filled later here than on
 * screen, the relay's cooldown ended later, and the next press was refused as
 * "cooldown" — reported twice in a day. 600 ms covers a one-way trip of about
 * 400 ms; a bot gains at most that, less than a bot reading the venues
 * directly already has.
 */
export const MAX_LOOKBACK_MS = GAME_DELAY_MS + 600;
/** And no decision may claim a moment this far beyond the newest quote. */
const MAX_AHEAD_MS = 1_000;
/** Decisions waiting to be applied, per socket. A person makes one at a time. */
const MAX_QUEUE = 20;

export type LedgerStore = {
  /** Debit the stake and record the trade, atomically; null if it cannot be covered. */
  openTrade(t: {
    playerId: string; coin: string; dir: Dir; stakeMicro: number; leverage: number;
    tOpen: number; pxOpen: number;
  }): number | null;
  /** Put a stake back for a trade the engine then refused to open. */
  cancelTrade(tradeId: number, playerId: string, stakeMicro: number): void;
  /** The open has filled: record where, replacing the press's provisional entry. */
  fillTrade(tradeId: number, tOpen: number, pxOpen: number): void;
  /** Settle: credit the payout, award any LIQ, close the row. Returns the LIQ actually minted. */
  closeTrade(t: {
    tradeId: number; playerId: string; tClose: number; pxClose: number; m: number;
    payoutMicro: number; liquidated: boolean; liq: number;
  }): number;
  creditOf(playerId: string): number;
  liqOf(playerId: string): number;
};

export type LedgerEvent =
  | { kind: 'opened'; stakeMicro: number }
  | { kind: 'closed'; stakeMicro: number; payoutMicro: number }
  | { kind: 'liquidated'; stakeMicro: number; liq: number }
  | { kind: 'refused'; reason: string };

export type LedgerUpdate = { creditMicro: number; liq: number; event?: LedgerEvent };

type Pending = { t: number; kind: 'open' | 'stop'; dir?: Dir; stake?: number; lev?: number; deferred?: boolean };

export function createLedger(o: {
  playerId: string;
  coin: string;
  cfg: Config;
  /** The last tick the client was handed as history; the ledger plays after it. */
  from: number;
  store: LedgerStore;
  notify: (u: LedgerUpdate) => void;
}) {
  const { playerId, coin, cfg, store, notify } = o;
  const game = createGame({ cfg, computeCounterfactual: false });
  const buf: { t: number; px: number }[] = [];
  const queue: Pending[] = [];
  let processedT = o.from;
  /** The newest quote handed to this ledger, settled or not. */
  let newestT = o.from;
  let lastSeq = 0;
  let tradeId: number | null = null;
  let stakeMicro = 0;
  /**
   * Whether the open behind `tradeId` has filled. With an entry fill delay
   * (`ENTRY_FILL_DELAY_MS`, 19 Oct 2026) the stake is debited at the press —
   * so the same dollar cannot be spent twice in the second between — and the
   * entry price is written when the engine fills it, on the same tick the
   * browser's engine fills it on. Until then the trade is a reservation.
   */
  let filled = false;
  let closed = false;

  /**
   * A reservation that never filled: the stake goes back, as if never pressed.
   * Only the balance is sent, not a `refused`: the browser's engine dropped the
   * same order on the same tick and showed no trade, and a refusal would undo
   * the screen's next, unrelated one.
   */
  const unreserve = () => {
    if (tradeId === null || filled) return;
    store.cancelTrade(tradeId, playerId, stakeMicro);
    tradeId = null;
    update();
  };

  const update = (event?: LedgerEvent) =>
    notify({ creditMicro: store.creditOf(playerId), liq: store.liqOf(playerId), ...(event ? { event } : {}) });

  /** Settle whatever the engine announced since the last look. */
  const settle = () => {
    const st = game.state();
    for (const s of st.signals) {
      if (s.seq <= lastSeq) continue;
      lastSeq = s.seq;
      if (tradeId === null) continue;
      if (s.kind === 'opened' && !filled && st.position) {
        store.fillTrade(tradeId, st.position.tEntry, st.position.pxEntry);
        filled = true;
        update({ kind: 'opened', stakeMicro });
      } else if (s.kind === 'locked') {
        const stake = s.stake ?? stakeMicro / 1e6;
        const payoutMicro = Math.floor((s.value ?? 0) * 1e6);
        store.closeTrade({
          tradeId, playerId, tClose: st.now, pxClose: st.px,
          m: stake > 0 ? (s.value ?? 0) / stake : 0, payoutMicro, liquidated: false, liq: 0,
        });
        const ev: LedgerEvent = { kind: 'closed', stakeMicro, payoutMicro };
        tradeId = null;
        update(ev);
      } else if (s.kind === 'liquidated') {
        // What was actually minted: nothing once LIQ's supply is all out.
        const liq = store.closeTrade({
          tradeId, playerId, tClose: st.now, pxClose: st.px, m: 0,
          payoutMicro: 0, liquidated: true, liq: Math.round((stakeMicro / 1e6) * LIQ_PER_USDC),
        });
        const ev: LedgerEvent = { kind: 'liquidated', stakeMicro, liq };
        tradeId = null;
        update(ev);
      }
    }
    /*
     * A trade the engine let go of without a close or a liquidation — a round
     * voided by a feed outage clears the position silently. The stake comes
     * back, exactly as on a relay restart: an outage is not the player's
     * fault. Without this the stake sat in a trade nobody would ever close.
     */
    if (tradeId !== null && !filled && !st.pending) { unreserve(); return; }
    if (tradeId !== null && filled && !st.position) {
      store.closeTrade({
        tradeId, playerId, tClose: st.now, pxClose: st.px, m: 1,
        payoutMicro: stakeMicro, liquidated: false, liq: 0,
      });
      const ev: LedgerEvent = { kind: 'closed', stakeMicro, payoutMicro: stakeMicro };
      tradeId = null;
      update(ev);
    }
  };

  const apply = (d: Pending) => {
    if (d.kind === 'stop') {
      game.dispatch({ kind: 'stop' });
      settle();
      return;
    }
    if (d.kind !== 'open' || (d.dir !== 1 && d.dir !== -1)) return; // checked in decide too
    if (d.stake !== undefined) game.dispatch({ kind: 'stake', stake: d.stake });
    if (d.lev !== undefined) game.dispatch({ kind: 'leverage', lev: d.lev });
    const st = game.state();
    /*
     * The cooldown, a hair longer here than on the player's screen: the close
     * that started it can have filled a little later here (see
     * MAX_LOOKBACK_MS). An open that lands inside the last 1.5 s of it waits
     * for its end instead of being refused — once.
     */
    if (!st.canOpen && st.blockReason === 'cooldown' && !d.deferred && st.cooldownLeftMs <= 1_500) {
      enqueue({ ...d, t: st.now + st.cooldownLeftMs, deferred: true });
      return;
    }
    if (!st.canOpen) { update({ kind: 'refused', reason: st.blockReason ?? 'cannot open now' }); return; }
    const micro = Math.round(st.stake * 1e6);
    const id = store.openTrade({
      playerId, coin, dir: d.dir!, stakeMicro: micro, leverage: st.leverage,
      tOpen: st.now, pxOpen: st.px,
    });
    if (id === null) { update({ kind: 'refused', reason: 'not enough balance' }); return; }
    game.dispatch({ kind: 'open', dir: d.dir! });
    const after = game.state();
    if (!after.position && after.pending?.kind !== 'open') {
      // The engine said it could and then did not: give the stake back.
      store.cancelTrade(id, playerId, micro);
      update({ kind: 'refused', reason: 'cannot open now' });
      return;
    }
    tradeId = id;
    stakeMicro = micro;
    filled = false;
    // Filled now with no delay; otherwise on the tick the delay reaches, and
    // `settle` writes the entry and says `opened` then.
    settle();
  };

  /** Stable insertion by time: two decisions at one instant keep their order. */
  const enqueue = (p: Pending) => {
    let i = queue.length;
    while (i > 0 && queue[i - 1]!.t > p.t) i -= 1;
    queue.splice(i, 0, p);
  };

  /** Ticks up to `limitT`, each preceded by the decisions that belong before it. */
  const run = (limitT: number) => {
    let n = 0;
    while (n < buf.length && buf[n]!.t <= limitT) {
      const tick = buf[n]!;
      while (queue.length && queue[0]!.t < tick.t) apply(queue.shift()!);
      game.dispatch({ kind: 'tick', t: tick.t, px: tick.px });
      processedT = tick.t;
      settle();
      n += 1;
    }
    if (n) buf.splice(0, n);
  };

  return {
    /** A released quote from the room. Only ticks after the origin are play. */
    tick(t: number, px: number) {
      if (closed || t <= o.from || !(px > 0)) return;
      buf.push({ t, px });
      if (t > newestT) newestT = t;
    },
    /** Settle everything older than the lag. */
    step(newestT: number) { if (!closed) run(newestT - LAG_MS); },
    /** Round one's gate, as the client fixed it from its countdown. */
    start(at: number) { if (Number.isFinite(at)) game.dispatch({ kind: 'start', at }); },
    /**
     * A decision from the browser. Refused when it describes a moment the
     * ledger has already settled, or names a stake or leverage nobody offers.
     */
    decide(d: { t: number; kind: 'open' | 'stop'; dir?: Dir; stake?: number; lev?: number }):
      { ok: true } | { ok: false; reason: string } {
      if (closed) return { ok: false, reason: 'closed' };
      // Two kinds and no others: anything else used to be treated as an open,
      // with none of the checks below — an unbounded `dir` and a crash.
      if (d.kind !== 'open' && d.kind !== 'stop') return { ok: false, reason: 'bad decision' };
      if (typeof d.t !== 'number' || !Number.isFinite(d.t)) return { ok: false, reason: 'bad time' };
      if (d.t > newestT + MAX_AHEAD_MS) return { ok: false, reason: 'bad time' };
      if (queue.length >= MAX_QUEUE) return { ok: false, reason: 'too many decisions' };
      // Clamped, not refused: see MAX_LOOKBACK_MS.
      d = { ...d, t: Math.max(d.t, newestT - MAX_LOOKBACK_MS) };
      if (d.t < processedT) return { ok: false, reason: 'late' };
      if (d.kind === 'open') {
        if (d.dir !== 1 && d.dir !== -1) return { ok: false, reason: 'bad direction' };
        if (d.stake !== undefined && !stakeAllowed(cfg, d.stake)) return { ok: false, reason: 'bad stake' };
        if (d.lev !== undefined && !cfg.LEVERAGE_CHOICES?.includes(d.lev)) return { ok: false, reason: 'bad leverage' };
      }
      enqueue({ t: d.t, kind: d.kind, dir: d.dir, stake: d.stake, lev: d.lev });
      return { ok: true };
    },
    /**
     * The socket is gone. Settle everything buffered, then close any position
     * still open at the last price — a player who leaves is closed at the
     * market, not left exposed with nobody watching.
     */
    close() {
      if (closed) return;
      run(Infinity);
      while (queue.length) apply(queue.shift()!);
      if (game.state().position) { game.dispatch({ kind: 'stop' }); settle(); }
      // Pressed and not yet filled when the socket went: nothing was ever at risk.
      unreserve();
      closed = true;
    },
    /** Send the current balance, e.g. once on attach. */
    hello() { update(); },
    get openTrade() { return tradeId; },
  };
}

export type Ledger = ReturnType<typeof createLedger>;
