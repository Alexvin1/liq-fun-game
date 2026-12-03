/**
 * Margin Call — the guns in your hands, built from primitives; and the
 * blasters Trenches fights with, the same three in energy-weapon dress.
 *
 * Every model points down -z with the grip at the origin, in metres, so it can
 * sit in front of a camera that looks down -z. Each one reports where its
 * sight and its muzzle are, which is what aiming down the sight and the muzzle
 * flash are placed by, and the magazine as its own object so a reload can
 * take it out.
 */
import * as THREE from 'three';
import { BLASTERS, type GunId } from './data.ts';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeByMaterial } from './merge.ts';

export type GunModel = {
  group: THREE.Group;
  /** Where the eye goes when aiming down the sight. */
  sight: THREE.Vector3;
  muzzle: THREE.Vector3;
  mag: THREE.Object3D;
  magHome: THREE.Vector3;
  /** Pieces that move back on each shot. */
  slide: THREE.Object3D | null;
  /** Which way the magazine leaves on a reload, when not straight down. */
  magOut?: THREE.Vector3;
  /** Shows how full the magazine is, 0 to 1, where the gun can (the zapper's vial). */
  level?: (f: number) => void;
  /** Shows the heat of a gun that runs on it, 0 to 1, flickering while it is locked (`t`: a clock in seconds). */
  heat?: (h: number, locked: boolean, t: number) => void;
  /** A spread gun's bores, one per pellet: pellet i's bolt leaves from bore i (in the gun's space). */
  bores?: THREE.Vector3[];
  /** Called each frame with how far in the aim is (0..1), after `heat`: dims what would glow in the sight picture. */
  aim?: (ads: number) => void;
};

const std = (color: string, metal: number, rough: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, metalness: metal, roughness: rough, ...extra });

/**
 * A sight's lit dot: the side's colour brought to one brightness whatever its
 * hue, so it blooms. Scaled by a flat 1.6 the pink came out at half the mint's
 * luminance, under the bloom's threshold — the red side's dots read as paint.
 */
function sightGlow(c: string, lum = 1.5) {
  const col = new THREE.Color(c);
  const l = 0.2126 * col.r + 0.7152 * col.g + 0.0722 * col.b;
  return col.multiplyScalar(lum / Math.max(0.05, l));
}

/** Marks a black part, so the view can turn its room reflections down (see `quietBlack` in view.ts). */
function black<T extends THREE.Material>(m: T): T {
  m.userData.black = true;
  return m;
}

/** A fine twill of carbon fibre, for the black parts' satin panels. */
let carbon: THREE.Texture | null = null;
function carbonTexture() {
  if (carbon) return carbon;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#111216';
  g.fillRect(0, 0, 128, 128);
  for (let y = 0; y < 128; y += 8) for (let x = 0; x < 128; x += 8) {
    const odd = ((x + y) / 8) % 2 === 1;
    const grad = odd ? g.createLinearGradient(x, y, x + 8, y) : g.createLinearGradient(x, y, x, y + 8);
    grad.addColorStop(0, '#0b0c0f'); grad.addColorStop(0.5, '#2a2c33'); grad.addColorStop(1, '#0b0c0f');
    g.fillStyle = grad;
    g.fillRect(x + 0.5, y + 0.5, 7, 7);
  }
  carbon = new THREE.CanvasTexture(c);
  carbon.colorSpace = THREE.SRGBColorSpace;
  carbon.wrapS = carbon.wrapT = THREE.RepeatWrapping;
  carbon.repeat.set(6, 6);
  return carbon;
}

const M = {
  // Black and dark chrome: the blasters are black now, glossy shells over carbon and dark steel (asked for).
  steel: () => black(std('#1c1e23', 0.85, 0.35)),
  dark: () => black(std('#ffffff', 0.3, 0.42, { map: carbonTexture() })),
  poly: () => std('#24252b', 0.05, 0.75),
  pink: () => std('#d9566c', 0.2, 0.45, { emissive: '#ff6f86', emissiveIntensity: 0.12 }),
  mint: () => std('#5cc9a8', 0.2, 0.45, { emissive: '#7df0ce', emissiveIntensity: 0.12 }),
  glove: () => std('#202024', 0.0, 0.85),
  wood: () => std('#5b3a26', 0.0, 0.6),
};

function box(g: THREE.Object3D, m: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  o.position.set(x, y, z);
  o.rotation.set(rx, ry, rz);
  g.add(o);
  return o;
}

/** A cylinder along z. */
function tube(g: THREE.Object3D, m: THREE.Material, r: number, len: number, x: number, y: number, z: number, r2 = r, seg = 18) {
  const o = new THREE.Mesh(new THREE.CylinderGeometry(r2, r, len, seg), m);
  o.rotation.x = Math.PI / 2;
  o.position.set(x, y, z);
  g.add(o);
  return o;
}

/** A limb from one point to another. */
function limb(g: THREE.Object3D, m: THREE.Material, r: number, a: THREE.Vector3, b: THREE.Vector3) {
  const len = a.distanceTo(b);
  const o = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 12), m);
  o.position.copy(a).add(b).multiplyScalar(0.5);
  o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.add(o);
  return o;
}

function hand(g: THREE.Object3D, glove: THREE.Material, x: number, y: number, z: number, rx: number) {
  const h = new THREE.Group();
  h.position.set(x, y, z);
  h.rotation.x = rx;
  box(h, glove, 0.07, 0.085, 0.1, 0, 0, 0);
  // Fingers wrapped round the gun, and a thumb.
  for (let i = 0; i < 4; i++) box(h, glove, 0.075, 0.018, 0.02, 0.005, 0.03 - i * 0.022, -0.055);
  box(h, glove, 0.02, 0.02, 0.06, -0.04, 0.03, -0.03);
  g.add(h);
}

/**
 * Margin Call's players are robots, so their arms in the hands are a robot's,
 * as `robot.ts` builds them on the body: a forearm of black mechanism with
 * steel actuator rods, its upper half under a shell in the side's colour, a
 * steel wrist ring, a black palm with a shell plate on
 * its back, and steel fingers jointed at black knuckles, wrapped round the gun.
 * Set by `buildGun` for the length of one build, like `glowing`.
 */
let robotAccent: string | null = null;

type RobotMats = { shell: THREE.Material; gloss: THREE.Material; mech: THREE.Material; metal: THREE.Material };
function robotMats(accent: string): RobotMats {
  return {
    // The side's colour, taken down: at full strength under the hands' lights it bloomed brighter than the sight.
    shell: black(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(accent).multiplyScalar(0.5), roughness: 0.4, metalness: 0.05, clearcoat: 0.4, clearcoatRoughness: 0.3, side: THREE.DoubleSide })),
    gloss: black(new THREE.MeshPhysicalMaterial({ color: '#0a0b0e', roughness: 0.25, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.15 })),
    mech: black(new THREE.MeshStandardMaterial({ color: '#23252b', roughness: 0.42, metalness: 0.75 })),
    // Steel under the hands' bright room light reads white; darker and with its reflections turned down it reads steel.
    metal: black(new THREE.MeshStandardMaterial({ color: '#8d939c', roughness: 0.32, metalness: 0.9 })),
  };
}

function ball(g: THREE.Object3D, m: THREE.Material, r: number, x: number, y: number, z: number) {
  const o = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), m);
  o.position.set(x, y, z);
  g.add(o);
}

/** A robot's hand round a grip: `side` +1 for the right (back of the hand to +x), -1 for the left. */
function robotHand(g: THREE.Object3D, m: RobotMats, p: THREE.Vector3, rx: number, side: number, onGrip = side > 0) {
  const h = new THREE.Group();
  h.position.copy(p);
  h.rotation.x = rx;
  // Built as the robot's own hand (`robot.ts`): a slim black palm, no shell on it, and thick steel fingers with
  // a black ball at every knuckle. It was a black cube with a plate of the side's colour on its back, which no
  // robot in the hall has. Round a grip the palm lies against its outside; under a handguard, beneath it.
  if (onGrip) rbox(h, m.gloss, 0.024, 0.07, 0.07, side * 0.03, 0, 0.012, 0.009);
  else rbox(h, m.gloss, 0.07, 0.022, 0.07, 0, -0.034, 0.012, 0.009);
  // Four fingers across the front of the grip, base knuckle at the palm, tips round the far side.
  for (let i = 0; i < 4; i++) {
    const y = 0.026 - i * 0.0175;
    const base = new THREE.Vector3(side * 0.028, y, -0.03), mid = new THREE.Vector3(side * 0.004, y, -0.054), tip = new THREE.Vector3(-side * 0.025, y, -0.042);
    ball(h, m.gloss, 0.0098, base.x, base.y, base.z);
    limb(h, m.metal, 0.0084, base, mid);
    ball(h, m.gloss, 0.0094, mid.x, mid.y, mid.z);
    limb(h, m.metal, 0.0078, mid, tip);
    ball(h, m.metal, 0.0078, tip.x, tip.y, tip.z - 0.002);
  }
  // The thumb along the other side, jointed the same way.
  const t0 = new THREE.Vector3(-side * 0.03, 0.03, 0.022), t1 = new THREE.Vector3(-side * 0.034, 0.035, -0.012), t2 = new THREE.Vector3(-side * 0.028, 0.037, -0.038);
  ball(h, m.gloss, 0.011, t0.x, t0.y, t0.z);
  limb(h, m.metal, 0.009, t0, t1);
  ball(h, m.gloss, 0.0096, t1.x, t1.y, t1.z);
  limb(h, m.metal, 0.0082, t1, t2);
  ball(h, m.metal, 0.0078, t2.x, t2.y, t2.z);
  g.add(h);
}

/** A robot's forearm from the wrist `w` back toward the elbow `e`, its shell on top and to the outside. */
function robotForearm(g: THREE.Object3D, m: RobotMats, w: THREE.Vector3, e: THREE.Vector3, side: number) {
  const yA = e.clone().sub(w);
  // Past the elbow and off the screen; the shell starts a fifth of the way up, so the part in view is mostly shell.
  const L = yA.length() * 1.25, S = 0.2 * yA.length();
  yA.normalize();
  const xA = new THREE.Vector3().crossVectors(yA, new THREE.Vector3(0, 1, 0)).normalize();
  const zA = new THREE.Vector3().crossVectors(xA, yA);
  const fa = new THREE.Group();
  fa.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xA, yA, zA));
  fa.position.copy(w);
  const at = (o: THREE.Mesh, y: number) => { o.position.y = y; fa.add(o); return o; };
  // The wrist ring and the bare mechanism.
  at(new THREE.Mesh(new THREE.TorusGeometry(0.027, 0.0065, 8, 24), m.metal), 0.004).rotation.x = Math.PI / 2;
  at(new THREE.Mesh(new THREE.CylinderGeometry(0.031, 0.024, L, 18), m.mech), L / 2);
  // Four actuators, steel rods out of their cylinders.
  for (const th of [1.3, 1.9, -1.3, -1.9]) {
    const x = Math.sin(th) * 0.031, z = Math.cos(th) * 0.031;
    at(new THREE.Mesh(new THREE.CylinderGeometry(0.0042, 0.0042, S, 8), m.metal), 0.01 + S / 2).position.set(x, 0.01 + S / 2, z);
    at(new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.06, 10), m.mech), S + 0.02).position.set(x, S + 0.02, z);
  }
  // The shell over the rest, open underneath. No light on the arm in the hands: a seam down its top bloomed the
  // forearm into a light tube, and the band at the shell's edge, by the wrist, was taken off on the owner's call.
  const shellLen = L - S, shellY = L - shellLen / 2;
  const t0 = -0.62 * Math.PI - side * 0.35, tl = 1.24 * Math.PI;
  at(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.043, shellLen, 24, 1, true, t0, tl), m.shell), shellY);
  g.add(fa);
}

/** Two arms in the team's sleeves, from the hands back past the edge of the screen. */
function arms(g: THREE.Group, sleeve: THREE.Material, right: THREE.Vector3, left: THREE.Vector3, foregrip = false) {
  const before = g.children.length;
  // The left arm in a group of its own, so a reload can take the hand off the handguard
  // (`userData.leftArm`, its hand's resting point in `userData.hand`).
  const la = new THREE.Group();
  la.userData.hand = left.clone();
  g.userData.leftArm = la;
  if (robotAccent) {
    const m = robotMats(robotAccent);
    robotHand(g, m, right, -0.35, 1);
    // On a foregrip the left hand closes round it upright, as the right does round the grip; otherwise it holds
    // the handguard palm up.
    robotHand(la, m, left, foregrip ? 0.05 : 0.1, -1, foregrip);
    robotForearm(g, m, right.clone().add(new THREE.Vector3(0.01, -0.03, 0.06)), new THREE.Vector3(0.16, -0.32, 0.45), 1);
    // The support arm comes in from the lower left, not straight up from under the gun at the eye.
    robotForearm(la, m, left.clone().add(foregrip ? new THREE.Vector3(-0.01, -0.035, 0.05) : new THREE.Vector3(-0.012, -0.03, 0.045)), new THREE.Vector3(-0.34, -0.34, 0.16), -1);
  } else {
    const glove = M.glove();
    hand(g, glove, right.x, right.y, right.z, -0.35);
    hand(la, glove, left.x, left.y, left.z, 0.1);
    limb(g, sleeve, 0.045, right.clone().add(new THREE.Vector3(0.01, -0.03, 0.06)), new THREE.Vector3(0.16, -0.32, 0.45));
    limb(la, sleeve, 0.045, left.clone().add(new THREE.Vector3(-0.01, -0.03, 0.04)), new THREE.Vector3(-0.2, -0.36, 0.2));
    const cuff = M.glove();
    limb(g, cuff, 0.05, right.clone().add(new THREE.Vector3(0.01, -0.03, 0.07)), right.clone().add(new THREE.Vector3(0.02, -0.06, 0.12)));
    limb(la, cuff, 0.05, left.clone().add(new THREE.Vector3(-0.01, -0.03, 0.05)), left.clone().add(new THREE.Vector3(-0.03, -0.06, 0.1)));
  }
  g.add(la);
  // Marked, so the copy a body holds in the world can drop exactly these.
  for (const c of g.children.slice(before)) c.userData.arm = true;
}

function hodl(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const steel = M.steel(), dark = M.dark(), poly = M.poly(), pink = M.pink();
  box(g, steel, 0.055, 0.075, 0.34, 0, 0.075, -0.12);
  box(g, dark, 0.032, 0.014, 0.36, 0, 0.12, -0.13);
  for (let i = 0; i < 9; i++) box(g, steel, 0.036, 0.006, 0.012, 0, 0.13, -0.28 + i * 0.035);
  box(g, poly, 0.064, 0.068, 0.27, 0, 0.07, -0.43);
  box(g, pink, 0.066, 0.012, 0.2, 0, 0.055, -0.43);
  for (let i = 0; i < 4; i++) box(g, dark, 0.067, 0.03, 0.012, 0, 0.08, -0.36 - i * 0.045);
  tube(g, steel, 0.011, 0.24, 0, 0.075, -0.66);
  tube(g, dark, 0.019, 0.06, 0, 0.075, -0.79);
  const slide = box(g, steel, 0.02, 0.02, 0.05, 0.035, 0.09, -0.02);
  box(g, poly, 0.036, 0.11, 0.05, 0, -0.025, 0.03, -0.28);
  box(g, dark, 0.008, 0.03, 0.07, 0, 0.0, -0.05);
  box(g, poly, 0.05, 0.075, 0.24, 0, 0.055, 0.18);
  box(g, dark, 0.052, 0.09, 0.02, 0, 0.045, 0.3);
  // The red dot.
  box(g, dark, 0.05, 0.012, 0.06, 0, 0.133, -0.1);
  const hood = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.006, 8, 24), dark);
  hood.position.set(0, 0.158, -0.1);
  g.add(hood);
  const glass = new THREE.Mesh(new THREE.CircleGeometry(0.02, 24), new THREE.MeshBasicMaterial({ color: '#5a2a3a', transparent: true, opacity: 0.18 }));
  glass.position.set(0, 0.158, -0.1);
  g.add(glass);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0022, 8, 6), new THREE.MeshBasicMaterial({ color: '#ff3d6a' }));
  dot.position.set(0, 0.158, -0.11);
  g.add(dot);
  const mag = new THREE.Group();
  box(mag, dark, 0.034, 0.15, 0.065, 0, -0.07, 0, 0.22);
  box(mag, pink, 0.036, 0.012, 0.067, 0, -0.14, 0.015, 0.22);
  mag.position.set(0, 0.03, -0.17);
  g.add(mag);
  arms(g, sleeve, new THREE.Vector3(0, -0.035, 0.035), new THREE.Vector3(0, 0.025, -0.44));
  return { sight: new THREE.Vector3(0, 0.158, -0.1), muzzle: new THREE.Vector3(0, 0.075, -0.83), mag, magHome: mag.position.clone(), slide };
}

function scalper(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const steel = M.steel(), dark = M.dark(), poly = M.poly(), mint = M.mint();
  box(g, poly, 0.056, 0.085, 0.3, 0, 0.065, -0.12);
  box(g, mint, 0.058, 0.01, 0.26, 0, 0.03, -0.12);
  box(g, dark, 0.03, 0.012, 0.2, 0, 0.113, -0.12);
  tube(g, steel, 0.01, 0.06, 0, 0.07, -0.3);
  tube(g, dark, 0.024, 0.2, 0, 0.07, -0.42, 0.024, 22);
  for (let i = 0; i < 3; i++) tube(g, steel, 0.025, 0.006, 0, 0.07, -0.35 - i * 0.06);
  box(g, poly, 0.03, 0.09, 0.035, 0, -0.01, -0.22, 0.1);
  const slide = box(g, steel, 0.018, 0.018, 0.04, -0.035, 0.085, -0.05);
  box(g, poly, 0.034, 0.1, 0.045, 0, -0.03, 0.03, -0.25);
  // A folded wire stock.
  box(g, steel, 0.008, 0.008, 0.2, 0.025, 0.05, 0.1);
  box(g, steel, 0.008, 0.008, 0.2, -0.025, 0.05, 0.1);
  box(g, steel, 0.058, 0.06, 0.008, 0, 0.03, 0.2);
  // A holographic sight: a frame and a mint ring.
  box(g, dark, 0.05, 0.01, 0.07, 0, 0.125, -0.08);
  box(g, dark, 0.006, 0.05, 0.05, 0.024, 0.15, -0.08);
  box(g, dark, 0.006, 0.05, 0.05, -0.024, 0.15, -0.08);
  box(g, dark, 0.054, 0.006, 0.05, 0, 0.176, -0.08);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.009, 0.0012, 6, 24), new THREE.MeshBasicMaterial({ color: '#7df0ce' }));
  ring.position.set(0, 0.15, -0.09);
  g.add(ring);
  const mag = new THREE.Group();
  box(mag, dark, 0.03, 0.2, 0.045, 0, -0.1, 0, 0.06);
  box(mag, mint, 0.032, 0.012, 0.047, 0, -0.195, 0.006, 0.06);
  mag.position.set(0, 0.02, -0.07);
  g.add(mag);
  arms(g, sleeve, new THREE.Vector3(0, -0.04, 0.03), new THREE.Vector3(0, -0.04, -0.22));
  return { sight: new THREE.Vector3(0, 0.15, -0.09), muzzle: new THREE.Vector3(0, 0.07, -0.53), mag, magHome: mag.position.clone(), slide };
}

function whale(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const steel = M.steel(), dark = M.dark(), poly = M.poly(), pink = M.pink();
  box(g, steel, 0.06, 0.07, 0.42, 0, 0.065, -0.1);
  box(g, poly, 0.07, 0.07, 0.36, 0, 0.04, -0.46);
  box(g, pink, 0.072, 0.01, 0.3, 0, 0.02, -0.46);
  tube(g, steel, 0.016, 0.6, 0, 0.07, -0.86, 0.013);
  box(g, dark, 0.05, 0.035, 0.08, 0, 0.07, -1.18);
  for (let i = 0; i < 3; i++) box(g, steel, 0.052, 0.006, 0.01, 0, 0.088, -1.155 - i * 0.025);
  // The bolt, on the right.
  const slide = new THREE.Group();
  tube(slide, steel, 0.009, 0.05, 0, 0, 0);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 10), steel);
  knob.position.set(0.05, -0.015, 0);
  slide.add(knob);
  limb(slide, steel, 0.006, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.05, -0.015, 0));
  slide.position.set(0.03, 0.09, 0.04);
  g.add(slide);
  box(g, poly, 0.04, 0.11, 0.05, 0, -0.03, 0.06, -0.3);
  box(g, poly, 0.055, 0.1, 0.3, 0, 0.04, 0.27);
  box(g, poly, 0.055, 0.03, 0.14, 0, 0.1, 0.24);
  box(g, dark, 0.058, 0.11, 0.02, 0, 0.035, 0.42);
  // Folded bipod.
  box(g, steel, 0.008, 0.008, 0.2, 0.02, 0.01, -0.68);
  box(g, steel, 0.008, 0.008, 0.2, -0.02, 0.01, -0.68);
  // The scope.
  tube(g, dark, 0.026, 0.3, 0, 0.155, -0.1);
  tube(g, dark, 0.036, 0.08, 0, 0.155, -0.28, 0.028);
  tube(g, dark, 0.032, 0.07, 0, 0.155, 0.07, 0.026);
  box(g, dark, 0.02, 0.05, 0.02, 0, 0.12, -0.18);
  box(g, dark, 0.02, 0.05, 0.02, 0, 0.12, 0.0);
  tube(g, dark, 0.012, 0.03, 0, 0.19, -0.1);
  tube(g, dark, 0.012, 0.03, 0.035, 0.155, -0.1);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.03, 24), new THREE.MeshStandardMaterial({ color: '#1b3a66', metalness: 0.9, roughness: 0.05, emissive: '#3a1050', emissiveIntensity: 0.4 }));
  lens.position.set(0, 0.155, -0.321);
  lens.rotation.y = Math.PI;
  g.add(lens);
  const mag = new THREE.Group();
  box(mag, dark, 0.04, 0.06, 0.09, 0, -0.03, 0);
  mag.position.set(0, 0.02, -0.12);
  g.add(mag);
  arms(g, sleeve, new THREE.Vector3(0, -0.04, 0.06), new THREE.Vector3(0, 0.0, -0.46));
  return { sight: new THREE.Vector3(0, 0.155, 0.12), muzzle: new THREE.Vector3(0, 0.07, -1.22), mag, magHome: mag.position.clone(), slide };
}

type Builder = (g: THREE.Group, sleeve: THREE.Material, accent: string) => Omit<GunModel, 'group'>;
// The saber exists only in energy-weapon dress; both games carry it.
const BUILD: Record<GunId, Builder> = { hodl, scalper, whale, dump, saber };

// ---- Blasters, for Trenches ---------------------------------------------------
//
// The same three in energy-weapon dress, modelled rather than boxed: each
// body is its side profile — curves, a thumbhole, a sloped shroud — extruded
// with a bevelled edge, then dressed with turned barrels and emitters, vent
// slots, screws, light running in tubes along the sides, rings round the
// barrel, a holographic sight and an energy cell where the magazine was.
// Every point a gun reports (sight, muzzle, magazine, grip, handguard) is
// where the rifle had it, so aiming, the reload and the hands all still fit.

// Black under a soft clear coat. A mirror clear coat read as silver: the hands'
// room light comes back off it at every grazing angle, which a gun mostly is.
const shell = () => black(new THREE.MeshPhysicalMaterial({ color: '#08090c', metalness: 0.15, roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.4 }));
/**
 * The light a blaster is lit with: its own colour, or in Margin Call its
 * side's (`glow` on `buildGun`) — a red side's guns glow red and a green
 * side's green. Set for the length of one `buildGun` call.
 */
let glowing: string | null = null;
const lightOf = (id: GunId) => glowing ?? BLASTERS[id].colour;
/**
 * A gun's light: its emission brought to mint's luminance whatever the hue, then scaled by `k`. At the colour
 * itself pink gave half mint's light (0.34 against 0.71), so the red side's strips, coils and emitters stayed
 * under the bloom's threshold and read as paint, where the green side's glowed.
 */
const glowOf = (id: GunId, k = 1.3) => std(lightOf(id), 0.1, 0.3, { emissive: sightGlow(lightOf(id), 0.71), emissiveIntensity: k });

/**
 * A side profile, drawn with `u` forward along the barrel and `v` up, made
 * solid `width` across with rounded edges, and laid along -z centred on x.
 */
function profile(g: THREE.Object3D, m: THREE.Material, width: number, draw: (s: THREE.Shape) => void, holes: ((p: THREE.Path) => void)[] = [], bevel = 0.005) {
  const s = new THREE.Shape();
  draw(s);
  for (const h of holes) { const p = new THREE.Path(); h(p); s.holes.push(p); }
  const geo = new THREE.ExtrudeGeometry(s, {
    depth: Math.max(0.002, width - 2 * bevel), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.9, bevelSegments: 3, curveSegments: 14,
  });
  geo.translate(0, 0, -(width - 2 * bevel) / 2);
  geo.rotateY(Math.PI / 2);
  const o = new THREE.Mesh(geo, m);
  g.add(o);
  return o;
}

/** A rounded block. */
function rbox(g: THREE.Object3D, m: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, r = 0.004, rx = 0, ry = 0, rz = 0) {
  const o = new THREE.Mesh(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2)), m);
  o.position.set(x, y, z);
  o.rotation.set(rx, ry, rz);
  g.add(o);
  return o;
}

/** A turned part along z: `rings` are [radius, z] pairs from back to front. */
function turned(g: THREE.Object3D, m: THREE.Material, y: number, rings: [number, number][], x = 0) {
  // Reversed, because the profile's z is flipped to run along the gun: without it every turned part was inside out —
  // drawn only from within, so a scope or a barrel read as a hollow, see-through shell (reported 2 Nov 2026).
  const pts = rings.map(([r, z]) => new THREE.Vector2(r, -z)).reverse();
  const geo = new THREE.LatheGeometry(pts, 24);
  geo.rotateX(Math.PI / 2);
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, 0);
  g.add(o);
  return o;
}

/** Light running in a tube along the given points. */
function lightTube(g: THREE.Object3D, m: THREE.Material, r: number, pts: [number, number, number][]) {
  const curve = new THREE.CatmullRomCurve3(pts.map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  const o = new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length * 10, r, 6), m);
  g.add(o);
  return o;
}

/** A ring round the barrel, facing along it. */
function ring(g: THREE.Object3D, m: THREE.Material, r: number, tubeR: number, y: number, z: number) {
  const o = new THREE.Mesh(new THREE.TorusGeometry(r, tubeR, 10, 32), m);
  o.position.set(0, y, z);
  g.add(o);
  return o;
}

/** Slots cut along a side: dark rounded inserts, both sides. */
function vents(g: THREE.Object3D, m: THREE.Material, halfW: number, y: number, z0: number, n: number, step: number, h = 0.02) {
  for (let i = 0; i < n; i++) for (const s of [-1, 1]) rbox(g, m, 0.004, h, step * 0.55, s * halfW, y, z0 - i * step, 0.002);
}

/** Screw heads. */
function screws(g: THREE.Object3D, m: THREE.Material, halfW: number, at: [number, number][]) {
  for (const [y, z] of at) for (const s of [-1, 1]) {
    const o = new THREE.Mesh(new THREE.CylinderGeometry(0.0035, 0.0035, 0.003, 10), m);
    o.rotation.z = Math.PI / 2;
    o.position.set(s * halfW, y, z);
    g.add(o);
  }
}

/** The grip: a raked, rounded profile under the body. */
function grip(g: THREE.Object3D, m: THREE.Material, u: number, top: number) {
  profile(g, m, 0.034, (s) => {
    s.moveTo(u + 0.03, top);
    s.lineTo(u + 0.012, top - 0.07);
    s.quadraticCurveTo(u + 0.004, top - 0.115, u - 0.03, top - 0.118);
    s.quadraticCurveTo(u - 0.05, top - 0.116, u - 0.048, top - 0.1);
    s.lineTo(u - 0.03, top);
    s.closePath();
  }, [], 0.006);
  // Finger grooves on its front.
  for (let i = 0; i < 3; i++) rbox(g, M.dark(), 0.036, 0.004, 0.012, 0, top - 0.025 - i * 0.025, -(u + 0.026 - i * 0.006), 0.002);
  // The trigger and its guard.
  const guard = new THREE.Mesh(new THREE.TorusGeometry(0.028, 0.0035, 6, 20, Math.PI), m);
  guard.rotation.set(0, Math.PI / 2, Math.PI);
  guard.position.set(0, top - 0.002, -(u + 0.055));
  g.add(guard);
  rbox(g, M.dark(), 0.006, 0.028, 0.008, 0, top - 0.016, -(u + 0.05), 0.002, 0.25);
}

/** The energy cell where the magazine was: a capsule with the charge showing through a window. */
function cell(id: GunId, r: number, h: number, tilt: number) {
  const c = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 20), M.dark());
  body.position.y = -h / 2;
  c.add(body);
  const charge = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.04, r * 1.04, h * 0.5, 20, 1, true, -0.8, 1.6), glowOf(id, 1.2));
  charge.position.y = -h * 0.48;
  c.add(charge);
  for (const y of [-h * 0.18, -h * 0.78]) {
    const band = new THREE.Mesh(new THREE.CylinderGeometry(r * 1.08, r * 1.08, h * 0.06, 20), M.steel());
    band.position.y = y;
    c.add(band);
  }
  const cap = new THREE.Mesh(new THREE.SphereGeometry(r, 16, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), M.steel());
  cap.position.y = -h;
  c.add(cap);
  c.rotation.x = tilt;
  return c;
}

/** A holographic sight: a rounded window frame on a base, and a ring of light. */
function holo(g: THREE.Object3D, id: GunId, y: number, z: number) {
  const dark = M.dark();
  rbox(g, dark, 0.04, 0.012, 0.07, 0, y - 0.034, z, 0.004);
  // A 2x optic, built to be looked through: a thin housing round a lens that fills it, short (1.2 cm
  // deep) so it is a frame and not a tunnel. Thick and deep, it took half the window when aiming.
  const frame = new THREE.Shape();
  const W = 0.026, H = 0.024, R = 0.008;
  frame.moveTo(-W + R, -H); frame.lineTo(W - R, -H); frame.quadraticCurveTo(W, -H, W, -H + R);
  frame.lineTo(W, H - R); frame.quadraticCurveTo(W, H, W - R, H); frame.lineTo(-W + R, H);
  frame.quadraticCurveTo(-W, H, -W, H - R); frame.lineTo(-W, -H + R); frame.quadraticCurveTo(-W, -H, -W + R, -H);
  const hole = new THREE.Path();
  hole.absellipse(0, 0, W - 0.0032, H - 0.0032, 0, Math.PI * 2, false, 0);
  frame.holes.push(hole);
  const fg = new THREE.ExtrudeGeometry(frame, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.001, bevelSize: 0.001, bevelSegments: 2, curveSegments: 24 });
  fg.translate(0, 0, -0.006);
  const f = new THREE.Mesh(fg, dark);
  f.position.set(0, y, z);
  g.add(f);
  // Clear glass: tinted, it hazed the whole window in the side's colour when aiming.
  const glass = new THREE.Mesh(new THREE.CircleGeometry(1, 32), new THREE.MeshBasicMaterial({ color: '#cfe6ff', transparent: true, opacity: 0.025, depthWrite: false }));
  glass.scale.set(W - 0.0032, H - 0.0032, 1);
  glass.position.set(0, y, z + 0.004);
  g.add(glass);
  // The reticle: a thin ring with four short ticks inside it and a dot, under the bloom's threshold (0.96)
  // so it stays a sharp line at 12 cm from the eye — lit brighter, its glow filled the window. The dot is
  // the one point a little over it.
  const line = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf(id), 0.85), toneMapped: false });
  const r = new THREE.Mesh(new THREE.TorusGeometry(0.0085, 0.00035, 6, 48), line);
  r.position.set(0, y, z);
  g.add(r);
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(dx ? 0.003 : 0.0007, dy ? 0.003 : 0.0007, 0.0004), line);
    t.position.set(dx * 0.0062, y + dy * 0.0062, z);
    g.add(t);
  }
  const lit = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf(id), 1.15), toneMapped: false });
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.00075, 10, 8), lit);
  dot.position.set(0, y, z);
  g.add(dot);
}

/** Where HODLER's foregrip stands, along the gun: the hands in view and a body in the world both take it there. */
const HODL_FOREGRIP = -0.32;

function pulse(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const body = shell(), dark = M.dark(), steel = M.steel(), glow = glowOf('hodl'), FG = HODL_FOREGRIP;
  // Stock, receiver and shroud in one sweep, a thumbhole through the stock.
  profile(g, body, 0.052, (s) => {
    s.moveTo(-0.32, 0.016);
    s.lineTo(-0.322, 0.096);
    s.quadraticCurveTo(-0.32, 0.118, -0.27, 0.114);
    s.lineTo(-0.06, 0.112);
    s.lineTo(0.22, 0.112);
    s.quadraticCurveTo(0.27, 0.112, 0.31, 0.1);
    s.lineTo(0.42, 0.094);
    s.quadraticCurveTo(0.465, 0.092, 0.465, 0.074);
    s.quadraticCurveTo(0.462, 0.052, 0.42, 0.05);
    s.lineTo(0.36, 0.044);
    s.quadraticCurveTo(0.32, 0.034, 0.27, 0.035);
    s.lineTo(0.06, 0.04);
    s.lineTo(0.0, 0.036);
    s.quadraticCurveTo(-0.05, 0.03, -0.09, 0.044);
    s.lineTo(-0.19, 0.056);
    s.quadraticCurveTo(-0.27, 0.0, -0.32, 0.016);
  }, [(p) => p.absellipse(-0.2, 0.086, 0.05, 0.013, 0, Math.PI * 2, false, 0)], 0.006);
  // Butt pad, top rail with its teeth, side panels.
  rbox(g, dark, 0.056, 0.105, 0.016, 0, 0.06, 0.326, 0.006);
  rbox(g, dark, 0.028, 0.01, 0.3, 0, 0.12, -0.1, 0.003);
  for (let i = 0; i < 8; i++) rbox(g, steel, 0.03, 0.005, 0.01, 0, 0.127, -0.235 + i * 0.034, 0.0015);
  rbox(g, dark, 0.056, 0.032, 0.2, 0, 0.078, -0.1, 0.008);
  screws(g, steel, 0.029, [[0.09, 0.0], [0.09, -0.19], [0.06, 0.2]]);
  vents(g, dark, 0.027, 0.074, -0.3, 5, 0.028);
  lightTube(g, glow, 0.0026, [[0.0285, 0.055, 0.02], [0.0285, 0.058, -0.2], [0.0285, 0.064, -0.3], [0.0275, 0.07, -0.42]]);
  lightTube(g, glow, 0.0026, [[-0.0285, 0.055, 0.02], [-0.0285, 0.058, -0.2], [-0.0285, 0.064, -0.3], [-0.0275, 0.07, -0.42]]);
  // The barrel, turned, with three coils and a flared emitter.
  turned(g, steel, 0.075, [[0.001, 0.4], [0.016, 0.4], [0.016, 0.48], [0.013, 0.49], [0.013, 0.59], [0.02, 0.605], [0.024, 0.63], [0.02, 0.65], [0.011, 0.652], [0.001, 0.652]]);
  // The coils and the emitter have a light of their own: they sit just under the line of sight, and through
  // the 2x optic their glow bloomed right below the aim point, so it is turned down as the aim comes in.
  // Their own colour is dark and the light all emissive, or the hands' key light kept them lit when dimmed.
  const tip = glowOf('hodl') as THREE.MeshStandardMaterial, tipCore = glowOf('hodl', 2.2) as THREE.MeshStandardMaterial;
  tip.color.set('#16161a'); tipCore.color.set('#16161a');
  for (let i = 0; i < 3; i++) ring(g, tip, 0.0175, 0.0035, 0.075, -0.51 - i * 0.03);
  ring(g, tip, 0.016, 0.003, 0.075, -0.645);
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.008, 12, 10), tipCore);
  core.position.set(0, 0.075, -0.65);
  g.add(core);
  const slide = rbox(g, steel, 0.018, 0.016, 0.05, 0.035, 0.092, -0.02, 0.005);
  grip(g, body, -0.03, 0.04);
  holo(g, 'hodl', 0.158, -0.1);
  // On heat there is no cell to change: the empty mark is where a lock steams from, the shroud's vents.
  const mag = new THREE.Group();
  mag.position.set(0, 0.085, -0.3);
  g.add(mag);
  // A vertical foregrip for the left hand (at `HODL_FOREGRIP`), after the owner's picture of a rifle's: a short rail under the
  // handguard with its teeth, a clamp with a cross-bolt, a thick grip (3.7 cm) ribbed across the hand for
  // its whole length, and an end cap painted in the side's colour — paint, not light, so nothing glows.
  rbox(g, dark, 0.022, 0.006, 0.15, 0, 0.033, FG, 0.0015);
  for (let i = 0; i < 6; i++) rbox(g, steel, 0.024, 0.004, 0.008, 0, 0.0285, FG + 0.065 - i * 0.026, 0.001);
  rbox(g, dark, 0.032, 0.014, 0.046, 0, 0.02, FG, 0.003);
  const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, 0.038, 12), steel);
  bolt.rotation.z = Math.PI / 2;
  bolt.position.set(0, 0.02, FG + 0.012);
  g.add(bolt);
  const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.007, 0.007, 0.006, 14), steel);
  knob.rotation.z = Math.PI / 2;
  knob.position.set(0.021, 0.02, FG + 0.012);
  g.add(knob);
  const pts: THREE.Vector2[] = [new THREE.Vector2(0.001, 0.013), new THREE.Vector2(0.0165, 0.013), new THREE.Vector2(0.0175, 0.006)];
  for (let i = 0; i < 7; i++) {
    const y = 0.002 - i * 0.0105;
    pts.push(new THREE.Vector2(0.0186, y), new THREE.Vector2(0.0186, y - 0.004), new THREE.Vector2(0.0164, y - 0.0065), new THREE.Vector2(0.0164, y - 0.0085));
  }
  pts.push(new THREE.Vector2(0.0178, -0.074), new THREE.Vector2(0.001, -0.074));
  const post = new THREE.Mesh(new THREE.LatheGeometry(pts, 28), body);
  post.position.set(0, 0, FG);
  g.add(post);
  const paint = std(lightOf('hodl'), 0.15, 0.55);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.0188, 0.0168, 0.013, 28), paint);
  cap.position.set(0, -0.081, FG);
  g.add(cap);
  const capRing = new THREE.Mesh(new THREE.TorusGeometry(0.018, 0.0014, 6, 28), steel);
  capRing.rotation.x = Math.PI / 2;
  capRing.position.set(0, -0.0745, FG);
  g.add(capRing);
  arms(g, sleeve, new THREE.Vector3(0, -0.035, 0.035), new THREE.Vector3(0, -0.026, FG), true);
  // On heat the strips and rings run to white with it; no gauge of lights — by the sight it was in the way of
  // aiming, and the HUD's bar already says it.
  const heat = heatGauge(g, 'hodl', [], [0, 0, 0], [glow as THREE.MeshStandardMaterial, tip]);
  // `heat` sets the coils' light afresh every frame, so this scales what it set.
  const coreK = tipCore.emissiveIntensity;
  const aim = (ads: number) => {
    const k = 1 - 0.9 * ads;
    tip.emissiveIntensity *= k;
    tipCore.emissiveIntensity = coreK * k;
  };
  return { sight: new THREE.Vector3(0, 0.158, -0.1), muzzle: new THREE.Vector3(0, 0.075, -0.65), mag, magHome: mag.position.clone(), slide, heat, aim };
}

// ---- SNIPER: FORK, chosen of five shorter candidates (about 1.1 m against the 1.67 it was). On heat: the
// lights run to white with it, and a lock steams from `magHome`.

/** The back end: a short stock (its butt at z 0.35) and receiver (its front at z -0.22), the scope, the grip. */
function railBack(g: THREE.Group, body: THREE.Material, dark: THREE.Material, steel: THREE.Material, glow: THREE.Material) {
  profile(g, body, 0.056, (s) => {
    s.moveTo(-0.34, 0.0);
    s.lineTo(-0.342, 0.098);
    s.quadraticCurveTo(-0.34, 0.124, -0.29, 0.12);
    s.quadraticCurveTo(-0.2, 0.13, -0.12, 0.108);
    s.lineTo(0.18, 0.104);
    s.quadraticCurveTo(0.215, 0.104, 0.222, 0.088);
    s.lineTo(0.222, 0.032);
    s.lineTo(0.1, 0.022);
    s.lineTo(-0.02, 0.026);
    s.lineTo(-0.1, 0.022);
    s.lineTo(-0.16, 0.04);
    s.quadraticCurveTo(-0.26, -0.02, -0.34, 0.0);
  }, [(p) => p.absellipse(-0.22, 0.074, 0.055, 0.015, 0, Math.PI * 2, false, 0)], 0.007);
  rbox(g, dark, 0.06, 0.11, 0.018, 0, 0.055, 0.348, 0.007);
  screws(g, steel, 0.03, [[0.085, -0.05], [0.085, -0.17], [0.05, 0.12]]);
  for (const x of [-0.0295, 0.0295]) lightTube(g, glow, 0.003, [[x, 0.05, 0.12], [x, 0.06, -0.05], [x, 0.064, -0.21]]);
  // The scope: a turned tube with bells at both ends, on two mounts, its lens lit.
  turned(g, dark, 0.155, [[0.001, -0.06], [0.03, -0.06], [0.03, -0.02], [0.022, 0.0], [0.022, 0.19], [0.033, 0.24], [0.035, 0.3], [0.03, 0.305]]);
  for (const z of [-0.16, 0.0]) rbox(g, dark, 0.026, 0.05, 0.022, 0, 0.122, z, 0.005);
  turned(g, dark, 0.19, [[0.001, 0.09], [0.011, 0.09], [0.011, 0.115], [0.001, 0.115]]);
  ring(g, glow, 0.03, 0.0025, 0.155, -0.295);
  const lens = new THREE.Mesh(new THREE.CircleGeometry(0.029, 24), new THREE.MeshStandardMaterial({ color: '#1b1030', metalness: 0.9, roughness: 0.05, emissive: lightOf('whale'), emissiveIntensity: 0.25 }));
  lens.position.set(0, 0.155, -0.304);
  lens.rotation.y = Math.PI;
  g.add(lens);
  grip(g, body, -0.06, 0.03);
  const slide = new THREE.Group();
  rbox(slide, steel, 0.02, 0.02, 0.05, 0, 0, 0, 0.006);
  rbox(slide, glow, 0.022, 0.005, 0.03, 0, 0.012, 0, 0.002);
  slide.position.set(0.035, 0.092, 0.04);
  g.add(slide);
  return slide;
}

/** The muzzle's core: a bright point the bolt leaves from. */
function railCore(g: THREE.Group, z: number) {
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 10), glowOf('whale', 2.2));
  core.position.set(0, 0.07, z);
  g.add(core);
}

function railFinish(g: THREE.Group, sleeve: THREE.Material, glows: THREE.Material[], slide: THREE.Group, muzzleZ: number, left: THREE.Vector3, steam: THREE.Vector3): Omit<GunModel, 'group'> {
  const mag = new THREE.Group();
  mag.position.copy(steam);
  g.add(mag);
  arms(g, sleeve, new THREE.Vector3(0, -0.04, 0.06), left);
  const heat = heatGauge(g, 'whale', [], [0, 0, 0], glows as THREE.MeshStandardMaterial[]);
  return { sight: new THREE.Vector3(0, 0.155, 0.12), muzzle: new THREE.Vector3(0, 0.07, muzzleZ), mag, magHome: mag.position.clone(), slide, heat };
}

/** FORK: the classic railgun — two flat rails held by clamps, open between, the charge running down the gap. */
function rail(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const body = shell(), dark = M.dark(), steel = M.steel(), glow = glowOf('whale');
  const slide = railBack(g, body, dark, steel, glow);
  for (const x of [-0.023, 0.023]) {
    profile(g, body, 0.01, (s) => {
      s.moveTo(0.2, 0.1);
      s.lineTo(0.72, 0.094);
      s.lineTo(0.78, 0.07);
      s.lineTo(0.72, 0.046);
      s.lineTo(0.2, 0.04);
    }, [(p) => p.absellipse(0.38, 0.07, 0.07, 0.011, 0, Math.PI * 2, false, 0), (p) => p.absellipse(0.555, 0.07, 0.07, 0.011, 0, Math.PI * 2, false, 0)], 0.003).position.x = x;
    // Windows cut through each rail, so the charge between them shows from the side.
    rbox(g, glow, 0.003, 0.024, 0.5, x * 0.62, 0.07, -0.47, 0.0012);
  }
  rbox(g, glow, 0.006, 0.006, 0.54, 0, 0.07, -0.48, 0.002);
  for (const z of [-0.3, -0.47, -0.64]) {
    rbox(g, steel, 0.066, 0.012, 0.018, 0, 0.104, z, 0.004);
    rbox(g, steel, 0.066, 0.012, 0.018, 0, 0.036, z, 0.004);
    for (const x of [-0.031, 0.031]) rbox(g, steel, 0.006, 0.07, 0.018, x, 0.07, z, 0.002);
  }
  rbox(g, body, 0.04, 0.012, 0.15, 0, 0.026, -0.4, 0.004);
  railCore(g, -0.74);
  return railFinish(g, sleeve, [glow], slide, -0.76, new THREE.Vector3(0, -0.01, -0.4), new THREE.Vector3(0, 0.08, -0.5));
}

/***
 * The saber: a turned hilt held upright in both hands, and a metre of blade
 * in the side's colour — a white core, a glow round it and a haze round that,
 * all of it bright enough for the bloom to carry. The blade's pieces are in
 * `userData.blade`, so the view can make it hum, and their group in
 * `userData.bladeG`, so it can run the blade out of the hilt when it is lit;
 * `userData.hilt` is what a cut turns, the hands being on it.
 */
function saber(g: THREE.Group, _sleeve: THREE.Material, accent: string): Omit<GunModel, 'group'> {
  const steel = M.steel(), dark = M.dark();
  const hilt = new THREE.Group();
  const pts = [[0.001, -0.13], [0.017, -0.13], [0.019, -0.12], [0.016, -0.11], [0.016, 0.06], [0.02, 0.07], [0.02, 0.1],
    [0.024, 0.12], [0.024, 0.135], [0.015, 0.135], [0.015, 0.128], [0.001, 0.128]].map(([r, y]) => new THREE.Vector2(r, y));
  hilt.add(new THREE.Mesh(new THREE.LatheGeometry(pts, 28), steel));
  // Ridges to grip, a dark shroud at the emitter, and the switch lit in the blade's colour.
  for (let i = 0; i < 6; i++) {
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.0168, 0.0026, 6, 24), dark);
    r.rotation.x = Math.PI / 2;
    r.position.y = -0.095 + i * 0.024;
    hilt.add(r);
  }
  const shroud = new THREE.Mesh(new THREE.CylinderGeometry(0.0255, 0.022, 0.03, 24, 1, true), dark);
  shroud.position.y = 0.11;
  hilt.add(shroud);
  const lit = std(accent, 0.1, 0.3, { emissive: accent, emissiveIntensity: 2 });
  const button = rbox(hilt, lit, 0.01, 0.018, 0.008, 0, 0.082, -0.022, 0.003);
  const blade: THREE.Mesh[] = [];
  // The blade in a group of its own at the emitter, so the view can run it out of the hilt by its height.
  const bladeG = new THREE.Group();
  bladeG.position.y = 0.135;
  hilt.add(bladeG);
  const glow = new THREE.Color(accent).multiplyScalar(1.8);
  for (const [r, colour, opacity] of [[0.008, new THREE.Color(1.5, 1.5, 1.5), 1], [0.016, glow, 0.7], [0.028, glow, 0.08]] as const) {
    const m = new THREE.MeshBasicMaterial({
      color: colour, transparent: opacity < 1, opacity, depthWrite: opacity >= 1,
      blending: opacity < 1 ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    const b = new THREE.Mesh(new THREE.CapsuleGeometry(r, 0.98, 4, 16), m);
    b.position.y = 0.49 + r;
    bladeG.add(b);
    blade.push(b);
  }
  // Upright, the top leaning forward and across, as a guard holds it.
  hilt.position.set(0, 0, 0);
  hilt.rotation.set(-0.95, 0, 0.42);
  g.add(hilt);
  // A bright point at the tip, lit while the blade shoots out.
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 10), new THREE.MeshBasicMaterial({
    color: new THREE.Color(accent).multiplyScalar(3), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
  }));
  tip.position.y = 0.99;
  bladeG.add(tip);
  g.userData.blade = blade;
  g.userData.bladeG = bladeG;
  g.userData.tip = tip;
  g.userData.hilt = hilt;
  hilt.updateMatrix();
  const on = (y: number) => new THREE.Vector3(0, y, 0).applyMatrix4(hilt.matrix);
  // Both gloved hands on the hilt itself, with a short cuff, and no sleeves
  // back to the shoulders: a cut swings the hilt round the hands, and arms
  // fixed at the shoulder would sweep across the screen with it.
  const glove = M.glove();
  const rm = robotAccent ? robotMats(robotAccent) : null;
  for (const y of [-0.02, -0.088]) {
    const hd = new THREE.Group();
    hd.position.y = y;
    if (rm) {
      // A robot's fist: a black palm round the hilt, steel fingers across its front, a steel thumb on top, a wrist ring and a shell cuff.
      const palm = new THREE.Mesh(new THREE.CapsuleGeometry(0.028, 0.028, 4, 14), rm.gloss);
      palm.scale.set(1, 1, 1.15);
      palm.position.z = 0.006;
      hd.add(palm);
      for (let i = 0; i < 4; i++) {
        const fy = 0.021 - i * 0.014;
        const a = new THREE.Vector3(0.025, fy, -0.022), b = new THREE.Vector3(-0.025, fy, -0.022);
        ball(hd, rm.gloss, 0.0075, a.x, a.y, a.z);
        limb(hd, rm.metal, 0.0064, a, b);
        ball(hd, rm.metal, 0.0066, b.x, b.y, b.z);
      }
      limb(hd, rm.metal, 0.0075, new THREE.Vector3(-0.024, 0.03, 0.01), new THREE.Vector3(-0.014, 0.034, -0.02));
      const wr = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.0055, 8, 20), rm.metal);
      wr.position.set(0, -0.008, 0.036);
      wr.rotation.x = 1.2;
      hd.add(wr);
      limb(hd, rm.shell, 0.026, new THREE.Vector3(0, -0.012, 0.048), new THREE.Vector3(0, -0.022, 0.075));
      hd.userData.arm = true;
      hilt.add(hd);
      continue;
    }
    // A fist round the hilt: the palm wrapped about it, a ridge of knuckles in front, the thumb on top.
    const fist = new THREE.Mesh(new THREE.CapsuleGeometry(0.03, 0.03, 4, 14), glove);
    fist.scale.set(1, 1, 1.15);
    fist.position.z = 0.004;
    hd.add(fist);
    rbox(hd, glove, 0.05, 0.05, 0.022, 0, 0, -0.026, 0.008);
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.01, 0.03, 4, 8), glove);
    thumb.position.set(-0.022, 0.028, -0.004);
    thumb.rotation.z = 0.5;
    hd.add(thumb);
    // A short wrist; no sleeve, which raised in a cut would point back at the eye.
    limb(hd, glove, 0.025, new THREE.Vector3(0, -0.005, 0.03), new THREE.Vector3(0, -0.02, 0.07));
    hd.userData.arm = true;
    hilt.add(hd);
  }
  return { sight: new THREE.Vector3(0, 0.2, 0), muzzle: on(1.13), mag: button, magHome: button.position.clone(), slide: null };
}

/* The id the remaining candidate sets (`HODL_LOOKS`, `ZAPPER_LOOKS`) light themselves with. */
const SG = 'hodl' as const;

/** A lit core at a muzzle. */
function core(g: THREE.Object3D, r: number, x: number, y: number, z: number, id: GunId = SG) {
  const c = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 10), glowOf(id, 2.2));
  c.position.set(x, y, z);
  g.add(c);
}

/**
 * A heat gauge on a gun that runs on heat: a light at each of `spots`, neon in the
 * side's colour at rest (brought to one brightness, as the sight dots are),
 * running to white-hot one by one as it heats. `trims` are the gun's other
 * lights, which run to white with the heat as a whole. Locked, it all flickers.
 */
function heatGauge(g: THREE.Object3D, id: GunId, spots: [number, number, number][], size: [number, number, number], trims: THREE.MeshStandardMaterial[] = []): NonNullable<GunModel['heat']> {
  const n = spots.length;
  const neon = sightGlow(lightOf(id), 1.1), hot = new THREE.Color('#f4f6ff'), hc = new THREE.Color();
  const lights: THREE.MeshStandardMaterial[] = [];
  for (const [x, y, z] of spots) {
    const m = new THREE.MeshStandardMaterial({ color: lightOf(id), emissive: neon, emissiveIntensity: 1, roughness: 0.3 });
    lights.push(m);
    rbox(g, m, size[0], size[1], size[2], x, y, z, 0.0012);
  }
  const base = trims.map((m) => ({ m, c: m.emissive.clone(), k: m.emissiveIntensity }));
  return (h, locked, t) => {
    const k = Math.min(1, Math.max(0, h));
    const flick = locked ? 0.55 + 0.45 * Math.abs(Math.sin(t * 22)) : 1;
    const lit = k * n;
    lights.forEach((m, i) => {
      const f = locked ? 1 : Math.min(1, Math.max(0, lit - i));
      m.emissive.copy(hc.copy(neon).lerp(hot, f));
      m.emissiveIntensity = (1 + 0.8 * f) * flick;
    });
    const w = Math.pow(k, 1.6);
    for (const b of base) {
      b.m.emissive.copy(b.c).lerp(hot, w);
      b.m.emissiveIntensity = b.k * (1 + 0.6 * w) * flick;
    }
  };
}

// ---- DUMPER, the shotgun, in SCALPER's dress (asked for): its stepped slide, the deep block with slanted ribs
// over a plate that glows with the heat, bright metal at the muzzle, guard, heel and butt, three-dot sights, the
// raked grip and the skeleton stock — chunkier. Chosen of five drawn side by side; the shared body is kept as
// `sgBody` so a shotgun's front end can be tried again on it.

type SgOpts = { front: number; stock: 'skeleton' | 'stub'; block: number; ribs: number; width?: number };

/** The body every candidate shares, `front` being how far forward the slide runs (z = -front). */
function sgBody(g: THREE.Group, o: SgOpts) {
  const body = shell(), dark = M.dark(), glow = glowOf('dump');
  const silver = black(std('#b4bac3', 0.9, 0.3));
  const W = o.width ?? 0.048, F = o.front;
  profile(g, body, W, (s) => {
    s.moveTo(-0.13, 0.068);
    s.lineTo(-0.135, 0.114);
    s.lineTo(-0.115, 0.132);
    s.lineTo(0.12, 0.132);
    s.lineTo(0.136, 0.12);
    s.lineTo(F - 0.01, 0.12);
    s.lineTo(F, 0.106);
    s.lineTo(F, 0.076);
    s.lineTo(F - 0.016, 0.068);
    s.closePath();
  }, [], 0.004);
  profile(g, body, W + 0.008, (s) => {
    s.moveTo(0.06, 0.07);
    s.lineTo(F - 0.02, 0.07);
    s.quadraticCurveTo(F - 0.004, 0.068, F - 0.004, 0.05);
    s.lineTo(F - 0.006, o.block + 0.016);
    s.quadraticCurveTo(F - 0.012, o.block, F - 0.03, o.block);
    s.lineTo(0.08, o.block);
    s.quadraticCurveTo(0.062, o.block + 0.002, 0.06, o.block + 0.022);
    s.closePath();
  }, [], 0.006);
  const plate = new THREE.MeshStandardMaterial({ color: '#140c0a', emissive: '#000000', roughness: 0.6, metalness: 0.2 });
  const mid = (0.07 + o.block) / 2, depth = 0.07 - o.block - 0.02;
  const len = (F - 0.12) * 0.8;
  rbox(g, plate, W + 0.0095, depth, len, 0, mid, -(0.09 + len / 2), 0.004);
  for (const x of [-1, 1]) for (let i = 0; i < o.ribs; i++) rbox(g, dark, 0.004, depth - 0.004, 0.008, x * (W / 2 + 0.0055), mid, -0.1 - i * (len / o.ribs), 0.0015, -0.5);
  // A grille and slots on the slide, a dark strip down its top.
  for (const x of [-1, 1]) {
    for (let i = 0; i < 5; i++) rbox(g, dark, 0.003, 0.013, 0.003, x * (W / 2 + 0.0005), 0.108, 0.072 - i * 0.006, 0.001);
    for (const y of [0.104, 0.096]) rbox(g, dark, 0.003, 0.003, 0.04, x * (W / 2 + 0.0005), y, -0.06, 0.001);
  }
  const slide = rbox(g, dark, W - 0.012, 0.004, F * 0.55, 0, 0.1235, -F * 0.6, 0.0015);
  // Three-dot sights, the rear notched block and the front post on its base, as on the zapper.
  const dot = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf('dump')), toneMapped: false });
  const rearDot = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf('dump'), 1.0), toneMapped: false });
  rbox(g, dark, 0.036, 0.024, 0.03, 0, 0.144, 0.0, 0.003);
  for (const x of [-0.0125, 0.0125]) {
    rbox(g, dark, 0.009, 0.016, 0.03, x, 0.16, 0.0, 0.0015);
    ball(g, rearDot, 0.001, x, 0.164, 0.0155);
  }
  rbox(g, dark, 0.018, 0.03, 0.024, 0, 0.136, -(F - 0.03), 0.003);
  rbox(g, dark, 0.005, 0.016, 0.006, 0, 0.158, -(F - 0.03), 0.0015);
  ball(g, dot, 0.0018, 0, 0.164, -(F - 0.0335));
  // The grip, raked back, a carbon panel and a bright heel plate; the guard in bright metal.
  profile(g, body, 0.034, (s) => {
    s.moveTo(-0.04, 0.072);
    s.lineTo(0.022, 0.072);
    s.lineTo(0.022, 0.045);
    s.lineTo(0.008, 0.04);
    s.lineTo(-0.012, -0.042);
    s.quadraticCurveTo(-0.018, -0.06, -0.01, -0.072);
    s.lineTo(-0.068, -0.072);
    s.quadraticCurveTo(-0.076, -0.062, -0.07, -0.046);
    s.lineTo(-0.044, 0.05);
    s.quadraticCurveTo(-0.04, 0.062, -0.04, 0.072);
    s.closePath();
  }, [], 0.005);
  rbox(g, dark, 0.037, 0.07, 0.034, 0, -0.012, 0.035, 0.005, -0.24);
  rbox(g, silver, 0.038, 0.01, 0.064, 0, -0.075, 0.039, 0.003);
  profile(g, silver, 0.022, (s) => {
    s.moveTo(0.012, 0.048);
    s.lineTo(0.066, 0.048);
    s.lineTo(0.066, 0.012);
    s.quadraticCurveTo(0.066, 0.0, 0.054, 0.0);
    s.lineTo(0.022, 0.0);
    s.quadraticCurveTo(0.004, 0.002, 0.002, 0.02);
    s.closePath();
  }, [(h) => h.absellipse(0.036, 0.022, 0.02, 0.013, 0, Math.PI * 2, false, 0)], 0.003);
  rbox(g, dark, 0.006, 0.022, 0.007, 0, 0.026, -0.03, 0.002, 0.3);
  if (o.stock === 'skeleton') {
    profile(g, body, 0.032, (s) => {
      s.moveTo(-0.12, 0.124);
      s.lineTo(-0.3, 0.112);
      s.lineTo(-0.315, 0.096);
      s.lineTo(-0.315, -0.035);
      s.lineTo(-0.3, -0.046);
      s.lineTo(-0.27, -0.046);
      s.lineTo(-0.08, 0.04);
      s.lineTo(-0.12, 0.07);
      s.closePath();
    }, [(h) => { h.moveTo(-0.14, 0.104); h.lineTo(-0.288, 0.095); h.lineTo(-0.288, -0.022); h.lineTo(-0.135, 0.05); h.closePath(); }], 0.004);
    rbox(g, silver, 0.036, 0.155, 0.012, 0, 0.033, 0.318, 0.004);
  } else {
    // A stub stock: a short block and a bright pad, for a gun meant for the corners.
    profile(g, body, 0.04, (s) => {
      s.moveTo(-0.12, 0.124);
      s.lineTo(-0.2, 0.118);
      s.lineTo(-0.21, 0.1);
      s.lineTo(-0.21, 0.03);
      s.lineTo(-0.19, 0.016);
      s.lineTo(-0.1, 0.05);
      s.lineTo(-0.12, 0.07);
      s.closePath();
    }, [], 0.005);
    rbox(g, silver, 0.042, 0.1, 0.012, 0, 0.067, 0.214, 0.004);
  }
  return { body, dark, glow, silver, plate, slide };
}

/** Six lights down the seam as the heat gauge, the plate behind the ribs and the gun's other lights running to white. */
function sgFinish(g: THREE.Group, sleeve: THREE.Material, o: SgOpts, parts: ReturnType<typeof sgBody>, muzzle: THREE.Vector3, left: THREE.Vector3, trims: THREE.Material[] = []): Omit<GunModel, 'group'> {
  const W = o.width ?? 0.048, spots: [number, number, number][] = [];
  for (let i = 0; i < 6; i++) for (const x of [-1, 1]) spots.push([x * (W / 2 + 0.0045), 0.084, -0.13 - i * ((o.front - 0.2) / 6)]);
  const heat = heatGauge(g, 'dump', spots, [0.003, 0.006, 0.014], [parts.plate, parts.glow as THREE.MeshStandardMaterial, ...trims as THREE.MeshStandardMaterial[]]);
  const mag = new THREE.Group();
  mag.position.set(0, (0.07 + o.block) / 2, -0.22);
  g.add(mag);
  arms(g, sleeve, new THREE.Vector3(0, -0.035, 0.035), left);
  return { sight: new THREE.Vector3(0, 0.164, -0.1), muzzle, mag, magHome: mag.position.clone(), slide: parts.slide, heat };
}

/** A big bright bore at `y`, `z`: a turned silver crown, the dark bore inside and a ring of light. */
function sgBore(g: THREE.Group, parts: ReturnType<typeof sgBody>, r: number, x: number, y: number, z: number) {
  turned(g, parts.silver, y, [[r * 0.62, z - 0.002], [r, z - 0.002], [r, z + 0.02], [r * 0.86, z + 0.026], [r * 0.62, z + 0.026]], x);
  turned(g, parts.dark, y, [[0.001, z + 0.004], [r * 0.62, z + 0.004], [r * 0.62, z + 0.024], [0.001, z + 0.024]], x);
  const o = ring(g, parts.glow, r * 0.66, 0.0018, y, -(z + 0.025));
  o.position.x = x;
  core(g, r * 0.3, x, y, -(z + 0.012), 'dump');
}

/**
 * DUMP: a spread gun — nine bores in a three-by-three grid in a wide bright plate, one for each of its nine
 * pellets (each pellet's bolt leaves from its own bore), the block flared out to meet the plate.
 */
function dump(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const o: SgOpts = { front: 0.44, stock: 'skeleton', block: -0.008, ribs: 12, width: 0.056 };
  const p = sgBody(g, o);
  profile(g, p.body, 0.09, (s) => {
    s.moveTo(0.34, 0.124); s.lineTo(0.43, 0.13); s.lineTo(0.43, 0.046); s.lineTo(0.34, 0.056); s.closePath();
  }, [], 0.006);
  rbox(g, p.silver, 0.1, 0.09, 0.012, 0, 0.088, -0.436, 0.006);
  const bores: THREE.Vector3[] = [];
  for (const y of [0.114, 0.088, 0.062]) for (const x of [-0.027, 0, 0.027]) {
    sgBore(g, p, 0.0105, x, y, 0.44);
    bores.push(new THREE.Vector3(x, y, -0.47));
  }
  for (const x of [-0.046, 0.046]) for (const y of [0.116, 0.06]) rbox(g, p.glow, 0.003, 0.004, 0.08, x, y, -0.39, 0.0012);
  return { ...sgFinish(g, sleeve, o, p, new THREE.Vector3(0, 0.088, -0.47), new THREE.Vector3(0, -0.048, -0.3)), bores };
}

/*
 * Candidate looks for SCALPER after the owner's reference picture of a
 * sci-fi bullpup: a chunky panelled body with thin trim lines, a square nose
 * with a big bore over vent slots, a cylinder in a recess along the side, a
 * box sight on a mount, a grip inside a frame that runs forward as the
 * trigger guard, and a squared stock. One shape, four finishes; it reports
 * the zapper's own points, so the hands and aiming fit.
 */
type ZapFinish = { shell: THREE.Material; panel: THREE.Material; trim: THREE.Material; litCell: boolean };

/** A rectangular sight tube along -z, open at both ends, with a lit ring and dot at its front glass. */
function boxSight(g: THREE.Object3D, mat: THREE.Material, panel: THREE.Material, y: number, zFront: number, len: number) {
  const W = 0.021, H = 0.018, w = 0.015, h = 0.012;
  const sh = new THREE.Shape();
  sh.moveTo(-W, -H); sh.lineTo(W, -H); sh.lineTo(W, H); sh.lineTo(-W, H); sh.closePath();
  const hole = new THREE.Path();
  hole.moveTo(-w, -h); hole.lineTo(-w, h); hole.lineTo(w, h); hole.lineTo(w, -h); hole.closePath();
  sh.holes.push(hole);
  const geo = new THREE.ExtrudeGeometry(sh, { depth: len, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 2 });
  const o = new THREE.Mesh(geo, mat);
  o.position.set(0, y, zFront);
  g.add(o);
  // Dark caps at both ends, framing the window.
  for (const z of [zFront - 0.004, zFront + len + 0.004]) {
    const cap = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.002, bevelSize: 0.0035, bevelSegments: 2 }), panel);
    cap.scale.set(1.08, 1.1, 1);
    cap.position.set(0, y, z - 0.006);
    g.add(cap);
  }
  const lit = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf(SG)), toneMapped: false });
  const r = new THREE.Mesh(new THREE.TorusGeometry(0.006, 0.0009, 6, 24), lit);
  r.position.set(0, y, zFront + 0.006);
  g.add(r);
  const dot = new THREE.Mesh(new THREE.SphereGeometry(0.0011, 10, 8), lit);
  dot.position.set(0, y, zFront + 0.006);
  g.add(dot);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(w * 2, h * 2), new THREE.MeshBasicMaterial({ color: lightOf(SG), transparent: true, opacity: 0.05 }));
  glass.position.set(0, y, zFront + 0.008);
  g.add(glass);
}

function zapLook(f: ZapFinish) {
  return (g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> => {
    const { shell: body, panel, trim } = f;
    const steel = M.steel(), glow = glowOf(SG);
    // Chunky, as the picture is: 16 cm tall over 77 cm, 7 cm across.
    const W = 0.07, P = W + 0.005, T = W + 0.008;
    profile(g, body, W, (s) => {
      s.moveTo(0.5, -0.005);
      s.lineTo(0.5, 0.148);
      s.lineTo(0.475, 0.162);
      s.lineTo(0.06, 0.162);
      s.lineTo(0.03, 0.155);
      s.lineTo(-0.24, 0.155);
      s.lineTo(-0.27, 0.14);
      s.lineTo(-0.27, -0.03);
      s.lineTo(-0.255, -0.045);
      s.lineTo(-0.21, -0.045);
      s.lineTo(-0.17, 0.0);
      s.lineTo(-0.06, 0.005);
      s.lineTo(0.0, -0.005);
      s.closePath();
    }, [], 0.008);
    // The nose: a dark frame, a big bore with the bolt's light in it, vent slots under.
    rbox(g, panel, P, 0.15, 0.04, 0, 0.078, -0.482, 0.009);
    turned(g, panel, 0.115, [[0.001, 0.5], [0.03, 0.5], [0.03, 0.515], [0.023, 0.518], [0.001, 0.518]]);
    ring(g, glow, 0.019, 0.003, 0.115, -0.518);
    core(g, 0.011, 0, 0.115, -0.51);
    for (let i = 0; i < 4; i++) rbox(g, M.dark(), 0.007, 0.04, 0.006, -0.021 + i * 0.014, 0.035, -0.504, 0.002);
    // Panels: the top of the nose, a rail along the bottom, a wedge behind the sight, the stock's flank and butt.
    rbox(g, panel, P, 0.024, 0.13, 0, 0.155, -0.4, 0.005);
    rbox(g, panel, P, 0.026, 0.32, 0, 0.008, -0.29, 0.005);
    rbox(g, panel, P, 0.028, 0.11, 0, 0.146, -0.03, 0.005);
    rbox(g, panel, P, 0.09, 0.07, 0, 0.07, 0.205, 0.006);
    rbox(g, panel, P, 0.17, 0.02, 0, 0.055, 0.268, 0.006);
    // The side recess and the cylinder lying in it, out past the flank, banded in steel.
    rbox(g, panel, P - 0.002, 0.05, 0.18, 0, 0.09, -0.34, 0.006);
    const cyl = f.litCell ? glowOf(SG, 1.1) : M.dark();
    for (const x of [-1, 1]) {
      turned(g, cyl, 0.09, [[0.001, 0.26], [0.02, 0.26], [0.02, 0.42], [0.001, 0.42]], x * 0.03);
      for (const z of [0.28, 0.4]) turned(g, steel, 0.09, [[0.001, z], [0.022, z], [0.022, z + 0.012], [0.001, z + 0.012]], x * 0.03);
    }
    // Trim lines along the body and round the stock.
    rbox(g, trim, T, 0.0025, 0.34, 0, 0.026, -0.3, 0.001);
    rbox(g, trim, T, 0.0025, 0.2, 0, 0.128, -0.15, 0.001);
    rbox(g, trim, T, 0.0025, 0.13, 0, 0.14, 0.16, 0.001);
    rbox(g, trim, T, 0.1, 0.0025, 0, 0.065, 0.242, 0.001);
    // A charging slot with its knob, and the box sight on its mount, its indicators lit.
    rbox(g, panel, P, 0.008, 0.08, 0, 0.112, -0.2, 0.002);
    const slide = rbox(g, steel, T + 0.008, 0.008, 0.016, 0, 0.112, -0.18, 0.003);
    rbox(g, panel, 0.036, 0.022, 0.11, 0, 0.173, -0.09, 0.005);
    boxSight(g, body, panel, 0.198, -0.165, 0.13);
    for (let i = 0; i < 3; i++) for (const x of [-1, 1]) rbox(g, glow, 0.003, 0.009, 0.006, x * 0.0245, 0.198, -0.06 - i * 0.011, 0.001);
    // The grip, raked, inside a frame that runs forward under the body as the guard.
    profile(g, body, 0.034, (s) => {
      s.moveTo(0.015, 0.0);
      s.lineTo(-0.01, -0.105);
      s.quadraticCurveTo(-0.015, -0.12, -0.035, -0.121);
      s.lineTo(-0.06, -0.119);
      s.quadraticCurveTo(-0.07, -0.113, -0.065, -0.1);
      s.lineTo(-0.04, 0.0);
      s.closePath();
    }, [], 0.005);
    rbox(g, panel, 0.037, 0.05, 0.03, 0, -0.065, 0.04, 0.005, -0.24);
    profile(g, panel, 0.028, (s) => {
      s.moveTo(0.01, -0.005);
      s.lineTo(0.15, -0.005);
      s.lineTo(0.14, -0.023);
      s.lineTo(0.05, -0.085);
      s.lineTo(-0.008, -0.091);
      s.lineTo(-0.004, -0.075);
      s.closePath();
    }, [(h) => { h.moveTo(0.018, -0.017); h.lineTo(0.016, -0.071); h.lineTo(0.044, -0.071); h.lineTo(0.112, -0.017); h.closePath(); }], 0.004);
    rbox(g, trim, 0.031, 0.0025, 0.07, 0, -0.08, -0.025, 0.001, 0.5);
    rbox(g, M.dark(), 0.006, 0.024, 0.008, 0, -0.027, -0.03, 0.002, 0.3);
    const mag = cell(SG, 0.013, 0.08, 0);
    mag.position.set(0, 0.12, 0.15);
    g.add(mag);
    arms(g, sleeve, new THREE.Vector3(0, -0.07, 0.03), new THREE.Vector3(0, -0.03, -0.3));
    return { sight: new THREE.Vector3(0, 0.198, -0.1), muzzle: new THREE.Vector3(0, 0.115, -0.52), mag, magHome: mag.position.clone(), slide };
  };
}

const gold = () => black(std('#c9a24a', 0.85, 0.35));
const matte = (c: string) => black(new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.15, roughness: 0.55, clearcoat: 0.2, clearcoatRoughness: 0.5 }));

export const HODL_LOOKS = [
  { name: 'AS PICTURED', blurb: 'pale grey, graphite panels, gold lines', build: (g: THREE.Group, sl: THREE.Material) => zapLook({ shell: matte('#cfccc6'), panel: matte('#3a3c42'), trim: gold(), litCell: false })(g, sl) },
  { name: 'BLACK & GOLD', blurb: 'black shell, carbon panels, gold lines', build: (g: THREE.Group, sl: THREE.Material) => zapLook({ shell: shell(), panel: M.dark(), trim: gold(), litCell: false })(g, sl) },
  { name: 'BLACK & NEON', blurb: 'black shell, graphite panels, lines in the side colour', build: (g: THREE.Group, sl: THREE.Material) => zapLook({ shell: shell(), panel: matte('#33353b'), trim: glowOf(SG), litCell: false })(g, sl) },
  { name: 'TEAM PANELS', blurb: 'graphite shell, panels in the side colour, steel lines, lit cell', build: (g: THREE.Group, sl: THREE.Material) => zapLook({ shell: matte('#2b2d33'), panel: matte(new THREE.Color(lightOf(SG)).multiplyScalar(0.55).getStyle()), trim: black(std('#9aa0a8', 0.9, 0.3)), litCell: true })(g, sl) },
];

/*
 * Candidate looks for SCALPER after the owner's second reference picture:
 * a long receiver with a rail and flip-up sights at both ends, a window cut
 * through its middle, a toothed handguard below, a skeleton stock, round steel
 * caps, slashed vents and a light line stepping along the side. In the window
 * sits the magazine, as asked: an oval vial lit in the side's colour, ringed
 * in steel, which a reload draws out to the side and pushes back in.
 */
function zapWindow(f: ZapFinish, id: GunId = SG) {
  return (g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> => {
    const { shell: body, panel, trim } = f;
    const steel = M.steel(), glow = glowOf(id);
    const W = 0.06, P = W + 0.005, X = W / 2 + 0.001;
    // The receiver, the window cut clean through it.
    profile(g, body, W, (s) => {
      s.moveTo(0.5, 0.035);
      s.lineTo(0.5, 0.128);
      s.lineTo(0.488, 0.14);
      s.lineTo(-0.1, 0.14);
      s.lineTo(-0.125, 0.128);
      s.lineTo(-0.125, 0.06);
      s.lineTo(-0.07, 0.03);
      s.lineTo(0.12, 0.02);
      s.lineTo(0.13, 0.035);
      s.closePath();
    }, [(h) => {
      const x0 = 0.04, x1 = 0.33, y0 = 0.05, y1 = 0.112, r = 0.016;
      h.moveTo(x0 + r, y0); h.lineTo(x1 - r, y0); h.quadraticCurveTo(x1, y0, x1, y0 + r); h.lineTo(x1, y1 - r);
      h.quadraticCurveTo(x1, y1, x1 - r, y1); h.lineTo(x0 + r, y1); h.quadraticCurveTo(x0, y1, x0, y1 - r); h.lineTo(x0, y0 + r);
      h.quadraticCurveTo(x0, y0, x0 + r, y0);
    }], 0.006);
    let mag: THREE.Group, level: GunModel['level'], heat: GunModel['heat'], magOut: THREE.Vector3 | undefined;
    {
      // A rod down the window's middle into the nose: the barrel the vial feeds.
      turned(g, steel, 0.081, [[0.001, 0.24], [0.0055, 0.24], [0.0055, 0.34], [0.001, 0.34]]);
      // The vial: a lit oval of glass with a brighter core, steel caps, a cone at its back and steel rings round it.
      mag = new THREE.Group();
      const glass = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), new THREE.MeshStandardMaterial({
        color: lightOf(id), emissive: lightOf(id), emissiveIntensity: 0.9, transparent: true, opacity: 0.82, roughness: 0.1, metalness: 0.1,
      }));
      glass.scale.set(0.024, 0.024, 0.07);
      mag.add(glass);
      const coreM = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.08, 4, 12), glowOf(id, 2.4));
      coreM.rotation.x = Math.PI / 2;
      mag.add(coreM);
      // The charge drains from the front back as shots go, and the glass dims with it.
      const glassM = glass.material as THREE.MeshStandardMaterial;
      const levelV = (f: number) => {
        const k = Math.max(0.04, Math.min(1, f));
        coreM.scale.y = k;
        coreM.position.z = 0.049 * (1 - k);
        glassM.emissiveIntensity = 0.15 + 0.75 * k;
      };
      // Heat: the vial runs from the side's colour to white-hot, and flickers while it is locked.
      const coreMat = coreM.material as THREE.MeshStandardMaterial;
      const cool = new THREE.Color(lightOf(id)), hot = new THREE.Color('#fff2e2'), hc = new THREE.Color();
      const heatV = (h: number, locked: boolean, t: number) => {
        const k = Math.pow(Math.min(1, Math.max(0, h)), 1.4);
        hc.copy(cool).lerp(hot, k);
        const flick = locked ? 0.55 + 0.45 * Math.abs(Math.sin(t * 22)) : 1;
        glassM.color.copy(hc); glassM.emissive.copy(hc); glassM.emissiveIntensity = (0.9 + 1.1 * k) * flick;
        coreMat.color.copy(hc); coreMat.emissive.copy(hc); coreMat.emissiveIntensity = (2.4 + 2.2 * k) * flick;
      };
      for (const z of [-0.03, -0.01, 0.01, 0.03]) {
        const k = Math.sqrt(1 - (z / 0.07) ** 2);
        const r = new THREE.Mesh(new THREE.TorusGeometry(0.0245 * k, 0.0022, 6, 24), steel);
        r.position.z = z;
        mag.add(r);
      }
      const capF = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.016, 0.016, 18), steel);
      capF.rotation.x = Math.PI / 2;
      capF.position.z = -0.074;
      mag.add(capF);
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.016, 0.03, 18), steel);
      cone.rotation.x = -Math.PI / 2;
      cone.position.z = 0.082;
      mag.add(cone);
      mag.position.set(0, 0.081, -0.15);
      g.add(mag);
      level = levelV; heat = heatV; magOut = new THREE.Vector3(-0.22, 0.06, 0);
    }
    // The rail with its teeth, and flip-up sights at both ends, lit dots on the line of sight.
    rbox(g, panel, 0.03, 0.012, 0.56, 0, 0.146, -0.2, 0.003);
    for (let i = 0; i < 16; i++) rbox(g, steel, 0.032, 0.004, 0.012, 0, 0.154, 0.06 - i * 0.034, 0.0015);
    const dot = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf(id)), toneMapped: false });
    // The rear sight sits 16 cm in front of the eye when aiming: at 8 cm its ears filled half the screen.
    const sightM = M.dark();
    rbox(g, sightM, 0.034, 0.012, 0.02, 0, 0.158, -0.02, 0.003);
    for (const x of [-0.013, 0.013]) {
      rbox(g, sightM, 0.004, 0.018, 0.008, x, 0.172, -0.02, 0.0015);
      ball(g, dot, 0.0016, x, 0.178, -0.0155);
    }
    rbox(g, sightM, 0.022, 0.014, 0.02, 0, 0.159, -0.46, 0.003);
    rbox(g, sightM, 0.005, 0.03, 0.006, 0, 0.175, -0.46, 0.0015);
    ball(g, dot, 0.0019, 0, 0.178, -0.4565);
    // The nose: dark layered plates, a bore with the bolt's light in it.
    rbox(g, panel, P, 0.1, 0.03, 0, 0.083, -0.5, 0.007);
    rbox(g, panel, P + 0.006, 0.07, 0.012, 0, 0.083, -0.476, 0.004);
    turned(g, panel, 0.095, [[0.001, 0.51], [0.016, 0.51], [0.016, 0.528], [0.012, 0.53], [0.001, 0.53]]);
    ring(g, glow, 0.0105, 0.0024, 0.095, -0.53);
    core(g, 0.007, 0, 0.095, -0.525, id);
    // The toothed handguard under the front.
    rbox(g, panel, 0.056, 0.04, 0.3, 0, 0.015, -0.28, 0.008);
    for (let i = 0; i < 8; i++) rbox(g, panel, 0.05, 0.02, 0.013, 0, -0.012, -0.16 - i * 0.033, 0.003);
    // Slashed vents above the window's front, round steel caps, a cocking knob.
    for (let i = 0; i < 5; i++) rbox(g, panel, P, 0.022, 0.006, 0, 0.124, -0.33 - i * 0.014, 0.0015, 0.6);
    // Steel caps: lighter than the shell, not as light as the guard on the pistol, which bloomed this close to the eye.
    const bright = black(std('#7d838c', 0.85, 0.38));
    for (const [y, z] of [[0.1, 0.0], [0.115, 0.245], [0.032, -0.05]] as const) for (const x of [-1, 1]) {
      const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.004, 20), bright);
      disc.rotation.z = Math.PI / 2;
      disc.position.set(x * (x === 1 || z < 0.2 ? X + 0.001 : 0.022), y, z);
      g.add(disc);
    }
    const slide = rbox(g, steel, 0.012, 0.012, 0.02, 0.036, 0.12, 0.02, 0.003);
    // The light line: along the bottom, up behind the window and back along the top; and one over the window.
    for (const x of [-X, X]) {
      lightTube(g, trim, 0.0022, [[x, 0.04, -0.47], [x, 0.04, -0.2], [x, 0.04, -0.03], [x, 0.09, 0.01], [x, 0.122, 0.05], [x, 0.122, 0.1]]);
      lightTube(g, trim, 0.0022, [[x, 0.124, -0.08], [x, 0.124, -0.2], [x, 0.124, -0.3]]);
    }
    // The grip with its guard, and the skeleton stock round to a dark butt.
    grip(g, body, -0.03, 0.03);
    profile(g, body, 0.04, (s) => {
      s.moveTo(-0.1, 0.14);
      s.lineTo(-0.255, 0.136);
      s.quadraticCurveTo(-0.29, 0.135, -0.29, 0.1);
      s.lineTo(-0.29, -0.06);
      s.quadraticCurveTo(-0.29, -0.085, -0.265, -0.085);
      s.lineTo(-0.1, -0.085);
      s.lineTo(-0.075, -0.06);
      s.lineTo(-0.1, 0.05);
      s.closePath();
    }, [(h) => { h.moveTo(-0.13, 0.112); h.lineTo(-0.12, 0.045); h.lineTo(-0.1, -0.058); h.lineTo(-0.258, -0.058); h.lineTo(-0.258, 0.108); h.closePath(); }], 0.005);
    rbox(g, panel, 0.046, 0.21, 0.02, 0, 0.028, 0.297, 0.006);
    for (const y of [-0.04, 0.0, 0.04, 0.08]) rbox(g, M.dark(), 0.048, 0.006, 0.022, 0, y, 0.297, 0.002);
    rbox(g, trim, 0.042, 0.003, 0.12, 0, 0.126, 0.19, 0.001);
    arms(g, sleeve, new THREE.Vector3(0, -0.04, 0.03), new THREE.Vector3(0, -0.012, -0.3));
    return {
      sight: new THREE.Vector3(0, 0.178, -0.1), muzzle: new THREE.Vector3(0, 0.095, -0.535),
      mag, magHome: mag.position.clone(), slide, magOut, level, heat,
    } as Omit<GunModel, 'group'>;
  };
}

export const ZAPPER_LOOKS = [
  { name: 'AS PICTURED', blurb: 'pale grey, graphite panels, lines in the side colour', build: (g: THREE.Group, sl: THREE.Material) => zapWindow({ shell: matte('#d6d3ce'), panel: matte('#2c2e33'), trim: glowOf(SG), litCell: true })(g, sl) },
  { name: 'BLACK & GOLD', blurb: 'black shell, carbon panels, gold lines', build: (g: THREE.Group, sl: THREE.Material) => zapWindow({ shell: shell(), panel: M.dark(), trim: gold(), litCell: true })(g, sl) },
  { name: 'BLACK & NEON', blurb: 'black shell, graphite panels, lines in the side colour', build: (g: THREE.Group, sl: THREE.Material) => zapWindow({ shell: shell(), panel: matte('#33353b'), trim: glowOf(SG), litCell: true })(g, sl) },
  { name: 'TEAM PANELS', blurb: 'graphite shell, panels in the side colour, steel lines', build: (g: THREE.Group, sl: THREE.Material) => zapWindow({ shell: matte('#2b2d33'), panel: matte(new THREE.Color(lightOf(SG)).multiplyScalar(0.55).getStyle()), trim: black(std('#9aa0a8', 0.9, 0.3)), litCell: true })(g, sl) },
];

/** One of a set of candidate looks, dressed as `buildGun` dresses a blaster. */
export function candidateLook(set: 'hodl' | 'zapper', i: number, glow?: string, robot?: string): GunModel {
  const group = new THREE.Group();
  glowing = glow ?? null;
  robotAccent = robot ?? null;
  const parts = { hodl: HODL_LOOKS, zapper: ZAPPER_LOOKS }[set][i].build(group, std('#111', 0, 0.85));
  glowing = null;
  robotAccent = null;
  return { group, ...parts };
}

/**
 * SCALPER in the pistol's dress, asked for once it ran on heat and had no
 * magazine for the vial to be: a stepped slide, a deep block under the barrel
 * with slanted ribs, a bright guard and heel, a ring at the muzzle, three-dot
 * sights, and a skeleton stock. Its heat shows on the gun: the row of eight
 * lights along the seam fills and runs to white-hot, and a plate behind the
 * ribs glows white through them. Locked, it all flickers, and the
 * steam comes out between the ribs (`mag` is that spot; nothing is reloaded).
 */
function zapperLaw(g: THREE.Group, sleeve: THREE.Material): Omit<GunModel, 'group'> {
  const id = 'scalper' as const;
  const body = shell(), dark = M.dark(), glow = glowOf(id);
  const silver = black(std('#b4bac3', 0.9, 0.3));
  // The slide, stepped down from its rear block to the front.
  profile(g, body, 0.04, (s) => {
    s.moveTo(-0.13, 0.07);
    s.lineTo(-0.135, 0.11);
    s.lineTo(-0.115, 0.126);
    s.lineTo(0.12, 0.126);
    s.lineTo(0.135, 0.116);
    s.lineTo(0.41, 0.116);
    s.lineTo(0.42, 0.104);
    s.lineTo(0.42, 0.078);
    s.lineTo(0.405, 0.07);
    s.closePath();
  }, [], 0.004);
  // The deep block under the barrel, and the plate behind its ribs that glows with the heat.
  profile(g, body, 0.048, (s) => {
    s.moveTo(0.06, 0.072);
    s.lineTo(0.41, 0.072);
    s.quadraticCurveTo(0.425, 0.07, 0.425, 0.052);
    s.lineTo(0.423, 0.012);
    s.quadraticCurveTo(0.418, -0.004, 0.4, -0.004);
    s.lineTo(0.08, -0.004);
    s.quadraticCurveTo(0.062, -0.002, 0.06, 0.018);
    s.closePath();
  }, [], 0.006);
  const plate = new THREE.MeshStandardMaterial({ color: '#140c0a', emissive: '#000000', roughness: 0.6, metalness: 0.2 });
  rbox(g, plate, 0.0495, 0.05, 0.28, 0, 0.034, -0.24, 0.004);
  for (const x of [-1, 1]) for (let i = 0; i < 12; i++) rbox(g, dark, 0.004, 0.046, 0.007, x * 0.0265, 0.034, -0.115 - i * 0.0225, 0.0015, -0.5);
  // Eight lights along the seam: neon in the side's colour (brought to one brightness, as the sight dots are,
  // or the pink ones read as paint), and the heat gauge, running to white-hot one by one.
  const neon = sightGlow(lightOf(id), 1.1);
  const lights: THREE.MeshStandardMaterial[] = [];
  for (let i = 0; i < 8; i++) {
    const m = new THREE.MeshStandardMaterial({ color: lightOf(id), emissive: neon, emissiveIntensity: 1, roughness: 0.3 });
    lights.push(m);
    for (const x of [-1, 1]) rbox(g, m, 0.003, 0.006, 0.014, x * 0.0205, 0.082, -0.14 - i * 0.03, 0.0012);
  }
  // A grille and two slots on the slide. No light by the grip or on the stock: the lights are the heat gauge's alone.
  for (const x of [-1, 1]) {
    for (let i = 0; i < 5; i++) rbox(g, dark, 0.003, 0.012, 0.003, x * 0.0205, 0.104, 0.072 - i * 0.006, 0.001);
    for (const y of [0.1, 0.093]) rbox(g, dark, 0.003, 0.003, 0.03, x * 0.0205, y, -0.06, 0.001);
  }
  const slide = rbox(g, dark, 0.032, 0.004, 0.25, 0, 0.1175, -0.27, 0.0015);
  // The muzzle: a bright ring with the bolt's light in it, and a knob below.
  turned(g, silver, 0.093, [[0.001, 0.405], [0.015, 0.405], [0.015, 0.432], [0.012, 0.436], [0.008, 0.436], [0.008, 0.425], [0.001, 0.425]]);
  ring(g, glow, 0.0076, 0.0017, 0.093, -0.433);
  core(g, 0.0065, 0, 0.093, -0.428, id);
  turned(g, dark, 0.03, [[0.001, 0.418], [0.014, 0.418], [0.014, 0.44], [0.011, 0.444], [0.001, 0.444]]);
  // Three-dot sights raised on a block and a tall post, the line of sight about 4 cm over the slide:
  // a centimetre over it, the slide's flat top filled the lower half of the screen when aiming.
  // The rear is about 14 cm from the eye.
  // The rear: one block with a notch — two short ears grown out of its top, not posts standing on it.
  // The front: a low post on a base of its own. Tall posts read as loose sticks when aiming.
  const dot = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf(id)), toneMapped: false });
  // The rear dots sit 12 cm from the eye: at full neon their glow bloomed into blots either side of the
  // target, so they are smaller and just over the bloom's threshold, and the front dot carries the light.
  const rearDot = new THREE.MeshBasicMaterial({ color: sightGlow(lightOf(id), 1.0), toneMapped: false });
  rbox(g, dark, 0.034, 0.026, 0.03, 0, 0.139, 0.0, 0.003);
  for (const x of [-0.0125, 0.0125]) {
    rbox(g, dark, 0.009, 0.016, 0.03, x, 0.157, 0.0, 0.0015);
    ball(g, rearDot, 0.001, x, 0.16, 0.0155);
  }
  rbox(g, dark, 0.018, 0.032, 0.024, 0, 0.132, -0.4, 0.003);
  rbox(g, dark, 0.005, 0.018, 0.006, 0, 0.156, -0.4, 0.0015);
  ball(g, dot, 0.0018, 0, 0.16, -0.3965);
  // The grip, raked back and flared at its heel, a carbon panel and a bright heel plate.
  profile(g, body, 0.032, (s) => {
    s.moveTo(-0.04, 0.072);
    s.lineTo(0.022, 0.072);
    s.lineTo(0.022, 0.045);
    s.lineTo(0.008, 0.04);
    s.lineTo(-0.012, -0.042);
    s.quadraticCurveTo(-0.018, -0.06, -0.01, -0.072);
    s.lineTo(-0.068, -0.072);
    s.quadraticCurveTo(-0.076, -0.062, -0.07, -0.046);
    s.lineTo(-0.044, 0.05);
    s.quadraticCurveTo(-0.04, 0.062, -0.04, 0.072);
    s.closePath();
  }, [], 0.005);
  rbox(g, dark, 0.035, 0.07, 0.034, 0, -0.012, 0.035, 0.005, -0.24);
  rbox(g, silver, 0.036, 0.01, 0.064, 0, -0.075, 0.039, 0.003);
  // The trigger guard in bright metal, and the trigger in it.
  profile(g, silver, 0.02, (s) => {
    s.moveTo(0.012, 0.048);
    s.lineTo(0.066, 0.048);
    s.lineTo(0.066, 0.012);
    s.quadraticCurveTo(0.066, 0.0, 0.054, 0.0);
    s.lineTo(0.022, 0.0);
    s.quadraticCurveTo(0.004, 0.002, 0.002, 0.02);
    s.closePath();
  }, [(h) => h.absellipse(0.036, 0.022, 0.02, 0.013, 0, Math.PI * 2, false, 0)], 0.003);
  rbox(g, dark, 0.006, 0.022, 0.007, 0, 0.026, -0.03, 0.002, 0.3);
  // A skeleton stock to a bright butt plate.
  profile(g, body, 0.03, (s) => {
    s.moveTo(-0.12, 0.118);
    s.lineTo(-0.3, 0.106);
    s.lineTo(-0.315, 0.09);
    s.lineTo(-0.315, -0.035);
    s.lineTo(-0.3, -0.046);
    s.lineTo(-0.27, -0.046);
    s.lineTo(-0.08, 0.04);
    s.lineTo(-0.12, 0.07);
    s.closePath();
  }, [(h) => { h.moveTo(-0.14, 0.098); h.lineTo(-0.288, 0.089); h.lineTo(-0.288, -0.022); h.lineTo(-0.135, 0.05); h.closePath(); }], 0.004);
  rbox(g, silver, 0.034, 0.15, 0.012, 0, 0.03, 0.318, 0.004);
  // Where the steam comes out: between the ribs.
  const mag = new THREE.Group();
  mag.position.set(0, 0.034, -0.24);
  g.add(mag);
  const hot = new THREE.Color('#f4f6ff'), hc = new THREE.Color();
  const heat = (h: number, locked: boolean, t: number) => {
    const k = Math.min(1, Math.max(0, h));
    const flick = locked ? 0.55 + 0.45 * Math.abs(Math.sin(t * 22)) : 1;
    const lit = k * lights.length;
    lights.forEach((m, i) => {
      // Cold, the side's neon; heated, this light runs to white-hot.
      const f = locked ? 1 : Math.min(1, Math.max(0, lit - i));
      hc.copy(neon).lerp(hot, f);
      m.emissive.copy(hc);
      m.emissiveIntensity = (1 + 0.8 * f) * flick;
    });
    // The plate behind the ribs: dark, then white light through them, from a third of the way up — white only, no ember.
    const e = Math.min(1, Math.max(0, (k - 0.3) / 0.7));
    plate.emissive.copy(hot);
    plate.emissiveIntensity = e * 1.6 * flick;
  };
  arms(g, sleeve, new THREE.Vector3(0, -0.04, 0.03), new THREE.Vector3(0, -0.03, -0.26));
  return { sight: new THREE.Vector3(0, 0.16, -0.1), muzzle: new THREE.Vector3(0, 0.093, -0.44), mag, magHome: mag.position.clone(), slide, heat };
}

const BLAST: Record<GunId, Builder> = { hodl: pulse, scalper: zapperLaw, whale: rail, dump, saber };

/**
 * A gun, or with `blaster` its energy-weapon dress. `accent` is the saber's
 * blade: the side's colour.
 */
export function buildGun(id: GunId, sleeveColour: string, blaster = false, accent = '#ff6f86', glow?: string, robot?: string): GunModel {
  const group = new THREE.Group();
  // The sleeve is the team's colour, dyed dark: a glowing arm would outshine the sight.
  const sleeve = std(new THREE.Color(sleeveColour).multiplyScalar(0.1).getStyle(), 0, 0.85);
  glowing = glow ?? null;
  robotAccent = robot ?? null;
  const parts = (blaster ? BLAST : BUILD)[id](group, sleeve, accent);
  glowing = null;
  robotAccent = null;
  group.traverse((o) => { o.frustumCulled = false; });
  return { group, ...parts };
}

/**
 * A copy of a gun for a character's hands in the world, pointing +z, with its
 * muzzle marked, and where a body takes hold of it: the grip, the handguard
 * (close enough to the shoulder for an arm to reach, as a person holds one),
 * and the butt, which sits in the right shoulder.
 */
const SUPPORT: Record<GunId, THREE.Vector3> = {
  hodl: new THREE.Vector3(0, -0.035, HODL_FOREGRIP),
  scalper: new THREE.Vector3(0, -0.005, -0.26),
  dump: new THREE.Vector3(0, -0.01, -0.28),
  whale: new THREE.Vector3(0, 0.02, -0.21),
  saber: new THREE.Vector3(0, -0.07, 0.03),
};
// A saber has no stock: their butt is where the hands are, so nothing is pushed into a shoulder.
const BUTT: Record<GunId, THREE.Vector3> = {
  hodl: new THREE.Vector3(0, 0.055, 0.32),
  scalper: new THREE.Vector3(0, 0.03, 0.32),
  dump: new THREE.Vector3(0, 0.033, 0.32),
  whale: new THREE.Vector3(0, 0.05, 0.34),
  saber: new THREE.Vector3(0, 0, 0.05),
};

export function worldGun(id: GunId, blaster = false, accent = '#ff6f86', glow?: string): { group: THREE.Group; muzzle: THREE.Object3D; grip: THREE.Object3D; support: THREE.Object3D; butt: THREE.Object3D } {
  const g = new THREE.Group();
  const m = buildGun(id, '#000', blaster, accent, glow);
  // Drop the arms: in the world the body holds it.
  const drop: THREE.Object3D[] = [];
  m.group.traverse((c) => { if (c.userData.arm) drop.push(c); });
  for (const c of drop) c.removeFromParent();
  const muzzle = new THREE.Object3D();
  muzzle.position.copy(m.muzzle);
  m.group.add(muzzle);
  // Where a body's hands take hold: the grip, and the handguard or foregrip.
  const grip = new THREE.Object3D();
  grip.position.set(0, -0.03, 0.03);
  m.group.add(grip);
  const support = new THREE.Object3D();
  support.position.copy(SUPPORT[id]);
  // A vertical foregrip is taken upright, as the grip is, not from under a handguard palm up.
  support.userData.foregrip = id === 'hodl';
  m.group.add(support);
  const butt = new THREE.Object3D();
  butt.position.copy(BUTT[id]);
  m.group.add(butt);
  m.group.rotation.y = Math.PI;
  m.group.scale.setScalar(1.15);
  mergeByMaterial(m.group, [muzzle, grip, support, butt]);
  g.add(m.group);
  return { group: g, muzzle, grip, support, butt };
}
