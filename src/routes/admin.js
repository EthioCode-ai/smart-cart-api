// src/routes/admin.js
// ============================================================
// ADMIN ENDPOINTS - operator tools, staff only.
//
// AUTH, AND THE HOLE THIS CLOSES.
// This file used to carry the note: "Auth: `authenticate` middleware only.
// Pre-launch this is fine because Avi is the sole operator and the only
// authenticated user. Before adding more users, GATE this with an `is_admin`
// column or role check."
//
// There are now 12 accounts. So every one of them could reach the price
// quarantine: list it, promote a held price into market_prices, delete a
// pending write. That is the moat's write path, and the note predicted
// exactly how it would come undone.
//
// requireAdmin is mounted router-wide below, ahead of every route, and it
// reads the role from the DATABASE on each request rather than trusting a
// token - so revoking admin takes effect on the next call rather than
// whenever a token happens to expire.
// ============================================================

const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { promotePending } = require('../services/marketPriceWriter');

const router = express.Router();

// EVERY route in this file, no exceptions. Mounted router-wide on purpose:
// a per-route gate is one a later route forgets.
router.use(authenticate, requireAdmin);

// Sub-routers, mounted INSIDE the gate above so they inherit it. Keeping one
// gate in one place is why they are not mounted separately in server.js.
router.use('/catalogue', require('./adminCatalogue'));
router.use('/users', require('./adminUsers'));
router.use('/stores', require('./adminStores'));
router.use('/layout', require('./adminLayout'));
router.use('/markets', require('./adminMarkets'));
router.use('/contributions', require('./adminContributions'));

// ── GET /api/admin/pending-prices ───────────────────────────
// List quarantined market_prices writes, newest first.
// Query params:
//   limit  (default 100, max 500)
//   offset (default 0)
//   reason (optional: 'low_confidence' | 'awaiting_corroboration')
router.get('/pending-prices', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 100, 500);
    const offset = parseInt(req.query.offset, 10) || 0;
    const reason = req.query.reason || null;

    const params = [limit, offset];
    let whereClause = '';
    if (reason) {
      whereClause = 'WHERE p.quarantine_reason = $3';
      params.push(reason);
    }

    const result = await query(
      `SELECT
         p.id, p.barcode, p.price, p.unit_price, p.regular_price,
         p.latitude, p.longitude, p.source, p.scanned_by,
         p.confidence, p.quarantine_reason, p.existing_market_price_id,
         p.created_at,
         pr.name        AS product_name,
         pr.brand       AS product_brand,
         existing.price AS existing_zone_price
       FROM market_prices_pending p
       LEFT JOIN products      pr       ON pr.barcode = p.barcode
       LEFT JOIN market_prices existing ON existing.id = p.existing_market_price_id
       ${whereClause}
       ORDER BY p.created_at DESC
       LIMIT $1 OFFSET $2`,
      params
    );

    const countResult = await query(
      `SELECT COUNT(*)::int AS total FROM market_prices_pending
       ${reason ? 'WHERE quarantine_reason = $1' : ''}`,
      reason ? [reason] : []
    );

    successResponse(res, {
      total: countResult.rows[0].total,
      limit,
      offset,
      rows: result.rows.map(r => ({
        id: r.id,
        barcode: r.barcode,
        price: parseFloat(r.price),
        unitPrice: r.unit_price ? parseFloat(r.unit_price) : null,
        regularPrice: r.regular_price ? parseFloat(r.regular_price) : null,
        latitude: parseFloat(r.latitude),
        longitude: parseFloat(r.longitude),
        source: r.source,
        scannedBy: r.scanned_by,
        confidence: r.confidence != null ? parseFloat(r.confidence) : null,
        quarantineReason: r.quarantine_reason,
        existingMarketPriceId: r.existing_market_price_id,
        existingZonePrice: r.existing_zone_price != null ? parseFloat(r.existing_zone_price) : null,
        productName: r.product_name,
        productBrand: r.product_brand,
        createdAt: r.created_at,
      })),
    });
  } catch (err) {
    console.error('Admin list pending error:', err.message);
    errorResponse(res, 500, 'Failed to list pending prices');
  }
});

// ── POST /api/admin/pending-prices/:id/promote ──────────────
// Manually approve a quarantined row, moving it into market_prices.
// Bypasses validator; recorded in market_prices_history as 'admin_override'.
router.post('/pending-prices/:id/promote', async (req, res) => {
  try {
    const result = await promotePending(req.params.id);
    if (!result.promoted) {
      return errorResponse(res, 404, result.reason || 'Pending row not found');
    }
    successResponse(res, { promoted: true, marketPriceId: result.marketPriceId });
  } catch (err) {
    console.error('Admin promote error:', err.message);
    errorResponse(res, 500, 'Failed to promote pending price');
  }
});

// ── DELETE /api/admin/pending-prices/:id ────────────────────
// Reject a quarantined row outright (e.g. operator confirmed it's a bad scan).
// Hard delete; history table is for promoted/accepted writes only.
router.delete('/pending-prices/:id', async (req, res) => {
  try {
    const result = await query(
      `DELETE FROM market_prices_pending WHERE id = $1 RETURNING id`,
      [req.params.id]
    );
    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Pending row not found');
    }
    successResponse(res, { rejected: true, id: result.rows[0].id });
  } catch (err) {
    console.error('Admin reject error:', err.message);
    errorResponse(res, 500, 'Failed to reject pending price');
  }
});

// ── GET /api/admin/me ───────────────────────────────────────
// The portal calls this first. Reaching it at all proves the role.
router.get('/me', async (req, res) => {
  try {
    const r = await query('SELECT id, name, email, role FROM users WHERE id = $1', [req.user.id]);
    successResponse(res, { admin: r.rows[0] });
  } catch (error) {
    console.error('Admin me error:', error);
    errorResponse(res, 500, 'Failed to load admin');
  }
});

// ── GET /api/admin/screening/stats ──────────────────────────
// Deliberately plain counts. Nothing here is a score, and the unread figure
// is reported as prominently as the findings because it is the larger truth
// about the catalogue.
router.get('/screening/stats', async (_req, res) => {
  try {
    const [products, findings, tiers, split] = await Promise.all([
      query(`SELECT additive_screen_status AS k, count(*)::int AS n
               FROM products GROUP BY 1`),
      query(`SELECT review AS k, count(*)::int AS n
               FROM product_additives GROUP BY 1`),
      query(`SELECT pa.screen AS k, count(*)::int AS n
               FROM product_additives pa
              WHERE pa.review = 'pending'
              GROUP BY 1 ORDER BY 2 DESC`),
      // Split, because "57 pending" reads as 57 decisions and 44 of them are
      // neutral entries that will never alert and need no decision at all.
      query(`SELECT
               count(*) FILTER (WHERE screen <> 'inventory')::int AS actionable,
               count(*) FILTER (WHERE screen =  'inventory')::int AS neutral
               FROM product_additives WHERE review = 'pending'`),
    ]);
    const asMap = (rows) => Object.fromEntries(rows.map((r) => [r.k, r.n]));
    successResponse(res, {
      products: asMap(products.rows),
      findings: asMap(findings.rows),
      pending: {
        actionable: split.rows[0]?.actionable ?? 0,
        neutral: split.rows[0]?.neutral ?? 0,
      },
      pendingByTier: asMap(tiers.rows),
    });
  } catch (error) {
    console.error('Admin stats error:', error);
    errorResponse(res, 500, 'Failed to load stats');
  }
});

// ── GET /api/admin/screening/queue ──────────────────────────
// Grouped by PRODUCT, not by finding. A reviewer holds one package and checks
// everything on it; a flat list of findings would make them pick the same
// package up five times.
//
// `tier` filters to one screen value; `review` defaults to pending.
router.get('/screening/queue', async (req, res) => {
  try {
    const review = ['pending', 'confirmed', 'rejected'].includes(req.query.review)
      ? req.query.review : 'pending';
    const tier = typeof req.query.tier === 'string' && req.query.tier.trim()
      ? req.query.tier.trim() : null;
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    // NEUTRAL-ONLY PRODUCTS ARE NOT A QUEUE.
    // 20 products have pending findings but only 5 have one that could ever
    // reach a shopper; the other 15 carry nothing but `inventory` entries,
    // which never alert and so present no decision. Showing them would be 15
    // cards with both buttons greyed out, and a reviewer learning to scroll
    // past most of the queue is a reviewer who will scroll past a real one.
    // They are still reachable with ?includeNeutral=1.
    const includeNeutral = req.query.includeNeutral === '1';

    const r = await query(
      `SELECT pa.id, pa.barcode, pa.additive_id, pa.matched_alias, pa.screen,
              pa.review, pa.reviewer_note, pa.reviewed_at,
              a.name AS additive_name, a.role AS additive_role, a.note AS additive_note,
              a.source, a.terms,
              p.name AS product_name, p.brand, p.image_url,
              p.ingredients_text, p.ingredients_source, p.additive_screen_status,
              p.gmo_status, p.gmo_source_clues,
              u.email AS reviewer_email
         FROM product_additives pa
         JOIN additives a ON a.id = pa.additive_id
         JOIN products p  ON p.barcode = pa.barcode
         LEFT JOIN users u ON u.id = pa.reviewed_by
        WHERE pa.review = $1
          AND ($2::text IS NULL OR pa.screen = $2)
          AND p.is_age_restricted = FALSE
          AND ($3 OR EXISTS (
            SELECT 1 FROM product_additives x
             WHERE x.barcode = pa.barcode
               AND x.review = $1
               AND x.screen <> 'inventory'
          ))
        ORDER BY p.name, a.name`,
      [review, tier, includeNeutral],
    );

    // One entry per package, its findings nested.
    const byProduct = new Map();
    for (const row of r.rows) {
      if (!byProduct.has(row.barcode)) {
        byProduct.set(row.barcode, {
          barcode: row.barcode,
          name: row.product_name,
          brand: row.brand,
          imageUrl: row.image_url,
          // The exact text the match came from. Without it the reviewer is
          // confirming our word for it rather than reviewing anything.
          panel: row.ingredients_text,
          panelSource: row.ingredients_source,
          screenStatus: row.additive_screen_status,
          gmoStatus: row.gmo_status,
          gmoSourceClues: row.gmo_source_clues || [],
          findings: [],
        });
      }
      byProduct.get(row.barcode).findings.push({
        id: row.id,
        additiveId: row.additive_id,
        name: row.additive_name,
        matched: row.matched_alias,
        screen: row.screen,
        role: row.additive_role,
        note: row.additive_note,
        source: row.source,
        // Every alias we would have matched, so a reviewer can see why this
        // one hit and spot a near miss the text should have caught.
        aliases: String(row.terms || '').split('|').filter(Boolean),
        review: row.review,
        reviewerNote: row.reviewer_note,
        reviewedAt: row.reviewed_at,
        reviewerEmail: row.reviewer_email,
      });
    }

    const products = [...byProduct.values()].slice(0, limit);
    successResponse(res, {
      review,
      tier,
      includeNeutral,
      productCount: byProduct.size,
      findingCount: r.rows.length,
      products,
    });
  } catch (error) {
    console.error('Admin queue error:', error);
    errorResponse(res, 500, 'Failed to load the review queue');
  }
});

// ── POST /api/admin/screening/review ────────────────────────
// Confirm or reject findings. Takes a LIST, because a reviewer holding one
// package settles everything on it in one go.
//
// A rejection does not delete the row. The finding stays with its decision
// and the reviewer's name on it, so a later question about why the app stopped
// mentioning Red 40 in a product has an answer.
router.post('/screening/review', async (req, res) => {
  try {
    const { ids, decision, note } = req.body || {};

    if (!Array.isArray(ids) || ids.length === 0) {
      return errorResponse(res, 400, 'ids must be a non-empty array');
    }
    if (ids.length > 200) {
      return errorResponse(res, 400, 'Too many ids in one call (max 200)');
    }
    if (!['confirmed', 'rejected', 'pending'].includes(decision)) {
      return errorResponse(res, 400, 'decision must be confirmed, rejected or pending');
    }

    const r = await query(
      `UPDATE product_additives
          SET review = $2,
              reviewed_by = $3,
              reviewed_at = now(),
              reviewer_note = $4
        WHERE id = ANY($1::uuid[])
        RETURNING id, barcode, additive_id, review`,
      [ids, decision, req.user.id, typeof note === 'string' && note.trim() ? note.trim() : null],
    );

    successResponse(res, { updated: r.rowCount, findings: r.rows });
  } catch (error) {
    console.error('Admin review error:', error);
    errorResponse(res, 500, 'Failed to record the review');
  }
});

// ── POST /api/admin/screening/panel ─────────────────────────
// Correct the panel text itself. The README is clear that prior text is
// provisional and has to be checked against the package - so a reviewer who
// finds the text wrong must be able to fix it, and re-screening then happens
// against what the package actually says.
//
// Does NOT re-run the screener here. Re-screening changes findings a reviewer
// may have already settled, so it is a deliberate second step rather than a
// side effect of fixing a typo.
router.post('/screening/panel', async (req, res) => {
  try {
    const { barcode, panel, note } = req.body || {};
    if (typeof barcode !== 'string' || !barcode.trim()) {
      return errorResponse(res, 400, 'barcode is required');
    }
    if (typeof panel !== 'string' || !panel.trim()) {
      return errorResponse(res, 400, 'panel text is required');
    }

    const r = await query(
      `UPDATE products
          SET ingredients_text = $2,
              ingredients_source = 'admin_verified',
              ingredients_read_at = now(),
              panel_reviewed_by = $3,
              panel_reviewed_at = now()
        WHERE barcode = $1 AND is_age_restricted = FALSE
        RETURNING barcode, ingredients_text, ingredients_source`,
      [barcode.trim(), panel.trim(), req.user.id],
    );
    if (r.rowCount === 0) return errorResponse(res, 404, 'Product not found');

    successResponse(res, { product: r.rows[0], note: note || null });
  } catch (error) {
    console.error('Admin panel error:', error);
    errorResponse(res, 500, 'Failed to update the panel');
  }
});

module.exports = router;
