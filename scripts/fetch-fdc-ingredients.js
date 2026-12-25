// scripts/fetch-fdc-ingredients.js
// ============================================================
// Fill products.ingredients_text from USDA FoodData Central.
//
//   node scripts/fetch-fdc-ingredients.js --dry
//   node scripts/fetch-fdc-ingredients.js --apply --limit 200
//
// Needs FDC_API_KEY (free, api.data.gov). Falls back to DEMO_KEY, which
// is rate-limited to roughly 30 requests an hour and is only useful for
// checking that this runs at all.
//
// WHY THIS SOURCE. Allergen and additive labels may only be derived from
// a real ingredient panel. FoodData Central is a US government dataset of
// branded foods carrying the manufacturer's own ingredient statement,
// keyed by GTIN - so a match is authoritative rather than inferred. No
// model is asked what is probably in anything.
//
// THE 14-DIGIT RULE, WHICH IS EASY TO GET SILENTLY WRONG.
// FDC stores gtinUpc zero-padded to 14 digits and its search matches that
// form ONLY. Measured against the live API:
//
//   query=00016000322622  -> 1 hit   (Cheerios Cereal)
//   query=016000322622    -> 0 hits
//   query=16000322622     -> 0 hits
//
// A 12-digit UPC-A, which is what most of our real barcodes are, finds
// nothing. Left-padding is not a nicety here; without it this script
// would report "no coverage" for a catalogue that is actually covered.
//
// WHAT IS ELIGIBLE. Only all-digit barcodes of GTIN length. Much of the
// catalogue is keyed by synthetic identifiers - WMT-xxxx from the Walmart
// bundles, WFM-<ASIN> from Whole Foods - which are not GTINs and cannot
// be looked up. Those are counted and skipped, not queried.
// ============================================================
require('dotenv').config();
const { Client } = require('pg');

const APPLY = process.argv.includes('--apply');
const KEY = process.env.FDC_API_KEY || 'DEMO_KEY';
const limitArg = process.argv.indexOf('--limit');
const LIMIT = limitArg !== -1 ? parseInt(process.argv[limitArg + 1], 10) : 500;

// api.data.gov allows ~1,000 requests an hour on a free key. 1.2s between
// calls keeps us well inside that and is polite to a public service.
const DELAY_MS = Number(process.env.FDC_DELAY_MS || 1200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);

/** A GTIN is all digits, 8 to 14 of them. Anything else is our own key. */
const isGtin = (b) => /^\d{8,14}$/.test(String(b || ''));

/** FDC's storage form. See the 14-digit rule in the header. */
const pad14 = (b) => String(b).padStart(14, '0');

/**
 * Look one barcode up.
 *
 * Returns the ingredient statement only when the GTIN matches exactly
 * after padding. A near-match on description is NOT accepted: a wrong
 * ingredient panel is worse than none, because it becomes an allergen
 * label that somebody relies on.
 */
async function lookup(barcode) {
  const gtin = pad14(barcode);
  const url = 'https://api.nal.usda.gov/fdc/v1/foods/search'
    + `?api_key=${encodeURIComponent(KEY)}`
    + `&query=${encodeURIComponent(gtin)}`
    + '&dataType=Branded&pageSize=5';

  const res = await fetch(url);
  if (res.status === 429) return { rateLimited: true };
  if (!res.ok) return { error: `HTTP ${res.status}` };

  const body = await res.json().catch(() => null);
  if (!body || body.error) return { error: 'unparseable or API error' };

  for (const food of body.foods || []) {
    if (pad14(food.gtinUpc || '') !== gtin) continue;      // exact GTIN only
    const ingredients = String(food.ingredients || '').trim();
    if (!ingredients) return { matched: true, ingredients: null, description: food.description };
    return { matched: true, ingredients, description: food.description };
  }
  return { matched: false };
}

async function main() {
  if (KEY === 'DEMO_KEY') {
    log('WARNING: using DEMO_KEY (~30 requests/hour). Set FDC_API_KEY for a real run.\n');
  }
  const client = new Client({
    connectionString: process.env.DATABASE_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  log(APPLY ? '=== APPLYING ===' : '=== DRY RUN (pass --apply to write) ===');

  // How much of the catalogue can even be looked up.
  const shape = await client.query(
    `SELECT count(*)::int total,
            count(*) FILTER (WHERE ingredients_text IS NOT NULL
                               AND btrim(ingredients_text) <> '')::int has_text,
            count(*) FILTER (WHERE barcode ~ '^[0-9]{8,14}$')::int gtin_keyed,
            count(*) FILTER (WHERE barcode !~ '^[0-9]{8,14}$')::int synthetic
       FROM products`,
  );
  const s = shape.rows[0];
  log(`\ncatalogue: ${s.total} products`);
  log(`  ${s.has_text} already have ingredient text`);
  log(`  ${s.gtin_keyed} keyed by a real GTIN  <- can be looked up`);
  log(`  ${s.synthetic} keyed by our own identifier (WMT-/WFM-/other) <- cannot\n`);

  const rows = (await client.query(
    `SELECT barcode, name FROM products
      WHERE (ingredients_text IS NULL OR btrim(ingredients_text) = '')
        AND barcode ~ '^[0-9]{8,14}$'
      ORDER BY barcode
      LIMIT $1`,
    [LIMIT],
  )).rows;

  log(`${rows.length} eligible products to query (limit ${LIMIT}).\n`);

  let found = 0;
  let noPanel = 0;
  let missing = 0;
  let failed = 0;

  for (const [i, row] of rows.entries()) {
    if (!isGtin(row.barcode)) continue;                 // belt and braces
    let r;
    try {
      r = await lookup(row.barcode);
    } catch (e) {
      r = { error: e.message };
    }

    if (r.rateLimited) {
      log(`\nRATE LIMITED after ${i} lookups. Re-run to continue - this script is resumable.`);
      break;
    }
    if (r.error) { failed += 1; log(`  ! ${row.barcode} ${r.error}`); }
    else if (!r.matched) { missing += 1; }
    else if (!r.ingredients) { noPanel += 1; }
    else {
      found += 1;
      log(`  + ${row.barcode}  ${String(r.description || row.name).slice(0, 44)}`);
      if (APPLY) {
        // COALESCE so a panel we already have is never overwritten by a
        // later run; ingredients_source records where it came from, which
        // matters because the earlier backfill mislabelled its provenance.
        await client.query(
          `UPDATE products
              SET ingredients_text = COALESCE(NULLIF(btrim(ingredients_text), ''), $2),
                  ingredients_source = COALESCE(ingredients_source, 'usda_fdc'),
                  ingredients_read_at = COALESCE(ingredients_read_at, now())
            WHERE barcode = $1`,
          [row.barcode, r.ingredients],
        );
      }
    }
    await sleep(DELAY_MS);
  }

  log(`\nfound a panel      ${found}`);
  log(`matched, no panel  ${noPanel}`);
  log(`not in FDC         ${missing}`);
  log(`errors             ${failed}`);
  log(APPLY
    ? '\nWritten. Now run: node scripts/screen-allergens.js --apply'
      + '\n            and: node scripts/load-screening.js --apply'
    : '\nnothing written. Pass --apply to write.');

  await client.end();
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
