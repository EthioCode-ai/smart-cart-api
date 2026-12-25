// src/routes/storeLayouts.js
// ============================================================
// AR Store Layout Contribution System
// Production-grade routes for crowd-sourced store mapping
// ============================================================

const express = require('express');
const { query, transaction, successResponse, errorResponse } = require('../models/db');
const { authenticate } = require('../middleware/auth');
const { landmarksForFormat, lanesForFormat } = require('../utils/storeLandmarks');
const { assembleLayout } = require('../utils/layoutAssembly');
const {
  zonesForFormat, applyPresumedWalls, backWallDepartments, shapeForZone,
  inferWallsFromStock, resolveWall, WALLS,
} = require('../utils/storeZones');
const { routeOrder } = require('../utils/routeOrder');
const { buildGraph, routeThrough, nodeId } = require('../utils/layoutGraph');
const { sortAisles, groupIntoBays, interpolateBays, bayOf, ladderBays } = require('../utils/aisleBays');
const {
  POINT_VALUES,
  awardPoints,
  checkFirstStoreBonus,
  checkBadges,
} = require('../services/pointsService');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// ── CONSTANTS ───────────────────────────────────────────────
// (POINT_VALUES moved to pointsService — see module imports above.)

const CONFIDENCE_INCREMENT = 5.0;   // Each confirmation adds this
const CONFIDENCE_DECREMENT = 10.0;  // Each report subtracts this
const CONFIDENCE_INITIAL = 50.0;    // Starting confidence for new data
const STALE_DAYS = 90;              // Data older than this gets reduced confidence

// ── HELPERS ─────────────────────────────────────────────────
// (awardPoints + checkFirstStoreBonus + checkBadges moved to
//  pointsService — see module imports above. matchDepartments and
//  updateStoreStats are layout-specific and stay here.)

// Update store layout stats
const updateStoreStats = async (storeId) => {
  await query(
    `INSERT INTO store_layout_stats (store_id, total_aisles, mapped_aisles, total_departments, total_products, total_contributions, unique_contributors, avg_confidence, last_contribution_at)
     SELECT
       $1,
       COUNT(DISTINCT sa.id),
       COUNT(DISTINCT sa.id) FILTER (WHERE sa.confidence_score >= 50),
       COUNT(DISTINCT ad.id),
       COUNT(DISTINCT ap.id),
       (SELECT COUNT(*) FROM layout_contributions WHERE store_id = $1 AND status = 'approved'),
       (SELECT COUNT(DISTINCT user_id) FROM layout_contributions WHERE store_id = $1),
       COALESCE(AVG(sa.confidence_score), 0),
       NOW()
     FROM store_aisles sa
     LEFT JOIN aisle_departments ad ON sa.id = ad.aisle_id
     LEFT JOIN aisle_products ap ON ad.id = ap.department_id
     WHERE sa.store_id = $1
     ON CONFLICT (store_id)
     DO UPDATE SET
       total_aisles = EXCLUDED.total_aisles,
       mapped_aisles = EXCLUDED.mapped_aisles,
       total_departments = EXCLUDED.total_departments,
       total_products = EXCLUDED.total_products,
       total_contributions = EXCLUDED.total_contributions,
       unique_contributors = EXCLUDED.unique_contributors,
       avg_confidence = EXCLUDED.avg_confidence,
       last_contribution_at = EXCLUDED.last_contribution_at,
       updated_at = NOW()`,
    [storeId]
  );
};

// Match OCR text to standard department names
const matchDepartments = async (ocrText) => {
  if (!ocrText || ocrText.trim().length === 0) return [];

  const text = ocrText.toLowerCase();

  const deptResult = await query(
    `SELECT department_name, display_name, common_aliases
     FROM department_reference
     ORDER BY sort_order`
  );

  const matched = [];
  for (const dept of deptResult.rows) {
    // Check department name
    if (text.includes(dept.department_name)) {
      matched.push(dept.department_name);
      continue;
    }
    // Check display name
    if (text.includes(dept.display_name.toLowerCase())) {
      matched.push(dept.department_name);
      continue;
    }
    // Check aliases
    const aliases = dept.common_aliases || [];
    for (const alias of aliases) {
      if (text.includes(alias.toLowerCase())) {
        matched.push(dept.department_name);
        break;
      }
    }
  }

  return [...new Set(matched)]; // deduplicate
};

// ═════════════════════════════════════════════════════════════
//  STORE LAYOUT ENDPOINTS
// ═════════════════════════════════════════════════════════════

// ── GET /api/store-layouts/:storeId/landmarks ───────────────
// The buttons a contributor taps. Offering the landmarks a store of this
// FORMAT actually has is what makes contribution one tap instead of typing
// "Customer Service" while standing in a shop - which is why the 9 Store 100
// landmarks arrived with no position at all.
router.get('/:storeId/landmarks', async (req, res) => {
  try {
    const store = await query(
      'SELECT id, name, format_key FROM stores WHERE id = $1', [req.params.storeId],
    );
    if (store.rows.length === 0) return errorResponse(res, 404, 'Store not found');

    const { landmarks, isPreset } = landmarksForFormat(store.rows[0].format_key);

    // Mark the ones already recorded, so a contributor sees what is left to do
    // rather than re-tapping what someone else already placed.
    const known = await query(
      `SELECT entrance_type, position_index, near_aisle, side, verified_count
         FROM store_entrances WHERE store_id = $1`, [req.params.storeId],
    );
    const byType = new Map(known.rows.map((r) => [r.entrance_type, r]));

    successResponse(res, {
      store: { id: store.rows[0].id, name: store.rows[0].name, formatKey: store.rows[0].format_key },
      // The lanes a shopper can tap. Named, not numbered, so two
      // contributors' walks describe the same lane and their votes combine.
      lanes: lanesForFormat(store.rows[0].format_key).lanes,
      // isPreset false means we had no list for this format and fell back to a
      // generic one; the client should say so rather than imply authority.
      isPreset,
      landmarks: landmarks.map((l) => {
        const r = byType.get(l.type);
        return {
          ...l,
          recorded: !!r,
          positionIndex: r?.position_index ?? null,
          nearAisle: r?.near_aisle ?? null,
          side: r?.side ?? null,
          verifiedCount: r?.verified_count ?? 0,
          // Recorded but unplaced is the state all 9 Store 100 landmarks are
          // in: we know the store has one, not where it is.
          needsPosition: !!r && r.position_index === null,
        };
      }),
    });
  } catch (error) {
    console.error('Get landmarks error:', error);
    errorResponse(res, 500, 'Failed to fetch landmarks');
  }
});

// ── POST /api/store-layouts/:storeId/walk ───────────────────
// Put a basket in walking order for one store.
//
// The ordering lives here and not in the app on purpose: routeOrder and
// storeZones carry the wall inference and the perimeter loop, and duplicating
// a hundred lines of that into an untested client would drift from it within a
// release. The app sends barcodes and renders what comes back.
//
// Body: { barcodes: ['0001', ...] }  (max 200)
router.post('/:storeId/walk', async (req, res) => {
  try {
    const { storeId } = req.params;
    const barcodes = Array.isArray(req.body?.barcodes)
      ? [...new Set(req.body.barcodes.filter((b) => typeof b === 'string' && b.trim()).map((b) => b.trim()))]
      : [];
    if (barcodes.length === 0) return errorResponse(res, 400, 'No items to route');
    if (barcodes.length > 200) return errorResponse(res, 400, 'Too many items');

    const store = await query('SELECT id, name, format_key FROM stores WHERE id = $1', [storeId]);
    if (store.rows.length === 0) return errorResponse(res, 404, 'Store not found');
    const formatKey = store.rows[0].format_key;

    // Where this store keeps each of the requested items. aisle_number is
    // per-store, which is the whole reason the route differs between #100 and
    // #2686 even for the same shopping list.
    const found = await query(
      `SELECT p.barcode, p.name, p.department, p.image_url, sp.aisle_number
         FROM products p
         LEFT JOIN store_prices sp ON sp.barcode = p.barcode AND sp.store_id = $2
        WHERE p.barcode = ANY($1::text[]) AND p.is_age_restricted = FALSE`,
      [barcodes, storeId],
    );

    // Walls for this store, from its own stock. Inference means a shopper gets
    // a perimeter route on day one, before anyone has mapped the store.
    const stock = await query(
      `SELECT sp.aisle_number, p.department, p.name
         FROM store_prices sp JOIN products p ON p.barcode = sp.barcode
        WHERE sp.store_id = $1 AND sp.aisle_number IS NOT NULL
          AND p.is_age_restricted = FALSE`,
      [storeId],
    );
    const inferred = inferWallsFromStock(stock.rows);

    const assembled = await query(
      'SELECT aisles, sections, points_of_interest FROM store_layout WHERE store_id = $1', [storeId],
    );
    const observed = new Map(
      (assembled.rows[0]?.aisles || [])
        .filter((a) => a.wallSource === 'observed')
        .map((a) => [a.aisle_number, a.wall]),
    );
    // Observed beats inferred; routeOrder puts anything unplaced with the grid.
    const wallOf = {};
    for (const [aisle, v] of Object.entries(inferred)) if (v.wall) wallOf[aisle] = v.wall;
    for (const [aisle, w] of observed) wallOf[aisle] = w;

    // ── Navigation proper, when the shop has been mapped ──────────────
    // routeOrder sorts a basket; it cannot say which END of an aisle to go in
    // by, cannot use a lane, and does not know which door you came in. When
    // there is a layout to walk, the graph answers all three.
    const sections = assembled.rows[0]?.sections || [];
    const graphLayout = {
      aisles: assembled.rows[0]?.aisles || [],
      lanes: sections.filter((x) => x.kind === 'lane'),
      landmarks: (assembled.rows[0]?.points_of_interest || []),
    };
    let navigation = null;
    if (graphLayout.aisles.length) {
      const graph = buildGraph(graphLayout);
      // The door the shopper came in by anchors everything downstream.
      const wanted = typeof req.body?.entrance === 'string' ? req.body.entrance : null;
      const doors = [...graph.nodes.values()].filter((n) => n.kind === 'door');
      const start = (wanted && graph.nodes.has(nodeId('door', wanted, 'front')))
        ? nodeId('door', wanted, 'front')
        : (doors[0]?.id || null);
      if (start) {
        const aisleRefs = [...new Set(found.rows.map((r) => r.aisle_number).filter(Boolean))];
        const r = routeThrough(graph, start, aisleRefs);
        navigation = {
          ...r,
          entrance: graph.nodes.get(start)?.ref || null,
          entranceWasChosen: !!wanted,
          doorsAvailable: doors.map((d) => d.ref),
        };
      }
    }

    const routed = routeOrder(
      found.rows.map((r) => ({
        barcode: r.barcode,
        name: r.name,
        department: r.department,
        imageUrl: r.image_url,
        aisle: r.aisle_number,
      })),
      { wallOf },
    );

    // Items the catalogue has but this store does not stock, or stocks without
    // an aisle. Saying so is more use than placing them somewhere invented.
    const unplaced = routed.items.filter((i) => !i.aisleLocated);
    const missing = barcodes.filter((b) => !found.rows.some((r) => r.barcode === b));

    successResponse(res, {
      store: { id: store.rows[0].id, name: store.rows[0].name, formatKey },
      items: routed.items,
      // front -> right -> back -> centre, as this basket actually touches them.
      wallsUsed: routed.wallsUsed,
      located: routed.located,
      unlocated: routed.unlocated,
      // Which way round the loop runs is still a convention until a shopper
      // walks the store; the app should not call this a verified route.
      routeIsConvention: routed.wallOrderIsConvention !== false,
      unplaced: unplaced.map((i) => i.barcode),
      notStocked: missing,
      backWallDepartments: backWallDepartments(formatKey),
      // Turn-by-turn through the mapped shop: which aisle, which END of it,
      // and the steps between. Null when the store has no layout yet, in
      // which case `items` above is still a usable aisle-sorted list.
      navigation,
      // Lanes the shopper can take between the front and the back.
      lanes: (assembled.rows[0]?.sections || [])
        .filter((x) => x.kind === 'lane')
        .map((c) => ({ ref: c.ref, between: c.between, connects: c.connects })),
    });
  } catch (error) {
    console.error('Walk route error:', error);
    errorResponse(res, 500, 'Failed to build a walking route');
  }
});

// ── GET /api/store-layouts/:storeId/zones ───────────────────
// The AREAS of a store, which store_aisles cannot hold: a Supercenter's
// Clothing, Home and Electronics floor, and the fresh departments that run
// along a wall rather than sitting between two aisles.
//
// A Neighborhood Market is deliberately offered no General Merchandise - it
// has none, and showing a Clothing button would invite a wrong contribution.
router.get('/:storeId/zones', async (req, res) => {
  try {
    const store = await query(
      'SELECT id, name, format_key FROM stores WHERE id = $1', [req.params.storeId],
    );
    if (store.rows.length === 0) return errorResponse(res, 404, 'Store not found');
    const formatKey = store.rows[0].format_key;

    const { zones, groups, isPreset, hasGeneralMerchandise } = zonesForFormat(formatKey);

    // What has already been recorded, so a contributor taps what is missing.
    const known = await query(
      'SELECT sections FROM store_layout WHERE store_id = $1', [req.params.storeId],
    );
    const recorded = new Map(
      (known.rows[0]?.sections || []).map((z) => [z.zone_key, z]),
    );

    successResponse(res, {
      store: { id: store.rows[0].id, name: store.rows[0].name, formatKey },
      isPreset,
      hasGeneralMerchandise,
      // Group order drives the accordion on the contribution screen: Fresh
      // first, then Apparel, Home, Electronics...
      groups,
      // The departments a shopper will find along the back wall of this format.
      // Routing uses it to cut straight to the back instead of walking the grid.
      backWall: backWallDepartments(formatKey),
      zones: zones.map((z) => {
        const r = recorded.get(z.key);
        return {
          ...z,
          recorded: !!r,
          // The wall shipped above is the CONVENTION for the format. Once a
          // contributor walks it, observedWall carries what they actually saw.
          observedWall: r?.wallSource === 'observed' ? r.wall : null,
          positionIndex: r?.position_index ?? null,
          nearAisle: r?.near_aisle ?? null,
          seenIn: r?.seenIn ?? 0,
        };
      }),
    });
  } catch (error) {
    console.error('Get zones error:', error);
    errorResponse(res, 500, 'Failed to fetch zones');
  }
});

// ── POST /api/store-layouts/:storeId/path ───────────────────
// One walk: the stops a contributor passed, in order, one tap each.
// Body: { path: [{ kind:'aisle'|'landmark'|'zone', ref, side?, wall? }, ...] }
//   side - which side of the walkway: left | right
//   wall - which outer edge of the store: front | back | left | right | centre
// A zone stop is how a shopper records "Dairy runs along the back wall" or
// "Women's Clothing is this whole corner", neither of which is an aisle.
router.post('/:storeId/path', async (req, res) => {
  try {
    const { storeId } = req.params;
    const path = req.body?.path;
    if (!Array.isArray(path) || path.length < 2) {
      // A single stop carries no ordering, which is the whole point of a walk.
      return errorResponse(res, 400, 'A path needs at least two stops');
    }
    if (path.length > 200) return errorResponse(res, 400, 'Path too long');

    const store = await query('SELECT id, format_key FROM stores WHERE id = $1', [storeId]);
    if (store.rows.length === 0) return errorResponse(res, 404, 'Store not found');
    const formatKey = store.rows[0].format_key;

    const result = await transaction(async (client) => {
      await client.query(
        `INSERT INTO layout_contributions (store_id, user_id, contribution_type, data, status)
         VALUES ($1, $2, 'path', $3, 'approved')`,
        [storeId, req.user.id, JSON.stringify({ path })],
      );

      // Re-assemble from every walk, not just this one: a layout is the
      // consensus of contributors, and one late walk can correct an early one.
      const walks = await client.query(
        `SELECT user_id, data FROM layout_contributions
          WHERE store_id = $1 AND contribution_type = 'path' AND status = 'approved'`,
        [storeId],
      );
      // What this store already agrees on, as ref -> 0..1. A later walk that
      // covers only part of the shop is stretched onto this instead of
      // scoring itself 0..1 and dragging its first aisle to the front.
      const known = await client.query(
        'SELECT aisles, points_of_interest FROM store_layout WHERE store_id = $1', [storeId],
      );
      const pinned = [
        ...(known.rows[0]?.aisles || []).map((a) => [a.aisle_number, a.position_index]),
        ...(known.rows[0]?.points_of_interest || []).map((l) => [l.entrance_type, l.position_index]),
      ].filter(([ref, idx]) => ref && typeof idx === 'number');
      const maxIdx = pinned.reduce((m, [, i]) => Math.max(m, i), 0);
      const anchors = {};
      if (maxIdx > 1) for (const [ref, idx] of pinned) anchors[ref] = (idx - 1) / (maxIdx - 1);

      // Fill the format's convention into any wall nobody recorded, and label
      // which walls were walked and which were assumed, so the client can draw
      // an observed back wall differently from a presumed one.
      const layout = applyPresumedWalls(
        assembleLayout(
          walks.rows.map((r) => ({ path: r.data?.path, userId: r.user_id })),
          { anchors },
        ),
        formatKey,
      );

      // Aisles: position and side only. Never create an aisle from a walk -
      // a mistyped tap would invent shelving that does not exist.
      for (const a of layout.aisles) {
        await client.query(
          `UPDATE store_aisles SET position_index = $3, aisle_side = COALESCE($4, aisle_side), updated_at = now()
            WHERE store_id = $1 AND aisle_number = $2`,
          [storeId, a.aisle_number, a.position_index,
           (a.side === 'left' || a.side === 'right') ? a.side : null],
        );
      }

      // Landmarks: upsert, because a walk is often the first time we learn the
      // store has one. verified_count rises with each walk that saw it.
      for (const l of layout.landmarks) {
        const existing = await client.query(
          'SELECT id FROM store_entrances WHERE store_id = $1 AND entrance_type = $2 LIMIT 1',
          [storeId, l.entrance_type],
        );
        if (existing.rows.length) {
          await client.query(
            `UPDATE store_entrances SET position_index = $2, near_aisle = $3, side = $4,
                    verified_count = $5, updated_at = now() WHERE id = $1`,
            [existing.rows[0].id, l.position_index, l.near_aisle, l.side, l.seenIn],
          );
        } else {
          await client.query(
            `INSERT INTO store_entrances (store_id, entrance_type, position_description,
               position_index, near_aisle, side, created_by, verified_count)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [storeId, l.entrance_type, l.entrance_type.replace(/_/g, ' '),
             l.position_index, l.near_aisle, l.side, req.user.id, l.seenIn],
          );
        }
      }

      // The assembled plan, for the client to draw without re-deriving it.
      // sections has been an empty jsonb column since the table was created;
      // zones are what it is for. They cannot go in store_aisles - a zone has
      // no aisle number and spans a wall rather than sitting at one position.
      await client.query(
        `INSERT INTO store_layout (store_id, aisles, points_of_interest, sections, updated_at)
         VALUES ($1, $2, $3, $4, now())
         ON CONFLICT (store_id) DO UPDATE SET
           aisles = EXCLUDED.aisles,
           points_of_interest = EXCLUDED.points_of_interest,
           sections = EXCLUDED.sections,
           updated_at = now()`,
        [storeId, JSON.stringify(layout.aisles), JSON.stringify(layout.landmarks),
         // Zones and lanes share the sections column, told apart by
         // `kind`. A zone is an AREA; a cross-aisle is a CONNECTOR between two
         // runs. Neither fits store_aisles, which wants an aisle number.
         JSON.stringify([
           ...layout.zones,
           ...layout.lanes.map((c) => ({ ...c, kind: 'lane' })),
         ])],
      );

      return layout;
    });

    await updateStoreStats(storeId);
    successResponse(res, {
      accepted: true,
      walkCount: result.walkCount,
      contributorCount: result.contributorCount,
      aislesPlaced: result.aisles.length,
      landmarksPlaced: result.landmarks.length,
      zonesPlaced: result.zones.length,
      lanesPlaced: result.lanes.length,
      // Aisles a contributor gave an end for, which is what makes a
      // serpentine route possible rather than a there-and-back one.
      aisleEndsPlaced: result.aisles.filter((a) => a.entryEnd).length,
      // Walks that could be tied to ground already pinned. If this stays at
      // zero the plan is fragments stitched together, not one agreed map.
      anchoredWalks: result.anchoredWalks,
      // Which outer edges this store has now actually been walked along.
      wallsObserved: result.wallsObserved,
      backWallRecorded: result.byWall.back,
    });
  } catch (error) {
    console.error('Submit path error:', error);
    errorResponse(res, 500, 'Failed to record the walk');
  }
});

// ── GET /api/store-layouts/:storeId ─────────────────────────
// Get the complete layout for a store (aisles, departments, products)

router.get('/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;

    // Verify store exists
    const storeCheck = await query(
      'SELECT id, name, google_place_id, format_key, floor_w, floor_h FROM stores WHERE id = $1',
      [storeId]
    );

    if (storeCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    const store = storeCheck.rows[0];

    // Get entrances
    const entrancesResult = await query(
      `SELECT * FROM store_entrances WHERE store_id = $1 ORDER BY entrance_type`,
      [storeId]
    );

    // Get aisles with departments and products
    const aislesResult = await query(
      `SELECT
         sa.id as aisle_id, sa.aisle_number, sa.aisle_label,
         sa.position_index, sa.confidence_score as aisle_confidence,
         sa.verified_count as aisle_verified,
         ad.id as dept_id, ad.department_name, ad.confidence_score as dept_confidence,
         ap.id as product_id, ap.product_category, ap.product_subcategory
       FROM store_aisles sa
       LEFT JOIN aisle_departments ad ON sa.id = ad.aisle_id
       LEFT JOIN aisle_products ap ON ad.id = ap.department_id
       WHERE sa.store_id = $1 AND sa.confidence_score >= 20
       ORDER BY sa.position_index NULLS LAST, sa.aisle_number, ad.department_name`,
      [storeId]
    );

    // Group into nested structure
    const aislesMap = {};
    for (const row of aislesResult.rows) {
      if (!aislesMap[row.aisle_id]) {
        aislesMap[row.aisle_id] = {
          id: row.aisle_id,
          aisleNumber: row.aisle_number,
          aisleLabel: row.aisle_label,
          positionIndex: row.position_index,
          confidence: parseFloat(row.aisle_confidence),
          verifiedCount: row.aisle_verified,
          departments: {},
        };
      }

      if (row.dept_id && !aislesMap[row.aisle_id].departments[row.dept_id]) {
        aislesMap[row.aisle_id].departments[row.dept_id] = {
          id: row.dept_id,
          name: row.department_name,
          confidence: parseFloat(row.dept_confidence),
          products: [],
        };
      }

      if (row.product_id && row.dept_id) {
        aislesMap[row.aisle_id].departments[row.dept_id].products.push({
          id: row.product_id,
          category: row.product_category,
          subcategory: row.product_subcategory,
        });
      }
    }

    // Convert departments map to array
    const aisles = Object.values(aislesMap).map(aisle => ({
      ...aisle,
      departments: Object.values(aisle.departments),
    }));

    // ── Walls: which outer edge of the store each aisle sits on ──────────
    // A one-dimensional order with left/right sides describes ONE walkway. A
    // Supercenter is a loop around the outer edges with a grid inside it, so
    // the map needs to know which edge an aisle is on - above all the back
    // wall, where the coolers put Dairy, Meat and Deli.
    //
    // Three sources of evidence, strongest first:
    //   observed   - a contributor walked it and tapped the wall
    //   inferred   - this store's own stock implies it (Store 100's A25-A29
    //                hold fresh milk; A6 holds frozen fish, so it is centre)
    //   convention - what a store of this format usually looks like
    //
    // Inference means walls work on day one, before anybody has contributed.
    // It is per-store and not per-format for a reason: A1 is produce at Store
    // 100 but fresh milk and cut meat at #2686, so the convention would be
    // wrong there.
    const stock = await query(
      `SELECT sp.aisle_number, p.department, p.name
         FROM store_prices sp JOIN products p ON p.barcode = sp.barcode
        WHERE sp.store_id = $1 AND sp.aisle_number IS NOT NULL
          AND p.is_age_restricted = FALSE`,
      [storeId]
    );
    const inferred = inferWallsFromStock(stock.rows);

    const assembled = await query(
      // points_of_interest IS SELECTED, AND WAS NOT.
      // placementByLandmark below reads assembled.rows[0].points_of_interest,
      // which this query never asked for - so it was always undefined and
      // every landmark placement a contributor made (carts, restrooms, the
      // bank) was silently dropped on the way to the app. The same omission
      // was in the other store_layout read above.
      'SELECT aisles, sections, points_of_interest FROM store_layout WHERE store_id = $1', [storeId]
    );
    // THE PAIRING THIS STORE ACTUALLY USES.
    // bayOf() applies the odd-even convention our chains follow, which is a
    // convention and not a measurement. A contributor who reads the signs and
    // pairs A2|A3 has told us something we did not know, and re-deriving it
    // from the numbers would throw that away on the next page load.
    const recordedBay = new Map(
      (assembled.rows[0]?.aisles || [])
        .filter((a) => typeof a.bay === 'string' && a.bay)
        .map((a) => [a.aisle_number, a.bay]),
    );

    // Declared here, not further down, because the override merge below
    // needs it: a const read before its declaration is a ReferenceError at
    // request time, which loads clean and fails on every call.
    const observedByAisle = new Map(
      (assembled.rows[0]?.aisles || [])
        .filter((a) => a.wallSource === 'observed')
        .map((a) => [a.aisle_number, a.wall])
    );

    // WHERE SOMEBODY DRAGGED IT.
    // The aisles above are built from the store_aisles TABLE, which has no
    // coordinates - the placements live in store_layout.aisles, the assembled
    // jsonb. Without this merge a shopper could drag a whole store into shape
    // and the store map would still show the deduced layout, which is most of
    // the way to not having built the feature.
    // An operator's placement is one decision, not a crowd. The number only
    // has to beat any plausible contributor count in the client's
    // "more people placed it wins" comparison; `source` carries the truth.
    const ADMIN_PRECEDENCE = 1e6;
    const overrideByZone = new Map();

    const placementByAisle = new Map(
      (assembled.rows[0]?.aisles || [])
        .filter((a) => typeof a.x === 'number' && typeof a.y === 'number')
        .map((a) => [a.aisle_number, {
          x: a.x, y: a.y, orientation: a.orientation, size: a.size ?? null, placedBy: a.placedBy || 0,
        }]),
    );
    const placementByLandmark = new Map(
      (assembled.rows[0]?.points_of_interest || [])
        .filter((l) => typeof l.x === 'number' && typeof l.y === 'number')
        .map((l) => [l.entrance_type, {
          x: l.x, y: l.y, size: l.size ?? null, placedBy: l.placedBy || 0,
        }]),
    );

    // ── WHAT THE OPERATOR PLACED, WHICH OUTRANKS ALL OF IT ──────
    //
    // store_layout_overrides existed and NOTHING READ IT. Its own migration
    // says it is "a separate table so walk re-assembly can't revert admin
    // placements" - but the only file that ever queried it was the admin
    // editor itself, so every floor plan an operator drew was saved,
    // redisplayed to that operator, and never seen by a single shopper. The
    // editor was a closed loop.
    //
    // An override wins outright. That is the whole point of the table: a
    // member of staff who has corrected a layout should not be outvoted by
    // the taps that produced the wrong one.
    //
    // APPLIED TO EVERY FACE OF THE BAY, which is not a detail. The editor
    // keys an aisle override by the BAY ("A1|A2") because one drag moves the
    // whole corridor. The client picks a winner between the two faces by
    // placedBy - "the face more people placed wins" - so writing the override
    // onto one face only would let a walked sibling with a higher count beat
    // it and put the corridor back where the operator moved it from. Both
    // faces carry identical coordinates, so that comparison cannot matter.
    const overrides = await query(
      `SELECT kind, ref, x::float AS x, y::float AS y, orientation,
              size::float AS size, size_across::float AS size_across,
              label_turn, label, hidden
         FROM store_layout_overrides WHERE store_id = $1`,
      [storeId],
    );

    const bayFor = (n) => recordedBay.get(n) || bayOf(n);
    const hiddenRefs = new Set();

    for (const o of overrides.rows) {
      if (o.hidden) { hiddenRefs.add(`${o.kind}|${o.ref}`); continue; }
      if (typeof o.x !== 'number' || typeof o.y !== 'number') continue;

      if (o.kind === 'aisle') {
        // ref is a bay ("A1|A2") or a single aisle number. Either way, every
        // face of that corridor gets the same placement.
        const faces = String(o.ref).includes('|')
          ? String(o.ref).split('|')
          : [String(o.ref)];
        const bay = String(o.ref).includes('|') ? String(o.ref) : bayFor(String(o.ref));
        const targets = new Set(faces);
        for (const a of aisles) if (bayFor(a.aisleNumber) === bay) targets.add(a.aisleNumber);
        for (const face of targets) {
          placementByAisle.set(face, {
            x: o.x, y: o.y,
            orientation: o.orientation || null,
            size: o.size ?? null,
            sizeAcross: o.size_across ?? null,
            // Not a count of people. An operator placement is one decision
            // that outranks any number of taps, and `source` says which it
            // is rather than dressing it up as a crowd.
            placedBy: ADMIN_PRECEDENCE,
            source: 'admin',
          });
        }
      } else if (o.kind === 'landmark') {
        placementByLandmark.set(o.ref, {
          x: o.x, y: o.y, size: o.size ?? null, sizeAcross: o.size_across ?? null,
          placedBy: ADMIN_PRECEDENCE, source: 'admin',
        });
      } else if (o.kind === 'zone') {
        overrideByZone.set(o.ref, {
          x: o.x, y: o.y,
          orientation: o.orientation || null,
          size: o.size ?? null,
          sizeAcross: o.size_across ?? null,
          labelTurn: o.label_turn || null,
          label: o.label || null,
          source: 'admin',
        });
      }
      // 'lane' overrides are stored but nothing renders lanes yet; they are
      // deliberately left alone rather than guessed at.
    }


    // AISLES THE CATALOGUE DOES NOT HOLD, BUT A SHOPPER STOOD IN.
    // The list above comes from store_aisles, and a row only lands there once
    // something has been PRICED in that aisle - Store 100 reaches A31 while
    // holding 26 A-numbers, so A14 and A24 have no row at all. A walk is
    // deliberately forbidden from creating one ("never create an aisle from a
    // walk": a mistyped tap must not invent shelving), which left a hole: a
    // contributor could pin A14, the assembly would keep it in
    // store_layout.aisles, and this endpoint would never mention it again.
    // The pin was accepted and then invisible.
    //
    // So placements are surfaced from the assembled jsonb even with no
    // catalogue row, flagged `shopper` and carrying no departments or
    // products - because we genuinely hold none for them. The catalogue stays
    // the record of what we have priced; this is the record of where people
    // say things are, and they are not the same claim.
    const catalogued = new Set(aisles.map((a) => a.aisleNumber));
    for (const [aisleNumber, placement] of placementByAisle) {
      if (catalogued.has(aisleNumber)) continue;
      aisles.push({
        id: null,
        aisleNumber,
        aisleLabel: null,
        positionIndex: (assembled.rows[0]?.aisles || [])
          .find((a) => a.aisle_number === aisleNumber)?.position_index ?? null,
        confidence: 0,
        verifiedCount: placement.placedBy,
        departments: [],
        source: 'shopper',
      });
    }

    const wallFor = (aisleNumber) => {
      const key = String(aisleNumber || '').trim().toUpperCase();
      const inf = inferred[key];
      return resolveWall([
        { wall: 'centre', wallSource: 'convention' },
        inf && inf.wall ? { wall: inf.wall, wallSource: 'inferred', share: inf.share } : null,
        observedByAisle.has(key) ? { wall: observedByAisle.get(key), wallSource: 'observed' } : null,
      ]);
    };

    // Get stats
    const statsResult = await query(
      `SELECT * FROM store_layout_stats WHERE store_id = $1`,
      [storeId]
    );

    const stats = statsResult.rows[0] || {
      total_aisles: 0,
      mapped_aisles: 0,
      total_departments: 0,
      total_contributions: 0,
      unique_contributors: 0,
      avg_confidence: 0,
    };

    const entrances = entrancesResult.rows.map(e => ({
      id: e.id,
      type: e.entrance_type,
      description: e.position_description,
      latitude: parseFloat(e.latitude) || null,
      longitude: parseFloat(e.longitude) || null,
      // Where in the walk it sits and which aisle it is beside. A lat/long is
      // useless indoors - 10-30 m of error inside a steel-framed store is
      // wider than an aisle - so "past aisle 20" is what a shopper can use.
      positionIndex: e.position_index ?? null,
      nearAisle: e.near_aisle ?? null,
      side: e.side ?? null,
      ...(placementByLandmark.get(e.entrance_type) || { x: null, y: null, size: null, placedBy: 0 }),
      verifiedCount: e.verified_count,
    })).filter((e) => !hiddenRefs.has(`landmark|${e.type}`));

    successResponse(res, {
      store: {
        id: store.id,
        name: store.name,
        googlePlaceId: store.google_place_id,
      },
      layout: {
        // THE SHAPE EVERY FRACTION IS A FRACTION OF.
        // Placements are 0..1, which is portable only if both ends agree
        // what they are a proportion of. Null means the default the editor
        // has always drawn, so a store nobody has resized is unchanged.
        floor: (store.floor_w && store.floor_h)
          ? { w: store.floor_w, h: store.floor_h }
          : null,
        entrances,
        // Sequential, the way a shopper reads them. The SQL ordered by
        // position_index then by STRING, so the app was receiving
        // A2, A3 ... A25, A1, A26 - neither sequential nor positional.
        aisles: sortAisles(aisles.map((a) => a.aisleNumber))
          .map((n) => aisles.find((a) => a.aisleNumber === n))
          .filter(Boolean)
          // Hidden by an operator: by its own number, or by the bay, since
          // hiding a corridor hides both of its faces.
          .filter((a) => !hiddenRefs.has(`aisle|${a.aisleNumber}`)
            && !hiddenRefs.has(`aisle|${recordedBay.get(a.aisleNumber) || bayOf(a.aisleNumber)}`))
          .map((a) => ({
            ...a,
            ...wallFor(a.aisleNumber),
            bay: recordedBay.get(a.aisleNumber) || bayOf(a.aisleNumber),
            // null when nobody has placed it, never a position worked out
            // from the order taps arrived in.
            ...(placementByAisle.get(a.aisleNumber) || { x: null, y: null, orientation: null, size: null, placedBy: 0 }),
          })),

        // CORRIDORS, NOT FACES. A1 and A2 are two sides of one walkway, so
        // 26 aisle numbers at Store 100 are about 16 places to walk. Items
        // on both faces are one visit, not two.
        //
        // Bays nobody has pinned are placed between the ones somebody has -
        // map A1|A2 and A5|A6 and the numbering already says where A3|A4 is -
        // and are marked `inferred` rather than passed off as walked.
        bays: (() => {
          const all = groupIntoBays(aisles.map((a) => a.aisleNumber));
          const pinned = all
            .map((b) => {
              const face = b.faces
                .map((f) => aisles.find((a) => a.aisleNumber === f))
                .find((a) => a && typeof a.positionIndex === 'number');
              return face ? { bay: b.bay, position: face.positionIndex } : null;
            })
            .filter(Boolean);
          const placed = interpolateBays(pinned, all.map((b) => b.bay));
          const byBay = new Map(placed.map((x) => [x.bay, x]));
          return all.map((b) => ({ ...b, ...(byBay.get(b.bay) || {}) }));
        })(),

        // EVERY CORRIDOR THE NUMBERING IMPLIES, for the contributor's button
        // list. `bays` above is what we hold stock for; this is what the shop
        // actually has. A shopper in front of A14 needs a button whether or
        // not we have priced anything in it, and the ladder stops at the
        // store's own highest number so it cannot offer a run that is not
        // there. Gap bays carry facesSeen 0 and source 'gap'.
        bayLadder: ladderBays(aisles.map((a) => a.aisleNumber)),
        // The store's outer edges, so the client can draw a perimeter loop
        // rather than one straight corridor. Aisles the evidence does not
        // place are simply absent rather than defaulted onto a wall.
        walls: WALLS.reduce((acc, w) => {
          acc[w] = Object.entries(inferred)
            .filter(([aisleNumber, v]) => (observedByAisle.get(aisleNumber) || v.wall) === w)
            .map(([aisleNumber]) => aisleNumber)
            .sort((x, y) => x.localeCompare(y, undefined, { numeric: true }));
          return acc;
        }, {}),
        // Areas with no aisle number: a Supercenter's Clothing, Home and
        // Electronics floor, and the fresh departments that run along a wall.
        // `shape` says whether this is a counter running a wall or an area a
        // shopper walks into, so the floor plan does not draw a Deli the size
        // of Produce. It lives with the zone model, not in the app.
        // An operator's placement replaces the assembled one, and a zone
        // they marked hidden stops being sent at all - a shop that has no
        // Deli should not have a Deli drawn on its map because the format
        // usually does.
        zones: (assembled.rows[0]?.sections || [])
          .filter((x) => x.kind !== 'lane')
          .filter((z) => !hiddenRefs.has(`zone|${z.zone_key}`))
          .map((z) => {
            const o = overrideByZone.get(z.zone_key);
            return {
              ...z,
              shape: shapeForZone(z.zone_key),
              ...(o ? {
                x: o.x, y: o.y,
                orientation: o.orientation ?? z.orientation ?? null,
                size: o.size ?? z.size ?? null,
                sizeAcross: o.sizeAcross ?? z.sizeAcross ?? null,
                labelTurn: o.labelTurn ?? z.labelTurn ?? null,
                label: o.label ?? z.label ?? null,
                source: 'admin',
              } : {}),
            };
          })
          // A zone the operator placed that the assembly never produced.
          .concat([...overrideByZone.entries()]
            .filter(([key]) => !hiddenRefs.has(`zone|${key}`)
              && !(assembled.rows[0]?.sections || []).some((z) => z.zone_key === key))
            .map(([key, o]) => ({
              zone_key: key,
              kind: 'zone',
              shape: shapeForZone(key),
              x: o.x, y: o.y,
              orientation: o.orientation,
              size: o.size,
              sizeAcross: o.sizeAcross,
              labelTurn: o.labelTurn,
              label: o.label,
              source: 'admin',
            }))),
        // Lanes: connectors that cut across the runs. A route can use one to
        // reach the back wall directly instead of going round the perimeter.
        lanes: (assembled.rows[0]?.sections || []).filter((x) => x.kind === 'lane'),
        backWallDepartments: backWallDepartments(store.format_key),
        // How much of this floor a person actually put somewhere, as opposed
        // to deduced. Zero means the map is still entirely a deduction.
        placedCount: placementByAisle.size + placementByLandmark.size
          + (assembled.rows[0]?.sections || []).filter((z) => typeof z.x === 'number').length,
        stats: {
          totalAisles: stats.total_aisles,
          mappedAisles: stats.mapped_aisles,
          totalDepartments: stats.total_departments,
          totalContributions: stats.total_contributions,
          uniqueContributors: stats.unique_contributors,
          avgConfidence: parseFloat(stats.avg_confidence) || 0,
          completionPercentage: stats.total_aisles > 0
            ? Math.round((stats.mapped_aisles / stats.total_aisles) * 100)
            : 0,
        },
      },
    });
  } catch (error) {
    console.error('Get store layout error:', error);
    errorResponse(res, 500, 'Failed to fetch store layout');
  }
});

// ── POST /api/store-layouts/:storeId/aisles ─────────────────
// Add a new aisle to a store (manual tagging)

router.post('/:storeId/aisles', async (req, res) => {
  try {
    const { storeId } = req.params;
    const { aisleNumber, aisleLabel, departments, positionIndex, aisleSide } = req.body;

    if (!aisleNumber) {
      return errorResponse(res, 400, 'Aisle number is required');
    }

    // Normalize aisleSide to the locked 'left'/'right'/null convention.
    // Defends against client-side casing drift; the DB CHECK constraint
    // would reject anything else, but normalizing avoids a constraint
    // violation round-trip.
    const normalizedSide = ['left', 'right'].includes((aisleSide || '').toLowerCase())
      ? aisleSide.toLowerCase()
      : null;

    // Verify store exists
    const storeCheck = await query('SELECT id FROM stores WHERE id = $1', [storeId]);
    if (storeCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    const result = await transaction(async (client) => {
      // Check if aisle already exists. IS NOT DISTINCT FROM matches NULL=NULL,
      // mirroring the UNIQUE NULLS NOT DISTINCT constraint semantics.
      const existing = await client.query(
        'SELECT id FROM store_aisles WHERE store_id = $1 AND aisle_number = $2 AND aisle_side IS NOT DISTINCT FROM $3',
        [storeId, aisleNumber.toString(), normalizedSide]
      );

      let aisleId;
      let isNew = false;

      if (existing.rows.length > 0) {
        // Aisle exists — increment confidence and verified count
        aisleId = existing.rows[0].id;
        await client.query(
          `UPDATE store_aisles SET
             confidence_score = LEAST(confidence_score + $1, 100),
             verified_count = verified_count + 1,
             aisle_label = COALESCE($2, aisle_label),
             last_verified_at = NOW(),
             updated_at = NOW()
           WHERE id = $3`,
          [CONFIDENCE_INCREMENT, aisleLabel, aisleId]
        );
      } else {
        // Create new aisle
        isNew = true;
        const aisleResult = await client.query(
          `INSERT INTO store_aisles (store_id, aisle_number, aisle_label, aisle_side, position_index, confidence_score, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id`,
          [storeId, aisleNumber.toString(), aisleLabel, normalizedSide, positionIndex, CONFIDENCE_INITIAL, req.user.id]
        );
        aisleId = aisleResult.rows[0].id;
      }

      // Add departments if provided
      const addedDepts = [];
      if (departments && departments.length > 0) {
        for (const deptName of departments) {
          const normalized = deptName.toLowerCase().trim();
          try {
            const deptResult = await client.query(
              `INSERT INTO aisle_departments (aisle_id, store_id, department_name, confidence_score, created_by)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (aisle_id, department_name)
               DO UPDATE SET
                 confidence_score = LEAST(aisle_departments.confidence_score + $6, 100),
                 verified_count = aisle_departments.verified_count + 1,
                 last_verified_at = NOW(),
                 updated_at = NOW()
               RETURNING id, department_name`,
              [aisleId, storeId, normalized, CONFIDENCE_INITIAL, req.user.id, CONFIDENCE_INCREMENT]
            );
            addedDepts.push(deptResult.rows[0]);
          } catch (deptErr) {
            console.error('Failed to add department:', deptName, deptErr.message);
          }
        }
      }

      // Record contribution
      const contribResult = await client.query(
        `INSERT INTO layout_contributions (store_id, user_id, aisle_id, contribution_type, data, status, points_awarded)
         VALUES ($1, $2, $3, 'manual', $4, 'approved', $5)
         RETURNING id`,
        [storeId, req.user.id, aisleId, JSON.stringify({ aisleNumber, aisleLabel, departments }), POINT_VALUES.aisle_manual]
      );

      return { aisleId, isNew, addedDepts, contributionId: contribResult.rows[0].id };
    });

    // Award points
    const pointResult = await awardPoints(
      req.user.id,
      POINT_VALUES.aisle_manual,
      'aisle_manual',
      result.contributionId,
      storeId
    );

    // Check first store bonus
    if (await checkFirstStoreBonus(req.user.id, storeId)) {
      await awardPoints(req.user.id, POINT_VALUES.first_store_bonus, 'first_store_bonus', null, storeId);
      pointResult.totalPoints += POINT_VALUES.first_store_bonus;
      pointResult.bonuses = [{ type: 'first_store_bonus', points: POINT_VALUES.first_store_bonus }];
    }

    // Update stats and check badges
    await updateStoreStats(storeId);
    const badges = await checkBadges(req.user.id, storeId);

    successResponse(res, {
      aisle: {
        id: result.aisleId,
        aisleNumber,
        aisleLabel,
        isNew: result.isNew,
        departments: result.addedDepts,
      },
      points: pointResult,
      badges,
    }, 201);
  } catch (error) {
    console.error('Add aisle error:', error);
    errorResponse(res, 500, 'Failed to add aisle');
  }
});

// ── POST /api/store-layouts/:storeId/aisles/scan ────────────
// Submit an OCR scan of an aisle sign

router.post('/:storeId/aisles/scan', async (req, res) => {
  try {
    const { storeId } = req.params;
    const { aisleNumber, ocrConfidence, imageUrl, aisleSide } = req.body;
    // Truncate OCR text to fit VARCHAR(255) column
    const ocrText = (req.body.ocrText || '').substring(0, 250);

    if (!aisleNumber || !ocrText) {
      return errorResponse(res, 400, 'Aisle number and OCR text are required');
    }

    // Normalize aisleSide to the locked 'left'/'right'/null convention.
    // The DB CHECK constraint would reject anything else; normalize first
    // to avoid a constraint-violation round-trip.
    const normalizedSide = ['left', 'right'].includes((aisleSide || '').toLowerCase())
      ? aisleSide.toLowerCase()
      : null;

    // Verify store exists
    const storeCheck = await query('SELECT id FROM stores WHERE id = $1', [storeId]);
    if (storeCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    // Match OCR text to departments
    const matchedDepartments = await matchDepartments(ocrText);

    const result = await transaction(async (client) => {
      // Upsert aisle. ON CONFLICT target updated to match the new
      // UNIQUE NULLS NOT DISTINCT (store_id, aisle_number, aisle_side)
      // constraint installed by the Phase 2 PR 1 migration. The OLD
      // (store_id, aisle_number) constraint is gone — leaving the OLD
      // ON CONFLICT clause in place would cause runtime errors on any
      // aisle scan after that migration ran.
      const aisleResult = await client.query(
        `INSERT INTO store_aisles (store_id, aisle_number, aisle_label, aisle_side, confidence_score, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (store_id, aisle_number, aisle_side)
         DO UPDATE SET
           confidence_score = LEAST(store_aisles.confidence_score + $7, 100),
           aisle_label = COALESCE($3, store_aisles.aisle_label),
           verified_count = store_aisles.verified_count + 1,
           last_verified_at = NOW(),
           updated_at = NOW()
         RETURNING id, (xmax = 0) as is_new`,
        [storeId, aisleNumber.toString(), ocrText, normalizedSide, CONFIDENCE_INITIAL + 10, req.user.id, CONFIDENCE_INCREMENT + 5]
      );

      const aisleId = aisleResult.rows[0].id;
      const isNew = aisleResult.rows[0].is_new;

      // Add matched departments
      const addedDepts = [];
      for (const deptName of matchedDepartments) {
        try {
          const deptResult = await client.query(
            `INSERT INTO aisle_departments (aisle_id, store_id, department_name, confidence_score, created_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (aisle_id, department_name)
             DO UPDATE SET
               confidence_score = LEAST(aisle_departments.confidence_score + $6, 100),
               verified_count = aisle_departments.verified_count + 1,
               last_verified_at = NOW(),
               updated_at = NOW()
             RETURNING id, department_name`,
            [aisleId, storeId, deptName, CONFIDENCE_INITIAL + 10, req.user.id, CONFIDENCE_INCREMENT + 5]
          );
          addedDepts.push(deptResult.rows[0]);

          // Auto-add common products for the department
          const deptRef = await client.query(
            `SELECT common_aliases FROM department_reference WHERE department_name = $1`,
            [deptName]
          );

          if (deptRef.rows.length > 0) {
            const aliases = deptRef.rows[0].common_aliases || [];
            for (const alias of aliases.slice(0, 5)) {
              try {
                await client.query(
                  `INSERT INTO aisle_products (department_id, product_category, created_by)
                   VALUES ($1, $2, $3)
                   ON CONFLICT (department_id, product_category) DO NOTHING`,
                  [deptResult.rows[0].id, alias, req.user.id]
                );
              } catch (prodErr) {
                // Ignore duplicates
              }
            }
          }
        } catch (deptErr) {
          console.error('Failed to add scanned department:', deptName, deptErr.message);
        }
      }

      // Record contribution
      const contribResult = await client.query(
        `INSERT INTO layout_contributions
           (store_id, user_id, aisle_id, contribution_type, ocr_text, ocr_confidence, image_url, data, status, points_awarded)
         VALUES ($1, $2, $3, 'scan', $4, $5, $6, $7, 'approved', $8)
         RETURNING id`,
        [
          storeId, req.user.id, aisleId, ocrText, ocrConfidence || null, imageUrl || null,
          JSON.stringify({ aisleNumber, matchedDepartments }), POINT_VALUES.aisle_scan,
        ]
      );

      return { aisleId, isNew, addedDepts, contributionId: contribResult.rows[0].id };
    });

    // Award points
    const pointResult = await awardPoints(
      req.user.id,
      POINT_VALUES.aisle_scan,
      'aisle_scan',
      result.contributionId,
      storeId
    );

    // Check first store bonus
    if (await checkFirstStoreBonus(req.user.id, storeId)) {
      await awardPoints(req.user.id, POINT_VALUES.first_store_bonus, 'first_store_bonus', null, storeId);
      pointResult.bonuses = [{ type: 'first_store_bonus', points: POINT_VALUES.first_store_bonus }];
    }

    // Update stats and check badges
    await updateStoreStats(storeId);
    const badges = await checkBadges(req.user.id, storeId);

    successResponse(res, {
      aisle: {
        id: result.aisleId,
        aisleNumber,
        isNew: result.isNew,
        departments: result.addedDepts,
        ocrMatches: matchedDepartments,
      },
      points: pointResult,
      badges,
    }, 201);
  } catch (error) {
    console.error('Scan aisle error:', error);
    errorResponse(res, 500, 'Failed to process aisle scan');
  }
});

// ── POST /api/store-layouts/:storeId/aisles/:aisleId/confirm
// Confirm existing aisle data is correct

router.post('/:storeId/aisles/:aisleId/confirm', async (req, res) => {
  try {
    const { storeId, aisleId } = req.params;
    const { departments } = req.body; // Optional: specific departments to confirm

    // Check aisle exists
    const aisleCheck = await query(
      'SELECT id FROM store_aisles WHERE id = $1 AND store_id = $2',
      [aisleId, storeId]
    );

    if (aisleCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Aisle not found');
    }

    // Check user hasn't already confirmed this aisle recently (24h)
    const recentConfirm = await query(
      `SELECT id FROM layout_contributions
       WHERE store_id = $1 AND user_id = $2 AND aisle_id = $3
         AND contribution_type = 'confirm'
         AND created_at > NOW() - INTERVAL '24 hours'`,
      [storeId, req.user.id, aisleId]
    );

    if (recentConfirm.rows.length > 0) {
      return errorResponse(res, 429, 'You already confirmed this aisle recently. Try again in 24 hours.');
    }

    await transaction(async (client) => {
      // Boost aisle confidence
      await client.query(
        `UPDATE store_aisles SET
           confidence_score = LEAST(confidence_score + $1, 100),
           verified_count = verified_count + 1,
           last_verified_at = NOW(),
           updated_at = NOW()
         WHERE id = $2`,
        [CONFIDENCE_INCREMENT, aisleId]
      );

      // Boost department confidence if specified
      if (departments && departments.length > 0) {
        for (const deptName of departments) {
          await client.query(
            `UPDATE aisle_departments SET
               confidence_score = LEAST(confidence_score + $1, 100),
               verified_count = verified_count + 1,
               last_verified_at = NOW(),
               updated_at = NOW()
             WHERE aisle_id = $2 AND department_name = $3`,
            [CONFIDENCE_INCREMENT, aisleId, deptName.toLowerCase()]
          );
        }
      } else {
        // Boost all departments for this aisle
        await client.query(
          `UPDATE aisle_departments SET
             confidence_score = LEAST(confidence_score + $1, 100),
             verified_count = verified_count + 1,
             last_verified_at = NOW(),
             updated_at = NOW()
           WHERE aisle_id = $2`,
          [CONFIDENCE_INCREMENT, aisleId]
        );
      }

      // Record contribution
      await client.query(
        `INSERT INTO layout_contributions (store_id, user_id, aisle_id, contribution_type, data, status, points_awarded)
         VALUES ($1, $2, $3, 'confirm', $4, 'approved', $5)`,
        [storeId, req.user.id, aisleId, JSON.stringify({ departments }), POINT_VALUES.aisle_confirm]
      );
    });

    // Award points
    const pointResult = await awardPoints(req.user.id, POINT_VALUES.aisle_confirm, 'aisle_confirm', null, storeId);

    // Update stats
    await updateStoreStats(storeId);

    successResponse(res, {
      message: 'Aisle data confirmed. Thank you!',
      points: pointResult,
    });
  } catch (error) {
    console.error('Confirm aisle error:', error);
    errorResponse(res, 500, 'Failed to confirm aisle');
  }
});

// ── POST /api/store-layouts/:storeId/aisles/:aisleId/report
// Report incorrect aisle data

router.post('/:storeId/aisles/:aisleId/report', async (req, res) => {
  try {
    const { storeId, aisleId } = req.params;
    const { reason, correctData } = req.body;

    if (!reason) {
      return errorResponse(res, 400, 'Report reason is required');
    }

    // Check aisle exists
    const aisleCheck = await query(
      'SELECT id FROM store_aisles WHERE id = $1 AND store_id = $2',
      [aisleId, storeId]
    );

    if (aisleCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Aisle not found');
    }

    await transaction(async (client) => {
      // Reduce confidence
      await client.query(
        `UPDATE store_aisles SET
           confidence_score = GREATEST(confidence_score - $1, 0),
           updated_at = NOW()
         WHERE id = $2`,
        [CONFIDENCE_DECREMENT, aisleId]
      );

      // If correctData includes new departments, update them
      if (correctData && correctData.departments) {
        // Reduce confidence of existing departments
        await client.query(
          `UPDATE aisle_departments SET
             confidence_score = GREATEST(confidence_score - $1, 0),
             updated_at = NOW()
           WHERE aisle_id = $2`,
          [CONFIDENCE_DECREMENT, aisleId]
        );

        // Add corrected departments
        for (const deptName of correctData.departments) {
          await client.query(
            `INSERT INTO aisle_departments (aisle_id, store_id, department_name, confidence_score, created_by)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (aisle_id, department_name)
             DO UPDATE SET
               confidence_score = LEAST(aisle_departments.confidence_score + $6, 100),
               verified_count = aisle_departments.verified_count + 1,
               updated_at = NOW()`,
            [aisleId, storeId, deptName.toLowerCase(), CONFIDENCE_INITIAL, req.user.id, CONFIDENCE_INCREMENT]
          );
        }
      }

      // Record contribution
      await client.query(
        `INSERT INTO layout_contributions (store_id, user_id, aisle_id, contribution_type, data, status, points_awarded)
         VALUES ($1, $2, $3, 'report', $4, 'approved', $5)`,
        [storeId, req.user.id, aisleId, JSON.stringify({ reason, correctData }), POINT_VALUES.data_report]
      );
    });

    // Award points
    const pointResult = await awardPoints(req.user.id, POINT_VALUES.data_report, 'data_report', null, storeId);

    // Update stats
    await updateStoreStats(storeId);

    successResponse(res, {
      message: 'Report submitted. Thank you for improving the data!',
      points: pointResult,
    });
  } catch (error) {
    console.error('Report aisle error:', error);
    errorResponse(res, 500, 'Failed to submit report');
  }
});

// ── POST /api/store-layouts/:storeId/entrances ──────────────
// Add an entrance to a store

router.post('/:storeId/entrances', async (req, res) => {
  try {
    const { storeId } = req.params;
    const { entranceType, positionDescription, latitude, longitude } = req.body;

    if (!entranceType) {
      return errorResponse(res, 400, 'Entrance type is required');
    }

    // Verify store exists
    const storeCheck = await query('SELECT id FROM stores WHERE id = $1', [storeId]);
    if (storeCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    const result = await query(
      `INSERT INTO store_entrances (store_id, entrance_type, position_description, latitude, longitude, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [storeId, entranceType, positionDescription, latitude, longitude, req.user.id]
    );

    // Record contribution
    const contribResult = await query(
      `INSERT INTO layout_contributions (store_id, user_id, contribution_type, data, status, points_awarded)
       VALUES ($1, $2, 'entrance', $3, 'approved', $4)
       RETURNING id`,
      [storeId, req.user.id, JSON.stringify({ entranceType, positionDescription }), POINT_VALUES.entrance_map]
    );

    // Award points
    const pointResult = await awardPoints(
      req.user.id,
      POINT_VALUES.entrance_map,
      'entrance_map',
      contribResult.rows[0].id,
      storeId
    );

    const entrance = result.rows[0];

    successResponse(res, {
      entrance: {
        id: entrance.id,
        type: entrance.entrance_type,
        description: entrance.position_description,
        latitude: parseFloat(entrance.latitude) || null,
        longitude: parseFloat(entrance.longitude) || null,
      },
      points: pointResult,
    }, 201);
  } catch (error) {
    console.error('Add entrance error:', error);
    errorResponse(res, 500, 'Failed to add entrance');
  }
});

// ── GET /api/store-layouts/:storeId/find-product ────────────
// Find which aisle a product is in

router.get('/:storeId/find-product', async (req, res) => {
  try {
    const { storeId } = req.params;
    const { product } = req.query;

    if (!product || product.trim().length < 2) {
      return errorResponse(res, 400, 'Product name is required (min 2 characters)');
    }

    const searchTerm = product.toLowerCase().trim();

    // Search through aisle_products and department aliases
    const result = await query(
      `SELECT DISTINCT
         sa.aisle_number, sa.aisle_label, sa.confidence_score as aisle_confidence,
         ad.department_name, ad.confidence_score as dept_confidence,
         ap.product_category
       FROM store_aisles sa
       JOIN aisle_departments ad ON sa.id = ad.aisle_id
       LEFT JOIN aisle_products ap ON ad.id = ap.department_id
       WHERE sa.store_id = $1
         AND sa.confidence_score >= 30
         AND (
           ap.product_category ILIKE $2
           OR ap.product_subcategory ILIKE $2
           OR ad.department_name ILIKE $2
         )
       ORDER BY sa.confidence_score DESC, ad.confidence_score DESC`,
      [storeId, `%${searchTerm}%`]
    );

    // Also check department aliases
    const aliasResult = await query(
      `SELECT dr.department_name
       FROM department_reference dr
       WHERE $1 = ANY(SELECT LOWER(unnest(dr.common_aliases)))
          OR dr.department_name ILIKE $2
          OR dr.display_name ILIKE $2`,
      [searchTerm, `%${searchTerm}%`]
    );

    let aliasMatches = [];
    if (aliasResult.rows.length > 0) {
      const deptNames = aliasResult.rows.map(r => r.department_name);
      const aliasAisles = await query(
        `SELECT DISTINCT
           sa.aisle_number, sa.aisle_label, sa.confidence_score,
           ad.department_name
         FROM store_aisles sa
         JOIN aisle_departments ad ON sa.id = ad.aisle_id
         WHERE sa.store_id = $1 AND ad.department_name = ANY($2)
           AND sa.confidence_score >= 30
         ORDER BY sa.confidence_score DESC`,
        [storeId, deptNames]
      );
      aliasMatches = aliasAisles.rows;
    }

    // Combine and deduplicate
    const allResults = [...result.rows, ...aliasMatches];
    const seen = new Set();
    const unique = allResults.filter(r => {
      const key = `${r.aisle_number}-${r.department_name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

    successResponse(res, {
      product: searchTerm,
      locations: unique.map(r => ({
        aisleNumber: r.aisle_number,
        aisleLabel: r.aisle_label,
        department: r.department_name,
        confidence: parseFloat(r.aisle_confidence || r.confidence_score),
        productCategory: r.product_category || null,
      })),
      found: unique.length > 0,
    });
  } catch (error) {
    console.error('Find product error:', error);
    errorResponse(res, 500, 'Failed to find product');
  }
});

// ═════════════════════════════════════════════════════════════
//  GAMIFICATION ENDPOINTS
// ═════════════════════════════════════════════════════════════

// ── GET /api/store-layouts/me/points ────────────────────────
// Get current user's points, level, and badges

router.get('/me/points', async (req, res) => {
  try {
    // Get points
    const pointsResult = await query(
      `SELECT up.*, lt.title as level_title
       FROM user_points up
       LEFT JOIN level_thresholds lt ON up.level = lt.level
       WHERE up.user_id = $1`,
      [req.user.id]
    );

    // Get badges
    const badgesResult = await query(
      `SELECT ub.*, s.name as store_name
       FROM user_badges ub
       LEFT JOIN stores s ON ub.store_id = s.id
       WHERE ub.user_id = $1
       ORDER BY ub.earned_at DESC`,
      [req.user.id]
    );

    // Get next level
    const points = pointsResult.rows[0] || { total_points: 0, level: 1, contributions_count: 0, stores_mapped: 0 };
    const nextLevelResult = await query(
      `SELECT level, min_points, title FROM level_thresholds
       WHERE level = $1 + 1`,
      [points.level]
    );

    // Get recent transactions
    const recentResult = await query(
      `SELECT pt.*, s.name as store_name
       FROM point_transactions pt
       LEFT JOIN stores s ON pt.store_id = s.id
       WHERE pt.user_id = $1
       ORDER BY pt.created_at DESC
       LIMIT 20`,
      [req.user.id]
    );

    const nextLevel = nextLevelResult.rows[0] || null;

    successResponse(res, {
      points: {
        total: points.total_points,
        level: points.level,
        levelTitle: points.level_title || 'Shopper',
        contributionsCount: points.contributions_count,
        storesMapped: points.stores_mapped,
        streakDays: points.streak_days || 0,
        nextLevel: nextLevel ? {
          level: nextLevel.level,
          title: nextLevel.title,
          pointsRequired: nextLevel.min_points,
          pointsNeeded: nextLevel.min_points - points.total_points,
        } : null,
      },
      badges: badgesResult.rows.map(b => ({
        type: b.badge_type,
        name: b.badge_name,
        description: b.badge_description,
        storeName: b.store_name,
        earnedAt: b.earned_at,
      })),
      recentActivity: recentResult.rows.map(t => ({
        points: t.points,
        reason: t.reason,
        storeName: t.store_name,
        createdAt: t.created_at,
      })),
    });
  } catch (error) {
    console.error('Get user points error:', error);
    errorResponse(res, 500, 'Failed to fetch points');
  }
});

// ── GET /api/store-layouts/leaderboard ──────────────────────
// Global and per-store leaderboard

router.get('/leaderboard/global', async (req, res) => {
  try {
    const { limit = 20 } = req.query;

    const result = await query(
      `SELECT up.total_points, up.level, up.contributions_count, up.stores_mapped,
              u.name, u.avatar_url,
              lt.title as level_title
       FROM user_points up
       JOIN users u ON up.user_id = u.id
       LEFT JOIN level_thresholds lt ON up.level = lt.level
       WHERE up.total_points > 0
       ORDER BY up.total_points DESC
       LIMIT $1`,
      [parseInt(limit)]
    );

    // Get current user's rank
    const rankResult = await query(
      `SELECT COUNT(*) + 1 as rank
       FROM user_points
       WHERE total_points > (
         SELECT COALESCE(total_points, 0) FROM user_points WHERE user_id = $1
       )`,
      [req.user.id]
    );

    successResponse(res, {
      leaderboard: result.rows.map((row, index) => ({
        rank: index + 1,
        name: row.name,
        avatarUrl: row.avatar_url,
        totalPoints: row.total_points,
        level: row.level,
        levelTitle: row.level_title,
        contributionsCount: row.contributions_count,
        storesMapped: row.stores_mapped,
      })),
      myRank: parseInt(rankResult.rows[0]?.rank) || null,
    });
  } catch (error) {
    console.error('Get leaderboard error:', error);
    errorResponse(res, 500, 'Failed to fetch leaderboard');
  }
});

// ── GET /api/store-layouts/leaderboard/:storeId ─────────────
// Per-store leaderboard

router.get('/leaderboard/:storeId', async (req, res) => {
  try {
    const { storeId } = req.params;
    const { limit = 20 } = req.query;

    const result = await query(
      `SELECT
         u.name, u.avatar_url,
         COUNT(lc.id) as contributions,
         SUM(lc.points_awarded) as total_points
       FROM layout_contributions lc
       JOIN users u ON lc.user_id = u.id
       WHERE lc.store_id = $1 AND lc.status = 'approved'
       GROUP BY u.id, u.name, u.avatar_url
       ORDER BY total_points DESC
       LIMIT $2`,
      [storeId, parseInt(limit)]
    );

    successResponse(res, {
      storeId,
      leaderboard: result.rows.map((row, index) => ({
        rank: index + 1,
        name: row.name,
        avatarUrl: row.avatar_url,
        contributions: parseInt(row.contributions),
        totalPoints: parseInt(row.total_points),
      })),
    });
  } catch (error) {
    console.error('Get store leaderboard error:', error);
    errorResponse(res, 500, 'Failed to fetch store leaderboard');
  }
});

// ── GET /api/store-layouts/:storeId/contributions ───────────
// Get recent contributions for a store

router.get('/:storeId/contributions', async (req, res) => {
  try {
    const { storeId } = req.params;
    const { limit = 20 } = req.query;

    const result = await query(
      `SELECT lc.*, u.name as contributor_name, u.avatar_url,
              sa.aisle_number
       FROM layout_contributions lc
       JOIN users u ON lc.user_id = u.id
       LEFT JOIN store_aisles sa ON lc.aisle_id = sa.id
       WHERE lc.store_id = $1 AND lc.status = 'approved'
       ORDER BY lc.created_at DESC
       LIMIT $2`,
      [storeId, parseInt(limit)]
    );

    successResponse(res, {
      contributions: result.rows.map(row => ({
        id: row.id,
        type: row.contribution_type,
        aisleNumber: row.aisle_number,
        ocrText: row.ocr_text,
        contributorName: row.contributor_name,
        contributorAvatar: row.avatar_url,
        pointsAwarded: row.points_awarded,
        createdAt: row.created_at,
      })),
    });
  } catch (error) {
    console.error('Get contributions error:', error);
    errorResponse(res, 500, 'Failed to fetch contributions');
  }
});

// ── GET /api/store-layouts/departments ───────────────────────
// Get all standard department reference data

router.get('/departments/reference', async (req, res) => {
  try {
    const result = await query(
      `SELECT department_name, display_name, icon, color, common_aliases, sort_order
       FROM department_reference
       ORDER BY sort_order`
    );

    successResponse(res, {
      departments: result.rows.map(row => ({
        name: row.department_name,
        displayName: row.display_name,
        icon: row.icon,
        color: row.color,
        aliases: row.common_aliases || [],
      })),
    });
  } catch (error) {
    console.error('Get departments error:', error);
    errorResponse(res, 500, 'Failed to fetch departments');
  }
});

module.exports = router;