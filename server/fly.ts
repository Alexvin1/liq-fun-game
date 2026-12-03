/**
 * The fly's hub — 22 Oct 2026.
 *
 * A model of the whole fruit fly brain trades live $PUMP on paper
 * (`scripts/fly/`), and anyone can watch it at `liq.fun/fly`. The fly runs on
 * its own machine; this is only where it reports and where the page listens.
 *
 * - `POST /fly/event` takes a batch of the fly's events, under `FLY_TOKEN`.
 *   Off without the token, and a wrong token is the same 404 as the admin's.
 * - `GET /fly/stream` is the public live view, as server-sent events: one
 *   snapshot on connect, then every event as it arrives.
 * - `GET /fly/state` is the same snapshot once, for anything that cannot hold
 *   a stream open.
 *
 * Server-sent events rather than a second WebSocket server, deliberately:
 * `ws` with a `server` and a `path` aborts every upgrade whose path is not its
 * own, so a second one beside `/feed` would mean rewiring the socket that
 * carries real money. This traffic only ever flows one way anyway.
 *
 * The relay keeps no ledger for the fly and holds nothing durable: the fly
 * keeps its own balance and sends its whole state every few seconds, so a
 * relay restart costs the page a few seconds of history and nothing else.
 */
import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/** What the fly may send. Anything else in a batch is dropped. */
const KINDS = new Set(['think', 'order', 'trade', 'state']);
/** One event, serialised. A state with thirty trades is about 4 KB. */
const MAX_EVENT = 16 * 1024;
const MAX_BODY = 64 * 1024;
/** Recent decisions kept for a newcomer's snapshot. */
const THINKS = 40;
/** Viewers: a page holds one stream open, a household a few. */
const MAX_VIEWERS = 3000;
const MAX_PER_IP = 6;
/** A reader this far behind is dropped rather than buffered for. */
const SLOW_BYTES = 256 * 1024;
const BEAT_MS = 15_000;

export type FlyEvent = { kind: string; [k: string]: unknown };

export function createFlyHub(token = process.env.FLY_TOKEN ?? '') {
  let state: FlyEvent | null = null;
  const thinks: FlyEvent[] = [];
  const viewers = new Map<ServerResponse, string>();
  const perIp = new Map<string, number>();
  let received = 0;

  const authorised = (header: string | undefined): boolean => {
    if (!token) return false;
    const got = Buffer.from((header ?? '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(token);
    return got.length === want.length && timingSafeEqual(got, want);
  };

  const drop = (res: ServerResponse) => {
    const ip = viewers.get(res);
    if (ip === undefined) return;
    viewers.delete(res);
    const n = (perIp.get(ip) ?? 1) - 1;
    if (n > 0) perIp.set(ip, n); else perIp.delete(ip);
    try { res.end(); } catch { /* gone */ }
  };

  const push = (line: string) => {
    for (const res of viewers.keys()) {
      if (res.writableLength > SLOW_BYTES) { drop(res); continue; }
      try { res.write(line); } catch { drop(res); }
    }
  };

  const beat = setInterval(() => push(':\n\n'), BEAT_MS);
  beat.unref();

  /** Accept a batch. Returns how many events were taken. */
  const ingest = (body: unknown): number => {
    const list = Array.isArray(body) ? body : [body];
    let taken = 0;
    for (const e of list) {
      if (!e || typeof e !== 'object' || !KINDS.has(String((e as FlyEvent).kind))) continue;
      const json = JSON.stringify(e);
      if (json.length > MAX_EVENT) continue;
      const ev = e as FlyEvent;
      if (ev.kind === 'state') state = ev;
      if (ev.kind === 'think') {
        thinks.push(ev);
        if (thinks.length > THINKS) thinks.splice(0, thinks.length - THINKS);
      }
      push(`data: ${json}\n\n`);
      taken++;
    }
    received += taken;
    return taken;
  };

  // A think carries the window's firing (`net`, about a kilobyte) for the page
  // to draw. A newcomer needs only the latest to light the brain, so the rest
  // go without it — forty of them would be most of the snapshot.
  const snapshot = () => ({
    kind: 'snapshot', state, live: state !== null,
    thinks: thinks.map((t, i) => {
      if (i === thinks.length - 1 || !('net' in t)) return t;
      const { net: _net, ...rest } = t;
      return rest;
    }),
  });

  const post = (req: IncomingMessage, res: ServerResponse, cors: Record<string, string>) => {
    if (!authorised(req.headers.authorization)) { res.writeHead(404).end('not found'); return; }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= MAX_BODY) chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) { res.writeHead(413, cors).end(); return; }
      let body: unknown;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
        res.writeHead(400, cors).end(); return;
      }
      const n = ingest(body);
      res.writeHead(200, { 'content-type': 'application/json', ...cors }).end(JSON.stringify({ ok: true, taken: n }));
    });
  };

  const stream = (res: ServerResponse, ip: string, cors: Record<string, string>) => {
    if (viewers.size >= MAX_VIEWERS || (perIp.get(ip) ?? 0) >= MAX_PER_IP) {
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '10', ...cors });
      res.end(JSON.stringify({ ok: false, reason: 'too many viewers — try again shortly' }));
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      ...cors,
    });
    res.write(`retry: 3000\ndata: ${JSON.stringify(snapshot())}\n\n`);
    viewers.set(res, ip);
    perIp.set(ip, (perIp.get(ip) ?? 0) + 1);
    res.on('close', () => drop(res));
  };

  return {
    authorised, ingest, snapshot, post, stream,
    stats: () => ({ viewers: viewers.size, received, live: state !== null }),
    close: () => { clearInterval(beat); for (const r of [...viewers.keys()]) drop(r); },
  };
}
