import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MATCH } from '../src/engine/config.ts';
import { advance, arrivals, bracketPath, deal, dealSnake, leverageFor, liqPrice, mulberry32, multiple, nextStart, passOf, prizeShares, roundMsOf, stageOf } from '../src/engine/match.ts';
import { createMatchHost } from '../server/match.ts';
import { ALL_LINES, banterLine, cleanChat, tagOf } from '../server/banter.ts';

test('ARENA: the ladder climbs a thousand a round and stays at 10,000x', () => {
  assert.deepEqual([1, 2, 5, 10, 11, 25].map(leverageFor), [1000, 2000, 5000, 10_000, 10_000, 10_000]);
  assert.equal(multiple(1, 1000, 100, 100), 1);
  assert.ok(Math.abs(multiple(1, 1000, 100, 100.05) - 1.5) < 1e-9);
  assert.equal(multiple(-1, 1000, 100, 100.2), 0);
  assert.ok(Math.abs(liqPrice(1, 1000, 100) - 99.9) < 1e-9);
});

test('ARENA: the stages — ten group rounds, a playoff, and a final once ten or fewer are left', () => {
  assert.equal(stageOf(1, 300), 'group');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS, 3), 'group');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS + 1, 96), 'playoff');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS + 1, 11), 'playoff');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS + 4, 11), 'playoff');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS + 4, 10), 'final');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS + 5, 6), 'final');
  assert.equal(stageOf(MATCH.GROUP_ROUNDS + 1, 2), 'final');
  assert.deepEqual(['group', 'playoff', 'final'].map((x) => roundMsOf(x as 'group')), [60_000, 120_000, 180_000]);
  // Nobody is cut for their place in a group round before the last, or in the final.
  assert.equal(passOf('group', 1), 0);
  assert.equal(passOf('group', MATCH.GROUP_ROUNDS), 5);
  assert.equal(passOf('playoff', 12), 5);
  assert.equal(passOf('final', 16), 0);
});

test('ARENA: three of a room go through, the broke never, and an empty room\'s seats burn', () => {
  const room = (bs: number[]) => bs.map((balance, i) => ({ balance, tie: i / 100 }));
  const r = advance(room([500, 9000, 12, 7000, 3000]), 3);
  assert.deepEqual(r.through.map((p) => p.balance), [9000, 7000, 3000]);
  assert.deepEqual(r.out.map((p) => p.balance), [500, 12]);
  // Fewer than three left solvent: fewer go through, and nobody takes the spare seats.
  assert.deepEqual(advance(room([0, 0.5, 40, 0, 0]), 3).through.map((p) => p.balance), [40]);
  assert.equal(advance(room([0, 0, 0, 0, 0]), 3).through.length, 0);
  // With no cut for place only the broke go out.
  assert.deepEqual(advance(room([0, 5, 6, 7]), 0).out.map((p) => p.balance), [0]);
  // Level balances are split by the tie dealt once per match, the same way every time.
  assert.deepEqual(advance(room([10_000, 10_000, 10_000, 10_000, 10_000]), 3).through.map((p) => p.tie), [0.04, 0.03, 0.02]);
  // A room of ten: the best five go through.
  assert.equal(advance(room([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 5).through.length, 5);
});

test('ARENA: playoff rooms are seated by balance, level with each other, and the road to the final is known', () => {
  const ranked = Array.from({ length: 23 }, (_, i) => 23 - i);
  const rooms = dealSnake(ranked);
  assert.deepEqual(rooms.map((r) => r.length).sort(), [7, 8, 8]);
  assert.deepEqual(rooms.flat().sort((a, b) => a - b), [...ranked].reverse());
  // The three best are in three different rooms, and no room's total is far from another's.
  assert.deepEqual(rooms.map((r) => r[0]), [23, 22, 21]);
  const sums = rooms.map((r) => r.reduce((a, x) => a + x, 0) / r.length);
  assert.ok(Math.max(...sums) - Math.min(...sums) < 3, `room averages ${sums.join(' ')}`);
  assert.deepEqual(bracketPath(1000), [1000, 500, 250, 125, 65, 35, 20, 10]);
  assert.deepEqual(bracketPath(96), [96, 50, 25, 15, 10]);
  assert.deepEqual(bracketPath(11), [11, 10]);
  assert.deepEqual(bracketPath(7), [7]);
  assert.deepEqual(bracketPath(10), [10]);
});

test('ARENA: rooms are as even as they come and nobody is dealt twice', () => {
  const ids = Array.from({ length: 13 }, (_, i) => i);
  const rooms = deal(ids, mulberry32(7));
  assert.deepEqual(rooms.map((r) => r.length), [7, 6]);
  assert.deepEqual(rooms.flat().sort((a, b) => a - b), ids);
  assert.deepEqual(deal([1, 2], mulberry32(1)).map((r) => r.length), [2]);
  assert.equal(nextStart(3_600_000 * 5 + 10), 3_600_000 * 6);
});

/** A whole match on a random walk at five quotes a second, on a fake clock. */
function playMatch(seed: number, act: (host: ReturnType<typeof createMatchHost>, t: number) => void) {
  let now = 1_000_000;
  const quotes: { t: number; px: number }[] = [];
  const rnd = mulberry32(seed);
  let px = 0.004;
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => seed, log: () => {} });
  host.join('human-key-aaaaaaaaaaaa', 'trader');
  host.join('idle-key-bbbbbbbbbbbbb', 'idler');
  const end = now + 4 * 3_600_000;
  while (now < end) {
    now += 200;
    px *= 1 + (rnd() - 0.5) * 2e-4;
    quotes.push({ t: now, px });
    if (quotes.length > 6000) quotes.splice(0, 1000);
    host.step();
    act(host, now);
    const m = host.current();
    if (m && m.phase === 'done') return { host, m };
  }
  throw new Error('the match never finished');
}

test('ARENA: a match plays through the group, the playoff and a final, every player placed once', () => {
  let opened = 0;
  const stages = new Map<string, number>();
  const { host, m } = playMatch(42, (h, t) => {
    const v = h.view('human-key-aaaaaaaaaaaa').match;
    if (v?.phase === 'round') stages.set(v.stage, Math.max(stages.get(v.stage) ?? 0, v.endsAt - t));
    if (!v?.me?.alive || v.phase !== 'round') return;
    if (v.me.pos) { if (t - v.me.pos.at > 11_000) h.close('human-key-aaaaaaaaaaaa'); }
    else if (h.open('human-key-aaaaaaaaaaaa', opened % 2 ? 1 : -1, 0.5).ok) opened++;
  });
  const ps = [...m.players.values()];
  assert.ok(ps.length >= MATCH.BOTS[0] + 2 && ps.length <= MATCH.BOTS[1] + 2);
  // Everybody has a place, each one once.
  const places = ps.map((p) => p.place).sort((a, b) => a! - b!);
  assert.deepEqual(places, ps.map((_, i) => i + 1));
  // The final's survivors are the only ones still in, ten at most, and the podium is the best five of them.
  const left = ps.filter((p) => p.alive).sort((a, b) => a.place! - b.place!);
  assert.ok(left.length <= MATCH.FINAL_SIZE);
  assert.deepEqual(m.podium, left.slice(0, MATCH.PRIZE_SPLIT.length).map((p) => p.pid));
  assert.equal(m.winner, left[0]?.pid ?? null);
  for (let i = 1; i < left.length; i++) assert.ok(left[i - 1]!.balance >= left[i]!.balance);
  assert.ok(m.round > MATCH.GROUP_ROUNDS && m.round <= MATCH.GROUP_ROUNDS + 12, `rounds: ${m.round}`);
  // Rounds are a minute in the group, two in the playoff, three in the final.
  assert.ok(stages.get('group')! <= MATCH.ROUND_MS && stages.get('group')! > MATCH.ROUND_MS - 1_000);
  if (stages.has('playoff')) assert.ok(stages.get('playoff')! > MATCH.PLAYOFF_MS - 1_000 && stages.get('playoff')! <= MATCH.PLAYOFF_MS);
  if (m.stage === 'final') assert.ok(stages.get('final')! > MATCH.FINAL_MS - 1_000 && stages.get('final')! <= MATCH.FINAL_MS);
  const v = host.view('human-key-aaaaaaaaaaaa').match!;
  assert.equal(v.phase, 'done');
  assert.deepEqual(v.podium.map((s) => s.share), prizeShares(v.podium.length));
  assert.deepEqual(v.podium.map((s) => s.pid), m.podium);
  assert.ok(opened > 0);
  // A player may pay and not trade: never pressing anything is not a reason to be out before the group stage ends.
  const idler = ps.find((p) => p.name === 'idler')!;
  assert.ok(idler.outRound === null || idler.outRound >= MATCH.GROUP_ROUNDS, `idler out in round ${idler.outRound}`);
});

test('ARENA: in the final the broke win nothing, their share is not paid, and with everybody broke nobody wins', () => {
  const final = (balances: number[]) => {
    let now = 1_000_000;
    const quotes = [{ t: now - 1_000, px: 0.004 }];
    const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => 3, log: () => {} });
    host.join('human-key-aaaaaaaaaaaa', 'trader');
    const tick = () => { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); };
    while (!host.current()) tick();
    const m = host.current()!;
    // Straight to a final of five: everybody else out, the five in one room on the balances given.
    const five = [m.byKey.get('human-key-aaaaaaaaaaaa')!, ...[...m.players.values()].filter((p) => p.bot).slice(0, 4)];
    let place = m.total;
    for (const p of m.players.values()) {
      p.bot = null;
      if (five.includes(p)) continue;
      p.alive = false; p.place = place--; p.outRound = 1;
    }
    five.forEach((p, i) => { p.balance = balances[i]!; });
    m.round = MATCH.GROUP_ROUNDS + 3; m.stage = 'final'; m.phase = 'round'; m.rooms = [five.map((p) => p.pid)];
    m.roundAt = now; m.endsAt = now + MATCH.FINAL_MS;
    const from = now;
    while ((m.phase as string) !== 'done' && now < from + MATCH.FINAL_MS + 2_000) tick();
    return { m, v: host.view('human-key-aaaaaaaaaaaa').match!, took: now - from };
  };
  // Two still solvent at the bell: they are paid, and the shares of the three empty places are divided equally between them.
  const a = final([5_000, 0, 9_000, 0, 0]);
  assert.equal(a.v.phase, 'done');
  assert.deepEqual(a.v.podium.map((s) => [s.balance, s.share]), [[9_000, 0.625], [5_000, 0.375]]);
  assert.equal(a.v.winner!.balance, 9_000);
  assert.equal(a.v.me!.place, 2);
  assert.ok(a.took >= MATCH.FINAL_MS, 'two can still pass each other, so the final runs its three minutes');
  // One left who can trade: the final is over at once, and theirs.
  const b = final([0, 0, 0, 77, 0]);
  assert.deepEqual(b.v.podium.map((s) => s.share), [1]);
  assert.ok(b.took < 2_000);
  // Everybody broke: no winner, nothing on the podium.
  const c = final([0, 0, 0, 0, 0]);
  assert.equal(c.v.phase, 'done');
  assert.equal(c.v.winner, null);
  assert.deepEqual(c.v.podium, []);
  assert.equal(c.m.winner, null);
  assert.ok(c.took < 2_000);
});

test('ARENA: nobody trades in a break, and a press needs a round, a balance and no position', () => {
  let checked = false;
  playMatch(5, (h, t) => {
    const v = h.view('human-key-aaaaaaaaaaaa').match;
    if (checked || !v?.me?.alive) return;
    if (v.phase === 'break') {
      assert.equal(h.open('human-key-aaaaaaaaaaaa', 1, 0.5).ok, false);
      for (const s of v.room) assert.equal(s.pos, null);
    } else if (v.phase === 'round' && v.round === 2 && t > v.endsAt - 50_000) {
      if (v.me.pos) {
        // Filled: the stake is out of the balance, a second open is refused, and it can be closed.
        assert.ok(v.me.balance < MATCH.BANK);
        assert.equal(h.open('human-key-aaaaaaaaaaaa', -1, 0.5).ok, false);
        assert.equal(h.close('human-key-aaaaaaaaaaaa').ok, true);
        checked = true;
      } else if (!v.me.pending) {
        assert.equal(h.open('human-key-aaaaaaaaaaaa', 1, 0.3).ok, false);
        assert.equal(h.open('human-key-aaaaaaaaaaaa', 1, 0.5).ok, true);
        // On its way: nothing is staked yet, there is nothing to close, and a second press is refused.
        const w = h.view('human-key-aaaaaaaaaaaa').match!.me!;
        assert.equal(w.pos, null);
        assert.equal(w.pending!.fillAt - w.pending!.at, MATCH.ENTRY_FILL_MS);
        assert.equal(w.balance, v.me.balance);
        assert.equal(h.open('human-key-aaaaaaaaaaaa', -1, 0.5).ok, false);
        assert.equal(h.close('human-key-aaaaaaaaaaaa').ok, false);
      }
    }
  });
  assert.ok(checked);
});

test('ARENA: 1,643 players in a match, in rooms of ten and nine, and an answer is a lookup', () => {
  let now = 1_000_000;
  const quotes = [{ t: now - 1_000, px: 0.004 }];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => 9, log: () => {} });
  for (let i = 0; i < 1643; i++) assert.ok(host.join(`player-key-${String(i).padStart(8, '0')}`, `p${i}`).ok);
  while (!host.current()) { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); }
  const m = host.current()!;
  assert.equal(m.humans, 1643);
  assert.ok(m.total >= 1643 + MATCH.BOTS[0] && m.total <= 1643 + MATCH.BOTS[1]);
  const sizes = m.rooms.map((r) => r.length);
  assert.ok(sizes.every((n) => n === MATCH.ROOM || n === MATCH.ROOM - 1), `room sizes ${[...new Set(sizes)]}`);
  assert.equal(sizes.reduce((a, x) => a + x, 0), m.total);
  const t0 = performance.now();
  for (let i = 0; i < 3_000; i++) host.view(`player-key-${String(i % 1643).padStart(8, '0')}`);
  const ms = performance.now() - t0;
  assert.ok(ms < 500, `3,000 answers took ${ms.toFixed(0)} ms`);
  const v = host.view('player-key-00000007').match!;
  assert.equal(v.room.length >= MATCH.ROOM - 1 && v.room.length <= MATCH.ROOM, true);
  assert.equal(v.me!.rank > 0, true);
});

test('ARENA: a player out of the running match can register for the next one', () => {
  let joined = false;
  const key = 'human-key-aaaaaaaaaaaa';
  playMatch(11, (h) => {
    const v = h.view(key);
    if (joined || !v.match?.me) return;
    // All in, every time, until a liquidation leaves nothing: out at that bell, with the match still on.
    if (v.match.me.alive) { if (v.match.phase === 'round' && !v.match.me.pos) h.open(key, 1, 1); return; }
    assert.equal(v.next.joined, false);
    assert.equal(h.join(key, 'trader').ok, true);
    assert.equal(h.view(key).next.joined, true);
    joined = true;
  });
  assert.ok(joined);
});

test('ARENA: an open fills a second after the press at the price then; a close on the press; neither further back than the lookback', () => {
  let now = 1_000_000;
  const quotes: { t: number; px: number }[] = [];
  // A price that steps up every 100 ms, so the fill price says which moment was used.
  const px = (t: number) => 100 + Math.floor((t - 900_000) / 100) * 0.001;
  for (let t = 900_000; t <= now; t += 100) quotes.push({ t, px: px(t) });
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => 3, log: () => {} });
  host.join('press-key-aaaaaaaaaaaaa', 'presser');
  while (!host.current() || host.current()!.phase !== 'round') { now += 100; quotes.push({ t: now, px: px(now) }); host.step(); }
  for (let i = 0; i < 30; i++) { now += 100; quotes.push({ t: now, px: px(now) }); host.step(); }
  const k = 'press-key-aaaaaaaaaaaaa';
  const tick = () => { now += 100; quotes.push({ t: now, px: px(now) }); host.step(); };
  // Pressed 300 ms back: taken, and filled a second after that press — at the price of that moment, which nobody
  // had seen when the press was made.
  const pressAt = now - 300;
  assert.equal(host.open(k, 1, 0.25, pressAt).ok, true);
  assert.equal(host.view(k).match!.me!.pos, null);
  assert.deepEqual(host.view(k).match!.me!.pending, { dir: 1, frac: 0.25, at: pressAt, fillAt: pressAt + MATCH.ENTRY_FILL_MS });
  for (let i = 0; i < 6; i++) tick();
  assert.equal(host.view(k).match!.me!.pos, null, 'not yet: 700 ms after the press');
  for (let i = 0; i < 2; i++) tick();
  let pos = host.view(k).match!.me!.pos!;
  assert.equal(pos.at, pressAt + MATCH.ENTRY_FILL_MS);
  assert.ok(Math.abs(pos.entry - px(pressAt + MATCH.ENTRY_FILL_MS)) < 1e-9);
  assert.ok(pos.entry > px(pressAt), 'the fill is not the price of the press');
  assert.equal(host.view(k).match!.me!.pending, null);
  // A close stamped in the future is filled now.
  assert.equal(host.close(k, now + 5_000).ok, true);
  assert.equal(host.view(k).match!.me!.last!.at, now);
  for (let i = 0; i < 50; i++) tick();
  // Five seconds back: only the lookback is allowed, and the fill is a second after that.
  const late = now;
  assert.equal(host.open(k, -1, 0.25, now - 5_000).ok, true);
  for (let i = 0; i < 6; i++) tick();
  pos = host.view(k).match!.me!.pos!;
  assert.equal(pos.at, late - MATCH.LOOKBACK_MS + MATCH.ENTRY_FILL_MS);
  assert.ok(pos.at > late, 'even pressed as far back as allowed, the fill is after the press arrived');
  assert.equal(host.close(k).ok, true);
  // An open pressed in the round's last second is never filled: it dies with the bell.
  const m = host.current()!;
  while (m.endsAt - now > 600) tick();
  const round = m.round;
  for (let i = 0; i < 45; i++) tick();   // out of the cooldown
  while (m.phase !== 'round' || m.endsAt - now > 600) tick();
  assert.ok(m.round > round);
  assert.equal(host.open(k, 1, 0.25).ok, true);
  const trades = host.view(k).match!.me!.trades;
  while (m.phase === 'round') tick();
  assert.equal(host.view(k).match!.me!.pending, null);
  assert.equal(host.view(k).match!.me!.pos, null);
  assert.equal(host.view(k).match!.me!.trades, trades);
  assert.equal(host.view(k).match!.me!.last!.kind, 'close', 'nothing was opened or settled at that bell');
});

test('ARENA: the room talks in the break — bots say a line or two, a person\'s line is cleaned and paced, and none of it changes the match', () => {
  const key = 'human-key-aaaaaaaaaaaa';
  let breaks = 0, lastBreak = 0, counted = 0, botLines = 0;
  const quiet = playMatch(7, () => {});
  const loud = playMatch(7, (h, t) => {
    const v = h.view(key).match;
    if (!v?.me?.alive) return;
    if (v.phase === 'round') {
      // The chat is the break's: closed in a round, and emptied when one starts.
      assert.equal(v.chat.length, 0);
      assert.equal(h.say(key, 'gm').ok, false);
      return;
    }
    if (v.phase !== 'break') return;
    if (v.round !== lastBreak) {
      lastBreak = v.round; breaks++;
      assert.equal(h.say(key, '  gm\u0000 \n room‮  ').ok, true);
      assert.equal(h.say(key, 'too fast').ok, false);
      assert.equal(h.say(key, ' \n ').ok, false);
      assert.equal(h.say('idle-key-zzzzzzzzzzzzz', 'not in the match').ok, false);
      assert.deepEqual(h.view(key).match!.chat.filter((c) => c.me && !c.sys).map((c) => c.text), ['gm room']);
    }
    if (t > v.endsAt - 300 && counted !== v.round) {
      counted = v.round;
      const others = v.chat.filter((c) => !c.me && !c.sys);
      botLines += others.length;
      for (const c of others) {
        assert.ok(v.room.some((s) => s.pid === c.pid), 'a line comes from somebody in this room');
        assert.ok(h.current()!.players.get(c.pid)!.bot, 'and that somebody is a bot');
        assert.ok(c.text.length > 0 && c.text.length <= MATCH.CHAT_MAX_LEN);
        assert.ok(c.at >= v.endsAt - MATCH.PLAYOFF_BREAK_MS && c.at <= v.endsAt);
      }
      assert.equal(new Set(others.map((c) => c.text)).size, others.length, 'nothing is said twice in a break');
    }
  });
  assert.ok(breaks >= 5, `breaks: ${breaks}`);
  assert.ok(botLines >= breaks, `${botLines} lines over ${breaks} breaks`);
  // The talk is dealt from its own generator: the match plays out the same with it or without.
  assert.equal(loud.m.winner, quiet.m.winner);
  assert.equal(loud.m.round, quiet.m.round);

  // Every line a bot can say fits a chat line and uses none of the words this site does not.
  for (const l of ALL_LINES) {
    assert.ok(l.length <= MATCH.CHAT_MAX_LEN - 12, l);
    assert.ok(!/casino|gambl|wager|jackpot|\bbets?\b|betting/i.test(l), l);
  }
  assert.equal(tagOf('D3b6...krtv'), 'D3b6');
  assert.equal(tagOf('guest ab12'), 'guest ab12');
  assert.equal(cleanChat('a'.repeat(200), 80).length, 80);
  assert.equal(cleanChat(42, 80), '');
  // A taunt names its victim the way they would be typed.
  const rnd = () => 0.01;
  assert.match(banterLine({ mood: 'top', victim: 'D3b6...krtv', nextLev: '2,000x', rnd, used: new Set() })!, /D3b6/);
});

test('ARENA: every seat says whether it is a bot of the platform (paid matches, 14 Nov 2026)', () => {
  let seen = false;
  playMatch(11, (h) => {
    if (seen) return;
    const v = h.view('human-key-aaaaaaaaaaaa');
    if (!v.match || v.match.phase !== 'round') return;
    seen = true;
    assert.equal(v.match.me!.bot, false);
    assert.ok(v.match.room.some((x) => x.bot), 'the bots in the room are marked');
    assert.ok(v.match.room.every((x) => typeof x.bot === 'boolean'));
    // A bot's id is shaped like a player's, and no two players share one.
    const ps = [...h.current()!.players.values()];
    for (const p of ps) assert.match(p.pid, /^[0-9a-f]{12}$/);
    assert.equal(new Set(ps.map((p) => p.pid)).size, ps.length);
  });
  assert.ok(seen);
});

test('ARENA: the lobby counts people and the bots registered so far — few early, most late — and the match is exactly that large', () => {
  const every = 600_000;
  for (const seed of [3, 4, 5]) {
    let now = every * 100 + 200;
    const quotes = [{ t: now - 1_000, px: 0.004 }];
    const host = createMatchHost({ quotes: () => quotes, now: () => now, every, seed: () => seed, log: () => {} });
    const startAt = host.nextStartAt();
    assert.equal(startAt, every * 101);
    const seen: number[] = [];
    let last = 0;
    while (!host.current()) {
      now += 200;
      quotes.push({ t: now, px: 0.004 });
      if (quotes.length > 500) quotes.splice(0, 200);
      if (now === startAt - every / 2) host.join('human-key-aaaaaaaaaaaa', 'trader');
      host.step();
      if (host.current()) break;
      const n = host.view(null).next.registered;
      assert.ok(n >= last, 'the count never falls');
      last = n;
      if ((now - (startAt - every)) % (every / 10) === 0) seen.push(n);
    }
    const m = host.current()!;
    // What the lobby last said is what plays.
    assert.equal(m.total, last);
    assert.equal(m.humans, 1);
    assert.ok(m.total - 1 >= MATCH.BOTS[0] && m.total - 1 <= MATCH.BOTS[1], `bots: ${m.total - 1}`);
    // Few in the first tenth of the wait, under half by half-time, and a good share only in the last tenth.
    assert.ok(seen[0]! <= m.total * 0.12, `after a tenth: ${seen[0]} of ${m.total}`);
    assert.ok(seen[4]! <= m.total * 0.45, `at half-time: ${seen[4]} of ${m.total}`);
    assert.ok(seen[8]! <= m.total * 0.8, `at nine tenths: ${seen[8]} of ${m.total}`);
  }
  // A different number of bots match to match, and with nobody registered a match still runs.
  const sizes = new Set<number>();
  for (let seed = 1; seed <= 12; seed++) {
    let now = 60_000 * 50 + 200;
    const quotes = [{ t: now, px: 0.004 }];
    const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => seed * 977, log: () => {} });
    while (!host.current()) { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); }
    sizes.add(host.current()!.total);
    assert.equal(host.current()!.humans, 0);
  }
  assert.ok(sizes.size >= 10, `sizes: ${[...sizes].join(' ')}`);
  const a = arrivals(1000, mulberry32(1));
  assert.ok(a.every((f, i) => f >= 0 && f <= 1 && (i === 0 || f >= a[i - 1]!)));
});

test('ARENA: a match of bots alone gives way when people are due to play; one with a person in it does not', () => {
  const every = 60_000;
  let now = every * 200 + 200;
  const quotes = [{ t: now, px: 0.004 }];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every, seed: () => 21, log: () => {} });
  const tick = () => { now += 200; quotes.push({ t: now, px: 0.004 }); if (quotes.length > 400) quotes.splice(0, 200); host.step(); };
  // Nobody registered: a match of bots starts on the slot.
  while (!host.current()) tick();
  const first = host.current()!;
  assert.equal(first.humans, 0);
  // A person joins the next slot, which comes round long before a match could end.
  const key = 'human-key-aaaaaaaaaaaa';
  assert.equal(host.join(key, 'trader').ok, true);
  const slot = host.nextStartAt();
  while (now < slot + 400) tick();
  const second = host.current()!;
  assert.notEqual(second.id, first.id, 'the match of bots was dropped');
  assert.equal(second.humans, 1);
  assert.equal(second.startAt, slot, 'and the next started on its slot');
  assert.equal(host.view(key).match!.me!.alive, true);
  // With a person playing, the slot after that does not cut the match short, whoever is waiting.
  assert.equal(host.join('other-key-cccccccccccc', 'late').ok, true);
  const third = host.nextStartAt();
  while (now < third + 2_000) tick();
  assert.equal(host.current()!.id, second.id);
  assert.equal(host.view('other-key-cccccccccccc').next.joined, true);
  // Once that person is out, the match is nobody's any more: it gives way at once to those waiting, and a player
  // liquidated in it who registered again is in the new one.
  assert.equal(host.join(key, 'trader').ok, true);
  const me = second.byKey.get(key)!;
  me.alive = false; me.place = second.total; me.outRound = second.round; me.balance = 0; me.pos = null;
  tick();
  const fourth = host.current()!;
  assert.notEqual(fourth.id, second.id, 'the match with nobody still playing was dropped');
  assert.equal(fourth.humans, 2);
  assert.equal(host.view(key).match!.me!.alive, true);
  // Dealt and counting down to its first round.
  assert.equal(host.view(key).match!.round, 0);
  assert.equal(host.view(key).match!.phase, 'break');
});

test('ARENA: the room stays through the group stage; then every break counts who went through and seats a new room', () => {
  const key = 'human-key-aaaaaaaaaaaa';
  const roomAt = new Map<number, string>();
  let firstBreak = false, staged = 0, counted = 0;
  let phase1: { round: number; room: string } | null = null;
  // The player here never trades: $10,000 is enough to go through while the room around them goes down.
  playMatch(42, (h, t) => {
    const v = h.view(key).match;
    if (!v?.me?.alive) return;
    const ids = v.room.map((s) => s.pid).sort().join(',');
    if (v.phase === 'round') {
      if (!roomAt.has(v.round)) roomAt.set(v.round, ids);
      assert.equal(v.count, null);
      assert.equal(v.regroupAt, null);
      // What the bell of this round does to the room, as the plate over the chart draws it.
      assert.equal(v.pass, v.stage === 'group' ? (v.round === MATCH.GROUP_ROUNDS ? MATCH.PASS : 0) : v.stage === 'final' ? 0 : MATCH.PASS);
      // One room; whoever goes broke in the round is out at once and still listed in it.
      if (v.stage === 'final') assert.equal(v.room.filter((s) => s.alive).length, v.alive, 'one room');
      return;
    }
    if (v.phase !== 'break') return;
    if (v.round < MATCH.GROUP_ROUNDS) {
      assert.equal(v.count, null);
      assert.equal(v.regroupAt, null);
      assert.equal(v.forming, false);
      if (v.round === 1 && !firstBreak) {
        firstBreak = true;
        // The room the match opened with: everybody in it was seen to walk in.
        const joined = new Set(v.chat.filter((c) => c.sys === 'join').map((c) => c.pid));
        assert.deepEqual([...joined].sort(), v.room.map((s) => s.pid).sort());
      }
      return;
    }
    // From the last group round: the count for the first half of the break, the new room for the second.
    if (v.regroupAt !== null) {
      assert.ok(t < v.regroupAt + 400);
      assert.equal(v.regroupAt, v.endsAt - MATCH.PLAYOFF_BREAK_MS + MATCH.COUNT_MS);
      const c = v.count!;
      assert.equal(c.rooms.reduce((a, x) => a + (x >> 4), 0), c.before, 'every player of the round is in a room of the count');
      assert.equal(c.rooms.reduce((a, x) => a + (x & 15), 0), c.after, 'and those who go through add up');
      assert.ok(c.rooms.every((x) => (x & 15) <= Math.min(x >> 4, MATCH.PASS)));
      assert.equal(c.after, v.alive);
      assert.equal(c.path[0], c.after);
      assert.equal(c.path[c.path.length - 1]! <= MATCH.FINAL_SIZE, true);
      // Your own room in it, and your place there: through means among its first.
      assert.ok(v.me.roomRank >= 1 && v.me.roomRank <= (c.rooms[c.mine!]! & 15));
      assert.equal(v.nextStage, c.after <= MATCH.FINAL_SIZE ? 'final' : 'playoff');
      if (phase1?.round !== v.round) counted += 1;
      phase1 = { round: v.round, room: ids };
      assert.equal(v.forming, false);
      assert.equal(ids, roomAt.get(v.round), 'still the room just played');
    } else if (phase1 && phase1.round === v.round && t > v.endsAt - 400) {
      // The break's end: a new room, and each of its members has walked in.
      assert.equal(v.forming, true);
      // Nobody is heard in the new room before they have walked into it.
      const cameIn = new Map(v.chat.filter((c) => c.sys === 'join').map((c) => [c.pid, c.at]));
      for (const c of v.chat) if (!c.sys && !c.me) assert.ok(c.at > (cameIn.get(c.pid) ?? Infinity), `${c.name} spoke before coming in`);
      const joined = new Set(v.chat.filter((c) => c.sys === 'join').map((c) => c.pid));
      assert.deepEqual([...joined].sort(), v.room.map((s) => s.pid).sort());
      assert.ok(v.room.every((s) => s.alive));
      // Seated by balance: the room is in order, best first.
      for (let i = 1; i < v.room.length; i++) assert.ok(v.room[i - 1]!.balance >= v.room[i]!.balance);
      staged += 1;
      phase1 = null;
    }
  });
  // One room through the group stage, the dead still listed in it; a new one for the playoff.
  assert.ok(roomAt.size > MATCH.GROUP_ROUNDS, `rounds seen: ${roomAt.size}`);
  for (let r = 2; r <= MATCH.GROUP_ROUNDS; r++) assert.equal(roomAt.get(r), roomAt.get(1), `round ${r}`);
  assert.notEqual(roomAt.get(MATCH.GROUP_ROUNDS + 1), roomAt.get(1));
  assert.ok(firstBreak);
  assert.ok(counted >= 1, `counts seen: ${counted}`);
  assert.ok(staged >= 1, `staged breaks seen to their end: ${staged}`);
});

test('ARENA: a match is dealt on its slot and round one opens after the count; nobody trades before it', () => {
  const every = 60_000;
  let now = every * 300 + 200;
  const quotes = [{ t: now, px: 0.004 }];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every, seed: () => 5, log: () => {} });
  const key = 'human-key-aaaaaaaaaaaa';
  host.join(key, 'trader');
  const slot = host.nextStartAt();
  const tick = () => { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); };
  while (!host.current()) tick();
  // Dealt on the slot: the room is known, the clock runs to round one, and a press is refused.
  let v = host.view(key).match!;
  assert.equal(v.startAt, slot);
  assert.equal(v.phase, 'break');
  assert.equal(v.round, 0);
  assert.equal(v.endsAt, slot + MATCH.START_MS);
  assert.equal(v.nextLev, MATCH.LADDER[0]);
  assert.ok(v.room.length >= 4 && v.room.some((s) => s.me));
  assert.equal(host.open(key, 1, 0.5).ok, false);
  while (host.current()!.phase !== 'round') {
    for (const p of host.current()!.players.values()) assert.equal(p.pos ?? p.pending, null, 'no bot trades before the round');
    tick();
  }
  v = host.view(key).match!;
  assert.equal(v.round, 1);
  assert.equal(v.stage, 'group');
  assert.ok(now >= slot + MATCH.START_MS && now < slot + MATCH.START_MS + 400);
  assert.equal(v.endsAt, slot + MATCH.START_MS + MATCH.ROUND_MS, 'the round is whole: the count took nothing from it');
  assert.equal(host.open(key, 1, 0.5).ok, true);
});

test('ARENA: liquidated on the whole balance is out at once, in the last place still held, and cannot press', () => {
  let now = 1_000_000;
  let px = 0.004;
  const quotes = [{ t: now - 1_000, px }];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => 8, log: () => {} });
  const key = 'human-key-aaaaaaaaaaaa';
  host.join(key, 'trader');
  const tick = () => { now += 200; quotes.push({ t: now, px }); host.step(); };
  while (!host.current() || host.current()!.phase !== 'round') tick();
  const m = host.current()!;
  // Nobody else trades, so the only one who can go out here is the player.
  for (const p of m.players.values()) p.bot = null;
  assert.equal(host.open(key, 1, 1).ok, true);
  while (!host.view(key).match!.me!.pos) tick();
  assert.equal(host.view(key).match!.me!.balance, 0);
  // A quarter of a percent down at 1,000x: the whole stake is gone.
  px *= 0.9975;
  tick();
  const v = host.view(key).match!;
  assert.equal(v.phase, 'round', 'in the middle of the round, not at its bell');
  assert.equal(v.me!.alive, false);
  assert.equal(v.me!.pos, null);
  assert.equal(v.me!.place, m.total, 'the first to go broke finishes last');
  assert.equal(v.me!.outRound, 1);
  assert.equal(v.alive, m.total - 1);
  assert.equal(host.open(key, 1, 0.5).ok, false);
  // The bell counts them among those who went out in the round, and nobody else takes their place.
  while (host.current()!.phase === 'round') tick();
  assert.equal(host.view(key).match!.outLast, 1);
  assert.equal(host.view(key).match!.me!.place, m.total);
  assert.equal([...m.players.values()].filter((p) => p.place === m.total).length, 1);
  // A partial stake lost leaves a balance: still in.
  const other = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => 9, log: () => {} });
  other.join(key, 'trader');
  const tick2 = () => { now += 200; quotes.push({ t: now, px }); other.step(); };
  while (!other.current() || other.current()!.phase !== 'round') tick2();
  for (const p of other.current()!.players.values()) p.bot = null;
  assert.equal(other.open(key, 1, 0.5).ok, true);
  while (!other.view(key).match!.me!.pos) tick2();
  px *= 0.9975;
  tick2();
  assert.equal(other.view(key).match!.me!.alive, true);
  assert.equal(other.view(key).match!.me!.balance, MATCH.BANK / 2);
});

test('ARENA: a match that ends with the next already due is still answered to those who played it', () => {
  let now = 1_000_000;
  let px = 0.004;
  const rnd = mulberry32(77);
  const quotes: { t: number; px: number }[] = [];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 60_000, seed: () => 77, log: () => {} });
  const key = 'human-key-aaaaaaaaaaaa';
  host.join(key, 'trader');
  const tick = () => {
    now += 200; px *= 1 + (rnd() - 0.5) * 2e-4; quotes.push({ t: now, px });
    if (quotes.length > 6000) quotes.splice(0, 1000);
    host.step();
  };
  while (!host.current()) tick();
  const first = host.current()!;
  while (first.phase !== 'done') tick();
  // Its slot came round long ago: the next match is dealt on the very next step.
  tick(); tick();
  const second = host.current()!;
  assert.notEqual(second.id, first.id);
  assert.equal(second.byKey.has(key), false);
  // The player of the first is still told how it ended, places and podium and all.
  const v = host.view(key).match!;
  assert.equal(v.id, first.id);
  assert.equal(v.phase, 'done');
  assert.ok(v.me && v.me.place !== null);
  assert.ok(v.top.every((s) => s.rank > 0), 'ranked by the finished match, not the new one');
  // Somebody who was not in it sees the match that is on.
  assert.equal(host.view('other-key-cccccccccccc').match!.id, second.id);
  // And not for ever: a minute on, the answer is the match being played.
  while (now < first.finishedAt! + MATCH.RESULT_MS + 400) tick();
  if (host.current()!.id === second.id) {
    assert.equal(host.view(key).match!.id, second.id);
    assert.equal(host.view(key).match!.me, null);
  }
});

test('ARENA: the shares of places nobody filled are divided equally between those who placed', () => {
  assert.deepEqual(prizeShares(5), [0.5, 0.25, 0.12, 0.08, 0.05]);
  assert.deepEqual(prizeShares(9), [0.5, 0.25, 0.12, 0.08, 0.05], 'no more than five places are paid');
  // Three placed: the fourth's and fifth's 13% is 4.33% each.
  assert.deepEqual(prizeShares(3), [0.543333, 0.293333, 0.163333]);
  assert.deepEqual(prizeShares(2), [0.625, 0.375]);
  assert.deepEqual(prizeShares(1), [1]);
  assert.deepEqual(prizeShares(0), []);
  for (let n = 1; n <= 5; n++) assert.ok(Math.abs(prizeShares(n).reduce((a, x) => a + x, 0) - 1) < 1e-5, `n=${n}`);
});

test('ARENA: with instant starts every join begins its own match at once, after a short count', () => {
  let now = 1_000_000;
  const quotes = [{ t: now - 1_000, px: 0.004 }];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 600_000, seed: () => 31, instant: true, log: () => {} });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); } };
  tick(10);
  // Nothing runs on its own: a slot with nobody registered starts nothing, and a join would start a match now.
  assert.equal(host.current(), null);
  assert.equal(host.view('aaaa-aaaa-aaaa-aaaa-aaaa').join, 'now');
  const a = 'human-key-aaaaaaaaaaaa', b = 'human-key-bbbbbbbbbbbb';
  assert.equal(host.join(a, 'first').ok, true);
  const m1 = host.current()!;
  assert.equal(m1.humans, 1);
  assert.equal(m1.phase, 'break');
  assert.equal(m1.round, 0);
  assert.equal(m1.endsAt - m1.startAt, MATCH.ROUND_COUNT_MS, 'after the short count, not the long one');
  // The very next question already has the match (nothing waits for a step).
  assert.equal(host.view(a).match!.me!.alive, true);
  assert.equal(host.join(a, 'first').ok, false, 'somebody playing one is not given a second');
  // Another player's join is their own match, beside the first: nobody waits for anybody.
  tick();
  assert.equal(host.join(b, 'second').ok, true);
  const m2 = host.current()!;
  assert.notEqual(m2.id, m1.id);
  tick(60);
  assert.equal(host.view(a).match!.id, m1.id);
  assert.equal(host.view(b).match!.id, m2.id);
  assert.equal(host.view(a).match!.me!.pid === host.view(b).match!.me!.pid, false);
  // They play on their own clocks: round one opened for both once the count ran out.
  assert.equal(host.view(a).match!.round, 1);
  assert.equal(host.view(b).match!.round, 1);
  assert.equal(host.open(a, 1, 0.5).ok, true);
  assert.equal(host.view(b).match!.me!.pending, null, 'a press in one match is nothing to the other');
  // Out of money and out of the match: when nobody is playing it any more it is let go after a while, not before.
  const pa = m1.byKey.get(a)!;
  pa.alive = false; pa.place = m1.total; pa.outRound = 1; pa.balance = 0; pa.pending = null;
  tick(5);
  assert.equal(host.view(a).match!.id, m1.id, 'still there for their card');
  tick(Math.ceil((MATCH.IDLE_MS + 2_000) / 200));
  assert.equal(host.view(a).match, null, 'let go');
  assert.equal(host.view(b).match!.id, m2.id, 'the other match is untouched');
  // And they may play again.
  assert.equal(host.join(a, 'first').ok, true);
  assert.equal(host.view(a).match!.me!.alive, true);
});

test('FILL & GO: bots sit down one by one, never in the $100 room; the tenth seat starts ten rounds and one winner', () => {
  let now = 2_000_000;
  const quotes = [{ t: now - 1_000, px: 0.004 }];
  const host = createMatchHost({ quotes: () => quotes, now: () => now, every: 600_000, seed: () => 77, instant: true, log: () => {} });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); } };
  const a = 'fill-key-aaaaaaaaaaaaaaa';
  const seated = (e: number) => host.fillView(a).rooms.find((r) => r.entry === e)!.seated;
  tick();
  assert.deepEqual(host.fillView(a).rooms.map((r) => r.entry), [0, 1, 10, 100]);
  assert.equal(seated(100), 0, 'no bots wait in the $100 room');
  assert.equal(host.fillView(a).rooms.find((r) => r.entry === 10)!.pool, 90, 'ten entries less our share');
  // Bots arrive over time, not all at once.
  const before = seated(1);
  tick(25);
  assert.ok(seated(1) >= before && seated(1) < MATCH.FILL_SIZE, 'a few more, not a full room in five seconds');
  // A person in the $100 room waits with nobody: no bot ever sits there.
  assert.equal(host.fillJoin(a, 'me', 100).ok, true);
  // The page asks about the rooms every second, as the lobby does; one that stops asking is stood up.
  for (let i = 0; i < 120; i++) { tick(5); host.fillView(a); }
  assert.equal(seated(100), 1);
  tick(Math.ceil((MATCH.FILL_SEAT_STALE_MS + 1_000) / 200));
  assert.equal(seated(100), 0, 'a page that stopped asking was stood up');
  assert.equal(host.fillJoin(a, 'me', 100).ok, true);
  assert.equal(host.fillJoin(a, 'me', 7).ok, false, 'no such room');
  // Moving to the $1 room: the seat moves, and the room starts the moment it is full.
  assert.equal(host.fillJoin(a, 'me', 1).ok, true);
  assert.equal(seated(100), 0);
  let guard = 0;
  while (!host.fillView(a).playing && guard++ < 3_000) tick();
  assert.ok(host.fillView(a).playing, 'the room filled with bots and started');
  const m = host.view(a).match!;
  assert.equal(m.kind, 'fillgo');
  assert.equal(m.entry, 1);
  assert.equal(m.total, MATCH.FILL_SIZE);
  assert.equal(m.pool, 9);
  assert.equal(m.pass, 0, 'nobody is cut for their place');
  assert.equal(seated(1) < MATCH.FILL_SIZE, true, 'a fresh room opened behind it');
  // Ten rounds and done, with one winner taking the whole pool.
  const live = host.view(a).match!;
  guard = 0;
  while (host.view(a).match!.phase !== 'done' && guard++ < 40_000) tick(5);
  const done = host.view(a).match!;
  assert.equal(done.phase, 'done');
  assert.ok(done.round <= MATCH.GROUP_ROUNDS, `over by round ${MATCH.GROUP_ROUNDS}, was ${done.round}`);
  assert.equal(done.stage, 'group', 'no playoff and no final');
  assert.ok(done.podium.length <= 1);
  if (done.podium.length) assert.equal(done.podium[0]!.share, 1);
  assert.equal(live.id, done.id);
});

test('ARENA, paid: an entry left unplayed is given back, one played is started and settled once — a prize, or LIQ if broke', () => {
  let now = 3_000_000;
  const quotes = [{ t: now - 1_000, px: 0.004 }];
  const gone: number[] = [], started: number[] = [];
  const settled: { entry: number; prizeMicro: number; liq: number; place: number | null }[] = [];
  const host = createMatchHost({
    quotes: () => quotes, now: () => now, every: 600_000, seed: () => 91, instant: true, log: () => {},
    pay: { gone: (e) => gone.push(e), started: (_id, es) => started.push(...es), settled: (r) => settled.push(r) },
  });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += 200; quotes.push({ t: now, px: 0.004 }); host.step(); } };
  const a = 'paid-key-aaaaaaaaaaaaaaa';
  tick();
  // A seat in the $100 room, then a move to the $10 room: the first entry goes back.
  assert.equal(host.fillJoin(a, 'me', 100, 501).ok, true);
  assert.equal(host.fillSeatOf(a), 100);
  assert.equal(host.fillJoin(a, 'me', 10, 502).ok, true);
  assert.deepEqual(gone, [501]);
  // Leaving gives the second back too; sitting down again takes a third.
  host.fillLeave(a);
  assert.deepEqual(gone, [501, 502]);
  assert.equal(host.fillJoin(a, 'me', 10, 503).ok, true);
  let guard = 0;
  while (!host.fillView(a).playing && guard++ < 6_000) { tick(); host.fillView(a); }
  assert.ok(host.fillView(a).playing);
  assert.deepEqual(started, [503], 'the match began with the entry');
  // Broke: settled at once, with a hundred LIQ for every dollar of the entry, and nothing else.
  const m = host.view(a).match!;
  assert.equal(m.pool, 90);
  guard = 0;
  while (host.view(a).match!.phase !== 'done' && guard++ < 60_000 && !settled.length) tick(5);
  assert.equal(settled.length, 1, 'settled once');
  assert.equal(settled[0]!.entry, 503);
  const r = settled[0]!;
  if (r.prizeMicro > 0) assert.equal(r.prizeMicro, 90_000_000, 'the winner takes the pool');
  else assert.ok(r.liq === 0 || r.liq === 10 * MATCH.LIQ_PER_ENTRY_USD, 'nothing, or the LIQ of a broke $10 player');
  tick(20);
  assert.equal(settled.length, 1, 'never twice');
});

test('ARENA, paid: a TOURNEY registration given up is given back; the pool is the entries less our share, never under the guarantee', () => {
  let now = 4_000_000;
  const quotes = [{ t: now - 1_000, px: 0.004 }];
  const gone: number[] = [];
  const host = createMatchHost({
    quotes: () => quotes, now: () => now, every: 600_000, seed: () => 5, log: () => {},
    pay: { gone: (e) => gone.push(e), started: () => {}, settled: () => {} },
  });
  host.step();
  assert.equal(host.join('t-key-aaaaaaaaaaaaaaaaaa', 'me', 77).ok, true);
  assert.equal(host.registered('t-key-aaaaaaaaaaaaaaaaaa'), true);
  host.leave('t-key-aaaaaaaaaaaaaaaaaa');
  assert.deepEqual(gone, [77]);
  const v = host.view(null);
  assert.equal(v.next.entry, MATCH.ENTRY_USD);
  assert.ok(v.next.pool >= MATCH.PRIZE_USD);
  assert.equal(typeof v.next.bots, 'number');
});

test('ARENA, paid: the book takes an entry or refuses it, gives one back once, settles once, and a restart gives the open ones back', async () => {
  const { openStore } = await import('../server/store.ts');
  const s = openStore(':memory:');
  s.upsertPlayer('p', 'web3', 'p', null);
  s.adjustCredit('p', 25_000_000, 'test');
  assert.equal(s.matchEntryTake('p', 'fillgo', 100_000_000), null, 'short: refused, nothing taken');
  assert.equal(s.creditOf('p'), 25_000_000);
  const a = s.matchEntryTake('p', 'fillgo', 10_000_000)!;
  assert.equal(s.creditOf('p'), 15_000_000);
  assert.equal(s.matchEntryRefund(a), true);
  assert.equal(s.matchEntryRefund(a), false, 'once');
  assert.equal(s.creditOf('p'), 25_000_000);
  const b = s.matchEntryTake('p', 'fillgo', 10_000_000)!;
  s.matchEntriesStart([b], 'm1');
  assert.equal(s.matchEntrySettle(b, 1, 90_000_000, 0), 0);
  assert.equal(s.matchEntrySettle(b, 1, 90_000_000, 0), null, 'never twice');
  assert.equal(s.creditOf('p'), 105_000_000, 'the prize credited');
  const c = s.matchEntryTake('p', 'tourney', 10_000_000)!;
  s.matchEntriesStart([c], 'm2');
  assert.equal(s.matchEntrySettle(c, 57, 0, 1_000), 1_000, 'a broke player\'s LIQ minted');
  assert.equal(s.liqOf('p'), 1_000);
  const d = s.matchEntryTake('p', 'tourney', 10_000_000)!;
  assert.equal(s.creditOf('p'), 85_000_000);
  assert.equal(s.voidOpenMatchEntries(), 1);
  assert.equal(s.creditOf('p'), 95_000_000, 'the restart gave the open entry back');
  void d;
});

test('ARENA: every made-up name is Solana base58 — no 0, O, I or l (15 Nov 2026)', async () => {
  const { guestName } = await import('../server/match.ts');
  const ok = /^[1-9A-HJ-NP-Za-km-z]{4}\.\.\.[1-9A-HJ-NP-Za-km-z]{4}$/;
  for (let k = 0; k < 400; k++) assert.match(guestName(`seat-key-${k}-aaaaaaaa`), ok);
  let seen = 0;
  playMatch(5, (h) => {
    const m = h.current();
    if (!m || seen) return;
    for (const p of m.players.values()) if (p.bot) { assert.match(p.name, ok); seen++; }
  });
  assert.ok(seen > 40);
});

test('ARENA: in the last three rounds a bot in its room\'s first three places never stakes it all', () => {
  let checked = 0, capped = 0;
  for (const seed of [11, 42]) {
    const seen = new Set<object>();
    playMatch(seed, (h) => {
      const m = h.current();
      if (!m || m.phase !== 'round') return;
      const alive = [...m.players.values()].filter((p) => p.alive).length;
      const late = m.stage === 'final' || (m.stage === 'playoff' && bracketPath(alive).length <= 3);
      if (!late) return;
      const px = m.snap?.px ?? null;
      type P = typeof m.players extends Map<string, infer X> ? X : never;
      const eq = (p: P) =>
        p.balance + (p.pos ? p.pos.stake * (px === null ? 1 : multiple(p.pos.dir, p.pos.lev, p.pos.entry, px)) : 0);
      for (const p of m.players.values()) {
        if (!p.bot || !p.pending || seen.has(p.pending)) continue;
        seen.add(p.pending);
        const room: string[] = m.rooms[m.roomOf.get(p.pid) ?? -1] ?? [];
        const place: number = 1 + room.map((id: string): P => m.players.get(id)!).filter((o: P) => o !== p && o.alive && eq(o) > eq(p)).length;
        if (place > 3) continue;
        checked++;
        assert.ok(p.pending.frac < 1, `a bot placed ${place} staked MAX in the ${m.stage}`);
        if (p.pending.frac === 0.75) capped++;
      }
    });
  }
  assert.ok(checked > 20, `enough late opens by the leaders to judge: ${checked}`);
  assert.ok(capped > 0, 'and some of them were held to 75%');
});

test('ARENA, the record: a match is written once when it is done, and the admin\'s analytics count it', async () => {
  let now = 1_800_000_000_000;
  const quotes: { t: number; px: number }[] = [];
  const records: import('../server/match.ts').MatchRecord[] = [];
  const host = createMatchHost({ now: () => now, quotes: () => quotes, seed: () => 7, every: 60_000, record: (r) => records.push(r) });
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { now += 200; quotes.push({ t: now, px: 0.004 + Math.sin(now / 9_000) * 0.00002 }); host.step(); } };
  const a = 'rec-key-aaaaaaaaaaaaaaaa';
  tick();
  assert.equal(host.fillJoin(a, 'me', 0).ok, true);
  let guard = 0;
  while (!host.fillView(a).playing && guard++ < 6_000) { tick(); host.fillView(a); }
  guard = 0;
  while (host.view(a).match?.phase !== 'done' && guard++ < 80_000) { tick(10); host.fillView(a); }
  assert.equal(host.view(a).match?.phase, 'done');
  tick(50);
  assert.equal(records.length, 1, 'written once');
  const r = records[0]!;
  assert.equal(r.kind, 'fillgo'); assert.equal(r.entry, 0); assert.equal(r.ended, 'done');
  assert.equal(r.humans, 1); assert.equal(r.seats, r.humans + r.bots);
  assert.equal(r.people.length, 1); assert.equal(r.people[0]!.name, 'me');
  assert.ok(r.people[0]!.waitMs >= 0);
  const { openStore } = await import('../server/store.ts');
  const s = openStore(':memory:');
  s.recordMatch(r); s.recordMatch(r);
  const A = s.tournamentAnalytics(14, r.endedAt + 1_000);
  assert.equal(A.windows.all.rooms.length, 1);
  assert.equal(A.windows.all.rooms[0]!.matches, 1, 'a second write of the same match changes nothing');
  assert.equal(A.windows.all.players, 1);
  assert.equal(A.funnel.free, 1); assert.equal(A.funnel.paid, 0);
  assert.equal(A.recent[0]!.id, r.id);
});
