// scripts/apply-sql.js
// ============================================================
// Apply one .sql file through the app's own connection.
//
//   node scripts/apply-sql.js src/db/migrations/<file>.sql
//
// Exists so a migration can be applied from wherever the app can reach the
// database - including Render's own shell, where DATABASE_URL is already set
// and psql may not be installed - rather than only from a machine whose IP
// happens to be on the access-control list.
//
// Wrapped in a transaction: a migration that fails half way is worse than one
// that does not run. The statements are DDL and every one of them is
// IF NOT EXISTS / ADD COLUMN IF NOT EXISTS, so re-running is safe.
// ============================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/apply-sql.js <path-to.sql>');
  process.exit(1);
}
const full = path.resolve(file);
if (!fs.existsSync(full)) {
  console.error(`not found: ${full}`);
  process.exit(1);
}

const sql = fs.readFileSync(full, 'utf8');
const client = new Client({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

(async () => {
  console.log(`applying ${path.basename(full)} (${sql.split('\n').length} lines)`);
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    console.log('applied, committed');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('FAILED, rolled back:', e.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
