// src/services/marketPriceWriter.scope.test.js
// ============================================================
// "Prices are store specific." These cover the chain+format scope added by
// 2026_12_market_price_store_scope.sql: the zone a scan may read, the zone it
// may update, who may corroborate it, and what it stamps on the way in.
//
// The failure these exist to catch is silent. An unscoped write does not throw
// - it just re-prices a store it was never entitled to touch, and the first
// symptom is a shopper standing in a Neighborhood Market looking at a
// Supercenter's price.
// ============================================================

const SUPER = 'walmart:supercenter';
const NEIGH = 'walmart:neighborhood_market';
const STORE_SUPER = '34851509-6ef9-45dd-af1a-65e2a3ccc661';

const { __internals } = require('./marketPriceWriter');
const { findZoneForUpdate, findPendingPartner, applyAcceptedWrite, insertPending } = __internals;

// A client that records what it was asked, and answers with no rows.
function fakeClient(rows = []) {
  const calls = [];
  return {
    calls,
    query: jest.fn(async (sql, params) => {
      calls.push({ sql, params });
      return { rows };
    }),
  };
}

const base = {
  barcode: 'WMT-10450114', price: 2.65, latitude: 36.37227, longitude: -94.18905,
  source: 'walk_scan', scannedBy: null, confidence: 0.9,
};

describe('the zone a scan is allowed to touch', () => {
  test('a scoped scan binds its own format to the zone lookup', async () => {
    const c = fakeClient();
    await findZoneForUpdate(c, { ...base, formatKey: NEIGH });
    const { sql, params } = c.calls[0];
    expect(sql).toContain('format_key');
    expect(params).toContain(NEIGH);
    // FOR UPDATE must survive: two scanners in one zone have to serialize.
    expect(sql).toContain('FOR UPDATE');
  });

  test('a legacy row with no format is still claimable', async () => {
    const c = fakeClient();
    await findZoneForUpdate(c, { ...base, formatKey: SUPER });
    expect(c.calls[0].sql).toMatch(/format_key IS NULL/);
  });

  test('a scan with no store context stays zone-only, not empty', async () => {
    // Regression guard: binding undefined here would make the predicate
    // `format_key = NULL`, which matches nothing, and every unscoped scan
    // would start a brand-new zone on top of the existing one.
    const c = fakeClient();
    await findZoneForUpdate(c, { ...base, formatKey: undefined });
    expect(c.calls[0].params[4]).toBeNull();
    expect(c.calls[0].sql).toMatch(/IS NULL OR format_key IS NULL/);
  });
});

describe('corroboration cannot cross formats', () => {
  test('the partner search is scoped to the scanning format', async () => {
    const c = fakeClient();
    await findPendingPartner(c, { ...base, formatKey: NEIGH });
    const { sql, params } = c.calls[0];
    expect(sql).toContain('format_key');
    expect(params).toContain(NEIGH);
    // The different-user rule must not have been dropped on the way.
    expect(sql).toContain('scanned_by');
  });

  test('an unscoped scan can still find a partner', async () => {
    const c = fakeClient();
    await findPendingPartner(c, { ...base, formatKey: null });
    expect(c.calls[0].params[4]).toBeNull();
  });
});

describe('what a write stamps', () => {
  test('a new zone records the format it was scanned in', async () => {
    const c = fakeClient([{ id: 'new-id' }]);
    await applyAcceptedWrite(c, { ...base, formatKey: NEIGH }, null, 'insert');
    const insert = c.calls.find(x => /INSERT INTO market_prices\b/.test(x.sql));
    expect(insert).toBeDefined();
    expect(insert.sql).toContain('format_key');
    expect(insert.params).toContain(NEIGH);
  });

  test('a quarantined scan records it too, so promotion stays in scope', async () => {
    const c = fakeClient([{ id: 'pending-id' }]);
    await insertPending(c, { ...base, formatKey: SUPER }, null, 'awaiting_corroboration');
    const { sql, params } = c.calls[0];
    expect(sql).toContain('market_prices_pending');
    expect(sql).toContain('format_key');
    expect(params).toContain(SUPER);
  });

  test('an unscoped write stamps NULL rather than the string "null"', async () => {
    const c = fakeClient([{ id: 'new-id' }]);
    await applyAcceptedWrite(c, { ...base, formatKey: undefined }, null, 'insert');
    const insert = c.calls.find(x => /INSERT INTO market_prices\b/.test(x.sql));
    expect(insert.params[insert.params.length - 1]).toBeNull();
  });

  test('updating an existing zone does not rewrite its format', async () => {
    // The zone's format is a property of the zone, set when it was created.
    // A scan that was allowed to reach it is by definition compatible.
    const c = fakeClient([{ id: 'zone-id' }]);
    await applyAcceptedWrite(
      c, { ...base, formatKey: NEIGH }, { id: 'zone-id', price: 2.70, scan_count: 3 }, 'update');
    const update = c.calls.find(x => /UPDATE market_prices SET/.test(x.sql));
    expect(update).toBeDefined();
    expect(update.sql).not.toContain('format_key');
  });
});

describe('the store id reaches the writer', () => {
  test('products.js passes storeId into writeMarketPrice', () => {
    // Cheap but load-bearing: the scope is only as good as the call site, and
    // a dropped storeId would leave every scan unscoped with no test failing.
    const fs = require('fs');
    const src = fs.readFileSync(require.resolve('../routes/products.js'), 'utf8');
    const call = src.slice(src.indexOf('await writeMarketPrice({'));
    expect(call.slice(0, 400)).toMatch(/storeId:/);
  });

  test('STORE_SUPER is a real uuid shape, so the fixtures mean something', () => {
    expect(STORE_SUPER).toMatch(/^[0-9a-f-]{36}$/);
  });
});
