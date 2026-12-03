import type { Decision } from './score.ts';
import type { ClientMessage } from './protocol.ts';

/**
 * What the server keeps for one run of the game.
 *
 * Decisions and an origin — never a balance. A balance is a claim and a
 * browser can claim anything; these are enough to rebuild it against the
 * server's own tape, and `scoreSession` does exactly that.
 *
 * `arrivedAt` is recorded next to the player's own `t` and is not used for
 * anything yet. It is here because the tolerance for "is this timestamp
 * plausible?" has to be measured before it can be set, and this is the data
 * that measures it: the spread between when a player says they acted and when
 * the message actually landed.
 */
export type Session = {
  id: string;
  /** Exchange time of the oldest tick this session will be scored from. */
  from: number;
  /** Round one opens on the first tick at or after this, or the first tick if null. */
  startAt: number | null;
  openedAt: number;
  decisions: (Decision & { seq: number; arrivedAt: number })[];
  closedAt: number | null;
};

export type AcceptResult = { ok: true } | { ok: false; reason: string };

/** A decision is refused before it ever reaches the engine, for these reasons. */
export function acceptDecision(
  session: Session,
  msg: Extract<ClientMessage, { type: 'decision' }>,
  arrivedAt: number,
): AcceptResult {
  if (session.closedAt !== null) return { ok: false, reason: 'session closed' };
  if (!Number.isFinite(msg.t)) return { ok: false, reason: 'bad time' };
  if (!Number.isInteger(msg.seq) || msg.seq < 0) return { ok: false, reason: 'bad seq' };
  // A resend after a reconnect is expected and must not be counted twice; a
  // second *different* decision on the same seq is a client bug or an attack,
  // and either way the first one stands.
  if (session.decisions.some((d) => d.seq === msg.seq)) return { ok: false, reason: 'duplicate' };
  if (msg.t < session.from) return { ok: false, reason: 'before the session' };
  if (msg.kind === 'open' && msg.dir !== 1 && msg.dir !== -1) {
    return { ok: false, reason: 'bad direction' };
  }

  const decision = msg.kind === 'open'
    ? { t: msg.t, kind: 'open' as const, dir: msg.dir as 1 | -1 }
    : { t: msg.t, kind: 'stop' as const };
  session.decisions.push({ ...decision, seq: msg.seq, arrivedAt });
  return { ok: true };
}

/** The decisions in the shape the scorer wants, without the transport fields. */
export function decisionsOf(session: Session): Decision[] {
  return session.decisions.map(({ seq: _seq, arrivedAt: _a, ...d }) => d);
}

export function createSession(id: string, from: number, now: number): Session {
  return { id, from, startAt: null, openedAt: now, decisions: [], closedAt: null };
}

/**
 * How far past the origin a client may place round one.
 *
 * The count is five seconds and the first live tick arrives a second or three
 * after the screen, so an honest `at` lands within about five seconds of the
 * origin. Ten leaves room for a slow socket without letting anybody choose a
 * start with much hindsight — and a start time sets round boundaries, never
 * an entry, so what hindsight buys here is small to begin with.
 */
export const START_WINDOW_MS = 10_000;

/** Round one's start, once per session, before any decision and near the origin. */
export function acceptStart(session: Session, at: number): AcceptResult {
  if (session.closedAt !== null) return { ok: false, reason: 'session closed' };
  if (!Number.isFinite(at)) return { ok: false, reason: 'bad time' };
  if (session.startAt !== null) return { ok: false, reason: 'already started' };
  if (session.decisions.length > 0) return { ok: false, reason: 'after a decision' };
  if (at < session.from) return { ok: false, reason: 'before the session' };
  if (at > session.from + START_WINDOW_MS) return { ok: false, reason: 'too late' };
  session.startAt = at;
  return { ok: true };
}
