import { test } from 'node:test';
import assert from 'node:assert/strict';

/*
 * Collecting is browser code, so the four browser things it touches are stood
 * up before it is imported: a clock, a frame scheduler this file drives by
 * hand, and the reduced-motion query.
 *
 * Driving the frames rather than waiting for them is the point. The run lasts
 * two seconds and its whole behaviour is *when* things happen, which a test
 * that slept would be measuring the sleep of.
 */
let now = 0;
const frames: ((t: number) => void)[] = [];
let reduced = false;

Object.assign(globalThis, {
  performance: { now: () => now },
  requestAnimationFrame: (cb: (t: number) => void) => frames.push(cb),
  cancelAnimationFrame: () => {},
  matchMedia: () => ({ matches: reduced }),
});

const { collect, COLLECT_MS } = await import('../src/ui/collect.ts');
const { coinsHeld, coinsShown, showCoins } = await import('../src/ui/coins.ts');

const silent = { tick: () => {}, done: () => {} };

/** Run the animation out to `to` ms, a frame every 16. */
function play(to: number) {
  let guard = 0;
  while (frames.length && guard++ < 10_000) {
    const cb = frames.shift()!;
    now = Math.min(now + 16, to);
    cb(now);
  }
}

function reset() {
  now = 0;
  frames.length = 0;
  reduced = false;
  showCoins(0);
}

test('the count lands exactly on the new total, once', () => {
  reset();
  let done = 0;
  const run = collect(1089, silent, null, () => { done++; });
  assert.equal(run.target, 1089);
  play(COLLECT_MS + 100);
  assert.equal(coinsShown(), 1089);
  assert.equal(done, 1);
});

test('it starts from whatever the corner already shows', () => {
  reset();
  showCoins(4000);
  const run = collect(250, silent, null, () => {});
  assert.equal(run.target, 4250, 'adds to the total rather than replacing it');
  play(COLLECT_MS + 100);
  assert.equal(coinsShown(), 4250);
});

test('the coins accelerate', () => {
  reset();
  const at: number[] = [];
  collect(1000, { tick: () => at.push(now), done: () => {} }, null, () => {});
  play(COLLECT_MS + 100);

  assert.ok(at.length >= 6, `expected a run of coins, got ${at.length}`);
  const gaps = at.slice(1).map((t, i) => t - at[i]);
  /*
   * Frames are 16 ms and the gaps at the end are shorter than that, so several
   * coins can land in one frame and read as a gap of zero. The claim is that
   * the run speeds up, so the first third is compared against the last rather
   * than asserting a monotonicity the frame rate cannot deliver.
   */
  const third = Math.max(1, Math.floor(gaps.length / 3));
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  assert.ok(
    mean(gaps.slice(-third)) < mean(gaps.slice(0, third)),
    `late gaps ${mean(gaps.slice(-third)).toFixed(0)}ms should beat early ${mean(gaps.slice(0, third)).toFixed(0)}ms`,
  );
});

test('each coin is told which one it is, so a run is not one sound repeated', () => {
  reset();
  const seen: number[] = [];
  collect(1000, { tick: (_p, i) => seen.push(i), done: () => {} }, null, () => {});
  play(COLLECT_MS + 100);
  assert.deepEqual(seen, seen.map((_, i) => i + 1), 'consecutive, from one, none skipped');
});

test('a small win gets fewer coins rather than the same number spread thinner', () => {
  reset();
  let few = 0;
  collect(60, { tick: () => { few++; }, done: () => {} }, null, () => {});
  play(COLLECT_MS + 100);

  reset();
  let many = 0;
  collect(5000, { tick: () => { many++; }, done: () => {} }, null, () => {});
  play(COLLECT_MS + 100);

  assert.ok(few < many, `${few} coins for a small win against ${many} for a large one`);
});

test('asked for less motion, it lands at once and still says so', () => {
  reset();
  reduced = true;
  let ticks = 0;
  let done = 0;
  collect(1089, { tick: () => { ticks++; }, done: () => { done++; } }, null, () => {});
  assert.equal(coinsShown(), 1089, 'lands without waiting for a frame');
  assert.equal(ticks, 0, 'no run of coins');
  assert.equal(done, 1, 'the moment still happens');
  assert.equal(frames.length, 0, 'nothing was scheduled');
});

test('the corner is held against the server for exactly the length of the run', () => {
  reset();
  assert.equal(coinsHeld(), false);
  collect(500, silent, null, () => {});
  assert.equal(coinsHeld(), true, 'held while collecting');
  play(COLLECT_MS + 100);
  assert.equal(coinsHeld(), false, 'released once it has landed');
});

test('leaving mid-run lands the total instead of freezing it halfway', () => {
  reset();
  const run = collect(800, silent, null, () => {});
  play(COLLECT_MS / 3);
  assert.ok(coinsShown()! < 800, 'still on its way');
  run.stop();
  assert.equal(coinsShown(), 800);
  assert.equal(coinsHeld(), false, 'the hold goes too, or the corner never updates again');
});
