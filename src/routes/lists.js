// src/routes/lists.js
// ============================================================
// Shopping Lists Routes
// ============================================================

const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const { authenticate } = require('../middleware/auth');
const { generateShareCode } = require('../utils/helpers');
const allergenOverrideService = require('../services/allergenOverrideService');
const screeningService = require('../services/screeningService');
const { listItemSelect, mapListItem, attachResolvedProducts } = require('../utils/listItems');
const { cleanListTitle } = require('../utils/listTitle');
const { routeOrder } = require('../utils/routeOrder');

const router = express.Router();

// All routes require authentication
router.use(authenticate);

// ── GET /api/lists ──────────────────────────────────────────
// Returns all lists WITH their items nested inside.
// Uses two queries (not N+1):
//   1. Fetch all lists for the user
//   2. Fetch all items for those lists in one query
//   3. Merge items into their respective lists in JS

router.get('/', async (req, res) => {
  try {
    // 1. Fetch all lists for this user
    const listsResult = await query(
      `SELECT sl.*
       FROM shopping_lists sl
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $1
       WHERE sl.user_id = $1 OR lc.user_id = $1
       ORDER BY sl.updated_at DESC`,
      [req.user.id]
    );

    const listRows = listsResult.rows;

    if (listRows.length === 0) {
      return successResponse(res, { lists: [] });
    }

    // 2. Fetch all items for all of these lists in one query
    const listIds = listRows.map(l => l.id);
    // storeId is optional; it decides which store's aisle an item shows.
    const { storeId } = req.query;
    const itemsResult = await query(
      `${listItemSelect(2)}
       WHERE li.list_id = ANY($1)
       ORDER BY li.department, li.created_at`,
      [listIds, storeId || null]
    );

    // 3. Group items by list_id
    const itemsByListId = {};
    for (const item of itemsResult.rows) {
      if (!itemsByListId[item.list_id]) {
        itemsByListId[item.list_id] = [];
      }
      itemsByListId[item.list_id].push(mapListItem(item));
    }

    // Typed rows carry no barcode, so the app cannot open them. Resolve the
    // names once for the whole payload before grouping.
    await attachResolvedProducts({ query }, Object.values(itemsByListId).flat(), { storeId: storeId || null });

    // Walk order. Stamped per item, NOT applied to the array: the existing
    // order is department-grouped and the client decides which view to show.
    // Only meaningful with a storeId, since the aisle is that store's.
    for (const key of Object.keys(itemsByListId)) {
      const r = routeOrder(itemsByListId[key]);
      const byId = new Map(r.items.map((i) => [i.id, i]));
      itemsByListId[key] = itemsByListId[key].map((i) => ({
        ...i,
        walkOrder: byId.get(i.id)?.walkOrder ?? null,
        aisleLocated: byId.get(i.id)?.aisleLocated ?? false,
      }));
    }

    // 4. Merge items into lists
    const lists = listRows.map(row => {
      const items = itemsByListId[row.id] || [];
      const checkedCount = items.filter(i => i.checked).length;
      const totalCost = items.reduce((sum, i) => sum + (i.price * i.quantity), 0);

      return {
        id: row.id,
        name: row.name,
        shareCode: row.share_code,
        isActive: row.is_active,
        itemCount: items.length,
        checkedCount,
        totalCost: Math.round(totalCost * 100) / 100,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        listVersion: row.list_version ?? 0,
        items,
      };
    });

    successResponse(res, { lists });
  } catch (error) {
    console.error('Get lists error:', error);
    errorResponse(res, 500, 'Failed to fetch lists');
  }
});

// ── POST /api/lists ─────────────────────────────────────────

router.post('/', async (req, res) => {
  try {
    const { name } = req.body;

    if (!name || !name.trim()) {
      return errorResponse(res, 400, 'List name is required');
    }

    const result = await query(
      `INSERT INTO shopping_lists (user_id, name)
       VALUES ($1, $2)
       RETURNING *`,
      // Backstop for older clients: app builds before 2.0.10 wrote a truncated
      // prompt here, which is how nine lists ended up named "Give me a recipe
      // for spaghetti Bolo...". See src/utils/listTitle.js.
      [req.user.id, cleanListTitle(name)]
    );

    const list = result.rows[0];

    successResponse(res, {
      list: {
        id: list.id,
        name: list.name,
        shareCode: list.share_code,
        isActive: list.is_active,
        itemCount: 0,
        checkedCount: 0,
        totalCost: 0,
        createdAt: list.created_at,
        updatedAt: list.updated_at,
        listVersion: list.list_version ?? 0,
        items: [],
      },
    }, 201);
  } catch (error) {
    console.error('Create list error:', error);
    errorResponse(res, 500, 'Failed to create list');
  }
});

// ── GET /api/lists/:id ──────────────────────────────────────

router.get('/:id', async (req, res) => {
  try {
    // Get list
    const listResult = await query(
      `SELECT sl.* FROM shopping_lists sl
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
       WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (listResult.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    const list = listResult.rows[0];

    // Get items
    const { storeId } = req.query;
    const itemsResult = await query(
      `${listItemSelect(2)}
       WHERE li.list_id = $1
       ORDER BY li.department, li.created_at`,
      [req.params.id, storeId || null]
    );

    const items = itemsResult.rows.map(mapListItem);
    await attachResolvedProducts({ query }, items, { storeId: storeId || null });
    const route = routeOrder(items);
    const walkById = new Map(route.items.map((i) => [i.id, i]));
    for (const i of items) {
      i.walkOrder = walkById.get(i.id)?.walkOrder ?? null;
      i.aisleLocated = walkById.get(i.id)?.aisleLocated ?? false;
    }

    // ── SCREENING, PER ITEM ───────────────────────────────────
    // One query for the whole list rather than one per item. `screenStatus`
    // rides along on every item whether or not it has a finding, because an
    // unread label has to be shown as unread - 1326 of 1361 products have
    // never had a panel read, and if that looked the same as "read, nothing
    // found" then switching the alerts on would be worse than leaving them
    // off. Non-fatal: a screening failure must not cost somebody their list.
    try {
      const settings = await screeningService.settingsFor(req.user.id);
      const map = await screeningService.screenBarcodes(
        items.map((i) => i.barcode).filter(Boolean),
        settings,
      );
      for (const i of items) {
        const r = i.barcode ? map.get(i.barcode) : null;
        i.screening = r
          ? { ...r, alert: screeningService.hasAlert(r) }
          // An item added by hand has no barcode, so there is no label to
          // have read. Saying "unread" would imply one exists.
          : { screenStatus: 'no_barcode', additives: [], allergens: [], gmo: null, alert: false };
      }
    } catch (screenErr) {
      console.error('[screening] list screen failed (non-fatal):', screenErr.message);
    }

    // Calculate totals
    const totalCost = items.reduce((sum, item) => sum + (item.price * item.quantity), 0);
    const checkedCount = items.filter(item => item.checked).length;

    successResponse(res, {
      list: {
        id: list.id,
        name: list.name,
        shareCode: list.share_code,
        isActive: list.is_active,
        itemCount: items.length,
        checkedCount,
        totalCost,
        createdAt: list.created_at,
        updatedAt: list.updated_at,
        listVersion: list.list_version ?? 0,
        items,
      },
    });
  } catch (error) {
    console.error('Get list error:', error);
    errorResponse(res, 500, 'Failed to fetch list');
  }
});

// ── PUT /api/lists/:id ──────────────────────────────────────

router.put('/:id', async (req, res) => {
  try {
    const { name, isActive } = req.body;

    const result = await query(
      `UPDATE shopping_lists
       SET name = COALESCE($1, name),
           is_active = COALESCE($2, is_active),
           updated_at = NOW()
       WHERE id = $3 AND user_id = $4
       RETURNING *`,
      [name, isActive, req.params.id, req.user.id]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    const list = result.rows[0];

    successResponse(res, {
      list: {
        id: list.id,
        name: list.name,
        shareCode: list.share_code,
        isActive: list.is_active,
        createdAt: list.created_at,
        updatedAt: list.updated_at,
      },
    });
  } catch (error) {
    console.error('Update list error:', error);
    errorResponse(res, 500, 'Failed to update list');
  }
});

// ── DELETE /api/lists/:id ───────────────────────────────────

router.delete('/:id', async (req, res) => {
  try {
    const result = await query(
      'DELETE FROM shopping_lists WHERE id = $1 AND user_id = $2 RETURNING id',
      [req.params.id, req.user.id]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    successResponse(res, { message: 'List deleted' });
  } catch (error) {
    console.error('Delete list error:', error);
    errorResponse(res, 500, 'Failed to delete list');
  }
});

// ── POST /api/lists/:id/items ───────────────────────────────

router.post('/:id/items', async (req, res) => {
  try {
    const { name, price, unit, department, notes, barcode, imageUrl } = req.body;
    // Parse fractional quantities: "1/2" → 0.5, "1 1/2" → 1.5, "3" → 3
    let quantity = req.body.quantity;
    if (typeof quantity === 'string') {
      const fracMatch = quantity.match(/^(\d+)?\s*(\d+)\/(\d+)$/);
      if (fracMatch) {
        const whole = parseInt(fracMatch[1] || '0');
        const num = parseInt(fracMatch[2]);
        const den = parseInt(fracMatch[3]);
        quantity = den > 0 ? whole + (num / den) : 1;
      } else {
        quantity = parseFloat(quantity) || 1;
      }
    }
    quantity = quantity || 1;

    if (!name || !name.trim()) {
      return errorResponse(res, 400, 'Item name is required');
    }

    // Verify list access
    const listCheck = await query(
      `SELECT sl.id FROM shopping_lists sl
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
       WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (listCheck.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    // Weight-based pricing for produce, deli, meat, seafood, bulk
      const WEIGHT_DEPARTMENTS = ['produce', 'deli', 'meat', 'seafood', 'bulk'];
      const isWeightBased = WEIGHT_DEPARTMENTS.includes((department || '').toLowerCase());
      let finalPrice = price || 0;
      let weightValue = req.body.weight_value || null;
      let weightUnit = req.body.weight_unit || null;
      let pricePerUnit = req.body.price_per_unit || null;

      if (isWeightBased && !pricePerUnit) {
        // First time adding a weight-based item: treat price as the per-unit rate
        pricePerUnit = price || 0;
        if (!weightValue) {
          finalPrice = 0; // No weight entered yet — price is 0 until they weigh it
        }
      }

      if (isWeightBased && weightValue && pricePerUnit) {
        const weightInLbs = weightUnit === 'kg' ? weightValue * 2.20462
                          : weightUnit === 'oz' ? weightValue / 16
                          : weightValue; // default lbs
        finalPrice = Math.round(pricePerUnit * weightInLbs * 100) / 100;
      }

      const result = await query(
        `INSERT INTO list_items (list_id, name, price, quantity, unit, department, notes, barcode, added_by, weight_value, weight_unit, price_per_unit, brand, image_url)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         RETURNING *`,
        [req.params.id, name.trim(), finalPrice, quantity || 1, unit || null, department, notes || null, barcode || null, req.user.id, weightValue, weightUnit, pricePerUnit, req.body.brand || null, imageUrl || null]
      );

    // Update list timestamp + bump list_version (Track 2: predictions/banner cache key)
    await query(
      'UPDATE shopping_lists SET updated_at = NOW(), list_version = list_version + 1 WHERE id = $1',
      [req.params.id]
    );

    const item = result.rows[0];

    let screening = null;
    try {
      screening = await screeningService.alertForBarcode(item.barcode, req.user.id);
    } catch (screenErr) {
      console.error('[screening] alert failed (non-fatal):', screenErr.message);
    }

    successResponse(res, {
      item: {
        id: item.id,
        name: item.name,
        brand: item.brand || null,
        price: parseFloat(item.price) || 0,
        quantity: parseFloat(item.quantity) || 1,
        unit: item.unit || null,
        department: item.department,
        category: item.department,
        checked: item.checked,
        notes: item.notes || '',
        barcode: item.barcode || null,
        imageUrl: item.image_url || null,
        weightValue: item.weight_value ? parseFloat(item.weight_value) : null,
        weightUnit: item.weight_unit || null,
        pricePerUnit: item.price_per_unit ? parseFloat(item.price_per_unit) : null,
        addedBy: item.added_by,
        createdAt: item.created_at,
      },
      // ── WHAT IS IN IT ──────────────────────────────────────
      // Returned WITH the add rather than checked before it. The shopper
      // asked to be told, not to be stopped: the item goes on the list and
      // the finding comes back alongside it. Blocking the add would make a
      // watchlist entry into a veto, and the dictionary is explicit that a
      // hit is label wording to review and not a finding of harm.
      //
      // Never fatal. A screening failure must not cost somebody the item
      // they just added.
      screening,
    }, 201);
  } catch (error) {
    console.error('Add item error:', error);
    errorResponse(res, 500, 'Failed to add item');
  }
});

// ── PUT /api/lists/:id/items/:itemId ────────────────────────

router.put('/:id/items/:itemId', async (req, res) => {
  try {
    const { name, price, quantity, department, checked, imageUrl } = req.body;

    // Verify list access
    const listCheck = await query(
      `SELECT sl.id FROM shopping_lists sl
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
       WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (listCheck.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    // Recalculate weight-based pricing if weight fields provided
      const WEIGHT_DEPARTMENTS = ['produce', 'deli', 'meat', 'seafood', 'bulk'];
      const weightValue = req.body.weight_value;
      const weightUnit = req.body.weight_unit;
      const pricePerUnit = req.body.price_per_unit;
      let finalPrice = price;

      if (weightValue !== undefined && pricePerUnit !== undefined && pricePerUnit > 0) {
        const wUnit = weightUnit || 'lbs';
        const weightInLbs = wUnit === 'kg' ? weightValue * 2.20462
                          : wUnit === 'oz' ? weightValue / 16
                          : weightValue;
        finalPrice = Math.round(pricePerUnit * weightInLbs * 100) / 100;
      }

      const result = await query(
        `UPDATE list_items SET
          name = COALESCE($1, name),
          price = COALESCE($2, price),
          quantity = COALESCE($3, quantity),
          department = COALESCE($4, department),
          checked = COALESCE($5, checked),
          weight_value = COALESCE($6, weight_value),
          weight_unit = COALESCE($7, weight_unit),
          price_per_unit = COALESCE($8, price_per_unit),
          brand = COALESCE($9, brand),
          image_url = COALESCE($10, image_url),
          updated_at = NOW()
         WHERE id = $11 AND list_id = $12
         RETURNING *`,
        [name, finalPrice, quantity, department, checked, weightValue, weightUnit, pricePerUnit, req.body.brand, imageUrl, req.params.itemId, req.params.id]
      );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Item not found');
    }

    // Update list timestamp + bump list_version (Track 2: predictions/banner cache key)
    await query(
      'UPDATE shopping_lists SET updated_at = NOW(), list_version = list_version + 1 WHERE id = $1',
      [req.params.id]
    );

    const item = result.rows[0];

    successResponse(res, {
      item: {
        id: item.id,
        name: item.name,
        brand: item.brand || null,
        price: parseFloat(item.price) || 0,
        quantity: parseFloat(item.quantity) || 1,
        unit: item.unit || null,
        department: item.department,
        checked: item.checked,
        notes: item.notes || '',
        barcode: item.barcode || null,
        imageUrl: item.image_url || null,
        weightValue: item.weight_value ? parseFloat(item.weight_value) : null,
        weightUnit: item.weight_unit || null,
        pricePerUnit: item.price_per_unit ? parseFloat(item.price_per_unit) : null,
        addedBy: item.added_by,
        createdAt: item.created_at,
      },
    });
  } catch (error) {
    console.error('Update item error:', error);
    errorResponse(res, 500, 'Failed to update item');
  }
});

// ── DELETE /api/lists/:id/items/:itemId ─────────────────────

router.delete('/:id/items/:itemId', async (req, res) => {
  try {
    // Verify list access
    const listCheck = await query(
      `SELECT sl.id FROM shopping_lists sl
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
       WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (listCheck.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    const result = await query(
      'DELETE FROM list_items WHERE id = $1 AND list_id = $2 RETURNING id',
      [req.params.itemId, req.params.id]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Item not found');
    }

    // Update list timestamp + bump list_version (Track 2: predictions/banner cache key)
    await query(
      'UPDATE shopping_lists SET updated_at = NOW(), list_version = list_version + 1 WHERE id = $1',
      [req.params.id]
    );

    successResponse(res, { message: 'Item deleted' });
  } catch (error) {
    console.error('Delete item error:', error);
    errorResponse(res, 500, 'Failed to delete item');
  }
});

// ── PATCH /api/lists/:id/items/:itemId/toggle ───────────────

router.patch('/:id/items/:itemId/toggle', async (req, res) => {
  try {
    // Verify list access
    const listCheck = await query(
      `SELECT sl.id FROM shopping_lists sl
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
       WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (listCheck.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    // Toggle item only. Per the Track 2 migration (2026_05_phase2_recommend_a_store.sql):
    //   "NOT bumped on: checked_off toggle (preserves cache hits during in-trip strike-through)"
    // checked changes don't alter list membership, so the predictions banner and
    // Recommend-a-Store caches remain valid while the user is shopping.
    const result = await query(
      `UPDATE list_items
       SET checked = NOT checked, updated_at = NOW()
       WHERE id = $1 AND list_id = $2
       RETURNING *`,
      [req.params.itemId, req.params.id]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Item not found');
    }

    const item = result.rows[0];

    // Allergen-override write-path (commit 11). Only checked=true is a
    // purchase signal (un-checking is not). Best-effort and fully
    // isolated: an override-bookkeeping failure must NEVER fail the
    // toggle — the toggle is the user-facing action, this is secondary.
    // DORMANT in v1 (products.allergens sparse → returns fast-empty).
    if (item.checked === true) {
      try {
        await allergenOverrideService.recordPurchaseSignal({
          userId: req.user.id,
          item: { id: item.id, name: item.name, barcode: item.barcode },
        });
      } catch (ovErr) {
        console.error('[allergen-override] purchase-signal record failed (non-fatal):', ovErr.message);
      }
    }

    successResponse(res, {
      item: {
        id: item.id,
        name: item.name,
        price: parseFloat(item.price) || 0,
        quantity: item.quantity,
        department: item.department,
        checked: item.checked,
      },
    });
  } catch (error) {
    console.error('Toggle item error:', error);
    errorResponse(res, 500, 'Failed to toggle item');
  }
});

// ── POST /api/lists/:id/share ───────────────────────────────

router.post('/:id/share', async (req, res) => {
  try {
    // Verify ownership
    const listCheck = await query(
      'SELECT id, share_code FROM shopping_lists WHERE id = $1 AND user_id = $2',
      [req.params.id, req.user.id]
    );

    if (listCheck.rows.length === 0) {
      return errorResponse(res, 404, 'List not found');
    }

    let shareCode = listCheck.rows[0].share_code;

    if (!shareCode) {
      // Generate new share code
      shareCode = generateShareCode();
      await query(
        'UPDATE shopping_lists SET share_code = $1 WHERE id = $2',
        [shareCode, req.params.id]
      );
    }

    successResponse(res, { shareCode });
  } catch (error) {
    console.error('Share list error:', error);
    errorResponse(res, 500, 'Failed to share list');
  }
});

// ── POST /api/lists/join ────────────────────────────────────

router.post('/join', async (req, res) => {
  try {
    const { shareCode } = req.body;

    if (!shareCode || shareCode.length !== 6) {
      return errorResponse(res, 400, 'Valid 6-character share code required');
    }

    // Find list by share code
    const listResult = await query(
      'SELECT * FROM shopping_lists WHERE share_code = $1',
      [shareCode.toUpperCase()]
    );

    if (listResult.rows.length === 0) {
      return errorResponse(res, 404, 'Invalid share code');
    }

    const list = listResult.rows[0];

    // Check if already a collaborator or owner
    if (list.user_id === req.user.id) {
      return errorResponse(res, 400, 'You own this list');
    }

    const existingCollab = await query(
      'SELECT id FROM list_collaborators WHERE list_id = $1 AND user_id = $2',
      [list.id, req.user.id]
    );

    if (existingCollab.rows.length > 0) {
      return errorResponse(res, 400, 'You already have access to this list');
    }

    // Add as collaborator
    await query(
      'INSERT INTO list_collaborators (list_id, user_id, role) VALUES ($1, $2, $3)',
      [list.id, req.user.id, 'member']
    );

    successResponse(res, {
      message: 'Successfully joined list',
      list: {
        id: list.id,
        name: list.name,
      },
    });
  } catch (error) {
    console.error('Join list error:', error);
    errorResponse(res, 500, 'Failed to join list');
  }
});

// ── GET /api/lists/:id/cost ─────────────────────────────────

router.get('/:id/cost', async (req, res) => {
  try {
    const taxRate = 0.0875; // 8.75%

    // Get items
    const result = await query(
      `SELECT li.* FROM list_items li
       JOIN shopping_lists sl ON li.list_id = sl.id
       LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
       WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
      [req.params.id, req.user.id]
    );

    if (result.rows.length === 0) {
      // Check if list exists but is empty
      const listCheck = await query(
        `SELECT sl.id FROM shopping_lists sl
         LEFT JOIN list_collaborators lc ON sl.id = lc.list_id AND lc.user_id = $2
         WHERE sl.id = $1 AND (sl.user_id = $2 OR lc.user_id = $2)`,
        [req.params.id, req.user.id]
      );

      if (listCheck.rows.length === 0) {
        return errorResponse(res, 404, 'List not found');
      }

      return successResponse(res, {
        subtotal: 0,
        tax: 0,
        total: 0,
        itemCount: 0,
      });
    }

    const subtotal = result.rows.reduce((sum, item) =>
      sum + (parseFloat(item.price) || 0) * (item.quantity || 1), 0
    );
    const tax = subtotal * taxRate;
    const total = subtotal + tax;

    successResponse(res, {
      subtotal: Math.round(subtotal * 100) / 100,
      tax: Math.round(tax * 100) / 100,
      total: Math.round(total * 100) / 100,
      itemCount: result.rows.length,
    });
  } catch (error) {
    console.error('Get cost error:', error);
    errorResponse(res, 500, 'Failed to calculate cost');
  }
});

// ── GET /api/lists/:id/compare-prices ──────────────────────
// Compare cart total across stores using crowdsourced prices
router.get('/:id/compare-prices', async (req, res) => {
  try {
    const listId = req.params.id;

    // Get list items with barcodes
    const items = await query(
      `SELECT name, barcode, price, quantity FROM list_items 
       WHERE list_id = $1 AND checked = false`,
      [listId]
    );

    if (items.rows.length === 0) {
      return successResponse(res, { comparisons: [], message: 'No items in list' });
    }

    const barcodes = items.rows.filter(i => i.barcode).map(i => i.barcode);
    const itemsWithoutBarcode = items.rows.filter(i => !i.barcode);

    if (barcodes.length === 0) {
      return successResponse(res, { 
        comparisons: [], 
        message: 'No scanned products to compare. Scan barcodes to enable price comparison.',
        totalItems: items.rows.length,
        scannedItems: 0,
      });
    }

    // Get all store prices for these barcodes
    const storePrices = await query(
      `SELECT sp.store_id, sp.barcode, sp.price, sp.regular_price,
              s.name as store_name, s.address as store_address,
              s.latitude, s.longitude
       FROM store_prices sp
       JOIN stores s ON sp.store_id = s.id
       WHERE sp.barcode = ANY($1)
       ORDER BY s.name`,
      [barcodes]
    );

    // Group by store
    const storeMap = {};
    for (const row of storePrices.rows) {
      if (!storeMap[row.store_id]) {
        storeMap[row.store_id] = {
          storeId: row.store_id,
          storeName: row.store_name,
          storeAddress: row.store_address,
          latitude: parseFloat(row.latitude),
          longitude: parseFloat(row.longitude),
          items: [],
          total: 0,
          matchedCount: 0,
        };
      }

      const listItem = items.rows.find(i => i.barcode === row.barcode);
      const qty = parseFloat(listItem?.quantity) || 1;
      const lineTotal = parseFloat(row.price) * qty;

      storeMap[row.store_id].items.push({
        name: listItem?.name || row.barcode,
        barcode: row.barcode,
        price: parseFloat(row.price),
        regularPrice: row.regular_price ? parseFloat(row.regular_price) : null,
        quantity: qty,
        lineTotal,
      });
      storeMap[row.store_id].total += lineTotal;
      storeMap[row.store_id].matchedCount++;
    }

    // Add unmatched items cost (use list price as fallback)
    const unmatchedTotal = items.rows
      .filter(i => !i.barcode || !barcodes.includes(i.barcode))
      .reduce((sum, i) => sum + (parseFloat(i.price) || 0) * (parseFloat(i.quantity) || 1), 0);

    // Convert to array and sort by total (cheapest first)
    const comparisons = Object.values(storeMap)
      .map(store => ({
        ...store,
        total: Math.round((store.total + unmatchedTotal) * 100) / 100,
        unmatchedItemsCost: Math.round(unmatchedTotal * 100) / 100,
      }))
      .sort((a, b) => a.total - b.total);

    // Calculate savings vs most expensive
    const cheapest = comparisons[0]?.total || 0;
    const mostExpensive = comparisons[comparisons.length - 1]?.total || 0;

    successResponse(res, {
      comparisons,
      totalItems: items.rows.length,
      scannedItems: barcodes.length,
      manualItems: itemsWithoutBarcode.length,
      maxSavings: Math.round((mostExpensive - cheapest) * 100) / 100,
    });
  } catch (error) {
    console.error('Compare prices error:', error);
    errorResponse(res, 500, 'Failed to compare prices');
  }
});

module.exports = router;