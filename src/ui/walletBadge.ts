import { useEffect, useState } from 'react';
import { discoverSolana } from '../auth/wallet.ts';
import { session } from '../auth/supabase.ts';

/**
 * The wallet a player signed in with, named and drawn the way the wallet draws
 * itself — shared by the deposit window and the account menu so the two cannot
 * show different wallets. 13 Oct 2026.
 *
 * Asked of the Wallet Standard once per page. With no wallet in this browser
 * the player signed in by Phantom's QR, which is the only way to do that, so it
 * is Phantom.
 */
export type WalletBadge = { name: string; icon: string; injected: boolean };
const FALLBACK: WalletBadge = { name: 'Phantom', icon: '/media/wallets/phantom.png', injected: false };

/*
 * Which wallet the player signed in with — 14 Oct 2026, reported as a
 * Solflare sign-in drawn with Phantom's icon. The badge took the first wallet
 * the browser announced, and with both installed that was Phantom. The name
 * is remembered at sign-in and matched against what the browser announces.
 */
const SIGNED_KEY = 'liq.signedWith';
export function rememberSignedWallet(name: string): void {
  try { localStorage.setItem(SIGNED_KEY, name); } catch { /* private mode */ }
  found = null;
}
/** The wallet's name as remembered at sign-in, if any. */
export const signedWith = (): string | null => {
  try { return localStorage.getItem(SIGNED_KEY); } catch { return null; }
};

let found: Promise<WalletBadge> | null = null;
function lookup(): Promise<WalletBadge> {
  found ??= discoverSolana().then(async (ws) => {
    /*
     * The account first, the remembered name second — 14 Oct 2026. The name
     * is only stored by sign-ins made after it existed, so a session from
     * before still drew Phantom over a Solflare sign-in. Each installed
     * wallet is asked, without a prompt, which account it trusts this site
     * with, and the one holding the signed-in address is the one drawn.
     */
    const address = session()?.address ?? null;
    let byAccount: (typeof ws)[number] | undefined;
    if (address && ws.length > 1) {
      const held = await Promise.all(ws.map((w) => w.silentAddress?.().catch(() => null) ?? null));
      byAccount = ws.find((_, i) => held[i] === address);
    }
    const want = signedWith();
    const w = byAccount || (want && ws.find((x) => x.name === want)) || ws[0];
    if (w) return { name: w.name, icon: w.icon ?? FALLBACK.icon, injected: true };
    // Nothing in this browser: a QR sign-in from the phone — Phantom, or
    // Solflare since 14 Oct 2026, whichever the sign-in remembered.
    if (want === 'Solflare') return { name: 'Solflare', icon: '/media/wallets/solflare.png', injected: false };
    return FALLBACK;
  }).catch(() => FALLBACK);
  return found;
}

export function useWalletBadge(): WalletBadge & { known: boolean } {
  const [b, setB] = useState<WalletBadge & { known: boolean }>({ ...FALLBACK, known: false });
  useEffect(() => {
    let live = true;
    void lookup().then((x) => { if (live) setB({ ...x, known: true }); });
    return () => { live = false; };
  }, []);
  return b;
}
