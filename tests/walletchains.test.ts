import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import {
  ROBINHOOD_CHAIN, ROBINHOOD_WALLET_ID, chainsForWallet,
} from '../src/ui/walletchains.ts';

const ALL = [{ id: 'base' }, { id: 'arbitrum' }, { id: ROBINHOOD_CHAIN }];
const ids = (cs: { id: string }[]) => cs.map((c) => c.id);

test('Robinhood Wallet is offered its own chain and nothing else', () => {
  assert.deepEqual(ids(chainsForWallet(ROBINHOOD_WALLET_ID, ALL)), [ROBINHOOD_CHAIN]);
});

test('every other wallet loses Robinhood Chain', () => {
  assert.deepEqual(ids(chainsForWallet('metamask-id', ALL)), ['base', 'arbitrum']);
});

test('an unknown wallet keeps everything', () => {
  // Hiding a chain somebody holds money on leaves them unable to pay; showing
  // one they hold nothing on costs nothing, since the row disables itself.
  assert.deepEqual(ids(chainsForWallet(null, ALL)), ['base', 'arbitrum', ROBINHOOD_CHAIN]);
  assert.deepEqual(ids(chainsForWallet(undefined, ALL)), ['base', 'arbitrum', ROBINHOOD_CHAIN]);
});

test('narrowing to nothing gives the whole list back', () => {
  // A Robinhood player on a relay that does not offer the chain would
  // otherwise get an empty panel and no way to pay at all.
  const without = [{ id: 'base' }, { id: 'arbitrum' }];
  assert.deepEqual(ids(chainsForWallet(ROBINHOOD_WALLET_ID, without)), ['base', 'arbitrum']);
});

test('the list is never the caller’s array', () => {
  const out = chainsForWallet(null, ALL);
  out.push({ id: 'x' });
  assert.equal(ALL.length, 3);
});
