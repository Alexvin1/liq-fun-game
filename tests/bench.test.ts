import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { COINS, parseCoin, DEFAULT_COIN } from '../src/feed/hyperliquid.ts';

/*
 * What separates the game from a test room.
 *
 * The relay's `isBench` is not importable — `relay.ts` opens sockets and a
 * database at module load — so what is pinned here is the rule it depends on:
 * a coin switch that resolves to something other than the main coin, which is
 * the only way a player can reach a bench at all.
 *
 * The rule itself is worth stating because getting it wrong costs real money.
 * `isBench` compared the *source* alone until 3 Sep 2026, which was correct
 * while every bench was a different source and became a hole the moment a
 * second coin ran on the main one: a run on `agg:LIT` would have been charged
 * a dollar and stored on a leaderboard beside runs on a different asset, with
 * a barrier computed from a `k` fitted on neither.
 */
test('HYPE is a coin the switch can reach, and is not the main one', () => {
  // The roles swapped on 3 Sep 2026. HYPE stays as a bench rather than being
  // dropped: a baseline to compare against costs one socket.
  assert.ok((COINS as readonly string[]).includes('HYPE'));
  assert.equal(parseCoin('HYPE'), 'HYPE');
  assert.notEqual(parseCoin('HYPE'), DEFAULT_COIN);
});

test('anything unknown falls back to the main coin rather than a dead room', () => {
  /*
   * The failure this prevents: an unknown room is refused with a close frame,
   * and a client that reads a refusal as a dropped connection retries forever.
   * `RelayFeed` now stops on 1008 — this is the other half, so a typo never
   * gets that far.
   */
  for (const junk of ['', null, undefined, 'DOGE', 'lit ', 'HYPE;drop']) {
    assert.equal(parseCoin(junk as string), DEFAULT_COIN, `${String(junk)} should fall back`);
  }
});

test('the main coin is PUMP, and LIT and HYPE are benches', () => {
  /*
   * One constant read by two processes: the relay takes `coins[0]` from it and
   * the browser its default. They cannot disagree unless `COIN=` is set on the
   * relay — which is worth knowing, because a disagreement is silent: every
   * player lands in a room that is never charged and never scored.
   */
  assert.equal(DEFAULT_COIN, 'PUMP');
  assert.ok((COINS as readonly string[]).includes('HYPE'), 'still reachable as a bench');
  assert.ok((COINS as readonly string[]).includes('LIT'), 'the room it replaced, a bench now');
});
