import type { LiqShot } from './useGame.ts';

/**
 * The card a liquidation is shared as — test, 19 Oct 2026, cut down on the
 * owner's call: the verdict and the time on top in the game's own flash face,
 * the trade's line under it, and the dare and the name at the foot.
 *
 * The card is not attached to a post
 * — X, Telegram and Facebook take only text and a link from a share button —
 * it is the preview of the link (`/s/<id>` on the relay). Telegram shows a
 * square whole; X and Facebook crop a link preview to about 1.91:1 around
 * the middle, so the verdict and the line sit near the centre and the foot
 * is what a crop costs. Drawn here, on a canvas, from the trade's own path.
 */
/**
 * Two shapes, 19 Oct 2026, after the first real post: a square shared as a
 * link preview was cropped by X to a 1.91:1 band — half the headline and the
 * whole foot gone. So the link's preview is `wide`, the shape every network
 * shows whole, and the square is what a phone attaches to the post itself
 * through the system share sheet, where X shows a square uncropped.
 */
export type CardShape = 'wide' | 'square';
const SIZE: Record<CardShape, { w: number; h: number }> = { wide: { w: 1200, h: 630 }, square: { w: 1080, h: 1080 } };
/** Where everything sits, per shape. */
const LAYOUT: Record<CardShape, { floor: number; head: number; headPx: number; box: { y0: number; y1: number }; dare: number; darePx: number; namePx: number }> = {
  wide: { floor: 470, head: 112, headPx: 92, box: { y0: 160, y1: 410 }, dare: 522, darePx: 44, namePx: 46 },
  square: { floor: 800, head: 290, headPx: 96, box: { y0: 360, y1: 740 }, dare: 880, darePx: 48, namePx: 56 },
};
let CARD_W = 1200;
let CARD_H = 630;

const BG = '#0a0607';
const INK = '#ffeef0';
const MINT = '#7df0ce';
const BRAND = '#ff6f86';
const MONO = 'Menlo, ui-monospace, SFMono-Regular, monospace';

/** `1.06x`, `4.3x`, `120x` — a win's multiple, as precise as it needs to be. */
export const multLabel = (m: number) => `${m < 2 ? m.toFixed(2) : m < 100 ? m.toFixed(1) : Math.round(m)}x`;

/** `1.4s`, `12s` — how long the position lived. */
export const lastedLabel = (s: LiqShot) => {
  const v = Math.max(0, (s.tExit - s.tEntry) / 1000);
  return `${v < 10 ? v.toFixed(1) : Math.round(v)}s`;
};

function floor(ctx: CanvasRenderingContext2D, top: number) {
  const h = CARD_H - top;
  const vx = CARD_W / 2;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,111,134,0.20)';
  ctx.lineWidth = 2;
  for (let i = -10; i <= 10; i++) {
    ctx.beginPath(); ctx.moveTo(vx, top); ctx.lineTo(vx + i * CARD_W * 0.16, CARD_H); ctx.stroke();
  }
  for (let r = 1; r <= 7; r++) {
    const y = top + h * (r / 7) ** 2;
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(CARD_W, y); ctx.stroke();
  }
  const g = ctx.createLinearGradient(0, top, 0, top + h * 0.5);
  g.addColorStop(0, BG);
  g.addColorStop(1, 'rgba(10,6,7,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, top - 1, CARD_W, h * 0.5 + 1);
  ctx.restore();
}

/** The font size at which `text` fits `maxW`, set on the context. */
function fit(ctx: CanvasRenderingContext2D, text: string, weight: string, size: number, maxW: number) {
  let px = size;
  do { ctx.font = `${weight} ${px}px ${MONO}`; px -= 2; } while (ctx.measureText(text).width > maxW && px > 12);
}

function glowText(ctx: CanvasRenderingContext2D, text: string, y: number, colour: string, blur: number) {
  ctx.save();
  ctx.fillStyle = colour;
  ctx.shadowColor = colour;
  ctx.shadowBlur = blur;
  ctx.textAlign = 'center';
  ctx.fillText(text, CARD_W / 2, y);
  ctx.restore();
}

export function drawLiqCard(canvas: HTMLCanvasElement, s: LiqShot, shape: CardShape = 'wide'): void {
  ({ w: CARD_W, h: CARD_H } = SIZE[shape]);
  const L = LAYOUT[shape];
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d')!;
  const side = s.dir === 1 ? MINT : BRAND;
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  floor(ctx, L.floor);

  // The verdict, lower case in the flash's own face, with the time it took:
  // `liquidated in 1.4s`, or a win's `4.3x in 14s` in the win's mint.
  const win = s.kind === 'win';
  const head = win ? `${multLabel(s.mult ?? 1)} in ${lastedLabel(s)}` : `liquidated in ${lastedLabel(s)}`;
  fit(ctx, head, '700', L.headPx, CARD_W - 120);
  glowText(ctx, head, L.head, win ? MINT : BRAND, 36);

  // The trade, as the chart drew it: up to the hit, never past the line —
  // or, for a win, up to the close.
  const box = { x0: 70, x1: CARD_W - 150, ...L.box };
  const past = (px: number) => (s.dir === 1 ? px < s.liqPx : px > s.liqPx);
  const raw = s.path.filter((k) => (win ? k.t <= s.tExit : k.t < s.tExit));
  const path = raw.length > 1 ? raw.map((k) => (!win && k.t >= s.tEntry && past(k.px) ? { t: k.t, px: s.liqPx } : k))
    : [{ t: s.tEntry, px: s.pxEntry }];
  const exitPx = win ? path[path.length - 1]!.px : s.liqPx;
  const t0 = Math.min(path[0]!.t, s.tEntry), t1 = s.tExit;
  let lo = Math.min(s.liqPx, ...path.map((k) => k.px)), hi = Math.max(s.liqPx, ...path.map((k) => k.px));
  const pad = (hi - lo) * 0.15 || s.pxEntry * 1e-4;
  lo -= pad; hi += pad;
  const X = (t: number) => box.x0 + (box.x1 - box.x0) * (t - t0) / Math.max(1, t1 - t0);
  const Y = (p: number) => box.y1 - (box.y1 - box.y0) * (p - lo) / (hi - lo);

  const ly = Y(s.liqPx);
  ctx.save();
  ctx.strokeStyle = BRAND;
  ctx.lineWidth = 4;
  ctx.setLineDash([20, 13]);
  ctx.shadowColor = BRAND;
  ctx.shadowBlur = 10;
  ctx.beginPath(); ctx.moveTo(box.x0, ly); ctx.lineTo(box.x1, ly); ctx.stroke();
  ctx.restore();

  const stroke = (pts: { t: number; px: number }[], colour: string, w: number) => {
    if (pts.length < 2) return;
    ctx.save();
    ctx.strokeStyle = colour;
    ctx.lineWidth = w;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = colour;
    ctx.shadowBlur = 16;
    ctx.beginPath();
    pts.forEach((k, i) => (i ? ctx.lineTo(X(k.t), Y(k.px)) : ctx.moveTo(X(k.t), Y(k.px))));
    ctx.stroke();
    ctx.restore();
  };
  stroke([...path.filter((k) => k.t <= s.tEntry), { t: s.tEntry, px: s.pxEntry }], 'rgba(235,225,225,0.9)', 5);
  stroke([{ t: s.tEntry, px: s.pxEntry }, ...path.filter((k) => k.t >= s.tEntry), { t: s.tExit, px: exitPx }], side, 6);

  // The entry dot.
  ctx.save();
  ctx.fillStyle = side;
  ctx.shadowColor = side;
  ctx.shadowBlur = 20;
  ctx.beginPath(); ctx.arc(X(s.tEntry), Y(s.pxEntry), 11, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  if (win) {
    // The close: a ring of light where the position was banked.
    const cx = X(s.tExit), cy = Y(exitPx);
    ctx.save();
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 70);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.25, 'rgba(125,240,206,0.7)');
    g.addColorStop(1, 'rgba(125,240,206,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, 70, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = MINT; ctx.lineWidth = 5; ctx.shadowColor = MINT; ctx.shadowBlur = 20;
    ctx.beginPath(); ctx.arc(cx, cy, 22, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
  }

  // The hit.
  const hx = X(s.tExit), hy = ly;
  if (!win) {
    ctx.save();
    const glow = ctx.createRadialGradient(hx, hy, 0, hx, hy, 110);
    glow.addColorStop(0, 'rgba(255,255,255,0.95)');
    glow.addColorStop(0.18, 'rgba(255,111,134,0.85)');
    glow.addColorStop(1, 'rgba(255,111,134,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(hx, hy, 110, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = BRAND;
    ctx.lineCap = 'round';
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * Math.PI * 2 + 0.2;
      const r0 = 30 + (i % 3) * 8, r1 = r0 + 36 + (i % 4) * 14;
      ctx.lineWidth = i % 2 ? 4 : 6;
      ctx.beginPath();
      ctx.moveTo(hx + Math.cos(a) * r0, hy + Math.sin(a) * r0);
      ctx.lineTo(hx + Math.cos(a) * r1, hy + Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.restore();
  }

  // The dare, and the name.
  ctx.font = `700 ${L.darePx}px ${MONO}`;
  glowText(ctx, win ? 'can you beat it?' : 'how long can you last?', L.dare, INK, 0);
  // The name in the bottom-right corner — the owner's call, 19 Oct 2026; the
  // dare above keeps its place.
  ctx.save();
  ctx.font = `700 ${L.namePx}px ${MONO}`;
  ctx.fillStyle = BRAND;
  ctx.shadowColor = BRAND;
  ctx.shadowBlur = 30;
  ctx.textAlign = 'right';
  ctx.fillText('liq.fun', CARD_W - 44, CARD_H - 34);
  ctx.restore();
}

/**
 * The words that go with the link — on the owner's wording: what it cost and
 * what it paid. FREE RUN earns no LIQ, so there the dare stands in for it.
 */
export function shareText(s: LiqShot, lev: string, coin: string): string {
  if (s.kind === 'win') return `${multLabel(s.mult ?? 1)} in ${lastedLabel(s)} at ${lev} on ${coin}. Can you beat it?`;
  const head = `Liquidated in ${lastedLabel(s)} at ${lev} on ${coin}`;
  return s.liq ? `${head} but earned ${s.liq.toLocaleString('en-US')} $LIQ` : `${head}. How long can you last?`;
}
