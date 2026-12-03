import { film, seedFilm } from './film.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ensureIdentity, session, signOut, watchSession } from '../auth/supabase.ts';
import { shortAddress } from '../auth/address.ts';
import { type MenuPage } from './pages.tsx';

const PAGE_LABEL: Record<MenuPage, string> = { leaderboard: 'Leaderboard', stats: 'Stats', blog: 'Blog', team: 'Team', about: 'About', terms: 'Terms', privacy: 'Privacy' };
/*
 * The rows, in order — 31 Oct 2026, on the owner's call: the Leaderboard came
 * off the title screen to lead them, and Terms and Privacy are tabs inside
 * About rather than rows of their own (their paths still open those tabs).
 */
// Stats hidden from the menu for now — 19 Nov 2026, on the owner's call; `/stats` itself still answers.
const PAGE_ROWS: MenuPage[] = ['blog', 'team', 'about'];
import { clearPurse, liqLabel, purse, refreshPurse, usdLabel, watchPurse } from './purse.ts';
import { useCountUp } from './countup.ts';
import { Deposit, openDeposit, useDepositOpen } from './Deposit.tsx';
import { Withdraw, openWithdraw, useWithdrawOpen } from './Withdraw.tsx';
import { useWalletBadge } from './walletBadge.ts';
import { refreshMusic } from '../audio/music.ts';

/**
 * The top-right corner: who you are, and everything that is not the game.
 *
 * It replaced a bare mute button. One corner control rather than several is
 * the point — the screen has two buttons that matter, LONG and SHORT, and
 * anything else competing for the corners takes attention from a position that
 * is dying.
 *
 * **It is there whether or not you are signed in.** Free play never signs in
 * and still needs the sound switch, and terms and privacy have to be reachable
 * without an account at all. Signed in, the button carries the name so the
 * player can see whose score is about to be recorded.
 */
export function AccountMenu({
  soundOn, onToggleSound, onSignOut, onPage, connected, onDisconnect, onOpenChange, onConnect }: {
  soundOn: boolean;
  onToggleSound: () => void;
  /** Overrides the plain sign-out where leaving costs something. */
  onSignOut?: () => void;
  /**
   * A wallet that has connected but not yet signed anything.
   *
   * Since the signature moved into the payment there is a real halfway state:
   * the player has picked a wallet, approved the pairing, and has no account
   * yet — so `session()` is null and this menu had nothing to show but a `0`
   * and a sound switch. Reported as exactly that: connected through Robinhood,
   * opened the corner, and the wallet was not there.
   *
   * It is the address they just approved, so it is the one thing the corner
   * can honestly say about them, and it answers the question they opened the
   * menu with — *did it take the right wallet*.
   */
  connected?: string | null;
  /** Forget that pairing. Only offered while there is no session to sign out
   *  of, since then this is the only way to change wallet. */
  onDisconnect?: () => void;
  /**
   * Told when this menu opens and closes, because the screens underneath close
   * on a press outside themselves and dismissing this menu is such a press.
   * Without it, opening the corner over a payment and then clicking away took
   * the payment with the menu.
   */
  onOpenChange?: (open: boolean) => void;
  /**
   * Where About, Terms and Privacy go now that they are destinations with
   * paths rather than panels over whatever is behind them.
   *
   * Handed up rather than done here, because the answer depends on where this
   * menu is drawn: on the title screen it is a screen change, and inside a
   * game it is *leaving the game*, which a tournament has to ask about first.
   * That is the shape `onSignOut` already has, for the same reason.
   */
  onPage?: (id: MenuPage) => void;
  /** Opens the wallet list in place; without it, the title screen opens it. */
  onConnect?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const who = useSyncExternalStore(watchSession, session);
  const badge = useWalletBadge();
  /*
   * The figure is read from the shared store rather than held here.
   *
   * The corner used to own it, which was fine while a request finishing was
   * the only thing that could change it. Collecting at the end of a session
   * drives the same number from the other side of the screen, and two copies
   * of a number being animated is a number that disagrees with itself.
   */
  /*
   * The corner is the player's USDC balance from 12 Oct 2026 — what the
   * relay holds for them to trade in COIN RUN — where it used to count coins.
   * Asked of the relay when the account changes or the menu opens; moved live
   * by the game's ledger while a COIN RUN is on.
   */
  const filming = !!film();
  const wallet = useSyncExternalStore(watchPurse, purse);
  const credit = useCountUp(wallet.creditMicro, 1400, 'usd');
  const depositOpen = useDepositOpen();
  const withdrawOpen = useWithdrawOpen();
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!who) { if (filming) seedFilm(); else clearPurse(); return; }
    void ensureIdentity().then(() => refreshPurse());
  }, [who, open]);

  useEffect(() => { onOpenChange?.(open); }, [open, onOpenChange]);

  /*
   * Close on a click elsewhere or on Escape.
   *
   * Both, because they are different gestures: a pointer user dismisses by
   * looking away and clicking, a keyboard user has nowhere to click. Bound
   * only while open, so nothing is listening during a round that is not
   * needed.
   */
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  /*
   * The corner shows the part before the @, not the whole address.
   *
   * It is enough for the player to recognise their own account, and this
   * screen is the one most likely to be streamed or screenshotted — a full
   * address sitting in the corner of every frame is a needless thing to hand
   * out. The same reasoning shortens the handle on the leaderboard, though
   * there it is other people's screens rather than the player's own. The full
   * address stays in the tooltip and the accessible name, where it is asked
   * for rather than broadcast.
   */
  /*
   * The wallet, shortened. There is no email any more — a web3 account has
   * none — and an address is the honest name for an account that *is* a
   * wallet. Shortened for the reason the local part was: this screen is the
   * one most likely to be streamed, and a full address in the corner of every
   * frame is a needless thing to hand out, even though it is public.
   */
  /*
   * The session's address, or the connected one when there is no session yet.
   * In that order because a session is proven and a pairing is only claimed —
   * but a claim the player made thirty seconds ago is still what they are
   * asking about.
   */
  const address = who?.address ?? connected ?? null;
  const name = address ? shortAddress(address) : (who ? 'signed in' : null);
  /** Connected, not signed in: no account exists, so nothing has been earned
   *  *that we can read*. */
  const halfway = !who && !!connected;
  /*
   * The corner is the figure alone, set at the size of the mark in the other
   * corner — no unit beside it. Two numbers on the screen are already money
   * and neither is labelled either; a word here would be the only one, and it
   * is the menu that says what the figure is.
   */
  /*
   * Signed in, the corner is always the figure — never the name, not even for
   * the moment before the number arrives. Falling back to the name meant every
   * reload flashed an email address and then replaced it, which was reported
   * as exactly that. With nothing cached yet it holds a dash: the same width
   * of nothing, rather than a different thing that has to be read and undone.
   */
  /*
   * Signed out reads a plain 0 — nobody who has not signed in has earned
   * anything — unless something has actually put a figure in the store. That
   * only happens with sign-in unconfigured, where the tournament runs
   * anonymously and a collected total is real for the session and gone on
   * reload. In production COIN RUN is gated, so the case does not arise for a
   * player; it is here so the collection can be worked on without an account.
   */
  /*
   * `—` for a connected wallet, not `0`.
   *
   * Signed out, `0` is true: nobody who has not signed in has earned anything.
   * A *connected* wallet may well have a total from last week — we simply
   * cannot read it, because coins are fetched by account id and there is no
   * account until the signature. A figure we cannot stand behind is worse than
   * no figure, which is the rule the rest of this corner already follows.
   */
  // Development only: a screen being filmed reads as signed in (`film.ts`).
  const label = who || filming
    ? (credit !== null ? usdLabel(credit) : '—')
    : halfway ? '—' : '0.00';

  return (
    <>
      <div className="corner-account" ref={boxRef}>
        <button
          /* Sized by being signed in, not by the figure having arrived — the
             dash has to stand in the number's place, at the number's size, or
             the corner jumps when it resolves. */
          /* `landing` while a collection is running: the figure is being
             added to, and the corner says so rather than silently ticking. */
          className="account-btn ghost account-coins account-usd"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-haspopup="menu"
          aria-label={
            credit !== null
              ? `$${usdLabel(credit)}${name ? `, wallet ${name}` : ''}`
              : name ? `Wallet ${name}` : 'Menu'
          }
          title={address ?? name ?? 'Menu'}
        >
          {/*
            * Signed out reads `0`, at the same size as any other total, rather
            * than the word "menu". It is true — nobody who has not signed in
            * has earned anything — and it says what the corner is for before
            * the player has any reason to press it. The menu is still what
            * opens; the figure is the door.
            */}
          {/* The unit is the sign itself, as the mark opposite is LIQ's. */}
          <span className="coin-icon" aria-hidden="true">$</span>
          <span className="account-name mono">{label}</span>
        </button>

        {open && (
          /*
           * Restyled 13 Oct 2026: the wallet first, with its own icon, the
           * way the deposit window shows it; then the balance as a card with
           * the two money buttons side by side; then settings and pages; and
           * signing out last, in the brand red, set apart.
           */
          <div className="account-menu" role="menu">
            {name && (
              <div className="am-wallet">
                {address && <img className="am-wallet-icon" src={badge.icon} alt="" />}
                <span className="am-wallet-text">
                  <span className="am-wallet-name">{address ? badge.name : name}</span>
                  {address && (
                    <span className="am-wallet-addr mono" title={address}>
                      {shortAddress(address)}{halfway ? ' · connected' : ''}
                    </span>
                  )}
                </span>
              </div>
            )}
            <div className="am-balance">
              <span className="am-balance-k">Balance</span>
              <span className="am-balance-v mono">{who ? `$${credit !== null ? usdLabel(credit) : '—'}` : '$0.00'}</span>
              {who && wallet.liq !== null && (
                <span className="am-balance-liq mono">{liqLabel(wallet.liq)} LIQ</span>
              )}
              <div className="am-money">
                {!who ? (
                  /* Nobody to deposit for yet — signed out, or a wallet
                     connected without the signature that makes an account:
                     the first thing is to sign in. */
                  <button
                    className="am-deposit"
                    onClick={() => {
                      setOpen(false);
                      if (onConnect) onConnect(); else location.href = '/?signin=connect';
                    }}
                  >
                    Connect wallet
                  </button>
                ) : (
                  <button className="am-deposit" onClick={() => { setOpen(false); openDeposit(); }}>Deposit</button>
                )}
                {who && (
                  <button className="am-withdraw" onClick={() => { setOpen(false); openWithdraw(); }}>Withdraw</button>
                )}
              </div>
            </div>
            <button
              className="am-item"
              role="menuitemcheckbox"
              aria-checked={soundOn}
              onClick={() => { onToggleSound(); refreshMusic(); }}
            >
              {/* One switch for the game's sounds and the menus' music — 1 Nov 2026, on the owner's call. */}
              <span>Sound</span>
              <span className={'am-switch' + (soundOn ? ' on' : '')} aria-hidden="true"><i /></span>
            </button>
            {/* Stats leads the pages — 19 Oct 2026, moved here from the title
                screen on the owner's call: it is a page to look at, not a mode.
                Blog beside it, the same day; Team after them since 22 Oct, moved
                off the title screen when the fly took its place. */}
            {PAGE_ROWS.map((id) => (
              <button
                key={id}
                className="am-item"
                role="menuitem"
                onClick={() => { setOpen(false); onPage?.(id); }}
              >
                <span>{PAGE_LABEL[id]}</span>
                <span className="am-chev" aria-hidden="true">›</span>
              </button>
            ))}
            {halfway && onDisconnect && (
              /*
               * Not "sign out" — there is no session to end. It forgets the
               * pairing so the next press opens the picker. The wallet app
               * keeps its own record of the connection either way.
               */
              <button
                className="am-item am-out"
                role="menuitem"
                onClick={() => { setOpen(false); onDisconnect(); }}
              >
                <span>Disconnect</span>
              </button>
            )}
            {who && (
              /*
               * Signing out does not leave the game: it forgets the token, so
               * the next COIN RUN asks again.
               */
              <button
                className="am-item am-out"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  if (onSignOut) { onSignOut(); return; }
                  signOut();
                }}
              >
                <span>Sign out</span>
              </button>
            )}
          </div>
        )}
      </div>


      {depositOpen && <Deposit />}
      {withdrawOpen && <Withdraw />}
    </>
  );
}
