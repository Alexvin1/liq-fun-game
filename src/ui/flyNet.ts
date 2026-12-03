/**
 * The fly's brain as data the page can draw — 22 Oct 2026.
 *
 * Two formats, both written in Python and read only here:
 *
 * - the atlas (`media/fly/atlas.bin`, `scripts/fly/make-atlas.py`): where each
 *   of the model's 138,639 neurons sits, in the model's own order;
 * - a window's firing (`net` on a think, `scripts/fly/brain.py`): which
 *   neurons fired, how often, and the strongest connections among them.
 *
 * Pure, so a test can read what the Python wrote.
 */

export const NO_POSITION = 15;
export const ROLE_SUGAR = 1;
export const ROLE_BITTER = 2;
export const ROLE_MN9 = 3;
/** Super classes, in the atlas's order (`KINDS` in make-atlas.py). */
export const KIND_OPTIC = 1;
export const TRANSMITTERS = ['', 'acetylcholine', 'glutamate', 'gaba', 'dopamine', 'serotonin', 'octopamine'] as const;

export type Atlas = {
  n: number;
  /** x then y for each neuron, 0..65535 across the box: frontal view. */
  xy: Uint16Array;
  /** Depth, 0 front to 255 back. */
  z: Uint8Array;
  /** Low 4 bits super class (NO_POSITION = not drawn), high 4 bits a role. */
  kind: Uint8Array;
  /** FlyWire's predicted transmitter, an index into TRANSMITTERS; 0 unknown. */
  nt: Uint8Array;
  /** Width over height of the box, in the dataset's own units. */
  aspect: number;
};

export function parseAtlas(buf: ArrayBuffer): Atlas | null {
  if (buf.byteLength < 32) return null;
  const head = new DataView(buf);
  if (String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3)) !== 'FLYA') return null;
  const n = head.getUint32(4, true);
  if (buf.byteLength !== 32 + n * 7) return null;
  const x0 = head.getFloat32(8, true), x1 = head.getFloat32(12, true);
  const y0 = head.getFloat32(16, true), y1 = head.getFloat32(20, true);
  return {
    n,
    xy: new Uint16Array(buf, 32, n * 2),
    z: new Uint8Array(buf, 32 + n * 4, n),
    kind: new Uint8Array(buf, 32 + n * 5, n),
    nt: new Uint8Array(buf, 32 + n * 6, n),
    aspect: (x1 - x0) / (y1 - y0),
  };
}

export type Net = {
  /** Neurons that fired, by index, ascending. */
  idx: Uint32Array;
  /** Spikes each fired in the window. */
  count: Uint8Array;
  /** Edges as positions in `idx`: from, to, and whether it inhibits. */
  from: Uint16Array;
  to: Uint16Array;
  inhibit: Uint8Array;
};

function bytesOf(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** A window's firing, or null for anything that is not one. */
export function decodeNet(b64: string): Net | null {
  let b: Uint8Array;
  try { b = bytesOf(b64); } catch { return null; }
  let p = 0;
  const u16 = () => {
    if (p + 2 > b.length) throw new Error('short');
    const v = b[p] | (b[p + 1] << 8);
    p += 2;
    return v;
  };
  try {
    const n = u16();
    const idx = new Uint32Array(n);
    let prev = 0;
    for (let i = 0; i < n; i++) {
      let v = 0, shift = 0, byte = 0;
      do {
        if (p >= b.length || shift > 28) throw new Error('varint');
        byte = b[p++];
        v += (byte & 0x7f) * 2 ** shift;
        shift += 7;
      } while (byte & 0x80);
      prev += v;
      idx[i] = prev;
    }
    if (p + n > b.length) throw new Error('short');
    const count = b.slice(p, p + n);
    p += n;
    const m = u16();
    const from = new Uint16Array(m), to = new Uint16Array(m), inhibit = new Uint8Array(m);
    for (let i = 0; i < m; i++) {
      const a = u16(), c = u16();
      from[i] = a & 0x7fff;
      inhibit[i] = a >> 15;
      to[i] = c;
      if (from[i] >= n || to[i] >= n) throw new Error('edge');
    }
    return { idx, count, from, to, inhibit };
  } catch {
    return null;
  }
}
