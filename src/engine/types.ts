export type Dir = 1 | -1;

export type Phase = 'WARMUP' | 'ROUND' | 'INTERMISSION' | 'FINISHED';

export type Position = {
  dir: Dir;
  pxEntry: number;
  tEntry: number;
  /** Barrier this position lives by, fixed when it opened. */
  b: number;
  /** Money committed, fixed when it opened: what a close multiplies by M. */
  stake: number;
  /** Current multiplier. */
  m: number;
  /** Best multiplier this position ever reached. For the counterfactual. */
  maxM: number;
  maxMT: number;
};

export type ClosedPosition = {
  dir: Dir;
  pxEntry: number;
  tEntry: number;
  tExit: number;
  mExit: number;
  maxM: number;
  maxMT: number;
  liquidated: boolean;
};

/**
 * Who declared the outage. Not decoration: there are several detectors, and
 * when a round is voided for no good reason the first question is which one
 * fired.
 */
export type VoidReason = 'tick-gap' | 'socket' | 'silence';

export type RoundResult = {
  index: number;
  b: number;
  leverage: number;
  sigma1: number;
  /** Total staked in the round: STAKE x entries. */
  staked: number;
  /** Total returned by closed positions: STAKE x M summed. Never negative. */
  returned: number;
  /** returned - staked. This one can be negative — that is the whole point. */
  pnl: number;
  /** Balance once the round was settled. */
  balanceAfter: number;
  entries: number;
  positions: ClosedPosition[];
  liquidated: boolean;
  voided: boolean;
  voidReason: VoidReason | null;
  /** How long the feed was silent according to the detector that fired. */
  voidGapMs: number;
  /** Best M your own positions reached — the optimal exit from your entry. */
  yourBestM: number;
  /** Best M reachable in the round at all. */
  bestM: number;
  bestDir: Dir | null;
  bestEntryT: number | null;
  bestExitT: number | null;
  /**
   * pnl / (STAKE * (bestM - 1)) — what you made against what one perfect entry
   * would have made. Negative when you lost money, which is honest.
   */
  efficiency: number;
};

/**
 * One-off events for sound and animation.
 *
 * A queue rather than a single field: on the last tick of a round a position
 * can be liquidated and close the round in the same dispatch, and a single
 * field would swallow the liquidation sound. The UI drains everything newer
 * than the last seq it handled.
 */
export type SignalKind =
  | 'liquidated' | 'locked' | 'opened' | 'ordered' | 'roundStart' | 'roundEnd' | 'voided';

export type Signal = {
  seq: number;
  kind: SignalKind;
  /** Money involved, where the event has an amount: what a stop banked. */
  value?: number;
  /**
   * Which way an `opened` went.
   *
   * Carried on the signal rather than read back off the state: a position can
   * be opened and liquidated inside one batch of ticks, and by the time the UI
   * walks the signals there is no position left to ask.
   */
  dir?: Dir;
  /**
   * The stake of the position the event belongs to — on `opened`, `locked`
   * and `liquidated`. Carried for the reason `dir` is: by the time the UI or
   * the relay's ledger reads the signal the position may be gone, and with a
   * stake chosen per entry it is the only way to know what was risked.
   */
  stake?: number;
};

export type PendingOrder =
  | { kind: 'open'; dir: Dir; fillAt: number }
  | { kind: 'stop'; fillAt: number };

export type GameState = {
  phase: Phase;
  /** The game clock is the last tick's t, never Date.now(). */
  now: number;
  px: number;
  sigma1: number;
  feedStalled: boolean;

  warmupLeftS: number;

  roundIndex: number;
  /** Until the end of the current phase, ms. */
  msLeft: number;
  /**
   * When the current phase ends, in game time.
   *
   * `msLeft` is this less the engine's clock, which is the last *released*
   * tick — so it only moves when one arrives, and on a quiet market that is a
   * step of up to five seconds. Anything drawing a countdown needs the
   * deadline itself, so it can subtract a smooth clock from it instead.
   */
  phaseEndT: number;
  b: number;
  leverage: number;

  position: Position | null;
  /**
   * Where the open position is liquidated — the barrier, or nearer under the
   * fee model's buffer. Published so the chart draws the line where the
   * position actually dies rather than working it out a second time.
   */
  liqPx: number | null;
  /** Share of the distance to the barrier: 1 just entered, 0 liquidated. */
  distance: number;
  /** What the open position would return right now: STAKE x M. */
  atRisk: number;
  /** The open position's stake, or the next entry's while flat. */
  stake: number;

  /** Money in hand. Staked money is already out of it. */
  balance: number;
  staked: number;
  returned: number;
  /** Profit or loss for the round so far, open position included at its mark. */
  roundPnl: number;
  entriesLeft: number;
  /**
   * Entries taken in this round.
   *
   * Published beside `entriesLeft` rather than instead of it: with no cap,
   * `entriesLeft` is a number nobody can read, but the rule still exists as a
   * config value and a mode may yet set one.
   */
  entriesUsed: number;
  cooldownLeftMs: number;
  /**
   * An order pressed but not yet filled — see `FILL_DELAY_MS`. The position
   * does not exist yet (for an open) or still does (for a close), and the
   * player has to be shown that something is happening, so it is published.
   */
  pending: PendingOrder | null;
  canOpen: boolean;
  blockReason: string | null;
  liquidatedThisRound: boolean;
  voided: boolean;
  voidReason: VoidReason | null;
  voidGapMs: number;

  rounds: RoundResult[];
  /** Ran out of money and cannot cover another stake. */
  eliminated: boolean;

  /** At most SIGNAL_LOG recent events, ascending by seq. */
  signals: Signal[];
};

export type GameInput =
  | { kind: 'tick'; t: number; px: number }
  | { kind: 'open'; dir: Dir }
  | { kind: 'stop' }
  /** Practice with `LEVERAGE_CHOICES`: the leverage for the next entry. */
  | { kind: 'leverage'; lev: number }
  /** With `STAKE_CHOICES`: the stake for the next entry. */
  | { kind: 'stake'; stake: number }
  /** The feed has been silent for ms — spot an outage before reconnecting. */
  | { kind: 'stall'; ms: number; reason: 'socket' | 'silence' }
  /** Practice only: the player decides the session is over. */
  | { kind: 'finish' }
  /**
   * Round one may not open before this game time. The browser sets it from
   * the countdown it is showing, the relay is told the same value, and both
   * engines then agree on which tick opens the round.
   */
  | { kind: 'start'; at: number }
  | { kind: 'reset' };
