/**
 * base58, for the one caller that needs it.
 *
 * It existed once, for Solana signatures, and was deleted when Supabase turned
 * out to want base64 — with a note that it had no other caller. It has one
 * now: Phantom's injected provider takes a transaction message as base58 and
 * offers no other encoding, and that provider is what Phantom is inside its
 * own mobile browser.
 *
 * Bignum arithmetic on a byte array, because there is nothing else. The
 * alphabet omits `0`, `O`, `I` and `l` — the four characters that are read
 * wrong by eye — which is the whole reason the encoding exists.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function toBase58(bytes: Uint8Array): string {
  /*
   * Empty in, empty out. The first version of this seeded the digit array with
   * a zero, so nothing encoded to `1` — a valid-looking string standing for no
   * bytes at all. Caught by a test rather than by reading, which is why the
   * test came back with the function.
   */
  if (bytes.length === 0) return '';

  const digits: number[] = [];
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      const x = digits[i]! * 256 + carry;
      digits[i] = x % 58;
      carry = (x / 58) | 0;
    }
    while (carry > 0) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }

  /*
   * Leading zero bytes are not a quantity and survive the arithmetic as
   * nothing at all, so they are counted separately and written as `1`s. A
   * Solana message routinely starts with one, and dropping them changes the
   * bytes the wallet is asked about.
   */
  let out = '';
  for (const b of bytes) { if (b !== 0) break; out += '1'; }
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]!];
  return out;
}
