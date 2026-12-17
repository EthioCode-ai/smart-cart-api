// src/routes/stores.products.test.js
// ============================================================
// Tests for GET /api/stores/:id/products - the moat-consumption
// endpoint that surfaces in-store-scanned products for a store
// so the Browse-by-Store UI can read them into a shopping list.
//
// Avi-locked spec (2026-06-02):
//   - All scans at the store (no scanned_by filter)
//   - Voice/text excluded by construction (not in store_prices)
//   - Most-recent price per (store_id, barcode) UNIQUE row
//   - Pagination: limit default 50 / cap 200, offset 0+
//   - Search: optional ILIKE on product name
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

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const router = require('./stores');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/stores', router);
  return a;
}
function call(appInst, method, path) {
  return new Promise((resolve, reject) => {
    const server = appInst.listen(0, () => {
      const { port } = server.address();
      const req = http.request(
        { host: '127.0.0.1', port, path, method },
        (res) => {
          let b = '';
          res.on('data', (c) => (b += c));
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
        }
      );
      req.on('error', (e) => { server.close(); reject(e); });
      req.end();
    });
  });
}

beforeEach(() => query.mockReset());

describe('GET /api/stores/:id/products', () => {
  const STORE_ID = 'store-uuid-1';

  test('404 when store does not exist', async () => {
    query.mockResolvedValueOnce({ rows: [] }); // store lookup miss
    const { status, body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(status).toBe(404);
    expect(body.error).toBe('Store not found');
  });

  test('returns paginated products with default limit=50 offset=0', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart Supercenter' }] })
      .mockResolvedValueOnce({
        rows: [
          { barcode: '012345', name: 'Whole Milk', brand: 'Great Value', category: 'Milk & Cream',
            department: 'Dairy', subcategory: 'Milk', product_type: 'Milk',
            image_url: 'https://cdn/milk.jpg', price: '3.99', regular_price: '4.49',
            unit_price: '0.50', unit_price_uom: 'fl oz', price_uom: 'package',
            is_weight_based: false, aisle_number: '12', source: 'barcode',
            last_scanned_at: '2026-05-30T10:23:00Z', total_count: '2' },
          { barcode: '067890', name: 'Bread', brand: null, category: 'Bread',
            department: 'Bakery & Bread', subcategory: 'Wheat Bread', product_type: 'Wheat Bread',
            image_url: null, price: '2.49', regular_price: null,
            unit_price: null, unit_price_uom: null, price_uom: null,
            is_weight_based: null, aisle_number: '8', source: 'gpt_vision',
            last_scanned_at: '2026-05-28T14:11:00Z', total_count: '2' },
        ],
      });

    const { status, body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(status).toBe(200);
    expect(body.store).toEqual({ id: STORE_ID, name: 'Walmart Supercenter' });
    expect(body.products).toHaveLength(2);
    // Contract now carries the taxonomy and the unit a price is measured
    // in. unitPrice without unitPriceUom was unrenderable - the client was
    // hardcoding "/lb" onto values that were mostly per oz or fl oz.
    expect(body.products[0]).toEqual({
      barcode: '012345', name: 'Whole Milk', brand: 'Great Value', category: 'Milk & Cream',
      department: 'Dairy', subcategory: 'Milk', productType: 'Milk',
      imageUrl: 'https://cdn/milk.jpg', price: 3.99, regularPrice: 4.49,
      unitPrice: 0.50, unitPriceUom: 'fl oz', priceUom: 'package',
      isWeightBased: false, aisleNumber: '12', source: 'barcode',
      lastScannedAt: '2026-05-30T10:23:00Z',
    });
    // a missing uom must come back as null, never undefined or a guess
    expect(body.products[1].unitPriceUom).toBeNull();
    expect(body.products[1].isWeightBased).toBe(false);
    expect(body.products[1].imageUrl).toBeNull();
    expect(body.products[1].regularPrice).toBeNull();
    expect(body.total).toBe(2);
    expect(body.limit).toBe(50);
    expect(body.offset).toBe(0);
  });

  test('serves the precise unit price, not the cents-rounded store column', async () => {
    // store_prices.unit_price was numeric(10,2) and rounded a RATE to cents:
    // gallon milk's true 0.0250/fl oz was stored as 0.03, which renders as
    // 3.0c instead of 2.5c - 20% high. The catalogue column keeps four
    // places, so when both name the same unit the precise one must win.
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({
        rows: [{
          barcode: 'WMT-10450118', name: 'Great Value Whole Vitamin D Milk, Gallon',
          brand: 'Great Value', category: 'Milk & Cream', department: 'Dairy',
          subcategory: 'Milk', product_type: 'Milk', image_url: null,
          price: '3.12', regular_price: null,
          product_unit_price: '0.0250', product_unit_price_uom: 'fl oz',
          unit_price: '0.03', unit_price_uom: 'fl oz',
          price_uom: 'package', is_weight_based: false, aisle_number: 'A27',
          source: 'walmart_listing', last_scanned_at: '2026-12-15T00:00:00Z',
          total_count: '1',
        }],
      });

    const { body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(body.products[0].unitPrice).toBe(0.025);
    expect(body.products[0].unitPriceUom).toBe('fl oz');
  });

  test('keeps the observed store rate when the two columns name different units', async () => {
    // Not a rounding artefact - a different unit is a different measurement,
    // and converting it would invent data.
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({
        rows: [{
          barcode: 'WMT-1', name: 'Bananas', brand: null, category: 'Fruit',
          department: 'Fresh Produce', subcategory: 'Bananas', product_type: 'Bananas',
          image_url: null, price: '0.50', regular_price: null,
          product_unit_price: '0.0310', product_unit_price_uom: 'oz',
          unit_price: '0.50', unit_price_uom: 'lb',
          price_uom: 'lb', is_weight_based: true, aisle_number: 'A1',
          source: 'walk_scan', last_scanned_at: '2026-12-15T00:00:00Z',
          total_count: '1',
        }],
      });

    const { body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(body.products[0].unitPrice).toBe(0.5);
    expect(body.products[0].unitPriceUom).toBe('lb');
  });

  test('returns empty list with total=0 when no products scanned at store', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Empty Mart' }] })
      .mockResolvedValueOnce({ rows: [] });
    const { status, body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(status).toBe(200);
    expect(body.products).toEqual([]);
    expect(body.total).toBe(0);
  });

  test('honors limit and offset query params', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(app(), 'GET', `/api/stores/${STORE_ID}/products?limit=10&offset=20`);
    const productsCall = query.mock.calls[1];
    expect(productsCall[1][2]).toBe(10); // limit
    expect(productsCall[1][3]).toBe(20); // offset
  });

  test('caps limit at 200 to prevent runaway queries', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(app(), 'GET', `/api/stores/${STORE_ID}/products?limit=9999`);
    expect(query.mock.calls[1][1][2]).toBe(200);
  });

  test('clamps negative offset to 0', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(app(), 'GET', `/api/stores/${STORE_ID}/products?offset=-5`);
    expect(query.mock.calls[1][1][3]).toBe(0);
  });

  test('passes search query through as ILIKE parameter', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(app(), 'GET', `/api/stores/${STORE_ID}/products?q=milk`);
    expect(query.mock.calls[1][1][1]).toBe('milk');
  });

  test('treats empty search string as null (no filter)', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockResolvedValueOnce({ rows: [] });
    await call(app(), 'GET', `/api/stores/${STORE_ID}/products?q=`);
    expect(query.mock.calls[1][1][1]).toBeNull();
  });

  test('graceful-degrades to empty list when store_prices table missing (42P01)', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockRejectedValueOnce(Object.assign(new Error('relation does not exist'), { code: '42P01' }));
    const { status, body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(status).toBe(200);
    expect(body.products).toEqual([]);
    expect(body.total).toBe(0);
  });

  test('500s on unexpected DB error', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ id: STORE_ID, name: 'Walmart' }] })
      .mockRejectedValueOnce(new Error('connection lost'));
    const { status, body } = await call(app(), 'GET', `/api/stores/${STORE_ID}/products`);
    expect(status).toBe(500);
    expect(body.error).toBe('Failed to fetch store products');
  });
});
