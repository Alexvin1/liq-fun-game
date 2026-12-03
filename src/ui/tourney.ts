import { payUrl, authHeaders } from './pay.ts';
import { TOURNEY } from '../tourney.ts';

/** Where a player stands against the two conditions, from the relay. */
export type TourneyStatus = {
  signedIn: boolean;
  threshold: number;
  friends: number;
  prize: string;
  /** Tickets that will ever exist, and how many are out. */
  cap: number;
  issued: number;
  code: string | null;
  coins: number;
  invited: number;
  qualified: number;
  ticket: { no: number; at: number } | null;
};

const bar = (): Omit<TourneyStatus, 'signedIn'> => ({
  threshold: TOURNEY.coins, friends: TOURNEY.friends, prize: TOURNEY.prize,
  cap: TOURNEY.tickets, issued: 0,
  code: null, coins: 0, invited: 0, qualified: 0, ticket: null,
});

/**
 * `null` means there is no relay to ask — a replay or a direct feed — and
 * the panel then shows the bar with nothing to measure against it.
 */
export async function fetchTourney(search = location.search): Promise<TourneyStatus | null> {
  const url = payUrl(search, '/tournament');
  if (!url) return null;
  const res = await fetch(url, { cache: 'no-store', headers: await authHeaders() });
  if (!res.ok) throw new Error(`the server answered ${res.status}`);
  const j = await res.json() as Partial<TourneyStatus>;
  return {
    ...bar(),
    signedIn: j.signedIn === true,
    threshold: Number(j.threshold ?? TOURNEY.coins),
    friends: Number(j.friends ?? TOURNEY.friends),
    prize: typeof j.prize === 'string' ? j.prize : TOURNEY.prize,
    cap: Number(j.cap ?? TOURNEY.tickets),
    issued: Number(j.issued ?? 0),
    code: typeof j.code === 'string' ? j.code : null,
    coins: Number(j.coins ?? 0),
    invited: Number(j.invited ?? 0),
    qualified: Number(j.qualified ?? 0),
    ticket: j.ticket && typeof j.ticket.no === 'number' ? { no: j.ticket.no, at: Number(j.ticket.at ?? 0) } : null,
  };
}

export async function claimTicket(search = location.search): Promise<
  { ok: true; no: number; at: number } | { ok: false; reason: string }
> {
  const url = payUrl(search, '/tournament/ticket');
  if (!url) return { ok: false, reason: 'no server to ask' };
  const res = await fetch(url, { method: 'POST', headers: await authHeaders() });
  if (!res.ok) return { ok: false, reason: `the server answered ${res.status}` };
  const j = await res.json() as { ok?: boolean; no?: number; at?: number; reason?: string };
  if (j.ok === true && typeof j.no === 'number') return { ok: true, no: j.no, at: Number(j.at ?? 0) };
  return { ok: false, reason: String(j.reason ?? 'refused') };
}
