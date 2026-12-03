/**
 * Trenches' characters in black suits — a human figure, white shirt, black tie
 * and a pocket square, with the character's head (`heads.ts`). The fallback
 * for the rigged figure (`man.ts`) while it loads.
 *
 * Built as a rig of pivots so it can walk, crouch and aim: hips carry the
 * torso, the torso carries the arms, the gun and the head, and each leg is a
 * thigh pivot with a shin pivot under it. Faces +z, feet on y = 0, the head's
 * centre where the simulation's hitbox puts it (1.52 m).
 */
import * as THREE from 'three';
import type { Look } from './heads.ts';
import { mergeByMaterial } from './merge.ts';

const HIP_Y = 0.86;

export type SuitRig = {
  root: THREE.Group;
  gun: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  /**
   * Pose for this frame: stride phase, 0..1 run, 0..1 crouch, aim pitch,
   * sprinting, time, and the velocity in the body's own frame (m/s forward and
   * to the right), which a skinned rig uses to pick its walk.
   */
  pose(phase: number, run: number, crouch: number, pitch: number, sprint: number, t: number, fwd?: number, side?: number, air?: number): void;
  /** Where the hands go, once a gun is in the mount, and the butt that sits in the shoulder. */
  hold?(grip: THREE.Object3D, support: THREE.Object3D, butt?: THREE.Object3D): void;
  /** A shot fired: the gun kicks. */
  fire?(): void;
  /** Hit, in the head or the body: a flinch over whatever it is doing. */
  hit?(head: boolean): void;
  /** A reload of this many seconds. */
  reload?(seconds: number): void;
};

function capsuleBetween(a: THREE.Vector3, b: THREE.Vector3, r: number, mat: THREE.Material) {
  const len = a.distanceTo(b);
  const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len), 6, 14), mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  return m;
}

export function buildSuit(look: Look, opts: { shadows: boolean; tie?: string; heldOut?: boolean }): SuitRig {
  const glow = look.glow ? { emissive: look.suit, emissiveIntensity: look.glow } : {};
  const fabric = new THREE.MeshPhysicalMaterial({ ...glow, color: look.suit, roughness: 0.78, sheen: 0.6, sheenRoughness: 0.5, sheenColor: new THREE.Color('#3a3d48') });
  const lapelM = new THREE.MeshPhysicalMaterial({ ...glow, color: new THREE.Color(look.suit).multiplyScalar(1.2), roughness: 0.55, sheen: 0.4, sheenColor: new THREE.Color('#4a4d58') });
  const shirt = new THREE.MeshStandardMaterial({ color: look.shirt, roughness: 0.55 });
  const tieM = new THREE.MeshStandardMaterial({ color: opts.tie ?? look.tie, roughness: 0.35, metalness: 0.1, ...(opts.tie ? { emissive: opts.tie, emissiveIntensity: 0.25 } : {}) });
  const skin = new THREE.MeshStandardMaterial({ color: look.hands ?? '#d9ab8e', roughness: 0.6 });
  const shoe = new THREE.MeshStandardMaterial({ color: '#0b0b0d', roughness: 0.22, metalness: 0.2 });

  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = HIP_Y;
  root.add(hips);

  // ---- Torso: a lathe for the jacket, flattened front to back.
  const torso = new THREE.Group();
  hips.add(torso);
  const profile = [
    [0.001, -0.17], [0.172, -0.17], [0.168, -0.06], [0.165, 0.03], [0.148, 0.15], [0.165, 0.26], [0.196, 0.36],
    [0.205, 0.405], [0.18, 0.435], [0.11, 0.462], [0.055, 0.475], [0.001, 0.476],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const jacket = new THREE.Mesh(new THREE.LatheGeometry(profile, 28), fabric);
  jacket.scale.z = 0.66;
  torso.add(jacket);
  // Squared shoulders.
  for (const s of [-1, 1]) {
    const pad = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 12), fabric);
    pad.position.set(s * 0.19, 0.4, 0);
    pad.scale.set(1.1, 0.75, 1);
    torso.add(pad);
  }
  // The shirt's V, the tie and its knot, the lapels, the pocket square.
  const front = 0.205 * 0.66;
  const v = new THREE.BufferGeometry();
  v.setAttribute('position', new THREE.Float32BufferAttribute([
    -0.07, 0.47, front - 0.012, 0, 0.27, 0.124, 0.07, 0.47, front - 0.012,
  ], 3));
  v.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 0.5, 0, 1, 1], 2));
  v.computeVertexNormals();
  torso.add(new THREE.Mesh(v, shirt));
  const tie = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.2, 0.012), tieM);
  tie.position.set(0, 0.35, 0.131);
  tie.rotation.x = -0.08;
  torso.add(tie);
  const knot = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.03, 0.02), tieM);
  knot.position.set(0, 0.452, 0.128);
  torso.add(knot);
  for (const s of [-1, 1]) {
    const lapel = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.23, 0.012), lapelM);
    lapel.position.set(s * 0.05, 0.37, 0.133);
    lapel.rotation.set(-0.1, 0, s * -0.32);
    torso.add(lapel);
  }
  const square = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.018, 0.012), shirt);
  square.position.set(0.11, 0.37, 0.124);
  torso.add(square);
  // Trousers' seat under the jacket.
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.16, 0.16, 20), fabric);
  seat.position.y = -0.07;
  seat.scale.z = 0.75;
  torso.add(seat);
  // Neck and collar.
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.075, 0.07, 18), shirt);
  collar.position.y = 0.5;
  torso.add(collar);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.12, 14), skin);
  neck.position.y = 0.55;
  torso.add(neck);

  // ---- Arms, posed round the gun: right hand on the grip, left on the handguard.
  const grip = new THREE.Vector3(-0.1, 0.2, 0.3);
  const fore = new THREE.Vector3(-0.06, opts.heldOut === false ? 0.2 : 0.26, 0.62);
  const arm = (shoulder: THREE.Vector3, elbow: THREE.Vector3, hand: THREE.Vector3) => {
    torso.add(capsuleBetween(shoulder, elbow, 0.058, fabric));
    const cuffAt = hand.clone().lerp(elbow, 0.22);
    torso.add(capsuleBetween(elbow, cuffAt, 0.052, fabric));
    torso.add(capsuleBetween(cuffAt, hand.clone().lerp(elbow, 0.12), 0.042, shirt));
    const h = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 10), skin);
    h.position.copy(hand);
    h.scale.set(0.9, 1, 1.25);
    torso.add(h);
  };
  arm(new THREE.Vector3(-0.2, 0.39, 0), new THREE.Vector3(-0.27, 0.18, 0.1), grip);
  arm(new THREE.Vector3(0.2, 0.39, 0), new THREE.Vector3(0.13, 0.17, 0.36), fore);
  const gun = new THREE.Group();
  gun.position.copy(grip);
  gun.scale.setScalar(0.88);
  torso.add(gun);

  // ---- Head: the character's own (`heads.ts`).
  const { head } = look.head();
  head.position.y = 1.5 - HIP_Y;
  torso.add(head);

  // ---- Legs.
  const legs: { thigh: THREE.Group; shin: THREE.Group; side: number }[] = [];
  for (const s of [-1, 1]) {
    const thigh = new THREE.Group();
    thigh.position.set(s * 0.09, -0.02, 0);
    hips.add(thigh);
    thigh.add(capsuleBetween(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.4, 0), 0.086, fabric));
    const shin = new THREE.Group();
    shin.position.y = -0.4;
    thigh.add(shin);
    shin.add(capsuleBetween(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -0.36, 0), 0.072, fabric));
    const foot = new THREE.Mesh(new THREE.CapsuleGeometry(0.048, 0.17, 4, 12), shoe);
    foot.rotation.x = Math.PI / 2;
    foot.position.set(0, -0.415, 0.05);
    foot.scale.set(1.15, 1, 0.85);
    shin.add(foot);
    legs.push({ thigh, shin, side: s });
  }

  // Fewer draws: the torso's still parts fold into one mesh per material.
  mergeByMaterial(torso, [gun, head]);
  const mats: THREE.MeshStandardMaterial[] = [];
  root.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.castShadow = opts.shadows;
      if (o.material instanceof THREE.MeshStandardMaterial && !mats.includes(o.material)) mats.push(o.material);
    }
  });
  for (const m of mats) { m.userData.e = m.emissive.clone(); m.userData.ei = m.emissiveIntensity; }

  return {
    root, gun, mats,
    pose(phase, run, crouch, pitch, sprint, t) {
      const stride = (0.5 + 0.25 * sprint) * run;
      const bob = Math.abs(Math.sin(phase)) * 0.028 * run;
      hips.position.y = HIP_Y - 0.42 * crouch - bob + Math.sin(t * 1.7) * 0.004 * (1 - run);
      for (const L of legs) {
        const sw = Math.sin(phase + (L.side > 0 ? 0 : Math.PI));
        // A knee bends as its foot comes forward, and both bend for a crouch.
        L.thigh.rotation.x = -sw * stride - 1.15 * crouch;
        L.shin.rotation.x = Math.max(0, Math.sin(phase + (L.side > 0 ? 0 : Math.PI) + Math.PI / 2)) * 0.95 * run + 2.0 * crouch;
      }
      // Lean into a run, back for an aim upward; the torso carries arms, gun and head.
      torso.rotation.x = 0.06 * run + 0.22 * sprint + 0.18 * crouch - pitch * 0.55;
      torso.rotation.y = Math.sin(phase) * 0.05 * run;
      head.rotation.x = -pitch * 0.35;
    },
  };
}
