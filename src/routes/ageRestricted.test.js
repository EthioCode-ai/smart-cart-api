// src/routes/ageRestricted.test.js
// ============================================================
// Alcohol lives in the catalogue so the moat can keep tracking its price,
// and is kept out of the app by products.is_age_restricted. That only works
// if EVERY user-facing read path filters on it - one missed query and wine
// reappears in search or in Browse Items.
//
// These tests assert the filter is present in the SQL each endpoint issues.
// They are deliberately structural: a behavioural test against a mocked
// database would pass whether or not the predicate was in the query, because
// the mock returns whatever rows it is handed.
//
// Background workers are asserted NOT to filter: categorisation, vision
// intel and allergen enrichment must still process these rows.
// ============================================================

jest.mock('../models/db', () => ({
  query: jest.fn().mockResolvedValue({ rows: [] }),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
  pool: { connect: jest.fn(), end: jest.fn() },
  transaction: jest.fn(),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
  optionalAuth: (req, _res, next) => { next(); },
}));
jest.mock('../services/marketPriceWriter', () => ({ writeMarketPrice: jest.fn() }));
jest.mock('../utils/priceValidator', () => ({ validatePriceWrite: jest.fn(() => ({ ok: true })) }));
jest.mock('../services/pointsService', () => ({ awardPoints: jest.fn(), POINT_VALUES: {} }));
jest.mock('../services/fraudDetector', () => ({ analyzeAndLog: jest.fn() }));
jest.mock('../services/visionIntel', () => ({
  extractSearchIntel: jest.fn(() => ({})), scoreProductForSearch: jest.fn(() => 1), HARD_EXCLUDE: [],
}));
jest.mock('cloudinary', () => ({ v2: { config: jest.fn(), uploader: { upload: jest.fn() } } }));

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

// Pull the SQL template literals out of a source file.
function sqlBlocks(source) {
  const blocks = [];
  const re = /`([^`]*(?:SELECT|select)[^`]*)`/g;
  let m;
  while ((m = re.exec(source)) !== null) blocks.push(m[1]);
  // single-quoted one-liners too
  const re2 = /'(SELECT [^']*)'/g;
  while ((m = re2.exec(source)) !== null) blocks.push(m[1]);
  return blocks;
}

const GUARD = /is_age_restricted\s*=\s*FALSE/i;

// Staff-facing, and it MUST show alcohol. admin.js is the moat's quarantine
// review queue: a human decides whether a pending price is real, and alcohol
// prices are tracked on purpose. Hiding the product's name there would leave
// the reviewer judging a bare number.
// Staff-only, behind authenticate + requireAdmin, and deliberately NOT
// filtered: an operator managing the catalogue has to SEE the age-restricted
// rows. Finding the ones wrongly flagged - or wrongly not, as three wines
// were - is the whole job. Hiding them from the tool that fixes them would
// be absurd.
const STAFF_FILES = [
  'routes/admin.js',
  'routes/adminCatalogue.js',
  'routes/adminUsers.js',
  // Store detail lists what is priced in a store, which has to include the
  // age-restricted lines: an operator reconciling a store's shelf against
  // our prices cannot do it against a filtered list.
  'routes/adminStores.js',
];

// Enrichment workers deliberately read age-restricted rows; see the second
// describe block. Named here so the coverage test can exempt them.
const WORKER_FILES = [
  'services/categorizationWorker.js',
  'services/visionIntelWorker.js',
  'services/allergenOverrideService.js',
];

describe('every user-facing query that reads products filters age-restricted rows', () => {
  const CASES = [
    ['routes/stores.js', 'FROM store_prices sp', 2,
      'Browse Items and the facets both join products'],
    ['routes/products.js', 'FROM products', 8,
      'by-barcode, lookup, three brand-options variants plus its category widening, the vision fuzzy match and detail'],
    ['routes/ai.js', 'FROM products', 0,
      'both AI name-match paths now delegate to ingredientMatch'],
    ['utils/ingredientMatch.js', 'FROM products p', 1,
      'resolves a recipe ingredient to a catalogue product'],
    ['services/recommendationService.js', 'FROM products p', 4,
      'exact, fuzzy and unit-price reference lookups, plus the Tier 2 barcode join'],
    ['utils/listItems.js', 'JOIN products p', 1,
      'the Lists tab enriches each item from the catalogue'],
    ['services/predictionService.js', 'FROM products', 1,
      'the price fallback name-matches the catalogue'],
    ['routes/storeLayouts.js', 'JOIN products p', 3,
      'the layout read and the walk route each infer walls from stock, and the walk route resolves the basket itself'],
    ['services/screeningService.js', 'FROM products', 2,
      'the per-product screening read, and the EXISTS that keeps a restricted row\u2019s additive findings from leaking through the join'],
  ];

  test.each(CASES)('%s has %s guards', (file, _needle, expected) => {
    const guards = (read(file).match(/is_age_restricted\s*=\s*FALSE/gi) || []).length;
    expect(guards).toBe(expected);
  });

  // A products row can enter a query by JOIN as readily as by FROM. Matching
  // only FROM is how recommendationService's Tier 2 barcode lookup - a plain
  // `LEFT JOIN products p ON p.barcode = sp.barcode` - sat unguarded without
  // failing anything.
  const READS_PRODUCTS = /(FROM|JOIN)\s+products\b/i;

  test.each(CASES)('%s: no products SELECT is left unguarded', (file) => {
    const unguarded = sqlBlocks(read(file))
      .filter((sql) => READS_PRODUCTS.test(sql))
      .filter((sql) => !GUARD.test(sql));
    expect(unguarded).toEqual([]);
  });

  test('every user-facing file that reads products is in CASES', () => {
    // Guards are only as good as this list. A new route that joins products
    // and is never added here would be audited by nothing at all.
    const fs2 = require('fs');
    const covered = new Set(CASES.map(([f]) => f));
    const missing = [];
    for (const dir of ['routes', 'services', 'utils']) {
      for (const name of fs2.readdirSync(path.join(SRC, dir))) {
        if (!name.endsWith('.js') || name.includes('.test.')) continue;
        const rel = `${dir}/${name}`;
        if (covered.has(rel) || WORKER_FILES.includes(rel) || STAFF_FILES.includes(rel)) continue;
        const blocks = sqlBlocks(read(rel)).filter((sql) => READS_PRODUCTS.test(sql));
        if (blocks.length > 0) missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('background workers deliberately do NOT filter', () => {
  // These enrich the catalogue. Skipping age-restricted rows would leave
  // alcohol permanently un-categorised and un-fingerprinted, which is worse:
  // the data would rot instead of being quietly maintained.
  const WORKERS = WORKER_FILES;
  test.each(WORKERS)('%s does not filter on is_age_restricted', (file) => {
    expect(read(file)).not.toMatch(/is_age_restricted/);
  });
});

describe('the endpoints still work with the guard in place', () => {
  const express = require('express');
  const http = require('http');
  const { query } = require('../models/db');

  function call(router, mount, pathname) {
    const app = express();
    app.use(express.json());
    app.use(mount, router);
    return new Promise((resolve, reject) => {
      const server = app.listen(0, () => {
        const { port } = server.address();
        const req = http.request({ host: '127.0.0.1', port, path: pathname, method: 'GET' }, (res) => {
          let b = '';
          res.on('data', (c) => (b += c));
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
        });
        req.on('error', (e) => { server.close(); reject(e); });
        req.end();
      });
    });
  }

  beforeEach(() => {
    query.mockReset();
    query.mockResolvedValue({ rows: [] });
  });

  test('a restricted product is a 404 from the detail endpoint, not a leak', async () => {
    // The query returns no rows because the guard excluded it.
    query.mockResolvedValueOnce({ rows: [] });
    const router = require('./products');
    const { status, body } = await call(router, '/api/products', '/api/products/112212121111/detail');
    expect(status).toBe(404);
    expect(body.error).toBe('Product not found');
    expect(query.mock.calls[0][0]).toMatch(GUARD);
  });

  test('the store products query carries the guard', async () => {
    const router = require('./stores');
    query
      .mockResolvedValueOnce({ rows: [{ id: 's1', name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(router, '/api/stores', '/api/stores/s1/products');
    const productSql = query.mock.calls.find((c) => /FROM store_prices/i.test(c[0]));
    expect(productSql[0]).toMatch(GUARD);
  });

  test('the facets query carries the guard', async () => {
    const router = require('./stores');
    query
      .mockResolvedValueOnce({ rows: [{ id: 's1', name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(router, '/api/stores', '/api/stores/s1/product-facets');
    const facetSql = query.mock.calls.find((c) => /COALESCE\(p\.department/i.test(c[0]));
    expect(facetSql[0]).toMatch(GUARD);
  });
});
