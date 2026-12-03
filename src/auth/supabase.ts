/**
 * Sign-in against Supabase, without the SDK.
 *
 * **A wallet is the only way in.** The game is paid for in crypto and scored
 * in coins that will settle against a token, so every player needs a wallet
 * before they can do anything that is recorded — which made an email account
 * a second credential collected for no reason. Google and the emailed code are
 * gone, and with them the Resend account, the SPF and DKIM records, the
 * six-digit screen and the provider probe.
 *
 * Signing in *is* proving the wallet, so the old link-by-transfer step is gone
 * too: no quoted amount, no fifteen-minute clock, no exchange-address
 * heuristic. A signature costs no gas and moves nothing.
 *
 * Supabase verifies the signature itself — `grant_type=web3`, EIP-4361 for
 * Ethereum and the Solana version of the same message. That is why this stays
 * a hundred lines of `fetch` rather than becoming a crypto library: the parts
 * that would need `secp256k1` recovery all happen on their side.
 *
 * The URL and the anon key are **public**: they ship inside the browser bundle
 * by design and are safe in a repo. The `service_role` key is the one that
 * must never be here, and nothing in this file wants it.
 *
 * Only COIN RUN needs any of this. Free play never calls it.
 */
import { SOLANA_CHAIN_ID, STATEMENT, buildSiweMessage, siweNonce, type Chain } from './siwe.ts';
import type { Wallet } from './wallet.ts';

const URL_BASE = (import.meta.env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');
const ANON = import.meta.env.VITE_SUPABASE_ANON_KEY ?? '';

/** Whether sign-in is configured at all. Unconfigured is a normal state. */
export const authConfigured = Boolean(URL_BASE && ANON);

/**
 * Where the session is kept, and the version is how everyone is signed out.
 *
 * Bumping this orphans every stored session at once: nothing reads the old
 * key, so the next page load finds nobody signed in. It is the only lever we
 * have — a token lives in the player's own browser, and deleting the account
 * behind it needs Supabase's `service_role` key, which never comes near this
 * project.
 *
 * The previous key is removed on the way past rather than left to sit in
 * storage holding a token nobody will use again.
 */
const KEY = 'liq.session.v2';

try {
  localStorage.removeItem('liq.session');
} catch {
  /* private mode: there was nothing stored to clear */
}

export type AuthSession = {
  accessToken: string;
  refreshToken: string;
  /** Epoch ms. */
  expiresAt: number;
  userId: string;
  /**
   * The wallet this account *is*. There is no email any more — a web3 account
   * has none, by Supabase's own design — so this is what the corner shows and
   * what the leaderboard derives a handle from.
   */
  address: string | null;
  chain: Chain | null;
};

/*
 * Who is signed in is one fact, so it is kept in one place and subscribed to.
 *
 * Three components used to snapshot it into their own state at mount, which
 * meant three copies that could disagree — and they did: signing out from the
 * corner menu updated the menu and left the title screen believing somebody
 * was still there, so pressing COIN RUN skipped the sign-in gate and offered
 * to sell a run to nobody. The same shape `coins.ts` already uses, and for the
 * same reason.
 */
const listeners = new Set<() => void>();

export function watchSession(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => { listeners.delete(onChange); };
}

function store(s: AuthSession | null): void {
  try {
    if (s) localStorage.setItem(KEY, JSON.stringify(s));
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode — the session simply will not be remembered */
  }
  // Every mutation goes through here, so this is the one place that has to
  // announce — and `current` is always already set by the time it does.
  for (const f of [...listeners]) f();
}

function load(): AuthSession | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as AuthSession) : null;
  } catch {
    return null;
  }
}

let current: AuthSession | null = load();

/**
 * The wallet out of a Supabase user record.
 *
 * A web3 sign-in lands in `identities` as `web3:{chain}:{address}`, with the
 * address in `identity_data`. Read from there rather than remembered from the
 * button that was pressed: the server's copy is the one the relay will see,
 * and if the two ever disagree it is ours that is wrong.
 */
function walletOfUser(user: SupabaseUser | undefined): { address: string | null; chain: Chain | null } {
  for (const id of user?.identities ?? []) {
    const d = id.identity_data;
    // `custom_claims` is where a web3 identity actually puts it — read from a
    // real session rather than assumed. The bare field is kept as a fallback
    // because it costs one `??` and the shape is theirs to change.
    const address = d?.custom_claims?.address ?? d?.address;
    if (typeof address !== 'string' || !address) continue;
    const chain = d?.custom_claims?.chain ?? d?.chain;
    return { address, chain: chain === 'solana' ? 'solana' : 'ethereum' };
  }
  return { address: null, chain: null };
}

type Web3Claims = { address?: string; chain?: string };
type SupabaseUser = {
  id?: string;
  identities?: { identity_data?: Web3Claims & { custom_claims?: Web3Claims } }[];
};

function adopt(body: Record<string, unknown>): AuthSession {
  const user = body.user as SupabaseUser | undefined;
  const s: AuthSession = {
    accessToken: String(body.access_token),
    refreshToken: String(body.refresh_token),
    expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000,
    userId: String(user?.id ?? ''),
    ...walletOfUser(user),
  };
  current = s;
  store(s);
  return s;
}

/**
 * Sign in by signing a message. The whole of it.
 *
 * No gas, no transaction, no approval — the wallet is asked for a signature
 * over a sentence the player can read, and Supabase checks it. The chain the
 * wallet happens to be pointed at does not matter, so nobody is asked to
 * switch networks merely to log in.
 *
 * The nonce is ours rather than the server's: Supabase issues none and bounds
 * replay by the age of the message instead, which is why the project's
 * validity window is set to minutes rather than the default day.
 */
/**
 * Sign in with a message signed elsewhere — Phantom on a phone, by QR (see
 * `server/phantom.ts`). The relay ferried it; Supabase verifies it, exactly as
 * it verifies a signature from an extension in this page.
 */
export async function signInWithSignedMessage(message: string, signature: string): Promise<AuthSession> {
  return adopt(await post('token', { chain: 'solana', message, signature }, '?grant_type=web3'));
}

export async function signInWithWallet(wallet: Wallet): Promise<AuthSession> {
  const domain = location.host;
  const uri = `${location.origin}${location.pathname}`;
  const nonce = siweNonce((n) => crypto.getRandomValues(new Uint8Array(n)));
  const issuedAt = new Date().toISOString();
  const chainId = wallet.chain === 'solana'
    ? SOLANA_CHAIN_ID
    : String(await evmChainId(wallet));

  /*
   * `signIn` where the wallet offers it, because then the wallet chooses the
   * account and hands back the exact bytes it signed. The address in the
   * message cannot disagree with the one signing, which is the failure Phantom
   * refuses to even display. What we send on is what was signed, not what we
   * asked for — the wallet is allowed to have changed it, and Supabase has to
   * verify the same bytes.
   */
  if (wallet.signIn) {
    let out: Awaited<ReturnType<NonNullable<Wallet['signIn']>>> | null = null;
    try {
      out = await wallet.signIn({
        domain, uri, chainId, nonce, issuedAt,
        statement: STATEMENT, version: '1',
      });
    } catch (e) {
      // The player saying no is an answer. Anything else is a wallet whose
      // `signIn` did not work, and the two-step path below is still there.
      if (isRefusal(e)) throw e;
    }
    if (out) {
      return adopt(await post(
        'token',
        { chain: wallet.chain, message: out.message, signature: out.signature },
        '?grant_type=web3',
      ));
    }
  }

  const { address, sign } = await wallet.connect();
  const message = buildSiweMessage({
    chain: wallet.chain, domain, uri, address, nonce, issuedAt, chainId,
  });
  const signature = await sign(message);
  return adopt(await post('token', { chain: wallet.chain, message, signature }, '?grant_type=web3'));
}

/**
 * Which EVM network the wallet is on, for the message's `Chain ID` field.
 *
 * Informational — the signature is valid on any of them — but the standard
 * requires the field and a wallet may show it to the player, so it should say
 * something true. Falls back to Base if the wallet will not say.
 */
/** A wallet's "the player declined", by the EIP-1193 code or the words wallets use. */
function isRefusal(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  if (err?.code === 4001) return true;
  return /reject|declin|cancel|denied/i.test(String(err?.message ?? e));
}

async function evmChainId(wallet: Wallet): Promise<number> {
  try {
    const raw = await wallet.raw?.request({ method: 'eth_chainId' });
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 8453;
  } catch {
    return 8453;
  }
}

async function post(
  path: string,
  body: unknown,
  query = '',
): Promise<Record<string, unknown>> {
  const res = await fetch(`${URL_BASE}/auth/v1/${path}${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: ANON },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(json.msg ?? json.error_description ?? res.statusText));
  return json;
}

/**
 * Fill in who the token belongs to, when the stored session does not know.
 *
 * A wallet sign-in learns the id and the address from the same response that
 * carries the tokens, so this is normally a no-op — it survives for the
 * session restored from `localStorage` by an older build, and because asking
 * Supabase is the only way to learn them if it ever comes back empty.
 *
 * It is the same call the relay makes to verify the token, so nothing here is
 * trusted that the server would not check for itself.
 */
export async function ensureIdentity(): Promise<AuthSession | null> {
  if (!current) return null;
  if (current.userId && current.address) return current;
  /*
   * Through `accessToken()`, not the stored string: a token lasts an hour and
   * a browser left open outlives that easily. Asking with a stale one gets a
   * 403 and the corner stays stuck on "signed in" through every reload, which
   * looks exactly like the bug this function exists to fix.
   */
  const token = await accessToken();
  const s = current;
  if (!token || !s) return current;
  try {
    const res = await fetch(`${URL_BASE}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: ANON },
    });
    if (!res.ok) return s;
    const u = (await res.json()) as SupabaseUser;
    if (!u.id) return s;
    const w = walletOfUser(u);
    const filled: AuthSession = {
      ...s, userId: u.id,
      address: w.address ?? s.address,
      chain: w.chain ?? s.chain,
    };
    current = filled;
    store(filled);
    return filled;
  } catch {
    // Offline, or Supabase is down. The session still works for playing; the
    // corner just shows a dash until the next time this runs.
    return s;
  }
}

export function session(): AuthSession | null {
  return current;
}

export function signOut(): void {
  /*
   * The session is revoked at Supabase too, not only forgotten here — 13 Oct
   * 2026, from the audit: a refresh token copied out of this browser stayed
   * usable after signing out. Fire and forget; the local forget is what the
   * screen depends on, and it happens either way.
   */
  const token = current?.accessToken;
  if (token && URL_BASE && ANON) {
    void fetch(`${URL_BASE}/auth/v1/logout?scope=local`, {
      method: 'POST', headers: { apikey: ANON, Authorization: `Bearer ${token}` }, keepalive: true,
    }).catch(() => undefined);
  }
  current = null;
  store(null);
}

/**
 * The token to send with `hello`, refreshed if it is about to expire.
 *
 * A tournament runs fourteen minutes and a token lasts an hour, so this
 * almost never fires mid-session — but "almost never" is exactly when a
 * missing refresh would surface, so it is here rather than assumed away.
 */
export async function accessToken(): Promise<string | null> {
  if (!current) return null;
  if (current.expiresAt - Date.now() > 60_000) return current.accessToken;
  try {
    const body = await post('token?grant_type=refresh_token', {
      refresh_token: current.refreshToken,
    });
    return adopt(body).accessToken;
  } catch {
    signOut();
    return null;
  }
}
