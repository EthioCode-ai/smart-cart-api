// src/services/signinLog.js
// ============================================================
// RECORDING WHO SIGNED IN, AND FROM WHERE.
//
// The only writer to login_events. Every authentication attempt goes
// through here - successes and failures alike, because a run of failures
// against one address is the signal that matters most and a success-only
// log cannot show it.
//
// Deliberately NOT fatal, for the same reason as adminAudit: a logging
// write that fails must never cost a user their sign-in. Failures are
// logged loudly and the request continues.
//
// This module never receives, and must never be given, a token value, a
// password, or a Google ID token.
// ============================================================
const { query } = require('../models/db');
const { requestContext } = require('../utils/requestContext');

const EVENTS = new Set(['register', 'login', 'google', 'refresh']);
const OUTCOMES = new Set(['success', 'failure']);

// How long a sign-in record is kept. 90 days covers the investigation
// window - "where did this account come from", "was this a scripted run"
// - without accumulating an indefinite history of people's movements.
// Override with SIGNIN_LOG_RETENTION_DAYS.
function retentionDays() {
  const n = Number(process.env.SIGNIN_LOG_RETENTION_DAYS);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 90;
}

/**
 * Record one authentication attempt.
 *
 * @param req            the request, for client/IP context
 * @param event          register | login | google | refresh
 * @param outcome        success | failure
 * @param userId         null when the attempt named an unknown account
 * @param email          who was targeted, kept even when userId is null
 * @param authMethod     password | google
 * @param failureReason  short, fixed phrase - never the submitted value
 * @returns the context that was recorded, so callers that also write to
 *          users/refresh_tokens can reuse it without re-reading headers.
 */
async function recordLoginEvent(req, { event, outcome, userId, email, authMethod, failureReason }) {
  const ctx = requestContext(req);
  try {
    if (!EVENTS.has(event) || !OUTCOMES.has(outcome)) {
      console.error('[signin-log] refusing to record unknown event/outcome:', event, outcome);
      return ctx;
    }
    await query(
      `INSERT INTO login_events
         (user_id, email, event, outcome, failure_reason, auth_method,
          client, platform, app_version, os_version, device_model, user_agent,
          ip_prefix, ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        userId || null,
        email ? String(email).toLowerCase().slice(0, 255) : null,
        event,
        outcome,
        outcome === 'failure' ? (failureReason || null) : null,
        authMethod || null,
        ctx.client,
        ctx.platform,
        ctx.appVersion,
        ctx.osVersion,
        ctx.deviceModel,
        ctx.userAgent,
        ctx.ipPrefix,
        ctx.ip,
      ],
    );
  } catch (e) {
    console.error('[signin-log] FAILED TO RECORD', event, outcome, '-', e.message);
  }
  return ctx;
}

/**
 * Record a refresh ONLY when the client looks different from last time.
 *
 * Access tokens last 30 minutes, so an active install refreshes about 48
 * times a day. Recording each one would make refreshes ~99% of the table
 * and bury the actual sign-ins in the portal's user drawer, while adding
 * nothing: forty-eight identical rows say exactly what one says.
 *
 * A refresh from a new network, a new platform or a new app version is a
 * different matter - that is a device change or a travelling user, and it
 * is the only thing in a refresh worth keeping. So we compare against the
 * newest recorded event and write only on a difference.
 *
 * last_seen_at is updated unconditionally by the caller, so skipping the
 * row never costs us the knowledge that the account is alive.
 */
async function recordRefreshIfChanged(req, userId) {
  const ctx = requestContext(req);
  try {
    const last = await query(
      `SELECT platform, app_version, ip_prefix, client
         FROM login_events
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT 1`,
      [userId],
    );
    const prev = last.rows[0];
    const unchanged = prev
      && (prev.platform || null) === ctx.platform
      && (prev.app_version || null) === ctx.appVersion
      && (prev.ip_prefix || null) === ctx.ipPrefix
      && (prev.client || null) === ctx.client;
    if (unchanged) return ctx;
  } catch (e) {
    // If we cannot tell whether it changed, record it. An extra row is a
    // far cheaper mistake than a silently missing one.
    console.error('[signin-log] could not compare refresh context -', e.message);
  }
  return recordLoginEvent(req, { event: 'refresh', outcome: 'success', userId });
}

/**
 * Stamp how an account was created. Called once, from the branch that
 * actually inserts the user, so it can never overwrite real provenance
 * with that of a later sign-in.
 */
async function stampSignupProvenance(userId, ctx) {
  try {
    await query(
      `UPDATE users
          SET signup_client      = $2,
              signup_platform    = $3,
              signup_app_version = $4,
              signup_ip_prefix   = $5,
              last_seen_at       = now()
        WHERE id = $1`,
      [userId, ctx.client, ctx.platform, ctx.appVersion, ctx.ipPrefix],
    );
  } catch (e) {
    console.error('[signin-log] FAILED TO STAMP SIGNUP', userId, '-', e.message);
  }
}

/** Last actually-used timestamp. Cheap, and the only way to tell a live account from a dormant one. */
async function touchLastSeen(userId) {
  try {
    await query('UPDATE users SET last_seen_at = now() WHERE id = $1', [userId]);
  } catch (e) {
    console.error('[signin-log] FAILED TO TOUCH last_seen_at', userId, '-', e.message);
  }
}

/**
 * Attach device context to the session row just created.
 *
 * Takes the token so it can target the exact row, but stores only the
 * context - the token is a lookup key here and nothing more.
 */
async function describeSession(refreshToken, ctx) {
  try {
    await query(
      `UPDATE refresh_tokens
          SET client = $2, platform = $3, app_version = $4,
              device_model = $5, ip_prefix = $6, last_used_at = now()
        WHERE token = $1`,
      [refreshToken, ctx.client, ctx.platform, ctx.appVersion, ctx.deviceModel, ctx.ipPrefix],
    );
  } catch (e) {
    console.error('[signin-log] FAILED TO DESCRIBE SESSION -', e.message);
  }
}

/**
 * Drop records past the retention window.
 *
 * Called opportunistically from the refresh path, which every active
 * install hits regularly - the same place refresh_tokens already prunes
 * itself, so retention needs no scheduler to be real.
 */
async function pruneExpiredLoginEvents() {
  try {
    const r = await query(
      `DELETE FROM login_events
        WHERE created_at < now() - ($1 || ' days')::interval`,
      [String(retentionDays())],
    );
    return r.rowCount || 0;
  } catch (e) {
    console.error('[signin-log] FAILED TO PRUNE -', e.message);
    return 0;
  }
}

module.exports = {
  recordLoginEvent,
  recordRefreshIfChanged,
  stampSignupProvenance,
  touchLastSeen,
  describeSession,
  pruneExpiredLoginEvents,
  retentionDays,
};
