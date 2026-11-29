// src/routes/brandOptions.sql.test.js
// ============================================================
// Structural validation of the SQL that GET /api/products/brand-options
// emits. No DB required - db.query is a recorder that captures the
// query text, so we assert on the actual runtime string rather than
// on a hand-copied version of it.
//
// WHY THIS EXISTS
// ---------------
// brand-options builds its SQL as a template literal with two branches
// (storeId present / absent) plus a spliced-in category filter. A
// template string is invisible to any type-checker and to every existing
// test - 273 tests passed for 9 months while one branch emitted SQL that
// Postgres cannot parse (the `) sp_any ON true` LATERAL wrapper was
// deleted in ba04ac2, 2026-02-20, while the SELECT list kept referencing
// sp_any.*). The branch survived only because no caller passes storeId.
//
// These checks are deliberately grammar-light but defect-specific:
//   1. parens balance
//   2. no bare SELECT at paren-depth 0 inside the FROM clause
//      (a subquery must be parenthesised - this is the ba04ac2 defect)
//   3. every `alias.` referenced is actually defined
//   4. every $n placeholder has a corresponding param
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
jest.mock('../services/marketPriceWriter', () => ({ writeMarketPrice: jest.fn() }));
jest.mock('../services/pointsService', () => ({
  awardPoints: jest.fn(), POINT_VALUES: { price_scan: 1 },
}));
jest.mock('../services/fraudDetector', () => ({ analyzeAndLog: jest.fn(() => Promise.resolve()) }));
// Keep the real scorer, but stub the LLM call so no network/key is needed.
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
      const req = http.request({ host: '127.0.0.1', port, path: encodeURI(path), method: 'GET' }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode, body: JSON.parse(b || '{}') });
        });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end();
    });
  });
}

// ── Structural validators ───────────────────────────────────

function parenBalance(sql) {
  let depth = 0;
  let min = 0;
  for (const ch of sql) {
    if (ch === '(') depth += 1;
    else if (ch === ')') { depth -= 1; if (depth < min) min = depth; }
  }
  return { net: depth, wentNegative: min < 0 };
}

// Finds a SELECT keyword that sits at paren depth 0 *after* the statement's
// opening SELECT ... FROM. Any legitimate subquery is wrapped in parens, so
// a depth-0 SELECT inside the FROM clause means a missing wrapper.
function bareSelectInFromClause(sql) {
  const tokens = [...sql.matchAll(/\(|\)|\bSELECT\b|\bFROM\b/gi)];
  let depth = 0;
  let seenTopFrom = false;
  for (const t of tokens) {
    const tok = t[0].toUpperCase();
    if (tok === '(') { depth += 1; continue; }
    if (tok === ')') { depth -= 1; continue; }
    if (depth !== 0) continue;
    if (tok === 'FROM') { seenTopFrom = true; continue; }
    if (tok === 'SELECT' && seenTopFrom) {
      return { found: true, index: t.index };
    }
  }
  return { found: false };
}

function definedAliases(sql) {
  const found = new Set();
  // `FROM products p`, `JOIN store_prices sp_store`
  for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+(?:LATERAL\s+)?([a-z_][a-z0-9_]*)\s+(?:AS\s+)?([a-z_][a-z0-9_]*)/gi)) {
    const kw = m[2].toUpperCase();
    if (!['ON', 'WHERE', 'ORDER', 'GROUP', 'LIMIT', 'LEFT', 'JOIN', 'AND', 'OR'].includes(kw)) {
      found.add(m[2].toLowerCase());
    }
  }
  // `) sp ON true` — closing alias of a parenthesised subquery
  for (const m of sql.matchAll(/\)\s*(?:AS\s+)?([a-z_][a-z0-9_]*)\s+ON\b/gi)) {
    found.add(m[1].toLowerCase());
  }
  return found;
}

function referencedAliases(sql) {
  const found = new Set();
  for (const m of sql.matchAll(/\b([a-z_][a-z0-9_]*)\.[a-z_*]/gi)) {
    found.add(m[1].toLowerCase());
  }
  return found;
}

function maxPlaceholder(sql) {
  let max = 0;
  for (const m of sql.matchAll(/\$(\d+)/g)) max = Math.max(max, parseInt(m[1], 10));
  return max;
}

function assertStructurallyValid(label, sql, params) {
  const bal = parenBalance(sql);
  expect(`${label}: paren net=${bal.net} negative=${bal.wentNegative}`)
    .toBe(`${label}: paren net=0 negative=false`);

  const bare = bareSelectInFromClause(sql);
  if (bare.found) {
    const around = sql.slice(Math.max(0, bare.index - 160), bare.index + 200);
    throw new Error(
      `${label}: unparenthesised SELECT at depth 0 inside FROM clause ` +
      `(missing LEFT JOIN LATERAL ( ... ) wrapper).\n--- context ---\n${around}\n---------------`
    );
  }

  const defined = definedAliases(sql);
  const referenced = referencedAliases(sql);
  const undefinedRefs = [...referenced].filter(a => !defined.has(a));
  expect(`${label}: undefined aliases = ${JSON.stringify(undefinedRefs)}`)
    .toBe(`${label}: undefined aliases = []`);

  expect(maxPlaceholder(sql)).toBeLessThanOrEqual(params.length);
}

// ── Tests ───────────────────────────────────────────────────

beforeEach(() => {
  query.mockReset();
  // 3 rows so the <3 word-fallback path doesn't fire unless we want it.
  query.mockResolvedValue({
    rows: [
      { id: 1, name: 'A', brand: null, category: 'dairy', barcode: '1', image_url: null, price: '1.00', regular_price: null, unit_price: null, price_source: 'product', product_intel: null },
      { id: 2, name: 'B', brand: null, category: 'dairy', barcode: '2', image_url: null, price: '2.00', regular_price: null, unit_price: null, price_source: 'product', product_intel: null },
      { id: 3, name: 'C', brand: null, category: 'dairy', barcode: '3', image_url: null, price: '3.00', regular_price: null, unit_price: null, price_source: 'product', product_intel: null },
    ],
  });
});

describe('brand-options emitted SQL', () => {
  test('no-storeId branch is structurally valid', async () => {
    const { status } = await call(app(), '/api/products/brand-options?q=cheese');
    expect(status).toBe(200);
    const [sql, params] = query.mock.calls[0];
    assertStructurallyValid('no-storeId', sql, params);
  });

  test('no-storeId branch with category filter is structurally valid', async () => {
    const { status } = await call(app(), '/api/products/brand-options?q=cheese&category=dairy');
    expect(status).toBe(200);
    const [sql, params] = query.mock.calls[0];
    assertStructurallyValid('no-storeId+category', sql, params);
  });

  test('storeId branch is structurally valid', async () => {
    const { status } = await call(app(), '/api/products/brand-options?q=cheese&storeId=store-1');
    expect(status).toBe(200);
    const [sql, params] = query.mock.calls[0];
    assertStructurallyValid('storeId', sql, params);
  });

  test('storeId branch with category filter is structurally valid', async () => {
    const { status } = await call(app(), '/api/products/brand-options?q=cheese&storeId=store-1&category=dairy');
    expect(status).toBe(200);
    const [sql, params] = query.mock.calls[0];
    assertStructurallyValid('storeId+category', sql, params);
  });

  // ── Pre-migration behaviour ────────────────────────────────
  // visionIntelWorker.js:78 explicitly swallows 42703 (column missing) and
  // documents itself "pre-migration safe". The read path has no equivalent
  // guard, even though both brand-options branches SELECT p.product_intel.
  // This test pins the current behaviour so the asymmetry is visible.
  test('42703 (product_intel column missing) surfaces as a 500, not a degraded 200', async () => {
    query.mockReset();
    const colMissing = Object.assign(
      new Error('column p.product_intel does not exist'),
      { code: '42703' }
    );
    query.mockRejectedValue(colMissing);
    const { status, body } = await call(app(), '/api/products/brand-options?q=cheese');
    expect(status).toBe(500);
    expect(body.error).toBe('Failed to fetch brand options');
  });

  test('word-fallback branch is structurally valid', async () => {
    query.mockReset();
    query
      .mockResolvedValueOnce({ rows: [] })           // main query: too few rows
      .mockResolvedValueOnce({ rows: [] });          // word fallback
    const { status } = await call(app(), '/api/products/brand-options?q=parmesan cheese');
    expect(status).toBe(200);
    expect(query.mock.calls.length).toBeGreaterThanOrEqual(2);
    const [sql, params] = query.mock.calls[1];
    assertStructurallyValid('word-fallback', sql, params);
  });
});
