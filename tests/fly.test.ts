import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createFlyHub } from '../server/fly.ts'

test('the fly hub takes only its own token', () => {
  const hub = createFlyHub('s3cret-token')
  assert.equal(hub.authorised('Bearer s3cret-token'), true)
  assert.equal(hub.authorised('Bearer s3cret-tokeN'), false)
  assert.equal(hub.authorised(undefined), false)
  assert.equal(createFlyHub('').authorised('Bearer '), false, 'no token configured means off')
  hub.close()
})

test('a batch keeps known kinds, the latest state and the recent decisions', () => {
  const hub = createFlyHub('t')
  const taken = hub.ingest([
    { kind: 'state', balance: 1000 },
    { kind: 'think', mn9: 31 },
    { kind: 'nonsense' },
    'not an object',
    { kind: 'state', balance: 980 },
    { kind: 'think', mn9: 62, pad: 'x'.repeat(20_000) },
  ])
  assert.equal(taken, 3)
  const snap = hub.snapshot()
  assert.equal((snap.state as unknown as { balance: number }).balance, 980)
  assert.deepEqual(snap.thinks.map((t) => t.mn9), [31])
  for (let i = 0; i < 60; i++) hub.ingest({ kind: 'think', mn9: i })
  assert.equal(hub.snapshot().thinks.length, 40)
  hub.close()
})

test('a snapshot carries the firing of the latest decision only', () => {
  const hub = createFlyHub('t')
  hub.ingest([{ kind: 'think', mn9: 1, net: 'AAA' }, { kind: 'think', mn9: 2, net: 'BBB' }, { kind: 'think', mn9: 3, net: 'CCC' }])
  const t = hub.snapshot().thinks
  assert.deepEqual(t.map((x) => x.net), [undefined, undefined, 'CCC'])
  assert.deepEqual(t.map((x) => x.mn9), [1, 2, 3])
  hub.close()
})

test('viewers are capped per address', () => {
  const hub = createFlyHub('t')
  const make = () => {
    const out = { status: 0, body: '' }
    const res = {
      writableLength: 0,
      writeHead(s: number) { out.status = s; return res },
      write(c: string) { out.body += c; return true },
      end(c?: string) { if (c) out.body += c; return res },
      on() { return res },
    }
    return { res: res as never, out }
  }
  const seen = Array.from({ length: 7 }, () => make())
  for (const v of seen) hub.stream(v.res, '1.2.3.4', {})
  assert.deepEqual(seen.map((v) => v.out.status), [200, 200, 200, 200, 200, 200, 429])
  assert.match(seen[0].out.body, /"kind":"snapshot"/)
  assert.equal(hub.stats().viewers, 6)
  hub.close()
})
