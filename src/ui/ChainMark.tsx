/**
 * The networks, as their own marks and their own colours.
 *
 * Drawn inline rather than fetched. The page loads nothing from another host —
 * the same rule the Google button follows — and a payment screen whose network
 * logos sometimes fail to appear is worse than one that never had them: the
 * network is the thing a player must get right, and it is the only mistake
 * here that costs real money.
 *
 * **Base and Arbitrum are the brands' own marks, transcribed from the SVGs in
 * `media/`.** Two attempts to draw them from memory were both wrong, and the
 * second was wrong after reading a description of the first: Base is not a
 * plain rounded square — the square is the container, and the mark on it is a
 * circle with a horizontal slot cut in from the left — and Arbitrum's hexagon
 * carries a pale outline and white strokes that a two-colour sketch lost
 * entirely. A logo is a fact about somebody else, and there is no version of
 * recalling it that beats reading it.
 *
 * Solana's is still geometry: three slanted bars are three slanted bars.
 *
 * Each keeps its file's own `viewBox`, so nothing is re-scaled by hand and the
 * coordinates can be checked against `media/` line by line. The full-bleed
 * background square becomes a rounded one, which is the only edit: at this
 * size an app-icon corner is what makes them read as marks rather than as
 * pictures.
 */
export const CHAIN_COLOUR: Record<string, string> = {
  base: '#0052FF',
  arbitrum: '#12AAFF',
  solana: '#9945FF',
  /*
   * Sampled from `media/robinhood_chain.png` rather than eyeballed, which is
   * the rule the brand colour itself follows — and it is a flat fill rather
   * than a mean: the mark is a black feather on this one colour, 89% of the
   * file's pixels.
   *
   * **Not `media/robinhood.png`**, which is the *wallet* and a different mark
   * in different colours. Those two files were confused here for one commit —
   * see the note in CLAUDE.md.
   */
  robinhood: '#ccff00',
};

/** `media/robinhood_chain.png`, 48 px, inlined — see the branch that draws it. */
const ROBINHOOD_MARK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAFeklEQVR42u2ZWYhdVRqFv73PPueeuhVvTQmho3aiLSHdAUESFWzBdBNxFmyNoR1awcQYBwhoNGDUhzi1reKQFkVDMPogGBvUFocmwYDYaRVbwRktNaUFJmVquHWHM+z9+7BvJQ4v1nCrKlAbzsu9HM6/9l7/Omv9R70jCIfw0hziawbADIAZAIf4MpP5MHEg4q+f7KIGpac5AOegoCH62bELkAKJgFLTEIA0Cpul4esezWf/1+z9RlMtK0wInXMdvz/ecvRCNyYQptm7bjQEwOZbC/x7S8TwoMLZBo2Up48J4cbHapy1MmPYgg5+/TNUs6yEcxBpyBO4fXULO54JKXUKxvjCf8z/8oBi/iLLo29UUD/7f0pUyAnEjeJvvqjIrudC5hwumNBz3jmwub+yFOKisLdH07tHEynf7FMGQASMg75ezbWntbLzXyHGQP93ivJ+RblfkVR/ynWlIanBwD5FwC9ValJ7wDloDeDNHQFtHcL5a1Ly1Bdpc98PPd2arz7ShNHBYkUUNp9iFRIHcQB9ZcWfLsg549IM6yDQniomgnbgoy80a//YekChEDCh0FryFBtND0wYAJtDm4GtD0Rsf6hAS6uQ515R0hoc1iXc/VyNw450aANhAbLEn0yeQqlT+M0CR8bopHRCAOQ5tBv4z0uGxzfGFGKhWlag8JLp4LYna3TNdbz1v4C58wVn/b1BAINDistuTZhTEoas/23Smtg6mGXg4080/1jTQlwUwtjTJYwgTxUbttQ59WTLpita2PlsSLEkiIXAwOD3imUrMi6+LqXiRlf8uAGIQKRgcFCx6W8t1IYVJvK7rjUM9iku3Zjw179kPPTPiBeejuiY43dfB1AbVhy50LH+4TpWQNRkulEB5byq3L02pvuDgGJJvNIYGPpeccqKjHU3JTz/muGJW2JKsWCd57h1oANhwxM1ujqExI3NC+nxyGUxgC13Fdi1PaR9tmAzT4F6BY5Y6Ni4uc7nPZp7roqJIvHi0lCe8n7FVX9PWLrEUs5HT51xARiRy8+7Nc8+GFHq8oozQisRxfpHarS3CbeviRnYp4laPGitoTIEZ69KuXBVymCjFyY10DiBEPjyw4B6RXnzJQ3q7FdceEPC8pMsm+8q8O4OQ6nDU0spSFOYN1u45t46iYxfRvR4X1wjVlAHUC0rFh1vWbsh4fV3Ap65p0Bbl5BnB+9J6xCH3oFaNTbeN8ULjRiwa++tA/DAuhgR+UXSWrDYkY/khOmSiQMD5X7F6Zen/PlEy+P3RXz6dkCxxAHJrAwqjluWc+bKzOu9mQ6hvhFKsjrMnudYc0vCe92a7fcXmNUhuPzg6QRGWH1HQmR8D02LqYQKvPxVyooV16f8tkt4dGOBSiMuivi3cblfcdaqjCVL7KgTV3MANPhbHYJqFY5abLlodcorrwe8+WJIW5cc8Pn9exVz5zsu25BQa8jolM+FlIYc2P2yIcsVK9enFEPYtikGoDKkGOjz2fcPJ1hu3lqjq1NG7TSb4kalMR7p6dW89Zph8dKccy7IeGpryO6dhgVHO4451rJ0ec5xy3J+t9gRAFWZ+N0fE4CR+c7brwbs3adZ93Ado6Bvj+a2rVVOWG6Zd4Qjasx76kDqmlP8mKYS4qBFw3VnFunt1mx7f5gggoLyQ6s6kIqXT6WbV/iYemCEPnu+1by3y3De1SntBbAW6g4Gcl+8Ul7nm138qCnknN/p3S8ZCrFw2iUZtYaNUMpn32k9nVbah443njeccn7O4Z1CYideWZoCQMTT56texYf/NZx7ZUo2QX5mUlUoTRRX3lln0VJ7gD5TuUalQoLPATEwDIfeBw4FZAKJnTg3OelWYkQimflGNgNgBsAMgBkAwA+SOT0sMvfFegAAAABJRU5ErkJggg==';

export function ChainMark({ id, size = 18 }: { id: string; size?: number }) {
  if (id === 'base') {
    // media/base.svg, 360x360. The glyph is one path: a circle whose left side
    // is opened by a horizontal slot running in to x = 212.5.
    return (
      <svg width={size} height={size} viewBox="0 0 360 360" aria-hidden="true">
        <rect width="360" height="360" rx="76" fill={CHAIN_COLOUR.base} />
        <path
          d="M178.915 282.19C235.952 282.19 282.19 236.033 282.19 179.095C282.19
             122.157 235.952 76 178.915 76C124.802 76 80.4089 117.546 76
             170.429H212.506V187.761H76C80.4089 240.643 124.802 282.19 178.915
             282.19Z"
          fill="#fff"
        />
      </svg>
    );
  }

  if (id === 'arbitrum') {
    /*
     * media/arbitrum.svg, 346x360. The file's mask is dropped: it is a plain
     * rectangle covering exactly the area the paths occupy, so it clips
     * nothing — and a mask needs an id, which two of these on one page would
     * share.
     */
    return (
      <svg width={size} height={size} viewBox="0 0 346 360" aria-hidden="true">
        <rect width="346" height="360" rx="73" fill="#213147" />
        <path
          d="M78.668 135.307V224.693C78.668 230.4 81.7167 235.676 86.6545
             238.52L164.032 283.222C168.969 286.066 175.048 286.066 179.986
             283.222L257.363 238.52C262.301 235.676 265.35 230.4 265.35
             224.693V135.307C265.35 129.6 262.301 124.324 257.363
             121.479L179.986 76.7777C175.048 73.9335 168.969 73.9335 164.032
             76.7777L86.6357 121.479C81.698 124.324 78.668 129.6 78.668
             135.307Z"
          fill="#213147"
        />
        <path
          d="M188.889 197.337L177.853 227.612C177.554 228.454 177.554 229.371
             177.853 230.213L196.838 282.306L218.796 269.62L192.442
             197.337C191.844 195.672 189.487 195.672 188.889 197.337Z"
          fill="#12AAFF"
        />
        <path
          d="M211.015 146.423C210.416 144.758 208.059 144.758 207.461
             146.423L196.426 176.698C196.126 177.54 196.126 178.457 196.426
             179.299L227.53 264.586L249.488 251.9L211.015 146.423Z"
          fill="#12AAFF"
        />
        <path
          d="M172 80.1272C172.542 80.1272 173.085 80.2769 173.571
             80.5389L257.308 128.908C258.28 129.47 258.879 130.517 258.879
             131.621V228.341C258.879 229.464 258.28 230.493 257.308
             231.054L173.571 279.424C173.104 279.704 172.542 279.835 172
             279.835C171.458 279.835 170.915 279.686 170.429
             279.424L86.6924 231.092C85.7198 230.53 85.1213 229.483 85.1213
             228.379V131.64C85.1213 130.517 85.7198 129.488 86.6924
             128.927L170.429 80.5576C170.915 80.2769 171.458 80.1272 172
             80.1272ZM172 66C169.026 66 166.034 66.7672 163.359
             68.3202L79.6411 116.671C74.2919 119.758 71 125.465 71
             131.64V228.36C71 234.535 74.2919 240.242 79.6411
             243.329L163.378 291.698C166.052 293.233 169.026 294.019 172.019
             294.019C174.993 294.019 177.985 293.252 180.66 291.698L264.396
             243.329C269.746 240.242 273.037 234.535 273.037
             228.36V131.64C273.037 125.465 269.746 119.758 264.396
             116.671L180.641 68.3202C177.966 66.7672 174.974 66 172 66Z"
          fill="#9DCCED"
        />
        <path d="M116.619 264.699L124.325 243.592L139.83 256.484L125.335 269.732L116.619 264.699Z" fill="#213147" />
        <path
          d="M164.949 124.717H143.72C142.13 124.717 140.709 125.708 140.166
             127.205L94.6602 252.011L116.618 264.698L166.726
             127.262C167.193 126.027 166.277 124.717 164.949 124.717Z"
          fill="#fff"
        />
        <path
          d="M202.095 124.717H180.866C179.276 124.717 177.855 125.708 177.312
             127.205L125.354 269.712L147.312 282.399L203.872
             127.262C204.321 126.027 203.404 124.717 202.095 124.717Z"
          fill="#fff"
        />
      </svg>
    );
  }

  if (id === 'solana') {
    /*
     * Three slanted bars, the middle one leaning the other way. The gradient
     * id is per-instance because two of these on one page would otherwise
     * share — and the second would render with the first's fill.
     */
    const gid = `sol-${Math.random().toString(36).slice(2, 8)}`;
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
        <defs>
          <linearGradient id={gid} x1="0" y1="24" x2="24" y2="0">
            <stop offset="0" stopColor="#9945FF" />
            <stop offset="1" stopColor="#14F195" />
          </linearGradient>
        </defs>
        <g fill={`url(#${gid})`}>
          <path d="M6.5 3.2H22l-4.5 4.4H2z" />
          <path d="M2 9.8h15.5L22 14.2H6.5z" />
          <path d="M6.5 16.4H22l-4.5 4.4H2z" />
        </g>
      </svg>
    );
  }

  if (id === 'robinhood') {
    /*
     * The one raster mark here, and the one that was supplied rather than
     * transcribed — `media/robinhood_chain.png` at 400 px, downscaled to 48
     * with Lanczos and inlined. Exactly Phantom's arrangement and for exactly
     * its reasons: there is no SVG to read coordinates out of, and this
     * project does not draw somebody's brand from memory, having been wrong
     * twice that way.
     *
     * **The chain, not the wallet.** `media/robinhood.png` is Robinhood
     * Wallet — a different mark, in different colours — and it belongs in the
     * middle of the pairing code, which is what it was supplied for. It was
     * used here for one commit by mistake.
     *
     * **Inlined rather than served from `media/`**, which is the rule every
     * other mark on this screen follows. The network is the one thing a
     * player has to get right, and a payment screen whose logos sometimes
     * fail to appear is worse than one that never had them — 2.6 KB of base64
     * against a request that can fail.
     *
     * 48 px for an 18 px mark, so a retina screen has pixels to spend. The
     * file is a full-bleed square like Base's and Arbitrum's own SVGs, so it
     * takes the same single edit those get: an app-icon corner, which at this
     * size is what makes it read as a mark rather than as a picture.
     */
    return (
      <img
        src={ROBINHOOD_MARK}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        style={{ display: 'block', borderRadius: size * 0.22 }}
      />
    );
  }

  /*
   * No artwork, so a letter in a square of our own colour rather than a guess
   * at somebody's logo. It is the rule the wallet list already follows, and it
   * fails honestly: a blank space reads as a row that failed to load, and an
   * invented mark reads as a fact.
   */
  const letter = (id[0] ?? '?').toUpperCase();
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" rx="5" fill={CHAIN_COLOUR[id] ?? 'var(--mint)'} opacity="0.22" />
      <text
        x="12" y="12" fill={CHAIN_COLOUR[id] ?? 'var(--mint)'}
        fontSize="13" fontWeight="700" textAnchor="middle" dominantBaseline="central"
        fontFamily="Menlo, ui-monospace, monospace"
      >
        {letter}
      </text>
    </svg>
  );
}
