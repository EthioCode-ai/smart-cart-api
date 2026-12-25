// src/services/screeningService.js
// ============================================================
// WHAT A SHOPPER GETS TOLD ABOUT WHAT IS IN THEIR FOOD.
//
// Takes barcodes and a person's settings; returns findings they asked for,
// each with the label's own wording and the agency page behind it.
//
// THREE RULES, ALL FROM THE DICTIONARY'S README, ALL ENFORCED HERE:
//
// 1. `inventory` never alerts. 51 of the 104 entries are neutral and 44 of
//    the 57 findings in the catalogue are too. A shopper told the citric acid
//    in their cottage cheese is a problem stops believing the next warning,
//    and that next warning might be the one about sodium nitrite.
//
// 2. Nothing is summed. No count, no grade, no score. A finding is a piece of
//    label wording to look at, and three of them is not three times worse
//    than one.
//
// 3. Unknown is not clean. `screenStatus` comes back on every item so the app
//    can show "nobody has read this label" as its own state. 1326 of 1361
//    products are unread; if that looked the same as "read, nothing found",
//    switching the alerts on would be actively misleading.
//
// ALLERGENS RIDE THE SAME PATH. There was no warn-on-add anywhere in this
// codebase - allergens were a list in Settings and a chip on a product page,
// and nothing ever compared the two. Both are compared here.
// ============================================================
const { query } = require('../models/db');
const { tierAlerts, AGENCY_TIERS, PERSONAL_TIERS } = require('../utils/additiveScreen');
// One vocabulary for allergen names, shared with the screener, the
// catalogue and allergenOverrideService.
const { canonicalList } = require('../utils/allergenVocabulary');

/** A person's screening preferences, with safe defaults for a new account. */
async function settingsFor(userId) {
  const r = await query(
    `SELECT additive_alerts, additive_needs, gmo_alerts, allergens
       FROM user_settings WHERE user_id = $1`,
    [userId],
  );
  const s = r.rows[0] || {};
  return {
    // Default FALSE. An alert about someone's food is not ours to switch on.
    additiveAlerts: s.additive_alerts === true,
    needs: Array.isArray(s.additive_needs) ? s.additive_needs : [],
    gmoAlerts: s.gmo_alerts === true,
    allergens: Array.isArray(s.allergens) ? s.allergens : [],
  };
}

/**
 * Findings for a set of barcodes, filtered to what this person asked for.
 *
 * @returns Map barcode -> {
 *   screenStatus 'read'|'unread',  additives [...],  allergens [...],
 *   gmo { status, clues } | null
 * }
 */
async function screenBarcodes(barcodes, settings) {
  const codes = [...new Set((barcodes || []).filter((b) => typeof b === 'string' && b.trim()))];
  const out = new Map();
  if (!codes.length) return out;

  // Age-restricted rows are filtered, like every other user-facing read of
  // this table. The guard audit caught this file for not carrying it, and it
  // was right to: a new path that reads products and quietly skips the guard
  // is audited by nothing.
  //
  // The consequence is real and accepted. A wine on somebody's list carries a
  // sulfites finding that they will not now be shown, because for every
  // user-facing purpose these rows do not exist. The guard falls through to
  // the 'unread' default rather than returning nothing, so the caller always
  // gets a shape it can render.
  const products = await query(
    `SELECT barcode, additive_screen_status, allergens, gmo_status, gmo_source_clues
       FROM products WHERE barcode = ANY($1) AND is_age_restricted = FALSE`,
    [codes],
  );

  // Joined to the dictionary so every finding carries the agency page that
  // put it on the list. A warning without a reason is just an accusation.
  const findings = await query(
    `SELECT pa.barcode, pa.matched_alias, pa.screen, pa.review,
            a.id AS additive_id, a.name, a.role, a.note, a.source
       FROM product_additives pa
       JOIN additives a ON a.id = pa.additive_id
      WHERE pa.barcode = ANY($1)
        AND EXISTS (
          SELECT 1 FROM products p
           WHERE p.barcode = pa.barcode AND p.is_age_restricted = FALSE
        )`,
    [codes],
  );

  // THE SAME VOCABULARY BUG, IN THE PATH THAT ACTUALLY WARNS PEOPLE.
  //
  // This was a plain lowercase string comparison, so the shopper's 'milk'
  // never met the catalogue's 'dairy' and 'nuts' never met 'tree nuts' -
  // the add-to-list warning simply did not fire for the two commonest
  // allergens in the United States. The matching join in
  // allergenOverrideService had the identical fault; that one was only
  // bookkeeping, this one is the warning itself.
  //
  // Both sides go through the one canonical vocabulary now.
  const wanted = new Set(canonicalList(settings.allergens || []));

  for (const p of products.rows) {
    const mine = findings.rows
      .filter((f) => f.barcode === p.barcode && tierAlerts(f.screen, settings))
      .map((f) => ({
        additiveId: f.additive_id,
        name: f.name,
        // The label's own words. "yellow prussiate of soda" is what the salt
        // package says; sodium_ferrocyanide is what we call it.
        matched: f.matched_alias,
        screen: f.screen,
        role: f.role || null,
        note: f.note || null,
        source: f.source,
        // Still provisional until somebody checks the panel itself.
        review: f.review,
      }));

    // Report the CATALOGUE's wording, canonicalised, so the chip a shopper
    // sees matches the label vocabulary rather than whatever they typed.
    const allergenHits = wanted.size
      ? canonicalList(p.allergens || []).filter((a) => wanted.has(a))
      : [];

    // Only when asked for, and only when there is something to say. USDA
    // treats a disclosure as sourcing information, so this is never phrased
    // or grouped as a safety finding.
    const gmo = (settings.gmoAlerts && p.gmo_status && p.gmo_status !== 'unknown')
      ? { status: p.gmo_status, clues: p.gmo_source_clues || [] }
      : null;

    out.set(p.barcode, {
      screenStatus: p.additive_screen_status || 'unread',
      additives: mine,
      allergens: allergenHits,
      gmo,
    });
  }

  // A barcode we hold no product for is unread, not clean.
  for (const c of codes) {
    if (!out.has(c)) {
      out.set(c, { screenStatus: 'unread', additives: [], allergens: [], gmo: null });
    }
  }
  return out;
}

/** Does this result have anything to say to the shopper? */
const hasAlert = (r) => !!r && (r.additives.length > 0 || r.allergens.length > 0 || !!r.gmo);

/**
 * One item's alert, ready to show. Null when there is nothing to say -
 * including when the label has not been read, which is reported through
 * `screenStatus` rather than dressed up as a warning.
 */
async function alertForBarcode(barcode, userId) {
  if (!barcode) return null;
  const settings = await settingsFor(userId);
  if (!settings.additiveAlerts && !settings.needs.length
      && !settings.gmoAlerts && !settings.allergens.length) {
    // Nothing switched on: do no work and say nothing.
    return null;
  }
  const map = await screenBarcodes([barcode], settings);
  const r = map.get(barcode);
  if (!r) return null;
  return { barcode, ...r, alert: hasAlert(r) };
}

module.exports = {
  settingsFor, screenBarcodes, alertForBarcode, hasAlert,
  AGENCY_TIERS, PERSONAL_TIERS,
};
