#!/usr/bin/env node
// scripts/merge-scan-keys.js
// ============================================================
// Re-keys products whose barcode is not a barcode, and merges the duplicates
// that defect created.
//
//   node scripts/merge-scan-keys.js            # DRY RUN
//   node scripts/merge-scan-keys.js --commit   # rewrites keys
//
// Walmart shelf tags print a QR short-link beside the price. The vision OCR
// returned it as the "upc" and batch-price accepted it, so the link became
// the product's primary key. Every photo of a tag produced a new token, so
// one product became many: "AB SPAGHETTI 24OZ" is five products at $1.98,
// $1.33, $2.98, $3.32 and $2.12 instead of one with five observations.
//
// src/utils/barcodeKey.js now stops new ones arriving. This fixes the rows
// already there, so a future scan of one of these products lands on its
// existing row instead of starting another.
//
// Every unusable key is rewritten, not only the duplicated ones: a product
// left under a link would be re-fragmented the next time it is scanned,
// because the new code derives SCAN-<hash> and would not find it.
//
// Canonical key per group:
//   - a genuine barcode if any sibling with the same name has one
//   - otherwise SCAN-<16 hex of sha256(normalised name)>
//
// Backs every affected row up to a timestamped JSON file first. One
// transaction. Refuses to run if a group mixes age-restricted with
// unrestricted rows without carrying the flag forward.
// ============================================================

require('dotenv').config();
if (!process.env.NODE_ENV) process.env.NODE_ENV = 'production';

const fs = require('fs');
const path = require('path');
const { isUsableBarcode, deriveScanKey } = require('../src/utils/barcodeKey');

const COMMIT = process.argv.includes('--commit');
const db = require('../src/models/db');
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const BACKUP = path.join('C:/Users/abiys/Downloads', `smartcart-merge-keys-${stamp}.json`);

const pad = (s, n) => String(s).padEnd(n);

(async () => {
  console.log('='.repeat(72));
  console.log(`MERGE SCAN KEYS   ${COMMIT ? '*** COMMIT ***' : 'DRY RUN'}`);
  console.log('='.repeat(72));

  const all = (await db.query(`SELECT * FROM products`)).rows;
  const unusable = all.filter((p) => !isUsableBarcode(p.barcode));
  console.log(`  catalogue            : ${all.length}`);
  console.log(`  unusable keys        : ${unusable.length}`);

  // Group EVERY product by its name-key so a usable sibling can be found.
  const byKey = new Map();
  all.forEach((p) => {
    const k = deriveScanKey(p.name);
    if (!k) return;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(p);
  });

  const noName = unusable.filter((p) => !deriveScanKey(p.name));
  if (noName.length) {
    console.log(`\n  LEFT ALONE - no name to key from: ${noName.length}`);
    noName.forEach((p) => console.log(`      ${p.barcode}  "${p.name}"`));
  }

  // Build the plan: for each name-key holding at least one unusable row.
  //
  // Rows that ALREADY have a usable barcode are never touched - not re-keyed,
  // not deleted. They are real identities and merging them would conflate
  // genuinely different products. "Rao's Marinara Sauce 32 oz" carries two
  // real barcodes (074747417405 and 747479000018); those are two products
  // that happen to share a name, not one product recorded twice.
  const plan = [];
  const ambiguous = [];
  for (const [nameKey, members] of byKey) {
    const unusableMembers = members.filter((p) => !isUsableBarcode(p.barcode));
    if (!unusableMembers.length) continue;

    const usableSiblings = members.filter((p) => isUsableBarcode(p.barcode));

    let canonicalKey;
    let adopted = false;
    if (usableSiblings.length === 1) {
      // Exactly one real barcode for this name: the scans belong to it.
      canonicalKey = usableSiblings[0].barcode;
      adopted = true;
    } else {
      // Zero, or several and therefore undecidable. Key by name; guessing
      // which of two real products a nameless scan belongs to would invent
      // an identity.
      canonicalKey = nameKey;
      if (usableSiblings.length > 1) {
        ambiguous.push({ name: members[0].name, codes: usableSiblings.map((p) => p.barcode) });
      }
    }

    // Only the unusable rows participate. The richest of them survives when
    // there is no real barcode to adopt.
    const sorted = [...unusableMembers].sort((a, b) =>
      new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at));
    const survivor = adopted ? usableSiblings[0] : sorted[0];
    const toRemove = unusableMembers.filter((p) => p.barcode !== canonicalKey);

    plan.push({
      canonicalKey,
      nameKey,
      adopted,
      name: survivor.name,
      survivor,
      losers: adopted ? unusableMembers : toRemove.filter((p) => p !== survivor),
      // If ANY member is age-restricted the merged row must stay restricted,
      // or suppressed wine reappears under a new key.
      ageRestricted: members.some((p) => p.is_age_restricted === true),
      members: unusableMembers,
      untouchedSiblings: usableSiblings.length > 1 ? usableSiblings : [],
    });
  }

  if (ambiguous.length) {
    console.log(`\n  AMBIGUOUS - several real barcodes share a name, so the unusable`);
    console.log(`  rows get a name key rather than being assigned to one of them:`);
    ambiguous.forEach((a) => console.log(`      "${String(a.name).slice(0, 44)}"  ${a.codes.join(', ')}`));
  }

  const merges = plan.filter((g) => g.members.length > 1 || g.adopted);

  console.log(`\n  groups touched       : ${plan.length}`);
  console.log(`  rows removed by merge: ${plan.reduce((a, g) => a + g.losers.length, 0)}`);
  console.log(`  groups adopting a real barcode: ${plan.filter((g) => g.adopted).length}`);
  console.log(`  age-restricted groups: ${plan.filter((g) => g.ageRestricted).length}`);


  const net = all.length - plan.reduce((a, g) => a + g.losers.length, 0);
  console.log(`  catalogue after      : ${all.length} -> ${net}`);

  console.log(`\n  biggest merges:`);
  plan.filter((g) => g.losers.length).sort((a, b) => b.losers.length - a.losers.length).slice(0, 12).forEach((g) =>
    console.log(`    ${g.members.length} unusable -> ${pad(g.canonicalKey.slice(0, 22), 24)}${g.adopted ? ' [real UPC] ' : ' '}"${String(g.name).slice(0, 40)}"${g.ageRestricted ? ' [age-restricted]' : ''}`));

  // Everything whose barcode changes, for the dependent-row updates.
  const remap = [];
  plan.forEach((g) => {
    g.members.forEach((m) => {
      if (m.barcode !== g.canonicalKey) remap.push({ from: m.barcode, to: g.canonicalKey, isLoser: m !== g.survivor });
    });
  });
  console.log(`\n  barcodes to remap    : ${remap.length}`);

  const fromCodes = remap.map((r) => r.from);
  const dep = {};
  for (const [tbl, col] of [['store_prices', 'barcode'], ['market_prices', 'barcode'],
    ['list_items', 'barcode'], ['product_images', 'barcode'], ['product_listings', 'barcode']]) {
    try {
      const r = await db.query(`SELECT COUNT(*)::int AS n FROM ${tbl} WHERE ${col} = ANY($1::text[])`, [fromCodes]);
      dep[tbl] = r.rows[0].n;
    } catch (e) {
      if (e.code === '42P01') { dep[tbl] = 'table absent'; continue; }
      throw e;
    }
  }
  console.log('  dependent rows to re-point:');
  Object.entries(dep).forEach(([t, n]) => console.log(`      ${pad(t, 18)} ${n}`));

  // Where a merge would put two price rows on the same (store, product),
  // only the most recent can survive the unique key.
  const conflicts = await db.query(`
    SELECT store_id, COUNT(*)::int AS n FROM store_prices
     WHERE barcode = ANY($1::text[]) GROUP BY store_id HAVING COUNT(*) > 1`, [fromCodes]);
  console.log(`  (store, group) price collisions: ${conflicts.rows.length} - most recent wins, older dropped`);

  const backup = {
    generated_at: new Date().toISOString(),
    note: 'Products re-keyed off Walmart shelf-tag short-links onto SCAN- name keys.',
    plan: plan.map((g) => ({
      canonicalKey: g.canonicalKey, name: g.name, ageRestricted: g.ageRestricted,
      members: g.members.map((m) => ({ barcode: m.barcode, price: m.price, category: m.category })),
    })),
    products: unusable,
    store_prices: (await db.query(`SELECT * FROM store_prices WHERE barcode = ANY($1::text[])`, [fromCodes])).rows,
    market_prices: (await db.query(`SELECT * FROM market_prices WHERE barcode = ANY($1::text[])`, [fromCodes])).rows,
    list_items: (await db.query(`SELECT * FROM list_items WHERE barcode = ANY($1::text[])`, [fromCodes])).rows,
  };
  fs.writeFileSync(BACKUP, JSON.stringify(backup, null, 2), 'utf8');
  console.log(`\n  backup written to:\n    ${BACKUP}`);

  if (!COMMIT) {
    console.log('\nDRY RUN - nothing written. Re-run with --commit.');
    await db.pool.end();
    return;
  }

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    let created = 0, repointed = { sp: 0, mp: 0, li: 0, img: 0, lst: 0 }, dropped = 0, removed = 0;

    for (const g of plan) {
      const s = g.survivor;

      // 1. Make sure the canonical product row exists and is the richest one.
      if (g.canonicalKey !== s.barcode) {
        const ins = await client.query(
          `INSERT INTO products
             (barcode, name, brand, category, price, image_url, nutrition, ingredients,
              allergens, dietary_tags, product_intel, department, subcategory, product_type,
              taxonomy_source, unit_price, unit_price_uom, is_age_restricted, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW())
           ON CONFLICT (barcode) DO UPDATE SET
             name = COALESCE(products.name, EXCLUDED.name),
             is_age_restricted = products.is_age_restricted OR EXCLUDED.is_age_restricted,
             updated_at = NOW()`,
          [g.canonicalKey, s.name, s.brand, s.category, s.price, s.image_url, s.nutrition,
            s.ingredients, s.allergens, s.dietary_tags, s.product_intel, s.department,
            s.subcategory, s.product_type, s.taxonomy_source, s.unit_price, s.unit_price_uom,
            g.ageRestricted, s.created_at]);
        created += ins.rowCount;
      } else if (g.ageRestricted) {
        await client.query(
          `UPDATE products SET is_age_restricted = TRUE WHERE barcode = $1`, [g.canonicalKey]);
      }

      const oldCodes = g.members.map((m) => m.barcode).filter((b) => b !== g.canonicalKey);
      if (!oldCodes.length) continue;

      // 2. store_prices: unique on (store_id, barcode). Keep the most recent
      //    observation per store; an older duplicate cannot survive the key.
      const spRows = (await client.query(
        `SELECT id, store_id, updated_at FROM store_prices
          WHERE barcode = ANY($1::text[]) ORDER BY store_id, updated_at DESC NULLS LAST`,
        [oldCodes])).rows;
      const keepByStore = new Map();
      for (const r of spRows) {
        if (keepByStore.has(r.store_id)) {
          await client.query(`DELETE FROM store_prices WHERE id = $1`, [r.id]);
          dropped++;
        } else {
          keepByStore.set(r.store_id, r.id);
        }
      }
      for (const id of keepByStore.values()) {
        // The canonical key may already hold a row for this store.
        const existing = await client.query(
          `SELECT sp.id FROM store_prices sp
            WHERE sp.barcode = $1 AND sp.store_id = (SELECT store_id FROM store_prices WHERE id = $2)`,
          [g.canonicalKey, id]);
        if (existing.rows.length) {
          await client.query(`DELETE FROM store_prices WHERE id = $1`, [id]);
          dropped++;
        } else {
          const r = await client.query(
            `UPDATE store_prices SET barcode = $1 WHERE id = $2`, [g.canonicalKey, id]);
          repointed.sp += r.rowCount;
        }
      }

      // 3. market_prices has no unique key beyond id, so every observation
      //    survives - which is the point: this is the price history.
      const mp = await client.query(
        `UPDATE market_prices SET barcode = $1 WHERE barcode = ANY($2::text[])`,
        [g.canonicalKey, oldCodes]);
      repointed.mp += mp.rowCount;

      // 4. A shopper's list must keep pointing at a product that exists.
      const li = await client.query(
        `UPDATE list_items SET barcode = $1 WHERE barcode = ANY($2::text[])`,
        [g.canonicalKey, oldCodes]);
      repointed.li += li.rowCount;

      for (const [tbl, field] of [['product_images', 'img'], ['product_listings', 'lst']]) {
        try {
          const r = await client.query(
            `UPDATE ${tbl} SET barcode = $1 WHERE barcode = ANY($2::text[])`,
            [g.canonicalKey, oldCodes]);
          repointed[field] += r.rowCount;
        } catch (e) { if (e.code !== '42P01') throw e; }
      }

      // 5. The old rows have nothing left pointing at them.
      const del = await client.query(
        `DELETE FROM products WHERE barcode = ANY($1::text[])`, [oldCodes]);
      removed += del.rowCount;
    }

    console.log(`\n  canonical rows created : ${created}`);
    console.log(`  store_prices re-pointed: ${repointed.sp}  (dropped as duplicate: ${dropped})`);
    console.log(`  market_prices re-pointed: ${repointed.mp}`);
    console.log(`  list_items re-pointed  : ${repointed.li}`);
    console.log(`  images / listings      : ${repointed.img} / ${repointed.lst}`);
    console.log(`  old product rows removed: ${removed}`);

    // ── Self-verify before committing ──
    const leftover = await client.query(
      `SELECT COUNT(*)::int AS n FROM products WHERE barcode ~ '(^https?:|\\.co/|\\.com|/q/)'`);
    if (leftover.rows[0].n > 0) {
      throw new Error(`${leftover.rows[0].n} product(s) still keyed by a URL`);
    }
    const orphanSp = await client.query(`
      SELECT COUNT(*)::int AS n FROM store_prices sp
       LEFT JOIN products p ON p.barcode = sp.barcode WHERE p.barcode IS NULL`);
    const orphanMp = await client.query(`
      SELECT COUNT(*)::int AS n FROM market_prices mp
       LEFT JOIN products p ON p.barcode = mp.barcode WHERE p.barcode IS NULL`);
    if (orphanSp.rows[0].n || orphanMp.rows[0].n) {
      throw new Error(`orphaned price rows: store=${orphanSp.rows[0].n} market=${orphanMp.rows[0].n}`);
    }
    const lostWine = await client.query(`
      SELECT COUNT(*)::int AS n FROM products
       WHERE is_age_restricted = FALSE
         AND name ~* '\\m(cabernet|chardonnay|pinot|shiraz|merlot)\\M'`);
    if (lostWine.rows[0].n > 0) {
      throw new Error(`${lostWine.rows[0].n} wine row(s) lost their age-restricted flag in the merge`);
    }

    await client.query('COMMIT');
    console.log('\nCOMMITTED. No product is keyed by a URL; no price row is orphaned;');
    console.log('age-restricted flags carried through the merge.');
  } catch (e) {
    await client.query('ROLLBACK');
    console.error('\nROLLED BACK:', e.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await db.pool.end();
  }
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
