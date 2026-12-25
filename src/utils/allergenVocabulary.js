// src/utils/allergenVocabulary.js
// ============================================================
// ONE SET OF WORDS FOR ALLERGENS, SHARED BY EVERYTHING.
//
// THE BUG THIS EXISTS TO FIX.
// The app had two vocabularies that never agreed. Settings offered the
// shopper 'milk', 'nuts' and 'sulfites'; products carried 'dairy',
// 'tree nuts' and nothing for sulfites. The household match in
// allergenOverrideService is an exact string join:
//
//     JOIN hh ON pa.a = hh.a
//
// so 'milk' never met 'dairy' and 'nuts' never met 'tree nuts'. A shopper
// who declared a milk allergy was warned about nothing. The two commonest
// allergens in the United States were the two that could not match.
//
// Every read and write of an allergen name now passes through canonical()
// so the two sides cannot drift apart again.
//
// THE NINE. FDA's major allergens under FALCPA, plus sesame, which the
// FASTER Act added effective January 2023. These names are the ones
// already in products.allergens, so the existing data stays valid - the
// mapping below bends the INPUTS to fit the data, not the other way
// round, because rewriting stored labels is the riskier direction.
// ============================================================

/** The canonical nine. Anything not in here is not an allergen label. */
const ALLERGENS = Object.freeze([
  'dairy',
  'eggs',
  'fish',
  'shellfish',
  'tree nuts',
  'peanuts',
  'wheat',
  'soy',
  'sesame',
]);

/**
 * Everything we accept as meaning one of the nine.
 *
 * Includes what Settings used to offer ('milk', 'nuts'), what Open Food
 * Facts returns ('crustaceans', 'gluten', 'soya'), and the plain variants
 * people type. Keys are compared after normalisation, so spacing,
 * hyphenation and case do not need their own entries.
 */
const SYNONYMS = Object.freeze({
  // dairy
  milk: 'dairy', lactose: 'dairy', dairy: 'dairy', 'cow milk': 'dairy',
  'milk products': 'dairy', casein: 'dairy', whey: 'dairy', butter: 'dairy',
  cheese: 'dairy', cream: 'dairy', yogurt: 'dairy', yoghurt: 'dairy',

  // eggs
  egg: 'eggs', eggs: 'eggs', albumin: 'eggs', albumen: 'eggs', ovalbumin: 'eggs',

  // fish
  fish: 'fish', anchovy: 'fish', anchovies: 'fish', salmon: 'fish',
  tuna: 'fish', cod: 'fish', tilapia: 'fish', pollock: 'fish', sardine: 'fish',
  sardines: 'fish',

  // shellfish (FDA's category is crustacean shellfish)
  shellfish: 'shellfish', crustacean: 'shellfish', crustaceans: 'shellfish',
  'crustacean shellfish': 'shellfish', shrimp: 'shellfish', prawn: 'shellfish',
  prawns: 'shellfish', crab: 'shellfish', lobster: 'shellfish',
  crayfish: 'shellfish', langoustine: 'shellfish',

  // tree nuts - 'nuts' lands here because that is what Settings offered and
  // what a shopper picking it means; peanuts have their own entry below.
  nuts: 'tree nuts', 'tree nuts': 'tree nuts', 'tree nut': 'tree nuts',
  treenuts: 'tree nuts', almond: 'tree nuts', almonds: 'tree nuts',
  cashew: 'tree nuts', cashews: 'tree nuts', walnut: 'tree nuts',
  walnuts: 'tree nuts', pecan: 'tree nuts', pecans: 'tree nuts',
  pistachio: 'tree nuts', pistachios: 'tree nuts', hazelnut: 'tree nuts',
  hazelnuts: 'tree nuts', filbert: 'tree nuts', filberts: 'tree nuts',
  'macadamia nut': 'tree nuts', 'macadamia nuts': 'tree nuts',
  macadamia: 'tree nuts', 'brazil nut': 'tree nuts', 'brazil nuts': 'tree nuts',
  'pine nut': 'tree nuts', 'pine nuts': 'tree nuts', pignoli: 'tree nuts',
  chestnut: 'tree nuts', chestnuts: 'tree nuts',

  // peanuts - a legume, NOT a tree nut, and a separate FDA allergen.
  peanut: 'peanuts', peanuts: 'peanuts', groundnut: 'peanuts',
  groundnuts: 'peanuts', arachis: 'peanuts',

  // wheat - gluten maps here because that is how products.allergens was
  // already populated from Open Food Facts. Not strictly the same thing:
  // barley and rye contain gluten and are not wheat. See GLUTEN_NOT_WHEAT.
  wheat: 'wheat', gluten: 'wheat', spelt: 'wheat', durum: 'wheat',
  semolina: 'wheat', farro: 'wheat', kamut: 'wheat', einkorn: 'wheat',

  // soy
  soy: 'soy', soya: 'soy', soybean: 'soy', soybeans: 'soy', edamame: 'soy',
  tofu: 'soy', 'soy beans': 'soy',

  // sesame
  sesame: 'sesame', 'sesame seed': 'sesame', 'sesame seeds': 'sesame',
  tahini: 'sesame', benne: 'sesame',
});

/**
 * Names the shopper may legitimately care about that are NOT among the
 * nine, with where the app actually handles them.
 *
 * 'sulfites' was offered in Settings and could never match, because
 * sulfites are a preservative, not one of FDA's allergens - they live in
 * the additive dictionary and surface through the additive screen. Saying
 * so is better than silently dropping the selection, which is what used
 * to happen.
 */
const HANDLED_ELSEWHERE = Object.freeze({
  sulfites: 'additive', sulphites: 'additive', 'sulfur dioxide': 'additive',
  msg: 'additive', 'monosodium glutamate': 'additive',
  'red 40': 'additive', 'yellow 5': 'additive', carmine: 'additive',
  gelatin: 'dietary', pork: 'dietary', beef: 'dietary', alcohol: 'dietary',
  corn: 'dietary', nightshades: 'dietary',
});

/** Same normalisation the additive screener uses, so the two agree. */
function norm(text) {
  return String(text === null || text === undefined ? '' : text)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * One allergen name reduced to its canonical form, or null.
 *
 * Returns null for anything that is not one of the nine - including the
 * things handled elsewhere. Null means "not an allergen label", never
 * "no allergen", and callers must not treat it as a negative finding.
 */
function canonical(name) {
  const key = norm(name);
  if (!key) return null;
  if (SYNONYMS[key]) return SYNONYMS[key];
  // Tolerate a trailing plural the synonym table does not spell out.
  if (key.endsWith('s') && SYNONYMS[key.slice(0, -1)]) return SYNONYMS[key.slice(0, -1)];
  return null;
}

/**
 * A list of names canonicalised, de-duplicated, and ordered as ALLERGENS
 * is - so two products with the same allergens always render identically
 * rather than in whatever order their panels happened to list them.
 */
function canonicalList(names) {
  const found = new Set();
  for (const n of names || []) {
    const c = canonical(n);
    if (c) found.add(c);
  }
  return ALLERGENS.filter((a) => found.has(a));
}

/**
 * What the app does with a name that is not one of the nine:
 * 'additive' | 'dietary' | null (we do not handle it at all).
 */
function handledElsewhere(name) {
  return HANDLED_ELSEWHERE[norm(name)] || null;
}

module.exports = {
  ALLERGENS,
  SYNONYMS,
  HANDLED_ELSEWHERE,
  canonical,
  canonicalList,
  handledElsewhere,
  norm,
};
