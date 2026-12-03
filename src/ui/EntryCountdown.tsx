import { useEffect, useState } from 'react';
import { CONFIG } from '../engine/config.ts';
import { startUrgency } from './countdown.ts';

/*
 * The way into a game, PERPS' — 4 Nov 2026, asked for in CANDLES and UP/DOWN too: five seconds of 5-4-3-2-1 over the
 * chart while it loads, the asset in mint to the left of the digit and the game's figure in ours to the right, a tick
 * a second rising and the gong as it ends. The count runs on the wall clock from the screen appearing, as PERPS' does;
 * the game takes no press until it is over.
 */
type Ticks = { countdown(urgency: number): void; roundStart(): void };

/** The digit showing now: 5 … 1, then 0 once the count is over. */
export function useEntryCountdown(sound: Ticks, ms: number = CONFIG.COUNTDOWN_MS): number {
  const from = Math.ceil(ms / 1000);
  const [since] = useState(() => performance.now());
  const [n, setN] = useState(from);
  useEffect(() => {
    let last = -1;
    const step = () => {
      const k = Math.max(0, Math.ceil((ms - (performance.now() - since)) / 1000));
      if (k === last) return k;
      last = k;
      setN(k);
      if (k >= 1) sound.countdown(startUrgency(k, from));
      else sound.roundStart();
      return k;
    };
    step();
    const id = setInterval(() => { if (step() <= 0) clearInterval(id); }, 40);
    return () => clearInterval(id);
  }, [sound, ms, from, since]);
  return n;
}

export function EntryCountdown({ n, left, right }: { n: number; left: string; right: string }) {
  if (n < 1) return null;
  return (
    <div className="countdown" role="timer" aria-live="polite" aria-label={`Starting in ${n}`}>
      <div className="countdown-row mono">
        <span className="countdown-coin">{left}</span>
        <span className="countdown-digit" key={n}>{n}</span>
        <span className="countdown-lev">{right}</span>
      </div>
    </div>
  );
}
