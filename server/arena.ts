/**
 * LIQ ARENA's COIN RUN on the relay — 2 Nov 2026.
 *
 * A dollar from the player's balance buys a match. The relay chooses the seed
 * and the side, so the browser cannot shop for an easy match; the browser plays
 * it and streams every step's input as it goes (`/arena/log`); at the bell, or
 * when the player leaves, the relay replays the seed and those inputs in a worker
 * and mints 8 LIQ a kill and 2 an assist. The browser's own count of its kills
 * is never read — a forged score does not replay.
 *
 * What replay does not stop is an aimbot or a match played out ahead by a
 * program: their inputs replay fine. Two checks narrow that: a chunk may not
 * arrive before its steps could have been played in real time, and a run takes
 * at most one match's steps. Detection beyond that is the operator's (the
 * runs are in `arena_runs`, kills per minute against the field).
 *
 * The inputs live in memory only. A relay restart loses them, which is our
 * failure, so the entries of runs left open are given back at boot.
 */
import { randomUUID, randomInt } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { cpus } from 'node:os';
import { ARENA_RUN, MC, WEAPON_LIST } from '../src/margincall/data.ts';
import { decodeInputs, fromBase64, type LogState } from '../src/margincall/inputlog.ts';
import type { ReplayJob, ReplayResult } from './arena-worker.ts';

type Store = {
  arenaStart(r: { id: string; playerId: string; mode: string; seed: number; skin: string; team: number; weapon: string; entryMicro: number }): boolean;
  arenaScore(id: string, steps: number, kills: number, assists: number, liq: number): number | null;
  arenaRun(id: string): { id: string; playerId: string; mode: string; seed: number; skin: string; team: number; weapon: string; status: string; liq: number } | null;
  voidOpenArenaRuns(): number;
};

/** A match is at most this many steps: ten minutes, and a second of slack for the bell. */
const MAX_STEPS = Math.round(MC.MATCH_S / MC.DT) + 60;
/** A chunk may run this far ahead of the wall clock — the network and a slow first frame. */
const AHEAD_SLACK_MS = 5_000;
/**
 * A run nobody has sent to for this long is settled on what it logged — the tab
 * was closed. Long enough to outlast a pause: a paused match sends nothing.
 */
const IDLE_MS = 15 * 60_000;
const SKINS_OK = /^[a-z0-9_-]{1,24}$/;

type Live = {
  id: string; playerId: string; startedAt: number; lastAt: number;
  chunks: Uint8Array[]; bytes: number; steps: number; state: LogState; settling: Promise<Settled> | null;
};
export type Settled = { ok: true; kills: number; assists: number; liq: number; steps: number } | { ok: false; reason: string };

/** `now` is the wall clock; a test can hand it a faster one. */
export function createArena(store: Store, now: () => number = Date.now) {
  const live = new Map<string, Live>();

  // The replay pool: a worker or two, each a queue of jobs.
  const size = Math.max(1, Math.min(2, cpus().length - 1));
  const workers: { w: Worker; busy: number }[] = [];
  const waiting = new Map<number, (r: ReplayResult) => void>();
  let jobSeq = 0;
  const spawn = () => {
    const w = new Worker(new URL('./arena-worker.ts', import.meta.url));
    const slot = { w, busy: 0 };
    w.on('message', (r: ReplayResult) => {
      slot.busy--;
      waiting.get(r.job)?.(r);
      waiting.delete(r.job);
    });
    w.on('error', (e) => console.error('[arena] worker', e));
    w.unref();
    return slot;
  };
  const replay = (job: Omit<ReplayJob, 'job'>): Promise<ReplayResult> => {
    if (workers.length < size) workers.push(spawn());
    const slot = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
    const j = ++jobSeq;
    slot.busy++;
    return new Promise((ok) => {
      waiting.set(j, ok);
      slot.w.postMessage({ ...job, job: j } satisfies ReplayJob);
    });
  };

  const voided = store.voidOpenArenaRuns();
  if (voided) console.log(`[arena] ${voided} run(s) left open by the last relay — entries given back`);

  return {
    /** Take the entry and open a run. The relay deals the seed and, in the team match, the side. */
    start(playerId: string, mode: string, skin: string, weapon: string):
      { ok: true; id: string; seed: number; team: 0 | 1 } | { ok: false; reason: string } {
      if (mode !== 'tdm' && mode !== 'ffa') return { ok: false, reason: 'unknown mode' };
      if (!WEAPON_LIST.some((w) => w.id === weapon)) return { ok: false, reason: 'unknown gun' };
      if (!SKINS_OK.test(skin)) return { ok: false, reason: 'unknown character' };
      for (const r of live.values()) {
        if (r.playerId === playerId && !r.settling) return { ok: false, reason: 'you already have a match running' };
      }
      const id = randomUUID();
      const seed = randomInt(0, 2 ** 32 - 1);
      const team = mode === 'tdm' ? (randomInt(0, 2) as 0 | 1) : 0;
      if (!store.arenaStart({ id, playerId, mode, seed, skin, team, weapon, entryMicro: ARENA_RUN.ENTRY_MICRO })) {
        return { ok: false, reason: 'not enough balance — deposit to play' };
      }
      const t = now();
      live.set(id, { id, playerId, startedAt: t, lastAt: t, chunks: [], bytes: 0, steps: 0, state: { yaw: 0, pitch: 0 }, settling: null });
      console.log(`[arena] ${playerId.slice(0, 8)} started ${mode} ${id.slice(0, 8)}`);
      return { ok: true, id, seed, team };
    },

    /** One chunk of inputs, in order. Refused if it skips, repeats, or runs ahead of real time. */
    log(playerId: string, id: string, from: number, data: string): { ok: true; steps: number } | { ok: false; reason: string } {
      const r = live.get(id);
      if (!r || r.playerId !== playerId) return { ok: false, reason: 'no such match' };
      if (r.settling) return { ok: false, reason: 'the match is over' };
      if (from !== r.steps) return { ok: false, reason: `expected step ${r.steps}` };
      let bytes: Uint8Array, n: number;
      try {
        bytes = fromBase64(data);
        const state = { ...r.state };
        n = decodeInputs(bytes, state).length;
        if (r.steps + n > MAX_STEPS) return { ok: false, reason: 'longer than a match' };
        if ((r.steps + n) * MC.DT * 1000 > now() - r.startedAt + AHEAD_SLACK_MS) {
          return { ok: false, reason: 'ahead of the clock' };
        }
        r.state = state;
      } catch {
        return { ok: false, reason: 'unreadable inputs' };
      }
      r.chunks.push(bytes);
      r.bytes += bytes.length;
      r.steps += n;
      r.lastAt = now();
      return { ok: true, steps: r.steps };
    },

    /** Settle: replay what was logged and mint for it. Asking again returns the same answer. */
    finish(playerId: string, id: string): Promise<Settled> {
      const r = live.get(id);
      if (!r || r.playerId !== playerId) {
        const done = store.arenaRun(id);
        if (done && done.playerId === playerId && done.status === 'scored') return Promise.resolve({ ok: true, kills: -1, assists: -1, liq: done.liq, steps: -1 });
        return Promise.resolve({ ok: false, reason: 'no such match' });
      }
      return settle(r);
    },

    /** Runs whose browser went quiet are settled on what they logged. */
    sweep(): void {
      const t = now();
      for (const r of live.values()) if (!r.settling && t - r.lastAt > IDLE_MS) void settle(r);
    },
  };

  function settle(r: Live): Promise<Settled> {
    if (r.settling) return r.settling;
    const run = store.arenaRun(r.id);
    if (!run) return Promise.resolve({ ok: false, reason: 'no such match' });
    const log = new Uint8Array(r.bytes);
    let o = 0;
    for (const c of r.chunks) { log.set(c, o); o += c.length; }
    r.settling = replay({ seed: run.seed, mode: run.mode as 'tdm' | 'ffa', skin: run.skin, team: run.team as 0 | 1, weapon: run.weapon, log })
      .then((res): Settled => {
        if (!res.ok) {
          console.error(`[arena] ${r.id.slice(0, 8)} replay failed: ${res.error}`);
          return { ok: false, reason: 'the match could not be checked' };
        }
        const liq = res.kills * ARENA_RUN.LIQ_KILL + res.assists * ARENA_RUN.LIQ_ASSIST;
        const minted = store.arenaScore(r.id, res.steps, res.kills, res.assists, liq) ?? 0;
        console.log(`[arena] ${r.playerId.slice(0, 8)} ${r.id.slice(0, 8)}: ${res.steps} steps, ${res.kills} kills, ${res.assists} assists, ${minted} LIQ`);
        return { ok: true, kills: res.kills, assists: res.assists, liq: minted, steps: res.steps };
      })
      .finally(() => { setTimeout(() => live.delete(r.id), 60_000).unref(); });
    return r.settling;
  }
}
