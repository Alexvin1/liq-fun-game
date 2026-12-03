/**
 * Calibration (spec, section 8). Monte Carlo over recorded tapes on the very
 * same engine the game runs.
 *
 *   node scripts/calibrate.ts --sessions 1000
 *   node scripts/calibrate.ts --sweep            # parameter sweep
 *
 * Task 1: fit k so that the median position lifetime lands in 15–25 s on
 *         every tape.
 * Task 2: no bot beats the next one by more than 1.5x on median score.
 *
 * On the two lifetime metrics. "First passage" is the time from entry to
 * touching the barrier, untruncated: that is what T_TARGET aims at, and k must
 * be fitted to it — otherwise the result depends on when in the round we chose
 * to enter. "In game" is the same quantity clipped by the 60-second round:
 * that is what the player actually feels.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { CONFIG, PRACTICE, type Config } from '../src/engine/config.ts';
import { prettyLeverage } from '../src/engine/vol.ts';
import type { Tape } from '../src/feed/tape.ts';
import { BANKROLL_EXTRA, BOTS, PROBE } from './strategies.ts';

/**
 * The spec's five, plus two that only became possible once money existed:
 * `sitout` never enters at all and `lastround` waits for the end. With a
 * balance to protect, "refuse to play" is a real strategy and has to be in
 * the dominance check.
 */
const ALL_BOTS = [...BOTS, ...BANKROLL_EXTRA];
import {
  cleanTicks, firstPassage, mulberry32, runSession, sessionSpanS, stats, type Bot,
} from './sim.ts';

const argv = process.argv.slice(2);
const arg = (n: string, d: string) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};
const has = (n: string) => argv.includes('--' + n);

const SESSIONS = Number(arg('sessions', '1000'));
const PASSAGE_N = Number(arg('passages', '4000'));
/**
 * Observation ceiling for a single position. Anything still alive by then is
 * counted as cap — harmless for the median while fewer than half reach it.
 */
const PASSAGE_CAP_S = Number(arg('cap', '240'));
const ROUNDS = Number(arg('rounds', String(CONFIG.ROUNDS)));

/** --ramp 35,12 spreads the target lifetime linearly from round 1 to round N. */
function rampSchedule(spec: string, rounds: number): readonly number[] | undefined {
  if (!spec) return undefined;
  const [from, to] = spec.split(',').map(Number);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  return Array.from({ length: rounds }, (_, i) =>
    rounds === 1 ? from : from + ((to - from) * i) / (rounds - 1),
  );
}

const RAMP = rampSchedule(arg('ramp', ''), ROUNDS);

/**
 * `--lev 1000,10000` fills a straight leverage ladder over the rounds, which
 * pins the barrier to the schedule and switches the volatility adaptation off.
 */
const LEV = (() => {
  const spec = arg('lev', '');
  if (!spec) return undefined;
  const [a, b] = spec.split(',').map(Number);
  if (!Number.isFinite(a)) return undefined;
  const to = Number.isFinite(b) ? b : a;
  return Array.from({ length: ROUNDS }, (_, i) =>
    ROUNDS < 2 ? a : Math.round(a + ((to - a) * i) / (ROUNDS - 1)));
})();

/** --practice measures the free-play mode instead of the tournament. */
const BASE = has('practice') ? PRACTICE : CONFIG;

const baseCfg = (over: Partial<Config> = {}): Config => ({
  ...BASE,
  ROUNDS: has('practice') ? 1 : ROUNDS,
  T_TARGET_BY_ROUND: RAMP,
  ...(LEV ? { LEVERAGE_BY_ROUND: LEV } : {}),
  ...over,
});

// --- tapes -----------------------------------------------------------------

const TAPE_DIR = arg('tapedir', 'data');
const files = has('tape')
  ? [arg('tape', '')]
  : readdirSync(TAPE_DIR)
      // Any tape in the directory, whatever it is named. This used to require
      // a `btc-` prefix, which silently ignored every HYPE tape and quietly
      // calibrated against one stale BTC file left in a scratch directory —
      // reporting a fitted k that described a different asset entirely.
      .filter((f) => f.endsWith('.json') && f !== 'index.json')
      .sort()
      .map((f) => `${TAPE_DIR}/${f}`);

if (!files.length) {
  console.error(`No tapes in ${TAPE_DIR}/. Run record-feed.ts, then slice-tapes.ts`);
  process.exit(1);
}
const tapes = files.map((f) => {
  const tape = JSON.parse(readFileSync(f, 'utf8')) as Tape;
  // The label the slicer measured, not something parsed out of the filename.
  return { name: tape.meta?.label ?? (f.split('/').pop() ?? f).replace(/\.json$/, ''), tape };
});
console.log(`Tapes: ${tapes.map((t) => `${t.name} (${t.tape.meta.coin})`).join(', ')}`);

const fmt = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

// --- task 1 ------------------------------------------------------------------

/**
 * The number k is fitted against.
 *
 * Not the average of the per-tape medians but the geometric mean of the
 * fastest and the slowest: the acceptance criterion requires **every** tape
 * inside the 15–25 s corridor, not their average. The extremes are what must
 * be centred — an average happily lets one tape slip past the edge, which is
 * what happened on the first run (medians 19.1 / 24.4 / 25.3 averaging exactly
 * 20.0).
 */
const PASSAGE_SEED = 0xbadc0de;

/**
 * Per-tape first-passage medians. The single place they are computed: the k
 * search and the final table must see the same number. When these were two
 * functions with different sample sizes, the search aimed at 20.0 s while the
 * report printed 22.0 and k drifted by 5%.
 */
function passageMedians(cfg: Config, n = PASSAGE_N): number[] {
  return tapes
    .map(({ tape }) => {
      const p = firstPassage(tape, cfg, n, mulberry32(PASSAGE_SEED), PASSAGE_CAP_S);
      return stats(p.map((x) => x.seconds)).median;
    })
    .filter(Number.isFinite);
}

function bandCenter(cfg: Config, n = PASSAGE_N): number {
  const meds = passageMedians(cfg, n);
  if (!meds.length) return NaN;
  return Math.sqrt(Math.min(...meds) * Math.max(...meds));
}

/** k moves the barrier monotonically, hence the lifetime too. Bisection. */
function searchK(cfg: Config, quiet = false): number {
  let lo = 0.05;
  let hi = 12;
  for (let it = 0; it < 16; it++) {
    const mid = (lo + hi) / 2;
    const m = bandCenter({ ...cfg, k: mid });
    if (!quiet) process.stdout.write(`k=${mid.toFixed(3)}→${fmt(m, 1)}s `);
    if (m > cfg.T_TARGET) hi = mid;
    else lo = mid;
  }
  if (!quiet) process.stdout.write('\n');
  return (lo + hi) / 2;
}

type LifeRow = {
  name: string; sigma1: number; b: number; leverage: number; clamped: boolean;
  passageMedian: number; passageP10: number; passageP90: number;
  inGameMedian: number; survived: number; n: number;
};

function lifeTable(cfg: Config): LifeRow[] {
  return tapes.map(({ name, tape }) => {
    const pass = firstPassage(tape, cfg, PASSAGE_N, mulberry32(PASSAGE_SEED), PASSAGE_CAP_S);
    const ps = stats(pass.map((x) => x.seconds));
    const b = pass.reduce((a, x) => a + x.b, 0) / (pass.length || 1);
    const sigma1 = pass.reduce((a, x) => a + x.sigma, 0) / (pass.length || 1);

    // The same quantity as the player sees it: inside 60-second rounds.
    const ticks = cleanTicks(tape);
    const spanS = (ticks[ticks.length - 1].t - ticks[0].t) / 1000;
    const maxStart = Math.max(0, spanS - sessionSpanS(cfg));
    const inGame: number[] = [];
    let liq = 0;
    for (let s = 0; s < 200; s++) {
      const rng = mulberry32(0x51ed270f ^ (s * 2654435761));
      const res = runSession(tape, maxStart > 0 ? rng() * maxStart : 0, PROBE, rng, cfg);
      for (const l of res.lifetimes) {
        inGame.push(l.seconds);
        if (l.liquidated) liq += 1;
      }
    }
    return {
      name, sigma1, b, leverage: prettyLeverage(b),
      clamped: b <= cfg.B_MIN * 1.001 || b >= cfg.B_MAX * 0.999,
      passageMedian: ps.median, passageP10: ps.p10, passageP90: ps.p90,
      inGameMedian: stats(inGame).median,
      survived: inGame.length ? 1 - liq / inGame.length : NaN,
      n: pass.length,
    };
  });
}

// --- task 2 ------------------------------------------------------------------

type BotRow = {
  bot: Bot;
  all: ReturnType<typeof stats>;
  entries: number;
  elimRate: number;
};

function runBots(cfg: Config, sessions: number): BotRow[] {
  return ALL_BOTS.map((bot) => {
    const all: number[] = [];
    let entries = 0;
    let elim = 0;
    let n = 0;
    for (const { tape } of tapes) {
      const ticks = cleanTicks(tape);
      const spanS = (ticks[ticks.length - 1].t - ticks[0].t) / 1000;
      const maxStart = Math.max(0, spanS - sessionSpanS(cfg));
      for (let s = 0; s < sessions; s++) {
        const rng = mulberry32(0x85ebca6b ^ (s * 2246822519));
        const res = runSession(tape, maxStart > 0 ? rng() * maxStart : 0, bot, rng, cfg);
        // An eliminated player is a legitimate outcome, not a truncated run:
        // only sessions cut short by the tape running out are discarded.
        if (!res.eliminated && res.rounds.length < cfg.ROUNDS) continue;
        all.push(res.balance);
        entries += res.entries;
        elim += res.eliminated ? 1 : 0;
        n += 1;
      }
    }
    return {
      bot,
      all: stats(all),
      entries: n ? entries / n / cfg.ROUNDS : NaN,
      elimRate: n ? elim / n : NaN,
    };
  });
}

/** Worst neighbour ratio by median. <=1.5 means the criterion is met. */
function worstRatio(rows: BotRow[]): { ratio: number; pair: string } {
  const ranked = [...rows].sort((a, b) => b.all.median - a.all.median);
  let worst = 0;
  let pair = '';
  for (let i = 0; i + 1 < ranked.length; i++) {
    const r = ranked[i + 1].all.median > 0 ? ranked[i].all.median / ranked[i + 1].all.median : Infinity;
    if (r > worst) {
      worst = r;
      pair = `${ranked[i].bot.name}/${ranked[i + 1].bot.name}`;
    }
  }
  return { ratio: worst, pair };
}

// --- sweep ---------------------------------------------------------------------

if (has('sweep')) {
  const tTargets = (arg('t-targets', '10,15,20,30,45,60')).split(',').map(Number);
  const maxEntries = (arg('entries', '1,2,3')).split(',').map(Number);
  const cooldowns = (arg('cooldowns', '4,10,20')).split(',').map(Number);
  const s = Number(arg('sweep-sessions', '200'));

  console.log('Sweep. b is set by the pair (k, T_TARGET), so k is refitted for');
  console.log('each T_TARGET; the free knobs are entry limit and cooldown.\n');
  console.log(
    ['T_TARGET', 'k', 'entries', 'cooldown', 'median life', 'worst pair', 'ratio', ''].
      map((h, i) => h.padStart([8, 6, 7, 8, 14, 18, 6, 3][i])).join(' '),
  );

  const results: { t: number; e: number; c: number; k: number; ratio: number; pair: string; med: number }[] = [];
  for (const T of tTargets) {
    const kk = searchK(baseCfg({ T_TARGET: T }), true);
    const med = bandCenter(baseCfg({ T_TARGET: T, k: kk }), 3000);
    for (const e of maxEntries) {
      for (const c of cooldowns) {
        const cfg = baseCfg({ T_TARGET: T, k: kk, MAX_ENTRIES: e, COOLDOWN_MS: c * 1000 });
        const rows = runBots(cfg, s);
        const { ratio, pair } = worstRatio(rows);
        results.push({ t: T, e, c, k: kk, ratio, pair, med });
        console.log(
          [String(T).padStart(8), fmt(kk, 2).padStart(6), String(e).padStart(7),
           (c + 's').padStart(8), (fmt(med, 1) + 's').padStart(14),
           pair.padStart(18), fmt(ratio, 2).padStart(6),
           (ratio <= 1.5 ? ' ✓' : ' ✗').padStart(3)].join(' '),
        );
      }
    }
  }
  const ok = results.filter((r) => r.ratio <= 1.5 && r.med >= 15 && r.med <= 25);
  console.log(`\nPassed both criteria: ${ok.length} configurations`);
  for (const r of ok) {
    console.log(`  T_TARGET=${r.t} k=${fmt(r.k, 3)} MAX_ENTRIES=${r.e} COOLDOWN=${r.c}s (ratio ${fmt(r.ratio, 2)})`);
  }
  process.exit(0);
}

// --- standard report -------------------------------------------------------------

const cfg0 = baseCfg({
  T_TARGET: Number(arg('t-target', String(CONFIG.T_TARGET))),
  MAX_ENTRIES: Number(arg('max-entries', String(BASE.MAX_ENTRIES))),
  COOLDOWN_MS: Number(arg('cooldown', String(CONFIG.COOLDOWN_MS / 1000))) * 1000,
  ROUND_MS: Number(arg('round-s', String(BASE.ROUND_MS / 1000))) * 1000,
  LOCKOUT_AFTER_LIQUIDATION: BASE.LOCKOUT_AFTER_LIQUIDATION && !has('no-lockout'),
  SIGMA_MODE: (arg('sigma', CONFIG.SIGMA_MODE) === 'grid' ? 'grid' : 'realised') as
    'grid' | 'realised',
  B_MIN: Number(arg('b-min', String(CONFIG.B_MIN))),
  B_MAX: Number(arg('b-max', String(CONFIG.B_MAX))),
});
process.stdout.write('Fitting k: ');
const k = has('k') ? Number(arg('k', String(CONFIG.k))) : searchK(cfg0);
const cfg: Config = { ...cfg0, k };

console.log(
  `\nParameters: k=${fmt(k, 3)} T_TARGET=${cfg.T_TARGET} MAX_ENTRIES=${cfg.MAX_ENTRIES} ` +
  `COOLDOWN=${cfg.COOLDOWN_MS / 1000}s B_MIN=${cfg.B_MIN} ROUNDS=${cfg.ROUNDS}`,
);

console.log('\n=== Task 1. Position lifetime ===');
console.log(
  ['tape', 'σ₁', 'b', 'leverage', 'median', 'p10', 'p90', 'in game', 'survived'].
    map((h, i) => h.padStart([12, 10, 9, 7, 8, 6, 7, 7, 7][i])).join(' '),
);
const life = lifeTable(cfg);
for (const r of life) {
  console.log(
    [(r.name + (r.clamped ? '*' : '')).padStart(12), r.sigma1.toExponential(2).padStart(10),
     r.b.toExponential(2).padStart(9), (r.leverage + 'x').padStart(7),
     (fmt(r.passageMedian, 1) + 's').padStart(8), fmt(r.passageP10, 1).padStart(6),
     fmt(r.passageP90, 1).padStart(7), (fmt(r.inGameMedian, 1) + 's').padStart(7),
     pct(r.survived).padStart(7)].join(' '),
  );
}
if (life.some((r) => r.clamped)) {
  console.log('* b hit a clamp: on this tape the barrier is set by the limiter, not the formula.');
}
const pass1 = life.every((r) => r.passageMedian >= 15 && r.passageMedian <= 25);
console.log(pass1 ? '✓ medians inside the 15–25 s corridor on every tape' : '✗ medians outside the 15–25 s corridor');

if (RAMP) {
  console.log('\n=== Difficulty curve: does each round hit its own target? ===');
  console.log(
    ['round', 'target', 'b', 'leverage', 'median life', 'survived']
      .map((h, i) => h.padStart([6, 8, 10, 9, 12, 9][i])).join(' '),
  );
  const perRound = Array.from({ length: cfg.ROUNDS }, () => ({
    life: [] as number[], liq: 0, b: [] as number[], lev: [] as number[],
  }));
  for (const { tape } of tapes) {
    const ticks = cleanTicks(tape);
    const spanS = (ticks[ticks.length - 1].t - ticks[0].t) / 1000;
    const maxStart = Math.max(0, spanS - sessionSpanS(cfg));
    for (let sIdx = 0; sIdx < 400; sIdx++) {
      const rng = mulberry32(0x51ed270f ^ (sIdx * 2654435761));
      const res = runSession(tape, maxStart > 0 ? rng() * maxStart : 0, PROBE, rng, cfg);
      for (const r of res.rounds) {
        const slot = perRound[r.index];
        if (!slot) continue;
        slot.b.push(r.b);
        slot.lev.push(r.leverage);
        for (const p of r.positions) {
          slot.life.push((p.tExit - p.tEntry) / 1000);
          if (p.liquidated) slot.liq += 1;
        }
      }
    }
  }
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
  for (let i = 0; i < cfg.ROUNDS; i++) {
    const slot = perRound[i];
    const st = stats(slot.life);
    console.log(
      [String(i + 1).padStart(6), (fmt(RAMP[i], 0) + 's').padStart(8),
       avg(slot.b).toExponential(2).padStart(10), (fmt(avg(slot.lev), 0) + 'x').padStart(9),
       (fmt(st.median, 1) + 's').padStart(12),
       pct(slot.life.length ? 1 - slot.liq / slot.life.length : NaN).padStart(9)].join(' '),
    );
  }
}

console.log(`\n=== Task 2. Strategies, ${SESSIONS} sessions per tape ===`);
console.log(`Bank $${cfg.BANK_START}, stake $${cfg.STAKE}. Sitting out always ends on the`);
console.log('starting bank exactly — that is the bar every other strategy has to clear.');
const rows = runBots(cfg, SESSIONS);
console.log(
  ['bot', 'median $', 'mean $', 'sd', 'p10', 'p90', 'entries/rd', 'out', 'n'].
    map((h, i) => h.padStart([10, 9, 9, 9, 8, 9, 11, 5, 6][i])).join(' '),
);
const ranked = [...rows].sort((a, b) => b.all.median - a.all.median);
for (const r of ranked) {
  console.log(
    [r.bot.name.padStart(10), fmt(r.all.median, 0).padStart(9), fmt(r.all.mean, 0).padStart(9),
     fmt(r.all.sd, 0).padStart(9), fmt(r.all.p10, 0).padStart(8), fmt(r.all.p90, 0).padStart(9),
     fmt(r.entries, 2).padStart(11), pct(r.elimRate).padStart(5),
     String(r.all.n).padStart(6)].join(' '),
  );
}
console.log('\nNeighbours by median:');
let pass2 = true;
for (let i = 0; i + 1 < ranked.length; i++) {
  const a = ranked[i], b = ranked[i + 1];
  const ratio = b.all.median > 0 ? a.all.median / b.all.median : Infinity;
  if (ratio > 1.5) pass2 = false;
  console.log(`  ${a.bot.name.padEnd(8)} / ${b.bot.name.padEnd(8)} = ${fmt(ratio, 2).padStart(5)} ${ratio <= 1.5 ? '✓' : '✗ dominates'}`);
}
console.log(`\nResult: task 1 ${pass1 ? 'PASSED' : 'FAILED'}, task 2 ${pass2 ? 'PASSED' : 'FAILED'}`);
console.log(`k for engine/config.ts: ${k.toFixed(3)}`);

// --- the same in Markdown, so README numbers are never typed by hand ------------
if (has('md')) {
  const L: string[] = [];
  L.push('<!-- generated by: npm run calibrate -- --md -->');
  L.push('');
  L.push(`Parameters: \`k = ${fmt(k, 3)}\`, \`T_TARGET = ${cfg.T_TARGET}\`, ` +
    `\`B_MIN = ${cfg.B_MIN}\`, \`MAX_ENTRIES = ${cfg.MAX_ENTRIES}\`, ` +
    `\`COOLDOWN_MS = ${cfg.COOLDOWN_MS}\`, ${cfg.ROUNDS} rounds.`);
  L.push('');
  L.push('### Task 1. Position lifetime');
  L.push('');
  L.push('| tape | σ₁ | b | leverage | first-passage median | p10 | p90 | in-game median | survived the round |');
  L.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of life) {
    L.push(`| ${r.name}${r.clamped ? ' *' : ''} | ${r.sigma1.toExponential(2)} | ${r.b.toExponential(2)} | ` +
      `${r.leverage}x | ${fmt(r.passageMedian, 1)} s | ${fmt(r.passageP10, 1)} | ${fmt(r.passageP90, 1)} | ` +
      `${fmt(r.inGameMedian, 1)} s | ${pct(r.survived)} |`);
  }
  L.push('');
  if (life.some((r) => r.clamped)) L.push('`*` — b hit a clamp: the limiter sets the barrier, not the formula.');
  L.push(pass1 ? '**15–25 s criterion: met on every tape.**' : '**15–25 s criterion: NOT met.**');
  L.push('');
  L.push(`### Task 2. Strategies, ${SESSIONS} sessions per tape`);
  L.push('');
  L.push(`Bank $${cfg.BANK_START}, stake $${cfg.STAKE}. \`sitout\` never enters, so it always ` +
    'finishes on exactly the starting bank — the bar every other strategy has to clear.');
  L.push('');
  L.push('| bot | behaviour | median $ | mean $ | sd | p10 | p90 | entries/round | eliminated |');
  L.push('|---|---|---:|---:|---:|---:|---:|---:|---:|');
  for (const r of ranked) {
    L.push(`| \`${r.bot.name}\` | ${r.bot.note} | ${fmt(r.all.median, 0)} | ${fmt(r.all.mean, 0)} | ` +
      `${fmt(r.all.sd, 0)} | ${fmt(r.all.p10, 0)} | ${fmt(r.all.p90, 0)} | ${fmt(r.entries, 2)} | ` +
      `${pct(r.elimRate)} |`);
  }
  L.push('');
  L.push('Neighbour ratios by median (acceptance criterion — no more than 1.5):');
  L.push('');
  for (let i = 0; i + 1 < ranked.length; i++) {
    const a = ranked[i], b = ranked[i + 1];
    const ratio = b.all.median > 0 ? a.all.median / b.all.median : Infinity;
    L.push(`- \`${a.bot.name}\` / \`${b.bot.name}\` = **${fmt(ratio, 2)}** ${ratio <= 1.5 ? '✓' : '✗'}`);
  }
  L.push('');
  L.push(pass2 ? '**No dominant strategy.**' : '**A dominant strategy exists.**');
  console.log('\n===== MARKDOWN =====\n');
  console.log(L.join('\n'));
}

if (!pass1 || !pass2) process.exitCode = 1;
