/**
 * Margin Call — the picture. Reads the simulation and never writes to it.
 *
 * Two scenes, drawn one after the other: the hall through the player's eyes,
 * then the gun in their hands on a cleared depth buffer, so the gun never
 * sinks into a wall. Bloom after both, so the neon and the muzzle flash glow
 * the same way.
 *
 * Bodies are drawn between the last two steps (`alpha`), so the picture is
 * smooth at any refresh rate while the simulation stays at 60 Hz.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FXAAPass } from 'three/examples/jsm/postprocessing/FXAAPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ALLY_COLOUR, BLASTERS, BOXES, MC, boxLocalX, boxLocalZ, TEAM_COLOUR, WEAPONS, type GunId, type Mode } from './data.ts';
import { buildGun, worldGun, type GunModel } from './guns.ts';
import { eyeY, type Actor, type Sim, type SimEvent } from './sim.ts';
import { buildWorld } from './world.ts';
import { WHITE, guardLook, whiteLook, type Look } from './heads.ts';
import { buildSuit, type SuitRig } from './suit.ts';
import { buildMan, manModel } from './man.ts';
import * as sfx from './audio.ts';

/** `hfov`: the horizontal field of view in degrees, as shooters give it (see `verticalFov`). */
export type Settings = { hfov: number; quality: 'high' | 'low' };

/**
 * The vertical field of view (what three.js takes) for a horizontal one on a
 * screen of this aspect. It was 80° vertical, which on a 16:9 screen is 112°
 * across — wider than any shooter's default (CS2 about 106, Valorant 103) —
 * and stretched the picture toward its edges, read as everything looking
 * long. Narrower than 4:3 (a phone held upright) the vertical angle is held
 * at what 4:3 gives, rather than opening past 90°.
 */
export const verticalFov = (hfov: number, aspect: number) =>
  (2 * Math.atan(Math.tan((hfov * Math.PI) / 360) / Math.max(aspect, 4 / 3)) * 180) / Math.PI;

/**
 * The guns' black parts take a fraction of the scene's room light. Under the
 * full reflection a black body comes back mid-grey at every grazing angle, which
 * a gun in the hands mostly is; per-material intensity needs the map set on it.
 */
export function quietBlack(o: THREE.Object3D, env: THREE.Texture, k: number) {
  o.traverse((m) => {
    if (!(m as THREE.Mesh).isMesh) return;
    for (const x of ([] as THREE.Material[]).concat((m as THREE.Mesh).material)) {
      if (!x.userData.black) continue;
      const s = x as THREE.MeshStandardMaterial;
      s.envMap = env;
      s.envMapIntensity = k;
    }
  });
}

/**
 * A reload by hand, for a gun whose magazine leaves to the side (the zapper's
 * vial): the left hand leaves the handguard for the vial, draws it out and
 * down past the screen's edge, comes back with a full one, pushes it home and
 * returns to the handguard. `r` is the reload's progress, 0 to 1, on the same
 * beats as the drop-out reload: out by 0.4, away until 0.55, in by 0.75.
 */
const RL = { grab: new THREE.Vector3(-0.05, -0.028, 0.0), away: new THREE.Vector3(0, -0.24, 0.1), z: new THREE.Vector3(0, 0, 1) };
const rlP = new THREE.Vector3(), rlG = new THREE.Vector3(), rlO = new THREE.Vector3(), rlH = new THREE.Vector3();
const ease = (t: number) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
function handReload(gm: GunModel, la: THREE.Object3D, r: number) {
  const H = la.userData.hand as THREE.Vector3;
  rlG.copy(gm.magHome).add(RL.grab);
  rlO.copy(gm.magHome).addScaledVector(gm.magOut!, 1.3).add(RL.away);
  let carry = true, turn = 0.75;
  if (r < 0.15) { rlP.lerpVectors(H, rlG, ease(r / 0.15)); turn *= ease(r / 0.15); carry = false; }
  else if (r < 0.4) rlP.lerpVectors(rlG, rlO, ease((r - 0.15) / 0.25));
  else if (r < 0.55) rlP.copy(rlO);
  else if (r < 0.75) rlP.lerpVectors(rlO, rlG, ease((r - 0.55) / 0.2));
  else { const k = ease((r - 0.75) / 0.15); rlP.lerpVectors(rlG, H, k); turn *= 1 - k; carry = false; }
  // Turned round the hand, so the palm faces the vial, and moved so the hand lands on the point.
  la.quaternion.setFromAxisAngle(RL.z, turn);
  rlH.copy(H).applyQuaternion(la.quaternion);
  la.position.copy(rlP).sub(rlH);
  gm.mag.position.copy(gm.magHome);
  if (carry) gm.mag.position.add(rlP).sub(rlG);
  gm.mag.visible = true;
}

type Snap = { x: number; y: number; z: number; yaw: number; crouch: number };

type ActorView = {
  root: THREE.Group;
  body: THREE.Group;
  shoes: THREE.Object3D[];
  gun: THREE.Group;
  muzzle: THREE.Object3D;
  weapon: GunId;
  flash: THREE.Sprite;
  flashUntil: number;
  mats: THREE.MeshStandardMaterial[];
  hitUntil: number;
  phase: number;
  stride: number;
  tag: THREE.Sprite | null;
  /** A meme's face, a sticker that always looks at you. */
  sticker: THREE.Sprite | null;
  /** A suited meme's skeleton, posed every frame. */
  rig: SuitRig | null;
  /** While a death plays out, the body stays. */
};

const glowTexture = (() => {
  let t: THREE.Texture | null = null;
  return () => {
    if (t) return t;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    r.addColorStop(0, 'rgba(255,255,255,1)');
    r.addColorStop(0.25, 'rgba(255,220,170,0.9)');
    r.addColorStop(0.6, 'rgba(255,140,90,0.25)');
    r.addColorStop(1, 'rgba(255,120,80,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, 128, 128);
    // A star of four spikes.
    g.globalCompositeOperation = 'lighter';
    g.fillStyle = 'rgba(255,230,190,0.6)';
    for (const a of [0, Math.PI / 2]) {
      g.save(); g.translate(64, 64); g.rotate(a);
      g.beginPath(); g.moveTo(-64, 0); g.lineTo(0, -5); g.lineTo(64, 0); g.lineTo(0, 5); g.fill();
      g.restore();
    }
    t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
})();

/** A soft, lumpy puff for gun smoke and dust. */
const smokeTexture = (() => {
  let t: THREE.Texture | null = null;
  return () => {
    if (t) return t;
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    let seed = 3;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 14; i++) {
      const x = 40 + rnd() * 48, y = 40 + rnd() * 48, r = 18 + rnd() * 26;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.32)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, 128, 128);
    }
    t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
})();

/** What a bullet struck at (x, y, z): the box it is on, or the floor and ceiling. */
function surfaceAt(x: number, y: number, z: number): sfx.Surface {
  for (const b of BOXES) {
    if (Math.abs(boxLocalX(b, x, z)) <= b.w / 2 + 0.06 && Math.abs(boxLocalZ(b, x, z)) <= b.d / 2 + 0.06 && y >= b.y - 0.06 && y <= b.y + b.h + 0.06) {
      // The stage, the tiers and the seats sound of wood, a booth's panels of a wall.
      return b.kind === 'stage' || b.kind === 'tier' || b.kind === 'seats' ? 'desk' : b.kind === 'booth' || b.kind === 'partition' ? 'wall' : b.kind;
    }
  }
  return 'floor';
}

function holeTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, 'rgba(0,0,0,0.95)');
  r.addColorStop(0.3, 'rgba(10,6,6,0.85)');
  r.addColorStop(0.55, 'rgba(40,30,30,0.35)');
  r.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function labelSprite(text: string, colour: string, w = 256, h = 64, size = 34): THREE.Sprite {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d')!;
  g.font = `700 ${size}px Menlo, monospace`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,0.7)';
  g.strokeText(text, w / 2, h / 2);
  g.fillStyle = colour;
  g.fillText(text, w / 2, h / 2);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
  s.renderOrder = 10;
  return s;
}

/**
 * A figure on the rigged model once it has loaded (`man.ts`), the built suit
 * until then: one of Trenches' nine in a black suit, or a Margin Call guard in
 * its side's jumpsuit and mask (`heads.ts`).
 */
function buildFigure(look: Look, shadows: boolean) {
  const gltf = manModel();
  const rig = gltf ? buildMan(gltf, look, { shadows }) : buildSuit(look, { shadows });
  return { body: rig.root, gun: rig.gun, mats: rig.mats, shoes: [] as THREE.Object3D[], sticker: null as THREE.Sprite | null, rig };
}
// Trenches is all against all, so everybody is the same white robot; the team match dresses each side in its colour.
const lookOf = (team: 0 | 1, mode: Mode) => (mode === 'ffa' ? whiteLook() : guardLook(team));

/** What a body breaks into, and the colour its hits spark in: the side's, or the white robot's in Trenches. */
const burstOf = (a: Actor, mode: Mode) => (mode === 'ffa' ? WHITE : TEAM_COLOUR[a.team]);
const sideOf = burstOf;

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
};

const HIP: Record<GunId, THREE.Vector3> = {
  hodl: new THREE.Vector3(0.17, -0.2, -0.5),
  scalper: new THREE.Vector3(0.16, -0.19, -0.44),
  dump: new THREE.Vector3(0.16, -0.2, -0.45),
  whale: new THREE.Vector3(0.18, -0.21, -0.56),
  saber: new THREE.Vector3(0.3, -0.31, -0.55),
};
// The rifle's optic is a 2x sight: the eye comes up close (its window about half the screen high) and the
// world is magnified by `adsFov` 37, half the hip's 67.7 vertical in tangent.
const ADS_DIST: Record<GunId, number> = { hodl: 0.12, scalper: 0.24, whale: 0.1, dump: 0.24, saber: 0 };
/** A saber's blade: the side's colour, or the brand's red in Trenches. */
const bladeOf = (_skin: Actor['skin'], team: 0 | 1, mode: Mode) => (mode === 'ffa' ? '#ff6f86' : TEAM_COLOUR[team]);
/**
 * A saber's cuts. The hands are on the hilt, so a cut is two things over
 * time: where the hands are (an offset from the saber's rest, in metres, in
 * the camera's frame: x right, y up, z back toward the eye) and which way the
 * blade points (a direction in the same frame). Each cut winds up to `from`,
 * sweeps through to `to` — the blade swinging round in front, through the
 * crosshair, the hands carried along an arc — then comes back to rest.
 */
type Grip = { hand: THREE.Vector3; dir: THREE.Vector3 };
const grip = (hx: number, hy: number, hz: number, dx: number, dy: number, dz: number): Grip =>
  ({ hand: new THREE.Vector3(hx, hy, hz), dir: new THREE.Vector3(dx, dy, dz).normalize() });
/** At rest: hands low on the right, the blade up, across and leaning away. */
const REST = grip(0, 0, 0, -0.24, 0.53, -0.81);
type Cut = { from: Grip; to: Grip; reach: number };
/** Two cuts in turn, the owner's choice of the four there were: the flat and the overhead went. */
const CUTS: Cut[] = [
  // Forehand: cocked over the right shoulder, down through the middle to the low left.
  { from: grip(0.05, 0.25, 0.08, 0.45, 0.85, 0.25), to: grip(-0.3, 0.02, -0.08, -0.7, -0.6, -0.4), reach: 0.7 },
  // Backhand: from over the left shoulder, down through to the low right.
  { from: grip(-0.3, 0.25, 0.05, -0.55, 0.8, 0.2), to: grip(0.05, 0.02, -0.08, 0.75, -0.5, -0.4), reach: 0.7 },
];

/** Drawn, the saber's hilt comes up for this long before its blade fires out. */
const IGNITE_AFTER = 0.15;
/** How long the drawn saber's blade takes to run out of the hilt. */
const IGNITE_S = 0.32;
const smooth = (t: number) => t * t * (3 - 2 * t);
const qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), FWD = new THREE.Vector3(0, 0, -1);
/** Turn `a` toward `b` by `t` along the great circle, leaning the middle toward the front by `reach`. */
function swingDir(out: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3, t: number, reach = 0) {
  qa.setFromUnitVectors(a, b);
  qb.identity().slerp(qa, t);
  out.copy(a).applyQuaternion(qb).addScaledVector(FWD, reach * Math.sin(Math.PI * t));
  return out.normalize();
}
/** Where the hands are and which way the blade points, `f` (0..1) of the way through a swing. */
function cutGrip(out: Grip, cut: Cut, f: number) {
  const { from, to } = cut;
  if (f < 0.14) {
    const t = smooth(f / 0.14);
    out.hand.lerpVectors(REST.hand, from.hand, t);
    swingDir(out.dir, REST.dir, from.dir, t);
  } else if (f < 0.34) {
    // The cut itself: fast through the middle, the hands on an arc out in front.
    const t = smooth((f - 0.14) / 0.2);
    out.hand.lerpVectors(from.hand, to.hand, t).add(FWD.clone().multiplyScalar(0.12 * Math.sin(Math.PI * t)));
    swingDir(out.dir, from.dir, to.dir, t, cut.reach);
  } else if (f < 0.46) {
    out.hand.copy(to.hand); out.dir.copy(to.dir);
  } else {
    const t = smooth((f - 0.46) / 0.54);
    out.hand.lerpVectors(to.hand, REST.hand, t);
    swingDir(out.dir, to.dir, REST.dir, t);
  }
  return out;
}
const basis = new THREE.Matrix4(), bx = new THREE.Vector3(), bz = new THREE.Vector3(), REF = new THREE.Vector3(0.25, -0.15, 1).normalize();
/** Turn a hilt so its blade (+y) points along `dir`, the knuckles kept away from the eye. */
function aimHilt(hilt: THREE.Object3D, g: Grip) {
  bz.copy(REF).addScaledVector(g.dir, -REF.dot(g.dir));
  if (bz.lengthSq() < 1e-4) bz.set(0, 1, 0).addScaledVector(g.dir, -g.dir.y);
  bz.normalize();
  bx.crossVectors(g.dir, bz).normalize();
  basis.makeBasis(bx, g.dir, bz);
  hilt.quaternion.setFromRotationMatrix(basis);
  hilt.position.copy(g.hand);
}

export function createView(canvas: HTMLCanvasElement, sim: Sim, settings: Settings) {
  const me = sim.actors[0];
  const ffa = sim.mode === 'ffa';
  const myColour = ffa ? '#ff6f86' : TEAM_COLOUR[me.team];
  // In the trenches your arms are in the black suit; in Margin Call, in your side's jumpsuit.
  const sleeveColour = ffa ? whiteLook().suit : guardLook(me.team).suit;
  const high = settings.quality === 'high';
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio, high ? 1.5 : 1));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = high;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(verticalFov(settings.hfov, 16 / 9), 1, 0.05, 220);
  /** The vertical field of view when not aiming, for this screen: set on every resize. */
  let baseFov = camera.fov;
  camera.rotation.order = 'YXZ';
  const vmScene = new THREE.Scene();
  const vmCam = new THREE.PerspectiveCamera(58, 1, 0.01, 10);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.22;
  vmScene.environment = env;
  vmScene.environmentIntensity = 0.9;
  vmScene.add(new THREE.HemisphereLight('#ffe6ee', '#2a1a1a', 1.1));
  const vmKey = new THREE.DirectionalLight('#fff2ec', 1.6);
  vmKey.position.set(0.6, 1, 0.4);
  vmScene.add(vmKey);
  const vmRim = new THREE.DirectionalLight(myColour, 0.9);
  vmRim.position.set(-1, 0.3, -0.6);
  vmScene.add(vmRim);

  const world = buildWorld(scene, sim.mode);

  /*
   * The post chain: the hall, the gun over it, bloom, tone mapping, then FXAA.
   * No multisampling in the target: a second scene drawn into a multisampled
   * buffer after a depth clear came out missing, the gun never appeared.
   */
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const composer = new EffectComposer(renderer, target);
  composer.addPass(new RenderPass(scene, camera));
  const vmPass = new RenderPass(vmScene, vmCam);
  vmPass.clear = false;
  vmPass.clearDepth = true;
  composer.addPass(vmPass);
  const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), high ? 0.42 : 0.32, 0.4, 0.96);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());
  if (high) composer.addPass(new FXAAPass());

  // ---- Bodies ---------------------------------------------------------------
  const views = new Map<number, ActorView>();
  const blobGeo = new THREE.CircleGeometry(0.55, 24);
  const blobMat = new THREE.MeshBasicMaterial({ map: holeTexture(), transparent: true, opacity: 0.5, depthWrite: false });
  const flashMat = new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true });
  // Both games fight with blasters (`BLASTERS`): every flash, bolt and scorch in the weapon's colour, and no brass.
  const blaster = true;
  // In Margin Call every gun glows in its side's colour — the red side's red,
  // the green side's green — bolts, flashes and scorches with it; Trenches keeps each weapon's own.
  const boltColour = (w: GunId, team: 0 | 1) => (ffa ? BLASTERS[w].colour : TEAM_COLOUR[team]);
  const glowFor = (team: 0 | 1) => (ffa ? undefined : TEAM_COLOUR[team]);
  const flashMats = new Map<string, THREE.SpriteMaterial>();
  const flashFor = (w: GunId, team: 0 | 1) => {
    if (!blaster) return flashMat;
    const k = `${w}:${boltColour(w, team)}`;
    let m = flashMats.get(k);
    if (!m) { m = flashMat.clone(); m.color.set(boltColour(w, team)).multiplyScalar(1.6); flashMats.set(k, m); }
    return m;
  };

  function attachGun(v: ActorView, a: Actor) {
    const w = a.weapon;
    v.gun.clear();
    const g = worldGun(w, blaster, bladeOf(a.skin, a.team, sim.mode), glowFor(a.team));
    quietBlack(g.group, env, 0.08);
    v.gun.add(g.group);
    v.muzzle = g.muzzle;
    v.flash.material = flashFor(w, a.team);
    v.muzzle.add(v.flash);
    v.weapon = w;
    // A saber is held out in the hands, not shouldered.
    v.rig?.hold?.(g.grip, g.support, w === 'saber' ? undefined : g.butt);
  }

  for (const a of sim.actors) {
    if (a.id === me.id) continue;
    const root = new THREE.Group();
    const { body, gun, mats, shoes, sticker: face, rig } = buildFigure(lookOf(a.team, sim.mode), high);
    root.add(body);
    if (face) root.add(face);
    if (!high) {
      // No shadow maps on low: a soft dark disc keeps them on the floor.
      const blob = new THREE.Mesh(blobGeo, blobMat);
      blob.rotation.x = -Math.PI / 2;
      blob.position.y = 0.02;
      root.add(blob);
    }
    const flash = new THREE.Sprite(flashMat);
    flash.scale.setScalar(0.7);
    flash.visible = false;
    let tag: THREE.Sprite | null = null;
    if (!ffa && a.team === me.team) {
      // A friend's name: always mint, whichever side you play.
      tag = labelSprite(a.name, ALLY_COLOUR);
      tag.scale.set(1.3, 0.33, 1);
      tag.position.y = 2.3;
      root.add(tag);
    }
    scene.add(root);
    const v: ActorView = { root, body, shoes, gun, muzzle: gun, weapon: a.weapon, flash, flashUntil: 0, mats, hitUntil: 0, phase: 0, stride: 0, tag, sticker: face, rig };
    attachGun(v, a);
    views.set(a.id, v);
  }

  // ---- The gun in your hands -----------------------------------------------
  const vmRoot = new THREE.Group();
  vmScene.add(vmRoot);
  const myBlade = bladeOf(me.skin, me.team, sim.mode);
  // Everybody is a robot, so the arms in the hands are a robot's, in the side's colour or, in Trenches, white.
  const myArms = ffa ? WHITE : TEAM_COLOUR[me.team];
  const guns = new Map<GunId, GunModel>();
  const gunFor = (w: GunId) => {
    let g = guns.get(w);
    if (!g) { g = buildGun(w, sleeveColour, blaster, myBlade, glowFor(me.team), myArms); quietBlack(g.group, env, 0.3); guns.set(w, g); vmRoot.add(g.group); }
    return g;
  };
  // The saber drawn for a quick swing (V) over whatever else is in the hands.
  const quick = buildGun('saber', sleeveColour, true, myBlade, undefined, myArms).group;
  quietBlack(quick, env, 0.3);
  quick.visible = false;
  vmScene.add(quick);
  /** A blade's glow flickers a little, as if alive, and burns brighter by `boost` (just lit). */
  const hum = (g: THREE.Object3D, boost = 0) => {
    const blade = g.userData.blade as THREE.Mesh[] | undefined;
    if (!blade) return;
    (blade[1].material as THREE.MeshBasicMaterial).opacity = Math.min(1, 0.62 + Math.random() * 0.14 + 0.35 * boost);
    (blade[2].material as THREE.MeshBasicMaterial).opacity = 0.06 + Math.random() * 0.04 + 0.2 * boost;
  };
  let humming = false;
  // Which cut comes next and which is under way; when the saber was lit and put away.
  let cutI = 0, cutNow = 0, litAt = -1, quickLitAt = -1, retractAt = -1;
  let held: GunId = me.weapon;
  const grip0 = grip(0, 0, 0, 0, 1, 0);
  const lastDir = new THREE.Vector3(0, 1, 0);
  /**
   * Light a blade as the films do: it shoots out of the hilt in `dur`, fast
   * and slowing at the end, a bright point at its tip leading it, and the
   * whole blade a little brighter for a moment after.
   */
  const ignite = (g: THREE.Object3D, at: number, dur: number) => {
    const bg = g.userData.bladeG as THREE.Object3D | undefined;
    if (!bg) return 0;
    const age = at < 0 ? 9 : clock - at;
    const k = Math.max(0, Math.min(1, age / dur));
    bg.scale.y = Math.max(0.001, 1 - (1 - k) ** 3);
    const tip = g.userData.tip as THREE.Mesh;
    (tip.material as THREE.MeshBasicMaterial).opacity = age < 0 ? 0 : k < 1 ? 1 : Math.max(0, 1 - (age - dur) / 0.15);
    tip.scale.setScalar(1 / Math.max(0.05, bg.scale.y));
    return Math.max(0, 1 - age / (dur + 0.35));
  };
  // The light a cut leaves behind: a ribbon from the blade's root to its tip
  // over its last few frames, fading — added light, so faded is black and gone.
  const TRAIL = 10;
  const trailPos = new Float32Array(TRAIL * 2 * 3), trailCol = new Float32Array(TRAIL * 2 * 3);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
  trailGeo.setAttribute('color', new THREE.BufferAttribute(trailCol, 3));
  const idx: number[] = [];
  for (let i = 0; i < TRAIL - 1; i++) { const a0 = i * 2; idx.push(a0, a0 + 1, a0 + 2, a0 + 1, a0 + 3, a0 + 2); }
  trailGeo.setIndex(idx);
  const trail = new THREE.Mesh(trailGeo, new THREE.MeshBasicMaterial({
    vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  }));
  trail.frustumCulled = false;
  trail.visible = false;
  vmScene.add(trail);
  const trailBase = Array.from({ length: TRAIL }, () => new THREE.Vector3());
  const trailTip = Array.from({ length: TRAIL }, () => new THREE.Vector3());
  const trailRGB = new THREE.Color(myBlade).multiplyScalar(1.3);
  let trailN = 0;

  // A saber swung by somebody else: an arc of its light cut through the air in front of them.
  const slashes = Array.from({ length: 6 }, () => {
    const m = new THREE.Mesh(
      new THREE.RingGeometry(0.55, 1.75, 28, 1, -1.1, 2.2),
      new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
    );
    m.visible = false;
    scene.add(m);
    return { m, life: 0, yaw: 0 };
  });
  let slNext = 0;
  const vmFlash = new THREE.Sprite(flashMat);
  vmFlash.visible = false;
  vmScene.add(vmFlash);
  const vmLight = new THREE.PointLight('#ffb070', 0, 2, 2);
  vmScene.add(vmLight);
  const muzzleLight = new THREE.PointLight('#ffb070', 0, 9, 2);
  scene.add(muzzleLight);

  // ---- Effects --------------------------------------------------------------
  const MAXP = 1400;
  const parts = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ toneMapped: false }), MAXP);
  parts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  parts.frustumCulled = false;
  scene.add(parts);
  const P = {
    x: new Float32Array(MAXP), y: new Float32Array(MAXP), z: new Float32Array(MAXP),
    vx: new Float32Array(MAXP), vy: new Float32Array(MAXP), vz: new Float32Array(MAXP),
    life: new Float32Array(MAXP), max: new Float32Array(MAXP), size: new Float32Array(MAXP), grav: new Float32Array(MAXP),
    floor: new Float32Array(MAXP),
  };
  let pNext = 0;
  const col = new THREE.Color();
  const emit = (x: number, y: number, z: number, n: number, colour: string, speed: number, life: number, size: number, grav = 9.8, bright = 1) => {
    col.set(colour).multiplyScalar(bright);
    for (let k = 0; k < n; k++) {
      const i = pNext; pNext = (pNext + 1) % MAXP;
      const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1);
      const s = speed * (0.4 + Math.random() * 0.8);
      P.x[i] = x; P.y[i] = y; P.z[i] = z;
      P.vx[i] = Math.sin(ph) * Math.cos(th) * s; P.vy[i] = Math.abs(Math.cos(ph)) * s * 0.9 + speed * 0.2; P.vz[i] = Math.sin(ph) * Math.sin(th) * s;
      P.life[i] = P.max[i] = life * (0.6 + Math.random() * 0.6);
      P.size[i] = size * (0.6 + Math.random() * 0.8);
      P.grav[i] = grav;
      P.floor[i] = 0;
      parts.setColorAt(i, col);
    }
    if (parts.instanceColor) parts.instanceColor.needsUpdate = true;
  };
  /**
   * A liquidation crumbles into sparks, after the win in the flash perps game
   * (`ui/WinSparks.tsx`): short glowing streaks come off the whole figure from
   * the head down over 100 ms, are thrown out hard sideways — level or a
   * little down, not up — and fall to the floor, where each one breaks into a
   * few glowing pixels that
   * bounce, skid and go out. In the character's colour, lighter tints of it
   * and near white. One instanced mesh of streaks, so a room of liquidations
   * is one draw.
   */
  const SPARKS = 480, PER = 160, SWEEP = 0.1, DRAG = 1.8, FALL = 12, BITS = 3;
  const sparkGeo = new THREE.BoxGeometry(1, 1, 1);
  sparkGeo.translate(0, 0, -0.5);
  const sparkMesh = new THREE.InstancedMesh(sparkGeo, new THREE.MeshBasicMaterial({ toneMapped: false, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), SPARKS);
  sparkMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sparkMesh.frustumCulled = false;
  scene.add(sparkMesh);
  const K = {
    x: new Float32Array(SPARKS), y: new Float32Array(SPARKS), z: new Float32Array(SPARKS),
    vx: new Float32Array(SPARKS), vy: new Float32Array(SPARKS), vz: new Float32Array(SPARKS),
    born: new Float32Array(SPARKS), life: new Float32Array(SPARKS), len: new Float32Array(SPARKS), w: new Float32Array(SPARKS), floor: new Float32Array(SPARKS),
    on: new Uint8Array(SPARKS), col: Array.from({ length: SPARKS }, () => new THREE.Color()),
  };
  // Colours set from the start: an instanced mesh that gains them later
  // recompiles its shader then, which stalled the first liquidation by ~60 ms.
  for (let i = 0; i < SPARKS; i++) { sparkMesh.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0)); sparkMesh.setColorAt(i, new THREE.Color(0, 0, 0)); }
  let kNext = 0, sparksLive = 0;
  const sparkTint = new THREE.Color();
  const sparks = (a: Actor, where?: THREE.Vector3) => {
    const p = where ?? (() => { const q = at(a, 1); return new THREE.Vector3(q.x, q.y, q.z); })();
    const top = 1.85 - a.crouch * 0.42;
    const base = new THREE.Color(sideOf(a, sim.mode)), white = new THREE.Color('#ffffff');
    // A white robot breaks into its own parts, shell, steel and joints: all-white pieces bloomed the screen white.
    const tints = sim.mode === 'ffa'
      ? [base.clone().multiplyScalar(0.5), new THREE.Color('#8d939c').multiplyScalar(0.6), new THREE.Color('#5a5f66').multiplyScalar(0.5), new THREE.Color('#ff6f86')]
      : [base.clone(), base.clone().lerp(white, 0.35), base.clone().lerp(white, 0.75), new THREE.Color(burstOf(a, sim.mode))];
    for (let n = 0; n < PER; n++) {
      const i = kNext; kNext = (kNext + 1) % SPARKS;
      // From the head down: a spark's height on the figure sets its moment.
      const f = (n + Math.random()) / PER;
      const h = f * top;
      const r = h > top - 0.3 ? 0.13 : h > top * 0.55 ? 0.22 : 0.15;
      const th = Math.random() * Math.PI * 2;
      const ox = Math.cos(th) * r * Math.random(), oz = Math.sin(th) * r * Math.random();
      K.x[i] = p.x + ox; K.y[i] = p.y + h; K.z[i] = p.z + oz;
      // Thrown out sideways from the figure's axis, hard; level or a little
      // down, barely any lift, so it scatters rather than rises.
      const out = new THREE.Vector3(ox + (Math.random() - 0.5) * 0.12, 0, oz + (Math.random() - 0.5) * 0.12).normalize();
      const v = 3 + Math.random() * 4.5;
      K.vx[i] = out.x * v; K.vy[i] = 0.5 - Math.random() * 1.3; K.vz[i] = out.z * v;
      K.born[i] = clock + (1 - f) * SWEEP;
      // Until it lands: the cap is only there for one that never does.
      K.life[i] = 3;
      K.floor[i] = p.y;
      K.len[i] = 0.16 + Math.random() * 0.22;
      K.w[i] = 0.014 + Math.random() * 0.014;
      K.col[i].copy(tints[Math.floor(Math.random() * tints.length)]).multiplyScalar(3.2);
      if (!K.on[i]) { K.on[i] = 1; sparksLive++; }
    }
  };
  const sparkDir = new THREE.Vector3(), zAxis = new THREE.Vector3(0, 0, 1);
  const shatter = (s: number, x: number, floor: number, z: number, vx: number, vz: number) => {
    for (let b = 0; b < BITS; b++) {
      const i = pNext; pNext = (pNext + 1) % MAXP;
      P.x[i] = x; P.y[i] = floor + 0.03; P.z[i] = z;
      P.vx[i] = vx * 0.22 + (Math.random() - 0.5) * 1.4;
      P.vz[i] = vz * 0.22 + (Math.random() - 0.5) * 1.4;
      P.vy[i] = 0.9 + Math.random() * 1.4;
      P.life[i] = P.max[i] = 0.7 + Math.random() * 0.6;
      P.size[i] = 0.024 + Math.random() * 0.018;
      P.grav[i] = 9.8;
      P.floor[i] = floor;
      parts.setColorAt(i, sparkTint.copy(K.col[s]).multiplyScalar(0.55));
    }
    if (parts.instanceColor) parts.instanceColor.needsUpdate = true;
  };
  const drawSparks = () => {
    if (!sparksLive) return;
    for (let i = 0; i < SPARKS; i++) {
      if (!K.on[i]) continue;
      const age = clock - K.born[i];
      if (age < 0) { sparkMesh.setMatrixAt(i, zero); continue; }
      if (age > K.life[i]) { K.on[i] = 0; sparksLive--; sparkMesh.setMatrixAt(i, zero); continue; }
      // Slowed by the air and falling, in closed form: nothing kept per frame.
      const d = (1 - Math.exp(-DRAG * age)) / DRAG, e = Math.exp(-DRAG * age);
      pv.set(K.x[i] + K.vx[i] * d, K.y[i] + K.vy[i] * d - 0.5 * FALL * age * age, K.z[i] + K.vz[i] * d);
      sparkDir.set(K.vx[i] * e, K.vy[i] * e - FALL * age, K.vz[i] * e);
      const sp = sparkDir.length() || 1;
      q.setFromUnitVectors(zAxis, sparkDir.divideScalar(sp));
      if (pv.y <= K.floor[i] + 0.01) {
        // It hits the floor and breaks into pixels.
        shatter(i, pv.x, K.floor[i], pv.z, sparkDir.x * sp, sparkDir.z * sp);
        K.on[i] = 0; sparksLive--; sparkMesh.setMatrixAt(i, zero);
        continue;
      }
      const k = Math.max(0.55, 1 - age * 0.5);
      m4.compose(pv, q, sv.set(K.w[i], K.w[i], K.len[i] * k * Math.min(1, sp / 3)));
      sparkMesh.setMatrixAt(i, m4);
      sparkMesh.setColorAt(i, sparkTint.copy(K.col[i]).multiplyScalar(k));
    }
    sparkMesh.instanceMatrix.needsUpdate = true;
    if (sparkMesh.instanceColor) sparkMesh.instanceColor.needsUpdate = true;
  };
  const m4 = new THREE.Matrix4(), look4 = new THREE.Matrix4(), eul = new THREE.Euler(), q = new THREE.Quaternion(), sv = new THREE.Vector3(), pv = new THREE.Vector3();
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  for (let i = 0; i < MAXP; i++) { parts.setMatrixAt(i, zero); parts.setColorAt(i, col.set('#fff')); }

  const TRACERS = 48;
  const tracerGeo = new THREE.BoxGeometry(1, 1, 1);
  tracerGeo.translate(0, 0, 0.5);
  const tracers = Array.from({ length: TRACERS }, () => {
    const m = new THREE.Mesh(tracerGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 2.4, 1.6), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    m.visible = false;
    m.frustumCulled = false;
    scene.add(m);
    return { m, life: 0 };
  });
  let tNext = 0;
  const tracerWhite = new THREE.Color(3, 2.4, 1.6);
  const tracer = (from: THREE.Vector3, to: THREE.Vector3, mine: boolean, w: GunId, team: 0 | 1) => {
    const t = tracers[tNext]; tNext = (tNext + 1) % TRACERS;
    const len = from.distanceTo(to);
    if (len < 0.5) return;
    // A bright streak that travels, rather than a line drawn whole. A blaster's
    // is a short, fat, coloured bolt that flies slower; the rail's is long and fast.
    const mat = t.m.material as THREE.MeshBasicMaterial;
    const rail = w === 'whale';
    if (blaster) mat.color.set(boltColour(w, team)).multiplyScalar(3.2); else mat.color.copy(tracerWhite);
    t.m.userData.speed = blaster ? (rail ? 420 : 150) : 260;
    t.m.userData.max = blaster ? (rail ? 8 : 1.3) : 6;
    const fat = blaster ? (rail ? 0.05 : 0.045) : 0.025;
    t.m.position.copy(from);
    t.m.lookAt(to);
    t.m.scale.set(mine ? fat * 0.75 : fat, mine ? fat * 0.75 : fat, Math.min(len, t.m.userData.max));
    t.m.userData.from = from.clone();
    t.m.userData.dir = to.clone().sub(from).normalize();
    t.m.userData.len = len;
    t.m.userData.travel = 0;
    t.m.visible = true;
    t.life = 1;
  };

  const DECALS = 120;
  const holeMat = new THREE.MeshBasicMaterial({ map: holeTexture(), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const holeGeo = new THREE.PlaneGeometry(0.12, 0.12);
  const decals = Array.from({ length: DECALS }, () => {
    const m = new THREE.Mesh(holeGeo, holeMat);
    m.visible = false;
    scene.add(m);
    return m;
  });
  let dNext = 0;

  // Smoke from the muzzle, and dust where a round strikes.
  const SMOKE = 48;
  const smoke = Array.from({ length: SMOKE }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: smokeTexture(), transparent: true, depthWrite: false, opacity: 0 }));
    s.visible = false;
    scene.add(s);
    return { s, life: 0, max: 1, grow: 1, rise: 0.3, size: 0.2, peak: 0.4, vx: 0, vz: 0 };
  });
  let sNext = 0;
  const puff = (x: number, y: number, z: number, o: { size: number; grow: number; life: number; rise: number; peak: number; colour: string; vx?: number; vz?: number }) => {
    const p = smoke[sNext]; sNext = (sNext + 1) % SMOKE;
    p.s.position.set(x, y, z);
    p.s.material.color.set(o.colour);
    p.s.material.rotation = Math.random() * 6;
    p.size = o.size; p.grow = o.grow; p.life = p.max = o.life; p.rise = o.rise; p.peak = o.peak;
    p.vx = o.vx ?? 0; p.vz = o.vz ?? 0;
    p.s.visible = true;
  };

  // Where a bolt struck: a glow in its colour that cools over a second.
  const embers = Array.from({ length: 24 }, () => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    sp.visible = false;
    scene.add(sp);
    return { s: sp, life: 0 };
  });
  let eNext = 0;
  /** Effects to run at a later clock. */
  const later: { at: number; fn: () => void }[] = [];
  const ember = (x: number, y: number, z: number, colour: string, big: boolean) => {
    const em = embers[eNext]; eNext = (eNext + 1) % embers.length;
    em.s.position.set(x, y, z);
    em.s.material.color.set(colour).multiplyScalar(1.4);
    em.s.material.rotation = Math.random() * 6;
    em.s.scale.setScalar(big ? 0.4 : 0.22);
    em.life = 1.2;
    em.s.visible = true;
  };

  // Spent cases: thrown out to the right, bouncing and rolling on the floor.
  const CASES = 80;
  const cases = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.0055, 0.0055, 0.024, 8),
    new THREE.MeshStandardMaterial({ color: '#d0a94e', metalness: 0.9, roughness: 0.3 }),
    CASES,
  );
  cases.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  cases.frustumCulled = false;
  for (let i = 0; i < CASES; i++) cases.setMatrixAt(i, new THREE.Matrix4().makeScale(0, 0, 0));
  scene.add(cases);
  const C = {
    x: new Float32Array(CASES), y: new Float32Array(CASES), z: new Float32Array(CASES),
    vx: new Float32Array(CASES), vy: new Float32Array(CASES), vz: new Float32Array(CASES),
    a: new Float32Array(CASES), b: new Float32Array(CASES), spin: new Float32Array(CASES),
    floor: new Float32Array(CASES), life: new Float32Array(CASES),
  };
  let cNext = 0;
  const eject = (x: number, y: number, z: number, rx: number, rz: number, fx: number, fz: number, floor: number) => {
    const i = cNext; cNext = (cNext + 1) % CASES;
    C.x[i] = x; C.y[i] = y; C.z[i] = z;
    const out = 1.6 + Math.random() * 0.9;
    C.vx[i] = rx * out + fx * (Math.random() - 0.3) * 0.6; C.vz[i] = rz * out + fz * (Math.random() - 0.3) * 0.6;
    C.vy[i] = 1.4 + Math.random() * 0.9;
    C.a[i] = Math.random() * 6; C.b[i] = Math.random() * 6; C.spin[i] = 14 + Math.random() * 14;
    C.floor[i] = floor; C.life[i] = 3;
  };

  // Muzzle light for other people's shots, from a fixed pool so no shader has to change.
  const theirLights = Array.from({ length: 2 }, () => {
    const l = new THREE.PointLight('#ffb070', 0, 8, 2);
    scene.add(l);
    return { l, until: 0 };
  });
  let lNextLight = 0;

  const rings = Array.from({ length: 8 }, () => {
    const m = new THREE.Mesh(new THREE.TorusGeometry(1, 0.05, 8, 40), new THREE.MeshBasicMaterial({ color: '#ff6f86', transparent: true, toneMapped: false, depthWrite: false }));
    m.rotation.x = Math.PI / 2;
    m.visible = false;
    scene.add(m);
    return { m, life: 0 };
  });
  let rNext = 0;
  const liqTags = Array.from({ length: 6 }, () => {
    const s = labelSprite('liquidated', '#ff6f86', 512, 96, 64);
    s.scale.set(2.6, 0.5, 1);
    s.visible = false;
    scene.add(s);
    return { s, life: 0, y: 0 };
  });
  let lNext = 0;
  const dmgTags = Array.from({ length: 14 }, () => {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 64;
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, transparent: true }));
    s.renderOrder = 11;
    s.scale.set(0.7, 0.35, 1);
    s.visible = false;
    scene.add(s);
    return { s, c, t, life: 0, vx: 0 };
  });
  let dmNext = 0;
  const damageNumber = (x: number, y: number, z: number, n: number, head: boolean) => {
    const d = dmgTags[dmNext]; dmNext = (dmNext + 1) % dmgTags.length;
    const g = d.c.getContext('2d')!;
    g.clearRect(0, 0, 128, 64);
    g.font = `700 ${head ? 46 : 38}px Menlo, monospace`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.lineWidth = 6; g.strokeStyle = 'rgba(0,0,0,0.75)';
    g.strokeText(String(n), 64, 32);
    g.fillStyle = head ? '#ffd166' : '#f4ece6';
    g.fillText(String(n), 64, 32);
    d.t.needsUpdate = true;
    d.s.position.set(x, y, z);
    d.vx = (Math.random() - 0.5) * 0.8;
    d.life = 0.8;
    d.s.visible = true;
  };

  // ---- State the picture keeps for itself ----------------------------------
  const prev = new Map<number, Snap>();
  const snap = () => {
    for (const a of sim.actors) prev.set(a.id, { x: a.x, y: a.y, z: a.z, yaw: a.yaw, crouch: a.crouch });
  };
  snap();
  const at = (a: Actor, alpha: number) => {
    const p = prev.get(a.id)!;
    return {
      x: lerp(p.x, a.x, alpha), y: lerp(p.y, a.y, alpha), z: lerp(p.z, a.z, alpha),
      yaw: lerpAngle(p.yaw, a.yaw, alpha), crouch: lerp(p.crouch, a.crouch, alpha),
    };
  };

  let clock = 0;
  let bobPhase = 0, bobAmt = 0, kick = 0, kickRot = 0, swayX = 0, swayY = 0, lastYaw = 0, lastPitch = 0;
  let landDip = 0, sprintBlend = 0, drawT = 1, shake = 0, deadBlend = 0;
  // The steam off your own gun while it is locked by an overheat.
  let steamUntil = 0, steamNext = 0;
  let curGun: GunId | null = null;
  let myStride = 0;
  const camPos = new THREE.Vector3();
  const deathCam = new THREE.Vector3();
  const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();

  function handle(events: SimEvent[]) {
    for (const e of events) {
      if (e.k === 'shot') {
        const w = WEAPONS[e.weapon];
        const mine = e.id === me.id;
        const dist = Math.hypot(e.ox - camPos.x, e.oz - camPos.z);
        // A spread gun's shot is several pellets: the first carries the sound, the flash and the kick, every
        // pellet its own bolt and strike, and every third a strike's sound, so nine do not pile up.
        const first = e.pellet === 0, sounds = first || e.pellet % 3 === 0;
        if (first) sfx.gun(w, { x: e.ox, y: e.oy, z: e.oz }, mine, blaster);
        tmpB.set(e.ex, e.ey, e.ez);
        if (mine && !first) {
          const g = gunFor(e.weapon);
          tmpA.copy(g.bores?.[e.pellet % g.bores.length] ?? g.muzzle);
          g.group.localToWorld(tmpA);
          camera.localToWorld(tmpA);
          tracer(tmpA, tmpB, true, e.weapon, me.team);
        } else if (mine) {
          kick = Math.min(1.6, kick + 0.6 + w.boom * 0.6);
          kickRot += 0.5 + w.boom;
          const g = gunFor(e.weapon);
          tmpA.copy(g.bores?.[0] ?? g.muzzle);
          g.group.localToWorld(tmpA);
          // From the gun's space to the camera's, then into the world.
          camera.localToWorld(tmpA);
          vmFlash.visible = true;
          vmFlash.userData.until = clock + 0.045;
          muzzleLight.position.copy(camPos).addScaledVector(camera.getWorldDirection(pv), 0.8);
          muzzleLight.intensity = 6 * (0.6 + w.boom);
          muzzleLight.color.set(blaster ? boltColour(e.weapon, me.team) : '#ffb070');
          muzzleLight.userData.until = clock + 0.05;
          if (blaster || Math.random() < 0.7) tracer(tmpA, tmpB, true, e.weapon, me.team);
          if (!blaster) {
            // Smoke off the muzzle, and the case out of the port.
            // Your own smoke sits right in front of your eyes: a thin wisp, not every shot.
            if (w.boom > 0.6 || Math.random() < 0.3) puff(tmpA.x, tmpA.y, tmpA.z, { size: 0.06, grow: 0.35 + w.boom * 0.4, life: 0.6, rise: 0.3, peak: 0.1, colour: '#8f8985' });
            camera.getWorldDirection(pv);
            eject(camPos.x - pv.z * 0.13 + pv.x * 0.4, camPos.y - 0.12 + pv.y * 0.4, camPos.z + pv.x * 0.13 + pv.z * 0.4, -pv.z, pv.x, pv.x, pv.z, me.y);
            sfx.casing({ x: camPos.x, y: me.y, z: camPos.z }, true);
          }
        } else {
          const v = views.get(e.id);
          if (v && !first) {
            v.muzzle.getWorldPosition(tmpA);
            tracer(tmpA, tmpB, false, e.weapon, sim.actors[e.id].team);
          } else if (v) {
            v.muzzle.getWorldPosition(tmpA);
            v.flash.visible = true;
            v.flash.material.rotation = Math.random() * 6;
            v.flashUntil = clock + 0.05;
            v.rig?.fire?.();
            tracer(tmpA, tmpB, false, e.weapon, sim.actors[e.id].team);
            if (dist < 30) {
              const a = sim.actors[e.id];
              if (!blaster) puff(tmpA.x, tmpA.y, tmpA.z, { size: 0.1, grow: 0.5 + w.boom * 0.5, life: 0.8, rise: 0.25, peak: 0.2, colour: '#8f8985' });
              const ml = theirLights[lNextLight]; lNextLight = (lNextLight + 1) % theirLights.length;
              ml.l.position.copy(tmpA);
              ml.l.color.set(blaster ? boltColour(e.weapon, a.team) : '#ffb070');
              ml.l.intensity = 3 * (0.6 + w.boom);
              ml.until = clock + 0.05;
              if (dist < 15 && !blaster) {
                const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
                eject(tmpA.x - fx * 0.45, tmpA.y - 0.02, tmpA.z - fz * 0.45, -fz, fx, fx, fz, a.y);
                sfx.casing({ x: a.x, y: a.y, z: a.z }, false);
              }
            }
            // Past your ear?
            if (me.alive && e.hit !== me.id) {
              const dx = e.ex - e.ox, dy = e.ey - e.oy, dz = e.ez - e.oz, L = Math.hypot(dx, dy, dz);
              const ex = camPos.x - e.ox, ey = camPos.y - e.oy, ez = camPos.z - e.oz;
              const tt = (ex * dx + ey * dy + ez * dz) / (L * L);
              if (tt > 0 && tt < 1) {
                const cx = e.ox + dx * tt - camPos.x, cy = e.oy + dy * tt - camPos.y, cz = e.oz + dz * tt - camPos.z;
                if (Math.hypot(cx, cy, cz) < 1.4 && Math.random() < 0.6) sfx.whiz({ x: e.ox + dx * tt, y: e.oy + dy * tt, z: e.oz + dz * tt });
              }
            }
          }
        }
        if (e.hit < 0) {
          // A hole and a spark where it struck.
          if (e.nx || e.ny || e.nz) {
            const d = decals[dNext]; dNext = (dNext + 1) % DECALS;
            d.position.set(e.ex + e.nx * 0.012, e.ey + e.ny * 0.012, e.ez + e.nz * 0.012);
            d.lookAt(e.ex + e.nx, e.ey + e.ny, e.ez + e.nz);
            d.rotation.z = Math.random() * 6;
            d.scale.setScalar(e.weapon === 'whale' ? 1.8 : 1);
            d.visible = true;
          }
          const kind = surfaceAt(e.ex, e.ey, e.ez);
          if (sounds) sfx.impact(kind, { x: e.ex, y: e.ey, z: e.ez }, blaster);
          if (blaster) {
            // A bolt: sparks and a glow in its colour, scorch smoke rather than dust.
            emit(e.ex, e.ey, e.ez, mine ? 10 : 6, boltColour(e.weapon, sim.actors[e.id].team), 3.4, 0.3, 0.022, 5, 3.5);
            if (kind === 'glass') emit(e.ex, e.ey, e.ez, 6, '#d8ecff', 2.6, 0.6, 0.03, 9, 2.2);
            if (Math.hypot(e.ex - camPos.x, e.ez - camPos.z) < 45) ember(e.ex + e.nx * 0.03, e.ey + e.ny * 0.03, e.ez + e.nz * 0.03, boltColour(e.weapon, sim.actors[e.id].team), e.weapon === 'whale');
          } else if (kind === 'glass') {
            emit(e.ex, e.ey, e.ez, mine ? 12 : 7, '#d8ecff', 2.6, 0.6, 0.03, 9, 2.2);
          } else if (kind === 'screen') {
            emit(e.ex, e.ey, e.ez, mine ? 10 : 6, '#8fe8ff', 3.6, 0.3, 0.02, 7, 4);
          } else {
            emit(e.ex, e.ey, e.ez, mine ? 7 : 4, '#ffcf8a', 3.2, 0.22, 0.025, 6, 3);
            emit(e.ex, e.ey, e.ez, 3, '#8a7d78', 1.2, 0.5, 0.04, 4, 0.6);
          }
          // Dust off the surface, or a bolt's scorch smoke.
          if (Math.hypot(e.ex - camPos.x, e.ez - camPos.z) < 40) {
            puff(e.ex + e.nx * 0.05, e.ey + e.ny * 0.05, e.ez + e.nz * 0.05, {
              size: 0.08, grow: kind === 'glass' ? 0.2 : 0.4, life: 0.8, rise: blaster ? 0.3 : 0.12, peak: kind === 'glass' ? 0.18 : blaster ? 0.22 : 0.3,
              colour: blaster ? '#55504e' : kind === 'desk' || kind === 'crate' || kind === 'counter' ? '#6e5848' : '#7f7a76',
              vx: e.nx * 0.5, vz: e.nz * 0.5,
            });
          }
        } else {
          const vic = sim.actors[e.hit];
          if (!mine && e.hit !== me.id && sounds) sfx.flesh({ x: e.ex, y: e.ey, z: e.ez });
          emit(e.ex, e.ey, e.ez, e.head ? 12 : 7, burstOf(vic, sim.mode), 2.6, 0.45, 0.05, 9, 1.4);
          emit(e.ex, e.ey, e.ez, 4, sideOf(vic, sim.mode), 2, 0.35, 0.035, 9, 2);
        }
      } else if (e.k === 'hit') {
        const v = views.get(e.to);
        if (v) { v.hitUntil = clock + 0.09; v.rig?.hit?.(e.head); }
        if (e.by === me.id && !e.melee) {
          const to = sim.actors[e.to];
          damageNumber(to.x, to.y + 2.05 - to.crouch * 0.5, to.z, e.dmg, e.head);
        }
        if (e.to === me.id) shake = Math.min(1, shake + 0.35 + e.dmg / 80);
      } else if (e.k === 'kill') {
        const vic = sim.actors[e.to];
        // Sparks off the figure where it stood (yours from under the camera).
        sparks(vic, vic.id === me.id ? new THREE.Vector3(camPos.x, vic.y, camPos.z) : undefined);
        // And the sound of it: a pop, a crackle of electricity, the pixels landing.
        sfx.shatter(vic.id === me.id ? null : { x: vic.x, y: vic.y + 1, z: vic.z });
        const r = rings[rNext]; rNext = (rNext + 1) % rings.length;
        r.m.position.set(vic.x, vic.y + 0.15, vic.z);
        (r.m.material as THREE.MeshBasicMaterial).color.set(sideOf(vic, sim.mode)).multiplyScalar(sim.mode === 'ffa' ? 1.2 : 2.5);
        r.life = 1; r.m.visible = true;
        if (vic.id !== me.id) {
          const l = liqTags[lNext]; lNext = (lNext + 1) % liqTags.length;
          l.s.position.set(vic.x, vic.y + 2.2, vic.z);
          l.y = vic.y + 2.2; l.life = 1.3; l.s.visible = true;
          (l.s.material as THREE.SpriteMaterial).opacity = 1;
          // The body goes at once, into its sparks.
          const v = views.get(vic.id);
          if (v) v.root.visible = false;
        }
      } else if (e.k === 'spawn') {
        const a = sim.actors[e.id];
        prev.set(a.id, { x: a.x, y: a.y, z: a.z, yaw: a.yaw, crouch: a.crouch });
        const v = views.get(e.id);
        if (v) {
          v.root.visible = true;
          if (v.weapon !== a.weapon) attachGun(v, a);
        }
        if (e.id === me.id) { drawT = 0; deadBlend = 0; sfx.spawnTone(); held = me.weapon; retractAt = -1; }
      } else if (e.k === 'reload') {
        if (e.id === me.id) sfx.reload(WEAPONS[me.weapon], blaster);
        else views.get(e.id)?.rig?.reload?.(WEAPONS[sim.actors[e.id].weapon].reload);
      } else if (e.k === 'dry') {
        if (e.id === me.id) sfx.dry();
      } else if (e.k === 'overheat') {
        // Locked: a hiss and steam out of the window, yours for the length of the lock.
        if (e.id === me.id) { sfx.overheat(); steamUntil = clock + (WEAPONS[me.primary].heat?.lock ?? 2); }
        else {
          const a = sim.actors[e.id];
          sfx.overheat({ x: a.x, y: a.y + 1.3, z: a.z });
          for (let k = 0; k < 4; k++) puff(a.x, a.y + 1.3, a.z, { size: 0.15, grow: 0.8, life: 1.2, rise: 0.6, peak: 0.25, colour: '#cfc8c4' });
        }
      } else if (e.k === 'vented') {
        if (e.id === me.id) { sfx.vented(); steamUntil = 0; }
      } else if (e.k === 'land') {
        if (e.id === me.id) { landDip = Math.min(1, landDip + e.hard); sfx.land(e.hard); }
      } else if (e.k === 'draw') {
        if (e.id === me.id) {
          drawT = 0;
          // The hilt comes up first, then the blade fires out of it.
          if (e.weapon === 'saber') { sfx.saberOn(false, IGNITE_AFTER); litAt = clock + IGNITE_AFTER; retractAt = -1; }
          else if (held === 'saber') { sfx.saberOff(); retractAt = clock; }
          held = e.weapon;
        } else {
          const v = views.get(e.id);
          if (v) attachGun(v, sim.actors[e.id]);
        }
      } else if (e.k === 'melee') {
        if (e.wall) {
          // The blade struck a wall, a box or the floor: a spray of sparks in its
          // colour and white-hot, a glow where it touched, a scorch, and the clash.
          const [wx, wy, wz, nx, ny, nz] = e.wall;
          const a = sim.actors[e.id], mineSwing = e.id === me.id;
          const blade = bladeOf(a.skin, a.team, sim.mode);
          const delay = mineSwing ? 0.13 : 0.08;
          sfx.saberClash(mineSwing ? null : { x: wx, y: wy, z: wz }, delay);
          later.push({ at: clock + delay, fn: () => {
            emit(wx + nx * 0.02, wy + ny * 0.02, wz + nz * 0.02, mineSwing ? 22 : 14, blade, 4.4, 0.4, 0.022, 8, 4);
            emit(wx + nx * 0.02, wy + ny * 0.02, wz + nz * 0.02, mineSwing ? 14 : 8, '#fff4c8', 5.2, 0.28, 0.016, 10, 4.5);
            ember(wx + nx * 0.03, wy + ny * 0.03, wz + nz * 0.03, blade, true);
            const d = decals[dNext]; dNext = (dNext + 1) % DECALS;
            d.position.set(wx + nx * 0.012, wy + ny * 0.012, wz + nz * 0.012);
            d.lookAt(wx + nx, wy + ny, wz + nz);
            d.rotation.z = Math.random() * 6;
            d.scale.set(2.4, 0.7, 1);
            d.visible = true;
            if (mineSwing) shake = Math.min(1, shake + 0.25);
          } });
        }
        if (e.id === me.id) {
          sfx.saberSwing(e.hit >= 0);
          cutNow = cutI; cutI = (cutI + 1) % CUTS.length;
          if (me.weapon !== 'saber') { quickLitAt = clock; sfx.saberOn(true); }
        }
        else {
          const a = sim.actors[e.id];
          sfx.saberSwing(e.hit >= 0, { x: a.x, y: a.y + 1.2, z: a.z });
          const sl = slashes[slNext]; slNext = (slNext + 1) % slashes.length;
          sl.m.position.set(a.x, a.y + 1.1 - a.crouch * 0.35, a.z);
          sl.yaw = a.yaw;
          (sl.m.material as THREE.MeshBasicMaterial).color.set(bladeOf(a.skin, a.team, sim.mode)).multiplyScalar(2.2);
          sl.life = 1; sl.m.visible = true;
        }
      }
    }
  }

  function resize() {
    const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
    renderer.setSize(w, h, false);
    composer.setSize(w, h);
    bloom.resolution.set(w / 2, h / 2);
    camera.aspect = w / h;
    baseFov = verticalFov(settings.hfov, camera.aspect);
    camera.updateProjectionMatrix();
    vmCam.aspect = w / h;
    vmCam.updateProjectionMatrix();
  }
  resize();

  /** Draw a frame `dt` seconds after the last, `alpha` of the way to the newest step. */
  function draw(dt: number, alpha: number, look: { yaw: number; pitch: number }) {
    clock += dt;
    world.update(clock);
    // Effects waiting for their moment: a saber's strike lands mid-cut, not on the press.
    for (let i = later.length - 1; i >= 0; i--) if (clock >= later[i].at) { later[i].fn(); later.splice(i, 1); }

    // The camera: your eye, or above where you fell.
    const p = at(me, alpha);
    const eye = p.y + MC.EYE - p.crouch * (MC.EYE - MC.EYE_CROUCH);
    const w = WEAPONS[me.weapon];
    shake *= Math.exp(-dt * 7);
    landDip *= Math.exp(-dt * 8);
    if (me.alive) {
      camPos.set(p.x, eye - landDip * 0.12, p.z);
      camera.rotation.set(look.pitch + me.recoil + (Math.random() - 0.5) * shake * 0.03, look.yaw + Math.PI + me.recoilYaw + (Math.random() - 0.5) * shake * 0.03, 0);
      camera.position.copy(camPos);
      deathCam.copy(camPos);
    } else {
      deadBlend = Math.min(1, deadBlend + dt * 1.5);
      const k = sim.actors[me.killer];
      const kp = k && k.alive ? at(k, alpha) : null;
      tmpA.set(me.x, eyeY(me) + deadBlend * 2.8, me.z);
      if (kp) {
        const d = Math.hypot(kp.x - me.x, kp.z - me.z) || 1;
        tmpA.x -= ((kp.x - me.x) / d) * deadBlend * 2.5;
        tmpA.z -= ((kp.z - me.z) / d) * deadBlend * 2.5;
      }
      deathCam.lerp(tmpA, 1 - Math.exp(-dt * 4));
      camera.position.copy(deathCam);
      camPos.copy(deathCam);
      if (kp) {
        look4.lookAt(deathCam, tmpB.set(kp.x, kp.y + 1.2, kp.z), camera.up);
        q.setFromRotationMatrix(look4);
        camera.quaternion.slerp(q, 1 - Math.exp(-dt * 5));
      }
    }
    const adsFov = lerp(baseFov, Math.min(w.adsFov, baseFov), me.ads);
    sprintBlend = lerp(sprintBlend, me.sprinting ? 1 : 0, 1 - Math.exp(-dt * 10));
    const fov = adsFov + sprintBlend * 6;
    if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
    camera.updateMatrixWorld();
    camera.getWorldDirection(pv);
    sfx.listen(camPos.x, camPos.y, camPos.z, Math.atan2(pv.x, pv.z));

    // Bodies.
    for (const a of sim.actors) {
      const v = views.get(a.id);
      if (!v) continue;
      if (!a.alive) {
        v.root.visible = false;
        continue;
      }
      v.root.visible = true;
      const s = at(a, alpha);
      const moved = Math.hypot(s.x - v.root.position.x, s.z - v.root.position.z);
      v.root.position.set(s.x, s.y, s.z);
      v.body.rotation.y = s.yaw;
      const run = Math.min(1, a.speed / MC.WALK);
      if (v.rig) {
        v.phase += moved * 3.1;
        // The velocity in the body's own frame picks a rigged figure's walk.
        const sy = Math.sin(s.yaw), cy = Math.cos(s.yaw);
        v.rig.pose(v.phase, run, s.crouch, a.pitch, a.sprinting ? 1 : 0, clock, a.vx * sy + a.vz * cy, -a.vx * cy + a.vz * sy, a.onGround ? 0 : 1);
        if (!v.rig.hold) v.gun.rotation.x = a.sprinting ? 0.45 : 0;
      } else {
        v.phase += moved * 2.4;
        v.shoes[0].position.z = 0.04 + Math.sin(v.phase) * 0.22 * run;
        v.shoes[1].position.z = 0.04 - Math.sin(v.phase) * 0.22 * run;
        v.shoes[0].position.y = 0.07 + Math.max(0, Math.cos(v.phase)) * 0.08 * run;
        v.shoes[1].position.y = 0.07 + Math.max(0, -Math.cos(v.phase)) * 0.08 * run;
        v.body.position.y = Math.abs(Math.sin(v.phase)) * 0.05 * run;
        v.body.rotation.x = (a.sprinting ? 0.18 : 0.06) * run;
        v.body.scale.y = 1 - s.crouch * 0.3;
        v.gun.rotation.x = -a.pitch * 0.8;
        if (a.sprinting) v.gun.rotation.x += 0.5;
      }
      // Footsteps you can hear.
      v.stride += moved;
      if (v.stride > (a.sprinting ? 2.4 : 1.9) && s.crouch < 0.5) {
        v.stride = 0;
        const d = Math.hypot(s.x - camPos.x, s.z - camPos.z);
        if (d < 26) sfx.step({ x: s.x, y: s.y, z: s.z }, a.sprinting ? 1 : 0.4);
      }
      if (v.flash.visible && clock > v.flashUntil) v.flash.visible = false;
      const hit = clock < v.hitUntil;
      if (hit !== v.mats[0].userData.lit) {
        for (const m of v.mats) {
          if (hit) { m.emissive.set('#ffffff'); m.emissiveIntensity = 0.6; }
          else { m.emissive.copy(m.userData.e); m.emissiveIntensity = m.userData.ei; }
        }
        v.mats[0].userData.lit = hit;
      }
      if (v.tag) v.tag.visible = Math.hypot(s.x - camPos.x, s.z - camPos.z) < 45;
    }

    // Your own footsteps.
    if (me.alive && me.onGround) {
      myStride += me.speed * dt;
      if (myStride > (me.sprinting ? 2.6 : 2.1) && me.crouch < 0.5) { myStride = 0; sfx.step(null, me.sprinting ? 1 : 0.5); }
    }

    // The gun in your hands — or, for a moment after it is put away, the saber going out.
    const RETRACT_S = 0.2;
    const retracting = me.weapon !== 'saber' && retractAt >= 0 && clock - retractAt < RETRACT_S && me.alive;
    const shown: GunId = retracting ? 'saber' : me.weapon;
    if (curGun !== shown) {
      // The gun comes up once the blade has gone back into its hilt.
      if (curGun === 'saber' && shown !== 'saber' && retractAt >= 0) drawT = 0;
      vmFlash.material = flashFor(shown, me.team);
      for (const [id, g] of guns) g.group.visible = id === shown;
      gunFor(shown).group.visible = true;
      curGun = shown;
    }
    const gm = gunFor(shown);
    const hip = HIP[shown];
    const ads = me.ads * me.ads * (3 - 2 * me.ads);
    const adsPos = tmpA.set(-gm.sight.x, -gm.sight.y, -ADS_DIST[shown] - gm.sight.z);
    const speed = me.onGround ? Math.min(1.3, me.speed / MC.WALK) : 0;
    bobAmt = lerp(bobAmt, speed, 1 - Math.exp(-dt * 8));
    bobPhase += dt * (me.sprinting ? 11 : 8.5) * (speed > 0.05 ? 1 : 0.15);
    kick *= Math.exp(-dt * 14);
    kickRot *= Math.exp(-dt * 11);
    const dyaw = Math.atan2(Math.sin(look.yaw - lastYaw), Math.cos(look.yaw - lastYaw)), dp = look.pitch - lastPitch;
    lastYaw = look.yaw; lastPitch = look.pitch;
    swayX = lerp(swayX, Math.max(-0.06, Math.min(0.06, dyaw * 0.6)), 1 - Math.exp(-dt * 10));
    swayY = lerp(swayY, Math.max(-0.05, Math.min(0.05, dp * 0.6)), 1 - Math.exp(-dt * 10));
    // A saber comes up quicker than a gun, so its hilt is in sight when the blade fires.
    drawT = Math.min(1, drawT + dt / (me.weapon === 'saber' ? IGNITE_AFTER : 0.4));
    const bobK = 1 - ads * 0.88;
    const breath = Math.sin(clock * 1.6) * 0.002 * (1 - ads);
    vmRoot.position.set(
      lerp(hip.x, adsPos.x, ads) + Math.sin(bobPhase) * 0.012 * bobAmt * bobK - swayX * 0.25 * bobK + sprintBlend * 0.03,
      lerp(hip.y, adsPos.y, ads) - Math.abs(Math.cos(bobPhase)) * 0.012 * bobAmt * bobK + breath - landDip * 0.03 - (1 - drawT) * 0.35 - sprintBlend * 0.05 + swayY * 0.2 * bobK,
      lerp(hip.z, adsPos.z, ads) + kick * (me.weapon === 'whale' ? 0.07 : 0.035) * (1 - ads * 0.5) + sprintBlend * 0.04,
    );
    vmRoot.rotation.set(
      kickRot * 0.035 * (1 - ads * 0.6) + swayY * 0.6 - sprintBlend * 0.25 + (1 - drawT) * 0.6,
      swayX * 0.8 + sprintBlend * 0.65,
      swayX * 0.4 + sprintBlend * 0.3 + Math.sin(bobPhase) * 0.01 * bobAmt * bobK,
    );
    // The reload: tilt, magazine out, magazine in.
    if (me.reloadUntil > 0) {
      const r = 1 - (me.reloadUntil - sim.t) / w.reload;
      const tilt = Math.sin(Math.min(1, r) * Math.PI);
      vmRoot.rotation.z += -0.55 * tilt;
      vmRoot.rotation.x += 0.22 * tilt;
      vmRoot.position.y -= 0.04 * tilt;
      const out = r < 0.15 ? 0 : r < 0.4 ? (r - 0.15) / 0.25 : r < 0.55 ? 1 : r < 0.75 ? 1 - (r - 0.55) / 0.2 : 0;
      const la = gm.group.userData.leftArm as THREE.Object3D | undefined;
      if (gm.magOut && la) handReload(gm, la, r);
      else {
        gm.mag.position.copy(gm.magHome).add(tmpB.set(0, -0.35 * out, 0.05 * out));
        gm.mag.visible = out < 0.98;
      }
      // The old charge goes out low; the new one comes back full.
      gm.level?.(r >= 0.55 ? 1 : me.ammo / w.mag);
    } else {
      gm.mag.position.copy(gm.magHome);
      gm.mag.visible = true;
      const la = gm.group.userData.leftArm as THREE.Object3D | undefined;
      if (la) { la.position.set(0, 0, 0); la.quaternion.identity(); }
      gm.level?.(me.ammo / w.mag);
    }
    // A gun on heat shows it in its vial, and steams out of its window while locked.
    if (w.heat && gm.heat) {
      gm.heat(me.heat, me.overheatUntil > 0, clock);
      gm.aim?.(me.ads);
      if (clock < steamUntil && clock >= steamNext) {
        steamNext = clock + 0.07;
        tmpB.copy(gm.magHome);
        gm.group.localToWorld(tmpB);
        camera.localToWorld(tmpB);
        puff(tmpB.x, tmpB.y, tmpB.z, { size: 0.03, grow: 0.25, life: 0.7, rise: 0.35, peak: 0.16, colour: '#e6e0dc' });
      }
    }
    if (gm.slide) gm.slide.position.z = (gm.slide.userData.z ??= gm.slide.position.z) + Math.min(1, kick) * 0.03;
    // The saber: a cut with the one in your hands, or with one drawn for a
    // quick swing (V) while the gun drops out of sight.
    const mt = sim.t - me.meleeAt;
    const swinging = mt >= 0 && mt < MC.MELEE_S * 0.9 && me.alive;
    const f = swinging ? mt / (MC.MELEE_S * 0.9) : 0;
    let blade: THREE.Object3D | null = null;
    if (me.weapon === 'saber') {
      quick.visible = false;
      hum(gm.group, ignite(gm.group, litAt, IGNITE_S));
      aimHilt(gm.group.userData.hilt, swinging ? cutGrip(grip0, CUTS[cutNow], f) : REST);
      blade = gm.group;
    } else if (retracting) {
      // Put away: the blade runs back into the hilt.
      const bg = gm.group.userData.bladeG as THREE.Object3D;
      bg.scale.y = Math.max(0.001, 1 - ((clock - retractAt) / RETRACT_S) ** 2);
      aimHilt(gm.group.userData.hilt, REST);
    } else if (swinging) {
      quick.visible = true;
      hum(quick, ignite(quick, quickLitAt, 0.08));
      const h = HIP.saber;
      quick.position.set(h.x, h.y - (f < 0.1 ? (1 - f / 0.1) * 0.15 : 0), h.z);
      aimHilt(quick.userData.hilt, cutGrip(grip0, CUTS[cutNow], f));
      blade = quick;
    } else if (quick.visible) {
      // The saber goes, and the gun comes back up.
      quick.visible = false;
      drawT = Math.min(drawT, 0.4);
    }
    // The trail: kept only while a cut is under way, from the end of the wind-up.
    if (blade && swinging && f > 0.1 && f < 0.4) {
      const bg = blade.userData.bladeG as THREE.Object3D;
      blade.updateWorldMatrix(true, true);
      for (let i = TRAIL - 1; i > 0; i--) { trailBase[i].copy(trailBase[i - 1]); trailTip[i].copy(trailTip[i - 1]); }
      bg.localToWorld(trailBase[0].set(0, 0.25, 0));
      bg.localToWorld(trailTip[0].set(0, 1.0, 0));
      trailN = Math.min(TRAIL, trailN + 1);
      for (let i = 0; i < TRAIL; i++) {
        const j = Math.min(i, trailN - 1);
        trailBase[j].toArray(trailPos, i * 6); trailTip[j].toArray(trailPos, i * 6 + 3);
        // Dark at the hilt and bright at the tip, the tip's track being what the eye follows.
        const k = i < trailN ? 0.22 * (1 - i / TRAIL) : 0;
        trailCol.set([0, 0, 0, trailRGB.r * k, trailRGB.g * k, trailRGB.b * k], i * 6);
      }
      trailGeo.attributes.position.needsUpdate = true;
      trailGeo.attributes.color.needsUpdate = true;
      trail.visible = trailN > 1;
    } else if (trailN) {
      trailN = 0;
      trail.visible = false;
    }
    // The hum, swelling and rising as the blade moves fast — the swing's "vwoom".
    const wantHum = me.alive && (me.weapon === 'saber' || quick.visible);
    let whoosh = 0;
    if (blade) {
      const hilt = blade.userData.hilt as THREE.Object3D;
      bx.set(0, 1, 0).applyQuaternion(hilt.quaternion);
      whoosh = Math.min(1, (bx.angleTo(lastDir) / Math.max(dt, 1e-3)) / 14);
      lastDir.copy(bx);
    }
    if (wantHum || humming) sfx.saberHum(wantHum ? 1 : 0, whoosh);
    humming = wantHum;
    const scoped = WEAPONS[me.weapon].scope && me.ads > 0.85;
    // A quick swing puts the gun out of sight: the saber is in the hands.
    vmRoot.visible = me.alive && !scoped && !quick.visible;
    vmCam.fov = lerp(58, 46, ads);
    vmCam.updateProjectionMatrix();
    if (vmFlash.visible) {
      if (clock > vmFlash.userData.until || !vmRoot.visible) vmFlash.visible = false;
      else {
        tmpA.copy(gm.muzzle);
        gm.group.localToWorld(tmpA);
        vmFlash.position.copy(tmpA);
        vmFlash.scale.setScalar((me.weapon === 'whale' ? 0.32 : 0.2) * (0.8 + Math.random() * 0.5));
        vmFlash.material.rotation = Math.random() * 6;
        vmLight.position.copy(tmpA);
      }
    }
    vmLight.intensity = vmFlash.visible ? (blaster ? 2.2 : 4) : 0;
    if (blaster && vmFlash.visible) vmLight.color.set(boltColour(me.weapon, me.team));
    if (muzzleLight.intensity > 0 && clock > muzzleLight.userData.until) muzzleLight.intensity = 0;

    // Particles, tracers, rings, tags.
    for (let i = 0; i < MAXP; i++) {
      if (P.life[i] <= 0) continue;
      P.life[i] -= dt;
      if (P.life[i] <= 0) { parts.setMatrixAt(i, zero); continue; }
      P.vy[i] -= P.grav[i] * dt;
      P.x[i] += P.vx[i] * dt; P.y[i] += P.vy[i] * dt; P.z[i] += P.vz[i] * dt;
      if (P.y[i] < P.floor[i] + 0.02) { P.y[i] = P.floor[i] + 0.02; P.vy[i] *= -0.3; P.vx[i] *= 0.6; P.vz[i] *= 0.6; }
      const k = P.life[i] / P.max[i];
      sv.setScalar(P.size[i] * (0.3 + 0.7 * k));
      q.setFromEuler(eul.set(P.life[i] * 9, P.life[i] * 7, 0));
      m4.compose(pv.set(P.x[i], P.y[i], P.z[i]), q, sv);
      parts.setMatrixAt(i, m4);
    }
    parts.instanceMatrix.needsUpdate = true;
    drawSparks();
    for (const p of smoke) {
      if (!p.s.visible) continue;
      p.life -= dt;
      if (p.life <= 0) { p.s.visible = false; continue; }
      const k = 1 - p.life / p.max;
      p.s.position.y += p.rise * dt;
      p.s.position.x += p.vx * dt; p.s.position.z += p.vz * dt;
      p.vx *= Math.exp(-dt * 3); p.vz *= Math.exp(-dt * 3);
      p.s.scale.setScalar(p.size + p.grow * Math.sqrt(k));
      p.s.material.opacity = p.peak * Math.min(1, k * 8) * (1 - k);
      p.s.material.rotation += dt * 0.4;
    }
    for (let i = 0; i < CASES; i++) {
      if (C.life[i] <= 0) continue;
      C.life[i] -= dt;
      if (C.life[i] <= 0) { cases.setMatrixAt(i, zero); continue; }
      C.vy[i] -= 9.8 * dt;
      C.x[i] += C.vx[i] * dt; C.y[i] += C.vy[i] * dt; C.z[i] += C.vz[i] * dt;
      if (C.y[i] < C.floor[i] + 0.006) {
        C.y[i] = C.floor[i] + 0.006;
        C.vy[i] = Math.abs(C.vy[i]) > 0.6 ? -C.vy[i] * 0.35 : 0;
        C.vx[i] *= 0.55; C.vz[i] *= 0.55; C.spin[i] *= 0.5;
        C.b[i] = Math.PI / 2; // it lies on its side
      }
      C.a[i] += C.spin[i] * dt;
      q.setFromEuler(eul.set(C.b[i], C.a[i], C.y[i] > C.floor[i] + 0.01 ? C.a[i] * 0.7 : 0));
      m4.compose(pv.set(C.x[i], C.y[i], C.z[i]), q, sv.setScalar(C.life[i] < 0.3 ? C.life[i] / 0.3 : 1));
      cases.setMatrixAt(i, m4);
    }
    cases.instanceMatrix.needsUpdate = true;
    for (const ml of theirLights) if (ml.l.intensity > 0 && clock > ml.until) ml.l.intensity = 0;
    for (const em of embers) {
      if (!em.s.visible) continue;
      em.life -= dt;
      if (em.life <= 0) { em.s.visible = false; continue; }
      em.s.material.opacity = Math.min(1, em.life / 1.2) ** 1.5;
    }
    for (const t of tracers) {
      if (!t.m.visible) continue;
      t.life -= dt * (blaster ? 3 : 9);
      const u = t.m.userData;
      u.travel += dt * u.speed;
      const start = Math.min(u.travel, u.len);
      t.m.position.copy(u.from).addScaledVector(u.dir, Math.max(0, start - u.max));
      t.m.scale.z = Math.max(0.01, Math.min(u.max, start));
      (t.m.material as THREE.MeshBasicMaterial).opacity = Math.max(0, t.life);
      if (t.life <= 0 || u.travel > u.len + u.max) t.m.visible = false;
    }
    for (const sl of slashes) {
      if (!sl.m.visible) continue;
      sl.life -= dt / 0.22;
      if (sl.life <= 0) { sl.m.visible = false; continue; }
      // The arc sweeps across the body's front as it fades.
      sl.m.rotation.set(-Math.PI / 2 + 0.35, 0, 0);
      sl.m.rotation.order = 'YXZ';
      sl.m.rotation.y = sl.yaw;
      sl.m.rotation.z = Math.PI / 2 + (1 - sl.life) * 1.6 - 0.8;
      (sl.m.material as THREE.MeshBasicMaterial).opacity = sl.life * 0.8;
    }
    for (const r of rings) {
      if (!r.m.visible) continue;
      r.life -= dt * 1.8;
      const s = 0.3 + (1 - r.life) * 3.2;
      r.m.scale.set(s, s, 1);
      (r.m.material as THREE.MeshBasicMaterial).opacity = Math.max(0, r.life);
      if (r.life <= 0) r.m.visible = false;
    }
    for (const l of liqTags) {
      if (!l.s.visible) continue;
      l.life -= dt;
      l.s.position.y = l.y + (1.3 - l.life) * 0.8;
      (l.s.material as THREE.SpriteMaterial).opacity = Math.min(1, l.life * 2);
      if (l.life <= 0) l.s.visible = false;
    }
    for (const d of dmgTags) {
      if (!d.s.visible) continue;
      d.life -= dt;
      d.s.position.y += dt * 1.1;
      d.s.position.x += d.vx * dt;
      (d.s.material as THREE.SpriteMaterial).opacity = Math.min(1, d.life * 3);
      if (d.life <= 0) d.s.visible = false;
    }

    composer.render(dt);
  }

  return {
    draw,
    resize,
    /** The vertical field of view when not aiming. */
    baseFov: () => baseFov,
    snap,
    handle,
    camera,
    scene,
    vm: vmRoot,
    vmCam,
    vmScene,
    renderer,
    dispose() {
      sfx.saberHum(0);
      world.dispose();
      composer.dispose();
      target.dispose();
      pmrem.dispose();
      env.dispose();
      scene.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Sprite) {
          o.geometry?.dispose();
          const m = o.material as THREE.Material | THREE.Material[];
          (Array.isArray(m) ? m : [m]).forEach((x) => x.dispose());
        }
      });
      renderer.dispose();
    },
  };
}

export type View = ReturnType<typeof createView>;
