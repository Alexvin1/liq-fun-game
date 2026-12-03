import type { Phase } from '../engine/types.ts';

/**
 * Which second of the end-of-round countdown a state is in, or 0 for none.
 *
 * A pure function for the same reason `watchdog.ts` and `edge.ts` are: it is
 * small, it is all boundary cases, and it can be tested without a browser or a
 * speaker. The caller latches on the value changing, so an off-by-one here is
 * the difference between five ticks, six, or a stutter at the bell.
 *
 * `Math.ceil` is what makes the ticks land on the whole seconds the panel
 * shows: 5000 ms left is "5", 4999 is still "5", and 4000 is "4". At exactly
 * 0 the round is over and there is nothing left to count.
 *
 * Practice is excluded by name rather than by relying on its round being
 * effectively unbounded — that is true today and is not a rule anyone stated.
 */
export const COUNTDOWN_FROM = 10;

/**
 * How far through the countdown a step is: 0 on the first tick, 1 on the last.
 *
 * The sound is given this rather than the second itself, so how many ticks
 * there are stays a decision of this file alone and the audio does not have to
 * be re-tuned when it changes.
 */
export function countdownUrgency(step: number): number {
  return (COUNTDOWN_FROM - step) / (COUNTDOWN_FROM - 1);
}

export function countdownStep(
  phase: Phase,
  msLeft: number,
  tournament: boolean,
): number {
  if (!tournament || phase !== 'ROUND') return 0;
  const s = Math.ceil(msLeft / 1000);
  return s >= 1 && s <= COUNTDOWN_FROM ? s : 0;
}

/**
 * Which digit of the count into round one to show, or 0 for none.
 *
 * `msLeft` is wall-clock time left on the count, measured from the instant
 * the game screen appeared — so the count starts before the socket has opened
 * and never waits for a tick. It is shown only while the engine is still in
 * `WARMUP`: round one opens on the first tick at or after `startAt`, which the
 * browser derives from this same clock, so the digits and the round agree by
 * construction. If the feed is slow the count can reach zero first; then
 * nothing is drawn and the badge says what is being waited for.
 */
export function startCountdownStep(phase: Phase, msLeft: number): number {
  if (phase !== 'WARMUP') return 0;
  const s = Math.ceil(msLeft / 1000);
  return s >= 1 ? s : 0;
}

/** As `countdownUrgency`, over a count of `from` steps rather than ten. */
export function startUrgency(step: number, from: number): number {
  if (from <= 1) return 1;
  return Math.min(1, Math.max(0, (from - step) / (from - 1)));
}
