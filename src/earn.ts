/**
 * Join Team — the referral programme, in one place. Test, 19 Oct 2026; named
 * Earn for an hour, then JOIN TEAM on the owner's call, with half the fees.
 *
 * Plain TypeScript with no React and no `import.meta.env`, read by the Earn
 * page, the share card and the relay alike, the way `tourney.ts` is.
 *
 * **These are the plan, not yet terms.** Nothing is paid out today: the page
 * counts what friends' trades pay and says payouts are not live. A share of
 * revenue paid to promoters of a real-money leveraged product is first on the
 * list for the lawyer before any of it is paid.
 */
/**
 * Where every house fee goes — the owner's split, 19 Oct 2026: half buys LIQ
 * back and burns it, 40% is liq.fun's, and 10% is the team's — the ten
 * partners whose friends pay the most fees, 1% of all house fees each, for
 * life. A partner outside the ten earns nothing yet; what ranks them is how
 * many of the friends they brought hold `liqToJoin` LIQ.
 */
export const EARN = {
  /** Share of every house fee that buys LIQ back and burns it. */
  burnShare: 0.5,
  /** Share of every house fee that is liq.fun's own. */
  houseShare: 0.4,
  /** Share of every house fee that is the team's: the top ten, together. */
  teamShare: 0.1,
  /** Each team member's share of all house fees. */
  memberShare: 0.01,
  /** LIQ a player holds for a link, and a friend holds to count — earned by being liquidated. */
  liqToJoin: 1_000,
  /** The partners shown — the ten who join the team. */
  top: 10,
} as const;
