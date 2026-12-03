import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cashtags, oauthHeader, parsePost, percent, weightedLength } from '../server/x.ts'

// The worked example from X's own "Creating a signature" page. The whole
// point of a hand-rolled signer is that this vector exists to pin it.
test('oauth 1.0a signature matches the documented example', () => {
  const header = oauthHeader({
    method: 'POST',
    url: 'https://api.twitter.com/1.1/statuses/update.json',
    params: {
      include_entities: 'true',
      status: 'Hello Ladies + Gentlemen, a signed OAuth request!',
    },
    consumerKey: 'xvz1evFS4wEEPTGEFPHBog',
    consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
    token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
    tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
    nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
    timestamp: 1318622958,
  })
  assert.match(header, /oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"/)
  assert.match(header, /^OAuth oauth_consumer_key="xvz1evFS4wEEPTGEFPHBog", oauth_nonce=/)
})

test('percent-encoding is RFC 3986, not encodeURIComponent', () => {
  assert.equal(percent("a b!'()*~"), 'a%20b%21%27%28%29%2A~')
})

test('a queued post parses headers, body and the 280 limit', () => {
  const p = parsePost('image: post-ticket-1600x900.png\nreply: liq.fun/tournament\n\nA free tournament.\n\nTickets now.\n')
  assert.deepEqual(p, { text: 'A free tournament.\n\nTickets now.', image: 'post-ticket-1600x900.png', video: null, rest: ['liq.fun/tournament'] })
  assert.deepEqual(parsePost('Just text'), { text: 'Just text', image: null, video: null, rest: [] })
  // A thread: --- splits the body, and a reply: header lands after the lot.
  const t = parsePost('reply: last\n\none\n\n---\n\ntwo\n\n---\n\nthree')
  assert.deepEqual(t.text, 'one')
  assert.deepEqual(t.rest, ['two', 'three', 'last'])
  assert.throws(() => parsePost('ok\n---\n' + 'x'.repeat(281)), /part 2 counts as 281/)
  assert.equal(parsePost('video: clips/liq.mp4\n\nboom').video, 'clips/liq.mp4')
  assert.throws(() => parsePost('image: a.png\nvideo: b.mp4\n\nx'), /not both/)
  assert.throws(() => parsePost('image: x.png\n\n'), /no text/)
  assert.throws(() => parsePost('x'.repeat(281)), /281 characters/)
})

// The bug this cost an afternoon to find: our own domain is 7 characters and
// X charges 23 for it, so a post that measures inside the limit here is
// refused there — with a 403 that says nothing about length.
test('a URL counts as 23 characters however short', () => {
  assert.equal(weightedLength('liq.fun'), 23)
  assert.equal(weightedLength('go to liq.fun now'), 23 + 'go to  now'.length)
  assert.equal(weightedLength('https://liq.fun/tournament'), 23)
  assert.equal(weightedLength('no domain here'), 14)
  const body = 'x'.repeat(258) + ' liq.fun'
  assert.equal(body.length, 266)
  assert.throws(() => parsePost(body), /counts as 282/)
})

test('more than one cashtag is refused before it reaches X', () => {
  assert.equal(cashtags('Trade $PUMP at 10,000x. Earn $LIQ.'), 2)
  assert.equal(cashtags('pump.fun: $68.7M in 30 days. 1% = $687K a month.'), 2)
  assert.equal(cashtags('$1,000 became $58,279 on real $PUMP'), 1)
  assert.throws(() => parsePost('Trade $PUMP. Earn $LIQ.'), /2 cashtags/)
  assert.doesNotThrow(() => parsePost('Trade $PUMP. Earn LIQ: 100 for every $1.'))
})
