/**
 * The announced tournament, in one place.
 *
 * Plain TypeScript with no `import.meta.env` and no React, because both the
 * browser and the relay read it: the title screen's menu line, the tournament
 * panel, the Terms paragraph and the referee's own ticket check all take the
 * numbers from here, so none of them can drift.
 */
export const TOURNEY = {
  prize: '100,000 USDC',
  /**
   * LIQ a player needs on their balance to register — 1,000 since 13 Oct 2026,
   * from 100,000, on the owner's call: 1,000 LIQ is $10 of stakes liquidated.
   */
  coins: 1_000,
  /** Friends invited who each hold `coins`; an invite counts only then. */
  friends: 2,
  /** Tickets in existence, ever. The relay refuses the next one. */
  tickets: 100_000,
} as const;

/** Where to follow for the start. The handle, from the owner, 9 Sep 2026. */
export const X_URL = 'https://x.com/liq_fun';

export const coinsLabel = (n: number): string => Math.floor(n).toLocaleString('en-US');

/** `1,000,000` reads as `1M` on the panel, where the number is a label. */
export const shortCoins = (n: number): string =>
  n >= 1_000_000 && n % 1_000_000 === 0 ? `${n / 1_000_000}M`
  : n >= 10_000 && n % 1_000 === 0 ? `${n / 1_000}K`
  : coinsLabel(n);

/** The link a player sends. The code is the only thing that crosses. */
export const inviteLink = (code: string, origin: string): string =>
  `${origin}/?invite=${encodeURIComponent(code)}`;

/** Invite codes are eight characters from an alphabet with no 0/O/1/I. */
export const INVITE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const INVITE_LEN = 8;
export const isInviteCode = (s: unknown): s is string =>
  typeof s === 'string' && s.length === INVITE_LEN && [...s].every((c) => INVITE_ALPHABET.includes(c));
