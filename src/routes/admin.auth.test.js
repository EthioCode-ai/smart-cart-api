// src/routes/admin.auth.test.js
// ============================================================
// THE GATE.
//
// This file's predecessor shipped with its own warning: "Auth: `authenticate`
// middleware only. Pre-launch this is fine because Avi is the sole operator
// and the only authenticated user. Before adding more users, GATE this with
// an `is_admin` column or role check." There are now 12 accounts, and those
// routes promote held prices into market_prices - the moat's write path.
//
// So these tests are about one question: can anybody who is not staff reach
// anything in here, by any route, in any failure mode.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../services/marketPriceWriter', () => ({ promotePending: jest.fn() }));

let mockCurrentUser = { id: 'user-1' };
jest.mock('../middleware/auth', () => {
  const actual = jest.requireActual('../middleware/auth');
  return {
    ...actual,
    authenticate: (req, _res, next) => {
      if (!mockCurrentUser) return _res.status(401).json({ error: 'Authentication required' });
      req.user = { ...mockCurrentUser };
      return next();
    },
  };
});

const fs = require('fs');
const path = require('path');
const express = require('express');
const http = require('http');
const { query } = require('../models/db');

const SOURCE = fs.readFileSync(path.join(__dirname, 'admin.js'), 'utf8');

function call(method, url, body) {
  const a = express();
  a.use(express.json());
  a.use('/api/admin', require('./admin'));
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

const ROUTES = [
  ['GET', '/api/admin/me'],
  ['GET', '/api/admin/screening/stats'],
  ['GET', '/api/admin/screening/queue'],
  ['POST', '/api/admin/screening/review'],
  ['POST', '/api/admin/screening/panel'],
  ['GET', '/api/admin/pending-prices'],
  ['POST', '/api/admin/pending-prices/abc/promote'],
  ['DELETE', '/api/admin/pending-prices/abc'],
];

beforeEach(() => { jest.clearAllMocks(); mockCurrentUser = { id: 'user-1' }; });

describe('nobody who is not staff gets in, by any route', () => {
  test.each(ROUTES)('%s %s is 403 for an ordinary account', async (method, url) => {
    query.mockResolvedValue({ rows: [{ role: 'user' }] });
    const r = await call(method, url, method === 'GET' ? undefined : {});
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('Not authorised');
  });

  test.each(ROUTES)('%s %s is 401 with no session', async (method, url) => {
    mockCurrentUser = null;
    const r = await call(method, url, method === 'GET' ? undefined : {});
    expect(r.status).toBe(401);
  });

  test('an account with no row at all is refused', async () => {
    query.mockResolvedValue({ rows: [] });
    expect((await call('GET', '/api/admin/screening/stats')).status).toBe(403);
  });

  test('a role the CHECK does not allow is still refused', async () => {
    query.mockResolvedValue({ rows: [{ role: 'superuser' }] });
    expect((await call('GET', '/api/admin/screening/stats')).status).toBe(403);
  });

  test('the refusal says nothing about what is behind it', async () => {
    query.mockResolvedValue({ rows: [{ role: 'user' }] });
    const r = await call('GET', '/api/admin/pending-prices');
    expect(JSON.stringify(r.body)).not.toMatch(/price|quarantine|market|admin/i);
  });
});

describe('the gate fails CLOSED', () => {
  test('a database failure during the role check is 503, never access', async () => {
    // Falling open here would hand the portal to everybody the moment the
    // database hiccuped.
    query.mockRejectedValue(new Error('connection terminated'));
    const r = await call('GET', '/api/admin/screening/queue');
    expect(r.status).toBe(503);
    expect(r.status).not.toBe(200);
  });
});

describe('the role comes from the database, not the token', () => {
  test('a token claiming admin does not grant it', async () => {
    // A token issued before a revocation must stop working on the next
    // request, not whenever it expires.
    mockCurrentUser = { id: 'user-1', role: 'admin' };
    query.mockResolvedValue({ rows: [{ role: 'user' }] });
    expect((await call('GET', '/api/admin/screening/stats')).status).toBe(403);
  });

  test('the role is looked up on EVERY request', async () => {
    query.mockResolvedValue({ rows: [{ role: 'admin' }] });
    await call('GET', '/api/admin/me');
    const roleLookups = query.mock.calls
      .filter(([sql]) => /SELECT role FROM users/i.test(sql));
    expect(roleLookups.length).toBe(1);
    expect(roleLookups[0][1]).toEqual(['user-1']);
  });
});

describe('the gate cannot be forgotten by a later route', () => {
  test('it is mounted router-wide, not per route', () => {
    expect(SOURCE).toMatch(/router\.use\(authenticate,\s*requireAdmin\)/);
  });

  test('no route re-declares its own looser auth', () => {
    // A `router.get('/x', authenticate, ...)` would still be gated by the
    // router-wide use, but it reads as if that line were the whole gate.
    const perRoute = SOURCE.match(/router\.(get|post|put|delete)\([^,]+,\s*authenticate\b/g) || [];
    expect(perRoute).toEqual([]);
  });
});

describe('an admin can work', () => {
  test('a staff account reaches the queue', async () => {
    query.mockResolvedValueOnce({ rows: [{ role: 'admin' }] });   // the gate
    query.mockResolvedValueOnce({ rows: [] });                    // the queue
    const r = await call('GET', '/api/admin/screening/queue');
    expect(r.status).toBe(200);
    expect(r.body.review).toBe('pending');
    expect(r.body.products).toEqual([]);
  });

  test('a review records the decision against the reviewer', async () => {
    query.mockResolvedValueOnce({ rows: [{ role: 'admin' }] });
    query.mockResolvedValueOnce({ rowCount: 2, rows: [{ id: 'f1' }, { id: 'f2' }] });
    const r = await call('POST', '/api/admin/screening/review', {
      ids: ['f1', 'f2'], decision: 'confirmed', note: 'checked the panel',
    });
    expect(r.status).toBe(200);
    const [, params] = query.mock.calls[1];
    expect(params[1]).toBe('confirmed');
    expect(params[2]).toBe('user-1');            // reviewer, from the session
    expect(params[3]).toBe('checked the panel');
  });

  test('a rejection does not delete the finding', async () => {
    query.mockResolvedValueOnce({ rows: [{ role: 'admin' }] });
    query.mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'f1', review: 'rejected' }] });
    await call('POST', '/api/admin/screening/review', { ids: ['f1'], decision: 'rejected' });
    const [sql] = query.mock.calls[1];
    expect(sql).toMatch(/UPDATE product_additives/i);
    expect(sql).not.toMatch(/DELETE/i);
  });

  test('a nonsense decision is refused before it reaches the database', async () => {
    query.mockResolvedValueOnce({ rows: [{ role: 'admin' }] });
    const r = await call('POST', '/api/admin/screening/review', { ids: ['f1'], decision: 'looks fine' });
    expect(r.status).toBe(400);
    expect(query).toHaveBeenCalledTimes(1);      // the gate only
  });

  test('an empty id list is refused rather than updating everything', async () => {
    query.mockResolvedValueOnce({ rows: [{ role: 'admin' }] });
    expect((await call('POST', '/api/admin/screening/review', { ids: [], decision: 'confirmed' })).status).toBe(400);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
