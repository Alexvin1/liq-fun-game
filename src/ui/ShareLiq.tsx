import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import type { LiqShot } from './useGame.ts';
import { parseFeedMode } from './useGame.ts';
import { drawLiqCard, lastedLabel, multLabel, shareText } from './shareCard.ts';
import { fetchTourney } from './tourney.ts';
import { session } from '../auth/supabase.ts';

/**
 * Share a liquidation — test, 19 Oct 2026.
 *
 * A plate takes the stake slider's place the moment a position is
 * liquidated and holds it through the cooldown (`SharePlate`). Tapped, it
 * opens the card and three buttons: X, Telegram, Facebook.
 *
 * **The picture travels as the link's preview, not as an attachment**: a
 * share link on any of the three carries text and an address and nothing
 * else. So the card is uploaded once, when it opens, and gets an address of
 * its own, `/s/<id>`, whose preview is the card and which sends a person on
 * to the game under the sharer's invite code. The buttons are plain links,
 * ready before they are pressed — a window opened after an upload has
 * finished is one a browser is entitled to block.
 */

/**
 * The three networks' own marks, drawn inline in a 24-unit box — the page
 * loads nothing from their hosts. Round tiles in each network's colour, as in
 * the owner's reference.
 */
const ICONS: Record<string, JSX.Element> = {
  X: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#fff" transform="translate(5.6 5.6) scale(0.533)" d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  ),
  Telegram: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#fff" d="M5.4 11.7 17.6 7c.6-.2 1.1.1.9 1l-2.1 9.7c-.1.7-.6.8-1.1.5l-3.1-2.3-1.5 1.4c-.2.2-.3.3-.7.3l.2-3.2 5.8-5.2c.3-.2 0-.4-.4-.2l-7.1 4.5-3.1-1c-.6-.2-.6-.6 0-.8z" />
    </svg>
  ),
  Facebook: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <defs><clipPath id="share-fb-clip"><circle cx="12" cy="12" r="12" /></clipPath></defs>
      <path fill="#fff" clipPath="url(#share-fb-clip)" d="M13.6 24v-10.3h2.7l.4-2.8h-3.1V9.2c0-.9.3-1.5 1.5-1.5h1.7V5.2c-.4-.1-1.4-.2-2.4-.2-2.5 0-3.8 1.5-3.8 3.9v2H8v2.8h2.6V24z" />
    </svg>
  ),
};

/**
 * The plate that offers the card — 20 Oct 2026, on the owner's call. It takes
 * the stake slider's place the instant a liquidation lands and holds it for
 * the cooldown; when LONG and SHORT come back, the slider comes back with
 * them. Same pane, same size, so nothing on the screen moves.
 */
export function SharePlate({ win, onOpen }: { win?: boolean; onOpen: () => void }) {
  return (
    <button className={`stakedock share-plate mono${win ? ' win' : ''}`} onClick={onOpen}>
      {win ? 'share your win' : 'share your liquidation'} <span aria-hidden="true">↗</span>
    </button>
  );
}

export function ShareLiq({ shot, lev, coin, onClose }: {
  shot: LiqShot | null;
  lev: string;
  coin: string;
  onClose: () => void;
}) {
  if (!shot) return null;
  return <ShareCard shot={shot} lev={lev} coin={coin} onClose={onClose} />;
}

function relayHttp(): string | null {
  const mode = parseFeedMode(location.search);
  if (mode.kind !== 'relay') return null;
  try { return new URL(mode.url.replace(/^ws/, 'http')).origin; } catch { return null; }
}

/**
 * A phone that can hand a file to another app — 19 Oct 2026. There the post
 * gets the picture itself, square and uncropped, through the system share
 * sheet (X, Telegram, anything installed); a computer has no such sheet for
 * files and shares the link, whose preview is the wide card.
 */
const isPhone = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
  && typeof navigator.canShare === 'function';

function ShareCard({ shot, lev, coin, onClose }: { shot: LiqShot; lev: string; coin: string; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(document.createElement('canvas'));
  const [src, setSrc] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  /** The square, ready before the press: a share sheet must open inside the tap. */
  const [file, setFile] = useState<File | null>(null);
  const text = useMemo(() => shareText(shot, lev, coin), [shot, lev, coin]);

  useEffect(() => {
    let live = true;
    if (isPhone()) {
      const sq = document.createElement('canvas');
      drawLiqCard(sq, shot, 'square');
      sq.toBlob((b) => {
        if (!live || !b) return;
        const f = new File([b], 'liquidated.jpg', { type: 'image/jpeg' });
        if (navigator.canShare({ files: [f] })) { setFile(f); setSrc(sq.toDataURL('image/jpeg', 0.9)); }
      }, 'image/jpeg', 0.92);
    }
    drawLiqCard(canvas.current, shot, 'wide');
    setSrc((cur) => cur ?? canvas.current.toDataURL('image/png'));
    (async () => {
      // The sharer's own invite code, when they are signed in.
      const code = session() ? await fetchTourney().then((t) => t?.code ?? null).catch(() => null) : null;
      const home = `${location.origin}/${code ? `?invite=${encodeURIComponent(code)}` : ''}`;
      /*
       * Under 60 KB: the relay sits behind Caddy with a 64 KB request-body
       * limit (the operator's hardening, 13 Oct 2026), and an answer from
       * Caddy carries no CORS header, so a bigger card fails as a bare CORS
       * error. The card is mostly dark, so a step or two of quality is all
       * this costs.
       */
      let blob: Blob | null = null;
      for (const q of [0.9, 0.82, 0.74, 0.66, 0.58, 0.5]) {
        blob = await new Promise<Blob | null>((ok) => canvas.current.toBlob(ok, 'image/jpeg', q));
        if (!blob || blob.size <= 60_000) break;
      }
      const relay = relayHttp();
      if (!blob || !relay) { if (live) setLink(home); return; }
      try {
        const q = new URLSearchParams({ t: lastedLabel(shot) });
        if (shot.liq) q.set('liq', String(shot.liq));
        if (shot.kind === 'win') q.set('x', multLabel(shot.mult ?? 1));
        if (code) q.set('invite', code);
        const r = await fetch(`${relay}/share?${q}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob });
        const j = await r.json() as { id?: string };
        if (live) setLink(j.id ? `${location.origin}/s/${j.id}` : home);
      } catch {
        if (live) setLink(home);
      }
    })();
    return () => { live = false; };
  }, [shot]);

  const enc = encodeURIComponent;
  const targets: (readonly [string, string])[] = link ? [
    ['X', `https://x.com/intent/post?text=${enc(text)}&url=${enc(link)}`],
    ['Telegram', `https://t.me/share/url?url=${enc(link)}&text=${enc(text)}`],
    ['Facebook', `https://www.facebook.com/sharer/sharer.php?u=${enc(link)}`],
  ] : [['X', ''], ['Telegram', ''], ['Facebook', '']];

  const shareFile = async () => {
    if (!file || !link) return;
    try { await navigator.share({ files: [file], text: `${text} ${link}` }); } catch { /* the sheet was closed */ }
  };

  return (
    <div className="page-overlay share-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="board share-board">
        <button className="panel-close" onClick={onClose} aria-label="Close" title="Close">&#10005;</button>
        <p className="share-earn">
          <span className="mono">Share to Earn</span>
          <a className="share-learn" href="/team" target="_blank" rel="noopener">Read</a>
        </p>
        {src ? <img className={`share-img${file ? ' square' : ''}`} src={src} alt={text} /> : <div className="share-img" />}
        {file && (
          <>
            <button className="btn share-main" onClick={shareFile} disabled={!link}>Share</button>
            <p className="share-or">or share a link</p>
          </>
        )}
        <div className={`share-actions${file ? ' small' : ''}`}>
          {targets.map(([name, href]) => {
            const inner = <><span className={`share-ico ${name.toLowerCase()}`}>{ICONS[name]}</span><span className="share-name">{name}</span></>;
            return href
              ? <a key={name} className="share-btn" href={href} target="_blank" rel="noopener">{inner}</a>
              : <span key={name} className="share-btn wait" aria-disabled="true">{inner}</span>;
          })}
        </div>
      </div>
    </div>
  );
}
