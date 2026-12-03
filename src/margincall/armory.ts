/**
 * The lobby's armoury: the chosen gun on a stand of light in a window of its own, turned by a drag (a throw
 * carries on and slows), turning slowly by itself when left alone.
 * Plus the guns' flat silhouettes for the cards beside the window, drawn from the same models, so a card
 * cannot come to show a different gun from the one it picks.
 */
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { type GunId } from './data.ts';
import { worldGun } from './guns.ts';
import { quietBlack } from './view.ts';

/** How long a gun is drawn in the window, in scene units; the camera is framed on this. */
const LENGTH = 1.3;
/** The idle turn, radians a second, and how long after a drag it waits before it starts again. */
const SPIN = 0.32, IDLE_S = 2.5;
const PITCH_MAX = 0.55;

/** A soft pool of the side's light on the floor under the gun. */
function pool() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  r.addColorStop(0, 'rgba(255,255,255,0.55)');
  r.addColorStop(0.45, 'rgba(255,255,255,0.14)');
  r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r;
  g.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/**
 * A saber is modelled upright in the hands (its hilt turned -0.95, 0, 0.42 in `guns.ts`, then the whole gun a
 * half turn about y), so for a showcase its blade is laid along +z, where a gun's muzzle points.
 */
function laySaber(o: THREE.Object3D) {
  const d = new THREE.Vector3(0, 1, 0).applyEuler(new THREE.Euler(-0.95, 0, 0.42));
  d.set(-d.x, d.y, -d.z);
  o.quaternion.setFromUnitVectors(d.normalize(), new THREE.Vector3(0, 0, 1));
}

export type Armory = {
  /** Put this gun in the window, its lights in `glow` (the side's colour) and a saber's blade in `blade`. */
  show(id: GunId, glow: string, blade: string): void;
  /** Back to the front three-quarter view. */
  reset(): void;
  dispose(): void;
};

export function createArmory(canvas: HTMLCanvasElement): Armory {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const scene = new THREE.Scene();
  const sky = document.createElement('canvas');
  sky.width = 4; sky.height = 256;
  const sg = sky.getContext('2d')!, grad = sg.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#1a0e12'); grad.addColorStop(0.55, '#110a0c'); grad.addColorStop(1, '#060304');
  sg.fillStyle = grad; sg.fillRect(0, 0, 4, 256);
  const skyTex = new THREE.CanvasTexture(sky);
  skyTex.colorSpace = THREE.SRGBColorSpace;
  scene.background = skyTex;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = env;
  scene.environmentIntensity = 0.55;
  scene.add(new THREE.HemisphereLight('#ffeef2', '#1a0d10', 0.9));
  const key = new THREE.DirectionalLight('#ffffff', 2.8);
  key.position.set(1.5, 2.5, 3);
  scene.add(key);
  // A cool light from above and behind, so a black body's top edges read against the dark.
  const top = new THREE.DirectionalLight('#cfe0ff', 1.6);
  top.position.set(0.5, 3, -2);
  scene.add(top);
  const rim = new THREE.DirectionalLight('#ff6f86', 2.4);
  rim.position.set(-2.5, 1.2, -2.5);
  scene.add(rim);
  const under = new THREE.PointLight('#ff6f86', 1.2, 3, 2);
  under.position.set(0, -0.45, 0.3);
  scene.add(under);

  const camera = new THREE.PerspectiveCamera(26, 1, 0.05, 40);
  let dist = 3.1;
  const aim = new THREE.Vector3(0, 0.02, 0);

  // No floor to light: a backdrop that darkens toward the bottom, a pool of the side's light where the floor
  // would be, and a line of it at the horizon.
  const floorY = -0.36;
  const poolMat = new THREE.MeshBasicMaterial({ map: pool(), color: '#ff6f86', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const poolMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.3), poolMat);
  poolMesh.rotation.x = -Math.PI / 2;
  poolMesh.position.set(0, floorY + 0.002, 0);
  scene.add(poolMesh);
  const lineMat = new THREE.MeshBasicMaterial({ color: '#ff6f86', toneMapped: false, transparent: true, opacity: 0.55 });
  const line = new THREE.Mesh(new THREE.PlaneGeometry(14, 0.006), lineMat);
  line.position.set(0, floorY + 0.003, -5.4);
  // Off since the lobby stands on the title's grid (30 Oct 2026): a second horizon inside the window fought it.
  line.visible = false;
  scene.add(line);

  const holder = new THREE.Group();
  scene.add(holder);

  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  const bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.55, 0.45, 0.9);
  composer.addPass(bloom);
  composer.addPass(new OutputPass());

  let yaw = -0.55, pitch = 0.12, vYaw = 0, vPitch = 0, idle = IDLE_S;
  let dragging = false, lastX = 0, lastY = 0, lastT = 0;
  let current = '';

  const show = (id: GunId, glow: string, blade: string) => {
    const k = `${id}:${glow}:${blade}`;
    if (k === current) return;
    current = k;
    holder.clear();
    const g = worldGun(id, true, blade, glow);
    quietBlack(g.group, env, 0.5);
    // Centred on its own box and drawn LENGTH long, whatever its size; a saber stands up, so it is laid down.
    const inner = g.group;
    if (id === 'saber') laySaber(inner);
    inner.updateMatrixWorld(true);
    // The blade is light end to end; bloomed like a gun's few lights, it floods the window.
    bloom.strength = id === 'saber' ? 0.22 : 0.55;
    const box = new THREE.Box3().setFromObject(inner);
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    const s = LENGTH / Math.max(size.x, size.y, size.z);
    const pivot = new THREE.Group();
    inner.position.sub(centre);
    pivot.add(inner);
    pivot.scale.setScalar(s);
    holder.add(pivot);
    rim.color.set(glow);
    under.color.set(glow);
    poolMat.color.set(glow);
    lineMat.color.set(glow);
  };

  // A drag turns it; a throw carries on and slows; left alone it turns slowly by itself.
  const down = (e: PointerEvent) => {
    dragging = true;
    lastX = e.clientX; lastY = e.clientY; lastT = performance.now();
    vYaw = vPitch = 0;
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('grabbing');
  };
  const move = (e: PointerEvent) => {
    if (!dragging) return;
    const now = performance.now(), dt = Math.max(1, now - lastT) / 1000;
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    const k = 4.2 / Math.max(240, canvas.clientWidth);
    yaw += dx * k;
    pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch + dy * k * 0.6));
    vYaw = (dx * k) / dt;
    vPitch = (dy * k * 0.6) / dt;
    lastX = e.clientX; lastY = e.clientY; lastT = now;
    idle = 0;
  };
  const up = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    // A hand held still before letting go is not a throw.
    if (performance.now() - lastT > 80) vYaw = vPitch = 0;
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    canvas.classList.remove('grabbing');
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    dist = Math.max(2.1, Math.min(4.4, dist * Math.exp(e.deltaY * 0.0012)));
    idle = 0;
  };
  const reset = () => { yaw = -0.55; pitch = 0.12; vYaw = vPitch = 0; dist = 3.1; idle = IDLE_S; };
  canvas.addEventListener('pointerdown', down);
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('dblclick', reset);

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raf = 0, last = performance.now();
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w && h && (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio()))) {
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    if (!dragging) {
      yaw += vYaw * dt;
      pitch = Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch + vPitch * dt));
      const f = Math.exp(-dt * 3.2);
      vYaw *= f; vPitch *= f;
      idle += dt;
      if (idle > IDLE_S && !reduced) {
        // Ease into the idle turn, and the tilt back toward a level three-quarter view.
        const t = Math.min(1, (idle - IDLE_S) / 1.5);
        yaw += SPIN * t * dt;
        pitch += (0.12 - pitch) * Math.min(1, dt * 0.8 * t);
      }
    }
    holder.rotation.set(pitch, yaw, 0, 'YXZ');
    // Framed so the gun spans about 60% of the window's width, and fits its height when turned end-on; a
    // wheel or pinch moves it in and out from there.
    const t = Math.tan((camera.fov * Math.PI) / 360);
    const back = Math.max(LENGTH / (0.6 * 2 * t * camera.aspect), LENGTH * 0.58 / (0.8 * 2 * t)) * (dist / 3.1);
    camera.position.set(0, back * 0.1, back).add(aim);
    camera.lookAt(aim);
    composer.render();
  };
  raf = requestAnimationFrame(frame);

  return {
    show,
    reset,
    dispose() {
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('dblclick', reset);
      skyTex.dispose();
      composer.dispose();
      renderer.dispose();
      pmrem.dispose();
      env.dispose();
    },
  };
}

/**
 * Flat silhouettes of the guns for the cards, side on, muzzle to the right, in one colour: drawn once a
 * colour from the models themselves and kept as images. One small renderer, let go as soon as they are made.
 */
const icons = new Map<string, Partial<Record<GunId, string>>>();
export function gunIcons(ids: GunId[], colour: string): Partial<Record<GunId, string>> {
  const have = icons.get(colour) ?? {};
  const want = ids.filter((id) => !have[id]);
  if (!want.length) return have;
  const c = document.createElement('canvas');
  c.width = 360;
  c.height = 120;
  const r = new THREE.WebGLRenderer({ canvas: c, antialias: true, alpha: true, preserveDrawingBuffer: true });
  r.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: colour });
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 20);
  for (const id of want) {
    scene.clear();
    const g = worldGun(id, true, colour, colour).group;
    if (id === 'saber') laySaber(g);
    g.updateMatrixWorld(true);
    scene.add(g);
    const box = new THREE.Box3().setFromObject(g);
    const size = box.getSize(new THREE.Vector3()), centre = box.getCenter(new THREE.Vector3());
    // Side on from the gun's left, so its muzzle (+z) points right; framed to its length with a margin.
    const half = Math.max(size.z / 2 / (c.width / c.height), size.y / 2) * 1.08;
    cam.left = -half * (c.width / c.height); cam.right = half * (c.width / c.height);
    cam.top = half; cam.bottom = -half;
    cam.position.set(centre.x - 5, centre.y, centre.z);
    cam.lookAt(centre);
    cam.updateProjectionMatrix();
    r.render(scene, cam);
    have[id] = c.toDataURL('image/png');
  }
  icons.set(colour, have);
  r.dispose();
  r.forceContextLoss();
  return have;
}
