import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { openStore } from '../server/store.ts';

/*
 * Withdrawals move real money out, so the store's half is pinned on its own:
 * nothing leaves without the limits passing and the credit being debited in
 * the same breath, and a credit comes back only once, only for a send that
 * provably never left.
 */
const L = { minMicro: 5e6, maxMicro: 100e6, dailyMicro: 150e6, globalDailyMicro: 300e6 };

function setup(creditUsd: number, id = 'p1') {
  const s = openStore(':memory:');
  s.upsertPlayer(id, 'web3', id, null);
  s.refundEntry(id, creditUsd * 1e6);
  return s;
}
const ask = (s: ReturnType<typeof setup>, usd: number, id = 'p1') =>
  s.requestWithdrawal({ playerId: id, chain: 'solana', address: 'Addr', amountMicro: usd * 1e6, ...L });

test('a withdrawal debits the credit and queues one row', () => {
  const s = setup(50);
  const r = ask(s, 20);
  assert.ok(r.ok);
  assert.equal(s.creditOf('p1'), 30e6);
  const w = s.claimWithdrawal()!;
  assert.equal(w.amountMicro, 20e6);
  assert.equal(w.address, 'Addr');
  assert.equal(s.claimWithdrawal(), null, 'claimed once, so sent once');
});

test('limits refuse before anything moves', () => {
  const s = setup(1000);
  assert.deepEqual(ask(s, 4), { ok: false, reason: 'the minimum is 5 USDC' });
  assert.deepEqual(ask(s, 101), { ok: false, reason: 'the most per withdrawal is 100 USDC' });
  assert.ok(ask(s, 100).ok);
  assert.deepEqual(ask(s, 60), { ok: false, reason: 'that is over the daily limit of 150 USDC' });
  assert.equal(s.creditOf('p1'), 900e6, 'only the accepted one was debited');
  assert.equal(s.withdrawLeft('p1', L.dailyMicro), 50e6);
});

test('the relay-wide daily limit holds across players', () => {
  const s = setup(1000, 'a');
  s.upsertPlayer('b', 'web3', 'b', null); s.refundEntry('b', 1000e6);
  s.upsertPlayer('c', 'web3', 'c', null); s.refundEntry('c', 1000e6);
  assert.ok(ask(s, 100, 'a').ok && ask(s, 100, 'b').ok && ask(s, 100, 'c').ok);
  assert.deepEqual(ask(s, 50, 'a'), { ok: false, reason: 'withdrawals are paused for today — try again tomorrow' });
});

test('more than the balance is refused', () => {
  const s = setup(10);
  assert.deepEqual(ask(s, 20), { ok: false, reason: 'not enough balance' });
  assert.equal(s.creditOf('p1'), 10e6);
});

test('a send that never left is refunded, once', () => {
  const s = setup(50);
  ask(s, 20);
  const w = s.claimWithdrawal()!;
  s.failWithdrawal(w.id, 'simulation failed');
  assert.equal(s.creditOf('p1'), 50e6);
  s.failWithdrawal(w.id, 'again');
  assert.equal(s.creditOf('p1'), 50e6, 'never twice');
  assert.equal(s.withdrawLeft('p1', L.dailyMicro), L.dailyMicro, 'a failed one spends no limit');
});

test('a confirmed or unknown withdrawal is never refunded', () => {
  const s = setup(50);
  ask(s, 20); ask(s, 10);
  const a = s.claimWithdrawal()!;
  s.markWithdrawalSent(a.id, 'sig');
  s.finishWithdrawal(a.id, 'confirmed');
  s.failWithdrawal(a.id, 'late error');
  assert.equal(s.creditOf('p1'), 20e6, 'confirmed stays spent');
  const b = s.claimWithdrawal()!;
  assert.ok(b);
  // The relay stops mid-send: whether it reached the chain is unknown.
  assert.equal(s.strandedWithdrawals(), 1);
  assert.equal(s.creditOf('p1'), 20e6, 'unknown is not refunded');
  assert.equal(s.withdrawalsOf('p1')[0]!.status, 'unknown');
});

test('the payout wallet is checked before a withdrawal is taken', async () => {
  const { payable } = await import('../server/withdraw.ts');
  assert.equal(payable({ micro: 50e6, gasOk: true }, 0, 20e6), true);
  assert.equal(payable({ micro: 50e6, gasOk: true }, 40e6, 20e6), false, 'what is queued is already owed');
  assert.equal(payable({ micro: 500e6, gasOk: false }, 0, 1e6), false, 'no gas, no send');
  assert.equal(payable({ micro: null, gasOk: null }, 0, 1e6), true, 'a silent chain is not a refusal');
});

test('what is queued on a chain is what is pending or sending', () => {
  const s = setup(100);
  ask(s, 10); ask(s, 20);
  assert.equal(s.queuedWithdrawals('solana'), 30e6);
  const w = s.claimWithdrawal()!;
  assert.equal(s.queuedWithdrawals('solana'), 30e6, 'sending still counts');
  s.markWithdrawalSent(w.id, 'sig');
  assert.equal(s.queuedWithdrawals('solana'), 20e6, 'sent is no longer owed by the wallet');
});
