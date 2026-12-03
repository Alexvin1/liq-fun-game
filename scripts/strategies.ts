/**
 * Bots for the "no dominant strategy" check (spec, section 8).
 *
 * They all read the engine's internal state directly (g.raw()). This is a hot
 * loop over hundreds of millions of ticks; allocating a snapshot per tick has
 * no place here.
 */
import type { Bot } from './sim.ts';
import type { Dir } from '../src/engine/types.ts';
import { CONFIG } from '../src/engine/config.ts';

const coin = (rng: () => number): Dir => (rng() < 0.5 ? 1 : -1);

/** Enters immediately, never presses stop. */
const maxhold: Bot = {
  name: 'maxhold',
  note: 'enters at the round start, never stops',
  create() {
    return {
      onTick(r, api, rng) {
        if (!r.position && r.entriesUsed === 0) api.open(coin(rng));
      },
    };
  },
};

/** Banks at a target M. Shared shape for scalper and patient. */
const taker = (name: string, target: number, note: string): Bot => ({
  name,
  note,
  create() {
    return {
      onTick(r, api, rng) {
        if (!r.position) api.open(coin(rng));
        else if (r.position.m >= target) api.stop();
      },
    };
  },
});

/** Random entry moment, random exit moment. */
const random: Bot = {
  name: 'random',
  note: 'enters at a random moment, exits after a random delay',
  create() {
    let round = -1;
    let nextEntryT = 0;
    let exitT = 0;
    return {
      onTick(r, api, rng) {
        if (r.roundIndex !== round) {
          round = r.roundIndex;
          nextEntryT = r.now + rng() * 45_000;
        }
        if (r.position) {
          if (r.now >= exitT) api.stop();
          return;
        }
        if (r.now >= nextEntryT) {
          const before = r.entriesUsed;
          api.open(coin(rng));
          if (r.entriesUsed > before) {
            exitT = r.now + 1_000 + rng() * 24_000;
          }
          nextEntryT = r.now + CONFIG.COOLDOWN_MS + rng() * 10_000;
        }
      },
    };
  },
};

const TREND_WINDOW_MS = 10_000;
/** The buffer is kept longer than the window, or the reference point is always
 *  younger than 10 s and the bot never enters. */
const TREND_KEEP_MS = 12_000;

/** Enters with the direction of the last 10 seconds, banks at M = 3. */
const trend: Bot = {
  name: 'trend',
  note: 'side from the 10 s move, banks at M=3',
  create() {
    const hist: { t: number; px: number }[] = [];
    return {
      onTick(r, api) {
        hist.push({ t: r.now, px: r.px });
        while (hist.length > 1 && r.now - hist[0].t > TREND_KEEP_MS) hist.shift();
        if (r.position) {
          if (r.position.m >= 3) api.stop();
          return;
        }
        // Reference point: the freshest sample older than the window.
        let ref = -1;
        for (let i = 0; i < hist.length; i++) {
          if (r.now - hist[i].t >= TREND_WINDOW_MS) ref = i;
          else break;
        }
        if (ref < 0) return; // less than 10 seconds of history so far
        const move = r.px - hist[ref].px;
        if (move === 0) return;
        api.open(move > 0 ? 1 : -1);
      },
    };
  },
};

export const BOTS: Bot[] = [
  maxhold,
  taker('scalper', 1.5, 'enters at once, banks at M=1.5'),
  taker('patient', 5, 'enters at once, banks at M=5'),
  random,
  trend,
];

/**
 * Not a competitor but a measuring probe for task 1: long/short with equal
 * probability, random entry moment, no stop — pure time to liquidation.
 */
export const PROBE: Bot = {
  name: 'probe',
  note: 'calibration probe: random entry, no stop',
  create() {
    let round = -1;
    let entryAt = 0;
    return {
      onTick(r, api, rng) {
        if (r.roundIndex !== round) {
          round = r.roundIndex;
          entryAt = r.now + rng() * 40_000;
        }
        if (!r.position && r.entriesUsed === 0 && r.now >= entryAt) api.open(coin(rng));
      },
    };
  },
};

// --- extra competitors for the bankroll experiment -----------------------------
//
// These are not part of the section-8 five. They exist to answer one question:
// with a real balance and elimination, does refusing to play beat playing?

/** Never enters. The whole point: does doing nothing win? */
const sitout: Bot = {
  name: 'sitout',
  note: 'never enters at all',
  create() {
    return { onTick() { /* deliberately nothing */ } };
  },
};

/** Sits out the cheap rounds, then plays the weighted ones like a scalper. */
const lastround: Bot = {
  name: 'lastround',
  note: 'skips rounds 1-7, scalps the weighted ones',
  create() {
    const heavyFrom = CONFIG.ROUNDS - 3;
    return {
      onTick(r, api, rng) {
        if (r.roundIndex < heavyFrom) return;
        if (!r.position) api.open(coin(rng));
        else if (r.position.m >= 1.5) api.stop();
      },
    };
  },
};

/**
 * Cycles as fast as the cooldown allows, taking a sliver each time.
 *
 * The point of this one is to probe whether the entry limit is still holding
 * anything back: if raising the cap lets rapid churning farm the edge, this is
 * the bot that will show it.
 */
const churn: Bot = {
  name: 'churn',
  note: 'banks at M=1.05, re-enters as fast as the cooldown allows',
  create() {
    return {
      onTick(r, api, rng) {
        if (!r.position) api.open(coin(rng));
        else if (r.position.m >= 1.05) api.stop();
      },
    };
  },
};

/**
 * Re-enters the instant it has no position and never stops voluntarily.
 *
 * The edge on a trending tape accrues to time in position, so this is the bot
 * that profits most from dropping the post-liquidation lockout — it is the
 * probe for that rule specifically.
 */
const alwaysin: Bot = {
  name: 'alwaysin',
  note: 're-enters immediately, never stops',
  create() {
    return {
      onTick(r, api, rng) {
        if (!r.position) api.open(coin(rng));
      },
    };
  },
};

export const BANKROLL_EXTRA: Bot[] = [sitout, lastround, churn, alwaysin];
