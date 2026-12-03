/**
 * Trenches' characters as a real rigged figure: Quaternius's "Business Man"
 * (CC0, poly.pizza/m/JFrLIKqvCH, `models/businessman.glb`) — a man in a black
 * suit and tie with a skeleton and two dozen animations — with his own head
 * hidden and the character's head (`heads.ts`) on his head bone.
 *
 * The legs and body come from animations: his own idle, walk, run, running
 * back and to either side, and from Quaternius's Universal
 * Animation Library (CC0) moved onto his skeleton by `scripts/bake-anims.ts` —
 * a crouch and a crouched walk, a sprint, a fall through the air, and two
 * flinches laid over the rest when he is hit. A liquidation is not an
 * animation: the view breaks the body into pixels. They are blended by
 * the velocity in his own frame. Neither set holds a rifle, so the arms are set
 * every frame by two-bone IK onto the gun's grip and handguard; the gun follows
 * the aim and the chest, kicks when he fires, and rolls over for a reload while
 * the left hand goes to his belt for the magazine.
 */
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import type { Look } from './heads.ts';
import { buildRobot } from './robot.ts';
import type { SuitRig } from './suit.ts';

/** Development serves them where they lie; the test build copies them (vite.config.ts). */
const DIR = import.meta.env.DEV ? '/src/margincall/models' : '/games/models';
/** The figure, and the library clips moved onto his skeleton (`scripts/bake-anims.ts`). */
export type Man = { gltf: GLTF; clips: Map<string, THREE.AnimationClip> };
let model: Man | null = null;
let loading: Promise<Man> | null = null;

export function loadMan(): Promise<Man> {
  return (loading ??= Promise.all([
    new GLTFLoader().loadAsync(`${DIR}/businessman.glb`),
    fetch(`${DIR}/anims.json`).then((r) => r.json() as Promise<{ clips: THREE.AnimationClipJSON[] }>),
  ]).then(([gltf, baked]) => {
    const clips = new Map<string, THREE.AnimationClip>();
    for (const a of gltf.animations) clips.set(a.name.split('|').pop()!, a);
    for (const j of baked.clips) {
      const c = THREE.AnimationClip.parse(j);
      clips.set(c.name, c);
    }
    // A flinch is laid over whatever the body is doing, not in place of it.
    for (const k of ['hitChest', 'hitHead']) {
      const c = clips.get(k);
      if (c) THREE.AnimationUtils.makeClipAdditive(c);
    }
    return (model = { gltf, clips });
  }));
}
export const manModel = () => model;

/** He is 1.82 m; this puts the meme's head where the hitbox has it. */
const SCALE = 0.92;
/**
 * His arms are a cartoon's: 0.38 m from shoulder to wrist, where a man his
 * height has about 0.53 — too short to reach a rifle's handguard from the
 * shoulder it is butted into. The elbow and the wrist are moved out along
 * their bones by this much; the sleeve between stretches with them. Scaling
 * the bones instead skewed the hands, so a hand could no longer be turned
 * onto the gun.
 */
const ARM = 1.38;
/** Which way a finger joint bends round its own x axis. */
const FINGER_BEND = -1;
/** The loops the body blends between, by name in his own set or the baked one. */
const LOOPS = {
  idle: 'Idle', walk: 'Walk', run: 'Run', back: 'Run_Back', left: 'Run_Left', right: 'Run_Right',
  sprint: 'sprint', crouchIdle: 'crouchIdle', crouchFwd: 'crouchFwd', air: 'jumpLoop',
} as const;
type ClipKey = keyof typeof LOOPS;
/**
 * How far into the library's crouch to go. It is a deep one — the head at
 * 0.86 m — where the simulation's crouched head is at 1.10 m; blended with
 * standing at this weight, the drawn head sits where it can be shot.
 */
const CROUCH_DEPTH = 0.65;

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), v4 = new THREE.Vector3();
const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), q3 = new THREE.Quaternion();

/** Turn a bone so the point `from` (world) on its chain lands on `to`. */
function aim(bone: THREE.Object3D, from: THREE.Vector3, to: THREE.Vector3) {
  const p = bone.getWorldPosition(v1);
  const a = v2.copy(from).sub(p), b = v3.copy(to).sub(p);
  if (a.lengthSq() < 1e-10 || b.lengthSq() < 1e-10) return;
  q1.setFromUnitVectors(a.normalize(), b.normalize());
  bone.getWorldQuaternion(q2);
  q2.premultiply(q1);
  bone.parent!.getWorldQuaternion(q3).invert();
  bone.quaternion.copy(q3.multiply(q2));
  bone.updateMatrixWorld(true);
}

/**
 * A hand's own frame at rest, in its wrist's space: `d` from the wrist to the
 * middle knuckle, `p` out of the palm, `c` across. Laid onto a frame wanted in
 * the world, it turns the wrist so the hand faces the gun.
 */
type HandFrame = { d: THREE.Vector3; p: THREE.Vector3; c: THREE.Vector3 };
function handFrame(body: THREE.Object3D, side: 'L' | 'R'): HandFrame {
  const w = body.getObjectByName(`Wrist${side}`)!;
  const at = (n: string) => w.worldToLocal(body.getObjectByName(`${n}${side}`)!.getWorldPosition(new THREE.Vector3()));
  // The first finger bones all start at the wrist in this rig; the second joints are the knuckles.
  const d = at('Middle2').normalize();
  const across = at('Index2').sub(at('Pinky2'));
  // Index to pinky runs the other way on the other hand, so the palm's side flips with it. Measured against the
  // thumb: a right hand's thumb lies along d × palm, so the palm is across × d (and d × across on the left).
  const p = d.clone().cross(across).multiplyScalar(side === 'R' ? -1 : 1);
  p.addScaledVector(d, -p.dot(d)).normalize();
  return { d, p, c: d.clone().cross(p) };
}
const mW = new THREE.Matrix4(), mL = new THREE.Matrix4(), qW = new THREE.Quaternion();
/** Turn `bone` so its hand frame lies along `d` (to the knuckles) and `p` (out of the palm) in the world. */
function orient(bone: THREE.Object3D, f: HandFrame, d: THREE.Vector3, p: THREE.Vector3) {
  const dd = d.clone().normalize();
  const pp = p.clone().addScaledVector(dd, -p.dot(dd)).normalize();
  mW.makeBasis(dd, pp, dd.clone().cross(pp));
  mL.makeBasis(f.d, f.p, f.c).transpose();
  qW.setFromRotationMatrix(mW.multiply(mL));
  bone.parent!.getWorldQuaternion(q3).invert();
  bone.quaternion.copy(q3.multiply(qW));
  bone.updateMatrixWorld(true);
}

/** Two-bone IK: upper → lower → end, the end onto `target`, the middle joint toward `pole`. */
function ik(upper: THREE.Object3D, lower: THREE.Object3D, end: THREE.Object3D, target: THREE.Vector3, pole: THREE.Vector3) {
  const pa = upper.getWorldPosition(new THREE.Vector3());
  const pb = lower.getWorldPosition(new THREE.Vector3());
  const pc = end.getWorldPosition(new THREE.Vector3());
  const la = pa.distanceTo(pb), lb = pb.distanceTo(pc);
  const t = target.clone().sub(pa);
  const d = Math.min(t.length(), (la + lb) * 0.999);
  if (d < 1e-4) return;
  const dir = t.normalize();
  const x = (la * la - lb * lb + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, la * la - x * x));
  const side = pole.clone().sub(pa);
  side.addScaledVector(dir, -side.dot(dir));
  if (side.lengthSq() < 1e-8) side.set(0, -1, 0);
  side.normalize();
  const elbow = pa.clone().addScaledVector(dir, x).addScaledVector(side, h);
  aim(upper, pb, elbow);
  aim(lower, end.getWorldPosition(v4), pa.clone().addScaledVector(dir, d));
}

export function buildMan(man: Man, look: Look, opts: { shadows: boolean }): SuitRig {
  const { gltf, clips } = man;
  const root = new THREE.Group();
  const body = SkeletonUtils.clone(gltf.scene) as THREE.Group;
  body.scale.setScalar(SCALE);
  root.add(body);
  const mats: THREE.MeshStandardMaterial[] = [];
  body.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    if (o.name.startsWith('Suit_Head')) { o.visible = false; return; }
    // Each figure its own materials, so a hit flashes one man and not all of them.
    const m = (o.material as THREE.MeshStandardMaterial).clone();
    if (m.name === 'Suit') { m.color.set(look.suit); m.roughness = 0.75; }
    if (m.name === 'White') m.color.set(look.shirt);
    if (m.name === 'Tie') m.color.set(look.tie);
    if (m.name === 'Skin' && look.hands) { m.color.set(look.hands); m.roughness = 0.45; }
    // A jumpsuit in a side's colour keeps a little of it in a dark hall.
    if (look.glow && m.name !== 'Skin' && m.name !== 'Black') { m.emissive.copy(m.color); m.emissiveIntensity = look.glow; }
    o.material = m;
    o.castShadow = opts.shadows;
    o.frustumCulled = false;
    mats.push(m);
  });
  const bone = (n: string) => body.getObjectByName(n)!;
  const B = {
    hips: bone('Hips'), chest: bone('Chest'), head: bone('Head'),
    uaR: bone('UpperArmR'), laR: bone('LowerArmR'), wR: bone('WristR'),
    uaL: bone('UpperArmL'), laL: bone('LowerArmL'), wL: bone('WristL'),
    ulR: bone('UpperLegR'), llR: bone('LowerLegR'), fR: bone('FootR'),
    ulL: bone('UpperLegL'), llL: bone('LowerLegL'), fL: bone('FootL'),
  };

  // Where each shin ends, in its own frame: the foot's place at rest. The feet are bones of their own under
  // Root in this rig, keyed apart from the legs, and blended between clips they drift off the shins' ends
  // (14 cm and 13 degrees measured mid-run), so every frame each leg is laid back onto its foot.
  root.updateMatrixWorld(true);
  const legs = ([['L', B.ulL, B.llL, B.fL], ['R', B.ulR, B.llR, B.fR]] as const).map(([, ul, ll, f]) => {
    const ankle = new THREE.Object3D();
    ll.add(ankle);
    ankle.position.copy(ll.worldToLocal(f.getWorldPosition(new THREE.Vector3())));
    // And the foot's turn at rest in the body's frame, so its clip's twist and roll can be taken back out.
    const rest = root.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(f.getWorldQuaternion(new THREE.Quaternion()));
    return { ul, ll, f, ankle, rest };
  });
  const flex = new THREE.Euler(), fq = new THREE.Quaternion(), rq = new THREE.Quaternion();

  // The character's head (`heads.ts`) on the head bone, a little above its root, facing forward.
  // A robot wears it too: Margin Call's robots carry the side's Orb.
  root.updateMatrixWorld(true);
  const headMats: THREE.MeshStandardMaterial[] = [];
  {
    const { head, mats: hm } = look.head();
    for (const m of hm) { mats.push(m); headMats.push(m); }
    const headWorld = B.head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.1, 0.01));
    B.head.add(head);
    head.position.copy(B.head.worldToLocal(headWorld));
    const ws = B.head.getWorldScale(new THREE.Vector3());
    head.scale.set(1 / ws.x, 1 / ws.y, 1 / ws.z);
    head.quaternion.copy(B.head.getWorldQuaternion(new THREE.Quaternion()).invert());
    head.traverse((o) => { o.castShadow = opts.shadows; });
  }

  // The gun hangs off a pivot at the shoulders, turned by the aim.
  const pivot = new THREE.Group();
  pivot.position.set(0, 1.25, 0);
  root.add(pivot);
  const gun = new THREE.Group();
  gun.position.set(-0.12, -0.08, 0.3);
  // A gun his size: a rifle about 0.9 m long, the handguard within an arm's reach of the shoulder.
  gun.scale.setScalar(0.68);
  pivot.add(gun);
  let grip: THREE.Object3D | null = null, support: THREE.Object3D | null = null, butt: THREE.Object3D | null = null;
  root.updateMatrixWorld(true);
  const handR = handFrame(body, 'R'), handL = handFrame(body, 'L');
  // The elbows and wrists further out along their bones (`ARM`), set again after every animation step.
  const reach: [THREE.Object3D, THREE.Vector3][] = [B.laR, B.wR, B.laL, B.wL].map((b) => [b, b.position.clone().multiplyScalar(ARM)]);

  const mixer = new THREE.AnimationMixer(body);
  const actions = {} as Record<ClipKey, THREE.AnimationAction>;
  for (const k of Object.keys(LOOPS) as ClipKey[]) {
    const a = mixer.clipAction(clips.get(LOOPS[k])!);
    a.setEffectiveWeight(k === 'idle' ? 1 : 0);
    a.play();
    actions[k] = a;
  }
  const flinch = (['hitChest', 'hitHead'] as const).map((n) => {
    const a = mixer.clipAction(clips.get(n)!);
    a.blendMode = THREE.AdditiveAnimationBlendMode;
    a.setLoop(THREE.LoopOnce, 1);
    return a;
  });
  const weight = Object.fromEntries(Object.keys(LOOPS).map((k) => [k, k === 'idle' ? 1 : 0])) as Record<ClipKey, number>;
  // Hands closed round the gun. His animations keep the fingers straight (the
  // gun clips only move the index and thumb), so each joint is set from its
  // rest pose plus a bend, every frame, rather than added to the animation.
  const curl = new THREE.Quaternion();
  const fingers: { bone: THREE.Object3D; rest: THREE.Quaternion; bend: THREE.Quaternion }[] = [];
  for (const side of ['L', 'R']) {
    for (const f of ['Index', 'Middle', 'Ring', 'Pinky']) {
      // Joint 1 is the bone in the palm, which starts at the wrist in this rig; the fingers bend from 2.
      for (const [j, amount] of [[2, 1.1], [3, 1.2], [4, 0.9]] as const) {
        const b = body.getObjectByName(`${f}${j}${side}`);
        if (b) fingers.push({ bone: b, rest: b.quaternion.clone(), bend: curl.clone().setFromAxisAngle(new THREE.Vector3(1, 0, 0), FINGER_BEND * amount) });
      }
    }
    for (const [j, amount] of [[2, 0.35], [3, 0.5]] as const) {
      const b = body.getObjectByName(`Thumb${j}${side}`);
      if (b) fingers.push({ bone: b, rest: b.quaternion.clone(), bend: curl.clone().setFromAxisAngle(new THREE.Vector3(1, 0, 0), FINGER_BEND * amount) });
    }
  }
  if (look.robot) {
    // The robot's parts are laid on the figure as it holds a gun: arms at their full reach and the fingers curled.
    for (const f of fingers) f.bone.quaternion.copy(f.rest).multiply(f.bend);
    for (const [b, p] of reach) b.position.copy(p);
    root.updateMatrixWorld(true);
    // The robot's own materials in place of the suit's, and the head's kept.
    mats.length = 0;
    for (const m of buildRobot(body, look.robot, opts)) mats.push(m);
    for (const m of headMats) mats.push(m);
  }
  for (const m of mats) { m.userData.e = m.emissive.clone(); m.userData.ei = m.emissiveIntensity; }
  let last = -1, airW = 0, kick = 0;
  let reloadAt = -1, reloadFor = 1;
  const pole = new THREE.Vector3(), tgt = new THREE.Vector3(), right = new THREE.Vector3(), forward = new THREE.Vector3();
  // The gun rides with the chest: where the pivot sits relative to it at rest.
  const rootInv = new THREE.Matrix4();
  const chestLocal = () => B.chest.getWorldPosition(v1).applyMatrix4(rootInv.copy(root.matrixWorld).invert());
  root.updateMatrixWorld(true);
  const pivotFromChest = new THREE.Vector3(0, 1.25, 0).sub(chestLocal());
  // Where the left hand fetches a magazine from: the belt, on its own side.
  const belt = new THREE.Group();
  belt.position.set(0.16, 0.92, 0.12);
  root.add(belt);
  const beltAt = new THREE.Vector3();

  return {
    root, gun, mats,
    hold(g, s, b) { grip = g; support = s; butt = b ?? null; },
    fire() { kick = Math.min(1, kick + 0.6); },
    hit(head) {
      flinch[head ? 1 : 0].reset().setEffectiveWeight(0.9).play();
    },
    reload(seconds) { reloadAt = last; reloadFor = seconds; },
    pose(_phase, _run, crouch, pitch, sprint, t, fwd = 0, side = 0, air = 0) {
      const dt = last < 0 ? 0 : Math.min(0.1, Math.max(0, t - last));
      last = t;
      // Which loop: standing or crouched, walking, running, sprinting, a side or back, or in the air.
      airW += (air - airW) * (1 - Math.exp(-dt * 12));
      const s = Math.hypot(fwd, side);
      const moving = Math.min(1, s / 1.5);
      const want = Object.fromEntries(Object.keys(LOOPS).map((k) => [k, 0])) as Record<ClipKey, number>;
      const ground = 1 - airW, low = crouch * CROUCH_DEPTH, up = ground * (1 - low);
      want.idle = up * (1 - moving);
      if (s > 0.05) {
        const f = Math.max(0, fwd) / s, b = Math.max(0, -fwd) / s, r = Math.max(0, side) / s, l = Math.max(0, -side) / s;
        const runK = Math.min(1, Math.max(0, (s - 3) / 2.5));
        want.walk = up * moving * f * (1 - runK);
        want.run = up * moving * f * runK * (1 - sprint);
        want.sprint = up * moving * f * runK * sprint;
        want.back = up * moving * b; want.left = up * moving * l; want.right = up * moving * r;
      }
      want.crouchIdle = ground * low * (1 - moving);
      want.crouchFwd = ground * low * moving;
      want.air = airW;
      const ease = 1 - Math.exp(-dt * 10);
      for (const k of Object.keys(want) as ClipKey[]) {
        weight[k] += (want[k] - weight[k]) * ease;
        actions[k].setEffectiveWeight(weight[k]);
      }
      actions.walk.timeScale = Math.max(0.5, s / 1.7);
      actions.run.timeScale = Math.max(0.6, s / 5.2);
      actions.sprint.timeScale = Math.max(0.6, s / 6.5);
      actions.crouchFwd.timeScale = Math.max(0.5, s / 2.2);
      actions.back.timeScale = actions.left.timeScale = actions.right.timeScale = Math.max(0.6, s / 4.4);
      mixer.update(dt);
      for (const f of fingers) f.bone.quaternion.copy(f.rest).multiply(f.bend);
      for (const [b, p] of reach) b.position.copy(p);
      root.updateMatrixWorld(true);
      // Each leg onto its foot, the knee bending forward as it does.
      // Its own vector: `aim` inside the IK reuses the shared ones.
      const ahead = forward.set(0, 0, 1).applyQuaternion(root.getWorldQuaternion(q1));
      root.getWorldQuaternion(rq);
      for (const l of legs) {
        l.f.getWorldPosition(tgt);
        ik(l.ul, l.ll, l.ankle, tgt, pole.copy(l.ll.getWorldPosition(v2)).addScaledVector(ahead, 0.5));
        // The foot keeps its clip's flex at the ankle (toe up, toe down) and loses the twist and roll the
        // blend gave it (up to 22 and 15 degrees mid-run), so it points where the body does.
        fq.copy(rq).invert().multiply(l.f.getWorldQuaternion(q2)).multiply(q3.copy(l.rest).invert());
        flex.setFromQuaternion(fq, 'YXZ');
        fq.setFromEuler(flex.set(flex.x, 0, 0, 'YXZ'));
        q2.copy(rq).multiply(fq).multiply(l.rest);
        l.f.parent!.getWorldQuaternion(q3).invert();
        l.f.quaternion.copy(q3.multiply(q2));
        l.f.updateMatrixWorld(true);
      }
      root.updateMatrixWorld(true);

      // The chest turns a little toward the aim.
      right.set(-1, 0, 0).applyQuaternion(root.getWorldQuaternion(q1));
      q2.setFromAxisAngle(right, pitch * 0.45 - 0.12 * sprint);
      B.chest.getWorldQuaternion(q3).premultiply(q2);
      B.chest.parent!.getWorldQuaternion(q2).invert();
      B.chest.quaternion.copy(q2.multiply(q3));
      root.updateMatrixWorld(true);

      // A reload: the gun rolls over, the left hand goes to the belt and back.
      const rk = reloadAt < 0 ? 1 : (t - reloadAt) / reloadFor;
      const rl = rk < 1 ? Math.sin(Math.PI * Math.min(1, rk)) : 0;
      const fetch = rk < 1 ? Math.max(0, Math.sin(Math.PI * Math.min(1, Math.max(0, (rk - 0.15) / 0.6)))) : 0;
      kick *= Math.exp(-dt * 14);

      // The gun follows the aim and the chest; lowered and turned across the body in a sprint.
      pivot.position.copy(chestLocal()).add(pivotFromChest);
      pivot.rotation.set(-pitch + 0.55 * sprint + 0.35 * rl - 0.12 * kick, 0.5 * sprint + 0.15 * rl, 0.55 * rl);
      gun.position.z = 0.3 - 0.05 * kick;
      root.updateMatrixWorld(true);
      // The butt in the pocket of the right shoulder — a little in toward the
      // chest and forward of the joint, high enough to bring the sights up
      // toward the eye — except in a sprint, when the
      // gun comes down across the body, and loosened over a reload.
      root.getWorldQuaternion(q1);
      if (butt) {
        const pocket = B.uaR.getWorldPosition(v2)
          .addScaledVector(right, -0.07)
          .addScaledVector(v3.set(0, 0, 1).applyQuaternion(q1), 0.07)
          .add(v4.set(0, 0.02, 0));
        const delta = pocket.sub(butt.getWorldPosition(tgt)).applyQuaternion(q2.copy(q1).invert());
        pivot.position.addScaledVector(delta, (1 - sprint) * (1 - 0.5 * rl));
        root.updateMatrixWorld(true);
      }
      if (grip && support) {
        // The gun's own frame, to put the hands on it the way hands go.
        gun.getWorldQuaternion(q2);
        const F = new THREE.Vector3(0, 0, 1).applyQuaternion(q2), U = new THREE.Vector3(0, 1, 0).applyQuaternion(q2);
        const R = F.clone().cross(U);
        // Right hand round the grip: knuckles forward and down its front, palm against its left side.
        const dR = F.clone().multiplyScalar(0.75).addScaledVector(U, -0.65).normalize();
        grip.getWorldPosition(tgt).addScaledVector(dR, -0.085).addScaledVector(R, 0.028);
        ik(B.uaR, B.laR, B.wR, tgt, pole.copy(B.uaR.getWorldPosition(v2)).add(right.clone().multiplyScalar(0.5)).add(v3.set(0, -0.6, 0)));
        orient(B.wR, handR, dR, R.clone().negate());
        // Left hand under the handguard: palm up, fingers across to the far side. On a vertical foregrip it
        // closes round the post as the right does round the grip: knuckles forward round its front, palm
        // against its left side, the wrist low and behind.
        const upright = !!support.userData.foregrip;
        const dL = upright
          ? F.clone().multiplyScalar(0.8).addScaledVector(U, -0.35).addScaledVector(R, 0.2).normalize()
          : R.clone().multiplyScalar(0.75).addScaledVector(F, 0.5).normalize();
        support.getWorldPosition(tgt);
        if (upright) tgt.addScaledVector(dL, -0.09).addScaledVector(R, -0.028);
        else tgt.addScaledVector(dL, -0.045).addScaledVector(U, -0.03);
        if (fetch > 0) tgt.lerp(belt.getWorldPosition(beltAt), fetch);
        ik(B.uaL, B.laL, B.wL, tgt, pole.copy(B.uaL.getWorldPosition(v2)).add(right.clone().multiplyScalar(-0.5)).add(v3.set(0, -0.6, 0)));
        if (fetch < 0.5) orient(B.wL, handL, dL, upright ? R : U);
      }
    },
  };
}
