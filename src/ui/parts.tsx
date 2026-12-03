import { film } from './film.ts';
import {
  memo, useEffect, useRef, useState, useSyncExternalStore,
  type CSSProperties, type MutableRefObject, type ReactNode,
} from 'react';
import { CONFIG } from '../engine/config.ts';
import { leverageText } from '../engine/fees.ts';
import type { GameState, RoundResult } from '../engine/types.ts';
import type { Tick } from '../feed/types.ts';
import type { FlashEvent } from './useGame.ts';
import { gameEdge } from './edge.ts';
import { startCountdownStep } from './countdown.ts';
import { Logo } from './Logo.tsx';
import { AccountMenu } from './AccountMenu.tsx';
import { liqLabel, purse, watchPurse } from './purse.ts';
import { session, watchSession } from '../auth/supabase.ts';
import { useCountUp } from './countup.ts';
import { type MenuPage } from './pages.tsx';

export const fmtScore = (x: number) => Math.round(x).toLocaleString('en-US');
/**
 * Money, with cents when cents are the scale of it. A stake of $1-$10 makes
 * every figure in a trade a few dollars, where rounding to the dollar would
 * show `+$0` for a real win; a $10,000 bank still reads as whole dollars.
 */
const cash = (x: number) => (Math.abs(x) < 1000
  ? Math.abs(x).toFixed(2)
  : fmtScore(Math.abs(x)));
export const fmtMoney = (x: number) => `${x < 0 ? '−' : ''}$${cash(x)}`;
/** Signed money — a loss has to read as a loss. */
export const fmtPnl = (x: number) => `${x >= 0 ? '+' : '−'}$${cash(x)}`;
export const fmtPct = (x: number) => `${(x * 100).toFixed(1)}%`;
/**
 * A price, with enough decimals to show a move that matters.
 *
 * HYPE trades near 80 in $0.001 steps, so one decimal hid whole moves — the
 * figure stood still while the line visibly travelled. Four-figure assets do
 * not need that resolution and look absurd with it, hence the split. The chart
 * tag uses the same function, so the two can never disagree.
 */
/**
 * Decimals enough to tell the barrier from the entry at the top of the ladder.
 *
 * Reported on LIT at about $4: at 5000x the entry read 4.048 and the liquidation
 * read 4.048 — the same number for two different prices. The engine was right;
 * the barrier at 5000x on $4.05 is $0.0008, under one displayed step of $0.001,
 * and from round five on the two tags were indistinguishable by construction.
 * Checked by walking the engine through all ten rounds: `b` is exactly `1/L`
 * every round, and only the third decimal was hiding it.
 *
 * So the resolution follows the price: four decimals under $10, where a 10000x
 * barrier is $0.0004 and needs the fourth; three under $1000, where HYPE at
 * $40 puts the same barrier at $0.004; one above, where BTC's is dollars.
 */
export const fmtPx = (px: number) =>
  (px >= 1000 ? px.toFixed(1) : px >= 10 ? px.toFixed(3) : px >= 1 ? px.toFixed(4)
    // Below a dollar the decimals follow the magnitude: PUMP trades near
    // 0.0057, where four decimals would show entry and barrier as one number.
    // Four past the first significant digit is a step of ~0.2 bp there.
    : px > 0 ? px.toFixed(Math.min(10, Math.ceil(-Math.log10(px)) + 4)) : px.toFixed(4));

// --- header ------------------------------------------------------------------

export function Header({ st, flash, clock, picks, paper }: {
  st: GameState;
  /**
   * What the round ring needs, and only the tournament has it. Practice runs
   * one unlimited round; a clock that never moves is furniture, and without
   * this the leverage cell is the plain number it always was.
   */
  clock?: {
    getState: () => GameState;
    clockOffset: MutableRefObject<number>;
    history: MutableRefObject<Tick[]>;
  };
  /**
   * The last exit, or null. Used only to colour the balance as it settles.
   *
   * Deliberately driven by the signal rather than by watching the number
   * change: the balance also moves when a stake is taken, and that is not a
   * result — nothing has been won or lost yet, the money has only moved from
   * one pocket to another. A watcher on the value would have to guess which
   * kind of change it was looking at; the signal already knows.
   */
  flash: FlashEvent | null;
  /** The stake and leverage pickers, where the mode offers them. */
  picks?: {
    stakes: readonly number[]; levs: readonly number[];
    pickStake: (v: number) => void; pickLeverage: (v: number) => void;
    /** A whole-dollar range for the stake, picked on the slider above the buttons. */
    range?: readonly [number, number] | null;
    /** The balance in whole dollars, for MAX; null while unknown. */
    held?: number | null;
  } | null;
  /** FREE RUN: the stake is paper, and the cell says so beside a real balance. */
  paper?: boolean;
}) {
  /*
   * The cells are declared once and ordered per mode, rather than written out
   * twice — the two modes differ in three cells and in where the money goes,
   * and a duplicated block is how those quietly drift apart.
   */
  /*
   * The three shared cells take their size and their alignment from the mode
   * rather than being written out twice — the modes differ in which cells they
   * show and in how they sit, and a duplicated block is how those quietly
   * drift apart.
   *
   * `align` only ever does anything in practice, where three cells are spread
   * across the width and want to read as one row: the balance against the left
   * edge, the leverage on the centre line, P&L against the right. In the
   * tournament six cells are already on a rhythm and all of them stay left.
   */
  type CellOpts = { big?: boolean; align?: 'mid' | 'end' };
  const cls = ({ align }: CellOpts) => 'cell' + (align ? ` ${align}` : '');
  const val = ({ big }: CellOpts, extra = '') =>
    `v mono${big ? ' big' : ''}${extra ? ` ${extra}` : ''}`;

  /*
   * Keyed on the signal's `seq` so React remounts the number and the animation
   * restarts — two trades closing the same way in a row still each get their
   * own settle, which is the same reason the exit flash is keyed that way.
   */
  const balance = (o: CellOpts = { big: true }) => (
    <div className={cls(o)} key="balance">
      <span className="k">balance</span>
      <span
        key={flash ? flash.seq : 'flat'}
        /*
          * `settle-up`, not `up`. The bare `up` and `down` are a global pair
          * that sets a colour permanently — they are what tints P&L — so
          * borrowing them here left the balance stuck in the outcome's colour
          * once the animation had finished handing control back to the base
          * style. Caught by sampling the computed colour rather than by
          * looking, which is the only way it shows: it looks correct for the
          * whole 1.2 s and then simply never goes white again.
          */
        className={val(o) + (flash ? ` settle settle-${flash.kind === 'win' ? 'up' : 'down'}` : '')}
      >
        {fmtMoney(st.balance)}
      </span>
    </div>
  );
  /*
   * Two different questions, and practice asks the other one.
   *
   * The tournament's P&L is the round's — every entry in it, the open one at
   * its mark — because a round is the unit that gets scored. Practice has no
   * rounds, so the same figure just accumulated over the whole session and was
   * a second, laggier copy of what the balance already says.
   *
   * Per trade it is `atRisk - STAKE`: `atRisk` is what the open position would
   * return right now, so the difference is the trade's own profit or loss.
   * Flat, there is no trade to report and the cell says so — the exit flash
   * has just announced what the last one returned, and repeating it here would
   * leave a stale number standing next to a live balance with nothing to say
   * which trade it belonged to.
   */
  const pnl = (o: CellOpts & { perTrade?: boolean } = {}) => {
    const amount = o.perTrade
      ? (st.position ? st.atRisk - st.position.stake : null)
      : (st.staked > 0 ? st.roundPnl : null);
    return (
      <div className={cls(o)} key="pnl">
        <span className="k">P&amp;L</span>
        <span className={val(o, (amount ?? 0) >= 0 ? 'up' : 'down')}>
          {amount === null ? '—' : fmtPnl(amount)}
        </span>
      </div>
    );
  };
  /*
   * The middle cell is a gauge in the tournament and a number in practice.
   *
   * A round is one leverage and one clock, so drawing them as one object says
   * so — the ring carries the leverage it belongs to and the seconds under it,
   * and the label above stays where the other two cells have theirs.
   */
  const leverage = (o: CellOpts = {}) => (
    <div className={cls(o)} key="leverage">
      {clock ? (
        <RoundRing {...clock}>
          <span className="k">leverage</span>
          <span className={val(o)}>{st.leverage}x</span>
        </RoundRing>
      ) : (
        <>
          <span className="k">leverage</span>
          <span className={val(o)}>{st.leverage}x</span>
        </>
      )}
    </div>
  );

  return (
    /*
     * Practice drops the panel and reads as a bare HUD — labels and numbers on
     * the page itself, the way an arcade cabinet puts its stats along the top.
     * With three cells and nothing to separate them from, a surface and a
     * border were drawing a box around numbers that did not need one. The
     * tournament keeps the panel: six cells including two clocks, and there
     * the box is what tells the eye where the readout ends and the chart
     * begins.
     */
    /*
     * One readout for both modes — balance, leverage, P&L — and no panel round
     * either of them.
     *
     * The tournament used to carry six cells including two clocks, and the box
     * was what told the eye where the readout ended and the chart began. It
     * now carries the same three practice does: the round number and the entry
     * count went with the entry cap, and the clock became the bar underneath,
     * where a whole round's worth of time can be read without counting digits.
     * With three cells there is nothing left to draw a box around.
     */
    // With a stake range the stake is set on the slider above the buttons
    // (17 Oct 2026) and the open trade's worth is the figure on the exit
    // button, so there is no header at all — the chart takes its height.
    picks?.range ? null :
    <header className={`header bare${clock ? ' ring' : ''}`}>
      {/*
        * Three cells: what you have, the terms, how it is going. The balance
        * against the left edge, the leverage on the centre line, P&L against
        * the right — label and number moving together, so it reads as one row
        * rather than as three things side by side.
        *
        * **P&L is the open trade in both modes now.** The tournament used to
        * report the round's — every entry in it, the open one at its mark —
        * on the reasoning that a round is the unit that gets scored. What that
        * gave the player mid-trade was a figure the position they are watching
        * only partly explains, and the round's total is already the balance's
        * job by the time the bell goes. `atRisk - STAKE` answers the question
        * somebody actually has with a position open: what is this one worth
        * right now.
        *
        * Flat it reads `—` rather than the last trade's number, which would
        * be a stale figure beside a live balance with nothing to say which
        * trade it belonged to.
        */}
      {picks ? (
        /*
         * 12 Oct 2026: the stake and the leverage are the two things a player
         * sets before each trade, so they take the two cells that used to
         * report the bank and a fixed leverage. Locked while a trade is open
         * or in flight — they apply to the next entry, and showing the open
         * position's own values is what the cells say then.
         */
        <>
          <Picker
            label={paper ? 'paper stake' : 'stake'} value={st.stake} options={picks.stakes} onPick={picks.pickStake}
            format={(v) => `$${v}`} locked={!!st.position || !!st.pending}
          />
          {picks.levs.length > 1 ? (
            <Picker
              label="leverage" value={st.leverage} options={picks.levs} onPick={picks.pickLeverage}
              format={(v) => `${v}x`} locked={!!st.position || !!st.pending} align="mid"
            />
          ) : (
            // One leverage on offer is a fact, not a choice — 17 Oct 2026, on
            // the owner's call it is said on the title screen and the middle
            // of the header stays empty: stake on the left, P&L on the right.
            <div className="cell" key="lev" />
          )}
        </>
      ) : (
        <>
          {/*
            * FREE RUN shows its fixed stake where the balance was — 14 Oct
            * 2026, on the owner's call. The paper bank is not a figure worth
            * reading; what a press risks is. The ladder keeps its balance,
            * which is its score.
            */}
          {paper ? (
            <div className={cls({})} key="stake">
              <span className="k">paper stake</span>
              <span className={val({ big: true })}>{fmtMoney(st.stake)}</span>
            </div>
          ) : balance({ big: true })}
          {/* FREE RUN's 3000x is fixed and said on the title screen (17 Oct 2026). */}
          {paper ? <div className="cell" key="lev" /> : leverage({ big: true, align: 'mid' })}
        </>
      )}
      {pnl({ big: true, align: 'end', perTrade: true })}
    </header>
  );
}

/**
 * The two corner marks: the logo top left, the mute switch top right.
 *
 * Out of the panel and pinned to the viewport. Neither belongs among the
 * numbers — one is the brand and the other is a preference — and both want the
 * corners a player's eye and thumb already go to.
 */
/**
 * LIQ beside the mark — 12 Oct 2026. Earned only from liquidations in COIN
 * RUN, `LIQ_PER_USDC` for every dollar a liquidation took, and counted up as
 * it arrives. Nothing is shown until there is an account to have earned any.
 */
export function LiqCount() {
  const p = useSyncExternalStore(watchPurse, purse);
  // Signed out, nothing: the mark stands alone until there is an account to
  // count for (13 Oct 2026, asked for). Signed in and not yet known, a dash —
  // never a 0 that then jumps back to the real figure.
  const who = useSyncExternalStore(watchSession, session);
  const c = useCountUp(p.liq, 1400, 'liq');
  if (!who && !film()) return null;
  if (c === null) return <span className="corner-liq mono" aria-label="LIQ loading">—</span>;
  const n = c;
  return (
    <span className="corner-liq mono" aria-label={`${liqLabel(n)} LIQ`}>
      {liqLabel(n)}
    </span>
  );
}

/**
 * One header cell that is also a choice: the value, and under it a short list
 * to pick from. A list rather than a slider — on a phone, with the price
 * running, a slider is a thing you overshoot.
 */
const dollars = (v: number) => '$' + v.toLocaleString('en-US');
const stakeWord = (v: number) => (v === 0 ? 'FREE' : dollars(v));

/**
 * The stops the slider snaps to: dense where small stakes live, sparse above.
 * Up to $100 there are 25 of them and $20 is the thirteenth — the centre of
 * the track, where a new player's stake opens (17 Oct 2026, the owner's call).
 */
const SLIDER_STEPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 35, 40, 45, 50, 60, 70, 75, 80, 90, 100,
  125, 150, 175, 200, 250, 300, 350, 400, 450, 500, 600, 700, 750, 800, 900, 1000];

/**
 * The stake, chosen above LONG and SHORT — 17 Oct 2026, picked from seven
 * controls tried side by side. A mint filament with the stake written inside
 * the thumb, a dark rounded square ringed in mint, glowing more as the stake
 * grows.
 *
 * It lives in a dock the size of the button row, hung 10 px above it with no
 * height of its own, so the chart keeps every pixel; and it leaves while a
 * trade is open or in flight, when the stake cannot change. The stops are the
 * mode's range cut from `SLIDER_STEPS`; a stake between stops (a remembered
 * figure from the old typed field) is moved onto the next one up.
 */
export function StakeSlider({ st, picks, hide }: {
  st: GameState;
  /** Stepped aside for the share plate after a liquidation; kept mounted so it keeps the stake. */
  hide?: boolean;
  picks: {
    pickStake: (v: number) => void; range?: readonly [number, number] | null; held?: number | null;
    /** Offered where FREE is a stake (COIN RUN): its stop comes first, and whether it is picked now. */
    free?: boolean;
    /** A click per stop the player moves the slider across. */
    stakeTick?: (f: number) => void;
  };
}) {
  const lo = picks.range?.[0] ?? 1;
  const hi = picks.range?.[1] ?? 1000;
  // FREE — 3 Nov 2026 — is the stop before the first dollar, written as the word.
  const steps = [...(picks.free !== undefined ? [0] : []), ...SLIDER_STEPS.filter((v) => v >= lo && v <= hi)];
  const current = picks.free ? 0 : st.stake;
  /*
   * COIN RUN opens on what the balance covers — 17 Oct 2026, on the owner's
   * call: $20, or under $20 the largest stop the balance can pay for, and it
   * follows the balance (down after a loss, back up after a deposit) for as
   * long as the player has not touched the slider. Once they have, their pick
   * stands, above the balance too — the buttons then give way to `deposit to
   * trade` (`Controls`). A drag that stopped at the balance was tried for an
   * hour and taken back. The track keeps its full range, so $20 stays the
   * centre. FREE RUN has no balance (`held` is null) and so no cap.
   */
  const capAt = picks.held == null ? steps.length - 1
    : Math.max(0, steps.reduce((k, v, i) => (v <= picks.held! ? i : k), -1));
  // A stake between stops (none should reach here, but the relay's rules
  // could) goes to the next stop up.
  const stopOf = (v: number) => { const i = steps.findIndex((x) => x >= v); return i < 0 ? steps.length - 1 : i; };
  const want = useRef(stopOf(current));
  const touched = useRef(false);
  const at = touched.current ? want.current : Math.min(want.current, capAt);
  const trading = !!st.position || !!st.pending;
  useEffect(() => {
    if (!trading && steps.length && steps[at] !== current) picks.pickStake(steps[at]!);
  }, [trading, current, at, steps.length]);
  if (!picks.range || steps.length < 2) return null;
  const n = steps.length;
  const f = at / (n - 1);
  const pick = (i: number) => {
    touched.current = true;
    const next = Math.max(0, Math.min(n - 1, i));
    // Only the player's own moves click — not the slider following the balance.
    if (next !== at) picks.stakeTick?.(next / (n - 1));
    want.current = next;
    picks.pickStake(steps[want.current]!);
  };
  const away = trading || !!hide;
  return (
    <div className={'stakedock' + (away ? ' away' : '')} aria-hidden={away} style={{ ['--f' as string]: String(f) }}>
      <div className="stakedock-inner">
        <input
          type="range" min={0} max={n - 1} step={1} value={at}
          disabled={away} tabIndex={away ? -1 : 0}
          aria-label="Stake" aria-valuetext={stakeWord(steps[at]!)}
          onChange={(e) => pick(Number(e.target.value))}
        />
        {/* The line and the thumb are drawn here; the native ones are a clear hit area. */}
        <span className="stake-line" aria-hidden />
        <span className="stake-thumb mono" aria-hidden>{stakeWord(steps[at]!)}</span>
      </div>
    </div>
  );
}

function Picker({ label, value, options, onPick, format, locked, align }: {
  label: string;
  value: number;
  options: readonly number[];
  onPick: (v: number) => void;
  format: (v: number) => string;
  locked: boolean;
  align?: 'mid' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  useEffect(() => { if (locked) setOpen(false); }, [locked]);
  return (
    <div className={'cell picker' + (align ? ` ${align}` : '')} ref={box}>
      <span className="k">{label}</span>
      <button
        className={'v mono big picker-btn' + (locked ? ' locked' : '')}
        disabled={locked}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(e) => { e.currentTarget.blur(); setOpen((v) => !v); }}
      >
        {format(value)}<span className="picker-caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className="picker-list" role="listbox" aria-label={label}>
          {options.map((o) => (
            <button
              key={o}
              role="option"
              aria-selected={o === value}
              className={'picker-opt mono' + (o === value ? ' on' : '')}
              onClick={() => { onPick(o); setOpen(false); }}
            >
              {format(o)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Corners({ soundOn, onToggleSound, onLeave, onSignOut, onPage }: {
  soundOn: boolean;
  onToggleSound: () => void;
  /**
   * What Sign out does here. In a tournament it has to ask first and then take
   * the player home, because a run that no longer belongs to anybody is not a
   * run — the title screen has no such problem and lets the menu do it
   * directly.
   */
  onSignOut?: () => void;
  /**
   * What the mark does. Practice leaves at once; a tournament asks first,
   * because leaving one loses it — only a finished run is a result, so a
   * stray press on the way out costs thirteen minutes and every coin in them.
   */
  onLeave: () => void;
  /**
   * What About, Terms and Privacy do here. They are destinations of their own
   * now, so reaching one from a game is leaving the game — which a tournament
   * asks about first, exactly as `onLeave` and `onSignOut` do.
   */
  onPage?: (id: MenuPage) => void;
}) {
  return (
    <>
      {/*
        * The mark is the way out.
        *
        * It was inert decoration, and a game with no exit but the browser's
        * back button is a game you have to know how to leave. A logo going
        * home is the convention every site already teaches.
        */}
      <button
        className="corner-logo ghost"
        onClick={onLeave}
        aria-label="Back to the title screen"
        title="Back to the title screen"
      >
        <Logo size={26} />
        <LiqCount />
      </button>
      <AccountMenu soundOn={soundOn} onToggleSound={onToggleSound} onSignOut={onSignOut} onPage={onPage} />
    </>
  );
}

// --- feed badge --------------------------------------------------------------

/**
 * The feed, in the corner where a status light belongs.
 *
 * The dot is a heartbeat rather than decoration: it blinks only while prices
 * are actually arriving, so a stopped dot means a stopped feed and needs no
 * wording. Colour carries the same thing again — mint alive, our red otherwise
 * — because a blink is easy to miss on a screen that is already moving.
 *
 * "Live" means the socket is up *and* ticks are coming. Checking only the
 * socket made the dot contradict the banner: it kept blinking mint through a
 * seven-second silence while the screen said there had been no price update.
 * The threshold is the same one the banner and the void rule use, so the two
 * cannot disagree again.
 */
export function FeedBadge({ status, silentMs, label }: {
  status: string;
  silentMs: number;
  label: string;
}) {
  const live = status === 'live' && silentMs < CONFIG.FEED_GAP_VOID_MS;
  /*
   * A word, not a rate — and the rate went because it stopped being a fact.
   *
   * `5.0 ticks/s` was worth reading on the exchange's book, where the rate
   * varies with the market and a falling number was the first sign of trouble.
   * The aggregate publishes on a 200 ms timer, so it reads 5.0 and only 5.0
   * for as long as anything at all is arriving: a constant printed to one
   * decimal, dressed as a measurement.
   *
   * What the light is for is the one bit underneath it — is this feed alive —
   * and that is now said in a word beside a dot that already says it in
   * colour. Anything more detailed belongs in `__hl.dump()`, which is where
   * the frame counters and the tick gaps already live.
   */
  const state = live
    ? 'LIVE'
    : status === 'live'
      ? `SILENT ${(silentMs / 1000).toFixed(0)}s`
      : status.toUpperCase();
  return (
    <div className={'feedbadge mono' + (live ? ' live' : '')}>
      {/* The asset first, then the dot on the centre line, then the state —
          the same three columns as before with the sides swapped, so the dot
          stays centred whatever the two words happen to measure. */}
      <span>{label}</span>
      <span className="feedbadge-dot" aria-hidden="true" />
      <span>{state}</span>
    </div>
  );
}

// --- exit bar ----------------------------------------------------------------

/**
 * Pulse period of the exit bar, in bands rather than as a continuous function
 * of danger.
 *
 * A CSS animation whose duration changes mid-flight jumps its phase, and the
 * state publishes 25 times a second — recomputing the period from `distance`
 * every time would leave the bar juddering instead of breathing. Six steps are
 * enough to feel it accelerate, and the jump happens only on crossing a band.
 *
 * It deliberately matches what the ear already gets: the audio pulse speeds up
 * on the same signal, so sight and sound are one warning rather than two.
 */
const PULSE_BANDS: readonly (readonly [number, number])[] = [
  [0.92, 280],
  [0.82, 400],
  [0.7, 560],
  [0.55, 760],
  [0.35, 1000],
  [0, 0], // calm: no pulse at all, so its arrival means something
];
const pulseMs = (danger: number) => PULSE_BANDS.find(([from]) => danger >= from)![1];

// --- outcome flash ----------------------------------------------------------

/**
 * The whole-screen flash on an exit that mattered.
 *
 * Timed to the cooldown, which is dead time anyway: the player cannot re-enter
 * during it, so this is the one moment a full-screen overlay costs nothing.
 * A fast wash carries the verdict in, dark against the wash the way the LONG
 * and SHORT plates' labels are; as the wash falls away the text takes the
 * wash's own colour and drifts up.
 *
 * Three outcomes, one animation, differing in colour and in where the text
 * goes. The direction is the grammar — up is yours, down is gone, and the one
 * that does not move is the one you did not choose.
 *
 * The figure is what the close **returned**, not the profit: $1,123 rather
 * than +$123, and $877 rather than −$123. Whether it went well is already
 * said three times over by the colour, the heading and the stake being a round
 * thousand; what the player does not otherwise know at that instant is how
 * much came back.
 *
 * A cut loss takes **the colour the exit bar was wearing at the close**, not a
 * flat red. The colour on this control has always meant distance to the
 * barrier rather than outcome, and keeping that meaning tells the player
 * something the amount does not: whether they got out at amber or at red. The
 * figure beside it already says whether they won. A liquidation is at the
 * barrier by definition, so its red is the same rule reaching its end.
 *
 * Keyed on the signal's `seq` by the caller so each event remounts it — two
 * identical outcomes in a row still animate separately.
 */
export function EventFlash({ event, text }: {
  event: FlashEvent;
  /** The figure as the caller writes it — CANDLES pays whole dollars, so `$160`, not `$160.00`. */
  text?: string;
}) {
  return (
    <div
      className={`eventflash ${event.kind}${event.kind === 'liquidated' && event.liq ? ' earned pays' : ''}${
        event.kind === 'win' && event.pays ? ' pays' : ''}`}
      style={{
        '--flash-dur': `${CONFIG.COOLDOWN_MS}ms`,
        ...(event.kind === 'loss'
          ? { '--danger-pct': `${(event.danger * 100).toFixed(1)}%` }
          : null),
      } as CSSProperties}
    >
      <div className="eventflash-wash" />
      <div className="eventflash-text mono">
        {/*
          * Lower case, and in the wordmark's own face — the `.mono` stack,
          * which leads with Menlo. This flash and the title screen are the two
          * places the game announces something, and they are meant to read as
          * one treatment rather than two.
          */}
        {text ?? (event.kind === 'liquidated'
          ? (event.liq ? `+${liqLabel(event.liq)}` : 'liquidated')
          : event.label ?? fmtMoney(event.banked))}
      </div>
    </div>
  );
}

// --- controls ------------------------------------------------------------------

/**
 * The colour of a pressed LONG or SHORT running out of the button while the
 * open waits for its fill — 19 Oct 2026, asked for. It drains toward the
 * middle of the screen, LONG rightward and SHORT leftward. The
 * button reads `filling…` meanwhile, and a second copy of it rides on the
 * colour in the plate's dark ink, so the word reads on both sides of the edge.
 *
 * The duration is read once, at the press, from the order's own fill moment
 * less the drawn edge — not less `st.now`, the last released tick, which runs
 * up to a quote step behind the edge and made the colour still a tenth full
 * when the trade opened. Re-reading it each render would restart a CSS
 * animation already running. Keyed on `fillAt`, so each press gets its own.
 */
function Drain({ label, until, now }: { label: string; until: number; now: number }) {
  const [ms] = useState(() => Math.max(0, until - now));
  return (
    <span className="drain" style={{ '--drain-ms': `${ms}ms` } as CSSProperties} aria-hidden>
      {label}
    </span>
  );
}

export function Controls({ st, feedStatus, silentMs, feedLabel, onOpen, onStop, tradeBlock, onDeposit, dock, edgeNow }: {
  st: GameState;
  feedStatus: string;
  silentMs: number;
  feedLabel: string;
  onOpen: (dir: 1 | -1) => void;
  onStop: () => void;
  /** Real money: why a stake cannot be taken now, or null. */
  tradeBlock?: string | null;
  /** Opens the deposit window, offered when the balance is the obstacle. */
  onDeposit?: () => void;
  /** The stake slider trial: a glass plate floating just above the buttons. */
  dock?: ReactNode;
  /** The drawn edge in game time — where the chart is now, ahead of `st.now`. */
  edgeNow?: () => number;
}) {
  const cooling = st.cooldownLeftMs > 0;
  // An order in flight: pressed, accepted, waiting for its fill a second on.
  // The pressed button itself reads `filling…` while its colour runs out, so
  // the slot between the buttons stays empty.
  const opening = st.pending?.kind === 'open' ? st.pending.dir : null;
  const closing = st.pending?.kind === 'stop';
  const block = opening !== null
    ? null // the pressed button says it, while its colour runs out
    : cooling
      ? `cooldown ${(st.cooldownLeftMs / 1000).toFixed(1)}s`
      : !st.position && tradeBlock
        ? tradeBlock
        : !st.canOpen && !st.position
          ? st.blockReason
          : null;
  const canOpen = st.canOpen && !tradeBlock;
  // The multiplier is the number on the button now: it is what the bar is a
  // bar *of*, and it used to sit over the chart in a second place entirely.
  // `x`, not the multiplication sign: the panel already writes leverage as
  // `3000x`, and one idiom for a multiple beats two on one screen. U+00D7 also
  // sits on the maths axis, which reads thin beside digits this heavy.
  const mult = `${(st.position?.m ?? 1).toFixed(2)}x`;
  const room = Math.max(0, Math.min(1, st.distance));
  const danger = 1 - room;
  // A button left holding focus would steal the space bar for itself.
  const blur = (e: { currentTarget: HTMLButtonElement }) => e.currentTarget.blur();
  return (
    <div className="controls">
      {dock}
      {st.position ? (
        // The exit control is the distance bar: the thing you stare at is the
        // thing you press, and the number on it is what pressing it pays.
        <button
          className={`btn stopbar${closing ? ' closing' : ''}`}
          disabled={closing}
          onClick={(e) => { blur(e); onStop(); }}
          title={`Close at ${mult} for ${fmtMoney(st.atRisk)} (${fmtPnl(st.atRisk - CONFIG.STAKE)}) — space`}
          aria-label={`Close position at ${mult}, ${fmtMoney(st.atRisk)}, ${fmtPnl(st.atRisk - CONFIG.STAKE)}`}
          style={{
            // Colour, glow and pulse all hang off one number, so they cannot
            // tell the player different things.
            '--danger': danger.toFixed(3),
            '--danger-pct': `${(danger * 100).toFixed(1)}%`,
            '--pulse': `${pulseMs(danger)}ms`,
          } as CSSProperties}
        >
          {/*
            * The number twice, so it can be dark on the plate like LONG and
            * SHORT are and still be readable once the bar has shrunk past it.
            * The light copy is underneath; the dark one lives inside the fill,
            * stretched back to the button's full width so it lands in the same
            * place, and is clipped by the fill's own overflow. The split then
            * falls exactly on the bar's head — no colour switch to time, and
            * nothing unreadable at any width.
            */}
          <span className="stopbar-label">
            <b className="mono">{mult}</b>
          </span>
          <span className="stopbar-fill" style={{ width: `${room * 100}%` }}>
            <span
              className="stopbar-ghost"
              style={{ width: room > 0.001 ? `${100 / room}%` : '100%' }}
            >
              <b className="mono">{mult}</b>
            </span>
          </span>
        </button>
      ) : tradeBlock === 'deposit to trade' && onDeposit ? (
        // The stake is more than the balance: the two buttons give way to the
        // one thing that can be done about it (17 Oct 2026, asked for).
        <button className="btn deposit-plate mono" onClick={(e) => { blur(e); onDeposit(); }}>
          deposit to trade
        </button>
      ) : (
        <div className="controls-row">
          <button className={`btn long${opening === 1 ? ' filling' : ''}`} disabled={!canOpen} onClick={(e) => { blur(e); onOpen(1); }}>
            {opening === 1 ? 'filling…' : 'LONG'}
            {opening === 1 && <Drain key={st.pending!.fillAt} label="filling…" until={st.pending!.fillAt} now={edgeNow?.() ?? st.now} />}
          </button>
          <button className={`btn short${opening === -1 ? ' filling' : ''}`} disabled={!canOpen} onClick={(e) => { blur(e); onOpen(-1); }}>
            {opening === -1 ? 'filling…' : 'SHORT'}
            {opening === -1 && <Drain key={st.pending!.fillAt} label="filling…" until={st.pending!.fillAt} now={edgeNow?.() ?? st.now} />}
          </button>
          {/*
            Why you cannot enter, in the gap between the two buttons rather
            than in a line below them. The countdown and the block reason are
            the same statement — "not now" — so they share one slot instead of
            competing for the eye in two places.
          */}
          {block && <span className="controls-block warn mono">{block}</span>}
        </div>
      )}
      {/*
        Under the buttons: the feed, and nothing else. The terms of the open
        trade used to read here and were dropped — direction and entry are
        already on the chart as the entry line, and the barrier as `liq`.
      */}
      <div className="controls-meta">
        <FeedBadge status={feedStatus} silentMs={silentMs} label={feedLabel} />
      </div>
    </div>
  );
}

// --- counterfactual --------------------------------------------------------------

export function Counterfactual({ r }: { r: RoundResult }) {
  if (r.voided) {
    const why =
      r.voidReason === 'tick-gap'
        ? 'hole in exchange data'
        : r.voidReason === 'socket'
          ? 'connection dropped'
          : 'feed went silent';
    return (
      <p className="cf-void">
        Connection lost for more than {CONFIG.FEED_GAP_VOID_MS / 1000}s — this round does
        not count. No points were awarded for it, and that is not your fault.
        <br />
        <span className="muted">
          Cause: {why}, gap {(r.voidGapMs / 1000).toFixed(1)}s.
        </span>
      </p>
    );
  }
  return (
    <div className="cf">
      {/*
        * The two multipliers carry no money any more.
        *
        * They used to read `2.53x → +$1,530`, and the dollars were the stake
        * times the multiplier less one — arithmetic the player can neither
        * check nor use, on a figure that is not what they got. What the row is
        * about is how far the position went, and that is the multiple. The
        * money that actually moved is the row below.
        */}
      {/*
        * `0.00x` when every position was liquidated, and `no entry` only when
        * there really was none. Keying the wording on the number made a round
        * that was traded and lost read as a round nobody played.
        */}
      <Row
        label="your best exit"
        value={r.entries ? `${r.yourBestM.toFixed(2)}x` : 'no entry'}
        note={r.entries ? 'the best close you actually took' : ''}
      />
      <Row
        label="best achievable"
        value={`${r.bestM.toFixed(2)}x`}
        note={
          r.bestDir
            ? `${r.bestDir === 1 ? 'long' : 'short'}, entry at ${new Date(r.bestEntryT ?? 0).toLocaleTimeString('en-US')}`
            : 'the market offered nothing beyond the entry'
        }
      />
      {/*
        * `PnL`, not a sentence. The stake is a constant and the return is the
        * stake plus this number, so spelling both out was three figures for
        * one fact — and the label is the only one on the screen that grew to
        * a line of prose.
        */}
      <Row
        label={r.entries ? 'PnL' : 'you sat this one out'}
        value={r.entries ? fmtPnl(r.pnl) : '$0'}
        note={`balance ${fmtMoney(r.balanceAfter)}`}
        strong
        negative={r.pnl < 0}
      />
    </div>
  );
}

function Row({ label, value, note, strong, negative }: {
  label: string; value: string; note: string; strong?: boolean; negative?: boolean;
}) {
  return (
    <div className={'cf-row' + (strong ? ' strong' : '') + (negative ? ' loss' : '')}>
      <span className="cf-label">{label}</span>
      <span className="cf-value mono">{value}</span>
      {note && <span className="cf-note">{note}</span>}
    </div>
  );
}

/**
 * The leverage the next round will carry.
 *
 * Read from the schedule rather than from the state, because the state still
 * describes the round that just ended — asking it during the break would
 * announce the wrong number. Falls back to nothing announced at all when there
 * is no schedule: with an adaptive barrier the leverage is a consequence of a
 * volatility estimate that has not been taken yet, and inventing it here would
 * be a promise the engine has not made.
 */
function nextLeverage(index: number): number | string {
  const sched = CONFIG.LEVERAGE_BY_ROUND;
  return sched ? sched[Math.min(index, sched.length - 1)] : '—';
}

/**
 * The round clock, as a ring around the leverage.
 *
 * It was a bar across the whole viewport under the readout, and before that a
 * figure in a panel. The bar's argument still holds and this keeps it: how
 * much is left should be a length rather than a number to parse, readable
 * without being looked at while the eye is on the chart.
 *
 * What the ring adds is that the length is now *around the thing it belongs
 * to*. A round is one leverage and one clock, and drawing them as one object
 * says so — a gauge rather than two readings that happen to share a screen.
 *
 * It also very nearly pays for itself: the full-bleed bar took 24 px of height
 * across the whole screen, and the ring takes that back inside a cell that
 * existed anyway.
 *
 * Only the tournament has one. Practice runs a single unlimited round, and a
 * clock that never moves is furniture.
 */
export const RoundRing = memo(function RoundRing({
  getState, clockOffset, history, children,
}: {
  getState: () => GameState;
  clockOffset: MutableRefObject<number>;
  history: MutableRefObject<Tick[]>;
  /** The cell's own label and value, wrapped rather than replaced. */
  children: ReactNode;
}) {
  const arcRef = useRef<SVGCircleElement | null>(null);

  /*
   * Driven by the same clock the chart's right edge runs on, not by `msLeft`.
   *
   * `msLeft` is the deadline less the engine's clock, and the engine's clock
   * is the last *released* tick — so it stands still between messages and then
   * jumps. Measured on the deployed relay: gaps of 126 ms at the median, 1734
   * at p99 and 5248 at worst, which on a clock is a visible lurch. `gameEdge`
   * advances every frame whether or not a message arrived, and the deadline is
   * subtracted from that.
   *
   * The loop writes to the DOM directly and the component is memoised, for the
   * same reason the chart is: `publish` sets state twenty-five times a second,
   * and a ring re-rendering on each of those would still only move when the
   * engine's clock did.
   */
  useEffect(() => {
    let raf = 0;
    let lastOffset = '';
    let lastLate = false;
    let lastEmpty = false;

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const arc = arcRef.current;
      if (!arc) return;

      const st = getState();
      let remains = 0;
      let ms = 0;
      if (st.phase === 'ROUND') {
        const h = history.current;
        const newestT = h.length ? h[h.length - 1].t : st.phaseEndT;
        const edge = gameEdge(performance.now(), clockOffset.current, newestT);
        ms = Math.max(0, Math.min(CONFIG.ROUND_MS, st.phaseEndT - edge));
        remains = ms / CONFIG.ROUND_MS;
      }

      /*
       * The arc is what is left, and it is eaten **clockwise** from twelve.
       *
       * The sign is the whole of it. A positive `stroke-dashoffset` shifts the
       * pattern backwards, leaving the arc anchored at twelve with its far end
       * retreating anticlockwise — which is what this did at first and reads
       * as the wrong way round. Negative shifts it forwards, so the visible
       * stretch runs from the elapsed point to the end of the path: the
       * remaining arc's leading edge sweeps clockwise and the gap opens behind
       * it, the way a dial empties.
       */
      const offset = (-CIRC * (1 - remains)).toFixed(2);
      if (offset !== lastOffset) { arc.style.strokeDashoffset = offset; lastOffset = offset; }

      /*
       * No digits inside. The ring is the clock, and a number would be the
       * same fact twice in a space that has room for one. What it costs is the
       * exact second, which mattered most in the last ten — and those are
       * already announced twice over: the arc turns amber and the countdown
       * ticks once a second, rising.
       */

      // The same ten seconds the countdown ticks over, so colour and sound are
      // one warning rather than two.
      const late = st.phase === 'ROUND' && ms < 10_000;
      if (late !== lastLate) { arc.classList.toggle('late', late); lastLate = late; }

      // A round cap draws a dot on a zero-length dash, so an empty ring wore a
      // bead at twelve through every warm-up and break. Hidden rather than
      // capped square: the ends are round while there is an arc to end.
      const empty = remains <= 0;
      if (empty !== lastEmpty) { arc.classList.toggle('empty', empty); lastEmpty = empty; }
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [getState, clockOffset, history]);

  return (
    <div className="roundring">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle className="roundring-track" cx="50" cy="50" r={R} />
        <circle
          ref={arcRef}
          className="roundring-arc"
          cx="50" cy="50" r={R}
          style={{ strokeDasharray: CIRC, strokeDashoffset: CIRC }}
        />
      </svg>
      {/*
        * The cell's own label and value, at the size the other two cells use.
        * The ring wraps them rather than replacing them: shrinking the pair to
        * fit a smaller circle made LEVERAGE the one reading on the row that
        * had to be leaned in for.
        */}
      {children}
    </div>
  );
});

/** Ring geometry, in the SVG's own 100-unit box. */
const R = 44;
const CIRC = 2 * Math.PI * R;

/**
 * The count into round one: a white digit in the middle of the screen, with
 * `$PUMP` in mint to its left and the leverage in red to its right.
 *
 * It runs on the wall clock from the instant the screen appeared — not from
 * the first tick, which is what it did for a day and which held the first
 * digit on screen for as long as the socket took to open. The engine's round
 * one is gated on `startAt`, derived in `useGame` from this same clock when
 * the first live tick is released, so the round opens as the count ends.
 *
 * No backdrop. The chart is already drawn from the snapshot and the digit sits
 * over it in the title's own treatment — the third place the game announces
 * something, after the name and the liquidation. Keyed on the digit so each
 * one arrives with its own pop; the pop is off under reduced motion and the
 * digit simply changes.
 */
export function Countdown({ st, since, ms, coin, lev }: { st: GameState; since: number; ms: number; coin: string; lev: number }) {
  const digit = () => startCountdownStep(st.phase, ms - (performance.now() - since));
  const [n, setN] = useState(digit);
  // Re-read the clock often enough that a digit lands within a frame of its
  // second; the state only changes five times, so the re-renders are five.
  useEffect(() => {
    const id = setInterval(() => setN(digit()), 40);
    return () => clearInterval(id);
  });
  if (st.phase !== 'WARMUP' || n < 1) return null;
  return (
    <div className="countdown" role="timer" aria-live="polite" aria-label={`Round one in ${n}`}>
      {/* What is about to be traded, either side of the digit: the asset in
        * mint, the leverage in the brand red. The digit is the centre of the
        * row, so the two labels take equal columns and it stays mid-screen. */}
      <div className="countdown-row mono">
        <span className="countdown-coin">${coin}</span>
        <span className="countdown-digit" key={n}>{n}</span>
        <span className="countdown-lev">{leverageText(lev)}</span>
      </div>
    </div>
  );
}

export function Intermission({ st }: { st: GameState }) {
  const r = st.rounds[st.rounds.length - 1];
  if (!r) return null;
  return (
    <div className="overlay">
      <div className="panel">
        <h2>Round {r.index + 1} closed</h2>
        <Counterfactual r={r} />
        {/*
          * What is coming, not just how long until it comes.
          *
          * The break used to say only "next round in 9s", which is a wait with
          * nothing in it. The number of the round and the leverage it carries
          * are the two things the player is about to be judged on, and the
          * leverage climbs every round — reading 5000x here is what makes the
          * ladder something you feel rather than something the panel mentions
          * once the round has already started.
          */}
        {/*
          * `next` sits above in the countdown's own voice — small and muted,
          * the same weight as `Starts in 10s` below. It went inside the big
          * line first, as `Next round 2`, which put a word the size of the
          * number beside it and made the line about the word.
          */}
        <div className="upnext-label">next</div>
        <div className="upnext">
          <span className="upnext-round mono">Round {r.index + 2}</span>
          <span className="upnext-dot" aria-hidden="true">·</span>
          <span className="upnext-lev mono">{nextLeverage(r.index + 1)}x</span>
        </div>
        <div className="next">
          {/*
            * The countdown, and nothing beside it. "N stakes in hand" was the
            * balance divided by a constant — the balance is already on the
            * screen, and a second number derived from it competes with the one
            * thing this line is for.
            */}
          {st.msLeft <= 0 && st.warmupLeftS > 0 ? (
            // The break is over, but σ is still re-warming after an outage.
            <>Waiting for the feed to re-warm: {st.warmupLeftS}s</>
          ) : (
            <>Starts in {Math.ceil(st.msLeft / 1000)}s</>
          )}
        </div>
      </div>
    </div>
  );
}
