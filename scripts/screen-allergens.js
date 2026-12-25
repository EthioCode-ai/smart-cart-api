// scripts/screen-allergens.js
// ============================================================
// Label every product we can actually read.
//
//   node scripts/screen-allergens.js --dry        see what would change
//   node scripts/screen-allergens.js --apply      write it
//   node scripts/screen-allergens.js --apply --rescreen
//                                   also re-read rows already screened
//
// Derives products.allergens from products.ingredients_text and nothing
// else. It will not guess from a product name, will not ask a model what
// is probably in something, and will never write an empty allergen list
// for a product whose label it could not read - that row stays
// 'not_screened', because "we did not look" must not render as "safe".
//
// Rows whose allergens came from the old Open Food Facts import are
// marked 'prior_import' by the migration. They are re-screened by default
// when we have ingredient text for them, because that import merged
// may-contain traces into the ingredient list.
//
// Safe to re-run. Every write is idempotent for unchanged text.
// ============================================================
require('dotenv').config();
const { Client } = require('pg');
const { screenAllergens } = require('../src/utils/allergenScreen');
const { canonicalList } = require('../src/utils/allergenVocabulary');

const APPLY = process.argv.includes('--apply');
const RESCREEN = process.argv.includes('--rescreen');
const log = (...a) => console.log(...a);

async function main() {
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  log(APPLY ? '=== APPLYING ===' : '=== DRY RUN (pass --apply to write) ===');

  // Where we stand before touching anything.
  const before = await client.query(
    `SELECT allergen_screen_status AS status, count(*)::int n
       FROM products GROUP BY 1 ORDER BY 2 DESC`,
  );
  log('\nbefore:');
  before.rows.forEach((r) => log(`  ${String(r.status).padEnd(14)} ${r.n}`));

  const coverage = await client.query(
    `SELECT count(*)::int total,
            count(*) FILTER (WHERE ingredients_text IS NOT NULL
                               AND btrim(ingredients_text) <> '')::int with_text
       FROM products`,
  );
  const { total, with_text: withText } = coverage.rows[0];
  log(`\ningredient text: ${withText} of ${total} products `
    + `(${total ? Math.round((withText / total) * 100) : 0}%)`);
  log(`  ${total - withText} products cannot be screened at all until they have text.`);

  // The worklist. Age-restricted rows are included deliberately: the
  // age_restricted migration says background enrichment does not filter
  // on it, so those rows still get labelled even though no user-facing
  // read path surfaces them.
  const rows = (await client.query(
    `SELECT barcode, name, ingredients_text, allergen_screen_status
       FROM products
      WHERE ingredients_text IS NOT NULL
        AND btrim(ingredients_text) <> ''
        ${RESCREEN ? '' : "AND allergen_screen_status IN ('not_screened', 'prior_import')"}
      ORDER BY barcode`,
  )).rows;
  log(`\n${rows.length} products to screen.\n`);

  const tally = {};
  let withFindings = 0;
  let clean = 0;
  let withTraces = 0;
  const examples = [];

  for (const row of rows) {
    const r = screenAllergens(row.ingredients_text);

    // Defensive: the screener should never report a non-canonical name,
    // but this is the last gate before it becomes a stored label.
    const allergens = canonicalList(r.allergens);
    const traces = canonicalList(r.traces).filter((t) => !allergens.includes(t));

    if (!r.screened) continue;                   // nothing readable; leave as-is
    if (allergens.length) withFindings += 1; else clean += 1;
    if (traces.length) withTraces += 1;
    allergens.forEach((a) => { tally[a] = (tally[a] || 0) + 1; });

    if (examples.length < 12 && (allergens.length || traces.length)) {
      examples.push({ name: row.name, allergens, traces, basis: r.basis });
    }

    if (APPLY) {
      await client.query(
        `UPDATE products
            SET allergens = $2::text[],
                allergen_traces = $3::text[],
                allergen_screen_status = $4,
                allergen_screened_at = now(),
                allergen_evidence = $5::jsonb
          WHERE barcode = $1`,
        [row.barcode, allergens, traces, r.basis, JSON.stringify(r.evidence)],
      );
    }
  }

  log('findings by allergen:');
  Object.entries(tally).sort((a, b) => b[1] - a[1])
    .forEach(([a, n]) => log(`  ${a.padEnd(12)} ${n}`));
  if (Object.keys(tally).length === 0) log('  (none)');

  log(`\n${withFindings} products carry at least one allergen`);
  log(`${clean} screened and clean (an EMPTY list, not an unknown one)`);
  log(`${withTraces} carry a may-contain / shared-facility trace`);

  if (examples.length) {
    log('\nexamples:');
    examples.forEach((e) => log(
      `  ${String(e.name).slice(0, 42).padEnd(44)}`
      + `${e.allergens.join(', ') || '-'}`
      + `${e.traces.length ? `   [traces: ${e.traces.join(', ')}]` : ''}`
      + `   (${e.basis})`,
    ));
  }

  if (APPLY) {
    const after = await client.query(
      `SELECT allergen_screen_status AS status, count(*)::int n
         FROM products GROUP BY 1 ORDER BY 2 DESC`,
    );
    log('\nafter:');
    after.rows.forEach((r) => log(`  ${String(r.status).padEnd(14)} ${r.n}`));
  } else {
    log('\nnothing written. Pass --apply to write.');
  }

  await client.end();
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
