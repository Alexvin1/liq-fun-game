import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { COUNTDOWN_FROM, countdownStep, countdownUrgency, startCountdownStep, startUrgency } from '../src/ui/countdown.ts';
import { CONFIG, PRACTICE } from '../src/engine/config.ts';

const round = (ms: number) => countdownStep('ROUND', ms, true);

test('the ticks land on the whole seconds the panel shows', () => {
  assert.equal(round(10_001), 0, 'a hair over the window is not yet counting');
  assert.equal(round(10_000), 10);
  assert.equal(round(9_999), 10);
  assert.equal(round(9_000), 9);
  assert.equal(round(8_999), 9);
  assert.equal(round(1_000), 1);
  assert.equal(round(1), 1);
  assert.equal(round(0), 0, 'at zero the round is over');
});

test('nothing counts outside a running round', () => {
  for (const phase of ['WARMUP', 'INTERMISSION', 'FINISHED'] as const) {
    assert.equal(countdownStep(phase, 3_000, true), 0, phase);
  }
});

test('practice has no countdown even inside the window', () => {
  assert.equal(countdownStep('ROUND', 3_000, false), 0);
});

test('a round produces exactly five ticks, in order, once each', () => {
  // Driven the way the publish loop drives it: many samples a second, latched
  // on the value changing.
  const fired: number[] = [];
  let last = 0;
  for (let ms = 14_000; ms >= 0; ms -= 40) {
    const step = countdownStep('ROUND', ms, true);
    if (step !== last) {
      last = step;
      if (step > 0) fired.push(step);
    }
  }
  assert.deepEqual(fired, [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.equal(fired.length, COUNTDOWN_FROM);
});

test('a sparse feed still fires every second exactly once', () => {
  // The clock advances on ticks, not on frames, and HYPE runs 6-12 a second.
  // At 150 ms between samples no second may be skipped or doubled.
  const fired: number[] = [];
  let last = 0;
  for (let ms = 12_000; ms >= 0; ms -= 150) {
    const step = countdownStep('ROUND', ms, true);
    if (step !== last) {
      last = step;
      if (step > 0) fired.push(step);
    }
  }
  assert.deepEqual(fired, [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
});

test('urgency runs 0 on the first tick to 1 on the last', () => {
  assert.equal(countdownUrgency(COUNTDOWN_FROM), 0);
  assert.equal(countdownUrgency(1), 1);
  // Monotone in between, so the pitch and level can only climb.
  let prev = -1;
  for (let step = COUNTDOWN_FROM; step >= 1; step--) {
    const u = countdownUrgency(step);
    assert.ok(u > prev, `urgency went backwards at ${step}`);
    prev = u;
  }
});

/*
 * The count into round one runs on the wall clock from the moment the screen
 * appears, so it is driven here the way the publish loop drives it: many
 * samples a second over the whole five seconds, latched on the value
 * changing. Both modes count the same five seconds.
 */
test('the start count is five digits on the wall clock, in both modes', () => {
  assert.equal(CONFIG.COUNTDOWN_MS, 5_000);
  assert.equal(PRACTICE.COUNTDOWN_MS, CONFIG.COUNTDOWN_MS);
  const seen: number[] = [];
  for (let elapsed = 0; elapsed <= 5_200; elapsed += 40) {
    const step = startCountdownStep('WARMUP', CONFIG.COUNTDOWN_MS - elapsed);
    if (step !== seen[seen.length - 1]) seen.push(step);
  }
  assert.deepEqual(seen, [5, 4, 3, 2, 1, 0]);
  assert.equal(startCountdownStep('WARMUP', 5_000), 5, 'the first digit is up at once');
  assert.equal(startCountdownStep('WARMUP', 1), 1);
  assert.equal(startCountdownStep('WARMUP', 0), 0, 'a slow feed leaves nothing drawn');
  assert.equal(startCountdownStep('WARMUP', -400), 0);
  for (const phase of ['ROUND', 'INTERMISSION', 'FINISHED'] as const) {
    assert.equal(startCountdownStep(phase, 3_000), 0, phase);
  }
});

test('the start count climbs from the first tick to the last', () => {
  assert.equal(startUrgency(5, 5), 0);
  assert.equal(startUrgency(1, 5), 1);
  let prev = -1;
  for (let step = 5; step >= 1; step--) {
    const u = startUrgency(step, 5);
    assert.ok(u > prev);
    prev = u;
  }
  assert.equal(startUrgency(1, 1), 1, 'a count of one is its own last tick');
});
