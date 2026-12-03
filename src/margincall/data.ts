/**
 * Margin Call — the numbers and the map. A prototype on the test site only.
 *
 * LONGS against SHORTS, five a side, in a crypto conference's hall at night.
 * Every tunable figure is here, so the simulation, the renderer and the
 * loadout screen read one copy.
 *
 * Coordinates are metres: x across the hall, z along it, y up. The hall runs
 * from -HALL_X to +HALL_X and -HALL_Z to +HALL_Z; LONGS spawn in the west
 * (negative x), SHORTS in the east.
 */
import type { SkinId } from '../trenches/sim.ts';
import { ARENA_COIN } from '../engine/config.ts';

export const MC = {
  DT: 1 / 60,
  MATCH_S: 600,
  SCORE_TO_WIN: 50,
  TEAM_SIZE: 5,
  HALL_X: 40,
  HALL_Z: 24,
  WALL_H: 7,

  RADIUS: 0.42,
  /**
   * The eyes are in the middle of the head, where everybody else's are drawn
   * (`headY`): at 1.62 the camera sat 9 cm above the other figures' eyes,
   * level with the tops of their heads, and you looked down on everyone.
   */
  EYE: 1.53,
  EYE_CROUCH: 1.11,
  HEIGHT: 1.8,
  HEIGHT_CROUCH: 1.2,
  /** What a body steps up without jumping. */
  STEP: 0.45,
  WALK: 5.2,
  SPRINT: 7.4,
  CROUCH_SPEED: 2.6,
  ADS_SPEED: 0.6,
  JUMP: 6.2,
  GRAVITY: 16,

  HP: 100,
  REGEN_DELAY_S: 5,
  REGEN_PER_S: 25,
  RESPAWN_S: 3.5,
  PROTECT_S: 2,

  /**
   * The saber: one touch liquidates, from any side, within this reach,
   * centre to centre — an arm and the blade to the other body's edge, as a
   * sword reaches. A swing every `MELEE_S`.
   */
  MELEE_RANGE: 1.7,
  MELEE_S: 0.5,
  /** Changing weapons: this long before the new one fires. */
  DRAW_S: 0.35,

  /** Points for a liquidation — a kill. Not saved anywhere in the prototype. */
  POINTS: 100,
} as const;

/** The primaries, chosen on the loadout screen and between lives. */
export type WeaponId = 'hodl' | 'scalper' | 'whale' | 'dump';
/** Anything a body can hold: its primary or the saber. The STOP LOSS pistol was taken out once the guns ran on
 *  heat and nothing ran dry: a sidearm is for when the primary is empty. */
export type GunId = WeaponId | 'saber';
/** The two a body carries, on 1 and 2. */
export type Slot = 'primary' | 'saber';
export const SLOTS: Slot[] = ['primary', 'saber'];

export type Weapon = {
  id: GunId;
  name: string;
  cls: string;
  blurb: string;
  dmg: number;
  head: number;
  rpm: number;
  mag: number;
  reload: number;
  /** Damage holds to `range` metres, then falls to `falloff` of it by twice that. */
  range: number;
  falloff: number;
  /** Cone half-angles in radians. */
  spread: number;
  moveSpread: number;
  adsSpread: number;
  bloom: number;
  bloomMax: number;
  /** Upward kick per shot, radians. */
  kick: number;
  /** Multiplies walking speed. */
  speed: number;
  adsFov: number;
  scope: boolean;
  /**
   * A scoped gun is at its full scoped accuracy once the scope is this far in
   * (0..1), so a quick shot off the scope lands; 1 is the default.
   */
  scopeFull?: number;
  /** Damage to the legs, as a share of a body hit; 1 is the default. */
  legs?: number;
  /**
   * A spread gun: each shot is `pellets` bolts, each of `dmg`, fanned within
   * `pelletSpread` (radians) round the aim. All that strike one body land as one hit.
   */
  pellets?: number;
  pelletSpread?: number;
  /** One shot a press: holding the trigger does not fire again. */
  semi?: boolean;
  /** A blade, not a gun: the trigger swings it (`melee` in the simulation). */
  melee?: boolean;
  /**
   * Heat in place of a magazine and a reload, as the blasters in Battlefront:
   * each shot adds `shot` (of 1); `delay` s after the last shot it cools at
   * `cool` a second; at 1 it overheats and is locked `lock` s. A liquidation
   * takes `kill` off the heat.
   */
  heat?: { shot: number; cool: number; delay: number; lock: number; kill: number };
  /** Sound colour: band centre, Hz, and how hard the low thump is. */
  tone: number;
  boom: number;
};

export const WEAPONS: Record<GunId, Weapon> = {
  hodl: {
    id: 'hodl', name: 'HODLER', cls: 'ASSAULT RIFLE', blurb: 'A steady all-rounder. Holds the long aisles.',
    dmg: 26, head: 1.6, rpm: 720, mag: 30, reload: 2.1, range: 40, falloff: 0.75,
    spread: 0.014, moveSpread: 0.03, adsSpread: 0.002, bloom: 0.006, bloomMax: 0.045, kick: 0.011,
    speed: 1, adsFov: 37, scope: false, tone: 1300, boom: 0.6,
    // On heat like the zapper: overheats after 31 shots held (2.6 s), where the cell of 30 lasted 2.5 s;
    // cools a touch slower than the zapper, and is locked 2.5 s, against a 2.1 s reload.
    heat: { shot: 0.032, cool: 0.5, delay: 0.3, lock: 2.5, kill: 0.3 },
  },
  scalper: {
    id: 'scalper', name: 'SCALPER', cls: 'SMG', blurb: 'Fast hands, short range. Wins every corner.',
    // Brought level with the rifle on the new hall (27 Oct 2026): 23 a hit, five to the body, a kill in 0.27 s up
    // close where the rifle takes 0.33; damage held to 24 m; tighter from the hip and steadier on the move.
    dmg: 23, head: 1.4, rpm: 920, mag: 32, reload: 1.7, range: 24, falloff: 0.6,
    spread: 0.017, moveSpread: 0.01, adsSpread: 0.005, bloom: 0.005, bloomMax: 0.04, kick: 0.007,
    speed: 1.08, adsFov: 60, scope: false, tone: 1800, boom: 0.35,
    // Overheats after 37 shots held (2.4 s), where the cell of 32 lasted 2.1 s; locked 2 s, against a 1.7 s reload.
    heat: { shot: 0.027, cool: 0.65, delay: 0.25, lock: 2.0, kill: 0.3 },
  },
  whale: {
    id: 'whale', name: 'SNIPER', cls: 'SNIPER RIFLE', blurb: 'One bolt, one liquidation — to the head.',
    // One hit to the chest or the head liquidates, as an AWP does; the legs take two.
    dmg: 110, head: 2.5, legs: 0.75, rpm: 48, mag: 5, reload: 2.8, range: 200, falloff: 1,
    // On heat as the other two: each shot 0.24, and between shots (1.25 s apart) it cools only 0.08, so it
    // locks after six — 7.5 s of firing and a 3 s lock, about the five a cell and 2.8 s reload it replaces.
    heat: { shot: 0.24, cool: 0.18, delay: 0.8, lock: 3, kill: 0.3 },
    spread: 0.07, moveSpread: 0.06, adsSpread: 0.0004, bloom: 0, bloomMax: 0, kick: 0.07,
    speed: 0.9, adsFov: 18, scope: true, scopeFull: 0.7, tone: 700, boom: 1,
  },
  dump: {
    id: 'dump', name: 'DUMPER', cls: 'SHOTGUN', blurb: 'Nine bores, a fan of shot. Owns the corners.',
    // Nine pellets of 18: all nine close in is 162, a liquidation to the body; the fan is about a metre across
    // at 13 m, where the damage starts to fall, to 40% by 26 m.
    dmg: 18, head: 1.5, pellets: 9, pelletSpread: 0.038, rpm: 90, mag: 6, reload: 2.5, range: 13, falloff: 0.4,
    spread: 0.02, moveSpread: 0.03, adsSpread: 0.01, bloom: 0, bloomMax: 0, kick: 0.08,
    speed: 1.04, adsFov: 60, scope: false, tone: 420, boom: 0.9,
    // On heat: 0.2 a shot, cooling about 0.02 between shots 0.67 s apart, so it locks on the sixth.
    heat: { shot: 0.2, cool: 0.35, delay: 0.6, lock: 2.4, kill: 0.3 },
  },
  saber: {
    id: 'saber', name: 'LIQUIDATOR', cls: 'SABER', blurb: 'One touch, one liquidation.',
    dmg: MC.HP, head: 1, rpm: 60 / MC.MELEE_S, mag: 1, reload: 0, range: MC.MELEE_RANGE, falloff: 1,
    spread: 0, moveSpread: 0, adsSpread: 0, bloom: 0, bloomMax: 0, kick: 0,
    speed: 1.12, adsFov: 80, scope: false, melee: true, tone: 0, boom: 0,
  },
};

/** The primaries, for the loadout and the pick between lives. */
/** The guns in the order they are offered and keyed 1-4, close range first (30 Oct 2026, the owner's order). Only the
 *  lobby and the pick between lives read it; the simulation and the bots name their guns by id. */
export const WEAPON_LIST = [WEAPONS.scalper, WEAPONS.dump, WEAPONS.hodl, WEAPONS.whale] as (Weapon & { id: WeaponId })[];

/**
 * Both games fight with blasters: the same guns by every number above —
 * damage, rate, magazine, reload — dressed as energy weapons, with their own
 * names, a bolt colour each, and no brass. Margin Call fights with them too.
 */
export const BLASTERS: Record<GunId, { name: string; cls: string; blurb: string; colour: string }> = {
  hodl: { name: 'HODLER', cls: 'PULSE RIFLE', blurb: 'Steady bolts. Holds the long aisles.', colour: '#3fe6ff' },
  scalper: { name: 'SCALPER', cls: 'ZAPPER', blurb: 'A stream of zaps. Wins every corner.', colour: '#7dff6a' },
  whale: { name: 'SNIPER', cls: 'RAILGUN', blurb: 'One rail, one liquidation — to the head.', colour: '#ff4fd8' },
  dump: { name: 'DUMPER', cls: 'SPREAD GUN', blurb: 'Nine bores, nine bolts. Owns the corners.', colour: '#ffb347' },
  // The blade takes the side's colour (the meme's in Trenches); this is its core.
  saber: { name: 'LIQUIDATOR', cls: 'ENERGY BLADE', blurb: 'One touch, one liquidation.', colour: '#ffffff' },
};

/** Stats for the loadout screen, each 0..1. */
export function weaponBars(w: Weapon) {
  const shot = w.dmg * (w.pellets ?? 1);
  const dps = (shot * w.rpm) / 60;
  return {
    DAMAGE: Math.min(1, shot / 110),
    'FIRE RATE': Math.min(1, w.rpm / 950),
    RANGE: Math.min(1, w.range / 60),
    MOBILITY: Math.min(1, (w.speed - 0.8) / 0.3),
    CONTROL: Math.max(0.05, 1 - w.kick / 0.075 - w.bloomMax * 4),
    DPS: Math.min(1, dps / 320),
  };
}

export type BoxKind = 'wall' | 'desk' | 'pillar' | 'crate' | 'glass' | 'screen' | 'counter' | 'stage' | 'seats' | 'booth' | 'partition' | 'tier';
/**
 * A box by its centre and size; `y` is its base. Glass stops bodies but not bullets or eyes. Most are square
 * to the hall; one turned about its centre carries `rot` (radians, three.js's sense of a turn about y: its
 * own x axis lies along (cos, -sin) in the hall), and `rc`/`rs`, its cosine and sine, once `turnBoxes` has run.
 */
export type Box = { x: number; z: number; w: number; d: number; h: number; y: number; kind: BoxKind; rot?: number; rc?: number; rs?: number };

/** Fills in the cosine and sine of every turned box, so the hot loops need no trigonometry. */
export function turnBoxes(list: Box[]) {
  for (const b of list) if (b.rot) { b.rc = Math.cos(b.rot); b.rs = Math.sin(b.rot); }
}

/** A point's offset from a box's centre along the box's own x and z. */
export function boxLocalX(b: Box, x: number, z: number) {
  return b.rot ? (x - b.x) * b.rc! - (z - b.z) * b.rs! : x - b.x;
}
export function boxLocalZ(b: Box, x: number, z: number) {
  return b.rot ? (x - b.x) * b.rs! + (z - b.z) * b.rc! : z - b.z;
}
/** How far a point is from a box's footprint (0 inside it). */
export function boxGap(b: Box, x: number, z: number) {
  const dx = Math.max(Math.abs(boxLocalX(b, x, z)) - b.w / 2, 0), dz = Math.max(Math.abs(boxLocalZ(b, x, z)) - b.d / 2, 0);
  return Math.hypot(dx, dz);
}

export const BOXES: Box[] = (() => {
  const X = MC.HALL_X, Z = MC.HALL_Z, H = MC.WALL_H, T = 1;
  const out: Box[] = [];
  const b = (kind: BoxKind, x: number, z: number, w: number, d: number, h: number, y = 0) => out.push({ kind, x, z, w, d, h, y });
  /** A wall along x from x0 to x1 at z, or along z when `alongZ`. */
  const seg = (kind: BoxKind, a0: number, a1: number, at: number, alongZ: boolean, h: number, t = T) => {
    const mid = (a0 + a1) / 2, len = Math.abs(a1 - a0);
    if (alongZ) b(kind, at, mid, t, len, h); else b(kind, mid, at, len, t, h);
  };
  const mirror = (f: (s: 1 | -1) => void) => { f(1); f(-1); };

  // The hall.
  seg('wall', -X - T, X + T, -Z - T / 2, false, H); seg('wall', -X - T, X + T, Z + T / 2, false, H);
  seg('wall', -Z, Z, -X - T / 2, true, H); seg('wall', -Z, Z, X + T / 2, true, H);

  /*
   * TOKEN2049's hall as a map for both modes, laid out from the map-design
   * rules and measured on bot matches (27 Oct 2026): three lanes between the
   * lobbies with cross-routes making loops, no dead ends, rooms with three
   * ways in, tall cover staggered so no lane is one long sightline (none over
   * 38 m along the hall, where five ran 59), three narrow doors into each
   * lobby and a baffle behind the middle one, so the centre cannot see in.
   * Mirrored across x, so neither side has the better half. The landmarks
   * stay: the stage and its seats north, the column of ring screens in the
   * middle, the exhibitors' booths south.
   */
  const P = 2.6, t = 0.3;
  mirror((s) => {
    // ---- Lobby: three 3.5 m doors, one per lane, and a baffle behind the middle one so the centre cannot see in.
    seg('wall', -Z, -15.5, s * 30, true, H); seg('wall', -12, -1.75, s * 30, true, H);
    seg('wall', 1.75, 12, s * 30, true, H); seg('wall', 15.5, Z, s * 30, true, H);
    seg('partition', -3.5, 3.5, s * 33, true, P, t);
    b('counter', s * 35.5, -9, 1.2, 3, 1.15); b('counter', s * 35.5, 9, 1.2, 3, 1.15);

    // ---- Middle lane (z -7..7): the centre column, an info desk either side, staggered kiosks and low cover.
    seg('partition', -2, 2, s * 5, true, P, 0.8);            // an info stand either side of the column, full height
    seg('partition', 1.8, 5.2, s * 9.5, true, P, t);        // kiosk walls, staggered so the lane bends
    seg('partition', -5.2, -1.8, s * 13.5, true, P, t);
    b('pillar', s * 18, 0, 1.4, 1.4, H);
    b('crate', s * 11.5, 5.5, 1.6, 1.6, 2.2); b('crate', s * 11.5, -5.5, 1.6, 1.6, 2.2);   // server racks, full height
    b('crate', s * 23, 3.5, 1.4, 1.4, 1.1); b('crate', s * 23, -3.5, 1.4, 1.4, 1.1);
    b('partition', s * 26, 0, 0.3, 3, 1.2);                  // low wall before the lobby door, to fire over

    // ---- North lane (z 8..17) in front of the stage: the amphitheatre (below), then sponsor walls staggered along it.
    seg('partition', 12.5, 16.5, s * 14, true, P, t);       // sponsor wall, the north side of the lane, on the x = ±14 line
    seg('partition', 8, 11, s * 19, true, P, t);           // and one on the south side, further out
    b('pillar', s * 15.5, 9.5, 1.2, 1.2, H);
    // The VIP room by the stage's wing: three ways in (front, side, back to the lobby door).
    seg('partition', s * 17, s * 20.5, 17, false, P, t); seg('partition', s * 23.5, s * 27, 17, false, P, t);
    seg('partition', 17, 19.5, s * 17, true, P, t); seg('partition', 21.5, Z, s * 17, true, P, t);
    b('crate', s * 22, 21, 1.6, 1.6, 1.3);
    seg('partition', 19.6, 22.4, s * 19, true, P, t);       // a screen inside, facing the side door: a foyer, not a window

    // ---- Cross-routes between the lanes: bunkers that make loops round them, not walls across the hall.
    seg('partition', s * 20, s * 25, 7.5, false, P, t); seg('partition', 7.5, 10.5, s * 25, true, P, t);
    seg('partition', s * 20, s * 25, -7.5, false, P, t); seg('partition', -10.5, -7.5, s * 25, true, P, t);
    seg('partition', s * 2, s * 6, -8, false, P, t);         // a wall across the south-middle, short of the column

    // ---- South lane (z -24..-9): the booths, open to the middle lane; the walk behind them broken up.
    for (const cx of [10, 23]) {
      const x = s * cx, z = -13;
      b('booth', x, z - 2.3, 7, 0.4, 3.2);
      b('booth', x - 3.3, z - 0.6, 0.4, 3, 3.2); b('booth', x + 3.3, z - 0.6, 0.4, 3, 3.2);
      b('counter', x, z + 1.8, 3, 0.8, 1.1);
    }
    b('pillar', s * 16.5, -19.5, 1.2, 1.2, H);
    seg('partition', -18.9, -15.6, s * 16.5, true, P, t);    // between the booths: the lane behind them bends
    b('pillar', s * 28.5, 7.5, 1.2, 1.2, H);                 // before the lobby, breaking the run along its front
    seg('partition', -24, -20.5, s * 4, true, P, t);         // the walk behind the booths, broken at its middle
    seg('partition', -21.5, -18, s * 28, true, P, t);        // and before the lobby's south door
    b('crate', s * 6.5, -20.5, 1.6, 1.6, 1.3); b('crate', s * 20, -21.5, 1.6, 1.6, 1.3);
  });
  // The centre: the column of ring screens, and a registration island south of it, which splits the band
  // between the middle lane and the booths; north of it the amphitheatre does that.
  b('pillar', 0, 0, 2.4, 2.4, H);
  seg('partition', -11.5, -6.5, 0, true, P, t);
  amphitheatre(out);
  // The main stage along the north wall, its LED wall, lectern and sofas.
  b('stage', 0, 20.5, 22, 6, 0.45);
  b('screen', 0, 23.65, 20, 0.5, 6.1, 0.45);
  b('counter', 0, 18.9, 1.4, 0.7, 1.1, 0.45);
  b('seats', -5, 20.8, 2.6, 0.9, 0.8, 0.45); b('seats', 5, 20.8, 2.6, 0.9, 0.8, 0.45);
  turnBoxes(out);
  return out;
})();

/**
 * The audience in a semicircle facing the stage, centred in front of it: three rings of seats 1.8 m deep,
 * rising 0.4 m a ring (0.4, 0.8, 1.2). Each ring is a run of turned boxes, a few degrees each, so it is an arc
 * and not a staircase of strips. At the ends of the arc the rings step down sideways, so every edge that can
 * be crossed is one step (the engine steps 0.45 m); behind the top ring a wall stands 2.2 m over it — over
 * the eye of somebody standing on a seat there — so it looks over the pit and the stage, not the middle
 * lane. Ways in: the pit in front, both ends, and three aisles through the back from the middle lane.
 */
function amphitheatre(out: Box[]) {
  const CX = 0, CZ = 17, RINGS = [5, 6.8, 8.6, 10.4], H = [0.4, 0.8, 1.2], deg = Math.PI / 180;
  // The arc's breaks, in degrees from straight south; no piece wider than 8 degrees (its chord sits within
  // 3 cm of the circle), with the aisles and the steps at the ends on breaks of their own.
  const BREAKS = [0, 6, 13, 20, 27, 34, 40, 46, 53, 60, 65, 70, 75, 80, 85];
  const breaks = [...BREAKS.slice(1).reverse().map((a) => -a), ...BREAKS];
  const AISLES: [number, number][] = [[-6, 6], [34, 46], [-46, -34]];
  const aisle = (a: number) => AISLES.some(([lo, hi]) => a > lo && a < hi);
  const cap = (a: number) => (Math.abs(a) < 65 ? 1.2 : Math.abs(a) < 75 ? 0.8 : 0.4);
  // The height of ring k at angle a; the top ring is a step down in the aisles.
  const height = (k: number, a: number) => (k === 2 && aisle(a) ? 0.4 : Math.min(H[k], cap(a)));
  // A box turned to face the stage, spanning [r0, r1] along the angle a and `w` across it.
  const at = (kind: BoxKind, a: number, r0: number, r1: number, w: number, h: number, y: number) => {
    const rm = (r0 + r1) / 2;
    out.push({ kind, x: CX + rm * Math.sin(a * deg), z: CZ - rm * Math.cos(a * deg), w, d: r1 - r0, h, y, rot: -a * deg });
  };
  for (let i = 0; i + 1 < breaks.length; i++) {
    const a0 = breaks[i], a1 = breaks[i + 1], a = (a0 + a1) / 2, half = ((a1 - a0) / 2) * deg;
    for (let k = 0; k < 3; k++) {
      // Wide enough that its outer corners land on the breaks, so neighbours meet with no gap.
      at('tier', a, RINGS[k], RINGS[k + 1], 2 * RINGS[k + 1] * Math.tan(half) + 0.01, height(k, a), 0);
    }
    // The wall behind the top ring, where the ring is more than a step up.
    const hb = height(2, a);
    if (hb > 0.45) at('partition', a, RINGS[3], RINGS[3] + 0.3, 2 * (RINGS[3] + 0.3) * Math.tan(half) + 0.02, 2.2, hb);
  }
  // A wall either side of each aisle, on its step, up to the height of the back wall.
  for (const [lo, hi] of AISLES) for (const a of [lo, hi]) at('partition', a, RINGS[2], RINGS[3] + 0.3, 0.2, 3.0, 0.4);
  // The seats: one chair every 0.85 m along the middle of each ring, none in the aisles.
  for (let k = 0; k < 3; k++) {
    const rm = (RINGS[k] + RINGS[k + 1]) / 2, step = 0.85 / rm / deg, margin = 0.4 / rm / deg;
    for (let a = step / 2; a < 85 - margin; a += step) for (const s of [1, -1]) {
      const sa = s * a;
      if (AISLES.some(([lo, hi]) => sa > lo - margin && sa < hi + margin)) continue;
      at('seats', sa, rm - 0.275, rm + 0.275, 0.72, 0.45, height(k, sa));
    }
  }
}

export const SPAWNS: [number, number][][] = [
  [[-36, -12], [-36, -6], [-37, 0], [-36, 6], [-36, 12], [-38, -19], [-38, 19]],
  [[36, -12], [36, -6], [37, 0], [36, 6], [36, 12], [38, -19], [38, 19]],
];

export const TEAM_NAME = ['LONGS', 'SHORTS'] as const;
export const TEAM_COLOUR = ['#7df0ce', '#ff6f86'] as const;
/**
 * Names are coloured by whose side they are on, not by their side's colour:
 * a friend's is always mint and an enemy's always pink, whichever side you
 * play — so as SHORTS your own team's tags read mint, not pink.
 */
export const ALLY_COLOUR = '#7df0ce', ENEMY_COLOUR = '#ff6f86';

export const BOT_NAMES = [
  'degen', 'jeet', 'whale', 'paperhands', 'diamondhands', 'ser', 'anon', 'fren', 'normie', 'maxi',
  'shill', 'bagholder', 'ape', 'chad', 'wojak', 'exit liq', 'gm', 'wagmi', 'ngmi', 'ponzi',
];

export const BOT_SKINS: SkinId[] = ['frog', 'shiba', 'hatdog', 'popcat', 'fly'];

// ---- Trenches: free for all, nine in suits -----------------------------------

export type Mode = 'tdm' | 'ffa';

export const FFA = {
  SCORE_TO_WIN: 30,
  /** Ten in every free-for-all — the player and nine bots (1 Nov 2026, on the owner's call). */
  PLAYERS: 10,
  /** A generous head: the heads (`heads.ts`) are human-sized, some with hair, caps or a hood over them. */
  HEAD_R: 0.2,
} as const;

/**
 * The money test room in Trenches — 28 Oct 2026, asked for to play by hand: ten players, ten minutes and no
 * score to win; every death costs the one killed $1, of which the killer takes $0.80, the assistant (the
 * largest other damage over 29) $0.18 and we $0.02 — the killer $0.98 when nobody assisted. Test dollars only:
 * a number on the screen, never a balance anywhere. In cents, so the sums are exact.
 */
/**
 * LIQ ARENA's COIN RUN — 2 Nov 2026, on the owner's call: a dollar from the
 * player's balance buys a match, and the match mints LIQ — 8 a kill, 2 an
 * assist, no cap — once the relay has replayed it from its seed and inputs.
 * The browser streams the inputs every `LOG_CHUNK` steps (5 s).
 */
export const ARENA_RUN = {
  ENTRY_MICRO: ARENA_COIN.ENTRY_USDC * 1_000_000,
  LIQ_KILL: ARENA_COIN.LIQ_KILL,
  LIQ_ASSIST: ARENA_COIN.LIQ_ASSIST,
  LOG_CHUNK: 300,
} as const;

export const MONEY_ROOM = {
  PLAYERS: FFA.PLAYERS,
  START: 3000,
  STAKE: 100,
  KILLER: 80,
  ASSIST: 18,
  FEE: 2,
} as const;

export type MemeId = 'orb' | 'rebel' | 'shades' | 'pinky' | 'pixel' | 'veil' | 'grumpy' | 'plush' | 'joker';

/**
 * The nine in suits, after the owner's reference picture (`heads.ts`). `shirt`
 * is the colour a character is known by — its tag and its dot on the map — and
 * `burst` is what it breaks into.
 */
export const MEMES: { id: MemeId; name: string; shirt: string; burst: string }[] = [
  { id: 'orb', name: 'Orb', shirt: '#2a8f94', burst: '#ffd08a' },
  { id: 'rebel', name: 'Rebel', shirt: '#b8232e', burst: '#ff6a3a' },
  { id: 'shades', name: 'Shades', shirt: '#6a5cff', burst: '#ffe23a' },
  { id: 'pinky', name: 'Pinky', shirt: '#f08aae', burst: '#3aa8ff' },
  { id: 'pixel', name: 'Pixel', shirt: '#ff7a1e', burst: '#4dff3a' },
  { id: 'veil', name: 'Veil', shirt: '#cfd3dc', burst: '#4f86d8' },
  { id: 'grumpy', name: 'Grumpy', shirt: '#6aa832', burst: '#9be05a' },
  { id: 'plush', name: 'Plush', shirt: '#8a7a68', burst: '#eadcc6' },
  { id: 'joker', name: 'Joker', shirt: '#2c4fd8', burst: '#e8343c' },
];

export const isMeme = (s: string): s is MemeId => MEMES.some((m) => m.id === s);

/**
 * Spawn points for a free-for-all: the lobbies and pockets out of the main
 * sightlines — in the booths, the VIP rooms and the bunkers, each seen from at
 * most 17% of the hall.
 */
export const SPAWNS_FFA: [number, number][] = [
  ...SPAWNS[0], ...SPAWNS[1],
  [-23, -13.5], [23, -13.5], [-10, -13.5], [10, -13.5], [-24.5, 21], [24.5, 21],
  [-22.5, 9.5], [22.5, 9.5], [-22.5, -9.5], [22.5, -9.5], [-2.5, -22.5], [2.5, -22.5], [-15.5, 13.5], [15.5, 13.5],
];
