// src/routes/adminLayout.geometry.test.js
// ============================================================
// AN EXTENDABLE FLOOR, AND BOXES WITH TWO DIMENSIONS.
//
// Two things the editor could not say before, and the rules that keep
// them honest:
//
//   sizeAcross NULL IS "UNSET", NOT 1. A section used to scale both axes
//   together, so defaulting the new column to 1 would flatten every
//   section anybody has already sized. Null has to survive the round
//   trip, and the renderer falls back to the old rule.
//
//   THE FLOOR IS REFUSED, NOT CLAMPED. Placements are fractions of it, so
//   a floor nobody chose silently changes where every piece sits. A bad
//   value is a bug in the caller and should say so, exactly as an
//   out-of-range coordinate already does.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../services/adminAudit', () => ({ record: jest.fn().mockResolvedValue(null), diff: () => ({}) }));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'u1', email: 'a@b.c' }; next(); },
  optionalAuth: (req, _res, next) => { req.user = { id: 'u1' }; next(); },
  requireAdmin: (_req, _res, next) => next(),
  generateAccessToken: () => 'x',
  generateRefreshToken: () => 'x',
  verifyRefreshToken: () => ({}),
}));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');

const STORE = 'ffffffff-1111-2222-3333-444444444444';

function send(method, body) {
  return new Promise((resolve, reject) => {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { req.user = { id: 'u1', email: 'a@b.c' }; next(); });
    a.use('/api/admin/layout', require('./adminLayout'));
    const server = a.listen(0, () => {
      const { port } = server.address();
      const payload = body ? JSON.stringify(body) : null;
      const req = http.request({
        host: '127.0.0.1', port, path: `/api/admin/layout/${STORE}`, method,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
          : {},
      }, (res) => {
        let out = '';
        res.on('data', (d) => { out += d; });
        res.on('end', () => server.close(() => {
          let parsed = {};
          try { parsed = out ? JSON.parse(out) : {}; } catch { parsed = { raw: out }; }
          resolve({ status: res.statusCode, body: parsed });
        }));
      });
      req.on('error', (e) => server.close(() => reject(e)));
      req.end(payload);
    });
  });
}

/** Every UPDATE/INSERT the handler issued, as {sql, params}. */
const writes = () => query.mock.calls
  .map(([sql, params]) => ({ sql: String(sql).replace(/\s+/g, ' '), params }))
  .filter((c) => /INSERT|UPDATE/i.test(c.sql));

beforeEach(() => {
  jest.clearAllMocks();
  query.mockImplementation((sql) => {
    const t = String(sql).replace(/\s+/g, ' ');
    if (/FROM stores WHERE id/.test(t)) {
      return Promise.resolve({
        rows: [{ id: STORE, name: 'T', address: 'A', format_key: 'supercentre', floor_w: null, floor_h: null }],
        rowCount: 1,
      });
    }
    return Promise.resolve({ rows: [], rowCount: 0 });
  });
});

const item = (over = {}) => ({
  kind: 'zone', ref: 'produce', x: 0.5, y: 0.5, orientation: 'horizontal', size: 1.4, ...over,
});

describe('the floor travels with the placements', () => {
  test('a valid floor is written', async () => {
    const { status } = await send('PUT', { items: [item()], floor: { w: 1200, h: 800 } });
    expect(status).toBe(200);
    const w = writes().find((c) => /UPDATE stores SET floor_w/.test(c.sql));
    expect(w).toBeDefined();
    expect(w.params).toEqual([STORE, 1200, 800]);
  });

  test('it is rounded, not stored fractional', async () => {
    await send('PUT', { items: [], floor: { w: 1200.6, h: 799.2 } });
    const w = writes().find((c) => /UPDATE stores SET floor_w/.test(c.sql));
    expect(w.params).toEqual([STORE, 1201, 799]);
  });

  test('omitting the floor leaves it alone', async () => {
    await send('PUT', { items: [item()] });
    expect(writes().some((c) => /UPDATE stores SET floor_w/.test(c.sql))).toBe(false);
  });

  test('an out-of-range floor is REFUSED, not clamped', async () => {
    for (const floor of [{ w: 10, h: 800 }, { w: 1200, h: 99999 }, { w: 'wide', h: 800 }, { w: 1200 }]) {
      // eslint-disable-next-line no-await-in-loop
      const { status } = await send('PUT', { items: [], floor });
      expect(status).toBe(400);
    }
    expect(writes().some((c) => /UPDATE stores SET floor_w/.test(c.sql))).toBe(false);
  });

  test('a refused floor saves no placements either', async () => {
    // The two only mean anything together; half a save is worse than none.
    const { status } = await send('PUT', { items: [item()], floor: { w: 1, h: 1 } });
    expect(status).toBe(400);
    expect(writes().some((c) => /store_layout_overrides/.test(c.sql))).toBe(false);
  });

  test('the editor is told the floor on load', async () => {
    const { body } = await send('GET');
    expect(body.store).toHaveProperty('floor_w');
    expect(body.store).toHaveProperty('floor_h');
  });
});

describe('the second dimension', () => {
  test('sizeAcross is persisted', async () => {
    await send('PUT', { items: [item({ sizeAcross: 2.5 })] });
    const w = writes().find((c) => /store_layout_overrides/.test(c.sql));
    expect(w.params).toContain(2.5);
  });

  test('it is stored as NULL when unset, never as 1', async () => {
    // 1 would flatten a section that currently scales both ways.
    await send('PUT', { items: [item()] });
    const w = writes().find((c) => /store_layout_overrides/.test(c.sql));
    expect(w.params).toContain(null);
    expect(w.params).not.toContain(1);
  });

  test('a value outside 0.3..4 becomes null rather than being stored', async () => {
    for (const bad of [0, 0.1, 9, -2, 'big', null]) {
      jest.clearAllMocks();
      query.mockResolvedValue({ rows: [{ id: STORE, rowCount: 1 }], rowCount: 1 });
      // eslint-disable-next-line no-await-in-loop
      await send('PUT', { items: [item({ sizeAcross: bad })] });
      const w = writes().find((c) => /store_layout_overrides/.test(c.sql));
      if (w) expect(w.params[7]).toBeNull();     // the size_across slot
    }
  });

  test('the column is in the insert and in the conflict update', async () => {
    await send('PUT', { items: [item({ sizeAcross: 2 })] });
    const w = writes().find((c) => /store_layout_overrides/.test(c.sql));
    expect(w.sql).toMatch(/size_across/);
    expect(w.sql).toMatch(/size_across = EXCLUDED\.size_across/);
  });
});
