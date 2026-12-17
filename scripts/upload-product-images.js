#!/usr/bin/env node
// scripts/upload-product-images.js
// ============================================================
// Uploads the position-1 display image for each imported product to
// Cloudinary and writes the resulting URL to products.image_url.
//
//   node scripts/upload-product-images.js <bundle-dir>           # DRY RUN
//   node scripts/upload-product-images.js <bundle-dir> --commit  # uploads
//
// Only position 1 is uploaded. Gallery and label shots stay local - the
// bundle notes are explicit: "Keep label shots private for extraction."
//
// IDEMPOTENT: public_id is derived from the barcode, so re-running
// overwrites the same asset instead of creating duplicates. Products that
// already have an image_url are skipped unless --force is given.
//
// Needs in .env:
//   CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET
// (the same three the API already uses; copy them from
//  Render -> smart-cart-api -> Environment)
// ============================================================

require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production'; // Render DB needs SSL

const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const BUNDLE = argv.find((a) => !a.startsWith('--'));
const COMMIT = argv.includes('--commit');
const FORCE = argv.includes('--force');

if (!BUNDLE || !fs.existsSync(BUNDLE)) {
  console.error('usage: node scripts/upload-product-images.js <bundle-dir> [--commit] [--force]');
  process.exit(2);
}

const jsonlName = fs.readdirSync(BUNDLE).find((n) => n.endsWith('Products.jsonl'));
const products = fs.readFileSync(path.join(BUNDLE, jsonlName), 'utf8')
  .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

// barcode comes from the price CSV so it matches exactly what was imported
const pricesName = fs.readdirSync(BUNDLE).find((n) => n.endsWith('Store_Prices.csv'));
const priceText = fs.readFileSync(path.join(BUNDLE, pricesName), 'utf8').replace(/^﻿/, '');
const priceLines = priceText.split(/\r?\n/).filter(Boolean);
const ph = priceLines.shift().split(',');
const iItem = ph.indexOf('item_id'), iBar = ph.indexOf('barcode'), iAlc = ph.indexOf('is_alcoholic');
const barcodeByItem = new Map();
const alcoholic = new Set();
for (const line of priceLines) {
  const c = line.split(',');           // these columns never contain commas
  barcodeByItem.set(c[iItem], c[iBar]);
  if (iAlc >= 0 && /^(1|true|yes)$/i.test((c[iAlc] || '').trim())) alcoholic.add(c[iItem]);
}

const plan = [];
const problems = [];
for (const p of products) {
  if (alcoholic.has(p.item_id)) continue;            // quarantined; never uploaded
  const barcode = barcodeByItem.get(p.item_id) || `WMT-${p.item_id}`;
  const display = (p.images || []).find((im) => Number(im.position) === 1);
  if (!display) { problems.push(`${barcode}: no position-1 image`); continue; }
  const abs = path.join(BUNDLE, display.local_path.replace(/\//g, path.sep));
  if (!fs.existsSync(abs)) { problems.push(`${barcode}: file missing ${display.local_path}`); continue; }
  plan.push({
    barcode, abs,
    publicId: `smartcart/products/${barcode}`,
    bytes: fs.statSync(abs).size,
    dims: `${display.width}x${display.height}`,
    name: p.product_name,
  });
}

console.log('='.repeat(68));
console.log(`IMAGES  ${path.basename(BUNDLE)}`);
console.log(`MODE    ${COMMIT ? '*** COMMIT (uploads + writes image_url) ***' : 'DRY RUN'}`);
console.log('='.repeat(68));
console.log(`  to upload: ${plan.length}`);
console.log(`  total bytes: ${plan.reduce((a, b) => a + b.bytes, 0).toLocaleString()}`);
console.log(`  skipped (alcoholic/quarantined): ${alcoholic.size}`);
if (problems.length) { console.log(`  PROBLEMS: ${problems.length}`); problems.slice(0, 5).forEach((x) => console.log('    -', x)); }
plan.slice(0, 3).forEach((r) => console.log(`    ${r.publicId}  ${r.dims}  ${r.name.slice(0, 44)}`));

if (!COMMIT) {
  console.log('\nDRY RUN - nothing uploaded. Re-run with --commit.');
  process.exit(0);
}

for (const v of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
  if (!process.env[v]) { console.error(`\nmissing ${v} in .env`); process.exit(2); }
}

const cloudinary = require('cloudinary').v2;
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});
const db = require('../src/models/db');

(async () => {
  let up = 0, set = 0, skip = 0, fail = 0;
  for (const r of plan) {
    if (!FORCE) {
      const { rows } = await db.query(
        `SELECT image_url FROM products WHERE barcode = $1`, [r.barcode]);
      if (rows.length && rows[0].image_url) { skip++; continue; }
    }
    try {
      const res = await cloudinary.uploader.upload(r.abs, {
        public_id: r.publicId,
        overwrite: true,
        invalidate: true,
        resource_type: 'image',
        tags: ['smartcart', 'walmart_listing', 'store_100'],
      });
      up++;
      const { rowCount } = await db.query(
        `UPDATE products SET image_url = $2, updated_at = NOW() WHERE barcode = $1`,
        [r.barcode, res.secure_url]);
      set += rowCount;
      // also record the hosted URL against the image row itself, so
      // product_images knows which assets are published vs local-only
      await db.query(
        `UPDATE product_images SET url = $2, updated_at = NOW()
          WHERE barcode = $1 AND position = 1`,
        [r.barcode, res.secure_url]);
      if (up <= 2) console.log(`    ${r.barcode} -> ${res.secure_url}`);
    } catch (e) {
      fail++;
      if (fail <= 5) console.log(`    FAIL ${r.barcode}: ${e.message}`);
    }
  }
  console.log(`\n  uploaded ${up} | image_url set ${set} | already had one ${skip} | failed ${fail}`);
  await db.pool.end();
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
