/** The only shape in which a price reaches the engine. */
export type Tick = {
  /** Milliseconds, monotonically increasing. */
  t: number;
  /** Price, always > 0. */
  px: number;
};

export type PriceFeed = {
  /** Returns an unsubscribe function. */
  subscribe(cb: (tick: Tick) => void): () => void;
};

/** Connection state — the UI needs it to say "connection lost". */
export type FeedStatus = 'connecting' | 'live' | 'reconnecting' | 'ended';
