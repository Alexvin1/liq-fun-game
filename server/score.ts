import { CONFIG, type Config } from '../src/engine/config.ts';
import { createGame } from '../src/engine/game.ts';
import type { Dir, RoundResult } from '../src/engine/types.ts';
import type { Tick } from '../src/feed/types.ts';

/**
 * One thing the player did, and when they did it.
 *
 * This is what a session is, as far as the server is concerned. Not a balance —
 * a balance is a claim, and a browser can claim anything. Decisions plus the
 * feed are enough to rebuild the balance, and the feed is the server's own.
 *
 * `t` is game time, the delayed edge the player was actually looking at, not
 * wall-clock arrival. Two players on different continents pressing at the same
 * point in the market must get the same entry price, and arrival time would
 * hand the nearer one a better one.
 */
export type Decision =
  | { t: number; kind: 'open'; dir: Dir }
  | { t: number; kind: 'stop' };

export type SessionResult = {
  balance: number;
  eliminated: boolean;
  rounds: RoundResult[];
  /** Decisions the engine refused — cooldown, entry cap, no position to close. */
  rejected: number;
  /**
   * Every entry the replay actually opened, at the price the tape gave it.
   *
   * The audit trail. A referee that only returns a number can say a player is
   * wrong but not where, and the first disputed score is the one that needs
   * this. It is also the only place the ordering rule below is directly
   * observable, which is what makes it testable.
   */
  entries: { t: number; dir: Dir; px: number }[];
};

/**
 * Replay a session from its decisions against the canonical tape.
 *
 * The engine is the referee, unchanged and unwrapped. That is only possible
 * because `engine/` imports nothing from React and nothing from `feed/`: the
 * calibration script has always run the same code, and the rule written for
 * calibration turns out to buy this too.
 *
 * **A decision applies after every tick at or before its timestamp.** That is
 * what the browser does — it dispatches ticks up to the edge, then the click —
 * so the boundary case, a decision stamped exactly on a tick, has to land on
 * the same side here or the entry price differs by one tick. It is the one
 * ordering rule in this file and it is pinned by a test.
 *
 * The tape must start where the player's did, warm-up included: the barrier
 * comes out of a volatility estimate built from the ticks before the round,
 * so a session scored from a later origin gets a different barrier and a
 * different answer.
 */
export function scoreSession(
  ticks: readonly Tick[],
  decisions: readonly Decision[],
  cfg: Config = CONFIG,
  /** The client's round-one start, as accepted by the relay; null means the first tick. */
  startAt: number | null = null,
): SessionResult {
  const g = createGame({ cfg, computeCounterfactual: true, startAt });
  const pending = [...decisions].sort((a, b) => a.t - b.t);
  const entries: SessionResult['entries'] = [];
  let d = 0;
  let rejected = 0;

  /*
   * What the engine did is read off its own signals, not inferred from how the
   * state looks straight after a decision.
   *
   * It used to be inferred: an open counted if the entry count moved, a stop
   * if the position vanished. That holds only while a press and a fill are the
   * same moment. With `FILL_DELAY_MS` they are a second apart, so every
   * decision looked refused and the entry list came back empty — while the
   * balance still matched, which is exactly the shape of bug nobody notices.
   * `ordered` is emitted on an accepted press and `opened` on the fill, so the
   * two questions get their own answers at any delay.
   */
  let cursor = 0;
  const drain = () => {
    const fresh = g.state().signals.filter((x) => x.seq > cursor);
    if (fresh.length) cursor = fresh[fresh.length - 1]!.seq;
    for (const x of fresh) {
      if (x.kind !== 'opened') continue;
      const p = g.state().position;
      if (p) entries.push({ t: p.tEntry, dir: p.dir, px: p.pxEntry });
    }
    return fresh;
  };

  const applyWhile = (take: (t: number) => boolean) => {
    while (d < pending.length && take(pending[d].t)) {
      const dec = pending[d];
      d += 1;
      drain();
      g.dispatch(dec.kind === 'open' ? { kind: 'open', dir: dec.dir } : { kind: 'stop' });
      // The engine silently ignores what it will not allow. Counting the
      // refusals is how a replay says "this session claimed more than it did"
      // rather than quietly scoring a shorter one.
      if (!drain().some((x) => x.kind === 'ordered')) rejected += 1;
    }
  };

  for (const tick of ticks) {
    /*
     * A decision falling strictly between two ticks belongs to the earlier
     * one. The newest price the player could possibly have seen at that
     * instant is the last tick released to them, so that is the price the
     * entry must take — applying it after the next tick hands them a price
     * from the future.
     *
     * Caught by the boundary test rather than by reading the code: a decision
     * stamped one millisecond after a tick was being applied a whole tick
     * late, which on this tape moved the entry by 4.5 in 99,938.
     */
    applyWhile((t) => t < tick.t);
    g.dispatch({ kind: 'tick', t: tick.t, px: tick.px });
    drain(); // a delayed fill lands on a tick, not on a decision
    // And one stamped exactly on a tick lands after it, which is what the
    // browser does: it releases ticks up to the edge, then handles the click.
    applyWhile((t) => t === tick.t);
  }
  // Decisions after the last tick cannot be judged: there is no price to judge
  // them at. Left counted as refused rather than applied at a stale price.
  rejected += pending.length - d;

  const st = g.state();
  return {
    balance: st.balance,
    eliminated: st.eliminated,
    rounds: st.rounds,
    rejected,
    entries,
  };
}
