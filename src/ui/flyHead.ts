/**
 * The fly's head, stippled the way its brain is drawn — 22 Oct 2026.
 *
 * Points, not lines: the head is hundreds of thousands of fine dots in the
 * brain's own warm grey, denser where a scanning electron microscope would
 * catch an edge, so head and brain read as one picture. The compound eyes are
 * a lattice of facets, each a ring of dots; bristles are dotted strokes; the
 * ocelli, antennae with their feathered aristae and the two-lobed proboscis
 * are stippled the same way. Drawn rather than traced from any photograph,
 * and kept in its own module so a post card can be drawn with the same
 * function the page uses (`drawFlyHead` onto any canvas).
 *
 * Neon line art came first, the same evening, and read as a cartoon; a grey
 * shaded capsule before it read as unlike a fly. Both are gone.
 *
 * Everything is placed from the brain's box (`placeFly`): the eyes sit over the
 * optic lobes, the antennae and mouthparts under the central brain, so the
 * real neurons drawn into that box land where a fly's would.
 */

export type FlyPlace = {
  /** The brain's box. */
  bx: number; by: number; bw: number; bh: number;
  /** The brain's centre. */
  cx: number; cy: number;
};

/** Where the brain sits on a canvas of this size; the head is built around it. */
export function placeFly(W: number, H: number, aspect: number): FlyPlace {
  // The head spans about 1.3 brain widths eye to eye and 1.1 top to mouth.
  const bw = Math.min(W * 0.76, H * 0.56);
  const bh = bw / aspect;
  const cx = W / 2, cy = H * 0.43;
  return { bx: cx - bw / 2, by: cy - bh / 2, bw, bh, cx, cy };
}

/** The brain's resting grey, so the head and the brain are one material. */
const TONE: [number, number, number] = [176, 148, 158];

export function drawFlyHead(g: CanvasRenderingContext2D, W: number, H: number, aspect: number, dpr: number) {
  const { bw: u, cx, cy } = placeFly(W, H, aspect);
  let seed = 20261022;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const acc = new Float32Array(W * H);
  const dot = (x: number, y: number, w: number) => {
    const xi = x | 0, yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= W || yi >= H) return;
    acc[yi * W + xi] += w;
  };
  // Brightness of a point inside an ellipse: bright at the rim, as an electron
  // microscope sees edges, and a little brighter toward the light, up-left.
  const lit = (dx: number, dy: number) => {
    const r = Math.min(1, Math.hypot(dx, dy));
    return 0.18 + 0.82 * r ** 4 + 0.15 * Math.max(0, -dx * 0.5 - dy * 0.8);
  };
  /** Scatter `n` candidate dots over an ellipse, kept in proportion to `lit`. */
  const fill = (ex: number, ey: number, rx: number, ry: number, rot: number, n: number, gain = 1) => {
    const c = Math.cos(rot), s = Math.sin(rot);
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd());
      const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
      if (rnd() > lit(dx, dy)) continue;
      const x = dx * rx, y = dy * ry;
      dot(ex + x * c - y * s, ey + x * s + y * c, gain);
    }
  };
  /** Dots along a quadratic curve, tapering from base to tip. */
  const stroke = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, base: number, gain = 1) => {
    const len = Math.hypot(x2 - x0, y2 - y0);
    const steps = Math.max(8, len * 1.2);
    for (let k = 0; k <= steps; k++) {
      const t = k / steps, m = 1 - t;
      const x = m * m * x0 + 2 * m * t * x1 + t * t * x2;
      const y = m * m * y0 + 2 * m * t * y1 + t * t * y2;
      const wdt = base * (1 - t * 0.85);
      for (let j = 0; j < Math.max(1, wdt); j++) dot(x + (rnd() - 0.5) * wdt, y + (rnd() - 0.5) * wdt, gain);
    }
  };
  const area = (rx: number, ry: number) => Math.round(Math.PI * rx * ry * 0.9);

  const EYES = [-1, 1].map((side) => ({ side, ex: cx + side * u * 0.42, ey: cy + u * 0.02, rx: u * 0.25, ry: u * 0.34, rot: side * 0.14 }));
  const inEye = (x: number, y: number) => EYES.some((e) => {
    const c = Math.cos(-e.rot), s = Math.sin(-e.rot);
    const dx = x - e.ex, dy = y - e.ey;
    const lx = (dx * c - dy * s) / e.rx, ly = (dx * s + dy * c) / e.ry;
    return lx * lx + ly * ly < 1;
  });

  // The capsule, between and around the eyes but not over them.
  {
    const ex = cx, ey = cy + u * 0.05, rx = u * 0.58, ry = u * 0.5;
    for (let i = 0, n = area(rx, ry); i < n; i++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd());
      const dx = Math.cos(a) * r, dy = Math.sin(a) * r;
      if (rnd() > lit(dx, dy)) continue;
      const x = ex + dx * rx, y = ey + dy * ry;
      if (!inEye(x, y)) dot(x, y, 1);
    }
  }

  // The eyes: a lattice of facets, each a ring of dots, brighter at the rim.
  for (const { ex, ey, rx, ry, rot } of EYES) {
    const c = Math.cos(rot), s = Math.sin(rot);
    const f = Math.max(4 * dpr, u * 0.021);
    for (let row = 0, y = -ry; y <= ry; row++, y += f * 0.87) {
      for (let x = -rx + (row % 2) * f * 0.5; x <= rx; x += f) {
        const dx = x / rx, dy = y / ry;
        if (dx * dx + dy * dy > 1) continue;
        const b = lit(dx, dy);
        const px = ex + x * c - y * s, py = ey + x * s + y * c;
        // A ring for the facet's rim and a faint few inside its lens.
        const k = Math.round(16 + b * 22);
        for (let j = 0; j < k; j++) {
          const a = (j / k) * Math.PI * 2 + rnd() * 0.3;
          const r = f * (0.4 + (rnd() - 0.5) * 0.06);
          dot(px + Math.cos(a) * r, py + Math.sin(a) * r, 1.1);
        }
        for (let j = 0; j < 3; j++) dot(px + (rnd() - 0.5) * f * 0.4, py + (rnd() - 0.5) * f * 0.4, 0.6);
      }
    }
    // The eye's rim, catching the light.
    for (let i = 0; i < 2400; i++) {
      const a = rnd() * Math.PI * 2, r = 0.96 + rnd() * 0.06;
      const x = Math.cos(a) * rx * r, y = Math.sin(a) * ry * r;
      dot(ex + x * c - y * s, ey + x * s + y * c, 2);
    }
  }

  // Bristles off the vertex and the eyes' upper rims.
  for (let i = 0; i < 24; i++) {
    const side = i % 2 ? 1 : -1;
    const t = rnd();
    const x0 = cx + side * u * (0.05 + t * 0.5), y0 = cy - u * (0.42 - t * t * 0.3);
    const ang = -Math.PI / 2 + side * (0.3 + t * 1.0 + rnd() * 0.25);
    const len = u * (0.1 + rnd() * 0.18);
    const bend = ang + side * (0.2 + rnd() * 0.3);
    stroke(x0, y0, x0 + Math.cos(ang) * len * 0.55, y0 + Math.sin(ang) * len * 0.55,
      x0 + Math.cos(bend) * len, y0 + Math.sin(bend) * len, 2.2 * dpr, 1.6);
  }

  // Three ocelli on the vertex: bright rims around dark lenses.
  for (const [dx, dy] of [[0, -0.36], [-0.03, -0.325], [0.03, -0.325]]) {
    const ox = cx + dx * u, oy = cy + dy * u, r = u * 0.016;
    for (let i = 0; i < 160; i++) {
      const a = rnd() * Math.PI * 2;
      dot(ox + Math.cos(a) * r * (0.9 + rnd() * 0.2), oy + Math.sin(a) * r * (0.9 + rnd() * 0.2), 1.6);
    }
  }

  // The antennae under the brain, each with its feathered arista.
  for (const side of [-1, 1]) {
    const x0 = cx + side * u * 0.04, y0 = cy + u * 0.2;
    fill(x0, y0 + u * 0.025, u * 0.014, u * 0.024, side * 0.25, 260, 1.5);
    fill(x0 + side * u * 0.012, y0 + u * 0.072, u * 0.02, u * 0.026, 0, 420, 1.5);
    const ax = x0 + side * u * 0.03, ay = y0 + u * 0.065;
    const tx = ax + side * u * 0.1, ty = ay - u * 0.06;
    stroke(ax, ay, ax + side * u * 0.055, ay - u * 0.01, tx, ty, 1.6 * dpr, 1.6);
    for (let k = 1; k < 7; k++) {
      const t = k / 7;
      const px = ax + (tx - ax) * t, py = ay + (ty - ay) * t * t;
      stroke(px, py, px + side * u * 0.004, py - u * 0.01, px + side * u * 0.01, py - u * 0.02, 1 * dpr, 1.2);
      stroke(px, py, px + side * u * 0.006, py + u * 0.004, px + side * u * 0.014, py + u * 0.008, 1 * dpr, 1.2);
    }
  }

  // The proboscis: two labellar lobes, ridged.
  const ly = cy + u * 0.6;
  for (const side of [-1, 1]) {
    const lx = cx + side * u * 0.045;
    fill(lx, ly, u * 0.05, u * 0.062, side * 0.25, area(u * 0.05, u * 0.062), 1.1);
    for (let k = -2; k <= 2; k++) {
      stroke(lx + k * u * 0.016, ly - u * 0.05, lx + k * u * 0.02 + side * u * 0.006, ly, lx + k * u * 0.016, ly + u * 0.05, 1 * dpr, 1.3);
    }
  }

  // Density to colour: the same mapping the brain uses, a little dimmer, so
  // the brain drawn over it stays the subject.
  let sum = 0, filled = 0;
  for (let p = 0; p < acc.length; p++) if (acc[p]) { sum += acc[p]; filled++; }
  const k = filled ? 1 / (sum / filled) : 1;
  const img = g.createImageData(W, H);
  for (let p = 0; p < acc.length; p++) {
    const d = acc[p];
    if (!d) continue;
    img.data[p * 4] = TONE[0];
    img.data[p * 4 + 1] = TONE[1];
    img.data[p * 4 + 2] = TONE[2];
    img.data[p * 4 + 3] = Math.round(210 * (1 - Math.exp(-d * k)));
  }
  const tmp = document.createElement('canvas');
  tmp.width = W;
  tmp.height = H;
  tmp.getContext('2d')!.putImageData(img, 0, 0);
  g.drawImage(tmp, 0, 0);
}
