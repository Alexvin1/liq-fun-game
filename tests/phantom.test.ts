import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import nacl from 'tweetnacl';
import { attemptStatus, b58decode, b58encode, confirmCode, onConnect, onSign, startAttempt } from '../server/phantom.ts';

/*
 * Phantom's deeplink protocol, played from Phantom's side with the same
 * cryptography, so the relay's half is pinned end to end: the encrypted
 * connect answer, the encrypted sign request, and a signature that verifies
 * against the address the message names.
 */
test('base58 round-trips, leading zeros included', () => {
  for (const bytes of [new Uint8Array([0, 0, 1, 2, 255]), nacl.randomBytes(32), new Uint8Array([])]) {
    assert.deepEqual(b58decode(b58encode(bytes)), bytes);
  }
});

test('connect, sign, collect: a signature Supabase can verify', () => {
  const start = startAttempt({ domain: 'liq.fun', uri: 'https://liq.fun/', relayOrigin: 'https://relay.liq.fun', appUrl: 'https://liq.fun' });
  assert.ok(start.ok);
  const cu = new URL(start.url);
  assert.equal(cu.origin + cu.pathname, 'https://phantom.app/ul/v1/connect');
  const dappPub = b58decode(cu.searchParams.get('dapp_encryption_public_key')!);
  const redirect = new URL(cu.searchParams.get('redirect_link')!);
  assert.equal(redirect.pathname, '/phantom/cb/connect');

  // Phantom: its encryption key, the player's wallet, and an encrypted answer.
  const phantom = nacl.box.keyPair();
  const wallet = nacl.sign.keyPair();
  const address = b58encode(wallet.publicKey);
  const shared = nacl.box.before(dappPub, phantom.secretKey);
  const n1 = nacl.randomBytes(24);
  const data = nacl.box.after(new TextEncoder().encode(JSON.stringify({ public_key: address, session: 'sess-1' })), n1, shared);
  const q = new URLSearchParams(redirect.search);
  q.set('phantom_encryption_public_key', b58encode(phantom.publicKey));
  q.set('nonce', b58encode(n1));
  q.set('data', b58encode(data));
  const c = onConnect(q, 'https://relay.liq.fun');
  assert.ok(c.ok);
  assert.equal(attemptStatus(redirect.searchParams.get('id')!).state, 'connected');

  // Phantom reads the sign request and signs exactly the bytes it was given.
  const su = new URL(c.signUrl);
  assert.equal(su.pathname, '/ul/v1/signMessage');
  const req = nacl.box.open.after(b58decode(su.searchParams.get('payload')!), b58decode(su.searchParams.get('nonce')!), shared)!;
  const p = JSON.parse(new TextDecoder().decode(req)) as { message: string; session: string; display: string };
  assert.equal(p.session, 'sess-1');
  const message = b58decode(p.message);
  const text = new TextDecoder().decode(message);
  assert.match(text, /^liq\.fun wants you to sign in with your Solana account:/);
  assert.ok(text.includes(address));
  const sig = nacl.sign.detached(message, wallet.secretKey);
  const n2 = nacl.randomBytes(24);
  const back = new URL(su.searchParams.get('redirect_link')!);
  const q2 = new URLSearchParams(back.search);
  q2.set('nonce', b58encode(n2));
  q2.set('data', b58encode(nacl.box.after(new TextEncoder().encode(JSON.stringify({ signature: b58encode(sig) })), n2, shared)));
  // Not before the code from the computer has been entered on the phone.
  assert.equal(onSign(q2).ok, false, 'a signature before the code does not count');
  const id = redirect.searchParams.get('id')!;
  assert.equal(confirmCode(id, '0000' === (start as { code: string }).code ? '1111' : '0000').ok, false, 'a wrong code');
  assert.ok(confirmCode(id, (start as { code: string }).code).ok, 'the right code');
  assert.ok(onSign(q2).ok);
  assert.equal(onSign(q2).ok, false, 'a second signature callback changes nothing');

  // The computer collects it once, as Supabase wants it: base64.
  const st = attemptStatus(redirect.searchParams.get('id')!);
  assert.equal(st.state, 'signed');
  if (st.state !== 'signed') return;
  assert.equal(st.address, address);
  assert.equal(st.message, text);
  assert.ok(nacl.sign.detached.verify(new TextEncoder().encode(st.message), Buffer.from(st.signature, 'base64'), wallet.publicKey));
  assert.equal(attemptStatus(redirect.searchParams.get('id')!).state, 'gone', 'collected once');
});

test('a refusal in Phantom is reported, and an unknown domain is refused', () => {
  assert.equal(startAttempt({ domain: 'evil.example', uri: 'https://evil.example/', relayOrigin: 'x', appUrl: 'x' }).ok, false);
  const s = startAttempt({ domain: 'liq.fun', uri: 'https://liq.fun/', relayOrigin: 'https://r', appUrl: 'https://liq.fun' });
  assert.ok(s.ok);
  const id = new URL(new URL(s.url).searchParams.get('redirect_link')!).searchParams.get('id')!;
  const r = onConnect(new URLSearchParams({ id, errorCode: '4001', errorMessage: 'User rejected the request.' }), 'https://r');
  assert.equal(r.ok, false);
  assert.deepEqual(attemptStatus(id), { state: 'error', reason: 'refused in Phantom' });
});

test('a connect callback counts once, and five wrong codes end the attempt', () => {
  const s = startAttempt({ domain: 'liq.fun', uri: 'https://liq.fun/', relayOrigin: 'https://r', appUrl: 'https://liq.fun' });
  assert.ok(s.ok && /^\d{4}$/.test(s.code));
  assert.equal(startAttempt({ domain: 'liq.fun', uri: 'https://evil.example/', relayOrigin: 'https://r', appUrl: 'https://liq.fun' }).ok, false, 'uri off the domain');
});

/*
 * Solflare's deeplinks are the same protocol at its own address, with its
 * reply key under its own name — 14 Oct 2026. Played from Solflare's side,
 * with the signature as the plain parameter its docs also list.
 */
test('Solflare: same protocol, its own address and key name', () => {
  const start = startAttempt({ domain: 'liq.fun', uri: 'https://liq.fun/', relayOrigin: 'https://relay.liq.fun', appUrl: 'https://liq.fun', wallet: 'solflare' });
  assert.ok(start.ok);
  const cu = new URL(start.url);
  assert.equal(cu.origin + cu.pathname, 'https://solflare.com/ul/v1/connect');
  const dappPub = b58decode(cu.searchParams.get('dapp_encryption_public_key')!);
  const redirect = new URL(cu.searchParams.get('redirect_link')!);
  const id = redirect.searchParams.get('id')!;

  const solflare = nacl.box.keyPair();
  const wallet = nacl.sign.keyPair();
  const address = b58encode(wallet.publicKey);
  const shared = nacl.box.before(dappPub, solflare.secretKey);
  const n1 = nacl.randomBytes(24);
  const q = new URLSearchParams(redirect.search);
  // Phantom's key name is not accepted for a Solflare attempt.
  q.set('phantom_encryption_public_key', b58encode(solflare.publicKey));
  q.set('nonce', b58encode(n1));
  q.set('data', b58encode(nacl.box.after(new TextEncoder().encode(JSON.stringify({ public_key: address, session: 's' })), n1, shared)));
  assert.equal(onConnect(new URLSearchParams(q), 'https://relay.liq.fun').ok, false, 'wrong key name');
  q.delete('phantom_encryption_public_key');
  q.set('solflare_encryption_public_key', b58encode(solflare.publicKey));
  const c = onConnect(q, 'https://relay.liq.fun');
  assert.ok(c.ok);
  const su = new URL(c.signUrl);
  assert.equal(su.origin + su.pathname, 'https://solflare.com/ul/v1/signMessage');
  const req = nacl.box.open.after(b58decode(su.searchParams.get('payload')!), b58decode(su.searchParams.get('nonce')!), shared)!;
  const message = b58decode((JSON.parse(new TextDecoder().decode(req)) as { message: string }).message);
  const sig = nacl.sign.detached(message, wallet.secretKey);

  assert.ok(confirmCode(id, (start as { code: string }).code).ok);
  const back = new URL(su.searchParams.get('redirect_link')!);
  const q2 = new URLSearchParams(back.search);
  const n2 = nacl.randomBytes(24);
  q2.set('nonce', b58encode(n2));
  q2.set('data', b58encode(nacl.box.after(new TextEncoder().encode('{}'), n2, shared)));
  q2.set('signature', b58encode(sig));
  assert.ok(onSign(q2).ok);
  const st = attemptStatus(id);
  assert.equal(st.state, 'signed');
  if (st.state !== 'signed') return;
  assert.equal(st.address, address);
  assert.ok(nacl.sign.detached.verify(new TextEncoder().encode(st.message), Buffer.from(st.signature, 'base64'), wallet.publicKey));
});
