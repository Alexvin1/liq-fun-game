/**
 * Watching for payments.
 *
 * Read-only, on purpose and permanently: every call here is a query. There is
 * no signing in this file, no key, and no way to move money — the server is
 * given an address and can only ever watch it. If a change to this file ever
 * needs a private key, the change is wrong.
 *
 * Two shapes, because the chains are two shapes. EVM has an event log we can
 * filter server-side in one call; Solana has a signature list per account that
 * has to be walked. Both end at the same `IncomingPayment`.
 */
import {
  type ChainKind, type ChainSpec, type IncomingPayment,
  TRANSFER_TOPIC, amountLabel, erc20BalanceOfData, paymentFromLog, topicFor,
} from './pay.ts';

/**
 * How far behind the head to stay.
 *
 * A reorganisation that unwinds a credited payment would be money we gave away
 * for a transfer that never happened. On an L2 at a dollar this is close to
 * paranoia, and it costs a few seconds, so it is cheap paranoia.
 */
const CONFIRMATIONS = 3;

/** Blocks per `eth_getLogs`. Public endpoints refuse very wide ranges. */
const EVM_CHUNK = 800;

/** A minimal JSON-RPC caller. `fetch` is built in; nothing else is needed. */
async function rpc(url: string, method: string, params: unknown[]): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    // A hung provider used to hold a watcher pass for undici's ~5 minutes.
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
  const j = await res.json() as { result?: unknown; error?: { message?: string } };
  if (j.error) throw new Error(`${method}: ${j.error.message ?? 'rpc error'}`);
  return j.result;
}

export async function evmHead(url: string): Promise<number> {
  return Number(BigInt(String(await rpc(url, 'eth_blockNumber', []))));
}

/**
 * How much USDC an address holds, in micro-USDC.
 *
 * **Asked here rather than in the browser**, for one reason that decides it:
 * the Solana endpoint carries an API key, and a key in the bundle is a key
 * given away. Doing both chains on this side also means one shape of answer
 * and one place where a failure becomes `null` rather than a zero — telling
 * somebody they hold nothing when we simply could not look is worse than
 * telling them nothing at all.
 *
 * `null` on any failure, deliberately. This decorates a payment screen; it
 * must never be the reason a payment cannot be made.
 */
/** Native balance — SOL in lamports, or wei — for the admin page's fee check. */
export async function nativeBalance(url: string, spec: ChainSpec, owner: string): Promise<number | null> {
  try {
    if (spec.kind === 'evm') return Number(BigInt(await rpc(url, 'eth_getBalance', [owner, 'latest']) as string));
    const r = await rpc(url, 'getBalance', [owner]) as { value?: number };
    return typeof r?.value === 'number' ? r.value : null;
  } catch {
    return null;
  }
}

export async function tokenBalance(
  url: string, spec: ChainSpec, owner: string,
): Promise<number | null> {
  try {
    if (spec.kind === 'evm') {
      const hex = await rpc(url, 'eth_call', [
        { to: spec.token, data: erc20BalanceOfData(owner) }, 'latest',
      ]) as string;
      if (!hex || hex === '0x') return 0;
      // Through BigInt: USDC has six decimals and a whale's balance would
      // round in a float long before it overflowed the word.
      return Number(BigInt(hex));
    }
    /*
     * Every token account the owner holds for this mint, summed. Usually one,
     * but nothing stops there being several and showing only the first would
     * understate what somebody can actually spend.
     */
    const r = await rpc(url, 'getTokenAccountsByOwner', [
      owner, { mint: spec.token }, { encoding: 'jsonParsed' },
    ]) as { value?: { account?: { data?: { parsed?: { info?: {
      tokenAmount?: { amount?: string } } } } } }[] };
    let total = 0;
    for (const a of r?.value ?? []) {
      total += Number(a.account?.data?.parsed?.info?.tokenAmount?.amount ?? 0);
    }
    return Number.isFinite(total) ? total : null;
  } catch {
    return null;
  }
}

/**
 * Every stablecoin transfer to `to` in a block range.
 *
 * The topic filter asks the node to do the work, and `paymentFromLog` checks
 * the answer anyway — a filter is a request for a favour, not a guarantee, and
 * this one decides who gets paid.
 */
export async function evmScan(
  url: string, spec: ChainSpec, to: string, fromBlock: number, toBlock: number,
): Promise<IncomingPayment[]> {
  const out: IncomingPayment[] = [];
  for (let start = fromBlock; start <= toBlock; start += EVM_CHUNK) {
    const end = Math.min(start + EVM_CHUNK - 1, toBlock);
    const logs = await rpc(url, 'eth_getLogs', [{
      address: spec.token,
      topics: [TRANSFER_TOPIC, null, topicFor(to)],
      fromBlock: `0x${start.toString(16)}`,
      toBlock: `0x${end.toString(16)}`,
    }]) as Parameters<typeof paymentFromLog>[2][];
    for (const log of logs ?? []) {
      const p = paymentFromLog(spec.id, to, log, spec.token);
      if (p) out.push(p);
    }
  }
  return out;
}

/**
 * The token account holding our USDC, asked of the node rather than derived.
 *
 * Deriving an associated token address locally needs program-address maths and
 * an on-curve check — real cryptography, and a dependency or a subtle bug. The
 * node already knows, and this is called once at startup.
 */
export async function solanaTokenAccount(
  url: string, owner: string, mint: string,
): Promise<string | null> {
  const r = await rpc(url, 'getTokenAccountsByOwner', [
    owner, { mint }, { encoding: 'jsonParsed' },
  ]) as { value?: { pubkey: string }[] };
  return r?.value?.[0]?.pubkey ?? null;
}

type SolanaTx = {
  meta?: {
    err?: unknown;
    preTokenBalances?: SolBalance[];
    postTokenBalances?: SolBalance[];
  } | null;
};
type SolBalance = {
  accountIndex?: number;
  mint?: string;
  owner?: string;
  uiTokenAmount?: { amount?: string };
};

/**
 * What a Solana transaction moved into our token account, and who sent it.
 *
 * Read from the balance deltas rather than by decoding instructions: a
 * transfer can arrive through any number of programs, and every one of them
 * has to end with our balance going up. The deltas are what actually happened.
 *
 * The payer is the owner of whichever USDC account went down by the most —
 * "the most" rather than "the only one" because a routed transfer can touch
 * several, and the largest is the one that funded it.
 */
export function paymentFromSolanaTx(
  chain: string, signature: string, tx: SolanaTx, ourAccountIndex: number, mint: string,
): IncomingPayment | null {
  const meta = tx.meta;
  if (!meta || meta.err) return null;
  const amountOf = (list: SolBalance[] | undefined, idx: number) => {
    const b = (list ?? []).find((x) => x.accountIndex === idx && x.mint === mint);
    return b ? Number(b.uiTokenAmount?.amount ?? '0') : 0;
  };
  const gained = amountOf(meta.postTokenBalances, ourAccountIndex)
    - amountOf(meta.preTokenBalances, ourAccountIndex);
  if (!Number.isFinite(gained) || gained <= 0) return null;

  let from = '';
  let worst = 0;
  for (const post of meta.postTokenBalances ?? []) {
    if (post.mint !== mint || post.accountIndex === ourAccountIndex) continue;
    const delta = Number(post.uiTokenAmount?.amount ?? '0')
      - amountOf(meta.preTokenBalances, post.accountIndex ?? -1);
    if (delta < worst) { worst = delta; from = post.owner ?? ''; }
  }

  return { chain, ref: signature, from, amount: gained, block: 0 };
}

/** Solana's own ceiling on one page of signatures. */
const SOL_PAGE = 1_000;

/**
 * Every signature touching our token account since `until`, **oldest first**.
 *
 * Paged, and that is the whole reason this is not two lines.
 * `getSignaturesForAddress` answers newest-first and stops at its limit, so one
 * call during a busy minute returns the newest page and silently omits
 * everything older. The first version took a page of fifty and then moved the
 * watermark past the lot, which loses every payment beyond the fiftieth —
 * permanently, and quietly. Fifty in eight seconds is a rate nothing here has
 * seen, but "drops money under load" is the wrong thing to leave in on the
 * grounds that the load is unlikely.
 *
 * `before` pages backwards from the last signature of the **raw** page, not of
 * the filtered one: a failed transaction still marks a position in the list,
 * and skipping it as a cursor would skip everything behind it.
 *
 * `cap` bounds one pass so a cold start against a busy account cannot spin.
 * What it does not reach is picked up next tick, because the watermark only
 * moves over work that was actually done.
 */
export async function solanaSignatures(
  url: string, account: string, until: string | null, cap = 10_000,
): Promise<string[]> {
  const out: string[] = [];
  let before: string | undefined;

  while (out.length < cap) {
    const params: Record<string, unknown> = { limit: SOL_PAGE };
    if (until) params.until = until;
    if (before) params.before = before;
    const page = await rpc(url, 'getSignaturesForAddress', [account, params]) as
      { signature: string; err: unknown }[] | null;
    const raw = page ?? [];
    if (!raw.length) break;
    for (const x of raw) if (!x.err) out.push(x.signature);
    if (raw.length < SOL_PAGE) break;
    before = raw[raw.length - 1].signature;
  }

  // The chain answers newest-first; the caller walks forward in time.
  return out.reverse();
}

export async function solanaTx(url: string, signature: string): Promise<{
  tx: SolanaTx; ourIndex: (account: string) => number;
} | null> {
  const r = await rpc(url, 'getTransaction', [
    signature,
    { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
  ]) as (SolanaTx & { transaction?: { message?: { accountKeys?: ({ pubkey?: string } | string)[] } } }) | null;
  if (!r) return null;
  const keys = r.transaction?.message?.accountKeys ?? [];
  return {
    tx: r,
    ourIndex: (account: string) => keys.findIndex(
      (k) => (typeof k === 'string' ? k : k?.pubkey) === account,
    ),
  };
}

export { CONFIRMATIONS };

// --- the loop ----------------------------------------------------------------

/** How often to look. Blocks are seconds; nobody is waiting on more than this. */
const POLL_MS = 8_000;

/** On a cold start, how far back to read rather than replaying a whole chain. */
const COLD_START_BLOCKS = 2_000;

export type PayStore = {
  recordPayment(p: { ref: string; chain: string; from: string; amount: number }): boolean;
  creditPayment(ref: string, playerId: string, micro?: number): boolean;
  playerByWallet(kind: ChainKind, address: string): string | null;
  watermark(chain: string): string | null;
  setWatermark(chain: string, value: string): void;
};

/**
 * Watch every configured chain and credit what arrives from a known address.
 *
 * A chain with no address configured is skipped entirely, which is what makes
 * paid entry an opt-in: with nothing set, this does nothing and the tournament
 * runs free exactly as it did.
 *
 * Errors are logged and the loop continues. An RPC that is down or rate-limited
 * must not take the relay with it — the payments are still on the chain, and
 * the watermark means the next successful pass picks up everything missed.
 */
export function startWatchers(
  store: PayStore,
  chains: readonly ChainSpec[],
  log: (msg: string) => void = console.log,
  /**
   * The address to watch, asked on every pass rather than read once — the
   * operator can change it from the admin page. A change resets that chain's
   * watermark, so the new address is read from its recent history rather than
   * from a point in the old one's.
   */
  addressOf: (spec: ChainSpec) => string = (spec) => process.env[spec.addressEnv] ?? '',
): () => void {
  const timers: NodeJS.Timeout[] = [];

  /**
   * Two ways a payment finds its owner, and the first one earns the second.
   *
   * **Every payment is recognised by its sender**, and that is only safe
   * because a wallet cannot be signed in with unless somebody controls it.
   * Supabase verified a signature over a message naming this account; the
   * address it named is what `bindWallet` recorded, and nobody else can have
   * produced it.
   *
   * That replaced a quoted odd amount, which existed for one reason: to
   * identify a payer we had no other way to name. It brought a fifteen-minute
   * clock, a pool of 9,801 amounts, and a heuristic that tried to guess from
   * transaction counts whether an address belonged to a person or to an
   * exchange — a guess that was wrong once, in production, and paid one
   * player's dollar to another. A signature cannot be produced for an
   * exchange's hot wallet, so the whole question is gone rather than
   * answered better.
   *
   * Anything else waits. A dollar from an address nobody has signed in with
   * belongs to nobody, and guessing would be how somebody's money reaches a
   * stranger.
   */
  const credit = async (p: IncomingPayment, spec: ChainSpec, _url: string) => {
    const isNew = store.recordPayment(p);
    const said = `${p.chain} ${amountLabel(p.amount)} USDC`;

    const owner = store.playerByWallet(spec.kind, p.from);
    if (owner && store.creditPayment(p.ref, owner)) {
      log(`[pay] ${said} from ${p.from} -> ${owner}`);
      return;
    }

    if (isNew) log(`[pay] ${said} unclaimed (${p.ref})`);
  };

  for (const spec of chains) {
    const url = process.env[spec.rpcEnv] ?? spec.defaultRpc;
    let to = '';
    /** Re-read the address; true when there is one to watch this pass. */
    const current = (): boolean => {
      const now = addressOf(spec).trim();
      if (now !== to) {
        if (to) {
          store.setWatermark(spec.id, '');
          log(`[pay] ${spec.label}: deposit address changed — reading from the new one`);
        }
        to = now;
        if (to) log(`[pay] watching ${spec.label} for ${spec.symbol} to ${to}`);
        onChange();
      }
      return !!to;
    };
    let onChange = () => {};

    if (spec.kind === 'evm') {
      let busy = false;
      const tick = async () => {
        if (busy || !current()) return;
        busy = true;
        try {
          const head = await evmHead(url);
          const safe = head - CONFIRMATIONS;
          const mark = Number(store.watermark(spec.id) ?? 0);
          const from = mark > 0 ? mark + 1 : Math.max(0, safe - COLD_START_BLOCKS);
          if (safe >= from) {
            for (const p of await evmScan(url, spec, to, from, safe)) await credit(p, spec, url);
            store.setWatermark(spec.id, String(safe));
          }
        } catch (e) {
          log(`[pay] ${spec.label}: ${(e as Error).message}`);
        } finally {
          busy = false;
        }
      };
      void tick();
      timers.push(setInterval(tick, POLL_MS));
    } else {
      let account: string | null = null;
      onChange = () => { account = null; };
      let busy = false;
      const tick = async () => {
        if (busy || !current()) return;
        busy = true;
        try {
          account ??= await solanaTokenAccount(url, to, spec.token);
          if (!account) {
            // No USDC account yet means nobody has ever sent us any. It is
            // created by the first transfer, so this resolves itself.
            log(`[pay] ${spec.label}: no USDC account for ${to} yet`);
            return;
          }
          const until = store.watermark(spec.id);
          /*
           * Already oldest-first and complete — see `solanaSignatures`.
           *
           * A cold start is bounded, for the reason `COLD_START_BLOCKS` bounds
           * the EVM one: with no watermark there is no floor, and every
           * signature costs a `getTransaction`. Pointed at an account with
           * history that is thousands of calls before the relay says anything.
           * Ours has none, so this only ever matters to whoever configures the
           * next address.
           */
          const sigs = await solanaSignatures(url, account, until, until ? 10_000 : 200);
          // The watermark moves one signature at a time, so a failure part way
          // through repeats only what it did not finish.
          for (const sig of sigs) {
            const got = await solanaTx(url, sig);
            // Not readable yet (not finalised, or the RPC hiccuped): stop here
            // and try again next pass. `continue` let the next signature move
            // the watermark past this one, losing a payment for good.
            if (!got) break;
            const idx = got.ourIndex(account);
            const p = paymentFromSolanaTx(spec.id, sig, got.tx, idx, spec.token);
            if (p) await credit(p, spec, url);
            store.setWatermark(spec.id, sig);
          }
        } catch (e) {
          log(`[pay] ${spec.label}: ${(e as Error).message}`);
        } finally {
          busy = false;
        }
      };
      void tick();
      timers.push(setInterval(tick, POLL_MS));
    }
  }

  return () => { for (const t of timers) clearInterval(t); };
}
