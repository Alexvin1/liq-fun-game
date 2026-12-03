import { CONFIG } from '../engine/config.ts';

/**
 * Sound on bare Web Audio.
 *
 * The pulse that speeds up as the barrier approaches is the one signal in this
 * game that actually measures something. It is the reason the game exists, so
 * it lives apart from the multiplier tone and is never drowned out by it.
 */
const KEY = 'hl.sound';

/**
 * Cash-register sample for a successful exit.
 *
 * Swapping the sound is a one-line change here. It is decoded into the same
 * AudioContext as everything else so it obeys the mute switch and the silence
 * after a liquidation; if it fails to load, `lock` falls back to the
 * synthesised tone rather than going quiet.
 */
const CASH_URL = encodeURI('/media/Voicy_Shopify sales notification.mp3');

export type SoundInput = {
  active: boolean;
  /** Multiplier of the open position. */
  m: number;
  /** Share of the distance to the barrier, 1 → 0. */
  distance: number;
};

export type Sound = ReturnType<typeof createSound>;

/**
 * Level for the position tone at a given pitch.
 *
 * A gentle downward tilt: hearing is most sensitive around 2-4 kHz, so a flat
 * gain across this range would leave the top of it shrill while the bottom sat
 * back. Anchored at 700 Hz and clamped at both ends.
 */
const TONE_REF_HZ = 700;
const TONE_GAIN = 0.24;

/**
 * One knob for the whole in-position voice — the tone and the danger pulse.
 *
 * The two are one warning and their difference is a signal, so they are only
 * ever moved together. Set at 0.56, about −5 dB: the levels were tuned while
 * the sound sat below what a laptop speaker reproduces, and moving it up into
 * the audible band gained as much as 20 dB of real output, which left the old
 * numbers far too hot.
 */
const VOICE = 0.56;

/*
 * The gong's three constants are exported so a bench can render the shipped
 * numbers rather than a copy of them. Nothing in the app imports them.
 */

/** The gong's fundamental, kept clear of the ~450 Hz small-speaker floor. */
export const GONG_HZ = 660;

/**
 * Overall level of the gong.
 *
 * The partials attack together but are not aligned at their maxima, so the
 * peak comes out below the sum of the gains rather than at it — 0.180 against
 * a sum of 0.225. Fitted to that measured peak, which puts the gong between an
 * entry at 0.175 and a cut loss at 0.218: audible as an announcement, under
 * everything that reports money.
 */
export const LIGHT = 1.16;

/**
 * `[ratio, gain, ring seconds]` per partial.
 *
 * Inharmonic on purpose — see `roundStart`. Gains fall with height because a
 * strike is bright at its top and the ear should not be able to pick the
 * partials out individually; ring times fall with height because that decay
 * order is what a struck bell does and what the mellowing is made of.
 */
/** One scheduled point on a gain curve, in seconds from the strike. */
export type GainStep = { kind: 'set' | 'lin' | 'exp'; v: number; t: number };

/**
 * One partial's envelope, as data rather than as calls on an AudioParam.
 *
 * Extracted for the same reason `watchdog`, `edge` and `countdown` were: two
 * things read it. `roundStart` plays it, and a bench renders it to a file to
 * measure the decay — and a bench carrying its own copy of the shape measures
 * a sound the game does not make. That happened here: the shelf below was
 * taken out of the game and the bench went on reporting the old curve,
 * unchanged to the last decimal, which is what exposed the duplication.
 */
export function gongEnvelope(peak: number, ring: number): GainStep[] {
  return [
    { kind: 'set', v: 0.0001, t: 0 },
    // A strike, not a swell: 4 ms to full.
    { kind: 'exp', v: peak, t: 0.004 },
    // One ramp, ending 60 dB down — see `roundStart` on why this is not the
    // klaxon's stepped envelope.
    { kind: 'exp', v: peak * 0.001, t: ring },
    // An exponential can neither reach zero nor be stopped short of it
    // without a click, so the last 30 ms are linear.
    { kind: 'lin', v: 0, t: ring + 0.03 },
  ];
}

/** When a partial's oscillator can be released. */
export const gongStop = (ring: number) => ring + 0.05;

export const GONG: readonly (readonly [number, number, number])[] = [
  [1.000, 0.052, 1.45],  // prime
  [1.0045, 0.038, 1.45], // its beating twin, ~3 Hz apart
  [1.19, 0.034, 1.20],   // tierce — the minor third that reads as metal
  [1.56, 0.026, 0.95],   // quint
  [2.00, 0.020, 0.70],   // nominal
  [2.71, 0.014, 0.42],   // strike
  [3.55, 0.010, 0.28],   // strike
];

/**
 * The countdown's pitch range, first tick to last.
 *
 * The bottom clears the ~450 Hz where small speakers give up, and the top
 * stays under the tone's ceiling so the two never trade places.
 */
/**
 * A coin hitting a metal tray.
 *
 * The first version was a clean triangle blip that rose an octave and a half
 * over the run. It was tidy and it was wrong: a tidy blip is a notification,
 * and what this moment wants is the clatter of a payout — a handful of coins
 * arriving, not a machine counting.
 *
 * What makes metal is that none of it is a harmonic series and all of it is
 * short. A struck coin is a noise transient — the *chink* of the strike — with
 * a few inharmonic partials ringing on top of it for a tenth of a second. The
 * bell that opens a round is the same physics given a long ring; this is the
 * same physics given almost none.
 *
 * The pitch still climbs across the run, but only about a fifth rather than
 * the old octave and a half. Enough that the ear notices accumulation,
 * little enough that it never stops sounding like the same handful of coins.
 * Everything here is far above the ~450 Hz where small speakers give up, so
 * this is the one sound in the game with no reproduction problem at all.
 */
const COIN_LO_HZ = 2100;
const COIN_HI_HZ = 3200;

/**
 * Overall level of a coin.
 *
 * One scalar over the strike and the ring together, as `VOICE` is over the
 * tone and the pulse: they are one sound and the balance between them is the
 * tuning, so they never move apart. Measured across a whole run — thirty-four
 * coins accelerating to twenty-five a second, where three overlap at the end —
 * this puts the peak at 0.156, just under an entry at 0.175. A single coin is
 * a good deal quieter than that; the run is what is meant to be loud.
 */
export const COIN_LEVEL = 1.5;

/**
 * `[ratio, gain, ring seconds]` per partial of a struck coin.
 *
 * Inharmonic, and far shorter than the gong's — a coin is a small stiff disc
 * and it stops almost at once. The highest partial rings the shortest, which
 * is the same rule the gong follows and for the same reason.
 */
export /** Per-coin detune for LIQ strikes, so a burst is a jangle of alarms rather than one. */
const LIQ_DETUNE = [1, 1.012, 0.991, 1.006, 0.996, 1.018, 0.985];

const COIN_PARTIALS: readonly (readonly [number, number, number])[] = [
  [1.00, 0.034, 0.10],
  [1.63, 0.024, 0.07],
  [2.31, 0.015, 0.05],
];

/** The strike itself: a band of noise, brief enough to read as an impact. */
export const COIN_STRIKE = { at: 1.6, q: 1.4, gain: 0.05, dur: 0.035 };

/**
 * Per-coin detune, so a run is a jangle rather than a machine gun.
 *
 * Real coins are not identical and do not land identically. A fixed table
 * rather than `Math.random`, for the same reason everything else here is
 * measurable: the bench that renders a run to a file has to render *the* run,
 * not one of infinitely many. Eleven entries against a run of at most
 * thirty-four, so the sequence never lines up with itself.
 */
export const COIN_JITTER: readonly number[] = [
  1.00, 1.07, 0.94, 1.12, 0.97, 1.04, 0.91, 1.09, 1.02, 0.96, 1.14,
];

/**
 * The noise the strike is made of.
 *
 * Seeded rather than random for the same reason the jitter table is: the bench
 * and the game have to make the same sound. Mulberry32 — small, and its output
 * is white enough for a 35 ms burst that a better generator would be spent
 * effort.
 */
export function coinNoise(n: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer(n * 4));
  let a = 0x9e3779b9;
  for (let i = 0; i < n; i++) {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    out[i] = ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  }
  return out;
}

/** One partial of a coin: a strike and a very short ring. */
export function coinEnvelope(peak: number, ring: number): GainStep[] {
  return [
    { kind: 'set', v: 0.0001, t: 0 },
    { kind: 'exp', v: peak, t: 0.002 },
    { kind: 'exp', v: peak * 0.02, t: ring },
    { kind: 'lin', v: 0, t: ring + 0.008 },
  ];
}

/** The pitch of coin `index`, `progress` of the way through a run. */
export function coinHz(progress: number, index: number): number {
  const u = Math.min(1, Math.max(0, progress));
  return COIN_LO_HZ * (COIN_HI_HZ / COIN_LO_HZ) ** u
    * COIN_JITTER[index % COIN_JITTER.length];
}

const COUNTDOWN_LO_HZ = 760;
const COUNTDOWN_HI_HZ = 1500;

export const toneGainFor = (hz: number) =>
  VOICE * Math.min(0.34, Math.max(0.13, TONE_GAIN * Math.pow(TONE_REF_HZ / hz, 0.35)));

/**
 * The pitch an open position sings, Hz — logarithmic in the multiplier, or a
 * large M shrieks.
 *
 * It used to run 160 Hz at M=1 to 485 at M=4, and could not be heard however
 * far its level was pushed: laptop and phone speakers give up below roughly
 * 400 Hz, so the extra amplitude went into cone travel rather than into sound.
 * Raising the gain was treating the wrong variable. The base is now 440 Hz —
 * the bottom of the band small speakers actually reproduce — with a shallower
 * exponent so the whole useful range of M fits under a 2600 Hz ceiling
 * instead of clipping against it early.
 *
 * Exported because the exit bar's surge once ran off the same curve; keeping
 * one function is what stops the flow and the pitch from drifting apart if it
 * ever returns.
 */
export const tonePitch = (m: number) =>
  Math.min(2600, 440 * Math.pow(2, Math.log2(Math.max(0.25, m)) * 0.6));

/**
 * The sound preference, readable and writable without an AudioContext.
 *
 * The title screen has no engine and therefore no `createSound()` instance,
 * but it carries the same menu as the game and the switch in it has to be the
 * same switch. The preference has always lived in `localStorage`; these two
 * just let a screen with no audio read and set it, and the next game picks it
 * up when it starts.
 */
export function soundEnabled(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSoundEnabled(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* private mode: the preference just will not outlive the tab */
  }
}

/** The stake slider's tick at the bottom of the range; the top is an octave up. */
const STAKE_TICK_LO_HZ = 900;

/*
 * One audio context for every game screen, woken by any gesture on the page — 16 Nov 2026, reported from Safari: the
 * count into a round and the gong were not heard. Safari starts audio only inside a click or a key, and a game is
 * entered in place, from the lobby's Join, with no gesture between that press and round one's count — so a context the
 * game made for itself stayed silent until the player happened to press something. This one is made and woken by the
 * first gesture anywhere (the lobby's Join among them), and a game screen takes it up already running.
 */
let shared: AudioContext | null = null;
function sharedContext(): AudioContext {
  if (!shared || shared.state === 'closed') shared = new AudioContext();
  return shared;
}
if (typeof window !== 'undefined') {
  const wake = () => { const c = sharedContext(); if (c.state !== 'running') void c.resume().catch(() => {}); };
  for (const ev of ['pointerdown', 'touchend', 'keydown', 'click']) window.addEventListener(ev, wake, { capture: true, passive: true });
}

export function createSound() {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let tone: OscillatorNode | null = null;
  let toneGain: GainNode | null = null;
  let enabled = soundEnabled();
  let silentUntil = 0;
  let nextPulseAt = 0;
  /**
   * The AudioContext is created only after a user gesture. Otherwise the
   * browser starts it suspended and complains to the console, and there is no
   * sound either way.
   */
  let unlocked = false;
  let cash: AudioBuffer | null = null;
  /** Built once on the first coin and kept: 150 ms is every strike we need. */
  let noise: AudioBuffer | null = null;
  let cashOffset = 0;
  let cashTried = false;
  /** Context time of the last stake tick, so a fling does not stack clicks. */
  let lastStakeTick = 0;

  const makeNoise = (c: AudioContext): AudioBuffer | null => {
    const n = Math.round(c.sampleRate * 0.15);
    const buf = c.createBuffer(1, n, c.sampleRate);
    buf.copyToChannel(coinNoise(n), 0);
    return buf;
  };

  /**
   * Where the audible attack starts in a sample.
   *
   * The shipped cash sound carries 416 ms of digital silence before its first
   * transient — MP3 encoder padding plus however the clip was trimmed. Played
   * from zero it lands almost half a second after the click and feels broken.
   * Measuring the lead-in instead of hardcoding it means swapping the file
   * needs no code change.
   */
  const leadIn = (buf: AudioBuffer): number => {
    const ch = buf.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = Math.abs(ch[i]);
      if (v > peak) peak = v;
    }
    if (peak === 0) return 0;
    const threshold = peak * 0.1;
    for (let i = 0; i < ch.length; i++) {
      if (Math.abs(ch[i]) > threshold) {
        return Math.max(0, i / buf.sampleRate - 0.005); // keep 5 ms of run-up
      }
    }
    return 0;
  };

  const loadCash = () => {
    if (cash || cashTried) return;
    cashTried = true;
    fetch(CASH_URL)
      .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
      .then((buf) => ensure().decodeAudioData(buf))
      .then((decoded) => {
        cash = decoded;
        cashOffset = leadIn(decoded);
      })
      .catch(() => { /* keep the synthesised tone as the fallback */ });
  };


  const ensure = () => {
    if (ctx) return ctx;
    ctx = sharedContext();
    master = ctx.createGain();
    master.gain.value = 0.9;
    master.connect(ctx.destination);
    return ctx;
  };

  /**
   * The context time that will be *heard* at `perfMs` on the page's clock —
   * 13 Oct 2026, after the coin strikes were reported late twice.
   *
   * A sound started "now" is heard a whole output latency later: tens of
   * milliseconds on built-in speakers, 150-250 on Bluetooth. Striking each coin
   * when its animation finished therefore always landed behind the coin. So the
   * strikes are scheduled ahead, at the instant each coin will arrive, minus
   * that latency. `getOutputTimestamp` pairs the context time being output with
   * the page time it is output at, which is the exact mapping; where it is
   * missing, `outputLatency` and `baseLatency` approximate it.
   */
  const heardAt = (c: AudioContext, perfMs?: number): number => {
    if (perfMs === undefined) return c.currentTime;
    let t: number;
    const ts = typeof c.getOutputTimestamp === 'function' ? c.getOutputTimestamp() : null;
    if (ts && ts.contextTime !== undefined && ts.performanceTime) {
      t = ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    } else {
      const lat = (c.outputLatency || 0) + (c.baseLatency || 0);
      t = c.currentTime + (perfMs - performance.now()) / 1000 - lat;
    }
    return Math.max(c.currentTime, t);
  };

  const startTone = () => {
    const c = ensure();
    if (tone || !master) return;
    tone = c.createOscillator();
    tone.type = 'triangle';
    toneGain = c.createGain();
    toneGain.gain.value = 0;
    tone.connect(toneGain).connect(master);
    tone.start();
  };

  const stopTone = () => {
    if (!tone || !ctx) return;
    try {
      toneGain?.gain.cancelScheduledValues(ctx.currentTime);
      toneGain?.gain.setTargetAtTime(0, ctx.currentTime, 0.01);
      tone.stop(ctx.currentTime + 0.05);
    } catch {
      /* already stopped */
    }
    tone = null;
    toneGain = null;
  };

  /** One pulse click. The closer the barrier, the higher and drier it gets. */
  /**
   * The danger pulse. Scaled in step with the position tone — the two are one
   * warning and their difference is the signal, so they are only ever moved
   * together.
   */
  const blip = (urgency: number) => {
    const c = ensure();
    if (!master) return;
    const t = c.currentTime;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'square';
    // 520 Hz at rest to 1420 at the barrier. It used to start at 180, which on
    // a phone speaker is very nearly silence — the same reason the tone was
    // moved up. The rise with urgency is what carries the warning, so the span
    // is kept wide.
    o.frequency.value = 520 + urgency * 900;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(VOICE * (0.135 + urgency * 0.195), t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05 + 0.03 * (1 - urgency));
    o.connect(g).connect(master);
    o.start(t);
    o.stop(t + 0.12);
  };

  /**
   * A short klaxon at `t`: two squares a tritone apart (the ratio 740 : 1046),
   * falling to 60% of their pitch, with the liquidation's hard attack. Shared
   * by every LIQ coin and the blast that ends a burst.
   */
  const liqBlast = (t: number, hz: number, dur: number, level: number) => {
    const c = ensure();
    if (!master) return;
    for (const f of [hz, hz * (1046 / 740)]) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'square';
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 0.6, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(level, t + 0.005);
      g.gain.setValueAtTime(level, t + Math.min(0.04, dur * 0.25));
      g.gain.exponentialRampToValueAtTime(level * 0.08, t + dur - 0.02);
      g.gain.linearRampToValueAtTime(0, t + dur);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + dur + 0.02);
    }
  };

  /**
   * One struck coin at `t`.
   *
   * Shared by a coin in a run and by the flurry that ends one, so the two
   * cannot drift into being different sounds — the ending is meant to be more
   * of the same thing, and a second copy of the synthesis is how that stops
   * being true.
   */
  const clink = (t: number, hz: number, level: number) => {
    const c = ensure();
    if (!master) return;

    // The strike: a short band of noise around the coin's pitch.
    if (!noise) noise = makeNoise(c);
    if (noise) {
      const src = c.createBufferSource();
      src.buffer = noise;
      const bp = c.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(hz * COIN_STRIKE.at, t);
      bp.Q.setValueAtTime(COIN_STRIKE.q, t);
      const g = c.createGain();
      for (const step of coinEnvelope(COIN_STRIKE.gain * level * COIN_LEVEL, COIN_STRIKE.dur)) {
        if (step.kind === 'set') g.gain.setValueAtTime(step.v, t + step.t);
        else if (step.kind === 'lin') g.gain.linearRampToValueAtTime(step.v, t + step.t);
        else g.gain.exponentialRampToValueAtTime(step.v, t + step.t);
      }
      src.connect(bp).connect(g).connect(master);
      src.start(t);
      src.stop(t + COIN_STRIKE.dur + 0.02);
    }

    // The ring: three inharmonic partials, gone in a tenth of a second.
    for (const [ratio, gain, ring] of COIN_PARTIALS) {
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(hz * ratio, t);
      for (const step of coinEnvelope(gain * level * COIN_LEVEL, ring)) {
        if (step.kind === 'set') g.gain.setValueAtTime(step.v, t + step.t);
        else if (step.kind === 'lin') g.gain.linearRampToValueAtTime(step.v, t + step.t);
        else g.gain.exponentialRampToValueAtTime(step.v, t + step.t);
      }
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + ring + 0.03);
    }
  };


  return {
    get enabled() {
      return enabled;
    },
    toggle() {
      enabled = !enabled;
      // One writer for the stored format, shared with the title screen, which
      // has no AudioContext and flips the same preference.
      setSoundEnabled(enabled);
      if (!enabled) stopTone();
      else unlocked = true; // the toggle itself is the gesture
      return enabled;
    },
    /** Leaving a game in place (29 Oct 2026): the tone stops and the context goes with the game. */
    close() {
      stopTone();
      unlocked = false;
      // The context is shared and stays for the next game; this game's own chain is let go.
      try { master?.disconnect(); } catch { /* already gone */ }
      master = null;
      ctx = null;
      // Both are times on the closed context's clock. A new context's clock starts at 0, so keeping them would mute
      // every sound until it caught up — minutes, after a long session (4 Nov 2026, reported as UP/DOWN going silent).
      silentUntil = 0;
      nextPulseAt = 0;
    },
    /**
     * How long a sound started now takes to be heard, in ms (16 Nov 2026): tens of ms on built-in speakers, 150-250
     * on Bluetooth. The count into a round and its gong are struck that much early, so they land as the window goes.
     */
    latencyMs(): number {
      if (!ctx) return 0;
      const ts = typeof ctx.getOutputTimestamp === 'function' ? ctx.getOutputTimestamp() : null;
      let s = ts && ts.contextTime !== undefined && ts.performanceTime ? ctx.currentTime - ts.contextTime - (performance.now() - ts.performanceTime) / 1000 : 0;
      if (!(s > 0)) s = (ctx.outputLatency || 0) + (ctx.baseLatency || 0);
      return Math.max(0, Math.min(400, s * 1000));
    },
    /** Must be called from a gesture handler, or the browser blocks audio. */
    resume() {
      if (!enabled) return;
      unlocked = true;
      void ensure().resume();
      loadCash();
    },

    update(input: SoundInput) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      const now = c.currentTime;
      if (now < silentUntil) {
        stopTone();
        return;
      }
      if (!input.active) {
        stopTone();
        return;
      }

      startTone();
      if (tone && toneGain) {
        const hz = tonePitch(input.m);
        tone.frequency.setTargetAtTime(hz, now, 0.05);
        // Level follows the pitch, because loudness does not follow amplitude.
        // The pulse still cuts through on top, being a square against this
        // triangle — that separation is a signal in itself and is why the tone
        // is not simply pushed to the ceiling.
        toneGain.gain.setTargetAtTime(toneGainFor(hz), now, 0.08);
      }

      // Pulse: 0.5 Hz at full distance → 4 Hz right at the edge.
      const urgency = 1 - Math.min(1, Math.max(0, input.distance));
      const freq = 0.5 + urgency * 3.5;
      if (now >= nextPulseAt) {
        blip(urgency);
        nextPulseAt = now + 1 / freq;
      }
    },

    /**
     * Liquidation: the tone cut, one klaxon blast, then silence.
     *
     * No impact thud in front of it. The blast has to land on the instant the
     * barrier is touched, and anything ahead of it — even 100 ms of falling
     * sawtooth — pushes the alarm late and blurs what the sound is marking.
     *
     * The two tones are a tritone apart (740 and 1046 Hz). That interval is
     * what makes a klaxon sound like an alarm rather than like a note: it has
     * no consonant reading, so the ear cannot settle on it. Up in the 1 kHz
     * region on purpose — an earlier version at 330/466 Hz measured perfectly
     * loud (RMS 0.11) and still went unheard, because it shared a band with
     * the impact that then preceded it. Separation was the problem, never
     * loudness; removing the impact settles it for good.
     *
     * Shaped as a "pow" rather than a beep: a hard attack, a very short hold,
     * then a long decaying slide downward. The pitch falls to 60% over the
     * blast and does it exponentially, so most of the drop happens early and
     * the tail stretches — which is the whole difference between a klaxon note
     * and something that sounds like it is falling. Both tones fall by the
     * same ratio, so the tritone holds all the way down.
     *
     * One blast, not a volley, and then 1.5 s of quiet. Nothing else in the
     * game is ever silent, so dead air is what actually reads as "you are out".
     *
     * `hold` false skips the quiet: UP/DOWN keeps many trades open at once, and
     * the silence after one loss swallowed the next press's chirp and the till
     * of a win landing just after it (4 Nov 2026).
     */
    liquidate(hold = true) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      stopTone();
      if (!master) return;
      const t = c.currentTime;
      const DUR = 0.52;
      for (const f of [740, 1046]) {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = 'square';
        o.frequency.setValueAtTime(f, t);
        o.frequency.exponentialRampToValueAtTime(f * 0.6, t + DUR);
        // Two-stage decay. A single exponential ramp to silence covers some
        // 2000x in amplitude and spends nearly all of it in the first 150 ms,
        // which killed the tail: measured RMS 0.21 at 55 ms but 0.045 by
        // 150 ms. Falling to an audible shelf first and only then cutting
        // leaves the body of the sound where the ear can still follow it down.
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.24, t + 0.006);
        g.gain.setValueAtTime(0.24, t + 0.06);
        g.gain.exponentialRampToValueAtTime(0.09, t + 0.34);
        g.gain.exponentialRampToValueAtTime(0.012, t + DUR - 0.03);
        // Linear for the last 30 ms: an exponential's final decade is steep
        // enough to cut the tail short, and stopping at 0.012 would click.
        g.gain.linearRampToValueAtTime(0, t + DUR);
        o.connect(g).connect(master);
        o.start(t);
        o.stop(t + DUR + 0.02);
      }
      if (hold) {
        silentUntil = t + DUR + 1.5;
        nextPulseAt = silentUntil;
      }
    },

    /**
     * Cutting a loss: the tone cut, a thud, then silence. No klaxon.
     *
     * The alarm is for what happens *to* the player. Sounding it over a
     * decision they made themselves is the wrong note — the thud already says
     * the money went.
     */
    cutLoss() {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      stopTone();
      if (!master) return;
      const t = c.currentTime;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(220, t);
      o.frequency.exponentialRampToValueAtTime(40, t + 0.09);
      g.gain.setValueAtTime(0.3, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + 0.11);
      silentUntil = t + 0.12 + 1.5;
      nextPulseAt = silentUntil;
    },

    /**
     * A banked exit. Sounds only on a profit: closing below the stake is a
     * loss you chose to cut, and a cash register would be lying about it.
     */
    lock(profit: number) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      stopTone();
      nextPulseAt = 0;
      if (!master || c.currentTime < silentUntil) return;
      if (profit <= 0) return;

      const t = c.currentTime;
      if (cash) {
        const src = c.createBufferSource();
        src.buffer = cash;
        const g = c.createGain();
        g.gain.value = 0.5;
        src.connect(g).connect(master);
        // Skip the sample's silent head so the sound lands on the click.
        src.start(t, cashOffset);
        return;
      }
      // Fallback: the sample never loaded.
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(880, t);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(0.16, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + 0.25);
    },

    /**
     * Opening a position: one short chirp, rising for LONG and falling for
     * SHORT.
     *
     * Direction is worth saying out loud. Everything else on screen already
     * carries it — the buttons, the entry marker, the price dot — but the
     * player's eye is on the chart at the instant they press, and a sound is
     * the one channel that does not need to be looked at. Up for long and down
     * for short is the same grammar the exit flash uses, where the figure
     * travels up for money kept and down for money gone.
     *
     * The two pitches are the same pair either way, 700 and 1050 Hz, only
     * reversed. Both sit well clear of the ~450 Hz where small speakers give
     * up, which the in-position tone had to be moved for; a fifth below 700
     * would have put SHORT's landing note back into that hole.
     *
     * Short and percussive on purpose. The sustained tone starts at 440 Hz the
     * moment this ends, and anything with a tail would smear into it — this
     * has to read as the click of the trade being placed, not as the start of
     * the tone.
     *
     * It does not touch `silentUntil`. The cooldown after a liquidation is
     * longer than the silence, so the case cannot arise, and clearing it here
     * would be a way for the dead air to be cut short later.
     */
    open(dir: 1 | -1) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t = c.currentTime;
      if (t < silentUntil) return;
      const DUR = 0.12;
      const from = dir === 1 ? 700 : 1050;
      const to = dir === 1 ? 1050 : 700;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(from, t);
      o.frequency.exponentialRampToValueAtTime(to, t + 0.06);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.2, t + 0.008);
      g.gain.exponentialRampToValueAtTime(0.02, t + DUR - 0.02);
      // Linear to zero for the last 20 ms: an exponential cannot reach it and
      // stopping at 0.02 clicks.
      g.gain.linearRampToValueAtTime(0, t + DUR);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + DUR + 0.02);
    },

    /**
     * The run-in to the bell: one tick a second, climbing.
     *
     * The bell closes whatever is open at whatever it is worth, so the end of
     * a round is a deadline and not a formality — and it is the one thing on
     * screen the player is least likely to be looking at, the clock being a
     * small figure in the panel while the eye is on the chart.
     *
     * **Pitch climbs; the rate does not.** Rate is already taken: the danger
     * pulse runs 0.5 to 4 Hz and means distance to the barrier, so a second
     * thing that sped up would be read as that one. A sine against the pulse's
     * square and the tone's triangle separates them again by timbre, which is
     * the same trick that finally made the klaxon audible.
     *
     * The level climbs with it, so the run-in builds instead of nagging: the
     * first ticks are meant to sit under whatever else is playing and only the
     * last few are meant to interrupt.
     *
     * It takes how far through the countdown it is, not which second — the
     * number of ticks is the caller's business, and this does not want
     * re-tuning when that changes.
     *
     * Silence after a liquidation wins. A tick or two can be swallowed by it,
     * which is correct: the dead air is what reads as "you are out", and a
     * clock chirping through it would undo the only quiet in the game.
     */
    /**
     * A detent on the stake slider — 19 Oct 2026, asked for. One tick per stop
     * crossed, like a dial clicking into place, climbing an octave from $1 to
     * the top of the range so the size of the stake is heard as well as seen.
     *
     * A ratchet rather than a note: a triangle that drops a fifth in 12 ms and
     * is gone by 28, so a fast drag across twenty stops is a run of clicks and
     * not a smear. Triangle keeps it apart from the countdown's sine and the
     * danger pulse's square. It ignores the silence after a liquidation: this
     * answers the player's own finger, and a slider that went mute would read
     * as broken. Quieter than any event sound (peak 0.05 against 0.06-0.43).
     */
    /**
     * A trade put on the chart — UP/DOWN, 4 Nov 2026, asked for as "just a put": the moment its tag and lines appear.
     * A short wooden tap, a chip set down on a table: a sine falling 880 → 560 Hz in 45 ms with a brief higher
     * partial for the knock, the same either way. Not held off by a liquidation's silence: trades overlap here.
     */
    /**
     * Another player's trade in ARENA — 9 Nov 2026, asked for: the same events as your own, small and far off, so the
     * room is heard without being mistaken for you. An open is a short blip that rises for a LONG and falls for a
     * SHORT, a liquidation the klaxon's tritone cut to a quarter of a second at a quarter of the level, a cut loss a
     * small thud, a win one coin's clink. All held off by your own liquidation's silence, which is yours.
     */
    rival(kind: 'open' | 'liq' | 'won' | 'lost', dir: 1 | -1 = 1) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t = c.currentTime;
      if (t < silentUntil) return;
      /*
       * What a rival's win and a rival's liquidation share (13 Nov 2026, asked for): they are our own sounds — the
       * cash register and the klaxon — heard from far off. A low-pass takes the edge off, the level is a fifth of
       * ours or less, and a faint echo follows, as across a hall. The chain is let go once the echo has died.
       */
      const far = (level: number, cutoff: number) => {
        const input = c.createGain();
        input.gain.value = level;
        const lp = c.createBiquadFilter();
        lp.type = 'lowpass'; lp.frequency.value = cutoff; lp.Q.value = 0.4;
        input.connect(lp).connect(master!);
        const echo = c.createDelay(0.5);
        echo.delayTime.value = 0.17;
        const eg = c.createGain();
        eg.gain.value = 0.32;
        lp.connect(echo).connect(eg).connect(master!);
        setTimeout(() => { try { input.disconnect(); lp.disconnect(); echo.disconnect(); eg.disconnect(); } catch { /* already gone */ } }, 2_200);
        return input;
      };
      if (kind === 'won') {
        if (cash) {
          const src = c.createBufferSource();
          src.buffer = cash;
          src.connect(far(0.2, 2_400));
          src.start(t, cashOffset);
        } else clink(t, 1900 + Math.random() * 500, 0.45);
        return;
      }
      if (kind === 'liq') {
        const input = far(0.2, 950);
        const DUR = 0.52;
        for (const f of [740, 1046]) {
          const o = c.createOscillator();
          const g = c.createGain();
          o.type = 'square';
          o.frequency.setValueAtTime(f, t);
          o.frequency.exponentialRampToValueAtTime(f * 0.6, t + DUR);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(0.24, t + 0.006);
          g.gain.setValueAtTime(0.24, t + 0.06);
          g.gain.exponentialRampToValueAtTime(0.09, t + 0.34);
          g.gain.exponentialRampToValueAtTime(0.012, t + DUR - 0.03);
          g.gain.linearRampToValueAtTime(0, t + DUR);
          o.connect(g).connect(input);
          o.start(t);
          o.stop(t + DUR + 0.02);
        }
        return;
      }
      const shape = (type: OscillatorType, f0: number, f1: number, peak: number, dur: number) => {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f0, t);
        o.frequency.exponentialRampToValueAtTime(f1, t + dur * 0.8);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(peak, t + 0.006);
        g.gain.exponentialRampToValueAtTime(peak * 0.1, t + dur - 0.015);
        g.gain.linearRampToValueAtTime(0, t + dur);
        o.connect(g).connect(master!);
        o.start(t);
        o.stop(t + dur + 0.02);
      };
      if (kind === 'open') shape('triangle', dir === 1 ? 560 : 840, dir === 1 ? 840 : 560, 0.05, 0.08);
      else if (kind === 'lost') shape('sawtooth', 180, 50, 0.06, 0.08);
    },

    put() {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t = c.currentTime;
      const body = c.createOscillator();
      const bg = c.createGain();
      body.type = 'sine';
      body.frequency.setValueAtTime(880, t);
      body.frequency.exponentialRampToValueAtTime(560, t + 0.045);
      bg.gain.setValueAtTime(0.0001, t);
      bg.gain.exponentialRampToValueAtTime(0.2, t + 0.003);
      bg.gain.exponentialRampToValueAtTime(0.0006, t + 0.08);
      body.connect(bg).connect(master);
      body.start(t);
      body.stop(t + 0.1);
      const knock = c.createOscillator();
      const kg = c.createGain();
      knock.type = 'triangle';
      knock.frequency.setValueAtTime(2150, t);
      kg.gain.setValueAtTime(0.0001, t);
      kg.gain.exponentialRampToValueAtTime(0.05, t + 0.002);
      kg.gain.exponentialRampToValueAtTime(0.0004, t + 0.018);
      knock.connect(kg).connect(master);
      knock.start(t);
      knock.stop(t + 0.03);
    },

    /**
     * ARENA: you are through to the next stage — 12 Nov 2026. Two notes a fifth apart, the second over the first,
     * each a sine with a triangle an octave up, ringing out over a third of a second: brighter than the tap of a
     * fill, far short of the win chime, since it will be heard after every playoff round a player survives.
     */
    through() {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t0 = c.currentTime;
      [660, 990].forEach((hz, i) => {
        const t = t0 + i * 0.11;
        for (const [type, mult, peak] of [['sine', 1, 0.13], ['triangle', 2, 0.04]] as const) {
          const o = c.createOscillator();
          const g = c.createGain();
          o.type = type;
          o.frequency.setValueAtTime(hz * mult, t);
          g.gain.setValueAtTime(0.0001, t);
          g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
          g.gain.exponentialRampToValueAtTime(0.0005, t + 0.36);
          o.connect(g).connect(master!);
          o.start(t);
          o.stop(t + 0.4);
        }
      });
    },

    /**
     * The sad trombone, for being out of the match for good (14 Nov 2026, asked for): three falling notes, each a
     * little flat of the last, and a fourth that sags a whole tone with a wobble on it — about two and a half seconds
     * of sawtooth through a low-pass, the brass of a cartoon. Not held off by the klaxon's silence: it is played after it.
     */
    loser() {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t = c.currentTime + 0.02;
      const notes: [number, number, number][] = [[233.08, 0, 0.42], [220, 0.46, 0.42], [207.65, 0.92, 0.42]];
      const voice = (hz: number, at: number, dur: number, sag = 0, wobble = 0) => {
        const o = c.createOscillator(), o2 = c.createOscillator(), g = c.createGain(), lp = c.createBiquadFilter();
        o.type = 'sawtooth'; o2.type = 'square';
        o.frequency.setValueAtTime(hz, at); o2.frequency.setValueAtTime(hz * 1.004, at);
        if (sag) { o.frequency.exponentialRampToValueAtTime(hz * (1 - sag), at + dur); o2.frequency.exponentialRampToValueAtTime(hz * 1.004 * (1 - sag), at + dur); }
        if (wobble) {
          const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = 6; lg.gain.value = hz * wobble;
          l.connect(lg); lg.connect(o.frequency); lg.connect(o2.frequency); l.start(at + 0.25); l.stop(at + dur + 0.1);
        }
        lp.type = 'lowpass'; lp.frequency.setValueAtTime(1100, at); lp.frequency.exponentialRampToValueAtTime(420, at + dur); lp.Q.value = 2;
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.13, at + 0.05);
        g.gain.setValueAtTime(0.13, at + dur * 0.7);
        g.gain.exponentialRampToValueAtTime(0.0004, at + dur);
        o.connect(lp); o2.connect(lp); lp.connect(g).connect(master!);
        o.start(at); o2.start(at); o.stop(at + dur + 0.05); o2.stop(at + dur + 0.05);
      };
      for (const [hz, off, dur] of notes) voice(hz, t + off, dur);
      voice(196, t + 1.4, 1.15, 0.11, 0.012);
    },

    /**
     * Ten in a row in CANDLES — 4 Nov 2026, asked for as a long win chime under the fireworks. A run up a C major
     * arpeggio over two octaves (70 ms a note), then the chord held and ringing out over 2.6 s with a slow shimmer on
     * it, and a scatter of high glints over the first two seconds — about three and a half seconds in all. Not held off
     * by a liquidation's silence; nothing in a game that has just reached ten is liquidated.
     */
    jackpot() {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t = c.currentTime + 0.02;
      const run = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093, 2637.02, 3135.96];
      run.forEach((hz, i) => {
        const at = t + i * 0.07;
        const o = c.createOscillator(); const g = c.createGain();
        o.type = 'triangle'; o.frequency.setValueAtTime(hz, at);
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.09, at + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0008, at + 0.32);
        o.connect(g).connect(master!); o.start(at); o.stop(at + 0.36);
      });
      const hold = t + run.length * 0.07;
      const chord = [1046.5, 1318.51, 1567.98, 2093];
      chord.forEach((hz, i) => {
        for (const det of [-2.5, 2.5]) {
          const o = c.createOscillator(); const g = c.createGain();
          o.type = 'sine'; o.frequency.setValueAtTime(hz + det * (i + 1) * 0.5, hold);
          g.gain.setValueAtTime(0.0001, hold);
          g.gain.exponentialRampToValueAtTime(0.045, hold + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0006, hold + 2.6);
          o.connect(g).connect(master!); o.start(hold); o.stop(hold + 2.7);
        }
      });
      for (let i = 0; i < 24; i++) {
        const at = t + 0.15 + i * 0.085 + ((i * 37) % 11) * 0.004;
        const hz = 3000 + ((i * 523) % 2200);
        const o = c.createOscillator(); const g = c.createGain();
        o.type = 'sine'; o.frequency.setValueAtTime(hz, at);
        g.gain.setValueAtTime(0.0001, at);
        g.gain.exponentialRampToValueAtTime(0.025 * (1 - i / 30), at + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0003, at + 0.12);
        o.connect(g).connect(master!); o.start(at); o.stop(at + 0.14);
      }
    },

    stakeTick(f: number) {
      if (!enabled) return;
      unlocked = true; // a drag on the slider is a gesture
      const c = ensure();
      if (c.state === 'suspended') void c.resume();
      if (!master) return;
      const t = c.currentTime;
      if (t - lastStakeTick < 0.018) return;
      lastStakeTick = t;
      const u = Math.min(1, Math.max(0, f));
      const hz = STAKE_TICK_LO_HZ * 2 ** u;
      const DUR = 0.028;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(hz * 1.5, t);
      o.frequency.exponentialRampToValueAtTime(hz, t + 0.012);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.002);
      g.gain.exponentialRampToValueAtTime(0.004, t + DUR - 0.006);
      g.gain.linearRampToValueAtTime(0, t + DUR);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + DUR + 0.02);
    },

    countdown(urgency: number, strong = false) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      // A context the browser put to sleep (iOS does, between sounds) plays nothing until it is woken.
      if (c.state !== 'running') void c.resume();
      if (!master) return;
      const t = c.currentTime;
      if (t < silentUntil) return;
      const u = Math.min(1, Math.max(0, urgency));
      // Geometric in pitch, because pitch is heard geometrically: the steps
      // sound evenly spaced where a linear ramp would crowd the top.
      const hz = COUNTDOWN_LO_HZ * (COUNTDOWN_HI_HZ / COUNTDOWN_LO_HZ) ** u;
      // The count into an ARENA round is the only thing announcing it (16 Nov 2026: no digits on screen any more), so
      // it is louder and a little longer than the round's own last ten seconds.
      const peak = strong ? 0.13 + 0.07 * u : 0.07 + 0.05 * u;
      const DUR = strong ? 0.09 : 0.05;
      const o = c.createOscillator();
      const g = c.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(hz, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + 0.004);
      g.gain.exponentialRampToValueAtTime(peak * 0.08, t + DUR - 0.012);
      g.gain.linearRampToValueAtTime(0, t + DUR);
      o.connect(g).connect(master);
      o.start(t);
      o.stop(t + DUR + 0.02);
    },

    /**
     * The bell that opens a round: a light gong, as at ringside.
     *
     * It used to be a single 440 Hz sine blip, which announced nothing — the
     * intermission overlay clearing was the only sign a round had begun, and
     * the eye is on the chart by then. A round starting is the moment the
     * clock and the money start again, so it gets a sound that means *begin*
     * rather than a notification tone.
     *
     * **What makes it read as struck metal is that the partials are not a
     * harmonic series.** A harmonic stack is a musical note; a bell's partials
     * sit at ratios like 1.19 and 2.71, which the ear cannot fold into one
     * pitch, and that unresolvable quality is the whole character. They are
     * the classical bell ratios — prime, tierce, quint, nominal — with two
     * higher ones for the strike.
     *
     * **Higher partials die first**, which is what turns a bright strike into
     * a mellow ring rather than a chord that fades evenly. And the prime is
     * two oscillators three hertz apart: real bells are not perfectly
     * symmetrical, so their prime splits into a pair that beats, and that slow
     * shimmer is what stops this sounding synthetic.
     *
     * The fundamental is 660 Hz, above the ~450 Hz where laptop and phone
     * drivers give up — the same constraint that moved the in-position tone,
     * and the reason a lower, heavier gong is not on offer. `LIGHT` scales the
     * whole stack: the partials all attack together, so the peak is their sum,
     * and it is set against the measured table — an entry is 0.175 and cutting
     * a loss 0.218, and a round beginning belongs just under those.
     *
     * **The envelope is one plain exponential, and that is the opposite of
     * what the klaxon needed.** There the ramp was stepped through a shelf,
     * because a single ramp to 0.0001 spends almost all of its range
     * immediately and the long falling tail simply was not there. A bell is
     * not that shape: its decay really is exponential, which is to say even in
     * decibels, so the fix for the klaxon is a fault here. Ramping to a
     * thousandth rather than to nothing is what sets the scale: 60 dB over the
     * ring.
     *
     * Measured at quarter-second intervals, in dB below the strike:
     *
     * |  0.25 |  0.50 |  0.75 |  1.00 |  1.25 |
     * |------:|------:|------:|------:|------:|
     * | -11.9 | -30.1 | -35.3 | -42.0 | -54.5 |
     *
     * Front-loaded, which is a bell and not a fault: the bright partials have
     * short rings and are gone by half a second, leaving the prime pair to
     * decay evenly on its own. The stepped envelope measured a knee the other
     * way about — 24 dB gone in the first half second and then 3.5 dB over the
     * next quarter, a hold rather than a ring.
     *
     * It clears `silentUntil`. The dead air after a liquidation is meant to
     * end when the next round does, and a round beginning is exactly that; in
     * a tournament the 15 s break makes the case unreachable anyway.
     */
    /**
     * One coin landing in the corner.
     *
     * Takes how far through the run it is and which coin it is: the first for
     * the pitch, which climbs a fifth across a collection, the second for the
     * detune that stops a run sounding like a machine. Not which *number* of
     * coin out of how many — that is a session's profit and can be anything,
     * and the sound should not need re-tuning when it changes.
     *
     * **A strike and a ring, both very short.** The strike is a burst of
     * band-passed noise, which is the whole difference between metal and a
     * beep; the ring is three inharmonic partials that are gone in a tenth of
     * a second. Together they are a coin hitting a tray. A casino payout is
     * dozens of these overlapping, which is exactly what the run does at its
     * end, where coins arrive faster than each one decays.
     *
     * Quiet per coin — the run as a whole is what is loud.
     *
     * It ignores `silentUntil` on purpose. Collecting happens on the summary
     * screen, long after any liquidation, and the dead air after one belongs
     * to a round rather than to the end of a session.
     */
    coin(progress: number, index = 0, atPerf?: number) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      clink(heardAt(c, atPerf), coinHz(progress, index), 1);
    },

    /**
     * The last coins tumbling out.
     *
     * A run that simply stops has no ending. This is the handful at the
     * bottom: six strikes over a fifth of a second, closing on the top of the
     * run's range, so the climb arrives somewhere instead of being cut off.
     *
     * The same clink as every other coin rather than a chord of its own — a
     * payout ends in more coins, not in a fanfare.
     */
    coinsDone(atPerf?: number) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      const t = heardAt(c, atPerf);
      const N = 6;
      for (let i = 0; i < N; i++) {
        // Tightening intervals, so the flurry falls in rather than trailing
        // off: 45 ms down to about 20.
        const at = t + 0.045 * i - 0.0022 * i * i;
        clink(at, coinHz(1, i), 1.15);
      }
    },

    /**
     * One LIQ coin landing — 13 Oct 2026, asked for as "like a liquidation".
     *
     * A liquidation's blast in miniature: the same tritone pair of squares,
     * the same exponential fall in pitch, cut to 140 ms and set quiet, since
     * up to sixteen of them overlap at the end of a burst. The pitch climbs a
     * fifth across the burst, as the coins' does, and a small detune keeps a
     * run from sounding like one note repeated. Ignores `silentUntil` like
     * `coin`: by the time the first lands the dead air after the blast has
     * just run out.
     */
    liqCoin(progress: number, index = 0, atPerf?: number) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      liqBlast(heardAt(c, atPerf), 620 * Math.pow(2, (progress * 7) / 12) * LIQ_DETUNE[index % LIQ_DETUNE.length]!, 0.14, 0.045);
    },

    /** The burst ends on one fuller blast — the liquidation's own shape, smaller. */
    liqCoinsDone(atPerf?: number) {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (!master) return;
      liqBlast(heardAt(c, atPerf) + 0.05, 740, 0.34, 0.11);
    },

    roundStart() {
      if (!enabled || !(unlocked || shared?.state === 'running')) return;
      const c = ensure();
      if (c.state !== 'running') void c.resume();
      if (!master) return;
      const t = c.currentTime;

      for (const [ratio, gain, ring] of GONG) {
        const o = c.createOscillator();
        const g = c.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(GONG_HZ * ratio, t);
        for (const step of gongEnvelope(LIGHT * gain, ring)) {
          if (step.kind === 'set') g.gain.setValueAtTime(step.v, t + step.t);
          else if (step.kind === 'lin') g.gain.linearRampToValueAtTime(step.v, t + step.t);
          else g.gain.exponentialRampToValueAtTime(step.v, t + step.t);
        }
        o.connect(g).connect(master);
        o.start(t);
        o.stop(t + gongStop(ring));
      }

      silentUntil = 0;
      nextPulseAt = 0;
    },
  };
}

export const PULSE_RANGE = { minHz: 0.5, maxHz: 4, gapMs: CONFIG.FEED_GAP_VOID_MS };
