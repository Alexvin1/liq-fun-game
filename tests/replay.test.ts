import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { createGame } from '../src/engine/game.ts';
import { CONFIG } from '../src/engine/config.ts';
import { iterateTape } from '../src/feed/ReplayFeed.ts';
import type { Tape } from '../src/feed/tape.ts';
import type { Dir } from '../src/engine/types.ts';

/** First available tape: the test only means something once a recording exists. */
function anyTape(): Tape | null {
  if (!existsSync('data')) return null;
  // Any tape, whatever the asset is called. Looking for a `btc-` prefix meant
  // this quietly skipped itself the moment the game moved to HYPE — the same
  // hardcoded-coin bug the calibration loader had.
  const f = readdirSync('data').find((x) => x.endsWith('.json') && x !== 'index.json');
  if (!f) return null;
  return JSON.parse(readFileSync('data/' + f, 'utf8')) as Tape;
}

/** An action script keyed to tick index — reproducible one to one. */
function playScript(tape: Tape) {
  const g = createGame({ computeCounterfactual: true });
  let i = 0;
  for (const tick of iterateTape(tape)) {
    g.dispatch({ kind: 'tick', t: tick.t, px: tick.px });
    if (i % 700 === 120) g.dispatch({ kind: 'open', dir: (i % 1400 === 120 ? 1 : -1) as Dir });
    if (i % 700 === 430) g.dispatch({ kind: 'stop' });
    i += 1;
  }
  return g.state();
}

const TAPE = anyTape();
const noTape = { skip: TAPE ? false : 'no tapes in data/ yet — run record-feed then slice-tapes' };

test('the sanitizer cleans a tape identically on every pass', noTape, () => {
  const tape = TAPE!;
  const a = [...iterateTape(tape)];
  const b = [...iterateTape(tape)];
  assert.equal(a.length, b.length);
  assert.deepEqual(a[0], b[0]);
  assert.deepEqual(a[a.length - 1], b[b.length - 1]);
  for (let i = 1; i < a.length; i++) {
    assert.ok(a[i].t >= a[i - 1].t, 'time never goes backwards');
    assert.ok(a[i].px > 0, 'price is positive');
  }
});

test('one tape plus one action script gives the same balance', noTape, () => {
  const tape = TAPE!;
  const a = playScript(tape);
  const b = playScript(tape);
  assert.equal(a.balance, b.balance);
  assert.equal(a.rounds.length, b.rounds.length);
  assert.deepEqual(
    a.rounds.map((r) => [r.returned, r.pnl, r.entries, r.bestM, r.efficiency, r.voided]),
    b.rounds.map((r) => [r.returned, r.pnl, r.entries, r.bestM, r.efficiency, r.voided]),
  );
});

test('on a real tape every round obeys the rules', noTape, () => {
  const tape = TAPE!;
  const st = playScript(tape);
  for (const r of st.rounds) {
    assert.ok(r.returned >= 0, 'money returned is never negative');
    assert.equal(r.pnl, r.returned - r.staked);
    assert.equal(r.staked, r.entries * CONFIG.STAKE);
    assert.ok(r.entries <= CONFIG.MAX_ENTRIES, 'entries do not exceed the limit');
    if (r.liquidated) {
      // Entries close after a liquidation, so it cannot be anything but last.
      const liqIndex = r.positions.findIndex((p) => p.liquidated);
      assert.equal(liqIndex, r.positions.length - 1, 'there must be no entries after a liquidation');
    }
    if (!r.voided) {
      assert.ok(r.bestM >= r.yourBestM - 1e-9, 'the achievable maximum is not below yours');
    }
  }
  // The balance must be reconstructible from the round ledger alone.
  const sum = st.rounds.reduce((a, r) => a + r.pnl, 0);
  assert.ok(Math.abs(CONFIG.BANK_START + sum - st.balance) < 1e-6,
    `ledger ${CONFIG.BANK_START + sum} vs balance ${st.balance}`);
});
