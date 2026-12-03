import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { SOLANA_CHAIN_ID } from '../auth/siwe.ts';
import { shortAddress } from '../auth/address.ts';
import {
  alignEvmChain, isPaired, payWithEvmWallet, payWithSolanaWallet, rememberedWallet,
  walletDeepLink, type Wallet,
} from '../auth/wallet.ts';
import { signInWithWallet } from '../auth/supabase.ts';
import {
  balanceLabel, fetchBalance, fetchEntries, fetchSolanaTx, priceLabel,
  type Entries, type PayChain,
} from './pay.ts';
import { CHAIN_COLOUR, ChainMark } from './ChainMark.tsx';
import { chainsForWallet } from './walletchains.ts';
import { signedWith } from './walletBadge.ts';
import { humanWalletError } from './SignIn.tsx';

/** How long the panel says yes before the round takes over. */
const HOLD_MS = 1600;

/** EVM addresses are hex with an `0x`; anything else here is base58. */
const kindOf = (address: string) => (address.startsWith('0x') ? 'evm' : 'solana');

/**
 * Paying to start a run, in the doorway rather than on a page of its own.
 *
 * This was a destination once — press COIN RUN, be told you have no runs, be
 * sent to a page, walk three steps, come back and press COIN RUN again. Five
 * screens to spend a dollar on a thing already asked for. It is now one panel
 * in the same family as signing in, because it is the same kind of
 * interruption: something is missing before you can play, and here is the one
 * control that fixes it.
 *
 * The wallet's balance is on it, as every dapp shows it, and below the price
 * the button goes away rather than sending somebody into a failing
 * transaction.
 *
 * Nothing here is typed. On EVM the transaction is composed from the linked
 * address and the wallet signs it; on Solana the relay composes it and the
 * wallet signs and sends. There is no address to copy and no amount to get
 * wrong, which is the one mistake on this screen that costs real money.
 */
export function PayGate({
  entries, wallet, signWith, walletId, onPaid, onCancel,
}: {
  entries: Entries;
  /** The address that connected. Only that wallet can pay. */
  wallet: string;
  /**
   * The wallet still owing a signature, or `null` for somebody already signed
   * in.
   *
   * Connecting and signing in were one press until 3 Sep 2026, and the second
   * screen — a wallet asking to sign a message the player had not asked for —
   * was reported as exactly that. It cannot be removed: coins belong to a
   * server-side account and Supabase opens one from a signed message and
   * nothing else. So it moved here, where a wallet prompt is expected anyway,
   * and arrives back to back with the transaction rather than out of nowhere.
   * Lighter does the same thing — their docs say an account is registered by
   * signing a message, which is why their connect looks free.
   */
  signWith: Wallet | null;
  /**
   * Which wallet paired, by its WalletConnect registry id, when this page
   * still holds it. `null` falls back to what the browser remembers, and then
   * to showing every network — see `chainsForWallet`.
   */
  walletId?: string | null;
  onPaid: () => void;
  onCancel: () => void;
}) {
  /** The stablecoin held on each offered chain, by chain id. `null` means not
   *  asked yet — never `0`, which would be a claim we did not verify. */
  const [balances, setBalances] = useState<Record<string, number | null>>({});
  /** The network the button will spend from, once the player has said. */
  const [chosen, setChosen] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  /*
   * Only the networks that wallet can pay from. A linked EVM address is the
   * same on Base and Arbitrum so both stay on offer; a Solana one leaves only
   * Solana, and a single choice is not a choice — the chips do not appear.
   */
  /*
   * Two filters, and they answer different questions.
   *
   * The first is what the *address* can pay on at all: an EVM address is the
   * same string on every EVM chain, so those stay together, and a Solana one
   * leaves only Solana. The second is what this *wallet* should be shown —
   * Robinhood Wallet is offered Robinhood Chain alone, every other wallet
   * loses it. See `chainsForWallet` for why an unknown wallet keeps the lot.
   */
  const offered: PayChain[] = chainsForWallet(
    walletId ?? rememberedWallet(),
    entries.chains.filter((c) => c.kind === kindOf(wallet)),
  );
  const price = entries.priceMicro;

  /*
   * Every offered chain is asked at once, not just the selected one.
   *
   * An EVM address is the same on Base and Arbitrum, so the network is not a
   * choice about *who* is paying — it is a question of where the dollar
   * actually sits, which the player should not have to answer from memory.
   * Asked, one of two things is true: the money is on one chain, and then
   * there is nothing to choose; or it is on both, and then the choice is real.
   * Reported from Robinhood, which shows one address and made the tabs look
   * like a question about it.
   */
  useEffect(() => {
    let alive = true;
    for (const c of offered) {
      void fetchBalance(c.id, wallet).then((v) => {
        if (alive) setBalances((b) => ({ ...b, [c.id]: v }));
      });
    }
    return () => { alive = false; };
  }, [offered.map((c) => c.id).join(), wallet]);

  /**
   * The network the button spends from: what was pressed, or the first that
   * can actually pay, or simply the first.
   *
   * Choosing it for them matters more than it looks. The button names a token
   * and a sum — `Pay 1 USDC`, or `1 USDG` on Robinhood Chain — and the line
   * under it names where to top up, so with nothing selected both would have
   * to speak in generalities on the one screen where being vague costs money.
   */
  const selected = offered.find((c) => c.id === chosen)
    ?? offered.find((c) => (balances[c.id] ?? 0) >= price)
    ?? offered[0]
    ?? null;
  const heldHere = selected ? balances[selected.id] : undefined;
  /**
   * Unknown is never "too little": a balance we failed to read is `null`, and
   * reading that as empty tells somebody they are broke because a request
   * failed. It leaves the button disabled all the same — spending money on a
   * balance nobody could read is the worse half of that trade — and the line
   * under it says what to do either way.
   */
  const enough = (heldHere ?? 0) >= price;
  const symbol = selected?.symbol ?? 'USDC';

  const pay = async (from: PayChain) => {
    if (paying || done) return;
    setPaying(true);
    setError(null);
    try {
      /*
       * Both prompts from one tap, for a wallet that is another app.
       *
       * iOS freezes this page the moment the wallet comes to the front, so
       * nothing we run *between* the signature and the transfer runs until the
       * player is back here — which made "sign, then pay" two visits however
       * the waiting was arranged. The only way both prompts appear in one visit
       * is for both requests to be on the relay before the page is put to
       * sleep, so they are sent together and the wallet shows them in turn.
       *
       * That reverses the order this screen has insisted on — session first,
       * then money — and it is allowed only because the relay now says it will
       * credit a dollar that landed before its sender signed in, once they do
       * (`claimsOnBind`). Against a relay that does not, the sequential path
       * below still holds. The residue: somebody who approves the transfer and
       * refuses the signature has sent a dollar nobody can yet claim, and it
       * waits for the sign-in that would claim it.
       */
      const evmChain = from.kind !== 'solana' ? from.evmChainId : undefined;
      if (signWith && evmChain && entries.claimsOnBind && isPaired(signWith)) {
        alignEvmChain(signWith, evmChain);
        const [signed, sent] = await Promise.allSettled([
          signInWithWallet(signWith),
          payWithEvmWallet({
            from: wallet, chainId: evmChain, token: from.token, to: from.address, amountMicro: price,
          }),
        ]);
        if (signed.status === 'rejected') throw signed.reason;
        if (sent.status === 'rejected') throw sent.reason;
        await waitForRun();
        return;
      }

      /*
       * The signature, at the last moment it can be left. It has to precede
       * the transfer: the relay matches a payment to a player by the wallet
       * the *session* is bound to, so money arriving before there is a session
       * is money from a wallet nobody has claimed.
       *
       * And once there is one, ask the till again — a player who already had a
       * run in hand should walk in rather than buy a second.
       */
      if (signWith) {
        /*
         * On the chain they picked, not on whichever one the session came up
         * on. The message's `Chain ID` is read off the provider, so without
         * this the wallet shows a sign-in request for Base while the row says
         * Arbitrum — reported exactly that way, and the wallet was right.
         */
        if (from.kind !== 'solana' && from.evmChainId) alignEvmChain(signWith, from.evmChainId);
        await signInWithWallet(signWith);
        const again = await fetchEntries();
        if (again.kind === 'off' || (again.kind === 'ok' && again.entries.runs > 0)) {
          onPaid();
          return;
        }
      }
      /*
       * Two shapes of chain, two mechanisms — restored 4 Sep 2026 with the
       * Solana half of `wallet.ts`, for Phantom, which cannot be reached any
       * other way.
       *
       * The relay composes the Solana transfer because deriving a token
       * account and laying out a transaction needs a library, and a library in
       * the bundle is hundreds of kilobytes every player pays for. What comes
       * back has no signatures on it and the fee payer is the player: we hand
       * over a proposal and the wallet decides.
       */
      if (from.kind === 'solana') {
        const tx = await fetchSolanaTx(wallet);
        if (!tx) throw new Error('could not reach Solana just now — try again in a moment');
        await payWithSolanaWallet({ from: wallet, tx: { transaction: tx, chain: SOLANA_CHAIN_ID }, prefer: signedWith() });
      } else if (from.evmChainId) {
        await payWithEvmWallet({
          from: wallet,
          chainId: from.evmChainId,
          token: from.token,
          to: from.address,
          amountMicro: price,
        });
      } else {
        throw new Error('that network cannot be paid from here');
      }
      await waitForRun();
    } catch (e) {
      if (live.current) { setError(humanWalletError(e)); setPaying(false); }
    }
  };

  /**
   * The wallet, offered as a link when it has not come forward by itself.
   *
   * Both prompts are sent back to back now, so the ordinary case is that the
   * player never leaves the wallet: the transfer request lands over the relay
   * while they are still standing in it, right behind the signature they just
   * approved. When the wallet has already handed them back instead, the SDK's
   * own redirect covers it — unless the page had no focus at the moment the
   * request went out, which is the one gap, and this is a tap that closes it.
   */
  const [nudge, setNudge] = useState<{ href: string; name: string } | null>(null);
  useEffect(() => {
    if (!paying) { setNudge(null); return undefined; }
    const t = setTimeout(() => { if (live.current) setNudge(walletDeepLink()); }, 2_500);
    return () => clearTimeout(t);
  }, [paying]);

  /*
   * A signature is a promise; the watcher decides when the money has landed.
   *
   * So the panel keeps asking until the run appears rather than taking the
   * wallet's word for it — the same rule a transfer made by hand followed, and
   * the reason the button cannot simply hand over to the game.
   */
  const waitForRun = async () => {
    for (let i = 0; i < 40 && live.current; i++) {
      const e = await fetchEntries();
      if (e.kind === 'ok' && e.entries.runs > 0) {
        if (!live.current) return;
        setDone(true);
        setTimeout(onPaid, HOLD_MS);
        return;
      }
      await new Promise((r) => setTimeout(r, 3_000));
    }
    if (live.current) {
      setPaying(false);
      setError('Sent, but it has not arrived yet. It will be credited — try again in a moment.');
    }
  };

  if (done) {
    return (
      <div className="signin paygate">
        <div className="signin-done">
          <span className="signin-done-mark paygate-tick" aria-hidden="true">✓</span>
          <p className="signin-done-title" role="status">paid</p>
          <p className="signin-done-addr">round 1 starts now</p>
        </div>
      </div>
    );
  }

  return (
    <div className="signin paygate">
      {/* `.panel-close`, the shared cross. It said `signin-close` here long
          after that class was renamed, so the control rendered as a full-width
          grey bar across the top of the panel — invisible to us because this
          screen cannot be reached without a wallet. Found the day a stub made
          it reachable. */}
      <button className="panel-close" onClick={onCancel} aria-label="Close" title="Close">
        &#10005;
      </button>

      <h2 className="signin-title mono">buy a run</h2>
      {/*
        * The price names its token, and the token comes from the selected row.
        *
        * It used to read "$1 in stablecoin", which was written when the rows
        * were the button: the headline stayed vague because naming USDC would
        * have been wrong on Robinhood Chain, where there is no USDC at all and
        * the stablecoin is USDG. With a selection there is always exactly one
        * right answer, so it is said outright — this is the screen where a
        * player is matching what we ask for against what their wallet holds,
        * and "in stablecoin" is not something a wallet ever shows them.
        */}
      {/*
        * What the title screen did not say, and nothing it did: the price and
        * the token, which is the one thing the player checks against their
        * wallet. Rounds and the ladder are on the menu they came from.
        */}
      <p className="signin-note">
        {priceLabel(price)} {symbol} for one COIN RUN
      </p>

      {/*
        * One row per network, each showing what is *yours* on it.
        *
        * The rows used to pay: press one and it spent. That reads well until
        * the press behind it is a wallet asking to sign a message and then to
        * send money — a chain of consequences behind a row that looks like a
        * list item. So the row picks and the button spends, which also gives
        * the signature somewhere expected to arrive from.
        *
        * A row that cannot pay is still selectable, and that is deliberate:
        * selecting it is how the line underneath comes to name the chain to
        * top up. What it is not is hidden — "you have $0.40 on Arbitrum" is
        * the reason nothing is happening.
        */}
      <div className="pay-purse">
        {offered.map((c) => {
          const held = balances[c.id];
          const low = held !== undefined && held !== null && held < price;
          return (
            <button
              key={c.id}
              className={'pay-chain' + (selected?.id === c.id ? ' on' : '')}
              style={{ '--chain': CHAIN_COLOUR[c.id] ?? 'var(--mint)' } as CSSProperties}
              onClick={() => setChosen(c.id)}
              disabled={paying}
              aria-pressed={selected?.id === c.id}
            >
              <ChainMark id={c.id} />
              <span className="pay-chain-name">{c.label}</span>
              {/* Named, because a figure on its own is a figure: this is what
                  the player holds in the wallet they connected, and that is
                  the whole question the row answers. `—` while unknown, never
                  `0` — the endpoint answers null when it could not look, and
                  "you hold nothing" is the one answer worse than none. */}
              <span className="pay-chain-bal">
                <small>Your balance</small>
                <b className={'mono' + (low ? ' pay-low' : '')}>
                  {held === undefined || held === null
                    ? '—'
                    : `${balanceLabel(held)} ${c.symbol}`}
                </b>
              </span>
            </button>
          );
        })}
      </div>

      {/*
        * The one thing to press, and it says what it will do rather than what
        * it is: the sum and the token, both of which the wallet is about to
        * repeat back. Below the price it is dead rather than absent — a button
        * that vanishes takes the explanation with it.
        */}
      <button
        className="btn pay-done"
        onClick={() => { if (selected) void pay(selected); }}
        disabled={paying || !selected || !enough}
      >
        {paying ? 'Check your wallet…' : `Pay ${priceLabel(price)} ${symbol}`}
      </button>

      <p className="pay-purse-foot">
        {paying
          ? 'Waiting for it to land…'
          : enough
            ? (offered.length > 1 ? 'Paying from the network you picked above.' : '\u00a0')
            : `Top up ${shortAddress(wallet)} with at least ${priceLabel(price)} `
              + `${symbol} on ${selected?.label ?? 'a network we watch'}`}
      </p>

      {nudge && paying && (
        <a className="signin-retry" href={nudge.href}>{`Open ${nudge.name}`}</a>
      )}

      {error && <p className="signin-error">{error}</p>}
    </div>
  );
}
