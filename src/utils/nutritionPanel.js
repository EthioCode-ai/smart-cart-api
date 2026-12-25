// src/utils/nutritionPanel.js
// ============================================================
// Normalises the two different shapes stored in products.nutrition into
// one contract the app can render without branching.
//
// Shape A - "panel" (16 Walmart catalogue products): a full structured
//   FDA panel with serving size, servings per container, and a nested
//   nutrient tree (Total Fat -> Saturated Fat, Trans Fat; Total Carbohydrate
//   -> Dietary Fiber, Total Sugars -> Added Sugars). This renders as a real
//   Nutrition Facts table.
//
// Shape B - "basic" (34 legacy Open Food Facts products): a flat bag of
//   macros with no serving size and frequently null values. There is no
//   verified basis for these numbers, so they are NOT presented as a
//   Nutrition Facts panel - the caller gets shape 'basic' and should show
//   them as approximate figures only.
//
// Anything else returns shape null and the app shows nothing. Showing an
// empty panel is worse than showing no panel.
// ============================================================

// Child nutrients are indented one level under their parent in a real panel.
function flattenNutrient(entry, depth, out) {
  if (!entry) return;
  const main = entry.mainNutrient || entry;
  if (main && main.name) {
    out.push({
      name: String(main.name),
      amount: main.amount != null ? String(main.amount) : null,
      dailyValue: main.dvp ? String(main.dvp) : null,
      indent: depth,
    });
  }
  const children = (main && main.childNutrients) || entry.childNutrients;
  if (Array.isArray(children)) {
    children.forEach((c) => flattenNutrient(c, depth + 1, out));
  }
}

function findServingValue(servingInfo, label) {
  const values = (servingInfo && servingInfo.values) || [];
  const hit = values.find(
    (v) => v && typeof v.name === 'string' && v.name.toLowerCase().includes(label)
  );
  return hit && hit.value != null ? String(hit.value) : null;
}

// The legacy flat macros, in the order a panel would list them.
// `scale` converts the stored unit into the display unit.
const BASIC_FIELDS = [
  { key: 'fat', name: 'Total Fat', unit: 'g', scale: 1 },
  { key: 'carbs', name: 'Total Carbohydrate', unit: 'g', scale: 1 },
  { key: 'sugar', name: 'Total Sugars', unit: 'g', scale: 1 },
  { key: 'protein', name: 'Protein', unit: 'g', scale: 1 },
  // stored in grams; milligrams is how sodium is always labelled
  { key: 'sodium', name: 'Sodium', unit: 'mg', scale: 1000 },
];

function roundish(n) {
  if (!Number.isFinite(n)) return null;
  if (n >= 100) return String(Math.round(n));
  if (n >= 10) return n.toFixed(1).replace(/\.0$/, '');
  return n.toFixed(2).replace(/0$/, '').replace(/\.$/, '');
}

/**
 * @param nutrition         the products.nutrition JSONB
 * @param ingredientsColumn products.ingredients - the old TEXT column
 * @param ingredientsText   products.ingredients_text - THE SCREENED PANEL
 *
 * INGREDIENTS_TEXT WINS, AND THAT IS THE POINT.
 *
 * ingredients_text is the column the allergen and additive screeners
 * actually read. Everything the app reports about a label - every allergen
 * chip, every additive finding, every piece of stored evidence - is
 * derived from it and from nothing else.
 *
 * It used to be absent from this chain entirely, so the page displayed one
 * field while the labels came from another. For products backfilled out of
 * the old `ingredients` column the two hold the same text and nothing
 * looked wrong; but the USDA fetcher writes ONLY ingredients_text, so
 * every panel it adds would have produced allergen chips with an empty
 * Ingredients section underneath - a claim with its evidence hidden, on a
 * page that tells the shopper to check the package.
 *
 * Putting it first rather than last is deliberate: when the sources
 * disagree, the honest panel to show is the one the findings were read
 * from, not an older copy that may say something else.
 */
function normalizeNutrition(nutrition, ingredientsColumn, ingredientsText) {
  const ingredients =
    (ingredientsText && String(ingredientsText).trim()) ||
    (ingredientsColumn && String(ingredientsColumn).trim()) ||
    (nutrition && nutrition.ingredients && String(nutrition.ingredients).trim()) ||
    null;

  if (!nutrition || typeof nutrition !== 'object') {
    return ingredients
      ? { shape: null, ingredients, source: null, asOf: null }
      : null;
  }

  const source = nutrition.source || null;
  const asOf = nutrition.as_of || null;

  // ── Shape A: structured panel ──
  const panel = nutrition.panel;
  if (panel && typeof panel === 'object') {
    const rows = [];

    const calorieMain = panel.calorieInfo && panel.calorieInfo.mainNutrient;
    const calories =
      (calorieMain && calorieMain.amount != null ? String(calorieMain.amount) : null) ||
      (nutrition.calories != null ? String(nutrition.calories) : null);

    const keyValues = (panel.keyNutrients && panel.keyNutrients.values) || [];
    keyValues.forEach((entry) => flattenNutrient(entry, 0, rows));

    const vitamins = (panel.vitaminMinerals && panel.vitaminMinerals.values) || [];
    vitamins.forEach((entry) => flattenNutrient(entry, 0, rows));

    // A panel with a serving size but no nutrient rows is not worth showing.
    if (rows.length === 0 && !calories) {
      return ingredients ? { shape: null, ingredients, source, asOf } : null;
    }

    return {
      shape: 'panel',
      servingSize:
        findServingValue(panel.servingInfo, 'serving size') ||
        (nutrition.serving_size != null ? String(nutrition.serving_size) : null),
      servingsPerContainer: findServingValue(panel.servingInfo, 'servings per container'),
      calories,
      rows,
      footnote:
        (panel.staticContent && panel.staticContent.value
          ? String(panel.staticContent.value).trim()
          : null),
      disclaimer:
        (panel.additionalDisclaimer && panel.additionalDisclaimer.value
          ? String(panel.additionalDisclaimer.value).trim()
          : null),
      ingredients,
      source,
      asOf,
    };
  }

  // ── Shape B: flat macros, basis unverified ──
  const rows = [];
  BASIC_FIELDS.forEach((f) => {
    const raw = nutrition[f.key];
    const n = typeof raw === 'number' ? raw : parseFloat(raw);
    if (!Number.isFinite(n)) return;
    const shown = roundish(n * f.scale);
    if (shown == null) return;
    rows.push({ name: f.name, amount: `${shown}${f.unit}`, dailyValue: null, indent: 0 });
  });

  const calRaw = nutrition.calories;
  const calNum = typeof calRaw === 'number' ? calRaw : parseFloat(calRaw);
  const calories = Number.isFinite(calNum) ? roundish(calNum) : null;

  if (rows.length === 0 && calories == null) {
    return ingredients ? { shape: null, ingredients, source, asOf } : null;
  }

  return {
    shape: 'basic',
    servingSize: null,
    servingsPerContainer: null,
    calories,
    rows,
    footnote: null,
    disclaimer: null,
    ingredients,
    source,
    asOf,
  };
}

module.exports = { normalizeNutrition };
