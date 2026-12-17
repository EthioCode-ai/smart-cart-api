// src/routes/batchPrice.key.test.js
// ============================================================
// POST /api/products/batch-price used to accept whatever the client sent as
// a barcode. That let Walmart shelf-tag short-links become primary keys: 303
// products keyed by a w-mt.co link, 32 names duplicated 2-7 times because
// every photo of a tag produced a new token.
//
// These tests pin the gate shut.
// ============================================================

jest.mock('../models/db', () => ({
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 1 }),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
  pool: { connect: jest.fn(), end: jest.fn() },
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
  optionalAuth: (req, _res, next) => { next(); },
}));
jest.mock('../services/marketPriceWriter', () => ({
  writeMarketPrice: jest.fn().mockResolvedValue({ decision: 'accept' }),
}));
jest.mock('../utils/priceValidator', () => ({
  validatePriceWrite: jest.fn(() => ({ decision: 'accept', reason: null })),
}));
jest.mock('../services/pointsService', () => ({ awardPoints: jest.fn(), POINT_VALUES: {} }));
jest.mock('../services/fraudDetector', () => ({ analyzeAndLog: jest.fn().mockResolvedValue(null) }));
jest.mock('../services/visionIntel', () => ({
  extractSearchIntel: jest.fn(() => ({})), scoreProductForSearch: jest.fn(() => 1), HARD_EXCLUDE: [],
}));
jest.mock('cloudinary', () => ({ v2: { config: jest.fn(), uploader: { upload: jest.fn() } } }));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const router = require('./products');

function post(body) {
  const app = express();
  app.use(express.json());
  app.use('/api/products', router);
  return new Promise((resolve, reject) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      const payload = JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, path: '/api/products/batch-price', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(payload);
      req.end();
    });
  });
}

const insertedKeys = () => query.mock.calls
  .filter((c) => /INSERT INTO products/i.test(c[0]))
  .map((c) => c[1][0]);

beforeEach(() => {
  query.mockReset();
  query.mockResolvedValue({ rows: [], rowCount: 1 });
});

describe('batch-price will not let a shelf-tag link become a product key', () => {
  test('a real barcode is stored as sent', async () => {
    await post({ products: [{ barcode: '036000291452', name: 'Campbell Soup', price: 2.49 }] });
    expect(insertedKeys()).toEqual(['036000291452']);
  });

  test('a w-mt.co link is replaced by a name-derived key', async () => {
    const { body } = await post({
      products: [{ barcode: 'w-mt.co/q/30dkCRA01c4J0-72EAH', name: 'AB SPAGHETTI 24OZ', price: 1.98 }],
    });
    const keys = insertedKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/^SCAN-[0-9a-f]{16}$/);
    expect(keys[0]).not.toContain('w-mt.co');
    // and the client is told what happened rather than it being silent
    expect(body.results[0].keySource).toBe('derived');
    expect(body.results[0].keyReason).toBe('url_not_barcode');
    expect(body.results[0].submittedBarcode).toBe('w-mt.co/q/30dkCRA01c4J0-72EAH');
  });

  test('THE FIX: two scans of one tag converge on a single key', async () => {
    // The exact failure that produced five "AB SPAGHETTI 24OZ" products.
    await post({
      products: [
        { barcode: 'w-mt.co/q/AAA111', name: 'AB SPAGHETTI 24OZ', price: 1.98 },
        { barcode: 'w-mt.co/q/BBB222', name: 'AB SPAGHETTI 24OZ', price: 3.32 },
      ],
    });
    const keys = insertedKeys();
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  test('different sizes stay different products', async () => {
    await post({
      products: [
        { barcode: 'w-mt.co/q/A', name: 'Great Value Purified Drinking Water, 16.9 fl oz, 24 Count', price: 3.97 },
        { barcode: 'w-mt.co/q/B', name: 'Great Value Purified Drinking Water, 16.9 fl oz Bottles, 40 Count Pack', price: 5.37 },
      ],
    });
    const keys = insertedKeys();
    expect(keys[0]).not.toBe(keys[1]);
  });

  test('no barcode and no usable name is rejected, not invented', async () => {
    const { body } = await post({ products: [{ barcode: 'w-mt.co/q/A', name: '', price: 1.00 }] });
    expect(insertedKeys()).toEqual([]);
    expect(body.results[0].products).toBe('rejected:url_not_barcode_and_no_usable_name');
  });

  test('a repeated-digit placeholder does not become a key', async () => {
    await post({ products: [{ barcode: '111111111111', name: 'Mystery Item', price: 1.0 }] });
    expect(insertedKeys()[0]).toMatch(/^SCAN-/);
  });

  test('a wrong-length numeric is replaced too', async () => {
    // 6119075 - seven digits, the real malformed key found in production.
    await post({ products: [{ barcode: '6119075', name: 'Winemakers Selection Reserve', price: 19.47 }] });
    expect(insertedKeys()[0]).toMatch(/^SCAN-/);
  });

  test('store_prices is written under the resolved key, not the submitted one', async () => {
    await post({
      storeId: 'store-1',
      products: [{ barcode: 'w-mt.co/q/AAA', name: 'AB SPAGHETTI 24OZ', price: 1.98 }],
    });
    const spCall = query.mock.calls.find((c) => /INSERT INTO store_prices/i.test(c[0]));
    expect(spCall[1][1]).toMatch(/^SCAN-/);
  });
});
