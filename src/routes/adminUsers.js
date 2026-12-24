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
              u.last_seen_at, u.signup_client, u.signup_platform,
              u.signup_app_version, u.signup_ip_prefix,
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

// ── GET /api/admin/users/:id ────────────────────────────────
// Everything known about one account.
//
// Built around the question that prompted it: three unrecognised accounts
// appeared and there was no way to tell whether they were real people, a
// scripted tester, or forged sign-ins. That question needs four things
// side by side - how the account authenticates, how it was created, what
// has signed into it, and whether anything ELSE shares its origin.
//
// A single-segment route, so it cannot shadow /audit/recent.
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    // Postgres raises 22P02 on a non-UUID compared against a uuid column,
    // which would surface as a 500 for what is really a bad path.
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return errorResponse(res, 404, 'No such account');
    }

    const u = await query(
      `SELECT u.id, u.name, u.email, u.role, u.avatar_url, u.created_at,
              u.last_seen_at, u.signup_client, u.signup_platform,
              u.signup_app_version, u.signup_ip_prefix,
              (u.password_hash IS NOT NULL) AS has_password,
              (u.google_id IS NOT NULL)     AS has_google,
              u.google_id
         FROM users u WHERE u.id = $1`,
      [id],
    );
    if (u.rows.length === 0) return errorResponse(res, 404, 'No such account');
    const user = u.rows[0];

    // Live sessions, described. A bare count cannot tell you whether
    // revoking is safe; "iPhone, app 2.0.9, last used an hour ago" can.
    const sessions = await query(
      `SELECT id, client, platform, app_version, device_model, ip_prefix,
              created_at, last_used_at, expires_at
         FROM refresh_tokens
        WHERE user_id = $1 AND expires_at > now()
        ORDER BY COALESCE(last_used_at, created_at) DESC`,
      [id],
    );

    // Recent authentication history, successes and failures.
    const events = await query(
      `SELECT id, event, outcome, failure_reason, auth_method, client,
              platform, app_version, os_version, device_model, user_agent,
              ip_prefix, ip, created_at
         FROM login_events
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 100`,
      [id],
    );

    // THE question: does anything else sign in from the same network?
    // Distinct accounts only, and never this one. An empty list is a real
    // answer - it says the account does not share an origin with any other.
    //
    // Null-safe: signup_ip_prefix is null for every account predating the
    // provenance migration, and a null must not match another null.
    const neighbours = user.signup_ip_prefix
      ? await query(
          `SELECT DISTINCT u.id, u.name, u.email, u.created_at
             FROM login_events le
             JOIN users u ON u.id = le.user_id
            WHERE le.ip_prefix = $1 AND le.user_id <> $2
            ORDER BY u.created_at
            LIMIT 50`,
          [user.signup_ip_prefix, id],
        )
      : { rows: [] };

    successResponse(res, {
      user,
      sessions: sessions.rows,
      events: events.rows,
      sharesOriginWith: neighbours.rows,
      // So the portal can say "not recorded" rather than "no" for the
      // accounts that predate this, and can show whether exact-IP capture
      // is on without the operator having to check Render's env tab.
      provenanceSince: '2026-12-24',
      exactIpCaptured: String(process.env.CAPTURE_SIGNIN_IP) === 'true',
    });
  } catch (error) {
    console.error('Admin user detail error:', error);
    errorResponse(res, 500, 'Failed to load account');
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
