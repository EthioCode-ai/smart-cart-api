#!/usr/bin/env node
// scripts/inspect-import-targets.js
// READ-ONLY. Introspects the tables the bundle importer needs to write,
// and checks whether Walmart store 100 already exists. Writes nothing.
require('dotenv').config();
const { Client } = require('pg');

const TARGETS = ['products', 'store_prices', 'market_prices', 'stores', 'store_aisles', 'aisle_departments'];
const STORE = { lat: 36.368173, lon: -94.224844 };

(async () => {
  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL || '');
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DB_SSL === 'off' || isLocal ? false : { rejectUnauthorized: false },
  });

  try { await client.connect(); } catch (e) { console.error('CONNECT FAILED:', e.message); process.exit(1); }
  console.log('connected\n');

  // which tables exist
  const { rows: present } = await client.query(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema='public' AND table_name = ANY($1::text[]) ORDER BY table_name`, [TARGETS]);
  const have = present.map((r) => r.table_name);
  console.log('TABLES PRESENT:', have.join(', '));
  console.log('TABLES MISSING:', TARGETS.filter((t) => !have.includes(t)).join(', ') || '(none)');

  // columns for each
  for (const t of have) {
    const { rows } = await client.query(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema='public' AND table_name=$1
        ORDER BY ordinal_position`, [t]);
    const { rows: cnt } = await client.query(`SELECT COUNT(*)::int AS n FROM "${t}"`);
    console.log(`\n--- ${t}  (${cnt[0].n} rows)`);
    rows.forEach((c) => {
      const nn = c.is_nullable === 'NO' ? ' NOT NULL' : '';
      const def = c.column_default ? `  default ${String(c.column_default).slice(0, 34)}` : '';
      console.log(`    ${c.column_name.padEnd(26)} ${c.data_type}${nn}${def}`);
    });
  }

  // unique constraints on products / store_prices (needed for ON CONFLICT)
  console.log('\n--- unique indexes (ON CONFLICT targets)');
  const { rows: idx } = await client.query(
    `SELECT t.relname AS tbl, i.relname AS idx, ix.indisunique AS uniq,
            string_agg(a.attname, ', ' ORDER BY k.ord) AS cols
       FROM pg_index ix
       JOIN pg_class i ON i.oid = ix.indexrelid
       JOIN pg_class t ON t.oid = ix.indrelid
       JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
       JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
      WHERE t.relname = ANY($1::text[]) AND ix.indisunique
      GROUP BY t.relname, i.relname, ix.indisunique
      ORDER BY t.relname`, [['products', 'store_prices', 'market_prices', 'stores']]);
  idx.forEach((r) => console.log(`    ${r.tbl}.${r.idx}  (${r.cols})`));

  // does store 100 exist?
  console.log('\n--- stores near 406 S Walton Blvd, Bentonville');
  const { rows: near } = await client.query(
    `SELECT id, name, address, latitude, longitude,
            6371 * 2 * asin(sqrt(
              power(sin(radians(($1 - latitude)/2)), 2) +
              cos(radians($1)) * cos(radians(latitude)) *
              power(sin(radians(($2 - longitude)/2)), 2)
            )) AS km
       FROM stores
      WHERE latitude IS NOT NULL AND longitude IS NOT NULL
      ORDER BY km ASC LIMIT 5`, [STORE.lat, STORE.lon]);
  if (!near.length) console.log('    (no stores with coordinates at all)');
  near.forEach((s) => console.log(`    ${Number(s.km).toFixed(2)} km  ${s.name}  | ${s.address || '-'}  | ${s.id}`));

  // barcode collision check for WMT- keys
  const { rows: coll } = await client.query(
    `SELECT COUNT(*)::int AS n FROM products WHERE barcode LIKE 'WMT-%'`);
  console.log(`\n--- existing WMT- barcodes in products: ${coll[0].n}`);

  // did the account-deletion migration run?
  const { rows: sentinel } = await client.query(
    `SELECT id, email, is_active FROM users WHERE id = '00000000-0000-0000-0000-0000000000de'`);
  console.log(`--- account-deletion sentinel present: ${sentinel.length ? 'YES (migration has run)' : 'NO (migration not run)'}`);

  await client.end();
})().catch((e) => { console.error('ERROR:', e.message); process.exit(1); });
