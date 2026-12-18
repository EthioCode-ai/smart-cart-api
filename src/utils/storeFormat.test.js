// src/utils/storeFormat.test.js
const { deriveStoreFormat } = require('./storeFormat');

describe('deriveStoreFormat', () => {
  // These must agree with 2026_12_market_price_store_scope.sql, which
  // classified the 146 stores that already existed. A store discovered through
  // the picker has to land on the same key as one classified by the backfill,
  // or the same chain splits into two scopes.
  test.each([
    ['Walmart Supercenter', 'walmart', 'supercenter'],
    ['Walmart Neighborhood Market', 'walmart', 'neighborhood_market'],
    ['Target', 'target', 'standard'],
    ['Whole Foods Market', 'whole_foods_market', 'standard'],
    ['ALDI', 'aldi', 'standard'],
    ['Harps Food Stores', 'harps_food_stores', 'standard'],
    ['The Fresh Market', 'the_fresh_market', 'standard'],
    ['99 Ranch Market', '99_ranch_market', 'standard'],
    ['10Box Cost Plus', '10box_cost_plus', 'standard'],
  ])('%s -> %s:%s', (name, chain, storeFormat) => {
    expect(deriveStoreFormat(name)).toEqual({ chain, storeFormat });
  });

  test("an apostrophe does not leak into the key", () => {
    // "Trader Joe's" must not become trader_joe_s.
    expect(deriveStoreFormat("Trader Joe's").chain).toBe('trader_joes');
  });

  test('the format is stripped from the chain, so one chain stays one chain', () => {
    const a = deriveStoreFormat('Walmart Supercenter');
    const b = deriveStoreFormat('Walmart Neighborhood Market');
    expect(a.chain).toBe(b.chain);
    expect(a.storeFormat).not.toBe(b.storeFormat);
  });

  test('a blank name yields nulls, so format_key stays NULL rather than ":"', () => {
    for (const v of ['', '   ', null, undefined, '!!!']) {
      expect(deriveStoreFormat(v)).toEqual({ chain: null, storeFormat: null });
    }
  });

  test('both halves are always present or both absent', () => {
    // format_key is generated as chain || ':' || store_format and is NULL
    // unless both are set; a half-filled pair would be a silent unscoped store.
    for (const n of ['Target', '', 'Walmart Supercenter', '   ', 'Kroger']) {
      const { chain, storeFormat } = deriveStoreFormat(n);
      expect(chain === null).toBe(storeFormat === null);
    }
  });

  test('the derived key matches the shape the scope query compares against', () => {
    const { chain, storeFormat } = deriveStoreFormat('Walmart Neighborhood Market');
    expect(`${chain}:${storeFormat}`).toMatch(/^[a-z0-9_]+:[a-z0-9_]+$/);
  });
});
