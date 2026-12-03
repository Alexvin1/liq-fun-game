/**
 * Signing in with Phantom on a phone from a computer, by QR — 12 Oct 2026.
 *
 * WalletConnect gave MetaMask and Robinhood a QR on a desktop; Phantom does not
 * speak WalletConnect, so this uses Phantom's own deeplink protocol instead.
 * The computer shows a QR of a `connect` link; the phone scans it, Phantom
 * approves and sends the player's browser back to a page on this relay, which
 * asks Phantom to sign the sign-in message; Phantom sends the browser back
 * again with the signature; the computer, polling, collects the address, the
 * message and the signature and signs in with Supabase exactly as an extension
 * would. The relay only ferries: the signature is over a message naming the
 * wallet, and Supabase is what verifies it.
 *
 * Phantom's responses are encrypted to a key made for each attempt
 * (x25519 + xsalsa20-poly1305, `nacl.box`), held in memory for ten minutes and
 * forgotten. An attempt is collected once.
 *
 * **Solflare speaks the same protocol — 14 Oct 2026**, asked for on desktop
 * Safari beside Phantom. Read off docs.solflare.com rather than assumed: the
 * same `connect` / `signMessage` methods, parameters and `nacl.box`
 * encryption, at `solflare.com/ul/v1/`, with its reply key named
 * `solflare_encryption_public_key`. Its signMessage docs list the signature
 * both inside the encrypted `data` and as a plain parameter, so either is
 * accepted. Not yet scanned with a real Solflare.
 */
import nacl from 'tweetnacl';
import { randomBytes } from 'node:crypto';
import { buildSiweMessage, SOLANA_CHAIN_ID, siweNonce } from '../src/auth/siwe.ts';

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function b58encode(bytes: Uint8Array): string {
  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) { carry += digits[i]! << 8; digits[i] = carry % 58; carry = (carry / 58) | 0; }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = '';
  for (const byte of bytes) { if (byte === 0) out += '1'; else break; }
  for (let i = digits.length - 1; i >= 0; i--) out += B58[digits[i]!];
  return out;
}
export function b58decode(s: string): Uint8Array {
  // Quadratic in the length, and the input comes from a URL anyone can send:
  // 15k characters measured 114 ms of blocked event loop. Phantom's own
  // payloads are well under this.
  if (s.length > 4000) throw new Error('too long');
  const bytes: number[] = [];
  for (const ch of s) {
    let carry = B58.indexOf(ch);
    if (carry < 0) throw new Error('not base58');
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i]! * 58; bytes[i] = carry & 0xff; carry >>= 8; }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  for (const ch of s) { if (ch === '1') bytes.push(0); else break; }
  return Uint8Array.from(bytes.reverse());
}

export type QrWallet = 'phantom' | 'solflare';
const WALLETS: Record<QrWallet, { name: string; base: string; keyParam: string }> = {
  phantom: { name: 'Phantom', base: 'https://phantom.app/ul/v1', keyParam: 'phantom_encryption_public_key' },
  solflare: { name: 'Solflare', base: 'https://solflare.com/ul/v1', keyParam: 'solflare_encryption_public_key' },
};
export const isQrWallet = (w: unknown): w is QrWallet => w === 'phantom' || w === 'solflare';
/** The display name of the wallet an attempt was started for. */
export const attemptWallet = (id: string): string => WALLETS[attempts.get(id)?.wallet ?? 'phantom'].name;

type Attempt = {
  wallet: QrWallet;
  kp: nacl.BoxKeyPair;
  at: number;
  /**
   * Four digits shown on the computer that started this, and asked for on the
   * phone before it is sent on to sign — 13 Oct 2026, from the security audit.
   * Without it, an attacker could start an attempt on their own computer, show
   * its QR to a victim as a lure, and collect the victim's signed sign-in.
   */
  code: string;
  /** Wrong codes entered on the phone; the attempt dies at five. */
  misses: number;
  signUrl?: string;
  /** The code was entered on the phone; only then may a signature count. */
  confirmed?: boolean;
  domain: string;
  uri: string;
  shared?: Uint8Array;
  session?: string;
  address?: string;
  message?: string;
  signature?: string; // base64, the form Supabase wants for Solana
  error?: string;
};

const TTL_MS = 10 * 60_000;
const attempts = new Map<string, Attempt>();
setInterval(() => {
  const now = Date.now();
  for (const [id, a] of attempts) if (now - a.at > TTL_MS) attempts.delete(id);
}, 60_000).unref();

/** Hosts a sign-in message may name — the game's own, and local development. */
const DOMAINS = new Set(['liq.fun', 'www.liq.fun', 'localhost:5173', 'localhost:4173']);

export function startAttempt(o: { domain: string; uri: string; relayOrigin: string; appUrl: string; wallet?: QrWallet }):
  { ok: true; id: string; url: string; code: string } | { ok: false; reason: string } {
  if (!DOMAINS.has(o.domain)) return { ok: false, reason: 'unknown domain' };
  // The URI must be the game's own, on the domain asked for.
  try { if (new URL(o.uri).host !== o.domain) return { ok: false, reason: 'unknown uri' }; } catch { return { ok: false, reason: 'unknown uri' }; }
  if (attempts.size > 5000) return { ok: false, reason: 'busy — try again in a minute' };
  const id = randomBytes(18).toString('base64url');
  const kp = nacl.box.keyPair();
  const code = String(randomBytes(2).readUInt16BE(0) % 10_000).padStart(4, '0');
  const wallet = o.wallet ?? 'phantom';
  attempts.set(id, { wallet, kp, at: Date.now(), domain: o.domain, uri: o.uri, code, misses: 0 });
  const q = new URLSearchParams({
    app_url: o.appUrl,
    dapp_encryption_public_key: b58encode(kp.publicKey),
    redirect_link: `${o.relayOrigin}/phantom/cb/connect?id=${id}`,
    cluster: 'mainnet-beta',
  });
  return { ok: true, id, url: `${WALLETS[wallet].base}/connect?${q}`, code };
}

const open = (a: Attempt, data: string, nonce: string): unknown => {
  const out = nacl.box.open.after(b58decode(data), b58decode(nonce), a.shared!);
  if (!out) throw new Error('could not read the wallet’s answer');
  return JSON.parse(new TextDecoder().decode(out));
};

/**
 * Phantom approved (or refused) the connection. Returns the link that asks it
 * to sign, for the page to send the player to next.
 */
export function onConnect(q: URLSearchParams, relayOrigin: string): { ok: true; signUrl: string } | { ok: false; reason: string } {
  const a = attempts.get(q.get('id') ?? '');
  if (!a) return { ok: false, reason: 'this sign-in has expired — scan a fresh code' };
  // Once: a second callback, from anyone who has seen the QR, changes nothing.
  if (a.shared || a.error) return { ok: false, reason: 'this sign-in was already used — scan a fresh code' };
  const W = WALLETS[a.wallet];
  if (q.get('errorCode')) { a.error = `refused in ${W.name}`; return { ok: false, reason: a.error }; }
  try {
    const theirs = b58decode(q.get(W.keyParam) ?? '');
    a.shared = nacl.box.before(theirs, a.kp.secretKey);
    const d = open(a, q.get('data') ?? '', q.get('nonce') ?? '') as { public_key?: string; session?: string };
    if (!d.public_key || !d.session) throw new Error('the wallet sent no account');
    a.address = d.public_key;
    a.session = d.session;
    a.message = buildSiweMessage({
      chain: 'solana', domain: a.domain, uri: a.uri, address: a.address,
      nonce: siweNonce((n) => new Uint8Array(randomBytes(n))), issuedAt: new Date().toISOString(),
      chainId: SOLANA_CHAIN_ID,
    });
    const nonce = nacl.randomBytes(24);
    const payload = nacl.box.after(
      new TextEncoder().encode(JSON.stringify({
        message: b58encode(new TextEncoder().encode(a.message)), session: a.session, display: 'utf8',
      })),
      nonce, a.shared,
    );
    const s = new URLSearchParams({
      dapp_encryption_public_key: b58encode(a.kp.publicKey),
      nonce: b58encode(nonce),
      redirect_link: `${relayOrigin}/phantom/cb/sign?id=${q.get('id')}`,
      payload: b58encode(payload),
    });
    a.signUrl = `${W.base}/signMessage?${s}`;
    return { ok: true, signUrl: a.signUrl };
  } catch {
    a.shared = undefined;
    return { ok: false, reason: `could not read ${W.name}’s answer — scan a fresh code` };
  }
}

/**
 * The code check on the phone, between connecting and signing. Right: the
 * signing link. Wrong: try again, and the fifth miss ends the attempt.
 */
export function confirmCode(id: string, code: string): { ok: true; signUrl: string } | { ok: false; reason: string; again: boolean } {
  const a = attempts.get(id);
  if (!a || !a.signUrl || a.error) return { ok: false, reason: 'this sign-in has expired — scan a fresh code', again: false };
  if (code.trim() === a.code) { a.confirmed = true; return { ok: true, signUrl: a.signUrl }; }
  a.misses += 1;
  if (a.misses >= 5) { a.error = 'too many wrong codes'; return { ok: false, reason: 'too many wrong codes — start again on your computer', again: false }; }
  return { ok: false, reason: 'that is not the code on your computer', again: true };
}

/** Phantom signed (or refused). */
export function onSign(q: URLSearchParams): { ok: true } | { ok: false; reason: string } {
  const a = attempts.get(q.get('id') ?? '');
  if (!a || !a.shared || !a.signUrl) return { ok: false, reason: 'this sign-in has expired — scan a fresh code' };
  if (!a.confirmed) return { ok: false, reason: 'enter the code from your computer first' };
  if (a.signature || a.error) return { ok: false, reason: 'this sign-in was already used — scan a fresh code' };
  const W = WALLETS[a.wallet];
  if (q.get('errorCode')) { a.error = `refused in ${W.name}`; return { ok: false, reason: a.error }; }
  try {
    // Decrypting proves the answer came from this attempt's wallet, whichever
    // field the signature then rides in.
    const d = open(a, q.get('data') ?? '', q.get('nonce') ?? '') as { signature?: string };
    const sig = d.signature ?? q.get('signature');
    if (!sig) throw new Error('no signature');
    a.signature = Buffer.from(b58decode(sig)).toString('base64');
    return { ok: true };
  } catch {
    // Not decryptable with this attempt's key: not the wallet's answer, so it
    // changes nothing rather than killing the attempt.
    return { ok: false, reason: `could not read ${W.name}’s answer` };
  }
}

/** What the computer polls. A signed attempt is handed over once and forgotten. */
export function attemptStatus(id: string):
  | { state: 'waiting' | 'connected' }
  | { state: 'signed'; address: string; message: string; signature: string }
  | { state: 'error' | 'gone'; reason: string } {
  const a = attempts.get(id);
  if (!a) return { state: 'gone', reason: 'expired — scan a fresh code' };
  if (a.error) { attempts.delete(id); return { state: 'error', reason: a.error }; }
  if (a.signature && a.address && a.message) {
    attempts.delete(id);
    return { state: 'signed', address: a.address, message: a.message, signature: a.signature };
  }
  return { state: a.address ? 'connected' : 'waiting' };
}

/** The page the phone lands on between and after the two Phantom steps. */
export function landingPage(title: string, body: string, next?: string, wallet = 'Phantom'): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>liq.fun</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1a0b0a;color:#f4e9e7;
font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center;padding:24px}
h1{font:700 28px ui-monospace,Menlo,monospace;color:#ff6f86;margin:0 0 10px}
a{display:inline-block;margin-top:18px;background:#7df0ce;color:#10201c;padding:14px 22px;border-radius:12px;
text-decoration:none;font-weight:700}</style></head><body><div>
<h1>${esc(title)}</h1><p>${esc(body)}</p>${next ? `<a href="${esc(next)}">Sign in ${esc(wallet)}</a>` : ''}
</div>${next ? `<script>setTimeout(function(){location.href=${JSON.stringify(next)}},400)</script>` : ''}</body></html>`;
}

/** The phone's page for the code shown on the computer. */
export function codePage(id: string, note?: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>liq.fun</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1a0b0a;color:#f4e9e7;
font:16px/1.5 -apple-system,system-ui,sans-serif;text-align:center;padding:24px}
h1{font:700 28px ui-monospace,Menlo,monospace;color:#ff6f86;margin:0 0 10px}
input{font:700 32px ui-monospace,Menlo,monospace;letter-spacing:.3em;text-align:center;width:6.5em;padding:10px;
border-radius:12px;border:1px solid #3a2422;background:#241413;color:#fff;margin-top:14px}
button{display:block;margin:16px auto 0;background:#7df0ce;color:#10201c;padding:14px 22px;border-radius:12px;border:0;
font-weight:700;font-size:16px}.n{color:#ff6f86}.m{color:#a08b88;font-size:14px}</style></head><body><div>
<h1>enter the code</h1><p>Type the four digits shown on <b>your</b> computer.</p>
<p class="m">Only continue if you just pressed sign-in on your own computer. If somebody sent you this code, stop.</p>
<form method="get" action="/phantom/cb/confirm"><input type="hidden" name="id" value="${esc(id)}">
<input name="code" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="one-time-code" required autofocus>
${note ? `<p class="n">${esc(note)}</p>` : ''}<button type="submit">Continue</button></form></div></body></html>`;
}
