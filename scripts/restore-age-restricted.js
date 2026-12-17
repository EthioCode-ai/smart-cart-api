#!/usr/bin/env node
// scripts/restore-age-restricted.js
// ============================================================
// Restores products from a cleanup backup and marks them age-restricted, so
// they are back in the catalogue but suppressed from every user-facing read
// path.
//
//   node scripts/restore-age-restricted.js <backup.json> [...]            # DRY RUN
//   node scripts/restore-age-restricted.js <backup.json> [...] --commit
//
// Reads the JSON that cleanup-store-data.js and remove-alcohol-products.js
// write before deleting. Only the products those files recorded as alcohol are
// restored - a backup may also contain aisles and orphan rows, which are NOT
// brought back.
//
// Restores the product row, its store_prices and its market_prices, with the
// original timestamps so price history keeps its real dates rather than
// claiming the wine was seen today.
// ============================================================

require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const fs = require('fs');

const args = process.argv.slice(2);
const COMMIT = args.includes('--commit');
const FILES = args.filter((a) => !a.startsWith('--'));

if (!FILES.length) {
  console.error('usage: node scripts/restore-age-restricted.js <backup.json> [...] [--commit]');
  process.exit(2);
}

// Only these come back. Aisle rows and the orphan price rows in the same
// backups stay deleted - they were genuinely bad.
const isAlcohol = (p) =>
  String(p.category || '').toLowerCase() === 'alcohol'
  || /\m(cabernet|chardonnay|merlot|shiraz|pinot|sauvignon)\M/i.test(p.name || '')
  || /\b(cabernet|chardonnay|merlot|shiraz|pinot|sauvignon|rose|rosé)\b/i.test(p.name || '')
  || /750 ?ml/i.test(p.name || '');

const collected = { products: [], store_prices: [], market_prices: [] };
for (const f of FILES) {
  if (!fs.existsSync(f)) { console.error(`missing file: ${f}`); process.exit(2); }
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  const t = j.tables || {};
  const prods = (t.products || []).filter(isAlcohol);
  const keys = new Set(prods.map((p) => p.barcode));
  collected.products.push(...prods);
  collected.store_prices.push(
    ...[...(t.store_prices || []), ...(t.store_prices_for_bad_products || [])].filter((r) => keys.has(r.barcode)));
  collected.market_prices.push(
    ...[...(t.market_prices || []), ...(t.market_prices_for_bad_products || [])].filter((r) => keys.has(r.barcode)));
  console.log(`  ${f.split(/[\\/]/).pop()}: ${prods.length} alcohol product(s) of ${(t.products || []).length} in the file`);
}

// De-duplicate: the same barcode may appear in two backups (a dry run and the
// committed run both write a file).
const dedupe = (rows, keyFn) => {
  const seen = new Set();
  return rows.filter((r) => { const k = keyFn(r); if (seen.has(k)) return false; seen.add(k); return true; });
};
collected.products = dedupe(collected.products, (p) => p.barcode);
collected.store_prices = dedupe(collected.store_prices, (r) => `${r.store_id}|${r.barcode}`);
collected.market_prices = dedupe(collected.market_prices, (r) => r.id || `${r.barcode}|${r.latitude}|${r.longitude}`);

console.log('\n' + '='.repeat(70));
console.log(`RESTORE AS AGE-RESTRICTED   ${COMMIT ? '*** COMMIT ***' : 'DRY RUN'}`);
console.log('='.repeat(70));
console.log(`  products      : ${collected.products.length}`);
console.log(`  store_prices  : ${collected.store_prices.length}`);
console.log(`  market_prices : ${collected.market_prices.length}`);
collected.products.forEach((p) =>
  console.log(`      $${String(p.price).padStart(7)}  ${String(p.category || '-').padEnd(12)} ${p.name}`));

const db = require('../src/models/db');

(async () => {
  // The column must exist, or the restore would put alcohol back unsuppressed.
  const col = await db.query(
    `SELECT COUNT(*)::int AS n FROM information_schema.columns
      WHERE table_name = 'products' AND column_name = 'is_age_restricted'`);
  if (col.rows[0].n === 0) {
    console.error('\nABORT: products.is_age_restricted does not exist. Run');
    console.error('  src/db/migrations/2026_12_age_restricted_products.sql');
    console.error('first, or this would restore alcohol with nothing suppressing it.');
    process.exit(2);
  }

  const present = await db.query(
    `SELECT barcode FROM products WHERE barcode = ANY($1::text[])`,
    [collected.products.map((p) => p.barcode)]);
  if (present.rows.length) {
    console.log(`\n  note: ${present.rows.length} of these already exist and will be flagged in place.`);
  }

  if (!COMMIT) {
    console.log('\nDRY RUN - nothing written. Re-run with --commit.');
    await db.pool.end();
    return;
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    let prodCount = 0;
    for (const p of collected.products) {
      const r = await client.query(
        `INSERT INTO products
           (barcode, name, brand, category, price, image_url, nutrition, created_at, updated_at,
            ingredients, allergens, dietary_tags, product_intel, department, subcategory,
            product_type, taxonomy_source, unit_price, unit_price_uom, is_age_restricted)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, TRUE)
         ON CONFLICT (barcode) DO UPDATE SET is_age_restricted = TRUE, updated_at = NOW()`,
        [p.barcode, p.name, p.brand, p.category, p.price, p.image_url, p.nutrition,
          p.created_at, p.updated_at, p.ingredients, p.allergens, p.dietary_tags,
          p.product_intel, p.department, p.subcategory, p.product_type, p.taxonomy_source,
          p.unit_price, p.unit_price_uom]);
      prodCount += r.rowCount;
    }
    console.log(`\n  products restored/flagged : ${prodCount}`);

    let spCount = 0;
    for (const r of collected.store_prices) {
      const res = await client.query(
        `INSERT INTO store_prices
           (store_id, barcode, price, regular_price, unit_price, aisle_number, source,
            scanned_by, created_at, updated_at, unit_price_uom, price_uom, is_weight_based)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (store_id, barcode) DO NOTHING`,
        [r.store_id, r.barcode, r.price, r.regular_price, r.unit_price, r.aisle_number,
          r.source, r.scanned_by, r.created_at, r.updated_at, r.unit_price_uom,
          r.price_uom, r.is_weight_based]);
      spCount += res.rowCount;
    }
    console.log(`  store_prices restored     : ${spCount}`);

    let mpCount = 0;
    for (const r of collected.market_prices) {
      const res = await client.query(
        `INSERT INTO market_prices
           (barcode, price, unit_price, regular_price, latitude, longitude, source,
            scanned_by, created_at, updated_at, unit_price_uom)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT DO NOTHING`,
        [r.barcode, r.price, r.unit_price, r.regular_price, r.latitude, r.longitude,
          r.source, r.scanned_by, r.created_at, r.updated_at, r.unit_price_uom]);
      mpCount += res.rowCount;
    }
    console.log(`  market_prices restored    : ${mpCount}`);

    const check = await client.query(
      `SELECT COUNT(*)::int AS n FROM products
        WHERE barcode = ANY($1::text[]) AND is_age_restricted = FALSE`,
      [collected.products.map((p) => p.barcode)]);
    if (check.rows[0].n > 0) {
      throw new Error(`${check.rows[0].n} restored product(s) are not flagged age-restricted`);
    }

    await client.query('COMMIT');
    console.log('\nCOMMITTED. All restored rows are flagged age-restricted.');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('\nROLLED BACK:', e.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await db.pool.end();
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
