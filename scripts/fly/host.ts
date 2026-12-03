// The fly's body: live $PUMP in, a taste to the brain, MN9 out, a trade.
//
//   FLY_TOKEN=… node --experimental-strip-types scripts/fly/host.ts \
//        --python <venv>/bin/python --model <Drosophila_brain_model> [--minutes 10]
//
// It reads the same relay feed a browser reads and trades on the same engine,
// with FREE RUN's rules: 10,000x on screen (3,000x in the engine, liquidated
// at 1 bp), an open filled a second after the press, a 4 s cooldown. The
// money is paper — a $1,000 bank, $1 a trade (src/fly.ts). Nothing here reaches the
// relay's ledger: the relay sees one more feed subscriber, and, with
// FLY_TOKEN set, a batch of events a second on `/fly/event` for liq.fun/fly.
//
// The mapping from price to taste is ours, and it is stated plainly because
// it is the whole of the fly's "strategy": a rise is sugar, a fall is bitter,
// and the fly answers with the proboscis motor neuron MN9 — the paper's own
// sugar/bitter result (Shiu et al., Nature 2024, figure 3a). Measured on
// 22 Oct 2026 in 200 ms windows: sweet 90 Hz alone gave MN9 18-48 Hz, sweet
// 150 Hz gave 53-75 Hz, sweet 90 + bitter 200 gave 0-15 Hz. So above 50 Hz the
// fly wants LONG, under 16 Hz it wants SHORT, and in between it waits; a
// contrary signal closes what it holds.
//
// Its balance survives a restart (`--state`, default data/fly-state.json).
// When it can no longer cover a stake it starts a new life on a fresh $1,000,
// and the lives are counted rather than hidden.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createGame, type Game } from '../../src/engine/game.ts';
import { PRACTICE } from '../../src/engine/config.ts';
import { createRelayFeed } from '../../src/feed/RelayFeed.ts';
import type { Tick } from '../../src/feed/types.ts';
import { FLY } from '../../src/fly.ts';

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const MINUTES = Number(arg('minutes', '0')); // 0: run until stopped
const PYTHON = arg('python', 'python3')!;
const MODEL = arg('model');
const LOG = resolve(arg('log', 'data/scratch/fly.jsonl')!);
const STATE_FILE = resolve(arg('state', 'data/fly-state.json')!);
const RELAY = arg('relay', 'wss://relay.liq.fun')!;
const HTTP = RELAY.replace(/^ws/, 'http');
const TOKEN = process.env.FLY_TOKEN ?? '';
if (!MODEL) throw new Error('--model <path to Drosophila_brain_model> is required');

// The taste and the temper live in src/fly.ts, shared with the page. A move of
// TASTE_BP over the last second is a full-strength taste; smaller moves are
// proportionally weaker. Base sugar keeps MN9 ticking over so that bitter has
// something to suppress — without it a fall and a still market read the same
// (measured: 60 Hz base gave 0-28 Hz flat against 3-18 Hz down).
const LOOKBACK_MS = FLY.lookbackMs;
const TASTE_BP = FLY.tasteBp;
const SWEET_BASE = FLY.sweetBase, SWEET_MAX = FLY.sweetMax, BITTER_MAX = FLY.bitterMax;
const WINDOW_MS = FLY.windowMs;
const LONG_HZ = FLY.longHz, SHORT_HZ = FLY.shortHz;
const BANK = FLY.bank, STAKE = FLY.stake;
const CLOSE_AFTER = FLY.closeAfter;
const RECENT_TRADES = 30;

mkdirSync(dirname(LOG), { recursive: true });
mkdirSync(dirname(STATE_FILE), { recursive: true });
const write = (rec: object) => appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...rec }) + '\n');

// ---- what the fly remembers across restarts --------------------------------

type Trade = {
  at: number; dir: 1 | -1; stake: number; returned: number; pnl: number;
  result: 'won' | 'lost' | 'liquidated'; heldMs: number; pxEntry: number; pxExit: number; balance: number;
};
type Memory = {
  since: number; lives: number; balance: number; decisions: number;
  tally: { opened: number; won: number; lost: number; liquidated: number };
  trades: Trade[];
};
const mem: Memory = (() => {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8')) as Memory;
  } catch {
    return { since: Date.now(), lives: 1, balance: BANK, decisions: 0, tally: { opened: 0, won: 0, lost: 0, liquidated: 0 }, trades: [] };
  }
})();
const save = () => {
  writeFileSync(STATE_FILE + '.tmp', JSON.stringify(mem));
  renameSync(STATE_FILE + '.tmp', STATE_FILE);
};

// ---- reporting to liq.fun/fly -----------------------------------------------

const outbox: object[] = [];
const report = (ev: object) => { if (TOKEN) outbox.push(ev); };
setInterval(async () => {
  if (!outbox.length) return;
  const batch = outbox.splice(0, outbox.length);
  try {
    const res = await fetch(`${HTTP}/fly/event`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(batch),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error(`[report] ${res.status}`);
  } catch (e) {
    // A missed second of decisions is not worth retrying; the next state
    // event carries everything that matters.
    console.error('[report]', (e as Error).message);
  }
}, 1000).unref();

// ---- brain ----------------------------------------------------------------

const brain = spawn(PYTHON, ['-I', resolve('scripts/fly/brain.py'), MODEL], { stdio: ['pipe', 'pipe', 'pipe'] });
brain.stderr.on('data', (d) => {
  const s = String(d);
  if (!/warning/i.test(s)) process.stderr.write(s);
});
brain.on('exit', (code) => { console.error(`[brain] exited ${code}`); process.exit(1); });
const answers: ((v: Record<string, number | boolean | string>) => void)[] = [];
createInterface({ input: brain.stdout }).on('line', (line) => {
  try {
    answers.shift()?.(JSON.parse(line));
  } catch { /* not ours */ }
});
const ask = (req: object | null) => new Promise<Record<string, number | boolean | string>>((res) => {
  answers.push(res);
  if (req) brain.stdin.write(JSON.stringify(req) + '\n');
});

// ---- market and engine ------------------------------------------------------

const newGame = (bank: number): Game =>
  createGame({ cfg: { ...PRACTICE, BANK_START: bank, STAKE }, computeCounterfactual: false });
let game = newGame(mem.balance);
const ticks: Tick[] = [];
const feed = createRelayFeed({
  url: RELAY, coin: 'PUMP', src: 'agg',
  onStatus: (s) => console.log(`[feed] ${s}`),
  onHistory: (past) => { ticks.push(...past); },
});
const unsubscribe = feed.subscribe((t) => {
  ticks.push(t);
  if (ticks.length > 4000) ticks.splice(0, ticks.length - 2000);
  game.dispatch({ kind: 'tick', t: t.t, px: t.px });
});

/** The move over the last LOOKBACK_MS, in basis points: newest against the last tick at or before then. */
function moveBp(): number | null {
  if (ticks.length < 2) return null;
  const now = ticks[ticks.length - 1];
  let ago: Tick | null = null;
  for (let i = ticks.length - 1; i >= 0; i--) if (ticks[i].t <= now.t - LOOKBACK_MS) { ago = ticks[i]; break; }
  return ago ? (now.px / ago.px - 1) * 1e4 : null;
}

const stateEvent = () => {
  const st = game.state();
  return {
    kind: 'state', at: Date.now(), bank: BANK, stake: STAKE, since: mem.since, lives: mem.lives,
    balance: +st.balance.toFixed(2), decisions: mem.decisions, tally: mem.tally,
    position: st.position ? { dir: st.position.dir, pxEntry: st.position.pxEntry, tEntry: st.position.tEntry, liqPx: st.liqPx } : null,
    trades: mem.trades.slice(-RECENT_TRADES),
  };
};

// ---- the signal log, as trades ----------------------------------------------

let seenSeq = 0;
let openedAt: { t: number; px: number; dir: 1 | -1 } | null = null;
function readSignals() {
  const st = game.state();
  let traded = false;
  for (const sg of st.signals) {
    if (sg.seq <= seenSeq) continue;
    seenSeq = sg.seq;
    if (sg.kind === 'opened') {
      mem.tally.opened++;
      openedAt = { t: st.position?.tEntry ?? st.now, px: st.position?.pxEntry ?? st.px, dir: (sg.dir ?? 1) as 1 | -1 };
      console.log(`  ${sg.dir === 1 ? 'LONG ' : 'SHORT'} opened at ${openedAt.px}`);
      report({ kind: 'order', op: 'filled', t: openedAt.t, dir: openedAt.dir, px: openedAt.px });
      continue;
    }
    if (sg.kind !== 'locked' && sg.kind !== 'liquidated') continue;
    const returned = sg.kind === 'liquidated' ? 0 : sg.value ?? 0;
    const pnl = returned - STAKE;
    const result = sg.kind === 'liquidated' ? 'liquidated' : pnl > 0 ? 'won' : 'lost';
    mem.tally[result === 'won' ? 'won' : result === 'lost' ? 'lost' : 'liquidated']++;
    const trade: Trade = {
      at: Date.now(), dir: openedAt?.dir ?? 1, stake: STAKE, returned: +returned.toFixed(4), pnl: +pnl.toFixed(4), result,
      heldMs: openedAt ? Math.max(0, st.now - openedAt.t) : 0, pxEntry: openedAt?.px ?? 0, pxExit: st.px, balance: +st.balance.toFixed(2),
    };
    openedAt = null;
    mem.trades.push(trade);
    if (mem.trades.length > 200) mem.trades.splice(0, mem.trades.length - 200);
    console.log(`  ${result.toUpperCase()}: returned $${returned.toFixed(2)} (${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)})  balance $${st.balance.toFixed(2)}`);
    write({ kind: 'trade', ...trade });
    report({ kind: 'trade', ...trade });
    traded = true;
  }
  mem.balance = game.state().balance;
  if (traded) {
    // Out of money: a new life on a fresh bank, counted on the page.
    if (mem.balance < STAKE) {
      mem.lives++;
      mem.balance = BANK;
      game = newGame(BANK);
      seenSeq = 0;
      for (const t of ticks.slice(-1)) game.dispatch({ kind: 'tick', t: t.t, px: t.px });
      console.log(`[fly] out of money — life ${mem.lives}, a fresh $${BANK}`);
    }
    save();
    report(stateEvent());
  }
}

// ---- the loop ---------------------------------------------------------------

async function main() {
  console.log('[brain] loading the connectome…');
  const ready = await ask(null);
  if (!ready.ready) throw new Error('brain did not start');
  console.log(`[fly] trading${MINUTES ? ` for ${MINUTES} min` : ''} — balance $${mem.balance.toFixed(2)}, $${STAKE} a trade, life ${mem.lives}`);
  write({ kind: 'start', balance: mem.balance, stake: STAKE });
  setInterval(() => { save(); report(stateEvent()); }, 5000).unref();

  const end = MINUTES ? Date.now() + MINUTES * 60_000 : Infinity;
  let against = 0; // opposite signals in a row while holding
  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => { stopping = true; });

  while (Date.now() < end && !stopping) {
    const m = moveBp();
    if (m === null) { await new Promise((r) => setTimeout(r, 250)); continue; }
    const x = Math.max(-1, Math.min(1, m / TASTE_BP));
    const sweet = x > 0 ? SWEET_BASE + (SWEET_MAX - SWEET_BASE) * x : SWEET_BASE;
    const bitter = x < 0 ? BITTER_MAX * -x : 0;
    const out = await ask({ sweet, bitter, ms: WINDOW_MS });
    const mn9 = Number(out.mn9);
    const want = mn9 > LONG_HZ ? 1 : mn9 < SHORT_HZ ? -1 : 0;

    const st = game.state();
    let action = '';
    if (want !== 0 && !st.position && !st.pending && st.cooldownLeftMs <= 0) {
      game.dispatch({ kind: 'open', dir: want as 1 | -1 });
      action = want === 1 ? 'buy' : 'sell';
      report({ kind: 'order', op: 'open', t: st.now, dir: want });
    } else if (st.position && !st.pending) {
      against = want !== 0 && st.position.dir !== want ? against + 1 : 0;
      if (against >= CLOSE_AFTER) {
        game.dispatch({ kind: 'stop' });
        action = 'close';
        against = 0;
        report({ kind: 'order', op: 'stop', t: st.now });
      }
    }
    if (!st.position) against = 0;
    mem.decisions++;
    const think = { kind: 'think', at: Date.now(), t: st.now, px: st.px, move: +m.toFixed(3), sweet: Math.round(sweet), bitter: Math.round(bitter), mn9, want, action };
    write(think);
    // What fired, for the page to draw; the log on disk keeps the decision only.
    report(typeof out.net === 'string' ? { ...think, net: out.net } : think);
    if (action) console.log(`[${new Date().toISOString().slice(11, 19)}] move ${m >= 0 ? '+' : ''}${m.toFixed(2)} bp → sweet ${sweet.toFixed(0)} bitter ${bitter.toFixed(0)} → MN9 ${mn9} Hz → ${action}`);
    readSignals();
  }

  if (game.state().position) {
    game.dispatch({ kind: 'stop' });
    report({ kind: 'order', op: 'stop', t: game.state().now });
  }
  await new Promise((r) => setTimeout(r, 1500));
  readSignals();
  save();
  report(stateEvent());
  await new Promise((r) => setTimeout(r, 1200)); // let the last batch go
  console.log('[fly] done', { balance: mem.balance, lives: mem.lives, ...mem.tally });
  unsubscribe();
  brain.removeAllListeners('exit');
  brain.stdin.end();
  brain.kill();
  process.exit(0);
}

main().catch((e) => { console.error(e); brain.kill(); process.exit(1); });
