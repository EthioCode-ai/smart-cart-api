// src/routes/adminLayout.js
// ============================================================
// THE FLOOR, AS STAFF SET IT.
//
// Mounted inside admin.js, so already behind requireAdmin.
//
// Returns one list of placeable things for a store, each carrying WHERE it
// is and HOW WE KNOW:
//
//   admin       a named person placed it, on purpose      (highest)
//   contributor the median of what shoppers dragged
//   deduced     inferred from stock, or the format's convention
//   unplaced    we have no position at all
//
// That last field is the point. A floor plan that cannot say which of those
// it is showing presents a convention as a measurement, and the whole reason
// this model exists is that it once did exactly that - eighteen aisles
// stamped onto the front wall of Store 100 because a default became
// evidence.
//
// Writes go to store_layout_overrides, which walk re-assembly never touches.
// An editor whose edits get reverted by the next shopper is a suggestion box.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const audit = require('../services/adminAudit');
const { bayOf, ladderBays } = require('../utils/aisleBays');
const { zonesForFormat, shapeForZone } = require('../utils/storeZones');
const { landmarksForFormat } = require('../utils/storeLandmarks');

const router = express.Router();

const num = (v) => (v === null || v === undefined ? null : Number(v));

// ── GET /api/admin/layout/:storeId ──────────────────────────
router.get('/:storeId', async (req, res) => {
  try {
    const store = await query(
      'SELECT id, name, address, format_key, floor_w, floor_h FROM stores WHERE id = $1', [req.params.storeId],
    );
    if (!store.rowCount) return errorResponse(res, 404, 'Store not found');
    const formatKey = store.rows[0].format_key;

    const [aisleRows, assembled, overrides] = await Promise.all([
      query('SELECT aisle_number FROM store_aisles WHERE store_id = $1', [req.params.storeId]),
      query('SELECT aisles, sections, points_of_interest FROM store_layout WHERE store_id = $1',
        [req.params.storeId]),
      query('SELECT * FROM store_layout_overrides WHERE store_id = $1', [req.params.storeId]),
    ]);

    const ov = new Map(overrides.rows.map((o) => [`${o.kind}|${o.ref}`, o]));
    const asm = assembled.rows[0] || {};

    // What shoppers agreed, keyed by bay so both faces of a corridor are one
    // placeable thing.
    const byBay = new Map();
    for (const a of asm.aisles || []) {
      const bay = a.bay || bayOf(a.aisle_number) || a.aisle_number;
      if (typeof a.x !== 'number' || typeof a.y !== 'number') continue;
      const prev = byBay.get(bay);
      if (prev && (prev.placedBy || 0) >= (a.placedBy || 0)) continue;
      byBay.set(bay, a);
    }

    const items = [];
    const push = (kind, ref, label, extra = {}) => {
      const o = ov.get(`${kind}|${ref}`);
      if (o?.hidden) return;
      const base = extra.contributed;
      items.push({
        kind,
        ref,
        label: o?.label || label,
        x: o ? num(o.x) : (base ? num(base.x) : null),
        y: o ? num(o.y) : (base ? num(base.y) : null),
        orientation: o?.orientation || base?.orientation || null,
        size: o ? num(o.size) : (base?.size ?? null),
        // The across dimension. Null is "unset", not 1 - see the migration:
        // defaulting it would flatten every section that scales both ways.
        sizeAcross: o ? num(o.size_across) : null,
        labelTurn: o?.label_turn || base?.labelTurn || null,
        source: o ? 'admin' : (base && base.x != null ? 'contributor' : 'unplaced'),
        placedBy: base?.placedBy || 0,
        shape: extra.shape || null,
        note: o?.note || null,
      });
    };

    // Corridors: every bay the numbering implies, not only the priced ones.
    for (const b of ladderBays(aisleRows.rows.map((r) => r.aisle_number))) {
      push('aisle', b.bay, b.bay.replace('|', ' | '), { contributed: byBay.get(b.bay) });
    }

    // Departments for this format, with their shape (counter or section).
    const zoneBy = new Map((asm.sections || [])
      .filter((z) => z.kind !== 'lane')
      .map((z) => [z.zone_key, z]));
    for (const z of zonesForFormat(formatKey).zones) {
      push('zone', z.key, z.label, {
        contributed: zoneBy.get(z.key),
        shape: z.shape || shapeForZone(z.key),
      });
    }

    // Landmarks the format has, plus any recorded for this store.
    const lmBy = new Map((asm.points_of_interest || []).map((l) => [l.entrance_type, l]));
    const seen = new Set();
    for (const l of landmarksForFormat(formatKey).landmarks || []) {
      seen.add(l.type);
      push('landmark', l.type, l.label, { contributed: lmBy.get(l.type) });
    }
    for (const [type, l] of lmBy) {
      if (seen.has(type)) continue;
      push('landmark', type, String(type).replace(/_/g, ' '), { contributed: l });
    }

    successResponse(res, {
      store: store.rows[0],
      items,
      counts: {
        total: items.length,
        admin: items.filter((i) => i.source === 'admin').length,
        contributor: items.filter((i) => i.source === 'contributor').length,
        unplaced: items.filter((i) => i.source === 'unplaced').length,
      },
    });
  } catch (error) {
    console.error('Admin layout read error:', error);
    errorResponse(res, 500, 'Failed to load the layout');
  }
});

// ── PUT /api/admin/layout/:storeId ──────────────────────────
// Save placements. Takes a LIST, because an operator arranges a floor and
// saves the floor, not one box at a time.
router.put('/:storeId', async (req, res) => {
  try {
    const { items, note, floor } = req.body || {};
    if (!Array.isArray(items)) return errorResponse(res, 400, 'items must be an array');
    if (items.length > 500) return errorResponse(res, 400, 'Too many items in one save');

    const store = await query('SELECT id FROM stores WHERE id = $1', [req.params.storeId]);
    if (!store.rowCount) return errorResponse(res, 404, 'Store not found');

    // THE FLOOR, SAVED WITH THE PLACEMENTS AND NOT BEFORE THEM.
    //
    // Placements are fractions of the floor, so the two only mean anything
    // together. Writing the floor in its own request would leave a window
    // where every existing fraction referred to a shape that no longer
    // existed - the editor rescales them when it extends, and this must
    // land in the same save as the rescaled values.
    //
    // Refused rather than clamped, like a coordinate outside the floor: a
    // size out of range is a bug in the caller, and quietly rounding it
    // would hide that while producing a floor nobody chose.
    if (floor !== undefined && floor !== null) {
      const w = Number(floor.w);
      const h = Number(floor.h);
      const ok = Number.isFinite(w) && Number.isFinite(h)
        && w >= 300 && w <= 6000 && h >= 300 && h <= 6000;
      if (!ok) return errorResponse(res, 400, 'floor.w and floor.h must be between 300 and 6000');
      await query(
        'UPDATE stores SET floor_w = $2, floor_h = $3 WHERE id = $1',
        [req.params.storeId, Math.round(w), Math.round(h)],
      );
    }

    const KINDS = ['aisle', 'zone', 'landmark', 'lane'];
    const clean = [];
    for (const it of items) {
      if (!KINDS.includes(it.kind)) return errorResponse(res, 400, `Bad kind: ${it.kind}`);
      if (typeof it.ref !== 'string' || !it.ref.trim()) {
        return errorResponse(res, 400, 'Every item needs a ref');
      }
      const inRange = (v) => typeof v === 'number' && v >= 0 && v <= 1;
      if (!it.hidden && (!inRange(it.x) || !inRange(it.y))) {
        // Refused, never clamped. A coordinate outside the floor is a bug
        // somewhere; turning it into a plausible one hides the bug and
        // invents a position.
        return errorResponse(res, 400, `${it.ref}: x and y must be between 0 and 1`);
      }
      clean.push({
        kind: it.kind,
        ref: it.ref.trim(),
        x: it.hidden ? null : it.x,
        y: it.hidden ? null : it.y,
        orientation: ['vertical', 'horizontal'].includes(it.orientation) ? it.orientation : null,
        size: typeof it.size === 'number' && it.size >= 0.3 && it.size <= 4 ? it.size : null,
        sizeAcross: typeof it.sizeAcross === 'number' && it.sizeAcross >= 0.3 && it.sizeAcross <= 4
          ? it.sizeAcross : null,
        labelTurn: ['up', 'down', 'flat'].includes(it.labelTurn) ? it.labelTurn : null,
        label: typeof it.label === 'string' && it.label.trim() ? it.label.trim() : null,
        hidden: it.hidden === true,
        note: typeof it.note === 'string' ? it.note.trim() || null : null,
      });
    }

    for (const c of clean) {
      await query(
        `INSERT INTO store_layout_overrides
           (store_id, kind, ref, x, y, orientation, size, size_across, label_turn, label, hidden, note,
            updated_by, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, now())
         ON CONFLICT (store_id, kind, ref) DO UPDATE SET
           x = EXCLUDED.x, y = EXCLUDED.y, orientation = EXCLUDED.orientation,
           size = EXCLUDED.size, size_across = EXCLUDED.size_across,
           label_turn = EXCLUDED.label_turn,
           label = EXCLUDED.label, hidden = EXCLUDED.hidden, note = EXCLUDED.note,
           updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [req.params.storeId, c.kind, c.ref, c.x, c.y, c.orientation, c.size, c.sizeAcross,
          c.labelTurn, c.label, c.hidden, c.note, req.user.id],
      );
    }

    await audit.record(req, {
      action: 'layout.save',
      targetType: 'store',
      targetId: req.params.storeId,
      before: null,
      after: { placed: clean.length, refs: clean.map((c) => `${c.kind}:${c.ref}`).slice(0, 40) },
      note: note || null,
    });

    successResponse(res, { saved: clean.length });
  } catch (error) {
    console.error('Admin layout save error:', error);
    errorResponse(res, 500, 'Failed to save the layout');
  }
});

// ── DELETE /api/admin/layout/:storeId/:kind/:ref ────────────
// Drop an override so the thing falls back to what shoppers said, or to the
// convention. NOT the same as hiding it.
router.delete('/:storeId/:kind/:ref', async (req, res) => {
  try {
    const r = await query(
      'DELETE FROM store_layout_overrides WHERE store_id = $1 AND kind = $2 AND ref = $3',
      [req.params.storeId, req.params.kind, decodeURIComponent(req.params.ref)],
    );
    if (r.rowCount) {
      await audit.record(req, {
        action: 'layout.clear_override',
        targetType: 'store',
        targetId: req.params.storeId,
        before: { ref: `${req.params.kind}:${req.params.ref}` },
        after: { ref: null },
      });
    }
    successResponse(res, { cleared: r.rowCount });
  } catch (error) {
    console.error('Admin layout clear error:', error);
    errorResponse(res, 500, 'Failed to clear the override');
  }
});

module.exports = router;
