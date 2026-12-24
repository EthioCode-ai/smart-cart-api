// src/routes/lists.screening.test.js
// ============================================================
// Adding an item must NEVER fail because screening failed.
//
// The shopper asked to be told what is in their food. They did not ask for
// the app to refuse their shopping list when the watchlist lookup breaks, and
// a hit is label wording to review rather than a veto - so the item goes on
// the list either way and the finding travels alongside it.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../services/allergenOverrideService', () => ({ recordPurchaseSignal: jest.fn() }));
jest.mock('../services/screeningService', () => ({
  alertForBarcode: jest.fn(),
  settingsFor: jest.fn(),
  screenBarcodes: jest.fn(),
  hasAlert: jest.fn(() => false),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
}));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const screeningService = require('../services/screeningService');
const listsRouter = require('./lists');

function post(url, body) {
  const a = express();
  a.use(express.json());
  a.use('/api/lists', listsRouter);
  return new Promise((resolve, reject) => {
    const server = a.listen(0, () => {
      const { port } = server.address();
      const payload = JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, path: url, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.write(payload); req.end();
    });
  });
}

// list access → duplicate check (none) → INSERT RETURNING → version bump
function mockAdd() {
  query.mockResolvedValueOnce({ rows: [{ id: 'L1' }] });
  query.mockResolvedValue({ rows: [{
    id: 'IT1', name: 'Mountain Trail Mix', barcode: 'WMT-39205511',
    price: '6.98', quantity: 1, department: 'snacks', checked: false,
  }] });
}

beforeEach(() => { jest.clearAllMocks(); screeningService.hasAlert.mockReturnValue(false); });

test('a screening failure does not cost the shopper their item', async () => {
  mockAdd();
  screeningService.alertForBarcode.mockRejectedValue(new Error('additives table is on fire'));
  const r = await post('/api/lists/L1/items', { name: 'Mountain Trail Mix', barcode: 'WMT-39205511' });
  expect(r.status).toBe(201);
  expect(r.body.item.name).toBe('Mountain Trail Mix');
  expect(r.body.screening).toBeNull();
});

test('the finding comes back WITH the item, not instead of it', async () => {
  mockAdd();
  screeningService.alertForBarcode.mockResolvedValue({
    barcode: 'WMT-39205511',
    screenStatus: 'read',
    additives: [{ name: 'Red 40', matched: 'Red 40', screen: 'policy', source: 'https://www.fda.gov/x' }],
    allergens: [], gmo: null, alert: true,
  });
  const r = await post('/api/lists/L1/items', { name: 'Mountain Trail Mix', barcode: 'WMT-39205511' });
  expect(r.status).toBe(201);                       // added, not blocked
  expect(r.body.item.id).toBe('IT1');
  expect(r.body.screening.alert).toBe(true);
  expect(r.body.screening.additives[0].name).toBe('Red 40');
  expect(r.body.screening.additives[0].source).toMatch(/^https:\/\//);
});

test('nothing to say means null rather than an empty scare', async () => {
  mockAdd();
  screeningService.alertForBarcode.mockResolvedValue(null);
  const r = await post('/api/lists/L1/items', { name: 'Bananas' });
  expect(r.status).toBe(201);
  expect(r.body.screening).toBeNull();
});
