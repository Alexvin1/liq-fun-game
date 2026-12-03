import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createGame } from '../engine/game.ts';
import { CONFIG, COIN_RUN_OPEN, LIQ_PER_USDC, MONEY, configFor, stakeAllowed, type GameMode } from '../engine/config.ts';
import { film, seedFilm } from './film.ts';
import { aheadClosed, aheadLiquidated, aheadOpened, aheadRefused, fromLedger, purse } from './purse.ts';
import { PAY_LAUNCH_MS, flyCoins, onBurst } from './fly.ts';
import type { Dir, GameState } from '../engine/types.ts';
import { createLiveFeed } from '../feed/LiveFeed.ts';
import { createRelayFeed, type RelayLink } from '../feed/RelayFeed.ts';
import { createReplayFeed } from '../feed/ReplayFeed.ts';
import type { Tape } from '../feed/tape.ts';
import { parseCoin, type Coin } from '../feed/hyperliquid.ts';
import type { FeedStatus, PriceFeed, Tick } from '../feed/types.ts';
import { createSound } from '../audio/sound.ts';
import { diag } from './diag.ts';
import { feedWarning, watchdogStep, type FeedWarning } from './watchdog.ts';
import { gameEdge, trackClock } from './edge.ts';
import { countdownStep, countdownUrgency, startCountdownStep, startUrgency } from './countdown.ts';
import { accessToken, session } from '../auth/supabase.ts';
import { storedInvite } from './invite.ts';
import { createWeakTracker, WEAK_LATE_MS } from './weak.ts';
import { replaceInPage } from './nav.ts';

export type FeedMode =
  | { kind: 'live' }
  /** Our own relay: one upstream connection fanned out. See RelayFeed. */
  | { kind: 'relay'; url: string }
  | { kind: 'replay'; file: string; speed: number; startAtSec: number };

/**
 * `?replay=btc-calm-2026-08-21.json&speed=4&start=120`, or
 * `?relay=ws://localhost:8787`.
 *
 * The relay is the default wherever `VITE_RELAY_URL` is set, and `?relay=`
 * overrides it for a one-off. Unset, the browser talks to the exchange
 * directly, which is right for development and wrong the moment there are
 * enough players to hit Hyperliquid's ten-connections-per-IP limit — that
 * bites at hundreds sharing a carrier NAT, not at millions.
 *
 * **A page served over https can only open wss**, never ws: browsers block the
 * mixed connection outright. So a deployed relay needs TLS and its own name,
 * and `VITE_RELAY_URL` looks like `wss://relay.liq.fun` in production while
 * being `ws://localhost:8787` on a laptop.
 */
/**
 * Back to the title screen.
 *
 * Dropping `mode` from the query is what the menu's own `go` does in reverse,
 * and setting `location.search` reloads — which is the point, since the engine,
 * the feed and the socket all go with it. Everything else in the query
 * survives, so a `?relay=` or `?replay=` set for development is not silently
 * lost on the way out.
 */
export function goHome(): void {
  leaveTo('/');
}

/**
 * Out of the game to somewhere that is not the title screen.
 *
 * The same navigation `goHome` performs — and it has to be a navigation rather
 * than a state change, because that is what takes the engine, the feed and the
 * socket with it. About, Terms and Privacy are ordinary destinations now, so
 * reaching one from inside a game is leaving the game, and the caller is the
 * one that decides whether to ask first.
 */
export function leaveTo(path: string): void {
  const q = new URLSearchParams(location.search);
  q.delete('mode');
  const qs = q.toString();
  /*
   * In place where the app draws the destination itself — 29 Oct 2026, asked for as no reload between the title
   * and FLASH PERPS: the address is replaced and `App` swaps the game for the menu, whose unmounting closes the
   * feed, the socket and the game's audio (the cleanups in this file). The blog is the relay's, so it is still
   * a navigation.
   */
  if (!path.startsWith('/blog')) { replaceInPage(`${path}${qs ? `?${qs}` : ''}`); return; }
  /*
   * `replace`, not `href`: a game you have walked out of is not a place to go
   * back to.
   *
   * Pushed, the abandoned run stays one press of Back away — and About, Terms
   * and Privacy close by going back, so reading the terms mid-tournament and
   * shutting the page landed the player in `/coin-run` again. The run was
   * already spent by then, so what they would re-enter is a tournament the
   * relay will not score. Replacing the entry means Back leads where it led
   * before the game, which is the title screen.
   */
  location.replace(`${path}${qs ? `?${qs}` : ''}`);
}

/**
 * Out of the game and straight back to the till.
 *
 * `Play again` used to call the engine's own `restart`, which begins a fresh
 * tournament in the same page — and buys nothing. On a paid entry the relay
 * then refuses to score it, so the player replays thirteen minutes under a red
 * banner saying the run will not count. The button promised a game and
 * delivered a rehearsal.
 *
 * It now leaves the way the mark in the corner does and comes back through the
 * front door, marked so the menu presses COIN RUN on the player's behalf. That
 * is one code path rather than a second copy of the payment flow inside the
 * game: sign-in, an entry already in hand, and the payment panel are all
 * decided in the one place that already decides them.
 */
export function goBuyAnother(): void {
  const q = new URLSearchParams(location.search);
  q.delete('mode');
  q.set('again', '1');
  location.href = `/?${q.toString()}`;
}

/**
 * Parameters that still do something. Everything else is swept out of the
 * address on load.
 *
 * `?src=agg&coin=HYPE` kept working after both switches were removed — not
 * because anything read them, but because nothing threw them away. The page
 * loaded, the parameters were ignored, and the link went on being shared as
 * though it selected something. A dead switch left in an address is worse than
 * one that errors: it looks like a setting.
 *
 * The two consumed markers are on the list deliberately. `again` and `signin`
 * are read by `Menu`'s own effects, which strip them after acting; sweeping
 * them here would run first and delete the instruction before anybody read it.
 */
const LIVE_PARAMS = new Set([
  // development feed hatches
  'relay', 'replay', 'speed', 'start',
  // the off-canvas barrier marker, while it is judged
  'edgebar',
  // consumed and removed by Menu, so they have to survive this
  'again', 'signin',
  /*
   * A wallet nobody owns, for looking at the screens behind one.
   *
   * The payment panel and the connected state of the account menu are
   * unreachable without a real wallet on a real phone, so every fault in them
   * has been found by a player and reported in prose. This is the same hatch
   * `?replay=` and `?signin=` are, for the same reason: it draws the state and
   * nothing more — it signs nothing, cannot pay, and the relay never sees it.
   */
  'wallet',
  // FREE RUN's entry fill delay in ms, on the test build (`ENTRY_FILL_DELAY_MS`)
  'fill',
  // Margin Call without pointer lock, in development only, for an automated browser
  'unlock',
  // Margin Call and Trenches with bots that stand still and never fire, to try a gun on
  'dummies',
  // Trenches' money test room, opened straight from a link
  'money',
  // the legacy forms of the two paths, kept so bookmarks resolve
  'mode', 'screen',
]);

/**
 * Drop anything that no longer selects anything, without a history entry.
 *
 * `replaceState` rather than a navigation: the point is that a stale link
 * quietly becomes the current one, not that pressing back walks through the
 * versions of it.
 */
export function sweepUrl(): void {
  const q = new URLSearchParams(location.search);
  let changed = false;
  for (const k of [...q.keys()]) if (!LIVE_PARAMS.has(k)) { q.delete(k); changed = true; }
  if (!changed) return;
  const qs = q.toString();
  history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${location.hash}`);
}

/*
 * Which relays a `?relay=` link may name — 13 Oct 2026, from the security
 * audit. The hatch was live in production, so `liq.fun/?relay=wss://evil`
 * sent the player's access token to that host, took its deposit address as
 * ours and could run a real sign-in past their Phantom. Production accepts our
 * own relay and a relay on this machine (which only its owner can run);
 * development accepts anything, as it always did.
 */
export function relayAllowed(url: string): boolean {
  if (import.meta.env.DEV) return true;
  try {
    const h = new URL(url).hostname;
    return h === 'relay.liq.fun' || h === 'localhost' || h === '127.0.0.1';
  } catch { return false; }
}

export function parseFeedMode(search: string): FeedMode {
  const q = new URLSearchParams(search);
  const asked = q.get('relay');
  const relay = (asked && relayAllowed(asked) ? asked : null) ?? import.meta.env.VITE_RELAY_URL;
  if (relay) return { kind: 'relay', url: String(relay) };
  const file = q.get('replay');
  if (!file) return { kind: 'live' };
  return {
    kind: 'replay',
    file: file.endsWith('.json') ? file : `${file}.json`,
    speed: Number(q.get('speed') ?? '1') || 1,
    startAtSec: Number(q.get('start') ?? '0') || 0,
  };
}

/**
 * How long the link may be silent before the player is told.
 *
 * The relay beats every 5 s, so this has to clear one missed beat to avoid
 * crying wolf, and land below the 15 s at which `RelayFeed` gives up and
 * reconnects — past that the hard banner takes over and the round voids. It
 * warns in the window where something is plainly wrong but not yet fatal.
 */
export const LINK_QUIET_MS = 8_000;

/** An outcome that gets a full-screen flash. */
/**
 * `banked` is what the close returned — the stake times the multiplier, not
 * the profit. The kind, the colour and the direction of travel already say
 * whether it went well; the figure says what came back.
 */
export type FlashEvent =
  /** `label` replaces the figure — a FREE trade's flash reads the multiple, `2.13x`, since no money moved. */
  | { kind: 'win'; banked: number; seq: number; pays?: boolean; label?: string }
  /** `danger` is 1 − distance to the barrier as it stood at the close. */
  | { kind: 'loss'; banked: number; danger: number; seq: number; label?: string }
  /**
   * `liq` in COIN RUN: the LIQ the liquidation earned, which the flash shows
   * in place of the word, travelling up like a win's figure.
   */
  | { kind: 'liquidated'; seq: number; liq?: number };

/**
 * What a liquidation looked like, kept for the share card — test 19 Oct 2026.
 * The path is the drawn price from a few seconds before the entry to the
 * hit, so the card shows the trade as the chart did.
 */
export type LiqShot = {
  /** A liquidation, or a close in profit — 20 Oct 2026, the win shares too. */
  kind?: 'liq' | 'win';
  seq: number;
  /** `Date.now()` at the liquidation, for how long the share chip stays. */
  at: number;
  dir: Dir;
  pxEntry: number;
  tEntry: number;
  tExit: number;
  liqPx: number;
  stake: number;
  /** LIQ the liquidation earned, in COIN RUN. */
  liq?: number;
  /** A win's multiple: what the close returned over the stake. */
  mult?: number;
  path: Tick[];
};

/**
 * How much history the chart shows.
 *
 * 30 s, not the 60 that matched a tournament round. Measured on a phone at
 * 11.5 ticks/s across 325 px of plot: 60 s gives 0.47 px per point, 30 s gives
 * 0.94 and 20 s gives 1.41. Below about one pixel per point the line stops
 * being a line and reads as a wrinkled band, so 30 s sits right at the edge of
 * legible on a busy market and comfortably clear of it on a quiet one — while
 * still showing half a tournament round and a position's whole life, which is
 * calibrated at about 20 s.
 *
 * The vertical scale is taken over a wider window — see SCALE_WINDOW_MS.
 */
export const CHART_WINDOW_MS = 30_000;

/**
 * How much history the vertical scale is computed over — twice what is drawn.
 *
 * The autoscale is plain: min and max of this window, padded. What makes it
 * calm is how often those extremes turn over, and every turnover rescales the
 * chart, moving the whole picture under a price that is the only thing that
 * should be moving. A wider window turns them over less.
 *
 * Measured over the shipped tapes, as the travel of a fixed price level on a
 * 398 px canvas:
 *
 * |  window | camera travel / min | frames still | height the drawn 30 s uses |
 * |--------:|--------------------:|-------------:|---------------------------:|
 * |    30 s |         545..680 px |      86..88% |                        86% |
 * |  **60 s** |     **136..194** |  **94..95%** |                    **59%** |
 * |    90 s |          77..115 px |      96..98% |                    47..51% |
 * |   120 s |          58...88 px |      97..98% |                    40..44% |
 *
 * The first doubling takes 72% of the travel out. After that the gain shrinks
 * while the cost does not: the scale is taken from data the player cannot see,
 * so the visible line keeps giving up height for a reason it cannot point at.
 * 60 s is where those two curves cross.
 */
export const SCALE_WINDOW_MS = CHART_WINDOW_MS * 2;

export { GAME_DELAY_MS, gameEdge } from './edge.ts';



/**
 * The asset. One, and the site offers no other.
 *
 * `?coin=` was an escape hatch back when the relay served a room per coin. It
 * serves exactly one now — `agg:HYPE` — so the parameter no longer selects
 * anything, it only breaks things: an unknown room is refused with a close
 * frame, and `RelayFeed` treats a close as a dropped connection and retries
 * once a second forever. A stale `?coin=BTC` link would be a dead chart
 * reconnecting in a loop rather than an honest error.
 *
 * Restoring the switch means restoring a room to point it at.
 */
export function parseGameCoin(search = location.search): Coin {
  /*
   * The switch is back, for one reason and with one guard.
   *
   * It was reduced to a single answer when `agg:BTC` was removed, because a
   * stale `?coin=BTC` then asked for a room that no longer existed — and an
   * unknown room is refused with a *close frame*, which `RelayFeed` read as a
   * dropped connection and retried once a second forever. A dead chart
   * reconnecting in a loop rather than an honest error.
   *
   * What makes it safe to reopen is that the loop itself is fixed:
   * `RelayFeed` now stops on a 1008 refusal and says so. The rule this file
   * already stated still holds — restoring the switch means restoring a room
   * for it to point at — and the relay is the one that decides whether that
   * room is played for money.
   */
  /*
   * One answer again from 12 Oct 2026: PUMP became the main room and the relay
   * runs no other, so a stale `?coin=LIT` would be refused with a close frame
   * and draw a dead chart. Restoring the switch means restoring a room for it
   * to point at — the rule above, unchanged.
   */
  void search;
  return parseCoin(null);
}

export type FeedSource = 'hl' | 'pyth' | 'binance' | 'agg';

/**
 * The feed the game is played on.
 *
 * **It has to match `FEED_SOURCE` on the relay**, which is what decides
 * whether a run is charged for and stored. The two are separate processes and
 * there is no handshake, so this is the one constant that must be changed in
 * both places at once — a mismatch does not error, it silently puts every
 * player on a bench where nothing counts.
 */
export const DEFAULT_SOURCE: FeedSource = 'agg';

/**
 * Which price the game runs on. One answer, and the site offers no other.
 *
 * `?src=` used to select between four rooms while they were being compared.
 * The comparison is over — the venue average won, on the measurements in
 * CLAUDE.md — and a switch that has outlived its question is a way for a
 * player to land somewhere unscored by pasting a stale link. The relay still
 * serves the benches to anything driving it directly; the site no longer knows
 * they exist.
 *
 * Bringing one back is this function and a name in `FeedSource`.
 */
export function parseFeedSource(): FeedSource {
  return DEFAULT_SOURCE;
}

export type UseGame = ReturnType<typeof useGame>;

/**
 * The screens that are places, as paths rather than as query parameters.
 *
 * `/free-run` and `/coin-run` instead of `?mode=practice`, because a mode is
 * a place a player goes and a link they might send someone. A query string is
 * for the escape hatches — `?relay=`, `?replay=`, `?again=` — which are ours
 * and are meant to look like machinery.
 *
 * The old form still works. Somebody's bookmark is not a thing to break for
 * tidiness, and it costs one `??`.
 */
export const PATHS = { practice: '/free-run', tournament: '/coin-run' } as const;
/**
 * Where free play lived until 5 Sep 2026, when the mode became FREE RUN. A
 * link is not a thing to break for a rename, so the old path still lands.
 */
const OLD_PRACTICE_PATH = '/free-play';

/** The path a mode lives at, with everything else in the address preserved. */
export function urlFor(mode: GameMode | null): string {
  const path = mode ? PATHS[mode] : '/';
  return `${path}${location.search}${location.hash}`;
}

export function parseGameMode(path = location.pathname, search = location.search): GameMode | null {
  // FREE RUN is gone (3 Nov 2026): its addresses open the one game, where FREE is the slider's first stop.
  if (path === PATHS.practice || path === OLD_PRACTICE_PATH) return COIN_RUN_OPEN ? 'tournament' : null;
  // COIN RUN is closed for now (`COIN_RUN_OPEN`): its path lands on the title.
  if (path === PATHS.tournament) return COIN_RUN_OPEN ? 'tournament' : null;
  const m = new URLSearchParams(search).get('mode');
  if (m === 'tournament') return COIN_RUN_OPEN ? m : null;
  return m === 'practice' && COIN_RUN_OPEN ? 'tournament' : null;
}


/**
 * `?fill=<ms>` sets FREE RUN's entry fill delay, 0-3000, for trying values
 * side by side on the test build. Practice only: COIN RUN's opens are filled
 * by the relay's ledger too, and a delay the relay does not share would make
 * the two disagree on every entry.
 */
function entryFillOverride(gameMode: GameMode): { ENTRY_FILL_DELAY_MS?: number } {
  if (gameMode !== 'practice') return {};
  const raw = new URLSearchParams(location.search).get('fill');
  const v = Number(raw);
  if (raw === null || raw === '' || !Number.isFinite(v) || v < 0 || v > 3000) return {};
  return { ENTRY_FILL_DELAY_MS: Math.round(v) };
}

export function useGame(mode: FeedMode, gameMode: GameMode, coin: Coin) {
  /*
   * A copy per game, because COIN RUN's rules are the operator's and arrive
   * from the relay when the ledger attaches (`onRules`) — written into this
   * object, which the engine reads live. The shared config is never touched.
   */
  const cfgRef = useRef({ ...configFor(gameMode, coin), ...entryFillOverride(gameMode) });
  const cfg = cfgRef.current;
  /** COIN RUN as real money: trades settle on the relay's live ledger. */
  const money = gameMode === 'tournament' && configFor(gameMode, coin) === MONEY;
  const [, setRulesSeen] = useState(0);
  const moneyRef = useRef(money);
  moneyRef.current = money;
  /*
   * FREE — 3 Nov 2026, in FREE RUN's place: the stake slider's first stop. A FREE trade is played by the engine here
   * and nowhere else — nothing is sent to the relay's ledger, no balance moves, no sign-in is needed — and its flash
   * reads the multiple. A browser with no session opens on it. `freeTrade` is what the position on screen was
   * opened as, so its close is handled the same way whatever the slider says by then.
   */
  const [free, setFreeState] = useState(() => money && !session() && !film());
  const freeRef = useRef(free);
  freeRef.current = free;
  const freeTrade = useRef(false);
  /** Whether the relay's ledger has attached — nothing can be staked before it. */
  const [ledgerReady, setLedgerReady] = useState(false);
  /** The last thing the ledger refused, said on screen for a moment. */
  const [refusal, setRefusal] = useState<string | null>(null);
  // A refusal is news for a few seconds, not a permanent banner.
  useEffect(() => {
    if (!refusal) return undefined;
    const t = setTimeout(() => setRefusal(null), 8_000);
    return () => clearTimeout(t);
  }, [refusal]);
  const gameRef = useRef(
    createGame({
      cfg,
      // The round counterfactual is O(n^2) over the round path; practice has
      // no round to bound it, and teaches per position instead.
      computeCounterfactual: gameMode === 'tournament',
    }),
  );
  // Both modes open on the config's stake, $20, the centre of the slider —
  // 17 Oct 2026, on the owner's call. COIN RUN used to reopen on the stake
  // picked last time (`liq.stake`); it no longer remembers. A balance under
  // $20 brings the slider down to what it can cover (`StakeSlider`).
  const historyRef = useRef<Tick[]>([]);
  /**
   * The furthest the drawn edge has ever reached.
   *
   * Nothing may be added to the chart's history behind this: once the edge has
   * passed an instant, the line at that instant is finished and must never
   * change shape. See `onTick`.
   */
  const maxEdgeRef = useRef(0);
  const soundRef = useRef<ReturnType<typeof createSound> | null>(null);
  if (!soundRef.current) soundRef.current = createSound();

  /*
   * The first touch anywhere unlocks the audio.
   *
   * A browser will not start an AudioContext without a gesture in the current
   * document, and the menu hands over by setting `location.search` — a
   * navigation, so the click that chose the mode belongs to the document that
   * is being torn down. Until this existed the only things that unlocked sound
   * were pressing LONG or SHORT and flipping the switch, which meant a player
   * who had not yet traded heard nothing at all: not the countdown into their
   * first bell, and not the gong that opens round one.
   *
   * It cannot close the hole entirely, and no code can — someone who watches
   * the warm-up without touching the screen has given the browser nothing to
   * work with, and round one opens silently for them. What it does is make any
   * touch at all enough, rather than specifically a trade.
   *
   * `resume` is a no-op while the sound is switched off, so this does not
   * quietly re-enable anything. Once is enough, hence `{ once: true }` and a
   * listener that takes itself off either way.
   */
  /*
   * The tab going is leaving too, and it is the exit we do not own.
   *
   * `pagehide` rather than `beforeunload`: it is the one that fires on mobile,
   * where a tab is closed by being swiped away and `beforeunload` often never
   * runs at all. Best-effort by nature — the frame may not get out before the
   * socket does — and if it does not, the run stays resumable, which errs
   * toward the player.
   */
  useEffect(() => {
    const onGone = () => linkRef.current?.send({ type: 'quit' });
    addEventListener('pagehide', onGone);
    return () => removeEventListener('pagehide', onGone);
  }, []);

  useEffect(() => {
    /*
     * The gesture that started this game counts, now that the menu hands over
     * without reloading.
     *
     * A browser's autoplay rule is about *sticky* activation — has this
     * document ever been interacted with — not about being inside the handler,
     * so the click on COIN RUN is enough and the AudioContext can be started
     * here. That is what makes round one's gong audible: it fires thirty
     * seconds into a screen the player has no reason to touch, and before this
     * it simply did not play. Measured on a fresh load: `hasBeenActive` false,
     * zero oscillators created through the whole of round one.
     *
     * `navigator.userActivation` is not everywhere, so its absence falls
     * through to the listeners below rather than being assumed either way.
     */
    if (navigator.userActivation?.hasBeenActive) soundRef.current?.resume();

    const unlock = () => soundRef.current?.resume();
    addEventListener('pointerdown', unlock, { once: true });
    addEventListener('keydown', unlock, { once: true });
    return () => {
      removeEventListener('pointerdown', unlock);
      removeEventListener('keydown', unlock);
      // The game is left in place now rather than by a reload, so its audio has to go with it.
      soundRef.current?.close();
    };
  }, []);

  const [state, setState] = useState<GameState>(() => gameRef.current.state());
  const [feedStatus, setFeedStatus] = useState<FeedStatus>('connecting');
  const [soundOn, setSoundOn] = useState(() => soundRef.current!.enabled);
  const [tapeMeta, setTapeMeta] = useState<Tape['meta'] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Milliseconds the feed has been silent by the wall clock. Display only. */
  const [silentMs, setSilentMs] = useState(0);
  /** Set when the relay says this run is not paid for, and will not count. */
  const [unpaid, setUnpaid] = useState<string | null>(null);
  /** What, if anything, to tell the player about the feed. */
  const [warning, setWarning] = useState<FeedWarning>(null);
  /*
   * A weak connection, told apart from a dead one — 14 Oct 2026, asked for.
   * The relay publishes a quote every 200 ms, so a gap of more than 800 ms
   * between two of them, or a quote arriving after the chart has already
   * drawn past its moment, is the network and not the market.
   *
   * **Hiccups, not ticks — 20 Oct 2026**, reported as the strip showing most
   * of the time. Three minutes of the live relay from a laptop on ordinary
   * Wi-Fi: stamps exactly 200 ms apart, but every 15-20 s three or four
   * quotes stalled together for 0.4-1.1 s — ordinary TCP over a long path.
   * Counting each late tick, one stall was three or four events, and the old
   * rule (two in 15 s, any lateness past the 380 ms delay) kept the strip up
   * 48% of the time on that link. Now events within `WEAK_MERGE_MS` are one
   * hiccup, lateness counts only past `WEAK_LATE_MS` (a tick a little late is
   * drawn at the edge and cannot be seen), and the strip needs `WEAK_NEED`
   * hiccups inside `WEAK_WINDOW_MS`. Replayed on the same recording: 3% of the
   * time, 9% with 120 ms of extra jitter, 48% with 250 ms, 91% with 400 ms.
   * Never while the tab is hidden, where the browser throttles everything.
   * The rule itself is `src/ui/weak.ts`, shared with the fly's page.
   */
  const [weakLink, setWeakLink] = useState(false);
  const weak = useRef(createWeakTracker()).current;
  /**
   * The last event worth a full-screen flash. `seq` comes from the signal
   * queue, so it is unique per event and remounts the overlay — two identical
   * outcomes in a row still each get their own animation.
   */
  /** The operator's opens gate: new positions refused, closing still works. */
  const [tradingPaused, setTradingPaused] = useState(false);
  const [flash, setFlash] = useState<FlashEvent | null>(null);
  const [liqShot, setLiqShot] = useState<LiqShot | null>(null);
  /** The open position as of the last publish, for the share card. */
  const livePos = useRef<{ dir: Dir; pxEntry: number; tEntry: number; liqPx: number; stake: number } | null>(null);
  /**
   * How close to the barrier the last open position stood.
   *
   * By the time a `locked` signal is read the engine has already closed the
   * position, so the state in hand reports no distance at all. This is written
   * at the end of every publish while a position is alive, which leaves it
   * holding the value from at most one publish — 40 ms — before the exit.
   */
  const lastDanger = useRef(0);

  const lastTickWall = useRef(0);
  /**
   * When a frame of any kind last arrived.
   *
   * 0 means this feed has no proof-of-life channel at all — a direct exchange
   * socket or a replay — and the warning has to fall back to price silence,
   * which cannot tell a quiet market from a dead link.
   */
  const lastLinkWall = useRef(0);
  /** When the WebSocket reported a drop. null means the link is alive. */
  const downSince = useRef<number | null>(null);
  /** Wall-clock times of recent ticks — only to display the feed rate. */
  const rateRing = useRef<number[]>([]);
  /** seq of the last event played. Reset together with the game. */
  const lastSignal = useRef(0);
  const lastPublish = useRef(0);
  /** Ticks that have arrived but are not yet part of the game world. */
  const pendingRef = useRef<Tick[]>([]);
  /** Feed clock minus local clock. Read by the chart; written only here. */
  const offsetRef = useRef(0);
  /**
   * The relay link, when there is one, and what the session looks like.
   *
   * Decisions are committed the moment they are made, which is the whole
   * reason the link is reachable from the action handlers: batching them at
   * the end of a session would let them be backdated with hindsight.
   *
   * Only the tournament opens a session. Free play has nobody to be compared
   * against, so there is nothing to verify and nothing to store.
   */
  const linkRef = useRef<RelayLink | null>(null);
  const seqRef = useRef(0);
  const saidBye = useRef(false);
  const sessionRef = useRef<string | null>(null);
  /** Decisions the relay refused. Non-zero means the scores will disagree. */
  const [unrecorded, setUnrecorded] = useState(0);
  /** Last whole second announced by the end-of-round countdown. */
  const lastCount = useRef(0);
  const lastStart = useRef(0);
  /*
   * When the game screen appeared, on the wall clock. The count into round
   * one runs from here — before the socket has opened, before any tick — and
   * round one's `startAt` is derived from it when the first live tick is
   * released, so the digits and the round agree.
   */
  const mountedAt = useRef(performance.now());
  const startFixed = useRef(false);
  // A ref because `publish` is deliberately stable: it hangs off ticks, not
  // off renders, and must not be rebuilt when a prop identity changes. The
  // mode comes from the URL and cannot change for the life of the component.
  const isTournament = useRef(gameMode === 'tournament');
  isTournament.current = gameMode === 'tournament';
  const clockTargetRef = useRef(0);

  /**
   * State publication and sound hang off ticks, not off render frames:
   * requestAnimationFrame stops in a background tab, while the game and the
   * sound must go on — a position lives there and can be liquidated.
   */
  const publish = useCallback((force = false) => {
    const now = Date.now();
    if (!force && now - lastPublish.current < 40) return; // ~25 Hz, plenty for the eye
    lastPublish.current = now;

    const st = gameRef.current.state();
    setState(st);

    const snd = soundRef.current!;
    // Drain the whole queue: one frame can carry both a liquidation and the
    // end of a round, and the first must not be skipped.
    for (const sig of st.signals) {
      if (sig.seq <= lastSignal.current) continue;
      lastSignal.current = sig.seq;
      if (sig.kind === 'liquidated') {
        snd.liquidate();
        const p = livePos.current;
        const paid = moneyRef.current && !freeTrade.current;
        if (p) {
          const from = p.tEntry - 5_000, to = st.now + 250;
          const path = historyRef.current.filter((k) => k.t >= from && k.t <= to);
          setLiqShot({
            seq: sig.seq, at: Date.now(), dir: p.dir, pxEntry: p.pxEntry, tEntry: p.tEntry,
            tExit: st.now, liqPx: p.liqPx, stake: sig.stake ?? p.stake, path,
            liq: paid && sig.stake ? Math.round(sig.stake * LIQ_PER_USDC) : undefined,
          });
        }
        // Real money: LIQ for every dollar the liquidation took, shown now and
        // confirmed by the ledger a moment later.
        if (paid && sig.stake) {
          const liq = Math.round(sig.stake * LIQ_PER_USDC);
          setFlash({ kind: 'liquidated', seq: sig.seq, liq });
          aheadLiquidated(liq);
          flyCoins('liq', liq, PAY_LAUNCH_MS);
        } else {
          setFlash({ kind: 'liquidated', seq: sig.seq });
        }
      }
      else if (sig.kind === 'opened' && moneyRef.current && !freeTrade.current && sig.stake) {
        aheadOpened(Math.round(sig.stake * 1e6));
      }
      // The signal carries what came back; the sound cares about the profit.
      else if (sig.kind === 'locked') {
        const banked = sig.value ?? 0;
        const staked = sig.stake ?? CONFIG.STAKE;
        const profit = banked - staked;
        const paid = moneyRef.current && !freeTrade.current;
        const label = freeTrade.current ? `${(banked / staked).toFixed(2)}x` : undefined;
        if (paid) {
          const micro = Math.floor(banked * 1e6);
          aheadClosed(micro);
          if (profit > 0) flyCoins('usd', micro, PAY_LAUNCH_MS);
        }
        // Cuts the tone either way; the cash register only fires on a profit.
        snd.lock(profit);
        // Set in the same pass as the sound, so picture and audio cannot come
        // apart.
        if (profit > 0) setFlash({ kind: 'win', banked, seq: sig.seq, pays: paid, label });
        // A win can be shared too: the same capture a liquidation makes, with
        // the multiple the close paid in place of the hit.
        const wp = livePos.current;
        if (profit > 0 && wp) {
          const stake = sig.stake ?? wp.stake;
          const path = historyRef.current.filter((k) => k.t >= wp.tEntry - 5_000 && k.t <= st.now);
          setLiqShot({
            kind: 'win', seq: sig.seq, at: Date.now(), dir: wp.dir, pxEntry: wp.pxEntry, tEntry: wp.tEntry,
            tExit: st.now, liqPx: wp.liqPx, stake, path, mult: banked / stake,
          });
        }
        else if (profit < 0) {
          snd.cutLoss();
          setFlash({ kind: 'loss', banked, danger: lastDanger.current, seq: sig.seq, label });
        }
      }
      // The chirp answers the finger, so it rides the press (`ordered`), not
      // the fill a second later. A close's press has no direction and no
      // chirp: its sound is the result, which arrives with the fill.
      else if (sig.kind === 'ordered' && sig.dir) { snd.open(sig.dir); setLiqShot(null); }
      else if (sig.kind === 'roundStart') snd.roundStart();
    }
    /*
     * The last five seconds, one tick each. Driven off the state rather than
     * off signals: it is a presentation concern, and five extra signals a
     * round would crowd the engine's log for nothing.
     *
     * Practice never reaches it — its round is effectively unbounded — but the
     * mode is checked by name anyway rather than left to a large constant.
     */
    const step = countdownStep(st.phase, st.msLeft, isTournament.current);
    if (step !== lastCount.current) {
      lastCount.current = step;
      if (step > 0) snd.countdown(countdownUrgency(step));
    }
    /*
     * The count into round one — 5, 4, 3, 2, 1 — in both modes. Same tick,
     * climbing over five steps instead of ten, so the two countdowns in the
     * game are one sound: this one runs into the gong, the other into the
     * bell. The digits themselves are drawn by `Countdown` from the same
     * state, so what is heard and what is shown cannot disagree.
     */
    const countdownMs = cfg.COUNTDOWN_MS;
    const start = startCountdownStep(st.phase, countdownMs - (performance.now() - mountedAt.current));
    if (start !== lastStart.current) {
      lastStart.current = start;
      if (start > 0) snd.countdown(startUrgency(start, Math.ceil(countdownMs / 1000)));
    }

    snd.update({
      active: st.phase === 'ROUND' && !!st.position,
      m: st.position?.m ?? 1,
      distance: st.distance,
    });

    /*
     * A finished tournament says goodbye once.
     *
     * That is the signal separating a completed session from an interrupted
     * one, and the server needs it: a dropped socket ends the session too, but
     * the balance carries across all ten rounds, so half a session is not a
     * score — it is void. `bye` is what says this one is whole.
     */
    if (st.phase === 'FINISHED' && !saidBye.current) {
      saidBye.current = true;
      linkRef.current?.send({ type: 'bye' });
    }

    // After the signals, so a close still reads the value from before it.
    if (st.position) lastDanger.current = 1 - Math.max(0, Math.min(1, st.distance));
    livePos.current = st.position && st.liqPx != null
      ? { dir: st.position.dir, pxEntry: st.position.pxEntry, tEntry: st.position.tEntry, liqPx: st.liqPx, stake: st.position.stake }
      : null;
  }, []);

  // --- feed connection ----------------------------------------------------------
  useEffect(() => {
    let dispose: (() => void) | null = null;
    let cancelled = false;

    /*
     * Everything a tick does for the *picture*: the clock the edge runs on and
     * the line that is drawn. Split out from `onTick` so the relay's snapshot
     * can use it without also being played — see `onHistory` below.
     */
    const draw = (tick: Tick) => {
      // The clock offset's target, sampled the instant a message lands. It is
      // only ever read here — see the release loop for why that matters.
      clockTargetRef.current = tick.t - performance.now();
      /*
       * History stays complete — the chart needs the ticks *after* the edge to
       * interpolate the price at it — but it is a **drawing clock**, not the
       * game clock, and nothing enters it behind the edge already drawn.
       *
       * A tick whose timestamp is older than the edge is one that arrived too
       * late for the delay budget. Pushed at its true time it lands inside the
       * finished part of the line and adds a vertex there, which is history
       * changing shape behind the dot.
       *
       * **How often is far less than a probe outside the game suggests, and
       * the difference is the point.** Sampling the relay directly, 1508
       * quotes over 298 s, 2.59% arrived later than `GAME_DELAY_MS` measured
       * against the freshest quote seen. Measured *inside* a running game —
       * 2347 ticks — it is **one tick, late by 53 ms**. The probe's threshold
       * is a static minimum; the real edge smooths its clock over
       * `CLOCK_TRACK_MS` and so rises with sustained lag, leaving only
       * isolated spikes to overtake it. So this guard is cheap insurance for a
       * worse connection than the one it was written on, not a fix for
       * something happening every few seconds.
       *
       * Raising the delay would have been the alternative, and the same probe
       * rules it out on its own terms — the tail is fat, so twice the delay
       * buys about half the events and taxes every player a whole second:
       *
       *   1000 ms  2.59%  7.8/min      1750 ms  1.39%  4.2/min
       *   1250 ms  1.86%  5.6/min      2000 ms  1.33%  4.0/min
       *   1500 ms  1.66%  5.0/min      2500 ms  0.99%  3.0/min
       *
       * Drawing such a tick at the edge instead costs a few milliseconds of
       * horizontal placement on one point in forty — invisible at 3-4 px
       * between ticks — and removes the artefact rather than halving it. The
       * engine is untouched: it reads `pendingRef`, which keeps true times, so
       * prices and liquidations are judged exactly as before.
       *
       * Only the *late* are moved. A tick arriving after a genuine feed gap is
       * newer than the edge and is left where it belongs, so the hold-and-step
       * rule for long gaps still sees the gap.
       */
      const h = historyRef.current;
      const tDraw = Math.max(tick.t, maxEdgeRef.current);
      if (tDraw !== tick.t) { diag.late(tDraw - tick.t); if (tDraw - tick.t > WEAK_LATE_MS) weak.note(); }
      h.push(tDraw === tick.t ? tick : { t: tDraw, px: tick.px });
      // Keep slightly more than the chart window — trimmed by time, not count.
      // Keep enough for the *scale* window, which is the wider of the two.
      const cutoff = tDraw - SCALE_WINDOW_MS * 1.2;
      let drop = 0;
      while (drop < h.length && h[drop].t < cutoff) drop += 1;
      if (drop > 0) h.splice(0, drop);
    };

    const onTick = (tick: Tick) => {
      const wall = Date.now();
      // 800 ms against the relay's fixed 200 ms cadence; the first quote and a
      // tab just woken are not evidence.
      weak.gap(lastTickWall.current, wall);
      diag.note(wall - lastTickWall.current, tick.t);
      lastTickWall.current = wall;
      const ring = rateRing.current;
      ring.push(wall);
      if (ring.length > 50) ring.shift();
      // Not dispatched here. The engine is advanced by the release loop below,
      // once the tick is old enough that everything around it has arrived too.
      pendingRef.current.push(tick);
      draw(tick);
    };

    /*
     * The relay's snapshot — what the market did before we arrived.
     *
     * **It is drawn, and in the tournament it is not played.** The engine's
     * clock runs on `tick.t`, so handing it three minutes of history advanced
     * the schedule by three minutes: the tournament opened in round three at
     * 3000x, measured on the deployed relay, because 30 s of warm-up plus two
     * rounds and two breaks is exactly the 180 s snapshot. Worse, it put the
     * player out of step with the referee, which replays its own sixteen-minute
     * tape and had therefore already finished the tournament before the first
     * decision arrived — scoring a session that reached round ten with nobody
     * in it. That is where the collected coins went: the browser's number was
     * the player's, the total that replaced it was the server's.
     *
     * Practice used to be the exception, on a principled reading: it has no
     * referee to agree with, and its single round is unlimited, so history
     * there only satisfied the 120 s warm-up and left the player in the round
     * they would have been in anyway. That warm-up is gone — practice runs a
     * schedule too, and the five seconds that remain are the countdown the
     * player is shown before round one, in both modes. Priming the engine
     * with three minutes of history would satisfy them instantly and skip the
     * count, so practice now takes the tournament's path: history is drawn and
     * not played, and the count starts on the first live tick.
     */
    const primeEngine = false;
    const onHistory = (ticks: Tick[]) => {
      for (const tick of ticks) {
        if (primeEngine) pendingRef.current.push(tick);
        draw(tick);
      }
    };

    const attach = (feed: PriceFeed) => {
      if (cancelled) return;
      dispose = feed.subscribe(onTick);
    };

    const shoot = film();
    if (shoot?.tape) {
      // Development only (`film.ts`): a recorded stretch, the quotes before `from` drawn as history and the rest
      // released in real time, as the relay would send them.
      const tape = shoot.tape;
      seedFilm();
      setFeedStatus('connecting');
      let timer = 0;
      void fetch(tape.url).then((r) => r.json()).then((d: { ticks: [number, number][] }) => {
        if (cancelled) return;
        let i = 0;
        const hist: Tick[] = [];
        while (i < d.ticks.length && d.ticks[i]![0] < tape.from) { hist.push({ t: d.ticks[i]![0], px: d.ticks[i]![1] }); i++; }
        onHistory(hist);
        setFeedStatus('live');
        const start = performance.now();
        attach({
          subscribe(cb) {
            timer = window.setInterval(() => {
              const now = tape.from + (performance.now() - start);
              while (i < d.ticks.length && d.ticks[i]![0] <= now) { cb({ t: d.ticks[i]![0], px: d.ticks[i]![1] }); i++; }
            }, 20);
            return () => clearInterval(timer);
          },
        });
      });
    } else if (mode.kind === 'relay') {
      const link = createRelayFeed({
          url: mode.url,
          coin,
          src: parseFeedSource(),
          onStatus: (st) => {
            downSince.current = st === 'reconnecting' ? (downSince.current ?? Date.now()) : null;
            setFeedStatus(st);
            /*
             * `hello` goes when the socket is actually open, not when the feed
             * is created. Sent at creation it was dropped silently — the
             * socket opens asynchronously and `send` discards what it cannot
             * write — so no session was ever opened and nothing was scored.
             * Only an end-to-end run showed it.
             *
             * A reconnect says hello again and gets a *new* session. That is
             * correct rather than convenient: decisions made while the socket
             * was down were never committed, so the old session is not
             * resumable. What should follow is voiding the round, which is the
             * rule the game already has for a feed outage.
             */
            if (st === 'live' && gameMode === 'tournament') {
              seqRef.current = 0;
              // The token is fetched rather than read, because it may need
              // refreshing first. `hello` therefore goes one turn late, which
              // is harmless: no decision can be made before the warm-up ends.
              void accessToken().then((token) => {
                // The mode goes with it: only a tournament costs anything,
                // and the relay cannot tell from the socket alone.
                // The invite this browser arrived with rides along, so the
                // relay can attribute a friend at the first run they play.
                const invite = storedInvite();
                link.send({
                  // This bundle fills COIN RUN opens after the rules' delay.
                  type: 'hello', mode: gameMode, fill: 1,
                  ...(token ? { token } : {}),
                  ...(invite ? { invite } : {}),
                });
              });
            }
          },
          // The relay's own upstream is a different failure from our socket:
          // ours dropping is a reconnect, the exchange going quiet behind a
          // healthy relay is a feed outage and may void a round.
          onUpstream: (up) => {
            downSince.current = up ? null : (downSince.current ?? Date.now());
            setFeedStatus(up ? 'live' : 'reconnecting');
          },
          /*
           * The relay refused the room outright, so there is nothing to wait
           * for and nothing to reconnect to.
           *
           * Said out loud, because the alternative is what this replaced: a
           * chart that never draws and never explains itself. Fixing the
           * retry loop only removed the *noise* — a dead panel reading
           * `BTC ENDED` with no sentence anywhere is still the player being
           * left to guess.
           */
          onRefused: (reason) => setError(`${reason} — check the link.`),
          onSession: (id) => { sessionRef.current = id; },
          // Counted, not swallowed: the engine here already acted, so a
          // decision the relay refused means the two will disagree.
          onAck: (seq, ok, reason) => {
            if (ok) return;
            setUnrecorded((n) => n + 1);
            // An open the ledger refused at the door: undo it in the corner.
            if (moneyRef.current && openSeqs.current.has(seq)) {
              aheadRefused();
              setRefusal(reason ?? 'not accepted');
            }
          },
          onRules: (r) => {
            // The relay's ledger plays by these from now on; so does this engine.
            Object.assign(cfgRef.current, {
              STAKE: r.stakeMin, STAKE_CHOICES: r.stakes, STAKE_RANGE: [r.stakeMin, r.stakeMax],
              LEVERAGE_CHOICES: r.leverages,
              LEVERAGE_BY_ROUND: [r.defaultLeverage], PAYOUT_CAP: r.payoutCap,
              // A relay from before the delay sends none and fills on the press.
              ENTRY_FILL_DELAY_MS: r.entryFillMs,
            });
            const st = gameRef.current.state();
            // The current stake if the rules allow it — $20 on arrival — else the smallest.
            gameRef.current.dispatch({ kind: 'stake', stake: stakeAllowed(cfgRef.current, st.stake) ? st.stake : r.stakeMin });
            gameRef.current.dispatch({ kind: 'leverage', lev: r.leverages.includes(st.leverage) ? st.leverage : r.defaultLeverage });
            setRulesSeen((n) => n + 1);
            publish(true);
          },
          onPaused: (p) => setTradingPaused(p),
          onLedger: (u) => {
            setLedgerReady(true);
            fromLedger(u, u.event?.kind ?? null);
            if (u.event?.kind === 'refused') setRefusal(u.event.reason ?? 'not accepted');
          },
          // A refused start means the referee opens round one on a different
          // tick from this engine, which is the same disagreement a refused
          // decision is, so it is counted the same way.
          onStart: (ok) => { if (!ok) setUnrecorded((n) => n + 1); },
          /*
           * Proof that the link is alive, independent of whether the market
           * moved. Only a relay can give this, so only a relay sets the ref —
           * left at 0 it means "no beat to listen for" and the warning falls
           * back to guessing from price silence.
           */
          onAlive: () => { lastLinkWall.current = Date.now(); },
          onHistory,
          // Said out loud while it is happening. A run the relay will not
          // score is not a smaller score, and the player has to know before
          // they spend thirteen minutes on it.
          onEntry: (_ok, reason) => setUnpaid(reason || 'this run will not count'),
        });
      linkRef.current = link;
      attach(link);
    } else if (mode.kind === 'live') {
      attach(
        createLiveFeed({
          coin,
          onStatus: (st) => {
            // A dropped socket is unambiguous, unlike silence in the ticks.
            downSince.current = st === 'reconnecting' ? (downSince.current ?? Date.now()) : null;
            setFeedStatus(st);
          },
        }),
      );
    } else {
      setFeedStatus('connecting');
      fetch(`/data/${mode.file}`)
        .then((r) => {
          if (!r.ok) throw new Error(`tape ${mode.file} not found (${r.status})`);
          return r.json() as Promise<Tape>;
        })
        .then((tape) => {
          if (cancelled) return;
          setTapeMeta(tape.meta);
          setFeedStatus('live');
          attach(
            createReplayFeed(tape, {
              speed: mode.speed,
              startAtSec: mode.startAtSec,
              onEnd: () => setFeedStatus('ended'),
            }),
          );
        })
        .catch((e: Error) => !cancelled && setError(e.message));
    }

    return () => {
      cancelled = true;
      dispose?.();
    };
    // publish is stable (useCallback with no deps) — no resubscription happens.
  }, [publish, coin, mode.kind,
      mode.kind === 'relay' ? mode.url : '',
      mode.kind === 'replay' ? mode.file : '',
      mode.kind === 'replay' ? mode.speed : 0, mode.kind === 'replay' ? mode.startAtSec : 0]);

  /**
   * Outage watchdog.
   *
   * Voiding a round is a punishment, so it must rest on evidence that cannot
   * lie. There are two such signals, and both are here:
   *
   *   1. The socket reported a drop and did not recover within FEED_GAP_VOID_MS.
   *   2. A hole between tick timestamps — checked by the engine itself on
   *      tick.t, immune to tab throttling and to the wall clock alike.
   *
   * Wall-clock silence is deliberately NOT one of them. Browsers suspend
   * background tabs, and on waking "no ticks for 40 seconds" means we slept,
   * not that the feed died. Such silence now only raises a warning in the UI;
   * if a real gap in the data was behind it, signal 2 catches it as soon as
   * the price comes back.
   */
  /**
   * Releases ticks into the engine once the game edge has reached them.
   *
   * On an interval and not on animation frames, for the reason publication is:
   * requestAnimationFrame stops dead in a background tab, and a position left
   * open there still has to be liquidated. An interval is merely throttled, so
   * the ticks arrive in larger batches — in order, with their true timestamps,
   * so the engine cannot tell the difference.
   */
  useEffect(() => {
    // 16 ms, not 30: the chart computes the same edge on every animation
    // frame, so a slower release loop leaves the picture systematically ahead
    // of the engine by up to a whole interval.
    const STEP = 16;
    const id = setInterval(() => {
      const h = historyRef.current;
      if (!h.length) return;
      const nowPerf = performance.now();
      const newestT = h[h.length - 1].t;

      /*
       * The offset eases every frame toward a target sampled on arrival.
       *
       * It used to ease toward `newestT - nowPerf` computed here, every 16 ms.
       * Between messages `newestT` stands still while `nowPerf` does not, so
       * that number falls at exactly 1 ms per ms and the offset chased it down
       * — which slowed the right edge, since the edge advances at
       * `1 + (target - offset) / CLOCK_TRACK_MS`. Measured on 401 live ticks
       * the scroll ran at 0.66 to 1.10 of real time and spent 6.1% of frames
       * below 0.9, in runs that lined up with the gaps in the feed. Reported
       * as the price sometimes dragging and then recovering.
       *
       * Sampling the target when a message actually lands fixes it: between
       * messages there is nothing to chase, so the edge advances at real time.
       * Same tapes, same tick stream: 0.95 to 1.02, nothing below 0.9.
       *
       * The easing stays per frame. Applying it once per arrival instead was
       * tried and is worse than either — a whole easing step lands inside one
       * frame, and a large one takes the edge *backwards* (measured -9x real
       * time), which redraws history.
       */
      offsetRef.current = trackClock(offsetRef.current, clockTargetRef.current, STEP);

      const edge = gameEdge(nowPerf, offsetRef.current, newestT);
      // The drawn frontier only ever advances; `onTick` will not add a point
      // behind it. Tracked here rather than in the chart because the chart is
      // memoised and may not be mounted, while this loop always runs.
      if (edge > maxEdgeRef.current) maxEdgeRef.current = edge;
      const p = pendingRef.current;
      let n = 0;
      while (n < p.length && p[n].t <= edge) n += 1;
      if (n === 0) return;
      /*
       * The first live tick fixes where round one opens: this tick's time
       * plus whatever is left of the count. Dispatched before the tick so the
       * engine cannot open the round on it, and sent to the relay so the
       * referee gates on the same instant. Sent once — a reconnect gets a
       * new session, and the round has opened by then anyway.
       */
      if (!startFixed.current) {
        startFixed.current = true;
        const left = cfg.COUNTDOWN_MS - (nowPerf - mountedAt.current);
        const at = p[0].t + Math.max(0, left);
        gameRef.current.dispatch({ kind: 'start', at });
        if (isTournament.current) linkRef.current?.send({ type: 'start', at });
      }
      for (let i = 0; i < n; i++) {
        gameRef.current.dispatch({ kind: 'tick', t: p[i].t, px: p[i].px });
      }
      p.splice(0, n);
      // Forced when the engine has something to announce. The 40 ms throttle
      // is right for the balance ticking over and wrong for a liquidation:
      // it delayed the sound and the flash by up to a frame and a half after
      // the event they mark.
      publish(gameRef.current.state().signals.some((x) => x.seq > lastSignal.current));
    }, STEP);
    return () => clearInterval(id);
  }, [publish]);

  useEffect(() => {
    const INTERVAL = 250;
    let lastCheck = Date.now();

    const wake = () => {
      lastCheck = Date.now();
      lastTickWall.current = Date.now();
      if (lastLinkWall.current !== 0) lastLinkWall.current = Date.now();
      rateRing.current.length = 0;
      setSilentMs(0);
      setWarning(null);
    };
    document.addEventListener('visibilitychange', wake);

    const id = setInterval(() => {
      const now = Date.now();
      const v = watchdogStep({
        now,
        lastCheck,
        intervalMs: INTERVAL,
        hidden: document.hidden,
        lastTickWall: lastTickWall.current,
        downSince: downSince.current,
        thresholdMs: CONFIG.FEED_GAP_VOID_MS,
      });
      lastCheck = now;

      if (v.resetClocks) {
        lastTickWall.current = now;
        if (lastLinkWall.current !== 0) lastLinkWall.current = now;
      }
      setSilentMs(v.silentMs);
      setWarning(feedWarning({
        priceSilentMs: v.silentMs,
        linkQuietMs: v.resetClocks || lastLinkWall.current === 0
          ? null
          : now - lastLinkWall.current,
        downMs: v.resetClocks || downSince.current === null
          ? null
          : now - downSince.current,
        priceThresholdMs: CONFIG.FEED_GAP_VOID_MS,
        linkThresholdMs: LINK_QUIET_MS,
      }));

      if (v.voidOutageMs !== null) {
        gameRef.current.dispatch({ kind: 'stall', ms: v.voidOutageMs, reason: 'socket' });
        publish(true);
      }

      if (v.resetClocks) weak.reset();
      setWeakLink(weak.weak(now));
    }, INTERVAL);

    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', wake);
    };
  }, [publish]);

  /** Ticks per second over recent observations — for the feed status line. */
  const tickRate = () => {
    const r = rateRing.current;
    if (r.length < 5) return 0;
    const span = (r[r.length - 1] - r[0]) / 1000;
    return span > 0 ? (r.length - 1) / span : 0;
  };

  /**
   * Stable state getter for the canvas. The chart paints from its own frame
   * loop, so it must read fresh state without being re-rendered for it.
   */
  const getState = useCallback(() => gameRef.current.state(), []);

  /**
   * Commit a decision to the relay, stamped with the tick the engine acted on.
   *
   * Not the edge, and not the wall clock: `state().now` is the last tick
   * released to the engine, and the server's scorer applies a decision after
   * every tick at or before its timestamp. Sending that exact value makes the
   * two land on the same tick by construction rather than by luck.
   */
  /*
   * Each coin that lands in a corner strikes, with the COIN RUN collection's
   * own sound, climbing across the burst and ending on its flourish.
   */
  /*
   * Scheduled at the throw, each strike at the instant its coin will arrive:
   * striking on the animation's finish was always an output latency late.
   */
  useEffect(() => onBurst((f, landAt) => {
    const snd = soundRef.current;
    if (!snd) return;
    const n = landAt.length;
    landAt.forEach((at, i) => {
      const p = n > 1 ? i / (n - 1) : 1;
      // LIQ is earned from a liquidation, so it lands as a small klaxon rather
      // than as a coin on a tray — the money and the coins sound apart.
      if (f.to === 'liq') snd.liqCoin(p, i, at);
      else snd.coin(p, i, at);
    });
    const last = landAt[n - 1]!;
    if (f.to === 'liq') snd.liqCoinsDone(last);
    else snd.coinsDone(last);
  }), []);

  /** Seqs of the opens sent, so a refused ack can be told from a refused stop. */
  const openSeqs = useRef(new Set<number>());
  const commit = useCallback((d: { kind: 'open'; dir: Dir; stake?: number; lev?: number } | { kind: 'stop' }) => {
    const link = linkRef.current;
    if (!link || !sessionRef.current) return;
    const seq = seqRef.current++;
    if (d.kind === 'open') openSeqs.current.add(seq);
    link.send({ ...d, type: 'decision', seq, t: gameRef.current.state().now });
  }, []);

  /**
   * Why COIN RUN will not take a stake right now, or null. The engine knows
   * nothing about the real balance — that is the relay's — so this is checked
   * here, against the corner's number, before the engine is asked at all.
   */
  const moneyBlock = (stakeUsd: number): string | null => {
    if (!money || freeRef.current || film()) return null;
    if (!session()) return 'sign in to trade';
    if (!ledgerReady) return 'connecting your balance…';
    if (tradingPaused) return 'trading is paused';
    const credit = purse().creditMicro ?? 0;
    return credit < stakeUsd * 1e6 ? 'deposit to trade' : null;
  };

  const open = useCallback((dir: Dir) => {
    soundRef.current!.resume();
    const before = gameRef.current.state();
    if (moneyBlock(before.stake)) return;
    gameRef.current.dispatch({ kind: 'open', dir });
    const after = gameRef.current.state();
    /*
     * Only an open the engine here actually took is sent. A press the engine
     * refused (cooldown, a position already open) would otherwise reach the
     * ledger, be refused there too, and undo some other trade in the corner.
     */
    if (after.position || after.pending) {
      freeTrade.current = freeRef.current;
      if (!freeTrade.current && !film()) commit(money ? { kind: 'open', dir, stake: before.stake, lev: before.leverage } : { kind: 'open', dir });
    }
    publish(true); // the response to a keypress has to be instant
  }, [publish, commit, money, ledgerReady]);
  const stop = useCallback(() => {
    soundRef.current!.resume();
    gameRef.current.dispatch({ kind: 'stop' });
    if (!freeTrade.current && !film()) commit({ kind: 'stop' });
    publish(true);
  }, [publish, commit]);
  /*
   * The header's two pickers: the stake and the leverage for the next entry.
   * The leverage opens on the config's default every time — 3000x, the
   * owner's "always" — and so does the stake, $20, since 17 Oct 2026.
   */
  const stakeChoices = cfg.STAKE_CHOICES;
  const stakeRange = cfg.STAKE_RANGE;
  const levChoices = cfg.LEVERAGE_CHOICES;
  /** `0` is FREE: the engine plays its smallest stake on paper and the ledger is never asked. */
  const pickStake = useCallback((v: number) => {
    const isFree = moneyRef.current && v === 0;
    freeRef.current = isFree;
    setFreeState(isFree);
    gameRef.current.dispatch({ kind: 'stake', stake: isFree ? (cfgRef.current.STAKE_RANGE?.[0] ?? 1) : v });
    publish(true);
  }, [publish]);
  // Development only (`film.ts`): the clock and the stake, for a script filming the screen.
  useEffect(() => {
    if (!film()) return;
    (window as unknown as { __perps?: object }).__perps = {
      now: () => gameRef.current.state().now,
      pickStake,
      state: () => { const st = gameRef.current.state(); return { stake: st.stake, phase: st.phase, position: !!st.position, pending: !!st.pending }; },
    };
  }, [pickStake]);
  /** The slider's detent click, `f` from 0 at the bottom stop to 1 at the top. */
  const stakeTick = useCallback((f: number) => { soundRef.current?.stakeTick(f); }, []);
  const pickLeverage = useCallback((v: number) => {
    gameRef.current.dispatch({ kind: 'leverage', lev: v });
    publish(true);
  }, [publish]);
  // Rebuilt each render: the choices can change when the operator's rules land.
  const picks = stakeChoices && (levChoices || stakeRange)
    ? {
      stakes: [...stakeChoices], levs: [...(levChoices ?? cfg.LEVERAGE_BY_ROUND ?? [])], pickStake, pickLeverage, stakeTick,
      range: stakeRange ? [stakeRange[0], stakeRange[1]] as const : null,
      // What MAX may pick: the balance in whole dollars, where there is one.
      held: money && purse().creditMicro !== null ? Math.floor((purse().creditMicro ?? 0) / 1e6) : null,
      /** COIN RUN offers FREE before its first dollar; whether it is the pick now. */
      free: money ? free : undefined,
    }
    : null;
  const tradeBlock = moneyBlock(state.stake);

  const restart = useCallback(() => {
    lastSignal.current = 0; // the event counter starts over as well
    saidBye.current = false;
    setFlash(null);
    // Ticks buffered before the reset belong to the finished session.
    pendingRef.current.length = 0;
    gameRef.current.dispatch({ kind: 'reset' });
    publish(true);
  }, [publish]);
  const finish = useCallback(() => {
    gameRef.current.dispatch({ kind: 'finish' });
    linkRef.current?.send({ type: 'bye' });
    publish(true);
  }, [publish]);
  /*
   * The two coin sounds, handed out narrowly rather than by exposing the whole
   * instrument. The summary drives them: it is the only screen that collects,
   * and it has no business being able to start the in-position tone.
   *
   * Nothing arms the audio here. The first touch anywhere already does that,
   * and the press that starts a collection is itself a touch.
   */
  const coinSound = useMemo(() => ({
    tick: (progress: number, index: number) => soundRef.current!.coin(progress, index),
    done: () => soundRef.current!.coinsDone(),
  }), []);

  /**
   * Leave, and say so.
   *
   * A dropped socket leaves a paid run resumable — a bad connection must not
   * cost a second dollar — so walking out has to be told apart from it, and
   * only the client knows which this is. Every way out we own goes through
   * here; the tab closing is covered best-effort elsewhere.
   *
   * The run is spent either way. Leaving costs the entry, which is the point:
   * otherwise a player could abandon any run that was going badly and try
   * again on the same dollar.
   */
  const leaveGame = useCallback((path = '/') => {
    linkRef.current?.send({ type: 'quit' });
    leaveTo(path);
  }, []);

  const toggleSound = useCallback(() => {
    const on = soundRef.current!.toggle();
    if (on) soundRef.current!.resume();
    setSoundOn(on);
  }, []);

  return {
    state,
    /** `performance.now()` when the screen appeared; the countdown runs from it. */
    mountedAt: mountedAt.current,
    history: historyRef,
    clockOffset: offsetRef,
    feedStatus,
    tapeMeta,
    error,
    soundOn,
    coin,
    silentMs,
    warning,
    /** Quotes arriving late or in bursts: the network, not the market. */
    weakLink,
    unpaid,
    leaveGame,
    flash,
    liqShot,
    clearLiqShot: () => setLiqShot(null),
    unrecorded,
    tickRate,
    getState,
    coinSound,
    /** The stake and leverage pickers, where the mode offers them. */
    picks,
    /** Real money: why a stake cannot be taken now, or null. */
    tradeBlock,
    money,
    refusal,
    open,
    stop,
    restart,
    finish,
    toggleSound,
  };
}
