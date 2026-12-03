/**
 * The brand mark: the `l` of liq.fun, set in the same face as the title
 * screen.
 *
 * There is no artwork file. The font is the source and
 * `scripts/make-icons.py` is the generator, so the mark and the wordmark
 * cannot drift apart — they are the same glyph. The icons with the dark
 * rounded square are the favicon and home-screen set; in the app the mark
 * sits on our own background, so it needs no square of its own.
 */
export const BRAND = '#ff6f86';
export const BRAND_DARK = '#1a0b0a';
/** LONG's colour, matching `--mint` in styles.css. The only cool hue we use. */
export const MINT = '#7df0ce';

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <img
      className="logo"
      src="/media/icons/mark-128.png"
      srcSet="/media/icons/mark-128.png 128w, /media/icons/mark-512.png 512w"
      sizes={`${size}px`}
      width={size}
      height={size}
      alt="liq.fun"
    />
  );
}
