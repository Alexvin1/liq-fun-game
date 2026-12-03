/**
 * Withdrawals: credit back out to the player's own wallet — 12 Oct 2026.
 *
 * **This is the code that crosses the line CLAUDE.md drew around the relay:**
 * "the game never holds a spending key, and never sends money out". It was
 * moved on the owner's call, with the real-money COIN RUN. What keeps it
 * narrow:
 *
 * - **Off unless keys are installed.** `WITHDRAW_KEY_SOL` (a Solana secret, as
 *   the JSON array the Solana CLI writes or as base58) and `WITHDRAW_KEY_EVM`
 *   (a hex private key) are read from the relay's environment. Without one,
 *   that family's withdrawals do not exist. The keys are the owner's to make
 *   and to install; nothing in this project generates or logs them.
 * - **Only to the wallet the player signed in with.** The destination is the
 *   address Supabase verified, never a field in the request — a stolen session
 *   cannot send the money anywhere but back to its owner.
 * - **Limits before anything moves**, per player and for the whole relay, per
 *   rolling day (`requestWithdrawal`), from `WITHDRAW_*_MICRO`.
 * - **A refund only when the send provably never reached the chain.** Anything
 *   ambiguous — broadcast but unconfirmed, a relay that stopped mid-send — is
 *   `unknown` and waits for a human, because refunding money that did leave
 *   would pay it twice.
 *
 * The hot wallet should hold only what the day's withdrawals need. It is a key
 * on a $14 VM.
 */
import {
  Connection, Keypair, PublicKey, Transaction,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import { createPublicClient, createWalletClient, defineChain, http, parseAbi, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { CHAINS, type ChainSpec } from './pay.ts';
import { depositAddressOf, settings } from './settings.ts';
import { nativeBalance, tokenBalance } from './chain.ts';
import { b58encode } from './phantom.ts';

/** The limits now live in the operator's settings; the old env vars seed them. */
export const limits = () => settings().withdraw;

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Decode(s: string): Uint8Array {
  const bytes: number[] = [];
  for (const ch of s) {
    let carry = B58.indexOf(ch);
    if (carry < 0) throw new Error('not base58');
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i]! * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of s) { if (ch === '1') bytes.push(0); else break; }
  return Uint8Array.from(bytes.reverse());
}

function solanaKey(): Keypair | null {
  const raw = (process.env.WITHDRAW_KEY_SOL ?? '').trim();
  if (!raw) return null;
  try {
    const bytes = raw.startsWith('[') ? Uint8Array.from(JSON.parse(raw) as number[]) : base58Decode(raw);
    return Keypair.fromSecretKey(bytes);
  } catch {
    console.error('[withdraw] WITHDRAW_KEY_SOL is set but is not a Solana secret key — Solana withdrawals off');
    return null;
  }
}

function evmKey(): Hex | null {
  const raw = (process.env.WITHDRAW_KEY_EVM ?? '').trim();
  if (!raw) return null;
  const hex = (raw.startsWith('0x') ? raw : `0x${raw}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) {
    console.error('[withdraw] WITHDRAW_KEY_EVM is set but is not a private key — EVM withdrawals off');
    return null;
  }
  return hex;
}

const SOL = solanaKey();
const EVM = evmKey();

/** Families with a hot-wallet key installed. Fixed for the life of the process. */
export const KEYED = { solana: !!SOL, evm: !!EVM };
console.log(KEYED.solana || KEYED.evm
  ? `[withdraw] hot-wallet key installed for ${[KEYED.solana && 'Solana', KEYED.evm && 'EVM'].filter(Boolean).join(' and ')}`
  : '[withdraw] no hot-wallet key installed — withdrawals off');

/**
 * The chains a withdrawal can go out on right now: switched on by the
 * operator, offered for money, with a key for the family and a deposit
 * address (a network we do not take money on is not one we pay out on).
 */
export function withdrawChains(): ChainSpec[] {
  const s = settings();
  if (!s.withdraw.enabled) return [];
  return CHAINS.filter((c) => s.payChains.includes(c.id)
    && (c.kind === 'solana' ? KEYED.solana : KEYED.evm)
    && !!depositAddressOf(c.id));
}

/** Gas the payout wallet must keep to send at all: 0.003 SOL, or 0.0001 ETH. */
export const MIN_GAS = { solana: 3_000_000, evm: 100_000_000_000_000 };

/**
 * What the payout wallet can pay right now on a chain: its stablecoin, and
 * whether it has the gas to send. Asked of the chain, cached for 15 s so a
 * burst of requests is one RPC call. `null` fields mean the chain did not
 * answer, which the caller treats as "cannot tell" rather than as empty.
 */
const capCache = new Map<string, { at: number; micro: number | null; gas: number | null }>();
export async function payoutCapacity(chain: ChainSpec): Promise<{ micro: number | null; gas: number | null; gasOk: boolean | null }> {
  const hot = hotAddress(chain.kind);
  if (!hot) return { micro: 0, gas: 0, gasOk: false };
  const hit = capCache.get(chain.id);
  let v = hit && Date.now() - hit.at < 15_000 ? hit : null;
  if (!v) {
    const url = rpcOf(chain);
    const [micro, gas] = await Promise.all([tokenBalance(url, chain, hot), nativeBalance(url, chain, hot)]);
    v = { at: Date.now(), micro, gas };
    capCache.set(chain.id, v);
  }
  return { micro: v.micro, gas: v.gas, gasOk: v.gas === null ? null : v.gas >= MIN_GAS[chain.kind] };
}
/**
 * Whether the payout wallet can take another withdrawal of `want`, counting
 * what is already queued. A chain that did not answer (`null`) is not a
 * refusal — the sender checks again before sending.
 */
export function payable(cap: { micro: number | null; gasOk: boolean | null }, owed: number, want: number): boolean {
  if (cap.gasOk === false) return false;
  return cap.micro === null || cap.micro - owed >= want;
}

/** Forget the cached capacity — after a send, so the next check sees the new balance. */
export const forgetCapacity = (chainId: string) => capCache.delete(chainId);

/** The hot wallet's public address per family, for the admin page — never the key. */
export const hotAddress = (kind: 'solana' | 'evm'): string | null =>
  kind === 'solana' ? SOL?.publicKey.toBase58() ?? null : EVM ? privateKeyToAccount(EVM).address : null;

const rpcOf = (c: ChainSpec) => process.env[c.rpcEnv] ?? c.defaultRpc;
const ERC20 = parseAbi(['function transfer(address to, uint256 amount) returns (bool)']);

/** Thrown when the send provably never reached the chain: safe to refund. */
export class NotSent extends Error {}

/**
 * Send it, and say how it ended. Throws `NotSent` for a failure before
 * broadcast; returns `{ ref, confirmed: false }` when it went out but was not
 * confirmed in time — the caller marks that `unknown` and does not refund.
 */
export async function sendWithdrawal(
  chain: ChainSpec, to: string, amountMicro: number,
  onSent: (ref: string) => void,
): Promise<{ ref: string; confirmed: boolean; failedOnChain?: boolean }> {
  if (chain.kind === 'solana') {
    if (!SOL) throw new NotSent('no Solana key');
    const conn = new Connection(rpcOf(chain), 'confirmed');
    const mint = new PublicKey(chain.token);
    let owner: PublicKey;
    try { owner = new PublicKey(to); } catch { throw new NotSent('bad destination'); }
    const fromAta = getAssociatedTokenAddressSync(mint, SOL.publicKey);
    const toAta = getAssociatedTokenAddressSync(mint, owner);
    /*
     * The hot wallet checked first, so an empty one says so in words — the
     * first live withdrawal failed with Solana's own "Attempt to debit an
     * account but found no record of a prior credit", which is the fee payer
     * holding no SOL, and nobody reading it would guess that.
     */
    const lamports = await conn.getBalance(SOL.publicKey).catch(() => null);
    if (lamports !== null && lamports < 3_000_000) {
      throw new NotSent(`payout wallet needs SOL for fees (holds ${(lamports / 1e9).toFixed(4)} SOL)`);
    }
    const held = await conn.getTokenAccountBalance(fromAta).then((r) => Number(r.value.amount)).catch(() => 0);
    if (held < amountMicro) {
      throw new NotSent(`payout wallet holds ${(held / 1e6).toFixed(2)} USDC, less than the ${(amountMicro / 1e6).toFixed(2)} asked`);
    }
    let ref: string;
    try {
      const tx = new Transaction().add(
        // Idempotent: creates the player's token account if they never held
        // USDC there, does nothing if they did. The hot wallet pays its rent.
        createAssociatedTokenAccountIdempotentInstruction(SOL.publicKey, toAta, owner, mint),
        createTransferCheckedInstruction(fromAta, mint, toAta, SOL.publicKey, BigInt(amountMicro), 6),
      );
      const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash('confirmed');
      tx.recentBlockhash = blockhash;
      tx.feePayer = SOL.publicKey;
      tx.sign(SOL);
      /*
       * The signature is the transaction's id, known before it is sent: it is
       * recorded first, and only then is the transaction broadcast — 13 Oct
       * 2026, from the security audit. A timeout or a dropped connection after
       * the RPC had already forwarded it used to count as "never sent" and
       * refund the player, while the transfer landed anyway: paid twice.
       * Only a preflight rejection — simulation failed, blockhash unknown — is
       * provably before broadcast. Anything else is `unknown`, for a person.
       */
      ref = b58encode(tx.signature!);
      onSent(ref);
      try {
        await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: 'confirmed' });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (/simulation failed|preflight|blockhash not found|insufficient/i.test(msg)) throw new NotSent(msg.split('\n')[0]!);
        return { ref, confirmed: false };
      }
      try {
        const r = await conn.confirmTransaction({ signature: ref, blockhash, lastValidBlockHeight }, 'confirmed');
        // Landed and failed: a failed transaction moves no tokens, so this is
        // as safe to refund as a send that never left.
        if (r.value.err) return { ref, confirmed: false, failedOnChain: true };
        return { ref, confirmed: true };
      } catch {
        return { ref, confirmed: false };
      }
    } catch (e) {
      if (e instanceof NotSent) throw e;
      // Before the signature existed: building or signing failed, so nothing
      // can have been sent.
      if (!ref!) throw new NotSent(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }

  if (!EVM || !chain.evmChainId) throw new NotSent('no EVM key');
  if (!/^0x[0-9a-fA-F]{40}$/.test(to)) throw new NotSent('bad destination');
  const net = defineChain({
    id: chain.evmChainId, name: chain.label,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcOf(chain)] } },
  });
  const account = privateKeyToAccount(EVM);
  const pub = createPublicClient({ chain: net, transport: http(rpcOf(chain)) });
  const wallet = createWalletClient({ account, chain: net, transport: http(rpcOf(chain)) });
  let hash: Hex;
  let simulated = false;
  try {
    // Simulated first: an insufficient balance or a reverting call is caught
    // here, before anything is broadcast.
    const { request } = await pub.simulateContract({
      account, address: chain.token as Hex, abi: ERC20, functionName: 'transfer',
      args: [to as Hex, BigInt(amountMicro)],
    });
    simulated = true;
    hash = await wallet.writeContract(request);
  } catch (e) {
    if (!simulated) throw new NotSent(e instanceof Error ? e.message.split('\n')[0]! : String(e));
    // A failure in the send itself may be after broadcast (a timeout, a
    // retried send), so it is not a refund: the caller marks it `unknown`.
    throw e;
  }
  onSent(hash);
  try {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    // A revert moves no tokens either — the same as never sent.
    return { ref: hash, confirmed: r.status === 'success', failedOnChain: r.status !== 'success' };
  } catch {
    return { ref: hash, confirmed: false };
  }
}
