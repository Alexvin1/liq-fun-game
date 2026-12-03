import { cacheCoins, coinsShown, holdCoins, showCoins } from './coins.ts';

/**
 * Walking the corner counter up to its new total.
 *
 * **Collecting reveals the coins, it does not award them.** The relay scored
 * the session the moment the client said goodbye, and the total on the server
 * already includes it. This is the animation of finding that out, which is why
 * it can be skipped, interrupted or never pressed at all without costing the
 * player anything.
 */

/**
 * How long a full collection takes.
 *
 * Long enough to be an event and short enough that nobody waits it out: a
 * player who has just finished thirteen minutes wants to see the number, not
 * to sit through it.
 */
export const COLLECT_MS = 2200;

/**
 * The acceleration.
 *
 * The count advances as `f ** ACCEL` through the run, so it starts slow and
 * finishes fast — coins arriving faster and faster is the shape the whole
 * thing is for. At 1 it would be a flat, mechanical tally.
 *
 * 1.6 rather than a square. Squared, the first coin takes 380 ms to arrive,
 * which reads as the button having failed; at 1.6 the run opens at about four
 * coins a second and closes at twenty-five.
 */
const ACCEL = 1.6;

/**
 * How many coins get a sound.
 *
 * A session's profit is thousands of coins and they cannot each have one. The
 * run is divided into at most this many, so the sounds are evenly spaced *in
 * coins* — which means they accelerate exactly as the count does, without the
 * cadence being written down twice.
 */
const MAX_TICKS = 34;

/** Small wins get fewer sounds rather than the same number spread thinner. */
const COINS_PER_TICK = 25;
const MIN_TICKS = 6;

export type CollectSound = {
  /**
   * `progress` sets the pitch, which climbs across a run; `index` picks the
   * detune that stops a run of identical strikes sounding like a machine.
   */
  tick: (progress: number, index: number) => void;
  done: () => void;
};

/**
 * Start a collection.
 *
 * Returns where the count is going, and a function that stops it and lands
 * there immediately — for an unmount, so a player who leaves the screen
 * mid-run is not left with a corner showing a number that stopped halfway.
 *
 * **The target is returned rather than left to be recomputed**, and that is
 * not a convenience. The button counts the run down by subtracting what the
 * corner shows from where it is going, and the summary re-renders on the
 * publish loop about twenty-five times a second — so a caller working the
 * target out again from the live figure gets `shown + amount` each time, which
 * is a number that runs away from the count at exactly the speed the count
 * approaches it. It reads as a label flickering around the full amount and
 * never falling. Measured that way before it was fixed: 241, 237, 241, 235,
 * where it should have been 237, 225, 208, 186.
 */
export function collect(
  amount: number,
  snd: CollectSound,
  playerId: string | null,
  onDone: () => void,
): { target: number; stop: () => void } {
  const start = coinsShown() ?? 0;
  const target = start + amount;
  const ticks = Math.max(MIN_TICKS, Math.min(MAX_TICKS, Math.round(amount / COINS_PER_TICK)));
  let fired = 0;
  let raf = 0;
  let finished = false;

  holdCoins(true);

  const land = (withSound: boolean) => {
    if (finished) return;
    finished = true;
    cancelAnimationFrame(raf);
    showCoins(target);
    if (playerId) cacheCoins(playerId, target);
    holdCoins(false);
    if (withSound) snd.done();
    onDone();
  };

  /*
   * Asked for less motion, the count does not run.
   *
   * The pulsing plate and the corner's scaling are turned off in CSS, but the
   * figure itself sprinting through a thousand values in two seconds is the
   * most restless thing on the screen, and leaving it would be answering the
   * request by half. It lands at once with the sound that ends a run, so the
   * moment still happens — it just does not take two seconds to say so.
   */
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    land(true);
    return { target, stop: () => {} };
  }

  const t0 = performance.now();
  const step = (now: number) => {
    const f = Math.min(1, (now - t0) / COLLECT_MS);
    const at = f ** ACCEL;
    showCoins(start + amount * at);
    /*
     * Sounds are driven off the count, not off a timer. A `while` rather than
     * an `if` because a dropped frame can carry the count past several
     * thresholds at once, and the alternative — skipping them — would thin the
     * run out exactly when it is meant to be densest.
     */
    const want = Math.floor(at * ticks);
    while (fired < want) {
      fired++;
      snd.tick(fired / ticks, fired);
    }
    if (f < 1) raf = requestAnimationFrame(step);
    else land(true);
  };
  raf = requestAnimationFrame(step);

  // Cut short: land on the true total, silently. The run is decoration and
  // the number is not.
  return { target, stop: () => land(false) };
}
