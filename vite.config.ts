import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { ORIGIN, SEO_PAGES, prerender, seoHead, type SeoPage } from './src/seo.ts';

/**
 * Sound samples live in media/ and recorded tapes in data/. In dev Vite serves
 * both from the project root; a build copies media into dist so the audio
 * works.
 *
 * **Tapes are not shipped by default.** They are 5.1 MB against a 200 KB
 * bundle, and no player ever loads them: they exist for `?replay=`, which is
 * a development escape hatch and a test fixture, not something offered on the
 * title screen. `TAPES=1 npm run build` puts them back for a build that needs
 * to replay.
 */
/**
 * One page's HTML from the built shell: its own head between the `seo`
 * markers and its own words inside `#root` (see `src/seo.ts`). Throws when a
 * marker is missing — a replacement that silently matches nothing ships the
 * home page's title under every path, which is the bug this replaced.
 */
function withSeo(html: string, page: SeoPage): string {
  const swap = (from: RegExp, to: string) => {
    if (!from.test(html)) throw new Error(`seo: no ${from} in index.html`);
    html = html.replace(from, () => to);
  };
  swap(/<!-- seo(?::start -->[\s\S]*?<!-- seo:end)? -->/, seoHead(page));
  swap(/<!-- pre(?::start -->[\s\S]*?<!-- pre:end)? -->/, `<!-- pre:start -->${prerender(page)}<!-- pre:end -->`);
  return html;
}

function staticAssets({ tapes }: { tapes: boolean }) {
  return {
    name: 'copy-static-assets',
    // The home page's head, in development and in the build alike.
    transformIndexHtml(html: string) {
      return withSeo(html, SEO_PAGES.find((p) => p.path === '')!);
    },
    closeBundle() {
      if (tapes && existsSync('data')) {
        mkdirSync('dist/data', { recursive: true });
        cpSync('data', 'dist/data', {
          recursive: true,
          filter: (src) => src === 'data' || /^data\/(?:compare-mid|legacy-mid|lit)$/.test(src)
            || /^data\/(?:compare-mid\/|legacy-mid\/|lit\/)?(?:index|[a-z]+-(?:calm|normal|volatile)-[\d-]+)\.json$/.test(src),
        });
      }
      if (existsSync('media')) {
        mkdirSync('dist/media', { recursive: true });
        // media/clips holds the videos for X and YouTube (gitignored, up to 50 MB each) — never part of the site, and
        // Pages refuses any file over 25 MiB. And nothing unpublished goes out with the site (18 Nov 2026: a post's
        // draft text turned up on liq.fun): no `drafts` folder anywhere (media/social/drafts, media/blog/drafts), no
        // cartoon material (media/cartoon), and of media/social only the link card and the X profile pictures — the
        // post images, the queue, what was posted and the brands' data are for X, not for the site.
        const PUBLIC_SOCIAL = new Set(['og-1200x630.png', 'x-banner-1500x500.png', 'x-avatar-400.png']);
        cpSync('media', 'dist/media', {
          recursive: true,
          filter: (src) => {
            const p = src.replace(/\\/g, '/');
            if (p.startsWith('media/clips') || p.startsWith('media/cartoon') || /(^|\/)drafts(\/|$)/.test(p)) return false;
            if (p.startsWith('media/social/')) return PUBLIC_SOCIAL.has(p.slice('media/social/'.length));
            return true;
          },
        });
      }
      /*
       * The SPA fallback, which the game did not need until the modes became
       * paths. Cloudflare Pages serves a real file when one matches and falls
       * through to this otherwise, so `/coin-run` and `/leaderboard` reach the
       * app instead of a 404 — and `/media/...` is still the file.
       *
       * Without it a pasted link to a mode is a dead page, which is exactly
       * what pretty URLs are for.
       */
      {
        /*
         * `/assets/*` 404s instead of falling through, and that rule was
         * bought with an outage.
         *
         * Pages applies `_redirects` only when no static file matches, so a
         * single `/*` catch-all turns a **missing chunk** into index.html with
         * `content-type: text/html` — which a module script cannot be, so the
         * page renders nothing at all and the console blames MIME types. That
         * is what a deploy's propagation window looked like on 3 Sep 2026: a
         * blank site for a minute or two, and a symptom pointing at the wrong
         * thing entirely.
         *
         * A 404 on a chunk is the honest answer. The app still recovers the
         * same way — the next load fetches the current index — but the failure
         * says what it is instead of arriving as an empty page.
         */
        /*
         * **The `/assets/* … 404` line never worked** — found 17 Oct 2026,
         * from a report of a black page right after a deploy. Pages accepts
         * only redirect statuses and 200 in `_redirects`, so the line was
         * dropped and a missing chunk still came back as index.html with a
         * 200, which the zone then let browsers keep for four hours: one
         * unlucky load inside a deploy's propagation window was a black page
         * until the cache ran out.
         *
         * So there is no catch-all any more. Each of the app's own paths is a
         * copy of index.html under its name — `free-run.html` is served at
         * `/free-run` (a rewrite to `/index.html` was tried and Pages answers
         * it with a 308 to `/`) — and `404.html` exists, which turns Pages' SPA
         * mode off: any other path, a missing chunk included, is a real 404
         * that no script can mistake for code. The 404 page sends a lost
         * navigation home. A path added to the app has to be added here.
         */
        /*
         * The paths are `SEO_PAGES` in `src/seo.ts` since 19 Oct 2026, and
         * each copy carries its own title, description, canonical and words.
         */
        const shell = readFileSync('dist/index.html', 'utf8');
        for (const p of SEO_PAGES) {
          if (p.path) writeFileSync(`dist/${p.path}.html`, withSeo(shell, p));
        }
        // The game prototypes, in their test builds only, and kept out of indexes.
        if (process.env.VITE_TRENCHES === '1' || process.env.VITE_MARGINCALL === '1') {
          // The rigged figure both games' characters wear (Quaternius, CC0); see src/margincall/man.ts.
          cpSync('src/margincall/models', 'dist/games/models', { recursive: true });
        }
        // Either switch builds LIQ ARENA, and that is both modes.
        const arena = process.env.VITE_TRENCHES === '1' || process.env.VITE_MARGINCALL === '1';
        if (arena) {
          writeFileSync('dist/trenches.html', withSeo(shell, {
            path: 'trenches', index: false, title: 'Trenches · LIQ ARENA', h1: 'Trenches',
            description: 'A liq.fun prototype: a first-person deathmatch of nine in suits, where every kill is a liquidation.',
            blocks: [],
          }));
        }
        if (arena) {
          writeFileSync('dist/margin-call.html', withSeo(shell, {
            path: 'margin-call', index: false, title: 'Longs vs Shorts · LIQ ARENA', h1: 'Longs vs Shorts',
            description: 'A liq.fun prototype: LONGS against SHORTS, five a side at a crypto conference, where every kill is a liquidation.',
            blocks: [],
          }));
        }
        /*
         * Every crawler is welcome, AI ones by name — the point of the GEO half
         * of the audit is to be read and quoted. `/sitemap.xml` and
         * `/llms.txt` are not files: a Pages Function asks the relay for them
         * (`functions/`), since they list the blog's posts.
         */
        writeFileSync('dist/robots.txt', [
          'User-agent: *',
          'Allow: /',
          '',
          ...['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'PerplexityBot', 'Google-Extended', 'Applebot-Extended']
            .flatMap((b) => [`User-agent: ${b}`, 'Allow: /', '']),
          `Sitemap: ${ORIGIN}/sitemap.xml`,
          '',
        ].join('\n'));
        writeFileSync('dist/404.html', [
          '<!doctype html><html><head><meta charset="utf-8"><title>liq.fun</title>',
          '<meta name="viewport" content="width=device-width,initial-scale=1">',
          '<meta http-equiv="refresh" content="0;url=/"></head>',
          '<body style="background:#1a0b0a;color:#e7d6d6;font-family:Menlo,monospace">',
          '<p style="padding:24px">Not here. <a style="color:#7df0ce" href="/">Back to liq.fun</a></p></body></html>',
          '',
        ].join('\n'));
        /*
         * Security headers for Cloudflare Pages — 13 Oct 2026, from the audit,
         * which found only `nosniff` and a referrer policy. Enforced now:
         * no framing (the trade and deposit screens could be clickjacked),
         * HSTS, and no camera/microphone/location. The content security policy
         * ships report-only first: wallet extensions inject scripts into the
         * page, and a policy that blocked Phantom would block sign-in. Once a
         * sign-in, a deposit and a trade run with no violations in the
         * console, the `-Report-Only` comes off.
         */
        const env = loadEnv('production', process.cwd(), 'VITE_');
        const supabase = (() => { try { return new URL(env.VITE_SUPABASE_URL ?? '').origin; } catch { return ''; } })();
        const relay = (() => { try { return new URL(env.VITE_RELAY_URL ?? 'wss://relay.liq.fun').host; } catch { return 'relay.liq.fun'; } })();
        const csp = [
          "default-src 'self'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob: https:",
          "font-src 'self'",
          `connect-src 'self' https://${relay} wss://${relay} ${supabase} wss://relay.walletconnect.org wss://relay.walletconnect.com https://*.walletconnect.org https://*.walletconnect.com https://api.web3modal.org`,
          'frame-src https://verify.walletconnect.org https://verify.walletconnect.com',
          "frame-ancestors 'none'",
          "base-uri 'none'",
          "form-action 'self'",
          "object-src 'none'",
        ].join('; ');
        writeFileSync('dist/_headers', [
          '/*',
          '  X-Frame-Options: DENY',
          '  Strict-Transport-Security: max-age=31536000; includeSubDomains',
          '  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()',
          '  Referrer-Policy: strict-origin-when-cross-origin',
          '  X-Content-Type-Options: nosniff',
          `  Content-Security-Policy-Report-Only: ${csp}`,
          '',
        ].join('\n'));
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), staticAssets({ tapes: process.env.TAPES === '1' })],
  // Whether this build carries LIQ ARENA — read by the public copy (`src/arenaLive.ts`).
  define: { __ARENA__: JSON.stringify(process.env.VITE_TRENCHES === '1' || process.env.VITE_MARGINCALL === '1') },
  server: {
    port: 5173,
    /*
     * The blog, the sitemap, llms.txt and shared cards are the relay's; in
     * production a Pages Function asks for them (`functions/`), here this does.
     */
    proxy: Object.fromEntries(['/blog', '/sitemap.xml', '/llms.txt', '^/s/'].map((p) => [p, {
      target: process.env.RELAY_HTTP ?? 'http://localhost:8787',
      rewrite: (path: string) => `/site${path.split('?')[0]}`,
      headers: { 'x-liq-proxy': '1' },
    }])),
  },
  build: {
    rollupOptions: {
      output: {
        /*
         * The `-2` renamed every file once, on 17 Oct 2026: a browser that had
         * cached index.html under a script's name during a deploy keeps it for
         * four hours, and a new name is the only thing that reaches past that.
         * Bump it if that ever has to be done again.
         */
        entryFileNames: 'assets/[name]-[hash]-2.js',
        chunkFileNames: 'assets/[name]-[hash]-2.js',
        assetFileNames: 'assets/[name]-[hash]-2[extname]',
      },
    },
  },
});
