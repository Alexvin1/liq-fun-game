/**
 * The withdrawal review — 17 Oct 2026.
 *
 * A player whose closed trades show both a liquidation rate an honest player
 * does not reach and a return an honest player does not reach is flagged, and
 * their next withdrawal waits for the operator. Trading goes on; the balance
 * is untouched. The operator clears it from the admin page, and from then on
 * only trades closed after the clearance count — so a cleared player is not
 * flagged again for the same trades, and is again if the pattern continues.
 */
import { REVIEW } from '../src/engine/config.ts';

export type Profile = { n: number; liqRate: number; ret: number; pnlMicro: number };

/** Why this record should be looked at, or null. Pure, so it is tested alone. */
export function assess(p: Profile, rule = REVIEW): string | null {
  if (p.n < rule.minTrades) return null;
  if (p.liqRate > rule.maxLiqRate || p.ret < rule.minReturn) return null;
  return `${p.n} trades, ${(p.liqRate * 100).toFixed(0)}% liquidated, `
    + `${p.ret >= 0 ? '+' : ''}${(p.ret * 100).toFixed(0)}% on stakes, ${(p.pnlMicro / 1e6).toFixed(2)} USDC profit`;
}
