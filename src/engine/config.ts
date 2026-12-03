import type { Fees } from './fees.ts';

/**
 * Every tunable number in the game. Calibration (scripts/calibrate.ts) edits
 * this file and only this file — no magic constants anywhere else.
 */
export type Config = {
  k: number;
  T_TARGET: number;
  /**
   * Optional per-round target lifetime. When present it overrides T_TARGET for
   * that round, which is how the difficulty curve is expressed: later rounds
   * aim at a shorter life, so the barrier tightens and the headline leverage
   * climbs — while still scaling with volatility, which a fixed leverage
   * schedule could not do.
   */
  T_TARGET_BY_ROUND?: readonly number[];
  /**
   * Optional per-round leverage. When present it sets `b = 1/L` directly and
   * the volatility adaptation is switched off for that round: the barrier no
   * longer follows the market, only the schedule. Unset by default.
   */
  LEVERAGE_BY_ROUND?: readonly number[];
  /**
   * Leverages the player may pick between, for the next entry. Only meaningful
   * with `BARRIER_AT_ENTRY`, where the barrier belongs to the position; the
   * first entry of `LEVERAGE_BY_ROUND` is the default until a pick is made.
   * Unset everywhere but FREE RUN on the PUMP test room.
   */
  LEVERAGE_CHOICES?: readonly number[];
  /**
   * Stakes the player may pick between, for the next entry. `STAKE` is the
   * default until a pick is made. Unset in the ladder tournament, whose
   * results are compared and so share one stake.
   */
  STAKE_CHOICES?: readonly number[];
  /**
   * Any whole-dollar stake from the first to the second, inclusive — 15 Oct
   * 2026, COIN RUN's $1-$1000 field. Where it is set it decides what is
   * allowed and `STAKE_CHOICES` are only the presets beside the field.
   */
  STAKE_RANGE?: readonly [number, number];
  /**
   * The most one position can pay, as a multiple of its stake. Reaching it
   * closes the position at exactly the cap. `null` is no cap.
   *
   * Measured on three sets of tapes at 2000x and 3000x with the fee model: a
   * cap of 3x keeps every honest style positive for the house and most of a
   * one-second bot's edge with it, at the cost of the large wins; high caps
   * (10-20x) are worse than none, because closing at the cap locks in luck
   * that would otherwise have run back to the barrier. Off by default — the
   * owner's call before the real-money mode carries withdrawals.
   */
  PAYOUT_CAP?: number | null;
  /**
   * Which σ estimator sets the barrier.
   *
   * `grid` measures the net move across each one-second bucket; `realised`
   * sums every tick's squared move inside the second. First passage depends on
   * the path rather than the endpoint, and `grid` cannot tell a busy second
   * from a quiet one that ended in the same place — which is why `k` came out
   * tied to the tick rate. See vol.ts.
   */
  SIGMA_MODE: 'grid' | 'realised';
  /**
   * Warm-up when the barrier does not depend on σ at all — that is, when
   * `LEVERAGE_BY_ROUND` sets it from a schedule. There is nothing to estimate,
   * so the wait only has to prove the feed is alive and fill the chart.
   *
   * **It was 30 s, and "fill the chart" was the binding requirement** — the
   * drawn window is `CHART_WINDOW_MS`, and any less opened round one on a stub
   * of a line with the autoscale still settling. That reason is gone: the
   * relay hands a newcomer `SNAPSHOT_MS` of history, 180 s of it, and the
   * browser draws all of it — the chart keeps 72 s against a 30 s window, so
   * the line is full before the first live tick arrives.
   *
   * What was left was proving the live stream is flowing — and the snapshot
   * arriving proves that too, since it came down the same socket. So it is
   * **zero**: the first live tick opens round one, and a player who has just
   * paid is in the game rather than watching a countdown for something that
   * has already happened.
   *
   * Zero also switches the re-warm debt off for this mode, which is right and
   * falls out of the arithmetic rather than needing a case: the debt is capped
   * at the warm-up, and a barrier that never reads σ owes nothing for a gap in
   * it. The adaptive mode keeps its full 120 s and its debt with it.
   */
  WARMUP_S_SCHEDULED: number;
  /** The count into round one, on the wall clock from the screen appearing. */
  COUNTDOWN_MS: number;
  B_MIN: number;
  B_MAX: number;
  VOL_WINDOW_S: number;
  VOL_HALFLIFE_S: number;
  WARMUP_S: number;
  BANK_START: number;
  STAKE: number;
  ROUNDS: number;
  ROUND_MS: number;
  INTERMISSION_MS: number;
  MAX_ENTRIES: number;
  COOLDOWN_MS: number;
  /**
   * How long after the press an open or a close is filled, in game time.
   *
   * 0 fills on the tick the player is looking at, which is a second old: the
   * whole game runs a second behind the feed for a smooth chart. Anybody with
   * the live price in another tab therefore knows where the market went over
   * that second before the fill is set, and measured on the shipped tapes that
   * is worth 5.5 to 22 points of house edge at 1000-2000x.
   *
   * 1000 fills on the first tick at or after the press plus a second — the true
   * price at the moment of the press, which the chart reaches one second
   * later. The head start is already baked into the entry and buys nothing.
   * Measured on our five-venue average: the 1 s seer's advantage over an
   * honest player falls from 5.5 to -2.0 points at 1000x and from 13.8 to 0.6
   * at 2000x, while the house's edge on an honest player does not move.
   *
   * Liquidation is not delayed: there is no decision in it to get ahead of.
   * Set to 0 to go back.
   */
  FILL_DELAY_MS: number;
  /**
   * The fill delay for opens alone, when set — closes keep `FILL_DELAY_MS`.
   *
   * The edge a bot spends is in the entry, not the exit: measured with a
   * second of foresight, choosing the direction halved liquidations while
   * seeing the barrier coming bought 4.5%. So the open is the press worth
   * delaying, and a close can stay on the price under the dot, which is what
   * made the 12 Oct trial feel wrong. Trial on the `test-fill` branch,
   * 19 Oct 2026, FREE RUN only.
   */
  ENTRY_FILL_DELAY_MS?: number;
  /**
   * The real-money fee model — liquidation buffer, haircut on wins, win fee —
   * with the screen showing the net payout. See `fees.ts`. null is the plain
   * game, where M = 1 + move / b and the barrier is the liquidation.
   */
  FEES: Fees | null;
  /**
   * Whether a liquidation closes entries for the rest of the round.
   *
   * This is what makes an early death cost more than a late one. Turning it
   * off leaves the bank as the only brake, which is measured in the README.
   */
  LOCKOUT_AFTER_LIQUIDATION: boolean;
  /**
   * Fix the barrier at entry from the volatility of that moment, instead of
   * freezing it once per round.
   *
   * Round-level freezing keeps one number on screen for everyone in a round,
   * which is what the tournament wants. Continuous practice has no rounds to
   * freeze against, and a barrier set once would be describing a market from
   * twenty minutes ago — measured σ moves by 2.5x across half-hour windows.
   */
  BARRIER_AT_ENTRY: boolean;
  FEED_GAP_VOID_MS: number;
  /**
   * How far the price must have moved across a hole for the round to be void,
   * as a fraction of that round's barrier.
   *
   * **A quiet gap is harmless, and voiding on duration alone could not tell
   * the two apart.** `bbo` fires when the top of book changes, so no message
   * means the price did not move: nothing was missed, the position was marked
   * correctly throughout, and the round was not harmed. This file has measured
   * the top of book standing still for 33 seconds and 40% of a Sunday evening
   * spent inside such a pause — on a quiet market that is a void every few
   * minutes for nothing, which is what it became.
   *
   * What actually harms a player is a jump *across* the hole, because a
   * position could have been liquidated and un-liquidated where nobody was
   * looking. The barrier is the right yardstick: it is the distance this game
   * is about. A quarter of it is deliberately cautious — every gap where
   * anything meaningful happened still voids, and only the still ones stop.
   */
  FEED_GAP_VOID_JUMP: number;
};

export const CONFIG: Config = {
  /**
   * Barrier width coefficient: `b = k · σ₁ · √T_target`.
   *
   * **Fitted 0.468 on HYPE across two days**, 23-24 Aug 2026 — five hours of
   * microprice recording at 5.8 and 8.6 ticks/s, sliced into three 30-minute
   * windows spanning σ₁ = 8.55e-5 to 3.38e-4, a 3.95x range. Medians come out
   * 21.0 / 20.8 / 19.0 s: a 1.11x spread over a 3.95x spread in volatility,
   * which is the adaptation doing exactly what it is there for.
   *
   * The value only means anything alongside `SIGMA_MODE: 'realised'`. Under
   * the old one-second grid the same pool could not be fitted at all — k came
   * out 1.124 on the quiet day against 1.543 on the busy one, and pooling them
   * missed the corridor on every tape. Changing the estimator changes the
   * scale of σ, so k moved with it; the two must be re-fitted together.
   */
  k: 0.468,
  /** Target median position lifetime, seconds. */
  T_TARGET: 20,

  /**
   * Barrier distance clamps: 0.02% … 1%.
   *
   * B_MIN turns out to guard something more important than absurd leverage.
   * On a very quiet market, hitting the 20 s target needs b ≈ 1.2e-5, and at
   * that width the round's price drift is 1–5.7x the whole barrier. Drift plus
   * a one-sided floor is what makes E[M] > 1, so the game becomes a lottery:
   * measured with the clamp removed, balances ran from $10k to $78k and the
   * no-dominant-strategy criterion failed hard — on the mid price too, so it
   * is the market, not the microprice.
   *
   * With the clamp in place a very quiet market simply plays slower. That is
   * the better failure: slow beats a drift lottery.
   */
  SIGMA_MODE: 'realised',
  /*
   * Zero: with a scheduled barrier there is no sigma to estimate, so a wait
   * here buys nothing. It was 5 for a day (8 Sep 2026) so that the count into
   * round one would be the engine's own clock — and that held the first digit
   * on screen for as long as the socket took to open, because the engine
   * cannot count before it has a tick. The count now runs on the wall clock
   * from the moment the screen appears, and round one is gated on `startAt`
   * instead: see `COUNTDOWN_MS` and `GameInput['start']`.
   */
  WARMUP_S_SCHEDULED: 0,
  /*
   * The 5-4-3-2-1 before round one, in both modes.
   *
   * Counted on the wall clock from the instant the game screen mounts, so it
   * starts before the socket has opened and does not wait for a tick. Round
   * one opens on the first tick at or after `startAt`, which the browser
   * fixes when it releases its first live tick: that tick's time plus
   * whatever is left of this. The referee is told the same instant and gates
   * on it too, so both engines open round one on the same tick.
   */
  COUNTDOWN_MS: 5000,
  B_MIN: 0.0002,
  B_MAX: 0.01,

  /** Volatility estimation window, seconds. */
  VOL_WINDOW_S: 300,
  /** EWMA half-life over squared one-second returns. */
  VOL_HALFLIFE_S: 60,
  /** Below this much history a round does not start. */
  WARMUP_S: 120,

  /**
   * Starting bank and the stake per entry.
   *
   * Ten stakes, not three. Measured: at a $3000 bank the liquidation rate of
   * about 50% knocks half the table out before the session ends and the spread
   * between strategies blows out to 3x, failing the section-8 criterion. At
   * $10,000 the criterion passes and elimination becomes a rare ending rather
   * than the norm. See "Bankroll" in the README.
   */
  BANK_START: 10_000,
  STAKE: 1_000,

  ROUNDS: 10,
  /**
   * The difficulty ladder: 1000x in round one, 10000x in round ten.
   *
   * This pins the barrier to the schedule and switches the volatility
   * adaptation off — deliberately, and it is the whole cost. Measured on the
   * shipped tapes, median position lifetime per rung:
   *
   * | round | leverage | calm / normal / volatile | spread |
   * |---|---|---|---|
   * | 1 | 1000x | 239.6 / 199.2 / 30.7 s | 7.8x |
   * | 5 | 5000x | 24.9 / 19.1 / 3.5 s | 7.1x |
   * | 10 | 10000x | 10.4 / 8.6 / 1.6 s | 6.7x |
   *
   * So the same round is a different game depending on the market: round one
   * on a calm tape never liquidates inside its sixty seconds, and round ten on
   * a busy one gives 1.6 s, which is no time to read anything or decide
   * anything. Set to `undefined` to go back to the adaptive barrier.
   */
  LEVERAGE_BY_ROUND: [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000],
  ROUND_MS: 60_000,
  INTERMISSION_MS: 15_000,

  /**
   * No cap on entries in a round — adopted 29 Aug 2026, having twice been
   * kept at 3.
   *
   * The reason given for removing it is a feel one and it is a fair one: three
   * entries are spent in the first half of a round and the rest of it is spent
   * waiting, which is not a game. Elimination roughly doubles without the cap,
   * and that was wanted rather than tolerated.
   *
   * What it costs is written down in CLAUDE.md rather than here, because it is
   * a supply decision and not an engine one: coins are one per dollar of
   * profit and `E[M] = 1.251` on the shipped tapes, so lifting the cap raises
   * median profit per session by half again for a player who wants it, and by
   * nothing at all for one who holds a single position. The cooldown is now
   * the only thing spacing entries, and scheduled tournaments are where the
   * real bound belongs.
   */
  MAX_ENTRIES: Number.MAX_SAFE_INTEGER,
  COOLDOWN_MS: 4_000,
  // Tried at 1000 on 12 Oct 2026 and taken back the same day: the second
  // between the press and the fill felt wrong. See CLAUDE.md.
  FILL_DELAY_MS: 0,
  // COIN RUN keeps the plain game: its coins settle a share of the token
  // allocation, and a 25-30% house edge would cut what every run earns.
  FEES: null,
  /**
   * A liquidation no longer ends the round for the player.
   *
   * The entry cap and the cooldown still apply, so a round is still at most
   * three entries and they are still spaced; what changes is that the third
   * one is available after a liquidation as well as after a voluntary close.
   *
   * Measured before adopting, 400 sessions a tape: the section-8 criterion
   * still holds — worst neighbour ratio 1.16 against 1.10 with the lockout,
   * well inside the 1.5 limit, and the order of the table barely moves. What
   * does change is the downside: elimination goes from 3-5% to 12-18% for the
   * bots that stay in the market, because three stakes a round can now all be
   * lost to liquidations. The tournament is harsher, not unbalanced.
   */
  LOCKOUT_AFTER_LIQUIDATION: false,
  BARRIER_AT_ENTRY: false,

  /**
   * A feed outage longer than this during a round voids the round.
   *
   * The spec said 2 s, and on a busy market that was fine: the worst pause in
   * an hour of recording was 1021 ms. On a quiet one it is not. `bbo` only
   * emits when the top of book changes, so when BTC goes still the quotes go
   * still with it — measured over 64 minutes at 6.5 ticks/s, seven pauses
   * exceeded 2 s and the worst reached 2963 ms, which would have voided
   * **10.4% of rounds** on a perfectly healthy feed.
   *
   * At 4 s: zero false voids in that window, 2.6x headroom over p99.9 (1546 ms)
   * and 1.35x over the worst pause seen. The cost is that a genuine outage
   * shorter than 4 s no longer voids — see the note in the README on why a
   * quiet gap is harmless and a gap with a price jump is not.
   */
  FEED_GAP_VOID_MS: 4_000,
  FEED_GAP_VOID_JUMP: 0.25,
};

export type GameMode = 'tournament' | 'practice';

/**
 * Practice has no clock: it ends when the player stops or runs out of money.
 *
 * The bank is already a timer, and a better one than a fixed bell — it ends a
 * session in proportion to how badly the run is going. Measured: an
 * overtrading style is wiped out in 37% of five-minute sessions and 83% of
 * ten-minute ones, while a patient one keeps going. A clock would replace that
 * with an arbitrary cutoff, force-close whatever position is open when it
 * lands, and add an end-of-session urge to squeeze in one more trade — the
 * opposite of what a trainer should teach.
 *
 * This value is just "long enough that the round never ends on its own".
 */
const PRACTICE_UNLIMITED_MS = 6 * 60 * 60 * 1000;


/**
 * Free practice: one uninterrupted session, no round structure, no entry
 * limit and no lockout after a liquidation — the bank is the only brake.
 *
 * The section-8 balance criterion deliberately does not apply here. It exists
 * so that tournament scores are comparable; in practice there is nobody to
 * compare against, and the fact that overtrading empties the bank is the
 * lesson rather than a balance failure. Measured with every limit removed:
 * a churning bot is eliminated in 100% of sessions, while trend-following
 * pulls 1.54x ahead of random entries instead of the 1.04x the tournament
 * rules flatten it to.
 */
export const PRACTICE: Config = {
  ...CONFIG,
  // Trial, 19 Oct 2026: opens fill a second after the press, closes do not.
  // Overridden by `?fill=<ms>` on the test build. See `ENTRY_FILL_DELAY_MS`.
  ENTRY_FILL_DELAY_MS: 1000,
  ROUNDS: 1,
  ROUND_MS: PRACTICE_UNLIMITED_MS, // overridden by configFor
  INTERMISSION_MS: 0,
  MAX_ENTRIES: Number.MAX_SAFE_INTEGER,
  LOCKOUT_AFTER_LIQUIDATION: false,
  BARRIER_AT_ENTRY: true,
  /**
   * A fixed 5000x, and the adaptive barrier is gone from here too — decided
   * 3 Sep 2026, reversing what this comment used to argue.
   *
   * It said practice keeps the adaptive barrier because it is where the feel
   * of the game is learned, and that the formula buys the same twenty-second
   * position whatever the market is doing. The owner's position is that
   * practice *should* be a property of the market: what a player learns there
   * is what this evening feels like, not what a calibrated exercise feels
   * like. That is a product decision and it is taken with the cost known.
   *
   * The cost, measured, not estimated. 5000x is the ladder's fifth rung, and
   * on the three shipped tapes it gives **24.9 / 19.1 / 3.5 s** of median
   * position life — a sevenfold swing between a calm evening and a busy one,
   * on one asset. The adaptive barrier gave 21.0 / 20.8 / 19.0 across a
   * volatility range of nearly four. So the acceptance corridor of 15-25 s no
   * longer holds in practice, and neither section-8 task is meaningful here —
   * which was already true of practice, where there is nobody to compare
   * against.
   *
   * What it buys is everything `k` was costing. The coefficient is fitted per
   * asset from a recorded tape, and it is the only thing that made a change of
   * asset a research project rather than a config edit. Nothing in either mode
   * reads it now.
   *
   * The 120-second warm-up goes with it: `warmupSecondsFor` returns
   * `WARMUP_S_SCHEDULED` whenever a schedule is set, and there is no sigma to
   * estimate. One rung, because practice has one round.
   */
  /*
   * Back to 5000x the same day: at 1000x the game was too slow to be a game.
   * What was measured while it ran is kept below. The real-money ceiling stays
   * 1000x; practice is paper, carries no money and no bot problem, so it is
   * free to be exciting. The two were briefly the same number for a reason
   * that turned out not to be worth the boredom.
   *
   * 1000x from 12 Oct 2026, on the owner's call: the same leverage the planned
   * real-money mode would run at, so practice teaches the game that would be
   * played for money. The 5000x reasoning above is kept as what this replaced.
   *
   * The cost is speed, measured with the barrier at exactly 1/L and the
   * position held until liquidated: median life 365 / 214 / 25 s on the HYPE
   * tapes and 299 / 170 / 87 s on the LIT ones, calm to volatile, against
   * 25 / 19 / 3 and 16 / 11 / 8 s at 5000x. On a quiet market a position now
   * lives minutes, and only 7-15% are liquidated inside thirty seconds.
   *
   * 5000x with the fees from 12 Oct 2026, asked for to try on paper after
   * 2000x. With the 48% buffer a position dies after 1.04 bp, which is the old
   * 10000x by distance, while a shown 2x needs 3.7 bp. Not a leverage a
   * real-money mode can run at: a bot a second ahead beats the house here.
   *
   * 3000x from later that day, between the two: dies after 1.73 bp (about
   * 5,800x by distance), a shown 2x needs 5.4 bp, and positions live
   * 14.0 / 11.4 / 7.4 s on the LIT tapes.
   */
  LEVERAGE_BY_ROUND: [3000],
  /*
   * And the header's two pickers from later the same day, for both modes:
   * a stake of $1-$10 and a leverage of 1000-3000x, opening on 3000x since 14 Oct 2026 (2000x before).
   * FREE RUN keeps a paper bank large enough never to be the brake — at a
   * $10 stake it is not a timer any more, and the money that matters is in
   * COIN RUN.
   */
  /*
   * The real-money fees, on paper — 12 Oct 2026, asked for so practice feels
   * like the money mode would. Papertrade's launch parameters for BTC, the
   * only ones published; the buffer kept as a share of the barrier.
   *
   * And 2000x rather than 5000x with it, because the buffer changes what a
   * leverage feels like. Median position life on the LIT tapes, held until
   * liquidated, calm / normal / volatile:
   *
   *   1000x, no fees    299 / 170 / 87 s
   *   1000x, fees        70 /  51 / 28 s
   *   2000x, fees        23 /  16 / 11 s
   *   5000x, no fees     16 /  11 /  8 s   (what practice was)
   *
   * 2000x with fees plays about as fast as 5000x did without, and it is the
   * highest leverage at which the house measured profitable against a player
   * a second ahead — so this is the number a real-money mode could run at.
   */
  FEES: {
    // 0.70 since 18 Oct 2026, on the owner's call, from 0.48 (Papertrade's
    // figure): at 3000x the liquidation comes in from 1.73 bp to 1.00 bp —
    // 10000x by distance, which is what the game now shows (`shownLeverage`)
    // — while wins are paid exactly as before. Measured on 28 minutes of
    // live PUMP: the pool keeps 50% of honest stakes against 36%, and a bot
    // seeing 0.38 s ahead takes 18% against 31%.
    buffer: 0.70,
    deadband: 1 / 50_000,
    baseRate: 0.10,
    rateMultiplier: 15_000,
    referenceNotional: 100_000,
    positionMultiplier: 814.598,
    winFee: 0.02,
  },
  /*
   * FREE RUN picks its stake again — 17 Oct 2026, on the owner's call: the
   * slider above the buttons, $1 to $100 in paper money, opening on $20 at
   * the centre of the track, the same as COIN RUN. It was a fixed $1000 from
   * 14 Oct. The leverage stays fixed at 3000x.
   */
  STAKE: 20,
  STAKE_CHOICES: [1, 5, 10, 25, 50, 100],
  STAKE_RANGE: [1, 100],
  BANK_START: 1_000_000,
};

/**
 * FREE RUN on PUMP — 12 Oct 2026, asked for on that room alone. The player picks
 * the leverage for the next entry. PUMP measured 1.57x LIT's per-second
 * volatility in one window, so these sit lower than LIT's 3000x: 2000x plays
 * about as fast (a ~10 s position, estimated from the LIT tapes by
 * life ∝ (distance/σ)², not yet measured on a PUMP tape), 1000x about 40 s,
 * 2500x about 7 s.
 */
/** Kept as a name: FREE RUN has one config for every room since the pickers. */
export const PRACTICE_PUMP: Config = PRACTICE;

/**
 * COIN RUN as real money — 12 Oct 2026, on the owner's call.
 *
 * No rounds and no entry fee: the player trades continuously from a USDC
 * balance held by the relay, picking a stake of $1-$10 and a leverage of
 * 1000-3000x for each entry, under the fee model FREE RUN already shows. The
 * engine here only decides what happens to a position; the money is the
 * relay's — it debits the stake on open and credits `stake x M` on close, from
 * its own tape. So the engine's own bank is set out of the way: it must never
 * be the thing that refuses an entry the real balance would allow.
 *
 * The ten-round ladder is `CONFIG` and is kept whole for the day the
 * tournament format comes back.
 */
export const MONEY: Config = {
  ...PRACTICE,
  // On since 19 Oct 2026. The relay's ledger fills COIN RUN with its own
  // engine and sends this figure in `rules`, which the browser adopts, so the
  // two agree on the tick every open fills on.
  ENTRY_FILL_DELAY_MS: 1000,
  LEVERAGE_BY_ROUND: [3000],
  // 3000x only since 17 Oct 2026, on the owner's call, after an account with
  // foresight farmed small moves at 1000x (CLAUDE.md). Was 1000-3000x.
  LEVERAGE_CHOICES: [3000],
  // $1-$100 since 17 Oct 2026, opening on $20 — the centre of the slider's
  // stops. Was $1-$1000 typed into a field. The operator's saved settings
  // carry the range too, and once saved they win over this.
  STAKE: 20,
  STAKE_CHOICES: [1, 5, 10, 25, 50, 100],
  STAKE_RANGE: [1, 100],
  BANK_START: 1_000_000_000,
  PAYOUT_CAP: null,
  /*
   * No end — 15 Oct 2026. It inherited PRACTICE's one six-hour round, and a
   * tab left open in a wallet's browser for longer reached the bell: the
   * engine finished and drew the ten-round ladder's summary, `Session over`
   * with `+$999,990,000` and a `Collect 999,990,000 coins` button — the
   * engine's out-of-the-way bank, read as a score. Nothing was paid or
   * counted. A real-money session ends when the socket does, never on a clock.
   */
  ROUND_MS: 10 * 365 * 24 * 60 * 60 * 1000,
};

/**
 * LIQ coins awarded per dollar of stake lost to a liquidation in COIN RUN —
 * 12 Oct 2026, on the owner's call. A liquidated $1 is 100 LIQ. Only COIN RUN
 * awards them, and only the relay's ledger decides that a liquidation happened.
 */
export const LIQ_PER_USDC = 100;

/**
 * LIQ ARENA's COIN RUN — 2 Nov 2026, on the owner's call: a dollar enters a
 * match, and the match mints LIQ for what the player does in it — 8 a kill,
 * 2 an assist, with no cap per match, inside the supply below. Only the relay's
 * replay of the match decides what was done (`server/arena.ts`).
 */
export const ARENA_COIN = { ENTRY_USDC: 1, LIQ_KILL: 8, LIQ_ASSIST: 2 } as const;

/**
 * CANDLES — 3 Nov 2026, on the owner's brief: call ten 10-second candles green
 * or red before the first one opens, and a streak from the first candle pays
 * by the table below. Settled by the relay on its own quotes (`server/candles.ts`),
 * the rules in `src/engine/candles.ts`, shared by both.
 *
 * - `PAYTABLE[k]` is the multiple of the stake paid for a streak of exactly k
 *   (the stake included). Version 1, the owner's: 0-2 nothing, 3 the stake
 *   back, then doubling to 64x at 9, and 500x for all ten. At a fair coin it
 *   returns 92.58% of stakes; `HOUSE_FEE` of every stake is the house's and
 *   the rest goes to the game's pool, which pays the wins — so the pool keeps
 *   5.42% of turnover on average. **Measured sensitivity**: 50.53% right a
 *   candle is break-even (100%), 51% returns 107.8%, and a trending hour in
 *   which 55% of candles closed green would have returned 198% to "all
 *   green" — the 500x prize turns a small edge into a large one.
 * - A tie (close equal to open within `TIE_REL` of the price) is a miss. On
 *   our five-venue average it is effectively never: 0 in 2,062 candles over
 *   six hours of HYPE and LIT. Every 1% of ties takes ~7 points off the return.
 * - `ORACLE_GAP_MS`: a boundary with no quote within this before it voids the
 *   game and gives the whole stake back, fee included.
 * - A table is versioned; a game is settled by the table it was taken under,
 *   which is stored with it.
 */
export const CANDLES = {
  CANDLE_MS: 10_000,
  COUNT: 10,
  STAKE_RANGE: [1, 100] as const,
  STAKE: 20,
  HOUSE_FEE: 0.02,
  TIE_REL: 1e-9,
  ORACLE_GAP_MS: 2_000,
  /**
   * Candle 1 is the next candle to open if it opens at least this long after the call, else the one after it —
   * 4 Nov 2026, the owner's, where one whole candle used to be skipped (10-20 s of waiting, 15 on average; now
   * 2-12, 7). It is what keeps a client that sees the price ahead of the chart out of candle 1: ~0.38 s reading the
   * relay's stream, ~0.9 s reading the venues directly, and a bot seeing 0.4 s into a 10 s candle would be right on
   * it ~56% of the time, which on this table returns ~104%. 1 s was weighed and left a 0.1 s margin for a second's
   * saving on average.
   */
  MIN_LEAD_MS: 2_000,
  PAYTABLE_VERSION: 1,
  PAYTABLE: [0, 0, 0, 1, 2, 4, 8, 16, 32, 64, 500] as readonly number[],
  /**
   * LIQ for a staked game liquidated — ended with nothing paid — per dollar of its stake, by the candle that ended
   * it: 10 on candle 1, 20 on candle 2, 30 on candle 3 (3 Nov 2026, the owner's). At a fair coin that is 13.75 LIQ
   * a dollar staked, and the player's average loss per LIQ about $0.0054 — half what FLASH PERPS' 100 a dollar
   * liquidated costs, where 100 here would have made LIQ thirteen times cheaper. A FREE game mints nothing.
   */
  LIQ_BY_MISS: [10, 20, 30] as readonly number[],
} as const;

/**
 * UP/DOWN — 4 Nov 2026, a FREE prototype on the owner's brief: pick a window of 10-60 s and a direction; if the
 * price at the bell is on your side of the entry, the trade pays `PAYOUT` (the stake included), else nothing. The
 * rules are `src/engine/updown.ts`.
 *
 * - `PAYOUT` 1.8x returns 90% at a fair coin (the owner's, 4 Nov 2026, where 1.85x — 92.5%, level with CANDLES —
 *   was first proposed). Break-even for a player is 55.6% right; 1.9x would be 52.6%, which a trending hour of
 *   $PUMP has beaten (55-58% green on recorded tapes).
 * - `FILL_DELAY_MS`: the entry is the price a second after the press, as a PERPS open fills. A client reading the
 *   relay's stream sees ~0.38 s past the chart, and on a 10 s window a known start is worth ~56% right (estimated)
 *   — over the payout. A second on, nobody has seen the entry when they press.
 * - A tie (close equal to the entry within `TIE_REL`) is a loss, as in CANDLES (4 Nov 2026, the owner's; it was a
 *   refund first). On our five-venue average it is effectively never. No quote within `ORACLE_GAP_MS` before
 *   the entry or the bell voids the trade, stake back.
 * - No cap on open trades, on the owner's call: `COOLDOWN_MS` between presses is the only spacing, as PERPS.
 * - Real money from 4 Nov 2026, on the owner's call: a stake of `STAKE_RANGE` is taken and the trade settled by the
 *   relay (`server/updown.ts`) on its own quotes, the house taking `CANDLES.HOUSE_FEE` of every stake out of what the
 *   LP pool receives, as in CANDLES. A lost trade is a liquidation and mints `LIQ_PER_LOST_USDC` LIQ a dollar of its
 *   stake: 20. At 1.8x a player loses 10% of turnover on average and mints 10 LIQ a dollar staked, so a LIQ costs
 *   ~$0.01 of expected loss — level with PERPS' (~$0.011), dearer than CANDLES' (~$0.0054): a new game is not the
 *   cheap way to LIQ.
 */
export const UPDOWN = {
  WINDOWS_S: [10, 20, 30, 40, 50, 60] as readonly number[],
  WINDOW_S: 30,
  PAYOUT: 1.8,
  FILL_DELAY_MS: 1_000,
  COOLDOWN_MS: 4_000,
  TIE_REL: 1e-9,
  ORACLE_GAP_MS: 2_000,
  STAKE_RANGE: [1, 100] as const,
  LIQ_PER_LOST_USDC: 20,
} as const;

/**
 * Every LIQ that will ever exist — 13 Oct 2026, on the owner's call. A fair
 * launch: supply starts at zero, there is no pre-mint and no allocation, and
 * the only thing that mints LIQ is a liquidation in COIN RUN, at
 * `LIQ_PER_USDC`. When the total minted reaches this, minting stops; at 100 a
 * dollar that is $10,000,000 of stakes liquidated.
 */
export const LIQ_SUPPLY = 1_000_000_000;

/**
 * Who earns what on a COIN RUN trade — 13 Oct 2026, modelled on Papertrade.
 *
 * The other side of every trade is the LP pool: a losing close or a
 * liquidation pays into it, a win is paid out of it, and the haircut on wins
 * (`FEES` in `MONEY`) stays in it. The house earns two fees and nothing else:
 *
 *  - `FEES.winFee`, 2% of a win's gain after the haircut, already taken off
 *    what the player is paid;
 *  - `LP_LOSS_FEE`, 2% of a loss, carved out of what the LP receives — never
 *    added to the player's loss.
 *
 * Papertrade charges the loss fee only while its payout queue is empty. There
 * is no queue here — a win is credited at once — so it is always charged.
 */
export const LP_LOSS_FEE = 0.02;

/**
 * The LP pool's ceiling, in dollars — 14 Oct 2026, on the owner's call,
 * modelled on Papertrade's LP overflow (theirs is $5M and goes to stakers).
 * Once the pool holds more than this, every dollar above it goes to buying
 * LIQ back on the market and burning it, once LIQ trades. Read by About,
 * Terms and the admin's overflow figure; nothing moves money on it today.
 */
export const LP_CAP_USDC = 3_000_000;

/**
 * Whether COIN RUN — the ten-round paid tournament — and the two things fed by
 * its coins, the leaderboard and the ticket page, are offered at all.
 *
 * **Closed on 12 Oct 2026, on the owner's call, and kept whole.** COIN RUN is
 * to come back later as real trading; the tournament format waits until then.
 * Nothing behind it is removed: the engine's ladder, the relay's referee,
 * sessions, payments, the board and the tickets are all intact, and setting
 * this back to `true` restores the menu entries and their paths. While closed,
 * `/coin-run`, `/leaderboard` and `/tournament` land on the title screen.
 *
 * **Reopened later the same day**, with the ticket page, on the owner's call.
 * The board stays closed on its own switch below.
 */
export const COIN_RUN_OPEN = true;

/**
 * Whether the leaderboard is offered. Split from `COIN_RUN_OPEN` when COIN RUN
 * came back on 12 Oct 2026 without it: the board restarted at zero on PUMP and
 * was not asked back. `/leaderboard` lands on the title while this is false.
 */
export const BOARD_OPEN = true; // back 14 Oct 2026, ranked by LIQ held

/** The coin is a plain string: `engine/` imports nothing from `feed/`. */
export function configFor(mode: GameMode, coin?: string): Config {
  void coin; // one config for every room since the pickers; kept for the next one
  return mode === 'practice' ? PRACTICE : MONEY;
}

/** The quick picks beside the stake field, kept to those inside the range. */
export const STAKE_PRESETS = [1, 5, 10, 25, 50, 100, 500] as const;
export const presetsWithin = (min: number, max: number): number[] =>
  STAKE_PRESETS.filter((p) => p >= min && p <= max);

/** Whether a config allows this stake: a whole dollar in its range, else one of its choices. */
export function stakeAllowed(cfg: Pick<Config, 'STAKE_RANGE' | 'STAKE_CHOICES'>, s: unknown): boolean {
  if (typeof s !== 'number') return false;
  if (cfg.STAKE_RANGE) return Number.isInteger(s) && s >= cfg.STAKE_RANGE[0] && s <= cfg.STAKE_RANGE[1];
  return !!cfg.STAKE_CHOICES?.includes(s);
}

/**
 * When a player's trading is held for review before a withdrawal — 17 Oct
 * 2026, after the first account that took the LP with foresight.
 *
 * Liquidation rate is the signal, as measured long ago in CLAUDE.md: honest
 * play is liquidated 32-47% of the time, a client that sees about a second
 * ahead 8-9%. On the live book the honest accounts ran 18-91%; the flagged
 * one ran 11% overall and 7% at 1000x, with +24% returned on every dollar
 * staked where honest play pays the house 23-30%. Both conditions must hold
 * over enough trades, so a lucky streak or a careful loser is left alone —
 * and a trend rider, who is liquidated often and wins rarely but big, is
 * not what this catches. That is the payout cap's job.
 */
export const REVIEW = {
  /** Closed trades since the last clearance before anything is judged. */
  minTrades: 40,
  /** Liquidated share at or under which the play looks informed. */
  maxLiqRate: 0.15,
  /** Profit per dollar staked at or over which it is worth a look. */
  minReturn: 0.10,
} as const;

/**
 * ARENA — FLASH PERPS played player against player, 9 Nov 2026, on the owner's brief. A match starts every hour;
 * everyone in it trades the same $PUMP price on the same clock, round by round, on the old ten-round ladder (1000x
 * in round one, a thousand more each round, 10,000x from round ten on), and after every round the bottom
 * `CUT` of the players still in — by balance, across the whole match, not within a room — are out. When two are
 * left they play one more round and the larger balance wins. Rooms of `ROOM` are only who you see on the chart:
 * they are dealt again every round and decide nothing. Bots fill the empty seats and play by the same rules; they
 * may win; the winner card says when the winner is one.
 *
 * Free while it is tested: the entry and the prize below are the plan, not live, and nothing here moves money.
 */
export const MATCH = {
  EVERY_MS: 60 * 60_000,
  /**
   * The count before round one — 12 Nov 2026, asked for as FLASH PERPS has it: a match is dealt on its slot and the
   * first round opens this long after, so a player is on the screen and ready when it does. Ten seconds at first,
   * five from 13 Nov (the same as the count into every other round).
   */
  START_MS: 5_000,
  /** How long a finished match's result is still answered to those who played it, once the next has started. */
  RESULT_MS: 60_000,
  /** With instant starts: matches on at once, and how long one nobody is still playing is kept for the last person's card. */
  MAX_LIVE: 20,
  IDLE_MS: 120_000,
  ROUND_MS: 60_000,
  /** 30 s since 13 Nov 2026 (20 from 10 Nov, 15 before): the break is where the room's places are read and the room talks. */
  BREAK_MS: 30_000,
  /**
   * The count into every round — 13 Nov 2026, asked for as FLASH PERPS counts a player in. The last five seconds of
   * the break since 16 Nov 2026 (it was five more on top of the break's 30): heard, a tick a second and the gong,
   * while the break's window is still up. Also round one's whole wait in an instant match.
   */
  ROUND_COUNT_MS: 5_000,
  /**
   * The format since 12 Nov 2026, on the owner's call (it replaced a cut of the bottom half of the whole match from
   * round eleven, down to a final of two).
   *
   * **The group stage** is `GROUP_ROUNDS` rounds of `ROUND_MS` in the room the match opened with, the ladder
   * climbing to its top; only the broke go out. At the bell of its last round the best `PASS` of every room go
   * through to the playoff and the rest are out. A room with fewer than `PASS` left sends fewer: its seats burn,
   * nobody from another room takes them.
   *
   * **The playoff** is rounds of `PLAYOFF_MS`, the rooms seated anew before each by balance (best with worst, so
   * rooms are level), the best `PASS` of every room going through, until `FINAL_SIZE` or fewer are left.
   *
   * **The final** is `FINAL_MS`, one room of up to `FINAL_SIZE` — there is no semifinal (13 Nov 2026, on the owner's
   * call: rooms of ten, five through, the final of ten with five paid; simulated on twelve matches of bots it ran
   * 25 minutes against 30 for rooms of five with three through). Places by balance at the bell; `PRIZE_SPLIT` is
   * the first five's share of the prize. A player who is broke wins nothing, and their share is not paid; with
   * everybody broke there is no winner. Balances carry through the whole match from `BANK`. Not trading is allowed.
   *
   * The breaks from the last group round on are `PLAYOFF_BREAK_MS`: the count of who went through for `COUNT_MS`,
   * then the new room filling up.
   */
  GROUP_ROUNDS: 10,
  PLAYOFF_MS: 120_000,
  FINAL_MS: 180_000,
  PLAYOFF_BREAK_MS: 30_000,
  COUNT_MS: 15_000,
  /** Of a room of `ROOM`, the best half go through. */
  PASS: 5,
  /** The final is everybody left once this many or fewer remain: one room, no semifinal. */
  FINAL_SIZE: 10,
  /** The first five of the final share the prize; the broke take nothing and their share is not paid. */
  PRIZE_SPLIT: [0.5, 0.25, 0.12, 0.08, 0.05] as readonly number[],
  /**
   * The room's chat, open only in the break: a line's length, how many one player may post in a break, the least
   * time between two of them, and how many a room keeps.
   */
  CHAT_MAX_LEN: 80,
  CHAT_PER_BREAK: 8,
  CHAT_GAP_MS: 700,
  CHAT_ROOM_MAX: 40,
  /** The ladder, round by round; past its end every round plays its last rung. */
  LADDER: [1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10_000] as readonly number[],
  BANK: 10_000,
  /** A position is a share of the balance it is opened from: 10, 25, 50, 75% or MAX (14 Nov 2026: 10% added, 100% is called MAX). */
  FRACTIONS: [0.1, 0.25, 0.5, 0.75, 1] as readonly number[],
  ROOM: 10,
  /**
   * Bots in a match, dealt at random in this range for every match — 50 to 300 since 10 Nov 2026, on the owner's
   * call, where a match used to be filled up to 120-200 seats. They put their names down over the wait as people
   * do: `1 - r^REG_CURVE` of the way through it, so few early and most near the start (a quarter by half-time, a
   * third in the last tenth), the last of them `REG_CLOSE_MS` before it. The lobby's count is people plus the bots
   * registered so far, and the match that starts has exactly that many players.
   */
  BOTS: [50, 300] as const,
  REG_CURVE: 2.2,
  REG_CLOSE_MS: 1_500,
  /** Registrations a match takes. */
  MAX_PLAYERS: 5_000,
  COOLDOWN_MS: 4_000,
  /**
   * How far back a press may be filled: the screen stamps it with the moment it was drawing, which reaches the relay a
   * one-way trip later. 600 ms covers a ~400 ms trip and the quote step, as in PERPS (the slack in MAX_LOOKBACK_MS).
   */
  LOOKBACK_MS: 600,
  /**
   * An open fills this long after the press, at the price then — 12 Nov 2026, asked for as FLASH PERPS has it
   * (`ENTRY_FILL_DELAY_MS`), and for its reason: the screen runs behind the relay's stream, and the relay takes a
   * press up to `LOOKBACK_MS` back, so an open filled on the press could be made at a price already seen. A second
   * on, nobody has seen the price they get. Closes fill on the press. An order whose fill would fall after the
   * bell is dropped with the round.
   */
  ENTRY_FILL_MS: 1_000,
  /** Below this a balance cannot open a position and is out at the next bell. */
  MIN_BALANCE: 1,
  /*
   * There is no activity rule — taken out 9 Nov 2026, on the owner's call, and confirmed for this format on the
   * 12th: a player may pay and not trade; the others see the balances and have to trade to pass them.
   */
  /** The plan for paid matches — not charged or paid while matches are free. */
  ENTRY_USD: 10,
  /** The three entries planned (14 Nov 2026, the owner's), and the LIQ a player takes away for each dollar of theirs — only when they are liquidated (their balance goes to nothing); a player cut on their place, with money left, gets none. */
  ENTRIES_USD: [1, 10, 100] as readonly number[],
  LIQ_PER_ENTRY_USD: 100,
  /**
   * FILL & GO — 14 Nov 2026, on the owner's call: rooms of ten by entry, FREE, $1, $10 or $100. A room starts the
   * moment its tenth seat is taken; ten rounds of the ladder, no playoff and no final, and the best balance after
   * the tenth bell takes the pool less our share. Bots sit down in the first three rooms, one at a time and after
   * gaps different every time, the way people arrive; never in the $100 room.
   */
  FILL_ENTRIES: [0, 1, 10, 100] as readonly number[],
  FILL_SIZE: 10,
  FILL_FEE: 0.1,
  FILL_BOT_ENTRIES: [0, 1, 10] as readonly number[],
  /** The typical gap before the next bot sits down, by entry; each one is dealt from 0.3x to 1.7x of it, sometimes 2.5x more. */
  FILL_BOT_GAP_MS: { 0: 3_500, 1: 6_000, 10: 9_000 } as Readonly<Record<number, number>>,
  /** A person seated whose page has stopped asking about the rooms for this long is stood up. */
  FILL_SEAT_STALE_MS: 25_000,
  PRIZE_USD: 1_000,
} as const;
