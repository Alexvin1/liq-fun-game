/**
 * Folds a model built from many small meshes into one mesh per material, so a
 * character or a gun costs a handful of draw calls instead of thirty. Parts
 * that have to move on their own are passed in `keep` and left alone.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export function mergeByMaterial(root: THREE.Object3D, keep: THREE.Object3D[] = []) {
  root.updateMatrixWorld(true);
  const toRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const kept = (o: THREE.Object3D) => {
    for (let p: THREE.Object3D | null = o; p && p !== root; p = p.parent) if (keep.includes(p)) return true;
    return false;
  };
  // Materials that look the same share a bucket, even when they are separate objects.
  const keyOf = (m: THREE.Material) => {
    const s = m as THREE.MeshStandardMaterial;
    return [m.type, s.color?.getHexString(), s.emissive?.getHexString(), s.emissiveIntensity, s.roughness, s.metalness,
      m.transparent, m.opacity, m.side, s.flatShading, s.map?.uuid].join('|');
  };
  const buckets = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
  const done: THREE.Mesh[] = [];
  root.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh || kept(o) || !o.visible) return;
    if (Array.isArray(o.material)) return;
    let hidden = false;
    for (let p: THREE.Object3D | null = o; p && p !== root; p = p.parent) if (!p.visible) hidden = true;
    if (hidden) return;
    const g = o.geometry.clone();
    for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toRoot, o.matrixWorld));
    const k = keyOf(o.material);
    const b = buckets.get(k) ?? { mat: o.material as THREE.Material, geos: [] as THREE.BufferGeometry[] };
    b.geos.push(g.index ? g.toNonIndexed() : g);
    buckets.set(k, b);
    done.push(o);
  });
  for (const m of done) m.removeFromParent();
  // Groups emptied by the merge go too.
  const empty: THREE.Object3D[] = [];
  root.traverse((o) => { if (o !== root && o.type === 'Group' && o.children.length === 0 && !keep.includes(o)) empty.push(o); });
  for (const o of empty) o.removeFromParent();
  for (const { mat, geos } of buckets.values()) {
    const merged = mergeGeometries(geos, false);
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, mat);
    root.add(mesh);
  }
}
