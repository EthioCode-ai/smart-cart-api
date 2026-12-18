// src/routes/stores.js
// ============================================================
// Stores Routes — with Google Places API integration
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const { resolveUnitPrice } = require('../utils/unitPrice');
const { deriveStoreFormat } = require('../utils/storeFormat');
const { authenticate, optionalAuth } = require('../middleware/auth');
const router = express.Router();

const GOOGLE_MAPS_KEY = process.env.G_MAPS;

// ── Helper: Format store response ───────────────────────────
const formatStore = (row, isFavorite = false) => ({
  id: row.id,
  name: row.name,
  address: row.address,
  latitude: parseFloat(row.latitude),
  longitude: parseFloat(row.longitude),
  phone: row.phone,
  hours: row.hours,
  rating: parseFloat(row.rating) || 0,
  photoReference: row.photo_reference,
  photoUrl: row.photo_reference && GOOGLE_MAPS_KEY
    ? `https://maps.googleapis.com/maps/api/place/photo?maxwidth=400&photoreference=${row.photo_reference}&key=${GOOGLE_MAPS_KEY}`
    : null,
  googlePlaceId: row.google_place_id,
  features: row.features || [],
  services: row.services || [],
  isOpen: row.is_open,
  isFavorite: isFavorite || row.is_favorite || false,
  favoriteNote: row.favorite_note,
});

// ── Helper: Format Google Places result ─────────────────────
const formatGooglePlace = (place) => ({
  id: `google_${place.place_id}`,
  name: place.name,
  address: place.vicinity || place.formatted_address || '',
  latitude: place.geometry?.location?.lat || 0,
  longitude: place.geometry?.location?.lng || 0,
  phone: null,
  hours: place.opening_hours?.weekday_text || null,
  rating: place.rating || 0,
  photoReference: place.photos?.[0]?.photo_reference || null,
  photoUrl: place.photos?.[0]?.photo_reference && GOOGLE_MAPS_KEY
    ? `https://maps.googleapis.com/maps/api/place/photo?maxwidth=400&photoreference=${place.photos[0].photo_reference}&key=${GOOGLE_MAPS_KEY}`
    : null,
  googlePlaceId: place.place_id,
  features: place.types || [],
  services: [],
  isOpen: place.opening_hours?.open_now ?? null,
  isFavorite: false,
  favoriteNote: null,
 distance: null, // Calculated server-side in fetchGooglePlaces
  totalRatings: place.user_ratings_total || 0,
  priceLevel: place.price_level ?? null,
});

// ── Helper: Haversine distance in km ──────────────────────────
const haversineKm = (lat1, lon1, lat2, lon2) => {
  const toRad = (deg) => deg * Math.PI / 180;
  const R = 6371; // Earth's radius in km
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// ── Helper: Fetch from Google Places API ──────────────────────
// Issues multiple parallel Nearby Search queries (one per relevant type),
// dedupes by place_id, and returns every grocery destination sorted by
// distance. Strict `type=` filters are reliable but each one alone is too
// narrow:
//   - `supermarket`            -> Neighborhood Markets, Kroger, Aldi, ethnic markets
//   - `grocery_or_supermarket` -> Google's broader legacy combined category
//   - `department_store`       -> Walmart Supercenters, Target, Costco, Sam's,
//                                 BJ's, Meijer, Fred Meyer (filtered by name
//                                 against KNOWN_GROCERY_CHAINS so we don't
//                                 pollute the list with Macy's/Kohl's etc.)
// A keyword-only query (the failed d97b066 approach) ranked Walmart Supercenters
// out because the keyword text doesn't appear in their place names. Multi-type
// is the right primitive.
const KNOWN_GROCERY_CHAINS = [
  'walmart', 'target', 'costco', 'sam\'s', 'sams club', 'bj\'s', 'bjs',
  'meijer', 'fred meyer', 'super target', 'walmart neighborhood',
];

const fetchGooglePlacesByType = async (originLat, originLng, radiusMeters, type) => {
  const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json`
    + `?location=${originLat},${originLng}`
    + `&radius=${radiusMeters}`
    + `&type=${type}`
    + `&key=${GOOGLE_MAPS_KEY}`;
  try {
    const response = await fetch(url);
    const data = await response.json();
    if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      console.error(`Google Places (${type}) error:`, data.status, data.error_message);
      return [];
    }
    return data.results || [];
  } catch (err) {
    console.error(`Google Places (${type}) fetch error:`, err.message);
    return [];
  }
};

const isGroceryDepartmentStore = (place) => {
  const name = (place.name || '').toLowerCase();
  return KNOWN_GROCERY_CHAINS.some(chain => name.includes(chain));
};

const fetchGooglePlaces = async (originLat, originLng, radiusMeters = 25000) => {
  if (!GOOGLE_MAPS_KEY) {
    console.warn('G_MAPS env variable not set - cannot fetch Google Places');
    return [];
  }

  // Three parallel queries. Each is one billable Places call; the multi-type
  // pattern is the cost we accept for full grocery coverage. Cached results
  // in our stores table amortize this across users in the same zone.
  const [supermarkets, grocerySupermarkets, departmentStores] = await Promise.all([
    fetchGooglePlacesByType(originLat, originLng, radiusMeters, 'supermarket'),
    fetchGooglePlacesByType(originLat, originLng, radiusMeters, 'grocery_or_supermarket'),
    fetchGooglePlacesByType(originLat, originLng, radiusMeters, 'department_store'),
  ]);

  // Dedupe by place_id. department_store results are restricted to known
  // grocery chains so non-grocery department stores (Macy's, Kohl's, JCPenney,
  // furniture stores) don't pollute the list.
  const filteredDeptStores = departmentStores.filter(isGroceryDepartmentStore);
  const byPlaceId = new Map();
  for (const place of [...supermarkets, ...grocerySupermarkets, ...filteredDeptStores]) {
    if (place.place_id && !byPlaceId.has(place.place_id)) {
      byPlaceId.set(place.place_id, place);
    }
  }

  // Format + attach distance + sort nearest-first. NO additional chain or
  // type filtering at this point - Avi's rule: ALL stores by distance.
  const stores = Array.from(byPlaceId.values()).map(place => {
    const store = formatGooglePlace(place);
    const distKm = haversineKm(originLat, originLng, store.latitude, store.longitude);
    store.distance = Math.round(distKm * 100) / 100;
    return store;
  });
  stores.sort((a, b) => a.distance - b.distance);
  return stores;
};

// ── Helper: Cache Google Places results in DB ───────────────
const cacheGoogleStores = async (stores) => {
  for (const store of stores) {
    try {
      await query(
        // chain/store_format must be set here, not left to a later backfill:
        // stores.format_key is generated from them, and a NULL format_key is
        // treated as unscoped, so a discovered store would pool its market
        // prices with every other chain in the zone.
        `INSERT INTO stores (name, address, latitude, longitude, rating, photo_reference, google_place_id, is_open, features, chain, store_format)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (google_place_id) DO UPDATE SET
           rating = EXCLUDED.rating,
           is_open = EXCLUDED.is_open,
           chain = COALESCE(stores.chain, EXCLUDED.chain),
           store_format = COALESCE(stores.store_format, EXCLUDED.store_format),
           updated_at = NOW()`,
        [
          store.name, store.address, store.latitude, store.longitude,
          store.rating, store.photoReference, store.googlePlaceId,
          store.isOpen, store.features || [],
          deriveStoreFormat(store.name).chain,
          deriveStoreFormat(store.name).storeFormat,
        ]
      );
    } catch (err) {
      // Silently skip cache errors — not critical
      // Table might not have google_place_id unique constraint yet
    }
  }
};

// ── GET /api/stores/nearby ──────────────────────────────────
router.get('/nearby', optionalAuth, async (req, res) => {
  try {
    const { lat, lng, radius = 25 } = req.query;

    if (!lat || !lng) {
      return errorResponse(res, 400, 'Latitude and longitude are required');
    }

    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);
    const radiusKm = parseFloat(radius);
    const radiusMeters = Math.min(radiusKm * 1000, 50000); // Google max 50km

    // Always fetch fresh from Google Places for real-time accuracy
    const googleStores = await fetchGooglePlaces(latitude, longitude, radiusMeters);

    if (googleStores.length > 0) {
      // Cache in background for offline fallback — don't block response
      cacheGoogleStores(googleStores).catch(() => {});

      // ── Give the client OUR id wherever we know the place ──
      // This used to return `google_<place_id>` for every row. The client
      // cannot send that as a storeId - it is not a UUID - so nothing
      // downstream could be scoped to a store: prices fell back to the
      // 80.5 km zone, aisle badges never appeared, and the chain+format
      // scoping never engaged. 142 of 146 stores already carry a
      // google_place_id, so almost every row can be resolved here.
      //
      // Stores we hold but Google did not return are appended, because a store
      // we have prices for must be selectable whether or not Places lists it.
      let merged = googleStores;
      let source = 'google_places';
      try {
        const placeIds = googleStores.map((s) => s.googlePlaceId).filter(Boolean);
        const known = await query(
          `SELECT *,
             (6371 * acos(LEAST(1.0, cos(radians($1)) * cos(radians(latitude)) *
              cos(radians(longitude) - radians($2)) +
              sin(radians($1)) * sin(radians(latitude))))) AS distance,
             (SELECT count(*)::int FROM store_prices sp WHERE sp.store_id = stores.id) AS price_count
            FROM stores
           WHERE latitude IS NOT NULL AND longitude IS NOT NULL
             AND (google_place_id = ANY($4::text[])
                  OR (6371 * acos(LEAST(1.0, cos(radians($1)) * cos(radians(latitude)) *
                       cos(radians(longitude) - radians($2)) +
                       sin(radians($1)) * sin(radians(latitude))))) < $3)`,
          [latitude, longitude, radiusKm, placeIds.length ? placeIds : ['']],
        );

        const byPlaceId = new Map(
          known.rows.filter((r) => r.google_place_id).map((r) => [r.google_place_id, r]),
        );
        const used = new Set();

        merged = googleStores.map((g) => {
          const row = g.googlePlaceId ? byPlaceId.get(g.googlePlaceId) : null;
          if (!row) return g;
          used.add(row.id);
          // Our id and stored fields win; Google's live signals are layered on.
          return {
            ...g,
            id: row.id,
            dbId: row.id,
            priceCount: row.price_count,
            isFavorite: g.isFavorite || row.is_favorite || false,
            favoriteNote: row.favorite_note ?? g.favoriteNote,
          };
        });

        const missed = known.rows
          .filter((r) => !used.has(r.id) && parseFloat(r.distance) < radiusKm)
          .map((r) => ({
            ...formatStore(r),
            dbId: r.id,
            priceCount: r.price_count,
            distance: Math.round(parseFloat(r.distance) * 100) / 100,
          }));
        if (missed.length > 0) {
          merged = [...merged, ...missed];
          source = 'google_places+database';
        }
      } catch (mergeErr) {
        // A merge failure must not cost the user their store list.
        console.error('Nearby store id-merge error:', mergeErr.message);
      }

      return successResponse(res, { stores: merged, source });
    }

    // Fallback: local DB only when Google returns nothing (no API key, network issue, etc.)
    console.warn('Google Places returned 0 results — falling back to local DB');
    const result = await query(
      `SELECT *,
        (6371 * acos(cos(radians($1)) * cos(radians(latitude)) *
         cos(radians(longitude) - radians($2)) +
         sin(radians($1)) * sin(radians(latitude)))) AS distance
       FROM stores
       WHERE latitude IS NOT NULL AND longitude IS NOT NULL
         AND (6371 * acos(cos(radians($1)) * cos(radians(latitude)) *
              cos(radians(longitude) - radians($2)) +
              sin(radians($1)) * sin(radians(latitude)))) < $3
       ORDER BY distance
       LIMIT 50`,
      [latitude, longitude, radiusKm]
    );

    const stores = result.rows.map(row => ({
      ...formatStore(row),
      distance: Math.round(parseFloat(row.distance) * 100) / 100,
    }));

    successResponse(res, { stores, source: 'database' });
  } catch (error) {
    console.error('Get nearby stores error:', error);
    errorResponse(res, 500, 'Failed to fetch nearby stores');
  }
});

// ── GET /api/stores/search ──────────────────────────────────
router.get('/search', optionalAuth, async (req, res) => {
  try {
    const { q, lat, lng, limit = 20 } = req.query;

    if (!q || q.trim().length < 2) {
      return successResponse(res, { stores: [] });
    }

    // Try local DB first
    let queryText = `
      SELECT s.*,
        CASE WHEN fs.id IS NOT NULL THEN true ELSE false END as is_favorite,
        fs.description as favorite_note
      FROM stores s
      LEFT JOIN favorite_stores fs ON s.id = fs.store_id AND fs.user_id = $1
      WHERE s.name ILIKE $2 OR s.address ILIKE $2
    `;
    const params = [req.user?.id || null, `%${q}%`];

    if (lat && lng) {
      queryText += `
        ORDER BY (6371 * acos(cos(radians($3)) * cos(radians(latitude)) *
                  cos(radians(longitude) - radians($4)) +
                  sin(radians($3)) * sin(radians(latitude))))
      `;
      params.push(parseFloat(lat), parseFloat(lng));
    } else {
      queryText += ' ORDER BY s.rating DESC NULLS LAST';
    }

    queryText += ` LIMIT $${params.length + 1}`;
    params.push(parseInt(limit));

    const result = await query(queryText, params);

    // If local results found, return them
    if (result.rows.length > 0) {
      return successResponse(res, { stores: result.rows.map(row => formatStore(row)) });
    }

    // Otherwise, search Google Places
    if (lat && lng && GOOGLE_MAPS_KEY) {
      const url = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(q + ' grocery store')}&location=${lat},${lng}&radius=15000&key=${GOOGLE_MAPS_KEY}`;
      try {
        const response = await fetch(url);
        const data = await response.json();
        if (data.status === 'OK') {
          const stores = (data.results || []).slice(0, limit).map(formatGooglePlace);
          return successResponse(res, { stores, source: 'google_places' });
        }
      } catch (err) {
        console.error('Google Places search error:', err.message);
      }
    }

    successResponse(res, { stores: [] });
  } catch (error) {
    console.error('Search stores error:', error);
    errorResponse(res, 500, 'Failed to search stores');
  }
});

// ── GET /api/stores/favorites ───────────────────────────────
router.get('/favorites', authenticate, async (req, res) => {
  try {
    const result = await query(
      `SELECT s.*, true as is_favorite, fs.description as favorite_note
       FROM stores s
       JOIN favorite_stores fs ON s.id = fs.store_id
       WHERE fs.user_id = $1
       ORDER BY fs.created_at DESC`,
      [req.user.id]
    );
    successResponse(res, { stores: result.rows.map(row => formatStore(row, true)) });
  } catch (error) {
    console.error('Get favorite stores error:', error);
    errorResponse(res, 500, 'Failed to fetch favorite stores');
  }
});

// ── GET /api/stores/:id ─────────────────────────────────────
router.get('/:id', optionalAuth, async (req, res) => {
  try {
    const result = await query(
      `SELECT s.*,
        CASE WHEN fs.id IS NOT NULL THEN true ELSE false END as is_favorite,
        fs.description as favorite_note
       FROM stores s
       LEFT JOIN favorite_stores fs ON s.id = fs.store_id AND fs.user_id = $2
       WHERE s.id = $1`,
      [req.params.id, req.user?.id || null]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    successResponse(res, { store: formatStore(result.rows[0]) });
  } catch (error) {
    console.error('Get store error:', error);
    errorResponse(res, 500, 'Failed to fetch store');
  }
});

// ── GET /api/stores/:id/features ────────────────────────────
router.get('/:id/features', async (req, res) => {
  try {
    const result = await query(
      'SELECT features, services FROM stores WHERE id = $1',
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    successResponse(res, {
      features: result.rows[0].features || [],
      services: result.rows[0].services || [],
    });
  } catch (error) {
    console.error('Get store features error:', error);
    errorResponse(res, 500, 'Failed to fetch store features');
  }
});

// ── GET /api/stores/:id/layout ──────────────────────────────
router.get('/:id/layout', async (req, res) => {
  try {
    const result = await query(
      `SELECT sl.* FROM store_layout sl
       WHERE sl.store_id = $1`,
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return successResponse(res, {
        layout: {
          aisles: [],
          sections: [],
          pointsOfInterest: [],
        },
      });
    }

    const layout = result.rows[0];

    successResponse(res, {
      layout: {
        aisles: layout.aisles || [],
        sections: layout.sections || [],
        pointsOfInterest: layout.points_of_interest || [],
        updatedAt: layout.updated_at,
      },
    });
  } catch (error) {
    console.error('Get store layout error:', error);
    errorResponse(res, 500, 'Failed to fetch store layout');
  }
});

// ── GET /api/stores/:id/contributions ───────────────────────
router.get('/:id/contributions', async (req, res) => {
  try {
    const result = await query(
      `SELECT sc.*, u.name as contributor_name
       FROM store_contributions sc
       JOIN users u ON sc.user_id = u.id
       WHERE sc.store_id = $1 AND sc.status = 'approved'
       ORDER BY sc.created_at DESC
       LIMIT 10`,
      [req.params.id]
    );

    const contributions = result.rows.map(row => ({
      id: row.id,
      videoUrl: row.video_url,
      layoutData: row.layout_data,
      status: row.status,
      contributorName: row.contributor_name,
      createdAt: row.created_at,
    }));

    successResponse(res, { contributions });
  } catch (error) {
    console.error('Get contributions error:', error);
    errorResponse(res, 500, 'Failed to fetch contributions');
  }
});

// ── GET /api/stores/:id/products ────────────────────────────
// Avi-locked spec 2026-06-02:
//   #1 scope     : all moat scans at this store (no scanned_by filter)
//   #3 voice/text: excluded by construction - store_prices is only ever
//                  written by products.js scan paths (Walk & Scan,
//                  barcode, gpt_vision OCR). Manual list entries never
//                  enter store_prices, so no source filter is needed.
//   #4 price     : most-recent. The UNIQUE (store_id, barcode) constraint
//                  on store_prices means one row per product per store,
//                  with the latest scan's price (INSERT...ON CONFLICT
//                  UPDATE overwrites). ORDER BY updated_at DESC gives
//                  most-recently-scanned first.
//
// Query params:
//   q      - optional case-insensitive name search (ILIKE)
//   limit  - default 50, capped at 200
//   offset - default 0 for pagination
//
// Response shape:
//   { store: { id, name }, products: [...], total, limit, offset }
//
// COUNT(*) OVER() carries the unfiltered-by-pagination total in every row
// so the client gets pagination metadata without a second roundtrip.
router.get('/:id/products', optionalAuth, async (req, res) => {
  try {
    const { q, limit, offset, department, category, subcategory, productType, sort } = req.query;
    const lim = Math.min(parseInt(limit, 10) || 50, 200);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    const search = q && q.trim().length > 0 ? q.trim() : null;

    // Taxonomy filters. Each is an exact, case-insensitive match - these
    // values come from the facets endpoint, not free text, so a LIKE would
    // only invite "Cheese" to also match "Cheesecake Pastries".
    const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    const dept = clean(department);
    const cat = clean(category);
    const sub = clean(subcategory);
    const ptype = clean(productType);

    // Shopping an actual store means walking it in aisle order, so that is
    // offered alongside the default most-recently-seen ordering.
    const ORDERINGS = {
      recent: 'sp.updated_at DESC',
      name:   'p.name ASC',
      price:  'sp.price ASC NULLS LAST',
      aisle:  'sp.aisle_number ASC NULLS LAST, p.name ASC',
    };
    const orderBy = ORDERINGS[clean(sort)] || ORDERINGS.recent;

    const storeResult = await query(
      'SELECT id, name FROM stores WHERE id = $1',
      [req.params.id]
    );
    if (storeResult.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    const productsResult = await query(
      `SELECT
         p.barcode, p.name, p.brand, p.category, p.image_url,
         p.department, p.subcategory, p.product_type,
         -- products.unit_price is numeric(10,4); store_prices.unit_price is
         -- numeric(10,2). Both are returned so resolveUnitPrice can serve the
         -- precise one - rounding a rate to cents is 25% off on cheap items.
         p.unit_price AS product_unit_price, p.unit_price_uom AS product_unit_price_uom,
         sp.price, sp.regular_price, sp.unit_price, sp.unit_price_uom,
         sp.price_uom, sp.is_weight_based,
         sp.aisle_number, sp.source, sp.updated_at AS last_scanned_at,
         COUNT(*) OVER() AS total_count
       FROM store_prices sp
       JOIN products p ON p.barcode = sp.barcode
       WHERE sp.store_id = $1
         AND p.is_age_restricted = FALSE
         AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%')
         AND ($5::text IS NULL OR LOWER(p.department)  = LOWER($5))
         AND ($6::text IS NULL OR LOWER(p.category)    = LOWER($6))
         AND ($7::text IS NULL OR LOWER(p.subcategory) = LOWER($7))
         AND ($8::text IS NULL OR LOWER(p.product_type)= LOWER($8))
       ORDER BY ${orderBy}
       LIMIT $3 OFFSET $4`,
      [req.params.id, search, lim, off, dept, cat, sub, ptype]
    );

    const rows = productsResult.rows;
    const total = rows.length > 0 ? parseInt(rows[0].total_count, 10) : 0;
    const products = rows.map(row => {
      const unit = resolveUnitPrice({
        preciseValue: row.product_unit_price,
        preciseUom: row.product_unit_price_uom,
        rowValue: row.unit_price,
        rowUom: row.unit_price_uom,
      });
      return {
        barcode: row.barcode,
        name: row.name,
        brand: row.brand,
        category: row.category,
        department: row.department,
        subcategory: row.subcategory,
        productType: row.product_type,
        imageUrl: row.image_url,
        price: row.price !== null ? parseFloat(row.price) : null,
        regularPrice: row.regular_price !== null ? parseFloat(row.regular_price) : null,
        unitPrice: unit.value,
        // a unit price is meaningless without its unit; always paired
        unitPriceUom: unit.uom,
        priceUom: row.price_uom || null,
        // true when the price above IS the per-unit rate, not a package price
        isWeightBased: row.is_weight_based === true,
        aisleNumber: row.aisle_number,
        source: row.source,
        lastScannedAt: row.last_scanned_at,
      };
    });

    successResponse(res, {
      store: { id: storeResult.rows[0].id, name: storeResult.rows[0].name },
      products,
      total,
      limit: lim,
      offset: off,
      appliedFilters: { q: search, department: dept, category: cat, subcategory: sub, productType: ptype, sort: clean(sort) || 'recent' },
    });
  } catch (error) {
    // 42P01 = relation does not exist (store_prices/products missing).
    // In that case return empty list rather than 500 - matches the
    // graceful-degrade pattern used elsewhere when moat tables aren't
    // initialized yet (e.g. recommendations.js).
    if (error.code === '42P01') {
      return successResponse(res, { products: [], total: 0, limit: 50, offset: 0 });
    }
    console.error('Get store products error:', error);
    errorResponse(res, 500, 'Failed to fetch store products');
  }
});

// ── GET /api/stores/:id/product-facets ──────────────────────
// The taxonomy actually present AT THIS STORE, with counts, nested
// department -> category -> subcategory. Drives the filter pickers so they
// only ever offer values that will return results - an empty filter is a
// dead end the user has to back out of.
//
// Counts respect ?q= so the facets narrow with the search, the way a real
// faceted search behaves.
router.get('/:id/product-facets', optionalAuth, async (req, res) => {
  try {
    const { q } = req.query;
    const search = q && q.trim().length > 0 ? q.trim() : null;

    const { rows } = await query(
      `SELECT
         COALESCE(p.department, '(none)')  AS department,
         COALESCE(p.category, '(none)')    AS category,
         COALESCE(p.subcategory, '(none)') AS subcategory,
         COUNT(*)::int                     AS n
       FROM store_prices sp
       JOIN products p ON p.barcode = sp.barcode
       WHERE sp.store_id = $1
         AND p.is_age_restricted = FALSE
         AND ($2::text IS NULL OR p.name ILIKE '%' || $2 || '%')
       GROUP BY 1,2,3
       ORDER BY 1,2,3`,
      [req.params.id, search]
    );

    // fold the flat grouping into the nested shape the UI wants
    const byDept = new Map();
    let total = 0;
    for (const r of rows) {
      total += r.n;
      if (!byDept.has(r.department)) byDept.set(r.department, { name: r.department, count: 0, categories: new Map() });
      const d = byDept.get(r.department);
      d.count += r.n;
      if (!d.categories.has(r.category)) d.categories.set(r.category, { name: r.category, count: 0, subcategories: [] });
      const c = d.categories.get(r.category);
      c.count += r.n;
      c.subcategories.push({ name: r.subcategory, count: r.n });
    }

    const departments = [...byDept.values()]
      .map((d) => ({
        name: d.name,
        count: d.count,
        categories: [...d.categories.values()].sort((a, b) => b.count - a.count),
      }))
      .sort((a, b) => b.count - a.count);

    successResponse(res, { departments, total });
  } catch (error) {
    // same graceful degrade as the products listing: an uninitialised
    // moat table should produce an empty filter set, not a 500.
    if (error.code === '42P01' || error.code === '42703') {
      return successResponse(res, { departments: [], total: 0 });
    }
    console.error('Get store product facets error:', error);
    errorResponse(res, 500, 'Failed to fetch product facets');
  }
});

// ── POST /api/stores/:id/contributions ──────────────────────
router.post('/:id/contributions', authenticate, async (req, res) => {
  try {
    const { videoUrl, layoutData } = req.body;

    // Verify store exists
    const storeCheck = await query(
      'SELECT id FROM stores WHERE id = $1',
      [req.params.id]
    );

    if (storeCheck.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    const result = await query(
      `INSERT INTO store_contributions (store_id, user_id, video_url, layout_data, status)
       VALUES ($1, $2, $3, $4, 'pending')
       RETURNING *`,
      [req.params.id, req.user.id, videoUrl, JSON.stringify(layoutData)]
    );

    successResponse(res, {
      contribution: {
        id: result.rows[0].id,
        storeId: result.rows[0].store_id,
        status: result.rows[0].status,
        createdAt: result.rows[0].created_at,
      },
    }, 201);
  } catch (error) {
    console.error('Create contribution error:', error);
    errorResponse(res, 500, 'Failed to create contribution');
  }
});

// ── POST /api/stores/:id/favorite ───────────────────────────
router.post('/:id/favorite', authenticate, async (req, res) => {
  try {
    const { note } = req.body;
    await query(
      `INSERT INTO favorite_stores (user_id, store_id, description)
       VALUES ($1, $2, $3)
       ON CONFLICT (user_id, store_id) DO UPDATE SET description = $3`,
      [req.user.id, req.params.id, note || null]
    );
    successResponse(res, { message: 'Store added to favorites' });
  } catch (error) {
    console.error('Add favorite error:', error);
    errorResponse(res, 500, 'Failed to add favorite');
  }
});

// ── DELETE /api/stores/:id/favorite ─────────────────────────
router.delete('/:id/favorite', authenticate, async (req, res) => {
  try {
    await query(
      'DELETE FROM favorite_stores WHERE user_id = $1 AND store_id = $2',
      [req.user.id, req.params.id]
    );
    successResponse(res, { message: 'Store removed from favorites' });
  } catch (error) {
    console.error('Remove favorite error:', error);
    errorResponse(res, 500, 'Failed to remove favorite');
  }
});

// ── GET /api/stores/:id/directions ──────────────────────────
router.get('/:id/directions', async (req, res) => {
  try {
    const { origin_lat, origin_lng, mode = 'driving' } = req.query;

    if (!origin_lat || !origin_lng) {
      return errorResponse(res, 400, 'Origin latitude and longitude are required');
    }

    // Get store location
    const result = await query(
      'SELECT latitude, longitude, address FROM stores WHERE id = $1',
      [req.params.id]
    );

    if (result.rows.length === 0) {
      return errorResponse(res, 404, 'Store not found');
    }

    const store = result.rows[0];

    if (!GOOGLE_MAPS_KEY) {
      // Return deep link for Google Maps app
      return successResponse(res, {
        directionsUrl: `https://www.google.com/maps/dir/?api=1&origin=${origin_lat},${origin_lng}&destination=${store.latitude},${store.longitude}&travelmode=${mode}`,
        distance: null,
        duration: null,
      });
    }

    // Fetch directions from Google Directions API
    const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${origin_lat},${origin_lng}&destination=${store.latitude},${store.longitude}&mode=${mode}&key=${GOOGLE_MAPS_KEY}`;

    const response = await fetch(url);
    const data = await response.json();

    if (data.status !== 'OK') {
      return successResponse(res, {
        directionsUrl: `https://www.google.com/maps/dir/?api=1&origin=${origin_lat},${origin_lng}&destination=${store.latitude},${store.longitude}&travelmode=${mode}`,
        distance: null,
        duration: null,
      });
    }

    const route = data.routes[0];
    const leg = route.legs[0];

    successResponse(res, {
      distance: leg.distance.text,
      duration: leg.duration.text,
      directionsUrl: `https://www.google.com/maps/dir/?api=1&origin=${origin_lat},${origin_lng}&destination=${store.latitude},${store.longitude}&travelmode=${mode}`,
      steps: leg.steps.map(step => ({
        instruction: step.html_instructions.replace(/<[^>]*>/g, ''),
        distance: step.distance.text,
        duration: step.duration.text,
      })),
      polyline: route.overview_polyline.points,
    });
  } catch (error) {
    console.error('Get directions error:', error);
    errorResponse(res, 500, 'Failed to fetch directions');
  }
});

// ── POST /api/stores/register ─────────────────────────────
// Register a Google Places store in the local DB (upsert by google_place_id)
// Returns the real PostgreSQL store ID for use with store-layouts endpoints

router.post('/register', optionalAuth, async (req, res) => {
  try {
    const { name, address, latitude, longitude, rating, photoReference, googlePlaceId, isOpen, features } = req.body;

    if (!googlePlaceId || !name) {
      return errorResponse(res, 400, 'Store name and Google Place ID are required');
    }

    const result = await query(
      `INSERT INTO stores (name, address, latitude, longitude, rating, photo_reference, google_place_id, is_open, features)
       VALUES ($1, $2, $3::FLOAT, $4::FLOAT, $5::FLOAT, $6, $7, $8::BOOLEAN, $9)
       ON CONFLICT (google_place_id) DO UPDATE SET
         name = EXCLUDED.name,
         address = EXCLUDED.address,
         latitude = $3::FLOAT,
         longitude = $4::FLOAT,
         rating = EXCLUDED.rating,
         photo_reference = EXCLUDED.photo_reference,
         is_open = EXCLUDED.is_open,
         updated_at = NOW()
       RETURNING id, name, address, latitude, longitude, rating, google_place_id`,
      [name, address, latitude, longitude, rating || 0, photoReference || null, googlePlaceId, isOpen || false, features || []]
    );

    const store = result.rows[0];

    successResponse(res, {
      store: {
        id: store.id,
        name: store.name,
        address: store.address,
        latitude: parseFloat(store.latitude),
        longitude: parseFloat(store.longitude),
        rating: parseFloat(store.rating) || 0,
        googlePlaceId: store.google_place_id,
      },
    });
  } catch (error) {
    console.error('Register store error:', error);
    errorResponse(res, 500, 'Failed to register store');
  }
});

// ─── GPT-4o Vision OCR for Aisle Signs ───
router.post('/ocr-aisle', authenticate, async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'imageBase64 required' });

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o',
        max_tokens: 200,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Read this grocery store aisle sign. Return ONLY valid JSON with no markdown:\n{"aisles": ["A2", "A3"], "departments": ["Desserts", "Ice Cream"]}\n\nRules:\n- aisles = array of aisle identifiers shown on the sign (e.g. "A2", "7", "D14")\n- If the sign shows two aisles (like "A2 | A3"), return both in the array\n- departments = array of department/category names listed on the sign\n- Return exact text as shown, properly capitalized\n- If you cannot read a field, use empty array []',
            },
            {
              type: 'image_url',
              image_url: {
                url: `data:image/jpeg;base64,${imageBase64}`,
                detail: 'low',
              },
            },
          ],
        }],
      }),
    });

    const data = await response.json();
    const text = data.choices?.[0]?.message?.content || '';
    const cleaned = text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(cleaned);

    res.json({
      aisles: parsed.aisles || [],
      departments: parsed.departments || [],
      source: 'gpt_vision',
    });
  } catch (err) {
    console.error('GPT Vision aisle OCR error:', err.message);
    res.status(500).json({ error: 'Vision OCR failed' });
  }
});

module.exports = router;