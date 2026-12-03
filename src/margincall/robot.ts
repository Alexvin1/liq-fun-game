/**
 * Margin Call's players as humanoid robots after Figure 02 and Tesla's
 * Optimus, on the owner's call (26 Oct 2026): a black body under white panels
 * — a sculpted chest plate and a back plate, leaving the yoke and the flanks
 * black — a wide ribbed black waist, a slim black pelvis of bare mechanism,
 * smooth white limbs with a bicep's and a thigh's swell over black shoulders,
 * elbows (capped with a white disc), knees (under white kneecaps) and calf
 * actuators, slender black hands and black feet, seams and sensor dots. Every
 * shell is a lofted superellipse (`tube`) — the first cut was boxes and read
 * as square. No head of its own: the figure wears the side's Orb with its
 * neon triangle (`heads.ts`). No maker's name or logo. The side's colour is
 * in a neon seam down the spine, a band at the waist and the armbands, which
 * is what reads from across the hall.
 *
 * Built on the rigged figure's own skeleton (`man.ts`), so every animation,
 * the IK onto the gun and the curled fingers carry over. A robot is rigid
 * parts, so each part is built in the world at the figure's current pose and
 * every vertex is bound to one bone with full weight, all of one material in
 * one skinned mesh: four draws a figure, where separate parts on separate
 * bones were about sixty.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type RobotLook = { accent: string; up: boolean };

type Mat = 'shell' | 'gloss' | 'mech' | 'metal' | 'light';
type Part = { bone: string; geo: THREE.BufferGeometry; mat: Mat };

const Y = new THREE.Vector3(0, 1, 0);

/** A rounded limb along +y from 0 to `len`, `r0` at its root and `r1` at its end. */
function pill(len: number, r0: number, r1: number, seg = 16) {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 6; i++) { const a = (i / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(r0 * Math.sin(a), -r0 * Math.cos(a))); }
  for (let i = 0; i <= 6; i++) { const a = (i / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(r1 * Math.cos(a), len + r1 * Math.sin(a))); }
  return new THREE.LatheGeometry(pts, seg);
}

/** A geometry built along +y, laid from `a` to `b` in the world. */
function between(geo: THREE.BufferGeometry, a: THREE.Vector3, b: THREE.Vector3) {
  const d = b.clone().sub(a).normalize();
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, d));
  geo.translate(a.x, a.y, a.z);
  return geo;
}
const at = (geo: THREE.BufferGeometry, p: THREE.Vector3, rx = 0, ry = 0, rz = 0) => {
  geo.applyQuaternion(new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)));
  geo.translate(p.x, p.y, p.z);
  return geo;
};
const ball = (r: number, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 20, 14).scale(sx, sy, sz);

/**
 * One ring of a smooth body: `t` along its length (0-1), half width `rx`,
 * depth in front `rf` and behind `rb`, and its centre moved forward by `dz`.
 */
type Ring = [t: number, rx: number, rf: number, rb: number, dz?: number];

/**
 * A smooth sculpted body along +y from 0 to `len`: rings interpolated
 * (Catmull-Rom) into a skin, each cross-section a superellipse of power `n`
 * (2 an ellipse, higher squarer), its front and back depths apart so a chest
 * can be fuller in front than behind. `cap` domes the ends shut by that much
 * of the end ring's size; 0 leaves them open. No boxes: the robot was read as
 * square, and every shell is one of these now.
 */
function tube(rings: Ring[], len: number, opts: { n?: number; cap?: number; seg?: number; sub?: number; arc?: [number, number] } = {}) {
  const { n = 2.3, seg = 28, sub = 4, arc } = opts;
  // A panel — only the part of the round between two angles (90° is straight
  // ahead) — is an open sheet: no domes, no seam to close.
  const cap = arc ? 0 : opts.cap ?? 0.6;
  const cols = arc ? seg + 1 : seg;
  const at = (k: number, i: number) => rings[Math.max(0, Math.min(rings.length - 1, i))][k] ?? 0;
  const cr = (a: number, b: number, c: number, d: number, u: number) =>
    0.5 * (2 * b + (c - a) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (3 * b - a - 3 * c + d) * u * u * u);
  // The rings, filled in between.
  const rows: [number, number, number, number, number][] = [];
  for (let i = 0; i < rings.length - 1; i++) {
    for (let s = 0; s < sub; s++) {
      const u = s / sub;
      rows.push([0, 1, 2, 3, 4].map((k) => cr(at(k, i - 1), at(k, i), at(k, i + 1), at(k, i + 2), u)) as [number, number, number, number, number]);
    }
  }
  const last = rings[rings.length - 1];
  rows.push([last[0], last[1], last[2], last[3], last[4] ?? 0]);
  // Domed ends: rings shrinking on a quarter circle past each end.
  const dome = (r: [number, number, number, number, number], dir: number) => {
    const out: [number, number, number, number, number][] = [];
    const h = (cap * Math.min(r[1], (r[2] + r[3]) / 2)) / len;
    for (let k = 1; k <= 4; k++) {
      const a = (k / 4) * (Math.PI / 2), s = Math.cos(a);
      out.push([r[0] + dir * Math.sin(a) * h, r[1] * s, r[2] * s, r[3] * s, r[4]]);
    }
    return out;
  };
  const all = cap > 0 ? [...dome(rows[0], -1).reverse(), ...rows, ...dome(rows[rows.length - 1], 1)] : rows;
  const pos: number[] = [], idx: number[] = [];
  for (const [t, rx, rf, rb, dz] of all) {
    for (let j = 0; j < cols; j++) {
      const th = arc ? arc[0] + (j / seg) * (arc[1] - arc[0]) : (j / seg) * Math.PI * 2, c = Math.cos(th), s = Math.sin(th);
      const x = rx * Math.sign(c) * Math.abs(c) ** (2 / n);
      const z = (s > 0 ? rf : rb) * Math.sign(s) * Math.abs(s) ** (2 / n) + dz;
      pos.push(x, t * len, z);
    }
  }
  for (let r = 0; r < all.length - 1; r++) {
    for (let j = 0; j < seg; j++) {
      const a = r * cols + j, b = r * cols + ((j + 1) % cols), c = a + cols, d = b + cols;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const DOWN = new THREE.Vector3(0, -1, 0);
/** A body built down -y from 0 to -len, laid from `a` to `b`: limbs hang, so front stays front. */
function along(geo: THREE.BufferGeometry, a: THREE.Vector3, b: THREE.Vector3) {
  geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(DOWN, b.clone().sub(a).normalize()));
  geo.translate(a.x, a.y, a.z);
  return geo;
}
/** A limb from `a` to `b`, its rings given from `a` (t 0) to `b` (t 1); turned about z, so front stays front. */
const limb = (rings: Ring[], a: THREE.Vector3, b: THREE.Vector3, opts?: Parameters<typeof tube>[2]) =>
  along(tube(rings, a.distanceTo(b), opts).rotateZ(Math.PI), a, b);

export function buildRobot(body: THREE.Object3D, look: RobotLook, opts: { shadows: boolean }): THREE.MeshStandardMaterial[] {
  let skinned: THREE.SkinnedMesh | null = null;
  // The figure's own suit goes; the head already on its head bone (the Orb) stays.
  body.traverse((o) => {
    if (o instanceof THREE.SkinnedMesh) { if (!skinned) skinned = o; o.visible = false; }
    else if (o instanceof THREE.Mesh && o.name.startsWith('Suit')) o.visible = false;
  });
  if (!skinned) return [];
  const sk = skinned as THREE.SkinnedMesh;
  const skeleton = sk.skeleton;
  body.updateMatrixWorld(true);
  const bone = (n: string) => skeleton.bones.find((b) => b.name === n);
  const P = (n: string) => bone(n)!.getWorldPosition(new THREE.Vector3());
  const parts: Part[] = [];
  const add = (b: string, geo: THREE.BufferGeometry, mat: Mat) => { if (bone(b)) parts.push({ bone: b, geo, mat }); };

  // ---- No head of its own: the figure wears the side's Orb (`heads.ts`, put on in `man.ts`).
  const head = P('Head');
  // The neck: black, a column of mechanism, flaring into the shoulders.
  const neck = P('Neck');
  add('Neck', between(pill(Math.max(0.02, head.y + 0.035 - neck.y), 0.047, 0.04), neck.clone().setY(neck.y - 0.03), head.clone().setY(head.y + 0.035)), 'gloss');
  add('Neck', at(new THREE.CylinderGeometry(0.043, 0.043, 0.008, 24), neck.clone().lerp(head, 0.6).setZ(neck.z + 0.004)), 'mech');

  // ---- Torso: a black body under white panels — a sculpted chest plate in
  // front, a back plate behind — leaving the yoke over the shoulders and the
  // flanks under the arms black. A narrow ribbed black waist, a black pelvis.
  const chest = P('Chest'), cz = 0.05, cx = chest.x;
  // The chest's profile: y, half width, depth in front, depth behind.
  const prof: [number, number, number, number][] = [[1.075, 0.122, 0.078, 0.076], [1.13, 0.138, 0.09, 0.08], [1.2, 0.155, 0.1, 0.086],
    [1.265, 0.162, 0.1, 0.088], [1.325, 0.15, 0.088, 0.084], [1.37, 0.116, 0.07, 0.074], [1.405, 0.07, 0.05, 0.05]];
  const profAt = (y: number) => {
    let i = 0;
    while (i < prof.length - 2 && prof[i + 1][0] < y) i++;
    const [y0, ...a] = prof[i], [y1, ...b] = prof[i + 1];
    const u = Math.max(0, Math.min(1, (y - y0) / (y1 - y0)));
    return a.map((v, k) => v + (b[k] - v) * u) as [number, number, number];
  };
  // The body between `y0` and `y1`, its size times `k`: whole, or one panel of it.
  const torso = (y0: number, y1: number, k: number, opts: Parameters<typeof tube>[2]) => {
    const rings: Ring[] = [];
    for (let i = 0; i <= 8; i++) {
      const y = y0 + ((y1 - y0) * i) / 8, [rx, rf, rb] = profAt(y);
      rings.push([i / 8, rx * k, rf * k, rb * k]);
    }
    return at(tube(rings, y1 - y0, { n: 2.5, seg: 36, ...opts }), new THREE.Vector3(cx, y0, cz));
  };
  add('Chest', torso(1.075, 1.405, 0.975, { cap: 0.4 }), 'gloss');
  add('Chest', torso(1.095, 1.35, 1, { arc: [0.4, Math.PI - 0.4] }), 'shell');
  add('Chest', torso(1.095, 1.31, 1, { arc: [Math.PI + 0.62, 2 * Math.PI - 0.62] }), 'shell');
  // A clean chest plate, one seam of the side's neon down its middle, and the
  // same down the spine behind: a side reads from in front and from behind.
  add('Chest', at(ball(1, 0.007, 0.1, 0.008), new THREE.Vector3(cx, 1.22, cz + profAt(1.22)[1] + 0.001)), 'light');
  add('Chest', at(ball(1, 0.007, 0.1, 0.008), new THREE.Vector3(cx, 1.21, cz - profAt(1.21)[2] - 0.001)), 'light');
  // The waist: a wide band of black under the chest plate, as wide as the
  // chest's foot, narrowing into the pelvis, ribbed; a band of the side's light at its top.
  const wy0 = 0.9, wlen = 0.2, wx = P('Abdomen').x;
  const W = (y: number, rx: number, rf: number, rb: number): Ring => [(y - wy0) / wlen, rx, rf, rb];
  add('Torso', at(tube([W(0.9, 0.098, 0.068, 0.072), W(0.96, 0.112, 0.072, 0.078), W(1.03, 0.124, 0.078, 0.082), W(1.1, 0.128, 0.08, 0.084)], wlen, { cap: 0, seg: 32 }), new THREE.Vector3(wx, wy0, 0.046)), 'gloss');
  for (const [y, r] of [[0.958, 0.112], [0.985, 0.117], [1.012, 0.122]]) {
    add('Torso', at(tube([[0, r, r * 0.65, r * 0.7], [1, r, r * 0.65, r * 0.7]], 0.007, { cap: 0, seg: 32 }), new THREE.Vector3(wx, y, 0.046)), 'mech');
  }
  add('Torso', at(tube([[0, 0.129, 0.083, 0.087], [1, 0.13, 0.084, 0.088]], 0.014, { cap: 0, seg: 32 }), new THREE.Vector3(wx, 1.064, 0.046)), 'light');
  // The pelvis: black and slim, as Optimus's is — a narrow block of mechanism
  // the legs hang from, high at the crotch, so a thigh swinging forward or
  // out does not run into it. The hip joints and their actuators are bare.
  const hx = P('Hips').x, hy0 = 0.79, hlen = 0.16;
  const H = (y: number, rx: number, rf: number, rb: number): Ring => [(y - hy0) / hlen, rx, rf, rb];
  add('Hips', at(tube([H(0.79, 0.052, 0.046, 0.05), H(0.84, 0.088, 0.062, 0.066), H(0.9, 0.102, 0.07, 0.074), H(0.95, 0.104, 0.07, 0.076)], hlen, { n: 2.8, cap: 0.5, seg: 32 }), new THREE.Vector3(hx, hy0, 0.045)), 'gloss');
  for (const side of ['L', 'R']) {
    const h = P(`UpperLeg${side}`), s = side === 'L' ? 1 : -1;
    add('Hips', at(ball(0.044), h.clone().setY(h.y - 0.015)), 'mech');
    // An actuator drum outside each hip joint, and one in front of it.
    add('Hips', at(new THREE.CylinderGeometry(0.036, 0.036, 0.034, 22), h.clone().add(new THREE.Vector3(s * 0.038, -0.01, 0)), 0, 0, Math.PI / 2), 'mech');
    add('Hips', at(new THREE.CylinderGeometry(0.004, 0.004, 0.036, 8), h.clone().add(new THREE.Vector3(s * 0.038, -0.01, 0)), 0, 0, Math.PI / 2), 'gloss');
    add('Hips', at(new THREE.CylinderGeometry(0.022, 0.022, 0.03, 18), h.clone().add(new THREE.Vector3(s * 0.006, 0.02, 0.05)), Math.PI / 2, 0, 0), 'mech');
  }

  for (const side of ['L', 'R'] as const) {
    const sg = side === 'L' ? 1 : -1;
    // ---- Arm, as Optimus's: a round white shoulder running into a smooth
    // white upper arm with a seam below the shoulder, a black oval pad on the
    // elbow, a forearm white at the elbow and bare below — black mechanism and
    // bright steel actuator rods running down to a steel wrist — and steel fingers.
    const sh = P(`UpperArm${side}`), el = P(`LowerArm${side}`), wr = P(`Wrist${side}`);
    add(`UpperArm${side}`, at(ball(0.057, 1.04, 0.96, 1.04), sh.clone().setY(sh.y + 0.006)), 'shell');
    add(`UpperArm${side}`, limb([[0, 0.036, 0.036, 0.036], [1, 0.032, 0.032, 0.032]], sh, el, { cap: 0.3 }), 'mech');
    const ua0 = sh.clone().lerp(el, 0.08), ua1 = sh.clone().lerp(el, 0.95);
    add(`UpperArm${side}`, limb([[0, 0.053, 0.056, 0.054], [0.3, 0.055, 0.06, 0.056], [0.75, 0.05, 0.053, 0.05], [1, 0.045, 0.047, 0.045]], ua0, ua1, { cap: 0.25 }), 'shell');
    add(`UpperArm${side}`, limb([[0, 0.0545, 0.059, 0.0555], [1, 0.0545, 0.059, 0.0555]], ua0.clone().lerp(ua1, 0.16), ua0.clone().lerp(ua1, 0.18), { cap: 0 }), 'mech');
    // An armband of the side's light, so a side reads from behind and across the hall.
    add(`UpperArm${side}`, limb([[0, 0.0565, 0.0615, 0.0575], [1, 0.0562, 0.061, 0.0572]], ua0.clone().lerp(ua1, 0.3), ua0.clone().lerp(ua1, 0.36), { cap: 0 }), 'light');
    add(`LowerArm${side}`, at(ball(0.04), el), 'gloss');
    // The elbow's black pad: an oval on the outside of the joint, turned a little forward.
    const dir = wr.clone().sub(el).normalize();
    const out = new THREE.Vector3(sg, 0, 0.45).addScaledVector(dir, -(sg * dir.x + 0.45 * dir.z)).normalize();
    const pad = ball(1, 0.03, 0.042, 0.011);
    pad.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), out));
    add(`LowerArm${side}`, at(pad, el.clone().addScaledVector(out, 0.043).addScaledVector(dir, 0.004)), 'gloss');
    add(`LowerArm${side}`, limb([[0, 0.03, 0.028, 0.032], [1, 0.024, 0.022, 0.026]], el, wr, { cap: 0.4 }), 'mech');
    // White over the forearm's upper half, bare below.
    const fa0 = el.clone().lerp(wr, 0.06), fa1 = el.clone().lerp(wr, 0.56);
    add(`LowerArm${side}`, limb([[0, 0.045, 0.048, 0.042], [0.4, 0.048, 0.051, 0.043], [1, 0.04, 0.042, 0.035]], fa0, fa1, { cap: 0.3 }), 'shell');
    add(`LowerArm${side}`, limb([[0, 0.041, 0.043, 0.036], [1, 0.041, 0.043, 0.036]], fa1, fa1.clone().lerp(wr, 0.03), { cap: 0 }), 'gloss');
    // Steel actuator rods round the bare lower forearm, and their cylinders.
    const sideA = new THREE.Vector3().crossVectors(dir, Y);
    if (sideA.lengthSq() < 1e-6) sideA.set(1, 0, 0);
    sideA.normalize();
    const sideB = new THREE.Vector3().crossVectors(dir, sideA).normalize();
    for (const ang of [0.4, 1.9, 3.4, 4.9]) {
      const off = sideA.clone().multiplyScalar(Math.cos(ang) * 0.028).addScaledVector(sideB, Math.sin(ang) * 0.026);
      const r0 = el.clone().lerp(wr, 0.5).add(off), r1 = el.clone().lerp(wr, 0.95).add(off.clone().multiplyScalar(0.8));
      add(`LowerArm${side}`, limb([[0, 0.0065, 0.0065, 0.0065], [1, 0.0055, 0.0055, 0.0055]], r0, r1, { cap: 0.5, seg: 10 }), 'metal');
      add(`LowerArm${side}`, limb([[0, 0.0105, 0.0105, 0.0105], [1, 0.0105, 0.0105, 0.0105]], r0, r0.clone().lerp(r1, 0.35), { cap: 0.5, seg: 12 }), 'gloss');
    }
    add(`LowerArm${side}`, limb([[0, 0.031, 0.031, 0.031], [1, 0.03, 0.03, 0.03]], el.clone().lerp(wr, 0.93), wr.clone().addScaledVector(dir, 0.006), { cap: 0 }), 'metal');
    add(`LowerArm${side}`, at(ball(0.026), wr), 'gloss');
    // ---- Hand: a black palm and slender jointed steel fingers, bound to their own bones so they keep their curl.
    const m2 = bone(`Middle2${side}`) ? P(`Middle2${side}`) : wr.clone().add(new THREE.Vector3(0, -0.09, 0));
    const pl = wr.distanceTo(m2);
    const palm = tube([[0, 0.032, 0.014, 0.014], [0.5, 0.038, 0.016, 0.016], [1, 0.036, 0.013, 0.013]], pl + 0.01, { n: 3, cap: 0.4 });
    add(`Wrist${side}`, between(palm, wr, m2), 'gloss');
    for (const f of ['Index', 'Middle', 'Ring', 'Pinky', 'Thumb']) {
      for (let j = f === 'Thumb' ? 1 : 2; j <= 3; j++) {
        const a = bone(`${f}${j}${side}`), b = bone(`${f}${j + 1}${side}`);
        if (!a || !b) continue;
        const pa = P(a.name), pb = P(b.name);
        add(a.name, between(pill(Math.max(0.005, pa.distanceTo(pb)), f === 'Thumb' && j === 1 ? 0.012 : 0.0092, 0.0082, 10), pa, pb), 'metal');
        // A black knuckle at each joint.
        add(a.name, at(ball(0.0098), pa), 'gloss');
      }
    }
    // ---- Leg: a white thigh with the shape of a quadriceps and a seam, a
    // black knee under a white kneecap, a white shin shell over a black calf
    // actuator, a black ankle and foot.
    const hip = P(`UpperLeg${side}`), kn = P(`LowerLeg${side}`), ft = P(`Foot${side}`);
    // The thigh's top is black mechanism and slimmer than its shell, which
    // starts below the hip joint, so nothing white meets the pelvis.
    const th0 = hip.clone().lerp(kn, 0.17);
    add(`UpperLeg${side}`, limb([[0, 0.04, 0.042, 0.044], [1, 0.036, 0.038, 0.04]], hip, hip.clone().lerp(kn, 0.4), { cap: 0.4 }), 'mech');
    add(`UpperLeg${side}`, limb([[0, 0.054, 0.06, 0.056], [0.18, 0.07, 0.08, 0.072], [0.55, 0.065, 0.073, 0.067], [0.92, 0.05, 0.054, 0.05], [1, 0.046, 0.05, 0.046]], th0, kn, { cap: 0.35 }), 'shell');
    // The ring round each thigh, lit in the side's neon.
    add(`UpperLeg${side}`, limb([[0, 0.0665, 0.0745, 0.0685], [1, 0.0655, 0.0735, 0.0675]], th0.clone().lerp(kn, 0.55), th0.clone().lerp(kn, 0.575), { cap: 0 }), 'light');
    add(`LowerLeg${side}`, at(ball(0.048), kn), 'gloss');
    const ankle = ft.clone().setY(ft.y + 0.075);
    const shin = ankle.clone().sub(kn).normalize();
    add(`LowerLeg${side}`, at(ball(1, 0.032, 0.038, 0.017), kn.clone().add(new THREE.Vector3(0, 0.006, 0.045)), -shin.z, 0, 0), 'shell');
    add(`LowerLeg${side}`, limb([[0, 0.047, 0.056, 0.026, 0.008], [0.3, 0.05, 0.06, 0.028, 0.01], [0.8, 0.037, 0.045, 0.024, 0.008], [1, 0.033, 0.04, 0.022, 0.006]], kn.clone().lerp(ankle, 0.12), kn.clone().lerp(ankle, 0.9), { cap: 0.3 }), 'shell');
    const back = new THREE.Vector3(0, 0, -0.028);
    add(`LowerLeg${side}`, limb([[0, 0.034, 0.03, 0.036], [0.5, 0.036, 0.03, 0.04], [1, 0.026, 0.024, 0.028]], kn.clone().add(back), kn.clone().lerp(ankle, 0.85).add(back), { cap: 0.4 }), 'mech');
    add(`LowerLeg${side}`, at(ball(0.032), ankle), 'gloss');
    // The foot, built along y and turned to lie forward: its "front" depth is under the axis, its "back" over it.
    const foot = tube([[0, 0.042, 0.022, 0.04], [0.3, 0.048, 0.024, 0.056], [0.7, 0.05, 0.024, 0.034], [1, 0.042, 0.02, 0.018]], 0.25, { n: 3, cap: 0.5 });
    add(`Foot${side}`, at(foot, new THREE.Vector3(ft.x, ft.y + 0.026, ft.z - 0.08), Math.PI / 2, 0, 0), 'gloss');
    // A sole and a toe joint.
    add(`Foot${side}`, at(tube([[0, 0.044, 0.006, 0.006], [1, 0.044, 0.006, 0.006]], 0.24, { n: 3, cap: 0.5 }), new THREE.Vector3(ft.x, ft.y + 0.006, ft.z - 0.075), Math.PI / 2, 0, 0), 'mech');
    add(`Foot${side}`, at(new THREE.CylinderGeometry(0.004, 0.004, 0.096, 10), new THREE.Vector3(ft.x, ft.y + 0.03, ft.z + 0.112), 0, 0, Math.PI / 2), 'mech');
  }
  // ---- One skinned mesh a material: each part's vertices brought into the bind space of its bone.
  const mats: Record<Mat, THREE.MeshStandardMaterial> = {
    // The shells in the side's own colour, where they were white (asked for): a whole robot reads as its side.
    shell: new THREE.MeshPhysicalMaterial({ color: look.accent, roughness: 0.3, metalness: 0.05, clearcoat: 0.6, clearcoatRoughness: 0.25, side: THREE.DoubleSide }),
    gloss: new THREE.MeshPhysicalMaterial({ color: '#0a0b0e', roughness: 0.22, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.12 }),
    mech: new THREE.MeshStandardMaterial({ color: '#23252b', roughness: 0.42, metalness: 0.75 }),
    // Bright steel: the forearms' actuator rods, the wrists and the fingers.
    metal: new THREE.MeshStandardMaterial({ color: '#b9bec6', roughness: 0.28, metalness: 0.92 }),
    // Saturated rather than bright: pushed harder, mint tone-maps to white and the sides stop reading apart.
    light: new THREE.MeshStandardMaterial({ color: look.accent, emissive: look.accent, emissiveIntensity: 1.3, roughness: 0.3, side: THREE.DoubleSide }),
  };
  const inv = new THREE.Matrix4(), m = new THREE.Matrix4();
  const bindInv = sk.bindMatrix.clone().invert();
  const parent = sk.parent!;
  for (const key of Object.keys(mats) as Mat[]) {
    const geos: THREE.BufferGeometry[] = [];
    for (const p of parts) {
      if (p.mat !== key) continue;
      const bi = skeleton.bones.findIndex((b) => b.name === p.bone);
      // world = boneWorld · boneInverse · bindMatrix · v, so v = bindMatrix⁻¹ · boneInverse⁻¹ · boneWorld⁻¹ · world.
      inv.copy(skeleton.bones[bi].matrixWorld).invert();
      m.copy(skeleton.boneInverses[bi]).invert().premultiply(bindInv).multiply(inv);
      let g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
      g.deleteAttribute('uv');
      g.applyMatrix4(m);
      const n = g.attributes.position.count;
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 4 === 0 ? bi : 0)), 4));
      g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
      geos.push(g);
    }
    if (!geos.length) continue;
    const merged = mergeGeometries(geos, false)!;
    const mesh = new THREE.SkinnedMesh(merged, mats[key]);
    mesh.bind(skeleton, sk.bindMatrix);
    mesh.castShadow = opts.shadows && key !== 'light';
    mesh.frustumCulled = false;
    parent.add(mesh);
  }
  return Object.values(mats);
}
