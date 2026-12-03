/**
 * Margin Call — the match, as pure arithmetic.
 *
 * Fixed 60 Hz steps, one seeded generator, no clock and no DOM: a seed and the
 * player's input for every step replay to the same match, which is what lets a
 * server check a score before anything is ever awarded for one. Bots run
 * inside the step on the same generator, through the same movement and weapon
 * code a player does — a bot is an input, not a cheat.
 *
 * Angles: yaw 0 faces +z and grows toward +x; pitch is up. A direction is
 * (sin yaw · cos pitch, sin pitch, cos yaw · cos pitch).
 */
import type { SkinId } from '../trenches/sim.ts';
import { shortAddress } from '../auth/address.ts';
import { BOT_NAMES, BOT_SKINS, BOXES, FFA, MC, MEMES, MONEY_ROOM, SPAWNS, SPAWNS_FFA, WEAPONS, turnBoxes, type Box, type GunId, type MemeId, type Mode, type Slot, type WeaponId } from './data.ts';
import { blocksBody, cellX, cellZ, clearLine, createNav, findPath, type Nav } from './nav.ts';

export type Input = {
  /** Local movement, -1..1: forward and to the right. */
  fwd: number; side: number;
  yaw: number; pitch: number;
  fire: boolean; ads: boolean; jump: boolean; crouch: boolean; sprint: boolean;
  reload: boolean;
  /** A quick swing of the saber, whatever is in the hands. */
  melee: boolean;
  /** The primary to carry from the next life on. */
  pick: WeaponId | null;
  /** Take this one into the hands: the primary or the saber. */
  slot: Slot | null;
};
export const NO_INPUT: Input = {
  fwd: 0, side: 0, yaw: 0, pitch: 0, fire: false, ads: false, jump: false, crouch: false, sprint: false, reload: false, melee: false,
  pick: null, slot: null,
};

/** What is left in a gun not in the hands. */
type Rounds = { ammo: number; reserve: number };

export type Ai = {
  skill: number;
  path: number[]; pathI: number; repathAt: number; gx: number; gz: number; goalAt: number;
  target: number; visible: boolean; seenAt: number; react: number; head: boolean;
  lastX: number; lastZ: number; lastSeenAt: number;
  ey: number; ep: number;
  strafe: number; strafeUntil: number; crouchUntil: number; burstUntil: number; pauseUntil: number;
  thinkAt: number; heardX: number; heardZ: number; heardAt: number;
  stuckAt: number; sx: number; sz: number; jump: boolean;
  steerX: number; steerZ: number;
  /** Up close to this target, it charges with the saber rather than shooting. */
  rush: boolean;
  /** Letting a hot gun cool before it fires again. */
  cooling: boolean;
};

export type Actor = {
  id: number; team: 0 | 1; name: string; skin: SkinId | MemeId; bot: boolean;
  /** What is in the hands; the primary this life; the primary the next life brings. */
  weapon: GunId; primary: WeaponId; nextWeapon: WeaponId;
  /** The slot held before this one, for a quick switch back. */
  lastSlot: Slot;
  /** The rounds in the guns that are not in the hands. `ammo`/`reserve` are the held gun's. */
  stash: { primary: Rounds };
  x: number; y: number; z: number; vx: number; vy: number; vz: number; onGround: boolean;
  yaw: number; pitch: number; recoil: number; recoilYaw: number; bloom: number;
  crouch: number; sprinting: boolean; ads: number; speed: number;
  hp: number; alive: boolean; respawnAt: number; protectUntil: number; hurtAt: number;
  diedAt: number; killer: number; spottedUntil: number;
  kills: number; deaths: number; assists: number; headshots: number; shots: number; hits: number; streak: number;
  dmgBy: Record<number, number>;
  ammo: number; reserve: number; fireAt: number; reloadUntil: number; meleeUntil: number; meleeAt: number;
  prevJump: boolean; prevReload: boolean; prevMelee: boolean; prevFire: boolean;
  /** Whether this press of the trigger has fired yet: a semi-automatic fires once a press. */
  pressFired: boolean;
  /** The primary's heat, 0..1, if it runs on heat; when it last fired; until when it is locked by an overheat. */
  heat: number; heatAt: number; overheatUntil: number;
  ai: Ai | null;
};

export type SimEvent =
  | { k: 'shot'; id: number; weapon: GunId; ox: number; oy: number; oz: number; ex: number; ey: number; ez: number;
      hit: number; head: boolean; nx: number; ny: number; nz: number;
      /** Which of a spread gun's pellets this is; the first (0) carries the shot's sound, flash and kick. */
      pellet: number }
  | { k: 'hit'; by: number; to: number; dmg: number; head: boolean; melee: boolean }
  | { k: 'kill'; by: number; to: number; weapon: GunId; head: boolean; assist: number }
  | { k: 'draw'; id: number; weapon: GunId }
  | { k: 'spawn'; id: number }
  | { k: 'reload'; id: number }
  | { k: 'dry'; id: number }
  /** Heat: locked by an overheat; the lock over. */
  | { k: 'overheat'; id: number }
  | { k: 'vented'; id: number }
  /** A swing: whom it touched, or else where the blade struck a wall, a box or the floor (`wall`: point and normal). */
  | { k: 'melee'; id: number; hit: number; wall?: [number, number, number, number, number, number] }
  | { k: 'jump'; id: number }
  | { k: 'land'; id: number; hard: number }
  | { k: 'end'; winner: -1 | 0 | 1; champion: number };

export type Sim = {
  seed: number; t: number; steps: number; rnd: () => number;
  actors: Actor[]; score: [number, number]; over: boolean; winner: -1 | 0 | 1;
  events: SimEvent[]; nav: Nav;
  /** Team deathmatch, or everybody against everybody (Trenches). */
  mode: Mode;
  /** The head's hit radius: the memes wear bigger heads than the soldiers. */
  headR: number;
  /** In a free-for-all, whoever won it; -1 until then, and in a team match. */
  champion: number;
  /** A test switch: bots stand where they spawned and never fire — targets to try a gun on. */
  dummies: boolean;
  /** Kills a free-for-all is won at; the money room plays the clock out. */
  scoreToWin: number;
  /** The money test room: each actor's balance and what we have taken, in cents. Null outside it. */
  money: { balance: number[]; house: number } | null;
};

/** Whether two bodies are on opposite sides — in a free-for-all, everybody else is. */
export const foes = (sim: Sim, a: Actor, b: Actor) => a !== b && (sim.mode === 'ffa' || a.team !== b.team);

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

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
/** The signed shortest turn from `a` to `b`. */
export const angleTo = (a: number, b: number) => {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};

// ---- Bodies -----------------------------------------------------------------

export const height = (a: Actor) => MC.HEIGHT - a.crouch * (MC.HEIGHT - MC.HEIGHT_CROUCH);
export const eyeY = (a: Actor) => a.y + MC.EYE - a.crouch * (MC.EYE - MC.EYE_CROUCH);
export const headY = (a: Actor) => a.y + 1.52 - a.crouch * 0.42;
export const HEAD_R = 0.31;
const bodyTop = (a: Actor) => a.y + 1.2 - a.crouch * 0.35;
const BODY_R = 0.4;

turnBoxes(BOXES);
const SOLID = BOXES.filter(blocksBody);
/** Bullets and eyes pass glass; it only stops bodies. */
const OPAQUE = BOXES.filter((b) => b.kind !== 'glass');

/** The highest surface under a body, no higher than it can step. */
function support(x: number, z: number, y: number): number {
  let top = 0;
  const r = MC.RADIUS * 0.7;
  for (const b of BOXES) {
    const t = b.y + b.h;
    if (t > y + MC.STEP + 0.01 || t <= top) continue;
    let px = x - b.x, pz = z - b.z;
    if (b.rot) { const q = px * b.rc! - pz * b.rs!; pz = px * b.rs! + pz * b.rc!; px = q; }
    if (Math.abs(px) < b.w / 2 + r && Math.abs(pz) < b.d / 2 + r) top = t;
  }
  return top;
}

function pushOut(a: Actor, b: Box) {
  if (b.y >= a.y + height(a) || b.y + b.h <= a.y + MC.STEP) return;
  const r = MC.RADIUS, hw = b.w / 2, hd = b.d / 2;
  // Worked in the box's own frame, so a turned box is the same sum; the push is turned back at the end.
  const c = b.rot ? b.rc! : 1, s = b.rot ? b.rs! : 0;
  const ox = a.x - b.x, oz = a.z - b.z, lx = ox * c - oz * s, lz = ox * s + oz * c;
  const dx = lx - clamp(lx, -hw, hw), dz = lz - clamp(lz, -hd, hd), d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return;
  let mx = 0, mz = 0;
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2), p = (r - d) / d;
    mx = dx * p; mz = dz * p;
  } else {
    const px = hw + r - Math.abs(lx), pz = hd + r - Math.abs(lz);
    if (px < pz) mx = (lx >= 0 ? 1 : -1) * px; else mz = (lz >= 0 ? 1 : -1) * pz;
  }
  const wx = mx * c + mz * s, wz = -mx * s + mz * c;
  a.x += wx; a.z += wz;
  // Take away the part of the velocity that went into the box.
  const m = Math.hypot(wx, wz);
  if (d2 > 1e-10 && m > 1e-12) {
    const nx = wx / m, nz = wz / m, vn = a.vx * nx + a.vz * nz;
    if (vn < 0) { a.vx -= vn * nx; a.vz -= vn * nz; }
  }
}

// ---- Rays -------------------------------------------------------------------

type RayHit = { t: number; nx: number; ny: number; nz: number };

/** The first wall, floor or ceiling a ray meets within `max`. */
export function rayWorld(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number, boxes: Box[] = OPAQUE): RayHit {
  const hit: RayHit = { t: max, nx: 0, ny: 0, nz: 0 };
  if (dy < 0) { const t = -oy / dy; if (t < hit.t) { hit.t = t; hit.nx = 0; hit.ny = 1; hit.nz = 0; } }
  if (dy > 0) { const t = (MC.WALL_H + 2 - oy) / dy; if (t < hit.t) { hit.t = t; hit.nx = 0; hit.ny = -1; hit.nz = 0; } }
  for (const b of boxes) {
    let t0 = 0, t1 = hit.t, ax = 0;
    const slab = (o: number, d: number, lo: number, hi: number, axis: number) => {
      if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
      let a = (lo - o) / d, c = (hi - o) / d;
      if (a > c) { const s = a; a = c; c = s; }
      if (a > t0) { t0 = a; ax = axis * (d > 0 ? -1 : 1); }
      if (c < t1) t1 = c;
      return t0 <= t1;
    };
    // In the box's own frame: a turned box turns the ray instead, and the normal back.
    const c = b.rot ? b.rc! : 1, s = b.rot ? b.rs! : 0, px = ox - b.x, pz = oz - b.z;
    if (!slab(px * c - pz * s, dx * c - dz * s, -b.w / 2, b.w / 2, 1)) continue;
    if (!slab(oy, dy, b.y, b.y + b.h, 2)) continue;
    if (!slab(px * s + pz * c, dx * s + dz * c, -b.d / 2, b.d / 2, 3)) continue;
    if (t0 > 0 && t0 < hit.t) {
      hit.t = t0;
      const lx = Math.abs(ax) === 1 ? Math.sign(ax) : 0, lz = Math.abs(ax) === 3 ? Math.sign(ax) : 0;
      hit.nx = lx * c + lz * s;
      hit.ny = Math.abs(ax) === 2 ? Math.sign(ax) : 0;
      hit.nz = -lx * s + lz * c;
    }
  }
  return hit;
}

/** Whether `a` can see a point: eyes pass glass, not walls or desks. */
export function canSee(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): boolean {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0, d = Math.hypot(dx, dy, dz);
  if (d < 1e-6) return true;
  return rayWorld(x0, y0, z0, dx / d, dy / d, dz / d, d).t >= d - 1e-3;
}

/** Where a ray enters a body, if it does: head first, since a head sits on top. */
/** Where the legs end, above the feet, standing. */
const LEGS_TOP = 0.82;

function rayActor(a: Actor, headR: number, ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): { t: number; head: boolean } | null {
  // Head: a sphere.
  const hy = headY(a);
  const lx = ox - a.x, ly = oy - hy, lz = oz - a.z;
  const bq = lx * dx + ly * dy + lz * dz, c = lx * lx + ly * ly + lz * lz - headR * headR;
  const disc = bq * bq - c;
  let best: { t: number; head: boolean } | null = null;
  if (disc >= 0) {
    const t = -bq - Math.sqrt(disc);
    if (t > 0 && t < max) best = { t, head: true };
  }
  // Body: a box.
  let t0 = 0, t1 = best ? best.t : max;
  const slab = (o: number, d: number, lo: number, hi: number) => {
    if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
    let p = (lo - o) / d, q = (hi - o) / d;
    if (p > q) { const s = p; p = q; q = s; }
    if (p > t0) t0 = p;
    if (q < t1) t1 = q;
    return t0 <= t1;
  };
  if (slab(ox, dx, a.x - BODY_R, a.x + BODY_R) && slab(oy, dy, a.y, bodyTop(a)) && slab(oz, dz, a.z - BODY_R, a.z + BODY_R)) {
    if (t0 > 0 && (!best || t0 < best.t)) best = { t: t0, head: false };
  }
  return best;
}

// ---- The match --------------------------------------------------------------

/** `money` makes a free-for-all the money test room (`MONEY_ROOM`): ten players, the clock, $1 a kill. */
export function createSim(seed: number, playerSkin: SkinId | MemeId, playerTeam: 0 | 1, weapon: WeaponId, mode: Mode = 'tdm', money = false): Sim {
  const rnd = mulberry32(seed);
  /*
   * Everybody is named as a wallet is — 1 Nov 2026, on the owner's call: the
   * player by the wallet they signed in with (the browser sets it on actor 0;
   * it is only a label), every bot by a made-up address shortened the same way.
   * Drawn from a generator of their own, so naming takes nothing from `rnd` and
   * a match plays the same whatever the names are.
   */
  const nickRnd = mulberry32((seed ^ 0x5bd1e995) >>> 0);
  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const nick = () => shortAddress(Array.from({ length: 44 }, () => B58[Math.floor(nickRnd() * B58.length)]).join(''));
  const actors: Actor[] = [];
  const names = [...BOT_NAMES];
  const make = (id: number, team: 0 | 1, skin: SkinId | MemeId, bot: boolean, name: string, w: WeaponId): Actor => ({
    id, team, name, skin, bot, weapon: w, primary: w, nextWeapon: w, lastSlot: 'saber',
    stash: { primary: { ammo: 0, reserve: 0 } },
    x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, onGround: true,
    yaw: 0, pitch: 0, recoil: 0, recoilYaw: 0, bloom: 0, crouch: 0, sprinting: false, ads: 0, speed: 0,
    hp: MC.HP, alive: false, respawnAt: 0, protectUntil: 0, hurtAt: -99, diedAt: -99, killer: -1, spottedUntil: 0,
    kills: 0, deaths: 0, assists: 0, headshots: 0, shots: 0, hits: 0, streak: 0, dmgBy: {},
    ammo: 0, reserve: 0, fireAt: 0, reloadUntil: 0, meleeUntil: 0, meleeAt: -99,
    prevJump: false, prevReload: false, prevMelee: false, prevFire: false, pressFired: false,
    heat: 0, heatAt: -99, overheatUntil: 0,
    ai: bot ? {
      skill: 0, path: [], pathI: 0, repathAt: 0, gx: 0, gz: 0, goalAt: 0,
      target: -1, visible: false, seenAt: 0, react: 0, head: false, lastX: 0, lastZ: 0, lastSeenAt: -99,
      ey: 0, ep: 0, strafe: 1, strafeUntil: 0, crouchUntil: 0, burstUntil: 0, pauseUntil: 0,
      thinkAt: 0, heardX: 0, heardZ: 0, heardAt: -99, stuckAt: 0, sx: 0, sz: 0, jump: false, steerX: 0, steerZ: 0, rush: false, cooling: false,
    } : null,
  });
  actors.push(make(0, playerTeam, playerSkin, false, 'You', weapon));
  let id = 1;
  if (mode === 'ffa') {
    // Every other meme is a bot.
    let k = 0;
    for (const m of MEMES) {
      if (m.id === playerSkin) continue;
      const w: WeaponId = k % 4 === 3 ? 'whale' : k % 4 === 1 ? 'dump' : rnd() < 0.55 ? 'hodl' : 'scalper';
      const a = make(id++, 0, m.id, true, nick(), w);
      a.ai!.skill = 0.55 + rnd() * 0.4;
      actors.push(a);
      k++;
    }
    // Ten in all: the bots past the nine memes wear them again.
    for (let e = 0; actors.length < FFA.PLAYERS; e++, k++) {
      const m = MEMES[e % MEMES.length];
      const w: WeaponId = k % 4 === 3 ? 'whale' : k % 4 === 1 ? 'dump' : rnd() < 0.55 ? 'hodl' : 'scalper';
      const a = make(id++, 0, m.id, true, nick(), w);
      a.ai!.skill = 0.55 + rnd() * 0.4;
      actors.push(a);
    }
  } else for (const team of [playerTeam, (1 - playerTeam) as 0 | 1]) {
    const n = team === playerTeam ? MC.TEAM_SIZE - 1 : MC.TEAM_SIZE;
    for (let k = 0; k < n; k++) {
      // The draw stays, so the bots' rolls after it are what they always were; the name is an address now.
      names.splice(Math.floor(rnd() * names.length), 1);
      const name = nick();
      const skin = BOT_SKINS[Math.floor(rnd() * BOT_SKINS.length)];
      // One sniper and one shotgun a side, the rest split between the rifle and the SMG.
      const w: WeaponId = k === 2 ? 'whale' : k === 1 ? 'dump' : rnd() < 0.55 ? 'hodl' : 'scalper';
      const a = make(id++, team, skin, true, name, w);
      a.ai!.skill = 0.55 + rnd() * 0.4;
      actors.push(a);
    }
  }
  const sim: Sim = {
    seed, t: 0, steps: 0, rnd, actors, score: [0, 0], over: false, winner: -1, events: [], nav: createNav(),
    mode, headR: mode === 'ffa' ? FFA.HEAD_R : HEAD_R, champion: -1, dummies: false,
    scoreToWin: money && mode === 'ffa' ? Infinity : mode === 'ffa' ? FFA.SCORE_TO_WIN : MC.SCORE_TO_WIN,
    money: money && mode === 'ffa' ? { balance: actors.map(() => MONEY_ROOM.START), house: 0 } : null,
  };
  for (const a of actors) spawn(sim, a);
  return sim;
}

function spawn(sim: Sim, a: Actor) {
  // The spawn farthest from any living enemy and out of every enemy's sight, with a little chance in it: a
  // point an enemy can see is scored 20 m nearer than it is.
  const points = sim.mode === 'ffa' ? SPAWNS_FFA : SPAWNS[a.team];
  let best = points[0], bd = -Infinity;
  for (const p of points) {
    let near = 99, seen = false;
    for (const o of sim.actors) {
      if (!foes(sim, a, o) || !o.alive) continue;
      near = Math.min(near, Math.hypot(o.x - p[0], o.z - p[1]));
      if (!seen && canSee(o.x, eyeY(o), o.z, p[0], MC.EYE, p[1])) seen = true;
    }
    if (seen) near -= 20;
    for (const o of sim.actors) if (o !== a && o.alive && Math.hypot(o.x - p[0], o.z - p[1]) < 1.2) near -= 30;
    const score = near + sim.rnd() * 6;
    if (score > bd) { bd = score; best = p; }
  }
  a.primary = a.nextWeapon;
  a.weapon = a.primary;
  a.lastSlot = 'saber';
  const w = WEAPONS[a.weapon];
  a.x = best[0] + (sim.rnd() - 0.5) * 0.6; a.z = best[1] + (sim.rnd() - 0.5) * 0.6; a.y = 0;
  a.vx = a.vy = a.vz = 0; a.onGround = true;
  a.yaw = sim.mode === 'ffa' ? Math.atan2(-a.x, -a.z) : a.team === 0 ? Math.PI / 2 : -Math.PI / 2; a.pitch = 0;
  a.recoil = a.recoilYaw = a.bloom = a.crouch = a.ads = a.speed = 0;
  a.hp = MC.HP; a.alive = true; a.protectUntil = sim.t + MC.PROTECT_S; a.dmgBy = {};
  a.ammo = w.mag; a.reserve = w.mag * 4; a.fireAt = sim.t + 0.25; a.reloadUntil = 0; a.meleeUntil = 0;
  a.heat = 0; a.heatAt = -99; a.overheatUntil = 0;
  if (a.ai) {
    a.ai.cooling = false;
    a.ai.target = -1; a.ai.visible = false; a.ai.path = []; a.ai.repathAt = 0; a.ai.lastSeenAt = -99; a.ai.heardAt = -99;
    a.ai.sx = a.x; a.ai.sz = a.z; a.ai.stuckAt = sim.t;
  }
  sim.events.push({ k: 'spawn', id: a.id });
}

function currentSpread(a: Actor): number {
  const w = WEAPONS[a.weapon];
  const hip = w.spread + w.moveSpread * Math.min(1, a.speed / MC.WALK);
  const ads = Math.min(1, a.ads / (w.scopeFull ?? 1));
  let s = hip + (w.adsSpread - hip) * ads + a.bloom;
  if (!a.onGround) s += 0.05;
  return s * (1 - 0.3 * a.crouch);
}
export const spreadOf = currentSpread;

function damage(sim: Sim, by: Actor, to: Actor, dmg: number, head: boolean, melee: boolean) {
  if (!to.alive || sim.t < to.protectUntil) return;
  dmg = Math.min(dmg, to.hp);
  to.hp -= dmg; to.hurtAt = sim.t;
  to.dmgBy[by.id] = (to.dmgBy[by.id] ?? 0) + dmg;
  by.hits++;
  sim.events.push({ k: 'hit', by: by.id, to: to.id, dmg: Math.round(dmg), head, melee });
  if (to.ai) { to.ai.heardX = by.x; to.ai.heardZ = by.z; to.ai.heardAt = sim.t; }
  if (to.hp > 0) return;
  to.alive = false; to.deaths++; to.streak = 0; to.diedAt = sim.t; to.killer = by.id;
  to.respawnAt = sim.t + MC.RESPAWN_S;
  by.kills++; by.streak++;
  if (head) by.headshots++;
  // A liquidation pays: a magazine back into the primary of the one who made it.
  // A gun on heat is cooled by it instead, unless it is locked.
  const pw = WEAPONS[by.primary];
  if (pw.heat) { if (by.overheatUntil === 0) by.heat = Math.max(0, by.heat - pw.heat.kill); }
  else if (by.weapon === by.primary) by.reserve += pw.mag; else by.stash.primary.reserve += pw.mag;
  let assist = -1, ad = 29;
  for (const k in to.dmgBy) {
    const id = Number(k);
    if (id !== by.id && to.dmgBy[k] > ad) { ad = to.dmgBy[k]; assist = id; }
  }
  if (assist >= 0) sim.actors[assist].assists++;
  if (sim.money) {
    // The one killed pays a stake: the killer's share, the assistant's (the killer's too when nobody assisted), ours.
    const m = sim.money, R = MONEY_ROOM;
    m.balance[to.id] -= R.STAKE;
    m.balance[by.id] += assist >= 0 ? R.KILLER : R.KILLER + R.ASSIST;
    if (assist >= 0) m.balance[assist] += R.ASSIST;
    m.house += R.FEE;
  }
  if (sim.mode === 'tdm') sim.score[by.team]++;
  sim.events.push({ k: 'kill', by: by.id, to: to.id, weapon: melee ? 'saber' : by.weapon, head, assist });
  if ((sim.mode === 'ffa' ? by.kills : sim.score[by.team]) >= sim.scoreToWin) finish(sim);
}

function finish(sim: Sim) {
  if (sim.over) return;
  sim.over = true;
  if (sim.mode === 'ffa') sim.champion = standings(sim)[0].id;
  else sim.winner = sim.score[0] === sim.score[1] ? -1 : sim.score[0] > sim.score[1] ? 0 : 1;
  sim.events.push({ k: 'end', winner: sim.winner, champion: sim.champion });
}

function fire(sim: Sim, a: Actor) {
  const w = WEAPONS[a.weapon];
  a.shots++;
  if (w.heat) {
    // No rounds to count: each shot heats it, and at full heat it locks.
    a.heat = Math.min(1, a.heat + w.heat.shot); a.heatAt = sim.t;
    if (a.heat >= 1) { a.overheatUntil = sim.t + w.heat.lock; sim.events.push({ k: 'overheat', id: a.id }); }
  } else a.ammo--;
  a.fireAt = sim.t + 60 / w.rpm;
  a.spottedUntil = sim.t + 1.6;
  // Bots shoot wider than their gun, and wider still in a free-for-all, where
  // every one of them is aiming at somebody all the time.
  const spread = currentSpread(a) + (a.ai ? (1.3 - a.ai.skill) * 0.036 * (sim.mode === 'ffa' ? 2 : 1) : 0);
  const r = spread * Math.sqrt(sim.rnd()), th = sim.rnd() * Math.PI * 2;
  const aimPitch = a.pitch + a.recoil + r * Math.sin(th);
  const aimYaw = a.yaw + a.recoilYaw + (r * Math.cos(th)) / Math.max(0.2, Math.cos(aimPitch));
  const ox = a.x, oy = eyeY(a), oz = a.z;
  // A spread gun fans its pellets round the aim; what strikes one body lands as one hit, a head if any did.
  const n = w.pellets ?? 1;
  const dealt = new Map<Actor, { dmg: number; head: boolean }>();
  for (let i = 0; i < n; i++) {
    let pitch = aimPitch, yaw = aimYaw;
    if (n > 1) {
      const pr = (w.pelletSpread ?? 0) * Math.sqrt(sim.rnd()), pth = sim.rnd() * Math.PI * 2;
      pitch += pr * Math.sin(pth);
      yaw += (pr * Math.cos(pth)) / Math.max(0.2, Math.cos(pitch));
    }
    const dx = Math.sin(yaw) * Math.cos(pitch), dy = Math.sin(pitch), dz = Math.cos(yaw) * Math.cos(pitch);
    const wall = rayWorld(ox, oy, oz, dx, dy, dz, 260);
    let victim: Actor | null = null, vt = wall.t, head = false;
    for (const o of sim.actors) {
      if (!foes(sim, a, o) || !o.alive) continue;
      const h = rayActor(o, sim.headR, ox, oy, oz, dx, dy, dz, vt);
      if (h) { victim = o; vt = h.t; head = h.head; }
    }
    sim.events.push({
      k: 'shot', id: a.id, weapon: a.weapon, ox, oy, oz, ex: ox + dx * vt, ey: oy + dy * vt, ez: oz + dz * vt,
      hit: victim ? victim.id : -1, head, nx: wall.nx, ny: wall.ny, nz: wall.nz, pellet: i,
    });
    if (victim) {
      const f = vt <= w.range ? 1 : vt >= 2 * w.range ? w.falloff : 1 - (1 - w.falloff) * ((vt - w.range) / w.range);
      // Below the hips is the legs.
      const legs = !head && oy + dy * vt < victim.y + LEGS_TOP - victim.crouch * 0.3;
      const d = dealt.get(victim) ?? { dmg: 0, head: false };
      d.dmg += w.dmg * f * (head ? w.head : legs ? w.legs ?? 1 : 1);
      d.head ||= head;
      dealt.set(victim, d);
    }
  }
  for (const [victim, d] of dealt) damage(sim, a, victim, d.dmg, d.head, false);
  a.recoil += w.kick * (0.85 + sim.rnd() * 0.3) * (1 - 0.3 * a.ads);
  a.recoilYaw += w.kick * (sim.rnd() - 0.5) * 0.6;
  a.bloom = Math.min(w.bloomMax, a.bloom + w.bloom);
  // Gunfire carries: the other side turns toward it.
  for (const o of sim.actors) {
    if (!o.ai || !o.alive || !foes(sim, a, o)) continue;
    if (Math.hypot(o.x - a.x, o.z - a.z) < 34) { o.ai.heardX = a.x; o.ai.heardZ = a.z; o.ai.heardAt = sim.t; }
  }
}

function melee(sim: Sim, a: Actor) {
  a.meleeUntil = sim.t + MC.MELEE_S; a.meleeAt = sim.t;
  const fx = Math.sin(a.yaw), fz = Math.cos(a.yaw);
  let hit: Actor | null = null, hd: number = MC.MELEE_RANGE;
  for (const o of sim.actors) {
    if (!foes(sim, a, o) || !o.alive) continue;
    const dx = o.x - a.x, dz = o.z - a.z, d = Math.hypot(dx, dz);
    if (d > hd || Math.abs(o.y - a.y) > 1.2) continue;
    if ((dx * fx + dz * fz) / Math.max(d, 1e-6) < 0.55) continue;
    if (!canSee(a.x, eyeY(a), a.z, o.x, o.y + 1, o.z)) continue;
    hit = o; hd = d;
  }
  // Nobody in reach: does the blade meet a wall, a box or the floor? Five rays
  // fanned across the cut from a little under the eyes, out to the blade's tip.
  let wall: [number, number, number, number, number, number] | undefined;
  if (!hit) {
    const oy = eyeY(a) - 0.2, reach = MC.MELEE_RANGE - MC.RADIUS;
    let best = reach;
    for (const off of [-0.5, -0.25, 0, 0.25, 0.5]) {
      const yw = a.yaw + off, cp = Math.cos(a.pitch);
      const dx = Math.sin(yw) * cp, dy = Math.sin(a.pitch), dz = Math.cos(yw) * cp;
      const w = rayWorld(a.x, oy, a.z, dx, dy, dz, best);
      if (w.t < best) { best = w.t; wall = [a.x + dx * w.t, oy + dy * w.t, a.z + dz * w.t, w.nx, w.ny, w.nz]; }
    }
  }
  sim.events.push(wall ? { k: 'melee', id: a.id, hit: -1, wall } : { k: 'melee', id: a.id, hit: hit ? hit.id : -1 });
  // The saber: one touch liquidates, from any side.
  if (hit) damage(sim, a, hit, MC.HP, false, true);
}

export const slotOf = (a: Actor): Slot => (a.weapon === 'saber' ? 'saber' : 'primary');

/** Take the other of the two into the hands: the gun is put away with its rounds. */
function draw(sim: Sim, a: Actor, slot: Slot) {
  const from = slotOf(a);
  if (from !== 'saber') { a.stash[from].ammo = a.ammo; a.stash[from].reserve = a.reserve; }
  a.weapon = slot === 'primary' ? a.primary : slot;
  if (slot === 'saber') { a.ammo = 1; a.reserve = 0; }
  else { a.ammo = a.stash[slot].ammo; a.reserve = a.stash[slot].reserve; }
  a.lastSlot = from;
  a.reloadUntil = 0; a.ads = 0; a.bloom = 0;
  a.fireAt = Math.max(a.fireAt, sim.t + MC.DRAW_S);
  sim.events.push({ k: 'draw', id: a.id, weapon: a.weapon });
}

/** One body's step, from whatever input it was given. */
function act(sim: Sim, a: Actor, inp: Input) {
  const dt = MC.DT;
  if (inp.slot && inp.slot !== slotOf(a) && sim.t >= a.meleeUntil) draw(sim, a, inp.slot);
  const w = WEAPONS[a.weapon];
  a.yaw = inp.yaw;
  a.pitch = clamp(inp.pitch, -1.45, 1.45);

  // Recoil settles back; bloom shrinks when the trigger rests.
  const settle = Math.exp(-dt * (sim.t < a.fireAt + 0.05 ? 3 : 9));
  a.recoil *= settle; a.recoilYaw *= settle;
  if (!inp.fire) a.bloom *= Math.exp(-dt * 7);

  const reloading = a.reloadUntil > 0;
  const meleeing = sim.t < a.meleeUntil;
  const wantsAds = inp.ads && !meleeing && !w.melee;
  const adsRate = dt / (w.scope ? 0.26 : 0.17);
  a.ads = clamp(a.ads + (wantsAds && !reloading ? adsRate : -adsRate * 1.4), 0, 1);
  a.crouch = clamp(a.crouch + (inp.crouch ? dt * 7 : -dt * 7), 0, 1);

  // Movement.
  let fw = clamp(inp.fwd, -1, 1), sd = clamp(inp.side, -1, 1);
  const len = Math.hypot(fw, sd);
  if (len > 1) { fw /= len; sd /= len; }
  a.sprinting = inp.sprint && fw > 0.5 && a.ads < 0.3 && a.crouch < 0.3 && !inp.fire && a.onGround;
  let speed = (a.sprinting ? MC.SPRINT : MC.WALK) * w.speed;
  if (a.crouch > 0.5) speed = MC.CROUCH_SPEED * w.speed;
  speed *= 1 - (1 - MC.ADS_SPEED) * a.ads;
  const sy = Math.sin(a.yaw), cy = Math.cos(a.yaw);
  const wx = (sy * fw - cy * sd) * speed, wz = (cy * fw + sy * sd) * speed;
  const k = Math.min(1, (a.onGround ? 11 : 2.2) * dt);
  a.vx += (wx - a.vx) * k; a.vz += (wz - a.vz) * k;

  if (inp.jump && !a.prevJump && a.onGround && a.crouch < 0.5) {
    a.vy = MC.JUMP; a.onGround = false;
    sim.events.push({ k: 'jump', id: a.id });
  }
  a.prevJump = inp.jump;

  const ox = a.x, oz = a.z;
  a.x += a.vx * dt; a.z += a.vz * dt;
  for (let it = 0; it < 2; it++) for (const b of SOLID) pushOut(a, b);
  a.x = clamp(a.x, -MC.HALL_X + MC.RADIUS, MC.HALL_X - MC.RADIUS);
  a.z = clamp(a.z, -MC.HALL_Z + MC.RADIUS, MC.HALL_Z - MC.RADIUS);
  a.speed = Math.hypot(a.x - ox, a.z - oz) / dt;

  const floor = support(a.x, a.z, a.y);
  if (a.onGround && floor < a.y - 0.05) a.onGround = false;
  if (!a.onGround) {
    a.vy -= MC.GRAVITY * dt;
    a.y += a.vy * dt;
    if (a.y <= floor) {
      if (a.vy < -4) sim.events.push({ k: 'land', id: a.id, hard: Math.min(1, -a.vy / 12) });
      a.y = floor; a.vy = 0; a.onGround = true;
    }
  } else {
    a.y = floor; a.vy = 0;
  }

  // Heat, the primary's whether held or not: it drains over a lock, and cools once the trigger has rested.
  const hw = WEAPONS[a.primary].heat;
  if (hw) {
    if (a.overheatUntil > 0) {
      if (sim.t >= a.overheatUntil) { a.overheatUntil = 0; a.heat = 0; sim.events.push({ k: 'vented', id: a.id }); }
      else a.heat = (a.overheatUntil - sim.t) / hw.lock;
    } else if (sim.t - a.heatAt > hw.delay) a.heat = Math.max(0, a.heat - hw.cool * dt);
  }

  // The weapon.
  if (reloading && sim.t >= a.reloadUntil) {
    const take = Math.min(w.mag - a.ammo, a.reserve);
    a.ammo += take; a.reserve -= take; a.reloadUntil = 0;
  }
  const canReload = !w.melee && !w.heat && a.reloadUntil === 0 && a.ammo < w.mag && a.reserve > 0 && !meleeing;
  if ((inp.reload && !a.prevReload && canReload) || (inp.fire && a.ammo === 0 && canReload)) {
    a.reloadUntil = sim.t + w.reload;
    a.sprinting = false;
    sim.events.push({ k: 'reload', id: a.id });
  }
  a.prevReload = inp.reload;
  if (inp.melee && !a.prevMelee && !meleeing) melee(sim, a);
  a.prevMelee = inp.melee;
  if (w.melee) {
    // A saber in the hands: the trigger swings it, as long as it is held.
    if (inp.fire && sim.t >= a.meleeUntil && sim.t >= a.fireAt) melee(sim, a);
  } else if (inp.fire && !(w.semi && a.pressFired) && !a.sprinting && !meleeing && a.reloadUntil === 0 && !(w.heat && a.overheatUntil > 0) && sim.t >= a.fireAt) {
    if (a.ammo > 0) { fire(sim, a); a.pressFired = true; }
    else if (!a.prevFire) sim.events.push({ k: 'dry', id: a.id });
  }
  if (!inp.fire) a.pressFired = false;
  a.prevFire = inp.fire;

  if (a.hp < MC.HP && sim.t - a.hurtAt > MC.REGEN_DELAY_S) a.hp = Math.min(MC.HP, a.hp + MC.REGEN_PER_S * dt);
}

/** Bodies do not stand inside one another. */
function separate(sim: Sim) {
  const as = sim.actors, d0 = MC.RADIUS * 2;
  for (let i = 0; i < as.length; i++) {
    const a = as[i];
    if (!a.alive) continue;
    for (let j = i + 1; j < as.length; j++) {
      const b = as[j];
      if (!b.alive || Math.abs(a.y - b.y) > 1.5) continue;
      const dx = b.x - a.x, dz = b.z - a.z, d2 = dx * dx + dz * dz;
      if (d2 >= d0 * d0 || d2 < 1e-10) continue;
      const d = Math.sqrt(d2), p = (d0 - d) / d / 2;
      a.x -= dx * p; a.z -= dz * p; b.x += dx * p; b.z += dz * p;
    }
  }
}

// ---- Bots -------------------------------------------------------------------

const IDEAL: Record<WeaponId, number> = { hodl: 18, scalper: 8, whale: 32, dump: 8 };

function think(sim: Sim, a: Actor) {
  const ai = a.ai!;
  ai.thinkAt = sim.t + 0.1;
  const ex = a.x, ey = eyeY(a), ez = a.z;
  let best: Actor | null = null, bs = Infinity;
  for (const o of sim.actors) {
    if (!foes(sim, a, o) || !o.alive) continue;
    const dx = o.x - ex, dz = o.z - ez, d = Math.hypot(dx, dz);
    if (d > 70) continue;
    const off = Math.abs(angleTo(a.yaw, Math.atan2(dx, dz)));
    const alert = sim.t - ai.heardAt < 1.5 && Math.hypot(ai.heardX - o.x, ai.heardZ - o.z) < 4;
    if (off > 1.25 && d > 3 && !alert && o.id !== ai.target) continue;
    // A crouched body behind a desk is hard to make out.
    if (!canSee(ex, ey, ez, o.x, headY(o), o.z) && !canSee(ex, ey, ez, o.x, o.y + 0.9, o.z)) continue;
    const score = d * (o.crouch > 0.5 ? 1.25 : 1) - (o.id === ai.target ? 10 : 0) - (sim.t < o.spottedUntil ? 4 : 0);
    if (score < bs) { bs = score; best = o; }
  }
  if (best) {
    if (best.id !== ai.target || !ai.visible) {
      const fresh = best.id !== ai.target || sim.t - ai.lastSeenAt > 1;
      ai.target = best.id;
      if (fresh) {
        ai.seenAt = sim.t;
        ai.react = 0.5 - 0.22 * ai.skill + sim.rnd() * 0.25 + (sim.mode === 'ffa' ? 0.25 : 0);
        const err = (1.4 - ai.skill) * 0.2;
        ai.ey = (sim.rnd() - 0.5) * 2 * err;
        ai.ep = (sim.rnd() - 0.5) * err;
        ai.head = sim.rnd() < ai.skill * 0.12;
        ai.rush = sim.rnd() < 0.3;
      }
    }
    ai.visible = true;
    ai.lastX = best.x; ai.lastZ = best.z; ai.lastSeenAt = sim.t;
  } else {
    ai.visible = false;
  }

  // Where to walk when there is nobody to shoot.
  if (!ai.visible) {
    let gx = ai.gx, gz = ai.gz;
    const fresh = sim.t - ai.lastSeenAt < 5, heard = sim.t - ai.heardAt < 6;
    if (fresh) { gx = ai.lastX; gz = ai.lastZ; }
    else if (heard) { gx = ai.heardX; gz = ai.heardZ; }
    else if (sim.t > ai.goalAt || Math.hypot(a.x - ai.gx, a.z - ai.gz) < 2.5) {
      // Push toward the enemy's half, wandering across the hall.
      const side = sim.mode === 'ffa' ? (sim.rnd() < 0.5 ? 1 : -1) : a.team === 0 ? 1 : -1;
      gx = side * (sim.rnd() * 34 - 6);
      gz = (sim.rnd() - 0.5) * 2 * (MC.HALL_Z - 3);
      ai.goalAt = sim.t + 8 + sim.rnd() * 6;
    }
    if (Math.hypot(gx - ai.gx, gz - ai.gz) > 1.5 || sim.t > ai.repathAt || ai.pathI >= ai.path.length) {
      ai.gx = gx; ai.gz = gz;
      ai.path = findPath(sim.nav, a.x, a.z, gx, gz) ?? [];
      ai.pathI = 0;
      ai.repathAt = sim.t + 1.5 + sim.rnd();
    }
    // Look ahead along the path for the farthest point in a straight line.
    while (ai.pathI < ai.path.length && Math.hypot(cellX(ai.path[ai.pathI]) - a.x, cellZ(ai.path[ai.pathI]) - a.z) < 0.8) ai.pathI++;
    let sx = ai.gx, sz = ai.gz;
    if (ai.pathI < ai.path.length) {
      sx = cellX(ai.path[ai.pathI]); sz = cellZ(ai.path[ai.pathI]);
      for (let j = ai.pathI + 1; j < Math.min(ai.path.length, ai.pathI + 8); j++) {
        const px = cellX(ai.path[j]), pz = cellZ(ai.path[j]);
        if (!clearLine(sim.nav, a.x, a.z, px, pz)) break;
        sx = px; sz = pz;
      }
    }
    ai.steerX = sx; ai.steerZ = sz;
  }

  // Stuck against something for a second: hop, and look for another way.
  if (sim.t - ai.stuckAt > 1) {
    const moved = Math.hypot(a.x - ai.sx, a.z - ai.sz);
    ai.jump = moved < 0.4 && !ai.visible;
    if (ai.jump) { ai.repathAt = 0; ai.strafe = -ai.strafe; ai.strafeUntil = sim.t + 0.6; }
    ai.sx = a.x; ai.sz = a.z; ai.stuckAt = sim.t;
  }
}

function botInput(sim: Sim, a: Actor): Input {
  const ai = a.ai!, dt = MC.DT, w = WEAPONS[a.weapon];
  if (sim.t >= ai.thinkAt) think(sim, a);
  const inp: Input = { ...NO_INPUT, yaw: a.yaw, pitch: a.pitch };
  const turn = (want: number, wantP: number, rate: number) => {
    inp.yaw = a.yaw + clamp(angleTo(a.yaw, want), -rate * dt, rate * dt);
    inp.pitch = a.pitch + clamp(wantP - a.pitch, -rate * 0.6 * dt, rate * 0.6 * dt);
  };
  const tg = ai.target >= 0 ? sim.actors[ai.target] : null;
  if (ai.visible && tg && tg.alive) {
    const dx = tg.x - a.x, dz = tg.z - a.z, d = Math.hypot(dx, dz);
    const ty = ai.head ? headY(tg) : tg.y + 0.95 - tg.crouch * 0.3;
    const yawT = Math.atan2(dx, dz), pitchT = Math.atan2(ty - eyeY(a), d);
    // The error closes as the bot tracks; a target running sideways keeps it open.
    const lateral = Math.abs(-tg.vx * Math.cos(yawT) + tg.vz * Math.sin(yawT));
    const close = Math.exp(-dt * (0.9 + 1.6 * ai.skill));
    ai.ey = ai.ey * close + (sim.rnd() - 0.5) * lateral * 0.006;
    ai.ep *= close;
    const wobble = Math.sin(sim.t * 2.3 + a.id) * 0.012 * (1.3 - ai.skill);
    turn(yawT + ai.ey + wobble, pitchT + ai.ep - a.recoil * (0.5 + 0.4 * ai.skill), 4 + 5 * ai.skill);
    const off = Math.abs(angleTo(inp.yaw + a.recoilYaw, yawT));
    const tol = Math.max(0.012, 0.42 / Math.max(d, 1));
    const sniper = w.scope;
    if (sniper) inp.ads = d > 7;
    else inp.ads = d > 16 && ai.skill > 0.7;
    const ready = sim.t >= ai.seenAt + ai.react && (!sniper || a.ads > 0.9 || d <= 7);
    // Bursts at range, so the spread can settle.
    if (sim.t >= ai.burstUntil && sim.t >= ai.pauseUntil) {
      const burst = d > 22 ? 0.25 : d > 12 ? 0.45 : 0.9;
      ai.burstUntil = sim.t + burst * (0.7 + sim.rnd() * 0.6);
      ai.pauseUntil = ai.burstUntil + (d > 12 ? 0.12 + sim.rnd() * 0.25 : 0.05);
    }
    inp.fire = ready && off < tol * (sniper ? 0.6 : 2.2) && (sim.t < ai.burstUntil || sniper || !!w.pellets) && d < (sniper ? 120 : w.range * (w.pellets ? 1.7 : 2.6));
    if (a.ammo === 0) inp.reload = true;
    if (w.heat) {
      // A hot gun: let go near the top and wait for it to cool, the steadier bots sooner.
      const top = 0.72 + 0.2 * (1 - ai.skill);
      if (a.heat >= top) ai.cooling = true;
      else if (a.heat <= 0.35) ai.cooling = false;
      if (ai.cooling) inp.fire = false;
    }
    // Close enough to touch: the saber, once it has seen who it is. Some
    // charge in for it from a few metres rather than shoot.
    const rushing = ai.rush && d < 9 && !sniper;
    if (d < MC.MELEE_RANGE * 0.85 && sim.t >= ai.seenAt + ai.react * 0.6 && Math.abs(angleTo(a.yaw, yawT)) < 0.5) {
      // Released between swings, so each one is a fresh press.
      inp.melee = sim.t >= a.meleeUntil; inp.fire = false;
    } else if (rushing) inp.fire = false;
    // Move: strafe, close in or back off to the weapon's distance.
    if (sim.t > ai.strafeUntil) {
      ai.strafe = sim.rnd() < 0.5 ? -1 : 1;
      ai.strafeUntil = sim.t + 0.4 + sim.rnd() * 1.1;
      if (d > 14 && sim.rnd() < 0.25 && !sniper) ai.crouchUntil = sim.t + 1 + sim.rnd() * 1.5;
    }
    const ideal = IDEAL[a.primary];
    inp.fwd = d > ideal * 1.3 ? 0.8 : d < ideal * 0.6 ? -0.6 : 0;
    inp.side = sniper && inp.ads ? 0 : ai.strafe * (0.6 + 0.4 * ai.skill);
    inp.crouch = sim.t < ai.crouchUntil || (sniper && a.ads > 0.5 && d > 20);
    if (a.hp < 40 && d > 6) inp.fwd = -0.7;
    if (rushing && d > MC.MELEE_RANGE * 0.6) { inp.fwd = 1; inp.side = 0; inp.crouch = false; inp.ads = false; }
  } else {
    const dx = ai.steerX - a.x, dz = ai.steerZ - a.z, d = Math.hypot(dx, dz);
    let want = d > 0.3 ? Math.atan2(dx, dz) : a.yaw;
    // Shot at from somewhere unseen: look there.
    if (sim.t - ai.heardAt < 2 && Math.hypot(ai.heardX - a.x, ai.heardZ - a.z) < 40) want = Math.atan2(ai.heardX - a.x, ai.heardZ - a.z);
    turn(want, 0, 6);
    if (d > 0.3) {
      const move = Math.atan2(dx, dz) - inp.yaw;
      inp.fwd = Math.cos(move);
      inp.side = -Math.sin(move);
      inp.sprint = inp.fwd > 0.8 && d > 6 && sim.t - ai.heardAt > 3 && sim.t - ai.lastSeenAt > 3;
    }
    if (a.ammo < WEAPONS[a.weapon].mag * 0.5 && sim.t - ai.lastSeenAt > 2) inp.reload = true;
  }
  inp.jump = ai.jump;
  if (ai.jump) ai.jump = false;
  return inp;
}

// ---- The step ---------------------------------------------------------------

/** Advance the match by one step with the player's input. Events of this step are in `sim.events`. */
export function step(sim: Sim, input: Input) {
  sim.events.length = 0;
  if (sim.over) return;
  sim.t += MC.DT;
  sim.steps++;
  if (input.pick) sim.actors[0].nextWeapon = input.pick;
  for (const a of sim.actors) {
    if (!a.alive) {
      if (sim.t >= a.respawnAt && a.respawnAt > 0) spawn(sim, a);
      continue;
    }
    // Bots keep endless reserves: a bot out of bullets is a bot that stands still.
    if (a.bot && a.reserve < WEAPONS[a.weapon].mag) a.reserve = WEAPONS[a.weapon].mag * 4;
    act(sim, a, !a.bot ? input : sim.dummies ? { ...NO_INPUT, yaw: a.yaw, pitch: a.pitch } : botInput(sim, a));
  }
  separate(sim);
  if (sim.t >= MC.MATCH_S) finish(sim);
}

/** Sorted best first: kills, then fewer deaths. */
export function standings(sim: Sim, team?: 0 | 1): Actor[] {
  // The money room ranks by what each holds; everywhere else, by kills.
  const cash = (a: Actor) => sim.money?.balance[a.id] ?? 0;
  return sim.actors
    .filter((a) => team === undefined || a.team === team)
    .sort((a, b) => cash(b) - cash(a) || b.kills - a.kills || a.deaths - b.deaths || b.assists - a.assists || a.id - b.id);
}

export const pointsOf = (a: Actor) => a.kills * MC.POINTS + a.headshots * 25 + a.assists * 40;
