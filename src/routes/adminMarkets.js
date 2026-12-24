// src/routes/adminMarkets.js
// ============================================================
// MARKETS: THE COUNTRY, NOT OUR FOOTPRINT.
//
// Mounted inside admin.js, so already behind requireAdmin.
//
// The first version of this clustered markets out of our own store
// coordinates, which answers "where have we been" - a different question
// from "where could we go". It could only ever offer the four places the app
// had already been opened in. The list is now the major US metros, each
// annotated with how much of it we actually cover, so the gap is visible
// rather than absent.
//
// DISCOVERY DOES NOT WRITE. /discover asks Google what is there and returns
// it marked known or new. It deliberately does NOT cache, because caching on
// a look is exactly how 161 of our 164 stores arrived - as Places rows minted
// by whoever happened to open the app somewhere. Importing is a separate,
// explicit call with an explicit list.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const audit = require('../services/adminAudit');
const { US_MARKETS, byId, milesBetween } = require('../data/usMarkets');

const router = express.Router();
const GOOGLE_MAPS_KEY = process.env.G_MAPS;

// ── GET /api/admin/markets ──────────────────────────────────
// Every market, with our coverage of each.
router.get('/', async (_req, res) => {
  try {
    const r = await query(
      `SELECT s.latitude::float AS lat, s.longitude::float AS lng,
              (SELECT count(*)::int FROM store_prices sp WHERE sp.store_id = s.id) AS prices,
              (SELECT count(*)::int FROM store_aisles sa WHERE sa.store_id = s.id) AS aisles
         FROM stores s
        WHERE s.latitude IS NOT NULL AND s.longitude IS NOT NULL`,
    );

    const markets = US_MARKETS.map((m) => {
      // Count against the market's own radius, not a fixed one: Riverside is
      // not Burlington.
      const inside = r.rows.filter((s) => milesBetween(m, s) <= m.radius);
      return {
        ...m,
        stores: inside.length,
        priced: inside.filter((s) => s.prices > 0).length,
        mapped: inside.filter((s) => s.aisles > 0).length,
      };
    });

    // Markets we actually operate in first, then the rest of the country in
    // its listed order. An operator opens this to work, not to browse.
    const covered = markets.filter((m) => m.stores > 0)
      .sort((a, b) => b.priced - a.priced || b.stores - a.stores);
    const rest = markets.filter((m) => m.stores === 0);

    successResponse(res, {
      markets: [...covered, ...rest],
      coveredCount: covered.length,
      totalMarkets: markets.length,
      storesOnRecord: r.rows.length,
      discoveryAvailable: !!GOOGLE_MAPS_KEY,
    });
  } catch (error) {
    console.error('Admin markets error:', error);
    errorResponse(res, 500, 'Failed to load markets');
  }
});

// ── GET /api/admin/markets/stores ───────────────────────────
// What WE hold inside a radius. Free, instant, no Google.
router.get('/stores', async (req, res) => {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const miles = Math.min(Math.max(Number(req.query.miles) || 25, 1), 200);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return errorResponse(res, 400, 'lat and lng are required');
    }

    const dLat = miles / 69;
    const dLng = miles / (69 * Math.cos(lat * (Math.PI / 180)) || 1);

    const r = await query(
      `SELECT s.id, s.name, s.address, s.chain, s.store_format, s.format_key,
              s.google_place_id,
              s.latitude::float AS lat, s.longitude::float AS lng,
              (SELECT count(*)::int FROM store_prices sp WHERE sp.store_id = s.id) AS prices,
              (SELECT count(*)::int FROM store_aisles sa WHERE sa.store_id = s.id) AS aisles
         FROM stores s
        WHERE s.latitude BETWEEN $1 AND $2 AND s.longitude BETWEEN $3 AND $4`,
      [lat - dLat, lat + dLat, lng - dLng, lng + dLng],
    );

    const inside = r.rows
      .map((s) => ({ ...s, miles: Number(milesBetween({ lat, lng }, s).toFixed(1)) }))
      .filter((s) => s.miles <= miles)
      .sort((a, b) => (b.prices + b.aisles) - (a.prices + a.aisles) || a.miles - b.miles);

    const byChain = {};
    for (const s of inside) byChain[s.chain || 'other'] = (byChain[s.chain || 'other'] || 0) + 1;

    successResponse(res, {
      centre: { lat, lng },
      miles,
      stores: inside,
      summary: {
        total: inside.length,
        priced: inside.filter((s) => s.prices > 0).length,
        mapped: inside.filter((s) => s.aisles > 0).length,
        unknown: inside.filter((s) => s.prices === 0 && s.aisles === 0).length,
        priceRows: inside.reduce((a, s) => a + s.prices, 0),
        byChain,
      },
    });
  } catch (error) {
    console.error('Admin market stores error:', error);
    errorResponse(res, 500, 'Failed to load stores for this market');
  }
});

// ── Google Places, read-only ────────────────────────────────
const TYPES = ['supermarket', 'grocery_or_supermarket', 'department_store'];

async function placesByType(lat, lng, metres, type) {
  const url = 'https://maps.googleapis.com/maps/api/place/nearbysearch/json'
    + `?location=${lat},${lng}&radius=${metres}&type=${type}&key=${GOOGLE_MAPS_KEY}`;
  const r = await fetch(url);
  const d = await r.json();
  if (d.status !== 'OK' && d.status !== 'ZERO_RESULTS') {
    throw new Error(`Google Places: ${d.status}${d.error_message ? ` — ${d.error_message}` : ''}`);
  }
  return d.results || [];
}

// ── GET /api/admin/markets/discover ─────────────────────────
// Ask Google what is in this market. Writes NOTHING.
router.get('/discover', async (req, res) => {
  try {
    if (!GOOGLE_MAPS_KEY) {
      return errorResponse(res, 503,
        'Discovery needs G_MAPS set on the API. Stores we already hold still show.');
    }
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return errorResponse(res, 400, 'lat and lng are required');
    }
    // Places caps a nearby search at 50 km. Asking for more silently returns
    // 50 km of results, which would quietly under-report a wide market.
    const miles = Math.min(Math.max(Number(req.query.miles) || 25, 1), 31);
    const metres = Math.round(miles * 1609.34);

    const batches = await Promise.all(TYPES.map((t) => placesByType(lat, lng, metres, t)));
    const seen = new Map();
    for (const list of batches.flat()) {
      if (!list?.place_id || seen.has(list.place_id)) continue;
      seen.set(list.place_id, list);
    }

    const ids = [...seen.keys()];
    const known = ids.length
      ? await query('SELECT google_place_id, id FROM stores WHERE google_place_id = ANY($1)', [ids])
      : { rows: [] };
    const knownBy = new Map(known.rows.map((k) => [k.google_place_id, k.id]));

    const found = [...seen.values()].map((p) => ({
      placeId: p.place_id,
      name: p.name,
      address: p.vicinity || p.formatted_address || null,
      lat: p.geometry?.location?.lat,
      lng: p.geometry?.location?.lng,
      rating: p.rating ?? null,
      storeId: knownBy.get(p.place_id) || null,
      known: knownBy.has(p.place_id),
    })).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng));

    successResponse(res, {
      searchedMiles: miles,
      // Said plainly so the cost of looking is never a surprise.
      placesCalls: TYPES.length,
      found,
      newCount: found.filter((p) => !p.known).length,
      knownCount: found.filter((p) => p.known).length,
    });
  } catch (error) {
    console.error('Admin discover error:', error.message);
    errorResponse(res, 502, error.message || 'Google Places lookup failed');
  }
});

// ── POST /api/admin/markets/import ──────────────────────────
// Add specific places to the catalogue. Explicit list only.
router.post('/import', async (req, res) => {
  try {
    const { places, note } = req.body || {};
    if (!Array.isArray(places) || !places.length) {
      return errorResponse(res, 400, 'places must be a non-empty array');
    }
    if (places.length > 60) return errorResponse(res, 400, 'Too many at once (max 60)');

    const added = [];
    for (const p of places) {
      if (!p?.placeId || !p?.name || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) continue;
      const r = await query(
        `INSERT INTO stores (name, address, latitude, longitude, google_place_id)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (google_place_id) DO NOTHING
         RETURNING id, name`,
        [p.name, p.address || null, p.lat, p.lng, p.placeId],
      );
      if (r.rowCount) added.push(r.rows[0]);
    }

    await audit.record(req, {
      action: 'store.import',
      targetType: 'store',
      targetId: 'bulk',
      before: null,
      after: { added: added.length, names: added.map((a) => a.name).slice(0, 30) },
      note: note || null,
    });

    successResponse(res, { added: added.length, stores: added });
  } catch (error) {
    console.error('Admin import error:', error);
    errorResponse(res, 500, 'Failed to import');
  }
});

module.exports = router;
