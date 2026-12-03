/**
 * The two balances in the corners: USDC on the right, LIQ on the left.
 *
 * The relay's ledger is the only authority on both (see `server/ledger.ts`),
 * but it settles a couple of seconds behind the screen, and a balance that
 * moves two seconds after the coins land reads as broken. So the screen moves
 * first, on the engine's own signals, by exactly what the ledger will move it
 * by — and every word from the ledger replaces the guess with the truth. A
 * guess the ledger never confirms (a refused trade) is dropped the next time
 * the ledger speaks with nothing in flight.
 *
 * Shared through an external store so the two corners, the game and the menu
 * read one number — two copies of a balance under two rules is a balance that
 * disagrees with itself, which this project has already been bitten by once
 * with the coin total.
 */
import { authHeaders, payUrl } from './pay.ts';
import { session } from '../auth/supabase.ts';
import { storedInvite } from './invite.ts';

type Purse = {
  /** What the ledger last said, micro-USDC. `null` until it has said anything. */
  creditMicro: number | null;
  liq: number | null;
};

/*
 * The last balances the relay gave this account, kept in the browser and
 * shown the moment a page loads — 13 Oct 2026. Leaving COIN RUN reloads the
 * page, and until the relay answered both corners read empty (`0` and `—`)
 * and then jumped back. A display cache and nothing more: the relay is still
 * asked, and its answer replaces this the moment it lands.
 */
const CACHE_KEY = 'liq.purse';
function cached(): Purse {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as { userId?: string; creditMicro?: number; liq?: number } | null;
    const me = session()?.userId;
    if (c && me && c.userId === me && Number.isFinite(c.creditMicro) && Number.isFinite(c.liq)) {
      return { creditMicro: c.creditMicro!, liq: c.liq! };
    }
  } catch { /* private mode or junk */ }
  return { creditMicro: null, liq: null };
}
function remember(p: Purse) {
  const me = session()?.userId;
  if (!me || p.creditMicro === null || p.liq === null) return;
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ userId: me, creditMicro: p.creditMicro, liq: p.liq })); } catch { /* private mode */ }
}

let server: Purse = cached();
/**
 * Trades the screen has moved ahead of the ledger, oldest first. The ledger
 * settles in the same order the engine did, so its events pair off with these
 * from the front.
 */
type Ahead = { stakeMicro: number; ledgerOpened: boolean; payoutMicro: number; liq: number };
let ahead: Ahead[] = [];
/**
 * LIQ an arena COIN RUN has earned on screen and the relay has not yet minted —
 * 2 Nov 2026, reported as the corner standing still through a match. The relay
 * mints at the end, from its replay; the corner counts each kill as it lands,
 * and the relay's total replaces the guess when it says.
 */
let arenaAhead = 0;
/**
 * What an ARENA match paid this player, held back on screen until the lobby throws the coins — 14 Nov 2026, paid
 * matches: the relay credits the prize and mints the LIQ when the match settles, so its next answer already holds
 * them. The hold is subtracted from that answer (and only from one asked for after the hold was set, so a stale
 * figure is not made smaller), and released as the coins fly, so the corner counts up as they land.
 */
let hold = { micro: 0, liq: 0, at: 0, live: false };
let shown: Purse = server;
const subs = new Set<() => void>();

const publish = () => {
  let dc = 0; let dl = 0;
  for (const a of ahead) {
    if (!a.ledgerOpened) dc -= a.stakeMicro;
    dc += a.payoutMicro;
    dl += a.liq;
  }
  dl += arenaAhead;
  if (hold.live) { dc -= hold.micro; dl -= hold.liq; }
  shown = {
    creditMicro: server.creditMicro === null ? null : server.creditMicro + dc,
    liq: server.liq === null ? null : server.liq + dl,
  };
  for (const f of subs) f();
};

export const watchPurse = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const purse = (): Purse => shown;

/** The ledger's word, and which of the screen's guesses it now covers. */
export function fromLedger(
  p: { creditMicro: number; liq: number },
  settled: 'opened' | 'closed' | 'liquidated' | 'refused' | null,
) {
  server = { creditMicro: p.creditMicro, liq: p.liq };
  remember(server);
  if (settled === 'opened') {
    const a = ahead.find((x) => !x.ledgerOpened);
    if (a) a.ledgerOpened = true;
  } else if (settled === 'closed' || settled === 'liquidated') {
    const i = ahead.findIndex((x) => x.ledgerOpened);
    if (i >= 0) ahead.splice(i, 1);
  } else if (settled === 'refused') {
    // A trade the screen showed and the ledger did not take: undo it whole.
    const i = ahead.findIndex((x) => !x.ledgerOpened);
    if (i >= 0) ahead.splice(i, 1);
  }
  publish();
}

/** The engine opened a position on screen: the stake leaves now. */
export function aheadOpened(stakeMicro: number) {
  ahead.push({ stakeMicro, ledgerOpened: false, payoutMicro: 0, liq: 0 });
  publish();
}

/** The engine closed the newest position on screen: what it paid arrives now. */
export function aheadClosed(payoutMicro: number) {
  const a = ahead.at(-1);
  if (a) { a.payoutMicro = payoutMicro; publish(); }
}

/** A liquidation on screen: the LIQ arrives now. */
export function aheadLiquidated(liq: number) {
  const a = ahead.at(-1);
  if (a) { a.liq = liq; publish(); }
}

/** The ledger refused an open at the door: undo the newest unconfirmed trade. */
export function aheadRefused() {
  for (let i = ahead.length - 1; i >= 0; i--) {
    if (!ahead[i]!.ledgerOpened) { ahead.splice(i, 1); break; }
  }
  publish();
}

/** A kill or an assist in an arena COIN RUN: its LIQ shows now. */
export function arenaEarned(liq: number) {
  arenaAhead += liq;
  publish();
}

/** The relay settled the match: its LIQ total, when it gave one, replaces the guess. */
export function arenaSettled(liqTotal?: number) {
  arenaAhead = 0;
  if (Number.isFinite(liqTotal)) {
    server = { ...server, liq: liqTotal! };
    remember(server);
  }
  publish();
}

/** Hold a match's winnings off the corner until `releaseWinnings`; asks the relay for the balance that holds them. */
export function holdWinnings(micro: number, liq: number) {
  if (micro <= 0 && liq <= 0) return;
  hold = { micro: Math.max(0, micro), liq: Math.max(0, liq), at: Date.now(), live: false };
  publish();
  void (inflight ?? Promise.resolve()).then(() => refreshPurse({ force: true }));
}
/** Whether the relay's answer holding the winnings is in, so releasing them counts the corner up. */
export const winningsReady = () => hold.live || (!hold.micro && !hold.liq);
/** The coins are flying: the corner counts up to the relay's figure. */
export function releaseWinnings() {
  hold = { micro: 0, liq: 0, at: 0, live: false };
  publish();
}

/** Forget everything — signed out, or a different account. */
export function clearPurse() {
  server = { creditMicro: null, liq: null };
  try { localStorage.removeItem(CACHE_KEY); } catch { /* private mode */ }
  ahead = [];
  arenaAhead = 0;
  hold = { micro: 0, liq: 0, at: 0, live: false };
  publish();
}

/**
 * Ask the relay outright, for screens with no ledger socket — the title, or
 * after a deposit. Same endpoint the till always asked.
 */
/*
 * One request at a time, and none more often than every 15 s unless asked
 * for (`force`): the title screen, the corner and the menu each used to ask on
 * their own, and the corner asked again every time its menu opened — every
 * one a round trip to the relay and from there to Supabase. The deposit and
 * withdrawal windows, which are waiting for a balance to change, force it.
 */
let inflight: Promise<Purse | null> | null = null;
let lastAt = 0;
export function refreshPurse(opts: { force?: boolean } = {}): Promise<Purse | null> {
  if (inflight) return inflight;
  if (!opts.force && server.creditMicro !== null && Date.now() - lastAt < 15_000) return Promise.resolve(server);
  inflight = fetchPurse().finally(() => { inflight = null; lastAt = Date.now(); });
  return inflight;
}

async function fetchPurse(search = location.search): Promise<Purse | null> {
  const asked = Date.now();
  // The invite rides along so the relay can attribute it at sign-in.
  const invite = storedInvite();
  const url = payUrl(search, '/entries', invite ? { invite } : {});
  if (!url) return null;
  try {
    const res = await fetch(url, { headers: await authHeaders(), cache: 'no-store' });
    if (!res.ok) return null;
    const j = await res.json() as {
      creditMicro?: number; liq?: number; playerId?: string | null;
      rules?: { stakeMin?: number; stakeMax?: number; stakes: number[]; leverages: number[]; defaultLeverage: number; payoutCap: number | null };
    };
    if (j.rules && Array.isArray(j.rules.stakes)) { rules = j.rules; publish(); }
    if (!j.playerId) return null;
    server = { creditMicro: Number(j.creditMicro ?? 0), liq: Number(j.liq ?? 0) };
    remember(server);
    if (hold.at && asked >= hold.at) hold.live = true;
    publish();
    return server;
  } catch {
    return null;
  }
}

/** The operator's COIN RUN rules as the relay last said them, for the menu's line. */
let rules: { stakeMin?: number; stakeMax?: number; stakes: number[]; leverages: number[]; defaultLeverage: number; payoutCap: number | null } | null = null;
export const currentRules = () => rules;

/** `6.40`, the way the corner writes a balance. */
export const usdLabel = (micro: number) => (Math.floor(micro / 10_000) / 100).toFixed(2);
/** `12,300`, the way LIQ is written. */
export const liqLabel = (n: number) => Math.floor(n).toLocaleString('en-US');
