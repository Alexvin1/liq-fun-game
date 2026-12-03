/**
 * Rate limits — 13 Oct 2026, from the security audit, which found none at all.
 *
 * Token buckets keyed by client IP (HTTP) or by socket (WebSocket messages).
 * The client IP is the first `X-Forwarded-For` entry: the relay binds loopback
 * and is reached only through Caddy, which sets that header, so it can be
 * trusted here and nowhere else — and behind Cloudflare, `CF-Connecting-IP`
 * when that peer is Cloudflare's (see `ipOf`).
 *
 * Generous on purpose. A mobile carrier puts thousands of subscribers behind
 * one address — the very reason the relay exists — so an IP limit has to stop
 * a script, not a crowd.
 */
import type { IncomingMessage } from 'node:http';
import { isIPv4, isIPv6 } from 'node:net';

/**
 * Cloudflare's published ranges, from cloudflare.com/ips-v4 and /ips-v6 on
 * 22 Oct 2026. Put in front of the relay to end a player's TCP at a nearby
 * edge: on a long path a lost packet holds every quote behind it for a round
 * trip, and that was the chart's stalls.
 *
 * Behind the proxy, the peer Caddy sees — and writes into `X-Forwarded-For`,
 * replacing whatever the client sent, checked with a spoofed header on the
 * box — is a Cloudflare edge, shared by every player near it. The player is in
 * `CF-Connecting-IP`, which Caddy passes through untouched, so anybody can
 * send one. It is believed only when the peer is one of these ranges; from
 * anywhere else it is a claim, and the peer is the address.
 */
export const CLOUDFLARE_RANGES = [
  '173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22',
  '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20',
  '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13',
  '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22',
  '2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32',
  '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32',
];

/** An address as a bigint with its width, or null if it is not one. */
function ipBits(ip: string): { n: bigint; width: number } | null {
  const v4 = ip.startsWith('::ffff:') && isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
  if (isIPv4(v4)) {
    return { n: v4.split('.').reduce((a, o) => (a << 8n) | BigInt(Number(o)), 0n), width: 32 };
  }
  if (!isIPv6(ip)) return null;
  const [head, tail] = ip.split('::');
  const part = (s: string | undefined) => (s ? s.split(':') : []);
  const h = part(head), t = part(tail);
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  if (groups.length !== 8) return null;
  return { n: groups.reduce((a, g) => (a << 16n) | BigInt(parseInt(g, 16)), 0n), width: 128 };
}

const RANGES = CLOUDFLARE_RANGES.map((cidr) => {
  const [base, len] = cidr.split('/');
  const b = ipBits(base!)!;
  const shift = BigInt(b.width - Number(len));
  return { width: b.width, shift, prefix: b.n >> shift };
});

export function fromCloudflare(ip: string): boolean {
  const b = ipBits(ip);
  if (!b) return false;
  return RANGES.some((r) => r.width === b.width && b.n >> r.shift === r.prefix);
}

export function ipOf(req: IncomingMessage): string {
  const xff = String(req.headers['x-forwarded-for'] ?? '').split(',')[0]!.trim();
  const peer = xff || req.socket.remoteAddress || 'unknown';
  if (fromCloudflare(peer)) {
    const real = String(req.headers['cf-connecting-ip'] ?? '').trim();
    if (isIPv4(real) || isIPv6(real)) return real;
  }
  return peer;
}

type Bucket = { tokens: number; at: number };

/** A bucket per key: `rate` tokens a second, holding at most `burst`. */
export function limiter(rate: number, burst: number) {
  const buckets = new Map<string, Bucket>();
  // Forget idle keys so the map cannot grow with every address ever seen.
  setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (now - b.at > 120_000) buckets.delete(k);
  }, 60_000).unref();
  return (key: string, cost = 1): boolean => {
    const now = Date.now();
    let b = buckets.get(key);
    if (!b) { b = { tokens: burst, at: now }; buckets.set(key, b); }
    b.tokens = Math.min(burst, b.tokens + ((now - b.at) / 1000) * rate);
    b.at = now;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  };
}
