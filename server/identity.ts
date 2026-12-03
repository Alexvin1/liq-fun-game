/**
 * Who a player is, established by asking Supabase rather than by believing
 * the browser.
 *
 * The client sends the access token it got when it signed in. The relay hands
 * that token straight back to Supabase and asks whose it is. A token the
 * browser made up does not survive that question.
 *
 * One HTTP call per session — a session is fourteen minutes, so the cost is
 * nothing. Verifying the JWT signature locally would save the round trip and
 * needs the project's JWT secret; that is an optimisation for when there is
 * traffic to optimise, and it trades a public key for a secret one.
 *
 * The anon key used here is public: it is the same value the browser ships.
 */
type Web3Claims = { address?: string; chain?: string };

export type Identity = {
  userId: string;
  /**
   * The wallet this account is, from `identities[].identity_data`.
   *
   * Read from Supabase's own record rather than believed from the browser:
   * this is the address a dollar has to arrive from, so it is exactly the
   * field a client would want to lie about. `null` only for an account made
   * before wallets were the only way in.
   */
  wallet: { address: string; chain: 'evm' | 'solana' } | null;
  /**
   * The door they came in by **first** — `google`, `email`, and whatever is
   * switched on later.
   *
   * Supabase reports it in `app_metadata.provider`, and that field is the
   * primary provider rather than the one used for this session: signing in by
   * email to an address that already has a Google account returns the same
   * user, still labelled `google`. Confirmed on the first real email sign-in —
   * one player, no duplicate, provider unchanged. `app_metadata.providers` is
   * the array of everything linked, if the per-session answer is ever wanted.
   *
   * First-arrival is the more useful number anyway: the question this exists
   * to settle is which door to offer, not which one a returning player happened
   * to use. It replaced the constant string `supabase`, which named the service
   * and not the method and so answered nothing.
   */
  provider: string;
};

/*
 * A token checked with Supabase is remembered until it expires, at most five
 * minutes — 13 Oct 2026. Every `/entries` and every `hello` asked Supabase
 * afresh, so a player reloading the title screen cost two round trips to it,
 * and a thousand players online would have been a steady stream against a
 * provider with rate limits. An access token cannot be withdrawn before it
 * expires anyway (signing out forgets it in the browser), so remembering a
 * yes changes nothing about who is let in. A no is never remembered.
 */
const verified = new Map<string, { id: Identity; until: number }>();
const refused = new Map<string, number>();
const TOKEN_TTL_MS = 5 * 60_000;
function expiryOf(token: string): number {
  try {
    const exp = (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { exp?: number }).exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch { return 0; }
}

export async function verifyToken(
  token: string,
  opts: { url?: string; anonKey?: string } = {},
): Promise<Identity | null> {
  const hit = verified.get(token);
  if (hit && hit.until > Date.now()) return hit.id;
  /*
   * Refusals are remembered too, for a minute, and anything not shaped like a
   * live JWT is refused without asking — 13 Oct 2026, from the security audit:
   * junk tokens were each a call to Supabase, and enough of them would get the
   * relay's address rate-limited there, locking every player out.
   */
  if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) || token.length > 4096) return null;
  const exp = expiryOf(token);
  if (exp && exp < Date.now()) return null;
  const no = refused.get(token);
  if (no && no > Date.now()) return null;
  const id = await verifyTokenNow(token, opts);
  if (!id) {
    if (refused.size > 10_000) refused.clear();
    refused.set(token, Date.now() + 60_000);
  }
  if (id) {
    const until = Math.min(Date.now() + TOKEN_TTL_MS, expiryOf(token) - 10_000);
    if (until > Date.now()) {
      if (verified.size > 10_000) for (const [k, v] of verified) if (v.until <= Date.now()) verified.delete(k);
      if (verified.size > 10_000) verified.clear();
      verified.set(token, { id, until });
    }
  }
  return id;
}

async function verifyTokenNow(
  token: string,
  opts: { url?: string; anonKey?: string } = {},
): Promise<Identity | null> {
  const base = (opts.url ?? process.env.SUPABASE_URL ?? '').replace(/\/+$/, '');
  const anon = opts.anonKey ?? process.env.SUPABASE_ANON_KEY ?? '';
  if (!base || !anon || !token) return null;
  try {
    const res = await fetch(`${base}/auth/v1/user`, {
      signal: AbortSignal.timeout(8_000),
      headers: { Authorization: `Bearer ${token}`, apikey: anon },
    });
    if (!res.ok) return null;
    const user = (await res.json()) as {
      id?: string;
      app_metadata?: { provider?: string };
      identities?: {
        identity_data?: Web3Claims & { custom_claims?: Web3Claims };
      }[];
    };
    if (!user.id) return null;
    let wallet: Identity['wallet'] = null;
    for (const id of user.identities ?? []) {
      /*
       * `custom_claims` is where a web3 identity keeps these, confirmed
       * against a real session rather than assumed. The bare fields are a
       * fallback: one `??` against a shape that is theirs to change.
       */
      const d = id.identity_data;
      const address = d?.custom_claims?.address ?? d?.address;
      if (typeof address !== 'string' || !address) continue;
      const chain = d?.custom_claims?.chain ?? d?.chain;
      wallet = { address, chain: chain === 'solana' ? 'solana' : 'evm' };
      break;
    }
    return {
      userId: user.id,
      wallet,
      // `unknown` rather than a guess: a wrong label in a table kept for
      // exactly one purpose is worse than an honest gap in it.
      provider: user.app_metadata?.provider ?? 'unknown',
    };
  } catch {
    // A network failure is not an identity. Treated as anonymous rather than
    // as authenticated, because the alternative is a leaderboard that trusts
    // whoever happens to be online when Supabase is not.
    return null;
  }
}
