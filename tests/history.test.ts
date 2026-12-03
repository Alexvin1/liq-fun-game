import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { History } from '../server/history.ts';

const q = (t: number, px = 80) => ({ t, bidPx: px, bidSz: 1, askPx: px + 0.001, askSz: 1 });

test('keeps a window measured in time, not in ticks', () => {
  const h = new History(1_000);
  for (let t = 0; t <= 3_000; t += 100) h.push(q(t));
  const all = h.all();
  // The lower edge is inclusive: a tick exactly `windowMs` old is still in.
  assert.equal(all[0].t, 2_000, 'the oldest kept tick is the window edge itself');
  assert.equal(all.at(-1)!.t, 3_000);
  // Time, not count: the same window holds ten ticks at 10 Hz and eighty at 80.
  const fast = new History(1_000);
  for (let t = 0; t <= 3_000; t += 12.5) fast.push(q(t));
  assert.ok(fast.size > all.length * 5, `expected many more ticks, got ${fast.size}`);
  assert.ok(fast.all()[0].t >= 2_000);
});

test('a quiet market keeps whatever little there is', () => {
  const h = new History(1_000);
  h.push(q(0));
  h.push(q(10_000)); // ten seconds of silence
  assert.equal(h.size, 1, 'the old one falls out of the window');
  assert.equal(h.newest?.t, 10_000);
});

test('since() answers a reconnect from where the client left off', () => {
  const h = new History(60_000);
  for (let t = 0; t <= 1_000; t += 100) h.push(q(t));
  assert.deepEqual(h.since(700).map((x) => x.t), [700, 800, 900, 1_000]);
  assert.equal(h.since(2_000).length, 0);
  assert.equal(h.since(0).length, 11);
});

test('the backing array is compacted, so a long run does not grow without bound', () => {
  const h = new History(1_000);
  // Ten minutes at 10 Hz. Without compaction the array holds every tick ever.
  for (let t = 0; t <= 600_000; t += 100) h.push(q(t));
  assert.ok(h.size <= 11, `window holds ${h.size}`);
  // Reach past the public surface deliberately: the invariant under test is
  // that the dead head is reclaimed, which nothing else can observe.
  const internal = h as unknown as { q: unknown[] };
  assert.ok(internal.q.length < 200, `backing array grew to ${internal.q.length}`);
});

test('an empty history has no newest', () => {
  assert.equal(new History(1_000).newest, null);
  assert.equal(new History(1_000).size, 0);
  assert.deepEqual(new History(1_000).all(), []);
});
