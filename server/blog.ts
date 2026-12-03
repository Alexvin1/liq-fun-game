import type { DatabaseSync } from 'node:sqlite';
import {
  BLOG_DESC, BLOG_TITLE, LEV_TEXT, NAV, OG_IMAGE, ORG, ORIGIN, SEO_PAGES, SITE_NAME, TAGLINE, TOKEN_TEXT,
  escHtml, ldScript, llmsText, pageUrl,
} from '../src/seo.ts';

/**
 * The blog — 19 Oct 2026, asked for: articles written and edited from the
 * admin page, read at `liq.fun/blog`.
 *
 * **Server-rendered, and that decides the whole shape.** The game is a
 * script-drawn app, and a blog drawn the same way would be read by Google
 * after a render queue and by most AI crawlers not at all — they read the
 * HTML as it arrives. So a post is finished HTML from here: words, headings,
 * structured data and all, no script on the page. A Pages Function at
 * `liq.fun/blog/*` asks the relay for it (`functions/`, `deploy/pages-proxy.js`),
 * which keeps the address on the main domain — where the site's standing is —
 * rather than on `relay.liq.fun`.
 *
 * **Posts are Markdown, rendered by our own small renderer, and raw HTML is
 * never passed through.** The admin is behind a token, but a page that
 * served whatever was typed into it would turn a stolen token into script on
 * the main domain. Everything is escaped first; only the syntax below becomes
 * markup, and a link or image whose address is not http(s), a path or an
 * anchor stays text.
 */

export type Post = {
  id: number;
  slug: string;
  title: string;
  description: string;
  body: string;
  cover: string;
  published: boolean;
  publishedAt: number | null;
  updatedAt: number;
  createdAt: number;
};

export type PostInput = {
  id?: number;
  slug: string;
  title: string;
  description: string;
  body: string;
  cover?: string;
  published: boolean;
  /** Optional: back-date or schedule the shown date; ms since epoch. */
  publishedAt?: number | null;
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const LIMITS = { slug: 80, title: 140, description: 320, body: 400_000, cover: 500 } as const;

/** An address a post may link or embed: the web, a path on this site, an anchor or mail. */
export function safeUrl(raw: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(raw) || /^\/(?!\/)/.test(raw) || /^#[\w-]*$/.test(raw) || /^mailto:[^\s]+$/i.test(raw);
}

export function checkPost(p: unknown): { ok: true; post: PostInput } | { ok: false; reason: string } {
  if (!p || typeof p !== 'object') return { ok: false, reason: 'not a post' };
  const x = p as Record<string, unknown>;
  const str = (k: string) => (typeof x[k] === 'string' ? (x[k] as string).trim() : '');
  const slug = str('slug'), title = str('title'), description = str('description'), cover = str('cover');
  const body = typeof x.body === 'string' ? x.body.replace(/\u0000/g, '') : '';
  if (!SLUG.test(slug) || slug.length > LIMITS.slug) return { ok: false, reason: 'the slug is lower-case letters, digits and single hyphens, at most 80' };
  if (!title || title.length > LIMITS.title) return { ok: false, reason: `a title is needed, at most ${LIMITS.title} characters` };
  if (!description || description.length > LIMITS.description) return { ok: false, reason: `a description is needed, at most ${LIMITS.description} characters — it is the search snippet` };
  if (body.length > LIMITS.body) return { ok: false, reason: 'the body is too long' };
  if (cover && (!safeUrl(cover) || cover.length > LIMITS.cover || cover.startsWith('#') || cover.startsWith('mailto:'))) return { ok: false, reason: 'the cover is an https:// address or a /path' };
  const id = x.id == null ? undefined : Number(x.id);
  if (id !== undefined && !(Number.isInteger(id) && id > 0)) return { ok: false, reason: 'bad id' };
  const at = x.publishedAt == null || x.publishedAt === '' ? null : Number(x.publishedAt);
  if (at !== null && !(Number.isFinite(at) && at > 0)) return { ok: false, reason: 'bad date' };
  return { ok: true, post: { id, slug, title, description, body, cover, published: x.published === true, publishedAt: at } };
}

type Row = {
  id: number; slug: string; title: string; description: string; body: string; cover: string;
  published: number; published_at: number | null; updated_at: number; created_at: number;
};
const fromRow = (r: Row): Post => ({
  id: r.id, slug: r.slug, title: r.title, description: r.description, body: r.body, cover: r.cover,
  published: r.published === 1, publishedAt: r.published_at, updatedAt: r.updated_at, createdAt: r.created_at,
});

export function openBlog(db: DatabaseSync, now: () => number = Date.now) {
  db.exec(`
    create table if not exists posts (
      id           integer primary key autoincrement,
      slug         text not null unique,
      title        text not null,
      description  text not null,
      body         text not null,
      cover        text not null default '',
      published    integer not null default 0,
      published_at integer,
      updated_at   integer not null,
      created_at   integer not null
    );
    create index if not exists posts_published on posts (published, published_at);
  `);
  const all = db.prepare('select * from posts order by coalesce(published_at, created_at) desc, id desc');
  const live = db.prepare('select * from posts where published = 1 and published_at <= ? order by published_at desc, id desc');
  const bySlug = db.prepare('select * from posts where slug = ?');
  const byId = db.prepare('select * from posts where id = ?');
  const insert = db.prepare(`insert into posts (slug, title, description, body, cover, published, published_at, updated_at, created_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const update = db.prepare(`update posts set slug = ?, title = ?, description = ?, body = ?, cover = ?, published = ?,
    published_at = ?, updated_at = ? where id = ?`);
  const del = db.prepare('delete from posts where id = ?');

  return {
    /** Every post, drafts included — the admin's list. */
    all: (): Post[] => (all.all() as Row[]).map(fromRow),
    /** What the public sees: published, and not dated in the future. */
    published: (): Post[] => (live.all(now()) as Row[]).map(fromRow),
    /** One public post, or null for a draft, a future date or no such slug. */
    find(slug: string): Post | null {
      const r = bySlug.get(slug) as Row | undefined;
      if (!r || r.published !== 1 || r.published_at == null || r.published_at > now()) return null;
      return fromRow(r);
    },
    save(input: PostInput): { ok: true; post: Post } | { ok: false; reason: string } {
      const t = now();
      const prev = input.id ? byId.get(input.id) as Row | undefined : undefined;
      if (input.id && !prev) return { ok: false, reason: 'no such post' };
      // The date is set the first time a post goes out and kept after, so an
      // edit does not move it to the top; an explicit date wins.
      const at = input.publishedAt ?? prev?.published_at ?? (input.published ? t : null);
      try {
        if (prev) {
          update.run(input.slug, input.title, input.description, input.body, input.cover ?? '', input.published ? 1 : 0, at, t, prev.id);
          return { ok: true, post: fromRow(byId.get(prev.id) as Row) };
        }
        const r = insert.run(input.slug, input.title, input.description, input.body, input.cover ?? '', input.published ? 1 : 0, at, t, t);
        return { ok: true, post: fromRow(byId.get(Number(r.lastInsertRowid)) as Row) };
      } catch (e) {
        if (String(e).includes('UNIQUE')) return { ok: false, reason: 'another post already has that slug' };
        throw e;
      }
    },
    remove: (id: number): boolean => Number(del.run(id).changes) > 0,
  };
}
export type Blog = ReturnType<typeof openBlog>;

/* ---------------------------------------------------------------- Markdown */

export const slugify = (s: string) =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

/** `&amp;` back to `&` — to judge an address after the text was escaped. */
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const external = (u: string) => /^https?:\/\//i.test(u) && !/^https?:\/\/(www\.)?liq\.fun(\/|$)/i.test(u);

/**
 * One line of inline syntax: `code`, ![image](url), [link](url "title"),
 * **bold**, *italic* / _italic_, ~~struck~~. The text is escaped before any of
 * it is read, and finished tags are parked as placeholders so a later rule
 * cannot reach inside an address.
 */
export function inline(text: string): string {
  const parked: string[] = [];
  const park = (html: string) => `\u0000${parked.push(html) - 1}\u0000`;
  let s = escHtml(text.replace(/\u0000/g, ''));
  s = s.replace(/`([^`]+)`/g, (_, c: string) => park(`<code>${c}</code>`));
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt: string, url: string) =>
    safeUrl(unesc(url)) ? park(`<img src="${url}" alt="${alt}" loading="lazy" decoding="async">`) : m);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_m, label: string, url: string, title?: string) => {
    if (!safeUrl(unesc(url))) return label;
    const ext = external(unesc(url));
    return park(`<a href="${url}"${title ? ` title="${title}"` : ''}${ext ? ' target="_blank" rel="noopener"' : ''}>${emph(label)}</a>`);
  });
  s = emph(s);
  return s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => parked[Number(i)]!);
}

function emph(s: string): string {
  return s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/__(?=\S)([\s\S]*?\S)__/g, '<strong>$1</strong>')
    .replace(/(^|[^*\w])\*(?=\S)([^*]*?\S)\*(?![*\w])/g, '$1<em>$2</em>')
    .replace(/(^|[^_\w])_(?=\S)([^_]*?\S)_(?![_\w])/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
}

export type Rendered = { html: string; words: number; headings: { id: string; text: string; level: number }[] };

/**
 * Blocks: `#`–`####` headings, `|` tables (a post's `#` is an `h2`: the title is the
 * page's only `h1`), paragraphs, `-`/`*` and `1.` lists, `>` quotes, fenced
 * code, `---` rules, and an image alone on its line as a figure, its
 * `"title"` the caption. Headings get ids, so a section can be linked to and
 * quoted by its anchor.
 */
export function markdown(src: string): Rendered {
  const lines = src.replace(/\u0000/g, '').replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  const headings: Rendered['headings'] = [];
  const ids = new Set<string>();
  const para: string[] = [];
  const flush = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para.length = 0; } };
  const LIST = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      flush();
      const lang = line.trim().slice(3).trim().replace(/[^\w-]/g, '');
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i]!)) buf.push(lines[i++]!);
      i++;
      out.push(`<pre><code${lang ? ` class="language-${lang}"` : ''}>${escHtml(buf.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); i++; continue; }
    const h = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      flush();
      const level = Math.max(2, h[1]!.length);
      const text = h[2]!;
      let id = slugify(text.replace(/[`*_~[\]()!]/g, '')) || 'section';
      for (let n = 2; ids.has(id); n++) id = `${id.replace(/-\d+$/, '')}-${n}`;
      ids.add(id);
      headings.push({ id, text, level });
      out.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); i++; continue; }
    if (/^\s*>/.test(line)) {
      flush();
      const buf: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i]!)) buf.push(lines[i++]!.replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${markdown(buf.join('\n')).html}</blockquote>`);
      continue;
    }
    // A table: a `|` row, then a `|---|` rule, then rows. Kept because a
    // comparison in a table is the form search and AI answers lift whole.
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1]!)) {
      flush();
      const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(`<div class="table"><table><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const li = LIST.exec(line);
    if (li) {
      flush();
      const ordered = !li[1];
      const start = ordered ? Number(li[2]) : 1;
      const items: string[] = [];
      while (i < lines.length) {
        const m = LIST.exec(lines[i]!);
        if (m && !!m[1] === !ordered) { items.push(m[3]!); i++; continue; }
        // A wrapped item continues on an indented line.
        if (items.length && /^\s{2,}\S/.test(lines[i]!) && !LIST.exec(lines[i]!)) { items[items.length - 1] += ' ' + lines[i]!.trim(); i++; continue; }
        break;
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${tag}>`);
      continue;
    }
    const fig = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/.exec(line.trim());
    if (fig && safeUrl(fig[2]!)) {
      flush();
      const [, alt, url, cap] = fig;
      out.push(`<figure><img src="${escHtml(url!)}" alt="${escHtml(alt!)}" loading="lazy" decoding="async">${cap ? `<figcaption>${inline(cap)}</figcaption>` : ''}</figure>`);
      i++;
      continue;
    }
    para.push(line.trim());
    i++;
  }
  flush();
  const prose = src.replace(/```[\s\S]*?```/g, ' ').replace(/\]\([^)]*\)/g, ']');
  const words = (prose.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;
  return { html: out.join('\n'), words, headings };
}

/* ------------------------------------------------------------------- Pages */

/** The style, scoped to `.blog` so the admin's preview can carry it too. */
export const BLOG_CSS = `
html,body{margin:0;background:#0a0607}
.blog{--bg:#0a0607;--panel:#150e0f;--line:#2c1c1e;--ink:#ffeef0;--muted:#9a7d7e;--mint:#7df0ce;--brand:#ff6f86;
  color:var(--ink);background:var(--bg);font:17px/1.7 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  max-width:720px;margin:0 auto;padding:20px 18px 56px;-webkit-text-size-adjust:100%}
.blog *{box-sizing:border-box}
.blog a{color:var(--mint);text-decoration:none}
.blog a:hover{text-decoration:underline}
.blog .mono,.blog time,.blog .meta{font-family:Menlo,ui-monospace,SFMono-Regular,monospace}
.blog .top{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:40px}
.blog .brand{display:flex;align-items:center;gap:6px;color:var(--brand);font:700 19px Menlo,ui-monospace,monospace}
.blog .brand img{width:22px;height:22px}
.blog .top nav{display:flex;gap:16px;font:13px Menlo,ui-monospace,monospace}
.blog .top nav a{color:var(--muted)}
.blog .top nav a:hover,.blog .top nav a[aria-current]{color:var(--ink);text-decoration:none}
.blog .play{color:var(--mint)!important}
.blog .blog-h{font:700 clamp(34px,9vw,48px)/1 Menlo,ui-monospace,monospace;color:var(--brand);
  text-shadow:0 0 22px rgba(255,111,134,.5);margin:0 0 10px;letter-spacing:-.01em}
.blog .lede{color:var(--muted);margin:0 0 30px;font-size:16px}
.blog .list article{padding:22px 0;border-top:1px solid var(--line)}
.blog .list article:last-child{border-bottom:1px solid var(--line)}
.blog .meta{font-size:12px;color:var(--muted);letter-spacing:.04em}
.blog .list h2{font-size:22px;line-height:1.3;margin:6px 0 6px;font-weight:650}
.blog .list h2 a{color:var(--ink)}
.blog .list p{color:var(--muted);margin:0;font-size:16px;line-height:1.55}
.blog .empty{color:var(--muted)}
.blog .crumbs{font:12px Menlo,ui-monospace,monospace;color:var(--muted);margin:0 0 14px}
.blog .crumbs a{color:var(--muted)}
.blog .post h1{font-size:clamp(30px,6.4vw,42px);line-height:1.15;margin:0 0 12px;letter-spacing:-.015em;font-weight:750}
.blog .post .desc{color:#cdb3b6;font-size:19px;line-height:1.5;margin:0 0 14px}
.blog .post .cover{margin:26px 0 8px}
.blog .post .cover img{display:block;width:100%;height:auto;border-radius:12px;border:1px solid var(--line)}
.blog .prose{margin-top:26px}
.blog .prose h2{font-size:25px;line-height:1.25;margin:40px 0 10px;font-weight:700}
.blog .prose h3{font-size:20px;margin:30px 0 8px}
.blog .prose h4{font-size:17px;margin:24px 0 6px}
.blog .prose p,.blog .prose ul,.blog .prose ol{margin:0 0 18px}
.blog .prose li{margin:0 0 6px}
.blog .prose strong{color:#fff}
.blog .prose blockquote{border-left:3px solid var(--brand);margin:0 0 18px;padding:2px 0 2px 16px;color:#e6cfd2}
.blog .prose blockquote p:last-child{margin:0}
.blog .prose code{font:14px Menlo,ui-monospace,monospace;background:var(--panel);border:1px solid var(--line);border-radius:5px;padding:1px 5px}
.blog .prose pre{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:14px 16px;overflow-x:auto;margin:0 0 18px}
.blog .prose pre code{border:0;padding:0;background:none;font-size:13.5px;line-height:1.55}
.blog .prose img{max-width:100%;height:auto;border-radius:10px}
.blog .prose figure{margin:26px 0}
.blog .prose figcaption{color:var(--muted);font-size:14px;margin-top:8px;text-align:center}
.blog .prose .table{overflow-x:auto;margin:0 0 22px;border:1px solid var(--line);border-radius:10px}
.blog .prose table{width:100%;border-collapse:collapse;font-size:15px;line-height:1.45}
.blog .prose th,.blog .prose td{text-align:left;padding:10px 12px;border-bottom:1px solid var(--line);vertical-align:top}
.blog .prose th{font:600 12px Menlo,ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);background:var(--panel)}
.blog .prose tr:last-child td{border-bottom:0}
.blog .prose hr{border:0;border-top:1px solid var(--line);margin:34px 0}
.blog .cta{margin:48px 0 0;padding:18px 20px;border:1px solid var(--line);border-radius:14px;background:var(--panel);
  display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
.blog .cta p{margin:0;font-size:16px}
.blog .cta b{font-family:Menlo,ui-monospace,monospace;color:var(--brand)}
.blog .cta a{background:var(--mint);color:#0d1f1a;font:700 14px Menlo,ui-monospace,monospace;padding:10px 16px;border-radius:10px;white-space:nowrap}
.blog .cta a:hover{text-decoration:none;filter:brightness(1.08)}
.blog footer{margin-top:56px;padding-top:18px;border-top:1px solid var(--line);font:12px/1.9 Menlo,ui-monospace,monospace;color:var(--muted)}
.blog footer .links{display:flex;flex-wrap:wrap;gap:2px 14px}
.blog footer a{color:var(--muted);white-space:nowrap}
.blog footer a:hover{color:var(--ink)}
@media (max-width:480px){.blog{font-size:16.5px}.blog .top{margin-bottom:30px}.blog .top nav{gap:12px}}
`.trim();

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const day = (ms: number) => DATE.format(ms);
const iso = (ms: number) => new Date(ms).toISOString();
const minutes = (words: number) => `${Math.max(1, Math.round(words / 220))} min read`;
const abs = (u: string) => (u.startsWith('/') ? `${ORIGIN}${u}` : u);

function chrome(current: 'blog' | 'post', inner: string): string {
  const foot = NAV.map(([href, label]) => `<a href="${href}">${escHtml(label)}</a>`).join('');
  return `<div class="blog">
<header class="top"><a class="brand" href="/" aria-label="${SITE_NAME} home"><img src="/media/icons/mark-64.png" alt="" width="22" height="22">${SITE_NAME}</a>
<nav><a href="/blog"${current === 'blog' ? ' aria-current="page"' : ''}>blog</a><a href="/stats">stats</a><a class="play" href="/coin-run">play →</a></nav></header>
${inner}
<footer><div>${SITE_NAME} — ${escHtml(TAGLINE.toLowerCase())}</div><div class="links">${foot}<a href="/blog/rss.xml">RSS</a></div></footer>
</div>`;
}

function cta(): string {
  return `<aside class="cta"><p>Trade <b>${escHtml(TOKEN_TEXT)}</b> at <b>${escHtml(LEV_TEXT)}</b> — free, no sign‑in.</p><a href="/coin-run">Trade FREE →</a></aside>`;
}

type Head = { title: string; description: string; url: string; image: string; type: 'website' | 'article'; ld: object[]; noindex?: boolean; extra?: string };

function htmlDoc(h: Head, body: string): string {
  const a = escHtml;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${a(h.title)}</title>
<meta name="description" content="${a(h.description)}">
${h.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${a(h.url)}">`}
<meta name="theme-color" content="#1a0b0a">
<link rel="icon" href="/media/icons/favicon.ico" sizes="any">
<link rel="apple-touch-icon" sizes="180x180" href="/media/icons/icon-180.png">
<link rel="alternate" type="application/rss+xml" title="${SITE_NAME} blog" href="/blog/rss.xml">
<meta property="og:type" content="${h.type}">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:url" content="${a(h.url)}">
<meta property="og:title" content="${a(h.title.replace(/ \| liq\.fun$/, ''))}">
<meta property="og:description" content="${a(h.description)}">
<meta property="og:image" content="${a(h.image)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:site" content="@liq_fun">
<meta name="twitter:title" content="${a(h.title.replace(/ \| liq\.fun$/, ''))}">
<meta name="twitter:description" content="${a(h.description)}">
<meta name="twitter:image" content="${a(h.image)}">
${h.extra ?? ''}${ldScript(h.ld)}
<style>${BLOG_CSS}</style>
</head>
<body>
${body}
</body>
</html>
`;
}

const BLOG_URL = `${ORIGIN}/blog`;
const postUrl = (slug: string) => `${BLOG_URL}/${slug}`;
const crumbs = (items: [string, string][]) => ({
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, item], i) => ({ '@type': 'ListItem', position: i + 1, name, item })),
});

export function renderIndex(posts: Post[]): string {
  const list = posts.length
    ? `<div class="list">${posts.map((p) => `<article>
<time class="meta" datetime="${iso(p.publishedAt!)}">${day(p.publishedAt!)}</time>
<h2><a href="/blog/${p.slug}">${escHtml(p.title)}</a></h2>
<p>${escHtml(p.description)}</p>
</article>`).join('\n')}</div>`
    : '<p class="empty">The first post is on its way.</p>';
  const body = chrome('blog', `<main>
<h1 class="blog-h">blog</h1>
<p class="lede">${escHtml(BLOG_DESC)}</p>
${list}
${cta()}
</main>`);
  return htmlDoc({
    title: BLOG_TITLE,
    description: BLOG_DESC,
    url: BLOG_URL,
    image: OG_IMAGE,
    type: 'website',
    ld: [
      {
        '@context': 'https://schema.org',
        '@type': 'Blog',
        name: `${SITE_NAME} blog`,
        url: BLOG_URL,
        description: BLOG_DESC,
        publisher: ORG,
        blogPost: posts.slice(0, 50).map((p) => ({
          '@type': 'BlogPosting', headline: p.title, url: postUrl(p.slug), datePublished: iso(p.publishedAt!), description: p.description,
        })),
      },
      crumbs([[SITE_NAME, `${ORIGIN}/`], ['Blog', BLOG_URL]]),
    ],
  }, body);
}

/** The article itself, also what the admin's preview shows. */
export function renderPostBody(p: Pick<Post, 'title' | 'description' | 'body' | 'cover' | 'publishedAt' | 'updatedAt'>): { html: string; words: number } {
  const md = markdown(p.body);
  const at = p.publishedAt ?? p.updatedAt;
  const html = `<main><article class="post">
<p class="crumbs"><a href="/blog">blog</a> /</p>
<h1>${escHtml(p.title)}</h1>
<p class="desc">${escHtml(p.description)}</p>
<p class="meta"><time datetime="${iso(at)}">${day(at)}</time> · ${minutes(md.words)}</p>
${p.cover && safeUrl(p.cover) ? `<figure class="cover"><img src="${escHtml(p.cover)}" alt="${escHtml(p.title)}"></figure>` : ''}
<div class="prose">
${md.html}
</div>
${cta()}
</article></main>`;
  return { html, words: md.words };
}

export function renderPost(p: Post): string {
  const { html, words } = renderPostBody(p);
  const url = postUrl(p.slug);
  const image = p.cover ? abs(p.cover) : OG_IMAGE;
  return htmlDoc({
    title: p.title,
    description: p.description,
    url,
    image,
    type: 'article',
    extra: `<meta property="article:published_time" content="${iso(p.publishedAt!)}">\n<meta property="article:modified_time" content="${iso(p.updatedAt)}">\n`,
    ld: [
      {
        '@context': 'https://schema.org',
        '@type': 'BlogPosting',
        headline: p.title,
        description: p.description,
        image: [image],
        datePublished: iso(p.publishedAt!),
        dateModified: iso(Math.max(p.updatedAt, p.publishedAt!)),
        author: ORG,
        publisher: ORG,
        mainEntityOfPage: { '@type': 'WebPage', '@id': url },
        url,
        inLanguage: 'en',
        wordCount: words,
      },
      crumbs([[SITE_NAME, `${ORIGIN}/`], ['Blog', BLOG_URL], [p.title, url]]),
    ],
  }, chrome('post', html));
}

export function renderMissing(): string {
  return htmlDoc({
    title: `Not found`,
    description: 'No post at this address.',
    url: BLOG_URL,
    image: OG_IMAGE,
    type: 'website',
    ld: [],
    noindex: true,
  }, chrome('post', '<main><h1 class="blog-h">404</h1><p class="lede">No post at this address. <a href="/blog">All posts →</a></p></main>'));
}

/* --------------------------------------------------- Sitemap, feed, llms.txt */

const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);

export function sitemap(posts: Post[]): string {
  const newest = posts.reduce((m, p) => Math.max(m, p.updatedAt, p.publishedAt ?? 0), 0);
  const urls: [string, number | null][] = [
    ...SEO_PAGES.filter((p) => p.index).map((p) => [pageUrl(p.path), null] as [string, null]),
    [BLOG_URL, newest || null],
    ...posts.map((p) => [postUrl(p.slug), Math.max(p.updatedAt, p.publishedAt ?? 0)] as [string, number]),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(([loc, mod]) => `<url><loc>${xml(loc)}</loc>${mod ? `<lastmod>${iso(mod)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`;
}

export function rss(posts: Post[]): string {
  const items = posts.slice(0, 50).map((p) => `<item>
<title>${xml(p.title)}</title>
<link>${postUrl(p.slug)}</link>
<guid isPermaLink="true">${postUrl(p.slug)}</guid>
<pubDate>${new Date(p.publishedAt!).toUTCString()}</pubDate>
<description>${xml(p.description)}</description>
</item>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${SITE_NAME} blog</title>
<link>${BLOG_URL}</link>
<description>${xml(BLOG_DESC)}</description>
<language>en</language>
<atom:link href="${BLOG_URL}/rss.xml" rel="self" type="application/rss+xml"/>
${items}
</channel>
</rss>
`;
}

export const llms = (posts: Post[]) => llmsText(posts);

/* ------------------------------------------------------------------ Routing */

export type SiteReply = { status: number; type: string; body: string; location?: string };

const TYPES = { html: 'text/html; charset=utf-8', xml: 'application/xml; charset=utf-8', rss: 'application/rss+xml; charset=utf-8', text: 'text/plain; charset=utf-8' };

/**
 * `/site/<path>` on the relay is what `liq.fun/<path>` shows: the blog, its
 * feed, the sitemap and `llms.txt`. Answers are kept until a post is saved,
 * except a miss, so a crawler walking made-up addresses cannot grow the cache.
 */
export function siteRouter(blog: Blog) {
  const cache = new Map<string, SiteReply>();
  // A post dated in the future appears by itself, so nothing is kept longer
  // than a minute even when nothing was saved.
  let born = Date.now();
  const answer = (path: string): SiteReply => {
    const posts = () => blog.published();
    if (path === '/blog' || path === '/blog/index.html') return { status: 200, type: TYPES.html, body: renderIndex(posts()) };
    if (path === '/blog/rss.xml') return { status: 200, type: TYPES.rss, body: rss(posts()) };
    if (path === '/sitemap.xml') return { status: 200, type: TYPES.xml, body: sitemap(posts()) };
    if (path === '/llms.txt') return { status: 200, type: TYPES.text, body: llms(posts()) };
    if (path.endsWith('/') && path.length > 1) return { status: 301, type: TYPES.text, body: '', location: path.replace(/\/+$/, '') };
    const m = /^\/blog\/([^/]+)$/.exec(path);
    if (m) {
      const slug = decodeURIComponent(m[1]!);
      if (slug !== slug.toLowerCase() && SLUG.test(slug.toLowerCase())) return { status: 301, type: TYPES.text, body: '', location: `/blog/${slug.toLowerCase()}` };
      const p = SLUG.test(slug) ? blog.find(slug) : null;
      if (p) return { status: 200, type: TYPES.html, body: renderPost(p) };
    }
    return { status: 404, type: TYPES.html, body: renderMissing() };
  };
  return {
    get(path: string): SiteReply {
      if (Date.now() - born > 60_000) { cache.clear(); born = Date.now(); }
      const hit = cache.get(path);
      if (hit) return hit;
      let r: SiteReply;
      try { r = answer(path); } catch { r = { status: 404, type: TYPES.html, body: renderMissing() }; }
      if (r.status === 200) cache.set(path, r);
      return r;
    },
    clear() { cache.clear(); born = Date.now(); },
  };
}
