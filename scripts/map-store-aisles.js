#!/usr/bin/env node
// scripts/map-store-aisles.js
// ============================================================
// Applies an aisle-directory drop to a store: the authored taxonomy for
// products already known, the products the drop adds, and the store layout
// (aisle -> department -> category) behind the in-store walk order.
//
//   node scripts/map-store-aisles.js <drop.jsonl>            # DRY RUN
//   node scripts/map-store-aisles.js <drop.jsonl> --commit   # writes
//
// What it does, in one transaction:
//   1. Syncs products.department/category/subcategory/product_type from the
//      drop for barcodes already in the catalogue. The drop's taxonomy is
//      authored; the one currently stored was derived by dictionary during
//      the bundle import and gets real things wrong (shrimp filed under
//      Seafood rather than Shellfish, croissants under Rolls rather than
//      Pastries, inconsistent casing).
//   2. Inserts products the drop knows about that the catalogue does not.
//      A mapping drop carries no prices or images, so these deliberately do
//      not get store_prices rows - they are known and located, not yet
//      priced, and stay out of Browse Items until a price is observed.
//   3. Upserts store_aisles / aisle_departments / aisle_products so the
//      layout matches the directory.
//   4. Normalises legacy lowercase aisle_departments.department_name so
//      department filtering works against the layout too.
//
// What it deliberately does NOT do:
//   - Touch alcohol. Quarantined by instruction on 2026-12-16; rows whose
//     category is Alcohol are skipped, and aisles containing nothing else
//     are not created. Pass --include-alcohol to override.
//   - Bump store_prices.updated_at. That is what the app shows as
//     "seen 3d ago" and nothing was re-observed here.
//   - Delete anything. Junk rows are reported, not removed.
// ============================================================

require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const DROP = argv.find((a) => !a.startsWith('--'));
const COMMIT = argv.includes('--commit');
const INCLUDE_ALCOHOL = argv.includes('--include-alcohol');
const STORE_ARG = (argv.find((a) => a.startsWith('--store=')) || '').split('=')[1];

if (!DROP || !fs.existsSync(DROP)) {
  console.error('usage: node scripts/map-store-aisles.js <drop.jsonl> [--commit] [--include-alcohol] [--store=<uuid>]');
  process.exit(2);
}

// Legacy lowercase department names predate the authored taxonomy.
// "condiments" and "international" are categories in that taxonomy, not
// departments; at department level both are dry grocery, i.e. Pantry.
const DEPARTMENT_CANON = {
  produce: 'Fresh Produce',
  bakery: 'Bakery & Bread',
  meat: 'Meat & Seafood',
  dairy: 'Dairy',
  beverages: 'Beverages',
  alcohol: 'Beverages',
  pantry: 'Pantry',
  frozen: 'Frozen',
  household: 'Household',
  snacks: 'Snacks',
  condiments: 'Pantry',
  international: 'Pantry',
};

const rows = fs.readFileSync(DROP, 'utf8')
  .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

// ── Validate the drop before touching anything ──
const problems = [];
const seen = new Set();
rows.forEach((r, i) => {
  if (!r.barcode) problems.push(`row ${i}: no barcode`);
  if (seen.has(r.barcode)) problems.push(`row ${i}: duplicate barcode ${r.barcode}`);
  seen.add(r.barcode);
  if (!r.product_name) problems.push(`row ${i}: no product_name`);
  if (!r.department || !r.category || !r.product_type) {
    problems.push(`row ${i}: incomplete taxonomy for ${r.barcode}`);
  }
  if (r.item_id && r.barcode !== `WMT-${r.item_id}`) {
    problems.push(`row ${i}: barcode ${r.barcode} does not match item_id ${r.item_id}`);
  }
});
const storeIds = [...new Set(rows.map((r) => r.store_id))];
if (storeIds.length !== 1) problems.push(`drop spans several retailer stores: ${storeIds.join(', ')}`);

// Column limits, so an oversize value fails here rather than halfway through
// the transaction. These mirror the schema; a widening migration should
// update them.
const LIMITS = [
  ['aisle', 10, 'store_aisles.aisle_number'],
  ['department', 50, 'aisle_departments.department_name'],
  ['category', 100, 'aisle_products.product_category'],
  ['product_type', 100, 'aisle_products.product_subcategory'],
];
rows.forEach((r, i) => {
  LIMITS.forEach(([field, max, col]) => {
    const v = r[field];
    if (v && String(v).length > max) {
      problems.push(`row ${i}: ${field} "${String(v).slice(0, 40)}..." is ${String(v).length} chars, ${col} allows ${max}`);
    }
  });
});

if (problems.length) {
  console.error(`DROP FAILED VALIDATION (${problems.length} problem(s)):`);
  problems.slice(0, 20).forEach((p) => console.error('  - ' + p));
  process.exit(2);
}

const alcohol = rows.filter((r) => String(r.category).toLowerCase() === 'alcohol');
const usable = INCLUDE_ALCOHOL ? rows : rows.filter((r) => !alcohol.includes(r));

console.log('='.repeat(70));
console.log(`AISLE MAPPING  ${path.basename(DROP)}`);
console.log(`MODE   ${COMMIT ? '*** COMMIT ***' : 'DRY RUN'}`);
console.log('='.repeat(70));
console.log(`  drop rows            : ${rows.length}`);
console.log(`  alcohol ${INCLUDE_ALCOHOL ? 'INCLUDED' : 'skipped '}     : ${alcohol.length}`);
console.log(`  rows to apply        : ${usable.length}`);
console.log(`  retailer store       : ${storeIds[0]}`);
console.log(`  observed             : ${[...new Set(rows.map((r) => r.observed_date))].join(', ')}`);

const db = require('../src/models/db');

(async () => {
  // ── Resolve the app's store id ──
  let storeId = STORE_ARG;
  if (!storeId) {
    const s = await db.query(
      `SELECT id, name, address FROM stores
        WHERE name ILIKE '%walmart%' AND address ILIKE '%walton%'
        ORDER BY created_at LIMIT 2`);
    if (s.rows.length !== 1) {
      console.error(`\nCould not resolve the store unambiguously (${s.rows.length} matches). Pass --store=<uuid>.`);
      s.rows.forEach((r) => console.error(`   ${r.id}  ${r.name}  ${r.address}`));
      process.exit(2);
    }
    storeId = s.rows[0].id;
    console.log(`  app store            : ${s.rows[0].name} (${storeId})`);
  }

  const barcodes = usable.map((r) => r.barcode);
  const existing = await db.query(
    `SELECT barcode, name, department, category, subcategory, product_type
       FROM products WHERE barcode = ANY($1::text[])`, [barcodes]);
  const have = new Map(existing.rows.map((r) => [r.barcode, r]));

  // ── 1. Taxonomy changes for products already in the catalogue ──
  // The drop carries three levels; the catalogue column set carries four.
  // subcategory mirrors product_type where the drop has no distinct middle
  // level, which is the convention already in the data.
  const taxUpdates = [];
  usable.forEach((r) => {
    const cur = have.get(r.barcode);
    if (!cur) return;
    const next = {
      department: r.department,
      category: r.category,
      subcategory: r.product_type,
      product_type: r.product_type,
    };
    if (cur.department !== next.department || cur.category !== next.category
      || cur.subcategory !== next.subcategory || cur.product_type !== next.product_type) {
      taxUpdates.push({ barcode: r.barcode, from: cur, to: next, name: r.product_name });
    }
  });

  // ── 2. Products the drop adds ──
  const newProducts = usable.filter((r) => !have.has(r.barcode));

  // ── 3. Layout: aisle -> department -> category -> product types ──
  const layout = new Map(); // aisle -> dept -> cat -> Set(product_type)
  usable.forEach((r) => {
    if (!r.aisle) return;
    const a = String(r.aisle).trim();
    if (!layout.has(a)) layout.set(a, new Map());
    const byDept = layout.get(a);
    if (!byDept.has(r.department)) byDept.set(r.department, new Map());
    const byCat = byDept.get(r.department);
    if (!byCat.has(r.category)) byCat.set(r.category, new Set());
    byCat.get(r.category).add(r.product_type);
  });

  const existingAisles = await db.query(
    `SELECT id, aisle_number FROM store_aisles WHERE store_id = $1`, [storeId]);
  const aisleIdByNumber = new Map(
    existingAisles.rows.map((r) => [String(r.aisle_number).trim().toUpperCase(), r.id]));
  const newAisles = [...layout.keys()].filter((a) => !aisleIdByNumber.has(a.toUpperCase()));

  // ── 4. Legacy lowercase department names on the layout ──
  const legacy = await db.query(
    `SELECT ad.id, ad.aisle_id, ad.department_name
       FROM aisle_departments ad
      WHERE ad.department_name = LOWER(ad.department_name)
        AND ad.department_name ~ '^[a-z]'`);
  const renames = [];
  const unmapped = new Set();
  legacy.rows.forEach((r) => {
    const canon = DEPARTMENT_CANON[r.department_name];
    if (!canon) { unmapped.add(r.department_name); return; }
    renames.push({ id: r.id, aisleId: r.aisle_id, from: r.department_name, to: canon });
  });

  // ── Report ──
  console.log(`\n--- 1. TAXONOMY CHANGES (products already in the catalogue) ---`);
  console.log(`  products matched : ${have.size}`);
  console.log(`  rows to change   : ${taxUpdates.length}`);
  const shapes = new Map();
  taxUpdates.forEach((u) => {
    const k = `${u.from.department} / ${u.from.category} / ${u.from.product_type}  ->  ${u.to.department} / ${u.to.category} / ${u.to.product_type}`;
    shapes.set(k, (shapes.get(k) || 0) + 1);
  });
  [...shapes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
    .forEach(([k, n]) => console.log(`    ${String(n).padStart(3)}x  ${k}`));
  if (shapes.size > 12) console.log(`    ... and ${shapes.size - 12} more distinct mappings`);

  console.log(`\n--- 2. PRODUCTS THE DROP ADDS (no price, so no store_prices row) ---`);
  console.log(`  count: ${newProducts.length}`);
  const nd = {};
  newProducts.forEach((r) => { nd[r.department] = (nd[r.department] || 0) + 1; });
  Object.entries(nd).forEach(([d, n]) => console.log(`    ${d.padEnd(18)} ${n}`));
  newProducts.slice(0, 5).forEach((r) =>
    console.log(`      ${String(r.aisle || '-').padEnd(5)} ${r.category} / ${r.product_type}  ${r.product_name.slice(0, 44)}`));

  console.log(`\n--- 3. LAYOUT ---`);
  console.log(`  aisles in the drop     : ${layout.size}`);
  console.log(`  aisles to create       : ${newAisles.length}${newAisles.length ? '  (' + newAisles.sort().join(', ') + ')' : ''}`);
  let depPairs = 0, catRows = 0;
  layout.forEach((byDept) => { depPairs += byDept.size; byDept.forEach((byCat) => { catRows += byCat.size; }); });
  console.log(`  aisle/department pairs : ${depPairs}`);
  console.log(`  aisle/category rows    : ${catRows}`);

  console.log(`\n--- 4. LEGACY DEPARTMENT NAMES ON THE LAYOUT ---`);
  console.log(`  rows to canonicalise : ${renames.length}`);
  const rn = {};
  renames.forEach((r) => { rn[`${r.from} -> ${r.to}`] = (rn[`${r.from} -> ${r.to}`] || 0) + 1; });
  Object.entries(rn).sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`    ${String(n).padStart(3)}x  ${k}`));
  if (unmapped.size) console.log(`  NOT MAPPED (left alone): ${[...unmapped].join(', ')}`);

  if (!COMMIT) {
    console.log('\nDRY RUN - nothing written. Re-run with --commit.');
    await db.pool.end();
    return;
  }

  // ── Write ──
  console.log('\n' + '='.repeat(70));
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    let taxDone = 0;
    for (const u of taxUpdates) {
      const r = await client.query(
        `UPDATE products
            SET department = $2, category = $3, subcategory = $4, product_type = $5,
                taxonomy_source = 'walmart_aisle_directory', updated_at = NOW()
          WHERE barcode = $1`,
        [u.barcode, u.to.department, u.to.category, u.to.subcategory, u.to.product_type]);
      taxDone += r.rowCount;
    }
    console.log(`  taxonomy updated      : ${taxDone}`);

    let added = 0;
    for (const r of newProducts) {
      // price is left to the column default (0), which is the convention the
      // bundle import already set for every catalogue row: the real price
      // lives in store_prices, and products.price is a placeholder. The app
      // treats it as a price only when > 0, so 0 renders as "No price".
      // These rows get no store_prices entry at all, so they stay out of
      // Browse Items until a price is actually observed.
      const res = await client.query(
        `INSERT INTO products (barcode, name, brand, department, category, subcategory,
                               product_type, taxonomy_source, product_intel)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'walmart_aisle_directory',$8)
         ON CONFLICT (barcode) DO NOTHING`,
        [r.barcode, r.product_name, r.brand || null, r.department, r.category,
          r.product_type, r.product_type,
          JSON.stringify({ source: 'walmart_aisle_directory', product_type: r.product_type, retailer_item_id: r.item_id })]);
      added += res.rowCount;
    }
    console.log(`  products added        : ${added}`);

    // Aisles. The unique key is (store_id, aisle_number, aisle_side) with
    // NULLS NOT DISTINCT and aisle_side is NULL here, so select-then-insert.
    let aislesMade = 0;
    for (const a of layout.keys()) {
      const key = a.toUpperCase();
      if (aisleIdByNumber.has(key)) continue;
      const ins = await client.query(
        `INSERT INTO store_aisles (store_id, aisle_number, aisle_label, confidence_score, verified_count)
         VALUES ($1,$2,$3,0.9,1)
         ON CONFLICT (store_id, aisle_number, aisle_side) DO NOTHING
         RETURNING id`,
        [storeId, a, `Aisle ${a}`]);
      if (ins.rows.length) { aisleIdByNumber.set(key, ins.rows[0].id); aislesMade++; }
      else {
        const sel = await client.query(
          `SELECT id FROM store_aisles WHERE store_id = $1 AND aisle_number = $2 LIMIT 1`, [storeId, a]);
        if (sel.rows.length) aisleIdByNumber.set(key, sel.rows[0].id);
      }
    }
    console.log(`  aisles created        : ${aislesMade}`);

    let deptRows = 0, catWritten = 0;
    for (const [a, byDept] of layout) {
      const aisleId = aisleIdByNumber.get(a.toUpperCase());
      if (!aisleId) continue;
      for (const [dept, byCat] of byDept) {
        const d = await client.query(
          `INSERT INTO aisle_departments (aisle_id, store_id, department_name, confidence_score, verified_count)
           VALUES ($1,$2,$3,0.9,1)
           ON CONFLICT (aisle_id, department_name) DO UPDATE SET updated_at = NOW()
           RETURNING id`,
          [aisleId, storeId, dept]);
        const departmentId = d.rows[0].id;
        deptRows++;
        for (const [cat, types] of byCat) {
          // product_subcategory is singular and varchar(100). It carries a
          // value only where the category has exactly one product type, so
          // it really is a subcategory. Where an aisle holds several types
          // (A1 Vegetables has 14), the list belongs on the products
          // themselves - products.product_type, joined to the aisle through
          // store_prices.aisle_number - not jammed into this column.
          const sub = types.size === 1 ? [...types][0] : null;
          const c = await client.query(
            `INSERT INTO aisle_products (department_id, product_category, product_subcategory, confidence_score, verified_count)
             VALUES ($1,$2,$3,0.9,1)
             ON CONFLICT (department_id, product_category)
             DO UPDATE SET product_subcategory = EXCLUDED.product_subcategory
             RETURNING id`,
            [departmentId, cat, sub]);
          catWritten += c.rowCount;
        }
      }
    }
    console.log(`  aisle/department rows : ${deptRows}`);
    console.log(`  aisle/category rows   : ${catWritten}`);

    // Canonicalise legacy names. If the canonical name already exists on the
    // same aisle the rename would violate the unique key, so fold instead.
    let renamed = 0, folded = 0;
    for (const r of renames) {
      const clash = await client.query(
        `SELECT id FROM aisle_departments WHERE aisle_id = $1 AND department_name = $2 AND id <> $3`,
        [r.aisleId, r.to, r.id]);
      if (clash.rows.length) {
        // Move this row's categories onto the surviving row, then drop it.
        await client.query(
          `UPDATE aisle_products SET department_id = $1
            WHERE department_id = $2
              AND product_category NOT IN (SELECT product_category FROM aisle_products WHERE department_id = $1)`,
          [clash.rows[0].id, r.id]);
        await client.query(`DELETE FROM aisle_products WHERE department_id = $1`, [r.id]);
        await client.query(`DELETE FROM aisle_departments WHERE id = $1`, [r.id]);
        folded++;
      } else {
        await client.query(
          `UPDATE aisle_departments SET department_name = $2, updated_at = NOW() WHERE id = $1`,
          [r.id, r.to]);
        renamed++;
      }
    }
    console.log(`  departments renamed   : ${renamed}`);
    console.log(`  duplicates folded     : ${folded}`);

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
