/**
 * Getting into a wallet's own browser from a phone's.
 *
 * Everything in `wallet.ts` is injected-provider discovery — EIP-6963 and the
 * Wallet Standard — and both of those need something injected. A phone's own
 * Safari or Chrome has nothing: no extension exists there, so the page sees no
 * provider at all and the sign-in list is empty however long it waits.
 *
 * What *does* work on a phone is the browser every wallet app ships. Inside
 * it the wallet injects exactly as an extension does, so sign-in, the balance
 * and `signAndSendTransaction` all work with no new code. The only missing
 * piece is a way in, and each wallet publishes a universal link for it.
 *
 * So this file is four URLs and a user-agent test. No dependency, no relay, no
 * protocol — the WalletConnect trade `wallet.ts` describes is still deferred
 * and is still the answer for a wallet with no browser of its own.
 *
 * The formats are read from each wallet's documentation rather than recalled.
 * They differ in every way they can: two encode the destination and two do
 * not, one omits the scheme, one puts it in a query parameter.
 */

/*
 * **The browse links are back — 4 Sep 2026, for Phantom.**
 *
 * They went with the injected wallet list on 3 Sep, when every wallet was
 * reached by a WalletConnect pairing instead. Phantom cannot be: their own
 * documentation says the provider-method deeplinks are Solana only, and
 * AppKit's table of exceptions says the same from the other side. So the way
 * to Phantom on a phone is its own browser, which is what these open.
 *
 * Phantom is here because WalletConnect cannot reach it at all: this provider
 * is EVM-only and Phantom's own return-to-browser deeplinks are Solana-only,
 * so a wallet's own browser is the only way in.
 *
 * **Solflare was here and was taken out on 4 Sep 2026, by the owner.** Its
 * link worked the same way; the list is the sign-in screen, and a row is worth
 * its space only if somebody is likely to press it.
 *
 * **Base app is here for a different reason — asked for on 4 Sep 2026.** It
 * can be paired with in principle, and every attempt failed; what was never
 * tried on a phone is this one, the jump into its own browser. Inside it the
 * game is played rather than consulted, exactly as in Phantom's.
 *
 * MetaMask is deliberately absent: it pairs, and a pairing leaves the game in
 * the browser the player chose, which is the better of the two.
 */

/** Which wallets we can hand a phone off to. */
export type WalletApp = {
  id: string;
  name: string;
  /** The chain the game would use it for, shown so the row says what it buys. */
  chain: 'solana' | 'evm';
  /** The universal link that opens `url` in this wallet's own browser. */
  link(url: string): string;
  /**
   * The wallet's own mark, served from `media/wallets/`.
   *
   * All three came from the WalletConnect registry, resolved from the very ids
   * these rows are keyed by — so the picture and the wallet cannot come to
   * describe different things. Files rather than inlined base64, because the
   * entry bundle is downloaded by every player and these are seen only by a
   * phone that opened this panel. The row keeps its initial as the fallback.
   */
  mark: string;
};

/**
 * The origin we name as the referrer. Phantom and Solflare both require it and
 * show it to the player, so it has to be the site they think they are opening.
 */
const ref = (url: string) => new URL(url).origin;

export const WALLET_APPS: readonly WalletApp[] = [
  {
    id: 'phantom',
    mark: '/media/wallets/phantom.png',
    name: 'Phantom',
    chain: 'solana',
    // https://phantom.app/ul/browse/<url>?ref=<ref>, both URL-encoded.
    link: (url) =>
      `https://phantom.app/ul/browse/${encodeURIComponent(url)}`
      + `?ref=${encodeURIComponent(ref(url))}`,
  },
  {
    /*
     * Back 14 Oct 2026, with Base app out: the two Solana wallets most players
     * hold, on the one chain the game takes money on.
     */
    id: 'solflare',
    mark: '/media/wallets/solflare.png',
    name: 'Solflare',
    chain: 'solana',
    // https://solflare.com/ul/v1/browse/<url>?ref=<ref>, both URL-encoded.
    link: (url) =>
      `https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}`
      + `?ref=${encodeURIComponent(ref(url))}`,
  },
];

export const SIGNIN_HINT = 'signin';
const HINT_VALUE = 'wallet';


/**
 * This page, plus the note that brings the gate back on the other side —
 * and the invite this browser arrived with, if any.
 *
 * The wallet's in-app browser is a different browser with its own storage,
 * so a code adopted here would not be there: the friend who opened the link
 * in Safari and then pressed `Play in Phantom` would arrive inside Phantom
 * with no invite, and the invite would be lost at the one step it existed
 * for. So it rides in the address, where `adoptInvite` picks it up on the
 * other side exactly as it did on this one.
 */
export function walletBrowserUrl(href: string, invite: string | null = null): string {
  const u = new URL(href);
  u.searchParams.set(SIGNIN_HINT, HINT_VALUE);
  if (invite) u.searchParams.set('invite', invite);
  return u.toString();
}

export const wantsSignIn = (search: string) =>
  new URLSearchParams(search).get(SIGNIN_HINT) === HINT_VALUE;

/**
 * `?signin=connect`: open the wallet list just to sign in — the account menu's
 * `Connect wallet` when it is pressed somewhere the list cannot open in place,
 * such as inside a game. Unlike `wallet`, it carries no errand to COIN RUN.
 */
export const wantsConnect = (search: string) =>
  new URLSearchParams(search).get(SIGNIN_HINT) === 'connect';

/**
 * A phone or a tablet, where a wallet app is the only wallet there is.
 *
 * iPadOS reports itself as a Mac and has done since 13, so the touch count is
 * the only thing that separates an iPad from a laptop. Desktop Safari reports
 * `maxTouchPoints` 0 and a touchscreen laptop reports 5 — which would be a
 * false positive, and a cheap one: the worst it costs is an extra row of links
 * on a screen that already lists the wallets that did announce themselves.
 */
export function isMobile(ua: string, maxTouchPoints = 0): boolean {
  if (/Android|iPhone|iPod|iPad/i.test(ua)) return true;
  return /Macintosh/.test(ua) && maxTouchPoints > 1;
}

