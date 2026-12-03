/**
 * Finding the wallets a browser actually has, and asking one to sign.
 *
 * Nothing here connects to a chain, reads a balance or spends anything. It
 * discovers providers, asks for an address, and asks for a signature over the
 * message `siwe.ts` builds. The signature is then Supabase's to verify.
 *
 * Two discovery protocols, one per chain family: EIP-6963 for EVM extensions
 * and the Wallet Standard for Solana. Both are ask-and-be-answered, so the
 * list is what the browser actually has rather than a list of globals we
 * guessed at — which is what it was, and why Solflare never appeared.
 *
 * **Injected only, deliberately.** EIP-6963 covers every modern extension —
 * MetaMask, Rabby, Coinbase, Phantom, Trust and the rest — plus the in-app
 * browsers those wallets ship on phones, and it costs the few dozen lines
 * below. WalletConnect reaches the case injection cannot (a phone's own
 * browser, and app-only wallets like Robinhood's) and costs hundreds of
 * kilobytes against a 79 KB bundle plus a dependency on somebody else's relay.
 * That trade is worth making when there is evidence of players who need it,
 * and `players.provider` is where that evidence will come from.
 */
import type { Chain } from './siwe.ts';
import { toBase58 } from './base58.ts';
import { erc20TransferData } from '../../server/pay.ts';

/** The EIP-1193 surface, which is all we use of either kind of provider. */
export type Eip1193 = {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
};

export type Wallet = {
  /** `io.metamask`, or `solana` for the one Solana path. */
  id: string;
  name: string;
  /** A data URI from the wallet itself. Never fetched from anywhere. */
  icon?: string;
  chain: Chain;
  /** The raw provider, for the one question sign-in asks it: which network. */
  raw?: Eip1193;
  /**
   * The wallet builds and signs the message itself, and tells us which account
   * it used. Present only where the wallet offers it; `connect` is the path
   * for everything else.
   */
  signIn?: (input: {
    domain: string; statement: string; uri: string;
    version: string; chainId: string; nonce: string; issuedAt: string;
  }) => Promise<{ address: string; message: string; signature: string }>;
  /**
   * Sign and send a transaction the relay composed, returning its signature.
   * Solana only.
   *
   * Two encodings of the same transaction go in, because the two paths take
   * different ones and neither can derive the other: the Wallet Standard wants
   * the whole serialised transaction, Phantom's injected provider wants the
   * message alone in base58. The relay sends both from one object.
   */
  sendTransaction?: (tx: SolanaTx) => Promise<string>;
  connect(): Promise<{ address: string; sign(message: string): Promise<string> }>;
  /**
   * The account this wallet already trusts this site with, asked without a
   * prompt — `null` when it has none or will not say. Solana only. Used to
   * tell which installed wallet a player signed in with.
   */
  silentAddress?: () => Promise<string | null>;
};

/** The relay's unsigned transaction, and where it is meant to land. */
export type SolanaTx = {
  /** The whole serialised transaction, base64. */
  transaction: string;
  /** The CAIP-2 chain, which only the Wallet Standard path names. */
  chain: string;
};

type Announcement = {
  info: { uuid: string; name: string; icon: string; rdns: string };
  provider: Eip1193;
};

const hex = (s: string) =>
  '0x' + Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Ask every injected EVM wallet to announce itself.
 *
 * Synchronous in practice — extensions answer the event in the same tick —
 * but given a moment anyway, because an extension that is still starting up
 * answers late and being absent from the list is indistinguishable from not
 * being installed.
 */
export function discoverEvm(waitMs = 300): Promise<Wallet[]> {
  return new Promise((resolve) => {
    const found = new Map<string, Announcement>();
    const on = (e: Event) => {
      const d = (e as CustomEvent<Announcement>).detail;
      if (d?.info?.rdns && d.provider) found.set(d.info.rdns, d);
    };
    window.addEventListener('eip6963:announceProvider', on);
    window.dispatchEvent(new Event('eip6963:requestProvider'));
    setTimeout(() => {
      window.removeEventListener('eip6963:announceProvider', on);
      /*
       * The fallback for a wallet that injects but never learned to announce.
       * Only when nobody announced: otherwise `window.ethereum` is whichever
       * extension won the race to write it, and it would appear twice under
       * two names — which is the confusion EIP-6963 exists to end.
       */
      const legacy = (window as unknown as { ethereum?: Eip1193 }).ethereum;
      if (!found.size && legacy) {
        resolve([evmWallet('injected', 'Browser wallet', undefined, legacy)]);
        return;
      }
      /*
       * One row per *name*, not per rdns.
       *
       * Reported from inside the Base app: two rows both reading `Base`, each
       * of which connects. EIP-6963 keys on rdns and the app announces under
       * more than one, which is legitimate — a wallet that was two products is
       * entitled to answer to both — and it makes a list where the choice
       * cannot be made: two rows with one name on them say nothing about how
       * they differ, and this screen exists to be chosen from.
       *
       * The first announcement wins. That is arbitrary between two providers
       * of one wallet and it does not matter which, because the thing they
       * disagree about is an identifier the player never sees.
       *
       * It also restores the arrival signature: that fires only with exactly
       * one wallet in the list, so the duplicate was silently costing the very
       * press it was built to save.
       */
      const byName = new Map<string, Announcement>();
      for (const a of found.values()) {
        if (isPhantom(a.info)) continue;
        const key = a.info.name.trim().toLowerCase();
        if (!byName.has(key)) byName.set(key, a);
      }
      resolve([...byName.values()]
        .map((a) => evmWallet(a.info.rdns, a.info.name, a.info.icon, a.provider)));
    }, waitMs);
  });
}

/**
 * Phantom, offered on Solana and not on EVM.
 *
 * It announces an Ethereum provider too, and signing in through it fails: the
 * wallet refuses to display the request, saying the address does not match the
 * one it would sign with. The likeliest cause is EIP-55 — the sign-in standard
 * requires a checksummed address in the message, `eth_requestAccounts` does
 * not promise one, and a wallet comparing its own checksummed form against a
 * lower-cased line sees exactly this mismatch. MetaMask returns a checksummed
 * address, which is why it works there and hid the problem.
 *
 * Fixing it properly means checksumming ourselves, which needs keccak256 and
 * therefore the crypto dependency this file exists without. Phantom is a
 * Solana wallet first, its Solana path goes through `solana:signIn` where the
 * wallet chooses the account and the mismatch cannot arise, and one entry per
 * brand is less confusing than two. So it is offered there.
 *
 * The cost, plainly: somebody whose only wallet is Phantom and who wants to
 * pay from its *Ethereum* address cannot, because they cannot sign in with it.
 * They can use its Solana address instead.
 */
const isPhantom = (info: { name: string; rdns: string }) =>
  /phantom/i.test(info.rdns) || /^phantom$/i.test(info.name.trim());

export function evmWallet(
  id: string, name: string, icon: string | undefined, p: Eip1193,
  /**
   * An address already known, so `connect` asks the wallet for nothing.
   *
   * An injected provider answers `eth_requestAccounts` in the page and it
   * costs nothing; over WalletConnect the same call is a relay round trip that
   * wakes the app again, seconds after somebody approved in it — for accounts
   * the approval had already delivered. Passed in, it is one implementation of
   * `sign` either way rather than two.
   */
  known?: string,
): Wallet {
  return {
    id, name, icon, chain: 'ethereum', raw: p,
    async connect() {
      const address = known
        ?? (await p.request({ method: 'eth_requestAccounts' }) as string[])?.[0];
      if (!address) throw new Error('the wallet returned no account');
      return {
        address,
        /*
         * `personal_sign` takes the message hex-encoded, and the address
         * second. Both orders exist in the wild and the wrong one is rejected
         * by some wallets and silently accepted by others, which is the worse
         * outcome.
         */
        sign: async (message: string) =>
          String(await p.request({ method: 'personal_sign', params: [hex(message), address] })),
      };
    },
  };
}

/*
 * Solana discovery, which is the Wallet Standard — EIP-6963's opposite number.
 *
 * This used to read one global and return one wallet, so with Phantom
 * installed Solflare was never even asked. The Wallet Standard fixes that the
 * way EIP-6963 does on the EVM side: the page announces itself, every wallet
 * answers with its name, its icon and what it can do.
 *
 * The handshake goes both ways because either side may load first. A wallet
 * already present dispatches `register-wallet` carrying a callback for us to
 * hand our registry to; one that loads later is caught by our `app-ready`,
 * which carries the same registry for it to call.
 */
/*
 * WalletConnect: the wallet that is an app and nothing else.
 *
 * Everything above needs a provider injected into this page, and some wallets
 * never inject one anywhere — Robinhood's is the one that prompted this. It
 * ships a web3 browser of its own, but publishes no link into it, so the deep
 * links in `mobile.ts` cannot reach it and their own documented answer is
 * WalletConnect.
 *
 * **Loaded only when somebody asks for it.** The SDK is large enough that
 * putting it in the bundle would tax every player to serve the few who need
 * it; a dynamic import puts it in its own chunk, fetched on the tap. That is
 * what turns the trade this file has refused twice into an affordable one.
 *
 * **Off unless configured**, the same shape sign-in and paid entry already
 * have. It needs a project id, which is free and is not a secret — it ships in
 * the bundle like the Supabase anon key — and with none set the row is not
 * shown rather than shown and broken.
 */
const WC_PROJECT_ID = import.meta.env.VITE_WALLETCONNECT_ID as string | undefined;

export const walletConnectConfigured = () => !!WC_PROJECT_ID;

/**
 * The chains we can take money on, in the order we would rather have them.
 */
const WC_PAY_CHAINS = [8453, 42161, 4663];


/**
 * What the session may contain — **all optional, none required.**
 *
 * Base was required at first, and that is what broke Robinhood: the wallet
 * approved a session without it, the provider still had 8453 as its default
 * because that is where a required chain puts it, and every request came back
 * `Missing or invalid. request() chainId: eip155:8453` — thrown by
 * `sign-client`'s own validation against the *approved* namespaces.
 *
 * A required namespace is a demand a wallet can only refuse or ignore, and
 * both outcomes are worse than asking. Optional lets the wallet approve its
 * own set, and we then work with what came back — see `approvedChains`.
 *
 * The list is wider than the two we take money on so that a session which
 * cannot pay can still sign in, and the payment can say precisely what is
 * missing rather than failing at the handshake with nothing to show for it.
 */
const WC_OPTIONAL_CHAINS: [number, ...number[]] = [8453, 42161, 4663, 1, 137, 10];

/** The live provider, so signing in and paying use one session. */
let wcProvider: WcProvider | null = null;

type WcSession = { namespaces?: Record<string, { chains?: string[]; accounts?: string[] }> };

type WcProvider = Eip1193 & {
  connect(): Promise<unknown>;
  /**
   * One-click auth: pairing and the SIWE signature in a single approval.
   * Optional because a wallet that does not implement it simply returns no
   * `auths`, and older provider builds may not expose the method at all.
   */
  authenticate?(params: {
    chains: string[]; domain: string; uri: string; nonce: string; statement?: string;
  }): Promise<{ auths?: { p: Record<string, unknown> & { iss: string }; s: { s: string } }[] } | undefined>;
  on?(event: string, fn: (arg: never) => void): void;
  /**
   * The chain every request is sent on. A plain public field, and writing it
   * is how the chain is changed here.
   *
   * `setDefaultChain` is the obvious-looking method and **does not exist** on
   * this provider — it belongs to the universal provider underneath. Called
   * through `?.` it did nothing at all, silently, and the same SDK error came
   * back a second time looking exactly like the first. The other candidate,
   * `setChainId`, is protected and also sends `wallet_switchEthereumChain`,
   * which is a request and a popup where none is wanted.
   */
  chainId: number;
  session?: WcSession;
  accounts?: string[];
  disconnect?(): Promise<void>;
};

/**
 * Which EVM chains the wallet actually approved.
 *
 * Read from `chains` and from `accounts` both, because the two disagree in
 * practice: the namespace's `chains` is optional in the protocol and some
 * wallets return only accounts, each of which carries its chain in the
 * `eip155:1:0x…` form.
 */
/**
 * The address the session already carries, without asking the wallet.
 *
 * `eth_requestAccounts` is on the provider's list of *signing* methods, so it
 * is a relay round trip to the wallet — which on a phone means waking the app
 * a second time, moments after somebody approved in it. And it buys nothing:
 * the approval delivered the accounts, and `session.namespaces.eip155.accounts`
 * holds them in the `eip155:8453:0x…` form.
 *
 * So the address is read here, and the request is kept only as a fallback for
 * a session that somehow carries none.
 */
function sessionAddress(p: WcProvider): string | null {
  for (const a of p.session?.namespaces?.eip155?.accounts ?? []) {
    const addr = a.split(':')[2];
    if (addr && addr.startsWith('0x')) return addr;
  }
  return null;
}

function approvedChains(p: WcProvider): number[] {
  const ns = p.session?.namespaces?.eip155;
  const out = new Set<number>();
  for (const c of [...(ns?.chains ?? []), ...(ns?.accounts ?? [])]) {
    const n = Number(c.split(':')[1]);
    if (Number.isFinite(n) && n > 0) out.add(n);
  }
  return [...out];
}

/**
 * Point the provider at a chain the session really has, and say what it has.
 *
 * The provider picks its starting chain from the first entry of whatever it
 * was given — `chains` if any were required, otherwise `optionalChains` — so
 * it begins on ours whatever the wallet later agrees to. It corrects itself
 * from the session after connecting, but only when the session yields chains
 * it recognises; when it does not, the stale value stands and every request
 * afterwards is refused by the SDK's own validation before the wallet sees it.
 *
 * So the alignment is done here rather than hoped for, and the approved list
 * is handed back so a failure can name it.
 */
/** The display_uri handler takes an argument, which the base type does not. */
function alignChain(p: WcProvider): number[] {
  const have = approvedChains(p);
  const want = WC_PAY_CHAINS.find((c) => have.includes(c)) ?? have[0];
  if (want && p.chainId !== want) p.chainId = want;
  return have;
}

const WC_STALLED = 'WalletConnect did not answer. Try again in a moment.';

/**
 * How long getting *to* the picker may take.
 *
 * The bound stops exactly where the human starts, and that line is the whole
 * design. Downloading the SDK, reaching the relay and being handed a pairing
 * URI have nobody in them, so hanging there is a fault. Choosing a wallet and
 * approving in it can honestly take a minute and must never be cut short.
 *
 * Found with a deliberately invalid project id — which is what a revoked id or
 * a relay outage looks like from here — and the first attempt bounded the
 * wrong call: `init` resolves happily and `connect()` is what hangs, so the
 * row sat on "Check your wallet…" for as long as anyone cared to watch.
 */
const WC_PICKER_MS = 20_000;

/**
 * One provider per page, and it took the warm pairing to expose that it was
 * not.
 *
 * `EthereumProvider.init` builds a whole WalletConnect Core — its own storage,
 * its own relay socket — and this called it afresh every time. The SDK says so
 * out loud (`Core is already initialized … Init() was called 2 times`) and it
 * was true before today as well: pressing two rows in a row made two. What the
 * warm-up added was a second call within the same second, which is the version
 * that actually breaks — the pairing would be warmed on one core and awaited
 * on another.
 *
 * Memoised on the promise rather than the result, so two callers in the same
 * tick share one init rather than racing to make two.
 */
let initOnce: Promise<WcProvider | null> | null = null;

function initWalletConnect(): Promise<WcProvider | null> {
  initOnce ??= createProvider();
  return initOnce;
}

async function createProvider(): Promise<WcProvider | null> {
  if (!WC_PROJECT_ID) return null;
  const { EthereumProvider } = await import('@walletconnect/ethereum-provider');
  return await withTimeout(EthereumProvider.init({
    projectId: WC_PROJECT_ID,
    optionalChains: WC_OPTIONAL_CHAINS,
    /*
     * One wallet in the modal, the one whose row was pressed.
     *
     * The SDK's picker draws 540 wallets, and a row carrying one brand that
     * then offers 540 others is a row that lied — the objection this file
     * already recorded when the row said `Robinhood`. Excluding everything and
     * recommending one leaves the modal doing exactly what the row promised:
     * that wallet's own QR on a desktop, and its own deep link on a phone,
     * both from the registry rather than from URLs collected by hand.
     */
    /*
     * **The SDK's own modal is not used when a wallet was chosen.**
     *
     * It cannot be narrowed to one. `qrModalOptions` is not forwarded — since
     * 2.24 the provider *converts* it for Reown AppKit, and the converter maps
     * exactly two keys: `explorerRecommendedWalletIds` becomes AppKit's
     * `featuredWalletIds`, and `explorerExcludedWalletIds` becomes
     * `excludeWalletIds` — where the documented `'ALL'` sentinel is turned into
     * an **empty list**, which excludes nothing. Every other key, AppKit's own
     * `includeWalletIds` included, is dropped, because the converter builds a
     * fresh object rather than spreading its input.
     *
     * So a row naming one wallet could only ever open a picker offering 540,
     * which is the row-that-lied this file has already rejected once. Found by
     * reading the provider's `dist`; its types still declare the legacy shape,
     * so the compiler accepted two settings in a row that did nothing at all.
     *
     * The pairing URI is ours instead — `display_uri` hands it over and the
     * caller draws it. That is also what the site this was modelled on does.
     */
    showQrModal: false,
    metadata: {
      name: 'liq.fun',
      description: 'A paper-trading skill game on a live price feed.',
      url: location.origin,
      icons: [`${location.origin}/media/icons/icon-192.png`],
    },
  }), WC_PICKER_MS, WC_STALLED) as unknown as WcProvider;
}

/**
 * Connect, and give up only if the picker never appears.
 *
 * `display_uri` is the moment the SDK has something to show: a QR on a desktop
 * and a list of installed wallets on a phone. Before it, silence is a fault
 * and is bounded; after it, the wait belongs to the player and is not. So the
 * timeout is raced against the *event* rather than against the connection, and
 * once the event fires the race is decided by `connect` alone.
 */
async function openPicker(p: WcProvider, onUri?: (uri: string) => void): Promise<void> {
  let shown = false;
  p.on?.('display_uri', ((uri: string) => { shown = true; onUri?.(uri); }) as () => void);
  const connecting = p.connect();
  // Nothing awaits this copy if the stall wins, and an unobserved rejection is
  // an unhandled one.
  connecting.catch(() => undefined);
  const stalled = new Promise<never>((_, reject) => {
    setTimeout(() => { if (!shown) reject(new Error(WC_STALLED)); }, WC_PICKER_MS);
  });
  await Promise.race([connecting, stalled]);
  await connecting;
}

function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e as Error); });
  });
}

/**
 * Open the WalletConnect picker and return whatever answered as a `Wallet`.
 *
 * The SDK's own modal does the part we should not: on a phone it deep-links
 * into each installed wallet by that wallet's own link, and on a desktop it
 * draws a QR. Re-implementing either would mean collecting per-wallet URLs by
 * hand — the thing `mobile.ts` does for four wallets and could not do for this
 * one, because Robinhood publishes none.
 */
/**
 * A pairing started before anybody pressed a row.
 *
 * **Measured, and the wait is not ours**: with the chunk cached, importing the
 * SDK is 49 ms and `init` is 55, while `connect()` takes **1929 ms** to emit
 * `display_uri` — that is the relay being reached, the project id checked and
 * a pairing topic created and subscribed. It used to hide behind the row's
 * `Check your wallet…`; opening the screen on the press put it on display.
 *
 * The URI is not the wallet's, though — it is a pairing anybody may scan, and
 * the wallet is only where we send it. So it can be made *before* the choice,
 * while the player is reading three rows, and the press then has a code in
 * hand.
 *
 * What it costs: a player who opens the panel and closes it has opened one
 * socket and created one pairing they never used. That is exactly what
 * pressing a row did a second later anyway, and an unused pairing expires on
 * its own.
 */
type WarmPairing = {
  /** The connection itself, resolved when a wallet approves. */
  promise: Promise<void>;
  uri: string | null;
  /** When the URI arrived, because a pairing does not stay valid forever. */
  at: number;
  waiting: ((uri: string) => void)[];
};

let warm: WarmPairing | null = null;

/** A pairing URI is good for minutes, not hours; past this, start again. */
const WARM_GOOD_MS = 3 * 60_000;

const dropWarm = () => { warm = null; };

/**
 * Start pairing now, so the code is there when a row is pressed.
 *
 * Idempotent and silent: it is an optimisation, and every failure in it must
 * leave the ordinary path — pressing a row and waiting — exactly as it was.
 */
export function warmWalletConnect(): void {
  if (warm || !WC_PROJECT_ID) return;
  const state: WarmPairing = {
    promise: Promise.resolve(), uri: null, at: 0, waiting: [],
  };
  warm = state;
  state.promise = (async () => {
    const p = await initWalletConnect();
    /*
     * A restored session needs no pairing at all, and pairing anyway would
     * throw away the one this browser already has.
     */
    if (!p || p.session) { dropWarm(); return; }
    await openPicker(p, (uri) => {
      state.uri = uri;
      state.at = Date.now();
      for (const f of state.waiting) f(uri);
      state.waiting = [];
    });
  })();
  // Nobody awaits this until a row is pressed, and an unobserved rejection is
  // an unhandled one.
  state.promise.catch(() => { if (warm === state) dropWarm(); });
}

/**
 * The warm pairing's URI, if there is a usable one, **without awaiting**.
 *
 * A phone needs it synchronously. iOS allows a navigation to another app when
 * it happens inside the tap that asked for it, and hesitates when it does not:
 * a `location.href` set even one microtask later gets `Open this page in …?`
 * put in front of it, or nothing at all. Every `await` between the press and
 * the navigation — even one that resolves immediately — is outside the gesture
 * as far as Safari is concerned.
 *
 * So the caller reads this first and goes, then does the asynchronous work.
 */
export function pairingUri(): string | null {
  if (!warm?.uri) return null;
  return Date.now() - warm.at > WARM_GOOD_MS ? null : warm.uri;
}

/**
 * The pairing to show: the one already in flight, or a fresh one.
 *
 * A warm pairing is taken only while its URI is young enough to still work —
 * WalletConnect expires them, and a code that scans into nothing is worse than
 * one that took two seconds to appear.
 */
async function usePairing(p: WcProvider, onUri?: (uri: string) => void): Promise<void> {
  const w = warm;
  if (!w || (w.at && Date.now() - w.at > WARM_GOOD_MS)) {
    dropWarm();
    await openPicker(p, onUri);
    return;
  }
  if (w.uri) onUri?.(w.uri);
  else if (onUri) w.waiting.push(onUri);
  try {
    await w.promise;
  } finally {
    if (warm === w) dropWarm();
  }
}

export async function connectWalletConnect(o: {
  /** Registry id of the wallet whose row was pressed. See `initWalletConnect`. */
  walletId?: string;
  /** The wallet's name, for the row and for anything it has to say. */
  name?: string;
  /**
   * The pairing URI, the moment there is one.
   *
   * With the SDK's modal off this is the whole of the connect step: the caller
   * draws it as a QR on a desktop and follows it into the wallet on a phone.
   */
  onUri?: (uri: string) => void;
  /**
   * The wallet's own artwork, from the caller, because the provider has none
   * to give: WalletConnect is a pairing protocol rather than a wallet. Without
   * it the screen that says yes falls back to the wallet's initial.
   */
  icon?: string;
} = {}): Promise<Wallet> {
  const p = await initWalletConnect();
  if (!p) throw new Error('WalletConnect is not configured');
  /*
   * A session restored from a previous visit needs no picker — but it may
   * belong to a *different* wallet than the row just pressed, and reusing it
   * would sign the player in as somebody they did not choose. Dropped first
   * when a specific wallet was asked for.
   */
  if (p.session && o.walletId) {
    await forgetWalletConnect(p);
    // That provider is disconnected, so a pairing warmed on it is dead too.
    dropWarm();
  }
  if (!p.session) await usePairing(p, o.onUri);
  /*
   * A session with no Ethereum network in it cannot be used for anything, and
   * every request on it fails with an SDK sentence about chain ids that says
   * nothing a player can act on. Said plainly here instead, where we know it.
   *
   * **And the bad session is thrown away on the way out.** The SDK stores
   * sessions and reuses them, so without this a session that connected badly
   * once is restored on every later tap and the same failure repeats word for
   * word — the picker never opens again, so there is no way for the player to
   * choose differently. That is exactly how the first chain-id fault looked
   * after it had already been fixed.
   */
  if (!alignChain(p).length) {
    await forgetWalletConnect(p);
    throw new Error('That wallet connected without an Ethereum network. Reconnect and allow one.');
  }
  wcProvider = p;
  /*
   * The wallet is named by its **registry id**, not by the constant string
   * `walletconnect`, because the payment screen has to know *which* wallet
   * paired: Robinhood is offered Robinhood Chain and nothing else, and every
   * other wallet is offered everything but. A name would have done and is
   * fragile — the id is the key the row was chosen by.
   */
  if (o.walletId) rememberWallet(o.walletId);
  /*
   * The address comes out of the session rather than out of a request — see
   * `sessionAddress`. `evmWallet`'s own `connect` asks the wallet, which is
   * right for an injected provider answering in-page and wrong here, where it
   * is a relay round trip that wakes the app again for something we were
   * already told.
   */
  return evmWallet(
    o.walletId ?? 'walletconnect', o.name ?? 'WalletConnect', o.icon, p,
    sessionAddress(p) ?? undefined,
  );
}

/*
 * One-click auth was here, and it broke the wallet it was built for.
 *
 * `authenticate()` sends a session proposal carrying a SIWE request. A wallet
 * that does not implement `wc_sessionAuthenticate` does not fall back and does
 * not complain — it shows **nothing at all**. Reported from Robinhood Wallet:
 * the code scanned and no approval screen appeared, where the same wallet had
 * been connecting and signing perfectly well the day before.
 *
 * The dapp-side fallback this file was so pleased with never runs, because
 * from here the pairing looks alive: the URI was published, the wallet fetched
 * it, and the promise simply waits. Nothing local can see the difference —
 * which is the second time in one evening that a fallback looked exactly like
 * success while doing nothing, and the first time it cost the connection
 * outright rather than the step after it.
 *
 * So the flow is a plain `connect()` and a separate `personal_sign`, which is
 * what a wallet's own screens are built around. Two approvals is the price and
 * it is not a high one: the owner's own screenshot of that second screen is
 * what proved the path worked.
 *
 * If it is ever tried again, the thing to establish *first* is how to know a
 * wallet supports it — the registry does not say, and asking by proposing is
 * what leaves a player looking at a code that does nothing.
 */
/**
 * The session this browser already has, if any, without opening anything.
 *
 * Paying happens after signing in and usually in the same page, where the
 * provider above is still in hand. It survives a reload too — the SDK keeps
 * its session — so this re-initialises to pick that up rather than sending
 * somebody back through the picker to spend a dollar.
 */
/**
 * Drop the pairing on purpose, so the next tap opens the picker.
 *
 * The one way back for somebody who connected the wrong wallet. Without it the
 * menu could name the wallet and offer nothing to do about it, which is the
 * dead end this project keeps deciding is worse than no route at all.
 *
 * It only forgets *here*: the wallet's own app still lists liq.fun among its
 * connections until somebody removes it there. Saying so is the honest limit —
 * a dapp cannot revoke a session from the wallet's side.
 */
/**
 * Which wallet this browser paired with, kept across reloads.
 *
 * The pairing itself survives a reload — the SDK keeps its session — but the
 * `connected` state in `Menu` does not, and after the signature a returning
 * player has a session and no wallet object at all. Without this the payment
 * screen could not tell a Robinhood player from a MetaMask one and would fall
 * back to offering every network.
 *
 * A display cache and nothing more, exactly like the coin total: it decides
 * which rows are drawn and never what may be spent, which the balance and the
 * relay decide between them. Wrong, it shows a row too many or too few, and
 * `chainsForWallet` errs toward too many for that reason.
 */
const WALLET_KEY = 'liq.wallet';

export function rememberWallet(id: string): void {
  try { localStorage.setItem(WALLET_KEY, id); } catch { /* private mode */ }
}

export function rememberedWallet(): string | null {
  try { return localStorage.getItem(WALLET_KEY); } catch { return null; }
}

export function forgetRememberedWallet(): void {
  try { localStorage.removeItem(WALLET_KEY); } catch { /* private mode */ }
}

/**
 * Which wallet the SDK should wake for a request, and why we have to say.
 *
 * `sign-client` deep-links by itself on every `request`: before publishing it
 * reads `WALLETCONNECT_DEEPLINK_CHOICE` — `localStorage` first, its own
 * storage after — and opens `<href>/wc?requestId=…&sessionTopic=…`. Normally
 * the SDK's own modal writes that key when the player picks a wallet in it.
 * Ours is off, and we follow the pairing URI into the wallet ourselves, so
 * **nothing wrote it** — and whatever was in there from an earlier visit went
 * on deciding which app woke up.
 *
 * Reported exactly that way: paired with MetaMask on a phone, came back, and
 * pressing Pay opened **Robinhood Wallet**, which had been paired on that
 * phone days before. The session was MetaMask's, so the request went to
 * MetaMask; only the app brought to the front was wrong, which is the worst
 * shape of this bug — the player is handed a wallet that shows them nothing
 * and the transaction is waiting in the other one.
 *
 * So it is written at the moment we jump, and cleared when we do not: on a
 * desktop the wallet is on somebody's phone, and a stale entry would have the
 * SDK trying to open an app this machine does not have on every request.
 */
export function rememberWalletDeepLink(href: string | null, name?: string): void {
  try {
    if (href) localStorage.setItem(WC_DEEPLINK_KEY, JSON.stringify({ href, name: name ?? '' }));
    else localStorage.removeItem(WC_DEEPLINK_KEY);
  } catch { /* private mode, and a redirect is not worth failing a sign-in for */ }
}

/**
 * Point a WalletConnect session at the chain the player picked, before we ask
 * it for anything.
 *
 * Reported: paid on Arbitrum, and MetaMask showed the sign-in request on
 * **Base**. It was telling the truth — the provider's `chainId` is where every
 * request goes, it starts at whatever the session came up on, and the message
 * takes its `Chain ID` from `eth_chainId` on the same provider. So the whole
 * errand said Base until the transfer, which switches, arrived to contradict
 * it.
 *
 * Writing the public field is the way to move it: `setDefaultChain` belongs to
 * a different provider and does nothing here, and `setChainId` is protected
 * and fires `wallet_switchEthereumChain` — a prompt where none is wanted. Both
 * of those are recorded in CLAUDE.md as things that were tried.
 *
 * Injected wallets are left alone: they are on whatever network their own UI
 * says, `payWithEvmWallet` asks them to switch before sending, and pretending
 * otherwise here would be a claim rather than a change.
 */
export function alignEvmChain(wallet: Wallet, chainId: number): void {
  const p = wallet.raw;
  if (!p || p !== (wcProvider as unknown as Eip1193 | null)) return;
  if (!approvedChains(wcProvider as WcProvider).includes(chainId)) return;
  (wcProvider as WcProvider).chainId = chainId;
}

/**
 * Whether this wallet is the WalletConnect pairing rather than something
 * injected into the page. The two differ in the one way the payment screen
 * cares about: a paired wallet is another app, so every prompt it shows costs
 * a switch of apps, while an injected one prompts right here.
 */
export function isPaired(w: Wallet): boolean {
  return !!w.raw && w.raw === (wcProvider as unknown as Eip1193 | null);
}

/**
 * The wallet the SDK would wake, for offering as a link when it did not.
 *
 * Written by `rememberWalletDeepLink` at the moment of the jump, so it names
 * the app the player actually paired with. A link rather than a navigation:
 * iOS follows a link to another app and is far less willing to let script open
 * one, which is the rule the pairing fallback already lives by.
 */
export function walletDeepLink(): { href: string; name: string } | null {
  try {
    const raw = localStorage.getItem(WC_DEEPLINK_KEY);
    const v = raw ? JSON.parse(raw) as { href?: string; name?: string } : null;
    return v?.href ? { href: v.href, name: v.name || 'your wallet' } : null;
  } catch { return null; }
}

const WC_DEEPLINK_KEY = 'WALLETCONNECT_DEEPLINK_CHOICE';

export async function disconnectWallet(): Promise<void> {
  forgetRememberedWallet();
  rememberWalletDeepLink(null);
  dropWarm();
  const p = wcProvider ?? await restoreWalletConnect().catch(() => null);
  if (p) await forgetWalletConnect(p);
  wcProvider = null;
}

/** Drop a session that cannot be used, so the next tap opens the picker. */
async function forgetWalletConnect(p: WcProvider): Promise<void> {
  wcProvider = null;
  // The next caller wants a provider without this one's session, so the
  // memoised init goes with it.
  initOnce = null;
  await p.disconnect?.().catch(() => undefined);
}

async function restoreWalletConnect(): Promise<WcProvider | null> {
  if (wcProvider) return wcProvider;
  if (!WC_PROJECT_ID) return null;
  const p = await initWalletConnect().catch(() => null);
  if (!p?.session) return null;
  alignChain(p);
  wcProvider = p;
  return p;
}

/**
 * A chain by the name a player would recognise, for the one message that has
 * to list them. Numbers are ours; a wallet's own screen says "Base".
 */
const chainName = (id: number) =>
  ({
    1: 'Ethereum', 10: 'Optimism', 137: 'Polygon',
    8453: 'Base', 42161: 'Arbitrum', 4663: 'Robinhood Chain',
  } as Record<number, string>)[id]
  ?? `chain ${id}`;

/**
 * Pay from the wallet that signed in, rather than by copying an address.
 *
 * The whole point of holding a provider: we build the transfer, so "wrong
 * network", "wrong amount" and "wrong token" — the one mistake on that screen
 * that costs real money — stop being the player's to make. They confirm a
 * filled-in payment and we get the hash back.
 *
 * EVM only. The Solana equivalent is a Solana Pay URL, which the wallet reads
 * and composes itself; building an SPL transfer here would mean program-address
 * derivation, curve arithmetic and transaction serialisation, and that is a
 * library rather than a function.
 *
 * Returns the transaction hash. Throws what the wallet threw — a rejection
 * included, which the caller reads as somebody changing their mind.
 */
/**
 * What to tell a wallet that does not know a network, keyed by chain id.
 *
 * Only Robinhood Chain is here: Base and Arbitrum are in every wallet already,
 * and a list of networks we ask people's wallets to add is a list worth
 * keeping as short as it can be.
 *
 * Every field was read off the chain itself rather than recalled —
 * `eth_chainId` answered `0x1237`, the RPC is the one Robinhood publishes, and
 * gas is ETH because it is an Arbitrum Orbit rollup settling to Ethereum. A
 * wrong value here does not fail loudly; it adds a network under a name that
 * does not match what it is.
 */
const ADD_CHAIN: Record<number, unknown> = {
  4663: {
    chainId: '0x1237',
    chainName: 'Robinhood Chain',
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: ['https://rpc.mainnet.chain.robinhood.com'],
    blockExplorerUrls: ['https://robinhoodchain.blockscout.com'],
  },
};

export async function payWithEvmWallet(i: {
  /** The address that signed in; only the wallet holding it will do. */
  from: string;
  /** Decimal chain id, so the wallet can be asked to switch to it first. */
  chainId: number;
  /** The stablecoin contract on that chain — USDC, or USDG on chain 4663. */
  token: string;
  to: string;
  amountMicro: number;
}): Promise<string> {
  const wallets = await discoverEvm();
  let provider: Eip1193 | null = null;
  /** Whether this is the WalletConnect session rather than something injected. */
  let paired = false;
  for (const w of wallets) {
    if (!w.raw) continue;
    /*
     * `eth_accounts`, not `eth_requestAccounts`: the player signed in with
     * this wallet moments ago, so it is already connected and this asks
     * without prompting. Prompting every wallet in turn to find the right one
     * would be a row of popups.
     */
    const accounts = await w.raw.request({ method: 'eth_accounts' }).catch(() => []) as string[];
    if (accounts?.some((a) => a.toLowerCase() === i.from.toLowerCase())) {
      provider = w.raw;
      break;
    }
  }
  /*
   * Nothing injected holds this address, so try the WalletConnect session.
   * Second rather than first: an injected wallet is in this page and answers
   * instantly, while this may re-initialise an SDK and talk to a relay.
   */
  if (!provider) {
    const wc = await restoreWalletConnect();
    const accounts = await wc?.request({ method: 'eth_accounts' }).catch(() => []) as string[];
    if (wc && accounts?.some((a) => a.toLowerCase() === i.from.toLowerCase())) {
      /*
       * The session has to carry the chain, and a WalletConnect session
       * carries only what the wallet agreed to. Requesting on one it did not
       * approve is refused by the SDK before the wallet ever sees it —
       * `Missing or invalid. request() chainId: eip155:8453` — which is a
       * sentence about our own handshake dressed up as a wallet error.
       *
       * Said here instead, naming what the wallet did approve, because that
       * is the one fact the next person needs and the only place it exists.
       */
      const have = approvedChains(wc);
      if (!have.includes(i.chainId)) {
        throw new Error(
          `This wallet connected without ${chainName(i.chainId)}.`
          + (have.length ? ` It offered ${have.map(chainName).join(', ')}.` : '')
          + ' Reconnect and allow it, or pay from another wallet.',
        );
      }
      wc.chainId = i.chainId;
      provider = wc;
      paired = true;
    }
  }
  if (!provider) throw new Error('that wallet is not connected in this browser');

  /*
   * Ask for the right network before sending, because a transfer submitted on
   * the wrong one is a real payment to a real address that our watcher is not
   * reading. A refusal here is not fatal — the wallet may already be there, or
   * may not know the chain — so it is attempted and then the send decides.
   */
  const hexChain = `0x${i.chainId.toString(16)}`;
  /*
   * And not over WalletConnect, where it is a prompt that buys nothing. A
   * paired request carries its own chain — the session was checked for it
   * above and `chainId` routes it — so the wallet shows the transfer on the
   * right network without being asked to move to it first. Asking anyway is
   * an extra approval in a flow this file has just spent two fixes shortening.
   */
  if (!paired) await provider.request({
    method: 'wallet_switchEthereumChain',
    params: [{ chainId: hexChain }],
  }).catch(async (e: unknown) => {
    /*
     * `4902` is the wallet saying it has never heard of this network, and it
     * is the ordinary answer for Robinhood Chain in a wallet that is not
     * Robinhood's. Offering a chain in the purse list and then having the
     * send fail on it would be an offer we could not honour, so the chain is
     * described once and the switch retried.
     *
     * Only for chains we describe below, and only on that code: any other
     * failure means the wallet is already there, or has its own reason, and
     * the send is a better judge of it than a second popup.
     */
    const code = (e as { code?: number } | null)?.code;
    const add = ADD_CHAIN[i.chainId];
    if (code !== 4902 || !add) return undefined;
    await provider!.request({ method: 'wallet_addEthereumChain', params: [add] })
      .catch(() => undefined);
    return provider!.request({
      method: 'wallet_switchEthereumChain', params: [{ chainId: hexChain }],
    }).catch(() => undefined);
  });

  return String(await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from: i.from, to: i.token, data: erc20TransferData(i.to, i.amountMicro), value: '0x0' }],
  }));
}


/*
 * **The Solana half is back — 4 Sep 2026.**
 *
 * It went on 3 Sep with the injected wallet list, on the reasoning that there
 * was no panel to put a Solana wallet in. That reasoning held until Phantom
 * was asked for: Phantom does not pair over WalletConnect at all — their own
 * documentation says the provider-method deeplinks are Solana only, and
 * AppKit's table of exceptions says the same from the other side — so the way
 * to it is its own browser, where it announces itself, and its own chain.
 *
 * Restored from `9ac3400^` rather than rewritten, which is the same choice
 * WalletConnect's own restoration made a day earlier: every measurement and
 * every fault below is the reason this code is shaped the way it is, and
 * re-deriving them would cost an afternoon to arrive somewhere worse.
 *
 * What comes back with it is the one decision this file asked to be kept:
 * `solana:signIn` over `solana:signMessage`, because there the wallet picks
 * the account and returns the bytes it signed, so the address in the message
 * cannot disagree with the one signing — and the registry filled at module
 * load rather than when the panel opens, which is what once made Phantom
 * vanish from the list entirely.
 *
 * **And it makes Solana a way to pay rather than only a way in.** The relay
 * has watched that chain throughout — `PAY_ADDRESS_SOL`, the watcher and
 * `/solana-tx` never stopped — so this reconnects the browser end of a room
 * that was always lit.
 */

/**
 * Pay from a Solana wallet, with a transaction the relay composed.
 *
 * The mirror of the EVM path, and it exists for the same reason: Solana Pay
 * reached only phones. `solana:` is a deep-link scheme and a desktop extension
 * that has not registered it does nothing at all when the link is pressed —
 * reported from Solflare exactly that way.
 *
 * The transaction arrives unsigned and this hands it to the wallet, which
 * shows it and either signs and sends it or refuses. Returns the signature.
 */
export async function payWithSolanaWallet(i: {
  /** The address that signed in; only the wallet holding it will do. */
  from: string;
  /** Both encodings, straight from the relay. */
  tx: SolanaTx;
  /** The wallet the player signed in with, by name, if remembered. */
  prefer?: string | null;
}): Promise<string> {
  const found = await discoverSolana();
  /*
   * Which wallet to ask, before asking any of them — 20 Oct 2026. Reported:
   * signed in with Solflare, pressed Deposit, and Phantom opened asking to
   * log in; closed, pressed again, and Solflare opened. The loop below
   * `connect`s each wallet to learn its account, and a wallet this site is
   * not trusted by answers `connect` with its login window — Phantom, first
   * in the list. So the wallets are asked silently first (`silentAddress`, no
   * window), the one holding the signed-in address goes first, then the one
   * remembered at sign-in, then the rest; only a wallet that could not answer
   * silently is ever prompted, and only after the likely one.
   */
  const held = found.length > 1
    ? await Promise.all(found.map((w) => w.silentAddress?.().catch(() => null) ?? Promise.resolve(null)))
    : [];
  const rank = (w: (typeof found)[number], k: number) =>
    held[k] === i.from ? 0 : i.prefer && w.name === i.prefer ? 1 : held[k] ? 3 : 2;
  const wallets = found.map((w, k) => ({ w, r: rank(w, k) })).sort((a, b) => a.r - b.r)
    // A wallet that answered silently with another account holds the wrong one.
    .filter((x) => x.r !== 3).map((x) => x.w);
  /*
   * Two different failures, and they used to share one sentence.
   *
   * A wallet that is simply not here is one thing; a wallet that is here,
   * holds the address that signed in, and cannot be asked to send is another
   * — and that second case is real. `sendTransaction` comes from the Wallet
   * Standard's `solana:signAndSendTransaction`, and a wallet reached through
   * the injected shim has no such feature to offer. Telling somebody their
   * wallet is not connected while it sits in front of them signed in is the
   * kind of message that gets debugged for an hour.
   */
  let hereButMute = '';
  for (const w of wallets) {
    const send = w.sendTransaction;
    /*
     * `connect` to learn the accounts. A wallet the player signed in with
     * moments ago is already trusted, so this does not prompt — and it is the
     * only way to ask a Wallet Standard wallet which account it is on.
     */
    const { address } = await w.connect().catch(() => ({ address: '' }));
    if (address !== i.from) continue;
    if (!send) { hereButMute = w.name; continue; }
    return send(i.tx);
  }
  /*
   * Reached only by a wallet that neither registers the Wallet Standard's send
   * feature nor offers `request` — so not Phantom, and nothing we can name.
   * The old wording here told the player to open liq.fun in their wallet's own
   * browser, which is where they already were, and read as being sent back out
   * of the app.
   */
  if (hereButMute) {
    throw new Error(`${hereButMute} did not offer a way to send a transaction.`);
  }
  throw new Error('that wallet is not connected in this browser');
}

type StdAccount = {
  address: string;
  chains: readonly string[];
  features: readonly string[];
};

type StdWallet = {
  name: string;
  icon?: string;
  chains: readonly string[];
  accounts: readonly StdAccount[];
  features: Record<string, unknown>;
};

type ConnectFeature = { connect(input?: { silent?: boolean }): Promise<{ accounts: readonly StdAccount[] }> };
type SignInFeature = {
  signIn(input: {
    domain?: string; address?: string; statement?: string; uri?: string;
    version?: string; chainId?: string; nonce?: string; issuedAt?: string;
  }): Promise<readonly {
    account: StdAccount; signedMessage: Uint8Array; signature: Uint8Array;
  }[]>;
};
type SendFeature = {
  signAndSendTransaction(input: {
    account: StdAccount; transaction: Uint8Array; chain: string;
  }): Promise<readonly { signature: Uint8Array }[]>;
};
type SignMessageFeature = {
  signMessage(input: { account: StdAccount; message: Uint8Array }):
    Promise<readonly { signedMessage: Uint8Array; signature: Uint8Array }[]>;
};

const CONNECT = 'standard:connect';
const SEND = 'solana:signAndSendTransaction';
const SIGN_IN = 'solana:signIn';
const SIGN_MESSAGE = 'solana:signMessage';

/** Supabase wants the signature base64; `btoa` is the whole of it. */
export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** The other way, for the two encodings the relay sends a transaction in. */
export const fromBase64 = (s: string) =>
  Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * The registry, filled from the moment this module loads.
 *
 * **Not from the moment the panel opens**, which is what it was and why
 * Phantom disappeared. A wallet dispatches `register-wallet` once, as the
 * document loads; a listener attached later misses it, and whether the wallet
 * answers a late `app-ready` as well is up to the wallet — Solflare does,
 * Phantom evidently does not. Listening from module load catches the ones that
 * announce early, and the `app-ready` still catches the ones that load late.
 */
const registered = new Map<string, StdWallet>();

const walletApi = {
  register(w: StdWallet) {
    if (w?.name && w.features) registered.set(w.name, w);
    return () => { /* wallets do not unregister themselves here */ };
  },
};

/** Say we are ready. Cheap, and the only thing a late wallet listens for. */
const announce = () =>
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready', { detail: walletApi }));

if (typeof window !== 'undefined') {
  window.addEventListener('wallet-standard:register-wallet', (e: Event) => {
    const give = (e as CustomEvent<(a: typeof walletApi) => void>).detail;
    if (typeof give === 'function') give(walletApi);
  });
  /*
   * Announced more than once, because the two sides race and neither controls
   * the order. An extension's content script runs at document start, well
   * before a module bundle; a wallet that dispatched `register-wallet` then
   * and does not keep an `app-ready` listener can only be caught if it is
   * still initialising when we ask. So: now, at DOM ready, and at load.
   * Three dispatches of an event nobody else listens for cost nothing.
   */
  announce();
  document.addEventListener('DOMContentLoaded', announce);
  window.addEventListener('load', announce);
}

export function discoverSolana(waitMs = 300): Promise<Wallet[]> {
  return new Promise((resolve) => {
    // Asked again, for a wallet that finished starting up since the last time.
    announce();

    setTimeout(() => {
      const out: Wallet[] = [];
      for (const w of registered.values()) {
        /*
         * The feature is the test, and `chains` is not consulted.
         *
         * `solana:signIn` and `solana:signMessage` are namespaced: a wallet
         * offering either is a Solana wallet, and nothing else can be inferred
         * more reliably from anywhere. Requiring `chains` to name a `solana:`
         * entry as well was an extra condition that could only ever exclude —
         * the field is "chains supported", implementations differ on whether
         * that means all of them or only the connected one, and a wallet that
         * leaves it empty is not thereby less able to sign.
         */
        if (!w.features[SIGN_IN] && !w.features[SIGN_MESSAGE]) continue;
        out.push(standardWallet(w));
      }
      /*
       * The legacy shim, for a wallet the standard did not reach.
       *
       * It used to run only when *nobody* registered, on the EVM side's rule —
       * and that hid Phantom the moment Solflare started registering, because
       * one wallet answering made the list non-empty. Keyed on the name
       * instead: a wallet already in the list is not added twice, and one that
       * only injects still gets in.
       */
      const legacy = legacySolana();
      if (legacy && !out.some((w) => w.name === legacy.name)) out.push(legacy);
      resolve(out);
    }, waitMs);
  });
}

function standardWallet(w: StdWallet): Wallet {
  return {
    id: `solana:${w.name}`,
    name: w.name,
    icon: w.icon,
    chain: 'solana',
    /*
     * `solana:signIn` when the wallet has it, and it is worth preferring for a
     * reason beyond tidiness: the wallet picks the account *and* returns the
     * bytes it signed, so the address in the message cannot disagree with the
     * one signing. Phantom refuses to show a sign-in request when they differ,
     * which is exactly the failure this path cannot produce.
     */
    signIn: w.features[SIGN_IN]
      ? async (input) => {
        const [out] = await (w.features[SIGN_IN] as SignInFeature).signIn(input);
        if (!out) throw new Error('the wallet returned no signature');
        return {
          address: out.account.address,
          // What was signed, not what we asked for — the wallet is allowed to
          // have modified it, and Supabase must verify the same bytes.
          message: new TextDecoder().decode(out.signedMessage),
          signature: toBase64(out.signature),
        };
      }
      : undefined,
    sendTransaction: w.features[SEND]
      ? async ({ transaction, chain }: SolanaTx) => {
        const connect = w.features[CONNECT] as ConnectFeature | undefined;
        const accounts = connect ? (await connect.connect()).accounts : w.accounts;
        const account = accounts?.[0];
        if (!account) throw new Error('the wallet did not report an account');
        const [out] = await (w.features[SEND] as SendFeature).signAndSendTransaction({
          account, transaction: fromBase64(transaction), chain,
        });
        if (!out) throw new Error('the wallet returned no signature');
        return toBase64(out.signature);
      }
      : undefined,
    /*
     * `silent: true` is the Wallet Standard's way of asking for an account
     * only if the site is already trusted — no window opens.
     */
    silentAddress: async () => {
      if (w.accounts?.[0]?.address) return w.accounts[0].address;
      const connect = w.features[CONNECT] as ConnectFeature | undefined;
      if (!connect) return null;
      const out = await withTimeout(connect.connect({ silent: true }), 1500, 'no silent answer').catch(() => null);
      return out?.accounts?.[0]?.address ?? null;
    },
    async connect() {
      const connect = w.features[CONNECT] as ConnectFeature | undefined;
      const accounts = connect ? (await connect.connect()).accounts : w.accounts;
      const account = accounts?.[0];
      if (!account?.address) throw new Error('the wallet did not report an account');
      return {
        address: account.address,
        sign: async (message: string) => {
          const f = w.features[SIGN_MESSAGE] as SignMessageFeature | undefined;
          if (!f) throw new Error(`${w.name} cannot sign a message`);
          const [out] = await f.signMessage({
            account, message: new TextEncoder().encode(message),
          });
          if (!out) throw new Error('the wallet returned no signature');
          return toBase64(out.signature);
        },
      };
    },
  };
}

type LegacyProvider = {
  isPhantom?: boolean;
  publicKey?: { toString(): string } | null;
  connect(opts?: { onlyIfTrusted?: boolean }): Promise<{ publicKey: { toString(): string } }>;
  signMessage(data: Uint8Array, encoding?: string): Promise<{ signature: Uint8Array }>;
  /** Phantom's Sign In With Solana: connect and sign in one approval. */
  signIn?(input: Record<string, string>): Promise<{
    address: { toString(): string }; signedMessage: Uint8Array; signature: Uint8Array;
  }>;
  /** Phantom's generic channel. The only way to send from this path. */
  request?(args: { method: string; params?: unknown }): Promise<unknown>;
};

/** A wallet that injects a provider but never learned to register itself. */
function legacySolana(): Wallet | null {
  const w = window as unknown as { solana?: LegacyProvider; phantom?: { solana?: LegacyProvider } };
  const p = w.phantom?.solana ?? w.solana;
  if (!p?.connect || !p.signMessage) return null;
  return {
    id: 'solana:legacy',
    name: p.isPhantom ? 'Phantom' : 'Solana wallet',
    /*
     * The one bundled wallet mark in the project, and only for this path.
     *
     * A wallet reached through the Wallet Standard hands us its own icon, which
     * is always current and always right. An injected provider has none to
     * give, and the row then showed a placeholder initial while every other row
     * had a logo — which reads as a fault rather than as a wallet.
     *
     * It is Phantom's own artwork, downscaled from the file the owner supplied,
     * kept in `media/phantom.jpg` so the source of the pixels is on record.
     * Not traced and not redrawn: this project has already learned twice, on
     * the Base and Arbitrum marks, that a logo is a fact about somebody else
     * and no amount of care in recalling it beats reading it.
     *
     * The cost is staleness — a rebrand leaves us shipping the old mark — and
     * that is why it is the fallback and never a preference.
     */
    icon: p.isPhantom ? PHANTOM_MARK : undefined,
    chain: 'solana',
    /*
     * Phantom's own `signIn` — 15 Oct 2026. Reported from Phantom's mobile
     * browser: the player approved a connection and then had to approve a
     * sign-in as well, where Solflare (which registers, and so reaches
     * `solana:signIn`) asked once. The injected provider has the same call,
     * connecting and signing in one window. A wallet without it keeps the
     * two-step `connect` below.
     */
    signIn: typeof p.signIn === 'function'
      ? async (input) => {
        const out = await p.signIn!(input);
        return {
          address: out.address.toString(),
          message: new TextDecoder().decode(out.signedMessage),
          signature: toBase64(out.signature),
        };
      }
      : undefined,
    // `onlyIfTrusted` is the injected provider's no-prompt connect.
    silentAddress: async () => {
      if (p.publicKey) return p.publicKey.toString();
      const out = await withTimeout(p.connect({ onlyIfTrusted: true }), 1500, 'no silent answer').catch(() => null);
      return out?.publicKey?.toString() ?? null;
    },
    /*
     * Sending from an injected provider, which has no Wallet Standard feature
     * to do it with.
     *
     * This path was missing entirely and a player found the hole: signed in
     * inside Phantom's own mobile browser, pressed pay, and was told the
     * wallet was not connected while it sat in front of them. Phantom does not
     * register through the Wallet Standard, so inside its own browser — the
     * one place a phone can hold a wallet at all — it is only ever this.
     *
     * **The transaction goes in whole, under both names, and the documentation
     * says otherwise.** Phantom's injected form is documented as
     * `params: { message: bs58(transaction.serializeMessage()) }`, and its
     * deeplink form as `transaction`, base58 of the whole thing. Sent as
     * documented, a real Phantom answered `Reached end of buffer unexpectedly`.
     *
     * That string is `Transaction.from`'s, and it identifies the fault
     * exactly. Reproduced locally against the same bytes: `Message.from`
     * parses them (1 instruction, 5 keys) and `Transaction.from` gives that
     * error — as does an empty buffer. So Phantom fed something to a
     * *transaction* deserialiser, which leaves two readings, and both are
     * satisfied by sending the whole transaction under both names:
     *
     *   - it read `message` and parsed it as a transaction; or
     *   - it read `transaction`, which was absent, and parsed nothing.
     *
     * The third reading — it read `message` and parsed it as a message — is
     * ruled out by the observation itself, because that is what was sent and
     * it would have worked.
     *
     * Guarded on `request` existing, so an injected wallet without it says so
     * plainly rather than throwing something unreadable.
     */
    sendTransaction: p.request
      ? async ({ transaction }) => {
        const b58 = toBase58(fromBase64(transaction));
        const out = await p.request!({
          method: 'signAndSendTransaction',
          params: { transaction: b58, message: b58 },
        }) as { signature?: string } | null;
        if (!out?.signature) throw new Error('the wallet returned no signature');
        return out.signature;
      }
      : undefined,
    async connect() {
      const res = await p.connect();
      // What the provider holds now, over what `connect()` happened to return:
      // some resolve empty when they are already connected, and a missing key
      // becomes an address in the message the wallet will not sign for.
      const address = (p.publicKey ?? res?.publicKey)?.toString();
      if (!address || address === '[object Object]') {
        throw new Error('the wallet did not report an account');
      }
      return {
        address,
        sign: async (message: string) => {
          const { signature } = await p.signMessage(new TextEncoder().encode(message), 'utf8');
          return toBase64(signature);
        },
      };
    },
  };
}

/** Phantom's ghost at 48 px, for the injected path that supplies no icon. */
/*
 * Phantom's own mark, supplied by the owner rather than traced, and the one
 * bundled logo here. Phantom keeps arriving through the injected shim, which
 * has no icon to give, and the mobile list below cannot ask an app that is not
 * running. Everywhere a wallet announces its own icon that icon wins.
 */
export const PHANTOM_MARK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAFS0lEQVR42u2ZW29UVRTH/2tfzplLZ0pv3EINFblrmyaCFI1cX7T64gO++uBn8Sv4EUh40pDKA4kI0ShEI0JALnIxQKChtJ3pTE/PnL3X8uGUUujMtEMLIaY783LmnDn7t9f6r7XX2kPffnMfb8YQQZAhhTdsrAKtAq0CvephVvyNRACB5icYAAKR1wtEBCIwwyXiPYQFRIBAACJjydglYZmVQkkSuJrYEJ09pmudXtOpMzlFhDiSiSf+0f1kYsxrQ8ZC+FUCKYWkBueka63eujvs2x529Rht5jxGqceSmG9fj8+frZbGOchQEyazHMOIIKpy93ozOJTbujtjAwIgLOzlqWskhbIBbe/P9b4d/HCi9PCea8KklmEYAWToSP7Y1x27BrPWwjthLymrUs8+pCACn3CuTQ9/2V7sUD4RopUDUgrRNPdsMF981bH3QMFa8k5EoBQaTQNAafhEsnk9dDjvnIBWxGUEAqIqv/t+5sAnRWPJO07NML+KeBb/6aXMXioNYdmyI+xaayafsLF1gs60RANBHPP+o/k9H7elWlFqoSVm1y4sqWEwaw0RBjO0Ub19wdhoZANaFhABcSwHhwv9e3LsBPSig0SgNN29MXPxfNS3Lejfm4NQadz9+mM1zNDQ4XyYmcXv2WCWG2VEmInk0HBb/5586qaF9Z5SNF3xp7+fqk7J3Zu1rnVm0+bMz6cr1/6KRRBmaP/RgngGKF9QStVPkmrJKpZ9h3L9e3N1aeZsWJ3iJEZxjSKi8jgDUprw+aLK5tX4mH8qQhhDjWpVtUSanQPBBwfb6opmXlqS9k5d7FTjj30QoGejAWjjW7ZS8jPTvGmzxexWAu9nld6yy4iQ1KR7nT70WTEVabMqnRGEavhY+/XLM719tme9FeYPj7S1d+ggVDsHMsJCRACiaWaeS+OtAKXPH/68EISKnTTvCYggLB3det+hAiDpAmxAg0P5uaBLH5x84piFQNKSy5RCPC0D+7IbegO/GM3cYA/vOE3Zqdi9E+9kXnKSx4+cUiQtuYwILkF7l9rzUU5YmqTgupv/Cwt7bpGRf/zQGUutRRkRkhoP7suGWc2MpQM1Mx4DRA/+TcqTrE19XTeKGTiH9i69YyAj0jCyXqaYBK5dmmm5plaEJJZ3doVhRrNfsU5ZaRp7lNy9WQvCFssPERiLLdvDuWW9xPR1v7lwruoSNIkPVV/ODsUO3b3eQBrKWaThe0XSPfW50NNG3bwS/XO1FjatGOu/0ntZ06VtoJib2b9a9m5BqZXempr0LpH0kj20pSejtTMjlbSqbE1DRBBGW0HVtfxT21BU9X/+FinzXPQyQ2kqT7izp6ZsqEiR0qStGn2QnDxeSmJptKcunoe0pibiIMLp76aSRLRWLuF0GiJooyplN3Ki9Pihv/z79Oat4UzEt67GFy9E3kmj3LMIkABEmK7ywhssSDuKMyOl29fjQlGXxpP2Tpv+CJA7N6JzpyrlEocZ+mmkkslWnUMtliAkY2gpvaKpu0caSw/vJbWYg1B5JwSAoDQ0VFT1Z0bKN6/EuTY9E/HJ46WBvdm2op4q+Ts34nu3E1JIozoIyTkQIZsj5qV2rlT3SI8ItVi2vRce/LQwV+ZFVb71d/zHL9XSBGeylKZv5+ASUQrMohQFITVS3hKP9EzDeyHduByP3nfrNhlrqVrhsUeuPMnWIqWZTVcG1pIIiEjkJVGWJOqUqVLmyUtxmnKMoUyOIJifC+Yglo+yeD0kAm2gLVE6MRZpy1/HcUzaVQmweoK2CrQK9P85hRXBm/NvkAhMuvu8EUBAEOI/pjmy7nVNyGEAAAAASUVORK5CYII=';
