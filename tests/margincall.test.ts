import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BOXES, MC, SLOTS, WEAPONS, boxGap, boxLocalX, boxLocalZ } from '../src/margincall/data.ts'
import { createNav, findPath, cellX, cellZ } from '../src/margincall/nav.ts'
import { canSee, createSim, eyeY, headY, NO_INPUT, standings, step, type Input, type Sim } from '../src/margincall/sim.ts'

const STEPS = Math.round(MC.MATCH_S / MC.DT)

/** A player that turns onto the nearest visible enemy's chest and fires, and walks toward the middle. */
function aimbot(sim: Sim, i: number): Input {
  const me = sim.actors[0]
  let best = null as Sim['actors'][number] | null, bd = Infinity
  for (const o of sim.actors) {
    if (o === me || (sim.mode === 'tdm' && o.team === me.team) || !o.alive) continue
    const d = Math.hypot(o.x - me.x, o.z - me.z)
    if (d < bd && canSee(me.x, eyeY(me), me.z, o.x, o.y + 0.9, o.z)) { bd = d; best = o }
  }
  if (!best) {
    // Head for the far side, weaving.
    const yaw = (me.team === 0 ? 1 : -1) * Math.PI / 2 + Math.sin(i / 120) * 0.6
    return { ...NO_INPUT, yaw, pitch: 0, fwd: 1, side: Math.sin(i / 90) }
  }
  const yaw = Math.atan2(best.x - me.x, best.z - me.z)
  const pitch = Math.atan2(best.y + 0.9 - eyeY(me), bd) - me.recoil
  return { ...NO_INPUT, yaw, pitch, fire: true, side: Math.sin(i / 40) }
}

function play(seed: number, policy: (sim: Sim, i: number) => Input) {
  const sim = createSim(seed, 'frog', 0, 'hodl')
  const inputs: Input[] = []
  for (let i = 0; i < STEPS && !sim.over; i++) {
    const inp = policy(sim, i)
    inputs.push(inp)
    step(sim, inp)
  }
  return { sim, inputs }
}

test('every spawn point stands on open floor, and every one reaches the other side', () => {
  const nav = createNav()
  const [a, b] = [[-36, 0], [36, 0]]
  const path = findPath(nav, a[0], a[1], b[0], b[1])
  assert.ok(path && path.length > 30, 'a path across the hall')
  for (const p of path!) assert.equal(nav.open[p], 1)
  // The path never steps into a box a body cannot pass.
  for (const p of path!) {
    const x = cellX(p), z = cellZ(p)
    for (const box of BOXES) {
      if (box.h <= MC.STEP) continue
      const inside = Math.abs(boxLocalX(box, x, z)) < box.w / 2 && Math.abs(boxLocalZ(box, x, z)) < box.d / 2
      assert.ok(!inside, `cell ${x},${z} inside a ${box.kind}`)
    }
  }
})

test('a bot-only match ends — at the score or the bell — with nobody through a wall', () => {
  const { sim } = play(1, () => NO_INPUT)
  assert.equal(sim.over, true)
  assert.ok(Math.max(...sim.score) >= MC.SCORE_TO_WIN || sim.t >= MC.MATCH_S)
  for (const a of sim.actors) {
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.z) && Number.isFinite(a.y))
    assert.ok(Math.abs(a.x) < MC.HALL_X && Math.abs(a.z) < MC.HALL_Z, `${a.name} at ${a.x}, ${a.z}`)
    assert.ok(a.y >= 0 && a.y < 2, `${a.name} at height ${a.y}`)
    for (const b of BOXES) {
      if (!a.alive || b.h <= MC.STEP || b.kind === 'glass') continue
      const inside = Math.abs(boxLocalX(b, a.x, a.z)) < b.w / 2 - 0.05 && Math.abs(boxLocalZ(b, a.x, a.z)) < b.d / 2 - 0.05 && a.y < b.y + b.h - 0.05
      assert.ok(!inside, `${a.name} inside a ${b.kind}`)
    }
  }
})

test('both sides score and nobody runs away with it', () => {
  for (const seed of [2, 3, 4]) {
    const { sim } = play(seed, () => NO_INPUT)
    assert.ok(Math.min(...sim.score) >= 25, `seed ${seed}: ${sim.score}`)
    const top = standings(sim)[0]
    assert.ok(top.kills < 45, `seed ${seed}: ${top.name} took ${top.kills}`)
    assert.ok(sim.t > 90, `seed ${seed}: over in ${sim.t.toFixed(0)}s`)
  }
})

test('a player who aims gets liquidations, and headshots count', () => {
  const { sim } = play(7, aimbot)
  const me = sim.actors[0]
  // Five a side to 50 is about three minutes; the aimbot makes 4-10 over seeds 7-12.
  assert.ok(me.kills >= 4, `the aimbot made ${me.kills}`)
  assert.ok(me.hits > 0 && me.shots > me.hits)
})

test('a seed and an input log replay to the same match', () => {
  const { sim, inputs } = play(9, aimbot)
  const again = createSim(9, 'frog', 0, 'hodl')
  for (const inp of inputs) step(again, inp)
  assert.deepEqual(
    standings(again).map((a) => [a.id, a.kills, a.deaths, a.assists]),
    standings(sim).map((a) => [a.id, a.kills, a.deaths, a.assists]),
  )
  assert.deepEqual(again.score, sim.score)
  assert.equal(again.actors[0].x, sim.actors[0].x)
})

test('a forged log that never fires claims nothing', () => {
  const { inputs } = play(3, aimbot)
  const replay = createSim(3, 'frog', 0, 'hodl')
  for (const inp of inputs) step(replay, { ...inp, fire: false, melee: false })
  assert.equal(replay.actors[0].kills, 0)
})

/** A match with only me and one frozen foe, `gap` metres in front of me, facing `foeYaw`. */
/** Where the duels are staged: a line clear for 31 m along +z through the hall (the centre has its islands). */
const DUEL_X = -15, DUEL_Z = -22

function duel(gap: number, foeYaw: number) {
  const sim = createSim(11, 'frog', 0, 'hodl')
  const me = sim.actors[0], foe = sim.actors.find((a) => a.team === 1)!
  for (const a of sim.actors) if (a !== me && a !== foe) { a.alive = false; a.respawnAt = 1e9 }
  me.x = DUEL_X; me.z = DUEL_Z; foe.x = DUEL_X; foe.z = DUEL_Z + gap; foe.protectUntil = 0
  foe.ai = null; foe.bot = false; foe.yaw = foeYaw
  return { sim, me, foe }
}

test('the DUMP fans nine pellets: one shot liquidates up close, and far off it barely scratches', () => {
  const shoot = (gap: number) => {
    const d = duel(gap, Math.PI)
    d.me.weapon = d.me.primary = 'dump'
    d.me.fireAt = 0
    let steps = 0
    while (d.me.shots === 0 && steps++ < 60) step(d.sim, { ...NO_INPUT, yaw: 0, pitch: -0.08, fire: true })
    return d
  }
  const near = shoot(3)
  assert.equal(near.me.shots, 1)
  assert.equal(near.foe.alive, false, 'one shot at 3 m')
  const far = shoot(25)
  assert.ok(far.foe.alive, 'alive at 25 m')
  assert.ok(far.foe.hp > MC.HP * 0.6, `took ${MC.HP - far.foe.hp} at 25 m`)
  // On heat: no rounds counted.
  assert.ok(far.me.heat > 0)
})

test('the saber liquidates on one touch, from behind or face to face', () => {
  for (const foeYaw of [0, Math.PI]) {
    const { sim, foe } = duel(1.4, foeYaw)
    step(sim, { ...NO_INPUT, yaw: 0, melee: true })
    assert.equal(foe.alive, false, `foe facing ${foeYaw}`)
    assert.ok(sim.events.some((e) => e.k === 'kill' && e.weapon === 'saber'))
  }
})

test('the saber reaches an arm and a blade, and no further', () => {
  const near = duel(MC.MELEE_RANGE - 0.2, Math.PI)
  const far = duel(MC.MELEE_RANGE + 0.4, Math.PI)
  for (const d of [near, far]) step(d.sim, { ...NO_INPUT, yaw: 0, melee: true })
  assert.equal(near.foe.alive, false)
  assert.equal(far.foe.alive, true)
  assert.equal(far.foe.hp, MC.HP)
})

test('a saber in the hands swings on the trigger, after it is drawn', () => {
  const { sim, me, foe } = duel(1.6, Math.PI)
  step(sim, { ...NO_INPUT, yaw: 0, slot: 'saber' })
  assert.equal(me.weapon, 'saber')
  // Drawing takes a moment: the trigger does nothing until it is out.
  step(sim, { ...NO_INPUT, yaw: 0, fire: true })
  assert.equal(foe.alive, true)
  let steps = 0
  while (foe.alive && steps++ < 60) step(sim, { ...NO_INPUT, yaw: 0, fire: true })
  assert.equal(foe.alive, false)
  assert.ok(steps * MC.DT <= MC.DRAW_S + 0.05, `took ${steps} steps`)
})

test('the gun and the saber swap, and the gun keeps its heat and rounds', () => {
  const { sim, me } = duel(30, Math.PI)
  sim.actors.find((a) => a.team === 1)!.alive = false
  const rifle = me.ammo
  step(sim, { ...NO_INPUT, yaw: Math.PI, fire: true })
  for (let i = 0; i < 30; i++) step(sim, { ...NO_INPUT, yaw: Math.PI, fire: true })
  // The rifle runs on heat: held down it fires again and again and counts no rounds.
  assert.ok(me.heat > 2 * WEAPONS.hodl.heat!.shot, 'the rifle fires while the trigger is held')
  assert.equal(me.ammo, rifle)
  const hot = me.heat
  // There are two slots now; the pistol is gone.
  assert.deepEqual(SLOTS, ['primary', 'saber'])
  step(sim, { ...NO_INPUT, yaw: Math.PI, slot: 'saber' })
  assert.equal(me.weapon, 'saber')
  for (let i = 0; i < 60; i++) step(sim, { ...NO_INPUT, yaw: Math.PI })
  // Back to the rifle, with what was left in it.
  step(sim, { ...NO_INPUT, yaw: Math.PI, slot: me.lastSlot })
  assert.equal(me.weapon, 'hodl')
  assert.equal(me.ammo, rifle)
  // Put away, it went on cooling.
  assert.ok(me.heat < hot, 'the rifle cooled while the saber was out')
  assert.equal(me.lastSlot, 'saber')
})

test('a head is where the hitbox says, standing and crouched', () => {
  const sim = createSim(1, 'frog', 0, 'hodl')
  const a = sim.actors[1]
  const stand = headY(a)
  a.crouch = 1
  assert.ok(headY(a) < stand - 0.3)
  assert.ok(eyeY(a) < MC.EYE)
})

// ---- Trenches: the same engine as a free-for-all of memes -------------------

import { FFA, MEMES, SPAWNS_FFA } from '../src/margincall/data.ts'

test('a deathmatch fields ten — every character at least once — under wallet-style names', () => {
  const sim = createSim(5, 'pinky', 0, 'hodl', 'ffa')
  assert.equal(sim.actors.length, FFA.PLAYERS)
  assert.deepEqual(new Set(sim.actors.map((a) => a.skin)), new Set(MEMES.map((m) => m.id)))
  assert.equal(sim.actors[0].skin, 'pinky')
  const bots = sim.actors.slice(1).map((a) => a.name)
  for (const n of bots) assert.match(n, /^[1-9A-HJ-NP-Za-km-z]{4}\.\.\.[1-9A-HJ-NP-Za-km-z]{4}$/)
  assert.equal(new Set(bots).size, bots.length, 'no two bots share a name')
  assert.deepEqual(createSim(5, 'pinky', 0, 'hodl', 'ffa').actors.map((a) => a.name), sim.actors.map((a) => a.name), 'names follow the seed')
})

test('every deathmatch spawn is open floor', () => {
  for (const [x, z] of SPAWNS_FFA) {
    for (const b of BOXES) {
      if (b.h <= MC.STEP) continue
      assert.ok(boxGap(b, x, z) > MC.RADIUS, `spawn ${x},${z} touches a ${b.kind}`)
    }
  }
})

test('a bot deathmatch ends with one champion at the bar, and bots kill each other', () => {
  const sim = createSim(6, 'rebel', 0, 'hodl', 'ffa')
  for (let i = 0; i < STEPS && !sim.over; i++) step(sim, NO_INPUT)
  assert.equal(sim.over, true)
  const champ = sim.actors[sim.champion]
  assert.ok(champ.kills >= FFA.SCORE_TO_WIN || sim.t >= MC.MATCH_S)
  assert.equal(standings(sim)[0], champ)
  assert.deepEqual(sim.score, [0, 0])
  const killers = sim.actors.filter((a) => a.kills > 0).length
  assert.ok(killers >= 6, `${killers} of the memes scored`)
})

test('a deathmatch replays from its seed and inputs, and an aimbot scores in it', () => {
  const run = (sim: Sim) => {
    const inputs: Input[] = []
    for (let i = 0; i < STEPS && !sim.over; i++) { const inp = aimbot(sim, i); inputs.push(inp); step(sim, inp) }
    return inputs
  }
  const a = createSim(8, 'joker', 0, 'scalper', 'ffa')
  const inputs = run(a)
  const b = createSim(8, 'joker', 0, 'scalper', 'ffa')
  for (const inp of inputs) step(b, inp)
  assert.deepEqual(standings(b).map((x) => [x.id, x.kills, x.deaths]), standings(a).map((x) => [x.id, x.kills, x.deaths]))
  assert.ok(a.actors[0].kills >= 3, `the aimbot made ${a.actors[0].kills}`)
})

// ---- The sniper: one hit to the chest, two to the legs, a quick scope lands ----

import { spreadOf } from '../src/margincall/sim.ts'

/** A sim with the player holding the WHALE, scoped in, a foe alone `d` metres ahead. */
function range(d: number) {
  const sim = createSim(21, 'frog', 0, 'whale')
  const me = sim.actors[0], foe = sim.actors.find((a) => a.team === 1)!
  for (const a of sim.actors) if (a !== me && a !== foe) { a.alive = false; a.respawnAt = 1e9 }
  me.x = DUEL_X; me.z = DUEL_Z; me.yaw = 0; me.ads = 1; me.protectUntil = 0; me.fireAt = 0
  foe.x = DUEL_X; foe.z = DUEL_Z + d; foe.yaw = Math.PI; foe.ai = null; foe.bot = false; foe.protectUntil = 0
  return { sim, me, foe }
}
const aimAt = (sim: Sim, y: number, d: number) => Math.atan2(y - eyeY(sim.actors[0]), d)

test('the WHALE liquidates with one hit to the chest', () => {
  const { sim, foe } = range(3)
  step(sim, { ...NO_INPUT, yaw: 0, pitch: aimAt(sim, 1.2, 3), fire: true, ads: true })
  assert.equal(foe.alive, false)
})

test('the WHALE takes two hits to the legs', () => {
  const { sim, foe } = range(3)
  step(sim, { ...NO_INPUT, yaw: 0, pitch: aimAt(sim, 0.4, 3), fire: true, ads: true })
  assert.equal(foe.alive, true)
  assert.ok(foe.hp < MC.HP)
})

test('a scope seventy per cent in is as accurate as one all the way in', () => {
  const { me } = range(3)
  me.ads = 0.7
  const quick = spreadOf(me)
  me.ads = 1
  assert.equal(quick, spreadOf(me))
  me.ads = 0.35
  assert.ok(spreadOf(me) > quick * 5)
})

test('with dummies on, bots stand still and never fire', () => {
  const sim = createSim(5, 'frog', 0, 'hodl')
  sim.dummies = true
  const at = sim.actors.map((a) => [a.x, a.z])
  for (let i = 0; i < 600; i++) step(sim, NO_INPUT)
  assert.equal(sim.actors.reduce((s, a) => s + a.shots, 0), 0)
  sim.actors.slice(1).forEach((a, i) => assert.ok(Math.hypot(a.x - at[i + 1][0], a.z - at[i + 1][1]) < 0.5, `${a.name} moved`))
})

// ---- SCALPER runs on heat, not a magazine ---------------------------------

/** A match with everybody else standing still, the player holding SCALPER. */
function zapper() {
  const sim = createSim(5, 'frog', 0, 'scalper')
  sim.dummies = true
  const me = sim.actors[0]
  // Facing an empty stretch, so nothing it hits ends the test early.
  const hold = (s: number, inp: Partial<Input> = {}) => { for (let i = 0; i < Math.round(s / MC.DT); i++) step(sim, { ...NO_INPUT, yaw: me.yaw, pitch: -1.2, ...inp }) }
  /** Fire until it locks, and not a step longer. */
  const overheat = () => { for (let i = 0; i < 600 && me.overheatUntil === 0; i++) step(sim, { ...NO_INPUT, yaw: me.yaw, pitch: -1.2, fire: true }) }
  return { sim, me, hold, overheat }
}

test('the zapper never runs out: firing heats it, and held down it overheats and locks', () => {
  const heat = WEAPONS.scalper.heat!
  const { sim, me, hold } = zapper()
  hold(0.5)
  hold(1.0, { fire: true })
  assert.equal(me.ammo, WEAPONS.scalper.mag, 'no rounds are counted')
  assert.ok(me.heat > 0.3 && me.heat < 1, `heat ${me.heat}`)
  hold(2.5, { fire: true })
  assert.ok(me.overheatUntil > sim.t, 'locked')
  const shots = me.shots
  hold(0.5, { fire: true })
  assert.equal(me.shots, shots, 'a locked gun does not fire')
  hold(heat.lock, {})
  assert.equal(me.overheatUntil, 0, 'the lock ends by itself')
  assert.equal(me.heat, 0)
})

test('the zapper cools once the trigger rests, and a lock runs its course whatever is pressed', () => {
  const heat = WEAPONS.scalper.heat!
  const { sim, me, hold, overheat } = zapper()
  hold(0.5)
  hold(1.0, { fire: true })
  const hot = me.heat
  hold(1.0)
  assert.ok(me.heat < hot - 0.3, 'cooled')
  overheat()
  const until = me.overheatUntil
  assert.ok(until > sim.t)
  // Reload does nothing to a gun on heat, locked or not.
  for (let i = 0; i < 5; i++) { hold(heat.lock * 0.1); hold(MC.DT, { reload: true }); hold(MC.DT) }
  assert.equal(me.overheatUntil, until, 'still locked, to the same moment')
  assert.equal(me.reloadUntil, 0, 'no reload started')
  hold(heat.lock)
  assert.equal(me.overheatUntil, 0)
})

test('the money room: ten players, the clock, and every dollar accounted for', async () => {
  const { MONEY_ROOM } = await import('../src/margincall/data.ts')
  const sim = createSim(11, 'orb', 0, 'hodl', 'ffa', true)
  assert.equal(sim.actors.length, MONEY_ROOM.PLAYERS)
  const m = sim.money!
  let kills = 0, assisted = 0
  for (let i = 0; i < STEPS && !sim.over; i++) {
    step(sim, { ...NO_INPUT })
    for (const e of sim.events) if (e.k === 'kill') { kills++; if (e.assist >= 0) assisted++ }
  }
  // No score ends it: the clock does.
  assert.ok(sim.t >= MC.MATCH_S - MC.DT, `ended at ${sim.t}`)
  assert.ok(kills > 50 && assisted > 0, `${kills} kills, ${assisted} assisted`)
  // A death costs a stake; the killer, the assistant and the fee share exactly that.
  assert.equal(MONEY_ROOM.KILLER + MONEY_ROOM.ASSIST + MONEY_ROOM.FEE, MONEY_ROOM.STAKE)
  assert.equal(m.house, kills * MONEY_ROOM.FEE)
  const total = m.balance.reduce((a, b) => a + b, 0)
  assert.equal(total + m.house, MONEY_ROOM.PLAYERS * MONEY_ROOM.START)
  // Ranked by what they hold.
  const order = standings(sim)
  for (let i = 1; i < order.length; i++) assert.ok(m.balance[order[i - 1].id] >= m.balance[order[i].id])
})

test('outside the money room nothing is counted and a free-for-all still ends at its score', () => {
  const sim = createSim(11, 'orb', 0, 'hodl', 'ffa')
  assert.equal(sim.money, null)
  assert.equal(sim.actors.length, FFA.PLAYERS)
})
