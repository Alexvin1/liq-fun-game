/**
 * The house and the LP pool, told apart — 13 Oct 2026, modelled on Papertrade.
 *
 * Until now the admin page reported one figure, stakes taken less payouts made,
 * which is the house and the LP together. The LP pool is the other side of
 * every trade; the house earns only its two fees (see `LP_LOSS_FEE` in
 * `src/engine/config.ts`). Both are derived from what every trade row already
 * records — the stake and the payout — so the split applies to every trade
 * ever closed, not only to those after today.
 *
 * `splitSql` is the same rule in SQL, for summing over the table; a test holds
 * the two to one answer.
 */
import { LP_LOSS_FEE, MONEY } from '../src/engine/config.ts';

export const WIN_FEE = MONEY.FEES?.winFee ?? 0;
export const LOSS_FEE = LP_LOSS_FEE;

/** One closed trade's money, in micro-USDC: what the house and the LP each made. */
export function houseSplit(stakeMicro: number, payoutMicro: number): { houseMicro: number; lpMicro: number } {
  if (payoutMicro > stakeMicro) {
    // A win. The player was paid the gain after the haircut, less the win
    // fee; the LP paid out the gain before the fee, and the fee is the house's.
    const net = payoutMicro - stakeMicro;
    const fee = net * WIN_FEE / (1 - WIN_FEE);
    return { houseMicro: fee, lpMicro: -(net + fee) };
  }
  // A loss or a liquidation. The LP receives the loss, less the house's cut.
  const loss = stakeMicro - payoutMicro;
  const fee = loss * LOSS_FEE;
  return { houseMicro: fee, lpMicro: loss - fee };
}

/** The house's share of one row, as a SQL expression over `stake_micro` and `payout_micro`. */
export const HOUSE_SQL = `(case when payout_micro > stake_micro
  then (payout_micro - stake_micro) * ${WIN_FEE} / (1 - ${WIN_FEE})
  else (stake_micro - payout_micro) * ${LOSS_FEE} end)`;
