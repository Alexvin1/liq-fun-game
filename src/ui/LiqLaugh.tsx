import { useEffect, useRef } from 'react';

/*
 * Liq laughing — 18 Nov 2026, asked for on the YOU LOSE card. The head of the cartoons' Liq (the logo's `l` as a
 * seahorse monster, `data/scratch/promo/styles/pixel32/cafe.html`), drawn the same way pixel by pixel: the lower jaw
 * dropping and shutting on its teeth with every HA, the head
 * bobbing, the eye squeezed into a ^, tears off its corner, HA HA HA floating out of the mouth, the neck fading into
 * the card. Its open mouth is see-through: the card shows between the jaws. Still under reduced motion.
 */
// The laugh's rhythm: a HA every half second, on and on with no pause for breath (18 Nov 2026, asked for "without a
// break" — it had three HAs, a fourth held and a breath in). Silent, on the owner's call: the picture is the laugh.
const HA = 0.5;
const jawAt = (t: number) => Math.abs(Math.sin((Math.PI * t) / HA)) ** 0.7;   // 0 shut, 1 wide
const LAUGH_PHRASE = 3.5;   // how slowly the HA HA HA drift away
const W = 200, H = 92;
const PINK: RGB = [255, 111, 134], SH: RGB = [224, 86, 108], LINE: RGB = [28, 19, 16], DARK: RGB = [18, 6, 8], TOOTH: RGB = [255, 248, 240];
type RGB = [number, number, number];
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// The letter's outline, in Menlo Bold's own units (the same path the cartoons and the icons use).
const L_PATH = (() => {
  const pts: number[][] = [[387, 467], [387, 1331], [90, 1331], [90, 1556], [680, 1556], [680, 467]];
  const q = (a: number[], c: number[], b: number[]) => { for (let i = 1; i <= 8; i++) { const u = i / 8; pts.push([(1 - u) ** 2 * a[0]! + 2 * (1 - u) * u * c[0]! + u * u * b[0]!, (1 - u) ** 2 * a[1]! + 2 * (1 - u) * u * c[1]! + u * u * b[1]!]); } };
  q([680, 467], [680, 335], [721, 280]); q([721, 280], [762, 225], [860, 225]); pts.push([1094, 225], [1094, 0], [778, 0]);
  q([778, 0], [569, 0], [478, 108]); q([478, 108], [387, 216], [387, 467]); return pts;
})();
const inL = (X: number, Y: number) => { let c = false; for (let i = 0, j = L_PATH.length - 1; i < L_PATH.length; j = i++) { const [xi, yi] = L_PATH[i]!, [xj, yj] = L_PATH[j]!;
  if ((yi! > Y) !== (yj! > Y) && X < ((xj! - xi!) * (Y - yi!)) / (yj! - yi!) + xi!) c = !c; } return c; };

const h = 200, sc = h / 1556, w = Math.ceil(1100 * sc), SHOW = 70;   // the head and a little neck
const splitJ = Math.round(((1556 - 1443) / 1556) * h), stemI = Math.round((387 - 90) * sc);
const mask = new Set<number>(), cells: [number, number][] = [];
for (let j = 0; j < SHOW + 2; j++) for (let i = 0; i < w; i++) if (inL(90 + (i + 0.5) / sc, 1556 - ((j + 0.5) / h) * 1556)) { cells.push([i, j]); mask.add(j * 1000 + i); }
const has = (i: number, j: number) => mask.has(j * 1000 + i);
const leftEdge = (j: number) => { for (let i = 0; i < w; i++) if (has(i, j)) return i; return -1; };
const rightEdge = (j: number) => { let r = -1; for (let i = 0; i < w; i++) if (has(i, j)) r = i; return r; };
const GLYPH: Record<string, string[]> = {
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
};

function paint(g: CanvasRenderingContext2D, img: ImageData, t: number) {
  const d = img.data; d.fill(0);
  const px = new Map<number, RGB>(), put = (x: number, y: number, c: RGB) => { if (x >= 0 && y >= 0 && x < W && y < H) px.set(y * W + x, c); };
  const open = jawAt(t), ph = t / HA;
  const x0 = Math.round(W / 2 - w / 2 + 28), bob = -Math.round(open * 3), top = 22 + bob;
  const gap = Math.round(h * 0.11 * (0.35 + 0.65 * open));
  for (const [i, j] of cells) { if (j >= SHOW) continue; const lower = i < stemI && j >= splitJ, edge = !has(i + 1, j) || !has(i + 2, j);
    put(x0 + i, top + j + (lower ? gap : 0), edge ? SH : PINK); }
  for (let j = Math.round(h * 0.24); j < SHOW; j += 4) { const l = leftEdge(j); if (l < 0) continue; for (let i = l + 1; i < l + Math.round((rightEdge(j) - l) * 0.55); i++) put(x0 + i, top + j, SH); }   // belly plates
  [440, 540, 630].forEach((cx, k) => { const ci = Math.round((cx - 90) * sc), tall = Math.max(2, Math.round(h * (k === 1 ? 0.05 : 0.035)));   // the coronet
    for (let q = 1; q <= tall; q++) for (let a = -Math.floor((tall - q) / 2); a <= Math.floor((tall - q) / 2); a++) put(x0 + ci + a, top - q, PINK); });
  // shark's teeth along each jaw, inside the mouth only — the mouth itself left undrawn, so the card shows through
  const y0 = top + splitJ, tw = Math.max(4, Math.round(h * 0.03)), inMouth = (X: number) => X - x0 >= 1 && X - x0 <= stemI - 2;
  // Teeth of a fixed size (18 Nov 2026, asked for: they had grown and shrunk with the jaw): as it shuts they pass each
  // other and lock, each row kept inside the opening, never over the other jaw.
  const inGap = (y: number) => y > y0 && y < y0 + gap;
  for (let i = 1; i < stemI - 1; i += tw) { const len = Math.round(h * (0.042 - 0.012 * i / stemI));
    for (let k = 0; k < len; k++) { const half = Math.max(0, Math.round((tw / 2) * (1 - k / len))); for (let a = -half; a <= half; a++) { const xx = x0 + i + Math.floor(tw / 2) + a;
      if (inMouth(xx) && inGap(y0 + 2 + k)) put(xx, y0 + 2 + k, k > len - 2 || a === half ? mix(TOOTH, DARK, 0.25) : TOOTH);
      if (inMouth(xx + Math.floor(tw / 2)) && inGap(y0 + gap - 3 - k)) put(xx + Math.floor(tw / 2), y0 + gap - 3 - k, k > len - 2 || a === -half ? mix(TOOTH, DARK, 0.25) : TOOTH); } } }
  // the eye squeezed shut in a ^
  const ex = Math.round(x0 + (575 - 90) * sc), ey = Math.round(top + (86 / 1556) * h), er = Math.max(2, Math.round(h * 0.03));
  for (let i = -er - 1; i <= er + 1; i++) { const y = ey + 1 - Math.round((er + 1 - Math.abs(i)) * 0.8); put(ex + i, y, DARK); put(ex + i, y + 1, DARK); }
  // a dark outline round the shape, a lighter edge along its top
  const out = new Map<number, RGB>();
  for (const [k] of px) { const x = k % W, y = (k - x) / W; for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) { const n = (y + dy) * W + x + dx; if (!px.has(n) && x + dx >= 0 && x + dx < W && y + dy >= 0 && y + dy < H) out.set(n, LINE); } }
  for (const [k, c] of out) px.set(k, c);
  for (const [k, c] of px) { const y = Math.floor(k / W); if (y >= top - 12 && c === PINK && !px.has(k - W)) px.set(k, mix(c, [255, 255, 255], 0.14)); }
  // tears off the eye's corner, one with each pair of HAs
  for (const s of [0, 0.5]) { const u = (ph * 0.5 + s) % 1, tx = Math.round(ex + 4 + u * 14), ty = Math.round(ey - Math.sin(u * Math.PI) * 8 + u * 12);
    if (u < 0.85) { for (let j = 0; j < 3; j++) for (let i = 0; i < 2; i++) px.set((ty + j) * W + tx + i, [159, 214, 255]); px.set((ty - 1) * W + tx, [214, 240, 255]); } }
  // HA, HA, HA out of the mouth, drifting up and away to the left
  for (const q of [0, 0.34, 0.67]) { const u = ((t / LAUGH_PHRASE) * 1.3 + q) % 1; if (u > 0.9) continue;
    const c = u > 0.7 ? mix(PINK, [40, 20, 20], (u - 0.7) / 0.3) : PINK, tx = Math.round(x0 - 12 - u * 34), ty = Math.round(y0 - 4 - u * 26 - Math.sin(u * 9) * 2);
    [...'HA'].forEach((ch, n) => GLYPH[ch]!.forEach((row, j) => [...row].forEach((b, i) => { if (b === '1') { const x = tx + n * 6 + i, y = ty + j; if (x >= 0 && x < W && y >= 0 && y < H) px.set(y * W + x, c); } }))); }
  for (const [k, c] of px) { const y = Math.floor(k / W), a = y < top + 48 ? 255 : Math.max(0, 255 * (1 - (y - top - 48) / 22)); d[k * 4] = c[0]; d[k * 4 + 1] = c[1]; d[k * 4 + 2] = c[2]; d[k * 4 + 3] = a; }
  g.putImageData(img, 0, 0);
}

export function LiqLaugh() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current, g = cv?.getContext('2d');
    if (!cv || !g) return;
    const img = g.createImageData(W, H), t0 = performance.now();
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { paint(g, img, 0.2); return; }
    let raf = 0;
    const loop = () => { paint(g, img, (performance.now() - t0) / 1000); raf = requestAnimationFrame(loop); };
    loop();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="ma-liqh" width={W} height={H} aria-label="Liq, laughing" role="img" />;
}
