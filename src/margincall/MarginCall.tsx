/**
 * Margin Call — a first-person team shooter for liq.fun, a prototype on the
 * test site only (`VITE_MARGINCALL=1`).
 *
 * LONGS against SHORTS, seven a side with bots, on an exchange floor at night.
 * First side to 75 liquidations, or the most at ten minutes. Points are shown
 * and not saved. The simulation is deterministic and every step's input is
 * kept (`window.__margincall` at the end), which is what a relay would replay
 * to check a score before anything is ever awarded for it.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createSound, setSoundEnabled, soundEnabled } from '../audio/sound.ts';
import { wantMusic } from '../audio/music.ts';
import { AccountMenu } from '../ui/AccountMenu.tsx';
import { LiqCount } from '../ui/parts.tsx';
import { arenaEarned, arenaSettled, purse, refreshPurse, watchPurse } from '../ui/purse.ts';
import { session, watchSession } from '../auth/supabase.ts';
import { shortAddress } from '../auth/address.ts';
import { openDeposit } from '../ui/Deposit.tsx';
import { quantize } from './inputlog.ts';
import { runStream, startRun, type RunResult, type RunTicket } from './arenaRun.ts';
import { Logo } from '../ui/Logo.tsx';
import { GridFloor } from '../ui/GridFloor.tsx';
import { SKINS, type SkinId } from '../trenches/sim.ts';
import { ALLY_COLOUR, ARENA_RUN, BLASTERS, FFA, ENEMY_COLOUR, MC, MONEY_ROOM, SLOTS, TEAM_COLOUR, TEAM_NAME, WEAPON_LIST, WEAPONS, isMeme, type GunId, type MemeId, type Slot, type Weapon, type WeaponId } from './data.ts';
import {
  canSee, createSim, eyeY, foes, NO_INPUT, pointsOf, slotOf, spreadOf, standings, step,
  type Actor, type Input, type Sim, type SimEvent,
} from './sim.ts';
import { createView, type Settings } from './view.ts';
import { createArmory, type Armory } from './armory.ts';
import { loadMan, manModel } from './man.ts';
import * as sfx from './audio.ts';
import { SettingsModal, type Prefs } from './Settings.tsx';
import { actionsOf, firstLabel, loadBindings, moveLabel, saveBindings, type Action, type Bindings } from './keys.ts';
import './margincall.css';

const touch = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
/**
 * Development only: run without pointer lock, for an automated browser that
 * cannot take one — the desktop app's own browser pane, which says `Claude/`
 * in its user agent, and nothing else. In a person's Safari the flag left the
 * game playing on a free cursor, which reached the window's left edge and
 * opened Safari's sidebar (reported twice); there it is ignored now.
 */
/**
 * The match starts on the deploy press, with no `Click to play` card — 31 Oct
 * 2026, asked for. A browser lets a page take the pointer only inside a user
 * gesture (Safari strictly inside the handler), and the canvas does not exist
 * yet at that moment, so the lock is taken on the page itself in the press;
 * the match counts any lock as playing, and its mouse listeners sit on the
 * window, where a locked pointer's events land. A refused lock falls back to a
 * quiet hint, and a click on the match takes it as before.
 */
const grabPointer = () => {
  if (touch || unlocked || document.pointerLockElement) return;
  try {
    const p = document.documentElement.requestPointerLock() as unknown as Promise<void> | undefined;
    p?.catch?.(() => undefined);
  } catch { /* refused: the hint and a click cover it */ }
};

const unlocked = import.meta.env.DEV && new URLSearchParams(location.search).has('unlock') && /\bClaude\//.test(navigator.userAgent);
/** A test switch (`?dummies`): bots stand still and hold their fire, to try a gun on. */
const dummies = new URLSearchParams(location.search).has('dummies');
/** Which game this screen is: the team match, or Trenches, the memes' free-for-all. */
export type Game = 'margincall' | 'trenches';

type Loadout = { team: 0 | 1; skin: SkinId | MemeId; weapon: WeaponId };
/** `paid` is a COIN RUN's settlement: the relay's replay and the LIQ it minted. */
type Result = { sim: Sim; paid?: Promise<RunResult> };

function load<T>(game: Game, k: string, fallback: T): T {
  try {
    const v = localStorage.getItem(`liq.${game}.${k}`);
    if (v) return { ...fallback, ...JSON.parse(v) };
  } catch { /* private mode */ }
  return fallback;
}
function save(game: Game, k: string, v: unknown) {
  try { localStorage.setItem(`liq.${game}.${k}`, JSON.stringify(v)); } catch { /* private mode */ }
}

const ME = '#7df0ce';
const INK = '#f4ece6';
/** The player's name in a match, which the simulation leaves as `You`. */
const me0Name = (sim: Sim, name: string) => { sim.actors[0]!.name = name; };
/** A gun's name, class and line: both games fight with blasters. */
const dress = (id: GunId) => BLASTERS[id];

/** Test dollars, kept in cents: `$12.34`, and signed `+$0.80` / `−$1.00`. */
const usd = (c: number) => `${c < 0 ? '−' : ''}$${(Math.abs(c) / 100).toFixed(2)}`;
const signed = (c: number) => (c >= 0 ? '+' : '') + usd(c);
/**
 * What a match is played for: free, COIN RUN (a dollar in, LIQ for kills —
 * `ARENA_RUN`, 2 Nov 2026), or Trenches' `$1 a kill` test room, reached only by
 * `?money` since the real COIN RUN took its place on the switch.
 */
type Room = 'free' | 'coin' | 'money';

/** Kill feed rows outlive a match's effect (a rematch keeps the last ones on screen), so their keys never restart. */
let feedSerial = 0;

/*
 * LIQ ARENA is the lobby itself — 28 Oct 2026, on the owner's call: the title's
 * LIQ ARENA door lands here, and the two modes are tabs in the lobby's head
 * where the game's name was. `onMode` switches in place; without it a tab is
 * a plain navigation.
 */
export default function MarginCall({ game = 'margincall', onMode, onHome }: { game?: Game; onMode?: (g: Game) => void; onHome?: () => void }) {
  // Home in place when App can take us there, an ordinary link otherwise.
  const home = (e: React.MouseEvent) => { if (onHome && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) { e.preventDefault(); onHome(); } };
  const ffa = game === 'trenches';
  const [phase, setPhase] = useState<'menu' | 'loading' | 'play' | 'over'>('menu');
  /*
   * One lobby for both modes: a tab switches `game` without remounting, so the
   * page stays put and only the mode's panel changes. Each mode keeps its own
   * side or character, and the gun follows the player across the switch.
   */
  const loadFor = (g: Game): Loadout => {
    const f = g === 'trenches';
    const l = load(g, 'loadout', { team: 0, skin: f ? 'rebel' : 'frog', weapon: 'hodl' } as Loadout);
    // A stored pick from the other game is not a character in this one.
    if (f !== isMeme(l.skin) || (!f && !SKINS.some((k) => k.id === l.skin))) l.skin = f ? 'rebel' : 'frog';
    return l;
  };
  const [loadouts, setLoadouts] = useState<Record<Game, Loadout>>(() => ({ margincall: loadFor('margincall'), trenches: loadFor('trenches') }));
  const loadout = loadouts[game];
  const setLoadout = useCallback((l: Loadout) => setLoadouts((m) => ({ ...m, [game]: l })), [game]);
  const lastGame = useRef(game);
  useEffect(() => {
    if (lastGame.current === game) return;
    const weapon = loadouts[lastGame.current].weapon;
    lastGame.current = game;
    setLoadouts((m) => ({ ...m, [game]: { ...m[game], weapon } }));
  }, [game, loadouts]);
  const [prefs, setPrefs] = useState<Prefs>(() => load('margincall', 'prefs', { sens: 1, hfov: 100, quality: touch ? 'low' : 'high' } as Prefs));
  const [result, setResult] = useState<Result | null>(null);
  const [round, setRound] = useState(0);
  // Trenches' room: free, or the money test room. Remembered; the team match has only the free one.
  // `?money` on the address opens it directly, and is remembered like a press.
  const [room, setRoomState] = useState<Room>(() => {
    if (new URLSearchParams(location.search).has('money')) { save('trenches', 'room', { r: 'money' }); return 'money'; }
    return load('trenches', 'room', { r: 'free' as Room }).r;
  });
  const setRoom = useCallback((r: Room) => { setRoomState(r); save('trenches', 'room', { r }); }, []);
  const money = ffa && room === 'money';
  const coin = room === 'coin';
  /*
   * A COIN RUN's ticket from the relay: `wait` while it is being paid for,
   * then the seed and side it dealt. A refusal sends the player back to the
   * lobby with the relay's reason.
   */
  const [ticket, setTicket] = useState<RunTicket | 'wait' | null>(null);
  const [runError, setRunError] = useState<string | null>(null);

  useEffect(() => { document.title = ffa ? 'Trenches — LIQ ARENA' : 'Longs vs Shorts — LIQ ARENA'; }, [ffa]);
  useEffect(() => { save('margincall', 'loadout', loadouts.margincall); save('trenches', 'loadout', loadouts.trenches); }, [loadouts]);
  useEffect(() => save('margincall', 'prefs', prefs), [prefs]);
  // The controls, shared by both modes and changed in the settings window.
  const [bindings, setBindingsState] = useState<Bindings>(loadBindings);
  const setBindings = useCallback((b: Bindings) => { setBindingsState(b); saveBindings(b); }, []);

  /*
   * Sides are dealt, not chosen — 1 Nov 2026, on the owner's call: the team
   * match fills both sides itself, so the press deals the player one at random
   * and the loading card says which. Then the loading card, before the match.
   */
  const deploy = useCallback(() => {
    sfx.unlock();
    grabPointer();
    setRunError(null);
    if (coin) {
      // The relay takes the dollar and deals the seed and the side.
      setTicket('wait');
      void startRun(ffa ? 'ffa' : 'tdm', loadout.skin, loadout.weapon).then((r) => {
        void refreshPurse({ force: true });
        if (!r.ok) {
          setTicket(null);
          setRunError(r.reason);
          setPhase('menu');
          if (document.pointerLockElement) document.exitPointerLock();
          return;
        }
        setLoadouts((m) => ({ ...m, [game]: { ...m[game], team: r.ticket.team } }));
        setTicket(r.ticket);
      });
    } else {
      setTicket(null);
      if (!ffa) setLoadouts((m) => ({ ...m, margincall: { ...m.margincall, team: (Math.random() < 0.5 ? 0 : 1) as 0 | 1 } }));
    }
    setRound((r) => r + 1);
    setPhase('loading');
  }, [ffa, coin, game, loadout.skin, loadout.weapon]);

  return (
    <div className="mc-root">
      {phase === 'menu' && (
        <Loadout ffa={ffa} loadout={loadout} setLoadout={setLoadout} prefs={prefs} setPrefs={setPrefs} bindings={bindings} setBindings={setBindings} onDeploy={deploy} onMode={onMode} room={room} setRoom={setRoom} home={home} error={runError} />
      )}
      {phase === 'loading' && (
        <MatchLoading ffa={ffa} money={money} coin={coin} team={loadout.team} waiting={ticket === 'wait'} onReady={() => setPhase('play')} />
      )}
      {phase === 'play' && (
        <Match
          key={round} ffa={ffa} money={money} ticket={coin && ticket !== 'wait' ? ticket : null} loadout={loadout} prefs={prefs} setPrefs={setPrefs} bindings={bindings} setBindings={setBindings}
          onOver={(r) => { setResult(r); setPhase('over'); }}
          onQuit={() => setPhase('menu')}
        />
      )}
      {phase === 'over' && result && <Over result={result} onAgain={deploy} onMenu={() => setPhase('menu')} home={home} />}
    </div>
  );
}

// ---- The loadout screen -----------------------------------------------------

/** Hits to liquidate from full health, to the body inside a gun's damage range. */
const hitsToKill = (w: Weapon) => Math.ceil(MC.HP / (w.dmg * (w.pellets ?? 1)));

/** Shots held to overheat, counting what a slow gun sheds between its shots. */
const shotsToLock = (w: Weapon): number => {
  if (!w.heat) return w.mag;
  const gap = 60 / w.rpm, cool = Math.max(0, gap - w.heat.delay) * w.heat.cool;
  let heat = 0, n = 0;
  while (heat < 1 && n < 999) { heat += w.heat.shot; n++; if (heat < 1) heat = Math.max(0, heat - cool); }
  return n;
};

/*
 * The gun's numbers under it — 30 Oct 2026, asked for as "beautiful and stylish": the name in the side's colour and
 * its class, its line, then four readings as ten lit segments each, scaled across the four guns so a glance compares
 * them — damage as hits to liquidate, fire rate, range (on a log scale: 13 m to 200 m), mobility — and the heat.
 */
const GUN_STATS: { label: string; bar: (w: Weapon) => number; value: (w: Weapon) => string }[] = [
  { label: 'Damage', bar: (w) => 1 / hitsToKill(w), value: (w) => { const h = hitsToKill(w); return `${h} ${w.pellets ? (h === 1 ? 'shot' : 'shots') : h === 1 ? 'hit' : 'hits'}`; } },
  { label: 'Fire rate', bar: (w) => w.rpm / 920, value: (w) => `${w.rpm} rpm` },
  { label: 'Range', bar: (w) => Math.log(w.range) / Math.log(200), value: (w) => `${w.range} m` },
  { label: 'Mobility', bar: (w) => (w.speed - 0.82) / 0.3, value: (w) => `${Math.round(w.speed * 100)}%` },
];

function GunStats({ id }: { id: GunId }) {
  const w = WEAPONS[id], d = dress(id);
  return (
    <div className="al-stats" key={id}>
      <div className="al-stats-head">
        <b className="al-stats-name">{d.name}</b>
        <span className="mono">{d.cls}</span>
      </div>
      <p className="al-stats-blurb">{d.blurb}</p>
      <div className="al-stats-grid">
        {GUN_STATS.map((st) => {
          const lit = Math.max(1, Math.min(10, Math.round(st.bar(w) * 10)));
          return (
            <div className="al-stat" key={st.label}>
              <span className="al-stat-label mono">{st.label}</span>
              <span className="al-stat-bar" aria-hidden="true">
                {Array.from({ length: 10 }, (_, i) => <i key={i} className={i < lit ? 'on' : ''} style={{ animationDelay: `${i * 22}ms` }} />)}
              </span>
              <span className="al-stat-value mono">{st.value(w)}</span>
            </div>
          );
        })}
      </div>
      {w.heat && (
        <p className="al-stats-heat mono">
          Overheats after <b>{shotsToLock(w)}</b> shots · locked <b>{w.heat.lock} s</b>
        </p>
      )}
    </div>
  );
}

/**
 * The lobby, one column in the order a player decides — 29 Oct 2026, on the owner's call, after the
 * karenwarfare-style three columns read as cluttered. The site's own header (LIQ on the left, the balance
 * and the menu on the right) with the mode switch between them; the mode's rules in a line; its one choice
 * (the side, in Longs vs Shorts); the gun in its window and the four guns under it; and what the match is
 * played for — Free run, Coin run, Tournament — beside the one button that starts it. Settings, full
 * screen and the keys sit behind the gear.
 */
function Loadout({ ffa, loadout, setLoadout, prefs, setPrefs, bindings, setBindings, onDeploy, onMode, room, setRoom, home, error }: {
  ffa: boolean; loadout: Loadout; setLoadout: (l: Loadout) => void; prefs: Prefs; setPrefs: (p: Prefs) => void;
  bindings: Bindings; setBindings: (b: Bindings) => void; onDeploy: () => void;
  onMode?: (g: Game) => void; room: Room; setRoom: (r: Room) => void; home: (e: React.MouseEvent) => void;
  error: string | null;
}) {
  const money = ffa && room === 'money';
  const mode = (g: Game) => {
    if ((g === 'trenches') === ffa) return;
    if (onMode) onMode(g);
    else location.assign(g === 'trenches' ? '/trenches' : '/margin-call');
  };
  const canvas = useRef<HTMLCanvasElement>(null);
  const armory = useRef<Armory | null>(null);
  useEffect(() => {
    armory.current = createArmory(canvas.current!);
    return () => { armory.current?.dispose(); armory.current = null; };
  }, []);
  // The corners read the purse the title reads; ask for it once here too. The lobby is a menu: it has the music.
  useEffect(() => { void refreshPurse(); wantMusic(true); }, []);
  const [soundOn, setSoundOn] = useState(soundEnabled);
  // The figures are a model to fetch; the match waits for it (1.5 MB, once).
  const [ready, setReady] = useState(!!manModel());
  useEffect(() => {
    if (manModel()) return;
    let live = true;
    loadMan().catch(() => null).finally(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [ffa]);
  const [settings, setSettings] = useState(false);
  const inspect: GunId = loadout.weapon;
  const accent = '#ff6f86';
  useEffect(() => {
    armory.current?.show(inspect, ffa ? BLASTERS[inspect].colour : accent, accent);
  }, [inspect, loadout.team, accent, ffa]);
  // What the match is played for: free or COIN RUN in both modes; the test money room only in Trenches.
  const run: Room = room === 'money' && !ffa ? 'free' : room;
  // COIN RUN needs an account and a dollar on it; without either the button says what to do instead.
  const who = useSyncExternalStore(watchSession, session);
  const wallet = useSyncExternalStore(watchPurse, purse);
  const broke = !!who && wallet.creditMicro !== null && wallet.creditMicro < ARENA_RUN.ENTRY_MICRO;
  const press = () => {
    if (run === 'coin' && !who) { location.href = '/?signin=connect'; return; }
    if (run === 'coin' && broke) { openDeposit(); return; }
    onDeploy();
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && ready) press();
      // 1-4 pick a gun here as they do between lives.
      const n = Number(e.key);
      if (n >= 1 && n <= WEAPON_LIST.length) setLoadout({ ...loadout, weapon: WEAPON_LIST[n - 1].id });
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onDeploy, ready, loadout, setLoadout, run, who, broke]);
  const set = (p: Partial<Loadout>) => setLoadout({ ...loadout, ...p });
  const rules = money
    ? `${MONEY_ROOM.PLAYERS} players · ${MC.MATCH_S / 60}:00 · most money wins`
    : ffa
    ? `${FFA.PLAYERS} players · ${MC.MATCH_S / 60}:00 · deathmatch`
    : `${MC.TEAM_SIZE} v ${MC.TEAM_SIZE} · ${MC.MATCH_S / 60}:00 · sides dealt`;
  const what = run === 'free'
    ? 'Against bots · nothing at stake'
    : run === 'coin'
    ? `$${ARENA_RUN.ENTRY_MICRO / 1e6} to enter · ${ARENA_RUN.LIQ_KILL} LIQ a kill · ${ARENA_RUN.LIQ_ASSIST} LIQ an assist`
    : `A death costs ${usd(MONEY_ROOM.STAKE)} · killer ${usd(MONEY_ROOM.KILLER)} · assist ${usd(MONEY_ROOM.ASSIST)} · test money`;
  const blurb = money
    ? `${MONEY_ROOM.PLAYERS} players on ${usd(MONEY_ROOM.START)} each. Every death costs ${usd(MONEY_ROOM.STAKE)}, paid to whoever made it — the most money at the bell wins.`
    : ffa
    ? `${FFA.PLAYERS} players, all against all. Every kill is a liquidation — ${MC.MATCH_S / 60} minutes, and the most takes the floor.`
    : `Longs against Shorts, ${MC.TEAM_SIZE} a side. Every kill is a liquidation — ${MC.MATCH_S / 60} minutes, and the side with the most takes the hall.`;
  const go = !ready ? 'Loading…'
    : run === 'free' ? 'Play free'
    : run === 'coin' ? (!who ? 'Connect wallet to play' : broke ? 'Deposit to play' : `Play for $${ARENA_RUN.ENTRY_MICRO / 1e6}`)
    : `Play for $${MONEY_ROOM.STAKE / 100} a kill`;

  return (
    <div className={`al${ffa ? ' ffa' : ''}`} style={{ '--tc': accent } as React.CSSProperties}>
      {/* The title's floor, so every menu stands on the same grid (30 Oct 2026, the owner's call). */}
      <GridFloor animated />
      <header className="al-head">
        <a className="corner-logo al-corner" href="/" onClick={home} aria-label="liq.fun home"><Logo size={26} /><LiqCount /></a>
        <h1 className="mc-sr">LIQ ARENA — {ffa ? 'Trenches' : 'Longs vs Shorts'}</h1>
        <AccountMenu
          soundOn={soundOn}
          onToggleSound={() => { const on = !soundOn; setSoundEnabled(on); setSoundOn(on); }}
          onPage={(id) => location.assign(`/${id}`)}
        />
      </header>

      <div className="al-body">
      {/* The modes as the title screen lists its doors: the one being played lit, with its blinking marker; BACK goes home. */}
      <nav className="al-menu" aria-label="LIQ ARENA">
        <ul className="title-menu">
          {([
            ['margincall', <>LONGS <small>vs</small> SHORTS</>, `team against team · ${MC.TEAM_SIZE} v ${MC.TEAM_SIZE}`],
            ['trenches', 'TRENCHES', 'all against all · deathmatch'],
          ] as const).map(([g, name, line]) => {
            const on = (g === 'trenches') === ffa;
            return (
              <li key={g}>
                <button type="button" className={'title-item' + (on ? ' on' : '')} aria-current={on ? 'page' : undefined} onClick={() => mode(g)}>
                  <span className="title-mark" aria-hidden="true">&#9654;</span>
                  <span className="title-item-name mono">{name}</span>
                  <span className="title-item-line">{line}</span>
                </button>
              </li>
            );
          })}
          {/* The tournament is a mode of the arena, not something a match is played for: here, with the modes
              (30 Oct 2026, the owner's call), offered as soon until there is one. */}
          <li>
            <button type="button" className="title-item al-soon" disabled aria-disabled="true">
              <span className="title-mark" aria-hidden="true">&#9654;</span>
              <span className="title-item-name mono">TOURNAMENT</span>
              <span className="title-item-line">coming soon</span>
            </button>
          </li>
          <li className="al-back">
            <a className="title-item" href="/" onClick={home}>
              <span className="title-mark" aria-hidden="true">&#9664;</span>
              <span className="title-item-name mono">BACK</span>
              <span className="title-item-line">to the main screen</span>
            </a>
          </li>
        </ul>
      </nav>

      <main className="al-stage">
        {/* The guns as the same switch as what the match is played for: words, no pictures (30 Oct 2026, asked for). */}
        <div className="al-seg al-gunseg mono" role="radiogroup" aria-label="Gun">
          {WEAPON_LIST.map((g, i) => (
            <button
              key={g.id} type="button" role="radio" aria-checked={loadout.weapon === g.id}
              className={loadout.weapon === g.id ? 'on' : ''} onClick={() => set({ weapon: g.id })}
              title={dress(g.id).blurb}
            >
              <kbd>{i + 1}</kbd>{dress(g.id).name}
            </button>
          ))}
        </div>

        <div className="al-window">
          <canvas ref={canvas} className="mc-armory" aria-label={`${dress(inspect).name}, drag to turn it`} />
        </div>
        <GunStats id={inspect} />
      </main>

      {/* The mode, as the title screen once described a door: its number and line, its name large, what it is, and
          the button that starts it — bottom right, where the eye ends up (30 Oct 2026, the owner's call). */}
      <aside className="al-panel" key={ffa ? 'ffa' : 'team'}>
        <p className="al-panel-tag mono">{ffa ? '02' : '01'} · {rules}</p>
        <h2 className="al-panel-name">{ffa ? 'Trenches' : <>Longs <small>vs</small> Shorts</>}</h2>
        <p className="al-panel-blurb">{blurb}</p>
        {!ffa && <p className="al-dealt mono"><b style={{ color: TEAM_COLOUR[0] }}>▲ {TEAM_NAME[0]}</b> or <b style={{ color: TEAM_COLOUR[1] }}>▼ {TEAM_NAME[1]}</b> — your side is dealt when the match starts</p>}
        <div className="al-seg al-runs mono" role="radiogroup" aria-label="Played for">
          <button type="button" role="radio" aria-checked={run === 'free'} className={run === 'free' ? 'on' : ''} onClick={() => setRoom('free')}>Free run</button>
          <button type="button" role="radio" aria-checked={run === 'coin'} className={run === 'coin' ? 'on' : ''} onClick={() => setRoom('coin')}>Coin run</button>
          {run === 'money' && <button type="button" role="radio" aria-checked className="on">Test room</button>}
        </div>
        <p className="al-what">{what}</p>
        {error && <p className="al-err mono" role="alert">{error}</p>}
        <div className="al-act">
          <button type="button" className="al-go" onClick={press} disabled={!ready}>{go}{ready && <kbd>enter</kbd>}</button>
          <div className="al-setwrap">
            <button type="button" className={`al-gear${settings ? ' on' : ''}`} onClick={() => setSettings(true)} aria-label="Settings" title="Settings">⚙</button>
          </div>
        </div>
      </aside>
      </div>
      {settings && <SettingsModal prefs={prefs} setPrefs={setPrefs} bindings={bindings} setBindings={setBindings} onClose={() => setSettings(false)} />}
    </div>
  );
}

/** The controls as a line of caps, read from the bindings so a changed key shows here too. */
function legend(b: Bindings): [string, string][] {
  return [[moveLabel(b), 'move'], [firstLabel(b, 'sprint'), 'sprint'], [firstLabel(b, 'jump'), 'jump'], [firstLabel(b, 'crouch'), 'crouch'],
    [firstLabel(b, 'aim'), 'aim'], [firstLabel(b, 'gun'), 'gun'], [firstLabel(b, 'saber'), 'saber'], [firstLabel(b, 'swing'), 'swing'],
    [firstLabel(b, 'scores'), 'scores']];
}

// ---- The match --------------------------------------------------------------

type Hud = {
  hp: number; ammo: number; reserve: number; reloading: number; weapon: GunId; next: WeaponId; primary: WeaponId;
  /** A gun on heat: its heat, 0..1, and whether it is locked by an overheat. */
  heat: number; locked: boolean;
  score: [number, number]; left: number; dead: boolean; respawnIn: number; killer: string; killerWeapon: string;
  kills: number; deaths: number; assists: number; scoped: boolean; enemy: string; points: number; ads: number;
  /** Free-for-all: who leads (or who is next, when you do), and your place. */
  rival: string; rivalKills: number; place: number;
  /** The money room: your balance and the rival's, in cents; null outside it. */
  cash: number | null; rivalCash: number | null;
  /** The money room: everybody by balance, highest first. */
  ladder: { id: number; name: string; cash: number; alive: boolean }[];
};
type FeedItem = { id: number; killer: string; kc: string; victim: string; vc: string; weapon: string; head: boolean; mine: boolean; me: boolean };
type Flash = { seq: number; text: string; sub: string; kind: 'kill' | 'streak' };
type Hit = { seq: number; kill: boolean; head: boolean };
type Hurt = { id: number; angle: number; at: number };

const STREAK: Record<number, string> = {
  2: 'DOUBLE LIQUIDATION', 3: 'TRIPLE LIQUIDATION', 5: 'MARGIN CALLER', 7: 'WHALE HUNTER', 10: 'LIQUIDATION CASCADE',
};
const WEAPON_LABEL = (w: GunId) => dress(w).name;

function Match({ ffa, money, ticket, loadout, prefs, setPrefs, bindings, setBindings, onOver, onQuit }: {
  ffa: boolean; money: boolean; ticket: RunTicket | null; loadout: Loadout; prefs: Prefs; setPrefs: (p: Prefs) => void;
  bindings: Bindings; setBindings: (b: Bindings) => void; onOver: (r: Result) => void; onQuit: () => void;
}) {
  // A match has its own sounds: the lobby's music fades out under it.
  useEffect(() => { wantMusic(false); }, []);
  const canvas = useRef<HTMLCanvasElement>(null);
  const crossRef = useRef<HTMLDivElement>(null);
  const vigRef = useRef<HTMLDivElement>(null);
  const [hud, setHud] = useState<Hud | null>(null);
  const [feed, setFeed] = useState<FeedItem[]>([]);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [hit, setHit] = useState<Hit | null>(null);
  const [hurts, setHurts] = useState<Hurt[]>([]);
  const [board, setBoard] = useState(false);
  const [locked, setLocked] = useState(touch || unlocked || !!document.pointerLockElement);
  const [refused, setRefused] = useState(false);
  const [started, setStarted] = useState(touch || unlocked);
  const [sound, setSound] = useState(soundEnabled());
  const simRef = useRef<Sim | null>(null);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  // Read on every key and every step, so a key changed from the pause card applies the moment play resumes.
  const keysRef = useRef(bindings);
  keysRef.current = bindings;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const onOverRef = useRef(onOver);
  onOverRef.current = onOver;
  const snd = useRef<ReturnType<typeof createSound> | null>(null);
  if (!snd.current) snd.current = createSound();
  const pickRef = useRef<WeaponId | null>(null);
  const slotRef = useRef<Slot | null>(null);
  const touchIn = useRef({ mx: 0, my: 0, fire: false, ads: false, jump: false, crouch: false, reload: false, melee: false, swap: false, lookX: 0, lookY: 0 });

  useEffect(() => {
    const cv = canvas.current!;
    // A COIN RUN plays the relay's seed and side, and streams every input it steps for the relay to replay.
    const sim = createSim(ticket ? ticket.seed : (Math.random() * 2 ** 32) >>> 0, loadout.skin, ticket ? ticket.team : loadout.team, loadout.weapon, ffa ? 'ffa' : 'tdm', money);
    sim.dummies = ticket ? false : dummies;
    // Named as the wallet the player signed in with, as the bots are named as made-up ones; a label only.
    const addr = session()?.address;
    if (addr) me0Name(sim, shortAddress(addr));
    const stream = ticket ? runStream(ticket.id, ARENA_RUN.LOG_CHUNK) : null;
    let settled: Promise<RunResult> | null = null;
    // The corner counts this match's LIQ as it is earned; the relay's total replaces it when the match settles.
    if (stream) arenaSettled();
    const settle = () => (settled ??= stream ? stream.close().then((r) => { arenaSettled(r.ok ? r.liqTotal : undefined); return r; }) : null);
    // Ten minutes, always — 1 Nov 2026, on the owner's call: no score ends a match, the bell does and the most
    // at it wins. Set here rather than in the simulation, so the headless tests keep their short matches.
    sim.scoreToWin = Infinity;
    simRef.current = sim;
    const settings: Settings = { hfov: prefs.hfov, quality: prefs.quality };
    const view = createView(cv, sim, settings);
    const s = snd.current!;
    s.resume();
    sfx.unlock();
    const me = sim.actors[0];
    const look = { yaw: me.yaw, pitch: 0 };
    // Everything held, keys by their code and mouse buttons as `Mouse0`-`Mouse4`; the bindings say what each means.
    const keys = new Set<string>();
    const log: Input[] = [];
    let seq = 0, hurtId = 0;

    const isLocked = () => touch || unlocked || !!document.pointerLockElement;
    const onKey = (e: KeyboardEvent, down: boolean) => {
      press(e.code, down, e);
      // Dead, 1-4 pick the next life's gun whatever is bound to them.
      if (down && !me.alive && /^Digit[1-4]$/.test(e.code)) pickRef.current = WEAPON_LIST[Number(e.code.slice(5)) - 1].id;
    };
    const press = (code: string, down: boolean, e?: Event) => {
      const acts: Action[] = actionsOf(keysRef.current, code);
      if (code === 'Tab' || (acts.length && isLocked())) e?.preventDefault();
      if (acts.includes('scores')) setBoard(down);
      if (down) keys.add(code); else keys.delete(code);
      if (!down || !me.alive) return;
      if (acts.includes('gun')) slotRef.current = SLOTS[0];
      if (acts.includes('saber')) slotRef.current = SLOTS[1];
      if (acts.includes('last')) slotRef.current = me.lastSlot;
    };
    // The wheel turns between the two.
    const wheel = (e: WheelEvent) => {
      if (!isLocked() || !me.alive || Math.abs(e.deltaY) < 4) return;
      const i = SLOTS.indexOf(slotOf(me));
      slotRef.current = SLOTS[(i + (e.deltaY > 0 ? 1 : SLOTS.length - 1)) % SLOTS.length];
    };
    const kd = (e: KeyboardEvent) => onKey(e, true), ku = (e: KeyboardEvent) => onKey(e, false);
    const mm = (e: MouseEvent) => {
      if (!isLocked() || touch) return;
      const p = prefsRef.current;
      // Slower when aiming down a sight, in proportion to the zoom.
      const zoom = Math.tan(((camFov()) * Math.PI) / 360) / Math.tan((view.baseFov() * Math.PI) / 360);
      const k = 0.0022 * p.sens * zoom;
      look.yaw -= e.movementX * k;
      look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch - e.movementY * k));
    };
    const camFov = () => view.camera.fov;
    const md = (e: MouseEvent) => {
      if (touch) return;
      // A click always asks for the pointer, `?unlock` or not: without it the
      // cursor roams to the screen's edges and Safari opens its side panels
      // there (reported — the development link carried `?unlock`). Under
      // automation the request simply fails, and `?unlock` still plays on.
      if (!document.pointerLockElement) {
        // Unlocked, only a press on the match itself asks: the pause card's buttons are under the same window.
        if (e.target !== cv) return;
        void cv.requestPointerLock();
        if (!unlocked) return;
      }
      press(`Mouse${e.button}`, true, e);
    };
    const mu = (e: MouseEvent) => press(`Mouse${e.button}`, false);
    const ctx = (e: Event) => e.preventDefault();
    const plc = () => {
      const l = isLocked();
      setLocked(l);
      if (l) { setStarted(true); setRefused(false); s.resume(); sfx.unlock(); }
      else { keys.clear(); setBoard(false); }
    };
    const blur = () => { keys.clear(); };
    addEventListener('keydown', kd);
    addEventListener('keyup', ku);
    addEventListener('mousemove', mm);
    addEventListener('wheel', wheel, { passive: true });
    addEventListener('mousedown', md);
    addEventListener('mouseup', mu);
    const ple = () => setRefused(true);
    document.addEventListener('pointerlockerror', ple);
    // A lock taken in the deploy press may land, or be refused, before these listeners existed.
    if (isLocked()) plc();
    const late = setTimeout(() => { if (!isLocked()) setRefused(true); }, 900);
    addEventListener('contextmenu', ctx);
    addEventListener('blur', blur);
    document.addEventListener('pointerlockchange', plc);
    const ro = new ResizeObserver(() => view.resize());
    ro.observe(cv);

    const read = (): Input => {
      const t = touchIn.current;
      if (touch) {
        look.yaw -= t.lookX * 0.006 * prefsRef.current.sens;
        look.pitch = Math.max(-1.45, Math.min(1.45, look.pitch - t.lookY * 0.006 * prefsRef.current.sens));
        t.lookX = t.lookY = 0;
      }
      const inp: Input = { ...NO_INPUT, yaw: look.yaw, pitch: look.pitch, pick: pickRef.current };
      pickRef.current = null;
      if (!me.alive || !isLocked()) return inp;
      inp.slot = slotRef.current;
      slotRef.current = null;
      const b = keysRef.current;
      const has = (a: Action) => b[a].some((c) => c !== null && keys.has(c));
      inp.fwd = (has('fwd') ? 1 : 0) - (has('back') ? 1 : 0);
      inp.side = (has('right') ? 1 : 0) - (has('left') ? 1 : 0);
      inp.sprint = has('sprint');
      inp.jump = has('jump');
      inp.crouch = has('crouch');
      inp.melee = has('swing');
      inp.fire = has('fire');
      inp.ads = has('aim');
      if (touch) {
        inp.fwd = -t.my; inp.side = t.mx;
        inp.sprint = Math.hypot(t.mx, t.my) > 0.92 && t.my < -0.6;
        inp.fire = t.fire; inp.ads = t.ads; inp.jump = t.jump; inp.crouch = t.crouch; inp.reload = t.reload; inp.melee = t.melee;
        if (t.swap) inp.slot = SLOTS[(SLOTS.indexOf(slotOf(me)) + 1) % SLOTS.length];
        t.jump = false; t.reload = false; t.melee = false; t.swap = false;
      }
      return inp;
    };

    const name = (id: number) => sim.actors[id].name;
    // Names in the feed: your side's in mint, the other side's in pink, whichever side you play.
    const colourOf = (a: Actor) => (ffa ? (a.id === me.id ? ME : INK) : a.team === me.team ? ALLY_COLOUR : ENEMY_COLOUR);
    const ui = (events: SimEvent[]) => {
      for (const e of events) {
        if (e.k === 'hit') {
          if (e.by === me.id) {
            sfx.hitmark(e.head);
            setHit({ seq: ++seq, kill: false, head: e.head });
          }
          if (e.to === me.id) {
            sfx.hurt();
            const by = sim.actors[e.by];
            const angle = -(Math.atan2(by.x - me.x, by.z - me.z) - look.yaw);
            setHurts((xs) => [...xs.filter((h) => performance.now() - h.at < 1200).slice(-4), { id: ++hurtId, angle, at: performance.now() }]);
          }
        } else if (e.k === 'kill') {
          const k = sim.actors[e.by], v = sim.actors[e.to];
          const item: FeedItem = {
            id: ++feedSerial, killer: name(e.by), kc: colourOf(k), victim: name(e.to), vc: colourOf(v),
            weapon: WEAPON_LABEL(e.weapon), head: e.head, mine: e.by === me.id, me: e.to === me.id,
          };
          setFeed((xs) => [item, ...xs].slice(0, 6));
          if (e.to === me.id) {
            s.liquidate();
          } else if (e.by === me.id) {
            s.lock(1);
            setHit({ seq: ++seq, kill: true, head: e.head });
            const streak = STREAK[me.streak];
            if (ticket) arenaEarned(ARENA_RUN.LIQ_KILL);
            // In the money room a kill says what it paid you, the killer's share or all of it with no assist.
            const paid = e.assist >= 0 ? MONEY_ROOM.KILLER : MONEY_ROOM.KILLER + MONEY_ROOM.ASSIST;
            setFlash({
              seq: ++seq, kind: streak ? 'streak' : 'kill',
              text: sim.money ? signed(paid) : ticket ? `+${ARENA_RUN.LIQ_KILL} LIQ` : streak ?? `+${MC.POINTS + (e.head ? 25 : 0)}`,
              sub: `${(sim.money || ticket) && streak ? streak.toLowerCase() + ' · ' : ''}${e.head ? 'headshot · ' : ''}liquidated ${v.name}`,
            });
          } else if (e.assist === me.id) {
            if (ticket) arenaEarned(ARENA_RUN.LIQ_ASSIST);
            setFlash({ seq: ++seq, kind: 'kill', text: sim.money ? signed(MONEY_ROOM.ASSIST) : ticket ? `+${ARENA_RUN.LIQ_ASSIST} LIQ` : '+40', sub: `assist on ${v.name}` });
          }
        } else if (e.k === 'spawn' && e.id === me.id) {
          look.yaw = me.yaw; look.pitch = 0;
        }
      }
    };

    // Who is under the crosshair.
    const enemyUnder = () => {
      if (!me.alive) return '';
      const fx = Math.sin(look.yaw) * Math.cos(look.pitch), fy = Math.sin(look.pitch), fz = Math.cos(look.yaw) * Math.cos(look.pitch);
      const ex = me.x, ey = eyeY(me), ez = me.z;
      let best = '', bd = Infinity;
      for (const a of sim.actors) {
        if (!a.alive || !foes(sim, me, a)) continue;
        const dx = a.x - ex, dy = a.y + 1 - ey, dz = a.z - ez, d = Math.hypot(dx, dy, dz);
        if (d > 90) continue;
        const dot = (dx * fx + dy * fy + dz * fz) / d;
        if (dot < Math.cos(Math.atan(0.7 / d))) continue;
        if (d < bd && canSee(ex, ey, ez, a.x, a.y + 1, a.z)) { bd = d; best = a.name; }
      }
      return best;
    };

    let raf = 0, last = performance.now(), acc = 0, hudAt = 0, ended = false;
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const running = isLocked() && !ended;
      if (running) acc += dt;
      while (acc >= MC.DT) {
        view.snap();
        // Quantized before it is stepped, so the relay's replay of the logged input is this very step.
        const inp = quantize(read());
        log.push(inp);
        stream?.push(inp);
        step(sim, inp);
        view.handle(sim.events);
        ui(sim.events);
        acc -= MC.DT;
        if (sim.over && !ended) {
          ended = true;
          (window as unknown as { __margincall: unknown }).__margincall = { seed: sim.seed, loadout, steps: sim.steps, log };
          const paid = settle() ?? undefined;
          setTimeout(() => onOverRef.current({ sim, paid }), 2200);
          if (document.pointerLockElement) document.exitPointerLock();
        }
      }
      view.draw(dt, running ? acc / MC.DT : 1, look);

      // The crosshair opens with the spread, in pixels at this field of view.
      if (crossRef.current) {
        const px = (spreadOf(me) / Math.tan((view.camera.fov * Math.PI) / 360)) * (cv.clientHeight / 2);
        crossRef.current.style.setProperty('--gap', `${Math.min(80, 4 + px).toFixed(1)}px`);
        crossRef.current.style.opacity = me.alive && me.ads < 0.5 && !me.sprinting ? '1' : '0';
      }
      if (vigRef.current) vigRef.current.style.opacity = me.alive ? String(Math.max(0, (60 - me.hp) / 60)) : '0';
      if (now - hudAt > 80) {
        hudAt = now;
        setHud({
          hp: Math.ceil(me.hp), ammo: me.ammo, reserve: me.reserve,
          heat: me.heat, locked: me.overheatUntil > 0,
          reloading: me.reloadUntil > 0 ? 1 - (me.reloadUntil - sim.t) / WEAPONS[me.weapon].reload : 0,
          weapon: me.weapon, next: me.nextWeapon, primary: me.primary, score: [...sim.score] as [number, number],
          left: Math.max(0, MC.MATCH_S - sim.t), dead: !me.alive, respawnIn: Math.max(0, me.respawnAt - sim.t),
          killer: me.killer >= 0 ? sim.actors[me.killer].name : '', killerWeapon: me.killer >= 0 ? dress(sim.actors[me.killer].weapon).name : '',
          kills: me.kills, deaths: me.deaths, assists: me.assists, scoped: WEAPONS[me.weapon].scope && me.ads > 0.85 && me.alive,
          enemy: enemyUnder(), points: pointsOf(me), ads: me.ads,
          ...(() => {
            const order = standings(sim);
            const place = order.indexOf(me) + 1;
            const rival = order[0] === me ? order[1] : order[0];
            const cash = sim.money ? sim.money.balance[me.id] : null;
            const ladder = sim.money ? order.map((a) => ({ id: a.id, name: a.name, cash: sim.money!.balance[a.id], alive: a.alive })) : [];
            return { rival: rival.name, rivalKills: rival.kills, place, cash, rivalCash: sim.money ? sim.money.balance[rival.id] : null, ladder };
          })(),
        });
      }
    };
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      tick(now);
    };
    raf = requestAnimationFrame(frame);
    if (import.meta.env.DEV) {
      // For an automated browser whose hidden pane gets no animation frames: step and draw by hand.
      (window as unknown as { __mcDev: unknown }).__mcDev = {
        sim, look, view,
        run(sec: number, over: Partial<Input> = {}) {
          for (let i = 0; i < Math.round(sec / MC.DT); i++) {
            view.snap();
            const inp = quantize({ ...read(), ...over });
            log.push(inp);
            stream?.push(inp);
            step(sim, inp);
            view.handle(sim.events);
            ui(sim.events);
          }
          last = performance.now() - 16;
          tick(performance.now());
        },
        /** Draw frames without stepping the match, then read the last back. */
        still(frames = 1, dt = 1 / 60) {
          for (let i = 0; i < frames; i++) view.draw(dt, 1, look);
          return cv.toDataURL('image/jpeg', 0.9);
        },
        /** Draw a frame and read it back in the same task, before the buffer is cleared. */
        grab() {
          last = performance.now() - 16;
          tick(performance.now());
          return cv.toDataURL('image/jpeg', 0.9);
        },
      };
    }

    return () => {
      cancelAnimationFrame(raf);
      removeEventListener('keydown', kd);
      removeEventListener('keyup', ku);
      removeEventListener('mousemove', mm);
      removeEventListener('wheel', wheel);
      removeEventListener('mousedown', md);
      document.removeEventListener('pointerlockerror', ple);
      clearTimeout(late);
      removeEventListener('mouseup', mu);
      removeEventListener('contextmenu', ctx);
      removeEventListener('blur', blur);
      document.removeEventListener('pointerlockchange', plc);
      ro.disconnect();
      if (document.pointerLockElement) document.exitPointerLock();
      view.dispose();
      // Left before the bell: the relay pays for what was played, and the corners follow.
      if (stream && !ended) void settle()?.then(() => refreshPurse({ force: true }));
    };
    // The match is made once; settings changed mid-match apply to the next one, sensitivity at once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // While playing, no cursor anywhere: Safari goes on drawing the system arrow
  // over a pointer-locked page, so it is hidden on the page itself as well.
  const playing = locked && !touch && !(simRef.current?.over ?? false);
  useEffect(() => {
    document.documentElement.classList.toggle('mc-playing', playing);
    return () => document.documentElement.classList.remove('mc-playing');
  }, [playing]);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [flash]);
  useEffect(() => {
    if (!hurts.length) return;
    const t = setTimeout(() => setHurts((xs) => xs.filter((h) => performance.now() - h.at < 1200)), 1300);
    return () => clearTimeout(t);
  }, [hurts]);

  const sim = simRef.current;
  const mine = sim?.actors[0];
  const myTeam = mine?.team ?? 0;
  const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const w = hud ? WEAPONS[hud.weapon] : null;

  return (
    <div className={`mc-match${playing ? ' playing' : ''}`}>
      <canvas ref={canvas} className="mc-canvas" />
      <div ref={vigRef} className="mc-vignette" />
      {hud?.scoped && <div className="mc-scope"><i /><b /></div>}

      {hud && ffa && hud.cash !== null && (
        <>
          {/* The money room: your balance in the middle, in green, over the clock and your place. */}
          <div className="mc-cash mono">
            <b>{usd(hud.cash)}</b>
            <span>#{hud.place}<i> of {hud.ladder.length}</i> · {fmt(hud.left)}<i> · {usd(MONEY_ROOM.STAKE)} a kill</i></span>
          </div>
          {/* And everybody by balance, always on screen, under the map. */}
          <ol className="mc-ladder mono">
            {hud.ladder.map((r, i) => (
              <li key={r.id} className={`${r.id === 0 ? 'me' : ''}${r.alive ? '' : ' down'}`}>
                <span>{i + 1}</span><em>{r.name}</em><b>{usd(r.cash)}</b>
              </li>
            ))}
          </ol>
        </>
      )}
      {hud && ffa && hud.cash === null && (
        <div className="mc-score mono">
          <div className="mc-side" style={{ '--tc': ME } as React.CSSProperties}>
            <span>YOU · #{hud.place}</span>
            <b>{hud.kills}</b>
            <i><em style={{ width: `${(hud.kills / Math.max(1, hud.kills, hud.rivalKills)) * 100}%` }} /></i>
          </div>
          <div className="mc-side right" style={{ '--tc': '#ff6f86' } as React.CSSProperties}>
            <span>{hud.place === 1 ? 'NEXT' : 'LEADER'} · {hud.rival}</span>
            <b>{hud.rivalKills}</b>
            <i><em style={{ width: `${(hud.rivalKills / Math.max(1, hud.kills, hud.rivalKills)) * 100}%` }} /></i>
          </div>
          <div className="mc-clock"><b>{fmt(hud.left)}</b><span>most at the bell</span></div>
        </div>
      )}
      {hud && !ffa && (
        <div className="mc-score mono">
          {([myTeam, (1 - myTeam) as 0 | 1]).map((t, i) => (
            <div key={t} className={`mc-side${i ? ' right' : ''}`} style={{ '--tc': TEAM_COLOUR[t] } as React.CSSProperties}>
              <span>{TEAM_NAME[t]}</span>
              <b>{hud.score[t]}</b>
              <i><em style={{ width: `${(hud.score[t] / Math.max(1, hud.score[0], hud.score[1])) * 100}%` }} /></i>
            </div>
          ))}
          <div className="mc-clock"><b>{fmt(hud.left)}</b><span>most at the bell</span></div>
        </div>
      )}


      <ul className="mc-feed mono">
        {feed.map((f) => (
          <li key={f.id} className={f.mine ? 'mine' : f.me ? 'me' : ''}>
            <b style={{ color: f.kc }}>{f.killer}</b>
            <i>[{f.weapon}{f.head ? ' ◎' : ''}]</i>
            <b style={{ color: f.vc }}>{f.victim}</b>
          </li>
        ))}
      </ul>

      <div ref={crossRef} className={`mc-cross${hud?.weapon === 'whale' ? ' dot' : ''}`}><i /><i /><i /><i /><b /></div>
      {hit && <div key={hit.seq} className={`mc-hit${hit.kill ? ' kill' : ''}${hit.head ? ' head' : ''}`}><i /><i /><i /><i /></div>}
      {hurts.map((h) => (
        <div key={h.id} className="mc-hurt" style={{ transform: `translate(-50%, -50%) rotate(${h.angle}rad)` }}><i /></div>
      ))}
      {hud?.enemy && <div className="mc-enemy mono">{hud.enemy}</div>}
      {flash && (
        <div key={flash.seq} className={`mc-flash mono ${flash.kind}`}>
          <b>{flash.text}</b><span>{flash.sub}</span>
        </div>
      )}

      {hud && w && !hud.dead && (
        <>
          <div className="mc-hp mono" style={{ '--tc': ffa ? ME : TEAM_COLOUR[myTeam] } as React.CSSProperties}>
            <b>{hud.hp}</b>
            <div><i style={{ width: `${hud.hp}%` }} className={hud.hp < 35 ? 'low' : ''} /></div>
            <span>{hud.cash !== null ? `you · ${hud.kills} / ${hud.deaths} · ${hud.assists} assists` : `${ffa ? sim?.actors[0]?.name ?? 'You' : TEAM_NAME[myTeam]} · ${hud.kills} / ${hud.deaths} · ${hud.points} pts`}</span>
          </div>
          <div className="mc-ammo mono">
            <div className="mc-slots">
              {SLOTS.map((sl, i) => {
                const id: GunId = sl === 'primary' ? hud.primary : sl;
                return <span key={sl} className={hud.weapon === id ? 'on' : ''}><kbd>{i + 1}</kbd>{dress(id).name}</span>;
              })}
            </div>
            <span className="mc-wname">{dress(w.id).name}</span>
            {w.melee ? (
              <span className="mc-hint">click to swing · one touch liquidates</span>
            ) : w.heat ? (
              <>
                {/* Heat in place of rounds: the bar fills as it fires, and drains while it is locked. */}
                <div className={`mc-heat${hud.locked ? ' locked' : hud.heat > 0.75 ? ' hot' : ''}`} style={{ '--side': ffa ? BLASTERS[w.id as WeaponId]?.colour ?? ME : TEAM_COLOUR[myTeam] } as React.CSSProperties}>
                  <em style={{ width: `${Math.min(100, hud.heat * 100)}%` }} />
                </div>
                {hud.locked ? (
                  <span className="mc-hint">overheated · cooling</span>
                ) : hud.heat > 0.75 ? <span className="mc-hint">hot · let it cool</span> : <span className="mc-wsub">heat</span>}
              </>
            ) : (
              <>
                <div><b className={hud.ammo <= w.mag * 0.25 ? 'low' : ''}>{hud.ammo}</b><i>/ {hud.reserve}</i></div>
                {hud.reloading > 0 ? (
                  <span className="mc-reload"><em style={{ width: `${Math.min(100, hud.reloading * 100)}%` }} />reloading</span>
                ) : hud.ammo === 0 && hud.reserve === 0 ? (
                  <span className="mc-hint">empty · 2 saber</span>
                ) : hud.ammo <= w.mag * 0.25 ? <span className="mc-hint">R to reload</span> : null}
              </>
            )}
          </div>
        </>
      )}

      {hud?.dead && sim && !sim.over && (
        <div className="mc-dead mono">
          <b>liquidated</b>
          <span>by {hud.killer} · {hud.killerWeapon}{sim.money ? ` · ${signed(-MONEY_ROOM.STAKE)}` : ''}</span>
          <em>back in {hud.respawnIn.toFixed(1)}s</em>
          <div className="mc-pick">
            {WEAPON_LIST.map((g, i) => (
              <button
                key={g.id} type="button" className={hud.next === g.id ? 'on' : ''}
                onClick={() => { pickRef.current = g.id; }}
              ><kbd>{i + 1}</kbd>{dress(g.id).name}</button>
            ))}
          </div>
        </div>
      )}

      {sim?.over && ffa && (
        <div className="mc-end mono" style={{ '--tc': sim.champion === 0 ? ME : '#ff6f86' } as React.CSSProperties}>
          <b>{sim.champion === 0 ? 'VICTORY' : `#${standings(sim).indexOf(sim.actors[0]) + 1}`}</b>
          <span>{sim.champion === 0 ? 'you' : sim.actors[sim.champion].name} took the trenches</span>
        </div>
      )}
      {sim?.over && !ffa && (
        <div className="mc-end mono" style={{ '--tc': sim.winner === 0 || sim.winner === 1 ? TEAM_COLOUR[sim.winner] : '#f4ece6' } as React.CSSProperties}>
          <b>{sim.winner < 0 ? 'DRAW' : sim.winner === myTeam ? 'VICTORY' : 'DEFEAT'}</b>
          <span>{sim.winner < 0 ? 'nobody got margin called' : `${TEAM_NAME[(1 - sim.winner) as 0 | 1]} got margin called`}</span>
        </div>
      )}

      {(board || (sim?.over ?? false)) && sim && <Board sim={sim} />}

      {/* The title's two corners in the match — 1 Nov 2026, asked for: the mark and the LIQ total top left, the
          balance and its menu top right, where the minimap and the sound pill were. The menu's Sound switch is the
          match's, so the two cannot disagree. */}
      <div className="corner-logo mc-corner"><Logo size={26} /><LiqCount /></div>
      <AccountMenu
        soundOn={sound}
        onToggleSound={() => { setSound(snd.current!.toggle()); sfx.unlock(); }}
        onPage={(id) => location.assign(`/${id}`)}
      />

      {!touch && !locked && !started && refused && !(sim?.over) && (
        <div className="mc-hint mono">click to play</div>
      )}
      {!touch && !locked && started && !(sim?.over) && (
        <div className="mc-pause" onClick={() => void canvas.current?.requestPointerLock()}>
          <div className="mc-pause-card mono" onClick={(e) => e.stopPropagation()}>
            <b>PAUSED</b>
            <span>the match waits for you</span>
            <button type="button" className="mc-deploy" onClick={() => void canvas.current?.requestPointerLock()}>
              Resume
            </button>
            <p>{legend(bindings).map(([k, what]) => `${k} ${what}`).join(' · ')} · {firstLabel(bindings, 'fire')} fire · Esc pause</p>
            <div className="mc-row">
              <button type="button" className="mc-back" onClick={() => setSettingsOpen(true)}>⚙ Settings</button>
              <button type="button" className="mc-back" onClick={onQuit}>Leave match</button>
            </div>
          </div>
        </div>
      )}

      {settingsOpen && (
        <SettingsModal inMatch prefs={prefs} setPrefs={setPrefs} bindings={bindings} setBindings={setBindings} onClose={() => setSettingsOpen(false)} />
      )}
      {touch && <TouchControls state={touchIn.current} />}
    </div>
  );
}

/** How long the loading card stands, at least: long enough to read, and the place a real match's joining will fill. */
const LOADING_MS = 2200;

/**
 * The loading card between the lobby and a match — 1 Nov 2026, asked for
 * ahead of matches with many players, where joining takes real time. Today the
 * match is local and builds in a moment, so the card holds for `LOADING_MS` —
 * and, in a COIN RUN, until the relay has taken the dollar and dealt the seed
 * and side — and says, in the team match, which side the player was dealt.
 */
function MatchLoading({ ffa, money, coin, team, waiting, onReady }: {
  ffa: boolean; money: boolean; coin: boolean; team: 0 | 1; waiting: boolean; onReady: () => void;
}) {
  const [step, setStep] = useState(0);
  const [held, setHeld] = useState(true);
  const steps = [
    coin ? 'Paying the entry' : 'Preparing the match',
    ffa ? 'Finding your spawn' : 'Dealing the sides',
    ffa ? 'Loading the floor' : 'Loading the hall',
  ];
  useEffect(() => {
    const t1 = setTimeout(() => setStep(1), LOADING_MS * 0.3);
    const t2 = setTimeout(() => setStep(2), LOADING_MS * 0.62);
    const t3 = setTimeout(() => setHeld(false), LOADING_MS);
    return () => { clearTimeout(t1); clearTimeout(t2); clearTimeout(t3); };
  }, []);
  // Handed over once the card has stood its time and a COIN RUN's ticket is in — two frames on, so the last
  // line is painted before the match takes the main thread to build.
  useEffect(() => {
    if (held || waiting) return;
    // A background tab draws no frames, so a timer stands in for them: whichever comes first hands over, once.
    let done = false;
    const go = () => { if (!done) { done = true; onReady(); } };
    let raf = requestAnimationFrame(() => { raf = requestAnimationFrame(go); });
    const t = setTimeout(go, 250);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [held, waiting]);
  const tc = ffa ? '#ff6f86' : TEAM_COLOUR[team];
  const sideKnown = !ffa && !waiting && step >= 1;
  return (
    <div className="mc-loading" style={{ '--tc': tc, '--ms': `${LOADING_MS}ms` } as React.CSSProperties} role="status" aria-live="polite">
      <GridFloor animated />
      <div className="mc-loading-card">
        <p className="mc-loading-tag mono">LIQ ARENA · {ffa ? (money ? 'Trenches · test money' : 'Trenches') : 'Longs vs Shorts'}{coin ? ' · Coin run' : ''}</p>
        <h2 className="mc-loading-title mono">LOADING</h2>
        <div className="mc-loading-bar"><i /></div>
        <p className="mc-loading-step mono">{waiting && step >= 2 ? steps[0] : steps[step]}…</p>
        {!ffa && (
          <p className={`mc-loading-side mono${sideKnown ? ' on' : ''}`}>
            You play for <b>{team === 0 ? '▲' : '▼'} {TEAM_NAME[team]}</b>
          </p>
        )}
      </div>
    </div>
  );
}

function Board({ sim }: { sim: Sim }) {
  const me = sim.actors[0];
  if (sim.mode === 'ffa') {
    return (
      <div className="mc-board mono one">
        <table style={{ '--tc': '#ff6f86' } as React.CSSProperties}>
          <thead>
            <tr><th>THE TRENCHES</th><th>K</th><th>D</th><th>A</th><th>{sim.money ? '$' : 'PTS'}</th></tr>
          </thead>
          <tbody>
            {standings(sim).map((a: Actor, i) => (
              <tr key={a.id} className={a.id === me.id ? 'me' : ''}>
                <td>
                  <span className="mc-place">{i + 1}</span>
                  {a.name}{a.id === me.id ? ' (you)' : ''}{a.alive ? '' : ' ✕'}
                </td>
                <td>{a.kills}</td><td>{a.deaths}</td><td>{a.assists}</td>
                <td>{sim.money ? usd(sim.money.balance[a.id]) : pointsOf(a)}</td>
              </tr>
            ))}
          </tbody>
          {sim.money && (
            <tfoot>
              <tr><td>fees taken · {usd(MONEY_ROOM.FEE)} a death</td><td colSpan={4}>{usd(sim.money.house)}</td></tr>
            </tfoot>
          )}
        </table>
      </div>
    );
  }
  const sides = [me.team, (1 - me.team) as 0 | 1];
  return (
    <div className="mc-board mono">
      {sides.map((t) => (
        <table key={t} style={{ '--tc': TEAM_COLOUR[t] } as React.CSSProperties}>
          <thead>
            <tr><th>{TEAM_NAME[t]} · {sim.score[t]}</th><th>K</th><th>D</th><th>A</th><th>PTS</th></tr>
          </thead>
          <tbody>
            {standings(sim, t).map((a: Actor) => (
              <tr key={a.id} className={a.id === me.id ? 'me' : ''}>
                <td>{a.name}{a.alive ? '' : ' ✕'}</td><td>{a.kills}</td><td>{a.deaths}</td><td>{a.assists}</td><td>{pointsOf(a)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
}

function Over({ result, onAgain, onMenu, home }: { result: Result; onAgain: () => void; onMenu: () => void; home: (e: React.MouseEvent) => void }) {
  const { sim } = result;
  const me = sim.actors[0];
  const ffa = sim.mode === 'ffa';
  const won = ffa ? sim.champion === me.id : sim.winner === me.team;
  const mvp = standings(sim)[0];
  const place = standings(sim).indexOf(me) + 1;
  const acc = me.shots ? Math.round((me.hits / me.shots) * 100) : 0;
  // A COIN RUN ends on what the relay's replay paid, once it has said.
  const [paid, setPaid] = useState<RunResult | 'wait' | null>(result.paid ? 'wait' : null);
  useEffect(() => {
    if (!result.paid) return;
    let live = true;
    void result.paid.then((r) => { if (live) setPaid(r); void refreshPurse({ force: true }); });
    return () => { live = false; };
  }, [result.paid]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Enter') onAgain(); };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [onAgain]);
  return (
    <div className="mc-menu mc-over">
      <a className="mc-home" href="/" onClick={home} aria-label="liq.fun home"><Logo size={26} /></a>
      {sim.money ? (
        <>
          {/* The money room ends on what the match made or cost you. */}
          <h1 className="mc-title mono" style={{ color: sim.money.balance[me.id] >= MONEY_ROOM.START ? ME : '#ff6f86' }}>
            {signed(sim.money.balance[me.id] - MONEY_ROOM.START)}
          </h1>
          <p className="mc-sub mono">
            #{place} of {sim.actors.length} · {usd(sim.money.balance[me.id])} from {usd(MONEY_ROOM.START)} · fees taken {usd(sim.money.house)}
          </p>
        </>
      ) : ffa ? (
        <>
          <h1 className="mc-title mono" style={{ color: won ? ME : undefined }}>{won ? 'VICTORY' : `#${place} OF ${sim.actors.length}`}</h1>
          <p className="mc-sub mono">
            {won ? 'You' : sim.actors[sim.champion].name} took the trenches with {sim.actors[sim.champion].kills} · {Math.floor(sim.t / 60)}:{String(Math.floor(sim.t % 60)).padStart(2, '0')}
          </p>
        </>
      ) : (
        <>
          <h1 className="mc-title mono" style={{ color: sim.winner === 0 || sim.winner === 1 ? TEAM_COLOUR[sim.winner] : undefined }}>
            {sim.winner < 0 ? 'DRAW' : won ? 'VICTORY' : 'DEFEAT'}
          </h1>
          <p className="mc-sub mono">
            {TEAM_NAME[0]} {sim.score[0]} — {sim.score[1]} {TEAM_NAME[1]} · {Math.floor(sim.t / 60)}:{String(Math.floor(sim.t % 60)).padStart(2, '0')}
          </p>
        </>
      )}
      {paid && (
        <p className={`mc-paid mono${paid !== 'wait' && !paid.ok ? ' bad' : ''}`} aria-live="polite">
          {paid === 'wait' ? 'checking the match…'
            : paid.ok ? <><b>+{paid.liq.toLocaleString('en-US')} LIQ</b><span>{ARENA_RUN.LIQ_KILL} a kill · {ARENA_RUN.LIQ_ASSIST} an assist</span></>
            : paid.reason}
        </p>
      )}
      <div className="mc-results mono">
        <div><b>{pointsOf(me)}</b><span>points</span></div>
        <div><b>{me.kills}</b><span>liquidations</span></div>
        <div><b>{me.deaths}</b><span>deaths</span></div>
        <div><b>{me.assists}</b><span>assists</span></div>
        <div><b>{me.headshots}</b><span>headshots</span></div>
        <div><b>{acc}%</b><span>accuracy</span></div>
      </div>
      <p className="mc-mvp mono">MVP · <b style={{ color: ffa ? (mvp.id === me.id ? ME : '#ff6f86') : TEAM_COLOUR[mvp.team] }}>{mvp.name}</b> · {mvp.kills} liquidations</p>
      <Board sim={sim} />
      <div className="mc-row">
        <button type="button" className="mc-deploy mono" onClick={onAgain}>{result.paid ? `Play again · $${ARENA_RUN.ENTRY_MICRO / 1e6}` : 'Play again'}</button>
        <button type="button" className="mc-back mono" onClick={onMenu}>Loadout</button>
      </div>
      <p className="mc-proto mono">{sim.money ? 'test room · test money, nothing is paid or saved' : result.paid ? 'coin run · LIQ is minted from the relay\'s replay of your match' : 'prototype · points are not saved'}</p>
    </div>
  );
}

// ---- Touch ------------------------------------------------------------------

type TouchState = { mx: number; my: number; fire: boolean; ads: boolean; jump: boolean; crouch: boolean; reload: boolean; melee: boolean; swap: boolean; lookX: number; lookY: number };

function TouchControls({ state }: { state: TouchState }) {
  const [stick, setStick] = useState<{ x: number; y: number; dx: number; dy: number } | null>(null);
  const [ads, setAds] = useState(false);
  const [crouch, setCrouch] = useState(false);
  const lookId = useRef<number | null>(null);
  const lookAt = useRef({ x: 0, y: 0 });
  const R = 56;
  const hold = (k: 'fire') => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); state[k] = true; },
    onPointerUp: () => { state[k] = false; },
    onPointerCancel: () => { state[k] = false; },
    onPointerLeave: () => { state[k] = false; },
  });
  const tap = (k: 'jump' | 'reload' | 'melee' | 'swap') => ({
    onPointerDown: (e: React.PointerEvent) => { e.preventDefault(); e.stopPropagation(); state[k] = true; },
  });
  return (
    <>
      <div
        className="mc-zone left"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setStick({ x: e.clientX, y: e.clientY, dx: 0, dy: 0 }); }}
        onPointerMove={(e) => {
          if (!stick) return;
          let dx = e.clientX - stick.x, dy = e.clientY - stick.y;
          const d = Math.hypot(dx, dy);
          if (d > R) { dx *= R / d; dy *= R / d; }
          state.mx = dx / R; state.my = dy / R;
          setStick({ ...stick, dx, dy });
        }}
        onPointerUp={() => { setStick(null); state.mx = state.my = 0; }}
        onPointerCancel={() => { setStick(null); state.mx = state.my = 0; }}
      >
        {stick && (
          <div className="mc-stick" style={{ left: stick.x - R, top: stick.y - R, width: R * 2, height: R * 2 }}>
            <i style={{ transform: `translate(${stick.dx}px, ${stick.dy}px)` }} />
          </div>
        )}
      </div>
      <div
        className="mc-zone right"
        onPointerDown={(e) => { lookId.current = e.pointerId; lookAt.current = { x: e.clientX, y: e.clientY }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={(e) => {
          if (lookId.current !== e.pointerId) return;
          state.lookX += e.clientX - lookAt.current.x;
          state.lookY += e.clientY - lookAt.current.y;
          lookAt.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => { lookId.current = null; }}
        onPointerCancel={() => { lookId.current = null; }}
      />
      <div className="mc-buttons mono">
        <button type="button" className="fire" {...hold('fire')}>FIRE</button>
        <button type="button" className={ads ? 'on' : ''} onPointerDown={(e) => { e.preventDefault(); const v = !ads; setAds(v); state.ads = v; }}>AIM</button>
        <button type="button" {...tap('jump')}>JUMP</button>
        <button type="button" className={crouch ? 'on' : ''} onPointerDown={(e) => { e.preventDefault(); const v = !crouch; setCrouch(v); state.crouch = v; }}>DUCK</button>
        <button type="button" {...tap('melee')}>SABER</button>
        <button type="button" {...tap('swap')}>SWAP</button>
      </div>
    </>
  );
}
