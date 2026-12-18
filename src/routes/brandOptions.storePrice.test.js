// src/routes/brandOptions.storePrice.test.js
// ============================================================
// PRICES ARE STORE SPECIFIC.
//
// brand-options can overlay market_prices, which is anchored by geography
// rather than by store and matches anything within 80.5 km. Bentonville's
// Neighborhood Market #2686 is 3.2 km from Supercenter #100 and prices
// differently, so an unconditional overlay replaces a shelf price observed
// at the store the caller asked about with one from a different store.
//
// Today every market price was written by the one Store 100 import, so all
// 259 overlapping rows agree to the cent and the defect is invisible.
// A second store is what makes them diverge - hence these tests.
// ============================================================

jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'u1' }; next(); },
  optionalAuth: (req, _res, next) => { next(); },
}));
jest.mock('../services/marketPriceWriter', () => ({ writeMarketPrice: jest.fn() }));
jest.mock('../services/pointsService', () => ({ awardPoints: jest.fn(), POINT_VALUES: { price_scan: 1 } }));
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

const BARCODE = 'WMT-10450115';
const base = {
  id: 'p1', name: 'Great Value, 2% Reduced Fat Milk, Gallon', brand: 'Great Value',
  category: 'Dairy', department: 'Dairy', subcategory: 'Milk', product_type: 'Milk',
  barcode: BARCODE, image_url: null, product_intel: null,
  regular_price: null, unit_price: null, unit_price_uom: null,
  product_unit_price: null, product_unit_price_uom: null,
  rating: null, review_count: null, aisle: null, snap_eligible: null, inventory_status: null,
};

// Store 100 sells it at 3.97. A Neighborhood Market 3.2 km away sells it at
// 4.64 and that observation is what sits in market_prices.
const STORE_PRICE = '3.97';
const MARKET_PRICE = '4.64';

function wire({ priceSource, price }) {
  query.mockImplementation(async (sql) => {
    if (/FROM market_prices/i.test(sql)) {
      return { rows: [{ barcode: BARCODE, price: MARKET_PRICE, unit_price: null, unit_price_uom: null, regular_price: null }] };
    }
    if (/FROM products/i.test(sql)) {
      return { rows: [{ ...base, price, price_source: priceSource }] };
    }
    return { rows: [] };
  });
}

const GEO = '&lat=36.3682396&lng=-94.2247621';
beforeEach(() => jest.clearAllMocks());

describe('a price observed at the requested store is never overwritten', () => {
  test('store price survives the market overlay', async () => {
    wire({ priceSource: 'store', price: STORE_PRICE });
    const r = await call(app(), `/api/products/brand-options?q=milk&storeId=s100${GEO}`);
    const o = r.body.options[0];
    expect(o.price).toBe(3.97);
    expect(o.priceSource).toBe('store');
  });

  test('another identifiable store beats a geographic aggregate too', async () => {
    wire({ priceSource: 'other_store', price: STORE_PRICE });
    const r = await call(app(), `/api/products/brand-options?q=milk${GEO}`);
    const o = r.body.options[0];
    expect(o.price).toBe(3.97);
    expect(o.priceSource).toBe('other_store');
  });
});

describe('the overlay still fills a genuine gap', () => {
  test('a catalogue-only price is improved by a nearby market price', async () => {
    wire({ priceSource: 'product', price: '9.99' });
    const r = await call(app(), `/api/products/brand-options?q=milk${GEO}`);
    const o = r.body.options[0];
    expect(o.price).toBe(4.64);
    expect(o.priceSource).toBe('market');
  });

  test('without coordinates nothing is overlaid at all', async () => {
    wire({ priceSource: 'product', price: '9.99' });
    const r = await call(app(), '/api/products/brand-options?q=milk');
    const o = r.body.options[0];
    expect(o.price).toBe(9.99);
    expect(o.priceSource).toBe('product');
  });
});

describe('the guard is in the source, not just the behaviour', () => {
  const fs = require('fs');
  const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, 'products.js'), 'utf8');

  test('the overlay is conditional on there being no store-observed price', () => {
    expect(src).toMatch(/fillsAGap\s*=\s*opt\.priceSource\s*===\s*'product'/);
    expect(src).toMatch(/if\s*\(mp\s*&&\s*fillsAGap\)/);
  });
});
