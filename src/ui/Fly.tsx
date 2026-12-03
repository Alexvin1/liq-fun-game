/**
 * liq.fun/fly — a model of a fruit fly's whole brain, trading live — 22 Oct 2026.
 *
 * One screen, like FREE RUN: no scrolling. Behind everything is the fly's head
 * with its real brain inside (`FlyBrain`), lighting what fires as it trades;
 * over it, the game's own chart fed by `useFly`, the fly's numbers above, and
 * what it tasted, how hard MN9 answered and what it did below. How it works
 * opens as a sheet. Every number on the page is one the fly reported or one
 * the shipped config holds; the mapping from price to taste is ours and the
 * sheet says so.
 */
import { useEffect, useState } from 'react';
import { PRACTICE } from '../engine/config.ts';
import { leverageText, shownLeverage } from '../engine/fees.ts';
import { AccountMenu } from './AccountMenu.tsx';
import { Chart } from './Chart.tsx';
import { FlyBrain } from './FlyBrain.tsx';
import { Logo } from './Logo.tsx';
import { EventFlash } from './parts.tsx';
import { useFly, type FlyTrade } from './useFly.ts';
import { FLY } from '../fly.ts';

const LEV = leverageText(shownLeverage(PRACTICE.LEVERAGE_BY_ROUND?.[0] ?? 3000, PRACTICE.FEES));
const { longHz: LONG_HZ, shortHz: SHORT_HZ } = FLY;

const usd = (v: number) => `$${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (v: number) => `${v >= 0 ? '+' : '−'}${usd(Math.abs(v))}`;
const secs = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);

/** The brain's colours, as the sheet names them (`FlyBrain`'s OPTIC and BY_NT). */
const LEGEND: [string, string][] = [
  ['rgb(235,45,60)', 'optic lobes'],
  ['rgb(70,215,225)', 'acetylcholine'],
  ['rgb(140,230,90)', 'glutamate'],
  ['rgb(235,70,210)', 'GABA'],
  ['rgb(250,215,80)', 'dopamine'],
  ['rgb(80,130,245)', 'serotonin'],
  ['rgb(255,150,60)', 'octopamine'],
];

export function FlyPage({ relayUrl }: { relayUrl: string }) {
  const f = useFly(relayUrl);
  const s = f.state;
  const k = f.think;
  const [how, setHow] = useState(false);
  const pnl = s ? s.balance - s.bank : 0;
  const verdict = !k ? '—' : k.want === 1 ? 'wants LONG' : k.want === -1 ? 'wants SHORT' : 'waits';
  // What it holds is read off the same engine the chart draws from, so the
  // panel and the chart cannot disagree; the fly's own report, which comes
  // every few seconds, stands in only for a trade opened before the page was.
  const eng = f.getState();
  const pos = eng.position
    ? { dir: eng.position.dir, held: Math.max(0, eng.now - eng.position.tEntry) }
    : s?.position ? { dir: s.position.dir, held: Math.max(0, f.now - s.position.tEntry) } : null;
  useEffect(() => { document.title = 'The Fly — a fruit fly brain trading live'; }, []);
  useEffect(() => {
    if (!how) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setHow(false); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [how]);
  const trades = (s?.trades ?? []).slice(-4).reverse();

  return (
    <>
      <FlyBrain thinks={f.thinks} />
      <div className="fly-page">
        <header className="fly-top">
          <a href="/" className="fly-home" aria-label="liq.fun home"><Logo size={28} /></a>
          <h1 className="fly-title mono">the fly</h1>
          {/* The right corner is the site's own menu, pinned there by its own rule; this keeps the grid's third column. */}
          <span />
        </header>
        <AccountMenu soundOn={f.soundOn} onToggleSound={f.toggleSound} onPage={(id) => location.assign(`/${id}`)} />

        <div className="fly-stats mono">
          <div><span>BALANCE</span><b>{s ? usd(s.balance) : '—'}</b></div>
          <div><span>P&amp;L</span><b className={pnl >= 0 ? 'up' : 'down'}>{s ? signed(pnl) : '—'}</b></div>
          <div><span>TRADES</span><b>{s ? s.tally.opened.toLocaleString('en-US') : '—'}</b></div>
          <div><span>LIQUIDATED</span><b className="down">{s ? s.tally.liquidated.toLocaleString('en-US') : '—'}</b></div>
          {s && s.lives > 1 && <div><span>LIFE</span><b>{s.lives}</b></div>}
        </div>

        <div className="fly-stage">
          {/* The game's strips, over the chart so it does not move when one comes and goes. */}
          <div className="banners">
            {f.feedStatus === 'reconnecting' && (
              <div className="banner warnbanner">Reconnecting — the price feed dropped.</div>
            )}
            {f.feedStatus === 'live' && f.weakLink && (
              <div className="banner warnbanner">
                Weak connection — prices are arriving late, so the chart may stutter.
              </div>
            )}
          </div>
          <Chart history={f.history} clockOffset={f.clockOffset} getState={f.getState} coin="PUMP" />
        </div>

        <section className="fly-dock" aria-label="The fly's last decision">
          <div className="fly-read mono">
            <span className="up">SUGAR {k ? `${k.sweet} Hz` : '—'}</span>
            <span className="down">BITTER {k ? `${k.bitter} Hz` : '—'}</span>
            <span className={k?.want === 1 ? 'up' : k?.want === -1 ? 'down' : ''}>MN9 {k ? `${k.mn9} Hz` : '—'}</span>
          </div>
          <p className="fly-verdict mono">
            <span className={k?.want === 1 ? 'up' : k?.want === -1 ? 'down' : ''}>{verdict}</span>
            {' · '}
            {pos
              ? <>holding <b className={pos.dir === 1 ? 'up' : 'down'}>{pos.dir === 1 ? 'LONG' : 'SHORT'}</b> {secs(pos.held)}</>
              : 'no position'}
          </p>
          <ol className="fly-trades mono" aria-label="Last trades">
            {trades.length === 0 && <li className="muted">no trades yet</li>}
            {trades.map((t: FlyTrade) => (
              <li key={t.at}>
                <b className={t.dir === 1 ? 'up' : 'down'}>{t.dir === 1 ? 'L' : 'S'}</b>{' '}
                <span className={t.result === 'won' ? 'up' : 'down'}>{t.result === 'liquidated' ? 'liq' : signed(t.pnl)}</span>
              </li>
            ))}
          </ol>
          <button type="button" className="fly-howbtn mono" onClick={() => setHow(true)}>how it works</button>
          <span className={`fly-live mono${f.awake ? ' on' : ''}`}>
            <i />{f.awake ? 'LIVE' : s ? 'ASLEEP' : 'WAKING UP'}
          </span>
        </section>
      </div>

      {/* A close announced the way a player's is: the same wash, figure and colours. */}
      {f.flash && <EventFlash key={f.flash.seq} event={f.flash} />}

      {how && (
        <div className="fly-sheet-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setHow(false); }}>
          <section className="fly-sheet" role="dialog" aria-modal="true" aria-label="How it works">
            <button type="button" className="panel-close" aria-label="Close" onClick={() => setHow(false)}>×</button>
            <h2 className="mono">how it works</h2>
            <p>
              <b>The brain</b> is the FlyWire connectome of an adult fruit fly, run in the leaky integrate-and-fire
              model of Shiu et al. (Nature, 2024): 138,639 neurons and 15.1 million connections, wired as in the real
              fly. Nothing is added to it and nothing is trained.
            </p>
            <p>
              <b>The picture behind the chart</b> is a fly's head drawn in points, like the brain inside it, seen from the front,
              one point a neuron where FlyWire places it. What fires in each decision lights up, with the strongest
              connections between them: warm excite, red inhibit. The taste neurons are ringed, and so is MN9.
            </p>
            <ul className="fly-legend mono">
              {LEGEND.map(([c, name]) => <li key={name}><i style={{ background: c }} />{name}</li>)}
            </ul>
            <p>
              <b>What it tastes is our choice.</b> Every fraction of a second, a price that rose over the last second
              is sugar on its taste neurons, and a price that fell is bitter. It answers with MN9, the motor neuron
              that reaches out to feed: above {LONG_HZ} Hz it buys, under {SHORT_HZ} Hz it sells, and a contrary
              signal closes the trade.
            </p>
            <p>
              <b>The rules are FREE RUN's:</b> ${FLY.stake} a trade from a ${FLY.bank.toLocaleString('en-US')} bank, {LEV}, liquidated by a 0.01% move. The fly does
              not know it is trading, and nothing here is advice.
            </p>
          </section>
        </div>
      )}
    </>
  );
}
