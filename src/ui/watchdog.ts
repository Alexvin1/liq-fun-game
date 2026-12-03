/**
 * The outage watchdog's decision, as a pure function, so it can be covered by
 * tests rather than only by watching a live game.
 *
 * Background. The first version voided a round whenever ticks had been silent
 * for two seconds by the wall clock. That produced a stream of false VOIDs:
 * browsers suspend background tabs, and a woken watchdog cannot tell "the feed
 * died" from "we slept". A recording of the very same minutes showed a
 * perfectly healthy feed.
 *
 * So voiding now rests on a dropped socket only, and silence remains a reason
 * to warn but never to punish.
 */
export type WatchdogInput = {
  now: number;
  /** When the watchdog last woke up. */
  lastCheck: number;
  intervalMs: number;
  hidden: boolean;
  /** Wall-clock time of the last tick; 0 means no ticks yet. */
  lastTickWall: number;
  /** When the socket reported a disconnect; null means the link is alive. */
  downSince: number | null;
  thresholdMs: number;
};

export type WatchdogVerdict = {
  /** The tab was asleep: restart the counters. */
  resetClocks: boolean;
  /** How long the feed has been silent — for display only. */
  silentMs: number;
  /** Length of a genuine outage, if it is time to void the round. */
  voidOutageMs: number | null;
};

/** How late the timer must be before we call the tab asleep. */
export const SLEEP_FACTOR = 3;

export function watchdogStep(i: WatchdogInput): WatchdogVerdict {
  const asleep = i.hidden || i.now - i.lastCheck > i.intervalMs * SLEEP_FACTOR;
  if (asleep) {
    return { resetClocks: true, silentMs: 0, voidOutageMs: null };
  }

  const silentMs = i.lastTickWall === 0 ? 0 : i.now - i.lastTickWall;
  const outage = i.downSince === null ? 0 : i.now - i.downSince;

  return {
    resetClocks: false,
    silentMs,
    voidOutageMs: outage > i.thresholdMs ? outage : null,
  };
}


/**
 * Whether to warn the player that the feed has stopped, and on what grounds.
 *
 * Split out from the watchdog above because it answers a different question.
 * The watchdog decides whether a round was *harmed*; this decides whether to
 * interrupt somebody mid-position with a red banner, and the two have
 * different evidence available to them.
 *
 * **Price silence is not evidence of anything.** `bbo` fires when the top of
 * book changes, so no message means the price has not moved — the position is
 * correctly marked and nothing was missed. This project has measured the top
 * of book standing still for 33 seconds and 40% of a Sunday evening spent
 * inside such a pause. Warning on that is warning about a quiet market.
 *
 * The banner nevertheless warned on exactly that, because until the heartbeat
 * existed there was no way to tell a quiet market from a dead link, and a
 * guess at a duration was all there was. It said "No price update for 36s.
 * Connection is open." — stating the reason not to worry and then worrying.
 *
 * With a relay there is now a positive signal: a frame every five seconds
 * whether or not the market moves. So the warning is driven by *link* silence,
 * which is unambiguous, and price silence is left to the feed badge, which
 * reports it without alarm. Same argument the heartbeat was built on —
 * guessing at a duration is strictly worse than a beat that either arrives or
 * does not.
 *
 * A direct exchange socket has no such beat, so there the old rule stands: it
 * is the best available evidence, not a good one.
 *
 * **A dropped socket outranks both, because it is not an inference.** Silence
 * is us concluding something from an absence; a `close` event is the browser
 * telling us. Once the socket has gone the client is retrying once a second,
 * and a banner that goes on saying "reconnecting if it does not come back" is
 * hedging about something already happening — which is what a report of "gone
 * quiet for 26s" turned out to be, since the link watchdog gives up at 15 and
 * everything past that was reconnection the player was not told about. This is
 * the same ordering the VOID rule already uses: a reported disconnect is
 * unambiguous evidence, wall-clock silence is not.
 */
export type FeedWarning = null | { kind: 'price' | 'link' | 'down'; ms: number };

export function feedWarning(i: {
  /** Since the last quote reached us. */
  priceSilentMs: number;
  /**
   * Since the last frame of any kind reached us — a quote or a heartbeat.
   * `null` when the feed has no proof-of-life channel at all.
   */
  linkQuietMs: number | null;
  /**
   * Since the socket dropped and reconnection began. `null` while it is up.
   *
   * Reported at once rather than after a threshold: the other two wait because
   * they are guesses that need to become likely, and this one is a fact from
   * the moment it is true.
   */
  downMs: number | null;
  priceThresholdMs: number;
  linkThresholdMs: number;
}): FeedWarning {
  if (i.downMs !== null) return { kind: 'down', ms: i.downMs };
  if (i.linkQuietMs === null) {
    return i.priceSilentMs > i.priceThresholdMs
      ? { kind: 'price', ms: i.priceSilentMs }
      : null;
  }
  return i.linkQuietMs > i.linkThresholdMs
    ? { kind: 'link', ms: i.linkQuietMs }
    : null;
}
