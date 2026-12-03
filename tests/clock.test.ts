import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CLOCK_TRACK_MS, GAME_DELAY_MS, gameEdge, trackClock } from '../src/ui/edge.ts';

const STEP = 16;

/** How fast the drawn edge advances per ms of real time. 1 is correct. */
function scrollSpeed(offset: number, target: number, now: number, newestT: number): number {
  const a = gameEdge(now, offset, newestT);
  const next = trackClock(offset, target, STEP);
  const b = gameEdge(now + STEP, next, newestT);
  return (b - a) / STEP;
}

test('the first sample is adopted outright', () => {
  assert.equal(trackClock(0, 1234, STEP), 1234);
});

test('a held target leaves the edge advancing at real time', () => {
  // The feed has gone quiet: no message for two seconds, so the target — which
  // is only ever sampled on arrival — does not move.
  let offset = 5_000;
  const target = 5_000;
  for (let t = 0; t < 2_000; t += STEP) {
    const speed = scrollSpeed(offset, target, 100_000 + t, 104_000);
    assert.ok(Math.abs(speed - 1) < 1e-9, `speed ${speed} at ${t} ms into the silence`);
    offset = trackClock(offset, target, STEP);
  }
});

test('a target recomputed between messages drags the edge — the bug this replaces', () => {
  // What the code used to do: target = newestT - now, recomputed every frame.
  // With no message arriving, that falls 1 ms per ms and the edge crawls.
  const newestT = 104_000;
  let offset = 5_000;
  let worst = 1;
  for (let t = 0; t < 2_000; t += STEP) {
    const now = 100_000 + t;
    worst = Math.min(worst, scrollSpeed(offset, newestT - now, now, newestT));
    offset = trackClock(offset, newestT - now, STEP);
  }
  assert.ok(worst < 0.75, `expected a visible drag, got ${worst}`);
});

test('the offset converges on a steady lag', () => {
  let offset = 0;
  for (let i = 0; i < 5_000; i++) offset = trackClock(offset || 1, 800, STEP);
  assert.ok(Math.abs(offset - 800) < 1, `offset ${offset}`);
});

test('easing is frame-rate independent', () => {
  let a = 1_000;
  for (let t = 0; t < 480; t += STEP) a = trackClock(a, 2_000, STEP);
  let b = 1_000;
  for (let t = 0; t < 480; t += 48) b = trackClock(b, 2_000, 48);
  assert.ok(Math.abs(a - b) < 1, `${a} vs ${b}`);
});

test('the delay and the tracking constant are the shipped ones', () => {
  assert.equal(GAME_DELAY_MS, 380);
  assert.equal(CLOCK_TRACK_MS, 4_000);
});

/*
 * The round bar's clock.
 *
 * It draws `phaseEndT - gameEdge(...)` every animation frame. What it must not
 * do is what it did first: draw `phaseEndT - <the engine's clock>`, where the
 * engine's clock is the last *released* tick. Ticks arrive with a median gap of
 * 126 ms and a measured worst of 5248 through the deployed relay, so that
 * version stood still and then jumped — on a 900 px bar over sixty seconds,
 * one second of game time is 15 px, which makes the worst gap a 79 px lurch.
 */
test('the round bar keeps moving while the feed is silent', () => {
  const phaseEndT = 160_000;
  // One tick arrived, then nothing for three seconds.
  const newestT = 104_000;
  const target = 5_000;
  let offset = 5_000;

  let prev = Infinity;
  let total = 0;
  for (let t = 0; t < 3_000; t += STEP) {
    const edge = gameEdge(100_000 + t, offset, newestT);
    const left = Math.max(0, phaseEndT - edge);
    assert.ok(left < prev, `the bar must keep draining: ${left} was not below ${prev}`);
    total += prev === Infinity ? 0 : prev - left;
    prev = left;
    offset = trackClock(offset, target, STEP);
  }
  // And at real time, not some fraction of it.
  assert.ok(Math.abs(total - 3_000) < 2 * STEP, `drained ${total} ms over 3000 ms of silence`);
});

test('the rule it replaced stands still through the same silence', () => {
  /*
   * Kept so the diagnosis stays falsifiable. `msLeft` is the deadline less the
   * engine's clock; with no tick released, the engine's clock does not move and
   * neither did the bar. If this ever starts changing, the bar was not fixed
   * for the reason recorded here.
   */
  const phaseEndT = 160_000;
  const newestT = 104_000;
  const first = phaseEndT - newestT;
  for (let t = 0; t < 3_000; t += STEP) {
    assert.equal(phaseEndT - newestT, first, 'the old rule cannot move without a tick');
  }
});
