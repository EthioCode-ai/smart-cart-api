// src/routes/adminContributions.js
// ============================================================
// WHAT SHOPPERS MAPPED, AND WHAT TO DO ABOUT IT.
//
// Mounted inside admin.js, so already behind requireAdmin.
//
// THE QUEUE IS EMPTY BY CONSTRUCTION AND THAT IS THE FIRST THING TO FIX.
// POST /path, confirm and report all write status 'approved' directly, so all
// 88 contributions on record are already settled and nothing has ever waited
// for anybody. A reviewer screen alone would have rendered a permanently
// empty table.
//
// Rather than flip every write to 'pending' - which would stop shoppers'
// maps appearing at all and break the thing that currently works - this
// surfaces the whole history as a reviewable record, and lets a reviewer
// REJECT a contribution after the fact. Rejection re-assembles the layout
// without it, which is the operation that actually matters: a bad walk is
// already in the consensus and the question is how to take it out.
//
// Avi's rule holds and is enforced here: a contributor can never delete
// another's work. Only staff can reject, every rejection is audited, and the
// row is kept with its new status rather than deleted - so "why did this
// store's map change" always has an answer.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const audit = require('../services/adminAudit');

const router = express.Router();

const STATUSES = ['pending', 'approved', 'rejected', 'flagged'];

// ── GET /api/admin/contributions ────────────────────────────
router.get('/', async (req, res) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const storeId = typeof req.query.store === 'string' && req.query.store.trim()
      ? req.query.store.trim() : null;
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);

    const params = [];
    const where = [];
    if (status) { params.push(status); where.push(`lc.status = $${params.length}`); }
    if (storeId) { params.push(storeId); where.push(`lc.store_id = $${params.length}`); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const rows = await query(
      `SELECT lc.id, lc.store_id, lc.user_id, lc.contribution_type, lc.status,
              lc.data, lc.created_at,
              s.name AS store_name, s.address AS store_address,
              u.email AS contributor_email, u.name AS contributor_name
         FROM layout_contributions lc
         LEFT JOIN stores s ON s.id = lc.store_id
         LEFT JOIN users  u ON u.id = lc.user_id
         ${clause}
        ORDER BY lc.created_at DESC
        LIMIT ${limit}`,
      params,
    );

    const counts = await query(
      `SELECT status, contribution_type, count(*)::int n
         FROM layout_contributions GROUP BY 1, 2 ORDER BY 3 DESC`,
    );

    successResponse(res, {
      contributions: rows.rows.map((c) => ({
        ...c,
        // A walk's payload is the interesting part - how many stops, and what
        // they were - so it is summarised rather than dumped.
        summary: summarise(c.contribution_type, c.data),
      })),
      counts: counts.rows,
    });
  } catch (error) {
    console.error('Admin contributions error:', error);
    errorResponse(res, 500, 'Failed to load contributions');
  }
});

function summarise(type, data) {
  if (!data) return null;
  if (type === 'path' && Array.isArray(data.path)) {
    const stops = data.path;
    return {
      stops: stops.length,
      aisles: stops.filter((s) => s.kind === 'aisle').length,
      zones: stops.filter((s) => s.kind === 'zone').length,
      landmarks: stops.filter((s) => s.kind === 'landmark').length,
      placed: stops.filter((s) => typeof s.x === 'number').length,
      trail: stops.slice(0, 14).map((s) => s.ref).join(' → '),
    };
  }
  if (data.aisleNumber) return { aisle: data.aisleNumber, label: data.aisleLabel || null };
  if (data.entrance_type || data.entranceType) {
    return { landmark: data.entrance_type || data.entranceType };
  }
  const keys = Object.keys(data).slice(0, 6);
  return keys.length ? Object.fromEntries(keys.map((k) => [k, data[k]])) : null;
}

// ── POST /api/admin/contributions/:id/status ────────────────
// Approve, reject or flag. NEVER delete.
router.post('/:id/status', async (req, res) => {
  try {
    const { status, note } = req.body || {};
    if (!STATUSES.includes(status)) {
      return errorResponse(res, 400, `status must be one of: ${STATUSES.join(', ')}`);
    }

    const before = await query(
      'SELECT id, store_id, user_id, contribution_type, status FROM layout_contributions WHERE id = $1',
      [req.params.id],
    );
    if (!before.rowCount) return errorResponse(res, 404, 'Contribution not found');
    if (before.rows[0].status === status) {
      return successResponse(res, { contribution: before.rows[0], changed: false });
    }

    const after = await query(
      `UPDATE layout_contributions SET status = $2 WHERE id = $1
        RETURNING id, store_id, contribution_type, status`,
      [req.params.id, status],
    );

    await audit.record(req, {
      action: 'contribution.status',
      targetType: 'store',
      targetId: before.rows[0].store_id,
      before: { contribution: req.params.id, status: before.rows[0].status },
      after: { contribution: req.params.id, status },
      note: typeof note === 'string' ? note : null,
    });

    successResponse(res, {
      contribution: after.rows[0],
      changed: true,
      // The layout is NOT re-assembled here. Re-assembly rewrites
      // store_layout for the whole store, and doing it as a side effect of a
      // status change would silently move every aisle while somebody was
      // looking at one row. It is a separate, deliberate call.
      reassembleNeeded: before.rows[0].contribution_type === 'path',
    });
  } catch (error) {
    console.error('Admin contribution status error:', error);
    errorResponse(res, 500, 'Failed to update the contribution');
  }
});

module.exports = router;
