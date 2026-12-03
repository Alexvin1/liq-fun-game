import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { START_WINDOW_MS, acceptDecision, acceptStart, createSession, decisionsOf } from '../server/session.ts';

const open = (seq: number, t: number, dir: 1 | -1 = 1) =>
  ({ type: 'decision', seq, kind: 'open', dir, t }) as const;
const stop = (seq: number, t: number) => ({ type: 'decision', seq, kind: 'stop', t }) as const;

test('a decision is recorded with both times: the player\'s and the server\'s', () => {
  const s = createSession('id', 1_000, 5_000);
  assert.deepEqual(acceptDecision(s, open(0, 2_000), 5_400), { ok: true });
  assert.equal(s.decisions.length, 1);
  assert.equal(s.decisions[0].t, 2_000, 'game time, as the player sent it');
  assert.equal(s.decisions[0].arrivedAt, 5_400, 'and when it actually landed');
  // The scorer must not see the transport fields.
  assert.deepEqual(decisionsOf(s), [{ t: 2_000, kind: 'open', dir: 1 }]);
});

test('a resend after a reconnect is not counted twice', () => {
  const s = createSession('id', 0, 0);
  assert.equal(acceptDecision(s, open(7, 1_000), 10).ok, true);
  const again = acceptDecision(s, open(7, 1_000), 900);
  assert.equal(again.ok, false);
  assert.equal(again.ok === false && again.reason, 'duplicate');
  assert.equal(s.decisions.length, 1, 'and the first one stands');
});

test('a different decision on a used seq does not overwrite the first', () => {
  const s = createSession('id', 0, 0);
  acceptDecision(s, open(3, 1_000, 1), 10);
  // Same seq, opposite direction: a client bug or an attempt to rewrite.
  assert.equal(acceptDecision(s, open(3, 1_000, -1), 20).ok, false);
  const first = s.decisions[0];
  assert.equal(first.kind, 'open');
  assert.equal(first.kind === 'open' ? first.dir : null, 1);
});

test('a decision before the session origin is refused', () => {
  // The tape starts at `from`; anything earlier cannot be priced from it.
  const s = createSession('id', 5_000, 0);
  const r = acceptDecision(s, open(0, 4_999), 10);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, 'before the session');
  assert.equal(acceptDecision(s, open(1, 5_000), 10).ok, true, 'the origin itself is in');
});

test('malformed decisions are refused, each for its own reason', () => {
  const s = createSession('id', 0, 0);
  const why = (m: Parameters<typeof acceptDecision>[1]) => {
    const r = acceptDecision(s, m, 0);
    return r.ok ? 'accepted' : r.reason;
  };
  assert.equal(why({ ...open(0, 1), t: Number.NaN }), 'bad time');
  assert.equal(why({ ...open(0, 1), seq: -1 }), 'bad seq');
  assert.equal(why({ ...open(0, 1), seq: 1.5 }), 'bad seq');
  assert.equal(why({ type: 'decision', seq: 0, kind: 'open', t: 1 }), 'bad direction');
  assert.equal(why(stop(0, 1)), 'accepted', 'a stop needs no direction');
});

test('a closed session accepts nothing more', () => {
  const s = createSession('id', 0, 0);
  s.closedAt = 100;
  const r = acceptDecision(s, open(0, 1_000), 200);
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, 'session closed');
});

/*
 * Round one's start: once, before any decision, and near the origin. The
 * bound is what stops a client placing the round boundaries with hindsight;
 * "once" is what stops it moving them after seeing how the first one went.
 */
test('a start is taken once, before any decision, inside the window', () => {
  const s = createSession('id', 1_000, 5_000);
  assert.equal(s.startAt, null, 'the first tick, until the client says otherwise');
  assert.deepEqual(acceptStart(s, 4_000), { ok: true });
  assert.equal(s.startAt, 4_000);
  const again = acceptStart(s, 6_000);
  assert.equal(again.ok === false && again.reason, 'already started');
  assert.equal(s.startAt, 4_000, 'and the first one stands');
});

test('a start is refused outside the window, before the origin, and after a decision', () => {
  const why = (from: number, at: number, first?: () => void) => {
    const s = createSession('id', from, 0);
    first?.call(null);
    const r = acceptStart(s, at);
    return r.ok ? 'ok' : r.reason;
  };
  assert.equal(why(1_000, 999), 'before the session');
  assert.equal(why(1_000, 1_000), 'ok', 'the origin itself is allowed');
  assert.equal(why(1_000, 1_000 + START_WINDOW_MS), 'ok', 'the edge of the window is allowed');
  assert.equal(why(1_000, 1_001 + START_WINDOW_MS), 'too late');
  assert.equal(why(1_000, Number.NaN), 'bad time');

  const s = createSession('id', 1_000, 0);
  acceptDecision(s, open(0, 2_000), 10);
  const r = acceptStart(s, 3_000);
  assert.equal(r.ok === false && r.reason, 'after a decision');

  const closed = createSession('id', 1_000, 0);
  closed.closedAt = 9_000;
  const c = acceptStart(closed, 2_000);
  assert.equal(c.ok === false && c.reason, 'session closed');
});
