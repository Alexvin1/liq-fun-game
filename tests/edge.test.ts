/**
 * The game edge decides what the engine has processed and what the chart
 * draws — one function so the two cannot disagree. These are the boundaries
 * that bit during development, kept as a regression net.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GAME_DELAY_MS, gameEdge } from '../src/ui/edge.ts';

/** Offset that places the feed clock `lag` ms ahead of `nowPerf`. */
const offsetFor = (nowPerf: number, newestT: number, lag: number) =>
  newestT + lag - nowPerf;

test('sits a delay behind the feed, leaving a tick on each side to interpolate', () => {
  const now = 5_000;
  const newestT = 1_700_000_000_000;
  // A tick that arrived half the delay after it was stamped. (It was a fixed
  // 300 ms, which stopped meaning "inside the delay" when the delay became 300.)
  const lag = GAME_DELAY_MS / 2;
  const edge = gameEdge(now, offsetFor(now, newestT, lag), newestT);
  assert.equal(edge, newestT - (GAME_DELAY_MS - lag));
  assert.ok(edge < newestT, 'must stay behind the newest tick');
});

test('carries on past the newest tick through a silence', () => {
  const now = 5_000;
  const newestT = 1_700_000_000_000;
  // Two seconds without a message. Holding the edge at the last tick froze the
  // whole picture, and measured gaps reach 2.9 s, so that was a regular event.
  const edge = gameEdge(now, offsetFor(now, newestT, 2_000), newestT);
  assert.equal(edge, newestT + (2_000 - GAME_DELAY_MS), 'the edge keeps moving');
  assert.ok(edge > newestT, 'and is allowed past the last message');
});

test('never falls far behind — a replay outruns the wall clock', () => {
  const now = 5_000;
  const newestT = 1_700_000_000_000;
  // Feed time has raced ahead by a minute while the offset still lags.
  const edge = gameEdge(now, offsetFor(now, newestT, -60_000), newestT);
  assert.equal(edge, newestT - GAME_DELAY_MS * 3);
});

test('advances with the clock, so the picture never stalls between ticks', () => {
  const newestT = 1_700_000_000_000;
  const offset = offsetFor(5_000, newestT, 300);
  const a = gameEdge(5_000, offset, newestT);
  const b = gameEdge(5_016, offset, newestT);
  assert.equal(b - a, 16, 'one frame of wall clock moves the edge one frame');
});

test('is monotonic in the newest tick', () => {
  const now = 5_000;
  const t0 = 1_700_000_000_000;
  const offset = offsetFor(now, t0, 300);
  assert.ok(gameEdge(now, offset, t0 + 500) >= gameEdge(now, offset, t0));
});
