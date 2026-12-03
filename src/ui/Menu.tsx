import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BOARD_OPEN, COIN_RUN_OPEN, MONEY, configFor } from '../engine/config.ts';
import { leverageText, shownLeverage } from '../engine/fees.ts';
import { humanWalletError } from './SignIn.tsx';
import { currentRules, purse, refreshPurse, watchPurse } from './purse.ts';
import { FlyLayer } from './FlyLayer.tsx';
import { GridFloor } from './GridFloor.tsx';
import { SignIn } from './SignIn.tsx';
import { Leaderboard } from './Leaderboard.tsx';
import { Stats } from './Stats.tsx';
import { Page, type MenuPage, type PageId } from './pages.tsx';
import { JoinTeam } from './Earn.tsx';
import { Tournament } from './Tournament.tsx';
import { signInWithWallet } from '../auth/supabase.ts';
import type { Wallet } from '../auth/wallet.ts';
import { PayGate } from './PayGate.tsx';
import { Hub, PERPS_LISTED, type HubMode } from './Hub.tsx';
import { FillGo } from './FillGo.tsx';
import { lobbyNote } from './arenaApi.ts';
import { CANDLES_PATHS, navigate } from './nav.ts';
import { ARENA_LISTED } from '../arenaLive.ts';
import { fetchEntries, type Entries } from './pay.ts';
import { AccountMenu } from './AccountMenu.tsx';
import { Logo } from './Logo.tsx';
import { setSoundEnabled, soundEnabled } from '../audio/sound.ts';
import { authConfigured, session, watchSession } from '../auth/supabase.ts';
import { disconnectWallet, discoverSolana } from '../auth/wallet.ts';
import { ROBINHOOD_WALLET_ID } from './walletchains.ts';
import { LiqCount } from './parts.tsx';
import { SIGNIN_HINT, isMobile, wantsConnect, wantsSignIn } from '../auth/mobile.ts';

/*
 * COIN RUN's menu line — what it pays, said once, 13 Oct 2026 on the owner's
 * call. It used to spell out the stake and leverage ranges; those are on the
 * game's own header.
 */
// The shown leverage, one over the liquidation distance (`shownLeverage`).
const levLabel = (levs: readonly number[]) => {
  const v = levs.map((l) => shownLeverage(l, MONEY.FEES));
  return v.length > 1 ? `${Math.min(...v).toLocaleString('en-US')}–${leverageText(Math.max(...v))}` : leverageText(v[0] ?? 10000);
};
// The leverage joined it on 17 Oct 2026, once the header stopped showing it.
const moneyLine = (_stakes: readonly number[], levs: readonly number[]) => `real mode · ${levLabel(levs)} · earn USDC or LIQ`;


/**
 * The asset is not offered as a choice.
 *
 * `k` is fitted on HYPE and on nothing else, so running the game on another
 * coin would set the barrier from a coefficient that does not describe it.
 * BTC is also measurably worse here — the barrier spans 24 price steps against
 * HYPE's 79, and it pins to `B_MIN` on a quiet market. `?coin=BTC` still
 * works for development, the same escape hatch `?replay=` gets, and for the
 * same reason: useful to us, not a decision to put in front of a player.
 */
/*
 * Starting a mode is a prop, not a navigation.
 *
 * It used to set `location.search`, which reloads — and that threw away the
 * user gesture the click had just earned, leaving the game with no permission
 * to make a sound until the player touched something else. `App` swaps the
 * screen in place and pushes the URL instead.
 */

type Screen = 'menu' | 'signin' | 'pay' | 'board' | 'tournament' | 'team' | 'stats' | 'perps' | 'fillgo' | PageId;

/**
 * The screens that are places rather than steps, and so carry a URL — as a
 * path, like the two game modes. `?screen=board` still resolves, because a
 * bookmark is not a thing to break for tidiness.
 */
const SCREEN_PATHS: Partial<Record<Screen, string>> = {
  board: '/leaderboard',
  tournament: '/tournament',
  team: '/team',
  stats: '/stats',
  about: '/about',
  terms: '/terms',
  privacy: '/privacy',
};

/**
 * Is this press inside the panel, or on the chrome that sits beside it?
 *
 * These screens close on a press anywhere outside the panel, which is right
 * for the grid floor behind them and wrong for the account corner, which is a
 * *sibling* of the panel rather than a child. Reported from a live payment:
 * pressing the coin total to check which wallet had connected closed the
 * payment and landed on the title screen.
 *
 * The corner is `.corner-account`, and the whole control — button and open
 * menu — is inside it, so one selector covers pressing it and everything
 * pressed in it. The mark in the other corner is decoration and is left to
 * close, like any other empty space.
 */
/**
 * `?wallet=0x…` — a connected wallet nobody owns, so these screens can be
 * looked at without one.
 *
 * The payment panel and the account menu's connected state are the two screens
 * this project cannot reach: they need a real wallet approving a real pairing
 * on a phone. So every fault in them has been found by a player and described
 * in prose, and three in a row were fixed by reading rather than by looking —
 * which is exactly the method this file distrusts everywhere else.
 *
 * It draws the state and nothing more. `raw` is absent, so `payWithEvmWallet`
 * finds no provider and says so; nothing is signed, nothing is sent, and the
 * relay is never told this address exists. The same hatch `?replay=` is, and
 * for the same reason: useful to us, and not a thing to put in front of a
 * player.
 */
const fakeWallet = (search: string): { wallet: Wallet; address: string } | null => {
  // Development only since the 13 Oct 2026 audit: in production it let a link
  // show a stranger's address as this player's connected wallet.
  if (!import.meta.env.DEV) return null;
  const v = new URLSearchParams(search).get('wallet');
  /*
   * `?wallet=0x…`, or `?wallet=robinhood:0x…` to be a *particular* wallet.
   *
   * Which wallet paired now decides which networks the panel offers, so
   * looking at that screen means being able to look at it as each of them.
   *
   * A base58 address is accepted too, since Solana came back: the payment
   * screen reads the *shape* of the address to decide which networks a wallet
   * can pay on, and that branch is unreachable with a hex one.
   */
  const m = /^(?:([a-z]+):)?(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(v ?? '');
  if (!m) return null;
  const [, brand, a] = m;
  const robinhood = brand === 'robinhood';
  return {
    address: a,
    wallet: {
      id: robinhood ? ROBINHOOD_WALLET_ID : 'stub',
      name: robinhood ? 'Robinhood Wallet' : 'Test wallet',
      chain: a.startsWith('0x') ? 'ethereum' : 'solana',
      // Refuses rather than pretends: this hatch is for looking at screens,
      // and a stub that returned a signature would be a way to fake an account.
      connect: async () => { throw new Error('this is a stub wallet'); },
    },
  };
};

const insidePanel = (target: EventTarget | null, panel: string): boolean => {
  const el = target as HTMLElement | null;
  return !!el?.closest?.(`${panel}, .corner-account`);
};

const screenFromUrl = (path = location.pathname, search = location.search): Screen => {
  // The board and the ticket page are closed with COIN RUN.
  const closed = (s: Screen) =>
    (s === 'board' && !(BOARD_OPEN && COIN_RUN_OPEN)) || (s === 'tournament' && !COIN_RUN_OPEN);
  for (const [s, p] of Object.entries(SCREEN_PATHS)) if (p === path) return closed(s as Screen) ? 'menu' : s as Screen;
  const v = new URLSearchParams(search).get('screen') as Screen | null;
  return v && SCREEN_PATHS[v] && !closed(v) ? v : 'menu';
};

/** Where a screen lives, keeping the query — the escape hatches ride there. */
const urlForScreen = (s: Screen) =>
  `${SCREEN_PATHS[s] ?? '/'}${location.search}${location.hash}`;

/**
 * Open a sub-screen and leave a history entry behind it.
 *
 * The entry is the point: on a phone, back is what people press to close
 * something, and a screen the browser's back button walks straight out of the
 * site is a trap. A destination also writes `?screen=` so a reload lands on
 * it; a step pushes the same URL, which still creates an entry to go back
 * through without pretending the step is a place.
 */
const pushScreen = (s: Screen) => {
  // A step pushes the address it already has: still an entry to go back
  // through, without pretending the step is a place.
  history.pushState(null, '', SCREEN_PATHS[s] ? urlForScreen(s) : urlForScreen('menu'));
};


/**
 * A menu item is either a mode to start or a screen to open.
 *
 * The board is the third item rather than a link in a corner because that is
 * what an arcade cabinet does — attract screen, then modes, then high scores —
 * and because a leaderboard nobody can find is a leaderboard nobody plays for.
 */
type Entry = {
  /** `tourney` is the announced event's page; `tournament` is COIN RUN, the mode. */
  id: 'practice' | 'tournament' | 'board' | 'tourney' | 'fly' | 'perps' | 'arena' | 'candles' | 'fillgo';
  name: string;
  line: string;
};

/*
 * LIQ ARENA, the shooter, beside FLASH PERPS — 28 Oct 2026, on the owner's
 * call, test builds only. Either build flag brings in the shooter, and with
 * it both modes. Production sets neither, so its title screen is unchanged
 * and carries no shooter chunk.
 */
export const ARENA = import.meta.env.VITE_MARGINCALL === '1' || import.meta.env.VITE_TRENCHES === '1';

/*
 * With the arena on, the title is three doors: the two products and the
 * board. Each product opens a hub — its modes on the left, what the chosen one
 * is and the button that starts it on the right.
 */
/**
 * LIQ ARENA is for computers only — 28 Oct 2026, on the owner's call: no phone
 * or tablet is let into a match. A phone or tablet by its agent (iPads report a
 * Mac with touch points), or a screen whose only pointer is a finger; a laptop
 * with a touchscreen still has its trackpad and plays.
 */
export const arenaAllowed = (): boolean => {
  if (typeof navigator === 'undefined') return true;
  if (isMobile(navigator.userAgent, navigator.maxTouchPoints)) return false;
  return !(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches && !matchMedia('(any-pointer: fine)').matches);
};

const lastArena = (): string => {
  try { return localStorage.getItem('liq.arenaMode') === 'trenches' ? '/trenches' : '/margin-call'; } catch { return '/margin-call'; }
};

/*
 * Two doors — 3 Nov 2026, on the owner's call: PERPS (FLASH PERPS) and PREDICTIONS (CANDLES). LIQ ARENA is hidden,
 * not deleted (`ARENA_LISTED`): its door comes back with the switch.
 */
const PRODUCT_ENTRIES: readonly Entry[] = [
  { id: 'perps', name: 'FLASH PERPS', line: 'trade $PUMP at 10,000x' },
  { id: 'candles', name: 'PREDICTIONS', line: 'call $PUMP up or down' },
  ...(ARENA && ARENA_LISTED ? [{ id: 'arena' as const, name: 'LIQ ARENA', line: arenaAllowed() ? 'longs vs shorts · trenches · every kill is a liquidation' : 'on a computer only · keyboard and mouse' }] : []),
  // Back on the title on 4 Nov 2026, on the owner's call, after four days as a row in the account menu.
  ...(BOARD_OPEN && COIN_RUN_OPEN ? [{ id: 'board' as const, name: 'LEADERBOARD', line: 'top LIQ holders' }] : []),
];

/*
 * The fly retired on 24 Oct 2026; the three-door title leaves it out. Two
 * doors from 31 Oct 2026, on the owner's call, with the Leaderboard in the
 * account menu; it came back to the title on 4 Nov 2026.
 */
/*
 * Tournaments only — 14 Nov 2026, on the owner's call: FILL & GO and TOURNEY, and everything else hidden (FLASH PERPS,
 * PREDICTIONS, the leaderboard), not deleted: `PERPS_LISTED` in Hub.tsx brings the old doors back. TOURNEY is the ARENA
 * lobby; FILL & GO is not built yet and says so.
 */
const TOURNEY_ENTRIES: readonly Entry[] = [
  { id: 'fillgo', name: 'FILL & GO', line: '10 rounds · one winner' },
  { id: 'perps', name: 'TOURNEY', line: '10 rounds · playoff · final' },
];
const ENTRIES: readonly Entry[] = PERPS_LISTED ? PRODUCT_ENTRIES : TOURNEY_ENTRIES;

/**
 * The title screen.
 *
 * An arcade attract screen rather than a settings page: the two modes are the
 * whole content, and the difference between them is real rather than
 * cosmetic — the tournament carries the balance rules that make scores
 * comparable, and free play drops them because there is nobody to compare
 * against.
 *
 * Driveable from the keyboard, which is what makes it read as a cabinet menu
 * and not a web page: up and down move the marker, enter and space start.
 */
export function Menu({ onStart }: { onStart: (mode: 'practice' | 'tournament') => void }) {
  const go = onStart;
  /* The operator's COIN RUN rules, asked of the relay once, for the menu's line. */
  useSyncExternalStore(watchPurse, purse);
  const rules = currentRules();
  useEffect(() => { void refreshPurse(); }, []);
  const [sel, setSel] = useState(0);
  /*
   * A tournament needs a name to put the score against; free play does not.
   *
   * When sign-in is not configured at all — no keys in the environment —
   * the gate is not shown and the tournament runs anonymously. That keeps
   * development working and is also the honest behaviour: a leaderboard with
   * nowhere to sign in is not a leaderboard anyone is being kept out of.
   */
  /*
   * Four sub-screens, and they are two kinds of thing.
   *
   * `board` is the only *destination* left: a place a player goes and comes
   * back from, worth a URL and worth surviving a reload. `signin` and `pay`
   * are steps inside starting a tournament — restoring either from a URL would
   * open it with no intent behind it, so they are deliberately not
   * addressable.
   */
  // Back from an ARENA match to its lobby: the hub, which has no address of its own, opened by a note the match left.
  const [screen, setScreen] = useState<Screen>(() => {
    const s = screenFromUrl();
    const note = s === 'menu' ? lobbyNote() : null;
    return note === 'fillgo' ? 'fillgo' : note ? 'perps' : s;
  });
  useEffect(() => {
    // An entry of its own, so the hub's BACK has one to go back through.
    const note = lobbyNote(true);
    if (note) pushScreen(note === 'fillgo' ? 'fillgo' : 'perps');
  }, []);
  /*
   * What a run costs and whether this player has one in hand.
   *
   * Fetched when a tournament is asked for rather than on mount: the answer
   * needs a verified token, and most visits to this screen never need it at
   * all. `null` means we have not asked or could not — and could not is not
   * treated as free, since letting somebody into a paid tournament because a
   * request failed is the wrong way to be wrong.
   */
  /*
   * Why the tournament did not open: no wallet, or no runs left.
   *
   * The check used to end in a payment form, which put a toll booth in the
   * doorway of the thing somebody had just pressed. It now says what is
   * missing and points at the one page where money happens.
   */
  /** What the relay says this player owes and holds, for the pay step. */
  const [entries, setEntries] = useState<Entries | null>(null);
  /** Why we could not find out whether this player owes anything. */
  const [payError, setPayError] = useState<string | null>(null);
  /** COIN RUN's sign-in signature is in the wallet's hands right now. */
  const [signing, setSigning] = useState(false);
  /** Why signing in did not finish, said on the title screen. */
  const [signError, setSignError] = useState<string | null>(null);
  /*
   * The same corner menu as in the game, and deliberately the same switch.
   *
   * There is no engine here and so no `createSound()` instance to ask, but the
   * preference has always lived in `localStorage` — this reads and writes it
   * directly, and the next game picks it up when it starts. A title screen
   * carrying a different menu from the game would be two menus to keep in
   * step.
   */
  const [soundOn, setSoundOn] = useState(soundEnabled);
  const toggleSound = () => {
    const on = !soundOn;
    setSoundEnabled(on);
    setSoundOn(on);
  };
  const who = useSyncExternalStore(watchSession, session);
  /** Which errand opened the sign-in gate — see `SignIn`'s `onDone`. */
  const signInFor = useRef<'run' | 'tournament' | 'team' | 'connect'>('run');
  /** The account menu's `Connect wallet`: sign in, then back where they were. */
  const connectWallet = () => { signInFor.current = 'connect'; open('signin'); };
  /*
   * The bench exemption is gone with the benches.
   *
   * While `?src=` could select an unscored room, asking for a name and a
   * dollar there was pure friction — nothing was attributed and nothing was
   * charged. The site offers one feed now, so there is no such room to reach
   * from it and no exemption to make.
   */
  /**
   * The wallet that connected, before it has signed anything.
   *
   * Connecting and signing in used to be one press; they are two moments now,
   * and this is what sits between them. A player with a Supabase session needs
   * none of it — `who` is the finished state and this is the halfway one.
   */
  const [connected, setConnected] = useState<{ wallet: Wallet; address: string } | null>(
    () => fakeWallet(location.search),
  );
  /** The address the payment must come from, known before there is a session. */
  const [payAddress, setPayAddress] = useState('');
  /**
   * Whether the till is *expected* — the page arrived through `Play again`
   * and is on its way to the payment panel, but has not yet heard from the
   * relay what to put on it.
   *
   * Reported as being thrown to the title screen and then shown the payment
   * window. That is exactly what happened: `Play again` leaves the game by a
   * real navigation, so this component mounts fresh, draws the title, asks
   * `/entries`, and only opens the panel when the answer lands — several
   * hundred milliseconds of a screen nobody asked for. True from the first
   * render when the marker is in the address, so the panel's surface is what
   * is drawn while the answer is fetched, and the title stays behind it.
   */
  const [awaiting, setAwaiting] = useState(() => {
    const q = new URLSearchParams(location.search);
    // `Play again`: the destination is the till, not the title. (A wallet's browser bringing back somebody already
    // signed in used to go to the till too; since 7 Nov 2026 it stays on the title.)
    if (!COIN_RUN_OPEN) return false;
    return q.get('again') === '1';
  });
  /*
   * Whether the account menu is open, which these screens have to know.
   *
   * They close on a press outside the panel, and dismissing an open menu is
   * such a press — so checking the wallet in the corner and then clicking away
   * dropped the payment underneath it. One press should do one thing: the
   * first closes the menu, the second leaves the screen.
   */
  const [accountOpen, setAccountOpen] = useState(false);

  /*
   * Forget the pairing, and everything that was true because of it.
   *
   * Offered only while there is no session: signed in, the menu's own Sign out
   * is the way out, and a wallet that has signed cannot be swapped without
   * signing again anyway. The pay screen is closed by the effect below the
   * moment `connected` goes, so this does not have to close it by hand.
   */
  const disconnect = () => {
    setConnected(null);
    setPayAddress('');
    setPayError(null);
    void disconnectWallet().catch(() => undefined);
  };
  /*
   * Signing out lets the wallet go too — 13 Oct 2026, reported as the corner
   * reading `$—` after signing out. The wallet that signed in was still held
   * as "connected", so the corner took the player for one halfway through
   * signing in. A session ending is the end of the errand that connected it.
   */
  const hadSession = useRef(!!who);
  useEffect(() => {
    if (hadSession.current && !who && connected) disconnect();
    hadSession.current = !!who;
  }, [who]);
  const needsAuth = authConfigured && !who && !connected;

  /*
   * Opening pushes; moving between two steps replaces.
   *
   * Sign-in handing over to payment is one errand rather than two places, so
   * it replaces its own entry — otherwise back from the payment screen returns
   * somebody to a sign-in they have already completed.
   */
  const open = (s: Screen) => {
    if (screen === 'menu') pushScreen(s);
    else history.replaceState(null, '', SCREEN_PATHS[s] ? urlForScreen(s) : urlForScreen('menu'));
    setScreen(s);
  };
  /*
   * The account menu's rows. The Blog is server-rendered HTML at `/blog`,
   * not a screen of this app, so it is a real navigation; pushed, so Back
   * comes back to the title.
   */
  const openPage = (p: MenuPage) => (p === 'blog' ? location.assign('/blog') : open(p === 'leaderboard' ? 'board' : p));
  /*
   * Closing goes *back* rather than setting the state, so the entry is
   * consumed instead of stranded. Set directly and the browser's back button
   * would re-open the screen the player had just closed — the classic version
   * of this bug.
   */
  const close = () => history.back();

  useEffect(() => {
    const onPop = () => setScreen(screenFromUrl());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  /*
   * Coming back from a wallet's own browser, where the gate was the reason to
   * go there in the first place.
   *
   * A phone browser cannot hold a wallet, so the sign-in panel offers a link
   * into each wallet app's built-in browser — and lands there on the title
   * screen, with the errand forgotten. The marker in the URL is how the intent
   * crosses the app boundary; it is the one exception to steps not being
   * addressable, and it earns it by being a player's own tap rather than a
   * bookmark.
   *
   * Consumed on arrival: stripped from the address before the step opens, so a
   * reload afterwards is an ordinary title screen. Somebody already signed in
   * sees nothing at all — the wallet app may have restored a session, and a
   * gate with nothing to ask is a gate in the way.
   */

  /*
   * Kept after the marker is stripped, because the panel needs to know *how*
   * it was opened rather than only that it is open: arriving this way is a
   * player who chose their wallet by name on the screen before, which is what
   * earns the signature being asked for without a second press.
   */
  const [viaWalletApp, setViaWalletApp] = useState(false);

  useEffect(() => {
    if (!wantsConnect(location.search)) return;
    const q = new URLSearchParams(location.search);
    q.delete(SIGNIN_HINT);
    const qs = q.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
    if (authConfigured && !session()) connectWallet();
  }, []);

  /*
   * Inside a wallet's own browser with no marker — 15 Oct 2026. Phantom opened
   * `Play in Phantom`'s page with the `?signin=wallet` marker gone (Solflare
   * keeps it), so the player landed on a sign-in panel they had to press,
   * where Solflare signed them straight in. On a phone a wallet can only be
   * there because the page is inside that wallet's app, so that is the intent
   * itself: open the gate and let it sign. Once per visit, on the title, and
   * never over a session — a player who signs out is not asked again until
   * they come back.
   */
  useEffect(() => {
    if (wantsSignIn(location.search) || wantsConnect(location.search)) return;
    if (!COIN_RUN_OPEN || !authConfigured || session()) return;
    if (location.pathname !== '/' || new URLSearchParams(location.search).has('screen')) return;
    if (!isMobile(navigator.userAgent, navigator.maxTouchPoints)) return;
    try { if (sessionStorage.getItem('liq.walletArrival')) return; } catch { /* private mode */ }
    let live = true;
    void discoverSolana(400).then((ws) => {
      if (!live || !ws.length || session()) return;
      try { sessionStorage.setItem('liq.walletArrival', '1'); } catch { /* private mode */ }
      setViaWalletApp(true);
      // Sign in and stay on the title — 7 Nov 2026, reported as the game starting by itself after a phone sign-in.
      connectWallet();
    });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!wantsSignIn(location.search)) return;
    setViaWalletApp(true);
    const q = new URLSearchParams(location.search);
    q.delete(SIGNIN_HINT);
    const qs = q.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
    // The gate exists for COIN RUN; with it closed the marker is just removed.
    if (!COIN_RUN_OPEN) return;
    /*
     * Sign in and stay where they are — 7 Nov 2026, reported from a phone: signing in through the wallet started
     * FLASH PERPS by itself. The marker used to carry an errand to COIN RUN, from when the title's one paid door was
     * COIN RUN; with FLASH PERPS and PREDICTIONS side by side, a sign-in is just a sign-in, and an arrival already
     * signed in has nothing left to do here.
     */
    if (authConfigured && !session()) connectWallet();
  }, []);

  /*
   * Signing out mid-step closes the step. Paying needs an account to pay for,
   * and the sign-in panel has nothing to do for somebody already signed in.
   */
  useEffect(() => {
    /*
     * Paying needs somebody to pay *for*, and that is now either a session or
     * a connected wallet — the signature comes later, inside the payment. This
     * used to close the screen the moment `who` was absent, which after the
     * split is every first-time player.
     */
    if (screen === 'pay' && !who && !connected) setScreen('menu');
    /* `connected` belongs here as much as `who` does — it is half the
       condition, and leaving it out meant disconnecting from the pay screen
       left `screen` on `pay` while the branch fell through to the title for
       want of an address. Right by accident is not right. */
  }, [screen, who, connected]);

  const start = (id: Entry['id']) => {
    if (id === 'fillgo') { open('fillgo'); return; }
    if (id === 'board') open('board');
    else if (id === 'tourney') open('tournament');
    else if (id === 'fly') location.assign('/fly');
    else if (id === 'perps') open(id);
    // LIQ ARENA is its lobby: straight there, on the mode played last.
    else if (id === 'arena') navigate(lastArena());
    else if (id === 'candles') navigate(CANDLES_PATHS.hub);
    else if (id === 'tournament' && needsAuth) {
      // Recorded here because here is where the intent exists: the only reason
      // to open this gate is to start a tournament. Google's redirect comes
      // back to the bare path, so without it the player returns signed in and
      // standing on the title screen, having to press this a second time.
      open('signin');
    } else if (id === 'tournament') void enterTournament();
    else go(id);
  };

  /*
   * A tournament costs a dollar, when a dollar is being charged.
   *
   * The check is here rather than in the game because the game is the wrong
   * place to find out: the feed would already be open and the warm-up already
   * running. With nothing configured, `paidEntry` is false and this is one
   * request that changes nothing.
   */
  /*
   * `connected` is half the default, and leaving it out is what made COIN RUN
   * do nothing.
   *
   * Reported exactly that way: connected through Robinhood, back on the title
   * screen, press COIN RUN and the screen does not move. `needsAuth` is false
   * once a wallet is connected, so this ran — with `address` undefined, since
   * there is no session to take one from. `payAddress` was then set to `''`,
   * and the pay branch below needs an address to render, so the screen state
   * went to `pay` while the page went on drawing the title. A press that
   * changes state invisibly is worse than one that errors.
   */
  const enterTournament = async (address = who?.address ?? connected?.address, wallet?: Wallet) => {
    try { await enterTournamentNow(address, wallet); } finally { setAwaiting(false); }
  };
  const enterTournamentNow = async (address: string | undefined, wallet?: Wallet) => {
    /*
     * COIN RUN as real money — 12 Oct 2026. No entry to buy: the player
     * trades from a balance the relay holds, and deposits from the corner.
     * What it does need is an account, because the ledger moves money that
     * belongs to somebody — so a connected wallet signs here, once, and the
     * game opens. A refused signature stays on the title, said out loud.
     */
    if (configFor('tournament') === MONEY) {
      if (!session()) {
        const w = wallet ?? connected?.wallet;
        if (!w) { open('signin'); return; }
        /*
         * Off the sign-in panel first. It has said "wallet connected" and
         * faded away, and leaving `screen` on it while the wallet asks for the
         * signature drew an empty title — and, when the signature failed,
         * kept drawing it with the reason nowhere. Reported exactly that way.
         */
        setScreen('menu');
        setSignError(null);
        setSigning(true);
        try {
          await signInWithWallet(w);
        } catch (e) {
          setSignError(humanWalletError(e));
          return;
        } finally {
          setSigning(false);
        }
      }
      go('tournament');
      return;
    }
    /*
     * A test feed is free, so there is nothing to ask about.
     *
     * `k` is fitted on Hyperliquid's microprice, so a barrier on any other
     * source is the wrong number and the relay refuses to score the run at
     * all — see the note by `saveSession`. Charging for a result that cannot
     * count would be the worst of both, and the relay declines to; this is the
     * client half, so nobody is shown a payment screen for it either.
     *
     * The game still says so out loud, on the banner the relay drives.
     */
    const r = await fetchEntries();
    /*
     * A failure is not a free run.
     *
     * The first version treated "could not ask" the same as "nothing is being
     * charged", so a browser that could not reach the endpoint went straight
     * into a paid tournament — which is what a missing CORS header did the
     * first time anybody signed in and pressed this. Unknown now says so and
     * goes nowhere.
     */
    if (r.kind === 'error') { setPayError(r.reason); return; }
    if (r.kind === 'off') { go('tournament'); return; }
    /*
     * `runs` is only meaningful once somebody has signed in — the endpoint
     * answers 0 to an anonymous ask, because it has nobody to count for. So a
     * connected-but-unsigned player goes to the payment panel regardless, and
     * that panel asks again with a token once it has one. A player who had a
     * run in hand still gets it: see `PayGate`, which walks straight in rather
     * than charging twice.
     */
    if (who && r.entries.runs > 0) { go('tournament'); return; }
    setEntries(r.entries);
    /*
     * No address is not a payment screen, it is a missing wallet.
     *
     * The panel needs one to render at all — it is who the run is bought for
     * and who the transfer must come from — so opening `pay` without one set
     * the screen and drew nothing, which is how this arrived: a press that
     * changed state invisibly. Asking for a wallet is both the honest answer
     * and the one that cannot fail silently.
     */
    if (!address) { open('signin'); return; }
    setPayAddress(address);
    open('pay');
  };

  /*
   * `Play again` from the end of a run, which leaves the game and comes back
   * here marked. Pressing COIN RUN on the player's behalf is the whole point:
   * a tournament costs an entry, and the button used to restart the engine in
   * place and buy nothing — see `goBuyAnother`.
   *
   * The marker is consumed before anything opens, so a reload afterwards is an
   * ordinary title screen rather than a till nobody asked for.
   */
  useEffect(() => {
    const q = new URLSearchParams(location.search);
    if (q.get('again') !== '1') return;
    q.delete('again');
    const qs = q.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}`);
    if (COIN_RUN_OPEN) start('tournament');
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : ENTRIES.length - 1)) % ENTRIES.length);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        start(ENTRIES[sel].id);
      }
    };
    // The marker only drives the menu. Leaving it bound on the other screens
    // would let a stray space bar start a tournament from behind the board.
    if (screen !== 'menu') return;
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, screen, needsAuth]);

  /*
   * A product's hub: its modes and the button that starts the chosen one.
   * FREE RUN and COIN RUN go where their title entries always went; the arena
   * modes are pages of their own.
   */
  // FILL & GO's lobby: the rooms by entry, and a seat in one (14 Nov 2026).
  if (screen === 'fillgo') {
    return (
      <div className="ph">
        <GridFloor animated />
        <FlyLayer />
        <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
        <div className="corner-logo"><Logo size={26} /><LiqCount /></div>
        <FillGo onBack={close} signedIn={!!who?.address} onConnect={connectWallet} />
      </div>
    );
  }

  if (screen === 'perps') {
    // One game since FREE RUN went (3 Nov 2026): signed out it opens on FREE, so no sign-in stands in the way.
    const goMode = (_m: HubMode) => go('tournament');
    return (
      <div className="ph">
        <GridFloor animated />
        <FlyLayer />
        <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
        <div className="corner-logo"><Logo size={26} /><LiqCount /></div>
        <Hub
          onBack={close} onGo={goMode} signedIn={!!who?.address} onConnect={connectWallet}
          notice={payError ? `Could not reach the server — ${payError}. Try again in a moment.`
            : signing ? 'Sign the message in your wallet to start COIN RUN…'
            : signError ? `Not signed in — ${signError}. Press the button to try again.`
            : null}
        />
      </div>
    );
  }

  if (screen === 'signin') {
    return (
      /*
       * A click anywhere but the panel closes it, which is what a popup does.
       * On `mousedown` rather than `click`, so a drag that starts inside the
       * panel and ends outside — selecting an address, overshooting — does not
       * count as leaving.
       *
       * The handler sits here rather than on a backdrop of its own because the
       * panel is a child of `.title`, and `.title` makes every child
       * `position: relative`; a fixed backdrop would be dragged into the grid
       * flow exactly as the corners were.
       */
      <div
        className="title"
        onMouseDown={(e) => {
          if (!accountOpen && !insidePanel(e.target, '.signin')) close();
        }}
      >
        <GridFloor animated />
        <FlyLayer />
        <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
        {/*
          * The mark, so both corners are occupied here as they are in the game.
          * Not a button on this screen: in the game it is the way back to the
          * title, and there is nowhere for it to lead from the title itself.
          */}
        <div className="corner-logo"><Logo size={26} /><LiqCount /></div>
        {/*
          * `auto` is back with the browse links, 4 Sep 2026. A player who
          * tapped `Play in Base app` has already named their wallet; asking
          * them to name it again on the other side of the app boundary is the
          * same instruction twice. The comment this replaces said there was no
          * such arrival any more, which was true for exactly one day.
          */}
        <SignIn
          onDone={(wallet, address) => {
            setConnected({ wallet, address });
            /*
             * Two errands share this gate. Entering a run signs the message
             * at the till, beside the payment; the tournament panel has no
             * till, so it signs here and goes back to the panel — a refused
             * signature lands on the panel signed out, which is where the
             * player was.
             */
            if (signInFor.current === 'tournament' || signInFor.current === 'team') {
              const back = signInFor.current;
              signInFor.current = 'run';
              if (session()) { open(back); return; }
              void signInWithWallet(wallet).catch(() => {}).then(() => open(back));
              return;
            }
            if (signInFor.current === 'connect') {
              signInFor.current = 'run';
              // The QR path has already signed in on the phone; anything else
              // signs here. Either way it ends back on the screen behind.
              //
              // A refused signature is not a half-signed-in player: the wallet
              // is let go and the screen is exactly what it was before, with
              // `Connect wallet` to try again (13 Oct 2026, reported as a menu
              // reading `connected`, $0.00 and a Deposit that could not work).
              if (session()) { close(); return; }
              void signInWithWallet(wallet).then(() => close(), () => { disconnect(); close(); });
              return;
            }
            void enterTournament(address, wallet);
          }}
          onCancel={close}
          auto={viaWalletApp}
          signNow={signInFor.current === 'connect'}
        />
      </div>
    );
  }

  /*
   * Paying is a step of entering a tournament, not a place.
   *
   * It was a page once, reached through a notice — press COIN RUN, be told
   * there are no runs, go to a page, walk three steps, come back and press
   * COIN RUN again. Five screens to spend a dollar on the thing already asked
   * for. It is the same popup family as signing in now, and the two run
   * straight into each other: connect a wallet, pay, play.
   */
  /*
   * The payment panel's surface with nothing on it yet: what `Play again`
   * lands on instead of the title. Same frame as the real one below so the
   * rows and the button fill in where the eye already is, rather than the
   * whole panel arriving after a screen that was never the destination.
   */
  if (awaiting && screen !== 'pay') {
    return (
      <div className="title">
        <GridFloor animated />
        <FlyLayer />
        <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
        <div className="corner-logo"><Logo size={26} /><LiqCount /></div>
        <div className="signin paygate">
          <button
            className="panel-close"
            onClick={() => setAwaiting(false)}
            aria-label="Close"
            title="Close"
          >
            &#10005;
          </button>
          <h2 className="signin-title mono">buy a run</h2>
          <p className="signin-note">Checking your wallet…</p>
        </div>
      </div>
    );
  }

  if (screen === 'pay' && entries && payAddress) {
    return (
      <div
        className="title"
        onMouseDown={(e) => {
          if (!accountOpen && !insidePanel(e.target, '.signin')) close();
        }}
      >
        <GridFloor animated />
        <FlyLayer />
        <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
        <div className="corner-logo"><Logo size={26} /><LiqCount /></div>
        <PayGate
          entries={entries}
          wallet={payAddress}
          signWith={who ? null : connected?.wallet ?? null}
          walletId={connected?.wallet.id ?? null}
          onPaid={() => go('tournament')}
          onCancel={close}
        />
      </div>
    );
  }

  /*
   * The four destinations, which differ only in what they draw.
   *
   * Each has a path of its own, so a link to it works and a reload lands back
   * on it — that is what makes them places rather than panels. Outside closes,
   * as it does the sign-in panel and for the same reason: see the note on that
   * branch for why the handler sits here rather than on a backdrop of its own,
   * and why it is `mousedown`.
   */
  if (screen === 'board' || screen === 'stats' || screen === 'about' || screen === 'terms' || screen === 'privacy' || screen === 'tournament' || screen === 'team') {
    return (
      <div
        className="title"
        onMouseDown={(e) => {
          if (!accountOpen && !insidePanel(e.target, '.board')) close();
        }}
      >
        <GridFloor animated />
        <FlyLayer />
        <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
        {/*
          * The mark, so both corners are occupied here as they are in the game.
          * Not a button on this screen: in the game it is the way back to the
          * title, and there is nowhere for it to lead from the title itself.
          */}
        <div className="corner-logo"><Logo size={26} /><LiqCount /></div>
        {screen === 'board'
          ? <Leaderboard onClose={close} />
          : screen === 'stats'
            ? <Stats onClose={close} />
          : screen === 'team'
            ? <JoinTeam signedIn={!!who} onClose={close} onSignIn={() => { signInFor.current = 'team'; open('signin'); }} />
          : screen === 'tournament'
            ? (
              <Tournament
                who={who}
                onClose={close}
                onSignIn={() => { signInFor.current = 'tournament'; open('signin'); }}
              />
            )
            : <Page id={screen} onClose={close} onTab={(t) => open(t)} />}
      </div>
    );
  }

  return (
    <div className="title">
      <GridFloor animated />
        <FlyLayer />
      <AccountMenu
          onConnect={connectWallet}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPage={openPage}
          connected={who ? null : connected?.address ?? null}
          onDisconnect={disconnect}
          onOpenChange={setAccountOpen}
        />
      {/*
        * The mark, so both corners are occupied here as they are in the game.
        * Not a button on this screen: in the game it is the way back to the
        * title, and there is nowhere for it to lead from the title itself.
        */}
      <div className="corner-logo"><Logo size={26} /><LiqCount /></div>

      {/*
        * The name alone — 7 Sep 2026. `FLASH PERPS ARENA` was the tagline over
        * it, and it is still the category everywhere it does work: `og:title`,
        * the descriptions, the manifest, the X banner. What it was doing on
        * this screen was explaining a name to somebody who had already opened
        * it; the menu underneath says what the modes are, which is what a
        * player standing here actually wants.
        *
        * The wrapper stays: it is the grid's first row, and the name is pinned
        * to the top by it. The space the tag took is reserved in CSS on
        * `.title-top`, so the name and everything under it sit exactly where
        * they did with the tag drawn — the brief was to remove a line, not to
        * move the screen. Measured, not assumed: see the note in `styles.css`.
        */}
      <div className="title-top">
        <h1 className="title-name mono">liq.fun</h1>
      </div>

      {/*
        * We could not find out whether this player owes a dollar, so we did
        * not let them in. Shown here rather than swallowed: silence would look
        * like the button is broken, and the alternative — waving them through
        * — is a paid tournament given away because a request failed.
        */}
      {payError && (
        <p className="title-payerr">
          Could not reach the tournament server — {payError}. Try again in a moment.
        </p>
      )}
      {signing && <p className="title-payerr title-signing">Sign the message in your wallet to start COIN RUN…</p>}
      {signError && <p className="title-payerr">Not signed in — {signError}. Press COIN RUN to try again.</p>}
      <ul className="title-menu">
        {ENTRIES.map((e, i) => (
          <li key={e.id}>
            <button
              className={'title-item' + (i === sel ? ' on' : '')}
              onMouseEnter={() => setSel(i)}
              onFocus={() => setSel(i)}
              onClick={() => start(e.id)}
            >
              <span className="title-mark" aria-hidden="true">
                &#9654;
              </span>
              <span className="title-item-name mono">{e.name}</span>
              <span className="title-item-line">
                {e.id === 'tournament' && rules && configFor('tournament') === MONEY
                  ? moneyLine(rules.stakes, rules.leverages) : e.line}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
