import { memo, useEffect, useRef, type MutableRefObject } from 'react';
import type { GameState } from '../engine/types.ts';
import type { Tick } from '../feed/types.ts';
import { CHART_WINDOW_MS, SCALE_WINDOW_MS } from './useGame.ts';
import { GAME_DELAY_MS, gameEdge } from './edge.ts';
import { BRAND, BRAND_DARK, MINT } from './Logo.tsx';
import { fmtPx } from './parts.tsx';
import { useReducedMotion } from './useReducedMotion.ts';
import { avatarCanvas } from './avatar.ts';
import { diag } from './diag.ts';

/**
 * Negative left padding: the oldest ticks are clipped off the left edge, so
 * the line reads as flowing in from outside rather than starting at a wall.
 */
/*
 * `t` and `b` are zero: the price uses the canvas top to bottom.
 *
 * The canvas already stops 38 px above the buttons and starts just under the
 * panel, so the container is the limit and nothing needs holding back inside
 * it. A 0.72 band used to keep the line off the footer, from a time when the
 * buttons sat much closer; equal air around the button row replaced the reason
 * for it. The line still never touches the edges in practice — the y range
 * carries 22% padding of its own.
 *
 * `l` is negative on purpose, so the oldest ticks are clipped off the left and
 * the line reads as flowing in from outside rather than starting at a wall.
 */
const PAD = { l: -24, r: 74, t: 0, b: 0 };
const PLOT_BAND = 1;

/** The price line. Drawn bare — see the draw pass for what that costs. */
const PRICE_LINE = '#ffffff';

/**
 * Share of the visible span added above and below it.
 *
 * Headroom is what a sharp move falls into instead of shoving the camera. It
 * was 8%, and a spike then rescaled the whole chart in one frame. Measured
 * over the shipped tapes, single-frame displacement of a fixed price level
 * against how much of the height the drawn 30 s actually uses:
 *
 * | pad | jumps > 5 px | jumps > 15 px | worst | drawn 30 s fills |
 * |---:|---:|---:|---:|---:|
 * | 8% | 1.1-2.2/min | 0.35-0.69/min | 52-73 px | 59-62% |
 * | **15%** | **0.3-0.7** | **0.12-0.27** | **39-56 px** | **52-55%** |
 * | 25% | 0.2-0.5 | 0.08-0.15 | 25-43 px | 45-48% |
 * | 35% | 0.2-0.7 | 0.04-0.08 | 19-35 px | 40-42% |
 *
 * 15% is the knee: three times fewer jumps for seven points of height. The
 * next seven points buy only 1.6x, and the line starts looking squashed.
 *
 * Rate-limiting the camera was tried first and is a worse trade, not a better
 * one. Capping it at 20 px a frame does flatten the jumps to 16-18 px, but the
 * dot then leaves the canvas about once a minute — median 2 frames, worst 18,
 * which is 300 ms with no dot. That is the vanishing-dot bug being bought back
 * in instalments.
 */
const RANGE_PAD = 0.15;

/**
 * Above this width the history is squeezed into the left half so the current
 * price sits dead centre, with a white level line running out to the right.
 * Narrow screens have no room to give away and keep the full-width layout.
 */
const CENTRED_FROM_PX = 700;

/** Height the price maps into. The margin is the range's own padding. */
function yInner(h: number): number {
  return Math.max(1, (PAD.t + (h - PAD.t - PAD.b) * PLOT_BAND) - PAD.t);
}

/**
 * Easing time constants for the camera, ms.
 *
 * The jerk in the chart was never the data — it was the view. The time axis
 * was pinned to the newest tick, so the whole line lurched left by whatever
 * the gap happened to be (75 ms at the median, 750 ms at p99), and the y range
 * snapped whenever an extreme entered or left the window.
 *
 * Both are eased toward their targets instead. This smooths the *camera*, not
 * the prices: the dot still sits on the true latest value, and the barrier is
 * drawn in the same eased scale as the price, so their relative positions stay
 * exact. Delaying the feed would have done neither, and would have had the
 * player acting on a price a second old.
 */

/**
 * One pulse of the current-price dot, ms.
 *
 * A cross-fade between white and the brand colour rather than an on/off blink:
 * the dot is the "where am I now" anchor and a hard blink means it is absent
 * half the time. The phase comes from absolute time, so the pulse runs at the
 * same speed whatever the frame rate, and it stops under reduced-motion.
 */
const DOT_PULSE_MS = 1200;

/**
 * Where the dot's beat reaches full urgency, as a multiplier, and how much
 * faster it runs there. At M = 4 the period is 1200 / 2.5 = 480 ms.
 */
const DOT_URGENT_AT = 3;
const DOT_RATE_GAIN = 1.5;

/**
 * Dash-dot geometry for the liquidation level, px: stroke, gap, point, gap.
 *
 * The convention is a broken line — solid marks a level that *is* (the price,
 * the entry), broken marks one that would be reached (a stop, a liquidation).
 * Dash-dot rather than plain dashes because the entry line was dashed (it came off on 18 Oct 2026),
 * so the two would otherwise differ by colour alone.
 *
 * Drawn in two passes rather than by one `setLineDash`. A near-zero dash with a
 * round cap does produce a point, but a circle the width of the line carries
 * about a third of the ink of the dash beside it and reads as noticeably
 * fainter. Giving the point its own radius is the only way to make the two
 * weigh the same.
 */
/**
 * The dash is as long as the word that rides under it.
 *
 * `liq` is repeated along the barrier rather than named once in the margin, so
 * the line says what it is wherever the eye happens to land on it. The dash is
 * sized from the measured text at draw time — a hardcoded length would drift
 * the moment the label font changed.
 */
/**
 * The canvas font, Menlo first.
 *
 * Same order as `.mono` in the stylesheet and for the same reason: only Safari
 * resolves `ui-monospace`, so leading with it drew the `liq` on the barrier and
 * the price tags in one face on Safari and another on Chromium. Canvas is the
 * worse place for that to hide, because it resolves a font stack by its own
 * rules rather than the DOM's — a numeric probe through `measureText` once
 * matched nothing for exactly this reason.
 *
 * Declared once here so the three call sites cannot drift apart.
 */
const MONO = 'Menlo, ui-monospace, SFMono-Regular, monospace';

const BARRIER_LABEL = 'liq';
const BARRIER_LABEL_PX = 9;
const BARRIER_DASH_MIN = 11;
/** Clear space between a dash and the point beside it. */
const BARRIER_GAP = 5;
const BARRIER_LINE_W = 2.4;
const BARRIER_DOT_R = 1.8;

/** Range easing, ms: how fast the camera contracts, and how fast it opens up. */
const EASE_RANGE_MS = 260;
const EASE_GROW_MS = 120;

/** Clear space kept below the price dot and above it, px. Its drawn radius. */
const DOT_CLEAR_PX = 6;

type Props = {
  history: MutableRefObject<Tick[]>;
  /** Named in the accessible label, so it cannot go stale against the feed. */
  coin: string;
  /** Feed clock minus local clock, maintained by useGame. */
  clockOffset: MutableRefObject<number>;
  /**
   * A getter rather than the value. The canvas never re-renders — it paints
   * from its own animation frame — so handing it a changing prop would make
   * React reconcile it 25 times a second for nothing.
   */
  getState?: () => GameState;
  /**
   * Let the barrier off the canvas when it is far away, and mark the edge
   * instead of squashing the price to fit it.
   *
   * Behind `?edgebar=1` while it is judged — its own switch rather than a
   * room's, since a room can be promoted to the main feed and take an unjudged
   * experiment live with it. See the note where the range is computed.
   */
  edgeBarrier?: boolean;
  /**
   * UP/DOWN's trades — 4 Nov 2026: entries drawn PERPS' way, many at once, each its dot and its tag popping out of it,
   * a lost one blowing apart as a liquidated position's does. Read every frame, like `getState`.
   */
  marks?: () => readonly ChartMark[];
  /** With `marks`: how far ahead of the edge the chart reaches, so every trade's bell is on it. */
  aheadMs?: number;
  /** ARENA — 9 Nov 2026: the other players' positions in the room, each a disc with their initials at its entry. */
  avatars?: () => readonly ChartAvatar[];
  /** What the stake tag on your own entry reads, in place of the dollars — ARENA writes the share, `50%`. */
  stakeText?: () => string | null;
};

/** Another player's open position: a disc ringed in its side's colour, at the price and moment it opened. */
export type ChartAvatar = {
  key: string; tEntry: number; pxEntry: number; dir: 1 | -1; label: string; hue: number;
  /** The player's public id: their face (`avatar.ts`) is drawn in the disc. Without it, their initials. */
  seed?: string;
  /** The share of their balance staked, 0.25 to 1: written in the disc for a moment as the marker pops in. */
  frac?: number;
  /** Set once the position has closed: a liquidation blows the marker apart, a win sends a ring off it, a loss just goes. */
  result?: 'liq' | 'won' | 'lost';
  /** With `result`: what the close made or cost, `+$3,520` — it leaves the marker as the ending plays. */
  text?: string;
};

/**
 * One entry on the chart beside the engine's position. `result` set once it is settled: a lost one blows its tag
 * apart on the frame it is first seen, a won one simply goes (its flash says it). `dim` while the price is against it.
 */
export type ChartMark = {
  key: number; tEntry: number; pxEntry: number; dir: 1 | -1; text: string; dim?: boolean;
  /** The bell: where the trade's level line ends and its time line stands, coming in toward the edge. */
  endAt: number;
  result?: 'won' | 'lost' | 'push';
};

/** A chart with no engine behind it: flat, nothing pending, no signals. */
const FLAT = { position: null, liqPx: null, signals: [], pending: null, px: 0 } as unknown as GameState;

/** Redraw cap. A price line gains nothing from 60 fps. */
/**
 * Redraw rate under `prefers-reduced-motion` only. There is no cap otherwise.
 *
 * A gate of the form `now - last < FRAME_MS` does not space frames evenly — it
 * lets through the first frame past the threshold, so on a 120 Hz display, or
 * whenever another canvas holds the main thread, it lands as 2 frames, then 3,
 * then 2. Measured cost of a full redraw is ~3 ms (1.1 ms fixed plus 0.003 ms
 * a segment; the neon `shadowBlur` is free, it runs on the GPU), which fits a
 * 60 Hz budget five times over. Drawing on every vsync is both smoother and
 * cheaper than pretending to save frames.
 */
const REDUCED_FRAME_MS = 125;

/**
 * The last CHART_WINDOW_MS of price on a bare canvas.
 *
 * The main object on screen is the red barrier line: it answers the one
 * question the player asks themselves every second.
 */
export const Chart = memo(function Chart({ history, clockOffset, getState, coin, edgeBarrier, marks, aheadMs = 64_000, avatars, stakeText }: Props) {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let last = 0;
    // Eased camera state, carried between frames.
    let viewLo = 0;
    let viewHi = 0;
    /*
     * Whether the barrier is currently out of frame, kept across frames so the
     * rule can have two thresholds instead of one.
     *
     * Measured on the aggregate, one threshold flipped 1.44 times a minute at
     * 1000x — and each flip rescales the whole chart, which reads as the
     * picture redrawing itself. Two thresholds halve that to 0.86.
     *
     * **And 0.86 is where it stops**, at every rung. What is left is not
     * boundary jitter but the market genuinely crossing a barrier's worth of
     * distance, which no hysteresis can remove without lying about where the
     * barrier is. Worth knowing before this is judged: the feature trades a
     * step in the line about twice a minute for a rescale about once a
     * minute, and those are different things rather than one being strictly
     * better.
     */
    let barrierOut = false;
    let prevFrame = 0;
    /** Accumulated pulse phase for the price dot — see the draw pass. */
    let dotPhase = 0;
    /** Widest range seen during the current position — see below. */
    let held: { key: number; lo: number; hi: number } | null = null;
    /*
     * The stake tag on the entry dot, and how it blows apart on a
     * liquidation — 19 Oct 2026, asked for. `tagKey`/`tagBorn` time its pop-in;
     * `lastTag` is the tag as drawn on the previous frame, since by the frame
     * the liquidation is read the position — and its tag — is already gone.
     * `seenSeq` starts at the newest signal on the first frame, so mounting
     * over an old liquidation explodes nothing.
     */
    let tagKey = -1;
    let tagBorn = 0;
    let lastTag: StakeTag | null = null;
    let seenSeq = -1;
    let boom: Boom | null = null;
    /** The marks' pop-in times and their blasts, by key. */
    const markBorn = new Map<number, number>();
    const markDone = new Set<number>();
    /** The room's markers: when each popped in, which have played their ending, and the rings off the wins. */
    const avBorn = new Map<string, number>();
    const avDone = new Set<string>();
    let avRings: { tEntry: number; pxEntry: number; t0: number }[] = [];
    let avFloats: { x: number; y: number; t0: number; text: string; kind: 'liq' | 'won' | 'lost'; seed: number }[] = [];
    let markBooms: Boom[] = [];

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (reduced) {
        if (now - last < REDUCED_FRAME_MS) return;
        last = now;
      }

      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Frame timing first, so every exit path below is measured.
      const dt = prevFrame ? Math.min(250, now - prevFrame) : 0;
      const gap = prevFrame ? now - prevFrame : 0;
      const drawStart = performance.now();
      prevFrame = now;
      const ease = (ms: number) => (dt ? 1 - Math.exp(-dt / ms) : 1);

      const st = getState ? getState() : FLAT;
      const ms = marks ? marks() : [];
      const ticks = history.current;
      // Nothing to draw yet. The countdown overlay says what the screen is
      // doing; a `waiting for a price…` label used to sit here under it.
      if (ticks.length < 2) {
        diag.frame(gap, performance.now() - drawStart);
        return;
      }


      // The edge of the game world, from the same function the engine's
      // release loop uses — so the line, the dot and what the engine has
      // actually processed are the same instant, never a second apart.
      const newestT = ticks[ticks.length - 1].t;
      const tNow = reduced ? newestT : gameEdge(now, clockOffset.current, newestT);
      /*
       * The price dot stands further right in ARENA — 13 Nov 2026, asked for, at 70% of the width where it is half
       * everywhere else: the room's markers hang in the past and there is nothing ahead of the edge to leave room
       * for. The scale of time stays the one the half-width chart has (pixels a second), so the window simply grows
       * with the room it is given: about 41 s here where it is 30. The scale of price is still taken over
       * SCALE_WINDOW_MS, which is longer.
       */
      const edgeFrac = avatars ? 0.7 : 0.5;
      /*
       * A phone draws half the time — 15 Nov 2026, asked for: 30 s across half of a 375 px screen is about 6 px a
       * second and the line read as crumpled. Below CENTRED_FROM_PX the window behind the dot is 15 s (about 21 s in
       * ARENA, whose dot stands further right) and the price is scaled over twice that, as on a desktop. Not with
       * marks (UP/DOWN), whose phone axis lays its bells out on the 30 s it already has.
       */
      const shortPhone = w < CENTRED_FROM_PX && !marks;
      const baseMs = shortPhone ? CHART_WINDOW_MS / 2 : CHART_WINDOW_MS;
      // ARENA on a phone: 30 s behind the dot (15 Nov 2026, asked for: about 21 s was too little), the price scaled over 60.
      const windowMs = avatars ? (shortPhone ? CHART_WINDOW_MS : baseMs * (edgeFrac * w - PAD.l) / (0.5 * w - PAD.l)) : baseMs;
      const tMin = tNow - windowMs;
      // Index scan instead of filter(): this runs every frame, and allocating a
      // thousand-element array thirty times a second is pure garbage.
      let from = 0;
      while (from < ticks.length && ticks[from].t < tMin) from += 1;
      /*
       * An entry is drawn where its price is on the line (13 Nov 2026, reported: a rival's dot lay off the line, beside
       * a sharp dip). A fill takes the last quote at or before its moment — up to a quote's gap, 200 ms, older than the
       * moment itself — while the line is drawn quote to quote. At the moment the dot sat on the line's climb back out
       * of a one-quote dip, at the dip's price: 3-4 px to its right and below the line. The quote that priced it is
       * found, and when its price is the entry's the dot stands at that quote's time: on the vertex.
       */
      const snapT = (t: number, px: number): number => {
        let lo = 0, hi = ticks.length - 1, at = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (ticks[mid].t <= t) { at = mid; lo = mid + 1; } else hi = mid - 1; }
        if (at < 0) return t;
        return Math.abs(ticks[at].px - px) <= Math.abs(px) * 1e-9 ? ticks[at].t : t;
      };
      /*
       * One tick further back than the window needs, so the first segment
       * always crosses the left edge and is clipped away.
       *
       * Starting at the first tick *inside* the window puts the line's end
       * wherever that tick happens to fall. Usually that is off-canvas —
       * `PAD.l` is negative and ticks are 3-4 px apart — but a feed gap
       * straddling the edge lands it in view, and the line then visibly begins
       * in mid-air and teleports right when the tick scrolls out. Measured on
       * the shipped tapes: on-canvas in 1.5-1.7% of frames on a quiet market,
       * up to 45 px in from the edge, and never on the volatile one, which is
       * exactly the "sometimes" in the report.
       */
      if (from > 0) from -= 1;
      // The last tick at or before the edge, and the price *at* the edge,
      // interpolated between it and the next one. Having a tick on both sides
      // is the whole point of the delay: the edge price moves continuously
      // instead of stepping whenever a message lands.
      let iEnd = ticks.length - 1;
      while (iEnd > 0 && ticks[iEnd].t > tNow) iEnd -= 1;
      if (iEnd - from < 1) { diag.frame(gap, performance.now() - drawStart); return; }
      /*
       * The price at the edge, interpolated — but only across gaps shorter
       * than the delay, and that condition is the whole point.
       *
       * A gap longer than `GAME_DELAY_MS` means the edge reaches the last tick
       * before the next message has arrived, so the line gets drawn flat out
       * to the edge. Interpolating once the message lands then replaces that
       * flat stretch with a ramp — history changing shape behind the dot.
       * Measured on the shipped tapes, that happens 2.4-3.7 times a minute on
       * a quiet market: median 3 px of line rewritten, worst 44.
       *
       * Held flat instead, the picture drawn during the silence is the picture
       * that stays: flat until the next tick's timestamp, then a step onto it.
       * That is also what the feed actually says — `bbo` fires when the top of
       * book changes, so no message means no change — and the polyline below
       * draws long gaps the same way, so the live edge and the history it
       * turns into cannot disagree.
       *
       * Gaps under the delay never had the problem: the next tick is always
       * already in hand by the time the edge reaches the previous one, so the
       * interpolation only ever extends.
       */
      let edgePx = ticks[iEnd].px;
      if (iEnd + 1 < ticks.length) {
        const a = ticks[iEnd];
        const b = ticks[iEnd + 1];
        const span = b.t - a.t;
        if (span > 0 && span <= GAME_DELAY_MS) {
          const f = Math.max(0, Math.min(1, (tNow - a.t) / span));
          edgePx = a.px + (b.px - a.px) * f;
        }
      }

      const pos = st.position;
      const entryPx = pos?.pxEntry ?? null;
      // Where the position dies, from the engine: under the fee model that is
      // nearer than the barrier, and a line drawn at the barrier would show
      // twice the room the player really has.
      const barrierPx = pos ? st.liqPx : null;

      /*
       * The interpolated edge is not allowed past the barrier.
       *
       * It is drawn toward `ticks[iEnd + 1]`, which is a tick the engine has
       * not processed — its timestamp is beyond the edge. So while the price
       * is on its way across, the line reached the barrier and went through it
       * a whole inter-tick gap before the liquidation fired: 130-190 ms
       * normally and up to a second on a quiet stretch. Reported as the sound
       * arriving after the line had already crossed, and that is exactly what
       * it was.
       *
       * Clamping is honest rather than a cover-up: if the next tick is past
       * the barrier then the engine liquidates the moment it reaches it, so
       * "sitting on the barrier" is a true statement about the instant being
       * drawn, and it is the last one before the flash.
       */
      if (pos && barrierPx != null) {
        edgePx = pos.dir === 1
          ? Math.max(edgePx, barrierPx)
          : Math.min(edgePx, barrierPx);
      }

      /*
       * The scale is taken over a wider window than the one drawn.
       *
       * From the visible 30 s alone the extremes turn over twice as often, and
       * each turnover rescales the chart — which walks the barrier up and down
       * the screen while the barrier itself has not moved. A level that drifts
       * for no reason reads worse than a scale that sometimes leaves the line
       * short of the full height.
       */
      const scaleMin = tNow - (shortPhone && !avatars ? SCALE_WINDOW_MS / 2 : SCALE_WINDOW_MS);
      let scaleFrom = 0;
      while (scaleFrom < ticks.length && ticks[scaleFrom].t < scaleMin) scaleFrom += 1;

      let lo = edgePx;
      let hi = edgePx;
      for (let i = scaleFrom; i <= iEnd; i++) {
        const px = ticks[i].px;
        if (px < lo) lo = px;
        if (px > hi) hi = px;
      }

      // Only an open position pulls the barrier into frame. Reserving room for
      // it while flat squashed the price into a third of the height and made a
      // perfectly normal market look like a straight line.
      /*
       * And with `edgeBarrier` the barrier only gets in when it does not cost
       * more than the price action itself.
       *
       * The rule is that including it may at most double the height: if the
       * barrier sits further from the price than the price has travelled, it
       * is buying a line at the cost of every other line. At 1000x on a quiet
       * market that trade is absurd — the frame is 193 price steps and five
       * seconds of market covers 1.1% of it — and it buys nothing, because a
       * barrier that far away is a barrier the position is in no danger of
       * reaching. What replaces it is a marker at the edge, below.
       */
      const priceLo = lo;
      const priceHi = hi;
      let barrierOff = 0;
      for (const v of [entryPx, barrierPx]) {
        if (v == null) continue;
        lo = Math.min(lo, v);
        hi = Math.max(hi, v);
      }
      for (const m of ms) {
        if (m.result || m.tEntry < tMin) continue;
        lo = Math.min(lo, m.pxEntry);
        hi = Math.max(hi, m.pxEntry);
      }
      if (edgeBarrier && barrierPx != null) {
        const span = Math.max(priceHi - priceLo, st.px * 1e-6);
        const above = barrierPx > priceHi;
        const dist = above ? barrierPx - priceHi : priceLo - barrierPx;
        /*
         * Two thresholds, not one. It leaves at a barrier's worth of distance
         * and only comes back at 0.6 of it, so the market has to move
         * decisively before the frame changes its mind.
         */
        barrierOut = barrierOut ? dist > span * 0.6 : dist > span;
        if (barrierOut) {
          barrierOff = above ? 1 : -1;
          if (above) hi = Math.max(priceHi, entryPx ?? priceHi);
          else lo = Math.min(priceLo, entryPx ?? priceLo);
        }
      } else {
        barrierOut = false;
      }
      /*
       * A percentage margin on the extremes, and that is the whole rule.
       *
       * Autoscale to what is on screen is what every trading chart does and
       * what a trader reads without thinking. Several cleverer schemes were
       * tried here — a floor measured in barriers, a barrier's worth of
       * clearance reserved around the price, a sticky frame with hysteresis,
       * a range frozen for the life of a position — and each fixed the case it
       * was aimed at while making the chart behave in some way no other chart
       * behaves. Standard wins.
       */
      const pad = (hi - lo) * RANGE_PAD || st.px * 1e-4;
      lo -= pad;
      hi += pad;

      /*
       * A position may zoom out, never in.
       *
       * The scale is what the entry and liquidation lines are drawn against,
       * so shrinking it during a trade walks two levels that have not moved up
       * and down the screen. Growing it does not: a price running into profit
       * has to be admitted, and the alternative is losing the dot off the top.
       *
       * It is seeded from the eased view rather than from a freshly computed
       * range, so opening a position costs no jump — what was on screen stays
       * on screen.
       */
      if (pos) {
        if (!held || held.key !== pos.tEntry) {
          held = { key: pos.tEntry, lo: viewLo || lo, hi: viewHi || hi };
        }
        held.lo = Math.min(held.lo, lo);
        held.hi = Math.max(held.hi, hi);
        lo = held.lo;
        hi = held.hi;
      } else {
        held = null;
      }

      /*
       * The range eases in both directions — growth just faster than shrink.
       *
       * Growth used to snap: `viewLo = Math.min(viewLo, lo)`, so the instant a
       * new extreme appeared the whole line was re-laid-out in one frame. At
       * p99 the camera moves 0.58 px a frame, so 99% of the time this is a
       * still picture — and then, three to five times a minute, everything
       * moves at once by up to 88 px. Reported as the lines sometimes
       * redrawing themselves, and that is exactly what it is.
       *
       * The snap was there for a reason: easing growth at the same rate as
       * shrink let a hard impulse outrun the range, and the price mapped off
       * the canvas — measured, 35 frames out of 40 with the dot gone, worst
       * case 653 px above the top. So growth is eased at a much shorter time
       * constant and a hard clamp keeps the live price on the canvas whatever
       * happens. The clamp still fires on a genuine leap; it just no longer
       * fires for every ordinary new extreme.
       *
       * Measured over the shipped tapes, single-frame displacement of a fixed
       * price level:
       *
       * | growth | jumps > 2 px | jumps > 5 px | worst |
       * |---|---:|---:|---:|
       * | snapped | 6.2-10.1/min | 3.6-5.0/min | 66-88 px |
       * | tau 60 | 6.2-12.9 | 1.0-2.2 | 50-69 px |
       * | **tau 120** | **2.9-8.0** | **0.7-1.6** | **50-69 px** |
       * | tau 260 | 1.7-5.2 | 0.9-1.8 | 50-69 px |
       *
       * 120 ms is the floor of the "> 5 px" column, which is the one that
       * reads as a redraw. Longer trims the small moves further and starts
       * letting the big ones back in, because the clamp has to do more of the
       * work.
       */
      if (!viewLo || reduced) {
        viewLo = lo;
        viewHi = hi;
      } else {
        const grow = ease(EASE_GROW_MS);
        const shrink = ease(EASE_RANGE_MS);
        viewLo += (lo - viewLo) * (lo < viewLo ? grow : shrink);
        viewHi += (hi - viewHi) * (hi > viewHi ? grow : shrink);
        // Whatever the easing is doing, the whole dot is on the canvas — its
        // own radius clear of the edge, not just its centre.
        const keep = (viewHi - viewLo) * (DOT_CLEAR_PX / yInner(h));
        if (edgePx > viewHi - keep) viewHi = edgePx + keep;
        if (edgePx < viewLo + keep) viewLo = edgePx - keep;
      }
      lo = viewLo;
      hi = viewHi;

      // Same points, narrower scale: the window still holds CHART_WINDOW_MS. A phone too, since 4 Nov 2026 (asked
      // for): the price dot stands mid-screen on every width, as it does on a desktop, with its level line out to the tag.
      const phone = w < CENTRED_FROM_PX;
      const centred = true;
      /*
       * With marks on a phone — UP/DOWN, 4 Nov 2026, asked for — the axis runs on past the edge in the same scale:
       * the 30 s drawn behind it and 30 s ahead of it up to the price tag, so a bell is a moment on one time line and
       * comes in at the speed the history scrolls away. Bells further out than that wait in the strip from the tag
       * to the screen's right edge, edging along it, and come onto the axis with 30 s to go. On a desktop the edge
       * stays mid-screen and the room right of it holds the whole of `aheadMs`.
       */
      const tagLeft = w - PAD.r + 6;
      const phoneAxis = phone && !!marks;
      const plotRight = w * edgeFrac;
      const x = (t: number) => PAD.l + ((t - tMin) / windowMs) * (plotRight - PAD.l);
      const xAhead = (t: number) => {
        const dt = Math.max(0, t - tNow);
        if (!phoneAxis) return plotRight + Math.min(1, dt / aheadMs) * (w - PAD.r - 10 - plotRight);
        if (dt <= CHART_WINDOW_MS) return plotRight + (dt / CHART_WINDOW_MS) * (tagLeft - plotRight);
        return tagLeft + Math.min(1, (dt - CHART_WINDOW_MS) / Math.max(1, aheadMs - CHART_WINDOW_MS)) * (w - 3 - tagLeft);
      };
      // The plot uses the whole canvas and is free to run over the floor —
      // the grid is scenery, and clipping the price above it wasted the room
      // the line actually needs.
      /*
       * The margin is in pixels, not in price.
       *
       * The range used to be padded by 22% on each side, which left the data
       * occupying about 69% of the height: with a position open the barrier —
       * the lowest thing in range — sat some 60 px off the bottom however tall
       * the chart was, and the line looked as though it were rescaling early
       * rather than descending. A fixed inset puts the extremes exactly this
       * far from the edge at any range, which is a promise that can be read
       * off the screen.
       */
      const inner = yInner(h);
      const y = (px: number) =>
        PAD.t + (1 - (px - lo) / (hi - lo)) * inner;

      // Labels in the right margin overlap easily: the barrier and the price
      // nearly coincide exactly when looking at them matters most.
      const takenY: number[] = [];
      // Tags keep their own margin: the plot may run to the canvas edge but a
      // 17 px tag centred there would be half cut off.
      const clampY = (want: number) => Math.max(11, Math.min(h - 11, want));
      const freeY = (want: number) => {
        let yy = clampY(want);
        for (let guard = 0; guard < 8; guard++) {
          const hit = takenY.find((t) => Math.abs(t - yy) < 12);
          if (hit === undefined) break;
          yy = yy <= hit ? hit - 12 : hit + 12;
        }
        takenY.push(yy);
        return yy;
      };

      // Price, decimated at device-pixel resolution.
      //
      // The old rule dropped points interior to a flat run by comparing prices
      // with `===`. That was written for the plain mid, where 79.9% of ticks
      // repeated the previous price; the microprice repeats *none* of them, so
      // the test stopped matching anything and every tick became a segment.
      //
      // Rounding to the pixel grid instead is lossless by construction — a
      // point landing on a pixel already occupied cannot draw anything new —
      // and it does not care which price definition the feed produces.
      //
      /*
       * Two paths, split at the entry: white before it, the trade's colour
       * after.
       *
       * Colouring the whole line was the first attempt and it says something
       * untrue — the price before the entry was not a position, and repainting
       * it green on the click makes the chart claim otherwise. Split, the
       * colour marks exactly the stretch the player is exposed to, and where
       * it changes *is* the entry.
       *
       * The split vertex is the entry itself, not the nearest tick:
       * `pos.pxEntry` at `pos.tEntry` is a price the engine recorded, so the
       * two paths meet on it exactly and the seam lands under the entry
       * marker rather than up to a tick away from it.
       *
       * Built in one pass with no array: the chart's loops are deliberately
       * allocation-free, and collecting points to slice afterwards would put a
       * few hundred objects a frame back into the bin the `filter()` came out
       * of.
       */
      // UP/DOWN's line stays white whatever is open: only an engine position colours it.
      const splitDir = pos ? pos.dir : null;
      const entryT = pos ? pos.tEntry : Infinity;
      const entryAt = pos ? pos.pxEntry : 0;
      const pre = new Path2D();
      const post = new Path2D();
      let cur = ticks[from].t >= entryT ? post : pre;
      cur.moveTo(x(ticks[from].t), y(ticks[from].px));
      /** Close `pre` on the entry vertex and open `post` from it. */
      const splitHere = () => {
        if (cur !== pre || splitDir === null) return;
        const ex = x(entryT);
        const ey = y(entryAt);
        pre.lineTo(ex, ey);
        post.moveTo(ex, ey);
        cur = post;
      };
      let lastPx = -1;
      let lastPy = -1;
      for (let i = from + 1; i <= iEnd; i++) {
        const cx = x(ticks[i].t);
        const cy = y(ticks[i].px);
        const rx = Math.round(cx * dpr);
        const ry = Math.round(cy * dpr);
        // Always keep the newest tick: the dot is drawn on it.
        if (rx === lastPx && ry === lastPy && i < iEnd) continue;
        lastPx = rx;
        lastPy = ry;
        if (ticks[i].t >= entryT) splitHere();
        // A gap longer than the delay is drawn as a hold and then a step,
        // never as a ramp — that is what was on screen while it happened, and
        // redrawing it as a ramp afterwards is history changing shape. Matches
        // the edge rule above.
        if (ticks[i].t - ticks[i - 1].t > GAME_DELAY_MS) {
          cur.lineTo(cx, y(ticks[i - 1].px));
        }
        cur.lineTo(cx, cy);
      }
      // A position opened since the last tick still splits: the entry is
      // behind the edge even when no tick has landed on it yet.
      if (entryT <= tNow) splitHere();
      // Ends exactly at the dot. Not a guess: both surrounding ticks are known.
      cur.lineTo(x(tNow), y(edgePx));

      /*
       * A bare line, and the measurements are why. Over 300 segments on an
       * 824x732 @2x canvas, marginal cost per draw:
       *
       * | | ms |
       * |---|---:|
       * | **bare stroke, no shadow** | **2.6** |
       * | stacked translucent widths + white core | 8.2 |
       * | one coloured stroke + blur — the original pink line | 9.9 |
       * | wide coloured stroke + blur, then white core | 12.7 |
       *
       * A shadow is a flat 7.3 ms whatever its radius — 6, 14 and 28 px all
       * measure the same — so dropping it is most of the cost of the chart.
       * The colour itself is free: white, mint and ours all measure 2.46-2.59,
       * which is run-to-run noise.
       *
       * The two rejected versions were built and looked at, not guessed at.
       * The blurred pair is a real neon and the most expensive thing on the
       * canvas; the stacked strokes are cheaper than the pink line ever was
       * but read as a band drawn around the line rather than light coming off
       * it, at every alpha tried.
       */
      ctx.save();
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowBlur = 0;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = PRICE_LINE;
      ctx.stroke(pre);
      if (splitDir !== null) {
        ctx.strokeStyle = splitDir === 1 ? MINT : BRAND;
        ctx.stroke(post);
      } else {
        ctx.stroke(post);
      }
      ctx.restore();

      // The entry is a dot where the position opened, and nothing else: the
      // dashed level line and its price tag came off on 18 Oct 2026, on the
      // owner's call — the coloured run of the price line already starts there.
      if (entryPx != null && pos) {
        // The marker takes the trade's colour — mint for LONG, ours for SHORT
        // — while the level line stays muted. The line is a level; the dot is
        // the decision, and it is the one that should say which way it went.
        ctx.fillStyle = pos.dir === 1 ? MINT : BRAND;
        ctx.beginPath();
        ctx.arc(x(snapT(pos.tEntry, entryPx)), y(entryPx), 3, 0, Math.PI * 2);
        ctx.fill();
      }


      /*
       * The barrier is off the top or the bottom, so it is a marker rather
       * than a line: a chevron pointing the way and the price it sits at, in
       * the same red the line would have been. Nothing is hidden — the number
       * a player wants from the barrier is where it is, and that is on the
       * tag. How close they are is the exit bar's job and always was.
       */
      if (barrierOff !== 0 && barrierPx != null) {
        // The plot band, not the canvas: `y()` maps prices into `inner`, and
        // below it is the grid floor's scenery rather than price space.
        const edgeY = barrierOff > 0 ? PAD.t + 11 : PAD.t + inner - 11;
        ctx.save();
        ctx.strokeStyle = BRAND;
        ctx.lineWidth = 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.globalAlpha = 0.85;
        const cx = w - PAD.r - 14;
        const dy = barrierOff > 0 ? -5 : 5;
        ctx.beginPath();
        ctx.moveTo(cx - 6, edgeY - dy);
        ctx.lineTo(cx, edgeY + dy);
        ctx.lineTo(cx + 6, edgeY - dy);
        ctx.stroke();
        ctx.restore();
        priceTag(ctx, w - PAD.r + 6, freeY(edgeY), fmtPx(barrierPx), BRAND);
      }

      // the barrier — the most important thing on screen
      if (barrierPx != null && barrierOff === 0) {
        const yy = y(barrierPx);
        // Dash-dot, and no shaded zone behind it. The fill covered a third of
        // the chart in the brand colour, which is also the colour of the price
        // line, so the line it mattered most to read was the one thing
        // competing with its own background.
        ctx.save();
        ctx.strokeStyle = BRAND;
        ctx.fillStyle = BRAND;
        ctx.lineWidth = BARRIER_LINE_W;
        ctx.lineCap = 'round';
        ctx.shadowColor = BRAND;
        ctx.shadowBlur = reduced ? 0 : 12;
        const right = w - PAD.r;
        // One repeat is dash, gap, point, gap — so the point sits centred
        // between two dashes and the spacing reads even on both sides of it.
        ctx.font = `700 ${BARRIER_LABEL_PX}px ${MONO}`;
        const labelW = ctx.measureText(BARRIER_LABEL).width;
        const dashLen = Math.max(BARRIER_DASH_MIN, labelW + 6);
        const period = dashLen + BARRIER_GAP * 2 + BARRIER_DOT_R * 2;
        ctx.beginPath();
        for (let px = PAD.l; px < right; px += period) {
          ctx.moveTo(px, yy);
          ctx.lineTo(Math.min(px + dashLen, right), yy);
        }
        ctx.stroke();
        const firstDot = PAD.l + dashLen + BARRIER_GAP + BARRIER_DOT_R;
        ctx.beginPath();
        for (let px = firstDot; px < right; px += period) {
          ctx.moveTo(px + BARRIER_DOT_R, yy);
          ctx.arc(px, yy, BARRIER_DOT_R, 0, Math.PI * 2);
        }
        ctx.fill();

        // Under the line for a long, over it for a short — always on the side
        // the price would have to travel to reach it, so the word sits in the
        // dead space rather than over the chart.
        ctx.shadowBlur = 0;
        ctx.textBaseline = 'middle';
        const labelY = yy + (pos!.dir === 1 ? BARRIER_LABEL_PX : -BARRIER_LABEL_PX);
        for (let px = PAD.l; px + dashLen <= right; px += period) {
          ctx.fillText(BARRIER_LABEL, px + (dashLen - labelW) / 2, labelY);
        }
        ctx.restore();
        // The price, not a word. Each tag is the colour of its own line, so
        // nothing has to be labelled; and the number the player wants from the
        // barrier is where it is, which the word never said.
        priceTag(ctx, w - PAD.r + 6, freeY(yy), fmtPx(barrierPx), BRAND);
      }


      /*
       * The stake, on a tag in the trade's colour the size of the price tags
       * in the margin, pointing at the entry dot like a callout — on the
       * liquidation's side of it (under a LONG, over a SHORT), away from where
       * a winning line goes. It grows out of the dot when the position fills
       * and rides the entry as the chart scrolls.
       *
       * Drawn after the liquidation line, which otherwise runs straight
       * through the figure — the line sits 1 bp from the entry, about where
       * the tag hangs — and kept left of the margin's price tags: a position
       * opens at the right edge, so its tag would otherwise sit on them.
       */
      const tagRight = w - PAD.r + 1;
      if (seenSeq < 0) seenSeq = st.signals.reduce((m, sg) => Math.max(m, sg.seq), 0);
      for (const sg of st.signals) {
        if (sg.seq <= seenSeq) continue;
        seenSeq = sg.seq;
        if (sg.kind === 'liquidated' && lastTag && !reduced) {
          const cx = x(lastTag.tEntry);
          if (cx > -40 && cx < w + 40) boom = makeBoom(lastTag, now);
        }
      }
      if (pos && entryPx != null) {
        /*
         * The tag pops in once per position (13 Nov 2026, reported: it seemed to be placed twice). In ARENA the screen
         * opens a position at once and the relay's answer then replaces it with its own, filled a few hundred ms from
         * the screen's guess — a new `tEntry`, which made this a new position. An entry within `SAME_ENTRY_MS` of the
         * one on show is the same position come back from the relay; two real entries are further apart than that
         * (the cooldown alone is 4 s).
         */
        if (tagKey < 0 || Math.abs(tagKey - pos.tEntry) > SAME_ENTRY_MS) tagBorn = now;
        tagKey = pos.tEntry;
        lastTag = {
          tEntry: snapT(pos.tEntry, entryPx), pxEntry: entryPx, dir: pos.dir,
          text: stakeText?.() ?? `$${Math.round(pos.stake).toLocaleString('en-US')}`,
          colour: pos.dir === 1 ? MINT : BRAND,
        };
        const k = reduced ? 1 : Math.min(1, (now - tagBorn) / TAG_POP_MS);
        drawStakeTag(ctx, x(snapT(pos.tEntry, entryPx)), y(entryPx), lastTag, popScale(k), tagRight);
      } else {
        lastTag = null;
      }
      if (boom) {
        const e = now - boom.t0;
        if (e > BOOM_MS) boom = null;
        else drawBoom(ctx, boom, e, x(boom.tag.tEntry), y(boom.tag.pxEntry), tagRight);
      }
      for (const m of ms) {
        const colour = m.dir === 1 ? MINT : BRAND;
        if (m.result) {
          if (markDone.has(m.key)) continue;
          markDone.add(m.key);
          markBorn.delete(m.key);
          const cx = x(m.tEntry);
          if (m.result === 'lost' && !reduced && cx > -40 && cx < w + 40) {
            markBooms.push(makeBoom({ tEntry: m.tEntry, pxEntry: m.pxEntry, dir: m.dir, text: m.text, colour }, now));
          }
          continue;
        }
        let born = markBorn.get(m.key);
        if (born === undefined) { born = now; markBorn.set(m.key, born); }
        const ex = x(m.tEntry), ey = y(m.pxEntry);
        const bx = xAhead(m.endAt);
        const grow = reduced ? 1 : Math.min(1, (now - born) / TAG_POP_MS);
        ctx.save();
        // The level, from the entry out to the bell: solid while the price is on its side, dashed while not. It
        // runs out of the dot as the tag pops.
        ctx.strokeStyle = colour; ctx.lineWidth = m.dim ? 0.8 : 1.1; ctx.globalAlpha = m.dim ? 0.45 : 0.95;
        if (m.dim) ctx.setLineDash([4, 4]); // solid while the price is on its side, dashed while not
        ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex + (bx - ex) * grow, ey); ctx.stroke();
        ctx.setLineDash([]);
        // The bell, a line in its colour that comes in toward the dot: drawn as the level is — the same width, solid
        // or dashed with it — its seconds left over it and the trade's triangle under it.
        // The triangle under it, drawn as a shape so it is centred on the line exactly (a glyph's own bearings set the
        // text one a pixel or two left of it).
        // The seconds and the line start under the page's corners — the mark and LIQ on the left, the balance on the
        // right, both drawn over the canvas's top — or a bell near either edge runs into them (4 Nov 2026, reported).
        const head = Math.max(0, 52 - canvas.getBoundingClientRect().top);
        const top = PAD.t + head + 14, foot = PAD.t + inner - 14;
        const lx = Math.round(bx) + 0.5;
        ctx.globalAlpha = (m.dim ? 0.45 : 0.95) * grow;
        if (m.dim) ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(lx, top); ctx.lineTo(lx, foot); ctx.stroke();
        ctx.setLineDash([]);
        // The seconds left in CANDLES' own grey, as its forming candle counts down.
        ctx.globalAlpha = grow; ctx.fillStyle = 'rgba(231,214,214,.5)'; ctx.font = `10px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        // Kept on screen for a bell waiting at the right edge.
        ctx.fillText(`${Math.max(0, Math.ceil((m.endAt - tNow) / 1000))}`, Math.min(bx, w - 9), PAD.t + head + 7);
        // The triangle bright or dim with its lines.
        ctx.globalAlpha = (m.dim ? 0.45 : 0.95) * grow; ctx.fillStyle = colour;
        const ty = foot + 8, th = 3.5, tw = 4;
        ctx.beginPath();
        if (m.dir === 1) { ctx.moveTo(lx, ty - th); ctx.lineTo(lx + tw, ty + th); ctx.lineTo(lx - tw, ty + th); }
        else { ctx.moveTo(lx, ty + th); ctx.lineTo(lx + tw, ty - th); ctx.lineTo(lx - tw, ty - th); }
        ctx.closePath(); ctx.fill();
        ctx.restore();
        ctx.fillStyle = colour;
        ctx.beginPath(); ctx.arc(ex, ey, 3, 0, Math.PI * 2); ctx.fill();
        const k = reduced ? 1 : Math.min(1, (now - born) / TAG_POP_MS);
        ctx.save();
        if (m.dim) ctx.globalAlpha = 0.55;
        drawStakeTag(ctx, ex, ey, { tEntry: m.tEntry, pxEntry: m.pxEntry, dir: m.dir, text: m.text, colour }, popScale(k), tagRight);
        ctx.restore();
      }
      if (markBooms.length) {
        markBooms = markBooms.filter((b) => now - b.t0 <= BOOM_MS);
        for (const b of markBooms) {
          // A rival's marker is held inside the plot as the live one is, so its ending blows up where it stood.
          if (b.disc) {
            drawBoom(ctx, b, now - b.t0, Math.max(PAD.l + 14, Math.min(x(tNow) - 4, x(b.tag.tEntry))),
              Math.max(PAD.t + 30, Math.min(PAD.t + inner - 30, y(b.tag.pxEntry))), tagRight);
          } else drawBoom(ctx, b, now - b.t0, x(b.tag.tEntry), y(b.tag.pxEntry), tagRight);
        }
      }
      if (markDone.size > 200) markDone.clear();

      /*
       * The room's other positions — ARENA, 9 Nov 2026. A dot in its side's colour stands on the entry price, as your
       * own does, and the player's disc hangs off it: under it for a LONG, over it for a SHORT, so it
       * never covers the price itself. A faint dotted level runs from the entry to the price now. Pinned inside the
       * plot when the entry has scrolled off.
       */
      if (avatars) {
        for (const a of avatars()) {
          const colour = a.dir === 1 ? MINT : BRAND;
          const te = snapT(a.tEntry, a.pxEntry);
          const ax = Math.max(PAD.l + 14, Math.min(x(tNow) - 4, x(te)));
          const ay = Math.max(PAD.t + 30, Math.min(PAD.t + inner - 30, y(a.pxEntry)));
          if (a.result) {
            // The ending plays once, on the frame the close is first seen; then the marker is gone.
            if (!avDone.has(a.key)) {
              avDone.add(a.key);
              avBorn.delete(a.key);
              if (!reduced && a.result === 'liq') markBooms.push(makeBoom({ tEntry: te, pxEntry: a.pxEntry, dir: a.dir, text: a.label, colour }, now, true));
              else if (!reduced && a.result === 'won') avRings.push({ tEntry: a.tEntry, pxEntry: a.pxEntry, t0: now });
              if (!reduced && a.text) {
                let seed = 7;
                for (let i = 0; i < a.key.length; i++) seed = (seed * 31 + a.key.charCodeAt(i)) >>> 0;
                avFloats.push({ x: ax, y: a.dir === 1 ? ay + AV_OFFSET : ay - AV_OFFSET, t0: now, text: a.text, kind: a.result, seed });
              }
            }
            continue;
          }
          // A new position pops in with the stake tag's own overshoot.
          let born = avBorn.get(a.key);
          if (born === undefined) { born = now; avBorn.set(a.key, now); }
          const sc = reduced ? 1 : popScale(Math.min(1, (now - born) / TAG_POP_MS));
          // No dotted level from their entry to the price (13 Nov 2026, asked for): the dot and its disc say enough.
          ctx.save();
          ctx.translate(ax, ay); ctx.scale(sc, sc); ctx.translate(-ax, -ay);
          // The entry: a dot in the side's colour, as your own entry is (a triangle until 10 Nov 2026, asked for).
          ctx.fillStyle = colour;
          ctx.beginPath(); ctx.arc(ax, ay, 3, 0, Math.PI * 2); ctx.fill();
          // The pointer, the shape of the one on your own stake tag (13 Nov 2026, asked for): a triangle in their side's
          // colour with its tip on the entry dot, under a LONG's and over a SHORT's, and the disc hangs off its base.
          const d = a.dir;
          ctx.fillStyle = colour;
          ctx.beginPath();
          ctx.moveTo(ax, ay + d * TAG_GAP);
          ctx.lineTo(ax - 4.5, ay + d * (AV_OFFSET - 9));
          ctx.lineTo(ax + 4.5, ay + d * (AV_OFFSET - 9));
          ctx.closePath();
          ctx.fill();
          const cy = ay + d * AV_OFFSET;
          ctx.fillStyle = `hsl(${a.hue} 40% 20%)`;
          ctx.beginPath(); ctx.arc(ax, cy, 10, 0, Math.PI * 2); ctx.fill();
          if (a.seed) {
            // The player's face, bot or person alike (10 Nov 2026), clipped to the disc.
            ctx.save();
            ctx.clip();
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(avatarCanvas(a.seed), ax - 10, cy - 10, 20, 20);
            ctx.restore();
            ctx.beginPath(); ctx.arc(ax, cy, 10, 0, Math.PI * 2);
          }
          ctx.lineWidth = 2; ctx.strokeStyle = colour; ctx.stroke();
          /*
           * What share of their balance this is, written in the disc itself (13 Nov 2026, asked for, in place of a ring
           * of quarters round it): as the marker pops in, the disc is filled in the side's colour with the share on it
           * — 25, 50, 75 or 100% — which flashes for about half a second and is gone in a quick fade, leaving the ordinary face (it held 1.3 s and faded over 0.9 s until it was asked for faster).
           */
          if (a.frac) {
            const age = now - born;
            if (age < SHARE_MS) {
              const k = age < SHARE_HOLD_MS ? 1 : 1 - (age - SHARE_HOLD_MS) / (SHARE_MS - SHARE_HOLD_MS);
              const al = k * k * (3 - 2 * k);
              const txt = a.frac >= 1 ? 'MAX' : `${Math.round(a.frac * 100)}%`;
              ctx.globalAlpha = 0.92 * al;
              ctx.fillStyle = colour;
              ctx.beginPath(); ctx.arc(ax, cy, 10, 0, Math.PI * 2); ctx.fill();
              ctx.globalAlpha = al;
              ctx.fillStyle = '#12090a';
              ctx.font = `bold ${txt.length > 3 ? 8 : 10}px ${MONO}`;
              ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
              ctx.fillText(txt, ax, cy + 0.5);
              ctx.globalAlpha = 1;
              ctx.beginPath(); ctx.arc(ax, cy, 10, 0, Math.PI * 2);
            }
          }
          if (!a.seed) {
            ctx.fillStyle = '#fff';
            ctx.font = `bold 8px ${MONO}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            ctx.fillText(a.label, ax, cy + 0.5);
          }
          ctx.restore();
        }
        // A win's ring: off the entry in mint, opening and fading over 0.7 s.
        if (avRings.length) {
          avRings = avRings.filter((g) => now - g.t0 <= 700);
          for (const g of avRings) {
            const e = (now - g.t0) / 700;
            ctx.save();
            ctx.globalAlpha = 1 - e;
            ctx.strokeStyle = MINT;
            ctx.lineWidth = 2.5 * (1 - e) + 0.5;
            ctx.shadowColor = MINT; ctx.shadowBlur = 10;
            ctx.beginPath(); ctx.arc(x(snapT(g.tEntry, g.pxEntry)), y(g.pxEntry), 8 + 26 * (1 - (1 - e) * (1 - e)), 0, Math.PI * 2); ctx.stroke();
            ctx.restore();
          }
        }
        /*
         * What a close made or cost, leaving the marker — 10 Nov 2026, asked for: the others' wins shown as your own
         * is. A win's figure pops out in mint and rises, with sparks thrown off the disc; a liquidation's and a loss's
         * sink, in ours and in grey. Up is money kept, down is money gone, as in the flash. Closed form from the
         * moment it began, nothing allocated a frame, and no shadow: an outline keeps the figure readable on the line.
         */
        if (avFloats.length) {
          avFloats = avFloats.filter((f) => now - f.t0 <= FLOAT_MS);
          for (const f of avFloats) {
            const age = now - f.t0;
            const e = age / FLOAT_MS;
            const won = f.kind === 'won';
            if (won) {
              ctx.save();
              ctx.lineCap = 'round';
              for (let i = 0; i < 22; i++) {
                const r1 = frac01(f.seed + i * 12.9898), r2 = frac01(f.seed + i * 78.233), r3 = frac01(f.seed + i * 37.719);
                const life = 380 + r3 * 520;
                if (age > life) continue;
                const ts = age / 1000;
                const ang = r1 * Math.PI * 2;
                const sp = 70 + r2 * 150;
                const vx = Math.cos(ang) * sp, vy = Math.sin(ang) * sp - 40;
                const k = 1 - 0.45 * (age / life);
                const sx = f.x + vx * ts * k, sy = f.y + vy * ts * k + 170 * ts * ts;
                const tail = 0.03;
                ctx.globalAlpha = 1 - age / life;
                ctx.strokeStyle = i % 4 === 0 ? '#ffffff' : MINT;
                ctx.lineWidth = 1.6;
                ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(sx - vx * tail, sy - (vy + 340 * ts) * tail); ctx.stroke();
              }
              ctx.restore();
            }
            const travel = (1 - Math.pow(1 - e, 3)) * (won ? -46 : f.kind === 'liq' ? 34 : 24);
            const sc = popScale(Math.min(1, age / TAG_POP_MS));
            ctx.save();
            ctx.globalAlpha = e < 0.6 ? 1 : 1 - (e - 0.6) / 0.4;
            ctx.font = `bold ${won ? 16 : f.kind === 'liq' ? 13 : 11}px ${MONO}`;
            ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
            const half = ctx.measureText(f.text).width / 2 + 6;
            const fx = Math.max(half, Math.min(w - PAD.r - half, f.x));
            const fy = f.y + (won ? -20 : 20) + travel;
            ctx.translate(fx, fy); ctx.scale(sc, sc);
            // No dark outline round the figure (13 Nov 2026, asked for): just the figure in its colour.
            ctx.fillStyle = won ? MINT : f.kind === 'liq' ? BRAND : 'rgba(231, 214, 214, .75)';
            ctx.fillText(f.text, 0, 0);
            ctx.restore();
          }
        }
        if (avDone.size > 500) avDone.clear();
        if (avBorn.size > 500) avBorn.clear();
      }

      // The level line: spans the full width at the current price and rides up
      // and down with it. Besides the dot it is the only white on screen, so
      // the eye lands on "where am I now" before anything else.
      // The level line from the price into its tag, on every width now that the dot stands mid-screen.
      if (centred) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.lineWidth = 1.2;
        ctx.shadowColor = 'rgba(255, 255, 255, 0.5)';
        ctx.shadowBlur = reduced ? 0 : 8;
        ctx.beginPath();
        ctx.moveTo(0, y(edgePx));
        ctx.lineTo(w - PAD.r, y(edgePx));
        ctx.stroke();
        ctx.restore();
      }

      /*
       * The current-price dot: the one thing on the chart that says what the
       * position is doing without being read.
       *
       * Flat, it simply breathes white — no colour, because there is nothing
       * to say yet. With a position it beats in the trade's colour, mint for
       * LONG and ours for SHORT, so direction is legible from the dot alone.
       *
       * Profit only ever *adds*: the beat quickens and deepens as the
       * multiplier climbs, and never slows below the resting rate. A dot that
       * calmed down when a trade went well would be saying the opposite of
       * what is happening.
       *
       * The phase is accumulated rather than taken from `now % period`.
       * Sampling absolute time is right at a fixed rate and wrong the moment
       * the rate moves: the same instant maps to a different phase and the
       * pulse jumps instead of speeding up. Integrating `dt / period` is
       * continuous under a changing period and frame-rate independent, which
       * is the same reason the exit bar quantises its rate into bands rather
       * than restyling a CSS animation every frame.
       */
      // From the press, not the fill: an open in flight already colours the
      // dot, so the chart answers the click in the same frame the sound does.
      const side = pos?.dir ?? (st.pending?.kind === 'open' ? st.pending.dir : null);
      const dotColour = side ? (side === 1 ? MINT : BRAND) : null;
      const urge = pos ? Math.min(1, Math.max(0, (pos.m - 1) / DOT_URGENT_AT)) : 0;
      dotPhase += (dt || 16) / (DOT_PULSE_MS / (1 + DOT_RATE_GAIN * urge));
      const wave = 0.5 - 0.5 * Math.cos(2 * Math.PI * dotPhase);
      const beat = reduced ? 0 : wave * (dotColour ? 0.72 + 0.28 * urge : 0.45);
      ctx.save();
      ctx.shadowColor = dotColour ?? PRICE_LINE;
      ctx.shadowBlur = reduced ? 0 : 12 + 10 * beat;
      ctx.fillStyle = dotColour ? mix('#ffffff', dotColour, beat) : PRICE_LINE;
      ctx.beginPath();
      ctx.arc(x(tNow), y(edgePx), 3.5 + 0.8 * beat, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      // Last, at its exact level and without claiming a slot: it is the tag
      // that matters and it is allowed to ride over the other two rather than
      // being nudged off the price it reports. `freeY` still keeps entry and
      // barrier apart from each other.
      priceTag(ctx, w - PAD.r + 6, clampY(y(edgePx)), fmtPx(edgePx));
      diag.frame(gap, performance.now() - drawStart);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [history, getState, marks, aheadMs, reduced, avatars, stakeText]);

  return (
    <canvas
      className="chart"
      ref={ref}
      aria-label={`${coin} price chart with the entry and liquidation lines`}
    />
  );
});

type StakeTag = { tEntry: number; pxEntry: number; dir: 1 | -1; text: string; colour: string };
type Bit = { dx: number; dy: number; vx: number; vy: number; w: number; h: number; spin: number; spark: boolean };
/** `disc`: a rival's marker blowing apart, centred on its disc (13 Nov 2026) — no stake tag to flash white, since they have none. */
type Boom = { t0: number; tag: StakeTag; bits: Bit[]; disc?: boolean };

/** From the entry dot to the tag's centre, on the liquidation's side. */
const TAG_OFFSET = 18;
/** The tag, at the price tags' size, and the pointer from it to the dot. */
const TAG_H = 17;
const TAG_PAD_X = 6;
/** How far a rival's disc hangs from its entry dot: the pointer's length and the disc's radius past it. */
const AV_OFFSET = 21;
const TAG_GAP = 4.5; // the pointer stops this short of the dot's centre
const TAG_POP_MS = 220;
/** Entries this close are one position, seen first on screen and then as the relay filled it. */
const SAME_ENTRY_MS = 2_500;
/** How long a rival's share stands in its disc as it pops in, and how much of that it holds before it fades. */
const SHARE_MS = 900;
const SHARE_HOLD_MS = 650;
/** How long a rival's result stays on the chart, rising or sinking off its marker. */
const FLOAT_MS = 1500;
/** A number in [0, 1) from a seed, the same every frame. */
function frac01(n: number): number {
  const v = Math.sin(n) * 43758.5453;
  return v - Math.floor(v);
}
/** The flash before it breaks, and the whole effect. */
const BREAK_MS = 60;
const BOOM_MS = 820;
const GRAVITY = 520; // px/s²

/** A small overshoot on the way in: 0 → 1.08 → 1. */
function popScale(k: number): number {
  const c = 1.7;
  const t = k - 1;
  return 1 + (c + 1) * t * t * t + c * t * t;
}

/**
 * The tag and its pointer as one shape, drawn from the dot it points at — so
 * scaling it grows it out of the dot. `dir` +1 hangs it under the dot (LONG),
 * −1 stands it over (SHORT).
 */
function drawStakeTag(
  ctx: CanvasRenderingContext2D, dotX: number, dotY: number, tag: StakeTag,
  scale: number, maxRight: number, fill = tag.colour,
) {
  ctx.save();
  ctx.translate(dotX, dotY);
  ctx.scale(scale, scale);
  ctx.font = `700 11px ${MONO}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  const d = tag.dir;
  const wBox = ctx.measureText(tag.text).width + TAG_PAD_X * 2;
  // Slid left off the margin when it would reach it; the pointer stays on
  // the dot, its base kept inside the body.
  const bx = Math.min(0, (maxRight - dotX) / scale - wBox / 2);
  const base = Math.max(bx - wBox / 2 + 6, Math.min(bx + wBox / 2 - 6, 0));
  const cy = d * TAG_OFFSET;
  const edge = cy - d * (TAG_H / 2);
  ctx.fillStyle = fill;
  // Two fills, not one path: under the nonzero rule a SHORT's pointer winds
  // the other way from the box, and their half-pixel overlap cancelled to a
  // dark line between them (reported the same evening; a LONG's did not).
  ctx.beginPath();
  ctx.roundRect(bx - wBox / 2, cy - TAG_H / 2, wBox, TAG_H, 3);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(base - 4, edge + d * 0.5);
  ctx.lineTo(0, d * TAG_GAP);
  ctx.lineTo(base + 4, edge + d * 0.5);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = BRAND_DARK;
  ctx.fillText(tag.text, bx, cy + 0.5);
  ctx.restore();
}

/**
 * The pieces, decided once at the hit: shards cut from the tag in its own
 * colour, flung out and falling, and sparks in white and our red. Everything
 * after is closed-form in the elapsed time — nothing is stepped or allocated
 * per frame.
 */
function makeBoom(tag: StakeTag, t0: number, disc = false): Boom {
  const bits: Bit[] = [];
  const r = Math.random;
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2;
    const v = 60 + r() * 170;
    bits.push({
      dx: (r() - 0.5) * 24, dy: (r() - 0.5) * 10,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60,
      w: 2.5 + r() * 5, h: 2 + r() * 4, spin: (r() - 0.5) * 18, spark: false,
    });
  }
  for (let i = 0; i < 14; i++) {
    const a = r() * Math.PI * 2;
    const v = 150 + r() * 250;
    bits.push({
      dx: 0, dy: 0, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40,
      w: 1.6, h: 1.6, spin: 0, spark: true,
    });
  }
  return { t0, tag, bits, disc };
}

/**
 * The tag blowing apart, `e` ms after the liquidation: a white flash for
 * `BREAK_MS`, a ring opening from where it was, then its pieces flying and
 * falling. No beam — tried first and taken off the same evening, on the
 * owner's call. Plain fills and strokes only: a canvas `shadowBlur` is the one
 * expensive thing a chart frame can do.
 */
function drawBoom(
  ctx: CanvasRenderingContext2D, b: Boom, e: number, dotX: number, dotY: number, maxRight: number,
) {
  // Centred where the tag body was, slide included.
  ctx.save();
  ctx.font = `700 11px ${MONO}`;
  const half = (ctx.measureText(b.tag.text).width + TAG_PAD_X * 2) / 2;
  ctx.restore();
  const cx = b.disc ? dotX : Math.min(dotX, maxRight - half);
  const cy = dotY + b.tag.dir * (b.disc ? AV_OFFSET : TAG_OFFSET);
  ctx.save();
  if (e < BREAK_MS) {
    if (b.disc) {
      // A rival has no stake tag: the flash is a round one, on the disc (it was the tag's square, in white, with
      // nothing written on it — reported 13 Nov 2026).
      ctx.globalAlpha = 0.9 * (1 - e / BREAK_MS);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(cx, cy, 11, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    } else drawStakeTag(ctx, dotX, dotY, b.tag, 1.1, maxRight, '#ffffff');
  }
  if (e < 280) {
    const k = e / 280;
    ctx.globalAlpha = 0.9 * (1 - k);
    ctx.strokeStyle = BRAND;
    ctx.lineWidth = 2.5 * (1 - k) + 0.5;
    ctx.beginPath(); ctx.arc(cx, cy, (b.disc ? 10 : 5) + 30 * k, 0, Math.PI * 2); ctx.stroke();
  }
  if (e >= BREAK_MS) {
    const s = (e - BREAK_MS) / 1000;
    const life = (BOOM_MS - BREAK_MS) / 1000;
    for (const p of b.bits) {
      const span = p.spark ? life * 0.65 : life;
      if (s > span) continue;
      const px = cx + p.dx + p.vx * s;
      const py = cy + p.dy + p.vy * s + 0.5 * GRAVITY * s * s;
      ctx.globalAlpha = 1 - s / span;
      if (p.spark) {
        ctx.fillStyle = s < span * 0.3 ? '#ffffff' : BRAND;
        ctx.fillRect(px - p.w / 2, py - p.h / 2, p.w, p.h);
      } else {
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(p.spin * s);
        ctx.fillStyle = b.tag.colour;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
    }
  }
  ctx.restore();
}

/** Linear blend of two `#rrggbb` colours, `t` from 0 (a) to 1 (b). */
function mix(a: string, b: string, t: number): string {
  const p = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [r1, g1, b1] = p(a);
  const [r2, g2, b2] = p(b);
  const c = (x: number, y: number) => Math.round(x + (y - x) * t);
  return `rgb(${c(r1, r2)}, ${c(g1, g2)}, ${c(b1, b2)})`;
}

/**
 * A price level, as a solid tag in the right margin.
 *
 * Two of them: the current price in white and the barrier in our red — each
 * the colour of the line it belongs to, so the tag needs no word to say which
 * is which. Dark text on both. The entry had a third, in muted pink, until 18
 * Oct 2026.
 *
 * Dark text on white rather than the reverse: it is the one number read at a
 * glance while a position is dying, and a filled block wins that against a
 * neon chart far more reliably than coloured text does. The precision comes
 * from `fmtPx`, shared with the position line under the buttons so the two
 * cannot disagree.
 */
function priceTag(
  ctx: CanvasRenderingContext2D,
  x: number, y: number, text: string, bg = '#ffffff',
) {
  ctx.save();
  ctx.font = `700 11px ${MONO}`;
  ctx.textBaseline = 'middle';
  const padX = 6;
  const wBox = ctx.measureText(text).width + padX * 2;
  const hBox = 17;
  // Never past the canvas's right edge: $PUMP's price, `0.0043987`, is 72 px against the 68 the margin leaves, and
  // on a phone the last few pixels of the tag went off the screen (4 Nov 2026, reported).
  x = Math.min(x, ctx.canvas.clientWidth - 2 - wBox);
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y - hBox / 2, wBox, hBox, 3);
  ctx.fill();
  ctx.fillStyle = BRAND_DARK;
  ctx.fillText(text, x + padX, y + 0.5);
  ctx.restore();
}

