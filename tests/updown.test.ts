import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UPDOWN } from '../src/engine/config.ts';
import { newTrade, outcome, returnToPlayer } from '../src/engine/updown.ts';

const q = (pts: [number, number][]) => pts.map(([t, px]) => ({ t, px }));

test('UP/DOWN: the entry is a second after the press, the close the window after it', () => {
  const t = newTrade(1, 1, 10, 5_000);
  assert.equal(t.fillAt, 6_000);
  assert.equal(t.endAt, 16_000);
  const qs = q([[4_000, 100], [5_900, 101], [6_000, 102], [15_000, 103], [16_500, 99]]);
  assert.deepEqual(outcome(t, qs, 5_500), { status: 'filling' });
  // The price at the press (101 at 5.9 s) is not the entry: the quote at the fill is.
  assert.deepEqual(outcome(t, qs, 10_000), { status: 'open', entry: 102 });
  // The close is the newest quote at or before the bell (103 at 15 s), not the one after it.
  assert.deepEqual(outcome(t, qs, 17_000), { status: 'won', entry: 102, close: 103, multiple: UPDOWN.PAYOUT });
  assert.equal(outcome({ ...t, dir: -1 }, qs, 17_000).status, 'lost');
});

test('UP/DOWN: a tie is a loss either way, a gap at either end voids the trade', () => {
  const t = newTrade(1, -1, 10, 0);
  assert.deepEqual(outcome(t, q([[900, 50], [10_500, 50]]), 12_000), { status: 'lost', entry: 50, close: 50, multiple: 0 });
  assert.equal(outcome({ ...t, dir: 1 }, q([[900, 50], [10_500, 50]]), 12_000).status, 'lost');
  // No quote within the oracle gap before the entry.
  assert.equal(outcome(t, q([[-5_000, 50]]), 12_000).status, 'void');
  // Nor before the bell.
  assert.deepEqual(outcome(t, q([[900, 50], [7_000, 49]]), 12_000), { status: 'void', entry: 50, multiple: 1 });
});

test('UP/DOWN: 1.8x returns 90% at a fair coin', () => {
  assert.equal(returnToPlayer(), 0.9);
});

import { openStore } from '../server/store.ts';
import { createUpdown, liqForLoss } from '../server/updown.ts';
import type { Quote } from '../src/engine/candles.ts';

/** Quotes every 200 ms from `from` to `to` at `px(t)`. */
const path = (from: number, to: number, px: (t: number) => number): Quote[] => {
  const qs: Quote[] = [];
  for (let t = from; t <= to; t += 200) qs.push({ t, px: px(t) });
  return qs;
};

test('the relay takes an UP/DOWN stake, pays 1.8x on the right side, mints LIQ on the wrong one, and counts it all', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.adjustCredit('p', 100_000_000, 'test');
  let clock = 1_000_000_000;
  let qs: Quote[] = [];
  const ud = createUpdown(s, { quotes: () => qs, now: () => clock, lagMs: 0 });

  // UP for 10 s, $20: the price rises after the fill — a win, $36 back.
  const a = ud.start('p', '1', '10', '20');
  assert.ok(a.ok); if (!a.ok) return;
  assert.equal(a.trade.fillAt, clock + 1000);
  assert.equal(a.trade.endAt, clock + 11_000);
  assert.equal(s.creditOf('p'), 80_000_000);
  // Too soon: the cooldown.
  assert.equal(ud.start('p', '-1', '10', '5').ok, false);
  // Bad input is refused before anything is taken.
  for (const [d, w, st] of [['0', '10', '5'], ['1', '15', '5'], ['1', '10', '0'], ['1', '10', '101'], ['1', '10', '2.5']]) {
    clock += 10_000;
    assert.equal(ud.start('p', d, w, st).ok, false, `${d} ${w} ${st}`);
  }
  assert.equal(s.creditOf('p'), 80_000_000);
  const t0 = a.trade.pressAt;
  qs = path(t0 - 2000, t0 + 70_000, (t) => (t < t0 + 1000 ? 100 : 100 + (t - t0) / 1e5));
  clock = t0 + 11_200;
  ud.step();
  let tr = ud.trades('p').find((x) => x.id === a.trade.id)!;
  assert.equal(tr.status, 'won');
  assert.equal(tr.payoutMicro, 36_000_000);
  assert.equal(s.creditOf('p'), 116_000_000);

  // DOWN for 20 s, $10, on the same rising price: lost, 200 LIQ.
  clock = t0 + 20_000;
  const b = ud.start('p', '-1', '20', '10');
  assert.ok(b.ok); if (!b.ok) return;
  clock = b.trade.endAt + 200;
  ud.step();
  tr = ud.trades('p').find((x) => x.id === b.trade.id)!;
  assert.equal(tr.status, 'lost');
  assert.equal(tr.liq, liqForLoss(10));
  assert.equal(tr.liq, 200);
  assert.equal(s.liqOf('p'), 200);
  assert.equal(s.creditOf('p'), 106_000_000);

  // A tie is a loss.
  clock += 10_000;
  const c = ud.start('p', '1', '10', '5');
  assert.ok(c.ok); if (!c.ok) return;
  qs = path(c.trade.pressAt - 2000, c.trade.endAt + 1000, () => 200); // flat: the close equals the entry
  clock = c.trade.endAt + 200;
  ud.step();
  assert.equal(ud.trades('p').find((x) => x.id === c.trade.id)!.status, 'lost');

  // No quote near the bell: void, the whole stake back.
  clock += 10_000;
  const d = ud.start('p', '1', '10', '7');
  assert.ok(d.ok); if (!d.ok) return;
  const before = s.creditOf('p');
  clock = d.trade.endAt + 200;
  ud.step();
  assert.equal(ud.trades('p').find((x) => x.id === d.trade.id)!.status, 'void');
  assert.equal(s.creditOf('p'), before + 7_000_000);

  // Stats: every stake is volume; settled trades pay the house 2%; the LP pool is stakes less payouts less fees.
  const pub = s.publicStats(0, Date.now() + 1e12);
  assert.equal(pub.updown.games, 4); // every trade staked, the voided one too
  assert.equal(pub.updown.stakedUsd, 20 + 10 + 5 + 7);
  assert.ok(Math.abs(pub.updown.feeUsd - (20 + 10 + 5) * 0.02) < 1e-9);
  assert.equal(pub.updown.payoutUsd, 36);
});

test('a relay restart voids an open UP/DOWN trade and gives the stake back', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.adjustCredit('p', 5_000_000, 'test');
  const a = createUpdown(s, { quotes: () => [], now: () => 2_000_000_000, lagMs: 0 });
  assert.ok(a.start('p', '1', '30', '5').ok);
  assert.equal(s.creditOf('p'), 0);
  createUpdown(s, { quotes: () => [], now: () => 2_000_000_000, lagMs: 0 });
  assert.equal(s.creditOf('p'), 5_000_000);
});

test('the admin usage counts UP/DOWN windows, directions and stakes', () => {
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.adjustCredit('p', 500_000_000, 'test');
  let clock = 1_000_000_000;
  const qs = path(clock - 2000, clock + 400_000, (t) => 100 + (t - 1_000_000_000) / 1e5);
  const ud = createUpdown(s, { quotes: () => qs, now: () => clock, lagMs: 0 });
  for (const [d, w, st] of [['1', '10', '20'], ['1', '10', '5'], ['-1', '30', '100']]) {
    assert.ok(ud.start('p', d, w, st).ok);
    clock += 5_000;
  }
  clock += 60_000;
  ud.step();
  const u = s.usage(0);
  assert.equal(u.games.updown.trades, 3);
  assert.equal(u.games.updown.stakedMicro, 125_000_000);
  assert.equal(u.games.perps.trades, 0);
  assert.equal(u.updown.up, 2);
  assert.deepEqual(u.updown.windows.map((x) => [x.seconds, x.trades, x.won]), [[10, 2, 2], [30, 1, 0]]);
  assert.deepEqual(u.stakes.filter((x) => x.trades).map((x) => x.label), ['$5-9', '$20', '$100']);
  assert.equal(u.updown.won + u.updown.lost, 3);
  // A window after them all counts nothing.
  assert.equal(s.usage(clock + 1).games.updown.trades, 0);
});
