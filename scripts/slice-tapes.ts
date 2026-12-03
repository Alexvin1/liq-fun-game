/**
 * Slices a raw recording into tapes for tests and calibration.
 *
 *   node scripts/slice-tapes.ts --raw a.ndjson,b.ndjson --window 30
 *
 * Several recordings may be pooled with a comma. Windows are then chosen
 * across the whole pool, which is the point: one day of market gives a narrow
 * spread of σ₁, and `k` is fitted to the extremes of the set.
 *
 * Three non-overlapping windows are picked by realised σ₁: the quietest, the
 * middling one and the twitchiest. "Calm / normal / volatile" is what the
 * market gave during the recording, not a label we assigned ourselves.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createSanitizer } from '../src/feed/sanitize.ts';
import { microPrice, midPrice, type RawQuote } from '../src/feed/hyperliquid.ts';
import type { Tape } from '../src/feed/tape.ts';

import { DEFAULT_COIN } from '../src/feed/hyperliquid.ts';

const argv = process.argv.slice(2);
const arg = (n: string, d: string) => {
  const i = argv.indexOf('--' + n);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : d;
};

const rawPaths = arg('raw', 'data/raw/btc-quotes-b.ndjson').split(',').map((x) => x.trim());
// Follows the game's asset by default, the way record-feed.ts does. It was a
// literal 'HYPE', which silently stamped `coin: HYPE` into a tape of LIT and
// named the files after it — the same shape as the calm/volatile mislabelling
// this project has already been bitten by, and just as quiet.
const coin = arg('coin', DEFAULT_COIN).toUpperCase();
/** Which price a tape carries: the plain mid, or the size-weighted micro. */
const priceMode = arg('price', 'micro') === 'mid' ? 'mid' : 'micro';
const outDir = arg('outdir', 'data');
const windowS = Number(arg('window', '30')) * 60;
const stepS = Number(arg('step', '2')) * 60;

/**
 * Each recording is parsed on its own, with its own sanitizer.
 *
 * Concatenating them would put a window across the seam between two days and
 * measure σ₁ over a gap of hours, so segments stay separate and windows are
 * only ever cut inside one of them.
 */
function parseRaw(path: string): [number, number][] {
  const san = createSanitizer();
  const out: [number, number][] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.startsWith('[')) continue;
    let parsed: number[];
    try {
      parsed = JSON.parse(line);
    } catch {
      continue; // tail of a half-written line while recording is still running
    }
    let px: number;
    if (parsed.length >= 5) {
      const q: RawQuote = {
        t: parsed[0], bidPx: parsed[1], bidSz: parsed[2], askPx: parsed[3], askSz: parsed[4],
      };
      px = priceMode === 'mid' ? midPrice(q) : microPrice(q);
    } else {
      px = parsed[1]; // older recordings stored a price only
    }
    const clean = san.accept(parsed[0], px);
    if (clean) out.push([clean.t, clean.px]);
  }
  return out;
}

const segments = rawPaths.map((path) => {
  const ticks = parseRaw(path);
  if (ticks.length < 100) {
    console.error(`Too few ticks (${ticks.length}) in ${path}`);
    process.exit(1);
  }
  const t0 = ticks[0][0];
  const totalS = (ticks[ticks.length - 1][0] - t0) / 1000;
  console.log(`${path}: ${ticks.length} ticks, ${(totalS / 60).toFixed(1)} min, ` +
    `${(ticks.length / totalS).toFixed(1)} ticks/s`);
  return { path, ticks, t0, totalS };
});

const totalS = segments.reduce((a, s) => a + s.totalS, 0);
if (!segments.some((s) => s.totalS >= windowS)) {
  console.error(`No recording reaches the ${windowS / 60} min window.`);
  process.exit(1);
}

/**
 * σ₁ of an entire tape slice on the one-second grid.
 *
 * Deliberately not via VolState: that keeps a ring buffer of VOL_WINDOW_S
 * seconds, so volSigmaWindow would return the σ of the window's last five
 * minutes rather than all thirty. Labelling a tape calm/normal/volatile needs
 * the whole window.
 */
function sigmaOf(slice: [number, number][]): number {
  const rets: number[] = [];
  let lastSec = 0;
  let lastPx = 0;
  let started = false;
  for (const [t, px] of slice) {
    const sec = Math.floor(t / 1000);
    if (!started) {
      started = true;
      lastSec = sec;
      lastPx = px;
      continue;
    }
    if (sec === lastSec) {
      lastPx = px;
      continue;
    }
    const gap = sec - lastSec;
    rets.push(Math.log(px / lastPx));
    for (let i = 1; i < gap; i++) rets.push(0); // seconds without ticks
    lastSec = sec;
    lastPx = px;
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varr = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(varr);
}

type Cand = { start: number; offset: number; sigma: number; slice: [number, number][] };
const cands: Cand[] = [];
// Candidate starts are laid out on one axis with a window's worth of padding
// between segments, so the existing "must be MIN_GAP apart" test also makes
// windows from different recordings automatically non-overlapping.
let axis = 0;
for (const seg of segments) {
  for (let s = 0; s + windowS <= seg.totalS; s += stepS) {
    const a = seg.t0 + s * 1000;
    const b = a + windowS * 1000;
    const slice = seg.ticks.filter(([t]) => t >= a && t < b);
    if (slice.length < windowS * 0.5) continue; // skip a window full of holes
    cands.push({ start: axis + s, offset: s, sigma: sigmaOf(slice), slice });
  }
  axis += seg.totalS + windowS;
}
if (!cands.length) {
  console.error('No usable window found.');
  process.exit(1);
}

/**
 * Picked by enumerating triples rather than greedily.
 *
 * Greedy selection ("take the most volatile window, then the quietest of what
 * is left") eats the middle of the recording and does not always leave room
 * for a third window. There are only a couple of thousand triples, so just
 * enumerate the admissible ones and take the one with the widest σ₁ spread:
 * different market regimes are exactly why these tapes are recorded.
 */
const MIN_GAP = windowS; // windows must not overlap

type Triple = { picks: Cand[]; spread: number };
let best: Triple | null = null;

for (let i = 0; i < cands.length; i++) {
  for (let j = i + 1; j < cands.length; j++) {
    if (cands[j].start - cands[i].start < MIN_GAP) continue;
    for (let k = j + 1; k < cands.length; k++) {
      if (cands[k].start - cands[j].start < MIN_GAP) continue;
      const picks = [cands[i], cands[j], cands[k]];
      const sig = picks.map((c) => c.sigma);
      const spread = Math.max(...sig) / Math.min(...sig);
      if (!best || spread > best.spread) best = { picks, spread };
    }
  }
}

let chosen: { label: string; cand: Cand }[];

if (best) {
  // The label follows the measured σ₁, not our expectations of the market.
  const sorted = [...best.picks].sort((a, b) => a.sigma - b.sigma);
  chosen = [
    { label: 'calm', cand: sorted[0] },
    { label: 'normal', cand: sorted[1] },
    { label: 'volatile', cand: sorted[2] },
  ];
  console.log(`σ₁ spread across the chosen triple: ×${best.spread.toFixed(2)}`);
} else {
  // Not enough recording for three non-overlapping windows — take what there is.
  const need = ((windowS * 3) / 60).toFixed(0);
  console.error(
    `Recording is ${(totalS / 60).toFixed(1)} min: three non-overlapping ` +
      `${windowS / 60} min windows need at least ${need}. Taking the σ₁ extremes.`,
  );
  const bySigma = [...cands].sort((a, b) => a.sigma - b.sigma);
  const calm = bySigma[0];
  const volatile_ = [...bySigma].reverse().find((c) => Math.abs(c.start - calm.start) >= MIN_GAP);
  chosen = [{ label: 'calm', cand: calm }];
  if (volatile_) chosen.push({ label: 'volatile', cand: volatile_ });
}

mkdirSync(outDir, { recursive: true });
const lc = coin.toLowerCase();
const index: { file: string; label: string; durationS: number; sigma1: number }[] = [];
for (const { label, cand } of chosen) {
  const tape: Tape = {
    meta: {
      coin,
      source: `hyperliquid ws bbo, ${priceMode} price`,
      label,
      from: cand.slice[0][0],
      to: cand.slice[cand.slice.length - 1][0],
      count: cand.slice.length,
      durationS: (cand.slice[cand.slice.length - 1][0] - cand.slice[0][0]) / 1000,
      sigma1: cand.sigma,
    },
    ticks: cand.slice,
  };
  const date = new Date(cand.slice[0][0]).toISOString().slice(0, 10);
  const out = `${outDir}/${lc}-${label}-${date}.json`;
  writeFileSync(out, JSON.stringify(tape));
  index.push({
    file: out.replace(new RegExp('^' + outDir + '/'), ''),
    label,
    durationS: tape.meta.durationS,
    sigma1: tape.meta.sigma1,
  });
  console.log(
    `${label.padEnd(9)} start +${(cand.start / 60).toFixed(0).padStart(3)} min  ` +
      `σ₁=${cand.sigma.toExponential(3)}  ${cand.slice.length} ticks  → ${out}`,
  );
}

// The UI needs this index to offer a tape picker without hardcoding names.
writeFileSync(`${outDir}/index.json`, JSON.stringify(index, null, 2));
console.log(`Index: ${outDir}/index.json (${index.length} tapes), price = ${priceMode}`);
