// src/utils/allergenScreen.js
// ============================================================
// READING ALLERGENS OFF AN INGREDIENT PANEL.
//
// WHICH DIRECTION OF ERROR MATTERS.
// A missed additive is a nuisance. A missed allergen can put somebody in
// hospital. So every rule here is weighted towards finding too much
// rather than too little, and the one thing this module will never do is
// claim a product is CLEAR of an allergen. It reports what it found; the
// absence of a finding means "not found in this text", never "safe".
// screenAllergens returns `basis` so callers can tell the two apart, and
// nothing downstream is allowed to collapse them.
//
// THREE SOURCES, IN DESCENDING ORDER OF TRUST.
//   1. The "Contains:" statement. FDA requires it under FALCPA and it is
//      the manufacturer's own declaration, so it is authoritative for
//      what IS present.
//   2. The ingredient list itself, term by term.
//   3. "May contain" / "traces" / "shared facility" - a TRACE, which is a
//      different claim and is kept in a separate field. Folding traces in
//      with ingredients, which the Open Food Facts import does today,
//      tells a shopper that a cookie contains peanuts when the label only
//      says it was made near them.
//
// THE FALSE POSITIVES THAT MATTER, AND WHY PADDING IS NOT ENOUGH.
// The additive screener pads terms with spaces so E250 cannot match
// E2500. That is not sufficient here, because the dangerous collisions
// are whole words inside compound names:
//
//   "peanut butter"   contains the standalone word "butter"  -> not dairy
//   "cocoa butter"    same                                   -> not dairy
//   "coconut cream"   contains "cream"                       -> not dairy
//   "cream of tartar" same                                   -> not dairy
//   "non-dairy"       contains "dairy"                        -> a negation
//
// So each term carries carve-outs that are removed from the text BEFORE
// the term is looked for. "eggplant" needs no carve-out: space padding
// already stops " egg " matching " eggplant ".
//
// COCONUT IS DELIBERATELY A TREE NUT. FDA classifies it as one for
// labelling purposes. Botanically it is a drupe and most people allergic
// to tree nuts tolerate it - but we follow the regulator, because the
// shopper's "tree nuts" selection is the regulator's category, and
// erring towards a warning is the correct direction here.
// ============================================================
const { ALLERGENS, canonicalList, norm } = require('./allergenVocabulary');

// ── The terms that mean each allergen in an INGREDIENT LIST ──
//
// `not` entries are stripped from the text before `terms` are searched,
// so a compound name cannot trigger its own component.
const TERMS = Object.freeze({
  dairy: {
    terms: ['milk', 'nonfat milk', 'skim milk', 'whole milk', 'buttermilk',
      'milkfat', 'milk solids', 'butter', 'butterfat', 'cream', 'half and half',
      'cheese', 'yogurt', 'yoghurt', 'whey', 'casein', 'caseinate',
      'sodium caseinate', 'calcium caseinate', 'lactose', 'lactalbumin',
      'ghee', 'curds', 'condensed milk', 'evaporated milk', 'milk powder',
      'dry milk', 'custard', 'quark', 'kefir'],
    not: ['peanut butter', 'cocoa butter', 'shea butter', 'almond butter',
      'cashew butter', 'sunflower butter', 'apple butter', 'nut butter',
      'seed butter', 'coconut butter', 'coconut cream', 'cream of tartar',
      'creamer', 'non dairy', 'dairy free', 'milk free', 'milk thistle',
      'coconut milk', 'almond milk', 'soy milk', 'oat milk', 'rice milk',
      'cashew milk', 'hemp milk', 'pea milk', 'plant milk', 'milk chocolate flavored',
      'cream of coconut', 'creamed coconut'],
  },
  eggs: {
    terms: ['egg', 'eggs', 'egg white', 'egg whites', 'egg yolk', 'egg yolks',
      'albumin', 'albumen', 'ovalbumin', 'globulin', 'livetin', 'lysozyme',
      'mayonnaise', 'meringue', 'dried egg', 'egg powder', 'whole egg'],
    not: ['eggplant', 'egg free', 'eggless', 'egg substitute', 'egg replacer'],
  },
  fish: {
    terms: ['fish', 'anchovy', 'anchovies', 'salmon', 'tuna', 'cod', 'tilapia',
      'pollock', 'sardine', 'sardines', 'haddock', 'halibut', 'herring',
      'mackerel', 'trout', 'bass', 'catfish', 'snapper', 'fish sauce',
      'fish oil', 'worcestershire sauce', 'surimi', 'caviar', 'roe',
      'bonito', 'fish stock'],
    // Shellfish are a separate allergen; a shellfish word must not also
    // raise fish. 'fish free' is a negation.
    not: ['shellfish', 'fish free', 'cuttlefish', 'jellyfish', 'starfish'],
  },
  shellfish: {
    terms: ['shellfish', 'crustacean', 'crustaceans', 'shrimp', 'prawn',
      'prawns', 'crab', 'crabmeat', 'lobster', 'crayfish', 'crawfish',
      'langoustine', 'scampi', 'krill', 'shrimp paste'],
    not: ['shellfish free'],
  },
  'tree nuts': {
    terms: ['tree nut', 'tree nuts', 'almond', 'almonds', 'cashew', 'cashews',
      'walnut', 'walnuts', 'pecan', 'pecans', 'pistachio', 'pistachios',
      'hazelnut', 'hazelnuts', 'filbert', 'filberts', 'macadamia',
      'macadamia nut', 'macadamia nuts', 'brazil nut', 'brazil nuts',
      'pine nut', 'pine nuts', 'pignoli', 'chestnut', 'chestnuts',
      'praline', 'marzipan', 'nougat', 'gianduja', 'almond butter',
      'cashew butter', 'almond flour', 'almond milk', 'cashew milk',
      // FDA treats coconut as a tree nut for labelling. See the header.
      'coconut', 'coconut milk', 'coconut oil', 'coconut cream'],
    not: ['nutmeg', 'water chestnut', 'water chestnuts', 'nut free',
      'tree nut free', 'butternut squash', 'nutritional yeast', 'nutrition'],
  },
  peanuts: {
    // A legume. Separate FDA allergen; must never be folded into tree nuts.
    terms: ['peanut', 'peanuts', 'peanut butter', 'peanut oil', 'peanut flour',
      'groundnut', 'groundnuts', 'arachis', 'arachis oil', 'beer nuts',
      'monkey nuts', 'mandelonas'],
    not: ['peanut free'],
  },
  wheat: {
    terms: ['wheat', 'wheat flour', 'whole wheat', 'enriched wheat flour',
      'flour', 'enriched flour', 'bleached flour', 'bread flour',
      'all purpose flour', 'gluten', 'vital wheat gluten', 'semolina',
      'durum', 'durum wheat', 'spelt', 'farro', 'kamut', 'einkorn',
      'bulgur', 'couscous', 'seitan', 'farina', 'graham flour',
      'wheat starch', 'wheat bran', 'wheat germ', 'cracker meal', 'matzo',
      'matzoh'],
    // Other flours are not wheat. Each must be stripped or every
    // gluten-free product made with rice flour would be flagged.
    not: ['wheat free', 'gluten free', 'rice flour', 'corn flour',
      'almond flour', 'coconut flour', 'oat flour', 'potato flour',
      'tapioca flour', 'chickpea flour', 'soy flour',
      'cassava flour', 'quinoa flour', 'millet flour', 'sorghum flour',
      'teff flour', 'amaranth flour', 'nut flour', 'bean flour',
      'arrowroot flour', 'plantain flour',
      // 'buckwheat flour' must be carved out BEFORE 'buckwheat', or
      // stripping the grain name leaves a bare 'flour' behind - and bare
      // flour is wheat under 21 CFR 137.105, so the product would be
      // flagged for the one grain it does not contain. Carve-outs are
      // applied longest-first, which is what makes this work.
      'buckwheat flour', 'buckwheat groats', 'buckwheat'],
  },
  soy: {
    terms: ['soy', 'soya', 'soybean', 'soybeans', 'soy beans', 'soy flour',
      'soy protein', 'soy lecithin', 'soybean oil', 'soy sauce', 'tofu',
      'edamame', 'miso', 'tempeh', 'textured vegetable protein', 'tvp',
      'soy protein isolate', 'hydrolyzed soy protein', 'natto', 'okara',
      'yuba', 'shoyu', 'tamari'],
    not: ['soy free'],
  },
  sesame: {
    terms: ['sesame', 'sesame seed', 'sesame seeds', 'sesame oil',
      'sesame flour', 'sesame paste', 'tahini', 'tahina', 'benne',
      'benne seed', 'gomasio', 'halvah', 'halva', 'za atar', 'zaatar',
      'hummus'],
    not: ['sesame free'],
  },
});

// Phrases that introduce the manufacturer's own CONTAINS declaration.
const CONTAINS_CUES = [
  'contains', 'contains:', 'allergens', 'allergen information',
  'allergy information', 'allergen statement',
];

// Phrases that mark a TRACE rather than an ingredient.
const TRACE_CUES = [
  'may contain', 'may also contain', 'traces of', 'trace amounts',
  'manufactured in a facility', 'manufactured on equipment',
  'produced in a facility', 'processed in a facility',
  'made in a facility', 'made on equipment', 'shared equipment',
  'shared facility', 'same facility', 'same equipment',
  'may be present',
];

/**
 * Split a panel into the part that lists ingredients and the parts that
 * make allergen declarations.
 *
 * Returns { ingredients, contains, traces } as normalised strings. The
 * split is by cue phrase, so a panel that uses none of them is treated
 * entirely as an ingredient list - which is the safe default, because
 * ingredient terms are still scanned.
 */
function sections(text) {
  const t = norm(text);
  if (!t) return { ingredients: '', contains: '', traces: '' };

  // Find the earliest trace cue and the earliest contains cue. A trace cue
  // wins where they overlap ("may contain" starts with neither "contains"
  // nor a word boundary issue, but "contains" appears inside it).
  let traceAt = -1;
  for (const cue of TRACE_CUES) {
    const i = t.indexOf(cue);
    if (i !== -1 && (traceAt === -1 || i < traceAt)) traceAt = i;
  }

  let containsAt = -1;
  for (const cue of CONTAINS_CUES) {
    // Search for the cue as a word, and skip any occurrence that is part
    // of a trace phrase such as "may contain".
    const re = new RegExp(`(^| )${cue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`);
    const m = re.exec(t);
    if (!m) continue;
    const i = m.index === 0 ? 0 : m.index + 1;
    if (traceAt !== -1 && i >= traceAt) continue;   // inside the trace tail
    if (containsAt === -1 || i < containsAt) containsAt = i;
  }

  const firstDecl = [containsAt, traceAt].filter((i) => i !== -1).sort((a, b) => a - b)[0];
  const ingredients = firstDecl === undefined ? t : t.slice(0, firstDecl);
  const contains = containsAt === -1 ? ''
    : t.slice(containsAt, traceAt !== -1 && traceAt > containsAt ? traceAt : undefined);
  const traces = traceAt === -1 ? '' : t.slice(traceAt);

  return { ingredients, contains, traces };
}

/** Terms of one allergen present in a chunk, after carve-outs are removed. */
function termsPresent(chunk, allergen) {
  if (!chunk) return [];
  const spec = TERMS[allergen];
  if (!spec) return [];

  // Remove every carve-out first, longest first, so "peanut butter" is
  // gone before "butter" is looked for.
  let subject = ` ${chunk} `;
  for (const phrase of [...spec.not].sort((a, b) => b.length - a.length)) {
    subject = subject.split(` ${norm(phrase)} `).join(' ');
    // Also strip it where it sits against other words.
    subject = subject.replace(new RegExp(`\\b${norm(phrase).replace(/ /g, '\\s+')}\\b`, 'g'), ' ');
  }

  const found = [];
  for (const term of [...spec.terms].sort((a, b) => b.length - a.length)) {
    if (subject.includes(` ${norm(term)} `)) found.push(term);
  }
  return found;
}

/**
 * Screen one ingredient panel.
 *
 * @param {string} ingredientsText  the panel as printed
 * @returns {object}
 *   allergens  canonical names found as INGREDIENTS or in a Contains
 *              statement - the ones a warning should fire on
 *   traces     canonical names that only appear as may-contain/facility
 *              warnings. A different claim; kept apart deliberately.
 *   basis      'declared' when a Contains statement was parsed,
 *              'ingredients' when only the list was scanned,
 *              'none' when there was no usable text at all. 'none' means
 *              NOT SCREENED and must never be shown as "no allergens".
 *   evidence   allergen -> the exact wording that matched, so a shopper
 *              or an operator can check the finding against the package
 *   screened   false when there was nothing to read
 */
function screenAllergens(ingredientsText) {
  const text = norm(ingredientsText);
  if (!text) {
    return { allergens: [], traces: [], basis: 'none', evidence: {}, screened: false };
  }

  const { ingredients, contains, traces } = sections(text);

  const evidence = {};
  const definite = new Set();
  const traced = new Set();

  for (const allergen of ALLERGENS) {
    // The manufacturer's own declaration, then the ingredient list.
    const fromContains = termsPresent(contains, allergen);
    const fromIngredients = termsPresent(ingredients, allergen);
    const fromTraces = termsPresent(traces, allergen);

    if (fromContains.length || fromIngredients.length) {
      definite.add(allergen);
      evidence[allergen] = [...new Set([...fromContains, ...fromIngredients])];
    } else if (fromTraces.length) {
      traced.add(allergen);
      evidence[allergen] = [...new Set(fromTraces)];
    }
  }

  return {
    allergens: canonicalList([...definite]),
    // An allergen that is definitely present is not also "a trace".
    traces: canonicalList([...traced]).filter((a) => !definite.has(a)),
    basis: contains ? 'declared' : 'ingredients',
    evidence,
    screened: true,
  };
}

module.exports = {
  screenAllergens,
  sections,
  termsPresent,
  TERMS,
  CONTAINS_CUES,
  TRACE_CUES,
};
