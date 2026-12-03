import type { RawQuote } from '../src/feed/hyperliquid.ts';

/**
 * The relay's rolling record of the feed.
 *
 * Two jobs, and they are why the relay is worth having beyond the connection
 * limit that forced it:
 *
 * - **A snapshot for arriving players.** Today a browser opens a socket and
 *   waits, with an empty chart, for enough history to draw and for the
 *   volatility estimate to warm up. The relay has been listening the whole
 *   time, so it can hand a newcomer the last minute at once.
 * - **The canonical tape.** Scores are re-scored server-side against what the
 *   feed actually said, so there has to be one authoritative record of it.
 *
 * Trimmed by time rather than by count, because the tick rate is not constant:
 * HYPE runs 5-12 a second and goes quiet for seconds at a stretch, so a count
 * would hold anywhere between five seconds and two minutes of market.
 *
 * Kept as a plain array with a head index rather than `splice` on every tick.
 * At 8 ticks a second `splice` is nothing, but this runs for every connected
 * coin forever, and an O(n) copy per tick is the kind of cost that is invisible
 * until it is not. The array is compacted only when the dead head grows past
 * half of it.
 */
export class History {
  private q: RawQuote[] = [];
  private head = 0;
  /**
   * Assigned in the body, not declared as a constructor parameter property.
   * Scripts here run on Node's strip-only type removal, which can delete
   * annotations but cannot emit code — and `constructor(private x: number)`
   * is code. Same reason there are no enums, namespaces or decorators in the
   * repo.
   */
  private readonly windowMs: number;

  constructor(windowMs: number) {
    this.windowMs = windowMs;
  }

  push(quote: RawQuote): void {
    this.q.push(quote);
    const cutoff = quote.t - this.windowMs;
    while (this.head < this.q.length && this.q[this.head].t < cutoff) this.head += 1;
    if (this.head > 64 && this.head * 2 > this.q.length) {
      this.q = this.q.slice(this.head);
      this.head = 0;
    }
  }

  /** Everything still inside the window, oldest first. */
  all(): RawQuote[] {
    return this.q.slice(this.head);
  }

  /** Quotes stamped at or after `t`. Used to answer a reconnect. */
  since(t: number): RawQuote[] {
    const a = this.all();
    let i = 0;
    while (i < a.length && a[i].t < t) i += 1;
    return a.slice(i);
  }

  get size(): number {
    return this.q.length - this.head;
  }

  get newest(): RawQuote | null {
    return this.size > 0 ? this.q[this.q.length - 1] : null;
  }
}
