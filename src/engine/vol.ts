import { CONFIG } from './config.ts';

/**
 * Estimates σ₁ — the per-second volatility that sets the barrier.
 *
 * Two estimators, chosen by `CONFIG.SIGMA_MODE`:
 *
 * - `grid` takes the net move across each one-second bucket. Simple, and what
 *   the project used first. It sees only where the price *ended up*.
 * - `realised` sums the squared move of every tick inside the second. First
 *   passage against a barrier depends on the **path**, not the net
 *   displacement, and `grid` is blind to the difference: twice the messages
 *   means the price covers more ground within a second while the grid reports
 *   the same number. Measured on the two recordings, realised/grid is 2.37 on
 *   a 5.8 tick/s Sunday and 3.09 on an 8.6 tick/s Monday — a 1.30 ratio
 *   against the 1.37 by which the fitted `k` differed between those days.
 *
 * Both feed the same EWMA, so half-life, bias correction, warm-up and outage
 * debt behave identically either way.
 *
 * The grid takes the last price in each second. A second with no ticks yields
 * a zero return: the price did not move, which is more honest than
 * interpolating.
 *
 * We report the EWMA with a VOL_HALFLIFE_S half-life. A plain 300-second
 * window jitters too much and the barrier would jump between rounds. The flat
 * window is computed alongside it — calibration uses it for diagnostics and as
 * the warm-up criterion.
 */
export type VolState = {
  /** Second (floor(t/1000)) of the last closed grid bucket. */
  lastSec: number;
  lastSecPx: number;
  /** Previous tick's price, for the realised estimator. */
  lastPx: number;
  /** Squared tick returns accumulated inside the current second. */
  rvAcc: number;
  /** EWMA variance, before bias correction. */
  ewmaVar: number;
  /** λ^n — corrects the bias of a young EWMA. */
  bias: number;
  /** Ring buffer of the last VOL_WINDOW_S returns. */
  ring: Float64Array;
  ringLen: number;
  ringPos: number;
  /** How many grid seconds have been closed. */
  seconds: number;
  /**
   * Re-warm debt after an outage, in seconds of fresh data.
   *
   * An EWMA with a 60 s half-life does not "age" during an outage, it simply
   * freezes. Starting a round on a frozen estimate is dishonest, so a hole
   * demands as many fresh seconds as the hole lasted, capped at a full warm-up.
   */
  debt: number;
  started: boolean;
};

const LAMBDA = Math.pow(0.5, 1 / CONFIG.VOL_HALFLIFE_S);

export function createVolState(): VolState {
  return {
    lastSec: 0,
    lastSecPx: 0,
    lastPx: 0,
    rvAcc: 0,
    ewmaVar: 0,
    bias: 1,
    ring: new Float64Array(CONFIG.VOL_WINDOW_S),
    ringLen: 0,
    ringPos: 0,
    seconds: 0,
    debt: 0,
    started: false,
  };
}

function pushReturn(v: VolState, r: number): void {
  v.ewmaVar = LAMBDA * v.ewmaVar + (1 - LAMBDA) * r * r;
  v.bias *= LAMBDA;
  v.ring[v.ringPos] = r;
  v.ringPos = (v.ringPos + 1) % v.ring.length;
  if (v.ringLen < v.ring.length) v.ringLen += 1;
  v.seconds += 1;
  if (v.debt > 0) v.debt -= 1;
}

/**
 * Feed a tick in. Mutates the state — the engine owns it exclusively.
 *
 * A hole longer than CONFIG.FEED_GAP_VOID_MS is not filled with zeros; it
 * re-anchors the grid instead. The price lived its own life during the outage,
 * and zeros would understate σ, i.e. make the barrier tighter than the market
 * deserves.
 */
export function volPushTick(v: VolState, t: number, px: number, cfg = CONFIG): void {
  const sec = Math.floor(t / 1000);
  if (!v.started) {
    v.started = true;
    v.lastSec = sec;
    v.lastSecPx = px;
    v.lastPx = px;
    return;
  }
  const step = Math.log(px / v.lastPx);
  v.lastPx = px;
  if (sec === v.lastSec) {
    v.lastSecPx = px; // last price within the second
    v.rvAcc += step * step;
    return;
  }
  const gap = sec - v.lastSec;
  if (gap * 1000 > cfg.FEED_GAP_VOID_MS) {
    v.debt = Math.max(v.debt, Math.min(warmupSecondsFor(cfg), gap));
    v.lastSec = sec;
    v.lastSecPx = px;
    v.rvAcc = 0;
    return;
  }
  // Close the elapsed second and every second skipped between it and now. The
  // tick that crosses the boundary belongs to the second it closes.
  v.rvAcc += step * step;
  pushReturn(
    v,
    cfg.SIGMA_MODE === 'realised' ? Math.sqrt(v.rvAcc) : Math.log(px / v.lastSecPx),
  );
  v.rvAcc = 0;
  for (let i = 1; i < gap; i++) pushReturn(v, 0); // seconds without ticks
  v.lastSec = sec;
  v.lastSecPx = px;
}

/** σ₁ from the EWMA, bias corrected. This is the number that sets the barrier. */
export function volSigma(v: VolState): number {
  if (v.seconds === 0) return 0;
  const corr = 1 - v.bias;
  if (corr <= 0) return 0;
  return Math.sqrt(v.ewmaVar / corr);
}

/**
 * σ₁ over the flat 300 s window. Diagnostics only.
 *
 * Root mean square, not a mean-subtracted deviation. Returns have a mean of
 * about zero so the two agree there, but the realised estimator stores
 * magnitudes whose mean is emphatically not zero, and subtracting it would
 * understate σ by most of its value.
 */
export function volSigmaWindow(v: VolState): number {
  if (v.ringLen < 2) return 0;
  let acc = 0;
  for (let i = 0; i < v.ringLen; i++) acc += v.ring[i] * v.ring[i];
  return Math.sqrt(acc / v.ringLen);
}

/**
 * How long the game must watch the feed before it may start.
 *
 * The full warm-up exists to estimate σ honestly, because the barrier is set
 * from it. When `LEVERAGE_BY_ROUND` fixes the barrier there is nothing to
 * estimate, and making the player wait two minutes for a number that will not
 * be used is simply a toll. The short wait that remains proves the feed is
 * alive and gives the chart something to draw.
 */
export function warmupSecondsFor(cfg = CONFIG): number {
  return cfg.LEVERAGE_BY_ROUND ? cfg.WARMUP_S_SCHEDULED : cfg.WARMUP_S;
}

export function volReady(v: VolState, cfg = CONFIG): boolean {
  return v.seconds >= warmupSecondsFor(cfg) && v.debt <= 0;
}

/** Seconds still needed: initial warm-up, or re-warm after an outage. */
export function volWarmupLeftS(v: VolState, cfg = CONFIG): number {
  return Math.max(0, warmupSecondsFor(cfg) - v.seconds, v.debt);
}

/**
 * Distance to the barrier. Fixed when a round starts and never recomputed
 * inside it — otherwise the player cannot form a plan.
 */
export function barrierFor(sigma1: number, cfg = CONFIG, tTarget?: number): number {
  const raw = cfg.k * sigma1 * Math.sqrt(tTarget ?? cfg.T_TARGET);
  return Math.min(cfg.B_MAX, Math.max(cfg.B_MIN, raw));
}

/**
 * The barrier for a round: the schedule if there is one, the formula otherwise.
 *
 * `LEVERAGE_BY_ROUND` sets `b = 1/L` outright and ignores σ, `k` and the
 * clamps. Ignoring the clamps is deliberate: a schedule is a stated intention,
 * and silently returning 5000x where 10000x was asked for would be worse than
 * either. Ignoring σ is the whole point of it, and the whole cost — see the
 * note on the fixed barrier in CLAUDE.md.
 */
export function barrierForRound(sigma1: number, index: number, cfg = CONFIG): number {
  const lev = cfg.LEVERAGE_BY_ROUND?.[index];
  if (lev && lev > 0) return 1 / lev;
  return barrierFor(sigma1, cfg, targetForRound(index, cfg));
}

/** Target lifetime for a round: the curve if there is one, the flat value otherwise. */
export function targetForRound(index: number, cfg = CONFIG): number {
  return cfg.T_TARGET_BY_ROUND?.[index] ?? cfg.T_TARGET;
}

/**
 * Headline leverage for a round.
 *
 * A scheduled leverage is shown exactly as scheduled. `prettyLeverage` snaps
 * to a coarse ladder of round numbers, which is right when the barrier is a
 * continuous function of σ — nobody wants to read 4137x — and wrong when the
 * number was chosen deliberately: its ladder has no 7000 or 9000, so rounds
 * seven and nine of a 1000-to-10000 schedule displayed 6000x and 8000x.
 */
export function leverageForRound(b: number, index: number, cfg = CONFIG): number {
  const lev = cfg.LEVERAGE_BY_ROUND?.[index];
  if (lev && lev > 0) return lev;
  return prettyLeverage(b);
}

/** Headline leverage: 1/b, rounded down to a round number. */
export function prettyLeverage(b: number): number {
  const raw = 1 / b;
  // The scale runs to 25000x: in a quiet market the barrier is narrow, and
  // capping the display at 5000x would show the same number all session.
  const steps = [
    50, 75, 100, 150, 200, 250, 300, 400, 500, 600, 750, 800, 1000, 1250, 1500,
    2000, 2500, 3000, 4000, 5000, 6000, 7500, 8000, 10000, 12500, 15000, 20000, 25000,
  ];
  let best = steps[0];
  for (const s of steps) if (s <= raw) best = s;
  return best;
}
