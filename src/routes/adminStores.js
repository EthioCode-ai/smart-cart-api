// src/routes/adminStores.js
// ============================================================
// STORES AND WHAT WE ACTUALLY KNOW ABOUT THEM.
//
// Mounted inside admin.js, so already behind requireAdmin.
//
// THE NUMBER THAT MATTERS IS THE EMPTY ONE. There are 164 stores on record
// and 7 of them have a single price between them; 4 have any layout. A store
// list sorted alphabetically would bury that. Sorted by coverage, the first
// screen tells an operator the truth: this is a catalogue of places we know
// almost nothing about, and the four we do know are the business.
//
// Stores have no store number in this schema - identity is name plus
// address, which is why both are always shown together.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const audit = require('../services/adminAudit');

const router = express.Router();

// format_key drives which landmarks, zones and aisle conventions a store
// gets, so it is the one field here with real downstream consequences.
const EDITABLE = {
  name: (v) => (typeof v === 'string' && v.trim() ? v.trim() : null),
  address: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  chain: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  store_format: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
  format_key: (v) => (typeof v === 'string' ? v.trim() || null : undefined),
};

// ── GET /api/admin/stores ───────────────────────────────────
// Ordered by how much we know, not by name.
router.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const only = req.query.only;         // 'priced' | 'mapped' | 'empty'
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);

    const params = [];
    const where = [];
    if (q) {
      params.push(`%${q}%`);
      where.push(`(s.name ILIKE $${params.length} OR s.address ILIKE $${params.length}
                   OR s.chain ILIKE $${params.length})`);
    }
    if (only === 'priced') where.push('EXISTS (SELECT 1 FROM store_prices sp WHERE sp.store_id = s.id)');
    if (only === 'mapped') where.push('EXISTS (SELECT 1 FROM store_aisles sa WHERE sa.store_id = s.id)');
    if (only === 'empty') {
      where.push(`NOT EXISTS (SELECT 1 FROM store_prices sp WHERE sp.store_id = s.id)
                  AND NOT EXISTS (SELECT 1 FROM store_aisles sa WHERE sa.store_id = s.id)`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const rows = await query(
      `SELECT s.id, s.name, s.address, s.chain, s.store_format, s.format_key,
              s.latitude, s.longitude,
              (SELECT count(*)::int FROM store_prices sp WHERE sp.store_id = s.id) AS prices,
              (SELECT max(sp.updated_at) FROM store_prices sp WHERE sp.store_id = s.id) AS last_price_at,
              (SELECT count(*)::int FROM store_aisles sa WHERE sa.store_id = s.id) AS aisles,
              (SELECT count(*)::int FROM store_entrances se WHERE se.store_id = s.id) AS landmarks,
              (SELECT count(*)::int FROM layout_contributions lc WHERE lc.store_id = s.id) AS contributions
         FROM stores s
         ${clause}
        ORDER BY prices DESC, aisles DESC, s.name
        LIMIT ${limit}`,
      params,
    );

    const totals = await query(
      `SELECT count(*)::int total,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM store_prices sp WHERE sp.store_id = s.id))::int priced,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM store_aisles sa WHERE sa.store_id = s.id))::int mapped
         FROM stores s`,
    );

    successResponse(res, { stores: rows.rows, totals: totals.rows[0] });
  } catch (error) {
    console.error('Admin stores list error:', error);
    errorResponse(res, 500, 'Failed to load stores');
  }
});

// ── GET /api/admin/stores/:id ───────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const s = await query('SELECT * FROM stores WHERE id = $1', [req.params.id]);
    if (!s.rowCount) return errorResponse(res, 404, 'Store not found');

    const [prices, aisles, stale, contributions] = await Promise.all([
      query(
        `SELECT sp.barcode, p.name, p.brand, sp.price, sp.unit_price, sp.unit_price_uom,
                sp.aisle_number, sp.confidence, sp.source, sp.updated_at
           FROM store_prices sp LEFT JOIN products p ON p.barcode = sp.barcode
          WHERE sp.store_id = $1
          ORDER BY sp.updated_at DESC LIMIT 100`, [req.params.id]),
      query(
        `SELECT sa.aisle_number, sa.aisle_label, sa.aisle_side, sa.position_index,
                sa.confidence_score,
                (SELECT count(*)::int FROM store_prices sp
                  WHERE sp.store_id = sa.store_id AND sp.aisle_number = sa.aisle_number) AS items
           FROM store_aisles sa WHERE sa.store_id = $1
          ORDER BY sa.position_index NULLS LAST, sa.aisle_number`, [req.params.id]),
      // Prices nobody has confirmed in a long time. The moat is only worth
      // what its freshness is worth, so this is the number that decays.
      query(
        `SELECT count(*)::int n, min(updated_at) oldest
           FROM store_prices WHERE store_id = $1 AND updated_at < now() - interval '30 days'`,
        [req.params.id]),
      query(
        `SELECT lc.contribution_type, lc.status, count(*)::int n
           FROM layout_contributions lc WHERE lc.store_id = $1
          GROUP BY 1, 2 ORDER BY 3 DESC`, [req.params.id]),
    ]);

    successResponse(res, {
      store: s.rows[0],
      prices: prices.rows,
      aisles: aisles.rows,
      stale: stale.rows[0],
      contributions: contributions.rows,
    });
  } catch (error) {
    console.error('Admin store detail error:', error);
    errorResponse(res, 500, 'Failed to load the store');
  }
});

// ── PATCH /api/admin/stores/:id ─────────────────────────────
router.patch('/:id', async (req, res) => {
  try {
    const before = await query('SELECT * FROM stores WHERE id = $1', [req.params.id]);
    if (!before.rowCount) return errorResponse(res, 404, 'Store not found');

    const sets = [];
    const params = [req.params.id];
    for (const [col, validate] of Object.entries(EDITABLE)) {
      if (!(col in req.body)) continue;
      const v = validate(req.body[col]);
      if (v === undefined) return errorResponse(res, 400, `Invalid value for ${col}`);
      if (col === 'name' && v === null) return errorResponse(res, 400, 'name cannot be empty');
      params.push(v);
      sets.push(`${col} = $${params.length}`);
    }
    if (!sets.length) return errorResponse(res, 400, 'No editable fields in the request');

    const after = await query(
      `UPDATE stores SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
      params,
    );

    await audit.record(req, {
      action: 'store.update',
      targetType: 'store',
      targetId: req.params.id,
      before: before.rows[0],
      after: after.rows[0],
      note: typeof req.body.note === 'string' ? req.body.note : null,
    });

    successResponse(res, { store: after.rows[0] });
  } catch (error) {
    console.error('Admin store update error:', error);
    errorResponse(res, 500, 'Failed to update the store');
  }
});

module.exports = router;
