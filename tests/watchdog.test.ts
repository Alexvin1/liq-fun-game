import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLEEP_FACTOR, feedWarning, watchdogStep } from '../src/ui/watchdog.ts';

const T = 1_000_000;
const base = {
  now: T,
  lastCheck: T - 250,
  intervalMs: 250,
  hidden: false,
  lastTickWall: T - 100,
  downSince: null as number | null,
  thresholdMs: 2000,
};

test('nothing fires under normal conditions', () => {
  const v = watchdogStep(base);
  assert.equal(v.resetClocks, false);
  assert.equal(v.voidOutageMs, null);
  assert.equal(v.silentMs, 100);
});

test('REGRESSION: long silence on a live socket does not void the round', () => {
  // Exactly the case that used to void rounds for no reason.
  const v = watchdogStep({ ...base, lastTickWall: T - 40_000 });
  assert.equal(v.voidOutageMs, null, 'silence alone is not an outage');
  assert.equal(v.silentMs, 40_000, 'but it must still be displayed');
});

test('a hidden tab resets the counters and punishes nobody', () => {
  const v = watchdogStep({ ...base, hidden: true, lastTickWall: T - 60_000 });
  assert.equal(v.resetClocks, true);
  assert.equal(v.silentMs, 0);
  assert.equal(v.voidOutageMs, null);
});

test('an overslept timer is read as a sleeping tab, not as an outage', () => {
  const v = watchdogStep({
    ...base,
    lastCheck: T - 250 * SLEEP_FACTOR - 1,
    lastTickWall: T - 60_000,
    downSince: T - 60_000,
  });
  assert.equal(v.resetClocks, true);
  assert.equal(v.voidOutageMs, null, 'even a real drop is not counted until we are awake');
});

test('a socket drop longer than the threshold voids the round', () => {
  const v = watchdogStep({ ...base, downSince: T - 2500 });
  assert.equal(v.voidOutageMs, 2500);
});

test('a brief socket drop is survived silently', () => {
  const v = watchdogStep({ ...base, downSince: T - 1500 });
  assert.equal(v.voidOutageMs, null);
});

test('before the first tick, silence is zero', () => {
  const v = watchdogStep({ ...base, lastTickWall: 0 });
  assert.equal(v.silentMs, 0);
  assert.equal(v.voidOutageMs, null);
});

/*
 * The feed warning. Split from the watchdog because it answers a different
 * question — whether to interrupt the player, not whether a round was harmed —
 * and because the phone made it obvious the old grounds were wrong.
 */

test('a quiet market is not a warning when the link is proven alive', () => {
  // Nine seconds without a price, but a heartbeat two seconds ago. `bbo` only
  // fires when the top of book changes, so this is a still market and nothing
  // has been missed.
  assert.equal(
    feedWarning({
      priceSilentMs: 9_000,
      linkQuietMs: 2_000,
      downMs: null,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    null,
  );
});

test('the link going quiet is a warning even while prices are flowing', () => {
  // Contrived, since a quote is itself proof of life — the point is that the
  // rule reads the link and nothing else once a beat exists.
  assert.deepEqual(
    feedWarning({
      priceSilentMs: 0,
      linkQuietMs: 9_000,
      downMs: null,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    { kind: 'link', ms: 9_000 },
  );
});

test('one missed heartbeat is not enough to cry wolf', () => {
  // The relay beats every 5 s, so 6 s of silence is a single missed beat and
  // may be jitter. The threshold clears it deliberately.
  assert.equal(
    feedWarning({
      priceSilentMs: 6_000,
      linkQuietMs: 6_000,
      downMs: null,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    null,
  );
});

test('with no heartbeat to listen for, price silence is all there is', () => {
  // A direct exchange socket. The old rule stands there because it is the best
  // evidence available, not because it is good evidence.
  assert.deepEqual(
    feedWarning({
      priceSilentMs: 5_000,
      linkQuietMs: null,
      downMs: null,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    { kind: 'price', ms: 5_000 },
  );
  assert.equal(
    feedWarning({
      priceSilentMs: 3_000,
      linkQuietMs: null,
      downMs: null,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    null,
  );
});

test('a dropped socket is reported as reconnecting, at once and over silence', () => {
  /*
   * The report that produced this: "gone quiet for 26s". The link watchdog
   * gives up at 15 s and retries once a second, so everything past that was
   * reconnection nobody was told about, under a banner still saying it would
   * reconnect if the feed did not come back.
   *
   * A `close` event is the browser telling us, where silence is us concluding
   * something from an absence — so it wins, and it needs no threshold to
   * become likely first.
   */
  assert.deepEqual(
    feedWarning({
      priceSilentMs: 0,
      linkQuietMs: 0,
      downMs: 200,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    { kind: 'down', ms: 200 },
    'no threshold: down is a fact from the moment it is true',
  );

  // And it outranks both inferences rather than racing them.
  assert.deepEqual(
    feedWarning({
      priceSilentMs: 30_000,
      linkQuietMs: 26_000,
      downMs: 11_000,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    { kind: 'down', ms: 11_000 },
  );

  // A healthy socket leaves the link rule exactly as it was.
  assert.deepEqual(
    feedWarning({
      priceSilentMs: 0,
      linkQuietMs: 9_000,
      downMs: null,
      priceThresholdMs: 4_000,
      linkThresholdMs: 8_000,
    }),
    { kind: 'link', ms: 9_000 },
  );
});

test('the measured worst gap on a quiet market would no longer warn', () => {
  /*
   * Measured through the deployed relay on 29 Aug 2026, 240 s, 4.35 quotes/s:
   * median gap 127 ms, p99 1623, worst 3240 — and zero gaps over 4 s from this
   * laptop. A phone adds its own last-mile jitter, which is what carried it
   * over the 4 s line and put the banner on screen. Under the new rule the
   * size of the gap is irrelevant; only the heartbeat is.
   */
  for (const gap of [3_240, 8_000, 33_200]) {
    assert.equal(
      feedWarning({
        priceSilentMs: gap,
        linkQuietMs: 1_000,
        downMs: null,
        priceThresholdMs: 4_000,
        linkThresholdMs: 8_000,
      }),
      null,
      `a ${gap} ms quiet stretch must not warn while the link beats`,
    );
  }
});
