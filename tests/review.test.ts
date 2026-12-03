import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { assess } from '../server/review.ts';
import { openStore } from '../server/store.ts';

/*
 * The withdrawal review, on the records it was written from (17 Oct 2026).
 * The live book's figures are the cases: the account that took the LP with
 * foresight must be caught, and none of the others may be.
 */
test('the informed record is flagged; honest, unlucky and trend-riding ones are not', () => {
  // pvdpJu: 179 trades, 11% liquidated, +24% on stakes.
  assert.ok(assess({ n: 179, liqRate: 0.11, ret: 0.238, pnlMicro: 241.8e6 }));
  // Its 1000x stretch alone: 144 trades, 7%, +26%.
  assert.ok(assess({ n: 144, liqRate: 0.07, ret: 0.26, pnlMicro: 245.4e6 }));
  // BovitZ: careful, rarely liquidated, but losing.
  assert.equal(assess({ n: 49, liqRate: 0.18, ret: -0.17, pnlMicro: -8.5e6 }), null);
  // ABpDNA: the trend rider — liquidated 71% of the time, +126% overall.
  assert.equal(assess({ n: 34, liqRate: 0.71, ret: 1.26, pnlMicro: 245.2e6 }), null);
  // 2RxcTx: liquidated 72%, in profit from a few long holds.
  assert.equal(assess({ n: 223, liqRate: 0.72, ret: 0.09, pnlMicro: 81.1e6 }), null);
  // A hot start is not a record yet.
  assert.equal(assess({ n: 20, liqRate: 0, ret: 0.8, pnlMicro: 16e6 }), null);
});

test('a flag holds until cleared, and after clearing only new trades count', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.refundEntry('p', 1000e6);
  const trade = (payout: number) => {
    const id = s.openTrade({ playerId: 'p', coin: 'PUMP', dir: 1, stakeMicro: 1e6, leverage: 1000, tOpen: 1, pxOpen: 1 })!;
    s.closeTrade({ tradeId: id, playerId: 'p', tClose: 2, pxClose: 1, m: payout / 1e6, payoutMicro: payout, liquidated: payout === 0, liq: 0 });
  };
  for (let i = 0; i < 45; i++) trade(i % 15 === 0 ? 0 : 1_400_000); // 3 of 45 liquidated, the rest +40%
  const p = s.tradingProfile('p');
  assert.equal(p.n, 45);
  assert.ok(Math.abs(p.liqRate - 3 / 45) < 1e-9);
  const why = assess(p);
  assert.ok(why);
  assert.equal(s.flagReview('p', why!), true);
  assert.equal(s.flagReview('p', 'again'), false, 'flagged once');
  assert.equal(s.reviewOf('p'), why);
  assert.deepEqual(s.recentTraders(0), [], 'the sweep skips a player already under review');
  assert.equal(s.moneyOverview().reviewPlayers, 1);

  assert.equal(s.clearReview('p'), true);
  assert.equal(s.reviewOf('p'), null);
  assert.equal(s.tradingProfile('p').n, 0, 'cleared trades are not judged again');
  assert.deepEqual(s.recentTraders(0), ['p'], 'and the sweep looks at them again');
});
