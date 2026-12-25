// scripts/load-screening.js
// ============================================================
// LOAD THE DICTIONARY, THEN LABEL EVERY PRODUCT WHOSE LABEL WE HOLD.
//
//   node scripts/load-screening.js --dry      see what would change
//   node scripts/load-screening.js --apply    write it
//
// --dry predicts --apply exactly: both screen everything the database holds
// a panel for plus the panels step 2 would write. It did not always - it
// used to screen the CSV while --apply screened the database, so a preview
// reporting 30 findings was followed by an apply producing 57.
//
// WHAT IT DOES, IN ORDER
// 1. Upserts the 104 additives, 14 USDA foods and 6 claim signals from
//    src/data/screening/*.csv. Re-runnable: an updated drop is a file copy.
// 2. Fills products.ingredients_text from the trial CSV for the products we
//    have a panel for, recording where the text came from. Reports rows
//    ACTUALLY written, panels kept because the product already had one, and
//    barcodes the catalogue does not hold - a supplied drop can half-land,
//    and two of these nineteen barcodes are not in products at all.
// 3. Screens EVERY product that has ingredient text - including any whose
//    text came from Open Food Facts rather than this drop - and writes the
//    findings, marking the product 'read'.
//
// WHAT IT WILL NOT DO
// Mark anything 'read' that it did not actually screen. 334 of the 353
// Walmart products have no panel, and they stay 'unread' - which is a
// different thing from clean and has to look different to a shopper.
// ============================================================
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { dict, additives, crops, claims, parseCsv } = require('../src/utils/screeningDictionary');
const { screenLabel } = require('../src/utils/additiveScreen');

const APPLY = process.argv.includes('--apply');
// THE PANELS TRAVEL WITH THE REPO.
// Reading them out of Downloads meant this only ran from one machine, which
// is exactly the machine the database is currently refusing. The 19 panels
// are 3 KB of text printed on the outside of every one of those packages, so
// they live in src/data/screening and the load runs from anywhere the app
// can reach the database - Render's own shell included.
const VENDORED_PANELS = path.join(__dirname, '..', 'src', 'data', 'screening', 'trial_walmart_panels.csv');
const TRIAL_DIR = process.env.SCREENING_TRIAL_DIR || null;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

const log = (...a) => console.log(...a);

async function main() {
  log(APPLY ? '=== APPLYING ===' : '=== DRY RUN (pass --apply to write) ===');

  // ── 1. The dictionary ─────────────────────────────────────
  log(`\nDictionary: ${additives.length} additives, ${crops.length} USDA foods, ${claims.length} claim signals`);
  if (APPLY) {
    for (const a of additives) {
      await pool.query(
        `INSERT INTO additives (id, name, screen, role, note, terms, source, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, now())
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name, screen = EXCLUDED.screen, role = EXCLUDED.role,
           note = EXCLUDED.note, terms = EXCLUDED.terms, source = EXCLUDED.source,
           updated_at = now()`,
        [a.id, a.name, a.screen, a.role || null, a.note || null, a.terms, a.source],
      );
    }
    for (const c of crops) {
      await pool.query(
        `INSERT INTO usda_be_foods (food, scope, terms, source) VALUES ($1,$2,$3,$4)
         ON CONFLICT (food) DO UPDATE SET scope = EXCLUDED.scope, terms = EXCLUDED.terms,
           source = EXCLUDED.source`,
        [c.food, c.scope || null, c.terms, c.source || null],
      );
    }
    for (const c of claims) {
      await pool.query(
        `INSERT INTO gmo_claims (signal, terms, source) VALUES ($1,$2,$3)
         ON CONFLICT (signal) DO UPDATE SET terms = EXCLUDED.terms, source = EXCLUDED.source`,
        [c.signal, c.terms, c.source || null],
      );
    }
    log('  dictionary upserted');
  }

  // ── 2. Ingredient text from the trial drop ────────────────
  // Prefer the full drop when it is on hand, fall back to the vendored panels.
  const trialFile = TRIAL_DIR && fs.existsSync(path.join(TRIAL_DIR, 'products.csv'))
    ? path.join(TRIAL_DIR, 'products.csv')
    : VENDORED_PANELS;
  let withText = [];
  let pending = [];           // panels this run would write, or just wrote
  if (fs.existsSync(trialFile)) {
    const trial = parseCsv(fs.readFileSync(trialFile, 'utf8'));
    withText = trial.filter((p) => (p.ingredients || '').trim());
    log(`\nPanels from ${path.basename(trialFile)}: ${trial.length} rows, ${withText.length} with a panel`);

    // WHAT THE CATALOGUE ACTUALLY HOLDS FOR THESE BARCODES.
    //
    // This used to report withText.length as though every panel had landed:
    // "ingredient text written for 19 barcodes" when 17 were written, because
    // two of the barcodes are not in the products table at all and the UPDATE
    // matched nothing. A drop can half-land and the old wording would never
    // say so. One query answers it for the whole file.
    const codes = withText.map((p) => p.barcode);
    const known = new Map((await pool.query(
      `SELECT barcode,
              (ingredients_text IS NOT NULL AND btrim(ingredients_text) <> '') AS has_text,
              name
         FROM products WHERE barcode = ANY($1)`,
      [codes],
    )).rows.map((r) => [r.barcode, r]));

    const notInCatalogue = withText.filter((p) => !known.has(p.barcode));
    const alreadyHadText = withText.filter((p) => known.get(p.barcode)?.has_text);
    pending = withText.filter((p) => known.has(p.barcode) && !known.get(p.barcode).has_text);

    let written = 0;
    if (APPLY) {
      for (const p of pending) {
        // COALESCE so a panel already in the DB - from Open Food Facts, or
        // from a later and better capture - is never overwritten by this
        // one-off. The WHERE already excludes those, so this is belt and
        // braces against a concurrent write.
        const r = await pool.query(
          `UPDATE products SET
             ingredients_text = COALESCE(NULLIF(btrim(ingredients_text), ''), $2),
             ingredients_source = COALESCE(ingredients_source, 'walmart_prior_text'),
             ingredients_read_at = COALESCE(ingredients_read_at, now())
           WHERE barcode = $1`,
          [p.barcode, p.ingredients.trim()],
        );
        written += r.rowCount || 0;
      }
    }

    // Every outcome stated, and the counts add up to the file's row count.
    log(`  ${APPLY ? `written: ${written}` : `would write: ${pending.length}`}`);
    log(`  already had a panel: ${alreadyHadText.length} (kept, never overwritten)`);
    log(`  NOT in the catalogue: ${notInCatalogue.length}`
      + (notInCatalogue.length ? ` -> ${notInCatalogue.map((p) => p.barcode).join(', ')}` : ''));
    if (notInCatalogue.length) {
      log('    (panels supplied for products this catalogue does not hold -'
        + ' nothing was written for them and no rows are orphaned)');
    }
  } else {
    log(`\nNo panels found at ${trialFile} - skipping step 2`);
  }

  // ── 3. Screen everything we hold a panel for ──────────────
  // Driven off the DB, not the CSV, so products whose text arrived from Open
  // Food Facts are screened by the same pass.
  // A DRY RUN HAS TO PREDICT THE APPLY, OR IT IS NOT A PREVIEW.
  //
  // --dry used to screen the CSV (19 rows) while --apply screened the
  // database (35 rows), so the two reported different totals and different
  // findings. Reading "30 findings" and then getting 57 makes the dry run
  // worse than useless: it looks like a preview and is not one.
  //
  // Both modes now screen the same set: everything the database holds a
  // panel for, PLUS the panels step 2 would write. Under --apply those
  // writes have already happened so they are in the query; under --dry they
  // have not, so they are added here. Same products either way.
  const dbRows = (await pool.query(
    `SELECT barcode, name, ingredients_text FROM products
      WHERE ingredients_text IS NOT NULL AND btrim(ingredients_text) <> ''`,
  )).rows;

  const target = APPLY ? dbRows : (() => {
    const seen = new Set(dbRows.map((r) => r.barcode));
    return [
      ...dbRows,
      ...pending
        .filter((p) => !seen.has(p.barcode))
        .map((p) => ({
          barcode: p.barcode,
          name: p.product_name || null,
          ingredients_text: p.ingredients,
        })),
    ];
  })();

  log(`\nScreening ${target.length} labels…`);
  const tally = {};
  let findings = 0;
  let flaggedProducts = 0;

  for (const row of target) {
    const r = screenLabel({ ingredients: row.ingredients_text }, dict);
    findings += r.matches.length;
    if (r.matches.some((m) => m.screen !== 'inventory')) flaggedProducts += 1;
    for (const m of r.matches) tally[m.screen] = (tally[m.screen] || 0) + 1;

    if (!APPLY) continue;
    for (const m of r.matches) {
      await pool.query(
        `INSERT INTO product_additives (barcode, additive_id, matched_alias, screen)
         VALUES ($1,$2,$3,$4)
         ON CONFLICT (barcode, additive_id, matched_alias) DO NOTHING`,
        [row.barcode, m.id, m.alias, m.screen],
      );
    }
    await pool.query(
      `UPDATE products SET
         additive_screen_status = 'read',
         additive_screened_at = now(),
         gmo_source_clues = $2,
         gmo_signals = $3
       WHERE barcode = $1`,
      // gmo_status is deliberately NOT set here. Text alone cannot establish
      // it, and every one of these packages is still awaiting inspection for
      // symbols and disclosure links. Leaving it 'unknown' is the true answer.
      [row.barcode, r.sourceClues.length ? r.sourceClues : null, r.signals.length ? r.signals : null],
    );
  }

  log(`\n  findings: ${findings}`);
  for (const [k, v] of Object.entries(tally).sort((a, b) => b[1] - a[1])) {
    log(`    ${k.padEnd(14)} ${v}${k === 'inventory' ? '   (neutral - never alerts)' : ''}`);
  }
  log(`  products with a finding a shopper could be told about: ${flaggedProducts}`);

  if (APPLY) {
    const s = await pool.query(
      `SELECT additive_screen_status, count(*) FROM products GROUP BY 1 ORDER BY 2 DESC`,
    );
    log('\n  products by screen status:');
    s.rows.forEach((r) => log(`    ${r.additive_screen_status.padEnd(8)} ${r.count}`));
  } else {
    log('\n  (dry run - nothing written)');
  }

  await pool.end();
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
