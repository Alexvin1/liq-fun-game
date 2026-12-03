import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { toBase58 } from '../src/auth/base58.ts';

const bytes = (...b: number[]) => Uint8Array.from(b);

test('nothing encodes to nothing', () => {
  // The bug the first version of this had: `digits` seeded with a zero, so an
  // empty input came out as `1` — a valid-looking string standing for no bytes.
  assert.equal(toBase58(bytes()), '');
});

test('the known vectors', () => {
  assert.equal(toBase58(new TextEncoder().encode('hello world')), 'StV1DL6CwTryKyV');
  assert.equal(toBase58(bytes(0x61)), '2g');
  assert.equal(toBase58(bytes(0x62, 0x62, 0x62)), 'a3gV');
  assert.equal(toBase58(bytes(0x63, 0x63, 0x63)), 'aPEr');
});

test('leading zero bytes are ones, not nothing', () => {
  // They carry no quantity, so the arithmetic loses them — and a Solana
  // message routinely starts with one. Dropping them changes the bytes the
  // wallet is asked about.
  assert.equal(toBase58(bytes(0x00)), '1');
  assert.equal(toBase58(bytes(0x00, 0x00)), '11');
  assert.equal(toBase58(bytes(0x00, 0x61)), '12g');
  assert.equal(toBase58(bytes(0x00, 0x00, 0x00, 0x61)), '1112g');
});

test('the alphabet has no character that can be misread', () => {
  const all = toBase58(Uint8Array.from({ length: 256 }, (_, i) => (i + 1) % 256));
  for (const c of '0OIl') assert.ok(!all.includes(c), `${c} must not appear`);
});

test('a long run round-trips through a reference decode', () => {
  // No decoder ships, so the check is against arithmetic done the other way.
  const src = Uint8Array.from({ length: 64 }, (_, i) => (i * 37 + 11) % 256);
  const s = toBase58(src);
  let n = 0n;
  for (const c of s) {
    const d = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c);
    assert.ok(d >= 0);
    n = n * 58n + BigInt(d);
  }
  let expect = 0n;
  for (const b of src) expect = expect * 256n + BigInt(b);
  assert.equal(n, expect);
});
