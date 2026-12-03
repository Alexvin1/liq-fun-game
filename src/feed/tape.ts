import type { Tick } from './types.ts';

export type TapeMeta = {
  coin: string;
  /** How the price was obtained — so nobody has to guess a month from now. */
  source: string;
  label: string;
  from: number;
  to: number;
  count: number;
  durationS: number;
  /** The tape's σ₁, computed while slicing. Informational only. */
  sigma1: number;
};

export type Tape = {
  meta: TapeMeta;
  /** [t, px] — about five times more compact than objects. */
  ticks: [number, number][];
};

export function tapeToTicks(tape: Tape): Tick[] {
  return tape.ticks.map(([t, px]) => ({ t, px }));
}
