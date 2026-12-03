/**
 * Margin Call — the sounds of a firefight, synthesised. A shot is layers: a
 * crack of filtered noise in the gun's own band, a low thump, the action's
 * click, and the hall answering through a convolution reverb whose impulse is
 * generated here. Sounds out in the hall are placed in 3D (HRTF, against the
 * listener the view moves every frame); distance also takes the top off and
 * delays them. Bullets strike concrete, wood, glass and screens differently,
 * spent cases ring on the floor. A kill and a death come from
 * `audio/sound.ts`, so they sound the way profit and liquidation do
 * everywhere else on liq.fun.
 *
 * Respects the site's sound switch.
 */
import { soundEnabled } from '../audio/sound.ts';
import type { Weapon } from './data.ts';

let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let room: ConvolverNode | null = null;
let noise: AudioBuffer | null = null;
let lastOther = 0, lastImpact = 0, lastCase = 0;
/** Where the ears are, for distances; the AudioListener carries the same for the panners. */
const ear = { x: 0, y: 1.6, z: 0 };

/** A hall's answer: early reflections, then a decaying, darkening wash, a little different in each ear. */
function impulse(c: AudioContext, seconds: number) {
  const n = Math.floor(c.sampleRate * seconds);
  const b = c.createBuffer(2, n, c.sampleRate);
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let ch = 0; ch < 2; ch++) {
    const d = b.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / c.sampleRate;
      // High frequencies die first: a one-pole low-pass that closes as the tail goes on.
      const k = 0.55 - 0.45 * Math.min(1, t / seconds);
      lp += (rnd() - lp) * k;
      d[i] = lp * Math.pow(1 - t / seconds, 2.6) * 0.6;
    }
    for (const [at, g] of [[0.011, 0.5], [0.019, 0.35], [0.031, 0.3], [0.047, 0.22], [0.066, 0.16]] as const) {
      d[Math.floor((at + ch * 0.003) * c.sampleRate)] += g;
    }
  }
  return b;
}

/** Ears at (x, y, z) facing along `yaw` (the simulation's: forward is (sin, cos)). */
export function listen(x: number, y: number, z: number, yaw: number) {
  ear.x = x; ear.y = y; ear.z = z;
  if (!ctx) return;
  const l = ctx.listener, fx = Math.sin(yaw), fz = Math.cos(yaw);
  if (l.positionX) {
    const t = ctx.currentTime;
    l.positionX.setTargetAtTime(x, t, 0.02); l.positionY.setTargetAtTime(y, t, 0.02); l.positionZ.setTargetAtTime(z, t, 0.02);
    l.forwardX.setTargetAtTime(fx, t, 0.02); l.forwardY.setTargetAtTime(0, t, 0.02); l.forwardZ.setTargetAtTime(fz, t, 0.02);
    l.upX.value = 0; l.upY.value = 1; l.upZ.value = 0;
  } else {
    l.setPosition(x, y, z);
    l.setOrientation(fx, 0, fz, 0, 1, 0);
  }
}
const away = (p: Pos) => Math.hypot(p.x - ear.x, p.y - ear.y, p.z - ear.z);
export type Pos = { x: number; y: number; z: number };

/*
 * The output chain — the master gain, the compressor, the room — built apart
 * so it can be built again. Reported 2 Nov 2026 from Chrome: the shots went
 * silent a couple of minutes into a match while the kill sounds (another
 * context) went on. Two things can kill a chain for good and both are guarded:
 * a non-finite sample reaching the compressor or the convolver, which keep
 * state and then output nothing but NaN; and the context leaving `running`
 * (an audio device change, the system taking the output). A watchdog reads the
 * chain twice a second and rebuilds or resumes it.
 */
let chain: { comp: DynamicsCompressorNode; wet: GainNode; tap: AnalyserNode } | null = null;
function buildChain(c: AudioContext) {
  if (chain) {
    try { out?.disconnect(); room?.disconnect(); chain.comp.disconnect(); chain.wet.disconnect(); } catch { /* already gone */ }
  }
  out = c.createGain();
  out.gain.value = 0.9;
  const comp = c.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.ratio.value = 4;
  const tap = c.createAnalyser();
  tap.fftSize = 256;
  out.connect(comp).connect(c.destination);
  comp.connect(tap);
  room = c.createConvolver();
  room.buffer = impulse(c, 1.7);
  const wet = c.createGain();
  wet.gain.value = 0.55;
  room.connect(wet).connect(out);
  chain = { comp, wet, tap };
}
const probe = new Float32Array(256);
function watch() {
  if (!ctx || !chain) return;
  if (!soundEnabled()) return;
  if (ctx.state !== 'running' && ctx.state !== 'closed') {
    console.warn(`[sfx] context ${ctx.state}, resuming`);
    void ctx.resume();
    return;
  }
  chain.tap.getFloatTimeDomainData(probe);
  for (let i = 0; i < probe.length; i++) {
    if (!Number.isFinite(probe[i]!)) {
      console.warn('[sfx] the output went non-finite — rebuilding it');
      buildChain(ctx);
      return;
    }
  }
}

/*
 * At most this many sounds at once that are not your own: nine players firing
 * blasters is dozens of HRTF voices a second, and an audio thread that cannot
 * keep up drops out. Your own shots, hits and steps always play.
 */
const MAX_OTHERS = 28;
let others: number[] = [];
const roomForOther = () => {
  const now = ctx!.currentTime;
  others = others.filter((t) => t > now);
  return others.length < MAX_OTHERS;
};

export function unlock() {
  if (!soundEnabled()) return;
  if (!ctx) {
    ctx = new AudioContext();
    buildChain(ctx);
    // The context lives as long as the page, and so does its watchdog.
    window.setInterval(watch, 500);
    noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.6), ctx.sampleRate);
    const d = noise.getChannelData(0);
    let seed = 7;
    for (let i = 0; i < d.length; i++) {
      seed = (seed * 16807) % 2147483647;
      d[i] = (seed / 2147483647) * 2 - 1;
    }
  }
  void ctx.resume();
}

const live = () => !!ctx && !!out && !!noise && soundEnabled() && ctx.state === 'running';

/**
 * Somewhere to play into: placed in the hall when `at` is a position, in the
 * middle of your head when it is a number (a stereo pan). `wet` is how much
 * goes to the room.
 */
function voice(where: Pos | number, gain: number, delay = 0, wet = 0.12): { t: number; g: GainNode } {
  // A position or a delay that is not a number would put NaN into the chain: such a sound plays from the middle, now.
  if (typeof where !== 'number' && !(Number.isFinite(where.x) && Number.isFinite(where.y) && Number.isFinite(where.z))) where = 0;
  if (!Number.isFinite(delay) || delay < 0) delay = 0;
  const c = ctx!, t = c.currentTime + delay;
  const g = c.createGain();
  g.gain.value = Number.isFinite(gain) ? gain : 0;
  // Let go of the voice's nodes once its sound is over, rather than leave it to the collector.
  const p0 = typeof where === 'number' ? null : where;
  if (p0) others.push(t + 1.2);
  window.setTimeout(() => { try { g.disconnect(); } catch { /* gone */ } }, (delay + 2.5) * 1000);
  if (typeof where === 'number') {
    const p = c.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, Number.isFinite(where) ? where : 0));
    g.connect(p).connect(out!);
  } else {
    const p = c.createPanner();
    // HRTF only near you, where it is heard; far away, the cheap pan does as well.
    p.panningModel = away(where) < 18 ? 'HRTF' : 'equalpower';
    p.distanceModel = 'inverse';
    p.refDistance = 3;
    p.rolloffFactor = 0.6;
    p.positionX.value = where.x; p.positionY.value = where.y; p.positionZ.value = where.z;
    g.connect(p).connect(out!);
  }
  if (wet > 0) {
    const s = c.createGain();
    s.gain.value = wet;
    g.connect(s).connect(room!);
  }
  return { t, g };
}

function burst(dest: AudioNode, t: number, dur: number, type: BiquadFilterType, hz: number, q: number, peak: number, offset = 0) {
  const c = ctx!;
  const src = c.createBufferSource();
  src.buffer = noise;
  const f = c.createBiquadFilter();
  f.type = type; f.frequency.value = hz; f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(0.0003, t + dur);
  src.connect(f).connect(g).connect(dest);
  src.start(t, offset);
  src.stop(t + dur + 0.02);
  return f;
}

function thump(dest: AudioNode, t: number, from: number, to: number, dur: number, peak: number, type: OscillatorType = 'sine') {
  const c = ctx!;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(peak, t);
  g.gain.exponentialRampToValueAtTime(0.0003, t + dur);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + dur + 0.02);
}

/** A swept tone: `type` from `f0` to `f1` over `dur`, at `peak`. */
function sweep(dest: AudioNode, t: number, type: OscillatorType, f0: number, f1: number, dur: number, peak: number) {
  const c = ctx!;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(peak, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0003, t + dur);
  o.connect(g).connect(dest);
  o.start(t);
  o.stop(t + dur + 0.02);
}

/**
 * A blaster's shot: no powder, so no crack — a falling sweep of a tone, a
 * zap of noise at the front, and on the rail a deep drop and a ringing tail.
 */
function blast(w: Weapon, lp: AudioNode, t: number) {
  if (w.id === 'whale') {
    sweep(lp, t, 'sawtooth', 900, 55, 0.5, 0.5);
    sweep(lp, t, 'sine', 160, 32, 0.45, 0.9);
    sweep(lp, t, 'sine', 2600, 2300, 0.6, 0.12);
    burst(lp, t, 0.25, 'highpass', 2500, 0.7, 0.35);
  } else if (w.id === 'dump') {
    // Three bores at once: a wide noisy crack, a low drop under it, and a short spread of zips.
    burst(lp, t, 0.12, 'lowpass', 1800, 0.7, 0.55);
    sweep(lp, t, 'sawtooth', 700, 70, 0.22, 0.45);
    sweep(lp, t, 'sine', 140, 38, 0.3, 0.8);
    for (const [f, d] of [[2600, 0], [2200, 0.012], [3000, 0.024]]) sweep(lp, t + d, 'square', f, 400, 0.07, 0.12);
  } else if (w.id === 'scalper') {
    sweep(lp, t, 'square', 2300, 520, 0.075, 0.22);
    sweep(lp, t, 'sine', 900, 180, 0.08, 0.45);
    burst(lp, t, 0.02, 'bandpass', 5000, 1.5, 0.3);
  } else {
    sweep(lp, t, 'sawtooth', 1500, 240, 0.17, 0.3);
    sweep(lp, t, 'square', 760, 130, 0.15, 0.14);
    sweep(lp, t, 'sine', 300, 70, 0.14, 0.6);
    burst(lp, t, 0.035, 'bandpass', 3200, 1.2, 0.35);
  }
}

/** A gunshot from `from`, or from your own hands when `mine`; a blaster's when `blaster`. */
export function gun(w: Weapon, from: Pos, mine: boolean, blaster = false) {
  if (!live()) return;
  const c = ctx!;
  const dist = mine ? 0 : away(from);
  if (!mine) {
    if (c.currentTime - lastOther < 0.018 || !roomForOther()) return;
    lastOther = c.currentTime;
  }
  const near = mine ? 1 : 1 / (1 + dist / 14);
  if (near < 0.04) return;
  // Sound takes its time over distance, and the far ones are more room than gun.
  const { t, g } = voice(mine ? 0 : from, mine ? 0.55 : 0.7, mine ? 0 : dist / 343, mine ? 0.22 : 0.3 + 0.5 * (1 - near));
  const lp = c.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.value = mine ? 12000 : Math.max(900, 9000 / (1 + dist / 12));
  lp.connect(g);
  if (blaster) { blast(w, lp, t); return; }
  burst(lp, t, 0.07 + w.boom * 0.04, 'bandpass', w.tone, 0.9, 0.9);
  burst(lp, t, 0.025, 'highpass', 3500, 0.7, mine ? 0.5 : 0.25);
  thump(lp, t, 140 + w.tone * 0.03, 45, 0.09 + w.boom * 0.1, 0.9 * w.boom + 0.3);
  if (w.boom > 0.6) thump(lp, t, 70, 32, 0.25, 0.6 * w.boom); // the big one has a chest to it
  // The room's first answer, before the reverb's.
  burst(lp, t + 0.03, 0.22 + w.boom * 0.25, 'lowpass', 900, 0.5, 0.18 * (0.5 + w.boom), 0.2);
  if (mine) {
    // The action cycling: two small metal clicks.
    burst(g, t + 0.004, 0.012, 'bandpass', 2600, 3, 0.35);
    burst(g, t + 0.05 + w.boom * 0.02, 0.016, 'bandpass', 1900, 3, 0.25);
  }
  if (w.scope && mine) {
    // The bolt.
    const b = voice(0.3, 0.5, 0.45);
    burst(b.g, b.t, 0.03, 'bandpass', 2600, 4, 0.5);
    burst(b.g, b.t + 0.18, 0.04, 'bandpass', 1800, 4, 0.6);
  }
}

export type Surface = 'wall' | 'desk' | 'pillar' | 'crate' | 'glass' | 'screen' | 'counter' | 'floor';

/** A bullet — or a bolt, sizzling, when `blaster` — striking something at `at`. */
export function impact(kind: Surface, at: Pos, blaster = false) {
  if (!live()) return;
  const c = ctx!;
  if (c.currentTime - lastImpact < 0.012 || !roomForOther()) return;
  lastImpact = c.currentTime;
  const d = away(at);
  const near = 1 / (1 + d / 8);
  if (near < 0.05) return;
  const { t, g } = voice(at, 0.5, d / 343, 0.18);
  if (blaster) {
    burst(g, t, 0.16, 'highpass', 4200, 0.7, 0.45);
    sweep(g, t, 'square', 1800, 400, 0.05, 0.12);
    if (kind === 'glass') thump(g, t, 3400, 3150, 0.18, 0.15, 'sine');
    return;
  }
  if (kind === 'glass') {
    thump(g, t, 3400, 3150, 0.18, 0.18, 'sine');
    thump(g, t, 5100, 4900, 0.12, 0.08, 'sine');
    burst(g, t, 0.14, 'bandpass', 6500, 1.5, 0.35);
  } else if (kind === 'screen') {
    thump(g, t, 900, 220, 0.06, 0.25, 'square');
    burst(g, t, 0.08, 'highpass', 5000, 0.7, 0.3);
  } else if (kind === 'desk' || kind === 'crate' || kind === 'counter') {
    burst(g, t, 0.05, 'bandpass', 850, 4, 0.8);
    thump(g, t, 260, 120, 0.05, 0.35, 'triangle');
  } else {
    // Concrete: a dull hit and the grit falling after it.
    burst(g, t, 0.05, 'bandpass', 520, 1.4, 0.8);
    for (let i = 0; i < 3; i++) burst(g, t + 0.03 + i * 0.025 + Math.random() * 0.02, 0.02, 'highpass', 3500, 0.7, 0.12, Math.random() * 0.4);
  }
}

/** A round going into a body somebody else shot. */
export function flesh(at: Pos) {
  if (!live()) return;
  const d = away(at);
  if (d > 30 || !roomForOther()) return;
  const { t, g } = voice(at, 0.45, d / 343, 0.1);
  burst(g, t, 0.05, 'lowpass', 700, 0.8, 0.8);
  thump(g, t, 150, 70, 0.07, 0.4);
}

/** A spent case landing and rolling, a beat after the shot. */
export function casing(at: Pos, mine: boolean) {
  if (!live()) return;
  const c = ctx!;
  const d = mine ? 0 : away(at);
  if (d > 12) return;
  if (!mine && (c.currentTime - lastCase < 0.05 || !roomForOther())) return;
  lastCase = c.currentTime;
  const delay = 0.32 + Math.random() * 0.2;
  const v = voice(mine ? 0.35 : at, mine ? 0.16 : 0.22, delay, 0.08);
  const base = 4200 + Math.random() * 1600;
  for (const [dt, k, peak] of [[0, 1, 0.5], [0.09 + Math.random() * 0.05, 1.07, 0.3], [0.2 + Math.random() * 0.08, 0.96, 0.18]] as const) {
    thump(v.g, v.t + dt, base * k, base * k * 0.98, 0.07, peak, 'sine');
    burst(v.g, v.t + dt, 0.008, 'highpass', 6000, 0.7, peak * 0.4);
  }
}

/** A footstep at `at`, or your own. */
export function step(at: Pos | null, hard: number) {
  if (!live()) return;
  const mine = !at;
  const near = mine ? 0.5 : 1 / (1 + away(at) / 4);
  if (near < 0.06 || (!mine && !roomForOther())) return;
  const { t, g } = voice(at ?? 0, mine ? near * (0.35 + 0.25 * hard) : 0.9 * (0.35 + 0.25 * hard), 0, 0.05);
  burst(g, t, 0.05, 'bandpass', 420 + Math.random() * 120, 1.2, 0.7);
  burst(g, t, 0.02, 'highpass', 4000, 0.6, 0.15);
}

/** Your shot landed. */
export function hitmark(head: boolean) {
  if (!live()) return;
  const { t, g } = voice(0, 0.32);
  if (head) {
    thump(g, t, 2600, 2550, 0.22, 0.25, 'sine');
    thump(g, t, 3900, 3850, 0.16, 0.12, 'sine');
  } else {
    burst(g, t, 0.035, 'bandpass', 3000, 3, 0.9);
    thump(g, t, 1900, 1100, 0.04, 0.12, 'square');
  }
}

/** You were hit. */
export function hurt() {
  if (!live()) return;
  const { t, g } = voice(0, 0.5);
  thump(g, t, 110, 50, 0.16, 0.8);
  burst(g, t, 0.08, 'lowpass', 600, 0.7, 0.5);
}

/** A bullet past your head, nearest you at `at`. */
export function whiz(at: Pos) {
  if (!live()) return;
  const c = ctx!;
  const { t, g } = voice(at, 0.3, 0, 0.05);
  const f = burst(g, t, 0.14, 'bandpass', 5000, 6, 0.8);
  f.frequency.setValueAtTime(5200, t);
  f.frequency.exponentialRampToValueAtTime(1800, t + 0.14);
  void c;
}

/** The parts of a reload, spread over its length; a blaster's swaps its cell and charges. */
export function reload(w: Weapon, blaster = false) {
  if (!live()) return;
  const r = w.reload;
  if (blaster) {
    const out = voice(0.2, 0.5, r * 0.15);
    burst(out.g, out.t, 0.03, 'bandpass', 1500, 3, 0.6);
    sweep(out.g, out.t, 'sine', 900, 200, 0.18, 0.12);
    const seat = voice(0.2, 0.5, r * 0.55);
    burst(seat.g, seat.t, 0.035, 'bandpass', 1100, 3, 0.8);
    // The charge climbing, then ready.
    sweep(seat.g, seat.t + 0.04, 'sine', 220, 1800, r * 0.3, 0.1);
    const ready = voice(0, 0.35, r * 0.9);
    sweep(ready.g, ready.t, 'sine', 1760, 1760, 0.07, 0.25);
    sweep(ready.g, ready.t + 0.08, 'sine', 2640, 2640, 0.09, 0.25);
    return;
  }
  const click = (at: number, hz: number, peak: number) => {
    const { t, g } = voice(0.2, 0.5, at);
    burst(g, t, 0.035, 'bandpass', hz, 3, peak);
    thump(g, t, 300, 120, 0.04, peak * 0.4, 'triangle');
  };
  click(r * 0.15, 1400, 0.6);
  click(r * 0.55, 1100, 0.8);
  click(r * 0.82, 2200, 0.6);
  click(r * 0.9, 1700, 0.7);
}

/** An overheat: a sharp hiss of venting gas over a metallic clunk and a tone falling away. */
export function overheat(at: Pos | null = null) {
  if (!live()) return;
  const { t, g } = voice(at ?? 0.15, at ? 0.5 : 0.45, 0, 0.2);
  thump(g, t, 260, 90, 0.09, 0.5, 'triangle');
  burst(g, t, 0.05, 'bandpass', 1200, 4, 0.6);
  sweep(g, t + 0.02, 'sawtooth', 900, 140, 0.5, 0.05);
  for (let k = 0; k < 4; k++) burst(g, t + 0.05 + k * 0.35, 0.5, 'highpass', 4200 - k * 500, 0.7, 0.32 - k * 0.06);
}

/** The lock over, the gun ready again: a soft double chirp. */
export function vented() {
  if (!live()) return;
  const { t, g } = voice(0.1, 0.4);
  sweep(g, t, 'sine', 1760, 1760, 0.07, 0.2);
  sweep(g, t + 0.08, 'sine', 2640, 2640, 0.09, 0.2);
}

export function dry() {
  if (!live()) return;
  const { t, g } = voice(0.1, 0.4);
  burst(g, t, 0.02, 'bandpass', 2600, 5, 0.8);
}

export function land(hard: number) {
  if (!live()) return;
  const { t, g } = voice(0, 0.4 + hard * 0.4);
  thump(g, t, 90, 40, 0.12, 0.8);
  burst(g, t, 0.07, 'lowpass', 500, 0.7, 0.6);
}

// ---- The saber -----------------------------------------------------------------
//
// A hum while it is in your hands: two sawtooths a few hertz apart through a
// low-pass, so it beats, pitched above the band small speakers give up on.
// Lighting it is a rising sweep with a crackle; a swing bends the hum's pitch
// with a whoosh of air; a strike is a burst of crackle and a thump.

let hum: { g: GainNode; o: OscillatorNode[]; lp: BiquadFilterNode } | null = null;
const HUM_HZ = [148, 151.5];

/**
 * The hum of a saber in your hands: `level` 0 when it is put away. `whoosh`
 * (0..1, how fast the blade is moving) swells it and pulls its pitch up and
 * opens the filter — the "vwoom" of a swing comes from the hum itself.
 */
export function saberHum(level: number, whoosh = 0) {
  if (!live()) { if (hum) hum.g.gain.value = 0; return; }
  const c = ctx!;
  if (!hum) {
    if (level <= 0) return;
    const g = c.createGain();
    g.gain.value = 0;
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 900; lp.Q.value = 0.7;
    lp.connect(g).connect(out!);
    const o = HUM_HZ.map((hz) => {
      const x = c.createOscillator();
      x.type = 'sawtooth'; x.frequency.value = hz;
      x.connect(lp);
      x.start();
      return x;
    });
    hum = { g, o, lp };
  }
  const t = c.currentTime;
  hum.g.gain.setTargetAtTime(level * (0.045 + 0.09 * whoosh), t, whoosh > 0.05 ? 0.02 : 0.06);
  hum.o.forEach((x, i) => x.frequency.setTargetAtTime(HUM_HZ[i] * (1 + 0.45 * whoosh), t, 0.03));
  hum.lp.frequency.setTargetAtTime(900 + 1600 * whoosh, t, 0.03);
}

/**
 * The saber lit — the films' "snap-hiss": a crackling snap as the blade
 * leaves the emitter, a hum rising from deep into its note as it runs out,
 * and a hiss of energy settling. `quick`, for a swing drawn on the fly, is
 * shorter and lighter.
 */
export function saberOn(quick = false, delay = 0) {
  if (!live()) return;
  const { t, g } = voice(0, quick ? 0.22 : 0.34, delay, 0.25);
  burst(g, t, 0.05, 'highpass', 2600, 0.7, 0.9);
  sweep(g, t, 'square', 2400, 300, 0.035, 0.3);
  const d = quick ? 0.18 : 0.38;
  sweep(g, t + 0.01, 'sawtooth', 55, 150, d, 0.55);
  sweep(g, t + 0.01, 'sawtooth', 57, 153, d, 0.45);
  const h = burst(g, t + 0.02, d + 0.15, 'bandpass', 5200, 1.2, 0.35);
  h.frequency.setValueAtTime(2200, t + 0.02);
  h.frequency.exponentialRampToValueAtTime(5200, t + 0.02 + d);
}

/** The saber put away: the hum falling out of its note as the blade runs back in. */
export function saberOff() {
  if (!live()) return;
  const { t, g } = voice(0, 0.3, 0, 0.2);
  sweep(g, t, 'sawtooth', 150, 45, 0.28, 0.5);
  sweep(g, t, 'sawtooth', 153, 47, 0.28, 0.4);
  const h = burst(g, t, 0.25, 'bandpass', 4000, 1.2, 0.25);
  h.frequency.setValueAtTime(4500, t);
  h.frequency.exponentialRampToValueAtTime(1200, t + 0.25);
  burst(g, t + 0.24, 0.03, 'highpass', 2000, 0.7, 0.4);
}

/** A swing, yours or somebody's at `at`; `hit` when it touched somebody. */
export function saberSwing(hit: boolean, at?: Pos) {
  if (!live()) return;
  const { t, g } = voice(at ?? 0, at ? 0.5 : 0.4, 0, 0.2);
  // Your own swing's pitch comes from the hum (`saberHum`); somebody else's has no hum, so it carries its own.
  if (at) {
    sweep(g, t, 'sawtooth', 190, 420, 0.12, 0.35);
    sweep(g, t + 0.1, 'sawtooth', 420, 150, 0.2, 0.25);
  }
  const f = burst(g, t, 0.26, 'bandpass', 700, 1.2, 0.5);
  f.frequency.setValueAtTime(500, t);
  f.frequency.exponentialRampToValueAtTime(2600, t + 0.2);
  if (hit) {
    burst(g, t + 0.08, 0.35, 'highpass', 1800, 0.8, 0.7);
    sweep(g, t + 0.08, 'square', 900, 120, 0.3, 0.25);
    thump(g, t + 0.08, 160, 50, 0.2, 0.9);
  }
}

/**
 * The saber striking a wall, a box or the floor: an electric crackle of short
 * bursts, a metallic ping, a sizzle as the blade drags, and a low knock.
 * `delay` lands it on the cut rather than on the press.
 */
export function saberClash(at: Pos | null, delay = 0) {
  if (!live()) return;
  const { t, g } = voice(at ?? 0, at ? 0.55 : 0.45, delay, 0.25);
  for (let k = 0; k < 5; k++) burst(g, t + k * 0.018 + Math.random() * 0.01, 0.02, 'highpass', 3000 + Math.random() * 3000, 0.9, 0.55 - k * 0.07);
  sweep(g, t, 'sine', 2600, 2350, 0.25, 0.14);
  sweep(g, t, 'square', 1400, 260, 0.12, 0.12);
  const sz = burst(g, t + 0.02, 0.4, 'bandpass', 5200, 1.4, 0.3);
  sz.frequency.setValueAtTime(6400, t + 0.02);
  sz.frequency.exponentialRampToValueAtTime(2200, t + 0.4);
  thump(g, t, 180, 60, 0.12, 0.6);
}

/**
 * A body breaking into sparks and pixels: a pop and a low boom, a crackle of
 * electricity running through it, then the pixels landing — glassy ticks,
 * scattered over most of a second, quieter as they go — and a hiss after.
 */
export function shatter(at: Pos | null) {
  if (!live()) return;
  const dist = at ? away(at) : 0;
  const near = 1 / (1 + dist / 16);
  if (near < 0.06) return;
  const { t, g } = voice(at ?? 0, (at ? 0.75 : 0.6) * Math.max(0.35, near), at ? dist / 343 : 0, 0.3);
  thump(g, t, 150, 38, 0.32, 0.9);
  burst(g, t, 0.09, 'bandpass', 1500, 0.7, 0.8);
  sweep(g, t, 'sawtooth', 900, 90, 0.22, 0.18);
  // The electricity: a run of crackles.
  for (let k = 0; k < 9; k++) burst(g, t + 0.02 + k * 0.035 + Math.random() * 0.02, 0.018, 'highpass', 2500 + Math.random() * 4000, 0.8, 0.4 * (1 - k / 11));
  // The pixels coming down.
  for (let k = 0; k < 16; k++) {
    const at2 = t + 0.18 + Math.pow(Math.random(), 0.7) * 0.75;
    const hz = 2400 + Math.random() * 3600;
    sweep(g, at2, 'sine', hz, hz * 0.94, 0.05 + Math.random() * 0.05, 0.05 + Math.random() * 0.07);
  }
  const hiss = burst(g, t + 0.05, 0.7, 'highpass', 4500, 0.6, 0.18);
  hiss.frequency.setValueAtTime(5200, t + 0.05);
}

/** A soft rising tone when you come back in. */
export function spawnTone() {
  if (!live()) return;
  const { t, g } = voice(0, 0.12);
  thump(g, t, 440, 880, 0.25, 0.4, 'triangle');
}
