// src/utils/nutritionPanel.test.js
// ============================================================
// products.nutrition holds two different shapes in production:
//   - 16 Walmart products: a full structured FDA panel
//   - 34 legacy Open Food Facts products: flat macros, often null,
//     with no verified serving basis
// The app renders one contract, so the normaliser has to flatten both and
// refuse to produce a panel it cannot stand behind.
// ============================================================

const { normalizeNutrition } = require('./nutritionPanel');

// Trimmed from the real WMT-10309449 row (Daisy Sour Cream).
const WALMART_PANEL = {
  as_of: null,
  source: 'walmart_catalog_prior',
  calories: '60',
  serving_size: '2 tbsp (30g)',
  ingredients: 'CULTURED CREAM',
  panel: {
    calorieInfo: { name: 'Calorie Information', mainNutrient: { name: 'Calories', amount: '60', dvp: '' } },
    servingInfo: {
      name: 'Serving Information',
      values: [
        { name: 'Servings Per Container', value: 'About 15' },
        { name: 'Serving Size', value: '2 tbsp (30g)' },
      ],
    },
    keyNutrients: {
      name: 'Key Nutrients',
      values: [
        {
          mainNutrient: { name: 'Total Fat', amount: '5g', dvp: '6%' },
          childNutrients: [
            { name: 'Saturated Fat', amount: '3.5g', dvp: '18%' },
            { name: 'Trans Fat', amount: '0g', dvp: '' },
          ],
        },
        {
          mainNutrient: { name: 'Total Carbohydrate', amount: '1g', dvp: '0%' },
          childNutrients: [
            {
              name: 'Total Sugars',
              amount: '1g',
              dvp: '',
              childNutrients: [{ name: 'Added Sugars', amount: '0g', dvp: '0%' }],
            },
          ],
        },
      ],
    },
    staticContent: { name: 'General Facts', value: '* The % Daily Value (DV) tells you...  ' },
    additionalDisclaimer: { name: 'Additional Disclaimer', value: 'Refer to the product label...' },
    vitaminMinerals: null,
  },
};

describe('structured Walmart panel', () => {
  test('reads serving size and servings per container', () => {
    const n = normalizeNutrition(WALMART_PANEL, 'CULTURED CREAM');
    expect(n.shape).toBe('panel');
    expect(n.servingSize).toBe('2 tbsp (30g)');
    expect(n.servingsPerContainer).toBe('About 15');
    expect(n.calories).toBe('60');
  });

  test('flattens the nutrient tree with indent depth preserved', () => {
    const { rows } = normalizeNutrition(WALMART_PANEL, null);
    expect(rows).toEqual([
      { name: 'Total Fat', amount: '5g', dailyValue: '6%', indent: 0 },
      { name: 'Saturated Fat', amount: '3.5g', dailyValue: '18%', indent: 1 },
      { name: 'Trans Fat', amount: '0g', dailyValue: null, indent: 1 },
      { name: 'Total Carbohydrate', amount: '1g', dailyValue: '0%', indent: 0 },
      { name: 'Total Sugars', amount: '1g', dailyValue: null, indent: 1 },
      // Added Sugars sits under Total Sugars, two levels deep, as on a real label
      { name: 'Added Sugars', amount: '0g', dailyValue: '0%', indent: 2 },
    ]);
  });

  test('empty dvp becomes null rather than an empty string', () => {
    const { rows } = normalizeNutrition(WALMART_PANEL, null);
    const transFat = rows.find((r) => r.name === 'Trans Fat');
    expect(transFat.dailyValue).toBeNull();
  });

  test('carries provenance so the app can say where the panel came from', () => {
    const n = normalizeNutrition(WALMART_PANEL, null);
    expect(n.source).toBe('walmart_catalog_prior');
    expect(n.asOf).toBeNull();
  });

  test('prefers the ingredients column over the copy inside the JSON', () => {
    const n = normalizeNutrition(WALMART_PANEL, 'COLUMN WINS');
    expect(n.ingredients).toBe('COLUMN WINS');
  });

  test('falls back to ingredients inside the JSON when the column is empty', () => {
    expect(normalizeNutrition(WALMART_PANEL, null).ingredients).toBe('CULTURED CREAM');
    expect(normalizeNutrition(WALMART_PANEL, '   ').ingredients).toBe('CULTURED CREAM');
  });

  // ── ingredients_text: the panel the findings were read from ──
  //
  // This column is what the allergen and additive screeners read. It was
  // missing from this chain entirely, so the page showed one field while
  // every chip and finding came from another. The USDA fetcher writes ONLY
  // ingredients_text, so without this the ~200 panels it adds would have
  // produced allergen chips above an empty Ingredients section - a claim
  // with its evidence hidden.
  test('the screened panel wins over both older sources', () => {
    const n = normalizeNutrition(WALMART_PANEL, 'OLD COLUMN', 'SCREENED PANEL');
    expect(n.ingredients).toBe('SCREENED PANEL');
  });

  test('a panel that exists ONLY as ingredients_text is still shown', () => {
    // Exactly the shape every USDA-fetched product will have.
    const n = normalizeNutrition(WALMART_PANEL, null, 'WHOLE GRAIN OATS, CORN STARCH, SUGAR');
    expect(n.ingredients).toBe('WHOLE GRAIN OATS, CORN STARCH, SUGAR');
  });

  test('an empty ingredients_text does not blank out a panel we already had', () => {
    for (const empty of [null, undefined, '', '   ']) {
      expect(normalizeNutrition(WALMART_PANEL, 'OLD COLUMN', empty).ingredients)
        .toBe('OLD COLUMN');
      expect(normalizeNutrition(WALMART_PANEL, null, empty).ingredients)
        .toBe('CULTURED CREAM');
    }
  });

  test('ingredients_text alone is enough with no nutrition at all', () => {
    const n = normalizeNutrition(null, null, 'MILK, SALT, ENZYMES');
    expect(n).not.toBeNull();
    expect(n.ingredients).toBe('MILK, SALT, ENZYMES');
  });

  test('omitting the third argument behaves exactly as before', () => {
    // Every pre-existing caller passes two arguments; none may change.
    expect(normalizeNutrition(WALMART_PANEL, 'COLUMN WINS').ingredients).toBe('COLUMN WINS');
    expect(normalizeNutrition(WALMART_PANEL, null).ingredients).toBe('CULTURED CREAM');
  });
});

describe('legacy flat macros', () => {
  // From the real 023700041302 row (Tyson Cornish hen).
  const LEGACY = {
    fat: 6.25,
    carbs: null,
    sugar: null,
    sodium: 0.058035714285716,
    protein: 16.964285714286,
    calories: 178.57142857143,
  };

  test('is marked "basic", never "panel" - there is no verified serving basis', () => {
    const n = normalizeNutrition(LEGACY, null);
    expect(n.shape).toBe('basic');
    expect(n.servingSize).toBeNull();
    expect(n.servingsPerContainer).toBeNull();
  });

  test('converts sodium from grams to milligrams, how it is always labelled', () => {
    const { rows } = normalizeNutrition(LEGACY, null);
    expect(rows.find((r) => r.name === 'Sodium').amount).toBe('58mg');
  });

  test('drops null macros instead of rendering blank rows', () => {
    const { rows } = normalizeNutrition(LEGACY, null);
    expect(rows.map((r) => r.name)).toEqual(['Total Fat', 'Protein', 'Sodium']);
  });

  test('rounds long floats to label precision', () => {
    const { rows, calories } = normalizeNutrition(LEGACY, null);
    expect(calories).toBe('179');
    expect(rows.find((r) => r.name === 'Protein').amount).toBe('17g');
    expect(rows.find((r) => r.name === 'Total Fat').amount).toBe('6.25g');
  });

  test('no daily values - they cannot be computed without a serving size', () => {
    const { rows } = normalizeNutrition(LEGACY, null);
    expect(rows.every((r) => r.dailyValue === null)).toBe(true);
  });
});

describe('refuses to render nothing as something', () => {
  test('all-null macros with no ingredients returns null', () => {
    const allNull = { fat: null, carbs: null, sugar: null, sodium: null, protein: null, calories: null };
    expect(normalizeNutrition(allNull, null)).toBeNull();
  });

  test('all-null macros WITH ingredients still returns the ingredients', () => {
    // The real 000000004435 row (Waitrose White Flute) looks exactly like this.
    const allNull = { fat: null, carbs: null, sugar: null, sodium: null, protein: null, calories: null };
    const n = normalizeNutrition(allNull, 'Wheat flour, water, yeast, salt');
    expect(n.shape).toBeNull();
    expect(n.ingredients).toBe('Wheat flour, water, yeast, salt');
  });

  test('a panel with a serving size but no nutrients is not a panel', () => {
    const hollow = {
      panel: {
        servingInfo: { values: [{ name: 'Serving Size', value: '1 cup' }] },
        keyNutrients: { values: [] },
        calorieInfo: null,
      },
    };
    expect(normalizeNutrition(hollow, null)).toBeNull();
  });

  test('null, undefined and non-objects return null', () => {
    expect(normalizeNutrition(null, null)).toBeNull();
    expect(normalizeNutrition(undefined, null)).toBeNull();
    expect(normalizeNutrition('not json', null)).toBeNull();
  });

  test('no nutrition at all but ingredients present still returns them', () => {
    const n = normalizeNutrition(null, 'MILK, CREAM');
    expect(n).toEqual({ shape: null, ingredients: 'MILK, CREAM', source: null, asOf: null });
  });
});
