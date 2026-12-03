import { ARENA_COIN, CANDLES, LIQ_PER_USDC, LIQ_SUPPLY, MATCH, MONEY, UPDOWN } from './engine/config.ts';
import { ARENA_LIVE } from './arenaLive.ts';

/** How the arena mints, where the build carries it (2 Nov 2026). */
/** How CANDLES mints, beside PERPS' rate (3 Nov 2026). */
const CANDLES_FACT = `, ${UPDOWN.LIQ_PER_LOST_USDC} per dollar of a staked UP/DOWN trade lost, and ${CANDLES.LIQ_BY_MISS.join(', ').replace(/, (\d+)$/, ' or $1')} per dollar of a staked CANDLES game liquidated on its first, second or third candle`;
const UD_PAY = `${UPDOWN.PAYOUT.toFixed(2)}x`;
const UD_WIN = `${UPDOWN.WINDOWS_S[0]} to ${UPDOWN.WINDOWS_S[UPDOWN.WINDOWS_S.length - 1]} seconds`;
const ARENA_FACT = ARENA_LIVE ? ` and by kills in LIQ ARENA's Coin run ($${ARENA_COIN.ENTRY_USDC} a match, ${ARENA_COIN.LIQ_KILL} LIQ a kill, ${ARENA_COIN.LIQ_ASSIST} an assist)` : '';
import { leverageText, shownLeverage } from './engine/fees.ts';
import { DEFAULT_COIN } from './feed/hyperliquid.ts';
import { ABOUT, PRIVACY, TERMS, type Block } from './pageCopy.ts';
import { TOURNEY, X_URL, coinsLabel } from './tourney.ts';
import { EARN } from './earn.ts';

/**
 * What search engines and AI crawlers are told — 19 Oct 2026, from the SEO and
 * GEO audit.
 *
 * The app is drawn by script, and most of what reads the web does not run
 * one: GPTBot, ClaudeBot, PerplexityBot and the link-card scrapers read the
 * HTML as it arrives. Until this file every path was the same empty shell
 * under one title, one description and a canonical pointing at the root, so
 * to them liq.fun was eleven copies of nothing. Now each path's HTML carries
 * its own title, description and canonical, structured data, and the page's
 * own words — written by the build (`vite.config.ts`) from here.
 *
 * Plain TypeScript with no React and no `import.meta.env`: the build reads it,
 * and so does the relay, for the sitemap and `llms.txt` (`server/blog.ts`).
 * Every figure comes from the config, as the pages' own do, so a crawler is
 * never told about a game the engine no longer plays.
 */

export const ORIGIN = 'https://liq.fun';
export const SITE_NAME = 'liq.fun';
/**
 * The home page's positioning — `The Liquidation Arena` since 16 Nov 2026, on the owner's call: a place, as pump.fun's
 * launchpad is, whose first word leads back to the name. Before it `#1 PvP Trading Platform` since 15 Nov 2026, once the title
 * offered only TOURNEY and FILL & GO. Before it, `#1 Liquidation Platform` since 2 Nov 2026, on
 * the owner's call, once LIQ ARENA joined FLASH PERPS: both are about
 * liquidation, and every liquidation mints $LIQ. It was `#1 Flash Perps
 * Platform` from 19 Oct; FLASH PERPS stays the trading product's own name.
 */
export const TAGLINE = 'The Liquidation Arena';
/**
 * The link card: 1200x630, the shape every scraper wants (the 3:1 X header it
 * replaces was cropped by most). Versioned, since a card is cached by URL on
 * somebody else's servers — bump `v` whenever the image is redrawn.
 */
export const OG_IMAGE = `${ORIGIN}/media/social/og-1200x630.png?v=20261116`;
export const LOGO = `${ORIGIN}/media/icons/icon-512.png`;

const FEES = MONEY.FEES!;
const LEVS = (MONEY.LEVERAGE_CHOICES ?? []).map((l) => shownLeverage(l, FEES));
const LEV = leverageText(LEVS.length ? Math.max(...LEVS) : 10000);
const [STAKE_LO, STAKE_HI] = MONEY.STAKE_RANGE ?? [1, 100];
const TOKEN = `$${DEFAULT_COIN}`;
const pct = (x: number) => `${+(x * 100).toFixed(1)}%`;
/** The shown leverage and the market, for the blog's call to action. */
export const LEV_TEXT = LEV;
export const TOKEN_TEXT = TOKEN;

/** The figures a model is most likely to be asked for, each one sentence. */
export const FACTS: string[] = [
  `liq.fun is the liquidation arena: players trade the live price of ${TOKEN} at ${leverageText(MATCH.LADDER[0]!)} to ${leverageText(MATCH.LADDER[MATCH.LADDER.length - 1]!)} against a room of other traders, and the best balance at the bell wins.`,
  `TOURNEY starts every hour for a $${MATCH.ENTRY_USD} entry: ${MATCH.GROUP_ROUNDS} rounds in rooms of ${MATCH.ROOM}, a playoff, and a final of ${MATCH.FINAL_SIZE} whose first ${MATCH.PRIZE_SPLIT.length} share the prize; the prize is the entries less ${pct(MATCH.FILL_FEE)}, never less than $${MATCH.PRIZE_USD.toLocaleString('en-US')}.`,
  `FILL & GO is a room of ${MATCH.FILL_SIZE} that starts when full — FREE, or ${MATCH.FILL_ENTRIES.filter((e) => e > 0).map((e) => `$${e}`).join(', ')} to enter — and the best balance after ${MATCH.GROUP_ROUNDS} rounds takes the entries less ${pct(MATCH.FILL_FEE)}.`,
  `In a match everyone starts on $${MATCH.BANK.toLocaleString('en-US')} of match money; leverage climbs from ${leverageText(MATCH.LADDER[0]!)} in round one to ${leverageText(MATCH.LADDER[MATCH.LADDER.length - 1]!)}.`,
  `Entries and prizes are USDC on Solana, on the player's balance; withdrawals go only to the wallet the player signed in with.`,
  `LIQ is the liquidation coin: a player who goes broke in a paid match gets ${MATCH.LIQ_PER_ENTRY_USD} LIQ for every dollar of their entry, capped at ${LIQ_SUPPLY.toLocaleString('en-US')} in all. It has not launched as a token.`,
];

export type Faq = { q: string; a: string };

/**
 * Questions people ask an assistant about a product like this, answered in
 * the product's own terms. On the home page as visible text and as
 * `FAQPage` data, and in `llms.txt` — the form AI answers quote most.
 */
export const FAQ: Faq[] = [
  { q: 'What is liq.fun?', a: `liq.fun is the liquidation arena. You trade the live price of ${TOKEN} at ${leverageText(MATCH.LADDER[0]!)} to ${leverageText(MATCH.LADDER[MATCH.LADDER.length - 1]!)} against a room of other traders, and the best balance at the bell wins: TOURNEY every hour, or FILL & GO, a room of ${MATCH.FILL_SIZE} that starts when full.` },
  { q: 'How does a match work?', a: `Everyone starts on $${MATCH.BANK.toLocaleString('en-US')} of match money and trades the same price on the same clock, one position at a time, long or short. Rounds last a minute and the leverage climbs from ${leverageText(MATCH.LADDER[0]!)} to ${leverageText(MATCH.LADDER[MATCH.LADDER.length - 1]!)}. Go broke and your match is over.` },
  { q: 'What is TOURNEY?', a: `A tournament every hour for a $${MATCH.ENTRY_USD} entry: ${MATCH.GROUP_ROUNDS} rounds in rooms of ${MATCH.ROOM}, a playoff where the top half of every room goes through, and a final of ${MATCH.FINAL_SIZE}. The first ${MATCH.PRIZE_SPLIT.length} share the prize, which is the entries less ${pct(MATCH.FILL_FEE)} and never less than $${MATCH.PRIZE_USD.toLocaleString('en-US')}.` },
  { q: 'What is FILL & GO?', a: `A room of ${MATCH.FILL_SIZE} that starts the moment it is full: FREE, or ${MATCH.FILL_ENTRIES.filter((e) => e > 0).map((e) => `$${e}`).join(', ')} to enter. After ${MATCH.GROUP_ROUNDS} rounds the best balance takes the entries less ${pct(MATCH.FILL_FEE)}.` },
  { q: 'Can I play for free?', a: 'Yes: the FREE room of FILL & GO needs no wallet and costs nothing. It pays nothing either.' },
  { q: 'What does it cost?', a: `The entry and nothing else. ${pct(MATCH.FILL_FEE)} of the entries is the house fee; the rest is the prize. An entry is given back if you leave before the match starts.` },
  { q: 'What is $LIQ?', a: `LIQ is the liquidation coin. A player who goes broke in a paid match gets ${MATCH.LIQ_PER_ENTRY_USD} LIQ for every dollar of their entry; there is no pre-mint, no team allocation and a hard cap of ${LIQ_SUPPLY.toLocaleString('en-US')}. The token has not launched and there is no date; nothing about it is a promise of price or return.` },
  { q: 'Which wallets work?', a: 'Any Solana wallet: Phantom and Solflare by extension, by QR code from a phone, or inside their own in-app browsers.' },
];

export type SeoPage = {
  /** The path without its leading slash; '' is the home page. */
  path: string;
  title: string;
  description: string;
  /** The heading the crawler-facing HTML opens on. */
  h1: string;
  blocks: Block[];
  /** Listed in the sitemap. An alias is not. */
  index: boolean;
  /** Where the canonical points, when it is not the page itself. */
  canonical?: string;
};

const HOME_DESC = `The liquidation arena. Trade ${TOKEN} at ${leverageText(MATCH.LADDER[0]!)} to ${leverageText(MATCH.LADDER[MATCH.LADDER.length - 1]!)} against a room of other traders: TOURNEY every hour, or FILL & GO, a room of ${MATCH.FILL_SIZE} that starts when full. The best balance wins.`;

/** FREE RUN's old addresses: the one game now, opened FREE (3 Nov 2026). Kept so a link does not 404. */
const FREE_RUN: Omit<SeoPage, 'path' | 'index'> = {
  title: `PERPS — Trade Free or for Real USDC`,
  description: `Trade ${TOKEN} at ${LEV} on the live price. Pick FREE on the stake to trade for nothing, or stake real USDC.`,
  h1: 'PERPS: flash perps, free or for real',
  blocks: [],
};

/** Every app path, in the order the sitemap lists them. */
export const SEO_PAGES: SeoPage[] = [
  {
    path: '',
    title: `${SITE_NAME} — ${TAGLINE}`,
    description: HOME_DESC,
    h1: `${SITE_NAME} — the liquidation arena`,
    index: true,
    blocks: [
      { p: `Trade the live price of ${TOKEN} against a room of other traders. Everyone starts on the same match money, the leverage climbs every round, and the best balance at the bell wins.` },
      { h: 'TOURNEY — every hour', p: `A $${MATCH.ENTRY_USD} entry: ${MATCH.GROUP_ROUNDS} rounds in rooms of ${MATCH.ROOM}, a playoff and a final of ${MATCH.FINAL_SIZE}. The first ${MATCH.PRIZE_SPLIT.length} share the prize, never less than $${MATCH.PRIZE_USD.toLocaleString('en-US')}.` },
      { h: 'FILL & GO — starts when full', p: `A room of ${MATCH.FILL_SIZE}: FREE, or ${MATCH.FILL_ENTRIES.filter((e) => e > 0).map((e) => `$${e}`).join(', ')} to enter. The best balance after ${MATCH.GROUP_ROUNDS} rounds takes the entries less ${pct(MATCH.FILL_FEE)}.` },
      { h: 'Team — lifetime payouts', p: `Bring traders with your link. The top ${EARN.top} partners join the team: ${Math.round(EARN.memberShare * 100)}% of all house fees each, for life.` },
    ],
  },
  { path: 'free-run', index: false, canonical: 'coin-run', ...FREE_RUN },
  { path: 'free-play', index: false, canonical: 'coin-run', ...FREE_RUN },
  {
    path: 'coin-run',
    index: true,
    title: `PERPS — Trade $PUMP Flash Perps at ${LEV}`,
    description: `Real USDC on Solana. Pick a $${STAKE_LO}–$${STAKE_HI} stake, trade ${TOKEN} at ${LEV} on the live price, and every close settles to your balance instantly. Liquidations earn $LIQ.`,
    h1: 'PERPS: flash perps, free or for real USDC',
    blocks: [
      { p: `Trade ${TOKEN} at ${LEV}: pick FREE on the stake to trade for nothing, or sign in with a Solana wallet, deposit USDC and pick a stake from $${STAKE_LO} to $${STAKE_HI}. Every close settles to your balance the moment it happens, and what is on your balance can be withdrawn to the wallet you signed in with.` },
      { p: `A liquidation loses the stake and mints ${LIQ_PER_USDC} LIQ for every dollar of it. Only deposit what you can afford to lose: any stake can be lost in full.` },
    ],
  },
  {
    path: 'predictions',
    index: true,
    title: 'PREDICTIONS — UP/DOWN and the Next 10 $PUMP Candles',
    description: `A prediction market on ${TOKEN}: call UP or DOWN over ${UD_WIN} for ${UD_PAY}, or predict the next ten 10-second candles green or red for up to ${CANDLES.PAYTABLE[CANDLES.COUNT]}x. Free, or real USDC.`,
    h1: 'PREDICTIONS: UP/DOWN and CANDLES',
    blocks: [
      { p: `UP/DOWN: pick ${UD_WIN} and UP or DOWN, and a stake: FREE, or $${UPDOWN.STAKE_RANGE[0]} to $${UPDOWN.STAKE_RANGE[1]} of real USDC. The entry is the price a second after you press; on the right side of it when the window ends the trade pays ${UD_PAY} the stake, and a tie or the wrong side pays nothing.` },
      { p: `CANDLES: pick green or red for each of the next ten 10-second candles of ${TOKEN} and a stake: FREE, or $${CANDLES.STAKE_RANGE[0]} to $${CANDLES.STAKE_RANGE[1]} of real USDC. Candle 1 is the next to open at least ${CANDLES.MIN_LEAD_MS / 1000} seconds after your call; from it on, every right call adds to your streak and the first wrong one ends the game.` },
      { p: `The streak from candle 1 pays once, the stake included: three in a row returns the stake, then ×2, ×4 and on doubling to ×64 for nine, and ×${CANDLES.PAYTABLE[CANDLES.COUNT]} for all ten. A FREE game shows its wins as multiples. Staked games are settled on the live price, so a game plays to its end even if you close the page.` },
    ],
  },
  { path: 'candles', index: false, canonical: 'predictions', title: 'CANDLES · PREDICTIONS', description: `Predict the next ten 10-second ${TOKEN} candles, free or for real USDC.`, h1: 'CANDLES', blocks: [] },
  { path: 'arena', index: false, title: 'ARENA · FLASH PERPS', description: `FLASH PERPS player against player on ${TOKEN}: a match every hour, 1,000x to 10,000x, free in rounds one to ten unless you go broke, then the bottom half out every round.`, h1: 'ARENA', blocks: [] },
  { path: 'updown', index: false, canonical: 'predictions', title: 'UP/DOWN · PREDICTIONS', description: `Up or down in ${UD_WIN} on ${TOKEN} at ${UD_PAY}, free or for real USDC.`, h1: 'UP/DOWN', blocks: [] },
  {
    path: 'tournament',
    // Off the menu, the footers and the sitemap since JOIN TEAM took its
    // place on 19 Oct 2026; the page stays for those holding a ticket.
    index: false,
    title: `Tournament — ${TOURNEY.prize} Prize`,
    description: `A free ${TOURNEY.prize} flash perps tournament on liq.fun. Get a ticket by holding ${coinsLabel(TOURNEY.coins)} LIQ and inviting ${TOURNEY.friends} friends who hold it too. Only ${coinsLabel(TOURNEY.tickets)} tickets will exist.`,
    h1: `The liq.fun tournament: ${TOURNEY.prize} prize`,
    blocks: [
      { p: `One tournament is announced: free to enter, with a prize pool of ${TOURNEY.prize} put up by liq.fun and not collected from players. A ticket goes to a player holding ${coinsLabel(TOURNEY.coins)} LIQ who has invited ${TOURNEY.friends} friends who each hold ${coinsLabel(TOURNEY.coins)} LIQ too. There will only ever be ${coinsLabel(TOURNEY.tickets)} tickets. The tournament has no date yet.` },
    ],
  },
  {
    path: 'team',
    index: true,
    title: `Join Team — Lifetime Payouts for the Top ${EARN.top}`,
    description: `Bring traders to liq.fun with your link. The top ${EARN.top} partners join the liq.fun team, with lifetime payouts of ${Math.round(EARN.memberShare * 100)}% of all house fees each. Payouts are not live yet.`,
    h1: 'Join the liq.fun team',
    blocks: [
      { p: `Every liq.fun player who holds ${coinsLabel(EARN.liqToJoin)} LIQ gets a link of their own, and every liquidation card they share carries it. Partners are ranked by how many of the players they bring hold ${coinsLabel(EARN.liqToJoin)} LIQ too.` },
      { p: `Every house fee is split ${Math.round(EARN.burnShare * 100)}% to buying LIQ back and burning it, ${Math.round(EARN.houseShare * 100)}% to liq.fun and ${Math.round(EARN.teamShare * 100)}% to the team: the top ${EARN.top} partners, ${Math.round(EARN.memberShare * 100)}% each, for life. Payouts are not live yet; the terms will be published before the first one.` },
    ],
  },
  {
    path: 'leaderboard',
    index: true,
    title: `Leaderboard — Top LIQ Holders`,
    description: `The top 100 liq.fun players ranked by LIQ, the liquidation coin, minted only by liquidations${ARENA_LIVE ? ' in PERPS, PREDICTIONS and LIQ ARENA' : ' in PERPS and PREDICTIONS'}.`,
    h1: 'Leaderboard: the top LIQ holders',
    blocks: [{ p: `Players ranked by LIQ held. LIQ is minted only by liquidations, ${LIQ_PER_USDC} for every dollar of stake liquidated in PERPS${CANDLES_FACT}${ARENA_FACT}.` }],
  },
  {
    path: 'stats',
    index: true,
    title: `Stats — Live Volume, LP PnL and $LIQ Minted`,
    description: 'Live public figures for liq.fun: volume of real stakes in PERPS and PREDICTIONS, users, LP pool PnL, house fees and LIQ minted.',
    h1: 'liq.fun stats, live',
    blocks: [{ p: 'Volume of real stakes in PERPS and PREDICTIONS, users, the liquidity pool\'s all-time PnL, house fees and LIQ minted — read from the same public endpoint DefiLlama\'s adapters read, refreshed every few seconds.' }],
  },
  {
    path: 'fly',
    index: true,
    title: 'The Fly — A Fruit Fly Brain Trading Live at 10,000x',
    description: 'A model of a fruit fly\'s whole brain — 138,639 neurons from the FlyWire connectome — trades $PUMP at 10,000x on liq.fun, live. Watch every decision.',
    h1: 'The fly: a fruit fly brain trading live',
    blocks: [
      { p: 'The FlyWire connectome of an adult fruit fly, run in the leaky integrate-and-fire model of Shiu et al. (Nature, 2024), trades $PUMP at 10,000x. A rising price is sugar on its taste neurons, a falling one is bitter, and the motor neuron that reaches out to feed decides: long, short or wait.' },
    ],
  },
  {
    path: 'about',
    index: true,
    title: `About ${SITE_NAME} — The Liquidation Arena`,
    description: `How liq.fun works: trade ${TOKEN} against a room of other traders — TOURNEY every hour, FILL & GO when a room of ${MATCH.FILL_SIZE} is full — the entry and the prize, and LIQ, the liquidation coin.`,
    h1: 'About liq.fun',
    blocks: ABOUT,
  },
  {
    path: 'terms',
    index: true,
    title: `Terms`,
    description: 'The terms for using liq.fun: playing FREE and for real money, USDC deposits and withdrawals on Solana, fees, liquidations, LIQ and the announced tournament.',
    h1: 'Terms',
    blocks: TERMS,
  },
  {
    path: 'privacy',
    index: true,
    title: `Privacy`,
    description: 'What liq.fun stores — a wallet address, your trades and balances — what is public on chain, and what it never collects: no analytics, no trackers.',
    h1: 'Privacy',
    blocks: PRIVACY,
  },
];

export const BLOG_TITLE = `Blog`;
export const BLOG_DESC = `Notes on flash perps, leverage, liquidations and $LIQ from liq.fun, the #1 ${ARENA_LIVE ? 'liquidation' : 'flash perps'} platform.`;

export const pageUrl = (path: string) => `${ORIGIN}/${path}`;

/** Text into HTML: the five characters that can break out of it. */
export const escHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** One line out of a template literal's indentation. */
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

export const ORG = {
  '@type': 'Organization',
  '@id': `${ORIGIN}/#org`,
  name: SITE_NAME,
  url: `${ORIGIN}/`,
  logo: LOGO,
  sameAs: [X_URL],
};

/**
 * JSON-LD for one page. The home page says what the site is (WebSite,
 * Organization, the app itself, and its FAQ); every other page says where it
 * sits. Nothing here claims a rating, a price list or a review — structured
 * data that the page does not show is the kind search engines penalise.
 */
export function jsonLd(page: SeoPage): object[] {
  const url = pageUrl(page.canonical ?? page.path);
  if (page.path === '') {
    return [
      { '@context': 'https://schema.org', '@type': 'WebSite', '@id': `${ORIGIN}/#site`, name: SITE_NAME, url: `${ORIGIN}/`, description: HOME_DESC, publisher: { '@id': `${ORIGIN}/#org` } },
      { '@context': 'https://schema.org', ...ORG },
      {
        '@context': 'https://schema.org',
        '@type': 'WebApplication',
        name: SITE_NAME,
        url: `${ORIGIN}/`,
        applicationCategory: 'FinanceApplication',
        operatingSystem: 'Web',
        description: HOME_DESC,
        // FREE RUN costs nothing; COIN RUN is a deposit, not a price.
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        publisher: { '@id': `${ORIGIN}/#org` },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: FAQ.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
      },
    ];
  }
  return [
    { '@context': 'https://schema.org', '@type': 'WebPage', name: page.title, description: page.description, url, isPartOf: { '@id': `${ORIGIN}/#site` }, publisher: ORG },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: SITE_NAME, item: `${ORIGIN}/` },
        { '@type': 'ListItem', position: 2, name: page.h1, item: url },
      ],
    },
  ];
}

/** JSON inside a `<script>`: a `</script>` in the text must not end it. */
export const ldScript = (data: object[]) =>
  data.map((d) => `<script type="application/ld+json">${JSON.stringify(d).replace(/</g, '\\u003c')}</script>`).join('\n    ');

/** The site's own links, in the crawler-facing HTML and the blog's footer. */
export const NAV: [string, string][] = [
  ['/', 'Home'], ['/predictions', 'PREDICTIONS'], ['/coin-run', 'PERPS'],
  ['/leaderboard', 'Leaderboard'], ['/team', 'Join Team'], ['/stats', 'Stats'], ['/blog', 'Blog'], ['/about', 'About'],
  ['/terms', 'Terms'], ['/privacy', 'Privacy'],
];

/**
 * The page's words as HTML, inside `#root` — for whatever reads the HTML
 * without running the app. React replaces it on its first render, so a
 * player never reads it; it stays invisible for six seconds and appears only
 * if the script never ran (`.pre` in the build's inline style), which is the
 * one case where somebody is better served by it than by nothing; with
 * scripts off, at once (`noscript`). It was a second and a half until
 * 18 Nov 2026, reported as text flashing on the home page: on a phone's first
 * visit the 400 KB bundle often took longer, the words faded in, and the app
 * replaced them a moment later. Crawlers read the HTML whatever its opacity.
 */
export function prerender(page: SeoPage): string {
  const body = page.blocks.map((b) =>
    `${b.h ? `<h2>${escHtml(flat(b.h))}</h2>` : ''}<p>${escHtml(flat(b.p))}</p>`).join('');
  const faq = page.path === ''
    ? `<h2>Questions</h2>${FAQ.map((f) => `<h3>${escHtml(f.q)}</h3><p>${escHtml(f.a)}</p>`).join('')}`
    : '';
  const nav = NAV.map(([href, label]) => `<a href="${href}">${escHtml(label)}</a>`).join(' · ');
  return `<main class="pre"><h1>${escHtml(page.h1)}</h1>${body}${faq}<nav>${nav}</nav></main>`;
}

export type PostRef = { slug: string; title: string; description: string };

/**
 * `/llms.txt` — the proposed index for language models: what the site is in
 * a paragraph, the facts worth quoting, and links to everything else.
 */
export function llmsText(posts: PostRef[]): string {
  const link = (url: string, name: string, note: string) => `- [${name}](${url}): ${note}`;
  return [
    `# ${SITE_NAME}`,
    '',
    `> ${HOME_DESC}`,
    '',
    '## Key facts',
    '',
    ...FACTS.map((f) => `- ${f}`),
    '',
    '## Pages',
    '',
    ...SEO_PAGES.filter((p) => p.index).map((p) => link(pageUrl(p.path), p.h1, p.description)),
    link(`${ORIGIN}/blog`, 'Blog', BLOG_DESC),
    '',
    '## FAQ',
    '',
    ...FAQ.flatMap((f) => [`### ${f.q}`, '', f.a, '']),
    ...(posts.length ? ['## Blog posts', '', ...posts.map((p) => link(`${ORIGIN}/blog/${p.slug}`, p.title, p.description)), ''] : []),
    '## Optional',
    '',
    link(`${ORIGIN}/sitemap.xml`, 'Sitemap', 'every public page'),
    link(`${ORIGIN}/blog/rss.xml`, 'RSS', 'the blog as a feed'),
    link(X_URL, 'X', 'announcements'),
    '',
  ].join('\n');
}

/**
 * The `<head>` tags for one page, between the markers the build looks for.
 * `og:title` drops the site name: X prints the domain above a card's title,
 * so `liq.fun` there set the same string twice.
 */
export function seoHead(page: SeoPage): string {
  const url = pageUrl(page.canonical ?? page.path);
  const ogTitle = page.path === '' ? TAGLINE : page.title.replace(/ \| liq\.fun$/, '');
  const a = (s: string) => escHtml(s);
  return [
    '<!-- seo:start -->',
    `<title>${a(page.title)}</title>`,
    `<meta name="description" content="${a(page.description)}" />`,
    `<link rel="canonical" href="${url}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="${SITE_NAME}" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${a(ogTitle)}" />`,
    `<meta property="og:description" content="${a(page.description)}" />`,
    `<meta property="og:image" content="${OG_IMAGE}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="liq.fun — ${a(TAGLINE)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:site" content="@liq_fun" />`,
    `<meta name="twitter:title" content="${a(ogTitle)}" />`,
    `<meta name="twitter:description" content="${a(page.description)}" />`,
    `<meta name="twitter:image" content="${OG_IMAGE}" />`,
    `<link rel="alternate" type="application/rss+xml" title="liq.fun blog" href="/blog/rss.xml" />`,
    ldScript(jsonLd(page)),
    // The crawler-facing words stay invisible while the app loads, and show
    // only if it never does — see `prerender`.
    '<style>.pre{max-width:680px;margin:0 auto;padding:28px 16px 48px;font:16px/1.6 system-ui,sans-serif;color:#ffeef0;opacity:0;animation:pre-in .3s 6s forwards}.pre h1{font:700 28px/1.2 Menlo,monospace;color:#ff6f86}.pre h2{font-size:18px;margin:26px 0 6px}.pre h3{font-size:16px;margin:18px 0 4px}.pre a{color:#7df0ce}.pre nav{margin-top:32px;color:#9a7d7e}@keyframes pre-in{to{opacity:1}}</style><noscript><style>.pre{opacity:1;animation:none}</style></noscript>',
    '<!-- seo:end -->',
  ].join('\n    ');
}
