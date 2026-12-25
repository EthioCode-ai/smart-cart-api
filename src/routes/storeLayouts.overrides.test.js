// src/routes/storeLayouts.overrides.test.js
// ============================================================
// THE OPERATOR'S FLOOR PLAN, REACHING A SHOPPER.
//
// store_layout_overrides existed and NOTHING READ IT. Its own migration
// says it is "a separate table so walk re-assembly can't revert admin
// placements" - but the only file that ever queried it was the admin
// editor. Every floor plan an operator drew was saved, shown back to that
// operator, and never seen by anybody else. The editor was a closed loop.
//
// What these protect:
//
//   1. An override WINS. That is the point of the table: staff who have
//      corrected a layout must not be outvoted by the taps that produced
//      the wrong one.
//   2. It applies to EVERY FACE OF THE BAY. The client picks between the
//      two faces of a corridor by placedBy - "the face more people placed
//      wins" - so an override on one face only would let a walked sibling
//      with a higher count drag the corridor back.
//   3. `hidden` actually hides. A shop with no Deli should not have one
//      drawn because the format usually does.
//   4. Nothing is invented. With no overrides the response is unchanged.
// ============================================================
jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));

// The route is authenticated; these tests are about the merge, not the gate.
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'u1' }; next(); },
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

/**
 * The route runs a sequence of queries. Rather than depend on their exact
 * order, answer by matching the SQL - which also keeps these tests readable
 * when a query is added elsewhere in the handler.
 */
function mockRoute({ overrides = [], assembled = {}, aisles = [], entrances = [] }) {
  query.mockImplementation((sql) => {
    const t = String(sql).replace(/\s+/g, ' ');
    if (/FROM stores WHERE id/.test(t)) {
      return Promise.resolve({ rows: [{ id: STORE, name: 'Test', google_place_id: null, format_key: 'supercentre' }] });
    }
    if (/FROM store_layout_overrides/.test(t)) return Promise.resolve({ rows: overrides });
    if (/FROM store_layout WHERE/.test(t)) return Promise.resolve({ rows: [assembled] });
    if (/FROM store_entrances/.test(t)) return Promise.resolve({ rows: entrances });
    if (/FROM store_aisles/.test(t)) return Promise.resolve({ rows: aisles });
    if (/count\(|COUNT\(/.test(t)) {
      return Promise.resolve({
        rows: [{
          total_aisles: aisles.length, mapped_aisles: 0, total_departments: 0,
          total_contributions: 0, unique_contributors: 0, avg_confidence: '0',
        }],
      });
    }
    return Promise.resolve({ rows: [] });
  });
}

function get() {
  return new Promise((resolve, reject) => {
    const a = express();
    a.use(express.json());
    a.use('/api/store-layouts', require('./storeLayouts'));
    const server = a.listen(0, () => {
      const { port } = server.address();
      http.get({ host: '127.0.0.1', port, path: `/api/store-layouts/${STORE}` }, (res) => {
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

// Shaped as the route's own SELECT returns it: it groups by aisle_id, so a
// fixture without one collapses every aisle into a single undefined key.
const aisleRow = (n) => ({
  aisle_id: `id-${n}`, aisle_number: n, aisle_label: null,
  position_index: null, aisle_confidence: 90, aisle_verified: 1,
  dept_id: null, department_name: null, dept_confidence: null,
  product_id: null, product_category: null, product_subcategory: null,
});
const override = (o) => ({
  kind: 'aisle', ref: 'A1|A2', x: 0.8, y: 0.2, orientation: 'vertical',
  size: 1.4, label_turn: null, label: null, hidden: false, ...o,
});

beforeEach(() => { jest.clearAllMocks(); });

describe('an operator placement reaches the app', () => {
  test('it overrides what the walk assembled', async () => {
    mockRoute({
      aisles: [aisleRow('A1'), aisleRow('A2')],
      // The walk put this corridor on the left.
      assembled: { aisles: [{ aisle_number: 'A1', x: 0.1, y: 0.1, orientation: 'vertical', placedBy: 7 }], sections: [], points_of_interest: [] },
      overrides: [override({ x: 0.8, y: 0.2 })],
    });
    const { status, body } = await get();
    expect(status).toBe(200);
    const a1 = body.layout.aisles.find((a) => a.aisleNumber === 'A1');
    expect(a1.x).toBeCloseTo(0.8);
    expect(a1.y).toBeCloseTo(0.2);
    expect(a1.source).toBe('admin');
  });

  test('it beats a walk no matter how many people made it', async () => {
    mockRoute({
      aisles: [aisleRow('A1')],
      assembled: { aisles: [{ aisle_number: 'A1', x: 0.1, y: 0.1, placedBy: 999 }], sections: [], points_of_interest: [] },
      overrides: [override({ ref: 'A1', x: 0.5, y: 0.5 })],
    });
    const { body } = await get();
    const a1 = body.layout.aisles.find((a) => a.aisleNumber === 'A1');
    expect(a1.x).toBeCloseTo(0.5);
    expect(a1.placedBy).toBeGreaterThan(999);
  });

  test('BOTH faces of the bay move, not just the one named', async () => {
    // The whole reason this matters: the client picks a winner between the
    // faces by placedBy. If A2 kept its walked placement it would win and
    // put the corridor back.
    mockRoute({
      aisles: [aisleRow('A1'), aisleRow('A2')],
      assembled: {
        aisles: [
          { aisle_number: 'A1', x: 0.1, y: 0.1, placedBy: 1 },
          { aisle_number: 'A2', x: 0.1, y: 0.1, placedBy: 50 },
        ],
        sections: [], points_of_interest: [],
      },
      overrides: [override({ ref: 'A1|A2', x: 0.8, y: 0.2 })],
    });
    const { body } = await get();
    const a1 = body.layout.aisles.find((a) => a.aisleNumber === 'A1');
    const a2 = body.layout.aisles.find((a) => a.aisleNumber === 'A2');
    expect(a1.x).toBeCloseTo(0.8);
    expect(a2.x).toBeCloseTo(0.8);
    expect(a1.y).toBeCloseTo(a2.y);
  });

  test('a landmark placement comes through', async () => {
    mockRoute({
      aisles: [],
      assembled: { aisles: [], sections: [], points_of_interest: [] },
      entrances: [{ id: 'e1', entrance_type: 'carts', verified_count: 0 }],
      overrides: [override({ kind: 'landmark', ref: 'carts', x: 0.3, y: 0.9 })],
    });
    const { body } = await get();
    const carts = body.layout.entrances.find((e) => e.type === 'carts');
    expect(carts.x).toBeCloseTo(0.3);
    expect(carts.source).toBe('admin');
  });

  test('a zone placement replaces the assembled one', async () => {
    mockRoute({
      aisles: [],
      assembled: { aisles: [], sections: [{ zone_key: 'produce', kind: 'zone', x: 0.1, y: 0.1 }], points_of_interest: [] },
      overrides: [override({ kind: 'zone', ref: 'produce', x: 0.6, y: 0.4, label: 'Fresh Produce' })],
    });
    const { body } = await get();
    const z = body.layout.zones.find((x) => x.zone_key === 'produce');
    expect(z.x).toBeCloseTo(0.6);
    expect(z.label).toBe('Fresh Produce');
    expect(z.source).toBe('admin');
  });

  test('a zone the assembly never produced is still sent', async () => {
    mockRoute({
      aisles: [],
      assembled: { aisles: [], sections: [], points_of_interest: [] },
      overrides: [override({ kind: 'zone', ref: 'florist', x: 0.2, y: 0.2 })],
    });
    const { body } = await get();
    expect(body.layout.zones.map((z) => z.zone_key)).toContain('florist');
  });
});

describe('hidden means hidden', () => {
  test('a hidden zone is not sent at all', async () => {
    mockRoute({
      aisles: [],
      assembled: { aisles: [], sections: [{ zone_key: 'deli', kind: 'zone', x: 0.1, y: 0.1 }], points_of_interest: [] },
      overrides: [override({ kind: 'zone', ref: 'deli', hidden: true, x: null, y: null })],
    });
    const { body } = await get();
    expect(body.layout.zones.map((z) => z.zone_key)).not.toContain('deli');
  });

  test('hiding a bay hides both of its faces', async () => {
    mockRoute({
      aisles: [aisleRow('A1'), aisleRow('A2'), aisleRow('A3')],
      assembled: { aisles: [], sections: [], points_of_interest: [] },
      overrides: [override({ ref: 'A1|A2', hidden: true, x: null, y: null })],
    });
    const { body } = await get();
    const numbers = body.layout.aisles.map((a) => a.aisleNumber);
    expect(numbers).not.toContain('A1');
    expect(numbers).not.toContain('A2');
    expect(numbers).toContain('A3');          // untouched
  });

  test('a hidden landmark is not sent', async () => {
    mockRoute({
      aisles: [],
      assembled: { aisles: [], sections: [], points_of_interest: [] },
      entrances: [{ id: 'e1', entrance_type: 'bank', verified_count: 0 }],
      overrides: [override({ kind: 'landmark', ref: 'bank', hidden: true, x: null, y: null })],
    });
    const { body } = await get();
    expect(body.layout.entrances.map((e) => e.type)).not.toContain('bank');
  });
});

describe('nothing is invented', () => {
  test('with no overrides the walk placement is returned untouched', async () => {
    mockRoute({
      aisles: [aisleRow('A1')],
      assembled: { aisles: [{ aisle_number: 'A1', x: 0.1, y: 0.2, orientation: 'vertical', placedBy: 3 }], sections: [], points_of_interest: [] },
      overrides: [],
    });
    const { body } = await get();
    const a1 = body.layout.aisles.find((a) => a.aisleNumber === 'A1');
    expect(a1.x).toBeCloseTo(0.1);
    expect(a1.placedBy).toBe(3);
    expect(a1.source).toBeUndefined();
  });

  test('an override with no coordinates does not blank a real placement', async () => {
    mockRoute({
      aisles: [aisleRow('A1')],
      assembled: { aisles: [{ aisle_number: 'A1', x: 0.1, y: 0.2, placedBy: 3 }], sections: [], points_of_interest: [] },
      // A row that only carries a label, say.
      overrides: [override({ ref: 'A1', x: null, y: null, label: 'Cereal' })],
    });
    const { body } = await get();
    const a1 = body.layout.aisles.find((a) => a.aisleNumber === 'A1');
    expect(a1.x).toBeCloseTo(0.1);
  });

  test('landmark placements survive the query that used to drop them', async () => {
    // points_of_interest was read but never SELECTed, so every landmark a
    // contributor placed was silently discarded on the way to the app.
    mockRoute({
      aisles: [],
      assembled: {
        aisles: [], sections: [],
        points_of_interest: [{ entrance_type: 'restrooms', x: 0.4, y: 0.6, placedBy: 2 }],
      },
      entrances: [{ id: 'e1', entrance_type: 'restrooms', verified_count: 1 }],
      overrides: [],
    });
    const { body } = await get();
    const r = body.layout.entrances.find((e) => e.type === 'restrooms');
    expect(r.x).toBeCloseTo(0.4);
    expect(r.y).toBeCloseTo(0.6);
  });
});
