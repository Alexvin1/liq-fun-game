import { ARENA_COIN, CANDLES, LIQ_PER_USDC, LIQ_SUPPLY, LP_CAP_USDC, LP_LOSS_FEE, MATCH, MONEY, UPDOWN } from './engine/config.ts';
import { ARENA_LIVE } from './arenaLive.ts';
import { leverageText, shownLeverage } from './engine/fees.ts';
import { TOURNEY, coinsLabel } from './tourney.ts';
import { EARN } from './earn.ts';
import { DEFAULT_COIN } from './feed/hyperliquid.ts';


/**
 * About, Terms and Privacy — the words, apart from the page that draws them.
 *
 * Plain TypeScript with no React and no `import.meta.env`, moved out of
 * `ui/pages.tsx` on 19 Oct 2026 so the build can write the same text into each
 * page's HTML for crawlers that do not run scripts (see `seo.ts`). One copy:
 * the panel a player reads and the HTML a crawler reads cannot disagree.
 *
 * Written from what the game actually does and what the database actually
 * holds, rather than from a template — every claim here can be checked against
 * `server/store.ts` and `src/auth/supabase.ts`, and if one of those changes
 * this file is wrong until it is edited with them.
 *
 * They are plain language, not a lawyer's draft. Before there is money or a
 * token anywhere near this, they need a lawyer's eyes.
 */

/**
 * Where a player asks for their data to be deleted.
 *
 * **This has to be a mailbox someone reads.** A privacy page that offers a
 * route and then bounces is worse than one that offers none.
 */
export const CONTACT = 'hello@liq.fun';

export type PageId = 'about' | 'terms' | 'privacy';
/**
 * What the account menu's rows lead to: the three pages, the public Stats and
 * the Blog. The Blog is not drawn by the app — `/blog` is server-rendered HTML
 * (see `server/blog.ts`), so choosing it is a navigation, not a panel.
 */
export type MenuPage = PageId | 'stats' | 'blog' | 'team' | 'leaderboard';

export type Block = { h?: string; p: string };

/** How CANDLES mints LIQ — 3 Nov 2026: a staked game liquidated, by the candle that ended it. */
export const CANDLES_MINT = `in CANDLES a staked game that ends with nothing paid mints ${CANDLES.LIQ_BY_MISS.join(', ').replace(/, (\d+)$/, ' or $1')} LIQ for every dollar of its stake, as it ended on candle 1, 2 or 3`;
/** How UP/DOWN mints LIQ — 4 Nov 2026: a staked trade lost, per dollar of its stake. */
export const UPDOWN_MINT = `in UP/DOWN a staked trade that loses mints ${UPDOWN.LIQ_PER_LOST_USDC} LIQ for every dollar of its stake`;
const UD_WINDOWS = `${UPDOWN.WINDOWS_S[0]} to ${UPDOWN.WINDOWS_S[UPDOWN.WINDOWS_S.length - 1]} seconds`;
const UD_PAY = `${UPDOWN.PAYOUT.toFixed(2)}x`;

/*
 * Rewritten 13 Oct 2026, on the owner's brief: liq.fun is a flash perps
 * platform now, not an arena — COIN RUN is real USDC, settled live, with
 * withdrawals — and LIQ is a fair-launch token with a fixed supply and a
 * buyback. The paragraphs about entry fees, paper positions in COIN RUN, coins
 * as points and an airdrop are gone because none of them is true any more.
 * Every number below is read from the config, so the page cannot describe a
 * game the engine no longer plays.
 */
const pct = (x: number) => `${+(x * 100).toFixed(1)}%`;
const FEES = MONEY.FEES!;
// The leverage as shown: one over the liquidation distance (`shownLeverage`).
const LEVS = (MONEY.LEVERAGE_CHOICES ?? []).map((l) => shownLeverage(l, FEES));
const LEV_LO = LEVS.length ? Math.min(...LEVS) : 10000;
const LEV_HI = LEVS.length ? Math.max(...LEVS) : 10000;
// The leverage the liquidation sentence is worked at: the middle of the offer.
const LEV_MID = Math.round((LEV_LO + LEV_HI) / 2 / 500) * 500;
/** How far the price can move against a position at LEV_MID before it is liquidated, in basis points. */
const LIQ_BP = +(1 / LEV_MID * 1e4).toFixed(1);
const DEADBAND_BP = +(FEES.deadband * 1e4).toFixed(1);
const supply = LIQ_SUPPLY.toLocaleString('en-US');
const lpCap = `$${LP_CAP_USDC.toLocaleString('en-US')}`;
const TOKEN = `$${DEFAULT_COIN}`;

/*
 * The tournaments — 14 Nov 2026, paid: TOURNEY every hour and FILL & GO's rooms of ten. Every figure from `MATCH`.
 */
const T_ENTRY = `$${MATCH.ENTRY_USD}`;
const T_GUARANTEE = `$${MATCH.PRIZE_USD.toLocaleString('en-US')}`;
const T_SPLIT = MATCH.PRIZE_SPLIT.map((x) => `${Math.round(x * 100)}%`).join(' / ');
const T_FEE = `${Math.round(MATCH.FILL_FEE * 100)}%`;
const FG_ROOMS = MATCH.FILL_ENTRIES.filter((e) => e > 0).map((e) => `$${e}`).join(', ');
const T_LIQ = MATCH.LIQ_PER_ENTRY_USD;

/*
 * About — 15 Nov 2026, on the owner's call: liq.fun is a PvP platform now, TOURNEY and FILL & GO and nothing else
 * on the title. What it said about PERPS, PREDICTIONS and the liquidity pool went; Terms still covers them.
 */
const LADDER_LO = leverageText(MATCH.LADDER[0]!);
const LADDER_HI = leverageText(MATCH.LADDER[MATCH.LADDER.length - 1]!);
const SHARES = MATCH.FRACTIONS.map((f) => (f === 1 ? 'all' : `${Math.round(f * 100)}%`)).join(', ').replace(/, (all)$/, ' or $1');
export const ABOUT: Block[] = [
  {
    p: `liq.fun is the liquidation arena: PvP trading at ${LADDER_LO} to ${LADDER_HI}. You do not trade against a house or
      a pool: you trade against a room of other traders, on the live price of
      ${TOKEN}, and the best balance at the bell wins. Two ways in — TOURNEY, a
      tournament every hour, and FILL & GO, a room of ${MATCH.FILL_SIZE} that starts the moment it
      is full.`,
  },
  {
    h: 'How a match works',
    p: `Everyone starts on $${MATCH.BANK.toLocaleString('en-US')} of match money and trades the same
      price on the same clock. You hold one position at a time, long or short,
      with ${SHARES} of your balance. Rounds last a minute, and the leverage
      climbs every round, from ${LADDER_LO} in the first to ${LADDER_HI} by the
      ${MATCH.GROUP_ROUNDS}th — at ${LADDER_HI} a 1 basis point move against you liquidates the
      position. An order fills a second after you press, and the bell closes
      whatever is still open. Go broke and your match is over.`,
  },
  {
    h: 'TOURNEY',
    p: `A tournament starts every hour, for a ${T_ENTRY} entry. ${MATCH.GROUP_ROUNDS} rounds in rooms of
      ${MATCH.ROOM}, where only the broke go out; then a playoff of ${MATCH.PLAYOFF_MS / 60_000}-minute rounds at
      ${LADDER_HI}, where the top half of every room goes through; then a final of
      ${MATCH.FINAL_SIZE}. The first ${MATCH.PRIZE_SPLIT.length} of the final share the prize ${T_SPLIT}. The prize
      is the entries less our ${T_FEE}, and never less than ${T_GUARANTEE}.`,
  },
  {
    h: 'FILL & GO',
    p: `Pick a room — FREE, or ${FG_ROOMS} to enter — and take a seat. The match
      starts the moment the ${MATCH.FILL_SIZE}th seat is taken: ${MATCH.GROUP_ROUNDS} rounds, and the best balance
      after the last bell takes the entries less our ${T_FEE}. The FREE room needs
      no wallet and pays nothing.`,
  },
  {
    h: 'Who you play against',
    p: `Other players — and, when there are not enough of them to fill a room
      or a tournament, liq.fun's bots. They take the empty seats, trade the
      same price under the same rules, and can finish in a paid place; a prize
      a bot takes stays with liq.fun and is not passed to anyone else.`,
  },
  {
    h: 'Match money is not money',
    p: `The balance in a match is a score: it starts at $${MATCH.BANK.toLocaleString('en-US')} for everyone,
      decides the places and is never paid out. What is real is the entry you
      pay and the prize you win, both on your USDC balance.`,
  },
  {
    h: 'What it costs',
    p: `The entry, and nothing else. ${T_FEE} of the entries is our fee; the rest
      is the prize. An entry is taken when you take a seat and given back if you
      leave before the match starts. Once it starts it is not given back,
      whether you trade, stop trading or go broke.`,
  },
  {
    h: 'Your wallet is your account',
    p: `You sign in by signing a short message with a Solana wallet. It costs
      nothing, moves nothing and approves nothing. Deposits come from that
      wallet, and withdrawals can only go back to it — never to an address
      typed into a form. Lose the wallet and you lose the account, and we have
      no way to give it back.`,
  },
  {
    h: 'LIQ, the liquidation coin',
    p: `LIQ is earned one way only: by being liquidated. Go broke in a paid
      match and you get ${T_LIQ} LIQ for every dollar of your entry. No utility is
      promised: it is the receipt for every match the market took from you.`,
  },
  {
    h: 'A fair launch, in the strictest sense',
    p: `Supply starts at zero. There is no pre-mint, no team allocation, no
      investor allocation, no airdrop and no vesting schedule. Every LIQ that
      will ever exist is minted by a liquidation, so the whole supply belongs
      to the people who played, by definition. There will only ever be
      ${supply} LIQ; once that many have been minted, minting stops.`,
  },
  {
    h: 'Burned for as long as the game runs',
    p: `Minting has a cap; burning does not. Once LIQ trades as a token,
      ${pct(EARN.burnShare)} of every house fee goes to buying LIQ back on the
      open market and burning it, for as long as the game runs. The token has
      not launched yet and there is no date; until it does, LIQ is counted
      here, on your account. None of this is a promise about its price.`,
  },
  {
    h: 'Where every fee goes',
    p: `Every fee the house earns is split three ways: ${pct(EARN.burnShare)}
      buys LIQ back and burns it, ${pct(EARN.houseShare)} is liq.fun's, and
      ${pct(EARN.teamShare)} is the team's — the ${EARN.top} partners who bring
      the most players holding ${coinsLabel(EARN.liqToJoin)} LIQ,
      ${pct(EARN.memberShare)} of all house fees each, for life. Payouts are not
      live yet; their terms will be published before the first one.`,
  },
  {
    h: 'The same rules for everyone',
    p: `Everyone in a match trades the same price, on the same clock, from the
      same balance. There is no upgrade to buy and no better fill to pay for:
      what separates two players is when they enter, which way, and when they
      close.`,
  },
];

export const TERMS: Block[] = [
  {
    p: `liq.fun is offered as it is. It may be unavailable, it may be wrong,
      and it may change or stop without notice.`,
  },
  {
    h: 'You can lose what you put in',
    p: `A stake is real money. In PERPS it trades at ${LEV_LO === LEV_HI ? leverageText(LEV_HI) : `${leverageText(LEV_LO)} to ${leverageText(LEV_HI)}`} leverage, where a
      position lives for seconds and a ${LIQ_BP} basis point move ends it; in
      UP/DOWN a trade on the wrong side at the bell pays nothing, and in
      CANDLES a game that does not reach three in a row pays nothing. Any
      stake can be lost in full, and every stake can be. Only deposit what you
      can afford to lose. FREE moves no money at all.`,
  },
  {
    h: 'Deposits',
    p: `Deposits are USDC on Solana, sent from the wallet you signed in with,
      to the address the deposit window shows. A transfer from any other
      wallet cannot be matched to you and waits uncredited. Anything sent on
      another network, or any other token, will not be credited and we may not
      be able to recover it.`,
  },
  {
    h: 'Your balance and withdrawals',
    p: `Your balance is USDC we hold for you, and it is what you can
      withdraw. A withdrawal goes only to the wallet you signed in with. It has
      a minimum and daily limits, shown in the withdrawal window. Withdrawals are
      paid from a payout wallet we top up; when it cannot cover one at that
      moment, withdrawals pause for a short while until it is topped up, and
      your balance is not touched; a withdrawal that fails before it leaves comes back to your
      balance. One whose outcome on the chain is unclear is checked by a
      person before anything else happens to it.`,
  },
  {
    h: 'How a trade is settled',
    p: `A PERPS trade is with our liquidity pool, not with an exchange and not
      with another player. We take your stake when the position opens and
      credit what it pays when it closes, at the live price.
      A PREDICTIONS game — UP/DOWN or CANDLES — is with the same pool, settled as described below. The only market
      is ${TOKEN}, at its real price, and a FREE trade is played in your
      browser only.`,
  },
  {
    h: 'A position lives only while you are connected',
    p: `Flash perps are traded in real time, so a PERPS position is held only while you are here; an UP/DOWN trade or a CANDLES game plays to its end without you. Closing the tab or reloading the
      page closes your open position at once, at the market price. If your
      connection dies without closing — a phone going to sleep, a network
      dropping, switching away to another app on a phone — the position is
      closed at the market price within about six seconds of the connection
      going quiet. If the platform goes down with your position open, the
      stake is returned.`,
  },
  {
    h: 'Fees',
    p: `In PERPS there is no fee to open. On a winning close the gain is measured
      ${DEADBAND_BP} basis points less favourably, trimmed by a haircut that
      shrinks as the price move grows, and ${pct(FEES.winFee)} of what remains
      is our fee; the haircut stays with the pool. On a losing close or a
      liquidation you lose your loss and nothing more, and ${pct(LP_LOSS_FEE)}
      of it goes to us out of the pool's share. At ${leverageText(LEV_MID)} a position is
      liquidated after a ${LIQ_BP} basis point move against it, and a win is
      paid after these fees, so it grows more slowly than the leverage alone
      would make it. The multiplier shown is always what a close pays.`,
  },
  ...(ARENA_LIVE ? [{
    h: 'LIQ ARENA Coin run',
    p: `A Coin run match in LIQ ARENA costs $${ARENA_COIN.ENTRY_USDC} from your balance,
      taken when the match starts and not given back — unless our server stops
      during the match, in which case it is returned. The match mints
      ${ARENA_COIN.LIQ_KILL} LIQ for every kill you make and ${ARENA_COIN.LIQ_ASSIST} for every assist, with no
      cap per match. Your browser sends what you did as you play, and LIQ is
      minted from our server's replay of the match, not from what the screen
      showed; a match left early is paid for what was played. Matches are
      currently played against bots. Automated play, aim assistance or any
      other way of playing that is not you forfeits the LIQ and the account.
      LIQ is not money and an entry buys nothing but the match.`,
  }] : []),
  {
    h: 'Tournaments: entries, prizes and bots',
    p: `A TOURNEY entry is ${T_ENTRY} and a FILL & GO seat costs its room's entry
      (${FG_ROOMS}; the FREE room costs nothing and needs no wallet). The entry
      is taken from your balance when you take the seat and given back if you
      leave before the match starts, if the match is never held, or if our
      server stops before it settles. Once the match starts it is not given
      back, whether you trade, stop trading, close the page or go broke.
      TOURNEY's prize is the entries of every seat less ${T_FEE}, and never less
      than ${T_GUARANTEE}, shared ${T_SPLIT} by the first ${MATCH.PRIZE_SPLIT.length} of the final who still
      hold money; a share nobody solvent can take is divided equally among
      those who can, and if the whole final is broke nobody is paid. A FILL &
      GO room pays its entries less ${T_FEE} to the best balance after its last
      bell. Prizes are credited to your balance when the match ends. Empty
      seats are filled by liq.fun's bots; a bot can finish in a
      paid place, and a prize a bot takes stays with liq.fun and is not
      passed to anyone else. Going broke in a paid match mints ${T_LIQ} LIQ for
      every dollar of the entry. Match money is not money: it is never paid
      out and exists only for the match.`,
  },
  {
    h: 'UP/DOWN',
    p: `UP/DOWN is a prediction market: you pick a window of ${UD_WINDOWS}
      and UP or DOWN on ${TOKEN}, and a stake: FREE, which moves no money and shows a win as its multiple, or
      $${UPDOWN.STAKE_RANGE[0]} to $${UPDOWN.STAKE_RANGE[1]}. A stake is taken from your balance when the trade is
      accepted, and from then it cannot be changed or cancelled. Its entry is the price
      ${UPDOWN.FILL_DELAY_MS / 1000} second after it is accepted, and its close the price when the window ends. A close
      above the entry wins for UP and loses for DOWN, below it the reverse, and a close equal to the entry
      is a tie, which loses either way. A win pays ${UD_PAY} the stake, the stake included; a loss pays
      nothing. Trades may overlap, ${UPDOWN.COOLDOWN_MS / 1000} seconds apart at least. The other side of every
      trade is our liquidity pool, and ${Math.round(CANDLES.HOUSE_FEE * 100)}% of every stake is our fee, taken out of
      what the pool receives. Every trade is settled on the live price whether or not your page is open. If
      there is no price within ${UPDOWN.ORACLE_GAP_MS / 1000} seconds of its entry or its close, or the platform goes
      down while it is open, the trade is void and the whole stake is returned.`,
  },
  {
    h: 'CANDLES',
    p: `CANDLES is a prediction market: you predict each of the next ${CANDLES.COUNT} ${TOKEN} candles, ${CANDLES.CANDLE_MS / 1000} seconds each, green
      or red, and choose a stake: FREE, which moves no money and shows a win as its multiple, or
      $${CANDLES.STAKE_RANGE[0]} to $${CANDLES.STAKE_RANGE[1]}. A stake is taken from your balance when the call is
      accepted, and from then the call cannot be changed or cancelled. Candles close every 10 seconds, on the minute's :00, :10, :20 … UTC,
      each opening at the last one's close; candle 1 is the next to open at least ${CANDLES.MIN_LEAD_MS / 1000} seconds after your call.
      A close above the open is green, below it red, and a close equal to the open is a tie, which counts
      as wrong. The first wrong call ends the game, and the streak from candle 1 pays once, by the table
      shown when you played, the stake included: ${CANDLES.PAYTABLE.map((m, k) => (m > 0 ? `${k} in a row ×${m}` : null)).filter(Boolean).join(', ')}.
      Fewer than three pays nothing. The other side of every game is our liquidity pool: a stake
      pays into it and a streak is paid out of it. ${Math.round(CANDLES.HOUSE_FEE * 100)}% of every stake is our fee,
      taken out of what the pool receives. Every game is settled on the live price whether or not
      your page is open. If there is no price within ${CANDLES.ORACLE_GAP_MS / 1000} seconds of a candle's boundary,
      or the platform goes down during your game, the game is void and the whole stake is returned.`,
  },
  {
    h: 'LIQ',
    p: `LIQ is the liquidation coin. It is minted only by liquidations: in PERPS, ${LIQ_PER_USDC} for
      every dollar of stake liquidated; ${UPDOWN_MINT}; ${CANDLES_MINT}${ARENA_LIVE ? `, and by kills in LIQ ARENA's Coin run, ${ARENA_COIN.LIQ_KILL} for a kill and ${ARENA_COIN.LIQ_ASSIST} for an assist` : ''}, and its supply is capped at ${supply}.
      There is no pre-mint and no allocation to anyone. Today LIQ is a number
      on your account: it cannot be bought, sold or transferred here, it is not
      money, and it is not a share in the platform, its pool or its profits.
      The token has not launched and there is no date for it.`,
  },
  {
    h: 'The buyback',
    p: `Once LIQ trades as a token, ${pct(EARN.burnShare)} of every house fee
      is to go to buying LIQ on the open market and burning it. The liquidity
      pool is capped at ${lpCap}: whatever it holds above that cap is to go
      to buying LIQ and burning it as well. That is a statement of how the
      house's fees and the pool's overflow will be used. It is not a promise
      about the price of LIQ or about any return, and if it ever changes it
      will be written here first.`,
  },
  {
    h: 'Join Team',
    p: `Of every house fee, ${pct(EARN.houseShare)} is liq.fun's and
      ${pct(EARN.teamShare)} is the team's. A player holding
      ${coinsLabel(EARN.liqToJoin)} LIQ gets an invite link, and the partners
      are ranked by how many of the players who joined through theirs hold
      ${coinsLabel(EARN.liqToJoin)} LIQ too. The ${EARN.top} at the top make up the team and are to be paid
      ${pct(EARN.memberShare)} of all house fees each, for life. Payouts are
      not live: no amount is owed until their terms, including how a place on
      the team is held or lost, are published here. Invites from accounts that
      look alike, fund one another or trade against themselves do not count,
      and the holds below apply to partners too.`,
  },
  {
    h: 'The announced tournament',
    p: `One tournament is announced: free to enter, with a prize pool of
      ${TOURNEY.prize} put up by us and not collected from players. A ticket
      is issued on the tournament page to a player holding
      ${coinsLabel(TOURNEY.coins)} LIQ who has invited ${TOURNEY.friends}
      friends who each hold ${coinsLabel(TOURNEY.coins)} LIQ too. An invite
      counts only for a player who joined through the link before making any
      trade, and it counts once. There will only ever be
      ${coinsLabel(TOURNEY.tickets)} tickets. A ticket is a place in the
      tournament and nothing else: it cannot be sold or transferred, and it
      does not entitle anyone to a share of the prize. The tournament has no
      date, and until one is written here it is an announcement and not a
      term.`,
  },
  {
    h: 'Holds',
    p: `We may hold an account — no new trades, no withdrawals — while we look
      at activity that looks like a forged result, an exploited fault or
      automated trading, and we may correct a balance that a fault of ours
      got wrong. Every correction is recorded with its reason.`,
  },
  {
    h: 'Not advice',
    p: `Nothing here is financial advice, and this is not how trading works —
      it is deliberately far more violent than any position an exchange would
      let you take. Do not learn to trade from it.`,
  },
];

export const PRIVACY: Block[] = [
  {
    p: `Trading FREE asks for nothing and stores nothing about you. Signing in
      is needed to stake real money, because a balance has to belong to someone.`,
  },
  {
    h: 'What we receive',
    p: `A wallet address and an account identifier. You prove the address by
      signing a message; our authentication provider (Supabase) checks that
      signature and tells us what it said. We never see a private key, a seed
      phrase or a password.`,
  },
  {
    h: 'What we keep',
    p: `Your identifier, wallet address, USDC balance and LIQ; every staked
      PERPS trade — direction, stake, leverage, the prices and times it opened
      and closed, and what it paid; every staked UP/DOWN trade — its
      direction, window, stake, entry, close and what it paid; every staked
      CANDLES game — your calls, the stake, the candles it was settled on and
      what it paid; and every
      deposit and withdrawal, with its transaction hash and amount. FREE
      trades are not sent to us. The trades are kept so any result can be
      checked, which is what makes the balance worth trusting.`,
  },
  {
    h: 'What is public',
    p: `Deposits and withdrawals are transfers on a public blockchain and are
      visible there to anyone. Where a leaderboard is shown, it shows your
      wallet address shortened to its first and last characters, plus four
      characters of your account identifier so two that shorten alike stay
      apart.`,
  },
  {
    h: 'What sits in your browser',
    p: `Your sign-in token, your sound setting, and the last balances shown,
      so the corners are not blank while they load. There are no analytics, no
      advertising and no third-party trackers anywhere on this site.`,
  },
  {
    h: 'Deleting it',
    p: `Write to ${CONTACT}. Withdraw your balance first: we then delete your
      account and the trades attached to it. What no one can delete is the
      blockchain — a deposit or a withdrawal is public there and stays there.`,
  },
];
