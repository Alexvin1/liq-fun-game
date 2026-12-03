/*
 * The page holds its place while money is moving — 4 Nov 2026, reported from phones: inside a wallet's browser, a
 * deposit made from a game landed the player on the title screen once the wallet handed back. A wallet's approval
 * sheet can hand back with a step back in the page's history, and the games are entered in place (`navigate`), so
 * the step back is the hub or the title, and App and the game take it for the player pressing Back.
 *
 * While a hold is on — a deposit or a withdrawal being sent, confirmed and credited — and for a few seconds after, a
 * Back is swallowed before anything else hears it (a capture listener on the window, first and stopped there) and
 * the address put back where it was, so the screen does not move. A player who means Back can press it once the
 * money has settled.
 */
const GRACE_MS = 4_000;
let holds = 0;
let until = 0;
let here = '';

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', (e) => {
    if (holds === 0 && Date.now() >= until) return;
    e.stopImmediatePropagation();
    if (here && location.pathname + location.search !== here) history.pushState(null, '', here);
  }, true);
}

/** Hold the page where it is until the returned function is called, and a few seconds past it. */
export function holdHistory(): () => void {
  if (holds === 0) here = location.pathname + location.search;
  holds++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds = Math.max(0, holds - 1);
    until = Date.now() + GRACE_MS;
  };
}
