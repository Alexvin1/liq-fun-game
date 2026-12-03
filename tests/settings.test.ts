import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { openStore } from '../server/store.ts';
import { DEFAULTS, depositAddressOf, initSettings, rulesOf, saveSettings, setTradingPaused, settings, type Settings } from '../server/settings.ts';

/*
 * The operator's settings move money behaviour without a deploy, so what the
 * admin page may store is pinned: all or nothing, every field checked.
 */
const fresh = () => { const s = openStore(':memory:'); initSettings(s); return s; };
const copy = (): Settings => JSON.parse(JSON.stringify(DEFAULTS));

test('defaults: Solana only, the shipped COIN RUN rules', () => {
  fresh();
  assert.deepEqual(settings().payChains, ['solana']);
  assert.equal(rulesOf().stakeMin, 1);
  assert.equal(rulesOf().stakeMax, 100, 'any whole dollar to $100, from 17 Oct 2026');
  assert.deepEqual(rulesOf().stakes, [1, 5, 10, 25, 50, 100], 'the presets inside the range');
  assert.equal(rulesOf().defaultLeverage, 3000);
  assert.equal(rulesOf().payoutCap, null);
});

test('a valid change is stored and read back', () => {
  fresh();
  const next = copy();
  next.money.stakeMin = 5;
  next.money.stakeMax = 250;
  next.money.payoutCap = 3;
  next.depositAddress = { solana: 'EGH2eXAWcRciQNNVec8DDGrwwjdKwTWL7PWfk6bo2q8H' };
  assert.deepEqual(saveSettings(next), { ok: true });
  assert.equal(settings().money.stakeMax, 250);
  assert.deepEqual(rulesOf().stakes, [5, 10, 25, 50, 100], 'presets follow the range');
  assert.equal(settings().money.payoutCap, 3);
  assert.equal(depositAddressOf('solana'), 'EGH2eXAWcRciQNNVec8DDGrwwjdKwTWL7PWfk6bo2q8H');
});

test('anything wrong refuses the whole change', () => {
  fresh();
  const bad = (f: (s: Settings) => void, why: RegExp) => {
    const next = copy(); f(next);
    const r = saveSettings(next);
    assert.equal(r.ok, false); assert.match((r as { reason: string }).reason, why);
    assert.deepEqual(settings(), { ...DEFAULTS, depositAddress: {} }, 'nothing stored');
  };
  bad((s) => { s.payChains = ['dogechain']; }, /networks/);
  bad((s) => { s.depositAddress = { solana: '0x2CA450267ADB08Fda64ee815cFD83683ea7bE1a1' }; }, /Solana address/);
  bad((s) => { s.withdraw.minMicro = 200e6; }, /minimum is above/);
  bad((s) => { s.withdraw.dailyMicro = 2e12; }, /relay-wide/);
  bad((s) => { s.money.stakeMax = 0.5; }, /whole dollars/);
  bad((s) => { s.money.stakeMin = 50; s.money.stakeMax = 10; }, /smallest stake/);
  bad((s) => { s.money.defaultLeverage = 7777; }, /default leverage/);
  bad((s) => { s.money.payoutCap = 1; }, /payout cap/);
});

test('an operator credit is recorded with its reason and cannot go below zero', () => {
  const s = fresh();
  s.upsertPlayer('p', 'web3', 'p', null);
  assert.equal(s.adjustCredit('p', 5e6, 'goodwill').ok, true);
  assert.equal(s.creditOf('p'), 5e6);
  assert.equal(s.adjustCredit('p', -6e6, 'too much').ok, false);
  assert.equal(s.creditOf('p'), 5e6);
  assert.equal(s.recentAdjustments()[0]!.note, 'goodwill');
});

test('an unknown withdrawal is settled by hand, once', () => {
  const s = fresh();
  s.upsertPlayer('p', 'web3', 'p', null);
  s.refundEntry('p', 50e6);
  const r = s.requestWithdrawal({ playerId: 'p', chain: 'solana', address: 'A', amountMicro: 20e6, minMicro: 1, maxMicro: 1e9, dailyMicro: 1e9, globalDailyMicro: 1e9 });
  assert.ok(r.ok);
  s.claimWithdrawal();
  s.strandedWithdrawals();
  assert.equal(s.resolveWithdrawal((r as { id: number }).id, 'refund', 'tx never landed'), true);
  assert.equal(s.creditOf('p'), 50e6);
  assert.equal(s.resolveWithdrawal((r as { id: number }).id, 'confirmed', 'oops'), false, 'final is final');
});

test('alert thresholds are stored and validated with the rest', () => {
  fresh();
  const next = copy();
  next.alerts = { lowUsdcMicro: 25e6, lowSolLamports: 10_000_000 };
  assert.deepEqual(saveSettings(next), { ok: true });
  assert.deepEqual(settings().alerts, { lowUsdcMicro: 25e6, lowSolLamports: 10_000_000 });
  next.alerts = { lowUsdcMicro: 1.5, lowSolLamports: 1 };
  assert.equal(saveSettings(next).ok, false);
});

test('without Telegram configured an alert is logged, not sent', async () => {
  const { alert, alertsConfigured } = await import('../server/alerts.ts');
  delete process.env.TELEGRAM_BOT_TOKEN; delete process.env.TELEGRAM_CHAT_ID;
  assert.equal(alertsConfigured(), false);
  assert.equal(await alert('test', 'nothing goes out'), false);
});

test('the opens pause survives a settings save made from a stale form', () => {
  fresh();
  assert.equal(settings().tradingPaused, false, 'off by default');
  setTradingPaused(true);
  assert.equal(settings().tradingPaused, true);
  const stale = copy(); // a form loaded before the pause, carrying false
  assert.deepEqual(saveSettings(stale), { ok: true });
  assert.equal(settings().tradingPaused, true, 'only its own switch moves it');
  setTradingPaused(false);
  assert.equal(settings().tradingPaused, false);
});

test('a stakes list saved before the range is ignored, so the range applies', () => {
  const st = fresh();
  st.setSetting('operator', { money: { stakes: [1, 2, 5, 10], leverages: [1000, 3000], defaultLeverage: 3000, payoutCap: null } });
  initSettings(st);
  assert.equal(settings().money.stakeMax, 100);
  assert.equal('stakes' in settings().money, false);
  assert.deepEqual(settings().money.leverages, [1000, 3000], 'the rest of what was saved stands');
});
