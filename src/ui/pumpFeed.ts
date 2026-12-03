import { useCallback, useEffect, useRef, useState } from 'react';
import type { Quote } from '../engine/candles.ts';
import { createRelayFeed } from '../feed/RelayFeed.ts';
import { DEFAULT_COIN } from '../feed/hyperliquid.ts';
import type { FeedStatus } from '../feed/types.ts';
import { gameEdge } from './edge.ts';
import { createWeakTracker, WEAK_LATE_MS } from './weak.ts';
import { parseFeedSource } from './useGame.ts';

/**
 * The relay's $PUMP quotes for the PREDICTIONS games: the quotes themselves (oldest first, on the relay's clock),
 * the clock offset the drawing loop eases with `trackClock`, and the edge the chart draws to — the same delayed
 * edge the trading game plays on.
 */
export function usePumpFeed(relayUrl: string) {
  const quotes = useRef<Quote[]>([]);
  const offset = useRef(0);
  const target = useRef(0);
  const [feed, setFeed] = useState<FeedStatus>('connecting');
  /*
   * A weak link, by the game's own rule (`weak.ts`) — 16 Nov 2026, asked for in ARENA, which had no strip for it:
   * quotes more than 800 ms apart, or arriving after the chart has drawn past them, three hiccups in 20 s.
   */
  const weak = useRef(createWeakTracker()).current;
  const [weakLink, setWeakLink] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setWeakLink(weak.weak()), 1000);
    return () => clearInterval(id);
  }, [weak]);
  useEffect(() => {
    const add = (t: number, px: number) => {
      const q = quotes.current;
      if (q.length && t <= q[q.length - 1]!.t) return;
      q.push({ t, px });
      if (q.length > 6000 && q[0]!.t < t - 15 * 60_000) quotes.current = q.slice(q.findIndex((x) => x.t >= t - 10 * 60_000));
      target.current = t - performance.now();
    };
    // Development only: `window.__cdTape = { url, from }` replays a recorded tape as if it were live, from `from`
    // on — the quotes before it as history — so a recorded stretch can be played and filmed. The whole tape is left
    // on `__cdTape.ticks` for the candles' own development hooks.
    const tape = import.meta.env.DEV ? (window as unknown as { __cdTape?: { url: string; from: number; ticks?: [number, number][] } }).__cdTape : undefined;
    if (tape) {
      let timer = 0, dead = false;
      void fetch(tape.url).then((r) => r.json()).then((d: { ticks: [number, number][] }) => {
        if (dead) return;
        tape.ticks = d.ticks;
        let i = 0;
        while (i < d.ticks.length && d.ticks[i]![0] < tape.from) { add(d.ticks[i]![0], d.ticks[i]![1]); i++; }
        setFeed('live');
        const start = performance.now();
        timer = window.setInterval(() => {
          const now = tape.from + (performance.now() - start);
          while (i < d.ticks.length && d.ticks[i]![0] <= now) { add(d.ticks[i]![0], d.ticks[i]![1]); i++; }
        }, 20);
      });
      return () => { dead = true; clearInterval(timer); };
    }
    const link = createRelayFeed({
      url: relayUrl, coin: DEFAULT_COIN, src: parseFeedSource(), onStatus: setFeed,
      onHistory: (ticks) => { for (const k of ticks) add(k.t, k.px); },
    });
    let lastWall = 0;
    return link.subscribe((k) => {
      const wall = Date.now();
      weak.gap(lastWall, wall);
      lastWall = wall;
      const newest = quotes.current.at(-1)?.t ?? 0;
      if (newest && gameEdge(performance.now(), offset.current, newest) - k.t > WEAK_LATE_MS) weak.note(wall);
      add(k.t, k.px);
    });
  }, [relayUrl, weak]);
  // Stable, so effects and memoised callers that depend on them do not restart every render.
  const serverNow = useCallback(() => performance.now() + offset.current, []);
  const edgeNow = useCallback(() => gameEdge(performance.now(), offset.current, quotes.current.at(-1)?.t ?? 0), []);
  return { quotes, offset, target, feed, serverNow, edgeNow, weakLink };
}
