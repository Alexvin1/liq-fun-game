import assert from 'node:assert/strict';
import { createGame, type Game } from '../src/engine/game.ts';
import { CONFIG as LIVE, type Config } from '../src/engine/config.ts';

// These tests are about the mark, the barrier, the bell and the referee, not
// about when an order fills, so they pin the fill to the press. The delayed
// fill has tests of its own in fill.test.ts.
export const CONFIG: Config = { ...LIVE, FILL_DELAY_MS: 0 };
import { warmupSecondsFor } from '../src/engine/vol.ts';

export const T0 = 1_700_000_000_000;
export const PX0 = 100_000;

/** Ticks every 100 ms at the given price. Returns the last tick time. */
export function feed(g: Game, fromT: number, seconds: number, px: (i: number) => number): number {
  const n = Math.round(seconds * 10);
  let t = fromT;
  for (let i = 0; i < n; i++) {
    t = fromT + i * 100;
    g.dispatch({ kind: 'tick', t, px: px(i) });
  }
  return t;
}

/**
 * Warm up at a constant price: σ = 0, so b hits the lower clamp and equals
 * exactly CONFIG.B_MIN. That gives barrier tests an exact number to work with.
 */
export function warmedGame(px = PX0, cfg?: Config): { g: Game; t: number } {
  const g = createGame({ computeCounterfactual: false, cfg: cfg ?? CONFIG });
  // Only as long as the warm-up actually asks for. Feeding the full WARMUP_S
  // once the tournament's scheduled barrier shortened it would run several
  // whole rounds before the helper even returned.
  const t = feed(g, T0, warmupSecondsFor(cfg ?? CONFIG) + 2, () => px);
  return { g, t: t + 100 };
}

/** Feeds ticks from now up to, but not including, endT. */
export function feedUntil(g: Game, endT: number, px: (t: number) => number, step = 100): number {
  let now = g.state().now;
  while (now + step < endT) {
    now += step;
    g.dispatch({ kind: 'tick', t: now, px: px(now) });
  }
  return now;
}

export function roundEndT(g: Game): number {
  return g.state().now + g.state().msLeft;
}

/**
 * Floating-point equality for money and multipliers.
 *
 * `PX0 * (1 + b)` then back out through `1 + pnl/b` does not land on a round
 * number for every `b` — it did for the old clamped barrier and stopped doing
 * so the moment a leverage ladder gave each round its own. Exact equality was
 * never the right assertion here.
 */
export function near(actual: number, expected: number, msg?: string, eps = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= eps * Math.max(1, Math.abs(expected)),
    `${msg ?? 'value'}: expected ~${expected}, got ${actual}`,
  );
}
