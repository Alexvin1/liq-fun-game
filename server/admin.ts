/**
 * The admin view: what the box is carrying, and who is playing.
 *
 * **Served by the relay, not by the game.** The page is a string in this file
 * rather than a route in the React app for one reason that decides it: the
 * game's bundle is downloaded by every player, and admin code — the queries it
 * implies, the field names, the shape of the data — has no business there. It
 * also means the 82 KB bundle does not move.
 *
 * **Off unless `ADMIN_TOKEN` is set**, the same shape sign-in and paid entry
 * have. With no token the routes answer 404 rather than 401: an endpoint that
 * says "wrong password" tells an anonymous caller that there is a password.
 *
 * **This is the one place addresses are returned in full.** Everywhere else
 * they are shortened or derived — `publicHandle` exists precisely so a public
 * board cannot become a list of working wallets. What separates this from that
 * is the token and nothing else, so: no `Access-Control-Allow-Origin` here (the
 * two public GETs send `*` and must not be copied), no token in a query string
 * where it would land in access logs, and a constant-time comparison so the
 * check cannot be walked character by character.
 */
import { timingSafeEqual } from 'node:crypto';

/**
 * What one player costs, measured on this relay rather than estimated.
 *
 * 20 KB of resident memory: 200 sockets moved RSS from 138.1 MB to 142.2 MB.
 * 560 B/s of egress: 112 bytes a quote at the aggregate's fixed 5 a second.
 */
export const PER_CLIENT_BYTES = 20 * 1024;
export const PER_CLIENT_BPS = 560;

/**
 * The two ceilings, and the point of showing them side by side is that they
 * are five times apart — so the number to watch is the bandwidth one.
 *
 * Memory: what the box can give the process before it starts swapping.
 * Bandwidth: the plan's monthly allowance spread over a month of one player
 * sitting connected the whole time, which is the honest way to read a cap that
 * is billed monthly and consumed continuously.
 */
const MEM_BUDGET_BYTES = Number(process.env.ADMIN_MEM_BUDGET_MB ?? 1400) * 1024 * 1024;
const MONTHLY_BYTES = Number(process.env.ADMIN_TRAFFIC_TB ?? 20) * 1e12;
const SECONDS_A_MONTH = 30 * 24 * 3600;

export const ceilings = () => ({
  memory: Math.floor(MEM_BUDGET_BYTES / PER_CLIENT_BYTES),
  bandwidth: Math.floor(MONTHLY_BYTES / (PER_CLIENT_BPS * SECONDS_A_MONTH)),
});

/** Constant-time, so the token cannot be guessed a character at a time. */
export function adminOk(header: string | undefined): boolean {
  const want = process.env.ADMIN_TOKEN ?? '';
  if (!want) return false;
  const got = (header ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(want);
  // `timingSafeEqual` throws on a length mismatch, which is itself a leak of
  // one bit. Comparing a fixed-length digest of each would close it; the
  // length of a token nobody has is not worth the extra code here, and the
  // early return is honest about that.
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The page. No framework, no fetch of anything from anywhere else.
 *
 * Rebuilt 12 Oct 2026 as the operator's whole console: overview, wallets,
 * players with credit corrections and holds, withdrawals with manual
 * resolution, the trade and deposit logs, and the settings — networks,
 * deposit addresses, withdrawal limits, stakes, leverages, payout cap. Every
 * string from the database is escaped before it reaches the DOM.
 */
export const ADMIN_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>liq.fun admin</title>
<style>
  :root { --bg:#1a0b0a; --panel:#241413; --line:#3a2422; --fg:#f4e9e7; --muted:#a08b88;
          --mint:#7df0ce; --brand:#ff6f86; --amber:#ffb84d; }
  * { box-sizing:border-box }
  body { margin:0; background:var(--bg); color:var(--fg); padding:16px 16px 60px;
         font:13px/1.5 ui-monospace,Menlo,monospace }
  h1 { font-size:18px; margin:0 0 2px } h2 { font-size:11px; letter-spacing:.09em;
       text-transform:uppercase; color:var(--muted); margin:22px 0 8px; font-weight:500 }
  .sub { color:var(--muted); font-size:12px; margin-bottom:12px }
  .tabs { display:flex; gap:6px; flex-wrap:wrap; margin:10px 0 4px; position:sticky; top:0;
          background:var(--bg); padding:8px 0; z-index:2 }
  .tab { background:var(--panel); border:1px solid var(--line); color:var(--fg); padding:7px 12px;
         border-radius:8px; cursor:pointer; font:inherit; margin:0 }
  .tab.on { border-color:var(--mint); color:var(--mint) }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:10px }
  .card { background:var(--panel); border:1px solid var(--line); border-radius:10px; padding:10px 12px }
  .k { font-size:10px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted) }
  .v { font-size:19px; font-weight:650; margin-top:2px }
  .up { color:var(--mint) } .down { color:var(--brand) } .warn { color:var(--amber) }
  table { width:100%; border-collapse:collapse; font-size:12px; margin-top:6px }
  th { text-align:right; padding:6px 8px; color:var(--muted); font-weight:500; font-size:10px;
       letter-spacing:.07em; text-transform:uppercase; border-bottom:1px solid var(--line); white-space:nowrap }
  td { text-align:right; padding:6px 8px; border-bottom:1px solid #201110; white-space:nowrap }
  th:first-child, td:first-child { text-align:left }
  .wrap { overflow-x:auto }
  .bar { height:6px; background:#2e1a19; border-radius:3px; overflow:hidden; margin-top:6px }
  .bar > i { display:block; height:100%; background:var(--mint) }
  .bar.hot > i { background:var(--amber) } .bar.red > i { background:var(--brand) }
  input, select { background:var(--panel); border:1px solid var(--line); color:var(--fg);
          padding:8px 10px; border-radius:8px; font:inherit; width:100% }
  input[type=checkbox] { width:auto }
  textarea { background:var(--panel); border:1px solid var(--line); color:var(--fg); padding:10px 12px;
          border-radius:8px; font:13px/1.55 ui-monospace,Menlo,monospace; width:100%; resize:vertical }
  button { background:var(--mint); color:#10201c; border:0; padding:8px 14px;
           border-radius:8px; font:inherit; font-weight:650; cursor:pointer }
  button.ghost { background:none; color:var(--fg); border:1px solid var(--line); padding:4px 9px; font-weight:400 }
  button.red { background:var(--brand); color:#2a0a10 }
  .err { color:var(--brand); margin-top:10px } .ok { color:var(--mint); margin-top:10px }
  .spark { display:flex; gap:2px; align-items:flex-end; height:38px; margin-top:8px }
  .spark > i { flex:1; background:var(--mint); min-height:1px; border-radius:1px 1px 0 0 }
  .usage { display:grid; grid-template-columns:repeat(auto-fill,minmax(340px,1fr)); gap:10px }
  .usage td:nth-child(2) { width:38% }
  .form { display:grid; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); gap:12px }
  .form label { display:flex; flex-direction:column; gap:4px; font-size:11px; color:var(--muted) }
  .row { display:flex; gap:10px; align-items:center; flex-wrap:wrap }
  .pill { display:inline-block; padding:1px 7px; border-radius:999px; font-size:11px; border:1px solid var(--line) }
  .pill.confirmed { color:var(--mint); border-color:var(--mint) } .pill.failed { color:var(--muted) }
  .pill.unknown { color:var(--amber); border-color:var(--amber) } .pill.pending, .pill.sending, .pill.sent { color:var(--fg) }
  a { color:var(--mint) }
</style></head><body>
<div id="gate"><h1>liq.fun admin</h1>
  <p class="sub">Paste the admin token. It is kept in this browser and sent as a header.</p>
  <div class="row"><input id="tok" type="password" placeholder="ADMIN_TOKEN" autocomplete="off" style="max-width:420px">
  <button onclick="saveTok()">Open</button></div><div id="gerr" class="err"></div></div>
<div id="app" hidden>
  <h1>liq.fun</h1><p class="sub" id="status"></p>
  <div class="tabs" id="tabs"></div>
  <div id="view"></div>
</div>
<script>
const TABS = [['overview','Overview'],['matches','Matches'],['players','Players'],['withdrawals','Withdrawals'],
  ['deposits','Deposits'],['wallets','Wallets'],['legacy','Legacy games'],['blog','Blog'],['settings','Settings']];
let tab = localStorage.getItem('liq.admin.tab') || 'overview';
let D = null, W = null, S = null, filter = '';
const tok = () => localStorage.getItem('liq.admin');
const esc = (x) => String(x == null ? '' : x).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// A value inside a JS string inside an HTML attribute: quoted as JS first,
// then escaped as HTML — esc alone let the browser decode &#39; back into a
// quote before running the handler.
const jsArg = (v) => esc(JSON.stringify(String(v)));
const n = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US'));
const usd = (m) => (m == null ? '—' : '$' + (Number(m) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const sgn = (m) => '<span class="' + (m >= 0 ? 'up' : 'down') + '">' + (m >= 0 ? '+' : '−') + usd(Math.abs(m)) + '</span>';
const when = (t) => t ? new Date(t).toISOString().replace('T', ' ').slice(5, 16) : '—';
const short = (w) => !w ? '—' : (w.length > 16 ? w.slice(0, 6) + '…' + w.slice(-5) : w);
const addr = (w) => '<span title="' + esc(w) + '">' + esc(short(w)) + '</span>';
const pct = (a, b) => (b ? a / b * 100 : 0);
const card = (k, v, cls) => '<div class="card"><div class="k">' + k + '</div><div class="v ' + (cls || '') + '">' + v + '</div></div>';
function gauge(k, now, cap) {
  const p = pct(now, cap), cls = p > 80 ? 'red' : p > 50 ? 'hot' : '';
  return '<div class="card"><div class="k">' + k + '</div><div class="v">' + n(now) + ' / ' + n(cap) +
    '</div><div class="bar ' + cls + '"><i style="width:' + Math.min(100, p).toFixed(1) + '%"></i></div></div>';
}
function spark(rows, key) {
  const max = Math.max(1, ...rows.map((r) => r[key]));
  return '<div class="spark">' + rows.map((r) => '<i style="height:' + (r[key] / max * 100).toFixed(0) + '%" title="' + r[key] + '"></i>').join('') + '</div>';
}
function table(head, rows) {
  return '<div class="wrap"><table><thead><tr>' + head.map((h) => '<th>' + h + '</th>').join('') +
    '</tr></thead><tbody>' + (rows.join('') || '<tr><td colspan="' + head.length + '" style="text-align:left;color:var(--muted)">nothing yet</td></tr>') + '</tbody></table></div>';
}
const tx = (chain, ref) => !ref ? '—' : '<a target="_blank" rel="noreferrer" href="' + (chain === 'solana' ? 'https://solscan.io/tx/' : chain === 'base' ? 'https://basescan.org/tx/' : chain === 'arbitrum' ? 'https://arbiscan.io/tx/' : '#') + esc(ref) + '">' + esc(short(ref)) + '</a>';

async function api(path, body) {
  const res = await fetch(path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + tok(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 404 && path === '/admin/data') throw new Error('not enabled, or wrong token');
  return res.json();
}
function saveTok() { localStorage.setItem('liq.admin', document.getElementById('tok').value.trim()); boot(); }
async function boot() {
  if (!tok()) return;
  try { D = await api('/admin/data'); } catch (e) {
    document.getElementById('gerr').textContent = String(e.message || e); localStorage.removeItem('liq.admin'); return;
  }
  document.getElementById('gate').hidden = true; document.getElementById('app').hidden = false;
  render();
  if (tab === 'wallets') loadWallets();
  if (tab === 'settings') loadSettings();
  if (tab === 'blog') loadBlog();
}
async function refresh() { if (!tok()) return; try { D = await api('/admin/data'); if (tab !== 'settings' && tab !== 'blog') render(); } catch {} }
function go(t) { tab = t; localStorage.setItem('liq.admin.tab', t); render(); if (t === 'wallets') loadWallets(); if (t === 'settings') loadSettings(); if (t === 'blog') loadBlog(); }
async function loadWallets() { W = null; render(); W = await api('/admin/wallets'); render(); }
async function loadSettings() { S = await api('/admin/settings'); render(); }

function render() {
  const L = D.load;
  document.getElementById('status').textContent = new Date(D.now).toISOString().replace('T', ' ').slice(0, 19) +
    ' UTC · up ' + Math.floor(L.uptimeS / 3600) + 'h' + Math.floor(L.uptimeS % 3600 / 60) + 'm · ' +
    L.rooms.map((r) => r.id + (r.up ? '' : ' DOWN')).join(', ') + ' · ' + n(L.clients) + ' connected';
  document.getElementById('tabs').innerHTML = TABS.map(([id, label]) =>
    '<button class="tab' + (tab === id ? ' on' : '') + '" onclick="go(\\'' + id + '\\')">' + label +
    (id === 'withdrawals' && unresolved() ? ' (' + unresolved() + ')' : '') + '</button>').join('');
  document.getElementById('view').innerHTML = pauseBar() + (({ overview, matches, wallets, players, withdrawals, legacy, deposits, blog, settings })[tab] || overview)();
}
const unresolved = () => (D.withdrawals || []).filter((w) => ['unknown', 'pending', 'sending', 'sent'].includes(w.status)).length;

// The overview — 18 Nov 2026, rebuilt once the games became tournaments (TOURNEY and FILL & GO): what is on now, the
// money the matches take and pay, each room's numbers over a chosen window, the players' funnel, and the days.
// The trading games' figures moved to Legacy games.
let aw = localStorage.getItem('liq.admin.aw') || 'd7';
function awGo(w) { aw = w; localStorage.setItem('liq.admin.aw', w); render(); }
const AW = [['d1', 'last 24h'], ['d7', 'last 7 days'], ['all', 'all time']];
const roomName = (kind, em) => kind === 'tourney' ? 'TOURNEY · $' + (em / 1e6) : 'FILL & GO · ' + (em ? '$' + (em / 1e6) : 'FREE');
const mmss = (ms) => ms == null ? '—' : Math.floor(ms / 60000) + ':' + String(Math.round(ms / 1000) % 60).padStart(2, '0');
const p0 = (x) => x == null ? '—' : (x * 100).toFixed(0) + '%';
function overview() {
  const A = D.arena, L = D.load, P = D.players, M = D.money, wd = M.withdrawals || {};
  const w = (s) => wd[s] ? wd[s].micro : 0;
  const live = A.live || { live: [], rooms: [], tourneyRegistered: 0 };
  const inPlay = live.live.reduce((a, m) => a + m.humansAlive, 0), inMatches = live.live.reduce((a, m) => a + m.humans, 0);
  const W_ = A.windows[aw], B = W_.book;
  const sw = '<div class="row" style="margin:6px 0 2px">' + AW.map(([id, l]) => '<button class="tab' + (aw === id ? ' on' : '') + '" onclick="awGo(\\'' + id + '\\')">' + l + '</button>').join('') + '</div>';
  const play = new Map(W_.roomPlay.map((r) => [r.kind + ':' + r.entry_micro, r]));
  const rows = W_.rooms.map((r) => {
    const q = play.get(r.kind + ':' + r.entry_micro) || {};
    const net = (r.entries || 0) - (r.prizes || 0);
    return '<tr><td style="text-align:left">' + roomName(r.kind, r.entry_micro) + '</td><td>' + n(r.matches) + (r.matches - r.done ? ' <span class="sub">(' + n(r.matches - r.done) + ' let go)</span>' : '') + '</td>' +
      '<td>' + n(q.players) + '</td><td>' + (r.matches ? (r.people / r.matches).toFixed(1) : '—') + '</td><td>' + (r.matches ? (r.bots / r.matches).toFixed(0) : '—') + '</td>' +
      '<td>' + usd(r.entries) + '</td><td>' + usd(r.prizes) + '</td><td>' + usd(r.bot_prizes) + '</td><td>' + sgn(net) + '</td>' +
      '<td>' + (r.decided ? p0(r.human_wins / r.decided) : '—') + '</td><td>' + p0(q.broke) + '</td><td>' + (q.trades == null ? '—' : Number(q.trades).toFixed(1)) + '</td>' +
      '<td>' + mmss(q.wait_ms) + '</td><td>' + mmss(r.dur_ms) + '</td><td>' + (r.rounds == null ? '—' : Number(r.rounds).toFixed(1)) + '</td></tr>';
  });
  const F = A.funnel || {};
  const roomsNow = live.rooms.map((r) => card('FILL & GO ' + (r.entry ? '$' + r.entry : 'FREE') + ' filling', n(r.humans) + ' people · ' + n(r.bots) + ' bots', r.humans ? 'up' : '')).join('');
  return '<h2>live now</h2><div class="grid">' +
    card('matches on', n(live.live.length) + (live.live.length ? ' <span class="sub">(' + live.live.filter((m) => m.kind === 'tourney').length + ' TOURNEY · ' + live.live.filter((m) => m.kind === 'fillgo').length + ' FILL & GO)</span>' : '')) +
    card('people still playing', n(inPlay), inPlay ? 'up' : '') + card('people in matches', n(inMatches)) + roomsNow +
    card('connected to the relay', n(L.clients)) +
    '</div><h2>money</h2><div class="grid">' +
    card('players hold (liability)', usd(M.heldMicro), 'warn') +
    card('entries taken · ' + AW.find((x) => x[0] === aw)[1], usd(B.entries) + ' <span class="sub">(' + n(B.entry_n) + ')</span>') +
    card('prizes paid · ' + AW.find((x) => x[0] === aw)[1], usd(B.prizes) + ' <span class="sub">(' + n(B.wins) + ' wins)</span>') +
    card('house net on matches · ' + AW.find((x) => x[0] === aw)[1], sgn(B.entries - B.prizes)) +
    card('house net, all time', sgn(A.windows.all.book.entries - A.windows.all.book.prizes)) +
    card('entries given back', usd(B.refunded)) +
    card('LIQ minted by losses', n(B.liq)) + card('LIQ minted, all games', n(M.trades.liqAwarded) + ' / ' + n(M.liqSupply)) +
    card('deposits credited', usd(M.deposits.creditedMicro)) +
    card('withdrawn (confirmed)', usd(w('confirmed'))) +
    card('withdrawals in flight', usd(w('pending') + w('sending') + w('sent')), (w('pending') + w('sending') + w('sent')) ? 'warn' : '') +
    card('withdrawals unknown', usd(w('unknown')), w('unknown') ? 'down' : '') +
    card('manual adjustments', sgn(M.adjustmentsMicro)) +
    '</div><h2>rooms</h2>' + sw +
    table(['room', 'matches', 'players', 'people a match', 'bots a match', 'entries', 'prizes to people', 'kept from bot wins', 'house net', 'people win', 'went broke', 'trades a person', 'wait to start', 'length', 'rounds'], rows) +
    '<p class="sub">House net is entries taken less prizes paid to people. A prize a bot wins is not paid out: it is shown as kept. Play figures are recorded from 18 Nov 2026; money from 14 Nov.</p>' +
    '<h2>players</h2><div class="grid">' +
    card('played · ' + AW.find((x) => x[0] === aw)[1], n(W_.players)) + card('paid an entry · ' + AW.find((x) => x[0] === aw)[1], n(W_.paying)) +
    card('ever played', n(F.players)) + card('played FREE', n(F.free)) + card('played for money', n(F.paid)) +
    card('FREE → paid', n(F.both) + ' <span class="sub">(' + (F.free ? p0(F.both / F.free) : '—') + ' of FREE)</span>') +
    card('came back another day', n(F.returned) + ' <span class="sub">(' + (F.players ? p0(F.returned / F.players) : '—') + ')</span>') +
    card('5+ matches', n(F.five_plus)) +
    card('accounts', n(P.total)) + card('ever deposited', n(P.paying)) +
    card('on hold', n(M.blockedPlayers), M.blockedPlayers ? 'warn' : '') + card('awaiting review', n(M.reviewPlayers || 0), M.reviewPlayers ? 'warn' : '') +
    '</div><h2>last ' + D.days + ' days</h2><div class="grid">' +
    '<div class="card"><div class="k">matches a day</div>' + spark(A.perDay, 'matches') + '</div>' +
    '<div class="card"><div class="k">players a day</div>' + spark(A.perDay, 'players') + '</div>' +
    '<div class="card"><div class="k">entries a day, $</div>' + spark(A.perDay.map((r) => ({ v: (r.entries || 0) / 1e6 })), 'v') + '</div>' +
    '<div class="card"><div class="k">new wallets a day</div>' + spark(D.joinedPerDay, 'players') + '</div></div>' +
    '<h2>load</h2><div class="grid">' +
    gauge('bandwidth', L.clients, L.ceilings.bandwidth) + gauge('memory', L.clients, L.ceilings.memory) +
    card('egress', (L.egressBps / 125000).toFixed(2) + ' Mbit/s') + card('RSS', (L.rssBytes / 1048576).toFixed(0) + ' MB') +
    card('dropped sends', n(L.dropped), L.dropped ? 'down' : '') + '</div>';
}

// Matches — 18 Nov 2026: every match recorded, newest first, and the players who played the most.
function matches() {
  const A = D.arena;
  const live = (A.live || { live: [] }).live.map((m) => '<tr><td>' + when(m.startedAt) + '</td><td style="text-align:left">' + roomName(m.kind, m.entry * 1e6) + '</td>' +
    '<td>' + esc(m.phase) + ' · round ' + n(m.round) + ' (' + esc(m.stage) + ')</td><td>' + n(m.humans) + ' / ' + n(m.seats) + '</td><td>' + n(m.humansAlive) + '</td><td>' + n(m.alive) + '</td></tr>');
  const rows = (A.recent || []).map((m) => {
    const net = (m.entries_micro || 0) - (m.prizes_micro || 0);
    const winner = m.winner_bot == null ? '<span class="sub">none</span>' : m.winner_bot ? '<span class="sub">a bot</span>' : '<span class="up">' + esc(m.winner_name || 'a person') + '</span>';
    return '<tr><td>' + when(m.ended_at) + '</td><td style="text-align:left">' + roomName(m.kind, m.entry_micro) + '</td>' +
      '<td>' + (m.ended === 'done' ? 'done' : '<span class="warn">let go</span>') + '</td><td>' + mmss(m.ended_at - m.started_at) + '</td>' +
      '<td>' + n(m.rounds) + ' · ' + esc(m.stage || '') + '</td><td>' + n(m.humans) + ' / ' + n(m.seats) + '</td>' +
      '<td>' + usd(m.entries_micro) + '</td><td>' + usd(m.prizes_micro) + '</td><td>' + (m.bot_prize_micro ? usd(m.bot_prize_micro) : '—') + '</td><td>' + sgn(net) + '</td>' +
      '<td>' + winner + '</td><td style="text-align:left;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="' + esc(m.people_names || '') + '">' + esc(m.people_names || '') + '</td></tr>';
  });
  const top = (A.top || []).map((r) => '<tr><td style="text-align:left">' + esc(r.name || short(r.who)) + (r.player_id ? '' : ' <span class="sub">guest</span>') + '</td>' +
    '<td>' + n(r.matches) + '</td><td>' + n(r.wins) + '</td><td>' + usd(r.entries) + '</td><td>' + usd(r.prizes) + '</td><td>' + sgn((r.prizes || 0) - (r.entries || 0)) + '</td><td>' + n(r.trades) + '</td><td>' + when(r.last) + '</td></tr>');
  return '<h2>on now</h2>' + table(['started', 'room', 'where', 'people / seats', 'people still in', 'still in'], live) +
    '<h2>last ' + (A.recent || []).length + ' matches</h2>' +
    table(['ended', 'room', 'how', 'length', 'rounds', 'people / seats', 'entries', 'prizes to people', 'bot prize kept', 'house net', 'winner', 'people'], rows) +
    '<h2>players who played the most</h2>' + table(['player', 'matches', 'won', 'entries', 'prizes', 'net', 'trades', 'last'], top);
}

// The trading games, kept for their history (PERPS, UP/DOWN, CANDLES) — not on the title screen since the tournaments.
function legacy() {
  const M = D.money;
  return '<h2>money — the trading games</h2><div class="grid">' +
    card('house fees, all time', sgn(M.trades.feesMicro)) + card('house fees, last 24h', sgn(M.last24h.feesMicro)) +
    card('LP pool on trades, all time', sgn(M.trades.lpMicro)) + card('LP pool, last 24h', sgn(M.last24h.lpMicro)) +
    card('LP cap', usd(M.lpCapMicro)) + card('above the cap, to buyback', usd(Math.max(0, M.trades.lpMicro - M.lpCapMicro)), M.trades.lpMicro > M.lpCapMicro ? 'warn' : '') +
    card('house + LP, all time', sgn(M.trades.houseMicro)) + card('staked, last 24h', usd(M.last24h.stakedMicro)) +
    '</div><h2>PERPS</h2><div class="grid">' +
    card('trades', n(M.trades.count)) + card('open now', n(M.trades.open)) + card('trades, 24h', n(M.last24h.trades)) + card('liquidations', n(M.trades.liquidations)) +
    '</div><h2>predictions (CANDLES + UP/DOWN)</h2><div class="grid">' +
    card('games', n(M.candles.games)) + card('open now', n(M.candles.open)) + card('games, 24h', n(M.candles.last24h)) + card('liquidations', n(M.candles.liquidated)) +
    card('staked, all time', usd(M.candles.stakedMicro)) + card('LIQ minted', n(M.candles.liq)) +
    card('UP/DOWN trades', n((M.candles.updown || {}).trades || 0)) + card('UP/DOWN staked', usd((M.candles.updown || {}).stakedMicro || 0)) +
    '</div><h2>the old tournament ticket</h2><div class="grid">' +
    card('came by invite', n(D.tourney.invited)) + card('at ' + n(D.tourney.bar) + ' LIQ', n(D.tourney.qualified)) + card('tickets', n(D.tourney.tickets) + ' / ' + n(D.tourney.cap)) +
    '</div><div class="card" style="margin-top:12px"><div class="k">house fees a day, $ (trading)</div>' + spark(M.perDay || [], 'house') + '</div>' + trades();
}

function wallets() {
  if (!W) return '<p class="sub">Asking the chains…</p>';
  const pending = (D.withdrawals || []).filter((w) => ['pending', 'sending'].includes(w.status));
  const rows = W.wallets.map((w) => {
    const owed = pending.filter((x) => x.chain === w.id).reduce((a, x) => a + x.amount_micro, 0);
    const native = w.hotNative == null ? '—' : (w.hotNative / Math.pow(10, w.nativeDecimals)).toFixed(4) + ' ' + w.nativeUnit;
    const short_ = w.hot && w.hotMicro != null && w.hotMicro < owed;
    return '<tr><td>' + esc(w.label) + (w.offered ? ' <span class="pill confirmed">offered</span>' : '') + '</td>' +
      '<td>' + addr(w.deposit) + '</td><td>' + (w.depositMicro == null ? '—' : usd(w.depositMicro) + ' ' + w.symbol) + '</td>' +
      '<td>' + addr(w.hot) + '</td><td class="' + (short_ ? 'down' : '') + '">' + (w.hotMicro == null ? '—' : usd(w.hotMicro) + ' ' + w.symbol) + '</td>' +
      '<td>' + native + '</td><td>' + (owed ? usd(owed) : '—') + '</td></tr>';
  });
  return '<h2>wallets — deposit (LP) and hot (payouts)</h2>' +
    table(['network', 'deposit address', 'deposit balance', 'hot wallet', 'hot balance', 'hot gas', 'queued to pay'], rows) +
    '<p class="sub" style="margin-top:10px">Withdrawals open on: ' + (W.withdrawOpen.length ? esc(W.withdrawOpen.join(', ')) : 'none') +
    '. The hot wallet should hold only what the day\\'s withdrawals need, plus gas. Keys live only in the relay\\'s .env.</p>' +
    '<button class="ghost" onclick="loadWallets()">refresh balances</button>';
}

function players() {
  const q = filter.toLowerCase();
  const BP = new Map(((D.arena || {}).byPlayer || []).map((x) => [x.player_id, x]));
  const rows = (D.rows || []).filter((r) => !q || [r.id, r.wallet_sol, r.wallet_evm, r.display].some((x) => (x || '').toLowerCase().includes(q))).map((r) => {
    const w = r.wallet_sol || r.wallet_evm || r.display || r.id, t_ = BP.get(r.id) || {};
    return '<tr><td>' + addr(w) + (r.blocked ? ' <span class="pill unknown">on hold</span>' : '') +
      (r.review_at ? ' <span class="pill unknown" title="' + esc(r.review_reason || '') + '">review</span>' : '') + '</td>' +
      '<td>' + usd(r.credit_micro) + '</td><td>' + n(r.liq) + '</td><td>' + n(t_.entries || 0) + '</td><td>' + n(t_.wins || 0) + '</td><td>' + sgn((t_.prizes_micro || 0) - (t_.entries_micro || 0)) + '</td>' +
      '<td>' + n(r.trades) + '</td><td>' + sgn(r.trade_pnl || 0) + '</td>' +
      '<td>' + usd(r.paid_micro) + '</td><td>' + usd(r.withdrawn_micro) + '</td><td>' + n(r.invited) + '/' + n(r.qualified) + '</td>' +
      '<td>' + (r.ticket_no ? '№' + String(r.ticket_no).padStart(6, '0') : '—') + '</td><td>' + when(Math.max(r.last_seen || 0, r.last_trade || 0)) + '</td>' +
      '<td><button class="ghost" onclick="credit(' + jsArg(r.id) + ')">± credit</button> ' +
      '<button class="ghost" onclick="hold(' + jsArg(r.id) + ',' + (r.blocked ? 'false' : 'true') + ')">' + (r.blocked ? 'release' : 'hold') + '</button>' +
      (r.review_at ? ' <button class="ghost" onclick="clearReview(' + jsArg(r.id) + ',' + jsArg(r.review_reason || '') + ')">clear review</button>' : '') + '</td></tr>';
  });
  const adj = (D.adjustments || []).map((a) => '<tr><td>' + when(a.at) + '</td><td>' + addr(a.wallet) + '</td><td>' + sgn(a.delta_micro) + '</td><td style="text-align:left">' + esc(a.note) + '</td></tr>');
  return '<h2>players</h2><div class="row"><input placeholder="search wallet or id" value="' + esc(filter) + '" oninput="filter=this.value;render();this.focus();this.setSelectionRange(this.value.length,this.value.length)" style="max-width:360px"></div>' +
    table(['wallet', 'USDC', 'LIQ', 'paid matches', 'won', 'match net', 'old trades', 'old trade P&L', 'deposited', 'withdrawn', 'invited/count', 'ticket', 'last seen', ''], rows) +
    '<h2>manual adjustments</h2>' + table(['when', 'wallet', 'amount', 'note'], adj);
}
async function credit(id) {
  const amt = prompt('Adjust balance by how many USDC? (negative to take away)');
  if (amt == null || !Number(amt)) return;
  const note = prompt('Why? (kept with the change)');
  if (!note) return;
  const r = await api('/admin/action', { kind: 'credit', player: id, deltaMicro: Math.round(Number(amt) * 1e6), note });
  alert(r.ok ? 'Done — balance now ' + usd(r.creditMicro) : 'Refused: ' + r.reason); refresh();
}
async function clearReview(id, why) {
  if (!confirm('Held for review: ' + why + ' — clear it? Their withdrawals go through again, and only trades from now on are judged.')) return;
  const r = await api('/admin/action', { kind: 'review-clear', player: id });
  if (!r.ok) alert('Refused'); refresh();
}
async function hold(id, blocked) {
  if (!confirm(blocked ? 'Put this player on hold? They cannot open trades or withdraw.' : 'Release this player?')) return;
  const r = await api('/admin/action', { kind: 'block', player: id, blocked });
  if (!r.ok) alert('Refused'); refresh();
}

function withdrawals() {
  const rows = (D.withdrawals || []).map((w) => {
    const open = ['unknown', 'pending', 'sending', 'sent'].includes(w.status);
    return '<tr><td>#' + w.id + '</td><td>' + when(w.requested_at) + '</td><td>' + addr(w.wallet) + '</td><td>' + esc(w.chain) + '</td>' +
      '<td>' + usd(w.amount_micro) + '</td><td><span class="pill ' + esc(w.status) + '">' + esc(w.status) + '</span></td>' +
      '<td>' + tx(w.chain, w.ref) + '</td><td style="text-align:left;max-width:260px;overflow:hidden;text-overflow:ellipsis" title="' + esc(w.error) + '">' + esc(w.error || '') + '</td>' +
      '<td>' + (w.status === 'unknown' ? '<button class="ghost" onclick="resolve(' + w.id + ',\\'confirmed\\')">it left ✓</button> <button class="ghost" onclick="resolve(' + w.id + ',\\'refund\\')">refund</button>' : '') + '</td></tr>';
  });
  return '<h2>withdrawals</h2><p class="sub">"unknown" means it was broadcast but not confirmed, or the relay stopped mid-send. Check the reference on an explorer: if the money arrived, mark it as left; if the transaction does not exist or failed, refund.</p>' +
    table(['id', 'asked', 'to', 'network', 'amount', 'status', 'tx', 'note', ''], rows);
}
async function resolve(id, outcome) {
  const note = prompt(outcome === 'confirmed' ? 'Confirm it left — what did you check?' : 'Refund to the player\\'s balance — why?');
  if (!note) return;
  const r = await api('/admin/action', { kind: 'withdrawal', id, outcome, note });
  alert(r.ok ? 'Done' : 'Refused: ' + r.reason); refresh();
}

function perpsTable() {
  const rows = (D.trades || []).map((t) => '<tr><td>' + when(t.opened_at) + '</td><td>' + addr(t.wallet) + '</td><td>' + esc(t.coin) + '</td>' +
    '<td>' + (t.dir === 1 ? '<span class="up">long</span>' : '<span class="down">short</span>') + '</td><td>' + usd(t.stake_micro) + '</td><td>' + n(t.leverage) + 'x</td>' +
    '<td>' + Number(t.px_open).toPrecision(6) + '</td><td>' + (t.px_close == null ? '—' : Number(t.px_close).toPrecision(6)) + '</td>' +
    '<td>' + (t.m == null ? '—' : Number(t.m).toFixed(2) + 'x') + '</td><td>' + (t.closed_at == null ? '<span class="warn">open</span>' : t.liquidated ? '<span class="down">liquidated</span>' : sgn((t.payout_micro || 0) - t.stake_micro)) + '</td>' +
    '<td>' + (t.liq ? n(t.liq) : '—') + '</td><td style="text-align:left">' + esc(t.note || '') + '</td></tr>');
  return '<h2>PERPS — last ' + (D.trades || []).length + ' trades</h2>' + table(['opened', 'wallet', 'coin', 'side', 'stake', 'leverage', 'in', 'out', 'M', 'result', 'LIQ', 'note'], rows);
}

function gamesTable(kind) {
  const list = (D.candleGames || []).filter((g) => g.game === kind);
  const games = list.map((g) => '<tr><td>' + when(g.lock_at) + '</td><td>' + addr(g.wallet) + '</td>' +
    '<td>' + (g.game === 'updown' ? 'UP/DOWN' : 'CANDLES') + '</td>' +
    '<td style="font-family:monospace">' + esc(g.game === 'updown'
      ? (String(g.calls)[0] === 'D' ? '▼ ' : '▲ ') + String(g.calls).slice(1) + 's'
      : String(g.calls).replace(/G/g, '▲').replace(/R/g, '▼')) + '</td><td>' + usd(g.stake_micro) + '</td><td>' + usd(g.fee_micro) + '</td>' +
    '<td>' + (g.game === 'updown' ? '—' : g.streak == null ? '—' : n(g.streak)) + '</td>' +
    '<td>' + (g.status === 'open' ? '<span class="warn">open</span>' : g.status === 'void' ? 'void, refunded' : g.status === 'lost' ? '<span class="down">liquidated</span>' : sgn((g.payout_micro || 0) - g.stake_micro)) + '</td>' +
    '<td>' + (g.liq ? n(g.liq) : '—') + '</td></tr>');
  const name = kind === 'updown' ? 'UP/DOWN' : 'CANDLES';
  return '<h2>' + name + ' — last ' + list.length + (kind === 'updown' ? ' trades' : ' games') + '</h2>' +
    table(['called', 'wallet', 'game', 'calls', 'stake', 'fee', 'streak', 'result', 'LIQ'], games);
}

// The Trades tab — 4 Nov 2026: usage first, then each game's own list. PERPS, UP/DOWN and CANDLES used to be one page
// with the PREDICTIONS games under 150 PERPS rows, where nobody scrolled to them.
const TSUB = [['usage', 'Usage'], ['perps', 'PERPS'], ['updown', 'UP/DOWN'], ['candles', 'CANDLES']];
const TPER = [['d1', '24h'], ['d7', '7 days'], ['all', 'all time']];
let tsub = localStorage.getItem('liq.admin.tsub') || 'usage';
let tper = localStorage.getItem('liq.admin.tper') || 'd7';
function tsubGo(i) { tsub = TSUB[i][0]; localStorage.setItem('liq.admin.tsub', tsub); render(); }
function tperGo(i) { tper = TPER[i][0]; localStorage.setItem('liq.admin.tper', tper); render(); }
const pctOf = (a, b) => b ? (100 * a / b).toFixed(a && 100 * a / b < 10 ? 1 : 0) + '%' : '—';
// One row of a share: label, a bar to scale, the percentage, the count and (optionally) a second figure.
function shares(title, items, extra) {
  const total = items.reduce((a, x) => a + x.n, 0);
  const max = Math.max(1, ...items.map((x) => x.n));
  const rows = items.map((x) => '<tr><td>' + esc(x.label) + '</td><td><div class="bar' + (x.red ? ' red' : '') + '" style="margin:0"><i style="width:' + (100 * x.n / max).toFixed(1) + '%"></i></div></td>' +
    '<td>' + pctOf(x.n, total) + '</td><td>' + (x.count ?? n(x.n)) + '</td>' + (extra ? '<td>' + (x.extra ?? '') + '</td>' : '') + '</tr>');
  return '<div class="card"><div class="k">' + title + '</div>' + (total ? '<table>' + rows.join('') + '</table>' : '<p class="sub" style="margin:8px 0 0">nothing yet</p>') + '</div>';
}
function usageView() {
  const U = (D.usage || {})[tper];
  if (!U) return '<p class="sub">no usage data — the relay is older than this page</p>';
  const G = U.games, all = G.perps.trades + G.updown.trades + G.candles.trades;
  const allStaked = G.perps.stakedMicro + G.updown.stakedMicro + G.candles.stakedMicro;
  const per = '<div class="row" style="margin:6px 0 2px">' + TPER.map(([id, l], i) => '<button class="tab' + (tper === id ? ' on' : '') + '" onclick="tperGo(' + i + ')">' + l + '</button>').join('') + '</div>';
  const P = U.perps, UD = U.updown, C = U.candles;
  const udDone = UD.won + UD.lost, cdDone = C.won + C.lost;
  return per + '<p class="sub">Staked trades and games only — FREE never reaches the relay. ' + n(all) + ' in all, ' + usd(allStaked) + ' staked.</p>' +
    '<div class="usage">' +
    shares('trades by game', [
      { label: 'PERPS', n: G.perps.trades, extra: n(G.perps.players) + ' players' },
      { label: 'UP/DOWN', n: G.updown.trades, extra: n(G.updown.players) + ' players' },
      { label: 'CANDLES', n: G.candles.trades, extra: n(G.candles.players) + ' players' }], true) +
    shares('money staked by game', [
      { label: 'PERPS', n: G.perps.stakedMicro, extra: usd(G.perps.stakedMicro) },
      { label: 'UP/DOWN', n: G.updown.stakedMicro, extra: usd(G.updown.stakedMicro) },
      { label: 'CANDLES', n: G.candles.stakedMicro, extra: usd(G.candles.stakedMicro) }].map((x) => ({ label: x.label, n: x.n, count: x.extra }))) +
    shares('stakes chosen, every game', U.stakes.map((x) => ({ label: x.label, n: x.trades, extra: usd(x.stakedMicro) })), true) +
    shares('PERPS — side', [{ label: 'long', n: P.long }, { label: 'short', n: P.short, red: true }]) +
    shares('PERPS — how it ended', [{ label: 'closed in profit', n: P.won }, { label: 'closed at a loss', n: Math.max(0, P.long + P.short - P.won - P.liquidated - P.open), red: true },
      { label: 'liquidated', n: P.liquidated, red: true }, { label: 'open now', n: P.open }]) +
    shares('PERPS — leverage', P.leverage.map((x) => ({ label: n(x.leverage) + 'x', n: x.trades }))) +
    shares('UP/DOWN — window', UD.windows.map((x) => ({ label: x.seconds + ' s', n: x.trades, extra: 'won ' + pctOf(x.won, x.settled) })), true) +
    shares('UP/DOWN — direction', [{ label: '▲ UP', n: UD.up }, { label: '▼ DOWN', n: UD.windows.reduce((a, x) => a + x.trades, 0) - UD.up, red: true }]) +
    shares('UP/DOWN — result · ' + pctOf(UD.won, udDone) + ' of settled won', [{ label: 'won', n: UD.won }, { label: 'lost', n: UD.lost, red: true }, { label: 'void, refunded', n: UD.void }, { label: 'open now', n: UD.open }]) +
    shares('CANDLES — calls', C.patterns.map((x) => ({ label: x.label, n: x.trades }))) +
    shares('CANDLES — streak reached', C.reach.map((x) => ({ label: x.streak + (x.streak >= 3 ? ' · paid' : ' · liquidated'), n: x.games, red: x.streak < 3 }))) +
    shares('CANDLES — result · ' + pctOf(C.won, cdDone) + ' of settled paid', [{ label: 'paid', n: C.won }, { label: 'liquidated', n: C.lost, red: true }, { label: 'void, refunded', n: C.void }, { label: 'open now', n: C.open }]) +
    '</div>' + (C.greenShare == null ? '' : '<p class="sub" style="margin-top:10px">CANDLES: ' + (100 * C.greenShare).toFixed(0) + '% of all candles called were ▲ green.</p>');
}
function trades() {
  const sub = '<div class="row" style="margin:6px 0">' + TSUB.map(([id, l], i) => {
    const c = id === 'perps' ? (D.trades || []).length : id === 'usage' ? null : (D.candleGames || []).filter((g) => g.game === id).length;
    return '<button class="tab' + (tsub === id ? ' on' : '') + '" onclick="tsubGo(' + i + ')">' + l + (c == null ? '' : ' (' + c + ')') + '</button>';
  }).join('') + '</div>';
  return sub + (tsub === 'perps' ? perpsTable() : tsub === 'updown' || tsub === 'candles' ? gamesTable(tsub) : usageView());
}

function deposits() {
  const rows = (D.deposits || []).map((y) => '<tr><td>' + when(y.seen_at) + '</td><td>' + esc(y.chain) + '</td><td>' + addr(y.from_addr) + '</td>' +
    '<td>' + usd(y.amount) + '</td><td>' + (y.credited ? '<span class="up">credited</span>' : '<span class="warn">unclaimed</span>') + '</td>' +
    '<td>' + addr(y.wallet) + '</td><td>' + tx(y.chain, y.ref) + '</td></tr>');
  return '<h2>deposits</h2><p class="sub">"unclaimed" arrived from a wallet nobody has signed in with — it is credited automatically the moment its owner signs in.</p>' +
    table(['seen', 'network', 'from', 'amount', 'state', 'player', 'tx'], rows);
}

function settings() {
  if (!S) return '<p class="sub">Loading…</p>';
  const st = S.settings, w = st.withdraw, m = st.money;
  const nets = S.chains.map((c) => '<label style="flex-direction:row;align-items:center;gap:8px;color:var(--fg)"><input type="checkbox" class="net" value="' + c.id + '"' + (st.payChains.includes(c.id) ? ' checked' : '') + '> ' + esc(c.label) + ' (' + esc(c.symbol) + ')</label>').join('');
  const addrs = S.chains.map((c) => '<label>' + esc(c.label) + ' deposit address' +
    '<input class="dep" data-id="' + c.id + '" value="' + esc(st.depositAddress[c.id] || '') + '" placeholder="' + esc(c.envAddress ? 'from .env: ' + c.envAddress : 'not set') + '"></label>').join('');
  const u = (x) => (x / 1e6);
  return '<h2>networks for deposits and withdrawals</h2><div class="row">' + nets + '</div>' +
    '<p class="sub">Watchers keep reading every network with an address, so money sent to one you close is still credited.</p>' +
    '<h2>deposit (LP) addresses</h2><div class="form">' + addrs + '</div>' +
    '<p class="sub">Leave empty to use the address in the relay\\'s .env. Changing one makes the watcher read the new address from its recent history.</p>' +
    '<h2>payout (hot) wallet</h2><div class="form">' +
      '<label>Solana — pays withdrawals<input readonly value="' + esc(S.hot && S.hot.solana ? S.hot.solana : 'no key installed') + '"></label>' +
      (S.hot && S.hot.evm ? '<label>EVM — pays withdrawals<input readonly value="' + esc(S.hot.evm) + '"></label>' : '') +
    '</div><p class="sub">Read from the key in the relay\\'s .env (WITHDRAW_KEY_SOL) and never settable here. Fund it with USDC for a day of withdrawals plus some SOL for fees; balances are on the Wallets tab.</p>' +
    '<h2>withdrawals</h2><div class="form">' +
      '<label style="flex-direction:row;align-items:center;gap:8px;color:var(--fg)"><input type="checkbox" id="wen"' + (w.enabled ? ' checked' : '') + '> withdrawals open</label>' +
      '<label>minimum, USDC<input id="wmin" type="number" step="0.01" value="' + u(w.minMicro) + '"></label>' +
      '<label>maximum per withdrawal, USDC<input id="wmax" type="number" step="0.01" value="' + u(w.maxMicro) + '"></label>' +
      '<label>per player per 24 h, USDC<input id="wday" type="number" step="0.01" value="' + u(w.dailyMicro) + '"></label>' +
      '<label>everyone per 24 h, USDC<input id="wall" type="number" step="0.01" value="' + u(w.globalDailyMicro) + '"></label>' +
    '</div><h2>alerts — Telegram</h2><div class="form">' +
      '<label>alert when payout USDC is below<input id="alusdc" type="number" step="0.01" value="' + u(st.alerts.lowUsdcMicro) + '"></label>' +
      '<label>alert when payout SOL is below<input id="alsol" type="number" step="0.001" value="' + (st.alerts.lowSolLamports / 1e9) + '"></label>' +
    '</div><p class="sub">' + (S.alertsConfigured
      ? 'Telegram is configured. Alerts go out when the payout wallet runs low (checked every 5 minutes) and when a withdrawal is turned away for want of funds — at most one of each an hour.'
      : 'Telegram is not configured: add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to the relay\\'s .env and restart it.') +
    '</p><div class="row"><button class="ghost" onclick="testAlert()">Send a test alert</button><span id="amsg"></span></div>' +
    '<h2>COIN RUN</h2><div class="form">' +
      '<label>smallest stake, dollars<input id="smin" type="number" step="1" value="' + m.stakeMin + '"></label>' +
      '<label>largest stake, dollars<input id="smax" type="number" step="1" value="' + m.stakeMax + '"></label>' +
      '<label>leverages, comma-separated<input id="levs" value="' + m.leverages.join(', ') + '"></label>' +
      '<label>default leverage<input id="deflev" type="number" value="' + m.defaultLeverage + '"></label>' +
      '<label>payout cap, × stake (empty = off)<input id="cap" type="number" step="0.1" value="' + (m.payoutCap == null ? '' : m.payoutCap) + '"></label>' +
    '</div><p class="sub">COIN RUN rules apply to sessions that start after saving. A payout cap of 3 is the measured recommendation before withdrawals are open.</p>' +
    '<div class="row" style="margin-top:14px"><button onclick="saveSettings()">Save settings</button><span id="smsg"></span></div>';
}
async function saveSettings() {
  const num = (id) => Math.round(Number(document.getElementById(id).value) * 1e6);
  const list = (id) => document.getElementById(id).value.split(',').map((x) => Number(x.trim())).filter((x) => x);
  const cap = document.getElementById('cap').value.trim();
  const body = {
    payChains: [...document.querySelectorAll('.net')].filter((x) => x.checked).map((x) => x.value),
    depositAddress: Object.fromEntries([...document.querySelectorAll('.dep')].map((x) => [x.dataset.id, x.value.trim()])),
    withdraw: { enabled: document.getElementById('wen').checked, minMicro: num('wmin'), maxMicro: num('wmax'), dailyMicro: num('wday'), globalDailyMicro: num('wall') },
    money: { stakeMin: Number(document.getElementById('smin').value), stakeMax: Number(document.getElementById('smax').value), leverages: list('levs'), defaultLeverage: Number(document.getElementById('deflev').value), payoutCap: cap ? Number(cap) : null },
    alerts: { lowUsdcMicro: num('alusdc'), lowSolLamports: Math.round(Number(document.getElementById('alsol').value) * 1e9) },
  };
  const r = await api('/admin/settings', body);
  const msg = document.getElementById('smsg');
  if (r.ok) { S.settings = r.settings; msg.className = 'ok'; msg.textContent = 'Saved.'; }
  else { msg.className = 'err'; msg.textContent = r.reason; }
}
/* The opens gate, on every tab: new COIN RUN positions stop, closing goes on. */
function pauseBar() {
  return D.paused
    ? '<div class="card" style="border-color:var(--brand);margin-bottom:14px;display:flex;align-items:center;gap:14px;flex-wrap:wrap">' +
      '<b style="color:var(--brand)">PAID GAMES PAUSED</b><span style="color:var(--muted)">no paid seat can be taken; matches on play out; FREE is open</span>' +
      '<button onclick="setPause(false)" style="margin-left:auto">Resume paid games</button></div>'
    : '<div style="display:flex;justify-content:flex-end;margin-bottom:14px">' +
      '<button onclick="setPause(true)" style="background:var(--brand);color:#fff;border-color:var(--brand)">Pause paid games</button></div>';
}
async function setPause(p) {
  if (!confirm(p ? 'Pause paid games? No paid seat (TOURNEY or a FILL & GO room) can be taken; matches on play out, FREE stays open.' : 'Open paid games again?')) return;
  const r = await api('/admin/action', { kind: 'pause', paused: p });
  if (r.ok) { D.paused = r.paused; render(); } else alert(r.reason || 'failed');
}
async function testAlert() {
  const r = await api('/admin/action', { kind: 'test-alert' });
  const m = document.getElementById('amsg');
  m.className = r.ok ? 'ok' : 'err';
  m.textContent = r.ok ? 'Sent — check Telegram.' : r.reason;
}
/*
 * The blog — 19 Oct 2026. Posts are Markdown, rendered by the relay and served
 * at liq.fun/blog through a Pages Function; a save clears the rendered pages,
 * so the sitemap, the feed and llms.txt follow within a minute.
 */
let B = null, E = null, slugTouched = false;
async function loadBlog() { B = await api('/admin/blog'); render(); if (E) hints(); }
const slugify = (s) => s.normalize('NFKD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
function blog() {
  if (!B) return '<p class="sub">Loading…</p>';
  if (E) return editor();
  const rows = B.posts.map((p) => '<tr><td style="white-space:normal;text-align:left">' + esc(p.title) + '</td><td>/blog/' + esc(p.slug) +
    '</td><td><span class="pill ' + (p.published ? 'confirmed' : 'failed') + '">' + (p.published ? 'published' : 'draft') + '</span></td><td>' +
    when(p.publishedAt) + '</td><td>' + when(p.updatedAt) + '</td><td><button class="ghost" onclick="editPost(' + p.id + ')">edit</button>' +
    (p.published ? ' <a target="_blank" rel="noreferrer" href="https://liq.fun/blog/' + esc(p.slug) + '">view ↗</a>' : '') + '</td></tr>');
  return '<div class="row" style="justify-content:space-between"><h2 style="margin:0">posts</h2><button onclick="editPost(0)">New post</button></div>' +
    table(['title', 'address', 'state', 'published', 'edited', ''], rows) +
    '<p class="sub">Published posts appear at liq.fun/blog, in the sitemap, the RSS feed and llms.txt within a minute. Changing the address of a published post breaks every link to the old one.</p>';
}
function editPost(id) {
  E = id ? Object.assign({}, B.posts.find((p) => p.id === id)) : { slug: '', title: '', description: '', body: '', cover: '', published: false };
  slugTouched = !!id; render(); hints();
}
function editor() {
  const p = E;
  const lab = (t, hint, input) => '<label>' + t + ' <span id="' + hint + '"></span>' + input + '</label>';
  return '<div class="row" style="justify-content:space-between"><h2 style="margin:0">' + (p.id ? 'edit post' : 'new post') +
    '</h2><button class="ghost" onclick="E=null;render()">← all posts</button></div>' +
    '<div class="form" style="grid-template-columns:1fr;margin-top:10px">' +
    lab('title — the page title and the headline', 'h-title', '<input id="bt" value="' + esc(p.title) + '" oninput="onTitle()">') +
    lab('address — liq.fun/blog/', 'h-slug', '<input id="bs" value="' + esc(p.slug) + '" oninput="slugTouched=true;hints()" placeholder="lower-case-words-with-hyphens">') +
    lab('description — the search snippet and the link card', 'h-desc', '<input id="bd" value="' + esc(p.description) + '" oninput="hints()">') +
    lab('cover image — https:// or /path, 1200×630 is best; empty uses the site card', 'h-cover', '<input id="bc" value="' + esc(p.cover) + '" oninput="hints()">') +
    lab('body — Markdown', 'h-body', '<textarea id="bb" rows="26" oninput="hints()">' + esc(p.body) + '</textarea>') +
    '<p class="sub" style="margin:0">## heading · ### subheading · **bold** · *italic* · [link](https://…) · ![alt](https://…/image.png "caption") · - list · 1. list · &gt; quote · \`\`\` code \`\`\` · ---</p>' +
    '<label style="flex-direction:row;align-items:center;gap:8px;color:var(--fg)"><input type="checkbox" id="bp"' + (p.published ? ' checked' : '') + ' onchange="hints()"> published</label>' +
    '</div><div class="row" style="margin-top:12px"><button onclick="savePost()">Save</button><button class="ghost" onclick="previewPost()">Preview</button>' +
    (p.id ? '<button class="red" onclick="deletePost()" style="margin-left:auto">Delete</button>' : '') + '<span id="bmsg"></span></div>' +
    '<div id="pv" style="margin-top:18px;border:1px solid var(--line);border-radius:12px;overflow:hidden"></div>';
}
const fval = (id) => document.getElementById(id).value.trim();
function fields() {
  return { id: E.id, title: fval('bt'), slug: fval('bs'), description: fval('bd'), cover: fval('bc'),
    body: document.getElementById('bb').value, published: document.getElementById('bp').checked };
}
function onTitle() { if (!slugTouched) document.getElementById('bs').value = slugify(document.getElementById('bt').value); hints(); }
/* What the search snippet and the article will look like, judged as you type. */
function hints() {
  if (!E || !document.getElementById('bt')) return;
  const f = fields(); Object.assign(E, f);
  const set = (id, text, ok) => { const el = document.getElementById(id); el.textContent = '· ' + text; el.className = ok ? 'up' : 'warn'; };
  const words = (f.body.match(/[A-Za-z0-9]+/g) || []).length, heads = (f.body.match(/^#{2,4} /gm) || []).length;
  set('h-title', f.title.length + ' characters' + (f.title.length > 60 ? ' — search results cut after about 60' : ''), f.title.length > 0 && f.title.length <= 60);
  set('h-slug', f.slug ? f.slug : 'needed', /^[a-z0-9]+(-[a-z0-9]+)*$/.test(f.slug));
  set('h-desc', f.description.length + ' characters — aim for 70 to 160', f.description.length >= 70 && f.description.length <= 160);
  set('h-cover', f.cover ? 'set' : 'none — the post uses the site card', true);
  set('h-body', words + ' words, ' + heads + ' subheadings' + (words < 300 ? ' — 300 or more ranks better' : '') + (heads < 2 && words >= 300 ? ' — use ## subheadings, answers get quoted by them' : ''), words >= 300 && heads >= 2);
}
async function savePost() {
  const r = await api('/admin/blog/save', fields());
  if (!r.ok) { const m = document.getElementById('bmsg'); m.className = 'err'; m.textContent = r.reason || 'failed'; return; }
  E = r.post; slugTouched = true; B = await api('/admin/blog'); render(); hints();
  const m = document.getElementById('bmsg'); m.className = 'ok';
  m.textContent = r.post.published ? 'Saved — live at liq.fun/blog/' + r.post.slug + ' within a minute.' : 'Saved as a draft.';
}
async function previewPost() {
  const r = await api('/admin/blog/render', fields());
  const host = document.getElementById('pv');
  const root = host.shadowRoot || host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>' + r.css + '</style><div class="blog">' + r.html + '</div>';
}
async function deletePost() {
  if (!confirm('Delete this post for good? Its address will answer 404.')) return;
  const r = await api('/admin/blog/delete', { id: E.id });
  if (!r.ok) { alert(r.reason || 'failed'); return; }
  E = null; loadBlog();
}
boot();
setInterval(refresh, 15000);
</script></body></html>`;
