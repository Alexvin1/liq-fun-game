/**
 * Trenches — the simulation. A prototype, on the `trenches` branch only.
 *
 * Pure and deterministic on purpose: no three.js, no DOM, no clock of its own.
 * It advances in fixed steps of `DT` from a seed and one `Input` per step, so a
 * match is fully described by its seed and its input log. That is what will
 * let the relay replay a match and check its score later, the way the referee
 * replays a FREE RUN or COIN RUN session — a browser game that reports its own
 * kills can report any number it likes.
 *
 * The arena is top-down: x across, z down the screen, y up. An angle `a` faces
 * the direction (sin a, cos a) in x/z, which is what three.js's `rotation.y`
 * does to a model facing +z, so the renderer can use it as it is.
 */

export type SkinId = 'frog' | 'shiba' | 'hatdog' | 'popcat' | 'fly';

/** Our own characters after meme archetypes — not anybody's artwork. */
export const SKINS: { id: SkinId; name: string }[] = [
  { id: 'frog', name: 'Frog' },
  { id: 'shiba', name: 'Shiba' },
  { id: 'hatdog', name: 'Hat Dog' },
  { id: 'popcat', name: 'Pop Cat' },
  { id: 'fly', name: 'The Fly' },
];

export const TR = {
  DT: 1 / 60,
  MATCH_S: 180,
  /** Half the arena's width; the floor runs from -ARENA to +ARENA. */
  ARENA: 32,
  RADIUS: 0.55,
  SPEED: 7.5,
  BOT_SPEED: 6,
  HP: 100,
  MAG: 24,
  RELOAD_S: 1.4,
  FIRE_S: 0.11,
  BULLET_SPEED: 48,
  BULLET_LIFE_S: 0.7,
  DMG: 20,
  BOT_DMG: 12,
  SPREAD: 0.03,
  BOT_SPREAD: 0.08,
  BOT_RANGE: 22,
  /** How long a bot looks at a new target before it opens fire. */
  BOT_REACT_S: 0.45,
  RESPAWN_S: 3,
  REGEN_DELAY_S: 4,
  REGEN_PER_S: 30,
  BOTS: 5,
  /** Points for a liquidation — a kill. Not saved anywhere in the prototype. */
  POINTS: 100,
} as const;

export type Input = { mx: number; mz: number; aim: number; fire: boolean; reload: boolean };
export const NO_INPUT: Input = { mx: 0, mz: 0, aim: 0, fire: false, reload: false };

export type Wall = { x: number; z: number; w: number; d: number; h: number };

type Ai = {
  wx: number; wz: number;
  target: number; seenAt: number; err: number;
  strafe: number; strafeUntil: number;
  stuck: number; lx: number; lz: number;
};

export type Actor = {
  id: number; name: string; skin: SkinId; bot: boolean;
  x: number; z: number; aim: number;
  hp: number; alive: boolean; respawnAt: number;
  kills: number; deaths: number;
  fireAt: number; ammo: number; reloadUntil: number; hitAt: number;
  ai: Ai | null;
};

export type Bullet = { id: number; owner: number; x: number; z: number; dx: number; dz: number; until: number; dmg: number };

export type SimEvent =
  | { kind: 'shot'; by: number }
  | { kind: 'hit'; who: number; by: number }
  | { kind: 'liquidated'; who: number; by: number }
  | { kind: 'spawn'; who: number }
  | { kind: 'reload'; who: number }
  | { kind: 'end' };

export type Sim = {
  t: number; tick: number; over: boolean;
  actors: Actor[]; bullets: Bullet[]; nextBullet: number;
  events: SimEvent[];
  rnd: () => number;
};

/** Walls as centre and size. Every one blocks both movement and bullets. */
export const WALLS: Wall[] = (() => {
  const A = TR.ARENA, T = 1.2, low = 1.3, high = 2.4;
  const box = (x: number, z: number, w: number, d: number, h = low): Wall => ({ x, z, w, d, h });
  return [
    // the perimeter
    box(0, -A - T / 2, 2 * A + 2 * T, T, high), box(0, A + T / 2, 2 * A + 2 * T, T, high),
    box(-A - T / 2, 0, T, 2 * A, high), box(A + T / 2, 0, T, 2 * A, high),
    // the trenches
    box(0, 0, 10, T), box(0, 0, T, 6),
    box(-18, -12, 12, T), box(18, 12, 12, T),
    box(-18, 12, T, 10), box(18, -12, T, 10),
    box(-8, -20, 8, T), box(8, 20, 8, T),
    box(-26, 0, T, 12), box(26, 0, T, 12),
    box(0, -25, T, 6), box(0, 25, T, 6),
    // crates
    box(-10, 8, 2, 2), box(10, -8, 2, 2), box(-24, -24, 2, 2), box(24, 24, 2, 2),
    box(-24, 22, 2, 2), box(24, -22, 2, 2),
  ];
})();

const SPAWNS: [number, number][] = [
  [-28, -28], [28, 28], [-28, 28], [28, -28], [0, -29], [0, 29], [-29, -12], [29, 12],
];

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Where a segment from (x0, z0) to (x1, z1) first enters a box, as 0..1, or null. */
function segBox(x0: number, z0: number, x1: number, z1: number, w: Wall): number | null {
  const dx = x1 - x0, dz = z1 - z0;
  let t0 = 0, t1 = 1;
  for (const [p, d, lo, hi] of [[x0, dx, w.x - w.w / 2, w.x + w.w / 2], [z0, dz, w.z - w.d / 2, w.z + w.d / 2]]) {
    if (Math.abs(d) < 1e-9) { if (p < lo || p > hi) return null; continue; }
    let a = (lo - p) / d, b = (hi - p) / d;
    if (a > b) [a, b] = [b, a];
    t0 = Math.max(t0, a); t1 = Math.min(t1, b);
    if (t0 > t1) return null;
  }
  return t0;
}

/** Where a segment first touches a circle, as 0..1, or null. */
function segCircle(x0: number, z0: number, x1: number, z1: number, cx: number, cz: number, r: number): number | null {
  const dx = x1 - x0, dz = z1 - z0, fx = x0 - cx, fz = z0 - cz;
  const a = dx * dx + dz * dz, b = 2 * (fx * dx + fz * dz), c = fx * fx + fz * fz - r * r;
  if (c <= 0) return 0;
  const disc = b * b - 4 * a * c;
  if (disc < 0 || a === 0) return null;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : null;
}

export function lineOfSight(x0: number, z0: number, x1: number, z1: number): boolean {
  for (const w of WALLS) if (segBox(x0, z0, x1, z1, w) !== null) return false;
  return true;
}

function insideWall(x: number, z: number, pad: number): boolean {
  return WALLS.some((w) => Math.abs(x - w.x) < w.w / 2 + pad && Math.abs(z - w.z) < w.d / 2 + pad);
}

/** Push a circle out of every wall it overlaps. */
function collide(a: Actor) {
  const r = TR.RADIUS;
  for (const w of WALLS) {
    const lx = w.x - w.w / 2, hx = w.x + w.w / 2, lz = w.z - w.d / 2, hz = w.z + w.d / 2;
    const cx = Math.max(lx, Math.min(a.x, hx)), cz = Math.max(lz, Math.min(a.z, hz));
    const dx = a.x - cx, dz = a.z - cz, d2 = dx * dx + dz * dz;
    if (d2 >= r * r) continue;
    if (d2 > 1e-12) {
      const d = Math.sqrt(d2);
      a.x = cx + (dx / d) * r; a.z = cz + (dz / d) * r;
    } else {
      // The centre is inside the box: leave by the nearest face.
      const out = [a.x - lx, hx - a.x, a.z - lz, hz - a.z];
      const m = Math.min(...out);
      if (m === out[0]) a.x = lx - r; else if (m === out[1]) a.x = hx + r;
      else if (m === out[2]) a.z = lz - r; else a.z = hz + r;
    }
  }
}

export function createSim(seed: number, playerSkin: SkinId): Sim {
  const rnd = mulberry32(seed);
  const actors: Actor[] = [];
  const make = (id: number, skin: SkinId, bot: boolean, name: string): Actor => ({
    id, name, skin, bot, x: 0, z: 0, aim: 0, hp: TR.HP, alive: true, respawnAt: 0,
    kills: 0, deaths: 0, fireAt: 0, ammo: TR.MAG, reloadUntil: 0, hitAt: -99,
    ai: bot ? { wx: 0, wz: 0, target: -1, seenAt: 0, err: 0, strafe: 1, strafeUntil: 0, stuck: 0, lx: 0, lz: 0 } : null,
  });
  actors.push(make(0, playerSkin, false, 'You'));
  const seen: Record<string, number> = {};
  for (let i = 1; i <= TR.BOTS; i++) {
    const s = SKINS[Math.floor(rnd() * SKINS.length)];
    // Two bots in one skin read as one in the kill feed without a number.
    seen[s.id] = (seen[s.id] ?? 0) + 1;
    actors.push(make(i, s.id, true, seen[s.id] > 1 ? `${s.name} ${seen[s.id]}` : s.name));
  }
  const sim: Sim = { t: 0, tick: 0, over: false, actors, bullets: [], nextBullet: 1, events: [], rnd };
  actors.forEach((a, i) => {
    const [x, z] = SPAWNS[i % SPAWNS.length];
    a.x = x; a.z = z; a.aim = Math.atan2(-x, -z);
    if (a.ai) { a.ai.wx = x; a.ai.wz = z; a.ai.lx = x; a.ai.lz = z; }
  });
  return sim;
}

function respawn(sim: Sim, a: Actor) {
  // The spawn point furthest from anybody alive.
  let best = SPAWNS[0], bestD = -1;
  for (const s of SPAWNS) {
    let d = Infinity;
    for (const o of sim.actors) if (o !== a && o.alive) d = Math.min(d, Math.hypot(o.x - s[0], o.z - s[1]));
    if (d > bestD) { bestD = d; best = s; }
  }
  a.x = best[0]; a.z = best[1]; a.hp = TR.HP; a.alive = true; a.ammo = TR.MAG; a.reloadUntil = 0; a.hitAt = -99;
  if (a.ai) { a.ai.target = -1; a.ai.wx = a.x; a.ai.wz = a.z; }
  sim.events.push({ kind: 'spawn', who: a.id });
}

function reload(sim: Sim, a: Actor) {
  if (a.ammo === TR.MAG || sim.t < a.reloadUntil) return;
  a.reloadUntil = sim.t + TR.RELOAD_S;
  sim.events.push({ kind: 'reload', who: a.id });
}

function fire(sim: Sim, a: Actor, spread: number, dmg: number) {
  if (sim.t < a.fireAt || sim.t < a.reloadUntil) return;
  if (a.ammo <= 0) { reload(sim, a); return; }
  a.ammo--;
  a.fireAt = sim.t + TR.FIRE_S;
  const ang = a.aim + (sim.rnd() - 0.5) * 2 * spread;
  const dx = Math.sin(ang), dz = Math.cos(ang);
  sim.bullets.push({
    id: sim.nextBullet++, owner: a.id, x: a.x + dx * 0.8, z: a.z + dz * 0.8, dx, dz,
    until: sim.t + TR.BULLET_LIFE_S, dmg,
  });
  sim.events.push({ kind: 'shot', by: a.id });
  if (a.ammo === 0) reload(sim, a);
}

function pickWaypoint(sim: Sim, ai: Ai) {
  for (let i = 0; i < 20; i++) {
    const x = (sim.rnd() * 2 - 1) * (TR.ARENA - 3), z = (sim.rnd() * 2 - 1) * (TR.ARENA - 3);
    if (!insideWall(x, z, 1.5)) { ai.wx = x; ai.wz = z; return; }
  }
}

/** One bot's decision for this step: where to move, where to aim, whether to shoot. */
function think(sim: Sim, a: Actor): { mx: number; mz: number } {
  const ai = a.ai!;
  let best: Actor | null = null, bestScore = Infinity;
  for (const o of sim.actors) {
    if (o === a || !o.alive) continue;
    const d = Math.hypot(o.x - a.x, o.z - a.z);
    if (d > TR.BOT_RANGE || !lineOfSight(a.x, a.z, o.x, o.z)) continue;
    const score = d * (o.bot ? 1 : 0.75);
    if (score < bestScore) { bestScore = score; best = o; }
  }
  if (best && best.id !== ai.target) {
    ai.target = best.id; ai.seenAt = sim.t; ai.err = (sim.rnd() - 0.5) * 0.6;
  }
  if (!best) ai.target = -1;

  let mx = 0, mz = 0;
  if (best) {
    const dx = best.x - a.x, dz = best.z - a.z, d = Math.hypot(dx, dz) || 1;
    ai.err *= Math.pow(0.9, TR.DT * 60);
    a.aim = Math.atan2(dx, dz) + ai.err;
    if (sim.t > ai.strafeUntil) { ai.strafe = sim.rnd() < 0.5 ? -1 : 1; ai.strafeUntil = sim.t + 0.8 + sim.rnd() * 0.8; }
    const radial = d > 14 ? 1 : d < 8 ? -1 : 0;
    mx = (dx / d) * radial + (dz / d) * ai.strafe;
    mz = (dz / d) * radial - (dx / d) * ai.strafe;
    if (sim.t - ai.seenAt > TR.BOT_REACT_S) fire(sim, a, TR.BOT_SPREAD, TR.BOT_DMG);
  } else {
    if (Math.hypot(ai.wx - a.x, ai.wz - a.z) < 2) pickWaypoint(sim, ai);
    const dx = ai.wx - a.x, dz = ai.wz - a.z, d = Math.hypot(dx, dz) || 1;
    mx = dx / d; mz = dz / d;
    a.aim = Math.atan2(mx, mz);
    if (a.ammo < TR.MAG / 2) reload(sim, a);
  }
  // Stuck against a wall: go somewhere else.
  if (Math.hypot(a.x - ai.lx, a.z - ai.lz) < 0.02) ai.stuck++; else ai.stuck = 0;
  ai.lx = a.x; ai.lz = a.z;
  if (ai.stuck > 40) { ai.stuck = 0; pickWaypoint(sim, ai); }
  return { mx, mz };
}

function damage(sim: Sim, victim: Actor, by: Actor, dmg: number) {
  victim.hp -= dmg;
  victim.hitAt = sim.t;
  sim.events.push({ kind: 'hit', who: victim.id, by: by.id });
  if (victim.hp > 0) return;
  victim.hp = 0; victim.alive = false; victim.respawnAt = sim.t + TR.RESPAWN_S; victim.deaths++;
  if (by !== victim) by.kills++;
  sim.events.push({ kind: 'liquidated', who: victim.id, by: by.id });
}

/** Advance one fixed step. `input` steers the player, actor 0. */
export function step(sim: Sim, input: Input) {
  sim.events = [];
  if (sim.over) return;
  sim.t += TR.DT;
  sim.tick++;

  for (const a of sim.actors) if (!a.alive && sim.t >= a.respawnAt) respawn(sim, a);
  for (const a of sim.actors) if (a.reloadUntil && sim.t >= a.reloadUntil) { a.reloadUntil = 0; a.ammo = TR.MAG; }

  for (const a of sim.actors) {
    if (!a.alive) continue;
    let mx: number, mz: number, speed: number;
    if (a.bot) {
      ({ mx, mz } = think(sim, a));
      speed = TR.BOT_SPEED;
    } else {
      mx = input.mx; mz = input.mz; speed = TR.SPEED;
      a.aim = input.aim;
      if (input.reload) reload(sim, a);
      if (input.fire) fire(sim, a, TR.SPREAD, TR.DMG);
    }
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    a.x += mx * speed * TR.DT;
    a.z += mz * speed * TR.DT;
    collide(a);
  }

  // Nobody stands inside anybody.
  const live = sim.actors.filter((a) => a.alive);
  for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
    const a = live[i], b = live[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), min = 2 * TR.RADIUS;
    if (d > 0 && d < min) {
      const push = (min - d) / 2, ux = dx / d, uz = dz / d;
      a.x -= ux * push; a.z -= uz * push; b.x += ux * push; b.z += uz * push;
      collide(a); collide(b);
    }
  }

  const step = TR.BULLET_SPEED * TR.DT;
  sim.bullets = sim.bullets.filter((b) => {
    if (sim.t > b.until) return false;
    const x1 = b.x + b.dx * step, z1 = b.z + b.dz * step;
    let hitT = Infinity, hitActor: Actor | null = null;
    for (const w of WALLS) {
      const t = segBox(b.x, b.z, x1, z1, w);
      if (t !== null && t < hitT) hitT = t;
    }
    for (const a of sim.actors) {
      if (!a.alive || a.id === b.owner) continue;
      const t = segCircle(b.x, b.z, x1, z1, a.x, a.z, TR.RADIUS);
      if (t !== null && t < hitT) { hitT = t; hitActor = a; }
    }
    if (hitT === Infinity) { b.x = x1; b.z = z1; return true; }
    if (hitActor) damage(sim, hitActor, sim.actors[b.owner], b.dmg);
    return false;
  });

  for (const a of sim.actors) {
    if (a.alive && a.hp < TR.HP && sim.t - a.hitAt > TR.REGEN_DELAY_S) a.hp = Math.min(TR.HP, a.hp + TR.REGEN_PER_S * TR.DT);
  }

  if (sim.t >= TR.MATCH_S) { sim.over = true; sim.events.push({ kind: 'end' }); }
}

/** The standings: most liquidations first, fewest deaths breaking ties. */
export function standings(sim: Sim): Actor[] {
  return [...sim.actors].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths || a.id - b.id);
}
