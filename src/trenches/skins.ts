/**
 * Trenches skins — five characters built from primitives.
 *
 * They are our own, drawn after meme archetypes — a frog in a blue tee, a
 * shiba, a dog in a pink knit hat, a cat with its mouth open, and our own fly —
 * rather than copies of anybody's picture: the famous versions of these
 * characters are somebody's artwork, and some of their owners have sued.
 *
 * Every model faces +z, stands on y = 0 and is about 1.7 units tall, with the
 * gun at hip height on its right (which is -x when facing +z).
 */
import * as THREE from 'three';
import type { SkinId } from './sim.ts';

const mat = (color: string, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.05, flatShading: true, ...opts });

function mesh(geo: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const o = new THREE.Mesh(geo, m);
  o.position.set(x, y, z);
  o.castShadow = true;
  return o;
}

const sphere = (r: number) => new THREE.SphereGeometry(r, 16, 12);

/** Body, feet, arm and gun: the same frame under every head. */
function frame(body: string, g: THREE.Group) {
  g.add(mesh(new THREE.CapsuleGeometry(0.42, 0.55, 4, 12), mat(body), 0, 0.78, 0));
  const shoe = mat('#2a1c1a');
  g.add(mesh(new THREE.BoxGeometry(0.22, 0.14, 0.34), shoe, 0.18, 0.07, 0.04));
  g.add(mesh(new THREE.BoxGeometry(0.22, 0.14, 0.34), shoe, -0.18, 0.07, 0.04));
  const gun = mat('#26232b', { metalness: 0.4, roughness: 0.4 });
  g.add(mesh(new THREE.BoxGeometry(0.13, 0.15, 0.78), gun, -0.36, 0.86, 0.38));
  g.add(mesh(new THREE.BoxGeometry(0.1, 0.22, 0.12), gun, -0.36, 0.72, 0.18));
  g.add(mesh(sphere(0.11), mat(body), -0.36, 0.86, 0.06));
}

function eyes(g: THREE.Group, y: number, z: number, spread: number, r: number, white = true) {
  for (const s of [-1, 1]) {
    if (white) g.add(mesh(sphere(r), mat('#f4f1ea'), s * spread, y, z));
    g.add(mesh(sphere(r * 0.5), mat('#111'), s * spread, y, z + r * (white ? 0.7 : 0)));
  }
}

function frog(g: THREE.Group) {
  frame('#3b6fb3', g);
  const skin = mat('#5aa83c');
  const head = mesh(sphere(0.42), skin, 0, 1.48, 0.02);
  head.scale.set(1.25, 0.82, 1.05);
  g.add(head);
  for (const s of [-1, 1]) g.add(mesh(sphere(0.17), skin, s * 0.2, 1.74, 0.16));
  eyes(g, 1.76, 0.27, 0.2, 0.13);
  g.add(mesh(new THREE.BoxGeometry(0.5, 0.06, 0.06), mat('#b8463d'), 0, 1.36, 0.44));
}

function dogHead(g: THREE.Group, fur: string, muzzle: string, ears: 'up' | 'down') {
  const furM = mat(fur), muzM = mat(muzzle);
  g.add(mesh(sphere(0.4), furM, 0, 1.5, 0));
  const snout = mesh(sphere(0.2), muzM, 0, 1.42, 0.33);
  snout.scale.set(1.2, 0.85, 1.1);
  g.add(snout);
  g.add(mesh(sphere(0.06), mat('#111'), 0, 1.48, 0.53));
  for (const s of [-1, 1]) g.add(mesh(sphere(0.13), muzM, s * 0.22, 1.4, 0.24));
  eyes(g, 1.6, 0.33, 0.15, 0.06, false);
  for (const s of [-1, 1]) {
    if (ears === 'up') {
      const ear = mesh(new THREE.ConeGeometry(0.13, 0.3, 4), furM, s * 0.24, 1.88, -0.02);
      ear.rotation.z = -s * 0.25;
      g.add(ear);
    } else {
      const ear = mesh(new THREE.BoxGeometry(0.12, 0.3, 0.18), mat('#7a5233'), s * 0.4, 1.46, -0.02);
      ear.rotation.z = s * 0.2;
      g.add(ear);
    }
  }
}

function shiba(g: THREE.Group) {
  frame('#d77f2e', g);
  dogHead(g, '#e0953c', '#f3e2c4', 'up');
}

function hatdog(g: THREE.Group) {
  frame('#8fb6d9', g);
  dogHead(g, '#d9b38c', '#f2e6d3', 'down');
  const knit = mat('#e98aa8');
  const cap = mesh(new THREE.SphereGeometry(0.43, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), knit, 0, 1.6, -0.02);
  cap.scale.set(1, 0.85, 1);
  g.add(cap);
  const brim = mesh(new THREE.TorusGeometry(0.41, 0.07, 8, 20), mat('#d76c8f'), 0, 1.61, -0.02);
  brim.rotation.x = Math.PI / 2;
  g.add(brim);
}

function popcat(g: THREE.Group) {
  frame('#8c8c99', g);
  const fur = mat('#b4b4bf');
  g.add(mesh(sphere(0.4), fur, 0, 1.5, 0));
  for (const s of [-1, 1]) {
    const ear = mesh(new THREE.ConeGeometry(0.14, 0.3, 4), fur, s * 0.24, 1.86, 0);
    ear.rotation.z = -s * 0.2;
    g.add(ear);
    const inner = mesh(new THREE.ConeGeometry(0.07, 0.16, 4), mat('#e9a3b5'), s * 0.24, 1.84, 0.06);
    inner.rotation.z = -s * 0.2;
    g.add(inner);
  }
  eyes(g, 1.62, 0.34, 0.15, 0.06, false);
  const mouth = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.05, 20), mat('#2a0d10'), 0, 1.38, 0.37);
  mouth.rotation.x = Math.PI / 2;
  mouth.scale.set(1, 1, 1.25);
  g.add(mouth);
}

function fly(g: THREE.Group) {
  frame('#2b2a33', g);
  const shell = mat('#33323d', { metalness: 0.3, roughness: 0.35 });
  g.add(mesh(sphere(0.36), shell, 0, 1.5, 0));
  for (const s of [-1, 1]) {
    const eye = mesh(sphere(0.21), mat('#c4202a', { emissive: '#5a0a10', roughness: 0.3 }), s * 0.25, 1.56, 0.12);
    eye.scale.set(0.9, 1.1, 1);
    g.add(eye);
    const wing = mesh(new THREE.PlaneGeometry(0.42, 0.75), new THREE.MeshStandardMaterial({
      color: '#dfe8ff', transparent: true, opacity: 0.35, side: THREE.DoubleSide,
    }), s * 0.32, 1.05, -0.42);
    wing.rotation.set(0.35, s * 0.45, s * 0.25);
    g.add(wing);
    const antenna = mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.35), shell, s * 0.08, 1.92, 0.08);
    antenna.rotation.z = -s * 0.35;
    g.add(antenna);
  }
}

const BUILD: Record<SkinId, (g: THREE.Group) => void> = { frog, shiba, hatdog, popcat, fly };

/** A fresh model of the skin, facing +z. */
export function buildSkin(id: SkinId): THREE.Group {
  const g = new THREE.Group();
  BUILD[id](g);
  return g;
}

/** The colour the skin's pieces fly apart in when it is liquidated. */
export const SKIN_COLOUR: Record<SkinId, string> = {
  frog: '#5aa83c', shiba: '#e0953c', hatdog: '#e98aa8', popcat: '#b4b4bf', fly: '#c4202a',
};
