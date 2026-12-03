/**
 * Paying to enter COIN RUN.
 *
 * One USDC buys one run. The rules that shape every line here are in
 * CLAUDE.md's boundaries and are worth repeating where the code is:
 *
 * - **The server never holds a spending key.** It is given an address to
 *   watch and nothing else. It can see money arrive and it cannot move it.
 *   That is why there is no signing anywhere in this file and must not be.
 * - **Money goes one way.** A payment buys credit; credit is what gets
 *   refunded when a run is lost to our own failure. Nothing sends USDC back,
 *   and nothing here could.
 * - **Fees are not a pool.** The planned allocation is fixed in advance and
 *   must not be computed from receipts. Nothing in this file may ever be read
 *   by whatever settles that.
 */

/** USDC has six decimals everywhere it exists. */
export const USDC_DECIMALS = 6;

/** What one run costs, in the smallest USDC unit. */
export const ENTRY_MICRO = 1_000_000;

/*
 * The quoted odd amount lived here, with its two-hour hold and its
 * fifteen-minute display window.
 *
 * It existed for one reason: a payment tells us the sender, the amount and the
 * time, and the sender was no use on its own — a great many people withdraw
 * from an exchange, whose hot wallet is shared by everybody using it. So the
 * amount had to identify the payer instead.
 *
 * Signing in with the wallet establishes the sender directly, and an exchange
 * cannot sign. Every payment is now a plain round dollar recognised by where
 * it came from.
 */

/**
 * A quoted amount, written the way it has to be typed.
 *
 * Four decimals when four will do and six when a surge needs them, trailing
 * zeroes dropped — `0.0143` rather than `0.014300`. The browser imports this
 * one: two implementations is how the number a player is told and the number
 * the relay logs come to disagree.
 */
export const amountLabel = (micro: number) =>
  (micro / 1_000_000).toFixed(6).replace(/0+$/, '').replace(/\.$/, '');

export type ChainKind = 'evm' | 'solana';

export type ChainSpec = {
  id: string;
  label: string;
  kind: ChainKind;
  /**
   * The stablecoin contract, or the SPL mint on Solana.
   *
   * USDC's addresses were verified against Circle's own documentation on
   * 29 Aug 2026; USDG's was read off Robinhood Chain itself — see that entry.
   * Watching the wrong token fails silently, which is the worst way for this
   * to fail.
   */
  token: string;
  /**
   * What that token is called, because it is no longer always USDC.
   *
   * The screen shows a balance per network and the row has to name what it
   * counted: telling somebody they hold `4.10 USDC` on a chain where no USDC
   * exists is a lie about the one thing they must get right. It travels to the
   * browser with the address and the contract for the same reason those do —
   * one list, rather than two that have to stay in step.
   *
   * **Six decimals is assumed everywhere and is a property of all three
   * tokens**, checked rather than hoped: USDC has six, and USDG answered `6`
   * to `decimals()` on chain 4663. Credit is kept in millionths, so a token
   * with a different scale would silently misprice every payment. Pinned by a
   * test.
   */
  symbol: string;
  /**
   * Decimal chain id, EVM only, for asking a wallet to switch before it sends.
   *
   * Read from the chains themselves rather than recalled — `eth_chainId` on
   * each default RPC returned `0x2105` and `0xa4b1`. A transfer submitted on
   * the wrong network is a real payment to a real address that our watcher is
   * not reading.
   */
  evmChainId?: number;
  /** Env var holding the address we ask players to pay. */
  addressEnv: string;
  /** Env var holding an RPC endpoint. */
  rpcEnv: string;
  /** A sane public default, so development needs no accounts. Rate-limited:
   *  production should set the env var to a provider. */
  defaultRpc: string;
};

export const CHAINS: readonly ChainSpec[] = [
  {
    id: 'base',
    label: 'Base',
    kind: 'evm',
    token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    symbol: 'USDC',
    evmChainId: 8453,
    addressEnv: 'PAY_ADDRESS_EVM',
    rpcEnv: 'RPC_BASE',
    defaultRpc: 'https://mainnet.base.org',
  },
  {
    id: 'arbitrum',
    label: 'Arbitrum',
    kind: 'evm',
    token: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    symbol: 'USDC',
    evmChainId: 42161,
    addressEnv: 'PAY_ADDRESS_EVM',
    rpcEnv: 'RPC_ARBITRUM',
    defaultRpc: 'https://arb1.arbitrum.io/rpc',
  },
  /*
   * Robinhood Chain, and the stablecoin on it is USDG rather than USDC.
   *
   * Every value here was read off the chain rather than off an article, the
   * rule the Base and Arbitrum chain ids already follow:
   *
   * | | |
   * |---|---|
   * | `eth_chainId` | `0x1237` — 4663 |
   * | USDG contract | `symbol()` → `USDG`, `name()` → `Global Dollar` |
   * | `decimals()` | **6**, the same scale as USDC, so nothing else moves |
   * | supply | 550,461,487 |
   *
   * The address was not looked up: the explorer is behind a Cloudflare
   * challenge, so the contract was found by scanning `Transfer` logs off the
   * head of the chain and asking every contract that appeared what it was.
   * USDG came back the most-moved token on the network by a factor of two over
   * WETH — which is also the evidence that this is where the money is.
   *
   * **There is no USDC here at all.** Ninety-three token contracts in that
   * sample and not one of them was USDC, so offering this chain means
   * accepting USDG or not offering it.
   *
   * `PAY_ADDRESS_EVM` is shared with Base and Arbitrum, which is the rule
   * stated below: an EVM address is the same string everywhere, and the same
   * key controls it, so watching every EVM chain we advertise is what turns a
   * mis-sent dollar into a credited one.
   */
  {
    id: 'robinhood',
    label: 'Robinhood Chain',
    kind: 'evm',
    token: '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
    symbol: 'USDG',
    evmChainId: 4663,
    addressEnv: 'PAY_ADDRESS_EVM',
    rpcEnv: 'RPC_ROBINHOOD',
    /*
     * Their own public endpoint, and it is rate-limited with no SLA — the same
     * caveat `RPC_SOLANA` carries. Blocks are **0.104 s**, so `EVM_CHUNK` of
     * 800 covers only 83 seconds of chain and a long outage takes many passes
     * to catch up. That is survivable because the watermark only advances on a
     * pass that finished; it is worth knowing before an outage rather than
     * during one.
     */
    defaultRpc: 'https://rpc.mainnet.chain.robinhood.com',
  },
  {
    id: 'solana',
    label: 'Solana',
    kind: 'solana',
    token: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    symbol: 'USDC',
    addressEnv: 'PAY_ADDRESS_SOL',
    rpcEnv: 'RPC_SOLANA',
    defaultRpc: 'https://api.mainnet-beta.solana.com',
  },
];

/*
 * Base and Arbitrum share one address deliberately: an EVM address is the same
 * string on every EVM chain, so a player *will* send on the wrong one. Since
 * the same key controls it everywhere, watching both means a mistake credits
 * the player instead of stranding their dollar — and the same reasoning says
 * to keep watching any EVM chain we ever advertise, forever.
 */

/** `keccak256("Transfer(address,address,uint256)")`. */
export const TRANSFER_TOPIC =
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

/** An address as a 32-byte log topic: lower-cased, stripped, left-padded. */
export function topicFor(address: string): string {
  const hex = address.trim().toLowerCase().replace(/^0x/, '');
  return `0x${hex.padStart(64, '0')}`;
}

/** The 20-byte address at the end of a 32-byte topic. */
export function addressFromTopic(topic: string): string {
  return `0x${topic.trim().toLowerCase().replace(/^0x/, '').slice(-40)}`;
}

export type IncomingPayment = {
  chain: string;
  /** Transaction hash on an EVM chain, signature on Solana. Unique per chain,
   *  and the primary key that makes crediting idempotent. */
  ref: string;
  from: string;
  /** Smallest unit — micro-USDC. */
  amount: number;
  block: number;
};

/**
 * Turn one `eth_getLogs` entry into a payment.
 *
 * Returns null for anything that is not a USDC transfer *to* us, so a caller
 * can pass the whole response through without pre-filtering — the RPC's own
 * filtering is a request for a favour, not a guarantee.
 */
export function paymentFromLog(
  chain: string,
  toAddress: string,
  log: {
    address?: string; topics?: string[]; data?: string;
    transactionHash?: string; blockNumber?: string;
  },
  token: string,
): IncomingPayment | null {
  const topics = log.topics ?? [];
  if (topics.length < 3) return null;
  if (topics[0]?.toLowerCase() !== TRANSFER_TOPIC) return null;
  if ((log.address ?? '').toLowerCase() !== token.toLowerCase()) return null;
  if (topics[2]?.toLowerCase() !== topicFor(toAddress)) return null;
  if (!log.transactionHash) return null;

  // uint256, but a USDC amount that overflowed a double would be $9 trillion.
  const amount = Number(BigInt(log.data && log.data !== '0x' ? log.data : '0x0'));
  if (!Number.isFinite(amount) || amount <= 0) return null;

  return {
    chain,
    ref: log.transactionHash.toLowerCase(),
    from: addressFromTopic(topics[1] ?? ''),
    amount,
    block: Number(BigInt(log.blockNumber ?? '0x0')),
  };
}

/**
 * How much a payment is worth in runs, and what is left over.
 *
 * Credit is kept in micro-USDC rather than in whole runs so that an odd
 * amount — someone sending 2.5, or topping up 0.4 twice — is neither rounded
 * away nor rounded in our favour. Runs are then just a view of it.
 */
export const runsFor = (creditMicro: number) => Math.floor(creditMicro / ENTRY_MICRO);

/*
 * `solanaPayUrl` was here: `solana:<owner>?amount=1&spl-token=<mint>`, a URL
 * the wallet reads and composes the transfer from. It reached only phones.
 * `solana:` is a deep-link scheme, and a desktop extension that has not
 * registered it does nothing at all when the link is pressed — reported from
 * Solflare exactly that way, with the screen then claiming to wait for a
 * transfer nobody had sent. The relay composes the transaction instead, in
 * `solana-tx.ts`, and the wallet signs it.
 */

/**
 * The calldata for an ERC-20 `balanceOf(address)`.
 *
 * `0x70a08231`, checked against the signature directory alongside the transfer
 * selector. Read-only, so a wrong four bytes here shows a wrong number rather
 * than moving anything — but a wrong number on a payment screen is its own
 * kind of harm.
 */
export function erc20BalanceOfData(owner: string): string {
  return `0x70a08231${owner.replace(/^0x/i, '').toLowerCase().padStart(64, '0')}`;
}

/**
 * The calldata for an ERC-20 `transfer(address,uint256)`.
 *
 * `0xa9059cbb` is that function's selector — confirmed against the signature
 * directory rather than recalled, because this is code that moves money and a
 * wrong four bytes is a call into whatever else happens to hash there.
 *
 * Both arguments are padded to 32 bytes, which is the ABI and not a detail:
 * an address left short is a different address.
 */
export function erc20TransferData(to: string, amountMicro: number): string {
  const addr = to.replace(/^0x/i, '').toLowerCase().padStart(64, '0');
  const amount = BigInt(Math.trunc(amountMicro)).toString(16).padStart(64, '0');
  return `0xa9059cbb${addr}${amount}`;
}

/**
 * How an address is written down, so a lookup and a record agree.
 *
 * **EVM only.** A hex address means the same thing in any case, so it is
 * lower-cased and comparisons stop caring. A Solana address is base58 and is
 * **case-sensitive** — `Ab…` and `aB…` are different accounts belonging to
 * different people — so it is stored exactly as the chain gave it. Folding
 * those would not merely look wrong in an audit; it would let one player's
 * address match another's.
 */
export function normaliseAddress(kind: ChainKind, address: string): string {
  const a = address.trim();
  return kind === 'evm' ? a.toLowerCase() : a;
}

/** The chain a payment came from, by its id. */
export const chainById = (id: string): ChainSpec | undefined =>
  CHAINS.find((c) => c.id === id);


/*
 * `WALLET_MAX_NONCE` and the Solana density thresholds were here: an attempt to
 * tell one person's wallet from an exchange's by how busy it is. Measured on
 * Base the two populations really are four orders of magnitude apart — one
 * address at 16.8M transactions, one at 39k, everything else between 1 and
 * 245 — so the heuristic worked, and it was still a heuristic. It is gone
 * because the question is: an exchange cannot produce a signature for its own
 * hot wallet, so no address reaches an account unless somebody controls it.
 */

