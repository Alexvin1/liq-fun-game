import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { verifyToken } from '../server/identity.ts';

const jwt = (expS: number) =>
  ['x', Buffer.from(JSON.stringify({ exp: expS })).toString('base64url'), 'sig'].join('.');

test('a token Supabase vouched for is not asked about again until it expires', async () => {
  let calls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    calls++;
    return new Response(JSON.stringify({ id: 'u1', app_metadata: { provider: 'web3' }, identities: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    const opts = { url: 'https://example.supabase.co', anonKey: 'anon' };
    const live = jwt(Math.floor(Date.now() / 1000) + 3600);
    assert.equal((await verifyToken(live, opts))?.userId, 'u1');
    assert.equal((await verifyToken(live, opts))?.userId, 'u1');
    assert.equal(calls, 1, 'the second answer came from memory');
    // A token about to expire is not remembered at all.
    const dying = jwt(Math.floor(Date.now() / 1000) + 5);
    await verifyToken(dying, opts);
    await verifyToken(dying, opts);
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = real;
  }
});

test('a refusal is remembered for a minute, and junk never reaches Supabase', async () => {
  let calls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async () => { calls++; return new Response('no', { status: 401 }); }) as typeof fetch;
  try {
    const opts = { url: 'https://example.supabase.co', anonKey: 'anon' };
    const t = jwt(Math.floor(Date.now() / 1000) + 3600) + 'r';
    assert.equal(await verifyToken(t, opts), null);
    assert.equal(await verifyToken(t, opts), null);
    assert.equal(calls, 1, 'the second refusal came from memory');
    assert.equal(await verifyToken('not a token', opts), null);
    assert.equal(await verifyToken(jwt(Math.floor(Date.now() / 1000) - 60), opts), null, 'expired');
    assert.equal(calls, 1, 'neither junk nor an expired token was sent on');
  } finally {
    globalThis.fetch = real;
  }
});
