import { rememberSignedWallet } from './walletBadge.ts';
import { storedInvite } from './invite.ts';
import { useEffect, useRef, useState } from 'react';
import {
  connectWalletConnect, discoverEvm, discoverSolana, pairingUri,
  rememberWalletDeepLink, warmWalletConnect,
  type Wallet,
} from '../auth/wallet.ts';

import { shortAddress } from '../auth/address.ts';
import { WALLET_APPS, isMobile, walletBrowserUrl } from '../auth/mobile.ts';
import { Qr } from './Qr.tsx';
import { payUrl } from './pay.ts';
import { signInWithSignedMessage, signInWithWallet } from '../auth/supabase.ts';
import { ROBINHOOD_WALLET_ID } from './walletchains.ts';

/** Wallets whose own deeplink protocol signs in from a phone by QR (`server/phantom.ts`). */
type QrApp = 'phantom' | 'solflare';
const QR_APPS: Record<QrApp, { name: string; icon: string }> = {
  phantom: { name: 'Phantom', icon: '/media/wallets/phantom.png' },
  solflare: { name: 'Solflare', icon: '/media/wallets/solflare.png' },
};

/**
 * The three wallets offered, by their WalletConnect registry ids.
 *
 * Read from `explorer-api.walletconnect.com/v3/wallets`, not recalled: a wrong
 * id scopes the modal to a different wallet or to none, and neither fails
 * loudly — the same class of magic number as Pyth's feed ids and Lighter's
 * market ids, and pinned by a test for the same reason.
 *
 * Phantom is deliberately absent. It is in the registry, but the provider here
 * is `@walletconnect/ethereum-provider`, so pairing would connect its Ethereum
 * side — the one this project already records as unable to sign in, because
 * the message needs an EIP-55 checksummed address and Phantom refuses to
 * display a request whose address does not match.
 */
export type WcWallet = {
  /** The wallet's id in the WalletConnect registry. */
  id: string;
  name: string;
  /** Its own URL scheme, for following a pairing URI into it on a phone. */
  scheme: string;
  /**
   * The wallet's own artwork, drawn in its row and in the middle of its
   * pairing code.
   *
   * **Read rather than recalled, and served rather than hot-linked.** The two
   * that were not supplied by the owner come from the WalletConnect registry —
   * the same place these ids come from, so the picture and the id cannot
   * describe different wallets — and are committed under `media/`, because a
   * sign-in screen that loads images from somebody else's host is one whose
   * logos sometimes fail to appear.
   *
   * Absent, the row falls back to the wallet's initial and the code to our own
   * mark, which is what all three did before there was any artwork.
   */
  mark?: string;
};

export const WC_WALLETS: readonly WcWallet[] = [
  {
    id: ROBINHOOD_WALLET_ID,
    name: 'Robinhood Wallet',
    /*
     * The wallet's own scheme, for following the pairing URI into it on a
     * phone. `wc?uri=` is WalletConnect's mobile-linking form rather than
     * anything of the wallet's, which is what makes these a standard and not a
     * guess: a wallet in the registry handles it or it could not pair from a
     * phone at all. Read from the registry, like the ids.
     */
    scheme: 'robinhood-wallet://',
    /*
     * Their own artwork, for the row and for the middle of the pairing code.
     * Supplied by the owner; the other two were read from the WalletConnect
     * registry, which is the same place their ids come from. Served from our
     * own `media/` rather than theirs, which is the whole of the objection
     * this answers. Not to be confused with `media/robinhood_chain.png`, which
     * is the *network's* mark and lives on the payment screen.
     */
    mark: '/media/robinhood.png',
  },
  {
    id: 'c57ca95b47569778a828d19178114f4db188b89b763c899ba0be274e97267d96',
    name: 'MetaMask',
    scheme: 'metamask://',
    mark: '/media/wallets/metamask.png',
  },
];

/**
 * How long the panel says yes before handing over.
 *
 * Long enough to read two words and four characters of an address; short
 * enough that somebody who pressed COIN RUN is not kept from it. The CSS
 * fades the panel out over the last of it, so the two numbers have to agree.
 */
const HOLD_MS = 1400;

/**
 * The way in: sign a sentence with a wallet.
 *
 * One step and no form. There is no email to type, no code to wait for and no
 * redirect to come back from — the whole of it happens in this document, which
 * also means the click that opened this screen is still the gesture the
 * browser needs before it will make a sound.
 *
 * **Every wallet here announced itself.** They are discovered through
 * EIP-6963 rather than guessed at, so the list is what this browser actually
 * has, with each wallet's own name and its own icon supplied by the extension.
 * Nothing is fetched from anywhere — the same rule the Google button used to
 * follow, now applied to a dozen brands we could not have drawn correctly
 * anyway.
 *
 * With none installed the screen says so and points at the two we can name
 * without recommending them out of thin air.
 */

/**
 * Two ways to reach the clipboard, because the modern one is not always given.
 *
 * `navigator.clipboard` needs a secure context *and* a permission the browser
 * may simply refuse — it refused under automation here, with the click coming
 * from a real press. `execCommand('copy')` is deprecated and works: a
 * throwaway textarea, selected and copied, needing nothing but the gesture
 * that is already in hand. The old way is the fallback rather than the choice,
 * and the caller is told which happened so the label can be honest.
 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const el = document.createElement('textarea');
      el.value = text;
      // Off-screen rather than hidden: `display: none` cannot be selected.
      el.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(el);
      el.select();
      const ok = document.execCommand('copy');
      el.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Solana wallets only — 12 Oct 2026, on the owner's call. Money moves on Solana
 * alone now, and a deposit is recognised by the wallet the player signed in
 * with, so an EVM sign-in (MetaMask, Robinhood Wallet over WalletConnect, or
 * an EVM extension) could reach COIN RUN and never fund it. Hidden rather than
 * deleted: the WalletConnect rows and EVM discovery come back by flipping this.
 */
const SOLANA_ONLY = true;

export function SignIn({ onDone, onCancel, auto = false, signNow = false }: {
  /** The wallet that connected, and the address it reported. */
  onDone: (wallet: Wallet, address: string) => void;
  onCancel: () => void;
  /**
   * Opened by a tap that crossed an app boundary — the deep link into a
   * wallet's own browser. Then the signature is asked for without a second
   * press. See the effect below for why that is an attempt rather than a
   * replacement for the button.
   */
  auto?: boolean;
  /**
   * Sign the message here, before saying yes — 13 Oct 2026. Set for the
   * account menu's `Connect wallet`, where signing in is the whole errand: the
   * panel used to announce `wallet connected` and only then ask for the
   * signature, so refusing it left a player told they were connected who was
   * not signed in. With this, `connected` appears only once they are.
   */
  signNow?: boolean;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The wallet that just signed in, while the panel says so and leaves. */
  /*
   * `?signin=ok` draws the beat that says yes, without a wallet.
   *
   * The same hatch this screen carried for the emailed code's accepted state,
   * back for the same reason and a better one: the moment after a pairing is
   * unreachable here — it needs a real wallet approving on a phone — and every
   * fault in an unreachable screen has had to be reported by a player. It
   * draws and nothing more: `onDone` is only ever reached through a real
   * connection, and the stub below cannot connect.
   */
  const [done, setDone] = useState<{ wallet: Wallet; address: string } | null>(
    () => (new URLSearchParams(location.search).get('signin') === 'ok'
      ? {
        wallet: {
          id: WC_WALLETS[0].id,
          name: WC_WALLETS[0].name,
          icon: WC_WALLETS[0].mark,
          chain: 'ethereum',
          connect: async () => { throw new Error('this is a stub wallet'); },
        },
        address: '0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1',
      }
      : null),
  );
  /*
   * Read once. It decides only what the second line of each row says, and a
   * user agent does not change under a running page.
   */
  const [phone] = useState(() => isMobile(navigator.userAgent, navigator.maxTouchPoints));

  /** Whether the URI is on the clipboard, for the one press that says so. */
  const [copied, setCopied] = useState(false);
  /*
   * Start pairing as the panel opens, not as a row is pressed.
   *
   * The URI is not the wallet's — it is a pairing anybody may scan, and the
   * wallet is only where we send it — so it can be made while the player is
   * reading three rows. Measured on the press it took 1.9 s, all of it inside
   * the SDK's `connect()`: reaching the relay, checking the project id and
   * creating a pairing topic. None of that needs to know which row is coming.
   *
   * Silent and best-effort: a failure here leaves the ordinary path exactly as
   * it was, which is pressing a row and waiting.
   */
  useEffect(() => { if (!SOLANA_ONLY) warmWalletConnect(); }, []);

  /*
   * The wallet this page is running *inside*, if it is running inside one.
   *
   * A phone browser cannot hold a wallet — that absence is the whole reason
   * the rows deep-link out. So a provider announcing itself on a phone means
   * exactly one thing: we are in a wallet app's own browser.
   *
   * It was written for Coinbase, which is gone, and is kept because the case
   * it covers is not: somebody who opens liq.fun inside MetaMask's browser
   * would otherwise be shown three pairing rows and no way to use the wallet
   * they are standing in.
   *
   * **Phone only, and that is the whole guard.** On a desktop an announcing
   * extension is an ordinary installed wallet, and offering it here would
   * quietly reverse the decision to have one mechanism on that platform. The
   * asymmetry is not caution, it is what the signal means in each place.
   */
  const [inApp, setInApp] = useState<Wallet[]>([]);
  useEffect(() => {
    if (!phone || SOLANA_ONLY) return;
    let live = true;
    void discoverEvm().then((ws) => { if (live) setInApp(ws); });
    return () => { live = false; };
  }, [phone]);

  /*
   * Solana wallets, asked everywhere rather than on a phone alone.
   *
   * On a desktop these are extensions — Phantom and Solflare both ship one —
   * and on a phone this is how Phantom announces itself inside its own
   * browser. Both are the same protocol asking the same question, so there is
   * no reason to ask it in only one place.
   *
   * Phantom is deliberately absent from `discoverEvm`, so the two lists cannot
   * offer the same wallet twice: its Ethereum side cannot sign in here at all
   * — the message needs an EIP-55 checksummed address and the wallet refuses a
   * request whose address does not match — while `solana:signIn` lets the
   * wallet pick the account and hands back the bytes it signed.
   */
  const [solana, setSolana] = useState<Wallet[]>([]);
  useEffect(() => {
    let live = true;
    void discoverSolana().then((ws) => { if (live) setSolana(ws); });
    return () => { live = false; };
  }, []);

  /*
   * Everything that announced itself in this page. On a phone that can only
   * mean one thing — we are inside a wallet app's own browser — and then it is
   * the whole list, because the pairing rows would be offering a way out of
   * the app the player is standing in.
   *
   * **One row per name, across both families.** Reported twice from inside the
   * Base app: two rows reading `Sign in with Base`, and the second report came
   * after `discoverEvm` had already been made to keep one announcement per
   * name — which is what says the pair is not two EVM providers at all. Base
   * app has a Solana side as well (AppKit tests for `coinbaseSolana` by that
   * name), so one wallet arrives down two protocols and the de-duplication has
   * to happen where the two lists meet rather than inside either one.
   *
   * EVM wins, because the list is built EVM-first and the first of a name is
   * kept. That is a choice with a cost, and the cost is real: inside Base app
   * the player signs in with its EVM address and pays on Base, Arbitrum or
   * Robinhood Chain, and its Solana address is not offered. Better than the
   * alternative, which was two rows that read identically — a choice nobody
   * can make, and one that also switched off the signature on arrival, since
   * that fires only when there is exactly one wallet to fire it for.
   *
   * A wallet whose two sides are genuinely worth telling apart is a wallet
   * with two *names* — Phantom is deliberately absent from `discoverEvm` for
   * its own reason — so nothing that is really a choice is collapsed here.
   */
  const announced = [...inApp, ...solana].filter((w, i, all) =>
    all.findIndex((o) => o.name.trim().toLowerCase() === w.name.trim().toLowerCase()) === i);

  const walletRow = (w: Wallet) => (
    <button
      key={w.id}
      className="signin-wallet"
      disabled={busy !== null}
      onClick={() => void signInWith(w)}
    >
      {w.icon ? (
        <img className="signin-wallet-mark signin-wallet-logo" src={w.icon} alt="" aria-hidden="true" />
      ) : (
        <span className="signin-wallet-mark signin-wallet-initial" aria-hidden="true">
          {w.name.charAt(0)}
        </span>
      )}
      <span className="signin-wallet-two">
        <span>{busy === w.id ? 'Check your wallet…' : `Sign in with ${w.name}`}</span>
      </span>
    </button>
  );

  /*
   * Phantom on a phone, by QR — for a desktop browser with no Solana
   * extension, Safari above all. See `server/phantom.ts` for the protocol.
   */
  /*
   * Solflare too, from 14 Oct 2026 — the same deeplink protocol at its own
   * address; the relay is told which wallet the code is for.
   */
  const [phantomQr, setPhantomQr] = useState<{ id: string; url: string; code: string; wallet: QrApp } | null>(null);
  const [phantomStep, setPhantomStep] = useState<'waiting' | 'connected'>('waiting');
  const startPhantomQr = async (wallet: QrApp = 'phantom') => {
    if (busy || done) return;
    setError(null);
    const url = payUrl(location.search, '/phantom/start');
    if (!url) { setError('Not connected to the server.'); return; }
    try {
      const res = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ domain: location.host, uri: `${location.origin}${location.pathname}`, wallet }),
      });
      const j = await res.json() as { ok: boolean; id?: string; url?: string; code?: string; reason?: string };
      if (!j.ok || !j.id || !j.url) throw new Error(j.reason ?? 'could not start');
      setPhantomStep('waiting');
      setPhantomQr({ id: j.id, url: j.url, code: j.code ?? '', wallet });
    } catch (e) {
      setError(humanWalletError(e));
    }
  };
  useEffect(() => {
    if (!phantomQr) return undefined;
    let live = true;
    const t = setInterval(async () => {
      const url = payUrl(location.search, '/phantom/status', { id: phantomQr.id });
      if (!url) return;
      try {
        const st = await (await fetch(url, { cache: 'no-store' })).json() as
          { state: string; address?: string; message?: string; signature?: string; reason?: string };
        if (!live) return;
        if (st.state === 'connected') setPhantomStep('connected');
        else if (st.state === 'signed' && st.address && st.message && st.signature) {
          clearInterval(t);
          await signInWithSignedMessage(st.message, st.signature);
          const app = QR_APPS[phantomQr.wallet];
          rememberSignedWallet(app.name);
          const wallet: Wallet = {
            id: `${phantomQr.wallet}-qr`, name: app.name, icon: app.icon, chain: 'solana',
            connect: async () => { throw new Error('signed in on your phone'); },
          };
          setPhantomQr(null);
          setDone({ wallet, address: st.address });
          setTimeout(() => onDone(wallet, st.address!), HOLD_MS);
        } else if (st.state === 'error' || st.state === 'gone') {
          clearInterval(t);
          setPhantomQr(null);
          setError(st.reason ?? 'not signed in');
        }
      } catch (e) {
        if (live) { clearInterval(t); setPhantomQr(null); setError(humanWalletError(e)); }
      }
    }, 1500);
    return () => { live = false; clearInterval(t); };
  }, [phantomQr]);

  const signInWith = async (w: Wallet) => {
    if (busy || done) return;
    attempt.current += 1;
    const mine = attempt.current;
    setBusy(w.id);
    setError(null);
    try {
      /*
       * A wallet with `signIn` connects and signs in one approval, so it signs
       * here rather than connecting now and being asked again at the till —
       * 15 Oct 2026, reported from Phantom as two windows where Solflare had
       * one. Everything after sees a session and asks nothing more.
       */
      let address: string;
      if (w.signIn || signNow) {
        address = (await signInWithWallet(w)).address ?? '';
        if (attempt.current !== mine) return;
      } else {
        address = (await w.connect()).address;
        if (attempt.current !== mine) return;
      }
      rememberSignedWallet(w.name);
      setDone({ wallet: w, address });
      setTimeout(() => onDone(w, address), HOLD_MS);
    } catch (e) {
      if (attempt.current === mine) setError(humanWalletError(e));
    } finally {
      if (attempt.current === mine) setBusy(null);
    }
  };
  /** One attempt, ever, whatever re-renders happen around it. */
  const tried = useRef(false);

  /*
   * The signature, asked for on arrival rather than on a second press.
   *
   * The player tapped `Play in Phantom` — or `Play in Base app` — a moment ago
   * in another app, and landed here to be asked to press `Sign in with …`, the
   * same instruction twice. The intent crossed the boundary with them, so this
   * spends it.
   *
   * **An attempt, never a replacement.** The tap happened in another document,
   * so inside the wallet's browser there has been no interaction at all, and a
   * wallet is entitled to refuse a signing modal without one. If it refuses,
   * or the player declines, or the call throws, what is on screen is the panel
   * they would have seen anyway — the worst case is the previous behaviour.
   *
   * Only with exactly one wallet, which is what a wallet's own browser shows.
   * With a list there is a choice and it is not ours to make — and it was that
   * clause the Base app's duplicate row was tripping, which is why the
   * de-duplication in `discoverEvm` is half of this fix rather than tidiness.
   *
   * Restored on 4 Sep 2026: it was written on 3 Sep, and the rewrite that made
   * WalletConnect the only mechanism took the injected list out and this with
   * it. Bringing the list back did not bring this back, because they are two
   * places.
   */
  useEffect(() => {
    // On a phone a wallet in the list means this page is inside that wallet's
    // app, which is the arrival `auto` exists for, marker or not (15 Oct 2026).
    if (!(auto || phone) || tried.current) return;
    if (announced.length !== 1 || busy || done) return;
    tried.current = true;
    void signInWith(announced[0]!);
  }, [auto, phone, announced, busy, done]);

  /** Marks whose file did not load, so the row falls back to the initial. */
  const [brokenMark, setBrokenMark] = useState<Record<string, boolean>>({});
  /**
   * The tapped way into the wallet, offered when the automatic one seems not
   * to have gone. A phone only — a desktop has the code for this.
   */
  const [retry, setRetry] = useState<{ uri: string; wallet: WcWallet } | null>(null);
  /**
   * Whether the player has come back from the wallet app.
   *
   * `Check your wallet…` is the right thing to say while they are in it and
   * the wrong thing the moment they are back — there is nothing left to do
   * there, and the row went on asking for something already done. What is left
   * is our own wait: the relay delivering the approved session. So the label
   * changes to say that instead.
   *
   * Only ever set on a return, so a desktop — which never leaves — never sees
   * it.
   */
  const [returned, setReturned] = useState(false);
  useEffect(() => {
    if (!busy) { setReturned(false); return; }
    const onVis = () => { if (document.visibilityState === 'visible') setReturned(true); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [busy]);
  /** The pairing URI and the wallet it belongs to, while one is live. */
  /*
   * The pairing screen, and `uri` is null until the relay hands one over.
   *
   * It used to appear *with* the URI, about a second after the press, and the
   * row said `Check your wallet…` in the meantime — a wait with nothing in it,
   * on a screen where the player had just chosen something. The screen opens
   * on the press now and the code lands in it.
   */
  const [pairing, setPairing] = useState<{ uri: string | null; wallet: WcWallet } | null>(null);
  /** Which press is current, so a late fallback cannot reopen a finished one. */
  const attempt = useRef(0);

  const goWalletConnect = (w: WcWallet) => {
    if (busy || done) return;
    attempt.current += 1;
    const mine = attempt.current;
    /*
     * **The jump to the wallet happens here, in the tap itself.**
     *
     * iOS allows a navigation to another app when it is part of the gesture
     * that asked for it, and hesitates when it is not — a `location.href` set
     * even one microtask later gets `Open this page in Wallet?` put in front
     * of it. Reported exactly that way: the row said `Check your wallet…`, and
     * only then did the phone ask.
     *
     * Nothing is awaited before this line. The pairing was warmed when the
     * panel opened, so on a phone the code is usually already in hand; when it
     * is not, the deep link falls back to the arrival of the URI below and the
     * phone asks first, which is the old behaviour rather than a new fault.
     */
    /*
     * Tell the SDK which app to wake for everything that comes after this.
     * It deep-links by itself on every request, from a key its own modal
     * normally writes — and ours is off, so an earlier wallet's entry was
     * still choosing. See `rememberWalletDeepLink`.
     */
    rememberWalletDeepLink(phone && w.scheme ? w.scheme : null, w.name);
    const ready = phone && w.scheme ? pairingUri() : null;
    if (ready) location.href = `${w.scheme}wc?uri=${encodeURIComponent(ready)}`;
    void runWalletConnect(w, mine, !!ready);
  };

  const runWalletConnect = async (w: WcWallet, mine: number, jumped: boolean) => {
    setBusy(w.id);
    setError(null);
    setCopied(false);
    setRetry(null);
    /*
     * The screen opens on the press, not on the URI.
     *
     * Everything between the two — downloading the SDK, reaching the relay —
     * has nobody in it and takes about a second, and a row that quietly
     * relabels itself is the weakest thing a press can do. A phone with a
     * link is the exception: it is going to the wallet instead, so a code
     * would be a step in the way.
     */
    setPairing(phone && w.scheme ? null : { uri: null, wallet: w });
    try {
      /*
       * Connect, and stop there.
       *
       * The signature used to follow immediately, which is the extra screen
       * that was reported — a wallet asking for something the player has not
       * yet asked for. It is not gone: a server-side account cannot be opened
       * without one, and Lighter's own documentation says the same about
       * theirs. It has moved to the moment it is needed, which is paying for
       * a run. See `PayGate`.
       */
      const wallet = await connectWalletConnect({
        walletId: w.id,
        name: w.name,
        /*
         * So the beat that says yes shows the wallet rather than its initial.
         * The provider hands over no icon — WalletConnect is a protocol, not a
         * wallet — so the artwork the row drew is the only one there is.
         */
        icon: w.mark,
        /*
         * On a phone the URI is followed into the wallet at once — that is
         * the whole journey there, and a QR would be a code to scan with the
         * device already holding it. On a desktop it is drawn instead.
         */
        onUri: (uri) => {
          if (!(phone && w.scheme)) { setPairing({ uri, wallet: w }); return; }
          /*
           * A phone that has the wallet goes to it and never sees a code —
           * scanning one with the device already holding it is not a journey
           * anybody can make.
           *
           * If the tap above already jumped, this is the same URI arriving a
           * moment later and there is nothing to do with it. If it did not —
           * no warm pairing yet — this is the first chance, and the phone will
           * ask before switching, which is the cost of not having been ready.
           */
          if (!jumped) location.href = `${w.scheme}wc?uri=${encodeURIComponent(uri)}`;
          /*
           * And a way back if nothing opened. **Not the code**: what is
           * offered is the same jump with a tap attached, which is the one
           * thing iOS will not decline.
           *
           * There is no reliable signal for "the app did not open" — the page
           * stays visible while iOS asks its own question, so a visibility
           * check fires while somebody is reading a dialog, which is how the
           * code screen came to appear behind it. So this waits long enough to
           * be past that and simply offers the link; if the app did open, the
           * page is in the background and nobody sees it appear.
           */
          setTimeout(() => {
            if (attempt.current !== mine) return;
            if (document.visibilityState === 'visible') setRetry({ uri, wallet: w });
          }, 2500);
        },
      });
      /*
       * Held before handing over, because this is the only moment in signing
       * in that says yes. The panel leaves under the last of it, so the screen
       * going is part of the same gesture rather than a cut.
       */
      const address = (await wallet.connect()).address;
      /*
       * Only the press that is still current may announce.
       *
       * One pairing now serves every row — going back and choosing another
       * wallet attaches to the same code rather than making a second one — so
       * two presses can be awaiting the same approval, and the abandoned one
       * would otherwise say yes in the name of a wallet nobody chose.
       */
      if (attempt.current !== mine) return;
      setDone({ wallet, address });
      setTimeout(() => onDone(wallet, address), HOLD_MS);
    } catch (e) {
      if (attempt.current === mine) setError(humanWalletError(e));
    } finally {
      if (attempt.current === mine) { setBusy(null); setPairing(null); setRetry(null); }
    }
  };

  return (
    <div className="signin">
      {/*
        * A cross, not a `back` button. The panel is a popup over the title
        * screen, and a popup is dismissed from its own corner — which is also
        * where a hand already is after reaching for it. Clicking anywhere
        * outside does the same thing, handled by the screen behind.
        */}
      <button className="panel-close" onClick={onCancel} aria-label="Close" title="Close">
        &#10005;
      </button>

      {done ? (
        <div className="signin-done">
          {done.wallet.icon
            ? <img className="signin-done-mark" src={done.wallet.icon} alt="" aria-hidden="true" />
            : <span className="signin-done-mark signin-wallet-initial" aria-hidden="true">
              {done.wallet.name.trim().charAt(0).toUpperCase()}
            </span>}
          <p className="signin-done-title" role="status">wallet connected</p>
          {done.address && (
            <p className="signin-done-addr mono">{shortAddress(done.address)}</p>
          )}
        </div>
      ) : (
        <>
      <h2 className="signin-title mono">sign in</h2>
      {/* While a code is up there is one thing to do, and the line above it
          says which wallet — a second, general instruction competes with it. */}
      {!pairing && <p className="signin-note">Connect a wallet to start trading.</p>}

      {/*
        * Three wallets, all of them reached the same way.
        *
        * The injected list is gone — EIP-6963, the Wallet Standard, and the
        * browse deep links that carried a phone into a wallet's own browser.
        * What replaces all of it is one mechanism: WalletConnect, scoped to
        * the wallet whose row was pressed, which draws that wallet's own QR on
        * a desktop and opens that wallet on a phone.
        *
        * What that costs is written down rather than discovered later. A
        * desktop extension used to be one press and is now a phone scan; and
        * Phantom is not here at all, so **Solana is no longer a way in** —
        * this provider is EVM-only, and with no Solana wallet signing in there
        * is nobody to make a Solana payment. Base and Arbitrum remain.
        *
        * What it buys is that desktop Safari, where no wallet ships an
        * extension, works exactly as well as everything else.
        */}
      {/*
        * The code belongs to the wallet that was chosen, which is the whole
        * point of drawing it here — see `Qr`. Shown instead of the rows, not
        * beside them: while a pairing is live there is one thing to do.
        */}
      {phantomQr ? (
        /*
         * Phantom on a phone, by QR. The phone's camera opens Phantom, which
         * asks to connect and then to sign; the computer waits here and signs
         * in the moment the signature arrives.
         */
        <div className="signin-pair">
          <button className="panel-back" onClick={() => setPhantomQr(null)} aria-label="Back to the wallets" title="Back">
            &#8592;
          </button>
          <p className="signin-note">Scan with your phone’s camera</p>
          <Qr text={phantomQr.url} mark={QR_APPS[phantomQr.wallet].icon} />
          {/* Asked for on the phone before it signs: proof this computer is
              the one that started the sign-in. Never to be shared. */}
          {phantomQr.code && (
            <p className="signin-pair-code">
              Your code <b className="mono">{phantomQr.code}</b>
              <small>type it on your phone when asked — never share it</small>
            </p>
          )}
          <p className="signin-pair-foot">
            {phantomStep === 'waiting'
              ? `${QR_APPS[phantomQr.wallet].name} opens on your phone — approve, enter the code, then sign. Nothing is spent.`
              : 'Connected — enter the code on your phone, then sign.'}
          </p>
        </div>
      ) : pairing ? (
        <div className="signin-pair">
          {/*
            * Back to the list, not out of the panel.
            *
            * The cross closes everything, which is the wrong exit from here:
            * a player who picked the wrong wallet wants the other two, not the
            * title screen. Cancelling the pairing is leaving this screen, and
            * the next press starts a fresh session anyway — `connect` drops a
            * stored one when a specific wallet is asked for.
            */}
          <button
            className="panel-back"
            onClick={() => { setPairing(null); setBusy(null); }}
            aria-label="Back to the wallets"
            title="Back"
          >
            &#8592;
          </button>
          {/*
            * Two ways to reach this screen, and only two: a desktop, where the
            * code is the method; and a phone whose wallet publishes no link,
            * where the code is something to copy. A phone that *has* a link
            * never comes here at all — it went to the wallet.
            */}
          <p className="signin-note">
            {phone
              ? `Copy this code and paste it in ${pairing.wallet.name}`
              : `Scan with ${pairing.wallet.name}`}
          </p>
          <Qr text={pairing.uri} mark={pairing.wallet.mark} />
          {/*
            * The way through when the camera will not do it: on a phone the
            * wallet is right here and the link opens it; on a desktop the URI
            * goes to the clipboard and is pasted into the wallet by hand.
            */}
          {/* Withheld until the URI is here: offered early it would put the
              word `null` in somebody's clipboard, which is the silent-failure
              shape this panel keeps producing. */}
          {!pairing.uri ? null : (
            <button
              className="signin-retry"
              onClick={() => { void copyText(pairing.uri!).then(setCopied); }}
            >
              {copied
                ? 'Copied'
                : phone
                  ? `Copy the code for ${pairing.wallet.name}`
                  : 'Copy the code instead'}
            </button>
          )}
          <p className="signin-pair-foot">
            {/* On the phone holding the code there is nothing to scan it
                with, so the line says the one thing that is left: the code can
                also go to another device. */}
            {phone
              ? `${pairing.wallet.name} takes a pasted code, or scan this from another phone.`
              : `Scan it with ${pairing.wallet.name} or your phone’s camera.`}
          </p>
        </div>
      ) : phone && announced.length ? (
        /*
         * Inside a wallet's own browser there is one thing to press, and it is
         * that wallet. A name alone would be a choice where there is none, so
         * the row says the action — the rule the deep-link rows already
         * followed when a phone had exactly one way in.
         */
        announced.map((w) => walletRow(w))
      ) : (
        <>
          {/*
            * Phantom on the phone, by QR — the way in for a desktop browser with
            * no Phantom extension, Safari above all. Hidden when the Phantom
            * extension is right here: two Phantom rows read as a duplicate
            * (reported from Chrome, 13 Oct 2026), and the extension is one press.
            */}
          {SOLANA_ONLY && !phone && (Object.keys(QR_APPS) as QrApp[])
            // Each hidden when its own extension is right here (one press).
            .filter((k) => !solana.some((w) => w.name.toLowerCase().includes(k)))
            .map((k) => (
              <button key={k} className="signin-wallet" disabled={busy !== null} onClick={() => void startPhantomQr(k)}>
                <img className="signin-wallet-mark signin-wallet-logo" src={QR_APPS[k].icon} alt="" aria-hidden="true" />
                <span className="signin-wallet-two">
                  <span>{QR_APPS[k].name} on your phone</span>
                  <small>Scan a QR code</small>
                </span>
              </button>
            ))}
          {!SOLANA_ONLY && WC_WALLETS.map((w) => (
            <button
              key={w.id}
              className="signin-wallet"
              disabled={busy !== null}
              onClick={() => goWalletConnect(w)}
            >
              {/*
                * The wallet's mark, with its initial underneath as the
                * fallback. `onError` swaps back to the letter rather than
                * leaving a broken image: the row still has to say which wallet
                * it is when the file is missing, and a blank square reads as a
                * row that failed to load.
                */}
              {w.mark && !brokenMark[w.id] ? (
                <img
                  className="signin-wallet-mark signin-wallet-logo"
                  src={w.mark}
                  alt=""
                  aria-hidden="true"
                  onError={() => setBrokenMark((b) => ({ ...b, [w.id]: true }))}
                />
              ) : (
                <span className="signin-wallet-mark signin-wallet-initial" aria-hidden="true">
                  {w.name.charAt(0)}
                </span>
              )}
              <span className="signin-wallet-two">
                <span>
                  {busy !== w.id ? w.name
                    : returned ? 'Connecting…'
                      : 'Check your wallet…'}
                </span>
                <small>{phone ? 'Opens the app' : 'Scan with your phone'}</small>
              </span>
            </button>
          ))}

          {/*
            * A Solana extension that announced itself. Desktop only in
            * practice — a phone with one of these is inside a wallet's own
            * browser and took the branch above — and it signs in here rather
            * than through a pairing, because Phantom does not pair.
            */}
          {!phone && announced.map((w) => walletRow(w))}

          {/*
            * And the way *to* Phantom from a phone, which is its own browser.
            * Anchors rather than buttons: iOS follows a link to another app
            * and is far less willing to let script open one, and this has to
            * work on the first tap.
            */}
          {phone && WALLET_APPS.map((a) => (
            <a key={a.id} className="signin-wallet" href={a.link(walletBrowserUrl(location.href, storedInvite()))}>
              {/* Same mark-then-initial rule as the rows above, same reason. */}
              {brokenMark[a.id] ? (
                <span className="signin-wallet-mark signin-wallet-initial" aria-hidden="true">
                  {a.name.charAt(0)}
                </span>
              ) : (
                <img
                  className="signin-wallet-mark signin-wallet-logo"
                  src={a.mark}
                  alt=""
                  aria-hidden="true"
                  onError={() => setBrokenMark((b) => ({ ...b, [a.id]: true }))}
                />
              )}
              <span className="signin-wallet-two">
                <span>{`Play in ${a.name}`}</span>
                <small>Opens the app</small>
              </span>
            </a>
          ))}
        </>
      )}

      {/*
        * The wallet did not come up, so here is the same jump with a tap on
        * it. A link rather than a button: iOS follows a link to another app
        * and is far less willing to let script open one, which is the whole
        * reason this exists.
        */}
      {retry && (
        <a
          className="signin-retry"
          href={`${retry.wallet.scheme}wc?uri=${encodeURIComponent(retry.uri)}`}
        >
          {retry.wallet.name} did not open — tap here
        </a>
      )}

      {error && <p className="signin-error">{error}</p>}
        </>
      )}
    </div>
  );
}

/**
 * The provider's words are not the player's.
 *
 * A rejected signature is the common case by far and is not an error at all —
 * it is somebody changing their mind, and it should read that way. Anything
 * unfamiliar passes through unchanged: a message that can be searched for
 * beats "Something went wrong", which cannot be acted on.
 */
export function humanWalletError(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e);
  const code = (e as { code?: number } | null)?.code;
  if (code === 4001 || /user rejected|denied|cancell?ed/i.test(raw)) {
    return 'Signature cancelled. Nothing was sent.';
  }
  if (/invalid signature|bad_jwt|unauthorized/i.test(raw)) {
    return 'That signature was not accepted. Try again.';
  }
  return raw || 'The wallet did not respond.';
}
