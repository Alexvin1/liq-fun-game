import { HOUSE_SQL, WIN_FEE } from './house.ts';
import { LIQ_SUPPLY, LP_CAP_USDC } from '../src/engine/config.ts';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { INVITE_ALPHABET, INVITE_LEN, TOURNEY, isInviteCode } from '../src/tourney.ts';
import { CONFIG } from '../src/engine/config.ts';
import type { SessionResult } from './score.ts';
import type { Session } from './session.ts';
import type { MatchRecord } from './match.ts';
import { chainById, normaliseAddress } from './pay.ts';
import { shortAddress } from '../src/auth/address.ts';
import type { Coin } from '../src/feed/hyperliquid.ts';

/**
 * Where results live.
 *
 * SQLite through `node:sqlite`, which is built into Node — a real database
 * with no dependency added, and the same reasoning that keeps the scripts on
 * native type stripping. It is enough for development and for a first
 * deployment; the schema is plain SQL and moves to Postgres unchanged when
 * there is a Supabase project to move it to.
 *
 * Node prints an ExperimentalWarning for `node:sqlite`. It is not silenced,
 * because silencing warnings globally hides the next one too.
 *
 * **Decisions are stored beside the result, not instead of it.** The result is
 * what a leaderboard reads; the decisions are what a dispute is settled with,
 * and a referee that cannot show its working is only an assertion.
 */
export type Store = ReturnType<typeof openStore>;

export type CandleGameRow = {
  id: string; playerId: string; calls: string; stakeMicro: number; feeMicro: number; version: number; table: number[];
  lockAt: number; firstAt: number; status: 'open' | 'won' | 'lost' | 'void'; streak: number | null; payoutMicro: number;
  candles: unknown; finishedAt: number | null; liq: number;
  /** Which PREDICTIONS game the row is: CANDLES, or an UP/DOWN trade (`calls` then reads `U30` or `D10`). */
  game: 'candles' | 'updown';
};
const candleRow = (r: Record<string, unknown>): CandleGameRow => ({
  id: String(r.id), playerId: String(r.player_id), calls: String(r.calls), stakeMicro: Number(r.stake_micro), feeMicro: Number(r.fee_micro),
  version: Number(r.table_version), table: JSON.parse(String(r.paytable)) as number[], lockAt: Number(r.lock_at), firstAt: Number(r.first_at),
  status: r.status as CandleGameRow['status'], streak: r.streak == null ? null : Number(r.streak), payoutMicro: Number(r.payout_micro),
  candles: r.candles ? JSON.parse(String(r.candles)) : null, finishedAt: r.finished_at == null ? null : Number(r.finished_at),
  liq: Number(r.liq ?? 0), game: r.game === 'updown' ? 'updown' : 'candles',
});

export type LeaderboardRow = {
  playerId: string | null;
  /**
   * Coins: one for every dollar of profit, summed over every complete
   * tournament this player has finished.
   *
   * A total, not a best. The board used to rank on a single best session,
   * which asks "how good was your best run"; coins ask "how much have you
   * made", which is the question an allocation is settled from.
   *
   * **Losses count.** A session that finished down subtracts from the total,
   * because the alternative — counting only the sessions that went well —
   * makes coins a measure of how many times you pressed start. They can go
   * negative, and the query says so rather than hiding it behind a floor:
   * a leaderboard that quietly clamps is one nobody can check.
   */
  coins: number;
  /** How many complete tournaments are behind that total. */
  sessions: number;
  /**
   * A public handle, never the email.
   *
   * `players.display` holds whatever the identity provider gave us, which for
   * Supabase is the address the player signed in with. A leaderboard is public
   * by definition, so publishing that would hand every visitor a list of real
   * email addresses — and masking it in the browser would be theatre, since
   * the address would already have crossed the wire. It is therefore derived
   * here, on the box, and the raw value never leaves.
   */
  handle: string;
  /** The best single session behind the total, kept for context. */
  best: number;
  closedAt: number;
};

/**
 * A wallet address to a public handle.
 *
 * `0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1` becomes `0x2CA4...E1a1`, by the
 * same `shortAddress` the corner and the runs page use — one format, or the
 * board and the account it belongs to come to write the same wallet two ways. It publishes nothing that is not already public — an
 * address is on a chain — where the display string used to be an email and the
 * board had to be careful not to hand out a list of working ones.
 *
 * **No `#abcd` suffix any more.** Four characters of the player id used to be
 * appended, and that made sense when the display string was an email: two
 * people called `alex` were *likely*, so the board needed to tell them apart.
 * Two addresses sharing both their first four significant characters and their
 * last four are not likely — 16^8 combinations on EVM, 58^8 on Solana, which
 * is around a one percent chance of a single clashing pair at ten thousand
 * players. It bought that against a meaningless tag on every row forever.
 *
 * What it gives up, stated rather than glossed: somebody could grind a vanity
 * address matching another player's short form and appear beside them looking
 * like them. It transfers no coins and steals no score — the address behind
 * each row is still unique — so it is confusion rather than theft, and the
 * suffix comes back if that ever happens.
 *
 * A session with no player is `anonymous`, which is what it actually was, and
 * a display string that is not an address is truncated rather than rejected —
 * it is a label, not a key.
 */
export function publicHandle(display: string | null, playerId: string | null): string {
  if (!playerId) return 'anonymous';
  return shortAddress(display ?? '') || 'player';
}

const SCHEMA = `
create table if not exists players (
  id          text primary key,
  provider    text not null,
  subject     text not null,
  display     text,
  created_at  integer not null,
  unique (provider, subject)
);

create table if not exists sessions (
  id          text primary key,
  player_id   text references players(id),
  coin        text not null,
  tape_from   integer not null,
  opened_at   integer not null,
  closed_at   integer not null,
  -- Only a goodbye is a result. A dropped socket ends a session too, but the
  -- balance carries across all ten rounds, so half of one is not a score.
  complete    integer not null,
  balance     real not null,
  pnl         real not null,
  eliminated  integer not null,
  rounds      integer not null,
  entries     integer not null,
  rejected    integer not null
);

create table if not exists decisions (
  session_id  text not null references sessions(id),
  seq         integer not null,
  kind        text not null,
  dir         integer,
  t           integer not null,
  arrived_at  integer not null,
  primary key (session_id, seq)
);

create index if not exists sessions_rank
  on sessions (complete, eliminated, pnl desc);

-- Every USDC transfer we have seen arrive at our address, on any chain.
--
-- ref is the transaction hash or Solana signature and is the primary key,
-- which is what makes crediting idempotent: a restart, a re-scan or a chain
-- reorganisation replays the same rows and inserts nothing.
--
-- player_id is null until the payment is matched to somebody. An unmatched
-- payment is not a problem to be cleaned up: it is money that arrived from an
-- address we do not know yet, and it waits.
create table if not exists payments (
  ref        text primary key,
  chain      text not null,
  from_addr  text not null,
  -- Micro-USDC. Integers, because money in a float is a bug waiting.
  amount     integer not null,
  seen_at    integer not null,
  player_id  text references players(id),
  credited   integer not null default 0
);

create index if not exists payments_sender on payments (chain, from_addr);
create index if not exists payments_unclaimed on payments (player_id, seen_at);

-- How far each chain watcher has read. A block number on EVM, a signature on
-- Solana, so it is text.
--
-- It exists so a watcher resumes from where it stopped rather than from the
-- present moment: a payment that lands while the relay is restarting must not
-- be lost, and the relay restarts on every deploy.
create table if not exists watermarks (
  chain text primary key,
  value text not null
);

-- Two tables were here until wallets became the way in: reservations, holding
-- the odd amount quoted to one player so an arriving transfer could be
-- recognised without knowing who sent it, and shared_wallets, holding
-- addresses that were demonstrably not one person's so they could never be
-- bound. A signature answers both questions outright — an exchange cannot
-- produce one, and a signed-in wallet names itself — so they are gone rather
-- than kept empty. Nothing here drops them on a database that already has
-- them, and on the deployed one they were dropped by hand on 31 Aug 2026 —
-- their foreign keys to the players table turned out to be the only thing in
-- the way of clearing that table for a fresh round of testing, which is how a
-- table nobody reads still costs something.
`;

export function openStore(path: string) {
  const db = new DatabaseSync(path);
  db.exec('pragma journal_mode = WAL');
  // Wait for a lock rather than throw: an operator's sqlite shell or a backup
  // holding the file for a moment must not crash a money path.
  db.exec('pragma busy_timeout = 3000');
  db.exec('pragma foreign_keys = ON');
  db.exec(SCHEMA);

  /*
   * `create table if not exists` does nothing for a table that already exists,
   * so new *columns* need saying separately — the deployed database has real
   * players in it and cannot be recreated.
   */
  const addColumn = (table: string, column: string, decl: string) => {
    const cols = db.prepare(`pragma table_info(${table})`).all() as { name: string }[];
    if (!cols.some((c) => c.name === column)) {
      db.exec(`alter table ${table} add column ${column} ${decl}`);
    }
  };
  // Credit in micro-USDC, not in runs: an odd payment is neither rounded away
  // nor rounded in our favour, and runs are a view of it.
  addColumn('players', 'credit_micro', 'integer not null default 0');
  // The address a player pays from, remembered so the next payment credits
  // itself. One per family: an EVM address is the same on Base and Arbitrum.
  addColumn('players', 'wallet_evm', 'text');
  addColumn('players', 'wallet_sol', 'text');
  /*
   * The paid run in flight: when it was bought, and how many sockets have
   * attached to it.
   *
   * A charge is per *run*, not per socket. Every `hello` used to spend, and a
   * reconnect is a fresh `hello` — so a dropped connection cost a second
   * dollar, cancelled only by the refund for the interrupted session, and only
   * if that refund landed first. It does not when a client notices a half-open
   * socket and reconnects before the server has noticed the old one died,
   * which is exactly the case the heartbeat exists for.
   */
  // Round one's start, as the client fixed it from its countdown. Null for
  // sessions scored before it existed, which the scorer reads as the first tick.
  addColumn('sessions', 'start_at', 'integer');
  addColumn('players', 'run_open', 'integer not null default 0');
  addColumn('players', 'run_sessions', 'integer not null default 0');
  /*
   * The announced tournament — 9 Sep 2026. An invite code per player, made
   * on first request; who invited whom, set once; and the ticket, numbered in
   * the order issued. The code is unique by index rather than by luck.
   */
  addColumn('players', 'invite_code', 'text');
  addColumn('players', 'invited_by', 'text');
  addColumn('players', 'ticket_no', 'integer');
  addColumn('players', 'ticket_at', 'integer');
  db.exec('create unique index if not exists players_invite on players (invite_code)');
  /*
   * COIN RUN as real money — 12 Oct 2026. LIQ coins earned from liquidations,
   * and every trade the live ledger settles, open to close, with both prices:
   * the record a dispute about money is answered from.
   */
  addColumn('players', 'liq', 'integer not null default 0');
  db.exec(`
    create table if not exists trades (
      id           integer primary key autoincrement,
      player_id    text not null references players(id),
      coin         text not null,
      dir          integer not null,
      stake_micro  integer not null,
      leverage     integer not null,
      t_open       integer not null,
      px_open      real not null,
      opened_at    integer not null,
      t_close      integer,
      px_close     real,
      m            real,
      payout_micro integer,
      liquidated   integer,
      liq          integer,
      closed_at    integer,
      note         text
    );
    create index if not exists trades_player on trades (player_id, opened_at);
    create table if not exists withdrawals (
      id           integer primary key autoincrement,
      player_id    text not null references players(id),
      chain        text not null,
      address      text not null,
      amount_micro integer not null,
      status       text not null,
      ref          text,
      error        text,
      requested_at integer not null,
      sent_at      integer,
      done_at      integer
    );
    create index if not exists withdrawals_player on withdrawals (player_id, requested_at);
    create index if not exists withdrawals_status on withdrawals (status);
    create table if not exists settings (
      key        text primary key,
      value      text not null,
      updated_at integer not null
    );
    create table if not exists adjustments (
      id           integer primary key autoincrement,
      player_id    text not null references players(id),
      delta_micro  integer not null,
      note         text not null,
      at           integer not null
    );
  `);
  // An operator can stop a player trading and withdrawing — fraud, a dispute.
  addColumn('players', 'blocked', 'integer not null default 0');
  // The withdrawal review (review.ts): when flagged and why, and when an
  // operator last cleared it — only trades closed after that count again.
  addColumn('players', 'review_at', 'integer');
  addColumn('players', 'review_reason', 'text');
  addColumn('players', 'review_cleared_at', 'integer not null default 0');
  /*
   * Indexes for the lookups that run on every request or every close — 13 Oct
   * 2026, from the audit: wallet lookups, invites, per-player sessions, the
   * 24-hour money figures and a payment's sender scanned whole tables.
   */
  db.exec(`
    create index if not exists players_wallet_sol on players (wallet_sol);
    create index if not exists players_wallet_evm on players (wallet_evm);
    create index if not exists players_invited_by on players (invited_by);
    create index if not exists sessions_player on sessions (player_id, complete, coin);
    create index if not exists trades_closed on trades (closed_at);
    create index if not exists payments_from on payments (from_addr);
    create index if not exists players_liq on players (liq);
  `);
  /*
   * LIQ minted so far, kept as a running total beside the trades rather than
   * summed over every trade on every close (O(n) on the hottest money path).
   * Seeded from the trades once; `closeTrade` moves it in the same
   * transaction as the trade.
   */
  db.exec(`create table if not exists counters (name text primary key, value integer not null)`);
  db.prepare(`insert or ignore into counters (name, value) select 'liq_minted', coalesce(sum(liq), 0) from trades`).run();
  /*
   * LIQ ARENA's COIN RUN — 2 Nov 2026. One row per paid match: the entry taken
   * when it starts, the seed the relay chose, and what the replay of its input
   * log scored. `liq` is what was minted for it (kills and assists), once.
   */
  db.exec(`
    create table if not exists arena_runs (
      id text primary key,
      player_id text not null references players(id),
      mode text not null,
      seed integer not null,
      skin text not null,
      team integer not null,
      weapon text not null,
      entry_micro integer not null,
      started_at integer not null,
      finished_at integer,
      status text not null default 'open',
      steps integer,
      kills integer,
      assists integer,
      liq integer not null default 0
    );
    create index if not exists arena_runs_player on arena_runs (player_id, started_at);
    create index if not exists arena_runs_status on arena_runs (status);
  `);
  /*
   * ARENA's paid entries — 14 Nov 2026: a FILL & GO room or a TOURNEY. One row per entry, from the seat taken to
   * its settlement: `seated` (paid, waiting), `playing` (its match began), then `won` / `lost` with what it was
   * paid and the LIQ it earned, or `refunded` (given back unplayed: a seat left, a page gone, a relay restart).
   */
  db.exec(`
    create table if not exists match_entries (
      id integer primary key autoincrement,
      player_id text not null references players(id),
      kind text not null,
      entry_micro integer not null,
      match_id text,
      status text not null default 'seated',
      place integer,
      prize_micro integer not null default 0,
      liq integer not null default 0,
      created_at integer not null,
      settled_at integer
    );
    create index if not exists match_entries_status on match_entries (status);
    create index if not exists match_entries_player on match_entries (player_id, created_at);
  `);
  /*
   * The matches themselves — 18 Nov 2026, for the admin's analytics once the games became tournaments. One row a match
   * (FREE ones too, bots counted), written when it is done or let go; and one row for every person in it: where they
   * finished, the round they went out, how many trades, what they were paid and minted, how long they waited for it to
   * start. `pid` is the seat key's public hash (one browser); `player_id` the account, when they paid an entry.
   * Money stays the business of `match_entries`; these are what happened.
   */
  db.exec(`
    create table if not exists matches (
      id text primary key,
      kind text not null,
      entry_micro integer not null,
      started_at integer not null,
      ended_at integer not null,
      ended text not null,
      rounds integer not null,
      stage text,
      seats integer not null,
      humans integer not null,
      bots integer not null,
      pool_micro integer not null default 0,
      entries_micro integer not null default 0,
      prizes_micro integer not null default 0,
      bot_prize_micro integer not null default 0,
      winner_bot integer
    );
    create index if not exists matches_ended on matches (ended_at);
    create table if not exists match_players (
      match_id text not null references matches(id),
      pid text not null,
      name text,
      player_id text,
      entry_micro integer not null default 0,
      place integer,
      out_round integer,
      broke integer not null default 0,
      trades integer not null default 0,
      balance real,
      prize_micro integer not null default 0,
      liq integer not null default 0,
      wait_ms integer,
      primary key (match_id, pid)
    );
    create index if not exists match_players_pid on match_players (pid);
    create index if not exists match_players_player on match_players (player_id);
  `);
  /*
   * CANDLES — 3 Nov 2026. One row per game: the calls, the stake taken when
   * the call was accepted (and the house's fee out of it), the payout table it
   * was taken under, and how it ended: `won` (any payout, the stake back at a
   * streak of three included), `lost`, or `void` — an oracle failure or our
   * restart, with the whole stake given back. `candles` is the settled candles
   * as JSON, the working behind the result.
   */
  db.exec(`
    create table if not exists candle_games (
      id text primary key,
      player_id text not null references players(id),
      calls text not null,
      stake_micro integer not null,
      fee_micro integer not null,
      table_version integer not null,
      paytable text not null,
      lock_at integer not null,
      first_at integer not null,
      status text not null default 'open',
      streak integer,
      payout_micro integer not null default 0,
      candles text,
      finished_at integer
    );
    create index if not exists candle_games_player on candle_games (player_id, lock_at);
    create index if not exists candle_games_status on candle_games (status);
  `);
  /* The LIQ a liquidated game minted — 3 Nov 2026, 10 / 20 / 30 a dollar by the candle it ended on. */
  addColumn('candle_games', 'liq', 'integer not null default 0');
  /*
   * UP/DOWN — 4 Nov 2026: its trades are rows of the same table, so turnover, the LP pool, the house's fees, the board
   * and the admin count them with CANDLES' games. `calls` is the direction and window (`U30`), `lock_at` the press,
   * `first_at` the fill, `streak` 1 for a win, `paytable` `[0, payout]`, `candles` the entry and the close.
   */
  addColumn('candle_games', 'game', "text not null default 'candles'");

  const insertSession = db.prepare(`
    insert into sessions
      (id, player_id, coin, tape_from, opened_at, closed_at, complete,
       balance, pnl, eliminated, rounds, entries, rejected, start_at)
    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertDecision = db.prepare(`
    insert into decisions (session_id, seq, kind, dir, t, arrived_at)
    values (?, ?, ?, ?, ?, ?)
  `);

  /**
   * Give a payment to a player, once. Shared by `creditPayment`, which the
   * watcher calls when the sender is already known, and by `bindWallet`, which
   * sweeps up what arrived before it was.
   *
   * The guard is in the `where`, not in a prior read: `credited = 0` makes the
   * update itself the thing that can only happen once, so two watchers racing
   * on the same transaction cannot both pay out. If it changes no rows,
   * somebody got there first and this is a no-op.
   */
  const creditRef = (ref: string, playerId: string, micro?: number): boolean => {
    const tx = db.prepare('select amount from payments where ref = ? and credited = 0')
      .get(ref) as { amount: number } | undefined;
    if (!tx) return false;
    /*
     * What to credit, which is not always what arrived. A payment matching a
     * quoted amount buys a whole run, because the odd tail was ours to ask
     * for — charging the player the shortfall would be charging them for our
     * own way of recognising them.
     */
    const credit = micro ?? tx.amount;
    db.exec('begin');
    try {
      const claimed = db.prepare(`
        update payments set player_id = ?, credited = 1
        where ref = ? and credited = 0
      `).run(playerId, ref);
      if (Number(claimed.changes) === 0) { db.exec('rollback'); return false; }
      db.prepare('update players set credit_micro = credit_micro + ? where id = ?')
        .run(Math.trunc(credit), playerId);
      db.exec('commit');
      return true;
    } catch (e) {
      db.exec('rollback');
      throw e;
    }
  };

  return {
    db,

    /**
     * The conflict is on `id`, not on `(provider, subject)`.
     *
     * `id` is the identity provider's own user id and is the thing that never
     * changes. `provider` is how they signed in *this time*, and it can move —
     * somebody who first arrived through Google and later links an email
     * address arrives with a different one. Keyed on the pair, that player
     * would collide on the primary key instead and the upsert would throw;
     * keyed on the id, the provider is simply updated with the display name.
     *
     * The `(provider, subject)` uniqueness stays as a second guard, for a
     * future where `id` is ours rather than theirs.
     */
    upsertPlayer(id: string, provider: string, subject: string, display: string | null): void {
      db.prepare(`
        insert into players (id, provider, subject, display, created_at)
        values (?, ?, ?, ?, ?)
        on conflict (id) do update set
          display = excluded.display,
          provider = excluded.provider
      `).run(id, provider, subject, display, Date.now());
    },

    // --- the announced tournament ---------------------------------------

    /**
     * This player's invite code, made the first time it is asked for.
     *
     * Eight characters from an alphabet without 0/O/1/I, because the code is
     * read aloud and typed as often as it is tapped. `null` for a player who
     * does not exist — an invite has to belong to somebody.
     */
    inviteCodeOf(playerId: string): string | null {
      const row = db.prepare('select invite_code from players where id = ?').get(playerId) as
        { invite_code: string | null } | undefined;
      if (!row) return null;
      if (row.invite_code) return row.invite_code;
      for (;;) {
        const bytes = randomBytes(INVITE_LEN);
        let code = '';
        for (let i = 0; i < INVITE_LEN; i++) code += INVITE_ALPHABET[bytes[i]! % INVITE_ALPHABET.length];
        try {
          db.prepare('update players set invite_code = ? where id = ? and invite_code is null')
            .run(code, playerId);
          return code;
        } catch {
          // The unique index refused it: a collision at one in 2^40. Again.
        }
      }
    },

    /**
     * Record who invited this player, once, and only while they are new.
     *
     * "New" is having finished no run: an invite is a friend brought in, not
     * an existing player pasting a link, and two accounts that already play
     * could otherwise invite each other to meet the bar. Self-invites, unknown
     * codes and a second attribution are all refused; none of it is an error
     * worth telling the player about, so it answers with a boolean.
     */
    attributeInvite(playerId: string, code: string): boolean {
      if (!isInviteCode(code)) return false;
      const inviter = db.prepare('select id from players where invite_code = ?').get(code) as
        { id: string } | undefined;
      if (!inviter || inviter.id === playerId) return false;
      const r = db.prepare(`
        update players set invited_by = ?
        where id = ? and invited_by is null
          and not exists (select 1 from sessions where player_id = players.id and complete = 1)
          and not exists (select 1 from trades where player_id = players.id)
          and not exists (select 1 from candle_games where player_id = players.id)
      `).run(inviter.id, playerId);
      return r.changes > 0;
    },

    /**
     * Where this player stands against the two conditions, for the panel.
     *
     * `qualified` counts invited friends whose coins in this room meet the
     * bar; `invited` counts them all, so the panel can say "3 invited, 1
     * counts". The ticket is returned with it, since a player holding one has
     * nothing left to do here.
     */
    /** Tickets issued so far, against the cap in `TOURNEY.tickets`. */
    ticketsIssued(): number {
      return (db.prepare('select count(*) n from players where ticket_no is not null')
        .get() as { n: number }).n;
    },

    /**
     * Join Team: one partner's link, who came through it, and how many of
     * those hold `threshold` LIQ — the count partners are ranked by since
     * 19 Oct 2026, on the owner's call (it was the house fees their friends
     * paid for an afternoon). Ties go to whoever has invited more.
     */
    earnStatus(playerId: string, threshold: number): { code: string; liq: number; invited: number; trading: number; qualified: number; rank: number | null } | null {
      const code = this.inviteCodeOf(playerId);
      if (!code) return null;
      const r = db.prepare(`
        select (select count(*) from players where invited_by = ?) invited,
               (select count(*) from players q where q.invited_by = ?
                 and (exists (select 1 from trades t where t.player_id = q.id and t.closed_at is not null)
                   or exists (select 1 from candle_games c where c.player_id = q.id and c.status in ('won', 'lost')))) trading,
               (select count(*) from players where invited_by = ? and liq >= ?) qualified
      `).get(playerId, playerId, playerId, threshold) as { invited: number; trading: number; qualified: number };
      const q = Number(r.qualified), inv = Number(r.invited);
      // A place only once one friend counts; ahead is more friends counting,
      // or as many with more invited.
      const ahead = q > 0 ? (db.prepare(`
        select count(*) n from (
          select r.id,
                 (select count(*) from players p where p.invited_by = r.id and p.liq >= ?) q,
                 (select count(*) from players p where p.invited_by = r.id) inv
          from players r
        ) where q > ? or (q = ? and inv > ?)`).get(threshold, q, q, inv) as { n: number }).n : null;
      return { code, liq: this.liqOf(playerId), invited: inv, trading: Number(r.trading), qualified: q,
        rank: ahead === null ? null : Number(ahead) + 1 };
    },

    /** The top partners by friends who hold `threshold` LIQ. */
    earnBoard(threshold: number, limit = 10): { handle: string; invited: number; qualified: number }[] {
      const rows = db.prepare(`
        select r.id as id, r.display as display,
               (select count(*) from players x where x.invited_by = r.id) as invited,
               count(*) as qualified
        from players r
        join players p on p.invited_by = r.id and p.liq >= ?
        group by r.id
        order by qualified desc, invited desc
        limit ?
      `).all(threshold, limit) as Record<string, unknown>[];
      return rows.map((r) => ({
        handle: publicHandle(r.display === null ? null : String(r.display), String(r.id)),
        invited: Number(r.invited), qualified: Number(r.qualified),
      }));
    },

    tourneyStatus(playerId: string, coin: Coin, threshold: number): {
      code: string; coins: number; invited: number; qualified: number;
      issued: number;
      ticket: { no: number; at: number } | null;
    } | null {
      const code = this.inviteCodeOf(playerId);
      if (!code) return null;
      /*
       * The bar is LIQ from 12 Oct 2026, on the owner's call: the coins it
       * used to count came from the ten-round COIN RUN, which nothing plays
       * any more, so the bar had become unreachable. LIQ is earned from
       * liquidations in the real-money COIN RUN. The field keeps its name
       * `coins` on the wire — it is "the count the bar is against" — and the
       * room argument is kept for the day it matters again.
       */
      void coin;
      const coins = this.liqOf(playerId);
      const invited = (db.prepare('select count(*) n from players where invited_by = ?')
        .get(playerId) as { n: number }).n;
      const qualified = (db.prepare(`
        select count(*) n from players p where p.invited_by = ? and p.liq >= ?
      `).get(playerId, threshold) as { n: number }).n;
      const t = db.prepare('select ticket_no, ticket_at from players where id = ?').get(playerId) as
        { ticket_no: number | null; ticket_at: number | null };
      const ticket = t.ticket_no != null ? { no: t.ticket_no, at: t.ticket_at ?? 0 } : null;
      return { code, coins, invited, qualified, issued: this.ticketsIssued(), ticket };
    },

    /**
     * Issue a ticket, once, when both conditions hold. Numbered in the order
     * issued, inside a transaction so two presses cannot share a number.
     * Asking again for a ticket already held returns the same ticket, which
     * is what makes a double press or a retried request harmless.
     */
    issueTicket(playerId: string, coin: Coin, threshold: number, friends: number, cap: number = TOURNEY.tickets):
      { ok: true; no: number; at: number } | { ok: false; reason: string } {
      db.exec('begin immediate');
      try {
        const st = this.tourneyStatus(playerId, coin, threshold);
        if (!st) { db.exec('rollback'); return { ok: false, reason: 'no such player' }; }
        if (st.ticket) { db.exec('commit'); return { ok: true, ...st.ticket }; }
        // The cap is a count of tickets in existence, checked inside the same
        // transaction that numbers the next one, so the last ticket is one
        // ticket and not two.
        if (st.issued >= cap) { db.exec('rollback'); return { ok: false, reason: 'no tickets left' }; }
        if (st.coins < threshold) { db.exec('rollback'); return { ok: false, reason: 'not enough LIQ' }; }
        if (st.qualified < friends) { db.exec('rollback'); return { ok: false, reason: 'not enough friends' }; }
        const no = (db.prepare('select coalesce(max(ticket_no), 0) + 1 as no from players')
          .get() as { no: number }).no;
        const at = Date.now();
        db.prepare('update players set ticket_no = ?, ticket_at = ? where id = ?').run(no, at, playerId);
        db.exec('commit');
        return { ok: true, no, at };
      } catch (e) {
        db.exec('rollback');
        throw e;
      }
    },

    // --- paying to enter -----------------------------------------------

    /**
     * Note a transfer that arrived. Returns false if we had already seen it.
     *
     * Idempotent by the primary key rather than by checking first, so two
     * watchers, a re-scan and a chain reorganisation all converge on one row.
     * It records; it does not credit — an address we do not recognise leaves a
     * row with no player, which is money waiting rather than money lost.
     */
    recordPayment(p: {
      ref: string; chain: string; from: string; amount: number;
    }): boolean {
      const r = db.prepare(`
        insert into payments (ref, chain, from_addr, amount, seen_at)
        values (?, ?, ?, ?, ?)
        on conflict (ref) do nothing
      `).run(
        p.ref, p.chain,
        // Per chain, not blindly lower-cased: see `normaliseAddress`.
        normaliseAddress(chainById(p.chain)?.kind ?? 'evm', p.from),
        Math.trunc(p.amount), Date.now(),
      );
      return Number(r.changes) > 0;
    },

    /**
     * Give a payment to a player, once.
     *
     * The guard is in the `where`, not in a prior read: `credited = 0` makes
     * the update itself the thing that can only happen once, so two watchers
     * racing on the same transaction cannot both pay out. If it changes no
     * rows, somebody got there first and this call is a no-op.
     */
    creditPayment(ref: string, playerId: string, micro?: number): boolean {
      return creditRef(ref, playerId, micro);
    },

    /** An uncredited payment by its reference, for a player claiming one. */
    payment(ref: string): {
      ref: string; chain: string; from: string; amount: number;
      playerId: string | null; credited: boolean;
    } | null {
      const r = db.prepare('select * from payments where ref = ?').get(ref) as
        Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        ref: String(r.ref),
        chain: String(r.chain),
        from: String(r.from_addr),
        amount: Number(r.amount),
        playerId: r.player_id === null ? null : String(r.player_id),
        credited: Number(r.credited) === 1,
      };
    },

    /** Whose wallet this is, if anybody has signed in with it. */
    playerByWallet(kind: 'evm' | 'solana', address: string): string | null {
      const addr = normaliseAddress(kind, address);
      const col = kind === 'evm' ? 'wallet_evm' : 'wallet_sol';
      const r = db.prepare(`select id from players where ${col} = ?`)
        .get(addr) as { id: string } | undefined;
      return r ? r.id : null;
    },

    /** The address this player pays from, when we know one. */
    walletOf(playerId: string, kind: 'evm' | 'solana'): string | null {
      const col = kind === 'evm' ? 'wallet_evm' : 'wallet_sol';
      const r = db.prepare(`select ${col} as a from players where id = ?`)
        .get(playerId) as { a: string | null } | undefined;
      return r?.a ?? null;
    },

    /**
     * Remember the address a player pays from, so the next one credits itself.
     *
     * Deliberately last-write-wins rather than an error on change: people
     * change wallets, and the alternative is a player who can never pay again
     * from the only wallet they still have. The audit trail is in `payments`,
     * which keeps every sender it ever saw.
     */
    bindWallet(playerId: string, kind: 'evm' | 'solana', address: string): number {
      const col = kind === 'evm' ? 'wallet_evm' : 'wallet_sol';
      const addr = normaliseAddress(kind, address);
      db.prepare(`update players set ${col} = ? where id = ?`).run(addr, playerId);
      /*
       * And anything that arrived from this address before anybody had signed
       * in with it. The watcher credits on arrival only when the sender is
       * already bound; a dollar that landed a few seconds early — the browser
       * sends the signature and the transfer back to back now, and Arbitrum
       * settles in under a second — sat `unclaimed` for good. The signature
       * that just bound this address is the proof the watcher was waiting for,
       * so the same rule is applied late rather than a different one applied.
       *
       * Returns how many, for the log. An address cannot match across the two
       * families — hex and base58 do not overlap — so the sweep needs no chain.
       */
      const waiting = db.prepare(
        'select ref from payments where from_addr = ? and player_id is null and credited = 0',
      ).all(addr) as { ref: string }[];
      let swept = 0;
      for (const { ref } of waiting) if (creditRef(ref, playerId)) swept += 1;
      return swept;
    },

    /**
     * The amount this player should send, held for a while.
     *
     * Returns the one they already hold if it is still live, so reloading the
     * screen does not consume a second slot. Deliberately not refreshed:
     * otherwise a few tabs left open would hold every slot there is.
     *
     * `null` when every amount is spoken for. The caller then quotes the plain
     * price and the player falls back to pasting a hash, which is worse but
     * works — better than refusing to take somebody's money.
     */
    hasWallet(playerId: string): boolean {
      const r = db.prepare(
        'select wallet_evm, wallet_sol from players where id = ?',
      ).get(playerId) as { wallet_evm: string | null; wallet_sol: string | null } | undefined;
      return !!(r && (r.wallet_evm || r.wallet_sol));
    },

    /**
     * Open a trade: debit the stake and record it, in one transaction, or do
     * neither. The balance check is inside the update, for the reason
     * `spendEntry` puts it there — two sockets must not both spend one dollar.
     */
    openTrade(t: {
      playerId: string; coin: string; dir: 1 | -1; stakeMicro: number; leverage: number;
      tOpen: number; pxOpen: number;
    }): number | null {
      db.exec('begin');
      try {
        const r = db.prepare(`
          update players set credit_micro = credit_micro - ?
          where id = ? and credit_micro >= ?
        `).run(t.stakeMicro, t.playerId, t.stakeMicro);
        if (Number(r.changes) === 0) { db.exec('rollback'); return null; }
        const ins = db.prepare(`
          insert into trades (player_id, coin, dir, stake_micro, leverage, t_open, px_open, opened_at)
          values (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(t.playerId, t.coin, t.dir, t.stakeMicro, t.leverage, t.tOpen, t.pxOpen, Date.now());
        db.exec('commit');
        return Number(ins.lastInsertRowid);
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** The open filled after its delay: the entry is where it filled, not where it was pressed. */
    fillTrade(tradeId: number, tOpen: number, pxOpen: number): void {
      db.prepare('update trades set t_open = ?, px_open = ? where id = ? and closed_at is null').run(tOpen, pxOpen, tradeId);
    },

    /** The engine refused after the debit: put the stake back and drop the row. */
    cancelTrade(tradeId: number, playerId: string, stakeMicro: number): void {
      db.exec('begin');
      try {
        db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(stakeMicro, playerId);
        db.prepare('delete from trades where id = ? and closed_at is null').run(tradeId);
        db.exec('commit');
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * Settle a trade: credit what it paid, award any LIQ, close the row — once.
     * The `closed_at is null` guard makes a second settlement of one trade a
     * no-op rather than a second payout.
     */
    /** A consistent copy of the whole database, written while it stays live. */
    backupTo(file: string): void {
      db.prepare('vacuum into ?').run(file);
    },

    closeTrade(t: {
      tradeId: number; playerId: string; tClose: number; pxClose: number; m: number;
      payoutMicro: number; liquidated: boolean; liq: number;
    }): number {
      db.exec('begin');
      try {
        // LIQ is capped at its supply: once LIQ_SUPPLY has been minted, a
        // liquidation mints nothing more. Returns what this one minted.
        const minted = Number((db.prepare(`select value from counters where name = 'liq_minted'`).get() as { value: number }).value);
        t = { ...t, liq: Math.max(0, Math.min(Math.trunc(t.liq), LIQ_SUPPLY - minted)) };
        const r = db.prepare(`
          update trades set t_close = ?, px_close = ?, m = ?, payout_micro = ?, liquidated = ?,
                            liq = ?, closed_at = ?
          where id = ? and player_id = ? and closed_at is null
        `).run(t.tClose, t.pxClose, t.m, t.payoutMicro, t.liquidated ? 1 : 0, t.liq, Date.now(),
          t.tradeId, t.playerId);
        if (Number(r.changes) > 0) {
          db.prepare('update players set credit_micro = credit_micro + ?, liq = liq + ? where id = ?')
            .run(Math.max(0, Math.trunc(t.payoutMicro)), Math.max(0, Math.trunc(t.liq)), t.playerId);
          if (t.liq > 0) db.prepare(`update counters set value = value + ? where name = 'liq_minted'`).run(Math.trunc(t.liq));
        }
        db.exec('commit');
        return Number(r.changes) > 0 ? t.liq : 0;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * Trades left open by a relay that stopped — a restart, a crash. Nothing
     * watched them after that, so their outcome is unknown, and the stake goes
     * back. Our failure, not the player's.
     */
    /**
     * Start a paid LIQ ARENA match: take the entry and record the run, in one
     * transaction, or neither. The balance check is inside the update, as for
     * a trade: two presses must not both spend one dollar.
     */
    arenaStart(r: {
      id: string; playerId: string; mode: string; seed: number; skin: string; team: number; weapon: string; entryMicro: number;
    }): boolean {
      db.exec('begin');
      try {
        const u = db.prepare(`update players set credit_micro = credit_micro - ? where id = ? and credit_micro >= ?`)
          .run(r.entryMicro, r.playerId, r.entryMicro);
        if (Number(u.changes) === 0) { db.exec('rollback'); return false; }
        db.prepare(`insert into arena_runs (id, player_id, mode, seed, skin, team, weapon, entry_micro, started_at)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(r.id, r.playerId, r.mode, r.seed, r.skin, r.team, r.weapon, r.entryMicro, Date.now());
        db.exec('commit');
        return true;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * Settle a run from its replay: mint its LIQ and close it — once. Capped at
     * what is left of the supply, as a liquidation's is. Returns what it minted,
     * or null if the run was not open.
     */
    arenaScore(id: string, steps: number, kills: number, assists: number, liq: number): number | null {
      db.exec('begin');
      try {
        const run = db.prepare(`select player_id from arena_runs where id = ? and status = 'open'`).get(id) as { player_id: string } | undefined;
        if (!run) { db.exec('rollback'); return null; }
        const minted = Number((db.prepare(`select value from counters where name = 'liq_minted'`).get() as { value: number }).value);
        const give = Math.max(0, Math.min(Math.trunc(liq), LIQ_SUPPLY - minted));
        db.prepare(`update arena_runs set status = 'scored', finished_at = ?, steps = ?, kills = ?, assists = ?, liq = ? where id = ?`)
          .run(Date.now(), steps, kills, assists, give, id);
        if (give > 0) {
          db.prepare('update players set liq = liq + ? where id = ?').run(give, run.player_id);
          db.prepare(`update counters set value = value + ? where name = 'liq_minted'`).run(give);
        }
        db.exec('commit');
        return give;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * A run lost to us — a relay restart took its input log — gives the entry
     * back as credit, once. Returns how many were given back.
     */
    /**
     * Take an ARENA entry: the balance debited and the row written in one transaction, or neither. The check is in
     * the update, so two presses cannot both spend one balance. Returns the entry's id, or null if short.
     */
    matchEntryTake(playerId: string, kind: 'fillgo' | 'tourney', entryMicro: number): number | null {
      db.exec('begin');
      try {
        const u = db.prepare(`update players set credit_micro = credit_micro - ? where id = ? and credit_micro >= ?`)
          .run(entryMicro, playerId, entryMicro);
        if (Number(u.changes) === 0) { db.exec('rollback'); return null; }
        const r = db.prepare(`insert into match_entries (player_id, kind, entry_micro, created_at) values (?, ?, ?, ?)`)
          .run(playerId, kind, entryMicro, Date.now());
        db.exec('commit');
        return Number(r.lastInsertRowid);
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** An entry given back unplayed, once: the seat left, the page gone, the match never held. */
    matchEntryRefund(id: number): boolean {
      db.exec('begin');
      try {
        const e = db.prepare(`select player_id, entry_micro from match_entries where id = ? and status in ('seated', 'playing')`).get(id) as
          { player_id: string; entry_micro: number } | undefined;
        if (!e) { db.exec('rollback'); return false; }
        db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(e.entry_micro, e.player_id);
        db.prepare(`update match_entries set status = 'refunded', settled_at = ? where id = ?`).run(Date.now(), id);
        db.exec('commit');
        return true;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** The entries a match began with. */
    matchEntriesStart(ids: number[], matchId: string): void {
      const st = db.prepare(`update match_entries set status = 'playing', match_id = ? where id = ? and status = 'seated'`);
      for (const id of ids) st.run(matchId, id);
    },

    /**
     * An entry settled, once: the prize credited, the LIQ minted (capped at what is left of the supply, as a
     * liquidation's is), its place kept. Returns what was minted, or null if it was not open.
     */
    matchEntrySettle(id: number, place: number | null, prizeMicro: number, liq: number): number | null {
      db.exec('begin');
      try {
        const e = db.prepare(`select player_id from match_entries where id = ? and status in ('seated', 'playing')`).get(id) as { player_id: string } | undefined;
        if (!e) { db.exec('rollback'); return null; }
        const minted = Number((db.prepare(`select value from counters where name = 'liq_minted'`).get() as { value: number }).value);
        const give = Math.max(0, Math.min(Math.trunc(liq), LIQ_SUPPLY - minted));
        const prize = Math.max(0, Math.trunc(prizeMicro));
        db.prepare(`update match_entries set status = ?, place = ?, prize_micro = ?, liq = ?, settled_at = ? where id = ?`)
          .run(prize > 0 ? 'won' : 'lost', place, prize, give, Date.now(), id);
        if (prize > 0 || give > 0) db.prepare('update players set credit_micro = credit_micro + ?, liq = liq + ? where id = ?').run(prize, give, e.player_id);
        if (give > 0) db.prepare(`update counters set value = value + ? where name = 'liq_minted'`).run(give);
        db.exec('commit');
        return give;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** A match into the record, once (18 Nov 2026): the match and every person in it, the account looked up by the entry. */
    recordMatch(r: MatchRecord): void {
      db.exec('begin');
      try {
        const ent = db.prepare('select player_id, entry_micro from match_entries where id = ?');
        let entries = 0, prizes = 0;
        const people = r.people.map((p) => {
          const e = p.entryId !== null ? ent.get(p.entryId) as { player_id: string; entry_micro: number } | undefined : undefined;
          entries += e?.entry_micro ?? 0; prizes += p.prizeMicro;
          return { ...p, playerId: e?.player_id ?? null, entryMicro: e?.entry_micro ?? 0 };
        });
        db.prepare(`insert or ignore into matches (id, kind, entry_micro, started_at, ended_at, ended, rounds, stage, seats, humans, bots,
          pool_micro, entries_micro, prizes_micro, bot_prize_micro, winner_bot) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(r.id, r.kind, Math.round(r.entry * 1_000_000), r.startedAt, r.endedAt, r.ended, r.rounds, r.stage, r.seats, r.humans, r.bots,
            r.poolMicro, entries, prizes, r.botPrizeMicro, r.winnerBot === null ? null : r.winnerBot ? 1 : 0);
        const ins = db.prepare(`insert or ignore into match_players (match_id, pid, name, player_id, entry_micro, place, out_round, broke, trades,
          balance, prize_micro, liq, wait_ms) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        for (const p of people) ins.run(r.id, p.pid, p.name, p.playerId, p.entryMicro, p.place, p.outRound, p.broke ? 1 : 0, p.trades, p.balance, p.prizeMicro, p.liq, Math.round(p.waitMs));
        db.exec('commit');
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * The admin's tournament analytics (18 Nov 2026). Money from `match_entries` — the book, kept since paid matches
     * began on 14 Nov; play from `matches` and `match_players`, kept from 18 Nov. Windows: the last day, week, all.
     */
    tournamentAnalytics(days = 14, now = Date.now()) {
      const day = 86_400_000;
      const all = <T>(sql: string, ...a: (number | string)[]) => db.prepare(sql).all(...a) as T[];
      const one = <T>(sql: string, ...a: (number | string)[]) => db.prepare(sql).get(...a) as T;
      const windows = { d1: now - day, d7: now - 7 * day, all: 0 };
      const per = (since: number) => ({
        rooms: all<Record<string, number | string>>(`
          select m.kind, m.entry_micro, count(*) matches, sum(m.ended = 'done') done, sum(m.humans) people, sum(m.bots) bots,
                 sum(m.entries_micro) entries, sum(m.prizes_micro) prizes, sum(m.bot_prize_micro) bot_prizes,
                 sum(m.winner_bot = 0) human_wins, sum(m.winner_bot is not null) decided,
                 avg(m.ended_at - m.started_at) dur_ms, avg(m.rounds) rounds
            from matches m where m.ended_at >= ? group by m.kind, m.entry_micro order by m.kind, m.entry_micro`, since),
        roomPlay: all<Record<string, number | string>>(`
          select m.kind, m.entry_micro, count(distinct mp.pid) players, avg(mp.broke) broke, avg(mp.trades) trades, avg(mp.wait_ms) wait_ms,
                 avg(mp.out_round) out_round, sum(mp.liq) liq
            from match_players mp join matches m on m.id = mp.match_id where m.ended_at >= ? group by m.kind, m.entry_micro`, since),
        players: one<{ n: number }>(`select count(distinct mp.pid) n from match_players mp join matches m on m.id = mp.match_id where m.ended_at >= ?`, since).n,
        paying: one<{ n: number }>(`select count(distinct player_id) n from match_entries where status in ('playing', 'won', 'lost') and created_at >= ?`, since).n,
        book: one<Record<string, number>>(`
          select coalesce(sum(case when status in ('playing', 'won', 'lost') then entry_micro end), 0) entries,
                 coalesce(sum(status in ('playing', 'won', 'lost')), 0) entry_n,
                 coalesce(sum(case when status = 'refunded' then entry_micro end), 0) refunded,
                 coalesce(sum(prize_micro), 0) prizes, coalesce(sum(status = 'won'), 0) wins, coalesce(sum(liq), 0) liq
            from match_entries where created_at >= ?`, since),
      });
      const perDay = all<Record<string, number>>(`
        select m.ended_at / ${day} d, count(*) matches, sum(m.humans) people, sum(m.entries_micro) entries, sum(m.prizes_micro) prizes,
               (select count(distinct mp.pid) from match_players mp join matches m2 on m2.id = mp.match_id where m2.ended_at / ${day} = m.ended_at / ${day}) players
          from matches m where m.ended_at >= ? group by d order by d`, now - days * day);
      const recent = all<Record<string, unknown>>(`
        select m.*, (select name from match_players where match_id = m.id and place = 1) winner_name,
               (select group_concat(name, ', ') from match_players where match_id = m.id) people_names
          from matches m order by m.ended_at desc limit 150`);
      const funnel = one<Record<string, number>>(`
        select count(*) players,
               sum(free_n > 0) free, sum(paid_n > 0) paid, sum(free_n > 0 and paid_n > 0) both, sum(days > 1) returned,
               sum(n >= 5) five_plus
          from (select mp.pid, count(*) n, count(distinct m.ended_at / ${day}) days,
                       sum(m.entry_micro = 0) free_n, sum(mp.entry_micro > 0) paid_n
                  from match_players mp join matches m on m.id = mp.match_id group by mp.pid)`);
      const top = all<Record<string, unknown>>(`
        select coalesce(mp.player_id, mp.pid) who, max(mp.name) name, max(mp.player_id) player_id, count(*) matches,
               sum(mp.place = 1) wins, sum(mp.prize_micro) prizes, sum(mp.entry_micro) entries, sum(mp.trades) trades, max(m.ended_at) last
          from match_players mp join matches m on m.id = mp.match_id group by who order by matches desc limit 50`);
      const byPlayer = all<Record<string, unknown>>(`
        select player_id, count(*) entries, coalesce(sum(entry_micro), 0) entries_micro, coalesce(sum(prize_micro), 0) prizes_micro,
               sum(status = 'won') wins
          from match_entries where status in ('playing', 'won', 'lost') group by player_id`);
      return { windows: { d1: per(windows.d1), d7: per(windows.d7), all: per(0) }, perDay, recent, funnel, top, byPlayer };
    },

    /** Entries a relay restart left unsettled — the matches lived in its memory — given back, once. */
    voidOpenMatchEntries(): number {
      db.exec('begin');
      try {
        const open = db.prepare(`select id, player_id, entry_micro from match_entries where status in ('seated', 'playing')`).all() as
          { id: number; player_id: string; entry_micro: number }[];
        for (const r of open) {
          db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(r.entry_micro, r.player_id);
          db.prepare(`update match_entries set status = 'refunded', settled_at = ? where id = ?`).run(Date.now(), r.id);
        }
        db.exec('commit');
        return open.length;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    voidOpenArenaRuns(): number {
      db.exec('begin');
      try {
        const open = db.prepare(`select id, player_id, entry_micro from arena_runs where status = 'open'`).all() as
          { id: string; player_id: string; entry_micro: number }[];
        for (const r of open) {
          db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(r.entry_micro, r.player_id);
          db.prepare(`update arena_runs set status = 'void', finished_at = ? where id = ?`).run(Date.now(), r.id);
        }
        db.exec('commit');
        return open.length;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * Take a CANDLES call: the stake off the balance and the game recorded, in
     * one transaction, or neither — and not while this player has a game open.
     */
    candleStart(g: {
      id: string; playerId: string; calls: string; stakeMicro: number; feeMicro: number;
      version: number; table: readonly number[]; lockAt: number; firstAt: number;
    }): 'ok' | 'busy' | 'broke' {
      db.exec('begin');
      try {
        if (db.prepare(`select 1 from candle_games where player_id = ? and status = 'open' and game = 'candles'`).get(g.playerId)) {
          db.exec('rollback'); return 'busy';
        }
        const u = db.prepare(`update players set credit_micro = credit_micro - ? where id = ? and credit_micro >= ?`)
          .run(g.stakeMicro, g.playerId, g.stakeMicro);
        if (Number(u.changes) === 0) { db.exec('rollback'); return 'broke'; }
        db.prepare(`insert into candle_games (id, player_id, calls, stake_micro, fee_micro, table_version, paytable, lock_at, first_at)
          values (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(g.id, g.playerId, g.calls, g.stakeMicro, g.feeMicro, g.version, JSON.stringify(g.table), g.lockAt, g.firstAt);
        db.exec('commit');
        return 'ok';
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * Settle an open game, once: credit the payout (or, voided, the whole
     * stake), mint a liquidated game's LIQ inside the supply cap, and close it.
     * Returns the LIQ minted, or null if it was not open.
     */
    candleSettle(id: string, r: { status: 'won' | 'lost' | 'void'; streak: number; payoutMicro: number; candles: unknown; liq?: number }): number | null {
      db.exec('begin');
      try {
        const g = db.prepare(`select player_id, stake_micro from candle_games where id = ? and status = 'open'`).get(id) as
          { player_id: string; stake_micro: number } | undefined;
        if (!g) { db.exec('rollback'); return null; }
        const give = r.status === 'void' ? Number(g.stake_micro) : Math.max(0, Math.trunc(r.payoutMicro));
        const minted = Number((db.prepare(`select value from counters where name = 'liq_minted'`).get() as { value: number }).value);
        const liq = r.status === 'lost' ? Math.max(0, Math.min(Math.trunc(r.liq ?? 0), LIQ_SUPPLY - minted)) : 0;
        db.prepare(`update candle_games set status = ?, streak = ?, payout_micro = ?, candles = ?, finished_at = ?, liq = ? where id = ?`)
          .run(r.status, r.streak, r.status === 'void' ? 0 : give, JSON.stringify(r.candles), Date.now(), liq, id);
        if (give > 0) db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(give, g.player_id);
        if (liq > 0) {
          db.prepare('update players set liq = liq + ? where id = ?').run(liq, g.player_id);
          db.prepare(`update counters set value = value + ? where name = 'liq_minted'`).run(liq);
        }
        db.exec('commit');
        return liq;
      } catch (e) { db.exec('rollback'); throw e; }
    },

    candleGame(id: string): CandleGameRow | null {
      const r = db.prepare(`select * from candle_games where id = ?`).get(id) as Record<string, unknown> | undefined;
      return r ? candleRow(r) : null;
    },

    /** This player's open game, else the newest one — what a page reload resumes. */
    candleLatest(playerId: string): CandleGameRow | null {
      const r = (db.prepare(`select * from candle_games where player_id = ? and status = 'open' and game = 'candles' limit 1`).get(playerId)
        ?? db.prepare(`select * from candle_games where player_id = ? and game = 'candles' order by lock_at desc limit 1`).get(playerId)) as Record<string, unknown> | undefined;
      return r ? candleRow(r) : null;
    },

    openCandleGames(): CandleGameRow[] {
      return (db.prepare(`select * from candle_games where status = 'open' and game = 'candles'`).all() as Record<string, unknown>[]).map(candleRow);
    },

    /** Take an UP/DOWN trade: the stake off the balance and the trade recorded, in one transaction, or neither. */
    updownStart(t: { id: string; playerId: string; calls: string; stakeMicro: number; feeMicro: number; payout: number; pressAt: number; fillAt: number }): 'ok' | 'broke' {
      db.exec('begin');
      try {
        const u = db.prepare(`update players set credit_micro = credit_micro - ? where id = ? and credit_micro >= ?`)
          .run(t.stakeMicro, t.playerId, t.stakeMicro);
        if (Number(u.changes) === 0) { db.exec('rollback'); return 'broke'; }
        db.prepare(`insert into candle_games (id, player_id, calls, stake_micro, fee_micro, table_version, paytable, lock_at, first_at, game)
          values (?, ?, ?, ?, ?, 1, ?, ?, ?, 'updown')`)
          .run(t.id, t.playerId, t.calls, t.stakeMicro, t.feeMicro, JSON.stringify([0, t.payout]), t.pressAt, t.fillAt);
        db.exec('commit');
        return 'ok';
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** This player's UP/DOWN trades still open, and those settled since `since` — what the screen follows. */
    updownTrades(playerId: string, since: number): CandleGameRow[] {
      return (db.prepare(`select * from candle_games where player_id = ? and game = 'updown'
          and (status = 'open' or finished_at >= ?) order by lock_at`).all(playerId, since) as Record<string, unknown>[]).map(candleRow);
    },

    openUpdownTrades(): CandleGameRow[] {
      return (db.prepare(`select * from candle_games where status = 'open' and game = 'updown'`).all() as Record<string, unknown>[]).map(candleRow);
    },

    /** The feed's own candles, counted as they close, for the published tie rate. */
    countCandle(tied: boolean): void {
      db.prepare(`insert into counters (name, value) values ('candles_seen', 1) on conflict(name) do update set value = value + 1`).run();
      if (tied) db.prepare(`insert into counters (name, value) values ('candles_tied', 1) on conflict(name) do update set value = value + 1`).run();
    },

    /** Turnover, fees and payouts over settled games; and the feed's tie count. */
    candleStats(since = 0): { games: number; stakeMicro: number; feeMicro: number; payoutMicro: number; tens: number; seen: number; tied: number } {
      const g = db.prepare(`select count(*) n, coalesce(sum(stake_micro), 0) s, coalesce(sum(fee_micro), 0) f,
          coalesce(sum(payout_micro), 0) p, coalesce(sum(streak = 10), 0) tens
        from candle_games where status in ('won', 'lost') and game = 'candles' and lock_at >= ?`).get(since) as { n: number; s: number; f: number; p: number; tens: number };
      const c = (name: string) => Number((db.prepare(`select value from counters where name = ?`).get(name) as { value: number } | undefined)?.value ?? 0);
      return { games: Number(g.n), stakeMicro: Number(g.s), feeMicro: Number(g.f), payoutMicro: Number(g.p), tens: Number(g.tens), seen: c('candles_seen'), tied: c('candles_tied') };
    },

    arenaRun(id: string): { id: string; playerId: string; mode: string; seed: number; skin: string; team: number; weapon: string; status: string; liq: number } | null {
      const r = db.prepare(`select id, player_id, mode, seed, skin, team, weapon, status, liq from arena_runs where id = ?`).get(id) as
        { id: string; player_id: string; mode: string; seed: number; skin: string; team: number; weapon: string; status: string; liq: number } | undefined;
      return r ? { id: r.id, playerId: r.player_id, mode: r.mode, seed: Number(r.seed), skin: r.skin, team: Number(r.team), weapon: r.weapon, status: r.status, liq: Number(r.liq) } : null;
    },

    refundOpenTrades(): number {
      const open = db.prepare('select id, player_id, stake_micro from trades where closed_at is null')
        .all() as { id: number; player_id: string; stake_micro: number }[];
      for (const t of open) {
        db.exec('begin');
        try {
          const r = db.prepare(`update trades set closed_at = ?, payout_micro = stake_micro, m = 1,
                                liquidated = 0, liq = 0, note = 'relay stopped; stake refunded'
                                where id = ? and closed_at is null`).run(Date.now(), t.id);
          if (Number(r.changes) > 0) {
            db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(t.stake_micro, t.player_id);
          }
          db.exec('commit');
        } catch (e) { db.exec('rollback'); throw e; }
      }
      return open.length;
    },

    /**
     * Ask for a withdrawal: check the limits, debit the credit and queue it,
     * in one transaction, or do none of it. The sender picks it up from the
     * queue; a send that fails before reaching the chain gives the credit back
     * (`failWithdrawal`).
     *
     * Limits are per player per rolling day and for the whole relay per
     * rolling day, counting everything not failed — a queued withdrawal has
     * spent its share as surely as a confirmed one.
     */
    requestWithdrawal(w: {
      playerId: string; chain: string; address: string; amountMicro: number;
      minMicro: number; maxMicro: number; dailyMicro: number; globalDailyMicro: number;
    }): { ok: true; id: number } | { ok: false; reason: string } {
      const amt = Math.trunc(w.amountMicro);
      if (!(amt >= w.minMicro)) return { ok: false, reason: `the minimum is ${w.minMicro / 1e6} USDC` };
      if (amt > w.maxMicro) return { ok: false, reason: `the most per withdrawal is ${w.maxMicro / 1e6} USDC` };
      const since = Date.now() - 86_400_000;
      db.exec('begin');
      try {
        const mine = (db.prepare(`select coalesce(sum(amount_micro), 0) as s from withdrawals
          where player_id = ? and status != 'failed' and requested_at > ?`).get(w.playerId, since) as { s: number }).s;
        if (Number(mine) + amt > w.dailyMicro) {
          db.exec('rollback');
          return { ok: false, reason: `that is over the daily limit of ${w.dailyMicro / 1e6} USDC` };
        }
        const all = (db.prepare(`select coalesce(sum(amount_micro), 0) as s from withdrawals
          where status != 'failed' and requested_at > ?`).get(since) as { s: number }).s;
        if (Number(all) + amt > w.globalDailyMicro) {
          db.exec('rollback');
          return { ok: false, reason: 'withdrawals are paused for today — try again tomorrow' };
        }
        const r = db.prepare(`update players set credit_micro = credit_micro - ?
          where id = ? and credit_micro >= ?`).run(amt, w.playerId, amt);
        if (Number(r.changes) === 0) { db.exec('rollback'); return { ok: false, reason: 'not enough balance' }; }
        const ins = db.prepare(`insert into withdrawals (player_id, chain, address, amount_micro, status, requested_at)
          values (?, ?, ?, ?, 'pending', ?)`).run(w.playerId, w.chain, w.address, amt, Date.now());
        db.exec('commit');
        return { ok: true, id: Number(ins.lastInsertRowid) };
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** Micro-USDC queued to pay on a chain and not yet sent — what the payout wallet already owes. */
    queuedWithdrawals(chain: string): number {
      return Number((db.prepare(`select coalesce(sum(amount_micro), 0) s from withdrawals
        where chain = ? and status in ('pending', 'sending')`).get(chain) as { s: number }).s);
    },

    /** How much of the player's rolling daily limit is left. */
    withdrawLeft(playerId: string, dailyMicro: number): number {
      const since = Date.now() - 86_400_000;
      const mine = (db.prepare(`select coalesce(sum(amount_micro), 0) as s from withdrawals
        where player_id = ? and status != 'failed' and requested_at > ?`).get(playerId, since) as { s: number }).s;
      return Math.max(0, dailyMicro - Number(mine));
    },

    /** The oldest withdrawal waiting to be sent, claimed so it is sent once. */
    claimWithdrawal(): { id: number; playerId: string; chain: string; address: string; amountMicro: number } | null {
      const r = db.prepare(`select id, player_id, chain, address, amount_micro from withdrawals
        where status = 'pending' order by id limit 1`).get() as
        { id: number; player_id: string; chain: string; address: string; amount_micro: number } | undefined;
      if (!r) return null;
      const u = db.prepare(`update withdrawals set status = 'sending' where id = ? and status = 'pending'`).run(r.id);
      if (Number(u.changes) === 0) return null;
      return { id: r.id, playerId: r.player_id, chain: r.chain, address: r.address, amountMicro: r.amount_micro };
    },

    /** Broadcast: the reference is known, the outcome not yet. */
    markWithdrawalSent(id: number, ref: string): void {
      db.prepare(`update withdrawals set status = 'sent', ref = ?, sent_at = ? where id = ? and status = 'sending'`).run(ref, Date.now(), id);
    },

    /** Final states that move no money: confirmed, or unknown for a human to look at. */
    finishWithdrawal(id: number, status: 'confirmed' | 'unknown', error?: string, from: string[] = ['sending', 'sent']): void {
      // Only from the states the caller expects: a late sender must not
      // overwrite an operator's refund, and vice versa.
      db.prepare(`update withdrawals set status = ?, error = ?, done_at = ? where id = ?
        and status in (${from.map(() => '?').join(',')})`)
        .run(status, error ?? null, Date.now(), id, ...from);
    },

    /**
     * It never reached the chain: the credit goes back, once. Only for a
     * failure known to be before broadcast — anything ambiguous is `unknown`.
     */
    failWithdrawal(id: number, error: string): void {
      db.exec('begin');
      try {
        const r = db.prepare(`select player_id, amount_micro, status from withdrawals where id = ?`).get(id) as
          { player_id: string; amount_micro: number; status: string } | undefined;
        if (r && r.status !== 'failed' && r.status !== 'confirmed') {
          db.prepare(`update withdrawals set status = 'failed', error = ?, done_at = ? where id = ?`).run(error, Date.now(), id);
          db.prepare(`update players set credit_micro = credit_micro + ? where id = ?`).run(r.amount_micro, r.player_id);
        }
        db.exec('commit');
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /** A player's recent withdrawals, newest first, for their own screen. */
    withdrawalsOf(playerId: string, limit = 10): {
      id: number; chain: string; amountMicro: number; status: string; ref: string | null; requestedAt: number;
    }[] {
      return (db.prepare(`select id, chain, amount_micro, status, ref, requested_at from withdrawals
        where player_id = ? order by id desc limit ?`).all(playerId, limit) as
        { id: number; chain: string; amount_micro: number; status: string; ref: string | null; requested_at: number }[])
        .map((r) => ({ id: r.id, chain: r.chain, amountMicro: r.amount_micro, status: r.status, ref: r.ref, requestedAt: r.requested_at }));
    },

    /**
     * Withdrawals a stopped relay left in `sending`: whether they reached the
     * chain is unknown, so they are not refunded — they wait for a human.
     */
    strandedWithdrawals(): number {
      const r = db.prepare(`update withdrawals set status = 'unknown', error = 'relay stopped while sending', done_at = ?
        where status = 'sending'`).run(Date.now());
      return Number(r.changes);
    },

    /** One setting, as stored JSON, or undefined. */
    getSetting(key: string): unknown {
      const r = db.prepare('select value from settings where key = ?').get(key) as { value: string } | undefined;
      if (!r) return undefined;
      try { return JSON.parse(r.value); } catch { return undefined; }
    },
    setSetting(key: string, value: unknown): void {
      db.prepare(`insert into settings (key, value, updated_at) values (?, ?, ?)
        on conflict(key) do update set value = excluded.value, updated_at = excluded.updated_at`)
        .run(key, JSON.stringify(value), Date.now());
    },

    isBlocked(playerId: string): boolean {
      const r = db.prepare('select blocked from players where id = ?').get(playerId) as { blocked: number } | undefined;
      return !!r?.blocked;
    },
    setBlocked(playerId: string, blocked: boolean): boolean {
      return Number(db.prepare('update players set blocked = ? where id = ?').run(blocked ? 1 : 0, playerId).changes) > 0;
    },

    /** Closed trades since the last review clearance, as `review.ts` judges them. */
    tradingProfile(playerId: string): { n: number; liqRate: number; ret: number; pnlMicro: number } {
      const r = db.prepare(`select count(*) n, coalesce(sum(t.liquidated), 0) liqd,
          coalesce(sum(t.stake_micro), 0) staked, coalesce(sum(t.payout_micro - t.stake_micro), 0) pnl
        from trades t join players p on p.id = t.player_id
        where t.player_id = ? and t.closed_at is not null and coalesce(t.note, '') = ''
          and t.closed_at > p.review_cleared_at`).get(playerId) as { n: number; liqd: number; staked: number; pnl: number };
      const n = Number(r.n);
      return {
        n, liqRate: n ? Number(r.liqd) / n : 0,
        ret: Number(r.staked) > 0 ? Number(r.pnl) / Number(r.staked) : 0, pnlMicro: Number(r.pnl),
      };
    },
    /** Under review, and why — null when not. */
    reviewOf(playerId: string): string | null {
      const r = db.prepare('select review_at, review_reason from players where id = ?').get(playerId) as
        { review_at: number | null; review_reason: string | null } | undefined;
      return r?.review_at ? (r.review_reason ?? 'under review') : null;
    },
    /** Flag a player for review. True only when this call flagged them. */
    flagReview(playerId: string, reason: string): boolean {
      return Number(db.prepare('update players set review_at = ?, review_reason = ? where id = ? and review_at is null')
        .run(Date.now(), reason, playerId).changes) > 0;
    },
    /** The operator cleared it: trades from here on are judged afresh. */
    clearReview(playerId: string): boolean {
      return Number(db.prepare('update players set review_at = null, review_reason = null, review_cleared_at = ? where id = ?')
        .run(Date.now(), playerId).changes) > 0;
    },
    /** Players with a trade closed since `sinceMs` and no review open: what the sweep looks at. */
    recentTraders(sinceMs: number): string[] {
      return (db.prepare(`select distinct t.player_id id from trades t join players p on p.id = t.player_id
        where t.closed_at > ? and p.review_at is null`).all(sinceMs) as { id: string }[]).map((r) => r.id);
    },

    /**
     * An operator's correction to a balance, up or down, with the reason —
     * recorded beside the change so every credit in the system still has a
     * source. A debit cannot take a balance below zero.
     */
    adjustCredit(playerId: string, deltaMicro: number, note: string): { ok: boolean; creditMicro: number } {
      const d = Math.trunc(deltaMicro);
      db.exec('begin');
      try {
        const r = d >= 0
          ? db.prepare('update players set credit_micro = credit_micro + ? where id = ?').run(d, playerId)
          : db.prepare('update players set credit_micro = credit_micro + ? where id = ? and credit_micro >= ?').run(d, playerId, -d);
        if (Number(r.changes) === 0) { db.exec('rollback'); return { ok: false, creditMicro: this.creditOf(playerId) }; }
        db.prepare('insert into adjustments (player_id, delta_micro, note, at) values (?, ?, ?, ?)').run(playerId, d, note, Date.now());
        db.exec('commit');
        return { ok: true, creditMicro: this.creditOf(playerId) };
      } catch (e) { db.exec('rollback'); throw e; }
    },

    /**
     * An operator settles a withdrawal the sender left `unknown`: confirmed
     * (the money left, checked on an explorer) or refunded (it did not).
     */
    resolveWithdrawal(id: number, outcome: 'confirmed' | 'refund', note: string): boolean {
      /*
       * `unknown` only — 13 Oct 2026, from the security audit. `sent` is the
       * minute the sender is still waiting for confirmation; a refund there
       * paid the player twice, and the sender's `confirmed` then hid it.
       */
      const r = db.prepare('select status from withdrawals where id = ?').get(id) as { status: string } | undefined;
      if (!r || r.status !== 'unknown') return false;
      if (outcome === 'confirmed') this.finishWithdrawal(id, 'confirmed', `resolved by hand: ${note}`, ['unknown']);
      else this.failWithdrawal(id, `refunded by hand: ${note}`);
      return true;
    },

    /**
     * The money picture for the admin page, in micro-USDC: what came in, what
     * went out, what players hold (the house's liability), and what the house
     * has made on trades — stakes taken less payouts made.
     */
    moneyOverview() {
      const one = <T>(sql: string, ...a: unknown[]) => db.prepare(sql).get(...(a as never[])) as T;
      const dep = one<{ n: number; s: number; c: number }>(`select count(*) n, coalesce(sum(amount), 0) s,
        coalesce(sum(case when credited = 1 then amount else 0 end), 0) c from payments`);
      const wd = db.prepare(`select status, count(*) n, coalesce(sum(amount_micro), 0) s from withdrawals group by status`)
        .all() as { status: string; n: number; s: number }[];
      const tr = one<{ n: number; open: number; staked: number; paid: number; liqd: number; liq: number }>(`
        select count(*) n,
               coalesce(sum(case when closed_at is null then 1 else 0 end), 0) open,
               coalesce(sum(case when closed_at is not null and coalesce(note, '') = '' then stake_micro else 0 end), 0) staked,
               coalesce(sum(case when closed_at is not null and coalesce(note, '') = '' then payout_micro else 0 end), 0) paid,
               coalesce(sum(liquidated), 0) liqd, coalesce(sum(liq), 0) liq
        from trades`);
      const day = Date.now() - 86_400_000;
      const tr24 = one<{ n: number; staked: number; paid: number; fees: number }>(`
        select count(*) n, coalesce(sum(stake_micro), 0) staked, coalesce(sum(payout_micro), 0) paid,
               coalesce(sum(${HOUSE_SQL}), 0) fees
        from trades where closed_at > ? and coalesce(note, '') = ''`, day);
      const fees = one<{ s: number }>(`select coalesce(sum(${HOUSE_SQL}), 0) s from trades
        where closed_at is not null and coalesce(note, '') = ''`);
      // CANDLES games are against the same LP pool (3 Nov 2026): a stake pays in, a streak is paid
      // out, and the house takes 2% of the stake. Only games that played out — a void is refunded.
      const cgAt = (since: number) => one<{ s: number; p: number; f: number }>(`select coalesce(sum(stake_micro), 0) s,
          coalesce(sum(payout_micro), 0) p, coalesce(sum(fee_micro), 0) f
        from candle_games where status in ('won', 'lost') and finished_at > ?`, since);
      const cgAll = cgAt(0);
      const cg24 = cgAt(day);
      // The house's fees and the LP's result a day, for the last two weeks.
      const since14 = Date.now() - 14 * 86_400_000;
      const perDay = db.prepare(`
        select d, coalesce(sum(house), 0) house, coalesce(sum(total), 0) total from (
          select closed_at / 86400000 d, ${HOUSE_SQL} house, stake_micro - payout_micro total
          from trades where closed_at > ? and coalesce(note, '') = ''
          union all
          select finished_at / 86400000 d, fee_micro house, stake_micro - payout_micro total
          from candle_games where status in ('won', 'lost') and finished_at > ?
        ) group by d order by d
      `).all(since14, since14) as { d: number; house: number; total: number }[];
      // CANDLES games for the overview: played, open, the last day, liquidated, LIQ minted.
      const cgN = one<{ n: number; open: number; d1: number; lost: number; liq: number; staked: number; ud: number; ud_open: number; ud_staked: number }>(`
        select count(*) n,
               coalesce(sum(case when status = 'open' then 1 else 0 end), 0) open,
               coalesce(sum(case when lock_at > ? then 1 else 0 end), 0) d1,
               coalesce(sum(case when status = 'lost' then 1 else 0 end), 0) lost,
               coalesce(sum(liq), 0) liq,
               coalesce(sum(stake_micro), 0) staked,
               coalesce(sum(case when game = 'updown' then 1 else 0 end), 0) ud,
               coalesce(sum(case when game = 'updown' and status = 'open' then 1 else 0 end), 0) ud_open,
               coalesce(sum(case when game = 'updown' then stake_micro else 0 end), 0) ud_staked
        from candle_games`, day);
      const held = one<{ s: number; liq: number; blocked: number; review: number }>(`select coalesce(sum(credit_micro), 0) s,
        coalesce(sum(liq), 0) liq, coalesce(sum(blocked), 0) blocked,
        coalesce(sum(case when review_at is not null then 1 else 0 end), 0) review from players`);
      const adj = one<{ s: number }>('select coalesce(sum(delta_micro), 0) s from adjustments');
      return {
        deposits: { count: Number(dep.n), micro: Number(dep.s), creditedMicro: Number(dep.c) },
        withdrawals: Object.fromEntries(wd.map((w) => [w.status, { count: Number(w.n), micro: Number(w.s) }])),
        trades: {
          count: Number(tr.n), open: Number(tr.open), stakedMicro: Number(tr.staked), paidMicro: Number(tr.paid),
          houseMicro: Number(tr.staked) - Number(tr.paid) + Number(cgAll.s) - Number(cgAll.p),
          liquidations: Number(tr.liqd), liqAwarded: Number(tr.liq) + Number(cgN.liq),
          feesMicro: Number(fees.s) + Number(cgAll.f),
          lpMicro: Number(tr.staked) - Number(tr.paid) - Number(fees.s) + Number(cgAll.s) - Number(cgAll.p) - Number(cgAll.f),
        },
        candles: {
          games: Number(cgN.n), open: Number(cgN.open), last24h: Number(cgN.d1),
          liquidated: Number(cgN.lost), liq: Number(cgN.liq), stakedMicro: Number(cgN.staked),
          updown: { trades: Number(cgN.ud), open: Number(cgN.ud_open), stakedMicro: Number(cgN.ud_staked) },
        },
        last24h: {
          trades: Number(tr24.n), houseMicro: Number(tr24.staked) - Number(tr24.paid) + Number(cg24.s) - Number(cg24.p),
          stakedMicro: Number(tr24.staked) + Number(cg24.s),
          feesMicro: Number(tr24.fees) + Number(cg24.f),
          lpMicro: Number(tr24.staked) - Number(tr24.paid) - Number(tr24.fees) + Number(cg24.s) - Number(cg24.p) - Number(cg24.f),
        },
        perDay: perDay.map((r) => ({ d: Number(r.d), house: Math.round(Number(r.house)) / 1e6,
          lp: Math.round(Number(r.total) - Number(r.house)) / 1e6 })),
        liqSupply: LIQ_SUPPLY,
        lpCapMicro: LP_CAP_USDC * 1_000_000,
        heldMicro: Number(held.s), liqHeld: Number(held.liq), blockedPlayers: Number(held.blocked),
        reviewPlayers: Number(held.review),
        adjustmentsMicro: Number(adj.s),
      };
    },

    /**
     * Public trading figures for a window of closed trades — 16 Oct 2026, for
     * DefiLlama's volume and fees adapters and anybody else who asks.
     *
     * Volume is notional, stake x leverage, counted once per trade (at the
     * open; the close is not counted again). Fees are the house's two fees —
     * the same `HOUSE_SQL` the admin page sums — and the LP figure is the
     * pool's net on those trades, positive when players lost. Refunded rows
     * (a `note`) are not trades and are left out. Nothing here names a player.
     */
    publicStats(fromMs: number, toMs: number) {
      const w = db.prepare(`
        select count(*) n,
               coalesce(sum(stake_micro * leverage), 0) notional,
               coalesce(sum(stake_micro), 0) staked,
               coalesce(sum(${HOUSE_SQL}), 0) fees,
               coalesce(sum(stake_micro - payout_micro), 0) net,
               coalesce(sum(liquidated), 0) liqd,
               count(distinct player_id) traders
        from trades
        where closed_at >= ? and closed_at < ? and coalesce(note, '') = ''`)
        .get(fromMs, toMs) as Record<string, number>;
      const oi = db.prepare(`select count(*) n, coalesce(sum(stake_micro * leverage), 0) notional,
          coalesce(sum(case when dir > 0 then stake_micro * leverage else 0 end), 0) long
        from trades where closed_at is null`).get() as { n: number; notional: number; long: number };
      /*
       * What a winner paid, split the way the engine charges it (fees.ts): the
       * whole gain at the closing price was stake x leverage x move; the
       * player was paid the gain after the haircut, less the win fee. So the
       * haircut is the raw gain less the paid gain grossed up by the fee, and
       * the win fee is the rest. A loss pays no fee — the house's 2% of a
       * loss is its share of the LP's takings, not a charge on the player.
       */
      const wins = db.prepare(`select stake_micro s, payout_micro p, px_open o, px_close c, dir, leverage l
        from trades where closed_at >= ? and closed_at < ? and coalesce(note, '') = ''
          and payout_micro > stake_micro and px_open > 0 and px_close > 0`)
        .all(fromMs, toMs) as { s: number; p: number; o: number; c: number; dir: number; l: number }[];
      let haircut = 0;
      let winFee = 0;
      for (const r of wins) {
        const paid = r.p - r.s;
        const before = paid / (1 - WIN_FEE);
        const raw = r.s * r.l * r.dir * (r.c / r.o - 1);
        winFee += before - paid;
        haircut += Math.max(0, raw - before);
      }
      const usd = (micro: number) => Math.round(Number(micro)) / 1e6;
      // CANDLES (3 Nov 2026): a stake counts the moment the call is taken, whatever came
      // of the game — a void included, on the owner's call. The fee is earned only by a
      // game that played out (a void gives it back), counted when it settled.
      const cs = db.prepare(`select count(*) n, coalesce(sum(stake_micro), 0) s
        from candle_games where lock_at >= ? and lock_at < ?`).get(fromMs, toMs) as { n: number; s: number };
      const cf = db.prepare(`select coalesce(sum(stake_micro), 0) s, coalesce(sum(fee_micro), 0) f,
          coalesce(sum(payout_micro), 0) p
        from candle_games where status in ('won', 'lost') and finished_at >= ? and finished_at < ?`)
        .get(fromMs, toMs) as { s: number; f: number; p: number };
      const cg = { n: cs.n, s: cs.s, f: cf.f, p: cf.p };
      // UP/DOWN's own share of the above (its trades are rows of the same table), on the same two clocks.
      const us = db.prepare(`select count(*) n, coalesce(sum(stake_micro), 0) s
        from candle_games where game = 'updown' and lock_at >= ? and lock_at < ?`).get(fromMs, toMs) as { n: number; s: number };
      const uf = db.prepare(`select coalesce(sum(fee_micro), 0) f, coalesce(sum(payout_micro), 0) p
        from candle_games where game = 'updown' and status in ('won', 'lost') and finished_at >= ? and finished_at < ?`)
        .get(fromMs, toMs) as { f: number; p: number };
      return {
        from: Math.floor(fromMs / 1000), to: Math.floor(toMs / 1000),
        trades: Number(w.n), traders: Number(w.traders), liquidations: Number(w.liqd),
        volumeUsd: usd(w.notional), stakedUsd: usd(w.staked),
        // Real money staked, PERPS and PREDICTIONS (CANDLES, UP/DOWN) together — what the Stats page calls volume.
        stakesUsd: usd(Number(w.staked) + Number(cg.s)),
        // PREDICTIONS as a whole, CANDLES and UP/DOWN — the name is kept for the adapters and pages that read it.
        candles: { games: Number(cg.n), stakedUsd: usd(cg.s), feeUsd: usd(cg.f), payoutUsd: usd(cg.p) },
        updown: { games: Number(us.n), stakedUsd: usd(us.s), feeUsd: usd(uf.f), payoutUsd: usd(uf.p) },
        // Paid by traders on profitable closes, the two parts of it.
        userFeesUsd: usd(haircut + winFee), winHaircutUsd: usd(haircut), winFeeUsd: usd(winFee),
        // The house's two fees (win fee + its share of losses), as the admin page sums them.
        feesUsd: usd(w.fees),
        // The LP pool's net, PERPS and CANDLES together: CANDLES are against the same pool.
        lpNetUsd: usd(Number(w.net) - Number(w.fees) + Number(cf.s) - Number(cf.p) - Number(cf.f)),
        openInterestUsd: usd(oi.notional), longOpenInterestUsd: usd(oi.long),
        shortOpenInterestUsd: usd(Number(oi.notional) - Number(oi.long)), openPositions: Number(oi.n),
        // Whatever the window: the public Stats page (19 Oct 2026). Accounts
        // signed in at least once, and LIQ minted against the fixed supply.
        players: Number((db.prepare('select count(*) n from players').get() as { n: number }).n),
        liqMinted: Number((db.prepare(`select value from counters where name = 'liq_minted'`).get() as { value: number } | undefined)?.value ?? 0),
        liqSupply: LIQ_SUPPLY,
      };
    },

    /** The newest PREDICTIONS rows, of one game (`candles` or `updown`) or of both. */
    recentCandleGames(limit = 100, game: string | null = null) {
      return db.prepare(`select c.id, c.game, c.calls, c.stake_micro, c.fee_micro, c.lock_at, c.status, c.streak, c.payout_micro, c.liq,
          coalesce(p.wallet_sol, p.wallet_evm, p.id) wallet from candle_games c
        join players p on p.id = c.player_id where ? is null or c.game = ? order by c.lock_at desc limit ?`).all(game, game, limit) as Record<string, unknown>[];
    },
    recentTrades(limit = 100) {
      return db.prepare(`select t.*, coalesce(p.wallet_sol, p.wallet_evm, p.id) wallet from trades t
        join players p on p.id = t.player_id order by t.id desc limit ?`).all(limit) as Record<string, unknown>[];
    },
    /**
     * What players use, for the admin's Trades tab — 4 Nov 2026, asked for: each game's share of trades and of the
     * money staked, the stakes chosen, PERPS' sides and leverages, UP/DOWN's windows and directions, CANDLES' call
     * patterns and how far a streak gets. Since `since` (ms), all time by default. Refunded PERPS rows are left out.
     */
    usage(since = 0) {
      type R = Record<string, number>;
      const get = (sql: string, ...a: unknown[]) => db.prepare(sql).get(...(a as never[])) as R;
      const all = (sql: string, ...a: unknown[]) => db.prepare(sql).all(...(a as never[])) as R[];
      const N = (v: unknown) => Number(v ?? 0);
      const pf = get(`select count(*) n, coalesce(sum(stake_micro), 0) s, count(distinct player_id) p,
          coalesce(sum(case when dir = 1 then 1 else 0 end), 0) long,
          coalesce(sum(case when closed_at is null then 1 else 0 end), 0) open,
          coalesce(sum(case when liquidated = 1 then 1 else 0 end), 0) liqd,
          coalesce(sum(case when closed_at is not null and coalesce(liquidated, 0) = 0 and payout_micro > stake_micro then 1 else 0 end), 0) won
        from trades where opened_at >= ? and coalesce(note, '') = ''`, since);
      const game = (g: string) => get(`select count(*) n, coalesce(sum(stake_micro), 0) s, count(distinct player_id) p,
          coalesce(sum(case when status = 'open' then 1 else 0 end), 0) open,
          coalesce(sum(case when status = 'won' then 1 else 0 end), 0) won,
          coalesce(sum(case when status = 'lost' then 1 else 0 end), 0) lost,
          coalesce(sum(case when status = 'void' then 1 else 0 end), 0) void
        from candle_games where game = ? and lock_at >= ?`, g, since);
      const ud = game('updown'), cd = game('candles');
      const bucket = `case when stake_micro < 5000000 then '$1-4' when stake_micro < 10000000 then '$5-9'
          when stake_micro < 20000000 then '$10-19' when stake_micro = 20000000 then '$20'
          when stake_micro < 50000000 then '$21-49' when stake_micro < 100000000 then '$50-99' else '$100' end`;
      const stakes = all(`select b, count(*) n, coalesce(sum(s), 0) s from (
          select ${bucket} b, stake_micro s from trades where opened_at >= ? and coalesce(note, '') = ''
          union all select ${bucket} b, stake_micro s from candle_games where lock_at >= ?
        ) group by b`, since, since);
      const order = ['$1-4', '$5-9', '$10-19', '$20', '$21-49', '$50-99', '$100'];
      const lev = all(`select leverage l, count(*) n from trades where opened_at >= ? and coalesce(note, '') = '' group by leverage order by leverage`, since);
      const win = all(`select cast(substr(calls, 2) as integer) w, count(*) n, coalesce(sum(stake_micro), 0) s,
          coalesce(sum(case when substr(calls, 1, 1) = 'U' then 1 else 0 end), 0) up,
          coalesce(sum(case when status = 'won' then 1 else 0 end), 0) won,
          coalesce(sum(case when status in ('won', 'lost') then 1 else 0 end), 0) done
        from candle_games where game = 'updown' and lock_at >= ? group by w order by w`, since);
      const calls = all(`select calls c, count(*) n from candle_games where game = 'candles' and lock_at >= ? group by calls`, since);
      const pat = new Map<string, number>();
      let greens = 0, called = 0;
      for (const r of calls) {
        const c = String(r.c), n = N(r.n);
        const g = [...c].filter((x) => x === 'G').length;
        greens += g * n; called += c.length * n;
        const k = g === c.length ? 'all ▲' : g === 0 ? 'all ▼' : /^(GR)+G?$|^(RG)+R?$/.test(c) ? 'alternating' : g > c.length / 2 ? 'mostly ▲' : g < c.length / 2 ? 'mostly ▼' : 'half and half';
        pat.set(k, (pat.get(k) ?? 0) + n);
      }
      const reach = all(`select streak k, count(*) n from candle_games where game = 'candles' and status in ('won', 'lost') and lock_at >= ? group by streak order by streak`, since);
      const g3 = (r: R) => ({ trades: N(r.n), stakedMicro: N(r.s), players: N(r.p) });
      return {
        since,
        games: { perps: g3(pf), updown: g3(ud), candles: g3(cd) },
        stakes: order.map((b) => { const r = stakes.find((x) => x.b as unknown === b); return { label: b, trades: N(r?.n), stakedMicro: N(r?.s) }; }),
        perps: { long: N(pf.long), short: N(pf.n) - N(pf.long), open: N(pf.open), liquidated: N(pf.liqd), won: N(pf.won),
          leverage: lev.map((r) => ({ leverage: N(r.l), trades: N(r.n) })) },
        updown: { open: N(ud.open), won: N(ud.won), lost: N(ud.lost), void: N(ud.void),
          up: win.reduce((a, r) => a + N(r.up), 0),
          windows: win.map((r) => ({ seconds: N(r.w), trades: N(r.n), stakedMicro: N(r.s), up: N(r.up), won: N(r.won), settled: N(r.done) })) },
        candles: { open: N(cd.open), won: N(cd.won), lost: N(cd.lost), void: N(cd.void), greenShare: called ? greens / called : null,
          patterns: [...pat].map(([label, trades]) => ({ label, trades })).sort((a, b) => b.trades - a.trades),
          reach: reach.map((r) => ({ streak: N(r.k), games: N(r.n) })) },
      };
    },
    recentPayments(limit = 100) {
      return db.prepare(`select y.*, coalesce(p.wallet_sol, p.wallet_evm) wallet from payments y
        left join players p on p.id = y.player_id order by y.seen_at desc limit ?`).all(limit) as Record<string, unknown>[];
    },
    recentWithdrawals(limit = 100) {
      return db.prepare(`select w.*, coalesce(p.wallet_sol, p.wallet_evm, p.id) wallet from withdrawals w
        join players p on p.id = w.player_id order by w.id desc limit ?`).all(limit) as Record<string, unknown>[];
    },
    recentAdjustments(limit = 50) {
      return db.prepare(`select a.*, coalesce(p.wallet_sol, p.wallet_evm, p.id) wallet from adjustments a
        join players p on p.id = a.player_id order by a.id desc limit ?`).all(limit) as Record<string, unknown>[];
    },

    liqOf(playerId: string): number {
      const r = db.prepare('select liq from players where id = ?').get(playerId) as { liq: number } | undefined;
      return r ? Number(r.liq) : 0;
    },

    /** Credit in micro-USDC. Runs are a view of it — see `runsFor`. */
    creditOf(playerId: string): number {
      const r = db.prepare('select credit_micro from players where id = ?')
        .get(playerId) as { credit_micro: number } | undefined;
      return r ? Number(r.credit_micro) : 0;
    },

    /**
     * Take one run's worth of credit, atomically. False means they cannot
     * afford it.
     *
     * The balance check is inside the update rather than before it, for the
     * reason `creditPayment` puts its guard there: two sockets opening a
     * tournament at the same instant must not both be let through on one
     * payment.
     */
    spendEntry(playerId: string, priceMicro: number): boolean {
      const r = db.prepare(`
        update players set credit_micro = credit_micro - ?
        where id = ? and credit_micro >= ?
      `).run(Math.trunc(priceMicro), playerId, Math.trunc(priceMicro));
      return Number(r.changes) > 0;
    },

    /**
     * Give it back.
     *
     * Only ever as credit. Nothing in this project sends USDC anywhere, and
     * nothing can — the server has no key. A run lost to a dropped socket or
     * to a bug of ours costs the player nothing and costs us no refund flow.
     */
    refundEntry(playerId: string, priceMicro: number): void {
      db.prepare('update players set credit_micro = credit_micro + ? where id = ?')
        .run(Math.trunc(priceMicro), playerId);
    },

    /**
     * Attach to the run this player has already paid for, if there is one.
     *
     * Returns false when there is nothing open, when it has gone stale, or
     * when it has been attached to too many times — and the caller then
     * charges. The count is what stops an open run from being an endless
     * supply of fresh tournaments: a flaky connection reconnects two or three
     * times, and somebody re-rolling a bad run runs out.
     */
    attachRun(playerId: string, windowMs: number, maxSessions: number): boolean {
      const r = db.prepare(`
        update players set run_sessions = run_sessions + 1
        where id = ? and run_open > 0 and run_open > ? and run_sessions < ?
      `).run(playerId, Date.now() - windowMs, maxSessions);
      return Number(r.changes) > 0;
    },

    /** Record that a fresh run has been paid for. */
    openRun(playerId: string): void {
      db.prepare('update players set run_open = ?, run_sessions = 1 where id = ?')
        .run(Date.now(), playerId);
    },

    /**
     * The run is over and will not be resumed.
     *
     * Called when a session finishes properly, and when we refund one we
     * broke. Not called when a player simply leaves: their run stays open for
     * the window, which is what lets a reconnect back in, and then expires.
     */
    closeRun(playerId: string): void {
      db.prepare('update players set run_open = 0, run_sessions = 0 where id = ?')
        .run(playerId);
    },

    hasOpenRun(playerId: string): boolean {
      const r = db.prepare('select run_open from players where id = ?')
        .get(playerId) as { run_open: number } | undefined;
      return !!r && Number(r.run_open) > 0;
    },

    watermark(chain: string): string | null {
      const r = db.prepare('select value from watermarks where chain = ?')
        .get(chain) as { value: string } | undefined;
      return r ? String(r.value) : null;
    },

    setWatermark(chain: string, value: string): void {
      db.prepare(`
        insert into watermarks (chain, value) values (?, ?)
        on conflict (chain) do update set value = excluded.value
      `).run(chain, value);
    },

    /**
     * How many players came in by each door.
     *
     * A documented query rather than ad-hoc SQL over SSH, because this is the
     * number the choice of sign-in methods should be argued from — ours, about
     * our players, instead of a vendor's about someone else's.
     */
    providerCounts(): { provider: string; players: number }[] {
      return (db.prepare(`
        select provider, count(*) as players
        from players group by provider order by players desc
      `).all() as Record<string, unknown>[])
        .map((r) => ({ provider: String(r.provider), players: Number(r.players) }));
    },

    /**
     * One session, its result and every decision behind it, in one transaction.
     *
     * All or nothing on purpose: a result without its decisions cannot be
     * audited, and decisions without a result are orphans.
     */
    saveSession(
      session: Session,
      result: SessionResult,
      opts: { coin: string; complete: boolean; playerId: string | null },
    ): void {
      db.exec('begin');
      try {
        insertSession.run(
          session.id,
          opts.playerId,
          opts.coin,
          session.from,
          session.openedAt,
          session.closedAt ?? Date.now(),
          opts.complete ? 1 : 0,
          result.balance,
          result.balance - CONFIG.BANK_START,
          result.eliminated ? 1 : 0,
          result.rounds.length,
          result.entries.length,
          result.rejected,
          session.startAt ?? null,
        );
        for (const d of session.decisions) {
          insertDecision.run(
            session.id,
            d.seq,
            d.kind,
            d.kind === 'open' ? d.dir : null,
            d.t,
            d.arrivedAt,
          );
        }
        db.exec('commit');
      } catch (e) {
        db.exec('rollback');
        throw e;
      }
    },

    /**
     * The leaderboard: each player's best complete session.
     *
     * **Keyed on P&L, not on the balance.** They give the same order today,
     * since everyone starts on exactly `BANK_START` — and they stop agreeing
     * the moment that is no longer true, which a difficulty tier or a carried
     * balance would do.
     *
     * **Every eliminated session ranks below every surviving one**, stated
     * rather than left to fall out of the numbers. It does fall out today —
     * elimination means "cannot cover another stake", so a survivor holds more
     * than an eliminated player — but the invariant is the rule and the
     * arithmetic is the coincidence.
     *
     * Interrupted sessions are stored and never ranked.
     */
    /**
     * The board: every player by total coins.
     *
     * One row per player, summed over their complete sessions.
     *
     * **A session with no player is not on it.** Anonymous runs used to each
     * stand alone as their own row, on the reasoning that there was nobody to
     * add them up for — which is true and is an argument for not *summing*
     * them, not for publishing them. A board is a ranking of players, and a
     * row labelled `anonymous` names nobody: it cannot be recognised, cannot
     * be disputed, and cannot be added to. Six of them had accumulated by
     * 2 Sep 2026.
     *
     * They arise wherever a tournament closes without a verified identity —
     * `/coin-run` opened directly without signing in, a token that failed to
     * verify, or a relay running with auth unconfigured. The sessions are kept
     * and never ranked, which is the rule interrupted runs already follow: not
     * a score, still evidence.
     *
     * Interrupted sessions are stored and never counted: the balance carries
     * across all ten rounds, so half of one is not a score and cannot be part
     * of a total either.
     *
     * **A losing run adds nothing rather than subtracting** — `max(pnl, 0)`
     * per session, not on the total, so one bad tournament cannot eat the
     * coins an earlier good one earned. See `coinsFor` for what that is worth
     * and what it costs.
     */
    /**
     * `coin` is required rather than optional, so a caller cannot forget it.
     *
     * Coins earned on another asset are not comparable: a different barrier,
     * a different market, a different game. Summing them into one ranking was
     * what the board did until 3 Sep 2026, when the main room moved to LIT and
     * three players' HYPE totals were suddenly a head start nobody could
     * repeat.
     *
     * **Filtered, not deleted.** The sessions are still there, still complete,
     * still auditable — this file's rule for a run that is not a score but is
     * evidence, which interrupted and anonymous runs already follow. And it
     * maintains itself: the board follows the room without anybody
     * remembering to clear anything the next time the asset moves.
     */
    leaderboard(coin: Coin, limit = 50): LeaderboardRow[] {
      const rows = db.prepare(`
        select s.player_id           as player_id,
               max(p.display)        as display,
               sum(max(s.pnl, 0))    as coins,
               count(*)              as sessions,
               max(s.pnl)            as best,
               max(s.closed_at)      as closed_at
        from sessions s
        join players p on p.id = s.player_id
        where s.complete = 1 and s.coin = ?
        group by s.player_id
        order by coins desc, closed_at asc
        limit ?
      `).all(coin, limit) as Record<string, unknown>[];
      return rows.map((r) => ({
        playerId: r.player_id === null ? null : String(r.player_id),
        handle: publicHandle(
          r.display === null ? null : String(r.display),
          r.player_id === null ? null : String(r.player_id),
        ),
        coins: Number(r.coins),
        sessions: Number(r.sessions),
        best: Number(r.best),
        closedAt: Number(r.closed_at),
      }));
    },

    /**
     * One player's place on the board, with their row, or `null` when they
     * have no finished run in this room.
     *
     * The same grouping and the same order as `leaderboard`, ranked with a
     * window function rather than by fetching the whole board and counting —
     * the screen shows ten rows and one more, and a player in 400th place
     * should not cost 400 rows on the wire to be told so. `rank()` rather than
     * `row_number()`: two equal totals closed at the same millisecond share a
     * place instead of one of them being arbitrarily second.
     */
    /**
     * The board as it is ranked since 14 Oct 2026, on the owner's call: LIQ
     * held, highest first — the one thing COIN RUN mints. `coins` in the row
     * carries the LIQ (the wire shape the browser already reads). Ties go to
     * whoever last traded earlier, the nearest the table has to "got there
     * first". The coin-run board above is kept for the ladder's return.
     */
    liqBoard(limit = 10): LeaderboardRow[] {
      const rows = db.prepare(`
        select p.id as player_id, p.display as display, p.liq as liq,
               (select count(*) from trades t where t.player_id = p.id)
                 + (select count(*) from candle_games c where c.player_id = p.id and c.status != 'void') as trades,
               coalesce(max((select max(closed_at) from trades t where t.player_id = p.id),
                            (select max(finished_at) from candle_games c where c.player_id = p.id and c.status != 'void')),
                        (select max(closed_at) from trades t where t.player_id = p.id),
                        (select max(finished_at) from candle_games c where c.player_id = p.id and c.status != 'void'),
                        p.created_at) as last_at
        from players p
        where p.liq > 0
        order by p.liq desc, last_at asc
        limit ?
      `).all(limit) as Record<string, unknown>[];
      return rows.map((r) => ({
        playerId: String(r.player_id),
        handle: publicHandle(r.display === null ? null : String(r.display), String(r.player_id)),
        coins: Number(r.liq), sessions: Number(r.trades), best: 0, closedAt: Number(r.last_at),
      }));
    },

    /** One player's place on the LIQ board, or null with none. */
    liqRankOf(playerId: string): { rank: number; row: LeaderboardRow } | null {
      const r = db.prepare(`
        with board as (
          select p.id as player_id, p.display as display, p.liq as liq,
                 (select count(*) from trades t where t.player_id = p.id)
                   + (select count(*) from candle_games c where c.player_id = p.id and c.status != 'void') as trades,
                 coalesce(max((select max(closed_at) from trades t where t.player_id = p.id),
                              (select max(finished_at) from candle_games c where c.player_id = p.id and c.status != 'void')),
                          (select max(closed_at) from trades t where t.player_id = p.id),
                          (select max(finished_at) from candle_games c where c.player_id = p.id and c.status != 'void'),
                          p.created_at) as last_at
          from players p where p.liq > 0
        ),
        ranked as (select *, rank() over (order by liq desc, last_at asc) as place from board)
        select * from ranked where player_id = ?
      `).get(playerId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        rank: Number(r.place),
        row: {
          playerId: String(r.player_id),
          handle: publicHandle(r.display === null ? null : String(r.display), String(r.player_id)),
          coins: Number(r.liq), sessions: Number(r.trades), best: 0, closedAt: Number(r.last_at),
        },
      };
    },

    rankOf(coin: Coin, playerId: string): { rank: number; row: LeaderboardRow } | null {
      const r = db.prepare(`
        with board as (
          select s.player_id           as player_id,
                 max(p.display)        as display,
                 sum(max(s.pnl, 0))    as coins,
                 count(*)              as sessions,
                 max(s.pnl)            as best,
                 max(s.closed_at)      as closed_at
          from sessions s
          join players p on p.id = s.player_id
          where s.complete = 1 and s.coin = ?
          group by s.player_id
        ),
        ranked as (
          select *, rank() over (order by coins desc, closed_at asc) as place from board
        )
        select * from ranked where player_id = ?
      `).get(coin, playerId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        rank: Number(r.place),
        row: {
          playerId: String(r.player_id),
          handle: publicHandle(r.display === null ? null : String(r.display), String(r.player_id)),
          coins: Number(r.coins),
          sessions: Number(r.sessions),
          best: Number(r.best),
          closedAt: Number(r.closed_at),
        },
      };
    },

    /**
     * One player's total, for the corner of their own screen.
     *
     * Public in the same way the board is — it is the same number, and asking
     * for it by id tells nobody anything the board would not.
     *
     * **A losing run adds nothing; it does not subtract.** `max(pnl, 0)` is
     * applied per session rather than to the total, so a bad tournament cannot
     * eat what an earlier good one earned, and the figure only ever goes up.
     *
     * This reverses the original rule, which subtracted, and the argument
     * against it is kept because it did not stop being true. Counting only the
     * runs that went well makes coins measure how often somebody pressed
     * start: `E[M]` is 1.251 on the shipped tapes and there is no entry cap, so
     * a run bought is very likely a run that adds. Coins therefore track runs
     * bought, and runs are bought with money.
     *
     * That matters beyond balance. This project's one rule about the code
     * rather than the copy is that the planned allocation must not be funded
     * from entry fees or computed from receipts — and a share proportional to
     * runs bought is proportional to money paid by another route. Adopted
     * deliberately on the owner's decision; it is the thing to put in front of
     * a lawyer first.
     */
    /*
     * The same filter as the board, and for a harder reason than tidiness:
     * this is the figure in the corner of the player's own screen and that is
     * the figure the board ranks. Two copies of one number with two different
     * rules is a number that disagrees with itself.
     */
    coinsFor(playerId: string, coin: Coin): { coins: number; sessions: number } {
      const r = db.prepare(`
        select coalesce(sum(max(pnl, 0)), 0) as coins, count(*) as sessions
        from sessions where complete = 1 and player_id = ? and coin = ?
      `).get(playerId, coin) as Record<string, unknown>;
      return { coins: Number(r.coins), sessions: Number(r.sessions) };
    },

    /**
     * Everything the admin page reports, in one round trip.
     *
     * Kept here rather than exposing the database handle: the store is the
     * only thing that speaks SQL in this project, and a second caller writing
     * its own queries is how a schema change starts breaking things at a
     * distance.
     *
     * **This is the one query that returns wallets in full.** Everywhere else
     * an address is shortened or hashed on the way out — `publicHandle` exists
     * precisely so a public board cannot leak a list of working addresses.
     * The caller is responsible for the authorisation that makes this
     * different, and there is exactly one caller.
     */
    /**
     * `mainCoin` is the room the tournament counts against: the affiliate
     * columns use the ticket's own rule — a friend counts once their coins
     * in that room meet the bar — where the `coins` column deliberately sums
     * every room, as the note by `coinsOutstanding` explains.
     */
    analytics(days = 14, top = 200, mainCoin: Coin | null = null) {
      void mainCoin; // the bar counts LIQ, which is not per room
      const day = 86_400_000;
      const now = Date.now();
      const one = <T>(sql: string, ...args: number[]): T =>
        db.prepare(sql).get(...args) as T;

      const players = one<{ n: number }>('select count(*) n from players').n;
      const paying = one<{ n: number }>(
        'select count(distinct player_id) n from payments where player_id is not null').n;
      const withSession = one<{ n: number }>(
        'select count(distinct player_id) n from sessions where player_id is not null').n;
      const active = (ms: number) => one<{ n: number }>(
        'select count(distinct player_id) n from sessions where closed_at > ?', now - ms).n;
      /*
       * "Came back" rather than a cohort retention curve: sessions on at least
       * two different days. A D1/D7 curve needs cohorts by signup date and a
       * population large enough for the buckets to mean anything, and with the
       * numbers this game has it would be noise wearing a percentage sign.
       */
      const returning = one<{ n: number }>(`
        select count(*) n from (
          select player_id from sessions where player_id is not null
          group by player_id having count(distinct closed_at / 86400000) > 1)`).n;

      const sessions = one<{ n: number; complete: number }>(
        'select count(*) n, sum(complete) complete from sessions');
      const pay = one<{ n: number; micro: number; credited: number; unclaimed: number }>(`
        select count(*) n, coalesce(sum(amount), 0) micro,
               coalesce(sum(credited), 0) credited,
               coalesce(sum(case when player_id is null then 1 else 0 end), 0) unclaimed
        from payments`);

      const perDay = db.prepare(`
        select closed_at / 86400000 d, count(*) sessions,
               count(distinct player_id) players,
               coalesce(sum(max(pnl, 0)), 0) coins
        from sessions where complete = 1 and closed_at > ?
        group by d order by d
      `).all(now - days * day) as { d: number; sessions: number; players: number; coins: number }[];

      /*
       * Affiliates, 9 Sep 2026: how many players came in by an invite, how
       * many of those have reached the bar, and how many tickets are out.
       */
      // LIQ since 12 Oct 2026 — see `tourneyStatus`.
      const qualifiedSql = `q.liq >= ?`;
      const tourney = {
        invited: one<{ n: number }>('select count(*) n from players where invited_by is not null').n,
        qualified: one<{ n: number }>(
          `select count(*) n from players q where q.invited_by is not null and ${qualifiedSql}`,
          TOURNEY.coins).n,
        tickets: one<{ n: number }>('select count(*) n from players where ticket_no is not null').n,
        bar: TOURNEY.coins,
        friends: TOURNEY.friends,
        cap: TOURNEY.tickets,
      };

      const joinedPerDay = db.prepare(`
        select created_at / 86400000 d, count(*) players from players
        where created_at > ? group by d order by d
      `).all(now - days * day) as { d: number; players: number }[];

      /*
       * One row per player, and the money columns come from three different
       * places on purpose: `credit_micro` is what they hold, the payments sum
       * is what they have ever sent, and the coins sum is what they have won.
       * A mismatch between them is the first thing worth looking at.
       */
      const rows = db.prepare(`
        select p.id, p.display, p.provider, p.created_at,
               p.wallet_evm, p.wallet_sol, p.credit_micro,
               (select count(*) from sessions s where s.player_id = p.id) sessions,
               (select count(*) from sessions s where s.player_id = p.id and s.complete = 1) complete,
               (select coalesce(max(closed_at), 0) from sessions s where s.player_id = p.id) last_seen,
               (select coalesce(sum(max(s.pnl, 0)), 0) from sessions s
                 where s.player_id = p.id and s.complete = 1) coins,
               (select count(*) from payments y where y.player_id = p.id) payments,
               (select coalesce(sum(y.amount), 0) from payments y where y.player_id = p.id) paid_micro,
               (select count(*) from players q where q.invited_by = p.id) invited,
               (select count(*) from players q where q.invited_by = p.id and ${qualifiedSql}) qualified,
               p.ticket_no,
               (select coalesce(i.wallet_evm, i.wallet_sol, i.display, i.id) from players i
                 where i.id = p.invited_by) inviter,
               p.liq, p.blocked, p.review_at, p.review_reason,
               (select count(*) from trades t where t.player_id = p.id)
                 + (select count(*) from candle_games c where c.player_id = p.id and c.status != 'void') trades,
               (select coalesce(sum(t.payout_micro - t.stake_micro), 0) from trades t
                 where t.player_id = p.id and t.closed_at is not null and coalesce(t.note, '') = '')
                 + (select coalesce(sum(c.payout_micro - c.stake_micro), 0) from candle_games c
                 where c.player_id = p.id and c.status in ('won', 'lost')) trade_pnl,
               (select coalesce(sum(w.amount_micro), 0) from withdrawals w
                 where w.player_id = p.id and w.status != 'failed') withdrawn_micro,
               max((select coalesce(max(t.opened_at), 0) from trades t where t.player_id = p.id),
                   (select coalesce(max(c.lock_at), 0) from candle_games c where c.player_id = p.id)) last_trade
        from players p
        order by max(last_seen, last_trade) desc, p.created_at desc
        limit ?
      `).all(TOURNEY.coins, top) as Record<string, unknown>[];

      return {
        players: {
          total: players, paying, withSession, returning,
          active1d: active(day), active7d: active(7 * day), active30d: active(30 * day),
        },
        sessions: {
          total: Number(sessions.n), complete: Number(sessions.complete ?? 0),
          interrupted: Number(sessions.n) - Number(sessions.complete ?? 0),
        },
        payments: {
          count: Number(pay.n), micro: Number(pay.micro),
          credited: Number(pay.credited), unclaimed: Number(pay.unclaimed),
        },
        coinsOutstanding: rows.reduce((a, r) => a + Number(r.coins ?? 0), 0),
        tourney,
        perDay, joinedPerDay, rows,
      };
    },

    close(): void {
      db.close();
    },
  };
}
