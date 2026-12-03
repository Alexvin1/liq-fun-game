import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CANDLES } from '../src/engine/config.ts'
import { colorOf, firstCandleAt, liqForMiss, parseCalls, priceAt, progress, returnToPlayer, type Quote } from '../src/engine/candles.ts'
import { openStore } from '../server/store.ts'
import { createCandles } from '../server/candles.ts'

const C = CANDLES.CANDLE_MS

/** Quotes every 200 ms whose price at boundary `from + k·C` is `closes[k]`. */
function tape(from: number, closes: number[]): Quote[] {
  const qs: Quote[] = []
  for (let t = from; t < from + closes.length * C; t += 200) {
    const k = Math.floor((t - from) / C)
    qs.push({ t, px: closes[k]! })
  }
  return qs
}

test('the owner\'s table returns 92.58% at a fair coin, and is very sensitive to accuracy', () => {
  assert.equal(returnToPlayer().toFixed(4), '0.9258')
  // Break-even is 50.53% a candle; 1% ties (p = 0.495) costs about seven points, not two.
  assert.ok(returnToPlayer(CANDLES.PAYTABLE, 0.5053) > 1)
  assert.ok(Math.abs(returnToPlayer(CANDLES.PAYTABLE, 0.495) - 0.858) < 0.001)
  // The pool keeps (1 - fee) - RTP of turnover.
  assert.equal((1 - CANDLES.HOUSE_FEE - returnToPlayer()).toFixed(4), '0.0542')
})

test('candle 1 is the next candle at least 2 s after the call, else the one after it', () => {
  assert.equal(firstCandleAt(100_000), 110_000)
  assert.equal(firstCandleAt(105_000), 110_000)
  assert.equal(firstCandleAt(108_000), 110_000) // exactly 2 s: still the next one
  assert.equal(firstCandleAt(108_001), 120_000) // under 2 s: the one after
  assert.equal(firstCandleAt(109_999), 120_000)
  for (const lock of [100_000, 100_001, 105_000, 107_999, 108_001, 109_999]) {
    const lead = firstCandleAt(lock) - lock
    assert.ok(lead >= 2_000 && lead <= C + 2_000, `lead ${lead} for ${lock}`)
  }
})

test('calls are exactly ten G or R', () => {
  assert.deepEqual(parseCalls('GRGRGRGRGR'), 'GRGRGRGRGR'.split(''))
  for (const bad of ['GRG', 'GRGRGRGRGRG', 'GRGRGRGRGX', 'grgrgrgrgr', 7, null]) assert.equal(parseCalls(bad), null)
})

test('the price at a boundary is the last quote at or before it, and none within 2 s is an oracle failure', () => {
  const qs = [{ t: 1000, px: 1 }, { t: 1200, px: 2 }, { t: 5000, px: 3 }]
  assert.equal(priceAt(qs, 1200), 2)
  assert.equal(priceAt(qs, 1199), 1)
  assert.equal(priceAt(qs, 3200), 2)
  assert.equal(priceAt(qs, 3201), null)
  assert.equal(priceAt(qs, 999), null)
  assert.equal(colorOf(1, 1), 'T')
  assert.equal(colorOf(1, 1 + 1e-12), 'T')
  assert.equal(colorOf(1, 1.0001), 'G')
})

test('a streak from candle 1 ends at the first miss or tie; ten hits end it at the top', () => {
  const first = 1_000_000
  // prices at boundaries first, first+C, …: up, up, down, up, …
  const qs = tape(first, [100, 101, 102, 101, 102, 103, 104, 105, 106, 107, 108, 108])
  const calls = 'GGGGGGGGGG'.split('') as ('G' | 'R')[]
  const p = progress(calls, first, qs, first + 10 * C)
  assert.equal(p.done, true)
  assert.equal(p.streak, 2) // candle 3 closed 102 → 101: red
  assert.equal(p.candles.length, 3)
  const right = 'GGRGGGGGGG'.split('') as ('G' | 'R')[]
  const q = progress(right, first, qs, first + 10 * C)
  assert.equal(q.streak, 10)
  const tie = tape(first, [100, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 109])
  assert.equal(progress(calls, first, tie, first + 10 * C).streak, 0)
  // Not over yet: halfway through candle 4.
  const mid = progress(right, first, qs, first + 3.5 * C)
  assert.deepEqual([mid.done, mid.streak, mid.candles.length], [false, 3, 3])
})

test('the relay takes the stake once, settles on its own quotes, pays by the table and voids an oracle gap', () => {
  const s = openStore(':memory:')
  s.upsertPlayer('p', 'web3', 'p', null)
  s.adjustCredit('p', 50_000_000, 'test')
  let clock = 1_000_005_000
  let qs: Quote[] = []
  const game = createCandles(s, { quotes: () => qs, now: () => clock, lagMs: 0 })
  const r = game.start('p', 'GGGRRRGGGG', 10)
  assert.ok(r.ok)
  if (!r.ok) return
  // Called 5 s into a candle: the next one opens 5 s later, past the 2 s lead, so it is candle 1.
  assert.equal(r.game.firstAt, 1_000_010_000)
  assert.equal(s.creditOf('p'), 40_000_000)
  assert.equal(game.start('p', 'GGGRRRGGGG', 10).ok, false, 'one game at a time')
  assert.equal(game.start('q', 'GGG', 10).ok, false)
  // Up three, down three, up one, then flat to the end: a streak of 7.
  qs = tape(r.game.firstAt, [1, 1.1, 1.2, 1.3, 1.2, 1.1, 1.0, 1.1, 1.0, 1.0, 1.0, 1.0])
  for (; clock <= r.game.endsAt + 1000; clock += 200) game.step()
  const g = game.game('p', r.game.id)!
  assert.equal(g.status, 'won')
  assert.equal(g.streak, 7)
  assert.equal(g.payoutMicro, 10_000_000 * 16)
  assert.equal(s.creditOf('p'), 40_000_000 + 160_000_000)
  assert.equal(g.candles.length, 8)
  assert.equal(game.game('someone else', r.game.id), null)

  // A gap of more than 2 s at a boundary voids the next game and gives the whole stake back.
  const r2 = game.start('p', 'GGGGGGGGGG', 100)
  assert.ok(r2.ok)
  if (!r2.ok) return
  assert.equal(s.creditOf('p'), 100_000_000)
  qs = tape(r2.game.firstAt, [1, 1.1, 1.2]).filter((q) => q.t < r2.game.firstAt + C - 2500)
  for (; clock <= r2.game.firstAt + 3 * C; clock += 200) game.step()
  assert.equal(game.game('p', r2.game.id)!.status, 'void')
  assert.equal(s.creditOf('p'), 200_000_000)
  const st = s.candleStats()
  assert.equal(st.games, 1)
  assert.equal(st.feeMicro, 200_000)
  // Both stakes count as volume, the voided one too; only the game that played out earned its fee.
  const pub = s.publicStats(0, Date.now() + 1000)
  assert.deepEqual([pub.stakesUsd, pub.candles.games, pub.candles.stakedUsd, pub.candles.feeUsd], [110, 2, 110, 0.2])
  // The same LP pool is the other side: it took the $10 stake, paid $160 and gave the house $0.20.
  assert.ok(Math.abs(pub.lpNetUsd - (10 - 160 - 0.2)) < 1e-9)
})

test('a relay restart voids an open game and gives the stake back', () => {
  const s = openStore(':memory:')
  s.upsertPlayer('p', 'web3', 'p', null)
  s.adjustCredit('p', 5_000_000, 'test')
  const clock = 2_000_000_000
  const a = createCandles(s, { quotes: () => [], now: () => clock, lagMs: 0 })
  assert.ok(a.start('p', 'RRRRRRRRRR', 5).ok)
  assert.equal(s.creditOf('p'), 0)
  createCandles(s, { quotes: () => [], now: () => clock, lagMs: 0 })
  assert.equal(s.creditOf('p'), 5_000_000)
  assert.equal(s.candleLatest('p')!.status, 'void')
})

test('a liquidated game mints 10, 20 or 30 LIQ a dollar by the candle it ended on; a paying one mints none', () => {
  assert.deepEqual([0, 1, 2].map((k) => liqForMiss(k, 20)), [200, 400, 600])
  for (const k of [3, 4, 9, 10]) assert.equal(liqForMiss(k, 20), 0)
  // 13.75 LIQ a dollar staked at a fair coin.
  assert.equal(CANDLES.LIQ_BY_MISS.reduce((a, r, k) => a + r * 0.5 ** (k + 1), 0), 13.75)

  const s = openStore(':memory:')
  s.upsertPlayer('p', 'web3', 'p', null)
  s.adjustCredit('p', 10_000_000, 'test')
  let clock = 3_000_005_000
  let qs: Quote[] = []
  const game = createCandles(s, { quotes: () => qs, now: () => clock, lagMs: 0 })
  const r = game.start('p', 'GGGGGGGGGG', 10)
  assert.ok(r.ok)
  if (!r.ok) return
  // Up, up, then down: the miss is on candle 3, a streak of 2 — liquidated, 30 a dollar.
  qs = tape(r.game.firstAt, [1, 1.1, 1.2, 1.1, 1.1])
  for (; clock <= r.game.firstAt + 3 * C + 1000; clock += 200) game.step()
  const g = game.game('p', r.game.id)!
  assert.deepEqual([g.status, g.streak, g.liq], ['lost', 2, 300])
  assert.equal(s.liqOf('p'), 300)
  assert.equal(s.creditOf('p'), 0)
})
