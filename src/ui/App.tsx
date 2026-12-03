import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { wantMusic } from '../audio/music.ts';
import { candlesViewOf, isArenaPath, navigate, NAV_EVENT } from './nav.ts';
import { configFor, type GameMode } from '../engine/config.ts';
import { leverageText, shownLeverage } from '../engine/fees.ts';
import { ShareLiq, SharePlate } from './ShareLiq.tsx';
import { WinSparks } from './WinSparks.tsx';
import { Chart } from './Chart.tsx';
import { GridFloor } from './GridFloor.tsx';
import { Controls, Corners, Countdown, EventFlash, Header, Intermission, StakeSlider } from './parts.tsx';
import { Summary } from './Summary.tsx';
import { ARENA, Menu, arenaAllowed } from './Menu.tsx';
import { FlyPage } from './Fly.tsx';
import { parseFeedMode, parseGameCoin, parseGameMode, urlFor, sweepUrl, useGame, gameEdge } from './useGame.ts';
import { type MenuPage } from './pages.tsx';
import { signOut } from '../auth/supabase.ts';
import { FlyLayer } from './FlyLayer.tsx';
import { openDeposit } from './Deposit.tsx';
import { adoptInvite } from './invite.ts';

/*
 * Once, before anything reads the address. See `sweepUrl`: a switch that has
 * been removed should stop appearing in links, and the only way a link stops
 * carrying it is if we take it out.
 */
adoptInvite();
sweepUrl();
// FREE RUN's addresses are the one game's now (3 Nov 2026); the address says so.
if (location.pathname === '/free-run' || location.pathname === '/free-play') {
  history.replaceState(null, '', `/coin-run${location.search}${location.hash}`);
}

/*
 * The shooters, prototypes on the test deployment only: Margin Call, the team
 * match, built with VITE_MARGINCALL=1, and Trenches, the same engine as a
 * free-for-all with the real memes, built with VITE_TRENCHES=1. With neither
 * switch the import is unreachable and Vite emits no chunk, so production
 * carries none of it — three.js and the meme pictures included.
 */
const Shooter = ARENA ? lazy(() => import('../margincall/MarginCall.tsx')) : null;
/** CANDLES — 3 Nov 2026: its own chunk, fetched when its page is opened. */
const CandlesPage = lazy(() => import('./Candles.tsx'));
/** ARENA, FLASH PERPS player against player — 9 Nov 2026. */
const PerpsArenaPage = lazy(() => import('./PerpsArena.tsx'));
/** The title's own tab title, put back when the arena is left in place. */
const HOME_TITLE = isArenaPath(location.pathname) ? 'liq.fun — The Liquidation Arena' : document.title;

export function App() {
  const mode = useMemo(() => parseFeedMode(location.search), []);
  /*
   * The mode is state, and the menu hands over **without reloading**.
   *
   * It used to hand over by setting `location.search`, which is a navigation —
   * so the click that chose the mode belonged to a document being torn down,
   * and the new one opened with no user gesture to its name. A browser will
   * not start an AudioContext without one, so round one's gong never played:
   * measured on a fresh load, `navigator.userActivation.hasBeenActive` false
   * and zero oscillators created through the whole of round one. The player
   * had to touch something first, and there is nothing they need to touch.
   *
   * Keeping one document keeps the gesture. The URL still gets the mode, by
   * `pushState`, so a reload lands back in the game and the back button still
   * goes to the title screen — see the `popstate` handler in `Game`.
   */
  const [gameMode, setGameMode] = useState(() => parseGameMode());
  const start = useCallback((m: GameMode) => {
    history.pushState(null, '', urlFor(m));
    setGameMode(m);
  }, []);
  /*
   * The title and LIQ ARENA are one document — 29 Oct 2026: `navigate` (and the back button) swap them in place,
   * so the trip is instant and the music carries on. The arena's code is fetched while the title is up.
   */
  const [arena, setArena] = useState(() => isArenaPath(location.pathname));
  const [candles, setCandles] = useState(() => candlesViewOf(location.pathname));
  const [parena, setParena] = useState(() => location.pathname === '/arena');
  useEffect(() => {
    const onNav = () => {
      const a = isArenaPath(location.pathname);
      setArena(a);
      setCandles(candlesViewOf(location.pathname));
      setParena(location.pathname === '/arena');
      if (!a) { setGameMode(parseGameMode()); if (!parseGameMode()) document.title = HOME_TITLE; }
    };
    // Back is read after the game's own handler has had its say: with a run at risk it puts the game's address
    // back and asks, and the address read then keeps the game on screen.
    const onPop = () => setTimeout(onNav, 0);
    window.addEventListener(NAV_EVENT, onNav);
    window.addEventListener('popstate', onPop);
    return () => { window.removeEventListener(NAV_EVENT, onNav); window.removeEventListener('popstate', onPop); };
  }, []);
  useEffect(() => {
    if (!Shooter || arena || !arenaAllowed()) return;
    const id = setTimeout(() => { void import('../margincall/MarginCall.tsx'); }, 1500);
    return () => clearTimeout(id);
  }, [arena]);
  // The menus' music plays on the title and its hubs and fades out in a trading game (the arena's lobby asks
  // for it itself, and the fly's page never does).
  useEffect(() => { if (!arena && location.pathname !== '/fly') wantMusic(!gameMode && !parena && (!candles || candles === 'hub')); }, [gameMode, arena, candles, parena]);
  // Either switch brings in both modes: they are LIQ ARENA's two, one engine.
  if (Shooter && arena) {
    return <ArenaPage />;
  }
  if (parena) {
    return (
      <Suspense fallback={null}>
        <PerpsArenaPage relayUrl={mode.kind === 'relay' ? mode.url : 'wss://relay.liq.fun'} />
      </Suspense>
    );
  }
  if (candles) {
    return (
      <Suspense fallback={null}>
        <CandlesPage relayUrl={mode.kind === 'relay' ? mode.url : 'wss://relay.liq.fun'} view={candles} />
      </Suspense>
    );
  }
  // The fruit fly trading live: its own page, its own feed and no menu.
  if (location.pathname === '/fly') return <FlyPage relayUrl={mode.kind === 'relay' ? mode.url : 'wss://relay.liq.fun'} />;
  // The menu is a separate screen rather than an overlay: no feed, no engine.
  if (!gameMode) return <Menu onStart={start} />;
  return <Game mode={mode} gameMode={gameMode} coin={parseGameCoin()} />;
}

function Game({ mode, gameMode, coin }: {
  mode: ReturnType<typeof parseFeedMode>;
  gameMode: NonNullable<ReturnType<typeof parseGameMode>>;
  coin: ReturnType<typeof parseGameCoin>;
}) {
  const g = useGame(mode, gameMode, coin);
  // Neither FREE RUN nor COIN RUN has an ending worth a screen: should the
  // engine finish anyway (FREE RUN's six-hour round, a paper bank run dry), it
  // starts over rather than leaving dead buttons. FREE RUN's `Practice over`
  // recap came off on 17 Oct 2026, on the owner's call.
  useEffect(() => {
    if ((g.money || gameMode === 'practice') && g.state.phase === 'FINISHED') g.restart();
  }, [g.money, gameMode, g.state.phase, g.restart]);
  const st = g.state;
  /*
   * Share a liquidation — 20 Oct 2026, on the owner's call: the plate stands
   * where the stake slider is from the instant of the liquidation until the
   * cooldown ends, and the slider comes back with LONG and SHORT. The shot is
   * cleared by the next press, so a later close's cooldown cannot show it.
   */
  const [shareOpen, setShareOpen] = useState(false);
  const sharing = !!g.liqShot && !st.position && !st.pending && st.cooldownLeftMs > 0;
  const practice = gameMode === 'practice';


  // Hotkeys: ← / → to enter, space to stop.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      // Text fields (the replay start-second box) and sliders — native or built
      // (`role="slider"`, the stake controls) — claim the arrows for themselves.
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.isContentEditable || el.getAttribute('role') === 'slider')) return;
      if (e.key === 'ArrowLeft') { e.preventDefault(); g.open(1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); g.open(-1); }
      else if (e.code === 'Space') {
        // Focus may still sit on a button: without preventDefault space would
        // press it a second time.
        e.preventDefault();
        g.stop();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [g.open, g.stop]);

  /*
   * Perp pairs on Hyperliquid quote in USDC, so the badge names the pair the
   * player would look up rather than the bare coin.
   *
   * With `?src=pyth` it says so instead. Two sources for one asset look
   * identical on a chart and are not the same market — and the whole point of
   * running one is to compare them, which needs the screen to say which is on.
   */
  /*
   * Just the asset. The feed used to be named beside it, back when `?src=`
   * could select between four and two of them looked identical on a chart.
   * There is one, so naming it was a word that never varied — and the badge
   * beside it now carries the only thing that does.
   */
  /*
   * The bare ticker, `PUMP` — 13 Oct 2026, on the owner's call. It wore the
   * `$` sigil for a while; with the balance in the corner now written `$0.00`,
   * a second `$` on screen read as a price rather than a name. A replay names
   * a file rather than a token, so it keeps its own wording.
   */
  const feedLabel = mode.kind === 'replay' ? `replay ${mode.file}` : coin;

  /*
   * Leaving a tournament loses it, so leaving one is asked about.
   *
   * Only a finished run is a result — the balance carries across all ten
   * rounds, so a partial one is not a smaller score, it is not a score. That
   * rule predates the mark in the corner going home, and the two together made
   * a stray press cost thirteen minutes and every coin in them.
   *
   * Practice has nothing to lose and leaves at once. Warm-up too: no round has
   * started, so there is nothing yet to forfeit.
   */
  /*
   * Real money has no run to lose: every trade settles as it happens. What
   * leaving costs there is only an open position, which the relay closes at
   * the market — worth asking about, nothing else is.
   */
  const atRisk = g.money
    ? !!st.position || !!st.pending
    : !practice && st.phase !== 'FINISHED' && st.phase !== 'WARMUP';
  /*
   * Two ways out of a tournament and one warning between them.
   *
   * `leave` is the mark in the corner. `signout` is the menu item, which used
   * to sign the player out and leave them sitting in the round — a tournament
   * being played by nobody, with decisions still going to the relay under a
   * session that no longer has an owner. Signing out of a run in progress is
   * leaving it, so it asks the same question and then does both.
   */
  const [leaving, setLeaving] = useState<null | 'leave' | 'signout' | MenuPage>(null);
  /*
   * Every deliberate way out goes through `leaveGame`, which tells the relay
   * before it goes. A dropped socket leaves a paid run resumable so a bad
   * connection costs nothing extra; walking out spends it, and the two are
   * indistinguishable unless we say which this is.
   */
  const leave = () => (atRisk ? setLeaving('leave') : g.leaveGame());
  const quitSignedIn = () => { signOut(); g.leaveGame(); };
  const askSignOut = () => (atRisk ? setLeaving('signout') : signOut());
  /*
   * About, Terms and Privacy are destinations now, so reaching one from here
   * is leaving. Same question as the mark asks, because it costs the same
   * thing — and the page is remembered so `Leave anyway` lands on the one that
   * was asked for rather than on the title screen.
   */
  const askPage = (id: MenuPage) => (atRisk ? setLeaving(id) : g.leaveGame(`/${id}`));
  const isPage = (v: typeof leaving): v is MenuPage =>
    v === 'about' || v === 'terms' || v === 'privacy' || v === 'stats' || v === 'blog' || v === 'team' || v === 'leaderboard';

  /*
   * The browser's own dialog for the ways out we do not own — closing the tab,
   * the back button, typing an address. It is ugly and unstyleable and it is
   * the only thing that fires there; the overlay below covers the one exit
   * that is ours.
   */
  useEffect(() => {
    if (!atRisk) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [atRisk]);

  /*
   * The back button, which is now a `popstate` rather than an unload.
   *
   * `beforeunload` used to cover it, because the menu handed over by
   * navigating and going back was therefore leaving the page. It hands over in
   * one document now, so back has to be caught here — and that is an
   * improvement: a run in progress gets our own dialog instead of the
   * browser's unstyleable one.
   *
   * With nothing at risk it reloads, which is what leaving by the mark does:
   * the URL is already the title screen's, and a reload takes the engine, the
   * feed and the socket with it.
   */
  useEffect(() => {
    const onPop = () => {
      // Nothing at risk: the address is already the title's, and App swaps the screen in place.
      if (!atRisk) return;
      history.pushState(null, '', urlFor(gameMode));
      setLeaving('leave');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [atRisk, gameMode]);

  return (
    <div className="app">
      {/* Animated in both modes. It was practice-only while we found out
          whether the motion helped or distracted; it helps. */}
      <GridFloor animated />
      {/*
        * The round clock rides inside the readout now, as a ring around the
        * leverage, so it is passed in rather than drawn as a bar underneath.
        * Only the tournament has rounds to time.
        */}
      <Header
        st={st}
        flash={g.flash}
        picks={g.picks}
        paper={practice}
        clock={practice || g.money ? undefined : {
          getState: g.getState,
          clockOffset: g.clockOffset,
          history: g.history,
        }}
      />
      <Corners
        soundOn={g.soundOn}
        onToggleSound={g.toggleSound}
        onLeave={leave}
        onSignOut={askSignOut}
        onPage={askPage}
      />

      {leaving && (
        <div className="page-overlay">
          <div className="board leaving">
            <h2 className="board-title mono">
              {leaving === 'signout' ? 'sign out?' : 'leave?'}
            </h2>
            <p className="board-note">
              {g.money
                ? 'You have a position open. Leave now and it is closed at the market price.'
                : `A tournament only counts when it is finished. Walk out now and
              this run is lost — no coins, no place on the board, whatever it
              was worth.`}
              {leaving === 'signout'
                && ' Signing out ends it too: a run has to belong to somebody.'}
              {isPage(leaving)
                && ` The ${leaving} page is its own page, so opening it means going there.`}
            </p>
            <div className="leaving-row">
              <button className="btn leaving-stay" onClick={() => setLeaving(null)}>
                Keep playing
              </button>
              <button
                className="ghost"
                onClick={
                  leaving === 'signout' ? quitSignedIn
                    : isPage(leaving) ? () => g.leaveGame(`/${leaving}`)
                      : () => g.leaveGame()
                }
              >
                {leaving === 'signout' ? 'Sign out anyway' : 'Leave anyway'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="stage">
        {/*
          * The strips sit over the top of the chart rather than above it — 19 Oct
          * 2026, reported as the chart jumping down whenever *Weak connection*
          * came and went. In the flow every strip moved the chart by its own
          * height; over it, nothing moves.
          */}
        <div className="banners">
          {g.error && <div className="banner err">{g.error}</div>}
          {st.feedStalled && st.phase !== 'FINISHED' && (
            <div className="banner err">
              {st.phase === 'ROUND'
                ? 'Connection dropped. This round will not count.'
                : 'Connection dropped. No round starts without a price.'}
            </div>
          )}
          {g.unpaid && st.phase !== 'FINISHED' && (
            /*
             * The relay took the session but will not score it — today that means
             * no entry was paid for. Said while it is happening rather than left
             * to be discovered from a result that never appears.
             */
            <div className="banner err">This run will not count: {g.unpaid}.</div>
          )}
          {g.money && g.refusal && (
            /*
             * Real money: the relay's ledger did not take a trade the screen
             * showed. Said with the reason, and that the balance did not move —
             * the alternative is a position on screen and a balance that never
             * changed, with nothing to say why. Reported exactly that way.
             */
            <div className="banner err">The server did not take that trade ({g.refusal}). Your balance is unchanged.</div>
          )}
          {!g.money && g.unrecorded > 0 && st.phase !== 'FINISHED' && (
            /*
             * The engine here already acted on every press. A decision the relay
             * refused means the two will disagree at the end, so it is said out
             * loud — discovering it afterwards, from a score that does not match
             * what you played, would read as the game cheating you.
             */
            <div className="banner err">
              {g.unrecorded === 1 ? 'A move was' : `${g.unrecorded} moves were`} not
              recorded. This run will not count.
            </div>
          )}
          {!st.feedStalled && g.warning && st.phase !== 'FINISHED' && (
            /*
             * A soft warning. A round is never voided on this signal — see the
             * note in useGame.
             *
             * It used to read "No price update for 36s. Connection is open.",
             * which stated the reason not to worry and then worried: `bbo` fires
             * when the top of book changes, so no message means the price has not
             * moved and the position is correctly marked. Reported from a phone as
             * firing constantly, and it was telling the truth about a quiet market.
             *
             * Through a relay the warning now waits on the heartbeat, which either
             * arrives or does not, rather than on price silence, which means
             * nothing. See `feedWarning`.
             */
            <div className="banner warnbanner">
              {g.warning.kind === 'down'
                ? `Reconnecting — the feed has been down for ${(g.warning.ms / 1000).toFixed(0)}s.`
                : g.warning.kind === 'link'
                  ? `The feed has gone quiet for ${(g.warning.ms / 1000).toFixed(0)}s.`
                  : `No price update for ${(g.warning.ms / 1000).toFixed(0)}s. Connection is open.`}
            </div>
          )}
          {/*
            * The same yellow strip for a link that is up but poor — prices arriving
            * late or in bursts. Only when nothing worse is being said already.
            */}
          {!st.feedStalled && !g.warning && g.weakLink && st.phase !== 'FINISHED' && (
            <div className="banner warnbanner">
              Weak connection — prices are arriving late, so the chart may stutter.
            </div>
          )}
        </div>
        {/*
          * The off-canvas barrier marker, behind `?edgebar=1` while it is
          * being judged.
          *
          * It was gated on the aggregate room, which was a bench at the time.
          * The aggregate is now the main feed, and that gate would have put an
          * unjudged experiment in front of every player without anybody
          * deciding to — the hazard of tying a trial to a room rather than to
          * a switch of its own.
          */}
        <ShareLiq
          shot={shareOpen ? g.liqShot : null}
          onClose={() => { setShareOpen(false); g.clearLiqShot(); }}
          coin={`$${coin}`}
          lev={leverageText(shownLeverage(st.leverage, configFor(gameMode, g.coin).FEES))}
        />
        <Chart
          history={g.history}
          clockOffset={g.clockOffset}
          getState={g.getState}
          coin={coin}
          edgeBarrier={new URLSearchParams(location.search).get('edgebar') === '1'}
        />
      </div>
      <Controls
        dock={g.picks?.range ? (
          <>
            <StakeSlider st={st} picks={g.picks} hide={sharing} />
            {sharing && <SharePlate win={g.liqShot?.kind === 'win'} onOpen={() => setShareOpen(true)} />}
          </>
        ) : undefined}
        st={st}
        feedStatus={g.feedStatus}
        silentMs={g.silentMs}
        feedLabel={feedLabel}
        onOpen={g.open}
        onStop={g.stop}
        tradeBlock={g.tradeBlock}
        onDeposit={openDeposit}
        edgeNow={() => {
          const h = g.history.current;
          return gameEdge(performance.now(), g.clockOffset.current, h.length ? h[h.length - 1].t : st.now);
        }}
      />
      <FlyLayer />

      {g.flash && <EventFlash key={g.flash.seq} event={g.flash} />}
      {g.flash?.kind === 'win' && <WinSparks key={`s${g.flash.seq}`} />}

      {/*
        * A 5-4-3-2-1 before round one, in both modes — 8 Sep 2026.
        *
        * The warm-up panel came off on 7 Sep, when `WARMUP_S_SCHEDULED` was 0
        * and the panel only ever covered the gap before the first live tick.
        * What was left in that gap was the chart's `waiting for a price…`, and
        * that is what this replaces. The count runs on the wall clock from
        * the moment this screen mounts, and round one is gated on `startAt`,
        * which `useGame` fixes from the same clock at the first live tick and
        * tells the relay — so the referee opens the round on the same tick.
        * See `Countdown` in `parts.tsx`.
        *
        * `WARMUP` is only ever the first instant of a session — `fresh()` sets
        * it and nothing returns to it. The re-warm debt after an outage is a
        * different thing and is still reported in the intermission panel.
        */}
      <Countdown st={st} since={g.mountedAt} ms={configFor(gameMode, g.coin).COUNTDOWN_MS} coin={g.coin}
        lev={shownLeverage(st.leverage, configFor(gameMode, g.coin).FEES)} />
      {st.phase === 'INTERMISSION' && <Intermission st={st} />}
      {/* Only the ten-round ladder has a summary; the other two start over. */}
      {st.phase === 'FINISHED' && !g.money && !practice && <Summary st={st} coinSound={g.coinSound} />}
    </div>
  );
}

/*
 * LIQ ARENA: the lobby, with its two modes as tabs. Switching a tab swaps the
 * game in place and pushes its path, so Back walks between the modes and a
 * reload lands on the one that was open.
 */
function ArenaPage() {
  const fromPath = () => (location.pathname === '/trenches' ? 'trenches' : 'margincall') as 'trenches' | 'margincall';
  const [game, setGame] = useState(fromPath);
  useEffect(() => {
    const onPop = () => {
      // Leaving the arena is App's to handle, in place.
      if (isArenaPath(location.pathname)) setGame(fromPath());
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const onMode = useCallback((g: 'trenches' | 'margincall') => {
    history.pushState(null, '', g === 'trenches' ? '/trenches' : '/margin-call');
    setGame(g);
  }, []);
  // The title's LIQ ARENA door opens on the mode played last.
  useEffect(() => { try { localStorage.setItem('liq.arenaMode', game); } catch { /* private window */ } }, [game]);
  if (!Shooter) return null;
  // A phone or a tablet is not let in: the arena is played with a keyboard and a mouse.
  if (!arenaAllowed()) return <ArenaGate />;
  return <Suspense fallback={null}><Shooter game={game} onMode={onMode} onHome={() => navigate('/')} /></Suspense>;
}

/**
 * What a phone or tablet sees at an arena address — 29 Oct 2026, after a reference the owner sent: a card
 * that says where the arena is played, and on a phone the game that is played here, FLASH PERPS.
 */
function ArenaGate() {
  return (
    <div className="arena-gate">
      <section className="arena-gate-card">
        <p className="arena-gate-tag mono">LIQ ARENA</p>
        <h1 className="arena-gate-head mono">The arena is<br />on desktop.</h1>
        <p className="arena-gate-text">A keyboard and a mouse are required. Open liq.fun on a computer to play.</p>
        <p className="arena-gate-hint">On your phone, trade FLASH PERPS: $PUMP at 10,000x, real price, real time.</p>
        <nav className="arena-gate-links mono">
          <a className="primary" href="/free-run">Flash perps · free run <span aria-hidden="true">↗</span></a>
          <a href="/coin-run">Flash perps · coin run <span aria-hidden="true">↗</span></a>
          <a href="/">Back to liq.fun <span aria-hidden="true">↗</span></a>
        </nav>
      </section>
    </div>
  );
}
