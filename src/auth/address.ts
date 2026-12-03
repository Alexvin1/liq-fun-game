/**
 * A wallet address, written the way a person reads one.
 *
 * Four significant characters at each end with three dots between, which is
 * what every explorer and every wallet shows and what somebody actually checks
 * against their own: `EGH2eXAWcRciQNNVec8DDGrwwjdKwTWL7PWfk6bo2q8H` becomes
 * `EGH2...2q8H`.
 *
 * **`0x` does not count as one of the four.** Two characters of a hex prefix
 * are the same on every EVM address in the world, so counting them would leave
 * only two that identify anything. Kept, because an address without it does
 * not look like an address.
 *
 * One function for the corner, the runs page and the leaderboard's handle,
 * because three copies of a format is how they come to disagree — the same
 * reason `amountLabel` is imported by the browser rather than reimplemented in
 * it.
 */
const KEEP = 4;

export function shortAddress(address: string): string {
  const raw = address.trim();
  const prefix = raw.startsWith('0x') || raw.startsWith('0X') ? raw.slice(0, 2) : '';
  const body = raw.slice(prefix.length);
  // Too short to shorten: anything that would gain nothing, or lose the middle
  // entirely, is left alone rather than dressed up with dots.
  if (body.length <= KEEP * 2 + 3) return raw;
  return `${prefix}${body.slice(0, KEEP)}...${body.slice(-KEEP)}`;
}
