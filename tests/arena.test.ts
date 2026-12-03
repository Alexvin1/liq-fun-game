import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ARENA_RUN, MC } from '../src/margincall/data.ts'
import { canSee, createSim, eyeY, NO_INPUT, step, type Input, type Sim } from '../src/margincall/sim.ts'
import { decodeInputs, encodeInputs, quantize, toBase64 } from '../src/margincall/inputlog.ts'
import { openStore } from '../server/store.ts'
import { createArena } from '../server/arena.ts'

/** Turns onto the nearest visible enemy and fires, weaving toward the middle otherwise; picks and swaps now and then. */
function player(sim: Sim, i: number): Input {
  const me = sim.actors[0]!
  let best = null as Sim['actors'][number] | null, bd = Infinity
  for (const o of sim.actors) {
    if (o === me || (sim.mode === 'tdm' && o.team === me.team) || !o.alive) continue
    const d = Math.hypot(o.x - me.x, o.z - me.z)
    if (d < bd && canSee(me.x, eyeY(me), me.z, o.x, o.y + 0.9, o.z)) { bd = d; best = o }
  }
  const extra = { pick: i % 900 === 450 ? 'dump' as const : null, slot: i % 1300 === 650 ? 'saber' as const : i % 1300 === 700 ? 'primary' as const : null }
  if (!best) return { ...NO_INPUT, ...extra, yaw: (me.team === 0 ? 1 : -1) * Math.PI / 2 + Math.sin(i / 120) * 0.6, pitch: 0.01 * Math.sin(i / 7), fwd: 1, side: Math.sin(i / 90) }
  return { ...NO_INPUT, ...extra, yaw: Math.atan2(best.x - me.x, best.z - me.z), pitch: Math.atan2(best.y + 0.9 - eyeY(me), bd) - me.recoil, fire: true, side: Math.sin(i / 40), crouch: i % 200 < 30 }
}

/** Plays as a paid match is played: each input quantized before it is stepped. */
function play(seed: number, mode: 'tdm' | 'ffa', steps: number) {
  const sim = createSim(seed, mode === 'ffa' ? 'rebel' : 'frog', 1, 'hodl', mode, false)
  sim.scoreToWin = Infinity
  const log: Input[] = []
  for (let i = 0; i < steps && !sim.over; i++) { const inp = quantize(player(sim, i)); log.push(inp); step(sim, inp) }
  return { sim, log }
}

test('a quantized input log survives the codec exactly, chunk by chunk', () => {
  const { log } = play(11, 'ffa', 2000)
  const enc = { yaw: 0, pitch: 0 }, dec = { yaw: 0, pitch: 0 }
  const back: Input[] = []
  for (let i = 0; i < log.length; i += ARENA_RUN.LOG_CHUNK) back.push(...decodeInputs(encodeInputs(log.slice(i, i + ARENA_RUN.LOG_CHUNK), enc), dec))
  assert.deepEqual(back, log)
  const bytes = encodeInputs(log).length / log.length
  assert.ok(bytes < 8, `${bytes.toFixed(2)} bytes a step`)
})

test('the replay of a decoded log scores what the browser scored', () => {
  for (const mode of ['tdm', 'ffa'] as const) {
    const { sim, log } = play(5, mode, 7200)
    const again = createSim(5, mode === 'ffa' ? 'rebel' : 'frog', 1, 'hodl', mode, false)
    again.scoreToWin = Infinity
    for (const inp of decodeInputs(encodeInputs(log))) step(again, inp)
    assert.ok(sim.actors[0]!.kills > 0, `${mode}: the player scores`)
    assert.equal(again.actors[0]!.kills, sim.actors[0]!.kills, mode)
    assert.equal(again.actors[0]!.assists, sim.actors[0]!.assists, mode)
  }
})

test('a malformed log is refused, not half-read', () => {
  assert.throws(() => decodeInputs(Uint8Array.from([0, 0])))
  assert.throws(() => decodeInputs(Uint8Array.from([0, 100, 0, 0, 0])))
})

test('the store takes the entry once, refuses the broke, mints once, and gives back a lost run', () => {
  const s = openStore(':memory:')
  s.upsertPlayer('p', 'web3', 'p', null)
  s.refundEntry('p', 1_500_000)
  const run = { playerId: 'p', mode: 'ffa', seed: 1, skin: 'rebel', team: 0, weapon: 'hodl', entryMicro: ARENA_RUN.ENTRY_MICRO }
  assert.equal(s.arenaStart({ ...run, id: 'a' }), true)
  assert.equal(s.creditOf('p'), 500_000)
  assert.equal(s.arenaStart({ ...run, id: 'b' }), false, 'half a dollar does not buy a match')
  assert.equal(s.arenaScore('a', 100, 3, 2, 28), 28)
  assert.equal(s.liqOf('p'), 28)
  assert.equal(s.arenaScore('a', 100, 3, 2, 28), null, 'a run is paid once')
  assert.equal(s.liqOf('p'), 28)
  assert.equal(s.publicStats(0, Date.now()).liqMinted, 28)
  s.refundEntry('p', 500_000)
  assert.equal(s.arenaStart({ ...run, id: 'c' }), true)
  assert.equal(s.voidOpenArenaRuns(), 1)
  assert.equal(s.creditOf('p'), 1_000_000, 'the entry of a run we lost comes back')
})

test('the relay replays a streamed match and mints 8 a kill and 2 an assist', async () => {
  const s = openStore(':memory:')
  s.upsertPlayer('p', 'web3', 'p', null)
  s.refundEntry('p', 2_000_000)
  let t = 1_000_000
  const arena = createArena(s, () => t)
  const r = arena.start('p', 'ffa', 'rebel', 'hodl')
  assert.ok(r.ok)
  if (!r.ok) return
  assert.equal(arena.start('p', 'ffa', 'rebel', 'hodl').ok, false, 'one match at a time')
  // The browser's side, on the relay's seed.
  const sim = createSim(r.seed, 'rebel', r.team, 'hodl', 'ffa', false)
  sim.scoreToWin = Infinity
  // Ten seconds of steps in the first instant cannot have been played yet.
  assert.equal(arena.log('p', r.id, 0, toBase64(encodeInputs(Array(600).fill(NO_INPUT)))).ok, false, 'ahead of the clock')
  const state = { yaw: 0, pitch: 0 }
  let sent = 0, pending: Input[] = []
  for (let i = 0; i < 3600; i++) {
    const inp = quantize(player(sim, i)); pending.push(inp); step(sim, inp)
    if (pending.length === ARENA_RUN.LOG_CHUNK) {
      t += ARENA_RUN.LOG_CHUNK * MC.DT * 1000
      const res = arena.log('p', r.id, sent, toBase64(encodeInputs(pending, state)))
      assert.ok(res.ok, JSON.stringify(res))
      sent += pending.length; pending = []
    }
  }
  assert.equal(arena.log('p', r.id, 0, 'AAAA').ok, false, 'a chunk out of order')
  const done = await arena.finish('p', r.id)
  assert.ok(done.ok)
  if (!done.ok) return
  const me = sim.actors[0]!
  assert.ok(me.kills + me.assists > 0, 'something to pay for')
  assert.equal(done.kills, me.kills)
  assert.equal(done.assists, me.assists)
  assert.equal(done.liq, me.kills * 8 + me.assists * 2)
  assert.equal(s.liqOf('p'), done.liq)
  assert.equal(s.creditOf('p'), 1_000_000)
})
