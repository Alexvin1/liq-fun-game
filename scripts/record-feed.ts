/**
 * Records the raw price feed to NDJSON, incrementally (survives a crash).
 *
 *   node scripts/record-feed.ts --minutes 30 --out data/raw/btc-<ts>.ndjson
 *   node scripts/record-feed.ts --relay wss://relay.liq.fun --src agg --coin HYPE
 *
 * `--relay` records whatever the relay is publishing rather than going to the
 * exchange directly, and `--src` picks which of its rooms. That is the only
 * way to record a price the exchange does not have — the venue average, or
 * Pyth — and it is what a re-fit of `k` needs, since `k` and the price
 * definition are a pair and neither means anything without the other.
 *
 * What it records is the *published* stream, so the relay's delay and its
 * sanitising are already applied. For a tape that is right: the game sees the
 * same thing.
 *
 * Raw means unfiltered: garbage removal lives in src/feed/sanitize.ts and is
 * applied identically to the live feed and to a recording.
 *
 * The whole quote is stored — both prices and both queue sizes — not just a
 * price. That way one recording can be replayed as the plain mid or as the
 * size-weighted microprice, and the two can be compared on identical data.
 */
import { createWriteStream, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { WebSocket } from 'ws';
import { DEFAULT_COIN, connectHyperliquid, parseCoin, type RawQuote } from '../src/feed/hyperliquid.ts';

const argv = process.argv.slice(2);
const arg = (name: string, dflt: string): string => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const minutes = Number(arg('minutes', '30'));
// Follows the game's asset by default; recording the wrong coin costs hours.
const coin = parseCoin(arg('coin', DEFAULT_COIN));
const relay = arg('relay', '');
const src = arg('src', '');
const tag = src ? `${coin.toLowerCase()}-${src}` : coin.toLowerCase();
const out = arg('out', `data/raw/${tag}-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`);

/**
 * A recording session is hours long and the file is appended incrementally, so
 * losing the process costs far more than swallowing an error costs in clarity.
 * Anything unexpected is logged loudly and the run continues. This is a
 * deliberate exception for this script only — the library it drives does not
 * do this.
 */
process.on('uncaughtException', (err) => {
  console.error('[rec] uncaught, continuing:', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[rec] unhandled rejection, continuing:', err);
});

mkdirSync(dirname(out), { recursive: true });
const stream = createWriteStream(out, { flags: 'a' });

let n = 0;
let lastLog = Date.now();

const write = (q: RawQuote) => {
  n += 1;
  stream.write(`[${q.t},${q.bidPx},${q.bidSz},${q.askPx},${q.askSz}]\n`);
  if (Date.now() - lastLog > 60000) {
    lastLog = Date.now();
    console.log(`[rec] ${n} ticks, last bid ${q.bidPx}`);
  }
};

/**
 * Through the relay, when asked. Deliberately plain: this reconnects on a flat
 * timer and does not try to be the exchange client, because the failure it has
 * to survive is our own server restarting rather than a rate-limited public
 * endpoint. The snapshot is skipped — a recording is a stream, and replaying
 * three minutes of history into the front of it would double-count them.
 */
function recordFromRelay(): () => void {
  let ws: WebSocket | null = null;
  let stopped = false;
  const open = () => {
    if (stopped) return;
    const q = new URLSearchParams({ coin });
    if (src && src !== 'hl') q.set('src', src);
    const sock = new WebSocket(`${relay.replace(/\/$/, '')}/feed?${q}`);
    ws = sock;
    sock.on('open', () => console.log(`[rec] relay ${relay}, ${coin}${src ? ` (${src})` : ''}`));
    sock.on('message', (raw) => {
      if (ws !== sock) return;
      try {
        const m = JSON.parse(String(raw)) as { type?: string; q?: RawQuote };
        if (m.type === 'quote' && m.q) write(m.q);
      } catch { /* not a quote */ }
    });
    const gone = (why: string) => {
      if (ws !== sock) return;
      ws = null;
      console.log('[rec] dropped:', why, '— reconnecting');
      if (!stopped) setTimeout(open, 1000);
    };
    sock.on('close', () => gone('closed'));
    sock.on('error', (e) => gone(e.message));
  };
  open();
  return () => { stopped = true; try { ws?.close(); } catch { /* gone */ } ws = null; };
}

const stop = relay ? recordFromRelay() : connectHyperliquid({
  coin,
  onQuote: write,
  onOpen: () => console.log(`[rec] connected, ${coin}`),
  onClose: (r) => console.log('[rec] dropped:', r, '— reconnecting'),
});

const finish = () => {
  stop();
  stream.end(() => {
    console.log(`[rec] done: ${n} ticks → ${out}`);
    process.exit(0);
  });
};

setTimeout(finish, minutes * 60_000);
process.on('SIGINT', finish);
process.on('SIGTERM', finish);
