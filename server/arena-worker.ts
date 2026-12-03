/**
 * Replays a paid LIQ ARENA match off the relay's main thread — a ten-minute
 * match is about three seconds of simulation, and the main thread carries every
 * player's prices. Given the match as the relay started it (seed, mode, the
 * player's skin, side and gun) and the inputs the browser streamed, it steps the
 * same simulation the browser stepped and reports what the player scored.
 */
import { parentPort } from 'node:worker_threads';
import { createSim, step } from '../src/margincall/sim.ts';
import { decodeInputs } from '../src/margincall/inputlog.ts';
import type { SkinId } from '../src/trenches/sim.ts';
import type { WeaponId } from '../src/margincall/data.ts';

export type ReplayJob = {
  job: number; seed: number; mode: 'tdm' | 'ffa'; skin: string; team: 0 | 1; weapon: string; log: Uint8Array;
};
export type ReplayResult = { job: number; ok: true; steps: number; kills: number; assists: number } | { job: number; ok: false; error: string };

parentPort?.on('message', (j: ReplayJob) => {
  try {
    const inputs = decodeInputs(j.log);
    const sim = createSim(j.seed, j.skin as SkinId, j.team, j.weapon as WeaponId, j.mode, false);
    // As the browser plays a paid match: no dummies, and the clock alone ends it.
    sim.dummies = false;
    sim.scoreToWin = Infinity;
    let n = 0;
    for (const inp of inputs) {
      if (sim.over) break;
      step(sim, inp);
      n++;
    }
    const me = sim.actors[0]!;
    parentPort!.postMessage({ job: j.job, ok: true, steps: n, kills: me.kills, assists: me.assists } satisfies ReplayResult);
  } catch (e) {
    parentPort!.postMessage({ job: j.job, ok: false, error: String((e as Error)?.message ?? e) } satisfies ReplayResult);
  }
});
