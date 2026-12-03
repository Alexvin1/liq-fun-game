import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { openStore } from '../server/store.ts';
import {
  CHAINS, ENTRY_MICRO, TRANSFER_TOPIC, addressFromTopic, chainById,
  erc20TransferData, paymentFromLog, runsFor, topicFor,
} from '../server/pay.ts';

const US = '0x1111111111111111111111111111111111111111';
const THEM = '0x2222222222222222222222222222222222222222';
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';

/** A well-formed USDC Transfer log to us. */
const log = (over: Record<string, unknown> = {}) => ({
  address: USDC,
  topics: [TRANSFER_TOPIC, topicFor(THEM), topicFor(US)],
  data: '0x' + (1_000_000).toString(16).padStart(64, '0'),
  transactionHash: '0xAbCd',
  blockNumber: '0x10',
  ...over,
});

const store = () => openStore(':memory:');
const withPlayer = () => {
  const s = store();
  s.upsertPlayer('p1', 'email', 'p1', 'p1@example.com');
  return s;
};

// --- reading a transfer off the chain ---------------------------------------

test('a USDC transfer to us is read as a payment', () => {
  const p = paymentFromLog('base', US, log(), USDC);
  assert.ok(p);
  assert.equal(p.from, THEM);
  assert.equal(p.amount, ENTRY_MICRO);
  assert.equal(p.block, 16);
  // Lower-cased, because the same hash must never make two rows.
  assert.equal(p.ref, '0xabcd');
});

test('anything that is not USDC arriving at us is ignored', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['a different token at the same event', { address: '0xdeadbeef' }],
    ['a different event on USDC', { topics: [`0x${'9'.repeat(64)}`, topicFor(THEM), topicFor(US)] }],
    ['a transfer to somebody else', { topics: [TRANSFER_TOPIC, topicFor(THEM), topicFor(THEM)] }],
    ['a zero amount', { data: `0x${'0'.repeat(64)}` }],
    ['no transaction hash', { transactionHash: undefined }],
    ['a truncated log', { topics: [TRANSFER_TOPIC] }],
  ];
  for (const [why, over] of cases) {
    assert.equal(paymentFromLog('base', US, log(over), USDC), null, why);
  }
});

test('the RPC may answer in any case it likes', () => {
  const p = paymentFromLog('base', US.toUpperCase(), log({
    address: USDC.toUpperCase(),
    topics: [TRANSFER_TOPIC.toUpperCase(), topicFor(THEM), topicFor(US).toUpperCase()],
  }), USDC.toLowerCase());
  assert.ok(p, 'case must not decide whether somebody gets their run');
});

test('an address survives the round trip through a topic', () => {
  assert.equal(addressFromTopic(topicFor(THEM)), THEM);
});

// --- credit -----------------------------------------------------------------

test('a payment is recorded once, however many times it is seen', () => {
  const s = store();
  assert.equal(s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO }), true);
  assert.equal(s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO }), false);
  assert.equal(s.payment('0xa')?.amount, ENTRY_MICRO);
});

test('a payment credits exactly once, even if two watchers race', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  assert.equal(s.creditPayment('0xa', 'p1'), true);
  assert.equal(s.creditPayment('0xa', 'p1'), false, 'the second call must do nothing');
  assert.equal(s.creditOf('p1'), ENTRY_MICRO);
});

test('an odd amount is neither rounded away nor rounded in our favour', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: 2_500_000 });
  s.creditPayment('0xa', 'p1');
  assert.equal(runsFor(s.creditOf('p1')), 2, 'two runs');
  assert.equal(s.creditOf('p1'), 2_500_000, 'and the half dollar is still theirs');

  // Topping up reaches the third run rather than the change being lost.
  s.recordPayment({ ref: '0xb', chain: 'base', from: THEM, amount: 500_000 });
  s.creditPayment('0xb', 'p1');
  assert.equal(runsFor(s.creditOf('p1')), 3);
});

test('an unrecognised sender leaves the money waiting, not lost', () => {
  const s = store();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  const p = s.payment('0xa');
  assert.equal(p?.playerId, null);
  assert.equal(p?.credited, false);
});

// --- spending ---------------------------------------------------------------

test('a run cannot be started twice on one payment', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  assert.equal(s.spendEntry('p1', ENTRY_MICRO), true);
  assert.equal(s.spendEntry('p1', ENTRY_MICRO), false, 'nothing left to spend');
  assert.equal(s.creditOf('p1'), 0);
});

test('a run we break is given back as credit', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  s.spendEntry('p1', ENTRY_MICRO);
  s.refundEntry('p1', ENTRY_MICRO);
  assert.equal(runsFor(s.creditOf('p1')), 1, 'they can play again');
});

test('credit never goes negative', () => {
  const s = withPlayer();
  assert.equal(s.spendEntry('p1', ENTRY_MICRO), false);
  assert.equal(s.creditOf('p1'), 0);
});

// --- remembering the wallet -------------------------------------------------

test('a bound address identifies the next payment on its own', () => {
  const s = withPlayer();
  s.bindWallet('p1', 'evm', THEM.toUpperCase());
  assert.equal(s.playerByWallet('evm', THEM), 'p1', 'case must not matter');
  assert.equal(s.playerByWallet('solana', THEM), null, 'and the families are separate');
});

test('money that arrived before the signature is credited when the address binds', () => {
  // The browser sends the signature and the transfer back to back, and
  // Arbitrum settles in under a second — so the dollar can land while the
  // session is still being minted. Unclaimed at arrival, and then the bind is
  // the proof the watcher was waiting for.
  const s = withPlayer();
  s.recordPayment({ ref: '0xearly', chain: 'arbitrum', from: THEM, amount: ENTRY_MICRO });
  assert.equal(s.playerByWallet('evm', THEM), null, 'nobody owns it yet');
  assert.equal(s.creditOf('p1'), 0);

  assert.equal(s.bindWallet('p1', 'evm', THEM.toUpperCase()), 1, 'one swept, case not mattering');
  assert.equal(s.creditOf('p1'), ENTRY_MICRO);
  assert.equal(s.payment('0xearly')?.playerId, 'p1');

  // Binding again — every /entries and every hello re-affirms it — must not
  // credit the same dollar twice, and a stranger's payment stays where it is.
  s.recordPayment({ ref: '0xother', chain: 'base', from: '0x3333333333333333333333333333333333333333', amount: ENTRY_MICRO });
  assert.equal(s.bindWallet('p1', 'evm', THEM), 0);
  assert.equal(s.creditOf('p1'), ENTRY_MICRO);
  assert.equal(s.payment('0xother')?.playerId, null);
});

test('the watermark survives so a restart does not miss a payment', () => {
  const s = store();
  assert.equal(s.watermark('base'), null);
  s.setWatermark('base', '1000');
  s.setWatermark('base', '2000');
  assert.equal(s.watermark('base'), '2000');
});

// --- Solana ------------------------------------------------------------------

import { paymentFromSolanaTx } from '../server/chain.ts';

const MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/**
 * The shape mainnet actually returns, trimmed to what the reader looks at.
 * Account 1 pays account 2. Verified against real transactions on 29 Aug 2026:
 * six were walked and every one that had an incoming USDC balance change was
 * read at exactly the right amount with a plausible payer.
 */
const solTx = (over: Record<string, unknown> = {}) => ({
  meta: {
    err: null,
    preTokenBalances: [
      { accountIndex: 1, mint: MINT, owner: 'PAYER', uiTokenAmount: { amount: '5000000' } },
      { accountIndex: 2, mint: MINT, owner: 'US', uiTokenAmount: { amount: '0' } },
    ],
    postTokenBalances: [
      { accountIndex: 1, mint: MINT, owner: 'PAYER', uiTokenAmount: { amount: '4000000' } },
      { accountIndex: 2, mint: MINT, owner: 'US', uiTokenAmount: { amount: '1000000' } },
    ],
    ...over,
  },
});

test('an incoming Solana transfer is read from the balance deltas', () => {
  const p = paymentFromSolanaTx('solana', 'sig1', solTx(), 2, MINT);
  assert.ok(p);
  assert.equal(p.amount, ENTRY_MICRO);
  assert.equal(p.from, 'PAYER', 'the payer is whoever went down the most');
  assert.equal(p.ref, 'sig1');
});

test('Solana transactions that took nothing in are ignored', () => {
  // Money leaving us is not a payment.
  assert.equal(paymentFromSolanaTx('solana', 'sig', solTx(), 1, MINT), null);
  // A failed transaction moved nothing, whatever its balances claim.
  assert.equal(paymentFromSolanaTx('solana', 'sig', solTx({ err: { x: 1 } }), 2, MINT), null);
  // An account we do not hold in this transaction.
  assert.equal(paymentFromSolanaTx('solana', 'sig', solTx(), 9, MINT), null);
});

test('another token moving does not pay for a run', () => {
  const other = solTx({
    postTokenBalances: [
      { accountIndex: 1, mint: 'SOMETHINGELSE', owner: 'PAYER', uiTokenAmount: { amount: '4000000' } },
      { accountIndex: 2, mint: 'SOMETHINGELSE', owner: 'US', uiTokenAmount: { amount: '1000000' } },
    ],
  });
  assert.equal(paymentFromSolanaTx('solana', 'sig', other, 2, MINT), null);
});

test('a routed transfer credits the largest payer, not a hop', () => {
  const routed = solTx({
    preTokenBalances: [
      { accountIndex: 1, mint: MINT, owner: 'PAYER', uiTokenAmount: { amount: '9000000' } },
      { accountIndex: 3, mint: MINT, owner: 'HOP', uiTokenAmount: { amount: '500000' } },
      { accountIndex: 2, mint: MINT, owner: 'US', uiTokenAmount: { amount: '0' } },
    ],
    postTokenBalances: [
      { accountIndex: 1, mint: MINT, owner: 'PAYER', uiTokenAmount: { amount: '6000000' } },
      { accountIndex: 3, mint: MINT, owner: 'HOP', uiTokenAmount: { amount: '400000' } },
      { accountIndex: 2, mint: MINT, owner: 'US', uiTokenAmount: { amount: '3100000' } },
    ],
  });
  const p = paymentFromSolanaTx('solana', 'sig', routed, 2, MINT);
  assert.equal(p?.amount, 3_100_000);
  assert.equal(p?.from, 'PAYER');
});

test('a Solana address keeps its case; an EVM one does not need to', () => {
  /*
   * base58 is case-sensitive, so folding it would let one player's address
   * match another's. Hex is not, so folding it is what makes a lookup work
   * whatever case an RPC or a player happened to type.
   */
  const s = withPlayer();
  s.upsertPlayer('p2', 'email', 'p2', 'p2@example.com');

  s.bindWallet('p1', 'solana', 'AbCdEf');
  s.bindWallet('p2', 'solana', 'abcdef');
  assert.equal(s.playerByWallet('solana', 'AbCdEf'), 'p1');
  assert.equal(s.playerByWallet('solana', 'abcdef'), 'p2', 'two different accounts, two players');

  s.bindWallet('p1', 'evm', THEM.toUpperCase());
  assert.equal(s.playerByWallet('evm', THEM.toLowerCase()), 'p1', 'hex folds');

  // And a payment recorded from a Solana sender is stored verbatim.
  s.recordPayment({ ref: 'sig', chain: 'solana', from: 'AbCdEf', amount: ENTRY_MICRO });
  assert.equal(s.payment('sig')?.from, 'AbCdEf');
});

// --- playing, losing, and coming back ---------------------------------------

test('losing does not buy another run, and the old hash will not work twice', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  assert.equal(runsFor(s.creditOf('p1')), 1);

  // They start a run and lose it. The run finished, so nothing is refunded.
  assert.equal(s.spendEntry('p1', ENTRY_MICRO), true);
  assert.equal(runsFor(s.creditOf('p1')), 0);

  // Back for another go: pressing "I have paid" finds nothing.
  assert.equal(runsFor(s.creditOf('p1')), 0);
  // And the receipt they used before is spent — claiming it again is refused
  // and, crucially, credits nothing.
  assert.equal(s.creditPayment('0xa', 'p1'), false);
  assert.equal(runsFor(s.creditOf('p1')), 0, 'a used receipt must not pay twice');

  // Only new money works.
  s.recordPayment({ ref: '0xb', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xb', 'p1');
  assert.equal(runsFor(s.creditOf('p1')), 1);
});

test('one receipt cannot be spread across two accounts', () => {
  const s = withPlayer();
  s.upsertPlayer('p2', 'email', 'p2', 'p2@example.com');
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  assert.equal(s.creditPayment('0xa', 'p1'), true);
  assert.equal(s.creditPayment('0xa', 'p2'), false, 'the second claimant gets nothing');
  assert.equal(s.creditOf('p2'), 0);
});

// --- the paid run, and who gets their money back ----------------------------

const WINDOW = 20 * 60_000;
const MAX_SESSIONS = 3;

test('a reconnect does not cost a second dollar', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');

  // First hello: nothing open, so it charges.
  assert.equal(s.attachRun('p1', WINDOW, MAX_SESSIONS), false);
  assert.equal(s.spendEntry('p1', ENTRY_MICRO), true);
  s.openRun('p1');
  assert.equal(s.creditOf('p1'), 0);

  // The socket drops and the client comes back. No charge, no refund needed.
  assert.equal(s.attachRun('p1', WINDOW, MAX_SESSIONS), true, 'the reconnect attaches free');
  assert.equal(s.creditOf('p1'), 0, 'and nothing moved');
});

test('an open run is not an endless supply of tournaments', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  s.spendEntry('p1', ENTRY_MICRO);
  s.openRun('p1');                       // that is attachment one

  assert.equal(s.attachRun('p1', WINDOW, MAX_SESSIONS), true, 'two');
  assert.equal(s.attachRun('p1', WINDOW, MAX_SESSIONS), true, 'three');
  assert.equal(
    s.attachRun('p1', WINDOW, MAX_SESSIONS), false,
    'and then it runs out, so a re-roller has to pay again',
  );
});

test('a stale run cannot be attached to', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  s.spendEntry('p1', ENTRY_MICRO);
  s.openRun('p1');
  // Same call with a window of zero: whatever was opened is already too old.
  assert.equal(s.attachRun('p1', 0, MAX_SESSIONS), false);
});

test('leaving costs the entry; only our own failure gives it back', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: 2 * ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');

  // Run one: the player walks away. The relay refunds nothing.
  s.spendEntry('p1', ENTRY_MICRO);
  s.openRun('p1');
  assert.equal(runsFor(s.creditOf('p1')), 1, 'one run left, not two');

  // Run two: our feed dies underneath them, so they are made whole.
  s.closeRun('p1');
  s.spendEntry('p1', ENTRY_MICRO);
  s.openRun('p1');
  assert.equal(runsFor(s.creditOf('p1')), 0);
  s.refundEntry('p1', ENTRY_MICRO);
  s.closeRun('p1');
  assert.equal(runsFor(s.creditOf('p1')), 1, 'given back');
  assert.equal(s.hasOpenRun('p1'), false, 'and the run is closed, not resumable as well');
});

test('finishing consumes the run, so the next one has to be paid for', () => {
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  s.spendEntry('p1', ENTRY_MICRO);
  s.openRun('p1');
  s.closeRun('p1');                      // said goodbye
  assert.equal(s.attachRun('p1', WINDOW, MAX_SESSIONS), false, 'nothing to come back to');
  assert.equal(runsFor(s.creditOf('p1')), 0);
});



test('leaving spends the run outright, with nothing to come back to', () => {
  /*
   * What the relay does on `quit`: close the run before closing the session,
   * so nothing can attach to it afterwards. A dropped socket does not do this,
   * which is the whole difference between losing a connection and walking out.
   */
  const s = withPlayer();
  s.recordPayment({ ref: '0xa', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  s.creditPayment('0xa', 'p1');
  s.spendEntry('p1', ENTRY_MICRO);
  s.openRun('p1');

  s.closeRun('p1');                                   // the player said quit
  assert.equal(s.hasOpenRun('p1'), false);
  assert.equal(s.attachRun('p1', WINDOW, MAX_SESSIONS), false, 'no resuming it');
  assert.equal(runsFor(s.creditOf('p1')), 0, 'and the dollar is gone');
});

// --- who a payment belongs to ------------------------------------------------

/*
 * The whole quoted-amount apparatus lived here: a distinct sum per player,
 * held two hours, so that a transfer could be recognised without knowing who
 * sent it — plus the exchange heuristic that tried to guess whether an address
 * was one person's, and the quarantine for when it guessed wrong. Roughly
 * twenty tests, and all of them answered one question.
 *
 * Signing in answers it instead. A wallet cannot be signed in with unless
 * somebody controls it, so the address on the account is proof rather than
 * inference, and an exchange's hot wallet can never reach it. What is left to
 * test is the rule itself: a payment belongs to whoever signed in with the
 * address it came from, and to nobody otherwise.
 */

test('a payment belongs to whoever signed in with that address', () => {
  const s = withPlayer();
  s.bindWallet('p1', 'evm', THEM);

  s.recordPayment({ ref: '0xone', chain: 'base', from: THEM, amount: ENTRY_MICRO });
  const owner = s.playerByWallet('evm', THEM);
  assert.equal(owner, 'p1');
  s.creditPayment('0xone', owner!);
  assert.equal(runsFor(s.creditOf('p1')), 1);
});

test('credit is exact, so more than a dollar keeps its change', () => {
  /*
   * Micro-USDC rather than whole runs, which is why 2.5 is two runs and half a
   * dollar rather than two runs and a shrug. Rounding money in our own favour
   * is the kind of thing nobody notices themselves doing.
   */
  const s = withPlayer();
  s.bindWallet('p1', 'evm', THEM);
  s.recordPayment({ ref: '0xbig', chain: 'base', from: THEM, amount: 2_500_000 });
  s.creditPayment('0xbig', s.playerByWallet('evm', THEM)!);
  assert.equal(runsFor(s.creditOf('p1')), 2, 'two runs');
  assert.equal(s.creditOf('p1'), 2_500_000, 'and the half dollar is still theirs');
});

// --- paying from the wallet that signed in ----------------------------------

test('an ERC-20 transfer is the selector and two padded words', () => {
  /*
   * `0xa9059cbb` is `transfer(address,uint256)`, checked against the signature
   * directory rather than recalled: this moves money, and four wrong bytes is
   * a call into whatever else hashes there.
   */
  const data = erc20TransferData('0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1', ENTRY_MICRO);
  assert.equal(data.slice(0, 10), '0xa9059cbb');
  assert.equal(data.length, 10 + 64 + 64, 'selector plus two 32-byte words');
  assert.equal(
    data.slice(10, 74),
    '0000000000000000000000002ca450267adb08fda64ee815cfd83683ea7be1a1',
    'the address is right-aligned in its word — short is a different address',
  );
  assert.equal(BigInt('0x' + data.slice(74)), BigInt(ENTRY_MICRO));
});

test('the amount word carries the full range without losing precision', () => {
  // Built with BigInt rather than Number.toString(16), because micro-USDC of a
  // large payment would round in a float long before it overflowed the word.
  const big = 123_456_789_012_345;
  assert.equal(BigInt('0x' + erc20TransferData('0x' + '11'.repeat(20), big).slice(74)), BigInt(big));
});


/*
 * Somebody else's magic numbers, pinned for the reason `tests/pyth.test.ts`
 * pins the feed ids: a wrong contract watches a token nobody is sending and a
 * wrong chain id switches a wallet to the wrong network, and neither fails
 * loudly. Every value here was read off chain 4663 itself — `eth_chainId`
 * answered `0x1237`, and the contract answered `USDG` / `Global Dollar` / `6`.
 */
test('Robinhood Chain carries USDG, at six decimals like the rest', () => {
  const rh = chainById('robinhood');
  assert.ok(rh, 'the chain is offered');
  assert.equal(rh.evmChainId, 4663);
  assert.equal(rh.symbol, 'USDG');
  assert.equal(rh.token, '0x5fc5360d0400a0fd4f2af552add042d716f1d168');
  assert.equal(rh.kind, 'evm');
  // Shared with Base and Arbitrum on purpose: one EVM address, watched
  // everywhere we advertise, so a mis-sent dollar is credited rather than
  // stranded.
  assert.equal(rh.addressEnv, 'PAY_ADDRESS_EVM');
});

test('every chain names its token, and none of them is unlabelled', () => {
  for (const c of CHAINS) {
    assert.ok(c.symbol.length >= 4, `${c.id} names its token`);
    assert.ok(c.token.length > 20, `${c.id} has a contract`);
  }
  // The one assumption the whole of the money arithmetic rests on: credit is
  // kept in millionths, so a token on another scale would misprice silently.
  // USDC has six decimals and USDG answered 6 to `decimals()` on chain 4663.
  assert.equal(ENTRY_MICRO, 1_000_000);
});
