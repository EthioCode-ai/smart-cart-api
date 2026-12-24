// src/utils/additiveScreen.js
// ============================================================
// SCREENING A LABEL FOR ADDITIVES, PRESERVATIVES AND GMO WORDING.
//
// A direct port of the screen.py shipped with the December 2026 dictionary,
// kept faithful on purpose: the Python has its own assertions, they are
// reproduced in the test file beside this one, and any drift between the two
// would silently change what a shopper is told about their food.
//
// WHAT A MATCH IS, AND WHAT IT IS NOT
// Quoting the dictionary's own README, because it governs every decision
// here: "This is a selected, expandable watchlist. No universal list
// classifies every use as healthy or unhealthy. A hit identifies label
// wording for review." And, load-bearing: "Do not sum hits into a health
// score", "inventory is neutral - exclude from health alerts", and "Unknown
// includes all unreviewed packages. Do not convert unknown to false."
//
// So this file returns matches with the TIER the dictionary assigned, and
// never a count, a grade or a verdict. Of the 30 matches in the Walmart
// trial, 24 are `inventory` - citric acid in cottage cheese, guar gum in
// cream cheese. Alerting on those would be telling a shopper their milk is a
// problem, and it would be our invention, not the data's.
//
// WHY STATEMENTS MUST MATCH WHOLE
// A GMO claim is only read from a COMPLETE product-level statement, matched
// in full, never as a substring. "No bioengineered food ingredients" contains
// "bioengineered food", and reading that as a disclosure would invert the
// label's meaning. Substring matching is right for an ingredient list and
// catastrophic for a claim.
// ============================================================

/** Lowercase, punctuation to single spaces. Mirrors screen.py norm(). */
function norm(text) {
  return String(text === null || text === undefined ? '' : text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Every dictionary row whose wording appears in the text, one alias per row.
 *
 * Aliases are tried LONGEST FIRST and the row stops at its first hit, so
 * "Red 40 Lake" and "Red 40" in one panel are one Red 40 finding rather than
 * two. The padding with spaces is what keeps E250 from matching E2500.
 *
 * @param {string} text
 * @param {Array<{terms:string}>} rows  pipe-separated `terms`
 */
function hits(text, rows) {
  const padded = ` ${norm(text)} `;
  const out = [];
  for (const row of rows || []) {
    let subject = padded;
    // Two carve-outs the dictionary ships, both to stop a true-but-wrong
    // match: a sweet potato is not the bioengineered potato, and indigo
    // carmine is Blue 2 rather than the insect-derived colour carmine.
    if (row.food === 'Potato') subject = subject.replace(/\bsweet potatoes?\b/g, ' ');
    else if (row.id === 'carmine') subject = subject.split(' indigo carmine ').join(' ');

    const aliases = String(row.terms || '').split('|')
      .filter(Boolean)
      .sort((a, b) => b.length - a.length);
    for (const alias of aliases) {
      if (subject.includes(` ${norm(alias)} `)) { out.push({ row, alias }); break; }
    }
  }
  return out;
}

/**
 * Screen one product.
 *
 * @param {object} input
 *   ingredients      the ingredient panel as text
 *   statements       COMPLETE product-level claims, one per entry. Never the
 *                    whole panel, and never a single ingredient's own
 *                    certification - "organic oats" is not a USDA Organic
 *                    product.
 *   verifiedSymbol   a reviewed BE symbol: be_disclosed | derived_disclosed
 *   beLinkPending    an unresolved electronic-disclosure link
 * @param {object} dict  { additives, crops, claims } - the dictionary rows
 */
function screenLabel(input, dict) {
  const {
    ingredients = '', statements = [], verifiedSymbol = null, beLinkPending = false,
  } = input || {};
  const { additives = [], crops = [], claims = [] } = dict || {};

  const flags = new Set();
  for (const line of statements) {
    const t = norm(line);
    // WHOLE statement equals the claim. See the note at the top of the file.
    for (const { row, alias } of hits(t, claims)) {
      if (t === norm(alias)) flags.add(row.signal);
    }
  }
  if (verifiedSymbol) {
    if (verifiedSymbol !== 'be_disclosed' && verifiedSymbol !== 'derived_disclosed') {
      throw new Error(`verifiedSymbol must be be_disclosed or derived_disclosed, got ${verifiedSymbol}`);
    }
    flags.add(verifiedSymbol);
  }
  if (beLinkPending) flags.add('link_pending');

  const POSITIVE = ['be_disclosed', 'derived_disclosed', 'gmo_claim'];
  const NEGATIVE = ['non_gmo_claim', 'verification_mark', 'organic_mark'];
  const hasPos = POSITIVE.some((k) => flags.has(k));
  const hasNeg = NEGATIVE.some((k) => flags.has(k));
  const ORDER = [
    'be_disclosed', 'derived_disclosed', 'gmo_claim', 'link_pending',
    'verification_mark', 'non_gmo_claim', 'organic_mark',
  ];
  const status = (hasPos && hasNeg)
    ? 'review_conflict'
    : (ORDER.find((k) => flags.has(k)) || 'unknown');

  return {
    status,
    signals: [...flags].sort(),
    // POSSIBLE sources only. Corn syrup cannot establish GMO status, which is
    // why these never move `status` off unknown on their own.
    sourceClues: hits(ingredients, crops).map(({ row }) => row.food),
    matches: hits(ingredients, additives).map(({ row, alias }) => ({
      id: row.id,
      alias,
      screen: row.screen,
    })),
  };
}

// ── WHICH TIERS A SHOPPER IS TOLD ABOUT ──────────────────────
// Agreed with Avi 2026-12-23. An agency acting on an additive is a fact about
// the additive and alerts by default. A personal need is a fact about the
// PERSON: someone with phenylketonuria wants aspartame flagged and nobody
// else does, so those are opt-in exactly like allergens. `inventory` never
// alerts, because the dictionary says so in as many words.
const AGENCY_TIERS = ['regulatory', 'transition', 'assessment', 'policy', 'curing', 'context'];
const PERSONAL_TIERS = ['pku', 'sensitivity', 'renal_context', 'tolerance'];
const NEUTRAL_TIERS = ['inventory'];

/** Does this tier alert, for these settings? */
function tierAlerts(screen, { additiveAlerts = false, needs = [] } = {}) {
  if (NEUTRAL_TIERS.includes(screen)) return false;
  if (AGENCY_TIERS.includes(screen)) return !!additiveAlerts;
  if (PERSONAL_TIERS.includes(screen)) return (needs || []).includes(screen);
  return false;
}

module.exports = {
  norm, hits, screenLabel, tierAlerts,
  AGENCY_TIERS, PERSONAL_TIERS, NEUTRAL_TIERS,
};
