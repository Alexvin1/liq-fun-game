/**
 * A face for every player in ARENA — 10 Nov 2026, asked for: bots with avatars as people have. Nobody uploads a
 * picture here, so everybody's is drawn from their public id: a small pixel face — a skin, a haircut or a cap,
 * eyes or shades, a mouth — on a coloured ground. The same id gives the same face on every screen, and a bot's is
 * drawn exactly as a person's is.
 *
 * Ours, built from a few rows of squares; no artwork is loaded and nobody's collection is copied.
 */
import { mulberry32 } from '../engine/match.ts';

const N = 10;
const CELL = 4;
const SKINS = ['#f3cfae', '#e3ad7f', '#c98a57', '#96623b', '#623f27', '#f3cfae', '#e3ad7f', '#9fe3a6', '#a9b8a0'] as const;
const HAIR = ['#17110f', '#3a2417', '#6e4725', '#d0a52c', '#b23c2c', '#e9e4dc', '#7df0ce', '#ff6f86', '#6c5ce7'] as const;
const DARK = '#141012';

function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** A colour moved toward black (`k` below 1) or white (above). */
function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(k <= 1 ? v * k : v + (255 - v) * (k - 1))));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

/** The face as a ground colour and a grid of squares, row by row; null is the ground showing through. */
export function avatarCells(id: string): { bg: string; cells: (string | null)[] } {
  const rnd = mulberry32(seedOf(id));
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)]!;
  const cells: (string | null)[] = new Array(N * N).fill(null);
  const put = (x: number, y: number, c: string) => { if (x >= 0 && x < N && y >= 0 && y < N) cells[y * N + x] = c; };
  const row = (y: number, x0: number, x1: number, c: string) => { for (let x = x0; x <= x1; x++) put(x, y, c); };

  const bg = `hsl(${Math.floor(rnd() * 360)} 45% 30%)`;
  const skin = pick(SKINS);
  const hair = pick(HAIR);
  const style = Math.floor(rnd() * 7);
  const eyes = Math.floor(rnd() * 6);
  const mouth = Math.floor(rnd() * 4);
  const chain = rnd() < 0.15;

  // The head, a rounded block, and a neck under it.
  row(2, 3, 6, skin);
  for (let y = 3; y <= 8; y++) row(y, 2, 7, skin);
  row(9, 4, 5, shade(skin, 0.86));
  // A shadow down one side and a nose, so it reads as a face and not a tile.
  for (let y = 3; y <= 8; y++) put(7, y, shade(skin, 0.9));
  put(5, 6, shade(skin, 0.8));

  if (style === 1) { row(2, 2, 7, hair); put(2, 3, hair); put(7, 3, hair); }
  else if (style === 2) { row(1, 2, 7, hair); row(2, 2, 7, hair); }
  else if (style === 3) { for (let y = 0; y <= 2; y++) row(y, 4, 5, hair); }
  else if (style === 4) { row(1, 2, 7, hair); row(2, 2, 7, hair); for (let y = 2; y <= 7; y++) { put(1, y, hair); put(8, y, hair); } }
  else if (style === 5) { row(1, 2, 7, hair); row(2, 2, 7, hair); row(3, 2, 8, shade(hair, 0.7)); }
  else if (style === 6) { row(0, 3, 6, hair); row(1, 2, 7, hair); row(2, 2, 7, hair); row(3, 2, 7, shade(hair, 0.7)); }

  const eyeY = style === 5 || style === 6 ? 5 : 4;
  if (eyes === 3) { row(eyeY, 2, 7, '#0b0b0d'); put(3, eyeY, '#3b3b46'); put(6, eyeY, '#3b3b46'); }
  else if (eyes === 4) { put(3, eyeY, '#ff3b3b'); put(6, eyeY, '#ff3b3b'); }
  else { put(3, eyeY, DARK); put(6, eyeY, DARK); }

  const lip = shade(skin, 0.45);
  if (mouth === 1) row(8, 3, 6, lip);
  else if (mouth === 2) row(8, 5, 6, lip);
  else if (mouth === 3) { row(8, 4, 5, '#2a1010'); }
  else row(8, 4, 5, lip);

  if (chain) { put(3, 9, '#e6b800'); put(6, 9, '#e6b800'); }
  return { bg, cells };
}

const canvases = new Map<string, HTMLCanvasElement>();
const urls = new Map<string, string>();

/** The face painted once, 40 px square, for a canvas to draw scaled with smoothing off. */
export function avatarCanvas(id: string): HTMLCanvasElement {
  let c = canvases.get(id);
  if (c) return c;
  if (canvases.size > 600) canvases.clear();
  c = document.createElement('canvas');
  c.width = c.height = N * CELL;
  const ctx = c.getContext('2d')!;
  const { bg, cells } = avatarCells(id);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, c.width, c.height);
  cells.forEach((col, i) => {
    if (!col) return;
    ctx.fillStyle = col;
    ctx.fillRect((i % N) * CELL, Math.floor(i / N) * CELL, CELL, CELL);
  });
  canvases.set(id, c);
  return c;
}

/** The same face as an image address, for the page. */
export function avatarUrl(id: string): string {
  let u = urls.get(id);
  if (u) return u;
  if (urls.size > 600) urls.clear();
  u = avatarCanvas(id).toDataURL('image/png');
  urls.set(id, u);
  return u;
}
