import { CONFIG, stakeAllowed, type Config } from './config.ts';
import { bestAchievable } from './counterfactual.ts';
import { liqDistance, payoutMultiple } from './fees.ts';
import {
  barrierFor,
  createVolState,
  leverageForRound,
  prettyLeverage,
  volPushTick,
  volReady,
  volSigma,
  volWarmupLeftS,
  barrierForRound,
  type VolState,
} from './vol.ts';
import type {
  ClosedPosition,
  Dir,
  GameInput,
  GameState,
  PendingOrder,
  Phase,
  Position,
  RoundResult,
  Signal,
  SignalKind,
  VoidReason,
} from './types.ts';

/** Rounding allowance on the liquidation check. See where it is used. */
const LIQ_EPS = 1e-9;

/** How many recent events we keep for the UI. It never needs more than a frame. */
const SIGNAL_LOG = 8;

export type GameOptions = {
  cfg?: Config;
  /** The counterfactual costs O(n²) per round; calibration does not need it. */
  computeCounterfactual?: boolean;
  /**
   * Round one opens on the first tick at or after this game time, once the
   * warm-up is satisfied. `null` means the first tick. The referee passes the
   * value the client sent; the client dispatches `start` instead.
   */
  startAt?: number | null;
};

/** Internal state. Exported only for calibration and tests. */
export type EngineInternals = {
  cfg: Config;
  computeCf: boolean;
  vol: VolState;

  phase: Phase;
  /** See `GameOptions.startAt`. */
  startAt: number | null;
  now: number;
  px: number;
  lastTickT: number;
  stalledMs: number;

  roundIndex: number;
  phaseEndT: number;
  b: number;
  leverage: number;
  roundSigma: number;

  position: Position | null;
  balance: number;
  /** Balance at the moment the round started — a void rolls back to it. */
  balanceAtRoundStart: number;
  staked: number;
  returned: number;
  entriesUsed: number;
  cooldownUntil: number;
  liquidatedThisRound: boolean;
  voided: boolean;
  voidReason: VoidReason | null;
  voidGapMs: number;
  closed: ClosedPosition[];
  /** Pressed and not yet filled. See `Config.FILL_DELAY_MS`. */
  pending: PendingOrder | null;

  pathT: number[];
  pathPx: number[];

  rounds: RoundResult[];
  eliminated: boolean;

  signalSeq: number;
  signals: Signal[];
};

export type Game = {
  dispatch(input: GameInput): void;
  state(): GameState;
  /** Debug access for tests and calibration. */
  raw(): EngineInternals;
};

export function createGame(opts: GameOptions = {}): Game {
  const cfg = opts.cfg ?? CONFIG;
  const s: EngineInternals = fresh(cfg, opts.computeCounterfactual ?? true);
  s.startAt = opts.startAt ?? null;
  // The player's pick for the next entry, where the config offers one. Kept
  // outside `s` so a reset keeps it: it is a preference, not session state.
  let chosenLev: number | null = null;
  // The same for the stake, where the config offers a choice of one.
  let chosenStake: number | null = null;
  const nextStake = () => ((cfg.STAKE_RANGE || cfg.STAKE_CHOICES) && chosenStake ? chosenStake : cfg.STAKE);
  // The smallest stake the config allows: the line below which a bank is out.
  const minStake = cfg.STAKE_RANGE ? cfg.STAKE_RANGE[0]
    : cfg.STAKE_CHOICES ? Math.min(...cfg.STAKE_CHOICES) : cfg.STAKE;
  // The barrier a position opened now would get.
  const entryBarrier = () => (cfg.LEVERAGE_CHOICES && chosenLev
    ? 1 / chosenLev
    : barrierForRound(volSigma(s.vol), s.roundIndex, cfg));

  // ---- phase transitions ---------------------------------------------------

  const startRound = (index: number) => {
    s.roundIndex = index;
    s.phase = 'ROUND';
    s.phaseEndT = s.now + cfg.ROUND_MS;
    s.roundSigma = volSigma(s.vol);
    s.b = barrierForRound(s.roundSigma, index, cfg);
    s.leverage = leverageForRound(s.b, index, cfg);
    s.position = null;
    s.balanceAtRoundStart = s.balance;
    s.staked = 0;
    s.returned = 0;
    s.entriesUsed = 0;
    s.cooldownUntil = 0;
    s.liquidatedThisRound = false;
    s.voided = false;
    s.voidReason = null;
    s.voidGapMs = 0;
    s.closed = [];
    s.pending = null;
    s.pathT = [];
    s.pathPx = [];
    emit('roundStart');
  };

  const endRound = (voided: boolean, reason: VoidReason | null = null, gapMs = 0) => {
    if (voided) {
      s.voided = true;
      s.voidReason = reason;
      s.voidGapMs = gapMs;
    }

    if (s.position) {
      if (s.voided) {
        s.position = null;
      } else {
        // Closed at the bell, and it signals exactly as a voluntary close
        // does: the money came back the same way, so the player gets the same
        // figure and the same sound rather than the position quietly
        // evaporating between rounds.
        const stake = s.position.stake;
        const banked = stake * s.position.m;
        closePosition(false);
        emit('locked', banked, undefined, stake);
      }
    }
    // An order still in flight dies with the round. An open had taken no stake
    // yet, so nothing is owed; a close is superseded by the bell, which has
    // just settled the position anyway.
    s.pending = null;
    if (s.voided) {
      // A void is not the player's fault, so it must not cost them money:
      // the whole round is rolled back, stakes included.
      s.balance = s.balanceAtRoundStart;
      s.staked = 0;
      s.returned = 0;
    }

    const cf =
      s.computeCf && !s.voided
        ? bestAchievable(s.pathT, s.pathPx, s.b)
        : { bestM: 1, bestDir: null, bestEntryT: null, bestExitT: null };

    /*
     * The best *exit* taken, not the best moment that passed.
     *
     * This was `maxM` — the highest multiple a position ever touched, whether
     * or not the player took it — under a label reading `your best exit`. So
     * the panel showed a number nobody had banked, next to `best achievable`,
     * and the comparison measured what the market offered against what the
     * market offered. Reported, and the label was right all along: what
     * belongs beside the achievable maximum is the decision that was actually
     * made. A liquidation exits at 0 and counts as the 0 it was.
     */
    let yourBestM = 0;
    for (const p of s.closed) yourBestM = Math.max(yourBestM, p.mExit);

    const result: RoundResult = {
      index: s.roundIndex,
      b: s.b,
      leverage: s.leverage,
      sigma1: s.roundSigma,
      staked: s.staked,
      returned: s.returned,
      pnl: s.returned - s.staked,
      balanceAfter: s.balance,
      entries: s.entriesUsed,
      positions: s.closed,
      liquidated: s.liquidatedThisRound,
      voided: s.voided,
      voidReason: s.voidReason,
      voidGapMs: s.voidGapMs,
      yourBestM,
      bestM: cf.bestM,
      bestDir: cf.bestDir,
      bestEntryT: cf.bestEntryT,
      bestExitT: cf.bestExitT,
      /*
       * The share of the upside those entries could have taken, 0 to 1.
       *
       * The denominator counts the entries actually made: `bestAchievable`
       * returns the best *single* entry-and-exit in the round, so a player who
       * took three shots could have made three times it, and dividing by one
       * of them compared unlike things. That is how the column produced −115%
       * — three stakes lost against what one perfect trade would have earned —
       * and how three good entries could read as more than 100%.
       *
       * A round that did not profit is 0%: none of the upside was taken. What
       * the loss *was* is the P&L column's job, and it says so in red.
       */
      efficiency:
        cf.bestM > 1 && s.entriesUsed > 0
          ? Math.max(0, s.returned - s.staked) /
            (s.entriesUsed * cfg.STAKE * (cf.bestM - 1))
          : 0,
    };
    s.rounds.push(result);

    emit(s.voided ? 'voided' : 'roundEnd');

    // Out of money is the other way a session ends, and it can happen early.
    if (s.balance < minStake) {
      s.eliminated = true;
      s.phase = 'FINISHED';
      s.phaseEndT = s.now;
    } else if (s.roundIndex + 1 >= cfg.ROUNDS) {
      s.phase = 'FINISHED';
      s.phaseEndT = s.now;
    } else {
      s.phase = 'INTERMISSION';
      s.phaseEndT = s.now + cfg.INTERMISSION_MS;
    }
  };

  // ---- position -------------------------------------------------------------

  const closePosition = (liquidated: boolean) => {
    const p = s.position;
    if (!p) return;
    const m = liquidated ? 0 : p.m;
    s.closed.push({
      dir: p.dir,
      pxEntry: p.pxEntry,
      tEntry: p.tEntry,
      tExit: s.now,
      mExit: m,
      maxM: p.maxM,
      maxMT: p.maxMT,
      liquidated,
    });
    // A liquidation returns nothing; the stake left the balance on entry.
    const back = liquidated ? 0 : p.stake * m;
    s.returned += back;
    s.balance += back;
    s.position = null;
  };

  const emit = (kind: SignalKind, value?: number, dir?: Dir, stake?: number) => {
    s.signalSeq += 1;
    s.signals.push({ seq: s.signalSeq, kind, value, dir, ...(stake === undefined ? {} : { stake }) });
    if (s.signals.length > SIGNAL_LOG) s.signals.splice(0, s.signals.length - SIGNAL_LOG);
  };

  // ---- tick -------------------------------------------------------------------

  const onTick = (t: number, px: number) => {
    const prevT = s.lastTickT;
    const gap = prevT > 0 ? t - prevT : 0;
    // Captured before `s.px` is overwritten below: the void rule needs to know
    // how far the price moved *across* the hole, not where it landed.
    const prevPx = s.px;

    s.lastTickT = t;
    s.stalledMs = 0;
    s.now = t;
    s.px = px;
    volPushTick(s.vol, t, px, cfg);

    if (s.phase === 'WARMUP') {
      // The count into round one: not before `startAt`, whatever the vol
      // state says. The tick that clears it opens the round.
      if (volReady(s.vol, cfg) && (s.startAt === null || t >= s.startAt)) startRound(0);
      return;
    }

    if (s.phase === 'ROUND') {
      /*
       * A hole voids the round only if the price moved across it.
       *
       * The gap is spotted on the first tick after the silence, and no
       * interpolation is done. Duration alone used to be the whole test, and
       * it cannot tell a dead feed from a still market: `bbo` fires when the
       * top of book changes, so no message means no movement, and a round
       * through a quiet stretch was correctly marked from beginning to end.
       * Voiding it took the player's round away for nothing — reported as the
       * notice appearing constantly.
       *
       * What is worth voiding is a *jump* across the hole, where a position
       * could have been liquidated and un-liquidated unseen. Measured against
       * the round's own barrier, which is the distance this game is about.
       */
      if (gap > cfg.FEED_GAP_VOID_MS) {
        const moved = prevPx > 0 ? Math.abs(px - prevPx) / prevPx : 0;
        if (moved > s.b * cfg.FEED_GAP_VOID_JUMP) {
          endRound(true, 'tick-gap', gap);
          return;
        }
      }
      if (s.computeCf) {
        s.pathT.push(t);
        s.pathPx.push(px);
      }

      // A pending open fills on this tick if its moment has come. Before the
      // mark, so the position starts here at exactly M = 1.
      if (s.pending?.kind === 'open' && t >= s.pending.fillAt) {
        const { dir } = s.pending;
        s.pending = null;
        fillOpen(dir);
      }

      if (s.position) {
        const p = s.position;
        // The payout itself, net of any fee model, so the bar, the close and
        // the liquidation all read one number. Plain game: 1 + move / b.
        p.m = payoutMultiple((p.dir * (px - p.pxEntry)) / p.pxEntry, p.b, cfg.FEES);
        // A payout cap closes the position the moment it is reached, at the
        // cap: the most the house can pay on one position is then known in
        // advance. Off unless the config sets one.
        if (cfg.PAYOUT_CAP && p.m >= cfg.PAYOUT_CAP) {
          p.m = cfg.PAYOUT_CAP;
          if (p.m > p.maxM) { p.maxM = p.m; p.maxMT = t; }
          s.pending = null;
          fillStop();
        }
      }
      if (s.position) {
        const p = s.position;
        if (p.m > p.maxM) {
          p.maxM = p.m;
          p.maxMT = t;
        }
        // The threshold is exactly M <= 0, and it is checked before the round
        // ends: a liquidation on the final second is still a liquidation.
        // Not `<= 0`: a tick exactly on the liquidation price must liquidate,
        // and with the fee model's buffer the arithmetic lands it at 2e-16
        // rather than 0 — enough to keep a dead position alive. A billionth
        // of the distance is far below any price step the feed can produce.
        if (p.m <= LIQ_EPS) {
          const stake = p.stake;
          closePosition(true);
          s.liquidatedThisRound = true;
          // The same cooldown a voluntary close gets. In tournament the
          // lockout hides it, but practice has no lockout, and without this
          // the next entry could be opened before the eye has left the last
          // one — which is exactly the impulse re-entry the cooldown exists
          // to block.
          s.cooldownUntil = s.now + cfg.COOLDOWN_MS;
          // A close still in flight loses to the barrier: the price got there
          // first. That is what a real order with latency does too.
          s.pending = null;
          emit('liquidated', undefined, p.dir, stake);
        }
      }

      // A pending close fills after the mark, so liquidation on this same
      // tick wins — the close would have executed at a price past the barrier.
      if (s.pending?.kind === 'stop' && t >= s.pending.fillAt) {
        s.pending = null;
        fillStop();
      }

      if (s.now >= s.phaseEndT) endRound(false);
      return;
    }

    if (s.phase === 'INTERMISSION' && s.now >= s.phaseEndT) {
      // If σ has not re-warmed after an outage, wait. A barrier built on a
      // frozen volatility estimate is worse than a few extra seconds of pause.
      if (volReady(s.vol, cfg)) startRound(s.roundIndex + 1);
    }
  };

  // ---- input ------------------------------------------------------------------

  const blockReason = (): string | null => {
    if (s.phase !== 'ROUND') return 'no round in progress';
    if (s.voided) return 'round voided';
    if (s.pending) return s.pending.kind === 'open' ? 'opening' : 'closing';
    if (s.position) return 'position already open';
    if (s.liquidatedThisRound && s.cfg.LOCKOUT_AFTER_LIQUIDATION) {
      return 'liquidated — no entries left this round';
    }
    if (s.entriesUsed >= s.cfg.MAX_ENTRIES) return 'out of entries';
    if (s.now < s.cooldownUntil) return 'cooldown';
    if (s.balance < nextStake()) return 'not enough balance for a stake';
    if (s.px <= 0) return 'no price yet';
    return null;
  };

  /*
   * A press and a fill are two moments.
   *
   * The press is checked against the rules as they stand and announced at once
   * (`ordered`), so the sound and the button answer the finger. The fill
   * happens on the first tick at or after the press plus `FILL_DELAY_MS`, at
   * that tick's price — the true price at the moment of the press, which the
   * chart, running a second behind, reaches then. With the delay at 0 the two
   * coincide and nothing about the old behaviour changes.
   *
   * The referee replays decisions through this same engine at the timestamps
   * the browser sent, so it fills them on the same tick by construction.
   */
  const onOpen = (dir: Dir) => {
    // A direction is +1 or −1 and nothing else: it multiplies the move.
    if (dir !== 1 && dir !== -1) return;
    if (blockReason() !== null) return;
    emit('ordered', undefined, dir);
    const delay = cfg.ENTRY_FILL_DELAY_MS ?? cfg.FILL_DELAY_MS;
    if (delay > 0) {
      s.pending = { kind: 'open', dir, fillAt: s.now + delay };
      return;
    }
    fillOpen(dir);
  };

  const fillOpen = (dir: Dir) => {
    // Re-checked rather than trusted from the press: the round can have ended
    // or been voided in the second between, and a stake must not be taken for
    // a position that could not exist.
    if (s.phase !== 'ROUND' || s.voided || s.position) return;
    const stake = nextStake();
    if (s.now >= s.phaseEndT || s.balance < stake) return;
    s.balance -= stake;
    s.staked += stake;
    // In practice the barrier belongs to the position, not to the round.
    const b = cfg.BARRIER_AT_ENTRY ? entryBarrier() : s.b;
    if (cfg.BARRIER_AT_ENTRY) {
      s.b = b;
      s.leverage = cfg.LEVERAGE_CHOICES ? Math.round(1 / b) : leverageForRound(b, s.roundIndex, cfg);
    }
    s.position = {
      dir,
      pxEntry: s.px,
      tEntry: s.now,
      b,
      stake,
      m: 1,
      maxM: 1,
      maxMT: s.now,
    };
    s.entriesUsed += 1;
    emit('opened', undefined, dir, stake);
  };

  const onStop = () => {
    if (!s.position || s.phase !== 'ROUND' || s.voided || s.pending) return;
    emit('ordered');
    if (cfg.FILL_DELAY_MS > 0) {
      s.pending = { kind: 'stop', fillAt: s.now + cfg.FILL_DELAY_MS };
      return;
    }
    fillStop();
  };

  const fillStop = () => {
    if (!s.position) return;
    const stake = s.position.stake;
    const banked = stake * s.position.m;
    const dir = s.position.dir;
    closePosition(false);
    s.cooldownUntil = s.now + cfg.COOLDOWN_MS;
    emit('locked', banked, dir, stake);
  };

  const onStall = (ms: number, reason: 'socket' | 'silence') => {
    s.stalledMs = ms;
    if (ms > cfg.FEED_GAP_VOID_MS && s.phase === 'ROUND' && !s.voided) {
      endRound(true, reason, ms);
    }
  };

  // ---- snapshot ---------------------------------------------------------------

  const snapshot = (): GameState => {
    const p = s.position;
    const distance = p ? Math.min(1, Math.max(0, p.m)) : 1;
    // Outside a round we show the barrier a round would get if it started now:
    // b and L must be known to the player BEFORE the start. Inside a round we
    // return the frozen value — that one is the law for those 60 seconds.
    const liveSigma = volSigma(s.vol);
    // Outside a round, preview the barrier the *next* round would get.
    const nextIndex = s.phase === 'INTERMISSION' ? s.roundIndex + 1 : s.roundIndex;
    const live = barrierForRound(liveSigma, nextIndex, cfg);
    const b =
      p ? p.b
      : cfg.BARRIER_AT_ENTRY ? entryBarrier()
      : s.phase === 'ROUND' ? s.b
      : live;
    return {
      phase: s.phase,
      now: s.now,
      px: s.px,
      sigma1: s.phase === 'ROUND' ? s.roundSigma : liveSigma,
      feedStalled: s.stalledMs > cfg.FEED_GAP_VOID_MS,
      warmupLeftS: volWarmupLeftS(s.vol, cfg),
      roundIndex: s.roundIndex,
      msLeft:
        s.phase === 'ROUND' || s.phase === 'INTERMISSION'
          ? Math.max(0, s.phaseEndT - s.now)
          : 0,
      phaseEndT: s.phaseEndT,
      b,
      // With a choice the barrier is exactly 1/L, so the leverage is read back
      // from it: the position's own while one is open, the pick while flat.
      leverage: cfg.LEVERAGE_CHOICES ? Math.round(1 / b) : leverageForRound(b, s.roundIndex, cfg),
      position: p ? { ...p } : null,
      distance,
      atRisk: p ? p.stake * Math.max(0, p.m) : 0,
      stake: p ? p.stake : nextStake(),
      balance: s.balance,
      staked: s.staked,
      returned: s.returned,
      // The open position is marked to its current multiplier, so the figure
      // the player sees is what they would walk away with right now.
      roundPnl: s.returned + (p ? p.stake * Math.max(0, p.m) : 0) - s.staked,
      entriesLeft: Math.max(0, cfg.MAX_ENTRIES - s.entriesUsed),
      entriesUsed: s.entriesUsed,
      cooldownLeftMs: Math.max(0, s.cooldownUntil - s.now),
      liqPx: p ? p.pxEntry * (1 - p.dir * liqDistance(p.b, cfg.FEES)) : null,
      pending: s.pending,
      canOpen: blockReason() === null,
      blockReason: blockReason(),
      liquidatedThisRound: s.liquidatedThisRound,
      voided: s.voided,
      voidReason: s.voidReason,
      voidGapMs: s.voidGapMs,
      rounds: s.rounds,
      eliminated: s.eliminated,
      // A copy: a snapshot must not mutate under whoever is holding it.
      signals: s.signals.slice(),
    };
  };

  return {
    dispatch(input: GameInput) {
      switch (input.kind) {
        case 'tick':
          onTick(input.t, input.px);
          break;
        case 'open':
          onOpen(input.dir);
          break;
        case 'stop':
          onStop();
          break;
        case 'stake':
          // Only a stake the config offers, for the reason a leverage is.
          if (stakeAllowed(cfg, input.stake)) chosenStake = input.stake;
          break;
        case 'leverage':
          // Only a leverage the config offers; anything else is ignored, so a
          // stale stored pick cannot set a barrier nobody chose.
          if (cfg.LEVERAGE_CHOICES?.includes(input.lev)) chosenLev = input.lev;
          break;
        case 'stall':
          onStall(input.ms, input.reason);
          break;
        case 'start':
          // Only meaningful before round one; afterwards it is a no-op rather
          // than an error, because a late `start` from a reconnect is not a
          // reason to do anything.
          if (s.phase === 'WARMUP' && Number.isFinite(input.at)) s.startAt = input.at;
          break;
        case 'finish':
          // Practice ends when the player says so; an open position is
          // settled at the last tick, exactly like a round ending.
          if (s.phase === 'ROUND' || s.phase === 'INTERMISSION') endRound(false);
          s.phase = 'FINISHED';
          s.phaseEndT = s.now;
          break;
        case 'reset': {
          // Keep the volatility estimate: the feed ran the whole time, and
          // there is no reason to make the player sit through warm-up twice.
          const keep = { vol: s.vol, now: s.now, px: s.px, lastTickT: s.lastTickT };
          Object.assign(s, fresh(cfg, s.computeCf), keep);
          break;
        }
      }
    },
    state: snapshot,
    raw: () => s,
  };
}

function fresh(cfg: Config, computeCf: boolean): EngineInternals {
  return {
    cfg,
    computeCf,
    vol: createVolState(),
    phase: 'WARMUP',
    startAt: null,
    now: 0,
    px: 0,
    lastTickT: 0,
    stalledMs: 0,
    roundIndex: 0,
    phaseEndT: 0,
    b: barrierFor(0, cfg),
    leverage: prettyLeverage(barrierFor(0, cfg)),
    roundSigma: 0,
    position: null,
    balance: cfg.BANK_START,
    balanceAtRoundStart: cfg.BANK_START,
    staked: 0,
    returned: 0,
    entriesUsed: 0,
    cooldownUntil: 0,
    liquidatedThisRound: false,
    voided: false,
    voidReason: null,
    voidGapMs: 0,
    closed: [],
    pending: null,
    pathT: [],
    pathPx: [],
    rounds: [],
    eliminated: false,
    signalSeq: 0,
    signals: [],
  };
}
