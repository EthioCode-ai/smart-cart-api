// src/routes/brandOptions.listing.test.js
// ============================================================
// GET /api/products/brand-options returns the retailer listing facts and
// the full taxonomy, so the Pick-a-Brand sheet can show more than a name
// and a price.
//
// The facts live in product_listings, which covers 230 of 599 products.
// Every one of these fields is therefore OPTIONAL and must come back as
// an explicit null rather than undefined or NaN when no listing exists -
// the client renders conditionally on null.
// ============================================================

jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
  optionalAuth: (req, _res, next) => { next(); },
}));
jest.mock('../services/marketPriceWriter', () => ({ writeMarketPrice: jest.fn() }));
jest.mock('../services/pointsService', () => ({
  awardPoints: jest.fn(), POINT_VALUES: { price_scan: 1 },
}));
jest.mock('../services/fraudDetector', () => ({ analyzeAndLog: jest.fn(() => Promise.resolve()) }));
jest.mock('../services/visionIntel', () => {
  const real = jest.requireActual('../services/visionIntel');
  return { ...real, extractSearchIntel: jest.fn(() => Promise.resolve(null)) };
});

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const router = require('./products');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/products', router);
  return a;
}

function call(appInst, path) {
  return new Promise((resolve, reject) => {
    const server = appInst.listen(0, () => {
      const { port } = server.address();
      const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end();
    });
  });
}

const WITH_LISTING = {
  id: 'p1',
  name: 'Fresh Sweet Onions, 3 lb, Bag',
  brand: null,
  category: 'Fresh Produce',
  department: 'Fresh Produce',
  subcategory: 'Onions',
  product_type: 'Sweet Onion',
  barcode: 'WMT-10452371',
  image_url: 'https://example.test/onion.jpg',
  product_intel: null,
  price: '3.47',
  regular_price: null,
  unit_price: null,
  unit_price_uom: null,
  product_unit_price: null,
  product_unit_price_uom: null,
  price_source: 'product',
  rating: '4.6',
  review_count: 45150,
  aisle: 'A1',
  snap_eligible: true,
  inventory_status: 'IN_STOCK',
};

// A product with no product_listings row - the 62% case.
const NO_LISTING = {
  ...WITH_LISTING,
  id: 'p2',
  name: 'Some Scanned Thing',
  barcode: 'SCAN-aaaabbbbccccdddd',
  department: null,
  subcategory: null,
  product_type: null,
  rating: null,
  review_count: null,
  aisle: null,
  snap_eligible: null,
  inventory_status: null,
};

function wire(rows) {
  query.mockImplementation(async () => ({ rows }));
}

beforeEach(() => jest.clearAllMocks());

describe('brand-options exposes listing facts', () => {
  test('returns rating and review count as numbers', async () => {
    wire([WITH_LISTING]);
    const r = await call(app(), '/api/products/brand-options?q=onion');
    const o = r.body.options[0];
    expect(o.rating).toBe(4.6);
    expect(o.reviewCount).toBe(45150);
  });

  test('returns aisle, SNAP eligibility and stock status', async () => {
    wire([WITH_LISTING]);
    const r = await call(app(), '/api/products/brand-options?q=onion');
    const o = r.body.options[0];
    expect(o.aisle).toBe('A1');
    expect(o.snapEligible).toBe(true);
    expect(o.inventoryStatus).toBe('IN_STOCK');
  });

  test('returns the full taxonomy, not just the legacy category', async () => {
    wire([WITH_LISTING]);
    const r = await call(app(), '/api/products/brand-options?q=onion');
    const o = r.body.options[0];
    expect(o.department).toBe('Fresh Produce');
    expect(o.subcategory).toBe('Onions');
    expect(o.productType).toBe('Sweet Onion');
  });

  test('products with no listing get explicit nulls, never undefined or NaN', async () => {
    wire([NO_LISTING]);
    const r = await call(app(), '/api/products/brand-options?q=thing');
    const o = r.body.options[0];
    for (const k of ['rating', 'reviewCount', 'aisle', 'snapEligible', 'inventoryStatus',
                     'department', 'subcategory', 'productType']) {
      expect(o).toHaveProperty(k);
      expect(o[k]).toBeNull();
    }
    expect(Number.isNaN(o.rating)).toBe(false);
  });

  test('snapEligible false is preserved, not collapsed to null', async () => {
    wire([{ ...WITH_LISTING, snap_eligible: false }]);
    const r = await call(app(), '/api/products/brand-options?q=onion');
    expect(r.body.options[0].snapEligible).toBe(false);
  });

  test('a zero rating is preserved, not collapsed to null', async () => {
    wire([{ ...WITH_LISTING, rating: '0', review_count: 0 }]);
    const r = await call(app(), '/api/products/brand-options?q=onion');
    expect(r.body.options[0].rating).toBe(0);
    expect(r.body.options[0].reviewCount).toBe(0);
  });

  test('the existing contract is unchanged', async () => {
    wire([WITH_LISTING]);
    const r = await call(app(), '/api/products/brand-options?q=onion');
    const o = r.body.options[0];
    expect(o.name).toBe(WITH_LISTING.name);
    expect(o.barcode).toBe(WITH_LISTING.barcode);
    expect(o.imageUrl).toBe(WITH_LISTING.image_url);
    expect(o.price).toBe(3.47);
    expect(o.priceSource).toBe('product');
    // internal re-rank field must still be stripped
    expect(o._productIntel).toBeUndefined();
  });
});

describe('every query path joins the listing table', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, 'products.js'), 'utf8');
  // The brand-options handler only.
  const start = src.indexOf("router.get('/brand-options'");
  const end = src.indexOf('router.', start + 10);
  const handler = src.slice(start, end);

  test('three SELECTs reference pl. and three define it', () => {
    const refs = (handler.match(/\bpl\.[a-z_]+/g) || []).length;
    const defs = (handler.match(/\)\s*pl\s+ON\s+true/g) || []).length;
    // 4 columns x 4 paths: the three original query shapes plus the category
    // widening that answers "which other brands of this?".
    expect(refs).toBeGreaterThanOrEqual(16);
    expect(defs).toBe(4);
  });

  test('aisle never comes from the listing table', () => {
    // product_listings holds one listing per barcode, all 230 scraped at
    // retailer_store_id '100'. Its aisle matches Supercenter #100 on all 228
    // rows and disagrees with Neighborhood Market #2686 on 173 of 197, so
    // serving it would misdirect a #2686 shopper almost nine times in ten.
    // The storeId path uses the aisle observed at that store; the two paths
    // with no store return none, because an aisle without a store is a guess.
    expect(handler).not.toMatch(/\bpl\.aisle\b/);
    expect(handler).toContain('sp_store.aisle_number AS aisle');
    expect((handler.match(/NULL::varchar AS aisle/g) || []).length).toBe(2);
  });

  test('the lateral is bounded to one listing row per product', () => {
    const laterals = handler.split(/FROM product_listings/).slice(1);
    expect(laterals.length).toBe(4);
    for (const l of laterals) {
      expect(l.slice(0, 200)).toMatch(/LIMIT 1/);
      expect(l.slice(0, 200)).toMatch(/ORDER BY observed_date DESC/);
    }
  });
});
