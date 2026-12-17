#!/usr/bin/env node
// scripts/import-store-bundle.js
// ============================================================
// Imports one Store 100 department bundle (as extracted from the
// Store100_<Dept>_50Items_Import zips) into products / store_prices /
// market_prices / store_aisles.
//
//   node scripts/import-store-bundle.js <bundle-dir>            # DRY RUN
//   node scripts/import-store-bundle.js <bundle-dir> --commit   # writes
//
// DRY RUN NEEDS NO DATABASE. It parses, transforms and prints exactly what
// would be written, so the mapping can be reviewed before any credential
// exists. --commit requires DATABASE_URL (loaded from .env).
//
// DEFAULTS, and why
// -----------------
//   alcohol EXCLUDED      20/50 Beverages rows are beer/wine/seltzer.
//                         Alcohol references force a mature App Store age
//                         rating; importing them mid-review risks a fresh
//                         rejection. --include-alcohol to override.
//
//   unit_price OMITTED    BrandPickerModal.js:87 renders every unit price
//                         as "/lb", hardcoded. Real uoms in this data are
//                         lb, oz, fl oz, bunch, ea, bag, count. Writing
//                         unit prices today would display wrong numbers.
//                         --with-unit-price once that is fixed.
//
//   products.price = 0    Per the bundle notes. products.price is a global
//                         unattributed fallback shown as price_source
//                         'product'; real prices belong in the geo-keyed
//                         market_prices via the validator.
//
//   weight-based items    Per-pound (per-uom) rate is the PRIMARY price;
//                         the package figure is an estimate and is kept
//                         separately, never written as a shelf price.
//                         Skipped unless the uom can be expressed.
// ============================================================

require('dotenv').config();

const fs = require('fs');
const path = require('path');

// ---------- args ----------
const argv = process.argv.slice(2);
const BUNDLE = argv.find((a) => !a.startsWith('--'));
const COMMIT = argv.includes('--commit');
const INCLUDE_ALCOHOL = argv.includes('--include-alcohol');
const WITH_UNIT_PRICE = argv.includes('--with-unit-price');

if (!BUNDLE || !fs.existsSync(BUNDLE)) {
  console.error('usage: node scripts/import-store-bundle.js <bundle-dir> [--commit] [--include-alcohol] [--with-unit-price]');
  process.exit(2);
}

// ---------- csv ----------
function readCsv(file) {
  const t = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const rows = []; let r = [], c = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { r.push(c); c = ''; }
    else if (ch === '\n') { r.push(c); rows.push(r); r = []; c = ''; }
    else if (ch !== '\r') c += ch;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  const h = rows.shift();
  return rows.filter((x) => x.length > 1).map((x) => Object.fromEntries(h.map((k, i) => [k, x[i] ?? ''])));
}
const pick = (suffix) => {
  const f = fs.readdirSync(BUNDLE).find((n) => n.endsWith(suffix));
  if (!f) throw new Error(`bundle is missing a *${suffix}`);
  return path.join(BUNDLE, f);
};
const truthy = (v) => /^(1|true|yes)$/i.test(String(v ?? '').trim());
const num = (v) => { const n = Number(String(v ?? '').trim()); return Number.isFinite(n) ? n : null; };

// ---------- load ----------
const products = fs.readFileSync(pick('Products.jsonl'), 'utf8')
  .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
const prices = readCsv(pick('Store_Prices.csv'));
const aisles = readCsv(pick('Aisles.csv'));

const priceBy = new Map(prices.map((r) => [r.item_id, r]));
const aisleBy = new Map(aisles.map((r) => [r.item_id, r]));

const dept = products[0]?.department || path.basename(BUNDLE);
console.log('='.repeat(70));
console.log(`BUNDLE  ${path.basename(BUNDLE)}   department: ${dept}`);
console.log(`MODE    ${COMMIT ? '*** COMMIT (will write) ***' : 'DRY RUN (no database needed)'}`);
console.log(`        alcohol ${INCLUDE_ALCOHOL ? 'INCLUDED' : 'excluded'} | unit_price ${WITH_UNIT_PRICE ? 'written' : 'omitted'}`);
console.log('='.repeat(70));

// ---------- store identity ----------
const anyPrice = prices[0];
const STORE = {
  retailer_store_id: anyPrice.store_id,
  name: products[0].store_name,
  address: products[0].store_address,
  latitude: num(anyPrice.store_lat),
  longitude: num(anyPrice.store_lon),
};
console.log('\nSTORE');
console.log(`  retailer #${STORE.retailer_store_id}  ${STORE.name}`);
console.log(`  ${STORE.address}`);
console.log(`  ${STORE.latitude}, ${STORE.longitude}`);
// coordinate sanity: must be in Arkansas and near Bentonville
const BENTONVILLE = { lat: 36.3729, lon: -94.2088 };
const km = (a, b) => {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};
const d0 = km({ lat: STORE.latitude, lon: STORE.longitude }, BENTONVILLE);
console.log(`  ${d0.toFixed(2)} km from downtown Bentonville`);
if (!(d0 < 15)) {
  console.error('  *** COORDINATE REJECTED: not near the expected store. Aborting. ***');
  process.exit(1);
}
console.log('  coordinate OK');

// ---------- plan ----------
const plan = { products: [], marketPrices: [], aisles: [], skipped: [], quarantined: [] };

for (const p of products) {
  const pr = priceBy.get(p.item_id);
  const ai = aisleBy.get(p.item_id);
  const barcode = pr ? pr.barcode : `WMT-${p.item_id}`;

  // --- alcohol gate ---
  // Quarantined, not discarded: the full source record is written to
  // _quarantine/ so it can be imported later with --include-alcohol once
  // the App Store age rating is settled. Nothing is lost.
  if (pr && truthy(pr.is_alcoholic) && !INCLUDE_ALCOHOL) {
    plan.skipped.push({ barcode, name: p.product_name, why: 'alcoholic (age rating)' });
    plan.quarantined.push({
      quarantine_reason: 'age_restricted',
      quarantined_at: new Date().toISOString(),
      note: 'Alcohol reference. Importing requires a mature App Store age rating '
          + '(and a matching Google Play IARC answer). Re-import with --include-alcohol.',
      barcode,
      department: p.department,
      product: p,
      price: pr,
      aisle: ai || null,
    });
    continue;
  }

  // --- product row ---
  const nutrition = {};
  if (p.prior_nutrition) nutrition.panel = p.prior_nutrition;
  if (p.prior_ingredients) nutrition.ingredients = p.prior_ingredients;
  if (p.prior_serving_size) nutrition.serving_size = p.prior_serving_size;
  if (p.prior_calories) nutrition.calories = p.prior_calories;
  if (Object.keys(nutrition).length) {
    // prior_* are historical catalog matches, not fresh observations
    nutrition.source = 'walmart_catalog_prior';
    nutrition.as_of = null;
  }

  plan.products.push({
    barcode,
    name: p.product_name.slice(0, 255),
    brand: (p.brand || '').slice(0, 255) || null,
    category: p.department,
    price: 0,                       // deliberate: see header
    image_url: null,                // until Cloudinary upload
    nutrition: Object.keys(nutrition).length ? nutrition : null,
    // products.ingredients is a real TEXT column; prefer it over burying
    // the ingredient list inside the nutrition JSONB.
    ingredients: p.prior_ingredients || null,
    product_intel: {
      product_type: p.product_type || null,
      source: 'walmart_listing',
      retailer_item_id: p.item_id,
    },
  });

  // --- market price ---
  if (pr) {
    const weightBased = truthy(pr.is_weight_based) || /weight/i.test(pr.price_basis || '');
    const unitVal = num(pr.unit_price_value);
    const unitUom = (pr.unit_price_uom || '').trim();
    const pkg = num(pr.price_usd);

    let price = pkg, basis = 'package', estimate = null;
    if (weightBased) {
      // per-uom rate is primary; package figure is an estimate
      if (unitVal == null || !unitUom) {
        plan.skipped.push({ barcode, name: p.product_name, why: 'weight-based but no usable unit rate' });
        continue;
      }
      price = unitVal;
      basis = `per ${unitUom}`;
      estimate = pkg;
    }

    if (price == null) {
      plan.skipped.push({ barcode, name: p.product_name, why: 'no price' });
      continue;
    }

    plan.marketPrices.push({
      barcode,
      price,
      priceBasis: basis,
      estimatedPackagePrice: estimate,
      unitPrice: WITH_UNIT_PRICE ? unitVal : null,
      unitUom,
      regularPrice: num(pr.regular_price_usd),
      previousPrice: num(pr.previous_price_usd),
      latitude: num(pr.store_lat),
      longitude: num(pr.store_lon),
      source: pr.price_source || 'walmart_listing',
      observedDate: pr.observed_date,
      weightBased,
    });
  }

  // --- aisle ---
  if (ai && ai.aisle) {
    plan.aisles.push({
      barcode, aisle: ai.aisle,
      department: ai.department, productType: ai.product_type,
      observedDate: ai.observed_date,
    });
  }
}

// ---------- report ----------
console.log('\nPLAN');
console.log(`  products to upsert ........ ${plan.products.length}`);
console.log(`  market prices to write .... ${plan.marketPrices.length}`);
console.log(`     of those, per-unit rate . ${plan.marketPrices.filter((m) => m.weightBased).length}`);
console.log(`  aisle rows ................ ${plan.aisles.length}`);
console.log(`  SKIPPED ................... ${plan.skipped.length}`);

const whyCounts = {};
plan.skipped.forEach((s) => { whyCounts[s.why] = (whyCounts[s.why] || 0) + 1; });
Object.entries(whyCounts).forEach(([w, n]) => console.log(`     ${String(n).padStart(3)}  ${w}`));

console.log('\nSAMPLE product rows (first 3):');
plan.products.slice(0, 3).forEach((r) => {
  console.log(`  ${r.barcode}  price=${r.price}  ${r.name.slice(0, 48)}`);
  console.log(`      brand=${r.brand} category=${r.category} type=${r.product_intel.product_type} nutrition=${r.nutrition ? 'yes' : 'null'} image_url=${r.image_url}`);
});

console.log('\nSAMPLE prices (first 3, plus every weight-based row):');
const show = [...plan.marketPrices.slice(0, 3), ...plan.marketPrices.filter((m) => m.weightBased)];
[...new Set(show)].forEach((m) => {
  const est = m.estimatedPackagePrice != null ? `  (package estimate $${m.estimatedPackagePrice} retained separately)` : '';
  console.log(`  ${m.barcode}  $${m.price} ${m.priceBasis}${est}`);
});

console.log('\nAISLES:', [...new Set(plan.aisles.map((a) => a.aisle))].sort().join(', ') || '(none)');

if (plan.skipped.length) {
  console.log('\nSKIPPED detail:');
  plan.skipped.forEach((s) => console.log(`  ${s.barcode}  ${s.why.padEnd(34)} ${s.name.slice(0, 44)}`));
}

// ---------- quarantine ----------
// Written in both dry-run and commit mode: holding the rows is the point,
// and it costs nothing to produce the manifest before the DB exists.
if (plan.quarantined.length) {
  const qDir = path.join(BUNDLE, '_quarantine');
  fs.mkdirSync(qDir, { recursive: true });
  const qFile = path.join(qDir, 'age_restricted.jsonl');
  fs.writeFileSync(qFile, plan.quarantined.map((q) => JSON.stringify(q)).join('\n') + '\n', 'utf8');

  const summary = plan.quarantined.map((q) =>
    `${q.barcode}\t$${q.price.price_usd}\t${q.product.product_name}`).join('\n');
  fs.writeFileSync(path.join(qDir, 'age_restricted.txt'),
    `QUARANTINED ${plan.quarantined.length} age-restricted items from ${dept}\n`
    + `${new Date().toISOString()}\n`
    + `Reason: alcohol reference; requires a mature App Store age rating.\n`
    + `Release with: node scripts/import-store-bundle.js "${BUNDLE}" --include-alcohol --commit\n\n`
    + summary + '\n', 'utf8');

  console.log(`\nQUARANTINED ${plan.quarantined.length} rows -> ${qFile}`);
  console.log('  full source records retained; nothing discarded.');
  console.log('  release later with --include-alcohol');
}

if (!COMMIT) {
  console.log('\n' + '-'.repeat(70));
  console.log('DRY RUN COMPLETE - nothing was written and no database was contacted.');
  console.log('Re-run with --commit (and DATABASE_URL set) to apply.');
  process.exit(0);
}

// ---------- commit ----------
if (!process.env.DATABASE_URL) {
  console.error('\n--commit given but DATABASE_URL is not set. Put it in .env (gitignored).');
  process.exit(2);
}

// src/models/db.js enables SSL only when NODE_ENV === 'production'. Render's
// EXTERNAL database URL mandates SSL, so a local run without this fails with
// "SSL/TLS required". We are by definition talking to production here.
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const db = require('../src/models/db');
const { writeMarketPrice } = require('../src/services/marketPriceWriter');

(async () => {
  console.log('\n' + '='.repeat(70));
  console.log('COMMITTING');
  console.log('='.repeat(70));

  // --- 1. resolve the store (never create blindly) ---
  const { rows: near } = await db.query(
    `SELECT id, name, address,
            6371 * 2 * asin(sqrt(
              power(sin(radians(($1 - latitude)/2)), 2) +
              cos(radians($1)) * cos(radians(latitude)) *
              power(sin(radians(($2 - longitude)/2)), 2)
            )) AS km
       FROM stores
      WHERE latitude IS NOT NULL AND longitude IS NOT NULL
      ORDER BY km ASC LIMIT 1`, [STORE.latitude, STORE.longitude]);

  if (!near.length || Number(near[0].km) > 0.5) {
    console.error(`  no existing store within 500 m of ${STORE.latitude},${STORE.longitude}.`);
    console.error('  refusing to create one automatically. Add the store, then re-run.');
    process.exit(4);
  }
  const storeId = near[0].id;
  console.log(`  store: ${near[0].name} (${Number(near[0].km).toFixed(3)} km)  ${storeId}`);

  // --- 2. products ---
  // COALESCE on update so a null from this bundle never erases a better
  // existing value (bundle notes: "Avoid overwriting existing values with nulls").
  let pIns = 0, pUpd = 0;
  for (const r of plan.products) {
    const { rows } = await db.query(
      `INSERT INTO products (barcode, name, brand, category, price, image_url,
                             nutrition, ingredients, product_intel)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (barcode) DO UPDATE SET
            name          = EXCLUDED.name,
            brand         = COALESCE(EXCLUDED.brand,        products.brand),
            category      = COALESCE(EXCLUDED.category,     products.category),
            image_url     = COALESCE(products.image_url,    EXCLUDED.image_url),
            nutrition     = COALESCE(EXCLUDED.nutrition,    products.nutrition),
            ingredients   = COALESCE(EXCLUDED.ingredients,  products.ingredients),
            product_intel = COALESCE(products.product_intel, '{}'::jsonb)
                              || COALESCE(EXCLUDED.product_intel, '{}'::jsonb),
            updated_at    = NOW()
       RETURNING (xmax = 0) AS inserted`,
      [r.barcode, r.name, r.brand, r.category, r.price, r.image_url,
       r.nutrition ? JSON.stringify(r.nutrition) : null,
       r.ingredients || null,
       JSON.stringify(r.product_intel)]);
    rows[0].inserted ? pIns++ : pUpd++;
  }
  console.log(`  products: ${pIns} inserted, ${pUpd} updated`);

  // --- 3. store_prices (store-scoped shelf price) ---
  const aisleByBarcode = new Map(plan.aisles.map((a) => [a.barcode, a.aisle]));
  let spIns = 0, spUpd = 0;
  for (const m of plan.marketPrices) {
    const { rows } = await db.query(
      `INSERT INTO store_prices (store_id, barcode, price, regular_price,
                                 aisle_number, source, unit_price, confidence)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (store_id, barcode) DO UPDATE SET
            price        = EXCLUDED.price,
            regular_price= COALESCE(EXCLUDED.regular_price, store_prices.regular_price),
            aisle_number = COALESCE(EXCLUDED.aisle_number,  store_prices.aisle_number),
            source       = EXCLUDED.source,
            unit_price   = COALESCE(EXCLUDED.unit_price,    store_prices.unit_price),
            updated_at   = NOW()
       RETURNING (xmax = 0) AS inserted`,
      [storeId, m.barcode, m.price, m.regularPrice,
       aisleByBarcode.get(m.barcode) || null, m.source, m.unitPrice, 1.0]);
    rows[0].inserted ? spIns++ : spUpd++;
  }
  console.log(`  store_prices: ${spIns} inserted, ${spUpd} updated`);

  // --- 4. market_prices through the validator (never a raw INSERT) ---
  const decisions = {};
  for (const m of plan.marketPrices) {
    const res = await writeMarketPrice({
      barcode: m.barcode,
      price: m.price,
      unitPrice: m.unitPrice ?? undefined,
      regularPrice: m.regularPrice ?? undefined,
      latitude: m.latitude,
      longitude: m.longitude,
      source: m.source,
      scannedBy: null,
    });
    decisions[res.decision] = (decisions[res.decision] || 0) + 1;
    if (res.decision === 'reject') {
      console.log(`     reject ${m.barcode}: ${res.reason}`);
    }
  }
  console.log('  market_prices via validator:',
    Object.entries(decisions).map(([k, v]) => `${k}=${v}`).join(' '));

  // --- 5. aisles ---
  let aIns = 0, adIns = 0, aErr = 0;
  for (const a of plan.aisles) {
    try {
      // The live unique key is (store_id, aisle_number, aisle_side) and
      // aisle_side is NULL for this data. Postgres treats NULLs as distinct,
      // so ON CONFLICT cannot dedupe here - look it up, then insert.
      let aisleId;
      const found = await db.query(
        `SELECT id FROM store_aisles
          WHERE store_id = $1 AND aisle_number = $2
          ORDER BY created_at ASC LIMIT 1`, [storeId, a.aisle]);
      if (found.rows.length) {
        aisleId = found.rows[0].id;
        await db.query(
          `UPDATE store_aisles SET last_verified_at = NOW(), updated_at = NOW() WHERE id = $1`,
          [aisleId]);
      } else {
        const ins = await db.query(
          `INSERT INTO store_aisles (store_id, aisle_number) VALUES ($1,$2) RETURNING id`,
          [storeId, a.aisle]);
        aisleId = ins.rows[0].id;
        aIns++;
      }
      const { rowCount } = await db.query(
        `INSERT INTO aisle_departments (aisle_id, store_id, department_name)
              VALUES ($1,$2,$3)
         ON CONFLICT (aisle_id, department_name) DO NOTHING`,
        [aisleId, storeId, a.department]);
      adIns += rowCount;
    } catch (e) { aErr++; if (aErr <= 3) console.log(`     aisle ${a.aisle}: ${e.message}`); }
  }
  console.log(`  store_aisles: ${aIns} new | aisle_departments: ${adIns} new | errors: ${aErr}`);

  console.log('\nDONE.');
  await db.pool.end();
})().catch((e) => { console.error('\nCOMMIT FAILED:', e.message); process.exit(1); });
