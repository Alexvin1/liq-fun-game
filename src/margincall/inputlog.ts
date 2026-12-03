/**
 * A match's inputs, written small enough to send — 2 Nov 2026, for LIQ ARENA's
 * COIN RUN. The relay mints LIQ from a replay of the match (seed + inputs), so
 * the browser streams every step it played and the relay replays exactly those.
 *
 * Exact means exact: a replay is only the same match if every step carries the
 * same numbers. So the browser quantizes each input *before* it steps the match
 * (`quantize`) and the codec stores those quantized values without loss — yaw
 * and pitch in 1/8192 rad, movement in 1/64. Per step: a flag byte, two bytes of
 * movement, the look as zigzag-varint deltas, and two more bytes on the rare
 * step that picks a gun or a slot — about 5 bytes, ~180 KB for ten minutes.
 */
import { NO_INPUT, type Input } from './sim.ts';
import type { Slot, WeaponId } from './data.ts';

const LOOK = 8192;
const MOVE = 64;
/** Fixed orders, so a code always names the same gun and slot. */
const PICKS: WeaponId[] = ['hodl', 'scalper', 'whale', 'dump'];
const SLOT_CODES: Slot[] = ['primary', 'saber'];

// `|| 0` turns −0 into 0: the codec cannot carry the sign of a zero, so the browser must not step with one.
const clampMove = (v: number) => (Math.max(-MOVE, Math.min(MOVE, Math.round(v * MOVE))) / MOVE) || 0;
const look = (v: number) => (Math.round(v * LOOK) / LOOK) || 0;

/** The input as it will be recorded — the browser steps with this, never the raw one. */
export function quantize(inp: Input): Input {
  return {
    ...inp,
    fwd: clampMove(inp.fwd), side: clampMove(inp.side),
    yaw: look(inp.yaw), pitch: look(inp.pitch),
    pick: inp.pick && PICKS.includes(inp.pick) ? inp.pick : null,
    slot: inp.slot && SLOT_CODES.includes(inp.slot) ? inp.slot : null,
  };
}

/** Where a stream of chunks left off: the last look, so the next chunk's deltas continue from it. */
export type LogState = { yaw: number; pitch: number };
export const LOG_START: LogState = { yaw: 0, pitch: 0 };

const zig = (n: number) => (n << 1) ^ (n >> 31);
const unzig = (n: number) => (n >>> 1) ^ -(n & 1);

/** Encode quantized inputs, continuing from `state` (which it advances). */
export function encodeInputs(inputs: Input[], state: LogState = { ...LOG_START }): Uint8Array {
  const out: number[] = [];
  const varint = (v: number) => {
    let u = zig(v) >>> 0;
    while (u >= 0x80) { out.push((u & 0x7f) | 0x80); u >>>= 7; }
    out.push(u);
  };
  for (const inp of inputs) {
    const extra = inp.pick !== null || inp.slot !== null;
    out.push(
      (inp.fire ? 1 : 0) | (inp.ads ? 2 : 0) | (inp.jump ? 4 : 0) | (inp.crouch ? 8 : 0)
      | (inp.sprint ? 16 : 0) | (inp.reload ? 32 : 0) | (inp.melee ? 64 : 0) | (extra ? 128 : 0),
    );
    out.push(Math.round(inp.fwd * MOVE) & 0xff, Math.round(inp.side * MOVE) & 0xff);
    const y = Math.round(inp.yaw * LOOK), p = Math.round(inp.pitch * LOOK);
    varint(y - state.yaw); varint(p - state.pitch);
    state.yaw = y; state.pitch = p;
    if (extra) {
      out.push(inp.pick ? PICKS.indexOf(inp.pick) + 1 : 0, inp.slot ? SLOT_CODES.indexOf(inp.slot) + 1 : 0);
    }
  }
  return Uint8Array.from(out);
}

/** Decode a chunk, continuing from `state`. Throws on anything malformed — a refused log scores nothing. */
export function decodeInputs(bytes: Uint8Array, state: LogState = { ...LOG_START }): Input[] {
  const inputs: Input[] = [];
  let i = 0;
  const byte = () => {
    if (i >= bytes.length) throw new Error('truncated input log');
    return bytes[i++]!;
  };
  const varint = () => {
    let u = 0, shift = 0, b = 0;
    do {
      if (shift > 28) throw new Error('bad varint in input log');
      b = byte(); u |= (b & 0x7f) << shift; shift += 7;
    } while (b & 0x80);
    return unzig(u >>> 0);
  };
  const s8 = (b: number) => (b > 127 ? b - 256 : b);
  while (i < bytes.length) {
    const f = byte();
    const fwd = s8(byte()), side = s8(byte());
    if (Math.abs(fwd) > MOVE || Math.abs(side) > MOVE) throw new Error('bad movement in input log');
    state.yaw += varint(); state.pitch += varint();
    let pick: WeaponId | null = null, slot: Slot | null = null;
    if (f & 128) {
      const pc = byte(), sc = byte();
      if (pc > PICKS.length || sc > SLOT_CODES.length) throw new Error('bad pick in input log');
      pick = pc ? PICKS[pc - 1]! : null;
      slot = sc ? SLOT_CODES[sc - 1]! : null;
    }
    inputs.push({
      ...NO_INPUT,
      fire: !!(f & 1), ads: !!(f & 2), jump: !!(f & 4), crouch: !!(f & 8), sprint: !!(f & 16), reload: !!(f & 32), melee: !!(f & 64),
      fwd: (fwd / MOVE) || 0, side: (side / MOVE) || 0, yaw: (state.yaw / LOOK) || 0, pitch: (state.pitch / LOOK) || 0, pick, slot,
    });
  }
  return inputs;
}

/** Base64 both ways, in the browser and in Node, without Buffer. */
export const toBase64 = (b: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
