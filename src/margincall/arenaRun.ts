/**
 * The browser's half of LIQ ARENA's COIN RUN — 2 Nov 2026, see `server/arena.ts`.
 * Start pays the dollar and brings back the relay's seed and side; the match
 * streams its inputs every `ARENA_RUN.LOG_CHUNK` steps; finish asks the relay to
 * replay it and answers with the LIQ it minted.
 */
import { authHeaders, payUrl } from '../ui/pay.ts';
import { encodeInputs, toBase64, type LogState } from './inputlog.ts';
import type { Input } from './sim.ts';

export type RunTicket = { id: string; seed: number; team: 0 | 1 };
export type RunResult = { ok: true; kills: number; assists: number; liq: number; liqTotal?: number } | { ok: false; reason: string };

async function post<T>(path: string, params: Record<string, string>, body?: unknown): Promise<T | { ok: false; reason: string }> {
  const url = payUrl(location.search, path, params);
  if (!url) return { ok: false, reason: 'no relay to play against' };
  try {
    const res = await fetch(url, {
      method: 'POST', cache: 'no-store',
      headers: { ...(await authHeaders()), ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await res.json().catch(() => null) as T | { ok: false; reason: string } | null;
    return j ?? { ok: false, reason: `the relay answered ${res.status}` };
  } catch {
    return { ok: false, reason: 'could not reach the relay' };
  }
}

export async function startRun(mode: 'tdm' | 'ffa', skin: string, weapon: string): Promise<{ ok: true; ticket: RunTicket } | { ok: false; reason: string }> {
  const r = await post<{ ok: true; id: string; seed: number; team: 0 | 1 }>('/arena/start', { mode, skin, weapon });
  return r.ok ? { ok: true, ticket: { id: r.id, seed: r.seed, team: r.team } } : r;
}

/**
 * The stream of a running match: `push` every input stepped, and it sends what
 * is unsent each `chunk` steps, one request at a time and in order. A request
 * that fails leaves its inputs unsent, to go with the next; `close` sends what
 * is left and settles.
 */
export function runStream(id: string, chunk: number) {
  const state: LogState = { yaw: 0, pitch: 0 };
  let unsent: Input[] = [];
  let sent = 0;
  let queue: Promise<unknown> = Promise.resolve();
  const send = () => {
    queue = queue.then(async () => {
      if (!unsent.length) return;
      const batch = unsent.slice(0, 3000);
      const next = { ...state };
      const data = toBase64(encodeInputs(batch, next));
      const r = await post<{ ok: true; steps: number }>('/arena/log', { id }, { from: sent, data });
      if (!r.ok) return;
      sent += batch.length;
      unsent = unsent.slice(batch.length);
      Object.assign(state, next);
    });
    return queue;
  };
  let since = 0;
  return {
    push(inp: Input) {
      unsent.push(inp);
      if (++since >= chunk) { since = 0; void send(); }
    },
    async close(): Promise<RunResult> {
      await send();
      if (unsent.length) await send();
      return post<{ ok: true; kills: number; assists: number; liq: number; liqTotal?: number }>('/arena/finish', { id });
    },
  };
}
