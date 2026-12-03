import { memo, useEffect, useRef, useState } from 'react';
import { useReducedMotion } from './useReducedMotion.ts';

/**
 * The party for an ARENA match won — 10 Nov 2026, asked for by the first player to win one, who saw a card and
 * nothing else; longer and brighter on 13 Nov 2026, asked for. Six volleys of paper from the two bottom corners
 * over the first five seconds, a fountain up the middle, a slow rain from the top, ribbons and round sequins among
 * the paper, glitter that twinkles, and four fireworks bursting in the upper half — about twelve seconds, then the
 * layer takes itself off the page. Paper in every colour of the game's palette and then some, gold the most.
 *
 * Every piece is decided once and placed in closed form from the time since it was thrown — drag, a terminal
 * fall, a flutter — so nothing is allocated a frame, and nothing uses a shadow (a blur on a canvas is the one
 * expensive thing it can do; the glow is additive blending instead). It takes no clicks: the card under it stays
 * usable. Nothing under reduced motion.
 *
 * For a whole match, once, for everybody who sees its end — not for a trade: a celebration on every random win is
 * the reinforcement this project's notes already flag for the win sparks.
 */
const COLOURS = ['#ffd36b', '#ffd36b', '#ffe9a8', '#7df0ce', '#ff6f86', '#ffffff', '#b6f7e4', '#ffb3c0', '#8fb8ff', '#c79bff', '#ff9d5c'];
const BURSTS = ['#ffd36b', '#7df0ce', '#ff6f86', '#c79bff', '#8fb8ff'];
const VOLLEYS = [0, 900, 1_900, 3_100, 4_500];
const FOUNTAINS = [1_300, 3_400];
const FIREWORKS = [900, 3_000, 5_400];
const G = 560;
const K = 1.45;
const TOTAL_MS = 12_500;

type Kind = 'paper' | 'dot' | 'ribbon' | 'glitter' | 'spark';
type Piece = {
  kind: Kind; born: number; life: number; x: number; y: number; vx: number; vy: number;
  w: number; h: number; rot: number; spin: number; flip: number; phase: number; sway: number; colour: string;
};

function make(w: number, h: number): Piece[] {
  const out: Piece[] = [];
  const r = Math.random;
  const scale = Math.min(1.5, Math.max(0.75, w / 900));
  // A small screen is thrown fewer pieces: the canvas is the same work per piece, and there is less of it to fill.
  const dens = w < 600 ? 0.55 : 1;
  const colour = () => COLOURS[Math.floor(r() * COLOURS.length)]!;
  const kindOf = (): Kind => { const k = r(); return k < 0.62 ? 'paper' : k < 0.82 ? 'dot' : 'ribbon'; };
  const dress = (kind: Kind, p: Pick<Piece, 'born' | 'life' | 'x' | 'y' | 'vx' | 'vy'>): Piece => {
    const ribbon = kind === 'ribbon', dot = kind === 'dot';
    return {
      kind, ...p,
      w: dot ? (4 + r() * 4) * scale : (ribbon ? 3 + r() * 2 : 5 + r() * 5) * scale,
      h: dot ? (4 + r() * 4) * scale : (ribbon ? 22 + r() * 18 : 9 + r() * 8) * scale,
      rot: r() * Math.PI * 2, spin: (r() - 0.5) * (ribbon ? 5 : 9),
      flip: ribbon ? 3 + r() * 4 : 5 + r() * 9, phase: r() * Math.PI * 2, sway: (ribbon ? 24 : 10) + r() * 30, colour: colour(),
    };
  };
  for (const born of VOLLEYS) {
    for (const side of [0, 1]) {
      for (let i = 0; i < Math.round(46 * dens); i++) {
        // Up and inward from a bottom corner, in a fan.
        const a = (side ? Math.PI - 0.5 : 0.5) + (side ? -1 : 1) * (0.2 + r() * 0.95);
        const v = (0.75 + r() * 0.8) * Math.min(1_800, 900 + h * 0.95);
        out.push(dress(kindOf(), {
          born: born + r() * 200, life: 4_200 + r() * 2_800,
          x: side ? w + 10 : -10, y: h + 10, vx: Math.cos(a) * v, vy: -Math.sin(a) * v,
        }));
      }
    }
  }
  // Fountains: straight up from the middle of the floor, fanning out as they climb.
  for (const born of FOUNTAINS) {
    for (let i = 0; i < Math.round(50 * dens); i++) {
      const a = Math.PI / 2 + (r() - 0.5) * 0.9;
      const v = (0.7 + r() * 0.7) * Math.min(1_900, 950 + h);
      out.push(dress(kindOf(), {
        born: born + r() * 260, life: 4_200 + r() * 2_400,
        x: w / 2 + (r() - 0.5) * 40, y: h + 10, vx: Math.cos(a) * v, vy: -Math.sin(a) * v,
      }));
    }
  }
  // The slow rain from the top, over most of the show.
  for (let i = 0; i < Math.round(130 * dens); i++) {
    out.push(dress(kindOf(), {
      born: 300 + r() * 6_800, life: 4_600 + r() * 2_400,
      x: r() * w, y: -20 - r() * 60, vx: (r() - 0.5) * 60, vy: 40 + r() * 120,
    }));
  }
  // Glitter: small stars hanging in the upper two thirds and twinkling out.
  for (let i = 0; i < Math.round(36 * dens); i++) {
    out.push({
      kind: 'glitter', born: 400 + r() * 7_500, life: 900 + r() * 1_400, x: r() * w, y: r() * h * 0.7, vx: 0, vy: 0,
      w: (3 + r() * 4) * scale, h: 0, rot: 0, spin: 0, flip: 0, phase: r() * Math.PI * 2, sway: 0, colour: r() < 0.6 ? '#ffe9a8' : '#ffffff',
    });
  }
  // Fireworks: a ring of sparks from a point in the upper half, thrown hard, slowed, falling a little as they go.
  FIREWORKS.forEach((born, n) => {
    const ox = w * (0.2 + 0.6 * ((n * 0.37 + 0.13) % 1)), oy = h * (0.16 + 0.22 * r());
    const hue = BURSTS[(n + Math.floor(r() * 2)) % BURSTS.length]!;
    for (let i = 0; i < Math.round(48 * dens); i++) {
      const a = (i / (48 * dens)) * Math.PI * 2 + r() * 0.1;
      const v = (0.6 + r() * 0.6) * Math.min(520, 240 + w * 0.2);
      out.push({
        kind: 'spark', born: born + r() * 60, life: 1_300 + r() * 700, x: ox, y: oy, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
        w: (1.5 + r() * 1.5) * scale, h: 0, rot: 0, spin: 0, flip: 0, phase: 0, sway: 0, colour: r() < 0.25 ? '#ffffff' : hue,
      });
    }
  });
  return out;
}

/** The back of a sheet of paper: its colour a little darker, worked out once a colour. */
const shades = new Map<string, string>();
function shade(c: string): string {
  let s = shades.get(c);
  if (!s) {
    const n = (i: number) => Math.round(parseInt(c.slice(i, i + 2), 16) * 0.78);
    s = `rgb(${n(1)}, ${n(3)}, ${n(5)})`;
    shades.set(c, s);
  }
  return s;
}

export const Confetti = memo(function Confetti() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion();
  const [done, setDone] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || reduced) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const pieces = make(w, h);
    const start = performance.now();
    let raf = 0;
    const frame = (now: number) => {
      const ms = now - start;
      ctx.clearRect(0, 0, w, h);
      for (const p of pieces) {
        const age = ms - p.born;
        if (age < 0 || age > p.life) continue;
        const t = age / 1000;
        const left = p.life - age;
        if (p.kind === 'spark') {
          // Thrown hard, slowed to a drift, a little gravity: drawn as a short streak along its way, added to the light.
          const d = (1 - Math.exp(-2.6 * t)) / 2.6;
          const x = p.x + p.vx * d, y = p.y + p.vy * d + 70 * t * t;
          const d2 = (1 - Math.exp(-2.6 * (t - 0.05))) / 2.6;
          const x0 = p.x + p.vx * d2, y0 = p.y + p.vy * d2 + 70 * (t - 0.05) * (t - 0.05);
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = Math.min(1, left / 700);
          ctx.strokeStyle = p.colour;
          ctx.lineWidth = p.w;
          ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x, y); ctx.stroke();
          ctx.globalCompositeOperation = 'source-over';
          continue;
        }
        if (p.kind === 'glitter') {
          // A four-point star that swells and goes out.
          const f = age / p.life;
          const s = p.w * Math.sin(Math.PI * f) * (0.7 + 0.3 * Math.sin(t * 22 + p.phase));
          if (s < 0.3) continue;
          ctx.globalCompositeOperation = 'lighter';
          ctx.globalAlpha = 0.95;
          ctx.fillStyle = p.colour;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y - s * 2.2); ctx.lineTo(p.x + s * 0.5, p.y - s * 0.5); ctx.lineTo(p.x + s * 2.2, p.y); ctx.lineTo(p.x + s * 0.5, p.y + s * 0.5);
          ctx.lineTo(p.x, p.y + s * 2.2); ctx.lineTo(p.x - s * 0.5, p.y + s * 0.5); ctx.lineTo(p.x - s * 2.2, p.y); ctx.lineTo(p.x - s * 0.5, p.y - s * 0.5);
          ctx.closePath(); ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          continue;
        }
        // Thrown hard, slowed by the air, then falling at its own steady pace.
        const d = (1 - Math.exp(-K * t)) / K;
        const x = p.x + p.vx * d + Math.sin(t * 2.4 + p.phase) * p.sway * Math.min(1, t);
        const y = p.y + (p.vy - G / K) * d + (G / K) * t;
        if (y > h + 30) continue;
        ctx.globalAlpha = left < 700 ? left / 700 : 1;
        // A sheet of paper turning over shows its edge twice a turn; the back of it is a shade darker. One transform
        // a piece (no save and restore): turned by its spin, then squeezed by the flip.
        const turn = Math.cos(t * p.flip + p.phase);
        const rot = p.rot + p.spin * t, cs = Math.cos(rot), sn = Math.sin(rot);
        ctx.setTransform(cs * dpr, sn * dpr, -sn * turn * dpr, cs * turn * dpr, x * dpr, y * dpr);
        ctx.fillStyle = turn < 0 ? shade(p.colour) : p.colour;
        if (p.kind === 'dot') { ctx.beginPath(); ctx.arc(0, 0, p.w / 2, 0, Math.PI * 2); ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
      ctx.globalAlpha = 1;
      if (ms < TOTAL_MS) raf = requestAnimationFrame(frame);
      else setDone(true);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [reduced]);

  if (done || reduced) return null;
  return <canvas ref={ref} className="confetti" aria-hidden="true" />;
});
