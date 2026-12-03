import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import { SOLANA_CHAIN_ID } from '../auth/siwe.ts';
import { shortAddress } from '../auth/address.ts';
import { payWithEvmWallet, payWithSolanaWallet, rememberedWallet } from '../auth/wallet.ts';
import { signedWith, useWalletBadge } from './walletBadge.ts';
import { UsdcMark } from './UsdcMark.tsx';
import { Qr } from './Qr.tsx';
import { session, watchSession } from '../auth/supabase.ts';
import { balanceLabel, centsAmount, cleanAmount, exactAmount, fetchBalance, fetchEntries, fetchSolanaTx, type PayChain } from './pay.ts';
import { CHAIN_COLOUR, ChainMark } from './ChainMark.tsx';
import { chainsForWallet } from './walletchains.ts';
import { humanWalletError } from './SignIn.tsx';
import { purse, refreshPurse, usdLabel } from './purse.ts';
import { flyCoins } from './fly.ts';
import { holdHistory } from './holdHistory.ts';

/*
 * The deposit window — 12 Oct 2026, modelled on the reference the owner sent:
 * the wallet and its network, an amount with presets and MAX, what the wallet
 * holds, and one button that names the sum. A deposit is money in and nothing
 * else: it becomes balance the relay holds, spent a stake at a time in COIN
 * RUN.
 *
 * Opened from anywhere through `openDeposit` — the corner's menu, or the
 * "deposit to trade" line between the trade buttons — and drawn by the
 * account corner, which is on every screen.
 */

let isOpen = false;
const subs = new Set<() => void>();
const watch = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const get = () => isOpen;
export function openDeposit() { isOpen = true; for (const f of subs) f(); }
export function closeDeposit() { isOpen = false; for (const f of subs) f(); }
export const useDepositOpen = () => useSyncExternalStore(watch, get);

const PRESETS = [10, 25, 50, 100];
/** EVM addresses are hex with an `0x`; anything else here is base58. */
const kindOf = (address: string) => (address.startsWith('0x') ? 'evm' : 'solana');

export function Deposit() {
  const who = useSyncExternalStore(watchSession, session);
  const address = who?.address ?? null;
  const [chains, setChains] = useState<PayChain[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [balances, setBalances] = useState<Record<string, number | null>>({});
  const [chosen, setChosen] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [paying, setPaying] = useState(false);
  /*
   * Set once the wallet has sent the transfer: from then on there is nothing
   * left to do in the wallet, only the chain and our watcher to wait for — and
   * a screen that says nothing for those seconds reads as broken. 13 Oct 2026.
   */
  const [arriving, setArriving] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  // While the money moves — the wallet's sheet, the wait for the credit, the beat that says it landed — a wallet handing
  // back with a step back in history must not take the player off the game (`holdHistory`).
  const moving = paying || arriving || done !== null;
  useEffect(() => (moving ? holdHistory() : undefined), [moving]);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  /*
   * Whether this browser holds a Solana wallet that can sign the transfer. A
   * desktop with none — Safari, or a player who signed in by QR — pays from
   * the phone instead, by a Solana Pay code (`payQr`).
   */
  /* The wallet the deposit comes from, as the account menu shows it too. */
  const badge = useWalletBadge();
  const injected: boolean | null = badge.known ? badge.injected : null;
  const walletName = badge.name;
  const walletIcon = badge.icon;
  const [payQr, setPayQr] = useState<string | null>(null);

  useEffect(() => {
    void fetchEntries().then((r) => {
      if (!live.current) return;
      if (r.kind === 'ok') setChains(r.entries.chains);
      else if (r.kind === 'off') setError('Deposits are not switched on here.');
      else setError(`Could not reach the server — ${r.reason}.`);
    });
  }, []);

  const offered = address && chains
    ? chainsForWallet(rememberedWallet(), chains.filter((c) => c.kind === kindOf(address)))
    : [];
  useEffect(() => {
    if (!address) return undefined;
    let alive = true;
    for (const c of offered) {
      void fetchBalance(c.id, address).then((v) => { if (alive) setBalances((b) => ({ ...b, [c.id]: v })); });
    }
    return () => { alive = false; };
  }, [offered.map((c) => c.id).join(), address]);

  const selected = offered.find((c) => c.id === chosen)
    ?? offered.find((c) => (balances[c.id] ?? 0) > 0)
    ?? offered[0] ?? null;
  const held = selected ? balances[selected.id] ?? null : null;
  const symbol = selected?.symbol ?? 'USDC';
  const micro = Math.round((Number(amount) || 0) * 1e6);
  const tooMuch = held !== null && micro > held;
  const canPay = !!selected && micro >= 1e6 && !tooMuch && !paying;

  /** Wait for the relay's watcher to credit it, then land the coins. */
  const awaitCredit = async (before: number) => {
    for (let i = 0; i < 100 && live.current; i++) {
      const p = await refreshPurse({ force: true });
      if (p && (p.creditMicro ?? 0) > before) {
        const got = (p.creditMicro ?? 0) - before;
        flyCoins('usd', got);
        setPayQr(null);
        setDone(got);
        setTimeout(() => { if (live.current) closeDeposit(); }, 1600);
        return;
      }
      await new Promise((r) => setTimeout(r, 3_000));
    }
    if (live.current) {
      setPaying(false);
      setArriving(false);
      setError('Not arrived yet. It will be credited once it lands — check back in a moment.');
    }
  };

  const pay = async () => {
    if (!selected || !address || !canPay) return;
    setPaying(true);
    setError(null);
    const before = purse().creditMicro ?? 0;
    /*
     * No wallet in this browser: a Solana Pay request for the phone. Paid from
     * the same Phantom the player signed in with, it is recognised by its
     * sender like any other deposit.
     */
    if (selected.kind === 'solana' && injected === false) {
      const q = new URLSearchParams({
        amount: exactAmount(micro), 'spl-token': selected.token, label: 'liq.fun', message: 'Deposit to trade',
      });
      setPayQr(`solana:${selected.address}?${q}`);
      void awaitCredit(before);
      return;
    }
    try {
      if (selected.kind === 'solana') {
        const tx = await fetchSolanaTx(address, location.search, micro);
        if (!tx) throw new Error('could not reach Solana just now — try again in a moment');
        await payWithSolanaWallet({ from: address, tx: { transaction: tx, chain: SOLANA_CHAIN_ID }, prefer: signedWith() });
        if (live.current) setArriving(true);
      } else if (selected.evmChainId) {
        await payWithEvmWallet({
          from: address, chainId: selected.evmChainId, token: selected.token, to: selected.address, amountMicro: micro,
        });
        if (live.current) setArriving(true);
      } else {
        throw new Error('that network cannot be paid from here');
      }
      // A hash is a promise, not a payment: the relay's watcher decides when
      // the money has landed, and the corner moves when it says so.
      await awaitCredit(before);
    } catch (e) {
      if (live.current) { setError(humanWalletError(e)); setPaying(false); }
    }
  };

  const outside = (e: React.MouseEvent) => { if (e.target === e.currentTarget && !paying) closeDeposit(); };

  return (
    <div className="page-overlay deposit-overlay" onMouseDown={outside}>
      <div className="signin deposit">
        <button className="panel-close" onClick={closeDeposit} aria-label="Close" title="Close">&#10005;</button>
        {done !== null ? (
          <div className="signin-done">
            <span className="signin-done-mark paygate-tick" aria-hidden="true">✓</span>
            <p className="signin-done-title" role="status">+{usdLabel(done)} USDC</p>
            <p className="signin-done-addr">on your balance</p>
          </div>
        ) : arriving ? (
          <div className="deposit-wait" role="status">
            <span className="deposit-spinner" aria-hidden="true" />
            <p className="deposit-wait-title">Checking your transaction…</p>
            <p className="deposit-held">
              {exactAmount(micro)} {symbol} sent. It lands on your balance as soon as the network confirms it —
              usually a few seconds.
            </p>
          </div>
        ) : !address ? (
          <>
            <h2 className="deposit-title board-title mono">deposit</h2>
            <p className="signin-note">Sign in with your wallet first — the deposit comes from it.</p>
            <button className="btn pay-done" onClick={() => { closeDeposit(); location.href = '/?signin=connect'; }}>
              Connect a wallet
            </button>
          </>
        ) : payQr ? (
          <>
            <h2 className="deposit-title board-title mono">pay by phone</h2>
            <p className="signin-note">
              Scan with {walletName} — the wallet you signed in with — and approve {exactAmount(micro)} {symbol}.
            </p>
            <div style={{ display: 'grid', placeItems: 'center', margin: '8px 0 12px' }}>
              <Qr text={payQr} mark={walletIcon} />
            </div>
            <p className="deposit-held deposit-held-wait">
              <span className="deposit-spinner small" aria-hidden="true" />Waiting for it to arrive…
            </p>
            <button className="ghost" onClick={() => { setPayQr(null); setPaying(false); }}>Back</button>
          </>
        ) : chains && offered.length === 0 ? (
          /*
           * Deposits are Solana only since 12 Oct 2026, and a deposit is
           * recognised by the wallet the player signed in with — so an EVM
           * sign-in has nowhere to deposit from. Said rather than left blank.
           */
          <>
            <h2 className="deposit-title board-title mono">deposit</h2>
            <p className="signin-note">
              Deposits are in USDC on Solana. Sign out and sign in with a Solana
              wallet such as Phantom to add funds.
            </p>
          </>
        ) : (
          <>
            <h2 className="deposit-title board-title mono">deposit</h2>
            <div className="deposit-card">
              {/* The wallet row came off on 14 Oct 2026, asked for to see how it
                  looks; the balance line under the presets names the wallet.
                  The network is shown only when there is a choice of one. */}
              {offered.length > 1 && (
              <div className="deposit-wallet">
                  <div className="deposit-chains">
                    {offered.map((c) => (
                      <button
                        key={c.id}
                        className={'deposit-chain' + (selected?.id === c.id ? ' on' : '')}
                        style={{ '--chain': CHAIN_COLOUR[c.id] ?? 'var(--mint)' } as CSSProperties}
                        onClick={() => setChosen(c.id)}
                        disabled={paying}
                      >
                        <ChainMark id={c.id} />{c.label}
                      </button>
                    ))}
                  </div>
              </div>
              )}
              <label className="deposit-amount">
                <span className="deposit-token">
                  {symbol === 'USDC' && <UsdcMark />}
                  {symbol}
                </span>
                <input
                  className="mono"
                  inputMode="decimal"
                  placeholder="0"
                  value={amount}
                  disabled={paying}
                  onChange={(e) => setAmount(cleanAmount(e.target.value))}
                  aria-label={`Amount in ${symbol}`}
                />
              </label>
            </div>
            <div className="deposit-presets">
              {PRESETS.map((v) => (
                <button key={v} className="deposit-preset mono" disabled={paying} onClick={() => setAmount(String(v))}>{v}</button>
              ))}
              <button
                className="deposit-preset mono"
                disabled={paying || !held}
                onClick={() => held && setAmount(centsAmount(held))}
              >MAX</button>
            </div>
            <p className="deposit-held">
              {/*
                * Names the wallet it read — 14 Oct 2026. A QR sign-in takes
                * whichever account the phone had selected, which need not be
                * the one holding the money, and "You have 0.00" did not say
                * whose zero it was.
                */}
              {held === null
                ? 'Checking your wallet…'
                : held === 0
                  ? `${shortAddress(address ?? '')} has no ${symbol} on ${selected?.label ?? 'this network'}. Fund your wallet first.`
                  : `${shortAddress(address ?? '')} has ${balanceLabel(held)} ${symbol}${tooMuch ? ' — less than this amount' : ''}`}
            </p>
            <button className="btn pay-done" onClick={() => void pay()} disabled={!canPay}>
              {paying ? 'Check your wallet…' : `Pay ${micro >= 1e6 ? exactAmount(micro) : '0.00'} ${symbol}`}
            </button>
          </>
        )}
        {error && <p className="signin-error">{error}</p>}
      </div>
    </div>
  );
}
