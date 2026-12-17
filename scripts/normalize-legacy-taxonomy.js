#!/usr/bin/env node
// scripts/normalize-legacy-taxonomy.js
// ============================================================
// Gives the pre-import catalogue a department and a canonical category.
//
//   node scripts/normalize-legacy-taxonomy.js            # DRY RUN
//   node scripts/normalize-legacy-taxonomy.js --commit
//
// Only touches rows where department IS NULL, so the 230 imported Store 100
// products are never modified. Category is rewritten only where casing or
// spelling changes; the mapping lives in lib/category-map.js.
//
// taxonomy_source is set to 'legacy_normalized' so these are distinguishable
// from both retailer-supplied and dictionary-derived values.
// ============================================================
require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const COMMIT = process.argv.includes('--commit');
const db = require('../src/models/db');
const { normalizeLegacy } = require('./lib/category-map');

(async () => {
  const { rows } = await db.query(
    `SELECT barcode, name, category FROM products WHERE department IS NULL`);
  console.log(`${rows.length} products with no department`);
  console.log(COMMIT ? 'MODE: COMMIT\n' : 'MODE: DRY RUN (nothing written)\n');

  const plan = new Map();          // "from" -> { to, n, unmatched }
  for (const r of rows) {
    const n = normalizeLegacy(r.category);
    const key = `${r.category || '(null)'}`;
    if (!plan.has(key)) plan.set(key, { dept: n.department, cat: n.category, n: 0, matched: n.matched });
    plan.get(key).n++;
  }

  console.log('CATEGORY                 ->  DEPARTMENT        CATEGORY           COUNT');
  console.log('-'.repeat(78));
  [...plan.entries()]
    .sort((a, b) => b[1].n - a[1].n)
    .forEach(([from, t]) => {
      const flag = t.matched ? ' ' : '*';
      console.log(`${flag} ${from.padEnd(22)} ->  ${t.dept.padEnd(17)} ${t.cat.padEnd(18)} ${String(t.n).padStart(4)}`);
    });
  console.log('-'.repeat(78));
  console.log('* = no mapping entry; kept with canonical casing under department "Other"');

  // what the merge actually achieves
  const before = new Set(rows.map((r) => String(r.category || '(null)')));
  const after = new Set([...plan.values()].map((t) => `${t.dept}/${t.cat}`));
  console.log(`\ndistinct category values: ${before.size} -> ${after.size} department/category pairs`);

  if (!COMMIT) {
    console.log('\nDRY RUN complete. Re-run with --commit to apply.');
    await db.pool.end();
    return;
  }

  let updated = 0;
  for (const r of rows) {
    const n = normalizeLegacy(r.category);
    const { rowCount } = await db.query(
      `UPDATE products
          SET department = $2, category = $3, taxonomy_source = 'legacy_normalized',
              updated_at = NOW()
        WHERE barcode = $1 AND department IS NULL`,
      [r.barcode, n.department, n.category]);
    updated += rowCount;
  }
  console.log(`\nupdated ${updated} products`);

  const { rows: left } = await db.query(
    `SELECT COUNT(*)::int AS n FROM products WHERE department IS NULL`);
  console.log(`remaining with no department: ${left[0].n}`);
  await db.pool.end();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
