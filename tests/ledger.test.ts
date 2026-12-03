import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { MONEY, LIQ_PER_USDC } from '../src/engine/config.ts';
import { openStore } from '../server/store.ts';
import { createLedger, LAG_MS, type LedgerUpdate } from '../server/ledger.ts';
import { payoutMultiple } from '../src/engine/fees.ts';
import { T0, PX0 } from './helpers.ts';

// COIN RUN with several leverages on offer, as the operator can set it — the
// shipped default is 3000x alone (17 Oct 2026), which would leave nothing to pick.
const PICKS = { ...MONEY, LEVERAGE_CHOICES: [1000, 1500, 2000, 2500, 3000] };

/*
 * COIN RUN as real money: the relay's ledger decides every position from its
 * own quotes and moves credit when it does. These pin the money, which is the
 * part nobody may get wrong.
 */
function setup(creditUsd = 20) {
  const store = openStore(':memory:');
  store.upsertPlayer('p1', 'web3', 'p1', null);
  store.refundEntry('p1', creditUsd * 1e6); // the only credit path a test can reach
  const updates: LedgerUpdate[] = [];
  const ledger = createLedger({
    playerId: 'p1', coin: 'PUMP', cfg: PICKS, from: T0 - 1, store, notify: (u) => updates.push(u),
  });
  // A flat market, 5 quotes a second, settled up to the end.
  let t = T0;
  const feed = (secs: number, px: (i: number) => number) => {
    for (let i = 0; i < secs * 5; i++) { ledger.tick(t, px(i)); t += 200; }
    ledger.step(t + LAG_MS);
    return t;
  };
  return { store, ledger, updates, feed, now: () => t };
}

test('an open debits the stake and a close credits stake x M', () => {
  const { store, ledger, updates, feed, now } = setup(20);
  feed(2, () => PX0);
  assert.ok(ledger.decide({ t: now() - 100, kind: 'open', dir: 1, stake: 5, lev: 2000 }).ok);
  feed(1, () => PX0);
  assert.equal(store.creditOf('p1'), 15e6, 'five dollars at stake');
  assert.equal(updates.at(-1)!.event?.kind, 'opened');
  // The price climbs 3 bp; the ledger closes on the player's stop.
  const move = 0.0003;
  feed(1, () => PX0 * (1 + move));
  assert.ok(ledger.decide({ t: now() - 100, kind: 'stop' }).ok);
  feed(1, () => PX0 * (1 + move));
  const m = payoutMultiple(move, 1 / 2000, MONEY.FEES);
  assert.equal(store.creditOf('p1'), 15e6 + Math.floor(5 * m * 1e6));
  const ev = updates.at(-1)!.event!;
  assert.equal(ev.kind, 'closed');
});

test('a liquidation pays nothing and awards LIQ for every dollar it took', () => {
  const { store, ledger, updates, feed, now } = setup(20);
  feed(2, () => PX0);
  ledger.decide({ t: now() - 100, kind: 'open', dir: 1, stake: 2, lev: 1000 });
  feed(1, () => PX0);
  feed(1, () => PX0 * (1 - 1 / 1000)); // straight through the barrier
  assert.equal(store.creditOf('p1'), 18e6, 'the stake is gone');
  assert.equal(store.liqOf('p1'), 2 * LIQ_PER_USDC);
  const ev = updates.at(-1)!.event!;
  assert.deepEqual(ev, { kind: 'liquidated', stakeMicro: 2e6, liq: 200 });
});

test('a stake the balance cannot cover is refused and nothing moves', () => {
  const { store, ledger, updates, feed, now } = setup(1);
  feed(2, () => PX0);
  ledger.decide({ t: now() - 100, kind: 'open', dir: -1, stake: 5 });
  feed(1, () => PX0);
  assert.equal(store.creditOf('p1'), 1e6);
  assert.equal(updates.at(-1)!.event?.kind, 'refused');
  assert.equal(ledger.openTrade, null);
});

test('a decision about a moment already settled is refused, not filled late', () => {
  const { ledger, feed, now } = setup(20);
  feed(5, () => PX0);
  // The ledger has settled everything up to now; a decision stamped before it
  // would be filled at a price the player could not have been shown.
  const r = ledger.decide({ t: now() - 4000, kind: 'open', dir: 1, stake: 1 });
  assert.deepEqual(r, { ok: false, reason: 'late' });
});

test('only stakes and leverages the config offers are accepted', () => {
  const { ledger, feed, now } = setup(20);
  feed(1, () => PX0);
  assert.deepEqual(ledger.decide({ t: now(), kind: 'open', dir: 1, stake: 1001 }), { ok: false, reason: 'bad stake' });
  assert.deepEqual(ledger.decide({ t: now(), kind: 'open', dir: 1, stake: 7.5 }), { ok: false, reason: 'bad stake' });
  assert.deepEqual(ledger.decide({ t: now(), kind: 'open', dir: 1, lev: 10_000 }), { ok: false, reason: 'bad leverage' });
});

test('leaving closes the open position at the market', () => {
  const { store, ledger, feed, now } = setup(20);
  feed(2, () => PX0);
  ledger.decide({ t: now() - 100, kind: 'open', dir: 1, stake: 10 });
  feed(1, () => PX0);
  assert.equal(store.creditOf('p1'), 10e6);
  ledger.close();
  assert.equal(ledger.openTrade, null);
  // Flat price: M = 1 under the fee model's deadband, so the stake comes back.
  assert.equal(store.creditOf('p1'), 20e6);
});

test('a trade left open by a relay that stopped is refunded on boot, once', () => {
  const { store, ledger, feed, now } = setup(20);
  feed(2, () => PX0);
  ledger.decide({ t: now() - 100, kind: 'open', dir: 1, stake: 5 });
  feed(1, () => PX0);
  assert.equal(store.creditOf('p1'), 15e6);
  // The relay dies here: nothing closes the trade.
  assert.equal(store.refundOpenTrades(), 1);
  assert.equal(store.creditOf('p1'), 20e6);
  assert.equal(store.refundOpenTrades(), 0, 'and never twice');
  assert.equal(store.creditOf('p1'), 20e6);
});

/*
 * From the 13 Oct 2026 security audit: what a patched client could send.
 */
test('a decision of any other kind, or with a direction that is not ±1, is refused', () => {
  const { store, ledger, feed, now } = setup(20);
  feed(2, () => PX0);
  assert.equal(ledger.decide({ t: now() - 100, kind: 'x' as 'open', dir: 1 }).ok, false);
  assert.equal(ledger.decide({ t: now() - 100, kind: 'open', dir: 1e6 as 1 }).ok, false);
  assert.equal(ledger.decide({ t: now() - 100, kind: 'open', dir: undefined }).ok, false);
  feed(1, () => PX0);
  assert.equal(store.creditOf('p1'), 20e6, 'nothing opened');
});

test('a decision stamped in the past fills no earlier than the game delay behind the newest quote', () => {
  const store = openStore(':memory:');
  store.upsertPlayer('p1', 'web3', 'p1', null);
  store.refundEntry('p1', 20e6);
  const ledger = createLedger({ playerId: 'p1', coin: 'PUMP', cfg: PICKS, from: T0 - 1, store, notify: () => {} });
  // Three flat seconds, then the price jumps 3 bp and holds — all of it live,
  // nothing settled yet, which is what a client watching the stream sees.
  let t = T0;
  for (let i = 0; i < 15; i++) { ledger.tick(t, PX0); t += 200; }
  for (let i = 0; i < 10; i++) { ledger.tick(t, PX0 * 1.0003); t += 200; }
  const newest = t - 200;
  // The cheat: open "three seconds ago", before the jump two seconds back, and
  // stop now. The lookback window (about a second) lands it after the jump.
  assert.ok(ledger.decide({ t: newest - 3_000, kind: 'open', dir: 1, stake: 10, lev: 2000 }).ok);
  assert.ok(ledger.decide({ t: newest, kind: 'stop' }).ok);
  for (let i = 0; i < 20; i++) { ledger.tick(t, PX0 * 1.0003); t += 200; }
  ledger.step(t + LAG_MS);
  assert.ok(store.creditOf('p1') <= 20e6, `bought after the jump, so nothing was won: ${store.creditOf('p1')}`);
});

test('a decision claiming the future, or a flood of them, is refused', () => {
  const { ledger, feed, now } = setup(20);
  feed(2, () => PX0);
  assert.equal(ledger.decide({ t: now() + 60_000, kind: 'stop' }).ok, false, 'a minute ahead');
  let refused = 0;
  for (let i = 0; i < 40; i++) if (!ledger.decide({ t: now() + 500, kind: 'stop' }).ok) refused++;
  assert.ok(refused >= 20, 'the queue is bounded');
});

test('an open a moment before the relay\'s cooldown ends waits for it instead of being refused', () => {
  const { store, ledger, updates, feed, now } = setup(20);
  feed(2, () => PX0);
  assert.ok(ledger.decide({ t: now() - 100, kind: 'open', dir: 1, stake: 1, lev: 2000 }).ok);
  feed(1, () => PX0);
  assert.ok(ledger.decide({ t: now() - 100, kind: 'stop' }).ok);
  // The next open lands 3.5 s after the stop: inside a 4 s cooldown by half a second.
  const tStop = now() - 100;
  feed(3, () => PX0);
  assert.ok(ledger.decide({ t: tStop + 3_500, kind: 'open', dir: -1, stake: 1, lev: 2000 }).ok);
  feed(3, () => PX0);
  assert.ok(!updates.some((u) => u.event?.kind === 'refused'), 'not refused');
  assert.equal(updates.filter((u) => u.event?.kind === 'opened').length, 2, 'it opened when the cooldown ended');
  assert.ok(store.creditOf('p1') < 20e6);
});

/*
 * The entry fill delay on real money — 19 Oct 2026. The stake is reserved at
 * the press and the entry written where the engine fills it, a second on: the
 * tick the browser's own engine fills on.
 */
function delayed(creditUsd = 20) {
  const store = openStore(':memory:');
  store.upsertPlayer('p1', 'web3', 'p1', null);
  store.refundEntry('p1', creditUsd * 1e6);
  const fills: { tOpen: number; pxOpen: number }[] = [];
  const spy = { ...store, fillTrade: (id: number, tOpen: number, pxOpen: number) => { fills.push({ tOpen, pxOpen }); store.fillTrade(id, tOpen, pxOpen); } };
  const updates: LedgerUpdate[] = [];
  const cfg = { ...MONEY, ENTRY_FILL_DELAY_MS: 1_000 };
  const ledger = createLedger({ playerId: 'p1', coin: 'PUMP', cfg, from: T0 - 1, store: spy, notify: (u) => updates.push(u) });
  let t = T0;
  const tick = (px: number) => { ledger.tick(t, px); t += 200; };
  return { store, ledger, updates, fills, tick, now: () => t, settle: () => ledger.step(t + LAG_MS) };
}

test('a delayed open reserves the stake at the press and enters at the fill tick', () => {
  const { store, ledger, updates, fills, tick, now, settle } = delayed(20);
  for (let i = 0; i < 10; i++) tick(PX0);
  const pressedAt = now() - 200; // the last tick the player was shown
  assert.ok(ledger.decide({ t: pressedAt, kind: 'open', dir: 1, stake: 5 }).ok);
  // The price moves inside the second; the press must not get the old price.
  for (let i = 0; i < 4; i++) tick(PX0 * 1.0001);
  settle();
  assert.equal(store.creditOf('p1'), 15e6, 'reserved at the press');
  assert.equal(fills.length, 0, 'not filled before the second is up');
  assert.notEqual(updates.at(-1)?.event?.kind, 'opened');
  tick(PX0 * 1.0002); // pressedAt + 1000: the fill tick
  settle();
  assert.deepEqual(fills, [{ tOpen: pressedAt + 1_000, pxOpen: PX0 * 1.0002 }]);
  assert.equal(updates.at(-1)!.event?.kind, 'opened');
  assert.ok(ledger.openTrade !== null);
});

test('leaving before a delayed open fills gives the stake back and records no trade', () => {
  const { store, ledger, updates, fills, tick, now, settle } = delayed(20);
  for (let i = 0; i < 10; i++) tick(PX0);
  ledger.decide({ t: now() - 200, kind: 'open', dir: -1, stake: 5 });
  tick(PX0);
  settle();
  assert.equal(store.creditOf('p1'), 15e6);
  ledger.close();
  assert.equal(store.creditOf('p1'), 20e6, 'refunded in full');
  assert.equal(fills.length, 0);
  assert.equal(ledger.openTrade, null);
  assert.equal(updates.at(-1)!.event, undefined, 'the balance only: the screen never showed this trade');
  assert.equal(updates.at(-1)!.creditMicro, 20e6);
  assert.equal(store.refundOpenTrades(), 0, 'no row left open');
});
