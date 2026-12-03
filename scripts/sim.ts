/**
 * Runs a bot over a recorded tape through the real game engine.
 *
 * There is no separate price model here: calibration and the game run the very
 * same src/engine, otherwise the fitted numbers mean nothing.
 */
import { createGame, type EngineInternals } from '../src/engine/game.ts';
import { CONFIG, type Config } from '../src/engine/config.ts';
import type { Dir, RoundResult } from '../src/engine/types.ts';
import type { Tick } from '../src/feed/types.ts';
import { iterateTape } from '../src/feed/ReplayFeed.ts';
import type { Tape } from '../src/feed/tape.ts';

export type Rng = () => number;

/** mulberry32 — short and deterministic; reproducibility beats quality here. */
export function mulberry32(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type BotApi = {
  open(dir: Dir): void;
  stop(): void;
};

export type BotInstance = {
  /** Called on every tick inside a round. */
  onTick(r: EngineInternals, api: BotApi, rng: Rng): void;
};

export type Bot = {
  name: string;
  note: string;
  create(): BotInstance;
};

export type Lifetime = { seconds: number; liquidated: boolean };

export type SessionResult = {
  /** Final balance. This is the score now. */
  balance: number;
  /** balance - BANK_START. */
  pnl: number;
  eliminated: boolean;
  rounds: RoundResult[];
  lifetimes: Lifetime[];
  /** How many rounds reached the end without an open position being liquidated. */
  survived: number;
  entries: number;
};

const cleanCache = new WeakMap<Tape, Tick[]>();

/** The sanitizer runs once per tape — it is deterministic. */
export function cleanTicks(tape: Tape): Tick[] {
  let c = cleanCache.get(tape);
  if (!c) {
    c = [...iterateTape(tape)];
    cleanCache.set(tape, c);
  }
  return c;
}

/** Seconds of tape needed for one full session, warm-up included. */
export function sessionSpanS(cfg: Config = CONFIG): number {
  return (
    cfg.WARMUP_S +
    (cfg.ROUNDS * cfg.ROUND_MS + (cfg.ROUNDS - 1) * cfg.INTERMISSION_MS) / 1000 +
    5
  );
}

export function runSession(
  tape: Tape,
  startSec: number,
  bot: Bot,
  rng: Rng,
  cfg: Config = CONFIG,
): SessionResult {
  const ticks = cleanTicks(tape);
  const g = createGame({ cfg, computeCounterfactual: false });
  const inst = bot.create();
  const r = g.raw();
  const api: BotApi = {
    open: (dir) => g.dispatch({ kind: 'open', dir }),
    stop: () => g.dispatch({ kind: 'stop' }),
  };

  const t0 = ticks.length ? ticks[0].t + startSec * 1000 : 0;
  let i = 0;
  while (i < ticks.length && ticks[i].t < t0) i += 1;

  for (; i < ticks.length; i++) {
    g.dispatch({ kind: 'tick', t: ticks[i].t, px: ticks[i].px });
    if (r.phase === 'ROUND') inst.onTick(r, api, rng);
    else if (r.phase === 'FINISHED') break;
  }

  const lifetimes: Lifetime[] = [];
  let entries = 0;
  let survived = 0;
  for (const round of r.rounds) {
    entries += round.entries;
    if (!round.liquidated) survived += 1;
    for (const p of round.positions) {
      lifetimes.push({
        seconds: (p.tExit - p.tEntry) / 1000,
        liquidated: p.liquidated,
      });
    }
  }

  return {
    balance: r.balance,
    pnl: r.balance - cfg.BANK_START,
    eliminated: r.eliminated,
    rounds: r.rounds,
    lifetimes,
    survived,
    entries,
    // An unfinished session (tape ran out) is filtered by the caller via rounds.length.
  };
}

// --- statistics ----------------------------------------------------------------

export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
  const varr = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (Math.max(1, xs.length - 1));
  return {
    n: xs.length,
    mean,
    sd: Math.sqrt(varr),
    p10: quantile(s, 0.1),
    median: quantile(s, 0.5),
    p90: quantile(s, 0.9),
    max: s[s.length - 1] ?? NaN,
  };
}

// --- pure first passage ----------------------------------------------------------

import { barrierFor, createVolState, volPushTick, volReady, volSigma } from '../src/engine/vol.ts';

export type Passage = { seconds: number; liquidated: boolean; b: number; sigma: number };

/**
 * Time from entry to touching the barrier, not truncated by the round end.
 *
 * This is exactly the quantity T_TARGET aims at: first passage of distance b.
 * In the game it is additionally clipped by the 60-second round, but k must
 * not be fitted to the clipped median — that one depends on when in the round
 * we chose to enter, not on the market.
 */
export function firstPassage(
  tape: Tape,
  cfg: Config,
  count: number,
  rng: Rng,
  capS = 300,
): Passage[] {
  const ticks = cleanTicks(tape);
  const n = ticks.length;

  // σ at every tick — one pass with the same estimator the game uses.
  const sigmaAt = new Float64Array(n);
  const ready = new Uint8Array(n);
  const v = createVolState();
  for (let i = 0; i < n; i++) {
    volPushTick(v, ticks[i].t, ticks[i].px, cfg);
    sigmaAt[i] = volSigma(v);
    ready[i] = volReady(v) ? 1 : 0;
  }

  // Entries are only allowed where a full capS window remains afterwards:
  // otherwise a position "survives" merely because the tape ran out, and the
  // median drifts downwards for no reason.
  const tEnd = ticks[n - 1].t;
  const eligible: number[] = [];
  for (let i = 0; i < n; i++) {
    if (ready[i] && (tEnd - ticks[i].t) / 1000 >= capS) eligible.push(i);
  }
  if (!eligible.length) return [];

  const out: Passage[] = [];
  for (let s = 0; s < count; s++) {
    const i = eligible[Math.floor(rng() * eligible.length)];
    const dir = rng() < 0.5 ? 1 : -1;
    const b = barrierFor(sigmaAt[i], cfg);
    const pxE = ticks[i].px;
    const tE = ticks[i].t;
    let seconds = capS;
    let liquidated = false;
    for (let j = i + 1; j < n; j++) {
      const dt = (ticks[j].t - tE) / 1000;
      if (dt > capS) break;
      if ((dir * (ticks[j].px - pxE)) / pxE <= -b) {
        seconds = dt;
        liquidated = true;
        break;
      }
      seconds = dt;
    }
    out.push({ seconds, liquidated, b, sigma: sigmaAt[i] });
  }
  return out;
}
