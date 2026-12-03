import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortAddress } from '../src/auth/address.ts';

test('four significant characters at each end, three dots between', () => {
  assert.equal(
    shortAddress('EGH2eXAWcRciQNNVec8DDGrwwjdKwTWL7PWfk6bo2q8H'),
    'EGH2...2q8H',
  );
});

test('0x is kept and does not eat two of the four', () => {
  /*
   * Every EVM address begins `0x`, so counting those would leave two
   * characters doing the identifying. Dropping the prefix instead would stop
   * it looking like an address at all.
   */
  assert.equal(
    shortAddress('0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1'),
    '0x2CA4...E1a1',
  );
  assert.equal(shortAddress('0X2CA450267ADB08Fda64ee815cFD83683ea7bE1a1'), '0X2CA4...E1a1');
});

test('something already short is left alone rather than dressed up', () => {
  // Shortening has to save something. `abcd...efgh` is longer than the string
  // it replaces, which is a format working against itself.
  assert.equal(shortAddress('abcdefgh'), 'abcdefgh');
  assert.equal(shortAddress('0xabcdefgh'), '0xabcdefgh');
  assert.equal(shortAddress(''), '');
  assert.equal(shortAddress('abcdefghijk'), 'abcdefghijk', 'eleven still gains nothing');
  assert.equal(shortAddress('abcdefghijkl'), 'abcd...ijkl', 'twelve is where it starts paying');
});

test('surrounding space does not become part of the address', () => {
  assert.equal(shortAddress('  0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1  '), '0x2CA4...E1a1');
});
