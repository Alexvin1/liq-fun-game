import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { checkPost, markdown, openBlog, renderPost, siteRouter, sitemap, type PostInput } from '../server/blog.ts';
import { SEO_PAGES } from '../src/seo.ts';

const post = (over: Partial<PostInput> = {}): PostInput => ({
  slug: 'what-is-a-flash-perp', title: 'What is a flash perp?', description: 'Perps that last seconds.',
  body: '## Why\n\nBecause.', published: true, ...over,
});

test('markdown never passes raw HTML or a script address through', () => {
  const { html } = markdown('<script>alert(1)</script>\n\n[x](javascript:alert(1)) ![y](data:image/png;base64,AA) <img src=x onerror=alert(1)>');
  assert.ok(!html.includes('<script'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!/href="javascript/i.test(html));
  assert.ok(!/src="data:/i.test(html));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('markdown: headings start at h2 with ids, lists, quotes, code, links and figures', () => {
  const { html, headings, words } = markdown([
    '# Top', '## Top', 'Some **bold**, *it*, `x*y*z` and [a link](https://example.com "t") and [home](/about).',
    '', '- one', '- two', '', '1. first', '2. second', '', '> quoted', '', '```ts', 'const a = 1 < 2;', '```',
    '', '![alt text](https://liq.fun/a.png "A caption")', '', '---',
  ].join('\n'));
  assert.deepEqual(headings.map((h) => [h.level, h.id]), [[2, 'top'], [2, 'top-2']]);
  assert.ok(html.includes('<strong>bold</strong>') && html.includes('<em>it</em>'));
  assert.ok(html.includes('<code>x*y*z</code>'), 'emphasis does not reach inside code');
  assert.ok(html.includes('<a href="https://example.com" title="t" target="_blank" rel="noopener">a link</a>'));
  assert.ok(html.includes('<a href="/about">home</a>'), 'an internal link stays in the tab');
  assert.ok(html.includes('<ul><li>one</li><li>two</li></ul>') && html.includes('<ol><li>first</li><li>second</li></ol>'));
  assert.ok(html.includes('<blockquote><p>quoted</p></blockquote>'));
  assert.ok(html.includes('<pre><code class="language-ts">const a = 1 &lt; 2;</code></pre>'));
  assert.ok(html.includes('<figure><img src="https://liq.fun/a.png" alt="alt text"') && html.includes('<figcaption>A caption</figcaption>'));
  assert.ok(html.includes('<hr>'));
  assert.ok(words > 10);
});

test('markdown tables: a header, a rule and rows, cells rendered inline', () => {
  const { html } = markdown('| | regular | **flash** |\n|---|---|---|\n| leverage | 50x | 10,000x |\n| a <b> | x |');
  assert.ok(html.includes('<th><strong>flash</strong></th>'));
  assert.ok(html.includes('<td>leverage</td><td>50x</td><td>10,000x</td>'));
  assert.ok(html.includes('<td>a &lt;b&gt;</td><td>x</td><td></td>'), 'a short row is padded and still escaped');
  assert.ok(!markdown('| not | a table |').html.includes('<table'), 'no rule, no table');
});

test('a post is checked before it is stored', () => {
  assert.equal(checkPost(post()).ok, true);
  assert.equal(checkPost(post({ slug: 'Bad Slug' })).ok, false);
  assert.equal(checkPost(post({ slug: 'a--b' })).ok, false);
  assert.equal(checkPost(post({ title: '' })).ok, false);
  assert.equal(checkPost(post({ description: '' })).ok, false);
  assert.equal(checkPost(post({ cover: 'javascript:alert(1)' })).ok, false);
  assert.equal(checkPost(post({ cover: '/media/social/og-1200x630.png' })).ok, true);
});

test('drafts and future dates are not public; slugs are unique; the date is kept across edits', () => {
  let t = 1_000_000;
  const b = openBlog(new DatabaseSync(':memory:'), () => t);
  const a = b.save(post());
  assert.ok(a.ok);
  const d = b.save(post({ slug: 'draft', published: false }));
  assert.ok(d.ok);
  b.save(post({ slug: 'later', publishedAt: t + 10_000 }));
  assert.deepEqual(b.published().map((p) => p.slug), ['what-is-a-flash-perp']);
  assert.equal(b.find('draft'), null);
  assert.equal(b.find('later'), null);
  assert.equal(b.save(post({ title: 'dup' })).ok, false, 'a second post cannot take the slug');
  t += 5_000;
  const edited = b.save({ ...post({ title: 'Edited' }), id: a.ok ? a.post.id : 0 });
  assert.ok(edited.ok && edited.post.publishedAt === 1_000_000 && edited.post.updatedAt === t);
  t += 10_000;
  assert.equal(b.published().length, 2, 'a post dated in the future appears when its time comes');
});

test('the site serves posts, hides drafts, and lists only public pages in the sitemap', () => {
  const b = openBlog(new DatabaseSync(':memory:'));
  b.save(post());
  b.save(post({ slug: 'secret', published: false }));
  const site = siteRouter(b);
  assert.equal(site.get('/blog').status, 200);
  assert.equal(site.get('/blog/what-is-a-flash-perp').status, 200);
  assert.equal(site.get('/blog/secret').status, 404);
  assert.equal(site.get('/blog/nope').status, 404);
  assert.equal(site.get('/blog/%E0%A4%A').status, 404, 'a malformed address is a miss, not a crash');
  assert.deepEqual([site.get('/blog/').status, site.get('/blog/').location], [301, '/blog']);
  assert.deepEqual([site.get('/blog/What-Is-A-Flash-Perp').status, site.get('/blog/What-Is-A-Flash-Perp').location], [301, '/blog/what-is-a-flash-perp']);
  const map = site.get('/sitemap.xml').body;
  assert.ok(map.includes('<loc>https://liq.fun/blog/what-is-a-flash-perp</loc>'));
  assert.ok(!map.includes('secret'));
  assert.ok(!map.includes('free-play'), 'an alias is not listed');
  for (const p of SEO_PAGES.filter((x) => x.index)) assert.ok(map.includes(`<loc>https://liq.fun/${p.path}</loc>`), p.path);
  assert.ok(site.get('/llms.txt').body.includes('https://liq.fun/blog/what-is-a-flash-perp'));
  assert.ok(site.get('/blog/rss.xml').body.includes('<guid isPermaLink="true">https://liq.fun/blog/what-is-a-flash-perp</guid>'));
});

test('a post page carries its canonical, card and BlogPosting data, and no script', () => {
  const b = openBlog(new DatabaseSync(':memory:'));
  const r = b.save(post({ title: 'A </script> title' }));
  assert.ok(r.ok);
  const html = renderPost(r.post);
  assert.ok(html.includes('<link rel="canonical" href="https://liq.fun/blog/what-is-a-flash-perp">'));
  assert.ok(html.includes('"@type":"BlogPosting"'));
  assert.ok(html.includes('<meta property="og:type" content="article">'));
  // The only script elements are data, and the title cannot close them.
  assert.equal((html.match(/<script/g) ?? []).length, (html.match(/<script type="application\/ld\+json">/g) ?? []).length);
  assert.ok(!html.includes('A </script> title"'));
  assert.equal(sitemap([]).includes('<loc>https://liq.fun/blog</loc>'), true);
});

test('a shared card is a 1200x630 JPEG and nothing else, and its page carries it as the preview', async () => {
  const { isCardJpeg, openShares, sharePage } = await import('../server/share.ts');
  // SOI, an APP0 segment, then a baseline SOF0 carrying height and width.
  const jpg = (w: number, h: number) => {
    const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]);
    const sof = Buffer.alloc(19);
    sof.writeUInt16BE(0xffc0, 0); sof.writeUInt16BE(17, 2); sof[4] = 8; sof.writeUInt16BE(h, 5); sof.writeUInt16BE(w, 7);
    return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.alloc(20)]);
  };
  assert.equal(isCardJpeg(jpg(1200, 630)), true);
  assert.equal(isCardJpeg(jpg(1080, 1080)), false);
  assert.equal(isCardJpeg(Buffer.from('<svg onload=alert(1)>')), false);
  const sh = openShares(new DatabaseSync(':memory:'));
  const id = sh.save(jpg(1200, 630), 'ABCDEFGH', '1.4s');
  assert.ok(id && /^[A-Za-z0-9]{10}$/.test(id));
  assert.equal(sh.save(jpg(10, 10), null, null), null);
  const got = sh.get(id!)!;
  assert.equal(got.invite, 'ABCDEFGH');
  assert.equal(sh.save(jpg(1200, 630), 'bad code', '<b>')!.length, 10, 'a bad invite or label is dropped, not stored');
  const page = sharePage('https://liq.fun', id!, got);
  assert.ok(page.includes(`<meta name="twitter:image" content="https://liq.fun/s/${id}.jpg">`));
  assert.ok(page.includes('url=/?invite=ABCDEFGH'));
  assert.ok(page.includes('Liquidated in 1.4s on liq.fun'));
  assert.ok(!page.includes('<script'));
  assert.ok(sharePage('https://liq.fun', id!, got, 'https://relay.liq.fun/site/s').includes(`content="https://relay.liq.fun/site/s/${id}.jpg"`),
    'the picture can come from the relay, past the proxy');
  const earned = sh.get(sh.save(jpg(1200, 630), null, '0.6s', '2000')!)!;
  assert.ok(sharePage('https://liq.fun', 'x', earned).includes('Liquidated in 0.6s but earned 2,000 $LIQ'));
  assert.equal(sh.get(sh.save(jpg(1200, 630), null, '0.6s', '-5')!)!.liq, null, 'a nonsense amount is dropped');
  const won = sh.get(sh.save(jpg(1200, 630), null, '14s', null, '4.3x')!)!;
  assert.ok(sharePage('https://liq.fun', 'x', won).includes('<title>4.3x in 14s on liq.fun</title>'), 'a win names its multiple');
  assert.equal(sh.get(sh.save(jpg(1200, 630), null, '14s', null, '<b>x')!)!.mult, null, 'a bad multiple is dropped');
});
