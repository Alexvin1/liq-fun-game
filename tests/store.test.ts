import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CONFIG } from '../src/engine/config.ts';
import { openStore, publicHandle } from '../server/store.ts';
import { createSession } from '../server/session.ts';
import type { SessionResult } from '../server/score.ts';

const result = (balance: number, eliminated = false): SessionResult => ({
  balance,
  eliminated,
  rounds: [],
  rejected: 0,
  entries: [],
});

function store() {
  return openStore(':memory:');
}

function save(
  s: ReturnType<typeof store>,
  id: string,
  balance: number,
  opts: { player?: string; complete?: boolean; eliminated?: boolean } = {},
) {
  const session = createSession(id, 1_000, 2_000);
  session.closedAt = 3_000;
  session.decisions.push({ t: 1_500, kind: 'open', dir: 1, seq: 0, arrivedAt: 2_600 });
  session.decisions.push({ t: 1_800, kind: 'stop', seq: 1, arrivedAt: 2_900 });
  s.saveSession(session, result(balance, opts.eliminated), {
    coin: 'HYPE',
    complete: opts.complete ?? true,
    playerId: opts.player ?? null,
  });
}

test('a session is stored with its decisions, or not at all', () => {
  const s = store();
  save(s, 'a', 11_000);
  const rows = s.db.prepare('select * from decisions where session_id = ?').all('a');
  assert.equal(rows.length, 2, 'the audit trail is stored beside the result');
  assert.equal(s.db.prepare('select pnl from sessions where id = ?').get('a')!.pnl,
    11_000 - CONFIG.BANK_START);
  s.close();
});

test('a player is told their place on the same board the top ten come from', () => {
  const s = store();
  for (const [p, bal] of [['p1', 14_000], ['p2', 12_000], ['p3', 11_000]] as const) {
    s.upsertPlayer(p, 'web3', p, null);
    save(s, `s-${p}`, bal, { player: p });
  }
  s.upsertPlayer('p4', 'web3', 'p4', null);
  save(s, 's-p4-broken', 99_000, { player: 'p4', complete: false });

  assert.equal(s.rankOf('HYPE', 'p3')?.rank, 3);
  assert.equal(s.rankOf('HYPE', 'p3')?.row.coins, 1_000);
  assert.equal(s.rankOf('HYPE', 'p1')?.rank, 1);
  assert.equal(s.rankOf('HYPE', 'p4'), null, 'an interrupted run is not a place');
  assert.equal(s.rankOf('LIT', 'p1'), null, 'and the board is per room');
  // The order is the board's order, so the place and the row agree.
  assert.deepEqual(s.leaderboard('HYPE').map((r) => r.playerId), ['p1', 'p2', 'p3']);
  s.close();
});

test('interrupted sessions are kept but never counted', () => {
  // The balance carries across all ten rounds, so half of one is not a score
  // and cannot be part of a total either.
  const s = store();
  s.upsertPlayer('p1', 'google', 'a', null);
  save(s, 'whole', 11_000, { player: 'p1', complete: true });
  save(s, 'broken', 99_000, { player: 'p1', complete: false });
  const board = s.leaderboard('HYPE');
  assert.equal(board.length, 1);
  assert.equal(board[0].coins, 1_000, 'only the whole one');
  assert.equal(board[0].sessions, 1);
  assert.equal(s.db.prepare('select count(*) c from sessions').get()!.c, 2, 'both are stored');
  s.close();
});

test('coins only ever go up: a losing run adds nothing', () => {
  /*
   * Reversed on 31 Aug 2026. Losses used to subtract, and the argument for
   * that is kept here because it did not stop being true: counting only the
   * runs that went well makes coins a measure of how often somebody pressed
   * start, and with `E[M]` at 1.251 and no entry cap, a run bought is very
   * likely a run that adds. Coins therefore track runs bought.
   *
   * `max(pnl, 0)` per session, not on the total — a bad tournament must not
   * eat what an earlier good one earned, which flooring the sum would allow.
   */
  const s = store();
  s.upsertPlayer('p1', 'web3', 'sub-1', '0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1');
  save(s, 'up', 13_000, { player: 'p1' });     // +3000
  save(s, 'down', 9_000, { player: 'p1' });    // -1000, worth nothing
  save(s, 'up2', 10_500, { player: 'p1' });    //  +500
  const [row] = s.leaderboard('HYPE');
  assert.equal(row.coins, 3_500, 'the losing run is skipped, not subtracted');
  assert.equal(row.sessions, 3, 'but it still counts as a run played');
  assert.equal(row.best, 3_000, 'the best single run is kept for context');
  assert.deepEqual(s.coinsFor('p1', 'HYPE'), { coins: 3_500, sessions: 3 });
  s.close();
});

test('the corner and the board agree about a losing run', () => {
  // Two queries, one rule. They are read side by side — the total in the
  // corner and the same player's row on the board — so a difference between
  // them is a bug somebody notices immediately.
  const s = store();
  s.upsertPlayer('p1', 'web3', 'sub-1', null);
  save(s, 'bad', 4_000, { player: 'p1' });
  assert.deepEqual(s.coinsFor('p1', 'HYPE'), { coins: 0, sessions: 1 });
  assert.equal(s.leaderboard('HYPE')[0].coins, 0);
  s.close();
});

test('the board ranks on the total, not on anyone best run', () => {
  const s = store();
  s.upsertPlayer('steady', 'google', 'a', null);
  s.upsertPlayer('spiky', 'google', 'b', null);
  // `spiky` has the better single session; `steady` has more in total.
  save(s, 's1', 11_000, { player: 'steady' });
  save(s, 's2', 11_000, { player: 'steady' });
  save(s, 's3', 11_000, { player: 'steady' });
  save(s, 'k1', 12_500, { player: 'spiky' });
  const board = s.leaderboard('HYPE');
  assert.deepEqual(board.map((r) => r.coins), [3_000, 2_500]);
  assert.ok(board[0].playerId === 'steady');
  assert.equal(board[1].best, 2_500, 'and the better single run is still visible');
  s.close();
});

test('being wiped out costs the coins that run would have earned, and no more', () => {
  /*
   * The old board ranked one session per player and put every eliminated run
   * below every surviving one. That rule is gone by construction, and so is
   * the one that replaced it: elimination used to subtract the whole bank from
   * the total, and now it simply earns nothing.
   *
   * What it still costs is the dollar the run was bought with and the thirteen
   * minutes spent on it. Recorded rather than silently dropped.
   */
  const s = store();
  s.upsertPlayer('p1', 'web3', 'a', null);
  save(s, 'good', 14_000, { player: 'p1' });                       // +4000
  save(s, 'wiped', 0, { player: 'p1', eliminated: true });         // worth 0
  assert.deepEqual(s.coinsFor('p1', 'HYPE'), { coins: 4_000, sessions: 2 });
  assert.equal(s.leaderboard('HYPE')[0].coins, 4_000);
  s.close();
});

test('a session cannot name a player who does not exist', () => {
  // The foreign key is the guarantee that a result always has an owner it can
  // be traced to. Auth must create the player before the session closes.
  const s = store();
  assert.throws(() => save(s, 'orphan', 11_000, { player: 'nobody' }), /FOREIGN KEY/);
  assert.equal(s.db.prepare('select count(*) c from sessions').get()!.c, 0,
    'and nothing is half-written');
  s.close();
});

test('one row per player, whatever their sessions', () => {
  const s = store();
  const WALLET = '0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1';
  s.upsertPlayer('p1', 'web3', 'sub-1', WALLET);
  save(s, 'first', 10_200, { player: 'p1' });
  save(s, 'best', 13_000, { player: 'p1' });
  save(s, 'worst', 9_000, { player: 'p1' });
  const board = s.leaderboard('HYPE');
  assert.equal(board.length, 1, 'one row per player');
  assert.equal(board[0].handle, '0x2CA4...E1a1');
  s.close();
});

test('the leaderboard publishes a shortened address, never the whole one', () => {
  /*
   * An address is public on a chain, so this is not the secret the email
   * version was — but a board of full addresses is still a list somebody can
   * watch, and every wallet and explorer writes them shortened for the same
   * reason: it is the form a person recognises at a glance.
   */
  const s = store();
  const WALLET = '0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1';
  s.upsertPlayer('7f3a9c00', 'web3', 'sub-1', WALLET);
  save(s, 'one', 12_000, { player: '7f3a9c00' });
  const [row] = s.leaderboard('HYPE');
  assert.equal(row.handle, '0x2CA4...E1a1');
  assert.ok(!JSON.stringify(row).includes(WALLET), 'the whole address stays off the board');
});

test('two addresses that shorten alike read alike, and that is accepted', () => {
  /*
   * The `#abcd` tag that used to prevent this is gone. It earned its place
   * against emails, where two people called `alex` were likely; two addresses
   * matching on both their first four significant characters and their last
   * four are not, and the tag was on every row forever to buy it.
   *
   * Pinned so the trade is visible rather than discovered: the rows read the
   * same, and the scores behind them are still each player's own.
   */
  const s = store();
  const A = '0x2CA4000000000000000000000000000000000000';
  const B = '0x2CA4111111111111111111111111111111110000';
  s.upsertPlayer('aaaa0001', 'web3', 'sub-a', A);
  s.upsertPlayer('bbbb0002', 'web3', 'sub-b', B);
  save(s, 'a', 12_000, { player: 'aaaa0001' });
  save(s, 'b', 11_000, { player: 'bbbb0002' });
  const rows = s.leaderboard('HYPE');
  assert.deepEqual(rows.map((r) => r.handle), ['0x2CA4...0000', '0x2CA4...0000']);
  assert.notEqual(rows[0].coins, rows[1].coins, 'two rows, two scores, no mixing');
});

test('a session with no player is stored and never ranked', () => {
  /*
   * It used to appear as a row called `anonymous`. That names nobody: it
   * cannot be recognised, disputed or added to, and six had collected on the
   * live board by 2 Sep 2026 — runs that reached `/coin-run` without signing
   * in. The session is kept, because it is still evidence of what happened;
   * it is simply not a score, which is the rule interrupted runs follow too.
   */
  const s = store();
  save(s, 'anon', 12_000);
  assert.deepEqual(s.leaderboard('HYPE'), []);
  assert.equal(s.db.prepare('select count(*) c from sessions').get()!.c, 1);
  s.close();
});

test('publicHandle still answers for a session with no player', () => {
  // Nothing on the board reaches it now, and it stays because the admin view
  // and any future caller must not have to rediscover what a missing player
  // is called.
  assert.equal(publicHandle(null, null), 'anonymous');
});

test('the door a player came in by is recorded, and can change', () => {
  /*
   * `provider` used to be the constant string `supabase`, which named the
   * service rather than the method and made the table unable to answer the one
   * question it is kept for. It is now `google`, `email` and so on — and it
   * moves when the same person signs in another way, which is why the upsert
   * keys on `id` and not on the `(provider, subject)` pair. Keyed on the pair
   * this case collides on the primary key and throws.
   */
  const s = store();
  s.upsertPlayer('u1', 'google', 'u1', 'ann@example.com');
  s.upsertPlayer('u2', 'email', 'u2', 'kirill@example.com');
  s.upsertPlayer('u3', 'email', 'u3', 'zed@example.com');
  assert.deepEqual(s.providerCounts(), [
    { provider: 'email', players: 2 },
    { provider: 'google', players: 1 },
  ]);

  // Same person, second door. One row, updated, not a duplicate and not a throw.
  s.upsertPlayer('u1', 'email', 'u1', 'ann@example.com');
  assert.equal(s.db.prepare('select count(*) c from players').get()!.c, 3);
  assert.equal(s.db.prepare('select provider from players where id = ?').get('u1')!.provider,
    'email');
  s.close();
});

test('a re-login updates the name and does not duplicate the player', () => {
  const s = store();
  s.upsertPlayer('p1', 'google', 'sub-1', 'Ann');
  s.upsertPlayer('p1', 'google', 'sub-1', 'Ann B.');
  const rows = s.db.prepare('select * from players').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].display, 'Ann B.');
  s.close();
});

test('anonymous sessions do not crowd out the players on the board', () => {
  /*
   * The case that produced the live board's six blank rows: unsigned runs
   * alongside real ones. Each used to be its own entry, so they took places
   * from players who had signed in — and one with a big enough profit would
   * have taken the top of the board under a name nobody can hold.
   */
  const s = store();
  save(s, 'a1', 10_300);
  save(s, 'a2', 99_000);
  s.upsertPlayer('p1', 'web3', 'p1', '0x2CA450267ADB08Fda64ee815cFD83683ea7bE0000');
  save(s, 'real', 10_800, { player: 'p1' });
  const board = s.leaderboard('HYPE');
  assert.deepEqual(board.map((r) => r.handle), ['0x2CA4...0000']);
  assert.deepEqual(board.map((r) => r.coins), [800]);
  s.close();
});

test('coins from another asset are not on the board and not in the corner', () => {
  /*
   * The reset asked for on 3 Sep 2026 when the main room moved to LIT: three
   * players' HYPE totals were a head start on a game nobody was playing any
   * more — a different barrier, a different market.
   *
   * Filtered rather than deleted, so the sessions stay auditable, and the two
   * figures move together: the corner is the number the board ranks, and two
   * copies of it under two rules is a number that disagrees with itself.
   */
  const s = store();
  s.upsertPlayer('p1', 'web3', 'p1', '0x2CA450267ADB08Fda64ee815cFD83683ea7bE0000');
  save(s, 'old', 12_000, { player: 'p1' });          // 2,000 coins, on HYPE

  assert.deepEqual(s.leaderboard('LIT'), [], 'nothing has been played on LIT yet');
  assert.deepEqual(s.coinsFor('p1', 'LIT'), { coins: 0, sessions: 0 });

  // and the evidence is still there, which is the point of filtering
  assert.equal(s.db.prepare('select count(*) c from sessions').get()!.c, 1);
  assert.equal(s.leaderboard('HYPE')[0].coins, 2_000, 'still readable for the asset it was earned on');
  s.close();
});

/*
 * The announced tournament: invites and the ticket.
 */
test('an invite code is made once and is one of ours', () => {
  const s = store();
  s.upsertPlayer('p1', 'web3', 'p1', null);
  const a = s.inviteCodeOf('p1');
  assert.ok(a && a.length === 8, 'eight characters');
  assert.equal(s.inviteCodeOf('p1'), a, 'the same one every time');
  assert.equal(s.inviteCodeOf('nobody'), null, 'a code has to belong to somebody');
});

test('an invite attributes a new player once, and never an existing one', () => {
  const s = store();
  s.upsertPlayer('host', 'web3', 'host', null);
  s.upsertPlayer('newbie', 'web3', 'newbie', null);
  s.upsertPlayer('veteran', 'web3', 'veteran', null);
  save(s, 'v1', 12_000, { player: 'veteran' });
  const code = s.inviteCodeOf('host')!;
  assert.equal(s.attributeInvite('newbie', code), true);
  assert.equal(s.attributeInvite('newbie', code), false, 'once');
  assert.equal(s.attributeInvite('veteran', code), false, 'a finished run means not new');
  assert.equal(s.attributeInvite('host', code), false, 'not yourself');
  assert.equal(s.attributeInvite('newbie', 'ZZZZZZZZ'), false, 'an unknown code');
  assert.equal(s.attributeInvite('newbie', 'not a code'), false);
  assert.equal(s.tourneyStatus('host', 'HYPE', 1_000_000)!.invited, 1);
});

/** LIQ the way the ledger awards it: a liquidation's row closing. */
function liq(s: ReturnType<typeof store>, id: string, amount: number) {
  s.refundEntry(id, 1e6);
  const t = s.openTrade({ playerId: id, coin: 'PUMP', dir: 1, stakeMicro: 1e6, leverage: 2000, tOpen: 1, pxOpen: 1 })!;
  s.closeTrade({ tradeId: t, playerId: id, tClose: 2, pxClose: 1, m: 0, payoutMicro: 0, liquidated: true, liq: amount });
}

test('a friend counts only once they hold the LIQ, and a ticket needs both', () => {
  const s = store();
  for (const id of ['host', 'f1', 'f2', 'f3']) s.upsertPlayer(id, 'web3', id, null);
  const code = s.inviteCodeOf('host')!;
  for (const id of ['f1', 'f2', 'f3']) assert.equal(s.attributeInvite(id, code), true);
  const bar = 5_000;
  // The bar is LIQ since 12 Oct 2026, earned only from liquidations.
  liq(s, 'host', 6_000);
  liq(s, 'f1', 6_000);
  liq(s, 'f2', 1_000);
  let st = s.tourneyStatus('host', 'HYPE', bar)!;
  assert.equal(st.coins, 6_000);
  assert.equal(st.invited, 3);
  assert.equal(st.qualified, 1, 'f2 is short and f3 has no run');
  assert.equal(st.ticket, null);
  const refused = s.issueTicket('host', 'HYPE', bar, 2);
  assert.equal(refused.ok === false && refused.reason, 'not enough friends');

  liq(s, 'f2', 5_000);
  st = s.tourneyStatus('host', 'HYPE', bar)!;
  assert.equal(st.qualified, 2);
  const t = s.issueTicket('host', 'HYPE', bar, 2);
  assert.ok(t.ok && t.no === 1, 'the first ticket is number one');
  const again = s.issueTicket('host', 'HYPE', bar, 2);
  assert.ok(again.ok && again.no === 1, 'asking again returns the same ticket');
  assert.equal(s.tourneyStatus('host', 'HYPE', bar)!.ticket?.no, 1);

  // A second player's ticket takes the next number, and the coin bar is
  // checked before the friends.
  s.upsertPlayer('poor', 'web3', 'poor', null);
  const p = s.issueTicket('poor', 'HYPE', bar, 0);
  assert.equal(p.ok === false && p.reason, 'not enough LIQ');
  const t2 = s.issueTicket('f1', 'HYPE', bar, 0);
  assert.ok(t2.ok && t2.no === 2);
});

test('the admin view counts affiliates and tickets', () => {
  const s = store();
  for (const id of ['host', 'f1', 'f2']) s.upsertPlayer(id, 'web3', id, null);
  const code = s.inviteCodeOf('host')!;
  s.attributeInvite('f1', code);
  s.attributeInvite('f2', code);
  liq(s, 'f1', 150_000);
  const a = s.analytics(14, 200, 'HYPE');
  assert.equal(a.tourney.invited, 2);
  assert.equal(a.tourney.qualified, 1, 'f1 clears the bar, f2 has no run');
  assert.equal(a.tourney.tickets, 0);
  const host = a.rows.find((r) => r.id === 'host')!;
  assert.equal(host.invited, 2);
  assert.equal(host.qualified, 1);
  assert.equal(host.ticket_no, null);
  const f1 = a.rows.find((r) => r.id === 'f1')!;
  assert.equal(f1.inviter, 'host', 'the inviter is named on the row');
});

test('the last ticket is the last: the cap refuses the next one', () => {
  const s = store();
  for (const id of ['a', 'b']) {
    s.upsertPlayer(id, 'web3', id, null);
    liq(s, id, 200_000);
  }
  const first = s.issueTicket('a', 'HYPE', 100_000, 0, 1);
  assert.ok(first.ok && first.no === 1);
  const second = s.issueTicket('b', 'HYPE', 100_000, 0, 1);
  assert.equal(second.ok === false && second.reason, 'no tickets left');
  assert.equal(s.ticketsIssued(), 1);
  const again = s.issueTicket('a', 'HYPE', 100_000, 0, 1);
  assert.ok(again.ok && again.no === 1, 'a holder is not refused their own ticket by the cap');
});

test('an invite does not count for a player who has already traded', () => {
  // Without this, two existing accounts could paste each other's links to
  // meet the friend bar: "new" means no trade yet, now that trades are runs.
  const s = store();
  s.upsertPlayer('host', 'web3', 'host', null);
  s.upsertPlayer('trader', 'web3', 'trader', null);
  liq(s, 'trader', 100);
  assert.equal(s.attributeInvite('trader', s.inviteCodeOf('host')!), false);
});
