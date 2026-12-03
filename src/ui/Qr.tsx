import { useEffect, useState } from 'react';

/**
 * The pairing code, drawn here rather than by the SDK's modal.
 *
 * `@walletconnect/ethereum-provider` cannot be narrowed to one wallet — see
 * `initWalletConnect` for what its option converter actually does — so a row
 * naming Robinhood could only ever open a picker offering everything. Drawing
 * the URI ourselves is what makes the code belong to the wallet that was
 * chosen.
 *
 * **The encoder is loaded on demand**, inside the same tap that already
 * fetches the WalletConnect chunk, so nobody who does not sign in pays for it.
 *
 * Rendered as one SVG path rather than a grid of rects: a 41x41 code is 1,681
 * elements as rects and one `d` string this way, and the browser scales a path
 * without blurring the way an upscaled canvas does.
 */

/** The `l` of liq.fun, already in the build. The fallback centre. */
const OUR_MARK = '/media/icons/mark-128.png';
export function Qr({ text, size = 236, mark = OUR_MARK }: {
  /**
   * The pairing URI, or nothing while the relay is still handing one over.
   *
   * Nothing draws the empty plate rather than a code for the empty string:
   * the screen opens on the press now, a second before the URI exists, and a
   * scannable code that means nothing is worse than a space where one is
   * about to be.
   */
  text: string | null;
  size?: number;
  /**
   * What sits in the middle. The wallet's own artwork where the owner has
   * supplied it, and ours everywhere else — see the note beside the `<image>`.
   */
  mark?: string;
}) {
  const [path, setPath] = useState<{ d: string; n: number } | null>(null);

  useEffect(() => {
    let live = true;
    if (!text) { setPath(null); return; }
    void import('qrcode-generator').then(({ default: qr }) => {
      if (!live) return;
      /*
       * `H`, not `M`, because a mark sits in the middle.
       *
       * The level is how much of the code may be destroyed and still read: `M`
       * tolerates about 15%, `H` about 30%. A logo is destruction — it covers
       * modules — so the cheap version of this feature is a code that scans on
       * a good camera and fails on a bad one. The cost is a denser grid, which
       * at this size is invisible.
       */
      const code = qr(0, 'H');
      code.addData(text);
      code.make();
      const n = code.getModuleCount();
      let d = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (code.isDark(r, c)) d += `M${c},${r}h1v1h-1z`;
        }
      }
      setPath({ d, n });
    });
    return () => { live = false; };
  }, [text]);

  if (!path) {
    return <div className="qr waiting" style={{ width: size, height: size }} aria-hidden="true" />;
  }
  /*
   * The wallet's mark where we have been given one, and ours where we have
   * not — which today means Robinhood's and ours twice.
   *
   * Every other site puts the wallet's logo here, and the reason this one did
   * not is unchanged: the project does not draw somebody's brand from memory,
   * having been wrong twice that way, and it does not fetch an image from
   * their host, because a sign-in screen whose logos sometimes fail to appear
   * is worse than one that never had them. What changed is that the artwork
   * was **supplied**, which is how Phantom's mark and the chain marks arrived
   * too, so neither objection applies to Robinhood any more.
   *
   * Coinbase and MetaMask keep ours until somebody supplies theirs. A mixed
   * set is the honest state of what we have: the alternative is drawing two
   * logos badly to make three look consistent.
   */
  const hole = Math.round(path.n * 0.22);
  const at = (path.n - hole) / 2;
  return (
    <div className="qr" style={{ width: size, height: size }}>
      <svg
        width={size}
        height={size}
        viewBox={`-1 -1 ${path.n + 2} ${path.n + 2}`}
        shapeRendering="crispEdges"
        role="img"
        aria-label="WalletConnect pairing code"
      >
        {/* The quiet zone is part of the spec, not padding: scanners need it. */}
        <rect x={-1} y={-1} width={path.n + 2} height={path.n + 2} fill="#fff" />
        <path d={path.d} fill="#000" />
        {/* Cleared to the background, so the mark sits in a hole rather than on
            top of modules a scanner would still try to read. */}
        <rect x={at} y={at} width={hole} height={hole} rx={hole * 0.22} fill="#fff" />
        <image
          href={mark}
          x={at + hole * 0.14}
          y={at + hole * 0.14}
          width={hole * 0.72}
          height={hole * 0.72}
          preserveAspectRatio="xMidYMid meet"
        />
      </svg>
    </div>
  );
}
