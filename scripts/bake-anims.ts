/**
 * Moves animations from Quaternius's Universal Animation Library (CC0,
 * opengameart.org/content/universal-animation-library) onto the Business Man
 * rig the Trenches characters wear, and writes them as three.js clip JSON to
 * `src/margincall/models/anims.json`.
 *
 *   node --experimental-strip-types scripts/bake-anims.ts <AnimationLibrary_Godot_Standard.glb>
 *
 * The two skeletons differ in names, proportions and rest pose, so each frame
 * is moved in world space: a bone's turn away from its own rest is applied to
 * the matching bone's rest, then brought back into its parent's frame. Only
 * the spine, neck, head, legs and feet move — the arms are set on the gun every
 * frame by `man.ts`, and the library has no rifle clips to give them.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';

const SRC = process.argv[2];
if (!SRC) throw new Error('usage: bake-anims.ts <AnimationLibrary_Godot_Standard.glb>');
const TARGET = 'src/margincall/models/businessman.glb';
const OUT = 'src/margincall/models/anims.json';
const FPS = 30;

/** Library clip → the name `man.ts` asks for. */
const CLIPS: Record<string, string> = {
  Crouch_Idle_Loop: 'crouchIdle',
  Crouch_Fwd_Loop: 'crouchFwd',
  Sprint_Loop: 'sprint',
  Jump_Loop: 'jumpLoop',
  Hit_Chest: 'hitChest',
  Hit_Head: 'hitHead',
};

/**
 * Library bone → Business Man bone, parents before children, and whether its
 * place moves as well as its turn. His rig is not a plain chain: `Body` carries
 * both the spine (through `Hips`, left at rest) and the thighs, and each foot is
 * an IK bone of its own under `Root`, so the library's hips drive `Body` and
 * its feet are placed where its feet are.
 */
const BONES: [string, string, boolean][] = [
  ['DEF-hips', 'Body', true],
  ['DEF-spine001', 'Abdomen', false], ['DEF-spine002', 'Torso', false], ['DEF-spine003', 'Chest', false],
  ['DEF-neck', 'Neck', false], ['DEF-head', 'Head', false],
  ['DEF-thighL', 'UpperLegL', false], ['DEF-shinL', 'LowerLegL', false],
  ['DEF-thighR', 'UpperLegR', false], ['DEF-shinR', 'LowerLegR', false],
  ['DEF-footL', 'FootL', true], ['DEF-footR', 'FootR', true],
];

const load = (path: string) => new Promise<GLTF>((ok, fail) => {
  const b = readFileSync(path);
  new GLTFLoader().parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, '', ok, fail);
});

const src = await load(SRC);
const dst = await load(TARGET);
src.scene.updateMatrixWorld(true);
dst.scene.updateMatrixWorld(true);

const pairs = BONES.map(([s, d, moves]) => {
  const sb = src.scene.getObjectByName(s), db = dst.scene.getObjectByName(d);
  if (!sb || !db) throw new Error(`no bone ${sb ? d : s}`);
  return {
    s: sb, d: db, moves,
    sRest: sb.getWorldQuaternion(new THREE.Quaternion()),
    dRest: db.getWorldQuaternion(new THREE.Quaternion()),
    sAt: sb.getWorldPosition(new THREE.Vector3()),
    dAt: db.getWorldPosition(new THREE.Vector3()),
    dLocal: db.quaternion.clone(),
    dPos: db.position.clone(),
  };
});
const legOf = (g: GLTF, hips: string, foot: string) =>
  g.scene.getObjectByName(hips)!.getWorldPosition(new THREE.Vector3()).y - g.scene.getObjectByName(foot)!.getWorldPosition(new THREE.Vector3()).y;
// The Business Man is shorter in the leg; what moves, moves by that much less.
const legScale = legOf(dst, 'Hips', 'LowerLegL') / legOf(src, 'DEF-hips', 'DEF-shinL');

const mixer = new THREE.AnimationMixer(src.scene);
const out: object[] = [];
const q = new THREE.Quaternion(), pq = new THREE.Quaternion(), p = new THREE.Vector3();

for (const [from, to] of Object.entries(CLIPS)) {
  const clip = src.animations.find((a) => a.name === from);
  if (!clip) throw new Error(`no clip ${from}`);
  mixer.stopAllAction();
  const action = mixer.clipAction(clip);
  action.play();
  const frames = Math.max(2, Math.round(clip.duration * FPS) + 1);
  const times: number[] = [];
  const quats = pairs.map(() => [] as number[]);
  const places = pairs.map(() => [] as number[]);
  for (let f = 0; f < frames; f++) {
    const t = Math.min(clip.duration, f / FPS);
    times.push(t);
    mixer.setTime(t);
    src.scene.updateMatrixWorld(true);
    pairs.forEach((pr, i) => {
      // This bone's turn from its rest, in the world, laid onto the other's rest.
      pr.s.getWorldQuaternion(q).multiply(pq.copy(pr.sRest).invert()).multiply(pr.dRest);
      pr.d.parent!.getWorldQuaternion(pq).invert();
      pr.d.quaternion.copy(pq.multiply(q));
      if (pr.moves) {
        // Its place: the other's move from rest, scaled to his legs, from his rest.
        pr.s.getWorldPosition(p).sub(pr.sAt).multiplyScalar(legScale).add(pr.dAt);
        pr.d.parent!.updateWorldMatrix(true, false);
        pr.d.position.copy(pr.d.parent!.worldToLocal(p));
        places[i].push(pr.d.position.x, pr.d.position.y, pr.d.position.z);
      }
      pr.d.updateMatrixWorld(true);
      quats[i].push(...pr.d.quaternion.toArray());
    });
  }
  // Put the target back at rest for the next clip.
  for (const pr of pairs) { pr.d.quaternion.copy(pr.dLocal); pr.d.position.copy(pr.dPos); }
  dst.scene.updateMatrixWorld(true);
  const tracks: THREE.KeyframeTrack[] = pairs.map((pr, i) => new THREE.QuaternionKeyframeTrack(`${pr.d.name}.quaternion`, times, quats[i]));
  pairs.forEach((pr, i) => { if (pr.moves) tracks.push(new THREE.VectorKeyframeTrack(`${pr.d.name}.position`, times, places[i])); });
  out.push(THREE.AnimationClip.toJSON(new THREE.AnimationClip(to, clip.duration, tracks)));
  console.log(`${from} → ${to}: ${frames} frames`);
}
// Four decimals is a tenth of a millimetre and a few hundredths of a degree.
const round = (_k: string, v: unknown) => (typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v);
writeFileSync(OUT, JSON.stringify({ source: 'Quaternius Universal Animation Library (Standard), CC0', clips: out }, round));
console.log(`wrote ${OUT}`);
