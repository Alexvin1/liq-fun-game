/**
 * The menus' music — 29 Oct 2026, asked for as a loop that suits the games and the style, playing from the
 * title screen on; then, the same day, "more anxious and minimal", in five versions to choose from. Drawn here
 * in Web Audio like every other sound in the game, so there is no file to load and nobody else's track to
 * license. Each track is a tempo, a length in bars and a function that plays one sixteenth; the live player
 * and the offline renderer (`renderTrackWav`, for listening to them side by side) run the same functions.
 *
 * It plays on the screens that are menus (the title, a hub, the arena's lobby) and fades out where a game is
 * played, whose own sounds carry information. It follows the sound switch and has its own switch beside it.
 * A loop's start is remembered, so a page that reloads (the title to the arena) picks it up where it was
 * rather than from the top. A browser lets it start only after a touch, so it begins on the first one.
 */
import { soundEnabled } from './sound.ts';

const T0_KEY = 'liq.music.t0';
const TRACK_KEY = 'liq.music.track';

/*
 * No switch of its own since 1 Nov 2026: the account menu's one Sound switch
 * silences the music with everything else. A `liq.music` left in a browser
 * from the Music switch is ignored.
 */

const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

// ---- the instruments, on any context (live or offline) ----------------------------------------------------

type Out = { c: BaseAudioContext; dry: AudioNode; verb: AudioNode; delayIn: AudioNode; noise: AudioBuffer };

function makeOut(c: BaseAudioContext, master: AudioNode, step: number): Out {
  const dry = c.createGain(); dry.connect(master);
  const len = Math.floor(c.sampleRate * 2.4);
  const ir = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
  }
  const verb = c.createConvolver(); verb.buffer = ir;
  const verbOut = c.createGain(); verbOut.gain.value = 0.45; verb.connect(verbOut).connect(master);
  const delayIn = c.createGain();
  const delay = c.createDelay(2); delay.delayTime.value = step * 3;
  const fb = c.createGain(); fb.gain.value = 0.42;
  const tone = c.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = 2200;
  delayIn.connect(delay); delay.connect(tone).connect(fb).connect(delay);
  const wet = c.createGain(); wet.gain.value = 0.45; tone.connect(wet).connect(master);
  const noise = c.createBuffer(1, c.sampleRate, c.sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  return { c, dry, verb, delayIn, noise };
}

/** A low drum: a sine falling in pitch. */
function thump(o: Out, t: number, level: number, f0 = 120, f1 = 40, decay = 0.3) {
  const { c } = o;
  const osc = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 260;
  osc.frequency.setValueAtTime(f0, t); osc.frequency.exponentialRampToValueAtTime(f1, t + decay * 0.45);
  g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.001, t + decay);
  osc.connect(lp).connect(g).connect(o.dry); osc.start(t); osc.stop(t + decay + 0.02);
}
/** Filtered noise: a hat, a clock's tick, a snare's rattle, a breath of wind. */
function hiss(o: Out, t: number, level: number, decay: number, type: BiquadFilterType, freq: number, q = 1, verb = false, attack = 0.001) {
  const { c } = o;
  const n = c.createBufferSource(); n.buffer = o.noise; n.loop = decay > 0.9;
  const f = c.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + attack); g.gain.exponentialRampToValueAtTime(0.0005, t + attack + decay);
  n.connect(f).connect(g); g.connect(o.dry); if (verb) g.connect(o.verb);
  n.start(t); n.stop(t + attack + decay + 0.05);
}
/** A note: one or more oscillators through a lowpass, with attack and release. */
function note(o: Out, t: number, freqs: number[], dur: number, level: number, opts: {
  type?: OscillatorType; attack?: number; release?: number; cut?: number; cutEnd?: number; q?: number; detune?: number; verb?: boolean; echo?: boolean;
} = {}) {
  const { c } = o;
  const { type = 'sine', attack = 0.005, release = 0.1, cut = 8000, cutEnd, q = 0.7, detune = 0, verb = false, echo = false } = opts;
  const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = q;
  lp.frequency.setValueAtTime(cut, t); if (cutEnd) lp.frequency.exponentialRampToValueAtTime(cutEnd, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(level, t + attack);
  g.gain.setValueAtTime(level, t + Math.max(attack, dur - release)); g.gain.exponentialRampToValueAtTime(0.0005, t + dur + release);
  lp.connect(g); g.connect(o.dry); if (verb) g.connect(o.verb); if (echo) g.connect(o.delayIn);
  for (const f of freqs) for (const d of detune ? [-detune, detune] : [0]) {
    const osc = c.createOscillator(); osc.type = type; osc.frequency.value = f; osc.detune.value = d;
    osc.connect(lp); osc.start(t); osc.stop(t + dur + release + 0.05);
  }
}
/** A plucked note that dies away by itself: a ping, a stab, a step of a sequence. */
function pluck(o: Out, t: number, freqs: number[], decay: number, level: number, opts: { type?: OscillatorType; cut?: number; cutEnd?: number; verb?: boolean; echo?: boolean } = {}) {
  const { c } = o;
  const { type = 'sine', cut = 6000, cutEnd = cut, verb = false, echo = false } = opts;
  const lp = c.createBiquadFilter(); lp.type = 'lowpass';
  lp.frequency.setValueAtTime(cut, t); lp.frequency.exponentialRampToValueAtTime(cutEnd, t + decay * 0.6);
  const g = c.createGain(); g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.0005, t + decay);
  lp.connect(g); g.connect(o.dry); if (verb) g.connect(o.verb); if (echo) g.connect(o.delayIn);
  for (const f of freqs) { const osc = c.createOscillator(); osc.type = type; osc.frequency.value = f; osc.connect(lp); osc.start(t); osc.stop(t + decay + 0.05); }
}

// ---- the tracks -------------------------------------------------------------------------------------------

type Track = {
  name: string; bpm: number; bars: number;
  /** Brings the tracks to one loudness. */
  gain?: number;
  /** A recorded loop, played whole and round again; `play` then adds to it, on its own beat grid. */
  url?: string;
  /** Where the recording's first beat falls, in seconds from its start. */
  phase?: number;
  play: (o: Out, bar: number, i: number, t: number, step: number) => void;
};

/*
 * The owner's loop, Emojium (`media/music/emojium.m4a`), cleaned on 29 Oct 2026: the hiss under it taken out
 * (ffmpeg `afftdn`) and the noise swell in each phrase softened by 15 dB above 1.2 kHz, the bass and the tune
 * untouched. 26.5636 s is 32 beats of 0.8301 s (72.28 bpm), the first at 0.30 s — measured from its clicks —
 * which is the grid the Clock layers below are laid on. Its harmony is D for two bars, then C.
 */
const EMO_BPM = 60 / (26.563628 / 32);
const EMO = { bpm: EMO_BPM, bars: 8, gain: 1.25, url: '/media/music/emojium.m4a', phase: 0.305 };
const tickTock = (o: Out, i: number, t: number, level = 1) => {
  if (i % 4 === 0) hiss(o, t, 0.07 * level, 0.016, 'bandpass', 3400, 10);
  if (i % 4 === 2) { hiss(o, t, 0.055 * level, 0.03, 'bandpass', 1500, 6); pluck(o, t, [740], 0.05, 0.022 * level, { type: 'triangle' }); }
};
/** The recording's root under each two bars: D, then C. */
const emoRoot = (bar: number) => (Math.floor(bar / 2) % 2 === 0 ? 26 : 24);
const pulse = (o: Out, bar: number, i: number, t: number, s: number) => {
  if (i % 2 === 0) note(o, t, [hz(emoRoot(bar) + 12)], s * 1.6, 0.08, { type: 'sawtooth', cut: 220 + 100 * Math.sin(((bar % 2) * 16 + i) / 32 * Math.PI), cutEnd: 100, attack: 0.01, release: 0.05 });
};
const lubDub = (o: Out, i: number, t: number) => {
  if (i === 0) thump(o, t, 0.5, 125, 44, 0.3);
  if (i === 3) thump(o, t, 0.28, 108, 42, 0.24);
};
/** A tritone on the phrase's root, answering itself through the echo, at the end of each phrase. */
const stab = (o: Out, bar: number, i: number, t: number) => {
  if (bar % 2 === 1 && i === 12) { const r = emoRoot(bar) + 36; pluck(o, t, [hz(r), hz(r + 6)], 1.4, 0.04, { type: 'square', cut: 1800, cutEnd: 500, verb: true, echo: true }); }
};

export const TRACKS: Track[] = [
  { name: 'Emojium', ...EMO, play() { /* the recording alone */ } },
  {
    // + Tick: the clock's tick and tock, and nothing else.
    name: 'Emojium + Tick', ...EMO,
    play(o, _bar, i, t) { tickTock(o, i, t); },
  },
  {
    // + Pulse: the tick-tock over Clock's low pulse in eighths, following the recording's D and C.
    name: 'Emojium + Pulse', ...EMO,
    play(o, bar, i, t, s) { tickTock(o, i, t); pulse(o, bar, i, t, s); },
  },
  {
    // + Heart: the tick-tock and Clock's kick answered by a softer one (lub-dub) at each bar's start.
    name: 'Emojium + Heart', ...EMO,
    play(o, _bar, i, t) { tickTock(o, i, t); lubDub(o, i, t); },
  },
  {
    // + Stab: the tick-tock and a tritone at the end of each phrase, its answer in the echo.
    name: 'Emojium + Stab', ...EMO,
    play(o, bar, i, t) { tickTock(o, i, t); stab(o, bar, i, t); },
  },
  {
    // + Rush: all of Clock — tick-tock, pulse, lub-dub, stab — and the clock running fast in the last two bars.
    name: 'Emojium + Rush', ...EMO,
    play(o, bar, i, t, s) {
      tickTock(o, i, t); pulse(o, bar, i, t, s); stab(o, bar, i, t);
      if (bar % 2 === 1) lubDub(o, i, t);
      if (bar >= 6 && i % 2 === 1) hiss(o, t, 0.025 + 0.02 * (bar - 6 + i / 16), 0.012, 'bandpass', 4200, 10);
    },
  },
  {
    // A clock that ticks and tocks: a high tick on the beat answered by a lower, woody tock between, a pulse on
    // one low note, a kick answered by a softer second (lub-dub), a tritone stab that answers itself through the
    // echo, and in the last two bars the clock running fast before the loop lets go — 29 Oct 2026, asked for
    // after the first cut "lacked a second sound after the first".
    name: 'Clock', bpm: 120, bars: 8, gain: 1.8,
    play(o, bar, i, t, s) {
      const rush = bar >= 6;
      // Tick on the beat; tock on the off-beat, lower and with a little wooden body.
      if (i % 4 === 0) hiss(o, t, 0.085, 0.016, 'bandpass', 3400, 10);
      if (i % 4 === 2) {
        hiss(o, t, 0.07, 0.03, 'bandpass', 1500, 6);
        pluck(o, t, [740], 0.05, 0.03, { type: 'triangle' });
      }
      // The clock running fast: the sixteenths between, quietly, in the last two bars.
      if (rush && i % 2 === 1) hiss(o, t, 0.03 + 0.02 * (bar - 6 + i / 16), 0.012, 'bandpass', 4200, 10);
      // The pulse on low F sharp, its filter breathing over two bars.
      if (bar >= 2 && i % 2 === 0) note(o, t, [hz(30)], s * 1.6, 0.13, { type: 'sawtooth', cut: 240 + 120 * Math.sin(((bar % 2) * 16 + i) / 32 * Math.PI), cutEnd: 110, attack: 0.01, release: 0.05 });
      // A kick on one, answered by a softer one a dotted eighth later.
      if (bar >= 4 && i === 0) thump(o, t, 0.6, 130, 45, 0.3);
      if (bar >= 4 && i === 3) thump(o, t, 0.32, 110, 42, 0.24);
      if (bar >= 4 && i === 8) thump(o, t, 0.45, 125, 44, 0.28);
      // The tritone stab, its answer in the echo.
      if (bar % 4 === 3 && i === 12) pluck(o, t, [hz(60), hz(66)], 1.6, 0.05, { type: 'square', cut: 1800, cutEnd: 500, verb: true, echo: true });
      if (bar === 0 && i === 0) note(o, t, [hz(42)], s * 16 * 8, 0.02, { type: 'triangle', attack: 4, release: 2 });
    },
  },
];

/** The main track — the owner's cleaned Emojium, chosen on 29 Oct 2026. The others stay to be picked by `setMusicTrack`. */
const MAIN_TRACK = TRACKS.findIndex((t) => t.name === 'Emojium');
let trackIdx = (() => {
  try { const r = localStorage.getItem(TRACK_KEY); const v = Number(r); return r !== null && v >= 0 && v < TRACKS.length ? v : MAIN_TRACK; } catch { return MAIN_TRACK; }
})();
export function musicTrack(): number { return trackIdx; }
export function setMusicTrack(i: number): void {
  trackIdx = Math.max(0, Math.min(TRACKS.length - 1, i));
  try { localStorage.setItem(TRACK_KEY, String(trackIdx)); localStorage.removeItem(T0_KEY); } catch { /* private mode */ }
  if (ctx) { stopMusic(); if (want) boot(); }
}

// ---- the live player --------------------------------------------------------------------------------------

// 0.32 at first; 4 dB down the same evening, asked for as "a little quieter"; 20% up on 5 Nov 2026, asked for.
const LEVEL = 0.24;
const AHEAD = 0.15;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let out: Out | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let nextT = 0;
let step = 0;
let want = false;
let gestureBound = false;
let target = 0;
/** A recorded loop, once decoded, and its source while it plays. */
let loopBuf: AudioBuffer | null = null;
let loopSrc: AudioBufferSourceNode | null = null;
/** A recording's beat grid: when its file position 0 is (or was) in context time, and the next step on it. */
let gridT0 = 0;
let gridK = 0;

function loopStart(): number {
  try {
    const v = Number(localStorage.getItem(T0_KEY));
    if (v > 0) return v;
    const now = Date.now();
    localStorage.setItem(T0_KEY, String(now));
    return now;
  } catch { return Date.now(); }
}

function chain(c: BaseAudioContext): GainNode {
  const m = c.createGain();
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -18; comp.ratio.value = 3; comp.attack.value = 0.01; comp.release.value = 0.2;
  m.connect(comp).connect(c.destination);
  return m;
}

function tick() {
  if (!ctx || !master || !out) return;
  const tr = TRACKS[trackIdx], s = 60 / tr.bpm / 4, loopSteps = tr.bars * 16;
  const on = want && soundEnabled() && !document.hidden;
  const goal = on ? LEVEL * (tr.gain ?? 1) : 0;
  if (goal !== target) {
    target = goal;
    master.gain.cancelScheduledValues(ctx.currentTime);
    master.gain.setValueAtTime(master.gain.value, ctx.currentTime);
    master.gain.linearRampToValueAtTime(goal, ctx.currentTime + (on ? 1.6 : 0.8));
  }
  if (!on && master.gain.value < 0.002) return; // silent: nothing to schedule
  if (tr.url) {
    // A recording plays itself, round and round; start it where the loop's clock says once it is decoded,
    // and lay the track's own sounds on its beat grid.
    if (!loopBuf) return;
    const rs = loopBuf.duration / (tr.bars * 16), n = tr.bars * 16, ph = tr.phase ?? 0;
    if (!loopSrc) {
      // The loop's clock is read before now, or a first visit (which sets it) lands a millisecond in the
      // future, starts the file at a negative offset — and the browser refuses to play at all. Measured so.
      const t0 = loopStart(), off = Math.max(0, ((Date.now() - t0) / 1000) % loopBuf.duration), at = ctx.currentTime + 0.05;
      loopSrc = ctx.createBufferSource(); loopSrc.buffer = loopBuf; loopSrc.loop = true;
      loopSrc.connect(master);
      loopSrc.start(at, off);
      gridT0 = at - off;
      gridK = Math.ceil((at - gridT0 - ph) / rs);
    }
    while (gridT0 + ph + gridK * rs < ctx.currentTime + AHEAD) {
      const t = gridT0 + ph + gridK * rs;
      if (t >= ctx.currentTime) { const st = ((gridK % n) + n) % n; tr.play(out, Math.floor(st / 16), st % 16, t, rs); }
      gridK++;
    }
    return;
  }
  if (nextT < ctx.currentTime - 0.05) {
    // Woken from a pause: rejoin the loop where the clock says it is.
    const t0 = loopStart(), pos = Math.max(0, ((Date.now() - t0) / 1000) % (loopSteps * s));
    step = Math.ceil(pos / s) % loopSteps;
    nextT = ctx.currentTime + 0.05;
  }
  while (nextT < ctx.currentTime + AHEAD) {
    tr.play(out, Math.floor(step / 16), step % 16, nextT, s);
    step = (step + 1) % loopSteps;
    nextT += s;
  }
}

function boot() {
  if (ctx) { void ctx.resume(); return; }
  const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  void ctx.resume();
  master = chain(ctx);
  master.gain.value = 0;
  out = makeOut(ctx, master, 60 / TRACKS[trackIdx].bpm / 4);
  const url = TRACKS[trackIdx].url;
  if (url) {
    const c = ctx;
    fetch(url).then((r) => r.arrayBuffer()).then((b) => c.decodeAudioData(b)).then((buf) => { if (ctx === c) { loopBuf = buf; tick(); } }).catch(() => {});
  }
  nextT = 0;
  target = 0;
  timer = setInterval(tick, 25);
  tick();
}

/** Every event some browser counts as a gesture that may start audio (Safari wants a click or a touchend). */
const GESTURES = ['pointerdown', 'mousedown', 'keydown', 'touchstart', 'touchend', 'click'];
function onGesture() {
  if (!want) return;
  boot();
  if (ctx && ctx.state === 'running') unbindGesture();
}
function bindGesture() {
  if (gestureBound) return;
  gestureBound = true;
  for (const ev of GESTURES) window.addEventListener(ev, onGesture, { capture: true });
}
function unbindGesture() {
  if (!gestureBound) return;
  gestureBound = false;
  for (const ev of GESTURES) window.removeEventListener(ev, onGesture, { capture: true });
}

/**
 * Say whether this screen wants the music. A menu says yes, a game says no; the music fades either way. The
 * first yes waits for a touch if the page has had none, as browsers require.
 */
export function wantMusic(on: boolean): void {
  want = on;
  if (!on) { tick(); return; }
  const active = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive;
  if (active) boot();
  if (!ctx || ctx.state !== 'running') bindGesture();
  tick();
}

/** For the switch: apply a change at once rather than on the next tick. */
export function refreshMusic(): void { tick(); }

export function stopMusic(): void {
  if (timer) clearInterval(timer);
  timer = null;
  void ctx?.close();
  try { loopSrc?.stop(); } catch { /* not started */ }
  ctx = null; master = null; out = null; target = 0; loopBuf = null; loopSrc = null; gridK = 0;
}

// ---- offline, to listen to the tracks side by side --------------------------------------------------------

/** Render `loops` passes of a track to a 16-bit stereo WAV, the same instruments the live player uses. */
export async function renderTrackWav(i: number, loops = 2): Promise<Blob> {
  const tr = TRACKS[i], tail = 3, sr = 44100;
  let buf0: AudioBuffer | null = null;
  if (tr.url) buf0 = await new OfflineAudioContext(2, sr, sr).decodeAudioData(await (await fetch(tr.url)).arrayBuffer());
  const s = buf0 ? buf0.duration / (tr.bars * 16) : 60 / tr.bpm / 4, steps = tr.bars * 16 * loops, ph = tr.phase ?? 0;
  const len = Math.ceil((steps * s + tail) * sr);
  const c = new OfflineAudioContext(2, len, sr);
  const m = chain(c); m.gain.value = LEVEL * (tr.gain ?? 1);
  const o = makeOut(c, m, s);
  if (buf0) { const src = c.createBufferSource(); src.buffer = buf0; src.loop = true; src.connect(m); src.start(0.05); src.stop(0.05 + steps * s); }
  for (let k = 0; k < steps; k++) { const st = k % (tr.bars * 16); tr.play(o, Math.floor(st / 16), st % 16, 0.05 + (buf0 ? ph : 0) + k * s, s); }
  const buf = await c.startRendering();
  const a = buf.getChannelData(0), b = buf.getChannelData(1), n = buf.length;
  const view = new DataView(new ArrayBuffer(44 + n * 4));
  const str = (p: number, x: string) => { for (let q = 0; q < x.length; q++) view.setUint8(p + q, x.charCodeAt(q)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + n * 4, true); str(8, 'WAVE'); str(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 2, true); view.setUint32(24, sr, true);
  view.setUint32(28, sr * 4, true); view.setUint16(32, 4, true); view.setUint16(34, 16, true); str(36, 'data'); view.setUint32(40, n * 4, true);
  for (let k = 0, p = 44; k < n; k++, p += 4) {
    view.setInt16(p, Math.max(-1, Math.min(1, a[k])) * 0x7fff, true);
    view.setInt16(p + 2, Math.max(-1, Math.min(1, b[k])) * 0x7fff, true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}
