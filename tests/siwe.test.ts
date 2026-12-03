import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SOLANA_CHAIN_ID, buildSiweMessage, siweNonce, STATEMENT } from '../src/auth/siwe.ts';

const BASE = {
  domain: 'liq.fun',
  uri: 'https://liq.fun/',
  address: '0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1',
  nonce: 'k3n9vv2q8wz1p4ab',
  issuedAt: '2026-08-30T12:00:00.000Z',
  chainId: '8453',
} as const;

test('the first line is the one Supabase parses, exactly', () => {
  /*
   * Not a style question. The server rejects a message whose opening line does
   * not end in this precise phrase, per chain — it is a wire format that reads
   * like a sentence, and rewording it is how sign-in breaks silently.
   */
  const evm = buildSiweMessage({ ...BASE, chain: 'ethereum' });
  assert.equal(
    evm.split('\n')[0],
    'liq.fun wants you to sign in with your Ethereum account:',
  );
  const sol = buildSiweMessage({
    ...BASE, chain: 'solana', chainId: SOLANA_CHAIN_ID,
    address: 'EGH2eXAWcRciQNNVec8DDGrwwjdKwTWL7PWfk6bo2q8H',
  });
  assert.equal(
    sol.split('\n')[0],
    'liq.fun wants you to sign in with your Solana account:',
  );
});

test('the address is its own second line, and the fields follow the standard', () => {
  const lines = buildSiweMessage({ ...BASE, chain: 'ethereum' }).split('\n');
  assert.equal(lines[1], BASE.address);
  assert.equal(lines[2], '', 'a blank line before the statement');
  assert.equal(lines[3], STATEMENT);
  assert.equal(lines[4], '', 'and one after it');
  assert.deepEqual(lines.slice(5), [
    'URI: https://liq.fun/',
    'Version: 1',
    'Chain ID: 8453',
    'Nonce: k3n9vv2q8wz1p4ab',
    'Issued At: 2026-08-30T12:00:00.000Z',
  ]);
});

test('the statement promises nothing is spent', () => {
  /*
   * The one line the player actually reads in the wallet popup. Signing costs
   * no gas and moves no money, and saying so is what stops a first-timer
   * refusing out of caution — which is the likeliest way to lose them.
   */
  assert.match(STATEMENT, /does not authorise any transaction/);
});

test('the nonce is long enough for the standard and uses its alphabet', () => {
  // EIP-4361 asks for at least eight alphanumeric characters.
  const n = siweNonce((k) => new Uint8Array(k).fill(7));
  assert.equal(n.length, 16);
  assert.match(n, /^[a-z0-9]{16}$/);

  // Every byte value must land inside the alphabet, not just the tidy ones.
  const spread = siweNonce((k) => Uint8Array.from({ length: k }, (_, i) => i * 17 % 256));
  assert.match(spread, /^[a-z0-9]{16}$/);
});

test("Solana's chain id is the one the server accepts, not the one the spec suggests", () => {
  /*
   * Established by asking the real endpoint, not by reading: `mainnet`,
   * `mainnet-beta`, `devnet`, `101` and the CAIP-2 genesis-hash form are all
   * refused with `siws: Chain ID is not valid`. Only this passes, and it is
   * what comes back in the identity as `network`.
   *
   * Pinned because it is a magic string with no local way to check it — the
   * next person to "tidy" it into `mainnet` would break every Solana sign-in
   * and get no complaint from the compiler.
   */
  assert.equal(SOLANA_CHAIN_ID, 'solana:mainnet');
  assert.match(
    buildSiweMessage({ ...BASE, chain: 'solana', chainId: SOLANA_CHAIN_ID }),
    /^Chain ID: solana:mainnet$/m,
  );
});
