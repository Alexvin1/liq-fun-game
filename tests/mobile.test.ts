import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { WALLET_APPS, isMobile, walletBrowserUrl, wantsSignIn } from '../src/auth/mobile.ts';

const app = (id: string) => {
  const w = WALLET_APPS.find((x) => x.id === id);
  assert.ok(w, `no wallet app ${id}`);
  return w;
};

const HERE = 'https://liq.fun/?coin=HYPE';

/*
 * The links came back on 4 Sep 2026 with the Solana half, and only the two
 * Solana wallets with them: MetaMask pairs, and Coinbase left the list after
 * three mechanisms failed on it. The rest of this file is the phone test and
 * the sign-in marker, which never went anywhere.
 */

test('a phone is a phone, and an iPad is one too', () => {
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15';
  const android = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36';
  assert.ok(isMobile(iphone));
  assert.ok(isMobile(android));
});

test('iPadOS says it is a Mac, so the touch count is what separates them', () => {
  // It has reported itself as a Mac since 13. A touchscreen laptop is a false
  // positive and a cheap one: the worst it costs is a link where a code would
  // have done.
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';
  assert.ok(isMobile(mac, 5));
  assert.ok(!isMobile(mac, 0));
});

test('the sign-in marker is read only when it is the one we write', () => {
  assert.ok(wantsSignIn('?signin=wallet'));
  assert.ok(!wantsSignIn('?signin=code'));
  assert.ok(!wantsSignIn(''));
});

/*
 * The universal links, back with the Solana half on 4 Sep 2026 and pinned for
 * the reason they always were: there is no local way to check one. A wrong
 * link opens nothing at all, and it opens nothing *on a phone*, which is the
 * one place this code runs.
 */
test('phantom encodes the destination and names the referrer', () => {
  assert.equal(
    app('phantom').link(HERE),
    'https://phantom.app/ul/browse/https%3A%2F%2Fliq.fun%2F%3Fcoin%3DHYPE'
    + '?ref=https%3A%2F%2Fliq.fun',
  );
});

test('solflare takes the same browse form as phantom, both encoded', () => {
  assert.equal(
    app('solflare').link(HERE),
    'https://solflare.com/ul/v1/browse/https%3A%2F%2Fliq.fun%2F%3Fcoin%3DHYPE'
    + '?ref=https%3A%2F%2Fliq.fun',
  );
});

test('the link carries the gate back and keeps everything else', () => {
  const u = new URL(walletBrowserUrl('https://liq.fun/?coin=HYPE&relay=x'));
  assert.equal(u.searchParams.get('signin'), 'wallet');
  assert.equal(u.searchParams.get('coin'), 'HYPE');
  assert.equal(u.searchParams.get('relay'), 'x');
  assert.ok(wantsSignIn(u.search));
});

test('the invite crosses into the wallet\'s own browser in the address', () => {
  // The in-app browser has its own storage, so a code kept in Safari's would
  // not be there; carried in the link, `adoptInvite` picks it up again.
  const u = new URL(walletBrowserUrl('https://liq.fun/?coin=HYPE', 'K7M2PQ4X'));
  assert.equal(u.searchParams.get('invite'), 'K7M2PQ4X');
  assert.equal(u.searchParams.get('signin'), 'wallet');
  assert.equal(new URL(walletBrowserUrl('https://liq.fun/', null)).searchParams.get('invite'), null);
});
