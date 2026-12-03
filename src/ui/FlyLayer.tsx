import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FLY_MS, STAGGER_MS, landed, onFly, type Fly } from './fly.ts';

/**
 * Coins flying from the middle of the screen into their corner — USDC to the
 * balance on the right, LIQ to the mark on the left. 12 Oct 2026, asked for
 * as the COIN RUN collection's sound and motion, each to its own corner.
 *
 * Plain DOM nodes moved by the Web Animations API: a dozen of them for a
 * moment, nothing that touches React's render or the chart's canvas. The
 * strikes are scheduled from the same timetable (`onBurst`), so picture and
 * audio are one event; a timer that fires late is made up for here. Under reduced motion nothing flies; the corner
 * still counts up.
 */
export function FlyLayer() {
  const layer = useRef<HTMLDivElement | null>(null);
  useEffect(() => onFly((f: Fly) => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    if (f.delay > 0) setTimeout(() => launch(f), f.delay);
    else launch(f);
  }), []);
  const launch = (f: Fly) => {
    const root = layer.current;
    if (!root) return;
    const target = document.querySelector(f.to === 'usd' ? '.corner-account' : '.corner-logo');
    if (!target) return;
    const to = target.getBoundingClientRect();
    const tx = to.left + to.width / 2;
    const ty = to.top + to.height / 2;
    // From the flash's figure where it came to rest, so the number visibly
    // turns into coins; from the middle when there is no figure on screen.
    const fig = document.querySelector('.eventflash-text')?.getBoundingClientRect();
    const ox = fig && fig.width ? fig.left + fig.width / 2 : innerWidth / 2;
    const oy = fig && fig.height ? fig.top + fig.height / 2 : innerHeight * 0.45;
    const n = f.count;
    // Keep to the timetable the sound was scheduled from: a timer that fired
    // late starts the coins that much into their flight.
    const late = Math.max(0, performance.now() - (f.thrownAt + f.delay));
    for (let i = 0; i < n; i++) {
      const c = document.createElement('span');
      c.className = `fly-coin fly-${f.to}`;
      root.appendChild(c);
      const sx = ox + (Math.random() - 0.5) * 120;
      const sy = oy + (Math.random() - 0.5) * 60;
      // A short arc: out a little, then into the corner.
      const mx = (sx + tx) / 2 + (Math.random() - 0.5) * 160;
      const my = Math.min(sy, ty) - 40 - Math.random() * 60;
      const anim = c.animate([
        { transform: `translate(${sx}px, ${sy}px) scale(0.4)`, opacity: 0 },
        { transform: `translate(${sx}px, ${sy}px) scale(1)`, opacity: 1, offset: 0.12 },
        { transform: `translate(${mx}px, ${my}px) scale(1)`, opacity: 1, offset: 0.55 },
        { transform: `translate(${tx}px, ${ty}px) scale(0.55)`, opacity: 0.9 },
      ], {
        duration: FLY_MS, delay: i * STAGGER_MS - late, easing: 'cubic-bezier(.45,0,.7,1)',
        // `both`, not `forwards`: while a coin waits its turn it must already
        // wear the first keyframe (invisible, at its start). With `forwards`
        // it sat unstyled at the layer's origin — a glowing ball in the top
        // left corner until it set off, reported from a liquidation.
        fill: 'both',
      });
      anim.onfinish = () => {
        c.remove();
        landed(f, i, n);
        target.classList.remove('corner-bump');
        void (target as HTMLElement).offsetWidth; // restart the bump
        target.classList.add('corner-bump');
      };
    }
  };
  /*
   * Portalled to the body: on the title screen this would otherwise be a child
   * of `.title`, whose `> *` rule makes every child `position: relative` and
   * drags a fixed layer into the flow — the trap CLAUDE.md records four times.
   */
  return createPortal(<div className="fly-layer" ref={layer} aria-hidden="true" />, document.body);
}
