// src/utils/marketScope.js
// ============================================================
// "Prices are store specific."
//
// market_prices is a geographic aggregate: it pools scans inside an 80.5 km
// zone and has no store_id, by design - a market price is meant to be shared
// by the stores it can legitimately represent. What it must NOT do is pool
// stores that price differently. Bentonville's Neighborhood Market #2686 is
// 3.2 km from Supercenter #100, deep inside one zone, and 28 of their 199
// shared items carry different prices.
//
// 2026_12_market_price_store_scope.sql adds stores.format_key
// ('walmart:supercenter', 'walmart:neighborhood_market', ...) and stamps it on
// market_prices. The zone radius carries "same market"; this carries "same
// chain and format". Together they are the sharing rule.
//
// A row with format_key NULL predates the migration or could not be placed.
// It stays readable by every format: refusing it would silently drop data we
// already serve, and we have no evidence it belongs to another format.
// ============================================================

/**
 * SQL predicate restricting a market_prices read to the caller's store format.
 *
 * Bind the SAME store id to `paramIndex`. A NULL store id means the caller has
 * no store context (an anonymous lookup from coordinates alone), and the read
 * stays zone-only rather than returning nothing.
 *
 * @param {number} paramIndex  1-based placeholder carrying the store UUID
 * @param {string} [col]       qualified format_key column, e.g. 'mp.format_key'
 */
function formatScopeSql(paramIndex, col = 'format_key') {
  return `($${paramIndex}::uuid IS NULL
             OR ${col} IS NULL
             OR ${col} = (SELECT s_fmt.format_key FROM stores s_fmt WHERE s_fmt.id = $${paramIndex}))`;
}

module.exports = { formatScopeSql };
