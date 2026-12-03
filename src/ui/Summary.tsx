import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { CONFIG } from '../engine/config.ts';
import type { GameState } from '../engine/types.ts';
import { fmtMoney, fmtPnl } from './parts.tsx';
import { coinsShown, fmtCoins, watchCoins } from './coins.ts';
import { collect, type CollectSound } from './collect.ts';
import { session } from '../auth/supabase.ts';
import { goBuyAnother, goHome } from './useGame.ts';

/**
 * What is still to be collected, as its own subscriber.
 *
 * The corner's figure moves every frame for a couple of seconds. Reading it in
 * `Summary` would re-render the whole ledger sixty times a second to animate
 * one word, so the one word subscribes on its own.
 */
function CoinsLeft({ target }: { target: number }) {
  const shown = useSyncExternalStore(watchCoins, coinsShown) ?? 0;
  return <>{fmtCoins(Math.max(0, target - shown))}</>;
}

export function Summary({ st, coinSound }: {
  st: GameState;
  coinSound: CollectSound;
}) {

  const pnl = st.balance - CONFIG.BANK_START;

  /*
   * One coin per dollar of profit, and a losing run earns none.
   *
   * `Math.max(0, …)` was already right and now says the same thing the server
   * does: a run that ends down is worth nothing rather than costing what an
   * earlier one earned. It used to subtract, and the note here said the coins
   * had already been taken off — that is no longer true, and the reason the
   * screen looks the same is that there was never anything to collect either
   * way. They get the way out instead.
   */
  const coins = Math.max(0, Math.round(pnl));
  const [collected, setCollected] = useState(false);
  const [running, setRunning] = useState(false);
  const stopRef = useRef<(() => void) | null>(null);
  /*
   * Where the count is going, fixed when the run starts.
   *
   * It cannot be worked out during render: this panel re-renders on the
   * publish loop, and `whatever the corner shows now + the amount` moves away
   * from the count as fast as the count moves toward it. `null` until the
   * press, when the button simply shows the whole amount.
   */
  const [target, setTarget] = useState<number | null>(null);

  // Leaving mid-run lands the total rather than freezing it halfway.
  useEffect(() => () => stopRef.current?.(), []);

  const startCollect = () => {
    if (running || collected) return;
    setRunning(true);
    const run = collect(coins, coinSound, session()?.userId ?? null, () => {
      stopRef.current = null;
      setRunning(false);
      setCollected(true);
    });
    stopRef.current = run.stop;
    setTarget(run.target);
  };

  return (
    <div className="overlay">
      <div className="panel wide summary">
        <h2>{st.eliminated ? 'Out of money' : 'Session over'}</h2>
        {st.eliminated && (
          <p className="cf-void">
            The balance fell below one stake of {fmtMoney(CONFIG.STAKE)}, so the session
            ended after round {st.rounds.length} of {CONFIG.ROUNDS}.
          </p>
        )}
        <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              {/*
                Four columns, and the ones that went are the ones that were
                derived from these.

                `staked` is entries times a constant and `returned` is P&L plus
                it. `best trade` and `took` answered a question the recap
                between rounds has already answered, round by round, while it
                still mattered — by here the run is over and there is nothing
                to do with them. And `round` is the row's own position in the
                table, which is the same fact written twice.

                `entries` went too, on 5 Sep 2026, for `liq` — how many of the
                round's positions were liquidated. A count of presses said how
                busy the round was; a count of liquidations says how it went,
                which is the thing this game is named after. The P&L already
                says whether the round paid; this says how many times the
                barrier was touched to get there.
              */}
              <th>leverage</th><th>P&amp;L</th><th>liq</th><th>balance</th>
            </tr>
          </thead>
          <tbody>
            {/* No marker for a liquidated round: its P&L says what happened,
                and a wash across the row only competed with the two columns
                that carry colour on purpose. */}
            {st.rounds.map((r) => (
              <tr key={r.index} className={r.voided ? 'void' : ''}>
                <td className="mono">{r.leverage}x</td>
                {/*
                  P&L sits beside the leverage rather than after the entry
                  count: the two columns anybody reads down are what the round
                  cost and what it left, and a count of presses between them
                  was a hurdle. Two coloured columns, and they say different
                  things — P&L is the step this round took, the balance is
                  where the session stands against the bank it started with.
                  Everything else is white.
                */}
                <td className={'mono ' + (r.pnl >= 0 ? 'up' : 'down')}>
                  {r.voided ? 'void' : r.entries ? fmtPnl(r.pnl) : '—'}
                </td>
                {/* `—` for a round nobody traded, so an untouched round and a
                    round of survivals do not both read as zero. */}
                <td className="mono">
                  {r.entries ? r.positions.filter((p) => p.liquidated).length : '—'}
                </td>
                <td className={'mono ' + (r.balanceAfter >= CONFIG.BANK_START ? 'up' : 'down')}>
                  {fmtMoney(r.balanceAfter)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>

        <div className="totals">
          {/*
            `result` is gone, and it was the balance under another name.

            Everybody starts on the same bank, so the balance is the P&L plus a
            constant — one fact printed twice, and the last row of the table
            already ends on it. What it carried that the P&L does not was the
            word `Eliminated`, and the heading says `Out of money` above a line
            explaining which round it ended on, so nothing is lost.
          */}
          <div>
            <span className="k">session P&amp;L</span>
            <span className={'v big mono ' + (pnl >= 0 ? 'up' : 'down')}>{fmtPnl(pnl)}</span>
          </div>
        </div>

        {/*
          * The collection is the last thing on the screen and takes the whole
          * width, because it is the one thing to do here. Once it has run —
          * or if there was nothing to collect — it is replaced by the two ways
          * out rather than sitting there greyed, which would leave a dead
          * control as the most prominent thing on the page.
          */}
        {coins > 0 && !collected ? (
          <button
            className="btn collect"
            onClick={startCollect}
            disabled={running}
            aria-label={`Collect ${fmtCoins(coins)} coins`}
          >
            Collect{' '}
            {target === null ? fmtCoins(coins) : <CoinsLeft target={target} />}
            {' '}coins
          </button>
        ) : (
          <div className="sum-actions">
            {/*
              Out to the menu and back in through COIN RUN, not a local
              restart. A tournament costs an entry, and restarting the engine
              in place does not buy one — see `goBuyAnother`.
            */}
            <button className="btn again" onClick={goBuyAnother}>Run again</button>
            <button className="ghost" onClick={goHome}>Back to menu</button>
          </div>
        )}
      </div>
    </div>
  );
}
