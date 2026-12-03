/**
 * The operator's settings — 12 Oct 2026, with the admin page.
 *
 * Everything an operator should be able to change without a deploy: which
 * networks take deposits and pay withdrawals, the deposit address per
 * network, whether withdrawals are open and their limits, the stakes and
 * leverages COIN RUN offers, and the payout cap. Stored in the database as one
 * JSON row, read through `settings()`, written only by the admin page through
 * `saveSettings`, which validates every field and refuses the whole change if
 * any is wrong.
 *
 * **What is not here, on purpose: any private key.** The hot wallet's keys
 * stay in the relay's environment, put there by hand. A key settable from a
 * web page is a key one stolen admin token away from being replaced.
 *
 * Defaults are what the code shipped with, and the old environment variables
 * still seed them, so a relay that has never been configured behaves exactly
 * as it did.
 */
import { CHAINS } from './pay.ts';
import { MONEY, presetsWithin } from '../src/engine/config.ts';

export type Settings = {
  /** Networks offered for deposits and withdrawals. Watchers run regardless. */
  payChains: string[];
  /** Deposit address per network id; empty falls back to the environment. */
  depositAddress: Record<string, string>;
  withdraw: {
    enabled: boolean;
    minMicro: number; maxMicro: number; dailyMicro: number; globalDailyMicro: number;
  };
  /**
   * Any whole-dollar stake from `stakeMin` to `stakeMax` — 15 Oct 2026, where
   * it was a short list. A `stakes` list saved before then is ignored.
   */
  money: { stakeMin: number; stakeMax: number; leverages: number[]; defaultLeverage: number; payoutCap: number | null };
  /** When the operator hears that the payout wallet is running low. */
  alerts: { lowUsdcMicro: number; lowSolLamports: number };
  /**
   * New COIN RUN positions refused while true; closing still works — 13 Oct
   * 2026, after Papertrade's global opens gate. Set by its own button
   * (`setTradingPaused`), not by the settings form.
   */
  tradingPaused: boolean;
};

type KV = { getSetting(k: string): unknown; setSetting(k: string, v: unknown): void };

const env = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
};

export const DEFAULTS: Settings = {
  // Solana only, from 12 Oct 2026, on the owner's call.
  payChains: ['solana'],
  depositAddress: {},
  withdraw: {
    enabled: true,
    minMicro: env('WITHDRAW_MIN_MICRO', 5_000_000),
    maxMicro: env('WITHDRAW_MAX_MICRO', 100_000_000),
    dailyMicro: env('WITHDRAW_DAILY_MICRO', 200_000_000),
    globalDailyMicro: env('WITHDRAW_GLOBAL_DAILY_MICRO', 1_000_000_000),
  },
  money: {
    stakeMin: MONEY.STAKE_RANGE?.[0] ?? 1,
    stakeMax: MONEY.STAKE_RANGE?.[1] ?? 1000,
    leverages: [...(MONEY.LEVERAGE_CHOICES ?? [1000, 1500, 2000, 2500, 3000])],
    defaultLeverage: MONEY.LEVERAGE_BY_ROUND?.[0] ?? 2000,
    payoutCap: MONEY.PAYOUT_CAP ?? null,
  },
  alerts: { lowUsdcMicro: 50_000_000, lowSolLamports: 20_000_000 },
  tradingPaused: false,
};

const KEY = 'operator';
let store: KV | null = null;
let cached: Settings | null = null;

export function initSettings(kv: KV): void { store = kv; cached = null; }

/** The current settings, defaults filled in for anything never set. */
export function settings(): Settings {
  if (cached) return cached;
  const saved = (store?.getSetting(KEY) ?? {}) as Partial<Settings>;
  cached = {
    payChains: Array.isArray(saved.payChains) ? saved.payChains : DEFAULTS.payChains,
    depositAddress: { ...DEFAULTS.depositAddress, ...(saved.depositAddress ?? {}) },
    withdraw: { ...DEFAULTS.withdraw, ...(saved.withdraw ?? {}) },
    money: (({ stakes: _old, ...m }) => ({ ...DEFAULTS.money, ...m }))((saved.money ?? {}) as Partial<Settings['money']> & { stakes?: unknown }),
    alerts: { ...DEFAULTS.alerts, ...(saved.alerts ?? {}) },
    tradingPaused: saved.tradingPaused === true,
  };
  return cached;
}

/**
 * Pause or resume new COIN RUN positions. Only this switch changes it: the
 * settings form saves everything else and carries this across untouched, so a
 * form saved from a stale tab cannot quietly un-pause the game.
 */
export function setTradingPaused(paused: boolean): void {
  if (!store) return;
  store.setSetting(KEY, { ...settings(), tradingPaused: paused });
  cached = null;
}

/** The deposit address for a network: the operator's, else the environment's. */
export function depositAddressOf(chainId: string): string {
  const spec = CHAINS.find((c) => c.id === chainId);
  const set = settings().depositAddress[chainId]?.trim();
  return set || (spec ? process.env[spec.addressEnv] ?? '' : '');
}

const isInt = (x: unknown, lo: number, hi: number) => Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi;
const solAddr = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const evmAddr = /^0x[0-9a-fA-F]{40}$/;

/**
 * Validate and store a complete settings object. Every field is checked and
 * the change is all or nothing, with the first problem named.
 */
export function saveSettings(next: Settings): { ok: true } | { ok: false; reason: string } {
  if (!store) return { ok: false, reason: 'no store' };
  const ids = CHAINS.map((c) => c.id);
  if (!Array.isArray(next.payChains) || next.payChains.some((c) => !ids.includes(c))) {
    return { ok: false, reason: `networks must be from: ${ids.join(', ')}` };
  }
  for (const [id, addr] of Object.entries(next.depositAddress ?? {})) {
    if (!addr) continue;
    const spec = CHAINS.find((c) => c.id === id);
    if (!spec) return { ok: false, reason: `unknown network ${id}` };
    if (!(spec.kind === 'solana' ? solAddr : evmAddr).test(addr.trim())) {
      return { ok: false, reason: `${spec.label} deposit address is not a ${spec.kind === 'solana' ? 'Solana' : 'EVM'} address` };
    }
  }
  const w = next.withdraw;
  if (typeof w?.enabled !== 'boolean') return { ok: false, reason: 'withdrawals on/off missing' };
  for (const k of ['minMicro', 'maxMicro', 'dailyMicro', 'globalDailyMicro'] as const) {
    if (!isInt(w[k], 0, 1e13)) return { ok: false, reason: `withdraw ${k} must be a whole number of micro-USDC` };
  }
  if (w.minMicro > w.maxMicro) return { ok: false, reason: 'withdraw minimum is above the maximum' };
  if (w.maxMicro > w.dailyMicro) return { ok: false, reason: 'withdraw maximum is above the daily limit' };
  if (w.dailyMicro > w.globalDailyMicro) return { ok: false, reason: 'the per-player daily limit is above the relay-wide one' };
  const m = next.money;
  if (!isInt(m?.stakeMin, 1, 100_000) || !isInt(m?.stakeMax, 1, 100_000)) {
    return { ok: false, reason: 'the stake range must be whole dollars from 1 to 100000' };
  }
  if (m.stakeMin > m.stakeMax) return { ok: false, reason: 'the smallest stake is above the largest' };
  if (!Array.isArray(m.leverages) || !m.leverages.length || m.leverages.some((l) => !isInt(l, 10, 100_000))) {
    return { ok: false, reason: 'leverages must be whole numbers from 10 to 100000' };
  }
  if (!m.leverages.includes(m.defaultLeverage)) return { ok: false, reason: 'the default leverage must be one of the leverages' };
  if (m.payoutCap !== null && !(typeof m.payoutCap === 'number' && m.payoutCap > 1 && m.payoutCap <= 1000)) {
    return { ok: false, reason: 'the payout cap must be off or a multiple above 1' };
  }
  const al = next.alerts ?? DEFAULTS.alerts;
  if (!isInt(al.lowUsdcMicro, 0, 1e13) || !isInt(al.lowSolLamports, 0, 1e13)) {
    return { ok: false, reason: 'alert thresholds must be whole numbers' };
  }
  const clean: Settings = {
    payChains: [...new Set(next.payChains)],
    depositAddress: Object.fromEntries(Object.entries(next.depositAddress ?? {}).map(([k, v]) => [k, (v ?? '').trim()])),
    withdraw: { ...w },
    money: {
      stakeMin: m.stakeMin,
      stakeMax: m.stakeMax,
      leverages: [...new Set(m.leverages)].sort((a, b) => a - b),
      defaultLeverage: m.defaultLeverage,
      payoutCap: m.payoutCap,
    },
    alerts: { lowUsdcMicro: al.lowUsdcMicro, lowSolLamports: al.lowSolLamports },
    tradingPaused: settings().tradingPaused,
  };
  store.setSetting(KEY, clean);
  cached = null;
  return { ok: true };
}

/** What COIN RUN plays by, in the shape the browser and the ledger read. */
export const rulesOf = (s = settings()) => ({
  stakeMin: s.money.stakeMin, stakeMax: s.money.stakeMax,
  // The presets inside the range, also what a bundle from before the range reads.
  stakes: presetsWithin(s.money.stakeMin, s.money.stakeMax),
  leverages: s.money.leverages,
  defaultLeverage: s.money.defaultLeverage, payoutCap: s.money.payoutCap,
});
