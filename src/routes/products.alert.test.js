// src/routes/products.alert.test.js
// ============================================================
// THE WARNING A SHOPPER GETS WHILE HOLDING THE PRODUCT.
//
// Adding an item to a list already returned a screening alert. Scanning
// one did not: POST /lookup deliberately carries no screening because of
// its under-two-seconds promise, so the scan result card said "Product
// Found" and nothing else. The shopper learned a product contained
// something they were avoiding only after adding it to the list.
//
// This endpoint is what the scanner calls once the card is on screen. The
// properties worth protecting:
//
//   1. Nothing switched on means NO WORK and no warning. Every account
//      starts that way, and an alert about someone's food is not ours to
//      switch on for them.
//   2. A failure is silent, not a 500. A scan must not break because a
//      warning could not be computed.
//   3. An unread label is never dressed up as a warning - it is reported
//      through screenStatus on the product page, not here.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../services/screeningService', () => ({
  alertForBarcode: jest.fn(),
  settingsFor: jest.fn(),
  screenBarcodes: jest.fn(),
  hasAlert: jest.fn(),
}));

let mockUser = null;
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = mockUser; next(); },
  optionalAuth: (req, _res, next) => { req.user = mockUser; next(); },
  requireAdmin: (_req, _res, next) => next(),
  generateAccessToken: () => 'x',
  generateRefreshToken: () => 'x',
  verifyRefreshToken: () => ({}),
}));

const express = require('express');
const http = require('http');
const screeningService = require('../services/screeningService');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/products', require('./products'));
  return a;
}

function get(path) {
  return new Promise((resolve, reject) => {
    const server = app().listen(0, () => {
      const { port } = server.address();
      http.get({ host: '127.0.0.1', port, path }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => server.close(() => {
          let parsed = null;
          try { parsed = JSON.parse(body); } catch { /* left null */ }
          resolve({ status: res.statusCode, body: parsed });
        }));
      }).on('error', (e) => server.close(() => reject(e)));
    });
  });
}

const FINDING = {
  barcode: 'B1',
  screenStatus: 'read',
  additives: [{ additiveId: 'bha', name: 'BHA', matched: 'BHA', screen: 'assessment' }],
  allergens: ['dairy'],
  gmo: null,
  alert: true,
};

beforeEach(() => { jest.clearAllMocks(); mockUser = { id: 'u1' }; });

describe('GET /:barcode/alert', () => {
  test('reports a finding the shopper asked to be warned about', async () => {
    screeningService.alertForBarcode.mockResolvedValue(FINDING);
    const { status, body } = await get('/api/products/B1/alert');
    expect(status).toBe(200);
    expect(body.alert).toMatchObject({ barcode: 'B1', allergens: ['dairy'], alert: true });
    expect(body.alert.additives[0].name).toBe('BHA');
  });

  test('the shopper and the barcode are what it asks about', async () => {
    screeningService.alertForBarcode.mockResolvedValue(null);
    await get('/api/products/012345678905/alert');
    expect(screeningService.alertForBarcode).toHaveBeenCalledWith('012345678905', 'u1');
  });

  test('nothing to report comes back as alert: null, not a 404', async () => {
    // One shape for the client to handle, on every scan.
    screeningService.alertForBarcode.mockResolvedValue(null);
    const { status, body } = await get('/api/products/B1/alert');
    expect(status).toBe(200);
    expect(body.alert).toBeNull();
  });

  test('a result with nothing switched on is not presented as an alert', async () => {
    // alert:false means the screen ran and found nothing FOR THIS SHOPPER.
    screeningService.alertForBarcode.mockResolvedValue({
      barcode: 'B1', screenStatus: 'read', additives: [], allergens: [], gmo: null, alert: false,
    });
    const { body } = await get('/api/products/B1/alert');
    expect(body.alert).toBeNull();
  });

  test('an unread label is not dressed up as a warning', async () => {
    screeningService.alertForBarcode.mockResolvedValue({
      barcode: 'B1', screenStatus: 'unread', additives: [], allergens: [], gmo: null, alert: false,
    });
    const { body } = await get('/api/products/B1/alert');
    expect(body.alert).toBeNull();
  });

  test('an anonymous scan answers without a 401', async () => {
    // optionalAuth: no account means no settings, so nothing is switched
    // on and there is nothing to say. A scan must not demand a login.
    mockUser = null;
    screeningService.alertForBarcode.mockResolvedValue(null);
    const { status, body } = await get('/api/products/B1/alert');
    expect(status).toBe(200);
    expect(body.alert).toBeNull();
    expect(screeningService.alertForBarcode).toHaveBeenCalledWith('B1', null);
  });

  test('a screening failure is silent, never a 500', async () => {
    // A scan must not break because a warning could not be computed. The
    // shopper is no worse off than before this endpoint existed.
    screeningService.alertForBarcode.mockRejectedValue(new Error('additives table is on fire'));
    const { status, body } = await get('/api/products/B1/alert');
    expect(status).toBe(200);
    expect(body.alert).toBeNull();
  });

  test('the failure message never reaches the caller', async () => {
    screeningService.alertForBarcode.mockRejectedValue(
      new Error('password authentication failed for user "scadmin"'),
    );
    const { body } = await get('/api/products/B1/alert');
    expect(JSON.stringify(body)).not.toMatch(/scadmin|password/i);
  });

  test('it does not shadow the detail route', async () => {
    // Both are two-segment paths under /:barcode. If /:barcode/alert were
    // matching /:barcode/detail, detail would start returning { alert }.
    screeningService.alertForBarcode.mockResolvedValue(null);
    const { body } = await get('/api/products/B1/alert');
    expect(body).toHaveProperty('alert');
    expect(body).not.toHaveProperty('product');
  });
});
