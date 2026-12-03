/**
 * Which networks a given wallet is offered on the payment screen.
 *
 * A rule made entirely of boundary cases, so it lives in its own file and is
 * tested — the same reason `watchdog.ts`, `edge.ts` and `countdown.ts` do.
 * `pay.ts` cannot hold it: that module pulls in `supabase.ts`, which reads
 * `import.meta.env` and cannot be loaded by a test at all.
 */

/**
 * Robinhood Wallet's id in the WalletConnect registry.
 *
 * Read from the registry rather than recalled, like the other two, and kept
 * here rather than in `SignIn.tsx` so the row and this rule cannot name two
 * different wallets — a `.tsx` file is also unimportable from a test.
 */
export const ROBINHOOD_WALLET_ID =
  '8837dd9413b1d9b585ee937d27a816590248386d9dbf59f5cd3422dbbb65683e';

/** Our own id for Robinhood Chain, as `server/pay.ts` names it. */
export const ROBINHOOD_CHAIN = 'robinhood';

/**
 * Pair the wallet with the chains worth showing it.
 *
 * **Robinhood Wallet is offered Robinhood Chain and nothing else**, because
 * that is where its holders' USDG is and where the wallet is already at home:
 * it knows the network without being asked to add it, and a row for a chain
 * they keep nothing on is a row that cannot be pressed. **Every other wallet
 * loses Robinhood Chain** for the mirror reason — it is a network they would
 * have to be asked to add before a transfer could even be attempted.
 *
 * **An unknown wallet keeps everything**, and that asymmetry is deliberate. Of
 * the two ways to be wrong, hiding a chain the player actually holds money on
 * leaves them unable to pay at all; showing one they hold nothing on costs
 * nothing, because the row is already disabled by its own balance. So the
 * fallback errs toward showing too much.
 */
export function chainsForWallet<T extends { id: string }>(
  walletId: string | null | undefined, chains: readonly T[],
): T[] {
  if (!walletId) return [...chains];
  if (walletId === ROBINHOOD_WALLET_ID) {
    const only = chains.filter((c) => c.id === ROBINHOOD_CHAIN);
    /*
     * Unless the relay is not offering it at all — with `PAY_ADDRESS_EVM`
     * unset, or the chain removed, this would leave a Robinhood player with an
     * empty panel and no way to pay. Narrowing a list to nothing is not a
     * narrower choice, it is a broken screen.
     */
    return only.length ? only : [...chains];
  }
  return chains.filter((c) => c.id !== ROBINHOOD_CHAIN);
}
