// src/routes/adminUsers.js
// ============================================================
// ACCOUNTS AND ROLES.
//
// Mounted inside admin.js and therefore already behind requireAdmin.
//
// This exists because granting a role was a hand-written SQL UPDATE, and
// that cost two rounds of confusion over which of two Google accounts was
// being signed in with. A list that shows role, how each account
// authenticates, and what it has contributed answers that at a glance.
//
// THE THREE RULES THAT KEEP THIS FROM BEING A FOOTGUN
// 1. You cannot change your own role. Not a trust question - it stops the
//    single admin locking themselves out with one click.
// 2. The last admin cannot be demoted. The console has no other way back in;
//    recovering would mean a hand-written UPDATE against production, which is
//    exactly what this screen exists to avoid.
// 3. Every grant and revoke is audited with the actor's name.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const audit = require('../services/adminAudit');

const router = express.Router();

// ── GET /api/admin/users ────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const params = [];
    let clause = '';
    if (q) { params.push(`%${q}%`); clause = `WHERE u.email ILIKE $1 OR u.name ILIKE $1`; }

    const r = await query(
      `SELECT u.id, u.name, u.email, u.role, u.created_at,
              (u.password_hash IS NOT NULL) AS has_password,
              (u.google_id IS NOT NULL)     AS has_google,
              (SELECT count(*)::int FROM layout_contributions lc WHERE lc.user_id = u.id) AS contributions,
              (SELECT count(*)::int FROM shopping_lists sl WHERE sl.user_id = u.id)       AS lists,
              (SELECT count(*)::int FROM refresh_tokens rt
                WHERE rt.user_id = u.id AND rt.expires_at > now())                        AS live_sessions
         FROM users u
         ${clause}
        ORDER BY (u.role = 'admin') DESC, u.created_at`,
      params,
    );
    successResponse(res, { users: r.rows, adminCount: r.rows.filter((x) => x.role === 'admin').length });
  } catch (error) {
    console.error('Admin users list error:', error);
    errorResponse(res, 500, 'Failed to load accounts');
  }
});

// ── POST /api/admin/users/:id/role ──────────────────────────
router.post('/:id/role', async (req, res) => {
  try {
    const { role, note } = req.body || {};
    if (role !== 'admin' && role !== 'user') {
      return errorResponse(res, 400, "role must be 'admin' or 'user'");
    }

    const target = await query('SELECT id, email, role FROM users WHERE id = $1', [req.params.id]);
    if (!target.rowCount) return errorResponse(res, 404, 'Account not found');
    const before = target.rows[0];

    // Rule 1: not your own.
    if (before.id === req.user.id) {
      return errorResponse(res, 400, 'You cannot change your own role — ask another admin');
    }

    // Rule 2: never the last admin.
    if (before.role === 'admin' && role === 'user') {
      const admins = await query("SELECT count(*)::int n FROM users WHERE role = 'admin'");
      if (admins.rows[0].n <= 1) {
        return errorResponse(res, 400, 'That is the last admin — promote someone else first');
      }
    }

    if (before.role === role) return successResponse(res, { user: before, changed: false });

    const after = await query(
      'UPDATE users SET role = $2, updated_at = now() WHERE id = $1 RETURNING id, email, role',
      [req.params.id, role],
    );

    await audit.record(req, {
      action: 'user.role',
      targetType: 'user',
      targetId: req.params.id,
      before: { role: before.role, email: before.email },
      after: { role: after.rows[0].role, email: after.rows[0].email },
      note: typeof note === 'string' ? note : null,
    });

    successResponse(res, { user: after.rows[0], changed: true });
  } catch (error) {
    console.error('Admin role change error:', error);
    errorResponse(res, 500, 'Failed to change the role');
  }
});

// ── POST /api/admin/users/:id/revoke-sessions ───────────────
// Sign an account out everywhere. Refresh tokens last a year, so without
// this the only way to end a session is to wait for it.
router.post('/:id/revoke-sessions', async (req, res) => {
  try {
    const target = await query('SELECT id, email FROM users WHERE id = $1', [req.params.id]);
    if (!target.rowCount) return errorResponse(res, 404, 'Account not found');

    const r = await query('DELETE FROM refresh_tokens WHERE user_id = $1', [req.params.id]);
    await audit.record(req, {
      action: 'user.revoke_sessions',
      targetType: 'user',
      targetId: req.params.id,
      before: { live_sessions: r.rowCount },
      after: { live_sessions: 0 },
      note: `Signed out of ${r.rowCount} session(s)`,
    });
    successResponse(res, { revoked: r.rowCount, email: target.rows[0].email });
  } catch (error) {
    console.error('Admin revoke sessions error:', error);
    errorResponse(res, 500, 'Failed to revoke sessions');
  }
});

// ── GET /api/admin/users/audit ──────────────────────────────
// What the console has done, newest first.
router.get('/audit/recent', async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 50, 200);
    const r = await query(
      `SELECT id, actor_email, action, target_type, target_id, before, after, note, created_at
         FROM admin_audit ORDER BY created_at DESC LIMIT ${limit}`,
    );
    successResponse(res, { entries: r.rows });
  } catch (error) {
    console.error('Admin audit error:', error);
    errorResponse(res, 500, 'Failed to load the audit trail');
  }
});

module.exports = router;
