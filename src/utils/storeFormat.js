// src/utils/storeFormat.js
// ============================================================
// A store's chain and format, derived from its name.
//
// stores.format_key is a GENERATED column: chain || ':' || store_format, NULL
// unless both halves are set. 2026_12_market_price_store_scope.sql backfilled
// all 146 rows that existed then, but cacheGoogleStores - which writes a row
// for every place the app discovers - never set either column. So every store
// found through the picker arrived with format_key NULL, and a NULL format is
// read as "unscoped": its market prices pool with every other format in the
// zone, which is exactly what the scoping exists to prevent.
//
// Five such rows appeared in a single afternoon of nearby lookups, so this is
// not a rare path.
//
// Deliberately the same rules as the migration's SQL, so a store classified at
// discovery matches one classified by the backfill. If you change one, change
// both - the test pins the shared cases.
// ============================================================

const FORMAT_RULES = [
  [/neighborhood\s+market/i, 'neighborhood_market'],
  [/super\s?center/i, 'supercenter'],
  [/express/i, 'express'],
  [/warehouse|wholesale/i, 'warehouse'],
];

// Stripped before slugging the chain, so "Walmart Supercenter" and "Walmart
// Neighborhood Market" both yield the chain "walmart".
const FORMAT_WORDS = /\s*(neighborhood market|supercenter|super center|express|warehouse|wholesale)\s*/gi;

/**
 * @param {string} name store name as the retailer or Places reports it
 * @returns {{chain: string|null, storeFormat: string|null}}
 */
function deriveStoreFormat(name) {
  const raw = String(name || '').trim();
  if (!raw) return { chain: null, storeFormat: null };

  let storeFormat = 'standard';
  for (const [re, value] of FORMAT_RULES) {
    if (re.test(raw)) { storeFormat = value; break; }
  }

  const chain = raw
    .toLowerCase()
    .replace(/'/g, '')
    .replace(FORMAT_WORDS, ' ')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  return { chain: chain || null, storeFormat: chain ? storeFormat : null };
}

module.exports = { deriveStoreFormat };
