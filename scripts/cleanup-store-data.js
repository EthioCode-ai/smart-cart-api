#!/usr/bin/env node
// scripts/cleanup-store-data.js
// ============================================================
// Removes a named, audited set of bad rows. Dry-run by default, one
// transaction, and it writes every row it is about to delete to a JSON
// backup file first so the delete can be undone by hand.
//
//   node scripts/cleanup-store-data.js            # DRY RUN
//   node scripts/cleanup-store-data.js --commit   # deletes
//
// Targets are explicit lists, never patterns. A pattern would have caught
// "A&W Root Beer", "Gorton's Beer Battered Fish" and "Bertolli Vodka Sauce"
// in the alcohol sweep, and would have deleted ten legitimate aisles in the
// layout sweep.
// ============================================================

require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const fs = require('fs');
const path = require('path');

const COMMIT = process.argv.includes('--commit');
const STORE = '34851509-6ef9-45dd-af1a-65e2a3ccc661'; // Walmart Supercenter, 406 S Walton

// ── 1 + 2. Aisles whose OCR capture produced garbage ──
// Each has an aisle_number that does not fit this store's scheme and a label
// that is plainly a misread. The ten F/H aisles found alongside them are NOT
// here: their labels are coherent non-grocery aisles (party supplies,
// kitchenware, bedding), they carry verified counts, and eleven approved
// contributions hang off them. They are absent from the Walmart directory
// only because that directory covered six grocery departments.
const BAD_AISLES = [
  '1',        // "F FNESH FRUITS &VEGETABLES LOCAL ORGANIC 76."
  '6',        // "nos 91DS PROTEIy CAFE STEAMER Sweet & Sour Chicken 12g..."
  '12',       // OCR wall that itself reads "A12/ A13" - the number is wrong
  'A2, A3',   // a screenshot of a browser: "Grok", "DeepSeek", "Windows Azure"
];

// ── 3. Alcohol products. Only the three actually categorised Alcohol.
// Forty-seven products look alcoholic by name and real wine is filed under
// category 'Beverages' (Caymus, Duckhorn, Austin Hope, Rombauer). Those need
// a curated list, not this script's guesswork - see the report.
const BAD_PRODUCTS = [
  '112212121111',                  // "Josh Wine" - fabricated repeating-digit barcode
  'w-mt.co/q/30ci8t401c4J0-71FTA', // "Fleur de Mer Rose 750ml" - URL as barcode
  'w-mt.co/q/30eb0XN0p2Y208-CGFW', // "Penfolds Bin 389" - URL as barcode
];

// ── 4. Price rows with no product behind them ──
const ORPHAN_BARCODES = ['889487967026'];

const db = require('../src/models/db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const BACKUP = path.join('C:/Users/abiys/Downloads', `smartcart-cleanup-${stamp}.json`);

(async () => {
  const backup = { generated_at: new Date().toISOString(), store_id: STORE, tables: {} };
  const snap = async (label, sql, params) => {
    const r = await db.query(sql, params);
    backup.tables[label] = r.rows;
    return r.rows;
  };

  console.log('='.repeat(70));
  console.log(`CLEANUP   ${COMMIT ? '*** COMMIT ***' : 'DRY RUN'}`);
  console.log('='.repeat(70));

  // ── Snapshot everything we intend to remove ──
  const aisles = await snap('store_aisles',
    `SELECT * FROM store_aisles WHERE store_id = $1 AND aisle_number = ANY($2::text[])`,
    [STORE, BAD_AISLES]);
  const aisleIds = aisles.map((a) => a.id);

  const aisleDepts = await snap('aisle_departments',
    `SELECT * FROM aisle_departments WHERE aisle_id = ANY($1::uuid[])`, [aisleIds]);
  const deptIds = aisleDepts.map((d) => d.id);

  const aisleProducts = await snap('aisle_products',
    `SELECT * FROM aisle_products WHERE department_id = ANY($1::uuid[])`, [deptIds]);

  const contributions = await snap('layout_contributions_to_be_detached',
    `SELECT id, user_id, contribution_type, status, points_awarded, created_at
       FROM layout_contributions WHERE aisle_id = ANY($1::uuid[])`, [aisleIds]);

  const products = await snap('products',
    `SELECT * FROM products WHERE barcode = ANY($1::text[])`, [BAD_PRODUCTS]);

  const prodPrices = await snap('store_prices_for_bad_products',
    `SELECT * FROM store_prices WHERE barcode = ANY($1::text[])`, [BAD_PRODUCTS]);
  const prodMarket = await snap('market_prices_for_bad_products',
    `SELECT * FROM market_prices WHERE barcode = ANY($1::text[])`, [BAD_PRODUCTS]);
  const prodImages = await snap('product_images_for_bad_products',
    `SELECT * FROM product_images WHERE barcode = ANY($1::text[])`, [BAD_PRODUCTS]);
  const prodListings = await snap('product_listings_for_bad_products',
    `SELECT * FROM product_listings WHERE barcode = ANY($1::text[])`, [BAD_PRODUCTS]);

  const orphanPrices = await snap('orphan_store_prices',
    `SELECT * FROM store_prices WHERE barcode = ANY($1::text[])`, [ORPHAN_BARCODES]);
  const orphanMarket = await snap('orphan_market_prices',
    `SELECT * FROM market_prices WHERE barcode = ANY($1::text[])`, [ORPHAN_BARCODES]);

  // Refuse to delete an "orphan" that turns out to have a product.
  const stillThere = await db.query(
    `SELECT barcode FROM products WHERE barcode = ANY($1::text[])`, [ORPHAN_BARCODES]);
  if (stillThere.rows.length) {
    console.error(`\nABORT: ${stillThere.rows.map((r) => r.barcode).join(', ')} has a products row after all; it is not an orphan.`);
    process.exit(2);
  }

  // Refuse to delete a product someone has on a list.
  const onLists = await db.query(
    `SELECT li.id, li.name, li.barcode FROM list_items li WHERE li.barcode = ANY($1::text[])`,
    [BAD_PRODUCTS]);
  if (onLists.rows.length) {
    console.error(`\nABORT: ${onLists.rows.length} list_items reference a product queued for deletion:`);
    onLists.rows.forEach((r) => console.error(`   "${r.name}" (${r.barcode})`));
    process.exit(2);
  }

  // ── Report ──
  console.log('\n--- 1 + 2. GARBLED AISLES ---');
  aisles.forEach((a) => console.log(`  ${String(a.aisle_number).padEnd(8)} "${String(a.aisle_label || '').replace(/\s+/g, ' ').slice(0, 56)}"`));
  console.log(`  aisles              : ${aisles.length} of ${BAD_AISLES.length} named`);
  console.log(`  aisle_departments   : ${aisleDepts.length}  (cascade)`);
  console.log(`  aisle_products      : ${aisleProducts.length}  (cascade)`);
  console.log(`  contributions kept, aisle_id set to NULL : ${contributions.length}`);
  console.log(`    points already awarded on those        : ${contributions.reduce((a, b) => a + (b.points_awarded || 0), 0)} (left intact)`);

  console.log('\n--- 3. ALCOHOL PRODUCTS (only those categorised Alcohol) ---');
  products.forEach((p) => console.log(`  ${String(p.barcode).padEnd(32)} "${p.name}"`));
  console.log(`  products            : ${products.length} of ${BAD_PRODUCTS.length} named`);
  console.log(`  store_prices        : ${prodPrices.length}`);
  console.log(`  market_prices       : ${prodMarket.length}`);
  console.log(`  product_images      : ${prodImages.length}  (cascade)`);
  console.log(`  product_listings    : ${prodListings.length}  (cascade)`);

  console.log('\n--- 4. ORPHAN PRICE ROWS ---');
  console.log(`  store_prices        : ${orphanPrices.length}`);
  console.log(`  market_prices       : ${orphanMarket.length}`);
  orphanPrices.forEach((r) => console.log(`    ${r.barcode} $${r.price} src=${r.source}`));

  const totalRows = aisles.length + aisleDepts.length + aisleProducts.length
    + products.length + prodPrices.length + prodMarket.length + prodImages.length
    + prodListings.length + orphanPrices.length + orphanMarket.length;
  console.log(`\n  TOTAL ROWS TO DELETE: ${totalRows}`);

  if (!COMMIT) {
    fs.writeFileSync(BACKUP, JSON.stringify(backup, null, 2), 'utf8');
    console.log(`\nDRY RUN - nothing deleted.`);
    console.log(`Backup of the targeted rows written to:\n  ${BACKUP}`);
    console.log('Re-run with --commit to delete.');
    await db.pool.end();
    return;
  }

  fs.writeFileSync(BACKUP, JSON.stringify(backup, null, 2), 'utf8');
  console.log(`\nBackup written to:\n  ${BACKUP}`);

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    // Prices first: store_prices.barcode has no foreign key to products, which
    // is exactly how the orphan in step 4 came to exist. Deleting the product
    // alone would leave another one behind.
    const sp = await client.query(
      `DELETE FROM store_prices WHERE barcode = ANY($1::text[])`,
      [[...BAD_PRODUCTS, ...ORPHAN_BARCODES]]);
    const mp = await client.query(
      `DELETE FROM market_prices WHERE barcode = ANY($1::text[])`,
      [[...BAD_PRODUCTS, ...ORPHAN_BARCODES]]);
    console.log(`  store_prices deleted  : ${sp.rowCount}`);
    console.log(`  market_prices deleted : ${mp.rowCount}`);

    const pr = await client.query(
      `DELETE FROM products WHERE barcode = ANY($1::text[])`, [BAD_PRODUCTS]);
    console.log(`  products deleted      : ${pr.rowCount}  (images/listings cascade)`);

    const sa = await client.query(
      `DELETE FROM store_aisles WHERE store_id = $1 AND aisle_number = ANY($2::text[])`,
      [STORE, BAD_AISLES]);
    console.log(`  store_aisles deleted  : ${sa.rowCount}  (departments/categories cascade)`);

    await client.query('COMMIT');
    console.log('\nCOMMITTED.');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('\nROLLED BACK:', e.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await db.pool.end();
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
