// src/routes/adminCatalogue.js
// ============================================================
// THE CATALOGUE, FOR SOMEBODY RUNNING THE BUSINESS.
//
// Mounted inside admin.js, which means it is already behind
// authenticate + requireAdmin. It does NOT mount its own gate - one gate,
// in one place, is the point of mounting it router-wide there.
//
// WHY THIS FILE DELIBERATELY DOES NOT FILTER is_age_restricted
// Every user-facing read of `products` carries that guard and a test audits
// for it. This file is the exception and is registered as staff-only in that
// test: an operator managing the catalogue has to SEE the age-restricted
// rows - finding the ones that are wrongly flagged, or wrongly not, is the
// job. Hiding them from the tool that fixes them would be absurd.
//
// WHY THE WORKLISTS ARE HERE
// The defects we keep finding by hand - wines nobody flagged, shelf-tag URLs
// used as barcodes, 1300-odd labels never read - are queries somebody has to
// remember to run. As endpoints they become a list that is either empty or
// not, which is the difference between knowing and hoping.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const audit = require('../services/adminAudit');

const router = express.Router();

// Columns an operator may change, and how each is validated. Anything not
// listed here cannot be written through this endpoint at all - an allowlist
// rather than a blocklist, so a new column is safe by default.
const EDITABLE = {
  name: (v) => (typeof v === 'string' && v.trim() ? v.trim() : null),
  brand: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  category: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  subcategory: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  department: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  image_url: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  is_age_restricted: (v) => (typeof v === 'boolean' ? v : undefined),
  allergens: (v) => (Array.isArray(v) ? v.map(String) : undefined),
  ingredients_text: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
};

// ── GET /api/admin/catalogue ────────────────────────────────
// Search and page the catalogue. `q` matches name, brand or barcode.
router.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
    const restricted = req.query.ageRestricted;       // '1' | '0' | undefined
    const screen = req.query.screenStatus;            // 'read' | 'unread'

    const where = [];
    const params = [];
    if (q) {
      params.push(`%${q}%`);
      where.push(`(p.name ILIKE $${params.length} OR p.brand ILIKE $${params.length}
                   OR p.barcode ILIKE $${params.length})`);
    }
    if (restricted === '1' || restricted === '0') {
      params.push(restricted === '1');
      where.push(`p.is_age_restricted = $${params.length}`);
    }
    if (screen === 'read' || screen === 'unread') {
      params.push(screen);
      where.push(`p.additive_screen_status = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const rows = await query(
      `SELECT p.barcode, p.name, p.brand, p.category, p.subcategory, p.department,
              p.image_url, p.is_age_restricted, p.allergens,
              p.additive_screen_status, p.gmo_status, p.updated_at,
              (SELECT count(*)::int FROM product_additives pa
                WHERE pa.barcode = p.barcode AND pa.screen <> 'inventory') AS findings,
              (SELECT count(*)::int FROM store_prices sp WHERE sp.barcode = p.barcode) AS price_count
         FROM products p
         ${clause}
        ORDER BY p.name
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const total = await query(`SELECT count(*)::int n FROM products p ${clause}`, params);

    successResponse(res, {
      total: total.rows[0].n, limit, offset, products: rows.rows,
    });
  } catch (error) {
    console.error('Admin catalogue list error:', error);
    errorResponse(res, 500, 'Failed to load the catalogue');
  }
});

// ── GET /api/admin/catalogue/worklists ──────────────────────
// The defects worth chasing, as counts. Each one is a query somebody would
// otherwise have to remember.
router.get('/worklists', async (_req, res) => {
  try {
    const [unread, noImage, noCategory, shelfTag, restricted, noPrice] = await Promise.all([
      query(`SELECT count(*)::int n FROM products WHERE additive_screen_status = 'unread'`),
      query(`SELECT count(*)::int n FROM products WHERE image_url IS NULL OR btrim(image_url) = ''`),
      query(`SELECT count(*)::int n FROM products
              WHERE category IS NULL OR btrim(category) = '' OR category = 'Other'`),
      // Shelf-tag short links used as a product key. Every photo of the same
      // tag mints a different token, so one product becomes many.
      query(`SELECT count(*)::int n FROM products WHERE barcode ~* '(^https?:|w-mt\\.co|/q/)'`),
      query(`SELECT count(*)::int n FROM products WHERE is_age_restricted`),
      query(`SELECT count(*)::int n FROM products p
              WHERE NOT EXISTS (SELECT 1 FROM store_prices sp WHERE sp.barcode = p.barcode)`),
    ]);
    successResponse(res, {
      labelsUnread: unread.rows[0].n,
      missingImage: noImage.rows[0].n,
      missingCategory: noCategory.rows[0].n,
      barcodeLooksLikeUrl: shelfTag.rows[0].n,
      ageRestricted: restricted.rows[0].n,
      noPriceAnywhere: noPrice.rows[0].n,
    });
  } catch (error) {
    console.error('Admin worklists error:', error);
    errorResponse(res, 500, 'Failed to load the worklists');
  }
});

// ── GET /api/admin/catalogue/:barcode ───────────────────────
router.get('/:barcode', async (req, res) => {
  try {
    const r = await query('SELECT * FROM products WHERE barcode = $1', [req.params.barcode]);
    if (!r.rowCount) return errorResponse(res, 404, 'Product not found');

    const [findings, prices, history] = await Promise.all([
      query(`SELECT pa.matched_alias, pa.screen, pa.review, a.name, a.source
               FROM product_additives pa JOIN additives a ON a.id = pa.additive_id
              WHERE pa.barcode = $1 ORDER BY a.name`, [req.params.barcode]),
      query(`SELECT sp.store_id, s.name AS store_name, sp.price, sp.aisle_number, sp.updated_at
               FROM store_prices sp LEFT JOIN stores s ON s.id = sp.store_id
              WHERE sp.barcode = $1 ORDER BY sp.updated_at DESC LIMIT 20`, [req.params.barcode]),
      // Tolerates the table not existing yet. SQL ships before backend by
      // convention here, but a product page that 500s because an optional
      // history table has not been created is a worse failure than a page
      // with no history on it - and it would make the deploy order a thing
      // somebody has to remember rather than a thing that cannot bite.
      query(`SELECT actor_email, action, before, after, note, created_at
               FROM admin_audit WHERE target_type = 'product' AND target_id = $1
              ORDER BY created_at DESC LIMIT 20`, [req.params.barcode])
        .catch((e) => {
          if (e.code !== '42P01') throw e;      // 42P01 = undefined_table
          console.warn('[admin] admin_audit does not exist yet; migration pending');
          return { rows: [] };
        }),
    ]);

    successResponse(res, {
      product: r.rows[0],
      findings: findings.rows,
      prices: prices.rows,
      // What the console itself has done to this row, so an operator is not
      // the last to know why it looks the way it does.
      auditTrail: history.rows,
    });
  } catch (error) {
    console.error('Admin product error:', error);
    errorResponse(res, 500, 'Failed to load the product');
  }
});

// ── PATCH /api/admin/catalogue/:barcode ─────────────────────
router.patch('/:barcode', async (req, res) => {
  try {
    const before = await query('SELECT * FROM products WHERE barcode = $1', [req.params.barcode]);
    if (!before.rowCount) return errorResponse(res, 404, 'Product not found');

    const sets = [];
    const params = [req.params.barcode];
    for (const [col, validate] of Object.entries(EDITABLE)) {
      if (!(col in req.body)) continue;
      const v = validate(req.body[col]);
      if (v === undefined) return errorResponse(res, 400, `Invalid value for ${col}`);
      // `name` is the one field that cannot be emptied: a nameless product is
      // unfindable by anyone, including the person who broke it.
      if (col === 'name' && v === null) return errorResponse(res, 400, 'name cannot be empty');
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    }
    if (!sets.length) return errorResponse(res, 400, 'No editable fields in the request');

    const after = await query(
      `UPDATE products SET ${sets.join(', ')}, updated_at = now()
        WHERE barcode = $1 RETURNING *`,
      params,
    );

    await audit.record(req, {
      action: 'product.update',
      targetType: 'product',
      targetId: req.params.barcode,
      before: before.rows[0],
      after: after.rows[0],
      note: typeof req.body.note === 'string' ? req.body.note : null,
    });

    successResponse(res, { product: after.rows[0] });
  } catch (error) {
    console.error('Admin product update error:', error);
    errorResponse(res, 500, 'Failed to update the product');
  }
});

// ── POST /api/admin/catalogue/age-restrict ──────────────────
// Flag or unflag by EXPLICIT barcode list. Never by pattern: a word-boundary
// search for alcohol returned 22 products of which all 22 were false
// positives - root beer, ginger ale, vodka sauce, beer-battered fish, wine
// glasses - and missed the three actual wines. A person reads the names; this
// applies their decision.
router.post('/age-restrict', async (req, res) => {
  try {
    const { barcodes, restricted, note } = req.body || {};
    if (!Array.isArray(barcodes) || !barcodes.length) {
      return errorResponse(res, 400, 'barcodes must be a non-empty array');
    }
    if (barcodes.length > 100) {
      return errorResponse(res, 400, 'Too many at once (max 100) — this hides products from every shopper');
    }
    if (typeof restricted !== 'boolean') {
      return errorResponse(res, 400, 'restricted must be true or false');
    }

    const before = await query(
      'SELECT barcode, name, is_age_restricted FROM products WHERE barcode = ANY($1)',
      [barcodes],
    );
    const r = await query(
      `UPDATE products SET is_age_restricted = $2, updated_at = now()
        WHERE barcode = ANY($1) RETURNING barcode, name, is_age_restricted`,
      [barcodes, restricted],
    );

    for (const row of r.rows) {
      const was = before.rows.find((b) => b.barcode === row.barcode);
      await audit.record(req, {
        action: 'product.age_restrict',
        targetType: 'product',
        targetId: row.barcode,
        before: { is_age_restricted: was?.is_age_restricted, name: was?.name },
        after: { is_age_restricted: row.is_age_restricted, name: row.name },
        note: typeof note === 'string' ? note : null,
      });
    }

    successResponse(res, { updated: r.rowCount, products: r.rows });
  } catch (error) {
    console.error('Admin age-restrict error:', error);
    errorResponse(res, 500, 'Failed to update');
  }
});

module.exports = router;
