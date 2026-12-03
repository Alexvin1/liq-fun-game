import { useEffect, useRef } from 'react';
import { BRAND } from './Logo.tsx';
import { useReducedMotion } from './useReducedMotion.ts';

/**
 * Share of the viewport height the floor occupies, measured from the bottom.
 * The chart reads the same constant so its price plot stops at the horizon.
 */
export const GRID_VH = 0.42;

/**
 * The perspective floor.
 *
 * A fixed layer rather than part of the chart canvas: it has to run to the
 * very bottom of the screen and pass *under* the buttons, which a canvas
 * sitting in the flow above them cannot do.
 */
/**
 * The fade has to dissolve into whatever the page background actually is.
 * Reading `--bg` rather than repeating the hex here means retuning the palette
 * in CSS cannot leave the grid fading to a colour nothing else uses.
 */
function backgroundRgb(): string {
  const hex = getComputedStyle(document.documentElement)
    .getPropertyValue('--bg')
    .trim()
    .replace('#', '');
  if (hex.length !== 6) return '10, 6, 7';
  const n = parseInt(hex, 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/** One full cycle of the floor, ms. Slow: this is scenery, not a signal. */
const CYCLE_MS = 2600;
/**
 * No frame cap while animating, deliberately.
 *
 * A 33 ms gate looks like a saving and is not: it does not space frames evenly,
 * it just lets through the first one past the threshold. On a 120 Hz display,
 * or whenever the chart's own redraw holds the main thread, that lands as 2
 * frames, then 3, then 2 — and since the phase comes from absolute time the
 * positions stay correct while the *display* stutters. Drawing on every vsync
 * costs the measured 1.3 ms a frame and is simply smooth.
 */

export function GridFloor({ animated = false }: { animated?: boolean }) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Read once, not per frame: getComputedStyle forces a style recalculation,
    // and doing that inside the loop was a bigger source of judder than the
    // drawing itself. Re-read on resize, which is when a theme change lands.
    let bg = backgroundRgb();

    const draw = (phase: number) => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const vx = w / 2;
      ctx.lineWidth = 1;
      ctx.strokeStyle = BRAND;

      // Lines receding to a vanishing point on the horizon, which is the top
      // edge of this layer. Kept sparse on purpose: pack them any tighter and
      // the convergence near the horizon turns into moiré rather than depth.
      // Smaller cells read as a camera further back. Tightening the fan and
      // adding rows zooms out; widening it walks the viewer onto the floor.
      const spread = w / 3.6;
      for (let i = -12; i <= 12; i++) {
        ctx.globalAlpha = i === 0 ? 0.32 : 0.24;
        ctx.beginPath();
        ctx.moveTo(vx, 0);
        ctx.lineTo(vx + i * spread, h);
        ctx.stroke();
      }

      // Horizontals at quadratic spacing — that is what reads as distance.
      //
      // The fractional phase is what makes the drift seamless: after a full
      // cycle every line has landed exactly where its neighbour was, so the
      // pattern repeats with no jump. Row 0 enters at the horizon, row `rows`
      // has already passed the near edge.
      const rows = 13;
      for (let i = 0; i <= rows; i++) {
        const t = (i + phase) / rows;
        if (t > 1) continue;
        const y = h * t * t;
        ctx.globalAlpha = 0.14 + 0.26 * t;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // The fade belongs at the horizon, not at the near edge.
      //
      // Every line converges at the vanishing point, so that is where the grid
      // collapses into an unreadable knot. Burying the top third in background
      // hides the convergence and leaves the readable middle distance: the
      // lines appear to emerge out of the dark rather than from a single spot.
      const up = ctx.createLinearGradient(0, 0, 0, h * 0.34);
      up.addColorStop(0, `rgba(${bg},1)`);
      up.addColorStop(0.5, `rgba(${bg},0.78)`);
      up.addColorStop(1, `rgba(${bg},0)`);
      ctx.fillStyle = up;
      ctx.fillRect(0, 0, w, h * 0.34);

      // Just a touch at the very bottom so the grid does not end on a hard cut.
      const down = ctx.createLinearGradient(0, h * 0.88, 0, h);
      down.addColorStop(0, `rgba(${bg},0)`);
      down.addColorStop(1, `rgba(${bg},0.55)`);
      ctx.fillStyle = down;
      ctx.fillRect(0, h * 0.88, w, h * 0.12);

      const sides = ctx.createLinearGradient(0, 0, w, 0);
      sides.addColorStop(0, `rgba(${bg},0.9)`);
      sides.addColorStop(0.18, `rgba(${bg},0)`);
      sides.addColorStop(0.82, `rgba(${bg},0)`);
      sides.addColorStop(1, `rgba(${bg},0.9)`);
      ctx.fillStyle = sides;
      ctx.fillRect(0, 0, w, h);
    };

    if (!animated || reduced) {
      // Static art: redraw only when the viewport changes, not every frame.
      const once = () => {
        bg = backgroundRgb();
        draw(0);
      };
      once();
      const ro = new ResizeObserver(once);
      ro.observe(canvas);
      window.addEventListener('resize', once);
      return () => {
        ro.disconnect();
        window.removeEventListener('resize', once);
      };
    }

    // Drifting toward the viewer. Measured at 1.3 ms a frame on a desktop-sized
    // canvas — under 4% of a 30 fps budget — and the engine runs on feed ticks
    // rather than on frames, so this cannot slow the game itself.
    let raf = 0;
    const start = performance.now();
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      draw(((now - start) / CYCLE_MS) % 1);
    };
    raf = requestAnimationFrame(loop);
    const onResize = () => { bg = backgroundRgb(); };
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [animated, reduced]);

  return <canvas className="gridfloor" ref={ref} aria-hidden="true" />;
}
