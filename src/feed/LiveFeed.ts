import { connectHyperliquid, microPrice, type Coin } from './hyperliquid.ts';
import { createSanitizer } from './sanitize.ts';
import type { FeedStatus, PriceFeed, Tick } from './types.ts';

export type LiveFeedOptions = {
  onStatus?: (s: FeedStatus) => void;
  coin?: Coin;
};

/** Live Hyperliquid feed: reconnection and the garbage filter live inside. */
export function createLiveFeed(opts: LiveFeedOptions = {}): PriceFeed {
  return {
    subscribe(cb: (tick: Tick) => void) {
      const sanitizer = createSanitizer();
      opts.onStatus?.('connecting');
      const stop = connectHyperliquid({
        coin: opts.coin,
        onQuote: (q) => {
          const clean = sanitizer.accept(q.t, microPrice(q));
          if (clean) cb(clean);
        },
        onOpen: () => opts.onStatus?.('live'),
        onClose: () => opts.onStatus?.('reconnecting'),
      });
      return () => {
        stop();
        opts.onStatus?.('ended');
      };
    },
  };
}
