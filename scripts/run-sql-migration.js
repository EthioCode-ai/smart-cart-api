#!/usr/bin/env node
// scripts/run-sql-migration.js
// ============================================================
// Run a .sql migration file against DATABASE_URL using the pg driver
// that is already a dependency, so no psql install is needed.
//
// USAGE (PowerShell):
//   $env:DATABASE_URL = "<connection string>"
//   node scripts/run-sql-migration.js src/db/migrations/2026_12_account_deletion.sql
//
// USAGE (bash):
//   DATABASE_URL="<connection string>" \
//     node scripts/run-sql-migration.js src/db/migrations/2026_12_account_deletion.sql
//
// The file is sent as a single statement batch, so a file that wraps
// itself in BEGIN/COMMIT keeps its own transaction semantics: if any
// statement in it fails, the whole file rolls back.
//
// RAISE NOTICE output from the migration is printed as it arrives, which
// is how the account-deletion migration reports its verification results.
//
// Never prints the connection string.
// ============================================================

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

async function main() {
  const fileArg = process.argv[2];

  if (!fileArg) {
    console.error('Usage: node scripts/run-sql-migration.js <path-to.sql>');
    process.exit(2);
  }

  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL is not set in this shell.');
    console.error('PowerShell:  $env:DATABASE_URL = "<connection string>"');
    process.exit(2);
  }

  const filePath = path.resolve(fileArg);
  if (!fs.existsSync(filePath)) {
    console.error(`No such file: ${filePath}`);
    process.exit(2);
  }

  const sql = fs.readFileSync(filePath, 'utf8');
  const isLocal = /@(localhost|127\.0\.0\.1)[:/]/.test(process.env.DATABASE_URL);

  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: isLocal ? false : { rejectUnauthorized: false },
  });

  // The migration reports its verification results via RAISE NOTICE.
  client.on('notice', (msg) => {
    console.log(`  NOTICE: ${msg.message}`);
  });

  console.log(`Running ${path.basename(filePath)} (${sql.length} bytes)`);
  console.log(`SSL: ${isLocal ? 'off (local)' : 'on'}`);

  try {
    await client.connect();
  } catch (err) {
    console.error(`\nCould not connect: ${err.message}`);
    process.exit(1);
  }

  try {
    await client.query(sql);
    console.log('\nMigration completed and committed.');
  } catch (err) {
    console.error('\nMigration FAILED - nothing was committed.');
    console.error(`  ${err.code ? err.code + ': ' : ''}${err.message}`);
    if (err.hint)   console.error(`  hint: ${err.hint}`);
    if (err.detail) console.error(`  detail: ${err.detail}`);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
