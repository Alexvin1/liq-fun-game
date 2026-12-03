/**
 * Margin Call — where a bot can walk. A one-metre grid over the hall, a cell
 * open when a body standing on its centre touches nothing it cannot step over,
 * and A* across it. Pure and allocation-light, because the simulation calls it
 * and the simulation is replayed.
 */
import { BOXES, MC, boxGap, turnBoxes, type Box } from './data.ts';

export const CELL = 1;
export const GW = Math.round((2 * MC.HALL_X) / CELL);
export const GH = Math.round((2 * MC.HALL_Z) / CELL);

/** Blocks a body: taller than a step and lower than a head. */
export const blocksBody = (b: Box) => b.y + b.h > MC.STEP && b.y < MC.HEIGHT;

export type Nav = { open: Uint8Array };

export function cellOf(x: number, z: number): number {
  const cx = Math.min(GW - 1, Math.max(0, Math.floor((x + MC.HALL_X) / CELL)));
  const cz = Math.min(GH - 1, Math.max(0, Math.floor((z + MC.HALL_Z) / CELL)));
  return cz * GW + cx;
}

export function cellX(i: number) { return (i % GW) * CELL - MC.HALL_X + CELL / 2; }
export function cellZ(i: number) { return Math.floor(i / GW) * CELL - MC.HALL_Z + CELL / 2; }

export function createNav(): Nav {
  const open = new Uint8Array(GW * GH);
  const r = MC.RADIUS + 0.12;
  // A tier is floor to walk on, a step up from what is beside it (the amphitheatre is built so every edge
  // that can be crossed is one step; the others have a rail), so it does not close a cell; nor does
  // anything raised on one that is no taller than a step — the seats on the tiers, which a body steps over.
  turnBoxes(BOXES);
  const solid = BOXES.filter((b) => blocksBody(b) && b.kind !== 'tier' && !(b.y > 0 && b.h <= MC.STEP));
  for (let i = 0; i < open.length; i++) {
    const x = cellX(i), z = cellZ(i);
    let ok = 1;
    for (const b of solid) if (boxGap(b, x, z) < r) { ok = 0; break; }
    open[i] = ok;
  }
  return { open };
}

/** Whether a body can walk straight from one point to the other. */
export function clearLine(nav: Nav, x0: number, z0: number, x1: number, z1: number): boolean {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const n = Math.max(1, Math.ceil(len / 0.4));
  for (let k = 0; k <= n; k++) {
    const f = k / n;
    if (!nav.open[cellOf(x0 + (x1 - x0) * f, z0 + (z1 - z0) * f)]) return false;
  }
  return true;
}

/** The open cell nearest to a point, searching outward in rings. */
export function nearestOpen(nav: Nav, x: number, z: number): number {
  const c = cellOf(x, z);
  if (nav.open[c]) return c;
  const cx = c % GW, cz = Math.floor(c / GW);
  for (let r = 1; r < 12; r++) {
    let best = -1, bd = Infinity;
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= GW || nz >= GH) continue;
      const i = nz * GW + nx;
      if (!nav.open[i]) continue;
      const d = (cellX(i) - x) ** 2 + (cellZ(i) - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    if (best >= 0) return best;
  }
  return c;
}

const N = GW * GH;
const g = new Float32Array(N);
const f = new Float32Array(N);
const from = new Int32Array(N);
const stamp = new Uint32Array(N);
const closed = new Uint32Array(N);
const heap = new Int32Array(N * 8);
let gen = 0;
const DIRS: [number, number, number][] = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
];

/** Cells from start to goal, start excluded; empty when already there, null when cut off. */
export function findPath(nav: Nav, sx: number, sz: number, gx: number, gz: number): number[] | null {
  const s = nearestOpen(nav, sx, sz), t = nearestOpen(nav, gx, gz);
  if (s === t) return [];
  gen++;
  const tx = t % GW, tz = Math.floor(t / GW);
  const h = (i: number) => {
    const dx = Math.abs((i % GW) - tx), dz = Math.abs(Math.floor(i / GW) - tz);
    return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
  };
  let size = 0;
  const push = (i: number) => {
    let k = size++;
    heap[k] = i;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (f[heap[p]] <= f[heap[k]]) break;
      const tmp = heap[p]; heap[p] = heap[k]; heap[k] = tmp; k = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    heap[0] = heap[--size];
    let k = 0;
    for (;;) {
      const l = 2 * k + 1, r = l + 1;
      let m = k;
      if (l < size && f[heap[l]] < f[heap[m]]) m = l;
      if (r < size && f[heap[r]] < f[heap[m]]) m = r;
      if (m === k) break;
      const tmp = heap[m]; heap[m] = heap[k]; heap[k] = tmp; k = m;
    }
    return top;
  };
  stamp[s] = gen; g[s] = 0; f[s] = h(s); from[s] = -1;
  push(s);
  while (size > 0 && size < heap.length - 8) {
    const c = pop();
    if (closed[c] === gen) continue;
    closed[c] = gen;
    if (c === t) {
      const out: number[] = [];
      for (let i = t; i !== s; i = from[i]) out.push(i);
      return out.reverse();
    }
    const cx = c % GW, cz = Math.floor(c / GW);
    for (const [dx, dz, cost] of DIRS) {
      const nx = cx + dx, nz = cz + dz;
      if (nx < 0 || nz < 0 || nx >= GW || nz >= GH) continue;
      const n = nz * GW + nx;
      if (!nav.open[n] || closed[n] === gen) continue;
      // No cutting a corner past a blocked cell.
      if (dx && dz && (!nav.open[cz * GW + nx] || !nav.open[nz * GW + cx])) continue;
      const ng = g[c] + cost;
      if (stamp[n] === gen && ng >= g[n]) continue;
      stamp[n] = gen; g[n] = ng; f[n] = ng + h(n); from[n] = c;
      push(n);
    }
  }
  return null;
}
