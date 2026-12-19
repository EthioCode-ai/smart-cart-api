// src/utils/listItems.js
// ============================================================
// GET /api/lists and GET /api/lists/:id both return list items, and their
// hand-written mappers had already drifted: the collection route dropped
// `brand`, `barcode`, `weightValue`, `weightUnit` and `pricePerUnit`, so the
// same item arrived with fewer fields depending on which endpoint fetched it.
// One SELECT and one mapper here, used by both, so they cannot diverge again.
//
// CATALOGUE ENRICHMENT
// list_items stores what was added to the list, not what the catalogue knows
// about it. The Lists tab wanted the detail the Brand Picker already shows -
// rating, review count, taxonomy, SNAP - so the item row is joined to
// products and product_listings on barcode.
//
// Only 12 of 368 existing list_items carry a barcode, so enrichment is null
// for the rest. That is correct, not a bug: those rows were added before the
// client forwarded barcodes, and the 356 are deliberately NOT backfilled.
// Every item added since does carry one.
//
// AISLE IS STORE-SPECIFIC, AND product_listings.aisle IS NOT
// product_listings holds one retailer listing per barcode, all 230 of them
// scraped at retailer_store_id '100'. Its `aisle` agrees with Supercenter
// #100 on all 228 rows and disagrees with Neighborhood Market #2686 on 173
// of 197. Serving it to a #2686 shopper would send them to the wrong aisle
// almost nine times in ten, so aisle comes from store_prices for the store
// the caller named, and is simply absent when we have not observed that
// store. A wrong aisle is worse than no aisle.
// ============================================================

/**
 * SELECT list for a list_items read, enriched from the catalogue.
 *
 * @param {number} storeParam 1-based placeholder carrying the caller's store
 *                            UUID (may be bound to null - aisle is then null).
 */
function listItemSelect(storeParam) {
  return `
    SELECT li.*, u.name AS added_by_name,
           p.department   AS cat_department,
           p.subcategory  AS cat_subcategory,
           p.product_type AS cat_product_type,
           p.image_url    AS cat_image_url,
           pl.rating, pl.review_count, pl.snap_eligible, pl.inventory_status,
           sp.aisle_number AS store_aisle
      FROM list_items li
      LEFT JOIN users u ON u.id = li.added_by
      -- Age-restricted rows contribute no metadata. The list item itself still
      -- renders; it just gains nothing from the catalogue, which is the same
      -- guard every other user-facing products read carries.
      LEFT JOIN products p
        ON p.barcode = li.barcode
       AND p.is_age_restricted = FALSE
      LEFT JOIN LATERAL (
        SELECT rating, review_count, snap_eligible, inventory_status
          FROM product_listings
         WHERE barcode = li.barcode
         ORDER BY observed_date DESC NULLS LAST
         LIMIT 1
      ) pl ON li.barcode IS NOT NULL
      -- Joined through p.barcode, not li.barcode, so the age guard above flows
      -- through to the aisle as well. Withholding a restricted item's rating
      -- and taxonomy while still printing the aisle it sits in would be an
      -- incoherent gate: it would tell the shopper exactly where to go.
      LEFT JOIN store_prices sp
        ON sp.barcode = p.barcode
       AND sp.store_id = $${storeParam}::uuid`;
}

const num = (v) => (v === null || v === undefined ? null : parseFloat(v));

/**
 * One list_items row -> the shape the app consumes.
 * Enrichment fields are null when the item has no barcode or no catalogue row,
 * and the client renders each one conditionally.
 */
function mapListItem(item) {
  return {
    id: item.id,
    name: item.name,
    brand: item.brand || null,
    price: num(item.price) || 0,
    quantity: num(item.quantity) || 1,
    unit: item.unit || null,
    department: item.department,
    category: item.department,
    checked: item.checked || false,
    notes: item.notes || '',
    barcode: item.barcode || null,
    // The list row's own image wins: it is what the user picked. The
    // catalogue image is a fallback for items saved before image plumbing.
    imageUrl: item.image_url || item.cat_image_url || null,
    weightValue: num(item.weight_value),
    weightUnit: item.weight_unit || null,
    pricePerUnit: num(item.price_per_unit),
    addedBy: item.added_by,
    addedByName: item.added_by_name,
    createdAt: item.created_at,

    // ── catalogue enrichment, all nullable ──
    catalogDepartment: item.cat_department || null,
    subcategory: item.cat_subcategory || null,
    productType: item.cat_product_type || null,
    rating: item.rating === null || item.rating === undefined ? null : num(item.rating),
    reviewCount: item.review_count ?? null,
    snapEligible: item.snap_eligible === true,
    inventoryStatus: item.inventory_status || null,
    // Observed at the store the caller asked about, or null. Never another
    // store's aisle - see the note at the top of this file.
    aisle: item.store_aisle || null,
  };
}

/**
 * Give barcode-less rows something to open.
 *
 * 364 of 385 list items carry no barcode - they were typed, not scanned - and
 * the app will not make a row tappable without one, because a tap that lands
 * on "Could not load this product" is worse than no affordance. The effect was
 * that almost no list row showed item details when pressed.
 *
 * Resolving the typed name against the catalogue fixes that without touching
 * the stored row: the item keeps the user's own wording, and gains a
 * `resolvedBarcode` the app can open. minTier 3 means the catalogue has to
 * agree on what the product is, so "milk" resolves and "garlic" (which we do
 * not stock) stays blank rather than opening Garlic Salt.
 *
 * Bounded: at most `cap` lookups per request, newest items first, so a large
 * shared list cannot turn one page load into hundreds of queries.
 */
async function attachResolvedProducts(db, items, { storeId, cap = 40 } = {}) {
  const { resolveIngredient } = require('./ingredientMatch');
  const pending = items.filter((i) => !i.barcode && i.name).slice(0, cap);
  // One lookup per DISTINCT name: shopping lists repeat "milk" across lists.
  const byName = new Map();
  for (const item of pending) {
    const key = item.name.trim().toLowerCase();
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(item);
  }
  await Promise.all([...byName.entries()].map(async ([name, rows]) => {
    try {
      const p = await resolveIngredient(db, name, { storeId, minTier: 3 });
      if (!p) return;

      // The aisle too, not just the identity. listItemSelect joins store_prices
      // through the item's OWN barcode, so a typed row resolved by name had no
      // aisle - which left walk order working for only the handful of items
      // that were scanned rather than typed.
      let aisle = null;
      if (storeId && p.barcode) {
        try {
          const a = await db.query(
            'SELECT aisle_number FROM store_prices WHERE store_id = $1 AND barcode = $2',
            [storeId, p.barcode],
          );
          aisle = a.rows[0]?.aisle_number || null;
        } catch (e) { /* aisle is a bonus; never fail the list for it */ }
      }

      for (const row of rows) {
        row.resolvedBarcode = p.barcode || null;
        row.resolvedName = p.name || null;
        if (!row.imageUrl && p.image_url) row.imageUrl = p.image_url;
        if (row.subcategory === null && p.subcategory) row.subcategory = p.subcategory;
        if (row.productType === null && p.product_type) row.productType = p.product_type;
        // Only fill a blank: the row's own observed aisle always wins.
        if (!row.aisle && aisle) row.aisle = aisle;
      }
    } catch (e) {
      // A resolver failure must never fail the list itself.
    }
  }));
  return items;
}

module.exports = { listItemSelect, mapListItem, attachResolvedProducts };
