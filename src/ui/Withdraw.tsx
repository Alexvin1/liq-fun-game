import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { session, watchSession } from '../auth/supabase.ts';
import { centsAmount, cleanAmount, exactAmount, fetchEntries, fetchWithdrawals, requestWithdrawal, type PayChain } from './pay.ts';
import { CHAIN_COLOUR, ChainMark } from './ChainMark.tsx';
import { purse, refreshPurse, usdLabel, watchPurse } from './purse.ts';
import { UsdcMark } from './UsdcMark.tsx';
import { holdHistory } from './holdHistory.ts';
const SHOW_STATS_LINK = false;

/*
 * The withdrawal window — 12 Oct 2026. Credit back out, to the wallet the
 * player signed in with and nowhere else: the destination is shown, not
 * asked for. The limits come from the relay, and the relay checks them again.
 * After the request the window follows the withdrawal to the chain and says
 * how it ended.
 */

let isOpen = false;
const subs = new Set<() => void>();
const watch = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export function openWithdraw() { isOpen = true; for (const f of subs) f(); }
export function closeWithdraw() { isOpen = false; for (const f of subs) f(); }
export const useWithdrawOpen = () => useSyncExternalStore(watch, () => isOpen);

const kindOf = (address: string) => (address.startsWith('0x') ? 'evm' : 'solana');

export function Withdraw() {
  const who = useSyncExternalStore(watchSession, session);
  const wallet = useSyncExternalStore(watchPurse, purse);
  const address = who?.address ?? null;
  const [limits, setLimits] = useState<{ chains: PayChain[]; minMicro: number; maxMicro: number; leftMicro: number } | null>(null);
  const [off, setOff] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tracking, setTracking] = useState<{ id: number; status: string; ref: string | null } | null>(null);
  // A withdrawal being sent and confirmed holds the page where it is, as a deposit does (`holdHistory`).
  const moving = busy || tracking !== null;
  useEffect(() => (moving ? holdHistory() : undefined), [moving]);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  useEffect(() => {
    void fetchEntries().then((r) => {
      if (!live.current) return;
      if (r.kind !== 'ok') { setOff('Withdrawals are not available right now.'); return; }
      const w = r.entries.withdraw;
      if (!w || !address) { setOff('Withdrawals are not open yet.'); return; }
      const chains = r.entries.chains.filter((c) => w.chains.includes(c.id) && c.kind === kindOf(address));
      if (!chains.length) { setOff('Withdrawals are not open for this wallet\'s network yet.'); return; }
      setLimits({ chains, minMicro: w.minMicro, maxMicro: w.maxMicro, leftMicro: w.leftMicro });
    });
  }, [address]);

  // Follow a queued withdrawal until it ends.
  useEffect(() => {
    if (!tracking || ['confirmed', 'failed', 'unknown'].includes(tracking.status)) return undefined;
    const t = setInterval(() => {
      void fetchWithdrawals().then((items) => {
        const it = items?.find((x) => x.id === tracking.id);
        if (it && live.current) {
          setTracking({ id: it.id, status: it.status, ref: it.ref });
          if (it.status === 'failed') void refreshPurse({ force: true }); // the credit came back
        }
      });
    }, 3_000);
    return () => clearInterval(t);
  }, [tracking]);

  const selected = limits?.chains.find((c) => c.id === chosen) ?? limits?.chains[0] ?? null;
  const credit = wallet.creditMicro ?? 0;
  const micro = Math.round((Number(amount) || 0) * 1e6);
  const most = limits ? Math.min(credit, limits.maxMicro, limits.leftMicro) : 0;
  const reason = !limits ? null
    : micro === 0 ? null
      : micro < limits.minMicro ? `The minimum is ${usdLabel(limits.minMicro)} USDC.`
        : micro > credit ? 'That is more than your balance.'
          : micro > limits.maxMicro ? `The most per withdrawal is ${usdLabel(limits.maxMicro)} USDC.`
            : micro > limits.leftMicro ? `You can withdraw ${usdLabel(limits.leftMicro)} more USDC today.`
              : null;
  const can = !!selected && micro > 0 && !reason && !busy;

  const go = async () => {
    if (!selected || !can) return;
    setBusy(true);
    setError(null);
    const r = await requestWithdrawal(selected.id, micro);
    if (!live.current) return;
    setBusy(false);
    if (!r.ok) { setError(r.reason.charAt(0).toUpperCase() + r.reason.slice(1) + '.'); return; }
    void refreshPurse({ force: true });
    setTracking({ id: r.id, status: 'pending', ref: null });
  };

  const outside = (e: React.MouseEvent) => { if (e.target === e.currentTarget && !busy) closeWithdraw(); };
  const explorer = (ref: string) => (selected?.kind === 'solana'
    ? `https://solscan.io/tx/${ref}`
    : selected?.id === 'base' ? `https://basescan.org/tx/${ref}`
      : selected?.id === 'arbitrum' ? `https://arbiscan.io/tx/${ref}` : null);

  return (
    <div className="page-overlay deposit-overlay" onMouseDown={outside}>
      <div className="signin deposit">
        <button className="panel-close" onClick={closeWithdraw} aria-label="Close" title="Close">&#10005;</button>
        <h2 className="deposit-title board-title mono">withdraw</h2>
        {tracking ? (
          <div className="signin-done">
            {tracking.status === 'confirmed' || tracking.status === 'failed' ? (
              <span
                className="signin-done-mark paygate-tick"
                aria-hidden="true"
                style={tracking.status === 'failed' ? { color: 'var(--brand)', borderColor: 'var(--brand)', boxShadow: 'none' } : undefined}
              >
                {tracking.status === 'confirmed' ? '✓' : '✕'}
              </span>
            ) : (
              // On its way — the deposit window's spinner, for the same wait.
              <span className="deposit-spinner" aria-hidden="true" />
            )}
            <p className="signin-done-title" role="status" style={tracking.status === 'failed' ? { color: 'var(--brand)' } : undefined}>
              {tracking.status === 'confirmed' ? 'sent'
                : tracking.status === 'failed' ? 'not sent — the amount is back on your balance. Try again later.'
                  : tracking.status === 'unknown' ? 'sent, confirming takes longer — we are checking'
                    : tracking.status === 'sent' ? 'Confirming on the network…'
                      : 'Sending your withdrawal…'}
            </p>
            {tracking.ref && explorer(tracking.ref) && (
              <a className="signin-done-addr" href={explorer(tracking.ref)!} target="_blank" rel="noreferrer">view on the explorer</a>
            )}
          </div>
        ) : off ? (
          <p className="signin-note">{off}</p>
        ) : !limits || !address ? (
          <p className="signin-note">Checking…</p>
        ) : (
          <>
            {/* The same card as the deposit window: the wallet it goes to, the
                network only when there is a choice, the amount in its coin. */}
            <div className="deposit-card">
              {/* No wallet row since 14 Oct 2026, as in the deposit window. */}
              {limits.chains.length > 1 && (
              <div className="deposit-wallet">
                  <div className="deposit-chains">
                    {limits.chains.map((c) => (
                      <button
                        key={c.id}
                        className={'deposit-chain' + (selected?.id === c.id ? ' on' : '')}
                        style={{ '--chain': CHAIN_COLOUR[c.id] ?? 'var(--mint)' } as CSSProperties}
                        onClick={() => setChosen(c.id)}
                        disabled={busy}
                      >
                        <ChainMark id={c.id} />{c.label}
                      </button>
                    ))}
                  </div>
              </div>
              )}
              <label className="deposit-amount">
                <span className="deposit-token">
                  {(selected?.symbol ?? 'USDC') === 'USDC' && <UsdcMark />}
                  {selected?.symbol ?? 'USDC'}
                </span>
                <input
                  className="mono" inputMode="decimal" placeholder="0" value={amount} disabled={busy}
                  onChange={(e) => setAmount(cleanAmount(e.target.value))}
                  aria-label="Amount"
                />
              </label>
            </div>
            <div className="deposit-presets">
              {[10, 25, 50, 100].map((v) => (
                <button key={v} className="deposit-preset mono" disabled={busy} onClick={() => setAmount(String(v))}>{v}</button>
              ))}
              <button className="deposit-preset mono" disabled={busy || most <= 0}
                onClick={() => setAmount(centsAmount(most))}>MAX</button>
            </div>
            <p className="deposit-held">
              {reason ?? `Balance ${usdLabel(credit)} USDC · up to ${usdLabel(Math.min(limits.maxMicro, limits.leftMicro))} today`}
            </p>
            <button className="btn pay-done" onClick={() => void go()} disabled={!can}>
              {busy ? 'Asking…' : `Withdraw ${micro > 0 ? exactAmount(micro) : '0.00'} ${selected?.symbol ?? 'USDC'}`}
            </button>
          </>
        )}
        {error && <p className="signin-error">{error}</p>}
        {/*
          * Turned away because the LP pool is short — 19 Oct 2026, asked for:
          * the refusal says withdrawals resume once the pool is back in
          * profit, so it points at the one public place that shows the pool.
          * A new tab, so a game behind this window is not left by reading it.
          */}
        {/* Hidden for now with Stats' row in the menu — 19 Nov 2026, on the owner's call. */}
        {SHOW_STATS_LINK && error && /LP pool/.test(error) && (
          <a className="withdraw-stats" href="/stats" target="_blank" rel="noopener">
            See LP PnL on Stats →
          </a>
        )}
      </div>
    </div>
  );
}
