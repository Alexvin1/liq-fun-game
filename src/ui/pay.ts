import { accessToken } from '../auth/supabase.ts';
import { parseFeedMode, parseGameCoin } from './useGame.ts';

/**
 * Paying to enter, from the browser's side.
 *
 * Nothing here touches a wallet, signs anything, or knows a key. The player
 * pays from whatever wallet or exchange they already use; this only asks the
 * server what is owed, where to send it, and — once — which transfer was
 * theirs.
 */

export type PayChain = {
  id: string;
  label: string;
  kind: 'evm' | 'solana';
  /** Where the money goes. */
  address: string;
  /** The stablecoin contract, or the SPL mint on Solana. */
  token: string;
  /**
   * What that token is called on this chain — `USDC` everywhere except
   * Robinhood Chain, which has no USDC at all and carries USDG instead.
   *
   * Sent by the relay rather than looked up here: the row names what the
   * balance counted, and a second list in the browser is how a screen comes to
   * name a token the watcher is not reading.
   */
  symbol: string;
  /** Decimal chain id, EVM only, for asking a wallet to switch before sending. */
  evmChainId?: number;
};

export type Entries = {
  /** False when no address is configured: COIN RUN is free and this is off. */
  paidEntry: boolean;
  /** Whole runs the player can start. */
  runs: number;
  creditMicro: number;
  priceMicro: number;
  chains: PayChain[];
  /**
   * Whether the relay credits a payment that landed *before* its sender signed
   * in, when that sender does. Only then may the browser send the signature
   * and the transfer back to back — against a relay that does not say this,
   * the two must stay in order or a dollar arrives from a wallet nobody has
   * claimed. Strictly `true`, never truthy: the server deciding, as it does
   * for everything else about money.
   */
  claimsOnBind: boolean;
  /** What withdrawing allows, or null when no hot-wallet key is installed. */
  withdraw: { chains: string[]; minMicro: number; maxMicro: number; leftMicro: number } | null;
  /**
   * The exact amount to send, in micro-USDC, held for this player for a
   * quarter of an hour.
   *
   * It is what identifies their payment — a transfer of exactly this is theirs
   * by arithmetic, whoever sent it. Slightly under the price rather than over,
   * because the screen asks people to pay from their own wallet where there is
   * no minimum, so the odd tail can come off the dollar instead of being added
   * to it.
   *
   * `null` when every amount is spoken for, or when they already have a run in
   * hand. The screen then asks for the plain price and falls back to a hash.
   */
  askMicro: number | null;
  /**
   * How long the screen may keep offering that amount before the server quotes
   * a fresh one. The old amount stays bound to this player either way — the
   * deadline is about the number on screen going stale, not about the money.
   */
  askLeftMs: number;
  /**
   * The wallet this player has linked, if they have. Its presence is what
   * turns the screen from "link your wallet" into "send a dollar from it",
   * and naming it matters: sending from a different one would not be
   * recognised.
   */
  linked: string | null;
};

/**
 * Where to ask. Derived from the feed, exactly as the leaderboard's is — the
 * relay serves both, and a second setting would only be a way for the two to
 * disagree. `null` means no relay, so nothing is being charged for.
 */
/**
 * The relay's address for one endpoint, with its parameters already on it.
 *
 * **The parameters go through here rather than being appended by the caller**,
 * and that is not tidiness. This function has set `coin` since the test room
 * existed, so every caller that wrote `` `${url}?chain=…` `` produced a second
 * `?` — `/balance?coin=LIT?chain=arbitrum&address=0x…`, in which `coin` is the
 * string `LIT?chain=arbitrum` and `chain` and `address` do not exist at all.
 *
 * The relay answered `{"micro":null}` to every such ask, so **the payment
 * screen had never once shown a balance**, every row sat below the price and
 * disabled, and the panel read `Not enough for a run` whatever the wallet
 * held. It shipped because this screen cannot be opened without a wallet; it
 * was found within a minute of a stub that opens it.
 *
 * Three call sites had it — `/balance`, `/claim`, `/solana-tx`. Taking the
 * parameters as an argument is what makes a fourth impossible.
 */
export function payUrl(
  search: string, path: string, params: Record<string, string> = {},
): string | null {
  const mode = parseFeedMode(search);
  if (mode.kind !== 'relay') return null;
  try {
    const u = new URL(path, mode.url.replace(/^ws/, 'http'));
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    /*
     * Which room the answer is about. A test room is free, and the relay is
     * the one that decides that — asking without saying where we are going got
     * the same answer everywhere, which would have put a payment screen in
     * front of a run the relay then refuses to charge for.
     */
    u.searchParams.set('coin', parseGameCoin(search));
    return u.toString();
  } catch {
    return null;
  }
}

export const authHeaders = async (): Promise<Record<string, string>> => {
  const t = await accessToken();
  return t ? { authorization: `Bearer ${t}` } : {};
};
const auth = async (): Promise<Record<string, string>> => {
  const t = await accessToken();
  return t ? { authorization: `Bearer ${t}` } : {};
};

/**
 * What this player owes and where to send it.
 *
 * **Three answers, not two.** `off` means nothing is being charged for — no
 * relay, or no address configured — and the tournament is free. `error` means
 * we do not know, and the two must not be confused: the first version returned
 * `null` for both, the caller read `null` as free, and a browser that could
 * not reach the endpoint was waved straight into a paid tournament. Which is
 * what happened, and the comment sitting here at the time said not to do it.
 */
export type EntriesResult =
  | { kind: 'off' }
  | { kind: 'ok'; entries: Entries }
  | { kind: 'error'; reason: string };

export async function fetchEntries(search = location.search): Promise<EntriesResult> {
  const url = payUrl(search, '/entries');
  if (!url) return { kind: 'off' };
  try {
    const res = await fetch(url, { cache: 'no-store', headers: await auth() });
    if (!res.ok) return { kind: 'error', reason: `the server answered ${res.status}` };
    const j = await res.json() as Partial<Entries>;
    if (typeof j.paidEntry !== 'boolean') return { kind: 'error', reason: 'unexpected answer' };
    if (!j.paidEntry) return { kind: 'off' };
    return {
      kind: 'ok',
      entries: {
        paidEntry: true,
        runs: Number(j.runs ?? 0),
        creditMicro: Number(j.creditMicro ?? 0),
        priceMicro: Number(j.priceMicro ?? 1_000_000),
        claimsOnBind: j.claimsOnBind === true,
        withdraw: j.withdraw && Array.isArray(j.withdraw.chains) ? {
          chains: j.withdraw.chains.map(String),
          minMicro: Number(j.withdraw.minMicro), maxMicro: Number(j.withdraw.maxMicro),
          leftMicro: Number(j.withdraw.leftMicro),
        } : null,
        chains: Array.isArray(j.chains) ? j.chains : [],
        askMicro: typeof j.askMicro === 'number' ? j.askMicro : null,
        askLeftMs: Number(j.askLeftMs ?? 0),
        linked: typeof j.linked === 'string' ? j.linked : null,
      },
    };
  } catch (e) {
    return { kind: 'error', reason: e instanceof Error ? e.message : 'could not reach the server' };
  }
}

/** Ask the relay to send credit back out to the signed-in wallet. */
export async function requestWithdrawal(chain: string, amountMicro: number, search = location.search):
  Promise<{ ok: true; id: number; creditMicro: number } | { ok: false; reason: string }> {
  const url = payUrl(search, '/withdraw', { chain, amount: String(Math.trunc(amountMicro)) });
  if (!url) return { ok: false, reason: 'not connected to the server' };
  try {
    const res = await fetch(url, { method: 'POST', headers: await auth() });
    const j = await res.json() as { ok?: boolean; id?: number; creditMicro?: number; reason?: string };
    return j.ok ? { ok: true, id: Number(j.id), creditMicro: Number(j.creditMicro ?? 0) }
      : { ok: false, reason: j.reason ?? `the server answered ${res.status}` };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'could not reach the server' };
  }
}

/** The player's recent withdrawals, newest first. */
export async function fetchWithdrawals(search = location.search): Promise<
  { id: number; chain: string; amountMicro: number; status: string; ref: string | null }[] | null> {
  const url = payUrl(search, '/withdrawals');
  if (!url) return null;
  try {
    const res = await fetch(url, { headers: await auth(), cache: 'no-store' });
    if (!res.ok) return null;
    const j = await res.json() as { items?: { id: number; chain: string; amountMicro: number; status: string; ref: string | null }[] };
    return j.items ?? null;
  } catch {
    return null;
  }
}

/**
 * Claim a transfer by its reference — a transaction hash, or a Solana
 * signature.
 *
 * Once. After this the address is remembered and the next payment credits
 * itself, so the field is a first-time step rather than a toll.
 */
export async function claimPayment(ref: string, search = location.search): Promise<
  { ok: true; runs: number } | { ok: false; reason: string }
> {
  const url = payUrl(search, '/claim', { ref: ref.trim() });
  if (!url) return { ok: false, reason: 'nothing is being charged for here' };
  try {
    const res = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      headers: await auth(),
    });
    const j = await res.json() as { ok?: boolean; runs?: number; reason?: string };
    if (res.ok && j.ok) return { ok: true, runs: Number(j.runs ?? 0) };
    return { ok: false, reason: j.reason ?? `the server answered ${res.status}` };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'could not reach the server' };
  }
}

/**
 * What the wallet holds, in micro-USDC, asked of the relay.
 *
 * Not asked of a chain directly: the Solana endpoint carries an API key, and a
 * key in the bundle is a key given away. `null` means we could not tell, which
 * the screen must show as nothing rather than as zero — "you have no money" is
 * a bad thing to say to somebody who has some.
 */
export async function fetchBalance(
  chain: string, address: string, search = location.search,
): Promise<number | null> {
  if (!address) return null;
  const url = payUrl(search, '/balance', { chain, address });
  if (!url) return null;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const j = await res.json() as { micro?: number | null };
    return typeof j.micro === 'number' ? j.micro : null;
  } catch {
    return null;
  }
}

/**
 * The unsigned USDC transfer for a Solana wallet to sign, built by the relay.
 *
 * Composed there rather than here because deriving token accounts and laying
 * out a transaction needs a library, and a library in the bundle is hundreds
 * of kilobytes a player pays for. It comes back with no signatures on it —
 * the wallet adds the only one, and the fee payer is the player.
 *
 * `null` when the chain could not be reached, so the screen can say so instead
 * of offering a button that cannot work.
 */
export async function fetchSolanaTx(
  payer: string, search = location.search, amountMicro?: number,
): Promise<string | null> {
  const url = payUrl(search, '/solana-tx', {
    payer, ...(amountMicro ? { amount: String(Math.trunc(amountMicro)) } : {}),
  });
  if (!url || !payer) return null;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) return null;
    const j = await res.json() as { tx?: string | null };
    return typeof j.tx === 'string' ? j.tx : null;
  } catch {
    return null;
  }
}

/** `12.50`, the way a balance is written — two decimals, always. */
/*
 * A wallet's holding, to the cent and rounded *down* — 13 Oct 2026. It
 * rounded to nearest, so 13.0059 read `13.01`: a figure the player could not
 * send, beside a MAX that gave 13.00. What is shown can always be spent.
 */
export const balanceLabel = (micro: number) =>
  (Math.floor(micro / 10_000) / 100).toLocaleString('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  });

/**
 * An amount as exactly as USDC carries it — six decimals — with trailing
 * zeroes dropped and never fewer than two: `13.0059`, `25.00`. For the figure
 * a button names, so it never rounds an amount into something else.
 */
export const exactAmount = (micro: number): string => {
  const s = (Math.max(0, Math.floor(micro)) / 1e6).toFixed(6).replace(/0+$/, '');
  const [i, f = ''] = s.split('.');
  return `${i}.${f.padEnd(2, '0')}`;
};

/** `1` rather than `1.000000` — the price, written the way a person says it. */
export const priceLabel = (micro: number) =>
  (micro / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 6 });

/*
 * The quoted amount is formatted by the server's own function rather than a
 * copy of it. A second implementation is how the number a player is told and
 * the number the relay logs quietly come to disagree — and this one is
 * imported here rather than the other way about because `src/ui/pay.ts` also
 * pulls in `supabase.ts`, which reads `import.meta.env` and cannot be loaded
 * by a test at all.
 */
export { amountLabel as askLabel } from '../../server/pay.ts';

/**
 * A holding to the cent, rounded down, as MAX puts it in the field — 14 Oct
 * 2026, on the owner's call: `3.56` rather than `3.566554`. Down, so MAX is
 * always a sum the wallet can send.
 */
export const centsAmount = (micro: number): string => (Math.floor(Math.max(0, micro) / 10_000) / 100).toFixed(2);

/** What the amount field accepts: digits and one point, at most two decimals. */
export const cleanAmount = (v: string): string =>
  v.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').replace(/^(\d*\.\d{0,2}).*$/, '$1');
