// Posting to X from a queue — the pure half, so it can be tested without a
// network or a key. The IO lives in scripts/post-x.ts.
//
// Signing is OAuth 1.0a with HMAC-SHA1, written here rather than taken from a
// library for the reason `ws` and Pillow were weighed: it is forty lines, the
// spec has a worked example to pin it to, and a posting script is not the
// place to grow a dependency tree. X's own docs still sign v2 requests this
// way for user context, and app-only bearer tokens cannot create posts.
import { createHmac, randomBytes } from 'node:crypto'

// RFC 3986 percent-encoding, which encodeURIComponent nearly is: it leaves
// !'()* alone and the spec does not.
export function percent(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
}

export interface OAuthKeys {
  consumerKey: string
  consumerSecret: string
  token: string
  tokenSecret: string
}

export interface SignInput extends OAuthKeys {
  method: 'GET' | 'POST'
  url: string
  /** Query and form-encoded body parameters. JSON and multipart bodies contribute nothing. */
  params?: Record<string, string>
  nonce?: string
  timestamp?: number
}

/** The Authorization header for one request. */
export function oauthHeader(i: SignInput): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: i.consumerKey,
    oauth_nonce: i.nonce ?? randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(i.timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_token: i.token,
    oauth_version: '1.0',
  }
  const all = { ...(i.params ?? {}), ...oauth }
  const normalised = Object.keys(all)
    .map((k) => [percent(k), percent(all[k]!)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1))
    .map(([k, v]) => `${k}=${v}`)
    .join('&')
  const base = [i.method, percent(i.url), percent(normalised)].join('&')
  const key = `${percent(i.consumerSecret)}&${percent(i.tokenSecret)}`
  const signature = createHmac('sha1', key).update(base).digest('base64')
  const fields: Record<string, string> = { ...oauth, oauth_signature: signature }
  return (
    'OAuth ' +
    Object.keys(fields)
      .sort()
      .map((k) => `${percent(k)}="${percent(fields[k]!)}"`)
      .join(', ')
  )
}

// A queued post is a small text file: optional header lines, a blank line,
// then the post itself. Headers are `image:` (a file in media/social) and
// `reply:` (text posted as the first reply). The link goes in the reply on
// purpose — X bills a post carrying a URL at $0.20 against $0.015 without,
// and a link in the first reply is how the platform's own reach rules are
// usually played anyway.
export interface QueuedPost {
  text: string
  image: string | null
  video: string | null
  /**
   * Everything that follows the first post, in order, each a reply to the one
   * before. A `reply:` header contributes one; a line of `---` in the body
   * splits the rest into as many as it likes.
   *
   * Threads exist because a measurement does not fit in 280 characters and
   * the alternative, a link to a page, is what nobody clicks. The one format
   * that travels on X is the argument itself, laid out in order.
   */
  rest: string[]
}

/**
 * How long X thinks a post is.
 *
 * Every URL counts as exactly 23 characters however short it is, because the
 * platform rewrites it to a t.co link. Our own domain is the trap: `liq.fun`
 * is seven characters here and twenty-three there, so a post measured at 265
 * arrives as 281 and is refused — with a bare 403 "not permitted", which is
 * the same sentence a read-only token gives and says nothing about length.
 * That cost an afternoon, so the counter is the one in the parser now.
 *
 * Attached media does not count, measured: 250 characters plus a card posted
 * fine, and 265 with a domain in the text did not.
 */
const URLISH = /\b(?:https?:\/\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|fun|app|xyz|co|gg|dev)\b(?:\/[^\s]*)?/gi

export function weightedLength(text: string): number {
  let n = text.length
  for (const m of text.match(URLISH) ?? []) n += 23 - m.length
  return n
}

/**
 * X refuses a post with more than one cashtag — 403, "Posts are limited to a
 * maximum of one cashtag" — found when two scheduled posts failed on 21 Oct
 * 2026. One carried $PUMP and $LIQ; the other none at all, only $68.7M and
 * $687K, so a figure with a letter after it counts too. Plain amounts such as
 * $1,000 and $58,279 have gone out fine and are not counted.
 */
const CASHTAG = /(?:^|[^\w$])\$(?:[A-Za-z]|\d[\d.,]*[A-Za-z])/g

export function cashtags(text: string): number {
  return (text.match(CASHTAG) ?? []).length
}

export function parsePost(raw: string): QueuedPost {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  let image: string | null = null
  let video: string | null = null
  let reply: string | null = null
  let i = 0
  for (; i < lines.length; i++) {
    const m = /^(image|video|reply):\s*(.*)$/.exec(lines[i]!)
    if (!m) break
    const v = m[2]!.trim() || null
    if (m[1] === 'image') image = v
    else if (m[1] === 'video') video = v
    else reply = v
  }
  if (i > 0 && lines[i] === '') i++
  const body = lines.slice(i).join('\n')
  const parts = body.split(/^---$/m).map((p) => p.trim()).filter(Boolean)
  const text = parts[0] ?? ''
  const rest = parts.slice(1)
  if (reply) rest.push(reply)
  if (!text) throw new Error('a queued post has no text')
  for (const [n, part] of [text, ...rest].entries()) {
    const len = weightedLength(part)
    if (len > 280) throw new Error(`part ${n + 1} counts as ${len} characters to X; the limit is 280`)
    const tags = cashtags(part)
    if (tags > 1) throw new Error(`part ${n + 1} has ${tags} cashtags; X allows one`)
  }
  if (image && video) throw new Error('a post carries either an image or a video, not both')
  return { text, image, video, rest }
}
