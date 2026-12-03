/**
 * Trenches' nine characters, built head by head after a reference picture the
 * owner sent (25 Oct 2026): nine figures in black suits — an orb with one eye,
 * a man in a red cap with a cigarette, rainbow shades, a pink bob with
 * headphones, a pixel head, a veil, a grumpy green ball, a plush with a scarf,
 * and a painted face. Everything is drawn here, from primitives and canvas
 * textures: no picture is loaded.
 *
 * A head is centred on the origin, faces +z, and is about a real head's size;
 * its neck reaches down into the collar. The human ones share one sculpted
 * skull (`skull`) and a face painted on a decal that sits on its front.
 */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TEAM_COLOUR, type MemeId } from './data.ts';
import { mergeByMaterial } from './merge.ts';

export type Head = { head: THREE.Group; mats: THREE.MeshStandardMaterial[] };

// ---- The skull ---------------------------------------------------------------

type Shape = { w: number; h: number; d: number; jaw: number; nose: number; chin: number };
const MALE: Shape = { w: 0.079, h: 0.116, d: 0.098, jaw: 0.42, nose: 0.024, chin: 0.012 };
const FEMALE: Shape = { w: 0.074, h: 0.11, d: 0.094, jaw: 0.5, nose: 0.015, chin: 0.006 };

const gauss = (dx: number, dy: number, sx: number, sy: number) => Math.exp(-(dx * dx) / (sx * sx) - (dy * dy) / (sy * sy));

/** A point on the unit sphere to a point on the head: an egg with a jaw, a nose, a brow and a chin. */
function sculpt(x: number, y: number, z: number, k: Shape, out = new THREE.Vector3()) {
  const below = Math.max(0, -y);
  const taper = 1 - k.jaw * below * below;
  let px = x * k.w * taper;
  const py = y * k.h;
  let pz = z * k.d * (z > 0 ? 1 - 0.18 * below * below : 1 + 0.1 * Math.max(0, y));
  if (z > 0) {
    const f = Math.min(1, z * 1.4);
    pz += k.nose * gauss(x, y + 0.14, 0.09, 0.2) * f; // the bridge
    pz += k.nose * 0.55 * gauss(x, y + 0.32, 0.15, 0.08) * f; // the tip
    pz += 0.01 * gauss(x, y - 0.17, 0.5, 0.07) * f; // the brow
    pz -= 0.011 * (gauss(x - 0.33, y - 0.03, 0.14, 0.09) + gauss(x + 0.33, y - 0.03, 0.14, 0.09)) * f; // the sockets
    pz += k.chin * gauss(x, y + 0.86, 0.25, 0.14) * f;
    pz += 0.005 * gauss(x, y + 0.55, 0.14, 0.06) * f; // the lips
    px += 0.006 * Math.sign(x) * gauss(Math.abs(x) - 0.62, y + 0.12, 0.2, 0.2) * f; // the cheekbones
  }
  return out.set(px, py, pz - 0.006);
}

/**
 * A sphere bent into the head and pushed out by `lift`, keeping only the
 * triangles `keep` accepts (looked at on the unit sphere). Hair, hoods and
 * veils are the same skull, a little bigger, with holes cut in it.
 */
function shell(k: Shape, lift: number, keep?: (n: THREE.Vector3) => boolean, segs = 56, flare?: (n: THREE.Vector3) => number,
  /** Judge a triangle by its centre, or keep it when any or every one of its corners is kept. */
  by: 'centre' | 'any' | 'every' = 'centre') {
  const src = new THREE.SphereGeometry(1, segs, Math.round(segs * 0.75)).toNonIndexed();
  const p = src.attributes.position;
  const n = new THREE.Vector3(), c = new THREE.Vector3(), o = new THREE.Vector3();
  const pos: number[] = [];
  for (let i = 0; i < p.count; i += 3) {
    if (keep && by === 'centre') {
      c.set(0, 0, 0);
      for (let j = 0; j < 3; j++) c.add(n.fromBufferAttribute(p, i + j));
      if (!keep(c.normalize())) continue;
    } else if (keep) {
      let kept = 0;
      for (let j = 0; j < 3; j++) if (keep(n.fromBufferAttribute(p, i + j))) kept++;
      if (by === 'any' ? kept === 0 : kept < 3) continue;
    }
    for (let j = 0; j < 3; j++) {
      n.fromBufferAttribute(p, i + j);
      sculpt(n.x, n.y, n.z, k, o);
      const l = lift + (flare ? flare(n) : 0);
      o.addScaledVector(n, l);
      pos.push(o.x, o.y, o.z);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Array((pos.length / 3) * 2).fill(0.5), 2));
  // Welded, so the normals are smooth across the triangles rather than faceted.
  const welded = mergeVertices(g, 1e-6);
  welded.computeVertexNormals();
  return welded;
}

/** The face: half extents of the painted area, in metres. */
const FW = 0.085, FH = 0.12;
const PX = 512;
/** Metres on the face to pixels on its canvas. */
const fx = (m: number) => (0.5 + m / (2 * FW)) * PX;
const fy = (m: number) => (0.5 - m / (2 * FH)) * PX;
const fs = (m: number) => (m / (2 * FW)) * PX;

/** The front of the skull, a hair above it, with the canvas projected straight on. */
function faceDecal(k: Shape, lift = 0.0008) {
  const span = 2.2;
  const g = new THREE.SphereGeometry(1, 48, 48, Math.PI / 2 - span / 2, span, Math.PI / 2 - span / 2, span);
  const p = g.attributes.position, uv = g.attributes.uv;
  const n = new THREE.Vector3(), o = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    n.fromBufferAttribute(p, i);
    sculpt(n.x, n.y, n.z, k, o).addScaledVector(n, lift);
    p.setXYZ(i, o.x, o.y, o.z);
    uv.setXY(i, 0.5 + o.x / (2 * FW), 0.5 + o.y / (2 * FH));
  }
  g.computeVertexNormals();
  return g;
}

/** The point on the face in front of (x, y), in metres. */
function onFace(k: Shape, x: number, y: number) {
  const ny = y / k.h;
  const below = Math.max(0, -ny);
  const nx = x / (k.w * (1 - k.jaw * below * below));
  const nz = Math.sqrt(Math.max(0.02, 1 - nx * nx - ny * ny));
  return sculpt(nx, ny, nz, k);
}

// ---- Painting ----------------------------------------------------------------

const textures = new Map<string, THREE.Texture>();
function canvasTex(key: string, size: number, draw: (g: CanvasRenderingContext2D, s: number) => void, repeat = false) {
  let t = textures.get(key);
  if (t) return t;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  draw(g, size);
  t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  textures.set(key, t);
  return t;
}

/** A seeded generator, so every head of one kind is the same head. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type EyeOpts = { iris: string; size?: number; lid?: number; lash?: boolean; y?: number; x?: number; look?: number };
function eye(g: CanvasRenderingContext2D, side: number, o: EyeOpts) {
  const cx = fx(side * (o.x ?? 0.0275)), cy = fy(o.y ?? 0.004);
  const w = fs(0.0125 * (o.size ?? 1)), h = fs(0.0062 * (o.size ?? 1));
  g.save();
  // The eye's shape: an almond.
  g.beginPath();
  g.moveTo(cx - w, cy);
  g.quadraticCurveTo(cx - w * 0.2, cy - h * 1.55, cx + w, cy - h * 0.1);
  g.quadraticCurveTo(cx + w * 0.1, cy + h * 1.2, cx - w, cy);
  g.closePath();
  g.fillStyle = '#efe9e4';
  g.fill();
  g.clip();
  const ix = cx + w * 0.06 * (o.look ?? 0) * side;
  g.fillStyle = o.iris;
  g.beginPath(); g.arc(ix, cy - h * 0.05, h * 1.05, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(0,0,0,0.35)';
  g.beginPath(); g.arc(ix, cy - h * 0.05, h * 1.05, 0, Math.PI * 2); g.lineWidth = h * 0.25; g.strokeStyle = 'rgba(0,0,0,0.4)'; g.stroke();
  g.fillStyle = '#0b0b0d';
  g.beginPath(); g.arc(ix, cy - h * 0.05, h * 0.45, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.9)';
  g.beginPath(); g.arc(ix + h * 0.35, cy - h * 0.45, h * 0.22, 0, Math.PI * 2); g.fill();
  // The upper lid's shadow, and how far it is closed.
  g.fillStyle = 'rgba(60,30,20,0.35)';
  g.fillRect(cx - w, cy - h * 2, w * 2, h * (1.2 + (o.lid ?? 0) * 1.6));
  g.restore();
  g.strokeStyle = o.lash ? '#140c0a' : 'rgba(40,20,15,0.85)';
  g.lineWidth = o.lash ? h * 0.5 : h * 0.3;
  g.lineCap = 'round';
  g.beginPath();
  g.moveTo(cx - w, cy);
  g.quadraticCurveTo(cx - w * 0.2, cy - h * 1.55, cx + w, cy - h * 0.1);
  g.stroke();
  if (o.lash) {
    g.beginPath();
    g.moveTo(cx + w * 0.95 * side, cy - h * 0.1);
    g.lineTo(cx + w * 1.25 * side, cy - h * 0.6);
    g.stroke();
  }
}

function brow(g: CanvasRenderingContext2D, side: number, colour: string, thick: number, angry = 0, y = 0.021) {
  g.strokeStyle = colour;
  g.lineCap = 'round';
  g.lineWidth = fs(thick);
  g.beginPath();
  g.moveTo(fx(side * 0.012), fy(y - 0.001 - angry * 0.006));
  g.quadraticCurveTo(fx(side * 0.026), fy(y + 0.004), fx(side * 0.042), fy(y - 0.002 + angry * 0.003));
  g.stroke();
}

function mouth(g: CanvasRenderingContext2D, colour: string, w = 0.02, curve = 0, full = 0.004, y = -0.064) {
  g.fillStyle = colour;
  g.beginPath();
  g.moveTo(fx(-w), fy(y + curve));
  g.quadraticCurveTo(fx(0), fy(y + full * 1.1), fx(w), fy(y + curve));
  g.quadraticCurveTo(fx(0), fy(y - full * 1.4), fx(-w), fy(y + curve));
  g.fill();
  g.strokeStyle = 'rgba(40,10,10,0.6)';
  g.lineWidth = fs(0.0012);
  g.beginPath();
  g.moveTo(fx(-w), fy(y + curve));
  g.quadraticCurveTo(fx(0), fy(y - 0.0005), fx(w), fy(y + curve));
  g.stroke();
}

/** Soft modelling on a face: shadow under the brow and beside the nose, colour in the cheeks. */
function shade(g: CanvasRenderingContext2D, cheek = 'rgba(200,90,80,0.12)') {
  const blot = (x: number, y: number, r: number, c: string) => {
    const gr = g.createRadialGradient(fx(x), fy(y), 0, fx(x), fy(y), fs(r));
    gr.addColorStop(0, c); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(fx(x), fy(y), fs(r), 0, Math.PI * 2); g.fill();
  };
  for (const s of [-1, 1]) {
    blot(s * 0.03, 0.006, 0.018, 'rgba(70,30,20,0.18)');
    blot(s * 0.042, -0.036, 0.022, cheek);
    blot(s * 0.008, -0.032, 0.008, 'rgba(70,30,20,0.16)');
  }
  blot(0, -0.08, 0.02, 'rgba(70,30,20,0.12)');
}

function stubble(g: CanvasRenderingContext2D, seed: number, dense: number) {
  const r = rng(seed);
  for (let i = 0; i < 9000 * dense; i++) {
    const x = (r() * 2 - 1) * 0.07, y = -0.03 - r() * 0.085;
    // The beard's line: jaw and chin and over the lip, not the cheeks.
    const jaw = y < -0.045 + Math.abs(x) * 0.45;
    const lip = y > -0.064 && y < -0.052 && Math.abs(x) < 0.022;
    if (!jaw && !lip) continue;
    if (y > -0.066 && y < -0.059 && Math.abs(x) < 0.02) continue;
    g.fillStyle = `rgba(30,18,12,${0.25 + r() * 0.35})`;
    g.fillRect(fx(x), fy(y), 1.6, 1.6);
  }
}

// ---- Parts -------------------------------------------------------------------

const std = (color: string, o: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });

function neck(g: THREE.Group, mat: THREE.Material, r = 0.045, from = -0.07, len = 0.13) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 1.12, len, 16), mat);
  m.position.set(0, from - len / 2, -0.012);
  g.add(m);
}

function ears(g: THREE.Group, k: Shape, mat: THREE.Material) {
  for (const s of [-1, 1]) {
    const e = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), mat);
    e.scale.set(0.009, 0.026, 0.017);
    e.position.set(s * k.w * 0.98, -0.006, -0.012);
    e.rotation.y = s * 0.3;
    g.add(e);
  }
}

/** Spikes of hair over the skull, pointing out and swept by `sweep`. */
function spikes(k: Shape, count: number, seed: number, o: {
  len: [number, number]; r: [number, number]; sweep: THREE.Vector3; where: (n: THREE.Vector3) => boolean; colour: (i: number, n: THREE.Vector3) => number;
}, colours: number) {
  const r = rng(seed);
  const parts: THREE.BufferGeometry[][] = Array.from({ length: colours }, () => []);
  const n = new THREE.Vector3(), p = new THREE.Vector3(), d = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  let made = 0;
  for (let tries = 0; tries < count * 20 && made < count; tries++) {
    n.set(r() * 2 - 1, r() * 2 - 1, r() * 2 - 1);
    if (n.lengthSq() > 1 || n.lengthSq() < 0.01) continue;
    n.normalize();
    if (!o.where(n)) continue;
    sculpt(n.x, n.y, n.z, k, p);
    const len = o.len[0] + r() * (o.len[1] - o.len[0]);
    const rad = o.r[0] + r() * (o.r[1] - o.r[0]);
    const c = new THREE.ConeGeometry(rad, len, 6);
    c.translate(0, len / 2, 0);
    d.copy(n).add(o.sweep).normalize();
    d.x += (r() - 0.5) * 0.4; d.z += (r() - 0.5) * 0.4; d.normalize();
    c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, d));
    c.translate(p.x - n.x * rad * 0.6, p.y - n.y * rad * 0.6, p.z - n.z * rad * 0.6);
    parts[o.colour(made, n)].push(c);
    made++;
  }
  return parts.map((ps) => (ps.length ? mergeGeometries(ps, false) : null));
}

/** A face on the front of a ball, for the heads that are not people. */
function ballDecal(r: number, span: number, sy = 1, lift = 1.004) {
  const g = new THREE.SphereGeometry(r * lift, 48, 40, Math.PI / 2 - span / 2, span, Math.PI / 2 - span / 2, span);
  const pos = g.attributes.position, uv = g.attributes.uv;
  const half = r * Math.sin(span / 2);
  for (let i = 0; i < pos.count; i++) uv.setXY(i, 0.5 + pos.getX(i) / (2 * half), 0.5 + pos.getY(i) / (2 * half));
  g.scale(1, sy, 1);
  return g;
}

const decalMat = (map: THREE.Texture, o: THREE.MeshStandardMaterialParameters = {}) =>
  std('#ffffff', { map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4, roughness: 0.55, ...o });

/** A human head: skull, ears, neck and a painted face. */
function person(g: THREE.Group, k: Shape, skin: string, paint: (c: CanvasRenderingContext2D, s: number) => void, key: string) {
  const skinM = std(skin, { roughness: 0.62 });
  g.add(new THREE.Mesh(shell(k, 0), skinM));
  ears(g, k, skinM);
  neck(g, skinM);
  const tex = canvasTex(`face:${key}`, PX, paint);
  g.add(new THREE.Mesh(faceDecal(k), decalMat(tex)));
  return skinM;
}

// ---- The nine -----------------------------------------------------------------

function orb(g: THREE.Group) {
  const R = 0.135;
  const shellM = new THREE.MeshPhysicalMaterial({ color: '#0a1416', roughness: 0.28, metalness: 0.35, clearcoat: 1, clearcoatRoughness: 0.15 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(R, 48, 36), shellM);
  ball.scale.set(1, 1.08, 1);
  g.add(ball);
  const tex = canvasTex('orb', 512, (c, s) => {
    const m = s / 2;
    for (let i = 1; i <= 7; i++) {
      c.strokeStyle = `rgba(80,170,175,${0.42 - i * 0.04})`;
      c.lineWidth = i === 3 ? 3 : 1.5;
      c.beginPath(); c.arc(m, m, (i / 7) * m * 0.98, 0, Math.PI * 2); c.stroke();
    }
    c.strokeStyle = 'rgba(80,170,175,0.18)';
    c.lineWidth = 1.2;
    for (let a = 0; a < 12; a++) {
      c.beginPath();
      c.moveTo(m + Math.cos(a * Math.PI / 6) * m * 0.16, m + Math.sin(a * Math.PI / 6) * m * 0.16);
      c.lineTo(m + Math.cos(a * Math.PI / 6) * m * 0.98, m + Math.sin(a * Math.PI / 6) * m * 0.98);
      c.stroke();
    }
    const r = rng(7);
    for (let i = 0; i < 70; i++) {
      c.fillStyle = `rgba(230,250,255,${0.3 + r() * 0.6})`;
      const a = r() * Math.PI * 2, d = (0.2 + r() * 0.78) * m;
      c.beginPath(); c.arc(m + Math.cos(a) * d, m + Math.sin(a) * d, 0.8 + r() * 1.6, 0, Math.PI * 2); c.fill();
    }
  });
  const deco = new THREE.Mesh(ballDecal(R, 2.6, 1.08), decalMat(tex, { roughness: 0.3, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.35 }));
  g.add(deco);
  // The eye: a lens in a dark ring, lit from inside.
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.03, 0.006, 10, 32), std('#05090a', { metalness: 0.8, roughness: 0.2 }));
  ring.position.z = R * 0.985;
  g.add(ring);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(0.021, 0.0025, 8, 32), std('#0c2a2c', { emissive: '#5fd0d4', emissiveIntensity: 1.2 }));
  halo.position.z = R * 0.995;
  g.add(halo);
  const lens = new THREE.Mesh(new THREE.SphereGeometry(0.014, 20, 16), std('#ffe2b0', { emissive: '#ffd08a', emissiveIntensity: 3.2 }));
  lens.position.z = R * 0.97;
  lens.scale.z = 0.6;
  g.add(lens);
  neck(g, std('#0b0c0f'), 0.05, -0.1, 0.11);
}

function rebel(g: THREE.Group) {
  const k = MALE;
  person(g, k, '#c08a64', (c) => {
    shade(c, 'rgba(180,80,60,0.1)');
    stubble(c, 3, 1.2);
    eye(c, -1, { iris: '#4a3020' }); eye(c, 1, { iris: '#4a3020' });
    brow(c, -1, '#2a1a12', 0.0045); brow(c, 1, '#2a1a12', 0.0045);
    mouth(c, '#9a5a4a', 0.017, 0.0025, 0.0035);
  }, 'rebel');
  // Short dark hair, under the cap at the sides and back.
  const hairM = std('#1d140f', { roughness: 0.9 });
  g.add(new THREE.Mesh(shell(k, 0.004, (n) => n.y > -0.05 && !(n.z > 0.5 && n.y < 0.5) && !(Math.abs(n.x) > 0.75 && n.y < 0.15 && n.z > -0.2)), hairM));
  // The cap: a crown, a front panel with the words, a peak and a button.
  const capM = std('#a3212b', { roughness: 0.85 });
  const crown = new THREE.Mesh(shell(k, 0.014, (n) => n.y > 0.2 - Math.max(0, -n.z) * 0.15, 48), capM);
  g.add(crown);
  const words = canvasTex('rebel-cap', 512, (c, s) => {
    c.fillStyle = '#f2ece4';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.font = `700 ${s * 0.06}px Georgia, 'Times New Roman', serif`;
    c.fillText('REBEL WITH', s / 2, fy(0.078));
    c.fillText('SNACKS', s / 2, fy(0.059));
  });
  const panel = new THREE.Mesh(faceDecal(k, 0.0152), decalMat(words, { roughness: 0.85 }));
  g.add(panel);
  const peakShape = new THREE.Shape();
  peakShape.moveTo(-0.085, 0);
  peakShape.quadraticCurveTo(-0.08, 0.075, 0, 0.085);
  peakShape.quadraticCurveTo(0.08, 0.075, 0.085, 0);
  peakShape.quadraticCurveTo(0, 0.02, -0.085, 0);
  const peak = new THREE.Mesh(new THREE.ExtrudeGeometry(peakShape, { depth: 0.005, bevelEnabled: false }), capM);
  peak.rotation.x = Math.PI / 2 - 0.22;
  peak.position.set(0, 0.03, 0.07);
  g.add(peak);
  const button = new THREE.Mesh(new THREE.SphereGeometry(0.009, 10, 8), capM);
  button.position.set(0, k.h + 0.016, -0.004);
  g.add(button);
  // Dark glasses.
  glasses(g, k, std('#050506', { roughness: 0.08, metalness: 0.6 }), std('#0c0c0e', { roughness: 0.3, metalness: 0.4 }), 0.033, 0.021);
  // The cigarette, at the corner of the mouth, its tip alight.
  const cig = new THREE.Group();
  const at = onFace(k, 0.013, -0.064);
  cig.position.set(at.x, at.y, at.z);
  cig.rotation.set(0.35, 0.45, 0);
  const paper = new THREE.Mesh(new THREE.CylinderGeometry(0.0036, 0.0036, 0.055, 10), std('#f1efe9'));
  paper.rotation.x = Math.PI / 2;
  paper.position.z = 0.033;
  cig.add(paper);
  const filter = new THREE.Mesh(new THREE.CylinderGeometry(0.0038, 0.0038, 0.014, 10), std('#c98b45'));
  filter.rotation.x = Math.PI / 2;
  filter.position.z = 0.004;
  cig.add(filter);
  const ember = new THREE.Mesh(new THREE.CylinderGeometry(0.0037, 0.0037, 0.004, 10), std('#ff6a1c', { emissive: '#ff4a10', emissiveIntensity: 3 }));
  ember.rotation.x = Math.PI / 2;
  ember.position.z = 0.062;
  cig.add(ember);
  g.add(cig);
}

/** Two lenses, a bridge and arms back to the ears. */
function glasses(g: THREE.Group, k: Shape, lensM: THREE.Material, frameM: THREE.Material, w: number, h: number) {
  for (const s of [-1, 1]) {
    const at = onFace(k, s * 0.0275, 0.004);
    const shape = new THREE.Shape();
    shape.moveTo(-w / 2, h / 2);
    shape.lineTo(w / 2, h / 2);
    shape.quadraticCurveTo(w / 2, -h / 2, 0, -h / 2);
    shape.quadraticCurveTo(-w / 2, -h / 2, -w / 2, h / 2);
    const lens = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.003, bevelEnabled: true, bevelSize: 0.0015, bevelThickness: 0.001, bevelSegments: 2 }), lensM);
    lens.position.set(at.x, at.y, at.z + 0.008);
    lens.rotation.y = s * 0.12;
    g.add(lens);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.004, 0.085), frameM);
    arm.position.set(s * (k.w + 0.003), at.y + 0.006, at.z - 0.045);
    arm.rotation.y = s * -0.08;
    g.add(arm);
  }
  const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.003, 0.003), frameM);
  const b = onFace(k, 0, 0.012);
  bridge.position.set(0, b.y, b.z + 0.01);
  g.add(bridge);
}

function shades(g: THREE.Group) {
  const k = MALE;
  person(g, k, '#d8a888', (c) => {
    shade(c);
    eye(c, -1, { iris: '#3a2a1e' }); eye(c, 1, { iris: '#3a2a1e' });
    brow(c, -1, '#141010', 0.004); brow(c, 1, '#141010', 0.004);
    mouth(c, '#a8665a', 0.019, 0.004, 0.0035);
  }, 'shades');
  // Spiky black hair with a white streak.
  const black = std('#0d0c0e', { roughness: 0.75 }), white = std('#e9e7e2', { roughness: 0.7 });
  g.add(new THREE.Mesh(shell(k, 0.006, (n) => n.y > 0.1 - Math.max(0, -n.z) * 0.5 && !(n.z > 0.55 && n.y < 0.62)), black));
  const [b, w] = spikes(k, 170, 11, {
    len: [0.03, 0.065], r: [0.012, 0.019], sweep: new THREE.Vector3(0, 0.6, -0.3),
    where: (n) => n.y > 0.2 - Math.max(0, -n.z) * 0.5,
    colour: (i, n) => (n.x > 0.1 && n.x < 0.55 && n.z > 0.0 && n.y > 0.45 && i % 4 !== 0 ? 1 : 0),
  }, 2);
  if (b) g.add(new THREE.Mesh(b, black));
  if (w) g.add(new THREE.Mesh(w, white));
  // Wraparound sport glasses with a rainbow mirror.
  const rainbow = canvasTex('rainbow', 256, (c, s) => {
    const gr = c.createLinearGradient(0, 0, s, 0);
    ['#ff3b2f', '#ff9a1f', '#ffe23a', '#3ee07a', '#2ec6ff', '#5a5bff', '#d04bff', '#ff3b2f'].forEach((col, i, a) => gr.addColorStop(i / (a.length - 1), col));
    c.fillStyle = gr;
    c.fillRect(0, 0, s, s);
    const v = c.createLinearGradient(0, 0, 0, s);
    v.addColorStop(0, 'rgba(255,255,255,0.45)'); v.addColorStop(0.5, 'rgba(255,255,255,0)'); v.addColorStop(1, 'rgba(0,0,0,0.35)');
    c.fillStyle = v;
    c.fillRect(0, 0, s, s);
  });
  const visorM = std('#ffffff', { map: rainbow, metalness: 0.75, roughness: 0.12, emissive: '#ffffff', emissiveMap: rainbow, emissiveIntensity: 0.35, side: THREE.DoubleSide });
  const band = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.03, 40, 1, true, -1.15, 2.3), visorM);
  band.scale.set(k.w + 0.012, 1, k.d + 0.014);
  band.position.set(0, 0.004, -0.004);
  g.add(band);
  const frame = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.005, 40, 1, true, -1.25, 2.5), std('#f2f2f2', { roughness: 0.4 }));
  frame.scale.set(k.w + 0.013, 1, k.d + 0.015);
  frame.position.set(0, 0.021, -0.004);
  g.add(frame);
}

function pinky(g: THREE.Group) {
  const k = FEMALE;
  person(g, k, '#f2cdb6', (c) => {
    shade(c, 'rgba(240,110,120,0.18)');
    eye(c, -1, { iris: '#3a2418', size: 1.15, lash: true }); eye(c, 1, { iris: '#3a2418', size: 1.15, lash: true });
    brow(c, -1, '#7a4a52', 0.0025, 0, 0.022); brow(c, 1, '#7a4a52', 0.0025, 0, 0.022);
    mouth(c, '#d4707e', 0.0135, 0.001, 0.0042, -0.058);
  }, 'pinky');
  // A pink bob, with a fringe to the brows.
  const hairM = std('#f08aae', { roughness: 0.7 });
  const bob = shell(k, 0.007, (n) => n.y > -0.62 && !(n.z > 0.32 && n.y < 0.36 && Math.abs(n.x) < 0.7), 64,
    (n) => 0.012 * Math.max(0, 0.3 - n.y) + 0.004 * Math.max(0, -n.z));
  g.add(new THREE.Mesh(bob, hairM));
  const fringe = new THREE.Mesh(shell(k, 0.009, (n) => n.z > 0.3 && n.y > 0.22 && n.y < 0.55 && Math.abs(n.x) < 0.75, 64), hairM);
  g.add(fringe);
  // Headphones: a band over the top, red cups with a blue glow.
  const red = std('#c41f2e', { roughness: 0.3, metalness: 0.2 });
  const band = new THREE.Mesh(new THREE.TorusGeometry(k.w + 0.024, 0.0075, 8, 32, Math.PI), red);
  band.scale.y = (k.h + 0.03) / (k.w + 0.024);
  band.position.set(0, 0.0, -0.012);
  g.add(band);
  for (const s of [-1, 1]) {
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.033, 0.033, 0.026, 24), red);
    cup.rotation.z = Math.PI / 2;
    cup.position.set(s * (k.w + 0.014), -0.008, -0.012);
    g.add(cup);
    const glow = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.0035, 8, 28), std('#123', { emissive: '#3aa8ff', emissiveIntensity: 2.6 }));
    glow.rotation.y = Math.PI / 2;
    glow.position.set(s * (k.w + 0.028), -0.008, -0.012);
    g.add(glow);
    const disc = new THREE.Mesh(new THREE.CircleGeometry(0.014, 20), std('#dfe8f2', { metalness: 0.5, roughness: 0.3 }));
    disc.rotation.y = s * Math.PI / 2;
    disc.position.set(s * (k.w + 0.0275), -0.008, -0.012);
    g.add(disc);
  }
}

function pixel(g: THREE.Group) {
  const k: Shape = { ...MALE, nose: 0.018 };
  const skinM = std('#dc9a2e', { roughness: 0.45, metalness: 0.1 });
  g.add(new THREE.Mesh(shell(k, 0), skinM));
  ears(g, k, skinM);
  neck(g, skinM);
  const tex = canvasTex('face:pixel', PX, (c) => {
    shade(c, 'rgba(200,80,20,0.18)');
    c.fillStyle = 'rgba(120,50,10,0.5)';
    c.fillRect(fx(-0.014), fy(-0.063), fs(0.028), 2);
  });
  g.add(new THREE.Mesh(faceDecal(k), decalMat(tex)));
  // Eyes that glow green.
  for (const s of [-1, 1]) {
    const at = onFace(k, s * 0.0275, 0.004);
    const e = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 12), std('#c8ffb8', { emissive: '#4dff3a', emissiveIntensity: 3 }));
    e.scale.set(0.0085, 0.0045, 0.004);
    e.position.set(at.x, at.y, at.z - 0.001);
    g.add(e);
  }
  // Hair as voxels, some of it coming apart into the air.
  const r = rng(23);
  const cells: [number, number, number, number][] = [];
  const S = 0.019;
  for (let x = -0.11; x <= 0.11; x += S) {
    for (let y = -0.05; y <= 0.17; y += S) {
      for (let z = -0.13; z <= 0.11; z += S) {
        const q = (x / k.w) ** 2 + (y / k.h) ** 2 + ((z + 0.006) / k.d) ** 2;
        if (q < 1.02 || q > 1.75) continue;
        if (z > 0.035 && y < 0.05) continue; // the face
        if (y < 0.0 && z > -0.03) continue; // above the ears
        if (r() < 0.12) continue;
        cells.push([x, y, z, S]);
      }
    }
  }
  for (let i = 0; i < 26; i++) {
    const s = S * (0.35 + r() * 0.6);
    cells.push([-0.09 - r() * 0.1, 0.02 + r() * 0.16, -0.06 + r() * 0.12, s]);
  }
  const tones = ['#ff7a1e', '#e8481a', '#ffa23a', '#c4300f', '#ffbe55'].map((c) => new THREE.Color(c));
  const cubes = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), std('#ffffff', { roughness: 0.6, emissive: '#ff5a10', emissiveIntensity: 0.25 }), cells.length);
  const m = new THREE.Matrix4();
  cells.forEach(([x, y, z, s], i) => {
    m.makeScale(s * 0.96, s * 0.96, s * 0.96).setPosition(x, y, z);
    cubes.setMatrixAt(i, m);
    cubes.setColorAt(i, tones[Math.floor(r() * tones.length)]);
  });
  g.add(cubes);
}

function veil(g: THREE.Group) {
  const k = FEMALE;
  person(g, k, '#e6bea2', (c) => {
    shade(c);
    eye(c, -1, { iris: '#4f86d8', size: 1.1, lash: true, look: 0 }); eye(c, 1, { iris: '#4f86d8', size: 1.1, lash: true });
    brow(c, -1, '#6a4a36', 0.0028, 0, 0.022); brow(c, 1, '#6a4a36', 0.0028, 0, 0.022);
    c.fillStyle = '#5a1418';
    c.beginPath(); c.arc(fx(0), fy(0.032), fs(0.0028), 0, Math.PI * 2); c.fill();
  }, 'veil');
  const cloth = canvasTex('cloth', 256, (c, s) => {
    c.fillStyle = '#ebebee';
    c.fillRect(0, 0, s, s);
    const r = rng(5);
    for (let i = 0; i < 60; i++) {
      c.strokeStyle = `rgba(150,150,165,${0.05 + r() * 0.12})`;
      c.lineWidth = 2 + r() * 5;
      const x = r() * s;
      c.beginPath(); c.moveTo(x, 0); c.bezierCurveTo(x + 20, s * 0.3, x - 20, s * 0.7, x + (r() - 0.5) * 40, s); c.stroke();
    }
  }, true);
  const clothM = std('#ffffff', { map: cloth, roughness: 0.95, side: THREE.DoubleSide });
  // The hood: everything but the face, from the brow to the chin.
  const hood = shell(k, 0.012, (n) => !(n.z > 0.28 && n.y < 0.42 && n.y > -0.82 && Math.abs(n.x) < 0.66), 64,
    (n) => 0.01 * Math.max(0, -n.y) + 0.006 * Math.max(0, -n.z));
  g.add(new THREE.Mesh(hood, clothM));
  // It falls over the shoulders.
  const drape = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.19, 0.19, 32, 1, true), clothM);
  drape.scale.z = 0.8;
  drape.position.set(0, -0.155, -0.02);
  g.add(drape);
  // A sheer veil over the nose and mouth.
  const gauze = canvasTex('gauze', 256, (c, s) => {
    c.fillStyle = 'rgba(245,245,248,0.9)';
    c.fillRect(0, 0, s, s);
    c.strokeStyle = 'rgba(200,200,210,0.6)';
    for (let i = 0; i < 18; i++) { c.lineWidth = 1 + (i % 3); c.beginPath(); c.moveTo(i * s / 18, 0); c.lineTo(i * s / 18 + 8, s); c.stroke(); }
  });
  const veilG = shell(k, 0.006, (n) => n.z > 0.15 && n.y < -0.12 && n.y > -0.98, 64, (n) => 0.006 * Math.max(0, -n.y));
  g.add(new THREE.Mesh(veilG, std('#ffffff', { map: gauze, transparent: true, opacity: 0.94, roughness: 0.9, side: THREE.DoubleSide })));
}

function grumpy(g: THREE.Group) {
  const R = 0.13;
  const greenM = std('#7cbc3c', { roughness: 0.55 });
  const ball = new THREE.Mesh(new THREE.SphereGeometry(R, 48, 36), greenM);
  ball.scale.set(1, 1.02, 0.96);
  g.add(ball);
  const tex = canvasTex('grumpy', 512, (c, s) => {
    const m = s / 2;
    const gr = c.createRadialGradient(m * 0.8, m * 0.7, 0, m, m, m);
    gr.addColorStop(0, 'rgba(255,255,220,0.12)'); gr.addColorStop(1, 'rgba(0,40,0,0.18)');
    c.fillStyle = gr; c.fillRect(0, 0, s, s);
    for (const sd of [-1, 1]) {
      const cx = m + sd * s * 0.17, cy = s * 0.43, w = s * 0.13, h = s * 0.075;
      c.save();
      c.beginPath(); c.ellipse(cx, cy, w, h, 0, 0, Math.PI * 2); c.closePath();
      c.fillStyle = '#f4f1e2'; c.fill(); c.clip();
      c.fillStyle = '#1b130e';
      c.beginPath(); c.arc(cx - sd * w * 0.12, cy + h * 0.25, h * 0.55, 0, Math.PI * 2); c.fill();
      // The heavy lid, half shut.
      c.fillStyle = '#6aa832';
      c.fillRect(cx - w * 1.1, cy - h * 1.2, w * 2.2, h * 1.15);
      c.restore();
      c.strokeStyle = '#2f5a14'; c.lineWidth = s * 0.012; c.lineCap = 'round';
      c.beginPath(); c.moveTo(cx - w, cy - h * 0.05); c.lineTo(cx + w, cy - h * 0.05); c.stroke();
      c.lineWidth = s * 0.008;
      c.beginPath(); c.ellipse(cx, cy, w, h, 0, Math.PI * 0.05, Math.PI * 0.95); c.stroke();
      // The crease over it.
      c.strokeStyle = 'rgba(40,80,20,0.55)'; c.lineWidth = s * 0.008;
      c.beginPath(); c.moveTo(cx - w * 0.8, cy - h * 1.55); c.quadraticCurveTo(cx, cy - h * 1.9 - sd * h * 0.2, cx + w * 0.85, cy - h * 1.4); c.stroke();
    }
    c.strokeStyle = '#24400f'; c.lineWidth = s * 0.016; c.lineCap = 'round';
    c.beginPath(); c.moveTo(m - s * 0.07, s * 0.69); c.quadraticCurveTo(m, s * 0.645, m + s * 0.075, s * 0.695); c.stroke();
  });
  g.add(new THREE.Mesh(ballDecal(R, 2.5, 1.02), decalMat(tex)));
  neck(g, greenM, 0.045, -0.095, 0.11);
}

function plush(g: THREE.Group) {
  const W = 0.112, H = 0.11, D = 0.1;
  const feltM = std('#eadcc6', { roughness: 1 });
  const geo = new THREE.SphereGeometry(1, 40, 30);
  // Rounder than a skull and flatter at the front, like a stuffed toy.
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const sq = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 0.8);
    p.setXYZ(i, sq(x) * W, sq(y) * H, sq(z) * D);
  }
  geo.computeVertexNormals();
  g.add(new THREE.Mesh(geo, feltM));
  const tex = canvasTex('plush', 512, (c, s) => {
    const m = s / 2;
    for (const sd of [-1, 1]) {
      const cx = m + sd * s * 0.14, cy = s * 0.5;
      c.fillStyle = '#16100d';
      c.beginPath(); c.ellipse(cx, cy, s * 0.04, s * 0.03, sd * 0.25, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(cx + s * 0.012, cy - s * 0.008, s * 0.008, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#16100d'; c.lineWidth = s * 0.02; c.lineCap = 'round';
      c.beginPath(); c.moveTo(cx - sd * s * 0.06, cy - s * 0.075); c.lineTo(cx + sd * s * 0.045, cy - s * 0.045); c.stroke();
    }
    c.strokeStyle = '#2a1a14'; c.lineWidth = s * 0.012;
    c.beginPath(); c.moveTo(m - s * 0.035, s * 0.64); c.lineTo(m + s * 0.035, s * 0.635); c.stroke();
    // A scar on the cheek, scribbled and stitched.
    c.strokeStyle = '#4a2a1c'; c.lineWidth = s * 0.006;
    c.beginPath(); c.moveTo(m + s * 0.17, s * 0.55); c.lineTo(m + s * 0.25, s * 0.61); c.stroke();
    for (let i = 0; i < 4; i++) {
      const t = i / 3, x = m + s * (0.18 + t * 0.06), y = s * (0.557 + t * 0.045);
      c.beginPath(); c.moveTo(x - s * 0.012, y + s * 0.014); c.lineTo(x + s * 0.012, y - s * 0.014); c.stroke();
    }
    c.lineWidth = s * 0.004;
    c.beginPath(); c.moveTo(m + s * 0.2, s * 0.53); c.lineTo(m + s * 0.23, s * 0.575); c.stroke();
  });
  const decal = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 30, Math.PI / 2 - 1.1, 2.2, Math.PI / 2 - 1.1, 2.2), decalMat(tex, { roughness: 1 }));
  {
    const q = decal.geometry.attributes.position, uv = decal.geometry.attributes.uv;
    const sq = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), 0.8);
    for (let i = 0; i < q.count; i++) {
      const x = sq(q.getX(i)) * W * 1.004, y = sq(q.getY(i)) * H * 1.004, z = sq(q.getZ(i)) * D * 1.004;
      q.setXYZ(i, x, y, z);
      uv.setXY(i, 0.5 + x / (2 * W), 0.5 + y / (2 * H));
    }
    decal.geometry.computeVertexNormals();
  }
  g.add(decal);
  // Chunky black hair, in tufts.
  const hairM = std('#121014', { roughness: 0.95 });
  const k: Shape = { w: W, h: H, d: D, jaw: 0, nose: 0, chin: 0 };
  // The head is a squircle, fuller than the egg `shell` bends, so the hair sits further out.
  g.add(new THREE.Mesh(shell(k, 0.017, (n) => n.y > 0.2 - Math.max(0, -n.z) * 0.6 && !(n.z > 0.6 && n.y < 0.5), 40), hairM));
  const [tufts] = spikes(k, 70, 31, {
    len: [0.04, 0.075], r: [0.022, 0.034], sweep: new THREE.Vector3(0, 0.2, -0.15),
    where: (n) => n.y > 0.42 - Math.max(0, -n.z) * 0.5,
    colour: () => 0,
  }, 1);
  if (tufts) g.add(new THREE.Mesh(tufts, hairM));
  const [fringe] = spikes(k, 9, 37, {
    len: [0.03, 0.045], r: [0.016, 0.022], sweep: new THREE.Vector3(0, -1.6, 0.4),
    where: (n) => n.z > 0.55 && n.y > 0.5 && n.y < 0.75,
    colour: () => 0,
  }, 1);
  if (fringe) g.add(new THREE.Mesh(fringe, hairM));
  // A black scarf round the neck.
  const scarfM = std('#0d0d10', { roughness: 0.95 });
  neck(g, feltM, 0.045, -0.085, 0.09);
  const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.068, 0.03, 12, 28), scarfM);
  scarf.rotation.x = Math.PI / 2;
  scarf.scale.set(1, 0.9, 1.15);
  scarf.position.set(0, -0.125, -0.005);
  g.add(scarf);
  const tail = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.1, 0.018), scarfM);
  tail.position.set(0.035, -0.18, 0.07);
  tail.rotation.set(0.25, 0, 0.12);
  g.add(tail);
}

function joker(g: THREE.Group) {
  const k = MALE;
  person(g, k, '#d9b6a0', (c) => {
    // White paint over the face, then the flag: blue with stars over one eye, red stripes down the other side.
    c.fillStyle = 'rgba(240,238,236,0.92)';
    c.beginPath(); c.ellipse(fx(0), fy(-0.01), fs(0.066), fs(0.09), 0, 0, Math.PI * 2); c.fill();
    c.fillStyle = 'rgba(30,60,170,0.9)';
    c.beginPath();
    c.moveTo(fx(-0.07), fy(0.07)); c.lineTo(fx(0.004), fy(0.06)); c.lineTo(fx(-0.004), fy(-0.025)); c.lineTo(fx(-0.072), fy(-0.03));
    c.closePath(); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.9)';
    const r = rng(9);
    for (let i = 0; i < 9; i++) {
      const x = -0.06 + r() * 0.055, y = -0.015 + r() * 0.07;
      c.beginPath(); c.arc(fx(x), fy(y), fs(0.0022), 0, Math.PI * 2); c.fill();
    }
    c.fillStyle = 'rgba(200,24,36,0.9)';
    for (let i = 0; i < 4; i++) {
      const x = 0.008 + i * 0.016;
      c.beginPath();
      c.moveTo(fx(x), fy(0.07)); c.lineTo(fx(x + 0.008), fy(0.07)); c.lineTo(fx(x + 0.004), fy(-0.1)); c.lineTo(fx(x - 0.006), fy(-0.1));
      c.closePath(); c.fill();
    }
    // Dark round the eyes, under the paint.
    for (const s of [-1, 1]) {
      const gr = c.createRadialGradient(fx(s * 0.0275), fy(0.004), 0, fx(s * 0.0275), fy(0.004), fs(0.02));
      gr.addColorStop(0, 'rgba(10,10,30,0.7)'); gr.addColorStop(1, 'rgba(10,10,30,0)');
      c.fillStyle = gr;
      c.beginPath(); c.arc(fx(s * 0.0275), fy(0.004), fs(0.02), 0, Math.PI * 2); c.fill();
    }
    eye(c, -1, { iris: '#6a7a8a', lid: 0.3 }); eye(c, 1, { iris: '#6a7a8a', lid: 0.3 });
    brow(c, -1, '#141414', 0.004, 0.7); brow(c, 1, '#141414', 0.004, 0.7);
    // A red smear for a mouth.
    c.fillStyle = 'rgba(180,20,30,0.95)';
    c.beginPath();
    c.moveTo(fx(-0.03), fy(-0.056)); c.quadraticCurveTo(fx(0), fy(-0.05), fx(0.032), fy(-0.054));
    c.quadraticCurveTo(fx(0), fy(-0.078), fx(-0.03), fy(-0.056));
    c.fill();
    c.strokeStyle = 'rgba(40,8,10,0.8)'; c.lineWidth = fs(0.0012);
    c.beginPath(); c.moveTo(fx(-0.016), fy(-0.062)); c.lineTo(fx(0.018), fy(-0.062)); c.stroke();
  }, 'joker');
  // Wild hair, black with grey and white running through it.
  const cols = [std('#0e0d10', { roughness: 0.8 }), std('#8a8a90', { roughness: 0.7 }), std('#e6e4e0', { roughness: 0.7 })];
  g.add(new THREE.Mesh(shell(k, 0.012, (n) => n.y > -0.35 && !(n.z > 0.5 && n.y < 0.58) && !(Math.abs(n.x) > 0.8 && n.y < 0.2 && n.z > -0.1), 56,
    (n) => 0.012 * Math.max(0, n.y) + 0.01 * Math.max(0, -n.z)), cols[0]));
  const parts = spikes(k, 230, 47, {
    len: [0.04, 0.08], r: [0.014, 0.024], sweep: new THREE.Vector3(0, -0.6, -1.4),
    where: (n) => n.y > -0.15 && !(n.z > 0.55 && n.y < 0.55),
    colour: (i, n) => (n.x < -0.25 && n.y > 0.35 && i % 3 !== 0 ? 2 : i % 6 === 0 ? 1 : 0),
  }, 3);
  parts.forEach((p, i) => p && g.add(new THREE.Mesh(p, cols[i])));
  const [fall] = spikes(k, 18, 53, {
    len: [0.06, 0.1], r: [0.008, 0.013], sweep: new THREE.Vector3(0, -1.6, 0.3),
    where: (n) => n.z > 0.35 && n.y > 0.45,
    colour: () => 0,
  }, 1);
  if (fall) g.add(new THREE.Mesh(fall, cols[0]));
}

const BUILD: Record<MemeId, (g: THREE.Group) => void> = { orb, rebel, shades, pinky, pixel, veil, grumpy, plush, joker };

// ---- Margin Call's guards ---------------------------------------------------------

/**
 * An egg after Optimus's head: taller than wide, the crown and the back of
 * the skull full and round, tapering below the face into the neck with no
 * chin, the face itself a gentle slope. Half sizes `w`, `h`, `d`.
 */
function egg(w: number, h: number, d: number) {
  const g = new THREE.SphereGeometry(1, 56, 42);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // Narrower toward the jaw, hardly at all toward the crown.
    const k = y < 0 ? 1 - 0.42 * y * y : 1 - 0.05 * y * y;
    // The back of the skull fuller than the face.
    const back = z < 0 ? 1.1 - 0.12 * Math.max(0, -y) : 1;
    // The jaw drawn back under the face, so the face slopes into the neck.
    const jaw = y < 0 && z > 0 ? 1 - 0.18 * -y : 1;
    p.setXYZ(i, x * k * w, y * h, z * k * back * jaw * d);
  }
  g.computeVertexNormals();
  return g;
}

/** The front of `geo`, lifted off it by `lift` and mapped flat (x, y) onto a `w` × `h` texture. */
function frontDecal(geo: THREE.BufferGeometry, w: number, h: number, lift = 1.004) {
  const src = geo.toNonIndexed().attributes.position;
  const pos: number[] = [], uv: number[] = [];
  for (let i = 0; i < src.count; i += 3) {
    let front = true;
    for (let j = 0; j < 3; j++) if (src.getZ(i + j) <= 0.01) front = false;
    if (!front) continue;
    for (let j = 0; j < 3; j++) {
      const x = src.getX(i + j), y = src.getY(i + j), z = src.getZ(i + j);
      pos.push(x * lift, y * lift, z * lift);
      uv.push(0.5 + x / (2 * w), 0.5 + y / (2 * h));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return g;
}

/**
 * A guard's head is our Orb in the side's colour — the glossy dark shell, its
 * rings and scatter of lights — in the shape of Optimus's head: a small egg,
 * taller than wide. Where the Orb has its eye, a triangle filled with the
 * side's light and laid flush on the face, pointing the way the side bets: up
 * for LONGS and down for SHORTS, as the game writes ▲ and ▼.
 */
function guard(g: THREE.Group, colour: string, up: boolean) {
  const W = 0.066, H = 0.104, D = 0.088;
  const c = new THREE.Color(colour);
  const shellM = new THREE.MeshPhysicalMaterial({ color: '#0b0d10', roughness: 0.26, metalness: 0.4, clearcoat: 1, clearcoatRoughness: 0.12 });
  const geo = egg(W, H, D);
  const shellMesh = new THREE.Mesh(geo, shellM);
  g.add(shellMesh);
  // The Orb's rings and its scatter of lights, drawn in the side's colour.
  const [r8, g8, b8] = [c.r, c.g, c.b].map((v) => Math.round(Math.pow(v, 1 / 2.2) * 255));
  const tex = canvasTex(`guard-orb:${colour}:${up}`, 512, (cx, sz) => {
    const m = sz / 2;
    for (let i = 1; i <= 7; i++) {
      cx.strokeStyle = `rgba(${r8},${g8},${b8},${0.4 - i * 0.04})`;
      cx.lineWidth = i === 3 ? 3 : 1.5;
      cx.beginPath(); cx.arc(m, m, (i / 7) * m * 0.98, 0, Math.PI * 2); cx.stroke();
    }
    cx.strokeStyle = `rgba(${r8},${g8},${b8},0.16)`;
    cx.lineWidth = 1.2;
    for (let k = 0; k < 12; k++) {
      cx.beginPath();
      cx.moveTo(m + Math.cos(k * Math.PI / 6) * m * 0.3, m + Math.sin(k * Math.PI / 6) * m * 0.3);
      cx.lineTo(m + Math.cos(k * Math.PI / 6) * m * 0.98, m + Math.sin(k * Math.PI / 6) * m * 0.98);
      cx.stroke();
    }
    const r = rng(up ? 7 : 8);
    for (let i = 0; i < 60; i++) {
      cx.fillStyle = `rgba(${Math.min(255, r8 + 60)},${Math.min(255, g8 + 60)},${Math.min(255, b8 + 60)},${0.25 + r() * 0.55})`;
      const ang = r() * Math.PI * 2, d = (0.32 + r() * 0.66) * m;
      cx.beginPath(); cx.arc(m + Math.cos(ang) * d, m + Math.sin(ang) * d, 0.8 + r() * 1.6, 0, Math.PI * 2); cx.fill();
    }
  });
  g.add(new THREE.Mesh(frontDecal(geo, W, H), decalMat(tex, { roughness: 0.3, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: 0.4 })));
  // The mark, filled, its points found on the face by casting onto it so it lies flush on the curve.
  // In the middle of the face: the centre of the mark on the centre of the visor. The sides wear a
  // triangle pointing the way they bet; a colour with no hue (Trenches' white) wears a circle.
  const neutral = Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) < 0.1;
  const TY = 0.004, s = up ? 1 : -1, R = 0.021;
  const tri: [number, number][] = [[0, 0.031 * s + TY], [0.028 * s, -0.017 * s + TY], [-0.028 * s, -0.017 * s + TY]];
  shellMesh.updateMatrixWorld(true);
  const ray = new THREE.Raycaster();
  const onFace = (x: number, y: number, lift: number) => {
    ray.set(new THREE.Vector3(x, y, 1), new THREE.Vector3(0, 0, -1));
    const hit = ray.intersectObject(shellMesh)[0];
    return new THREE.Vector3(x, y, (hit ? hit.point.z : D) + lift);
  };
  const N = 10, pts: number[] = [], idx: number[] = [], row: number[][] = [];
  if (neutral) {
    // A disc: a centre and N rings of 36 points, fanned and stitched.
    const SEG = 36;
    pts.push(...onFace(0, TY, 0.0006).toArray());
    for (let i = 1; i <= N; i++) {
      for (let j = 0; j < SEG; j++) {
        const a = (j / SEG) * Math.PI * 2, r = (R * i) / N;
        pts.push(...onFace(Math.cos(a) * r, TY + Math.sin(a) * r, 0.0006).toArray());
      }
    }
    const at = (i: number, j: number) => (i === 0 ? 0 : 1 + (i - 1) * SEG + (j % SEG));
    for (let j = 0; j < SEG; j++) idx.push(0, at(1, j), at(1, j + 1));
    for (let i = 1; i < N; i++) {
      for (let j = 0; j < SEG; j++) idx.push(at(i, j), at(i + 1, j), at(i, j + 1), at(i, j + 1), at(i + 1, j), at(i + 1, j + 1));
    }
  } else {
    for (let i = 0; i <= N; i++) {
      row.push([]);
      for (let j = 0; j <= N - i; j++) {
        const x = tri[0][0] + (tri[1][0] - tri[0][0]) * (i / N) + (tri[2][0] - tri[0][0]) * (j / N);
        const y = tri[0][1] + (tri[1][1] - tri[0][1]) * (i / N) + (tri[2][1] - tri[0][1]) * (j / N);
        row[i].push(pts.length / 3);
        pts.push(...onFace(x, y, 0.0006).toArray());
      }
    }
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N - i; j++) {
        idx.push(row[i][j], row[i][j + 1], row[i + 1][j]);
        if (j < N - i - 1) idx.push(row[i + 1][j], row[i][j + 1], row[i + 1][j + 1]);
      }
    }
  }
  const fill = new THREE.BufferGeometry();
  fill.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  fill.setIndex(idx);
  fill.computeVertexNormals();
  // Unlit and not tone-mapped: the side's colour at full strength, which the bloom then spreads.
  // Neon: the side's colour pushed past white's brightness, untouched by tone mapping, so the bloom lights round it.
  // Brought to one brightness rather than one multiple: pink is about half mint's luminance (0.34 against 0.71),
  // so at 2.2x the red side's triangle stayed under the bloom's threshold and read as paint. Both sit at what
  // mint had at 2.2x.
  // White (Trenches) has no hue, so its core and its bloom are one colour: lit just over the threshold,
  // with a faint halo, so the disc keeps a clean edge rather than spreading into the shell.
  const lum = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b, k = (neutral ? 1.05 : 0.71 * 2.2) / Math.max(0.05, lum);
  const haloK = neutral ? 0.2 : 0.55;
  g.add(new THREE.Mesh(fill, new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(k), toneMapped: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 })));
  // A glow spilling from its edges onto the shell, bright at the edge and gone at the rim, so it reads across the hall.
  const edge: [number, number][] = [];
  if (neutral) for (let j = 0; j < 36; j++) edge.push([Math.cos((j / 36) * Math.PI * 2) * R, TY + Math.sin((j / 36) * Math.PI * 2) * R]);
  else for (let e = 0; e < 3; e++) {
    const [ax, ay] = tri[e], [bx, by] = tri[(e + 1) % 3];
    for (let k = 0; k < 12; k++) edge.push([ax + ((bx - ax) * k) / 12, ay + ((by - ay) * k) / 12]);
  }
  const hp: number[] = [], hc: number[] = [], hi: number[] = [];
  for (const [x, y] of edge) {
    hp.push(...onFace(x, y, 0.0008).toArray()); hc.push(c.r * k * haloK, c.g * k * haloK, c.b * k * haloK);
    hp.push(...onFace(x * 1.8, TY + (y - TY) * 1.8, 0.0008).toArray()); hc.push(0, 0, 0);
  }
  for (let k = 0; k < edge.length; k++) {
    const a = 2 * k, b = 2 * ((k + 1) % edge.length);
    hi.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const halo = new THREE.BufferGeometry();
  halo.setAttribute('position', new THREE.Float32BufferAttribute(hp, 3));
  halo.setAttribute('color', new THREE.Float32BufferAttribute(hc, 3));
  halo.setIndex(hi);
  g.add(new THREE.Mesh(halo, new THREE.MeshBasicMaterial({
    vertexColors: true, toneMapped: false, side: THREE.DoubleSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4,
  })));
  neck(g, std('#0b0c0f'), 0.036, -0.09, 0.09);
}

/** A Margin Call guard's head, ready for a head bone like the nine. */
export function buildGuard(colour: string, up: boolean): Head {
  const head = new THREE.Group();
  guard(head, colour, up);
  mergeByMaterial(head, []);
  // Only lit materials flash on a hit; the halo is light itself.
  const mats: THREE.MeshStandardMaterial[] = [];
  head.traverse((o) => {
    if (o instanceof THREE.Mesh && o.material instanceof THREE.MeshStandardMaterial && !mats.includes(o.material)) mats.push(o.material);
  });
  return { head, mats };
}

/** What a figure wears (`man.ts`, `suit.ts`): its head, and the colours of the suit under it. */
export type Look = {
  head: () => Head; suit: string; shirt: string; tie: string; hands?: string; glow?: number;
  /** Margin Call's players: a humanoid robot (`robot.ts`) in place of the suit and head, on the rigged figure. */
  robot?: { accent: string; up: boolean };
};
/** Trenches: the meme's head over a black suit, white shirt and black tie. */
export const memeLook = (id: MemeId): Look => ({ head: () => buildHead(id), suit: '#121318', shirt: '#cfd2d6', tie: '#0c0c0f' });
/** Margin Call: a jumpsuit in the side's colour, a black shirt, a tie in the side's colour, black gloves. */
export const guardLook = (team: 0 | 1): Look => {
  const c = new THREE.Color(TEAM_COLOUR[team]);
  return {
    head: () => buildGuard(TEAM_COLOUR[team], team === 0),
    suit: '#' + c.clone().multiplyScalar(0.82).getHexString(),
    shirt: '#0b0b0e',
    // The side's own colour, a shade brighter than the jumpsuit, so it reads against both.
    tie: '#' + c.getHexString(),
    hands: '#0b0b0d',
    glow: 0.14,
    robot: { accent: TEAM_COLOUR[team], up: team === 0 },
  };
};
/**
 * Trenches: everybody is Margin Call's robot, in white where a side's robot is in its colour, with no side to
 * point a triangle for, so it points up. Nobody picks a character.
 */
export const WHITE = '#eef0f3';
export const whiteLook = (): Look => ({
  head: () => buildGuard(WHITE, true),
  suit: '#c9ccd2', shirt: '#0b0b0e', tie: WHITE, hands: '#0b0b0d', glow: 0.14,
  robot: { accent: WHITE, up: true },
});

/** One of the nine heads, ready for a head bone: centred on the origin, facing +z. */
export function buildHead(id: MemeId): Head {
  const head = new THREE.Group();
  BUILD[id](head);
  // Fewer draws: everything but the voxels folds into one mesh per material.
  mergeByMaterial(head, head.children.filter((c) => c instanceof THREE.InstancedMesh));
  const mats: THREE.MeshStandardMaterial[] = [];
  head.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      const m = o.material as THREE.MeshStandardMaterial;
      if (!mats.includes(m)) mats.push(m);
    }
  });
  return { head, mats };
}

// ---- Portraits -----------------------------------------------------------------

const portraits = new Map<MemeId, string>();
let shot: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera } | null = null;

/** A picture of a head for the menus, drawn once and kept. */
export function portrait(id: MemeId): string {
  const have = portraits.get(id);
  if (have) return have;
  if (!shot) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(192, 192, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight('#ffffff', '#40303a', 1.6));
    const key = new THREE.DirectionalLight('#fff4ea', 2.4);
    key.position.set(0.6, 0.8, 1);
    scene.add(key);
    const rim = new THREE.DirectionalLight('#9fc8ff', 1.4);
    rim.position.set(-1, 0.4, -0.6);
    scene.add(rim);
    const camera = new THREE.PerspectiveCamera(26, 1, 0.05, 5);
    camera.position.set(0.12, 0.03, 0.62);
    camera.lookAt(0, 0.0, 0);
    shot = { renderer, scene, camera };
  }
  const { head } = buildHead(id);
  head.rotation.y = 0.25;
  shot.scene.add(head);
  shot.renderer.render(shot.scene, shot.camera);
  const url = shot.renderer.domElement.toDataURL('image/png');
  shot.scene.remove(head);
  head.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
  portraits.set(id, url);
  return url;
}
