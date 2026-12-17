#!/usr/bin/env node
// scripts/remove-alcohol-products.js
// ============================================================
// Removes the alcoholic products that predate the import-time quarantine.
//
//   node scripts/remove-alcohol-products.js            # DRY RUN
//   node scripts/remove-alcohol-products.js --commit   # deletes
//
// Since 2026-12-16 the bundle importer quarantines alcohol on the way in, so
// nothing new arrives. This clears what the legacy catalogue already held:
// fourteen rows, nine distinct wines, captured by GPT-vision shelf scans
// before that rule existed.
//
// The list is explicit and hand-checked. A name pattern cannot do this job:
// a word-boundary match on the same terms still catches "A&W Root Beer",
// "Gorton's Beer Battered Fish Fillets", seven "Bertolli Vodka Sauce" rows
// and two wine glasses, none of which are drinks. Those twelve are listed in
// KEEP below so the next person can see they were considered, not missed.
//
// Backs every row up to a timestamped JSON file before deleting, refuses to
// run if any of these is on a shopping list, and runs in one transaction.
// ============================================================

require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const fs = require('fs');
const path = require('path');

const COMMIT = process.argv.includes('--commit');

// Nine distinct wines. Four appear more than once because every shelf-tag
// photo produced a different receipt-link key - the same defect that leaves
// 318 products keyed by a w-mt.co link.
const ALCOHOL_BARCODES = [
  'w-mt.co/q/30dvoZt01c4J0-6ZSRB', // Austin Hope Cabernet Sauvignon 750ml     $21.98
  'w-mt.co/q/30dkCRA01c4J0-72EAH', // Austin Hope Cabernet Sauvignon 750ml     $54.97
  'w-mt.co/q/30cJFKD01c4J0-71DG6', // Belle Glos Pinot Noir                    $39.96
  'w-mt.co/q/30dC4yV01c4J0-71Q4F', // Caymus Vineyards 2021 Cabernet Sauvignon $43.86
  'w-mt.co/q/300eJVh01c4J0-6ZX57', // Caymus Vineyards 2021 Cabernet Sauvignon $50.12
  'w-mt.co/q/30crMIO01c4J0-7M6ZK', // Caymus Vineyards 2021 Cabernet Sauvignon $74.97
  'w-mt.co/q/30jRL1X01c4J0-71HNX', // Daou Chardonnay                          $24.98
  'w-mt.co/q/30cJ6Lb01c4J0-71PEF', // Duckhorn Vineyards Napa Valley Cabernet  $63.98
  'w-mt.co/q/30cktW301c4J0-71AC6', // Flowers Pinot Noir Sonoma Coast          $27.98
  'w-mt.co/q/30d72Ew01c4J0-71PKA', // Flowers Pinot Noir Sonoma Coast          $51.48
  'w-mt.co/q/30i5lc40p2Y208-CKWD', // Francis Coppola Diamond Cabernet         $13.98
  'w-mt.co/q/30jLakh01c4J0-724FD', // Rombauer Vineyards Carneros Chardonnay   $38.97
  'w-mt.co/q/30irGx00p2Y208-CN7G', // Winemakers Selection Reserve Cabernet     $9.98
  '6119075',                       // Winemakers Selection Reserve Cabernet    $19.47  <- the only one with a store price
];

// Considered and deliberately kept: the pattern catches them, they are not
// drinks. Recorded here so a later pass does not "discover" them again.
const KEEP = [
  'A&W Root Beer Soda Pop - root beer',
  "Gorton's Beer Battered Fish Fillets - beer-battered food",
  "Gorton's Beer Battered Tail-On Shrimp - beer-battered food",
  'Bertolli Vodka Sauce x7 - pasta sauce',
  'Angled Stemless Wine Glass - glassware',
  'The Cellar White Wine Glass - glassware',
];

const db = require('../src/models/db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const BACKUP = path.join('C:/Users/abiys/Downloads', `smartcart-alcohol-removed-${stamp}.json`);

(async () => {
  console.log('='.repeat(70));
  console.log(`REMOVE ALCOHOL   ${COMMIT ? '*** COMMIT ***' : 'DRY RUN'}`);
  console.log('='.repeat(70));

  const products = (await db.query(
    `SELECT * FROM products WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES])).rows;
  const sp = (await db.query(
    `SELECT * FROM store_prices WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES])).rows;
  const mp = (await db.query(
    `SELECT * FROM market_prices WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES])).rows;
  // market_prices_pending arrived with the moat hardening; a database that
  // has not run that migration must still be able to run this script.
  let pend = [];
  try {
    pend = (await db.query(
      `SELECT * FROM market_prices_pending WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES])).rows;
  } catch (e) {
    if (e.code !== '42P01') throw e;
    console.log('  (market_prices_pending absent - skipping)');
  }

  // Never delete something a shopper has on a list.
  const onLists = (await db.query(
    `SELECT id, name, barcode FROM list_items WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES])).rows;
  if (onLists.length) {
    console.error(`\nABORT: ${onLists.length} list_items reference these products:`);
    onLists.forEach((r) => console.error(`   "${r.name}" (${r.barcode})`));
    process.exit(2);
  }

  // Every named barcode should exist; a miss means the list is stale.
  const missing = ALCOHOL_BARCODES.filter((b) => !products.some((p) => p.barcode === b));
  if (missing.length) {
    console.log(`\n  NOTE: ${missing.length} named barcode(s) are already gone:`);
    missing.forEach((b) => console.log(`    ${b}`));
  }

  console.log(`\n  products       : ${products.length} of ${ALCOHOL_BARCODES.length} named`);
  products.forEach((p) => console.log(`      $${String(p.price).padStart(7)}  ${String(p.category || '-').padEnd(12)} ${p.name}`));
  console.log(`\n  store_prices   : ${sp.length}`);
  console.log(`  market_prices  : ${mp.length}`);
  console.log(`  pending prices : ${pend.length}`);
  console.log(`  on a list      : 0 (checked)`);
  console.log(`\n  kept on purpose (not drinks): ${KEEP.length} groups`);
  KEEP.forEach((k) => console.log(`      ${k}`));

  const backup = {
    generated_at: new Date().toISOString(),
    note: 'Alcoholic products removed from the legacy catalogue; the importer has quarantined alcohol since 2026-12-16.',
    kept_on_purpose: KEEP,
    tables: { products, store_prices: sp, market_prices: mp, market_prices_pending: pend },
  };
  fs.writeFileSync(BACKUP, JSON.stringify(backup, null, 2), 'utf8');
  console.log(`\n  backup written to:\n    ${BACKUP}`);

  if (!COMMIT) {
    console.log('\nDRY RUN - nothing deleted. Re-run with --commit.');
    await db.pool.end();
    return;
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const a = await client.query(`DELETE FROM store_prices WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES]);
    const b = await client.query(`DELETE FROM market_prices WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES]);
    let c = { rowCount: 0 };
    try {
      c = await client.query(`DELETE FROM market_prices_pending WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES]);
    } catch (e) {
      if (e.code !== '42P01') throw e;
    }
    const d = await client.query(`DELETE FROM products WHERE barcode = ANY($1::text[])`, [ALCOHOL_BARCODES]);
    console.log(`\n  store_prices deleted   : ${a.rowCount}`);
    console.log(`  market_prices deleted  : ${b.rowCount}`);
    console.log(`  pending deleted        : ${c.rowCount}`);
    console.log(`  products deleted       : ${d.rowCount}`);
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
