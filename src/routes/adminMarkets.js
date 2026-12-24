// src/routes/adminMarkets.js
// ============================================================
// MARKETS, DERIVED RATHER THAN DECLARED.
//
// Mounted inside admin.js, so already behind requireAdmin.
//
// There is no market table and there should not be one yet. The stores we
// hold cluster into three places - Northwest Arkansas, the Bay Area, Dallas -
// and all of that is readable from their coordinates. Hardcoding a list would
// mean a new market is invisible until somebody remembers to add it, and the
// whole reason we found out about Dallas and the Bay Area is that nobody had
// declared them: 161 of 164 stores arrived as Google Places cache rows from
// wherever the app happened to be opened.
//
// So markets are CLUSTERED from the data each time. A market appears because
// stores are there, and disappears when they are not.
//
// THE RADIUS IS NOT DECORATION. Prices are regionalised - a scan is shared
// with everyone inside the zone and nobody outside it - so the radius on the
// dashboard is the same quantity that decides who sees a price. It is shown
// in miles because that is what the zone is specified in.
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');

const router = express.Router();

const MILES_PER_DEG_LAT = 69.0;
// Stores within this of a cluster's centre belong to it. Wide enough that one
// metro does not split into suburbs, tight enough that Dallas and Bentonville
// never merge.
const CLUSTER_MILES = 45;

function milesBetween(a, b) {
  const dLat = (a.lat - b.lat) * MILES_PER_DEG_LAT;
  const dLng = (a.lng - b.lng) * MILES_PER_DEG_LAT
    * Math.cos(((a.lat + b.lat) / 2) * (Math.PI / 180));
  return Math.sqrt(dLat * dLat + dLng * dLng);
}

/** The city that appears most often in a cluster's addresses. */
function nameFor(rows) {
  const counts = new Map();
  for (const r of rows) {
    const city = String(r.address || '').split(',')[1]?.trim();
    if (!city) continue;
    counts.set(city, (counts.get(city) || 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  // Name it after the biggest city and say how many others are in it, rather
  // than inventing a regional name nobody uses.
  if (!best) return 'Unnamed area';
  return counts.size > 1 ? `${best[0]} & ${counts.size - 1} nearby` : best[0];
}

// ── GET /api/admin/markets ──────────────────────────────────
router.get('/', async (_req, res) => {
  try {
    const r = await query(
      `SELECT s.id, s.name, s.address, s.chain, s.format_key,
              s.latitude::float AS lat, s.longitude::float AS lng,
              (SELECT count(*)::int FROM store_prices sp WHERE sp.store_id = s.id) AS prices,
              (SELECT count(*)::int FROM store_aisles sa WHERE sa.store_id = s.id) AS aisles
         FROM stores s
        WHERE s.latitude IS NOT NULL AND s.longitude IS NOT NULL`,
    );

    // Greedy clustering, seeded by the busiest stores so a market centres on
    // where the data actually is rather than on whichever row came first.
    const stores = r.rows.sort((a, b) => (b.prices + b.aisles) - (a.prices + a.aisles));
    const clusters = [];
    for (const s of stores) {
      const pt = { lat: s.lat, lng: s.lng };
      const near = clusters.find((c) => milesBetween(c.centre, pt) <= CLUSTER_MILES);
      if (near) { near.stores.push(s); continue; }
      clusters.push({ centre: pt, stores: [s] });
    }

    // Re-centre on the mean once membership is settled, so the seed store
    // does not permanently skew the middle of the market.
    const markets = clusters.map((c, i) => {
      const lat = c.stores.reduce((a, s) => a + s.lat, 0) / c.stores.length;
      const lng = c.stores.reduce((a, s) => a + s.lng, 0) / c.stores.length;
      const centre = { lat, lng };
      const spread = Math.max(...c.stores.map((s) => milesBetween(centre, { lat: s.lat, lng: s.lng })));
      return {
        id: `m${i + 1}`,
        name: nameFor(c.stores),
        centre,
        // How far out the furthest store sits, so the radius control can open
        // wide enough to contain the market it is pointed at.
        spreadMiles: Math.ceil(spread),
        stores: c.stores.length,
        priced: c.stores.filter((s) => s.prices > 0).length,
        mapped: c.stores.filter((s) => s.aisles > 0).length,
      };
    }).sort((a, b) => b.priced - a.priced || b.stores - a.stores);

    successResponse(res, { markets, totalStores: stores.length });
  } catch (error) {
    console.error('Admin markets error:', error);
    errorResponse(res, 500, 'Failed to work out the markets');
  }
});

// ── GET /api/admin/markets/stores ───────────────────────────
// Everything inside a radius of a point, for the map.
router.get('/stores', async (req, res) => {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const miles = Math.min(Math.max(Number(req.query.miles) || 25, 1), 200);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return errorResponse(res, 400, 'lat and lng are required');
    }

    // A bounding box in SQL, then an exact distance filter in JS. The box is
    // only to keep the query cheap; the circle is what the answer means.
    const dLat = miles / MILES_PER_DEG_LAT;
    const dLng = miles / (MILES_PER_DEG_LAT * Math.cos(lat * (Math.PI / 180)) || 1);

    const r = await query(
      `SELECT s.id, s.name, s.address, s.chain, s.store_format, s.format_key,
              s.latitude::float AS lat, s.longitude::float AS lng,
              (SELECT count(*)::int FROM store_prices sp WHERE sp.store_id = s.id) AS prices,
              (SELECT count(*)::int FROM store_aisles sa WHERE sa.store_id = s.id) AS aisles,
              (SELECT max(sp.updated_at) FROM store_prices sp WHERE sp.store_id = s.id) AS last_price_at
         FROM stores s
        WHERE s.latitude BETWEEN $1 AND $2 AND s.longitude BETWEEN $3 AND $4`,
      [lat - dLat, lat + dLat, lng - dLng, lng + dLng],
    );

    const inside = r.rows
      .map((s) => ({ ...s, miles: Number(milesBetween({ lat, lng }, { lat: s.lat, lng: s.lng }).toFixed(1)) }))
      .filter((s) => s.miles <= miles)
      .sort((a, b) => (b.prices + b.aisles) - (a.prices + a.aisles) || a.miles - b.miles);

    const byChain = {};
    for (const s of inside) {
      const k = s.chain || 'other';
      byChain[k] = (byChain[k] || 0) + 1;
    }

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

module.exports = router;
