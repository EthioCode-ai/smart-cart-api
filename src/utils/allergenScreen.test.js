// src/utils/allergenScreen.test.js
// ============================================================
// A MISSED ALLERGEN CAN PUT SOMEBODY IN HOSPITAL.
//
// So these tests are weighted the way the screener is: the false
// NEGATIVES are the ones that matter, and they come first. The false
// positives are here too, because a screener that flags everything gets
// ignored and then misses the real thing - but where the two conflict,
// finding too much is the correct failure.
//
// The headline cases are the collisions that naive substring matching
// gets wrong: "peanut butter" is not dairy, "non-dairy creamer" is not
// dairy, "eggplant" is not eggs, "rice flour" is not wheat, "nutmeg" is
// not a tree nut. Each of those would have been a wrong label.
// ============================================================
const { screenAllergens, sections, termsPresent } = require('./allergenScreen');
const { canonical, canonicalList, handledElsewhere, ALLERGENS } = require('./allergenVocabulary');

describe('the vocabulary bug that made milk unmatchable', () => {
  test("Settings' 'milk' and the catalogue's 'dairy' are now the same thing", () => {
    expect(canonical('milk')).toBe('dairy');
    expect(canonical('dairy')).toBe('dairy');
    expect(canonical('Milk')).toBe('dairy');
  });

  test("Settings' 'nuts' and the catalogue's 'tree nuts' are now the same thing", () => {
    expect(canonical('nuts')).toBe('tree nuts');
    expect(canonical('tree nuts')).toBe('tree nuts');
    expect(canonical('tree-nuts')).toBe('tree nuts');
  });

  test('peanuts stay separate from tree nuts, as FDA has them', () => {
    expect(canonical('peanuts')).toBe('peanuts');
    expect(canonical('peanut')).toBe('peanuts');
    expect(canonical('groundnuts')).toBe('peanuts');
    expect(canonical('peanuts')).not.toBe('tree nuts');
  });

  test('Open Food Facts wording maps onto the same nine', () => {
    expect(canonical('crustaceans')).toBe('shellfish');
    expect(canonical('gluten')).toBe('wheat');
    expect(canonical('soya')).toBe('soy');
    expect(canonical('sesame-seeds')).toBe('sesame');
  });

  test("sulfites is not one of the nine, and says where it IS handled", () => {
    // It was offered in Settings and could never match anything.
    expect(canonical('sulfites')).toBeNull();
    expect(handledElsewhere('sulfites')).toBe('additive');
  });

  test('a canonical list is de-duplicated and consistently ordered', () => {
    const a = canonicalList(['milk', 'dairy', 'whey', 'nuts', 'almonds']);
    const b = canonicalList(['almonds', 'tree nuts', 'lactose']);
    expect(a).toEqual(['dairy', 'tree nuts']);
    expect(b).toEqual(['dairy', 'tree nuts']);   // same set, same order
  });

  test('an unknown name is null - which means "not a label", not "none"', () => {
    expect(canonical('mango')).toBeNull();
    expect(canonical('')).toBeNull();
    expect(canonical(null)).toBeNull();
    expect(canonicalList(['mango', 'kiwi'])).toEqual([]);
  });
});

describe('FALSE NEGATIVES - the dangerous direction', () => {
  test('a Contains statement is read as authoritative', () => {
    const r = screenAllergens('Sugar, cocoa. CONTAINS: MILK, SOY.');
    expect(r.allergens).toEqual(expect.arrayContaining(['dairy', 'soy']));
    expect(r.basis).toBe('declared');
  });

  test('dairy is found through every name it hides behind', () => {
    for (const t of ['whey protein', 'sodium caseinate', 'nonfat dry milk',
      'buttermilk solids', 'lactose', 'ghee', 'milkfat']) {
      expect(screenAllergens(`Ingredients: sugar, ${t}, salt.`).allergens)
        .toContain('dairy');
    }
  });

  test('eggs are found behind their technical names', () => {
    for (const t of ['albumin', 'ovalbumin', 'lysozyme', 'dried egg whites', 'meringue']) {
      expect(screenAllergens(`Ingredients: water, ${t}.`).allergens).toContain('eggs');
    }
  });

  test('wheat is found behind flour names that do not say wheat', () => {
    for (const t of ['semolina', 'durum', 'spelt', 'bulgur', 'seitan', 'farina', 'couscous']) {
      expect(screenAllergens(`Ingredients: ${t}, water, salt.`).allergens).toContain('wheat');
    }
  });

  test('bare "enriched flour" is treated as wheat', () => {
    // US labelling: unqualified flour means wheat flour.
    expect(screenAllergens('Ingredients: enriched flour, sugar.').allergens).toContain('wheat');
  });

  test('soy is found behind lecithin and the fermented names', () => {
    for (const t of ['soy lecithin', 'miso', 'tempeh', 'tamari', 'textured vegetable protein']) {
      expect(screenAllergens(`Ingredients: water, ${t}.`).allergens).toContain('soy');
    }
  });

  test('sesame is found behind tahini and halvah', () => {
    for (const t of ['tahini', 'halvah', 'benne seed', 'sesame oil']) {
      expect(screenAllergens(`Ingredients: ${t}, salt.`).allergens).toContain('sesame');
    }
  });

  test('fish is found behind worcestershire and fish sauce', () => {
    expect(screenAllergens('Ingredients: worcestershire sauce.').allergens).toContain('fish');
    expect(screenAllergens('Ingredients: fish sauce, sugar.').allergens).toContain('fish');
  });

  test('shellfish names do not get reported as plain fish', () => {
    const r = screenAllergens('Ingredients: shrimp, salt.');
    expect(r.allergens).toContain('shellfish');
    expect(r.allergens).not.toContain('fish');
  });

  test('a "non-dairy" creamer containing caseinate IS dairy', () => {
    // The case that proves why the ingredients are read and the marketing
    // words are not. Sodium caseinate is a milk protein; FDA requires such
    // creamers to declare milk, and someone with a milk allergy must avoid
    // them. Trusting the phrase "non-dairy" here would be dangerous.
    const r = screenAllergens(
      'Ingredients: corn syrup solids, vegetable oil, sodium caseinate, dipotassium phosphate.',
    );
    expect(r.allergens).toContain('dairy');
    expect(r.evidence.dairy).toContain('sodium caseinate');
  });

  test('coconut is a tree nut, because FDA labels it as one', () => {
    expect(screenAllergens('Ingredients: coconut oil, sugar.').allergens)
      .toContain('tree nuts');
  });

  test('several allergens in one panel all come back', () => {
    const r = screenAllergens(
      'Ingredients: enriched flour, butter, egg yolks, almonds, soy lecithin, sesame seeds.',
    );
    expect(r.allergens).toEqual(
      expect.arrayContaining(['dairy', 'eggs', 'tree nuts', 'wheat', 'soy', 'sesame']),
    );
  });
});

describe('FALSE POSITIVES - the collisions naive matching gets wrong', () => {
  test('peanut butter is NOT dairy', () => {
    const r = screenAllergens('Ingredients: peanut butter, sugar.');
    expect(r.allergens).toContain('peanuts');
    expect(r.allergens).not.toContain('dairy');
  });

  test('cocoa butter and shea butter are NOT dairy', () => {
    expect(screenAllergens('Ingredients: cocoa butter, sugar.').allergens)
      .not.toContain('dairy');
    expect(screenAllergens('Ingredients: shea butter.').allergens)
      .not.toContain('dairy');
  });

  test('non-dairy creamer is NOT dairy', () => {
    expect(screenAllergens('Ingredients: non-dairy creamer, sugar.').allergens)
      .not.toContain('dairy');
  });

  test('coconut cream and cream of tartar are NOT dairy', () => {
    expect(screenAllergens('Ingredients: coconut cream.').allergens).not.toContain('dairy');
    expect(screenAllergens('Ingredients: cream of tartar, baking soda.').allergens)
      .not.toContain('dairy');
  });

  test('plant milks are NOT dairy', () => {
    for (const t of ['almond milk', 'oat milk', 'soy milk', 'coconut milk', 'rice milk']) {
      expect(screenAllergens(`Ingredients: ${t}, water.`).allergens).not.toContain('dairy');
    }
  });

  test('eggplant is NOT eggs', () => {
    expect(screenAllergens('Ingredients: eggplant, olive oil, salt.').allergens)
      .not.toContain('eggs');
  });

  test('non-wheat flours are NOT wheat', () => {
    for (const t of ['rice flour', 'almond flour', 'coconut flour', 'tapioca flour',
      'chickpea flour', 'buckwheat flour']) {
      expect(screenAllergens(`Ingredients: ${t}, water.`).allergens).not.toContain('wheat');
    }
  });

  test('a carved-out grain does not leave a bare flour behind', () => {
    // The lesson from the one test that failed while writing this.
    // Stripping 'buckwheat' alone left ' flour ', and bare flour is wheat
    // under 21 CFR 137.105 - so a buckwheat product got flagged for the
    // one grain it does not contain. Carve-outs are applied LONGEST FIRST
    // and 'buckwheat flour' must be in the list, not just 'buckwheat'.
    // Reordering or trimming that list reintroduces this.
    expect(screenAllergens('Ingredients: buckwheat flour, water.').allergens)
      .not.toContain('wheat');
    expect(screenAllergens('Ingredients: buckwheat groats, salt.').allergens)
      .not.toContain('wheat');
    // ...while a genuinely unqualified flour is still wheat.
    expect(screenAllergens('Ingredients: flour, water, yeast.').allergens)
      .toContain('wheat');
  });

  test('nutmeg and water chestnuts are NOT tree nuts', () => {
    expect(screenAllergens('Ingredients: sugar, nutmeg, cinnamon.').allergens)
      .not.toContain('tree nuts');
    expect(screenAllergens('Ingredients: water chestnuts, water.').allergens)
      .not.toContain('tree nuts');
  });

  test('nutritional yeast is NOT a tree nut', () => {
    expect(screenAllergens('Ingredients: nutritional yeast, salt.').allergens)
      .not.toContain('tree nuts');
  });

  test('a free-from claim does not become a finding', () => {
    const r = screenAllergens('Ingredients: rice, water. Gluten free. Dairy free. Nut free.');
    expect(r.allergens).not.toContain('wheat');
    expect(r.allergens).not.toContain('dairy');
    expect(r.allergens).not.toContain('tree nuts');
  });
});

describe('a trace is not an ingredient', () => {
  test('may-contain goes to traces, not allergens', () => {
    const r = screenAllergens('Ingredients: oats, sugar. May contain peanuts.');
    expect(r.traces).toContain('peanuts');
    expect(r.allergens).not.toContain('peanuts');
  });

  test('a shared-facility warning goes to traces', () => {
    const r = screenAllergens(
      'Ingredients: oats. Manufactured in a facility that also processes tree nuts.',
    );
    expect(r.traces).toContain('tree nuts');
    expect(r.allergens).not.toContain('tree nuts');
  });

  test('an allergen that is actually present is not ALSO listed as a trace', () => {
    const r = screenAllergens(
      'Ingredients: peanut butter, sugar. May contain peanuts and tree nuts.',
    );
    expect(r.allergens).toContain('peanuts');
    expect(r.traces).not.toContain('peanuts');
    expect(r.traces).toContain('tree nuts');
  });

  test('"contains" inside "may contain" does not create a declaration', () => {
    const r = screenAllergens('Ingredients: oats. May contain milk.');
    expect(r.allergens).not.toContain('dairy');
    expect(r.traces).toContain('dairy');
  });

  test('a panel with both a Contains and a May-contain splits correctly', () => {
    const r = screenAllergens(
      'Ingredients: flour, butter. Contains wheat and milk. May contain tree nuts.',
    );
    expect(r.allergens).toEqual(expect.arrayContaining(['wheat', 'dairy']));
    expect(r.traces).toEqual(['tree nuts']);
  });
});

describe('never claiming a product is clear', () => {
  test('no text at all is NOT SCREENED, not "no allergens"', () => {
    for (const empty of [null, undefined, '', '   ']) {
      const r = screenAllergens(empty);
      expect(r.screened).toBe(false);
      expect(r.basis).toBe('none');
      expect(r.allergens).toEqual([]);
    }
  });

  test('a panel with none of the nine is screened, and says so', () => {
    const r = screenAllergens('Ingredients: water, sugar, citric acid, salt.');
    expect(r.screened).toBe(true);
    expect(r.basis).toBe('ingredients');
    expect(r.allergens).toEqual([]);
    // The caller can tell this apart from the not-screened case above
    // purely from `screened`, which is the whole point.
  });

  test('evidence records the wording that matched, for checking against the pack', () => {
    const r = screenAllergens('Ingredients: sugar, whey, almonds.');
    expect(r.evidence.dairy).toContain('whey');
    expect(r.evidence['tree nuts']).toContain('almonds');
  });
});

describe('splitting a panel into sections', () => {
  test('ingredients, contains and traces are separated', () => {
    const s = sections('Ingredients: flour, sugar. Contains wheat. May contain peanuts.');
    expect(s.ingredients).toContain('flour');
    expect(s.contains).toContain('wheat');
    expect(s.traces).toContain('peanuts');
    expect(s.contains).not.toContain('peanuts');
  });

  test('a panel with no cue words is all ingredients', () => {
    const s = sections('water, sugar, salt');
    expect(s.ingredients).toBe('water sugar salt');
    expect(s.contains).toBe('');
    expect(s.traces).toBe('');
  });
});

describe('it never throws', () => {
  test('odd input yields a result rather than an exception', () => {
    for (const weird of [null, undefined, 0, 123, {}, [], true]) {
      expect(() => screenAllergens(weird)).not.toThrow();
    }
  });

  test('every allergen in TERMS is one of the canonical nine', () => {
    const { TERMS } = require('./allergenScreen');
    expect(Object.keys(TERMS).sort()).toEqual([...ALLERGENS].sort());
  });

  test('termsPresent on an empty chunk is empty', () => {
    expect(termsPresent('', 'dairy')).toEqual([]);
    expect(termsPresent('sugar', 'not-an-allergen')).toEqual([]);
  });
});
