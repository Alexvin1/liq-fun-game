import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isInviteCode } from '../src/tourney.ts';
import { escHtml } from '../src/seo.ts';

/**
 * Shared liquidation cards — test, 19 Oct 2026.
 *
 * A share button on X, Telegram or Facebook carries text and a link and
 * nothing else, so the picture has to be the link's preview. The browser
 * draws the card and posts it here; it is kept under a short id, and
 * `liq.fun/s/<id>` is a page whose `og:image` is that card and which sends a
 * person straight on to the game, under the sharer's invite code.
 *
 * **What is accepted is narrow on purpose**, because anything stored here is
 * served from the main domain: a JPEG, exactly 1200x630, at most 64 KB, a few
 * a minute from one address (`relay.ts`). That stops a stranger hosting
 * arbitrary files on liq.fun; it does not stop a 1200x630 picture of anything
 * at all, which is why server-side drawing from the trade itself is the step
 * before this leaves the test room.
 */
/** The relay's own cap; Caddy in front of it stops anything over 64 KB first. */
export const SHARE_MAX_BYTES = 64_000;
export const SHARE_W = 1200;
export const SHARE_H = 630;
const KEEP_MS = 90 * 86_400_000;

/**
 * A JPEG of exactly the card's size, read off its frame header. JPEG and not
 * PNG: the card's glows came to ~400 KB as a PNG — over the limit one time
 * in two — and ~90 KB as a JPEG, which every preview fetcher prefers anyway.
 */
export function isCardJpeg(b: Buffer): boolean {
  if (b.length < 4 || b.length > SHARE_MAX_BYTES || b[0] !== 0xff || b[1] !== 0xd8) return false;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return false;
    const m = b[i + 1]!;
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    const len = b.readUInt16BE(i + 2);
    // A start of frame: baseline, extended, progressive or lossless.
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      return b.readUInt16BE(i + 5) === SHARE_H && b.readUInt16BE(i + 7) === SHARE_W;
    }
    i += 2 + len;
  }
  return false;
}

const ID = /^[A-Za-z0-9]{10}$/;
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const newId = () => [...randomBytes(10)].map((x) => ALPHA[x % ALPHA.length]).join('');
/** `1.4s`, `12s` — what the browser says the position lasted, for the title. */
const LASTED = /^\d{1,5}(\.\d)?s$/;
/** `1.06x`, `4.3x`, `120x` — a win's multiple, as the browser labels it. */
const MULT = /^\d{1,5}(\.\d{1,2})?x$/;

export function openShares(db: DatabaseSync, now: () => number = Date.now) {
  db.exec(`
    create table if not exists share_cards (
      id         text primary key,
      img        blob not null,
      invite     text,
      lasted     text,
      created_at integer not null
    );
    create index if not exists share_cards_created on share_cards (created_at);
  `);
  // What a COIN RUN liquidation earned, for the link's title.
  try { db.exec('alter table share_cards add column liq integer'); } catch { /* already there */ }
  // A win's multiple, `4.3x`, for the link's title — 20 Oct 2026.
  try { db.exec('alter table share_cards add column mult text'); } catch { /* already there */ }
  const ins = db.prepare('insert into share_cards (id, img, invite, lasted, liq, mult, created_at) values (?, ?, ?, ?, ?, ?, ?)');
  const get = db.prepare('select id, img, invite, lasted, liq, mult from share_cards where id = ?');
  const prune = db.prepare('delete from share_cards where created_at < ?');
  let saved = 0;
  return {
    save(img: Buffer, invite: unknown, lasted: unknown, liq: unknown = null, mult: unknown = null): string | null {
      if (!isCardJpeg(img)) return null;
      const id = newId();
      const l = Number(liq);
      ins.run(id, img, isInviteCode(invite) ? invite : null, typeof lasted === 'string' && LASTED.test(lasted) ? lasted : null,
        Number.isInteger(l) && l > 0 && l <= 1e9 ? l : null, typeof mult === 'string' && MULT.test(mult) ? mult : null, now());
      if (++saved % 100 === 0) prune.run(now() - KEEP_MS);
      return id;
    },
    get(id: string): { img: Buffer; invite: string | null; lasted: string | null; liq: number | null; mult: string | null } | null {
      if (!ID.test(id)) return null;
      const r = get.get(id) as { img: Uint8Array; invite: string | null; lasted: string | null; liq: number | null; mult: string | null } | undefined;
      return r ? { img: Buffer.from(r.img), invite: r.invite, lasted: r.lasted, liq: r.liq, mult: r.mult } : null;
    },
  };
}
export type Shares = ReturnType<typeof openShares>;

/**
 * The page a shared link opens: the card as its preview for the crawlers that
 * build link previews, and an immediate move to the game, invite included,
 * for a person. Not for the index — it is one moment, not a page.
 */
/**
 * `imgBase` is where the picture is fetched from, and it is the relay's own
 * address rather than liq.fun's — 19 Oct 2026, after the first real share
 * showed X's card with a broken-image placeholder (and the blog's first card
 * the same). The page reached X, the picture did not: liq.fun is behind
 * Cloudflare's proxy and the relay is not, and from here every fetch of the
 * image as Twitterbot answered 200 — so the suspicion is the zone's bot
 * protection turning away X's image fetcher. Served from the relay, the
 * picture does not pass through it at all.
 */
export function sharePage(origin: string, id: string, s: { invite: string | null; lasted: string | null; liq?: number | null; mult?: string | null }, imgBase = `${origin}/s`): string {
  const a = escHtml;
  const head = s.lasted ? `Liquidated in ${s.lasted}` : 'Liquidated';
  const title = s.mult ? `${s.mult}${s.lasted ? ` in ${s.lasted}` : ''} on liq.fun`
    : s.liq ? `${head} but earned ${s.liq.toLocaleString('en-US')} $LIQ` : `${head} on liq.fun`;
  const desc = 'How long can you last? Trade $PUMP at 10,000x, live, on liq.fun.';
  const img = `${imgBase}/${id}.jpg`;
  const go = `/${s.invite ? `?invite=${encodeURIComponent(s.invite)}` : ''}`;
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${a(title)}</title>
<meta name="robots" content="noindex">
<meta name="description" content="${a(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="liq.fun">
<meta property="og:url" content="${a(`${origin}/s/${id}`)}">
<meta property="og:title" content="${a(title)}">
<meta property="og:description" content="${a(desc)}">
<meta property="og:image" content="${a(img)}">
<meta property="og:image:width" content="${SHARE_W}">
<meta property="og:image:height" content="${SHARE_H}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@liq_fun">
<meta name="twitter:title" content="${a(title)}">
<meta name="twitter:description" content="${a(desc)}">
<meta name="twitter:image" content="${a(img)}">
<meta http-equiv="refresh" content="0;url=${a(go)}">
</head>
<body style="background:#0a0607;color:#ffeef0;font:16px/1.6 Menlo,monospace;padding:32px">
<p><a style="color:#7df0ce" href="${a(go)}">Play on liq.fun →</a></p>
</body></html>
`;
}
