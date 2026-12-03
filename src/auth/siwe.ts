/**
 * The message a wallet signs to prove who it is.
 *
 * EIP-4361 for Ethereum, and the Solana version of the same thing — both are
 * the same plain-text shape, which is the point of the standard: the player
 * reads what they are signing rather than approving a blob.
 *
 * It is a pure function in its own file for the reason `watchdog.ts` and
 * `edge.ts` are: it is made entirely of boundary cases, and Node's type
 * stripping cannot load JSX, so nothing in a `.tsx` file is importable by a
 * test.
 *
 * **The first line is not ours to word.** Supabase parses it and rejects
 * anything that does not end in exactly `wants you to sign in with your
 * Ethereum account:` or `... Solana account:`. The same goes for the field
 * names below — this is a wire format wearing the clothes of a sentence.
 */

export type Chain = 'ethereum' | 'solana';

export type SiweInput = {
  chain: Chain;
  /** The bare host, no scheme and no trailing slash: `liq.fun`. */
  domain: string;
  /** The page the player is on, which Supabase checks against its allow-list. */
  uri: string;
  address: string;
  /** At least eight alphanumeric characters, per the standard. */
  nonce: string;
  /** ISO 8601, in UTC. Supabase rejects a message issued too long ago. */
  issuedAt: string;
  /**
   * EVM chain id as a decimal string, or `SOLANA_CHAIN_ID`. Informational for
   * signing in — a signature is valid whatever network the wallet happens to
   * be pointed at — so nobody is asked to switch chains merely to log in. The
   * server validates the *shape* of it all the same.
   */
  chainId: string;
};

/**
 * Solana's `Chain ID`, which is not the one the spec's examples suggest.
 *
 * Found by asking the server rather than by reading: `mainnet`, `mainnet-beta`,
 * `devnet`, `101` and the CAIP-2 genesis-hash form are all refused with
 * `siws: Chain ID is not valid`. Only this is accepted, and it is what comes
 * back in the identity as `network`.
 */
export const SOLANA_CHAIN_ID = 'solana:mainnet';

/** What the player is told they are agreeing to. One line, and no jargon. */
export const STATEMENT = 'Sign in to liq.fun. This does not authorise any transaction or spend anything.';

export function buildSiweMessage(i: SiweInput): string {
  const kind = i.chain === 'ethereum' ? 'Ethereum' : 'Solana';
  return [
    `${i.domain} wants you to sign in with your ${kind} account:`,
    i.address,
    '',
    STATEMENT,
    '',
    `URI: ${i.uri}`,
    'Version: 1',
    `Chain ID: ${i.chainId}`,
    `Nonce: ${i.nonce}`,
    `Issued At: ${i.issuedAt}`,
  ].join('\n');
}

/**
 * A nonce of the length the standard asks for.
 *
 * Ours rather than the server's, because Supabase does not issue one: it
 * bounds replay by the age of the message instead, which is why the project's
 * validity window is set to minutes rather than the default day.
 */
export function siweNonce(random: (n: number) => Uint8Array): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(random(16), (b) => alphabet[b % alphabet.length]).join('');
}
