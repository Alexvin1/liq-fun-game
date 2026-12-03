/**
 * The fly's head, behind the whole page, with its brain inside — 22 Oct 2026.
 *
 * The head is neon line art in the site's own style (`flyHead.ts`), drawn
 * rather than traced from any photograph. The brain inside is the real one — every one of the model's 138,625 placed neurons
 * where FlyWire puts it, seen from the front: the optic lobes red, like the
 * eyes they sit behind, and the rest coloured by FlyWire's predicted
 * transmitter. The colours are data, not decoration.
 *
 * Every decision window lights what fired in it: the neurons, sized by their
 * spikes, and the strongest connections among them, warm for excitatory and
 * brand red for inhibitory, fading over about a second. The taste neurons and
 * MN9 are ringed, since they are where a decision starts and where it ends.
 *
 * Windows arrive in batches of two (the fly reports once a second), so each is
 * held until its own moment — the gap between it and the newest one seen,
 * kept as the smallest lag observed — rather than both flashing at once.
 */
import { memo, useEffect, useRef } from 'react';
import { decodeNet, parseAtlas, KIND_OPTIC, NO_POSITION, ROLE_BITTER, ROLE_MN9, ROLE_SUGAR, type Atlas, type Net } from './flyNet.ts';
import type { FlyThink } from './useFly.ts';
import { drawFlyHead, placeFly } from './flyHead.ts';

/** The query is the version: an atlas cached from before the transmitters will not parse. */
const ATLAS_URL = '/media/fly/atlas.bin?v=2';
/** How long a window's light lasts. */
const LIFE_MS = 1000;

/** Brain colours, as [r, g, b]: the optic lobes, then by transmitter (TRANSMITTERS order). */
const OPTIC: [number, number, number] = [245, 40, 55];
const BY_NT: [number, number, number][] = [
  [170, 160, 175], // unknown
  [70, 215, 225], // acetylcholine
  [140, 230, 90], // glutamate
  [235, 70, 210], // gaba
  [250, 215, 80], // dopamine
  [80, 130, 245], // serotonin
  [255, 150, 60], // octopamine
];

let atlasLoad: Promise<Atlas | null> | null = null;
const loadAtlas = () =>
  (atlasLoad ??= fetch(ATLAS_URL).then((r) => (r.ok ? r.arrayBuffer() : null)).then((b) => (b ? parseAtlas(b) : null)).catch(() => null));

type Lit = { net: Net; at: number; want: number };

export const FlyBrain = memo(function FlyBrain({ thinks }: { thinks: FlyThink[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const atlasRef = useRef<Atlas | null>(null);
  const lit = useRef<Lit[]>([]);
  const seen = useRef(0);
  const lag = useRef<number | null>(null);
  const kick = useRef<() => void>(() => {});

  // Take the windows not drawn yet, each at its own moment.
  useEffect(() => {
    const now = Date.now();
    let added = false;
    for (const t of thinks) {
      if (t.at <= seen.current) continue;
      seen.current = t.at;
      if (!t.net) continue;
      const net = decodeNet(t.net);
      if (!net) continue;
      const observed = now - t.at;
      lag.current = lag.current === null ? observed : Math.min(observed, lag.current + 50);
      lit.current.push({ net, at: t.at + lag.current, want: t.want });
      added = true;
    }
    if (lit.current.length > 6) lit.current.splice(0, lit.current.length - 6);
    if (added) kick.current();
  }, [thinks]);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    let sx = new Float32Array(0), sy = new Float32Array(0);
    let bg: HTMLCanvasElement | null = null;
    let W = 0, H = 0, dpr = 1;
    let frame = 0;
    let dead = false;
    const roles = { sugar: [] as number[], bitter: [] as number[], mn9: [] as number[] };

    const layout = () => {
      const atlas = atlasRef.current;
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = Math.max(1, Math.round(cv.clientWidth * dpr));
      H = Math.max(1, Math.round(cv.clientHeight * dpr));
      cv.width = W;
      cv.height = H;
      bg = document.createElement('canvas');
      bg.width = W;
      bg.height = H;
      const g = bg.getContext('2d')!;
      const aspect = atlas?.aspect ?? 2.08;
      drawFlyHead(g, W, H, aspect, dpr);
      if (!atlas) return;

      const { bw, bh, bx, by } = placeFly(W, H, aspect);
      const n = atlas.n;
      sx = new Float32Array(n);
      sy = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        sx[i] = bx + (atlas.xy[2 * i] / 65535) * bw;
        sy[i] = by + (atlas.xy[2 * i + 1] / 65535) * bh;
      }
      // The brain: summed colour per pixel, then mapped to a glow, so dense
      // neuropil reads as a region and a lone neuron as a speck.
      const acc = new Float32Array(W * H * 4);
      for (let i = 0; i < n; i++) {
        const k = atlas.kind[i];
        if ((k & 15) === NO_POSITION) continue;
        const x = sx[i] | 0, y = sy[i] | 0;
        if (x < 0 || y < 0 || x >= W || y >= H) continue;
        const c = (k & 15) === KIND_OPTIC ? OPTIC : BY_NT[atlas.nt[i]] ?? BY_NT[0];
        const w = 0.55 + 0.45 * (1 - atlas.z[i] / 255);
        const p = (y * W + x) * 4;
        acc[p] += c[0] * w; acc[p + 1] += c[1] * w; acc[p + 2] += c[2] * w; acc[p + 3] += w;
      }
      let sum = 0, filled = 0;
      for (let p = 3; p < acc.length; p += 4) if (acc[p]) { sum += acc[p]; filled++; }
      const scale = filled ? 1.2 / (sum / filled) : 1;
      const img = g.createImageData(W, H);
      for (let p = 0; p < acc.length; p += 4) {
        const d = acc[p + 3];
        if (!d) continue;
        img.data[p] = acc[p] / d;
        img.data[p + 1] = acc[p + 1] / d;
        img.data[p + 2] = acc[p + 2] / d;
        img.data[p + 3] = Math.round(255 * (1 - Math.exp(-d * scale)) * 0.9);
      }
      const tmp = document.createElement('canvas');
      tmp.width = W;
      tmp.height = H;
      tmp.getContext('2d')!.putImageData(img, 0, 0);
      g.drawImage(tmp, 0, 0);
    };

    const ring = (ids: number[], r: number, color: string, alpha: number) => {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2 * dpr;
      ctx.beginPath();
      for (const i of ids) {
        ctx.moveTo(sx[i] + r, sy[i]);
        ctx.arc(sx[i], sy[i], r, 0, Math.PI * 2);
      }
      ctx.stroke();
    };

    const draw = () => {
      frame = 0;
      if (!bg) return;
      const now = Date.now();
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, W, H);
      ctx.drawImage(bg, 0, 0);
      if (!atlasRef.current) return;
      let active = false;
      // Plain painting, not additive: hundreds of connections share a small
      // patch under the brain, and adding them up burns it to white.
      const shown = reduce ? lit.current.slice(-1) : lit.current;
      for (const w of shown) {
        const age = now - w.at;
        if (age < 0) { active = true; continue; }
        const a = reduce ? 1 : Math.max(0, 1 - age / LIFE_MS);
        if (a <= 0) continue;
        active = true;
        const { idx, count, from, to, inhibit } = w.net;
        ctx.lineWidth = 1.1 * dpr;
        for (const inh of [0, 1]) {
          ctx.globalAlpha = a * (inh ? 0.5 : 0.35);
          ctx.strokeStyle = inh ? '#ff6f86' : '#ffd58a';
          ctx.beginPath();
          for (let e = 0; e < from.length; e++) {
            if (inhibit[e] !== inh) continue;
            const p = idx[from[e]], q = idx[to[e]];
            ctx.moveTo(sx[p], sy[p]);
            ctx.lineTo(sx[q], sy[q]);
          }
          ctx.stroke();
        }
        // Windows overlap, so each stays a little short of opaque.
        ctx.globalAlpha = a * 0.85;
        ctx.fillStyle = '#ffe9b8';
        ctx.shadowColor = '#ffb85c';
        ctx.shadowBlur = 5 * dpr;
        ctx.beginPath();
        for (let j = 0; j < idx.length; j++) {
          const i = idx[j];
          const r = (1 + Math.min(count[j], 30) / 14) * dpr;
          ctx.moveTo(sx[i] + r, sy[i]);
          ctx.arc(sx[i], sy[i], r, 0, Math.PI * 2);
        }
        ctx.fill();
        ctx.shadowBlur = 0;
      }
      // Where the decision starts and ends.
      const head = lit.current[lit.current.length - 1];
      const fresh = head ? Math.max(0.4, 1 - Math.max(0, now - head.at) / (LIFE_MS * 2)) : 0.4;
      ring(roles.sugar, 2.6 * dpr, '#7df0ce', 0.75);
      ring(roles.bitter, 2.6 * dpr, '#ff6f86', 0.75);
      ring(roles.mn9, 6 * dpr, head?.want === 1 ? '#7df0ce' : head?.want === -1 ? '#ff6f86' : '#e9dfe3', fresh);
      ctx.globalAlpha = 1;
      if (active && !reduce) frame = requestAnimationFrame(draw);
    };
    kick.current = () => { if (!frame) frame = requestAnimationFrame(draw); };

    layout();
    draw();
    loadAtlas().then((a) => {
      if (dead || !a) return;
      for (let i = 0; i < a.n; i++) {
        const role = a.kind[i] >> 4;
        if (role === ROLE_SUGAR) roles.sugar.push(i);
        else if (role === ROLE_BITTER) roles.bitter.push(i);
        else if (role === ROLE_MN9) roles.mn9.push(i);
      }
      atlasRef.current = a;
      layout();
      kick.current();
    });
    const ro = new ResizeObserver(() => { layout(); kick.current(); });
    ro.observe(cv);
    return () => {
      dead = true;
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
      kick.current = () => {};
    };
  }, []);

  return <canvas className="fly-head" ref={canvas} aria-hidden="true" />;
});
