/**
 * The Pages Functions behind `liq.fun/blog`, `/sitemap.xml`, `/llms.txt` and
 * the shared cards at `/s/`
 * — 19 Oct 2026.
 *
 * The site is static files on Cloudflare Pages; the blog's posts live in the
 * relay's database and are rendered there (`server/blog.ts`). Pages cannot
 * proxy to another host from `_redirects`, so these few paths run a Function
 * that asks the relay for `/site<path>` and hands the answer back under the
 * main domain, which is where a page has to live to be ranked as liq.fun's.
 * Everything else on the site stays a static file and never invokes one.
 *
 * Plain JavaScript, no dependency: Wrangler bundles it with the Functions.
 */
const RELAY = 'https://relay.liq.fun';
const PASS = ['content-type', 'cache-control', 'location', 'content-security-policy', 'x-content-type-options'];

const unavailable = () => new Response(
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
  + '<meta name="robots" content="noindex"><title>liq.fun</title>'
  + '<body style="background:#0a0607;color:#ffeef0;font:16px/1.6 system-ui,sans-serif;padding:32px">'
  + '<p>The blog is not answering right now — try again in a minute. <a style="color:#7df0ce" href="/">liq.fun</a></p>',
  // 503 with a retry, so a crawler comes back rather than dropping the page.
  { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '120', 'cache-control': 'no-store' } },
);

export async function proxy({ request, env }) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const path = new URL(request.url).pathname;
  const origin = (env && env.RELAY_ORIGIN) || RELAY;
  let r;
  try {
    r = await fetch(`${origin}/site${path}`, {
      method: request.method,
      redirect: 'manual',
      // The relay leaves `noindex` off only for requests marked as ours.
      headers: { 'x-liq-proxy': '1', 'x-liq-origin': new URL(request.url).origin },
      cf: { cacheTtl: 30, cacheEverything: true },
    });
  } catch {
    return unavailable();
  }
  if (r.status >= 500 || r.status === 429) return unavailable();
  const headers = new Headers();
  for (const k of PASS) {
    const v = r.headers.get(k);
    if (v) headers.set(k, v);
  }
  headers.set('x-frame-options', 'DENY');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  return new Response(request.method === 'HEAD' ? null : r.body, { status: r.status, headers });
}
