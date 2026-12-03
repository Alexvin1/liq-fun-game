import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from './useReducedMotion.ts';

/**
 * Green sparks off a win's figure, as if it had just been stamped — a trial
 * on the `test-confetti` preview, 21 Oct 2026, replacing the confetti burst
 * on the owner's call. Sparks leave the digits themselves, swept left to
 * right across the figure over its first 220 ms the way a print head would,
 * each a short glowing streak thrown outward from the figure's middle, gone
 * within a second. Advised against for COIN RUN before it was built: a
 * celebration on every random win is the reinforcement regulators named in
 * Robinhood's case. Nothing under reduced motion.
 */
const COUNT = 90;
const SWEEP_MS = 220;
const COLOURS = ['#7df0ce', '#b6f7e4', '#e8fff8', '#3fd1a8'];

type Spark = { born: number; life: number; x: number; y: number; vx: number; vy: number; len: number; w: number; colour: string };

export function WinSparks() {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion();
  // Gone from the page once the last spark is: no idle full-screen layer.
  const [done, setDone] = useState(false);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || reduced) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let raf = 0;
    // The figure is laid out by now; measure its ink, not its box.
    raf = requestAnimationFrame(() => {
      const el = document.querySelector('.eventflash.win .eventflash-text');
      if (!el) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      const r = range.getBoundingClientRect();
      if (!r.width) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth, h = canvas.clientHeight;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const scale = Math.min(1.4, Math.max(0.6, r.height / 90));
      const sparks: Spark[] = Array.from({ length: COUNT }, (_, i) => {
        // Swept left to right: a spark's place along the figure sets its moment.
        const f = (i + Math.random()) / COUNT;
        const x = r.left + f * r.width;
        const y = r.top + r.height * (0.15 + Math.random() * 0.7);
        const a = Math.atan2(y - cy, (x - cx) * 0.6) + (Math.random() - 0.5) * 0.9;
        const v = (260 + Math.random() * 520) * scale;
        return {
          born: f * SWEEP_MS, life: 420 + Math.random() * 480, x, y,
          vx: Math.cos(a) * v, vy: Math.sin(a) * v - 120 * scale,
          len: (10 + Math.random() * 16) * scale, w: 1.2 + Math.random() * 1.6,
          colour: COLOURS[Math.floor(Math.random() * COLOURS.length)]!,
        };
      });
      const G = 900 * scale, K = 3.2;
      const start = performance.now();
      const frame = (now: number) => {
        const ms = now - start;
        ctx.clearRect(0, 0, w, h);
        ctx.globalCompositeOperation = 'lighter';
        ctx.lineCap = 'round';
        let alive = false;
        for (const s of sparks) {
          const age = ms - s.born;
          if (age < 0) { alive = true; continue; }
          if (age > s.life) continue;
          alive = true;
          const t = age / 1000;
          const d = (1 - Math.exp(-K * t)) / K;
          const x = s.x + s.vx * d, y = s.y + s.vy * d + 0.5 * G * t * t;
          // The streak points back along the spark's own velocity.
          const e = Math.exp(-K * t);
          const vx = s.vx * e, vy = s.vy * e + G * t;
          const sp = Math.hypot(vx, vy) || 1;
          const k = 1 - age / s.life;
          ctx.globalAlpha = k;
          ctx.strokeStyle = s.colour;
          ctx.lineWidth = s.w;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x - (vx / sp) * s.len * k, y - (vy / sp) * s.len * k);
          ctx.stroke();
        }
        if (alive) raf = requestAnimationFrame(frame);
        else setDone(true);
      };
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [reduced]);

  if (reduced || done) return null;
  return <canvas ref={ref} className="confetti" aria-hidden="true" />;
}
