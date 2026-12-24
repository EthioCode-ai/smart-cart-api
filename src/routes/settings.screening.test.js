// src/routes/settings.screening.test.js
// ============================================================
// Two properties, both of which failed in ways no existing test could see.
//
// 1. The empty-array literal must be CAST. `COALESCE($3, '{}')` type-checks
//    fine in JavaScript and fails in Postgres with 42804: '{}' is inferred as
//    text and the column is text[]. Every unit test passed; the live endpoint
//    returned 500 on the first real save. A mocked db cannot catch that, so
//    the query text itself is asserted.
//
// 2. A partial body must never switch an alert off. The dietary section of
//    Settings does not know these fields exist, so an unconditional write
//    would reset somebody's alerts every time they edited their allergens -
//    and silently turning an alert OFF is the worst direction for a feature
//    about what is in people's food to fail in.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
}));

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { query } = require('../models/db');
require('./settings');

const SOURCE = fs.readFileSync(path.join(__dirname, 'settings.js'), 'utf8');

function send(method, url, body) {
  const a = express();
  a.use(express.json());
  a.use('/api/settings', require('./settings'));
  return new Promise((resolve, reject) => {
    const server = a.listen(0, () => {
      const { port } = server.address();
      const payload = body === undefined ? null : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, path: url, method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      if (payload) req.write(payload);
      req.end();
    });
  });
}

beforeEach(() => jest.clearAllMocks());

describe('the array literal is cast, because Postgres will not guess', () => {
  test("no bare COALESCE($n, '{}') survives anywhere in the file", () => {
    // The exact shape that produced 42804 in production.
    const bare = SOURCE.match(/COALESCE\(\$\d+,\s*'\{\}'\)/g) || [];
    expect(bare).toEqual([]);
  });

  test("every '{}' default is written as '{}'::text[]", () => {
    const literals = SOURCE.match(/'\{\}'(::text\[\])?/g) || [];
    expect(literals.length).toBeGreaterThan(0);
    expect(literals.filter((l) => l === "'{}'")).toEqual([]);
  });

  test('the needs parameter is cast on both branches of the upsert', () => {
    const casts = SOURCE.match(/\$\d+::text\[\]/g) || [];
    // Two statements write additive_needs, each referencing it twice:
    // once in VALUES and once in DO UPDATE.
    expect(casts.length).toBeGreaterThanOrEqual(4);
  });
});

describe('a partial body leaves the other switches alone', () => {
  test('sending only gmoAlerts passes NULL for the rest, so COALESCE keeps them', async () => {
    query.mockResolvedValue({ rows: [{
      additive_alerts: true, additive_needs: ['pku'], gmo_alerts: true,
    }] });
    await send('PUT', '/api/settings/screening', { gmoAlerts: true });
    const [, params] = query.mock.calls[0];
    // [userId, additiveAlerts, additiveNeeds, gmoAlerts]
    expect(params[1]).toBeNull();      // not false - null means "leave it"
    expect(params[2]).toBeNull();
    expect(params[3]).toBe(true);
  });

  test('an explicit false is sent as false, not swallowed as absent', async () => {
    query.mockResolvedValue({ rows: [{
      additive_alerts: false, additive_needs: [], gmo_alerts: false,
    }] });
    await send('PUT', '/api/settings/screening', { additiveAlerts: false });
    expect(query.mock.calls[0][1][1]).toBe(false);
  });

  test('an empty needs array clears them, rather than reading as absent', async () => {
    query.mockResolvedValue({ rows: [{
      additive_alerts: true, additive_needs: [], gmo_alerts: false,
    }] });
    await send('PUT', '/api/settings/screening', { additiveNeeds: [] });
    expect(query.mock.calls[0][1][2]).toEqual([]);
  });
});

describe('only the dictionary\u2019s own tiers can be opted into', () => {
  test('an unknown need is refused with the valid list', async () => {
    const r = await send('PUT', '/api/settings/screening', { additiveNeeds: ['make_me_healthy'] });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/pku, sensitivity, renal_context, tolerance/);
    expect(query).not.toHaveBeenCalled();
  });

  test('a non-array is refused', async () => {
    const r = await send('PUT', '/api/settings/screening', { additiveNeeds: 'pku' });
    expect(r.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  test('GET reports the available tiers so the app holds no copy of them', async () => {
    query.mockResolvedValue({ rows: [] });
    const r = await send('GET', '/api/settings/screening');
    expect(r.body.availableNeeds).toEqual(['pku', 'sensitivity', 'renal_context', 'tolerance']);
    // A brand-new account has everything off.
    expect(r.body.additiveAlerts).toBe(false);
    expect(r.body.gmoAlerts).toBe(false);
    expect(r.body.additiveNeeds).toEqual([]);
  });
});
