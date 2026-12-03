import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { LIQ_SUPPLY } from '../src/engine/config.ts';
import { houseSplit, LOSS_FEE, WIN_FEE } from '../server/house.ts';
import { openStore } from '../server/store.ts';

test('the fees are Papertrade\'s: 2% of a win, 2% of a loss', () => {
  assert.equal(WIN_FEE, 0.02);
  assert.equal(LOSS_FEE, 0.02);
});

test('a liquidation pays the LP 98% and the house 2%', () => {
  const r = houseSplit(1e6, 0);
  assert.equal(Math.round(r.houseMicro), 20_000);
  assert.equal(Math.round(r.lpMicro), 980_000);
});

test('a win: the house takes 2% of the gain after the haircut, the LP pays the rest', () => {
  // Paid $1.49 on $1: the gain after the haircut was 0.49 / 0.98 = 0.50.
  const r = houseSplit(1e6, 1_490_000);
  assert.equal(Math.round(r.houseMicro), 10_000);
  assert.equal(Math.round(r.lpMicro), -500_000);
});

test('house and LP always add up to stake less payout', () => {
  for (const [stake, payout] of [[1e6, 0], [2e6, 1_300_000], [5e6, 5e6], [1e6, 3_400_000], [10e6, 12_000_000]]) {
    const r = houseSplit(stake!, payout!);
    assert.ok(Math.abs(r.houseMicro + r.lpMicro - (stake! - payout!)) < 1e-6);
  }
});

test('the admin page\'s SQL sums the same split as the function', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.refundEntry('p', 100e6);
  const trades: [number, number][] = [[1e6, 0], [2e6, 2_900_000], [5e6, 4_100_000], [1e6, 1_000_000]];
  for (const [stake, payout] of trades) {
    const id = s.openTrade({ playerId: 'p', coin: 'PUMP', dir: 1, stakeMicro: stake, leverage: 2000, tOpen: 1, pxOpen: 1 })!;
    s.closeTrade({ tradeId: id, playerId: 'p', tClose: 2, pxClose: 1, m: payout / stake, payoutMicro: payout, liquidated: payout === 0, liq: 0 });
  }
  const m = s.moneyOverview();
  const want = trades.reduce((a, [st, p]) => a + houseSplit(st, p).houseMicro, 0);
  assert.ok(Math.abs(m.trades.feesMicro - want) < 1, `${m.trades.feesMicro} vs ${want}`);
  assert.ok(Math.abs(m.trades.feesMicro + m.trades.lpMicro - m.trades.houseMicro) < 1);
});

test('LIQ stops minting at its supply', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.refundEntry('p', 10e6);
  const close = (liq: number) => {
    const id = s.openTrade({ playerId: 'p', coin: 'PUMP', dir: 1, stakeMicro: 1e6, leverage: 2000, tOpen: 1, pxOpen: 1 })!;
    return s.closeTrade({ tradeId: id, playerId: 'p', tClose: 2, pxClose: 1, m: 0, payoutMicro: 0, liquidated: true, liq });
  };
  assert.equal(close(LIQ_SUPPLY - 50), LIQ_SUPPLY - 50);
  assert.equal(close(100), 50, 'only what is left');
  assert.equal(close(100), 0, 'nothing once it is all out');
  assert.equal(s.liqOf('p'), LIQ_SUPPLY);
});

test('the board ranks players by LIQ held, and places one who is not in the top', () => {
  const s = openStore(':memory:');
  const liq = (id: string, amount: number) => {
    s.upsertPlayer(id, 'web3', id, null);
    s.refundEntry(id, 1e6);
    const t = s.openTrade({ playerId: id, coin: 'PUMP', dir: 1, stakeMicro: 1e6, leverage: 2000, tOpen: 1, pxOpen: 1 })!;
    s.closeTrade({ tradeId: t, playerId: id, tClose: 2, pxClose: 1, m: 0, payoutMicro: 0, liquidated: true, liq: amount });
  };
  liq('a', 300); liq('b', 900); liq('c', 100);
  s.upsertPlayer('none', 'web3', 'none', null);
  assert.deepEqual(s.liqBoard(10).map((r) => [r.playerId, r.coins]), [['b', 900], ['a', 300], ['c', 100]]);
  assert.deepEqual(s.liqBoard(2).map((r) => r.playerId), ['b', 'a'], 'the limit holds');
  assert.equal(s.liqRankOf('c')?.rank, 3);
  assert.equal(s.liqRankOf('none'), null, 'no LIQ, no place');
  assert.ok(!JSON.stringify(s.liqBoard(10)).includes('web3'), 'handles, not providers');
});

test('the public stats sum a window of trades and name nobody', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', 'EGH2eXAWcRciQNNVec8DDGrwwjdKwTWL7PWfk6bo2q8H');
  s.upsertPlayer('q', 'web3', 'q', null);
  s.refundEntry('p', 100e6);
  s.refundEntry('q', 100e6);
  const trade = (player: string, stake: number, lev: number, payout: number | null, pxClose = 1, dir: 1 | -1 = 1) => {
    const id = s.openTrade({ playerId: player, coin: 'PUMP', dir, stakeMicro: stake, leverage: lev, tOpen: 1, pxOpen: 1 })!;
    if (payout !== null) {
      s.closeTrade({ tradeId: id, playerId: player, tClose: 2, pxClose, m: payout / stake, payoutMicro: payout, liquidated: payout === 0, liq: 0 });
    }
  };
  trade('p', 1e6, 3000, 0);                   // liquidated: $3,000 notional
  trade('q', 2e6, 2000, 2_900_000, 1.0003);   // a win on a 3 bp move: $4,000 notional
  trade('p', 5e6, 1000, null);        // still open: $5,000 of open interest
  const now = Date.now();
  const st = s.publicStats(now - 60_000, now + 60_000);
  assert.equal(st.trades, 2);
  assert.equal(st.traders, 2);
  assert.equal(st.liquidations, 1);
  assert.equal(st.volumeUsd, 7000, 'notional, once per trade');
  assert.equal(st.openInterestUsd, 5000);
  const fees = (houseSplit(1e6, 0).houseMicro + houseSplit(2e6, 2_900_000).houseMicro) / 1e6;
  assert.ok(Math.abs(st.feesUsd - fees) < 1e-6);
  assert.ok(Math.abs(st.feesUsd + st.lpNetUsd - 0.1) < 1e-6, 'fees and LP add up to stakes less payouts');
  const json = JSON.stringify(st);
  assert.ok(!json.includes('EGH2') && !json.includes('"p"'), 'no wallet, no player id');
  assert.equal(s.publicStats(now + 60_000, now + 120_000).trades, 0, 'an empty window is empty');
  // The winner's $1.20 of raw gain (2 x 2000 x 0.0003) was paid as $0.90:
  // $0.9184 after the haircut, less the 2% fee.
  assert.ok(Math.abs(st.winFeeUsd - 0.9 / 0.98 * 0.02) < 1e-6);
  assert.ok(Math.abs(st.winHaircutUsd - (1.2 - 0.9 / 0.98)) < 1e-6);
  assert.ok(Math.abs(st.userFeesUsd - (st.winFeeUsd + st.winHaircutUsd)) < 1e-6);
  assert.equal(st.longOpenInterestUsd, 5000);
  assert.equal(st.shortOpenInterestUsd, 0);
});

test('Join Team ranks partners by friends who hold 1,000 LIQ, ties to who invited more', () => {
  const s = openStore(':memory:');
  const liq = (id: string, amount: number) => {
    s.refundEntry(id, 1e6);
    const t = s.openTrade({ playerId: id, coin: 'PUMP', dir: 1, stakeMicro: 1e6, leverage: 3000, tOpen: 1, pxOpen: 1 })!;
    s.closeTrade({ tradeId: t, playerId: id, tClose: 2, pxClose: 1, m: 0, payoutMicro: 0, liquidated: true, liq: amount });
  };
  for (const id of ['ann', 'bob', 'cat', 'f1', 'f2', 'f3', 'f4', 'f5', 'lone']) s.upsertPlayer(id, 'web3', id, null);
  const code = (id: string) => s.earnStatus(id, 1000)!.code;
  const [a, b, c] = [code('ann'), code('bob'), code('cat')];
  assert.ok(s.attributeInvite('f1', a) && s.attributeInvite('f2', a) && s.attributeInvite('f3', b) && s.attributeInvite('f4', b) && s.attributeInvite('f5', c));
  liq('f1', 1000); liq('f2', 1500); // ann: two who count
  liq('f3', 1000); liq('f4', 999);  // bob: one counts, one short
  liq('f5', 1000);                  // cat: one counts, one invited
  liq('lone', 5000);                // nobody's friend
  const ann = s.earnStatus('ann', 1000)!;
  assert.deepEqual([ann.invited, ann.trading, ann.qualified, ann.rank], [2, 2, 2, 1]);
  assert.equal(s.earnStatus('bob', 1000)!.rank, 2, 'one counting, two invited: ahead of cat');
  assert.equal(s.earnStatus('cat', 1000)!.rank, 3);
  assert.equal(s.earnStatus('lone', 1000)!.rank, null, 'no friend counting, no place');
  assert.deepEqual(s.earnBoard(1000, 10).map((r) => [r.qualified, r.invited]), [[2, 2], [1, 2], [1, 1]]);
  assert.ok(!JSON.stringify(s.earnBoard(1000, 10)).includes('web3'));
});
