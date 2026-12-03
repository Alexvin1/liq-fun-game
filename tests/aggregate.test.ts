import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { AGG_SYMBOLS, LIGHTER_MARKETS } from '../server/aggregate.ts';

/*
 * The same class of magic number as Pyth's feed ids, and the same reason for a
 * test: a wrong market id subscribes to a different asset, silently, and would
 * be found as a chart that looks odd rather than as an error. Read from
 * `mainnet.zklighter.elliot.ai/api/v1/orderBooks`, not recalled.
 */
test('Lighter market ids are the ones its orderBooks endpoint gives', () => {
  assert.equal(LIGHTER_MARKETS.HYPE, 24);
  assert.equal(LIGHTER_MARKETS.BTC, 1);
});

test('every venue named for a coin is named for the same coins', () => {
  // A symbol table that carries an asset the market table does not is a venue
  // that silently never joins the average.
  for (const coin of Object.keys(AGG_SYMBOLS)) {
    assert.ok(coin in LIGHTER_MARKETS, `${coin} has venue symbols but no Lighter market`);
  }
});

test('the venue symbols are the ones verified to stream', () => {
  // Verified by connecting and counting: a wrong symbol is silent on every one
  // of these — no error, no data — so none of them is guessed.
  assert.deepEqual(AGG_SYMBOLS.HYPE, {
    binance: 'hypeusdt', okx: 'HYPE-USDT-SWAP', bybit: 'HYPEUSDT',
  });
});

/*
 * LIT is a test room, and the numbers behind it are somebody else's magic.
 * The market id came from `mainnet.zklighter.elliot.ai/api/v1/orderBooks` and
 * the venue symbols from connecting to each venue and counting messages — a
 * wrong one of either is silent, which is why both are written down here.
 */
test('LIT is carried by every venue the average uses', () => {
  assert.equal(LIGHTER_MARKETS.LIT, 120);
  assert.deepEqual(AGG_SYMBOLS.LIT, {
    binance: 'litusdt', okx: 'LIT-USDT-SWAP', bybit: 'LITUSDT',
  });
});

test('PUMP is carried by every venue the average uses', () => {
  // Bybit's symbol is the trap: PUMPUSDT there is an empty list, not an error.
  assert.equal(LIGHTER_MARKETS.PUMP, 45);
  assert.deepEqual(AGG_SYMBOLS.PUMP, {
    binance: 'pumpusdt', okx: 'PUMP-USDT-SWAP', bybit: 'PUMPFUNUSDT',
  });
});

test('the aggregate names a venue set for every coin it knows', () => {
  // A coin with symbols but no Lighter market would silently run on four
  // venues while the log claims five.
  for (const coin of Object.keys(AGG_SYMBOLS)) {
    assert.ok(coin in LIGHTER_MARKETS, `${coin} has venue symbols but no Lighter market`);
  }
});
