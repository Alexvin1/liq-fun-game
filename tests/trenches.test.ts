import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createSim, lineOfSight, NO_INPUT, standings, step, TR, type Input, type Sim } from '../src/trenches/sim.ts'

const STEPS = Math.round(TR.MATCH_S / TR.DT)

/** A player that aims at the nearest bot it can see and fires within range. */
function aimbot(sim: Sim, i: number): Input {
  const me = sim.actors[0]
  let best = null as (typeof me) | null, bd = Infinity
  for (const o of sim.actors) {
    if (o === me || !o.alive) continue
    const d = Math.hypot(o.x - me.x, o.z - me.z)
    if (d < bd && lineOfSight(me.x, me.z, o.x, o.z)) { bd = d; best = o }
  }
  return {
    mx: Math.sin(i / 90), mz: Math.cos(i / 130),
    aim: best ? Math.atan2(best.x - me.x, best.z - me.z) : me.aim,
    fire: !!best && bd < 24, reload: false,
  }
}

function play(seed: number, policy: (sim: Sim, i: number) => Input) {
  const sim = createSim(seed, 'frog')
  const inputs: Input[] = []
  for (let i = 0; i < STEPS && !sim.over; i++) {
    const inp = policy(sim, i)
    inputs.push(inp)
    step(sim, inp)
  }
  return { sim, inputs }
}

test('a match ends at the bell, with nobody off the map', () => {
  const { sim } = play(1, () => NO_INPUT)
  assert.equal(sim.over, true)
  for (const a of sim.actors) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.z))
    assert.ok(Math.abs(a.x) <= TR.ARENA && Math.abs(a.z) <= TR.ARENA, `${a.name} at ${a.x}, ${a.z}`)
  }
})

test('the bots fight each other, not only the player', () => {
  const { sim } = play(2, () => NO_INPUT)
  const botKills = sim.actors.filter((a) => a.bot).reduce((n, a) => n + a.kills, 0)
  assert.ok(botKills >= 10, `bots made ${botKills} liquidations`)
})

test('a seed and an input log replay to the same match — what a server check would rely on', () => {
  const { sim, inputs } = play(9, aimbot)
  const again = createSim(9, 'frog')
  for (const inp of inputs) step(again, inp)
  assert.deepEqual(
    standings(again).map((a) => [a.id, a.kills, a.deaths]),
    standings(sim).map((a) => [a.id, a.kills, a.deaths]),
  )
  assert.equal(again.actors[0].x, sim.actors[0].x)
  assert.ok(sim.actors[0].kills > 0, 'the aimbot liquidated somebody')
})

test('a forged input log cannot claim a different score', () => {
  const { sim, inputs } = play(3, aimbot)
  const forged = inputs.map((inp) => ({ ...inp, fire: false }))
  const replay = createSim(3, 'frog')
  for (const inp of forged) step(replay, inp)
  assert.equal(replay.actors[0].kills, 0)
  assert.notEqual(replay.actors[0].kills, sim.actors[0].kills)
})
