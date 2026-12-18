// src/routes/ai.crossRef.test.js
// ============================================================
// POST /api/ai/generate-list must carry the identity of the product it
// matched, not only its brand and price.
//
// WHY THIS EXISTS
// ---------------
// crossRefPrices name-matches every AI suggestion against the catalogue so
// it can show a real price. It selected p.barcode and p.image_url, used the
// barcode to look up a market price, copied brand and price onto the item -
// and then dropped both. The result was a list item that looks like a real
// product and holds no key to one: no detail screen, no photo, and Compare
// Prices answering "no scanned products to compare".
//
// By 2026-12-18 that had produced 356 barcode-less items out of 368.
// These tests pin the carry-through so it cannot regress silently.
// ============================================================

const SUGGESTIONS = [
  { item: 'olive oil', category: 'pantry', reason: 'staple', price: 9.99 },
  { item: 'unobtainium', category: 'pantry', reason: 'nope', price: 1.0 },
];

jest.mock('openai', () => {
  return class FakeOpenAI {
    constructor() {
      this.chat = {
        completions: {
          create: async () => ({
            choices: [{
              message: {
                content: JSON.stringify({ mode: 'shopping_list', suggestions: SUGGESTIONS }),
              },
            }],
          }),
        },
      };
    }
  };
});

jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
  optionalAuth: (req, _res, next) => { next(); },
}));
jest.mock('../services/predictionService', () => ({}));
jest.mock('../services/recipeImageCache', () => ({
  getCachedImage: jest.fn(() => Promise.resolve(null)),
  cacheImage: jest.fn(() => Promise.resolve()),
}));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const router = require('./ai');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/ai', router);
  return a;
}

// Same hand-rolled helper the other route tests use - the project has no
// supertest and this change is not the place to add a dependency.
function post(appInst, path, payload) {
  return new Promise((resolve, reject) => {
    const server = appInst.listen(0, () => {
      const { port } = server.address();
      const body = JSON.stringify(payload || {});
      const req = http.request({
        host: '127.0.0.1', port, path, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(body);
      req.end();
    });
  });
}

// Route db.query by the SQL it is given: settings lookup, then the
// catalogue name-match. Anything else returns empty.
function wireDb({ match }) {
  query.mockImplementation(async (sql) => {
    if (/user_settings/i.test(sql)) {
      return { rows: [{ dietary_restrictions: [], allergens: [] }] };
    }
    if (/FROM products/i.test(sql)) {
      return { rows: match ? [match] : [] };
    }
    return { rows: [] };
  });
}

const OLIVE_OIL = {
  barcode: 'SCAN-8159a229e2bbaa9f',
  name: 'Bertolli Olive Oil Extra Light Taste',
  brand: 'Bertolli',
  price: '18.97',
  image_url: 'https://res.cloudinary.com/dvr6ctx7y/image/upload/olive.jpg',
};

beforeEach(() => jest.clearAllMocks());

describe('generate-list carries matched product identity', () => {
  test('attaches the matched product barcode to the suggestion', async () => {
    wireDb({ match: OLIVE_OIL });
    const res = await post(app(), '/api/ai/generate-list', { prompt: 'olive oil' });

    expect(res.status).toBe(200);
    const s = res.body.suggestions || [];
    expect(s.length).toBeGreaterThan(0);
    expect(s[0].barcode).toBe(OLIVE_OIL.barcode);
  });

  test('attaches the matched product image so the row can show a photo', async () => {
    wireDb({ match: OLIVE_OIL });
    const res = await post(app(), '/api/ai/generate-list', { prompt: 'olive oil' });

    expect(res.body.suggestions[0].imageUrl).toBe(OLIVE_OIL.image_url);
  });

  test('still copies brand and price, as it always did', async () => {
    wireDb({ match: OLIVE_OIL });
    const res = await post(app(), '/api/ai/generate-list', { prompt: 'olive oil' });

    expect(res.body.suggestions[0].brand).toBe('Bertolli');
    expect(res.body.suggestions[0].price).toBe(18.97);
    expect(res.body.suggestions[0].priceSource).toBe('database');
  });

  test('leaves barcode unset when nothing in the catalogue matches', async () => {
    wireDb({ match: null });
    const res = await post(app(), '/api/ai/generate-list', { prompt: 'unobtainium' });

    for (const s of res.body.suggestions || []) {
      expect(s.barcode).toBeUndefined();
      expect(s.imageUrl).toBeUndefined();
    }
  });

  test('a product with no image does not invent one', async () => {
    wireDb({ match: { ...OLIVE_OIL, image_url: null } });
    const res = await post(app(), '/api/ai/generate-list', { prompt: 'olive oil' });

    expect(res.body.suggestions[0].barcode).toBe(OLIVE_OIL.barcode);
    expect(res.body.suggestions[0].imageUrl).toBeUndefined();
  });

  test('a barcode is never a URL - it must survive isUsableBarcode', async () => {
    const { isUsableBarcode } = require('../utils/barcodeKey');
    wireDb({ match: OLIVE_OIL });
    const res = await post(app(), '/api/ai/generate-list', { prompt: 'olive oil' });

    expect(isUsableBarcode(res.body.suggestions[0].barcode)).toBe(true);
  });
});
