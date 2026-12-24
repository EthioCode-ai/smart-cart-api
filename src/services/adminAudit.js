// src/services/adminAudit.js
// ============================================================
// RECORDING WHAT THE CONSOLE CHANGED.
//
// Every admin write goes through here. The rule is that the record is
// written in the SAME request as the change and includes the value BEFORE
// it - because "this price looks wrong, what was it and who changed it" is
// the question that actually gets asked, and it cannot be answered from an
// action name alone.
//
// Deliberately NOT fatal. An audit write that fails must not roll back the
// operator's actual edit: losing the record of a change is bad, losing the
// change itself while telling them it succeeded is worse. Failures are
// logged loudly.
// ============================================================
const { query } = require('../models/db');

/** Only the fields that actually differ, so the record reads as a diff. */
function diff(before, after) {
  const b = {};
  const a = {};
  for (const k of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const bv = before ? before[k] : undefined;
    const av = after ? after[k] : undefined;
    if (JSON.stringify(bv) !== JSON.stringify(av)) { b[k] = bv ?? null; a[k] = av ?? null; }
  }
  return { before: b, after: a, changed: Object.keys(a) };
}

/**
 * @param req           the request, for the actor
 * @param action        'product.update' | 'user.role' | 'aisle.move' | ...
 * @param targetType    'product' | 'user' | 'store' | 'aisle'
 * @param targetId
 * @param before/after  the full rows; only the difference is stored
 */
async function record(req, { action, targetType, targetId, before, after, note }) {
  try {
    const d = diff(before, after);
    // Nothing actually changed - do not write a row claiming otherwise.
    if (before && after && d.changed.length === 0) return null;
    const r = await query(
      `INSERT INTO admin_audit
         (actor_id, actor_email, action, target_type, target_id, before, after, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [
        req.user?.id || null,
        req.user?.email || null,
        action,
        targetType,
        String(targetId),
        before ? JSON.stringify(d.before) : null,
        after ? JSON.stringify(d.after) : null,
        note || null,
      ],
    );
    return r.rows[0]?.id || null;
  } catch (e) {
    console.error('[admin-audit] FAILED TO RECORD', action, targetType, targetId, '-', e.message);
    return null;
  }
}

module.exports = { record, diff };
