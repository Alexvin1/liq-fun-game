import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { decodeNet, parseAtlas, NO_POSITION, ROLE_BITTER, ROLE_MN9, ROLE_SUGAR } from '../src/ui/flyNet.ts'

// Written by `net_of` in scripts/fly/brain.py for three fired neurons — 5 (four
// spikes), 7 (one), 300 (two) — wired 5→7 (+3), 5→300 (−2), 7→5 (+1),
// 300→5 (+4) and 300→9 (+9, to a neuron that did not fire).
const FIXTURE = 'AwAFAqUCBAECBAAAAAEAAgAAAACAAgABAAAA'

test('a window of firing reads as the brain wrote it', () => {
  const net = decodeNet(FIXTURE)!
  assert.deepEqual([...net.idx], [5, 7, 300])
  assert.deepEqual([...net.count], [4, 1, 2])
  // Strongest first by weight times spikes sent; the edge to 9 is not drawn.
  const edges = [...net.from].map((f, i) => [net.idx[f], net.idx[net.to[i]], net.inhibit[i]])
  assert.deepEqual(edges, [[5, 7, 0], [300, 5, 0], [5, 300, 1], [7, 5, 0]])
})

test('anything that is not a window reads as nothing', () => {
  assert.equal(decodeNet('!!!'), null)
  assert.equal(decodeNet(''), null)
  assert.equal(decodeNet(FIXTURE.slice(0, 12)), null)
})

test('the shipped atlas places the model and marks the neurons the fly trades on', () => {
  const buf = readFileSync(new URL('../media/fly/atlas.bin', import.meta.url))
  const atlas = parseAtlas(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))!
  assert.equal(atlas.n, 138639)
  let placed = 0, sugar = 0, bitter = 0, mn9 = 0
  for (const k of atlas.kind) {
    if ((k & 15) !== NO_POSITION) placed++
    const role = k >> 4
    if (role === ROLE_SUGAR) sugar++
    if (role === ROLE_BITTER) bitter++
    if (role === ROLE_MN9) mn9++
  }
  assert.equal(placed, 138625)
  assert.equal(mn9, 2)
  assert.ok(sugar >= 20 && bitter >= 20, `sugar ${sugar}, bitter ${bitter}`)
  assert.ok(atlas.aspect > 1.5 && atlas.aspect < 2.5, `a brain is wider than it is tall: ${atlas.aspect}`)
  // Acetylcholine is FlyWire's most common prediction by far.
  const tally = new Array(7).fill(0)
  for (const t of atlas.nt) tally[t]++
  assert.equal(tally.indexOf(Math.max(...tally)), 1)
})
