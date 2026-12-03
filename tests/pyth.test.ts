import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { PYTH_FEEDS, PYTH_URLS } from '../server/pyth.ts';

/*
 * Magic numbers from somebody else's system, with no local way to check them.
 * A wrong id subscribes to a different asset and a wrong exponent moves the
 * decimal point — neither fails loudly, and both would be discovered as a
 * chart that looks wrong rather than as an error. Read from their public
 * symbols endpoint, `history.pyth-lazer.dourolabs.app/history/v1/symbols`.
 */
test('the feed ids are the ones the symbols endpoint gives', () => {
  assert.equal(PYTH_FEEDS.BTC!.id, 1);
  assert.equal(PYTH_FEEDS.HYPE!.id, 110);
});

test('both feeds publish with an exponent of -8', () => {
  // Measured against a real update: BTC came back as "7799956659151" while
  // the market was at $77,999.57, which is this exponent and no other.
  assert.equal(PYTH_FEEDS.BTC!.exponent, -8);
  assert.equal(PYTH_FEEDS.HYPE!.exponent, -8);
  assert.equal(Number('7799956659151') * 10 ** PYTH_FEEDS.BTC!.exponent, 77999.56659151);
});

test('all three endpoints are named', () => {
  // Their documentation asks for all three, so a deployment on their side
  // does not take the feed down. We rotate across them on reconnect.
  assert.equal(PYTH_URLS.length, 3);
  for (const u of PYTH_URLS) assert.match(u, /^wss:\/\/pyth-lazer-\d\.dourolabs\.app\/v1\/stream$/);
});
