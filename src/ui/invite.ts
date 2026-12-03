import { isInviteCode } from '../tourney.ts';

/**
 * The invite a browser arrived with.
 *
 * `?invite=CODE` is read once, on load, and kept in `localStorage` until it
 * has been sent: the friend who follows a link lands on the title screen,
 * signs in later, pays later still, and only at the first `hello` is there a
 * player row to attribute. So the code has to outlive the URL — `sweepUrl`
 * takes it off the address in the same breath, since a link that keeps
 * carrying somebody else's code goes on being shared as their own.
 *
 * Stored, never trusted: the relay decides whether it counts.
 */
const KEY = 'liq.invite';

export function adoptInvite(): void {
  const code = new URLSearchParams(location.search).get('invite');
  if (!isInviteCode(code)) return;
  try { localStorage.setItem(KEY, code); } catch { /* private mode; the link still opened the game */ }
}

export function storedInvite(): string | null {
  try {
    const v = localStorage.getItem(KEY);
    return isInviteCode(v) ? v : null;
  } catch {
    return null;
  }
}
