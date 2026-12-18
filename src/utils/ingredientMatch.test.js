// src/utils/ingredientMatch.test.js
const { coreNoun, variants, resolveIngredient, headNoun } = require('./ingredientMatch');

describe('coreNoun', () => {
  test.each([
    ['2 large eggs, beaten', 'eggs'],
    ['1 cup whole milk', 'whole milk'],
    ['3 cloves garlic, minced', 'garlic'],
    ['1 lb ground beef', 'ground beef'],
    ['fresh cilantro, chopped', 'cilantro'],
    ['shredded cheddar cheese', 'cheddar cheese'],
    ['1/2 cup unsalted butter, softened', 'unsalted butter'],
    ['¼ tsp salt', 'salt'],
    ['Lemon', 'lemon'],
    ['2 tablespoons olive oil', 'olive oil'],
  ])('%s -> %s', (raw, want) => {
    expect(coreNoun(raw)).toBe(want);
  });

  test('keeps "ground", which names a different product', () => {
    // Stripping it as a preparation sent "1 lb ground beef" to Chuck Roast.
    expect(coreNoun('1 lb ground beef')).toContain('ground');
  });

  test('stops at the first clause, so prep notes do not become the noun', () => {
    expect(coreNoun('butter, melted and cooled')).toBe('butter');
    expect(coreNoun('onion (finely diced)')).toBe('onion');
  });

  test('empty and junk input yield an empty noun, never a wildcard', () => {
    for (const v of ['', '   ', '2', '1/2 cup', null, undefined]) {
      expect(coreNoun(v)).toBe('');
    }
  });
});

describe('variants', () => {
  test.each([
    ['lemon', 'lemons'],
    ['eggs', 'egg'],
    ['potatoes', 'potato'],
    ['tomatoes', 'tomato'],
    ['berries', 'berry'],
    ['peaches', 'peach'],
  ])('%s <-> %s', (a, b) => {
    expect(variants(a)).toContain(b);
    expect(variants(a)).toContain(a);
  });

  test('does not strip the s from a word that ends in ss', () => {
    expect(variants('glass')).not.toContain('glas');
  });

  test('empty input gives no forms, so no query runs on a wildcard', () => {
    expect(variants('')).toEqual([]);
    expect(variants('   ')).toEqual([]);
  });
});

describe('resolveIngredient', () => {
  const fakeDb = (rows = []) => ({ query: jest.fn().mockResolvedValue({ rows }) });

  test('returns null without querying when the noun is empty', async () => {
    const db = fakeDb();
    expect(await resolveIngredient(db, '2 cups')).toBeNull();
    expect(db.query).not.toHaveBeenCalled();
  });

  test('passes the singular and plural forms as the first parameter', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'lemon');
    const [, params] = db.query.mock.calls[0];
    expect(params[0]).toEqual(expect.arrayContaining(['lemon', 'lemons']));
  });

  test('builds a word-boundary pattern, not a substring one', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'butter');
    const [, params] = db.query.mock.calls[0];
    // \y...\y is what stops Buttermilk, Butterfly and Butterball matching.
    expect(params[1]).toMatch(/^\\y\(/);
    expect(params[1]).toContain('butter');
  });

  test('never orders by price descending', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'lemon');
    const [sql] = db.query.mock.calls[0];
    // The old query's ORDER BY p.price DESC is what served $6.98 Gatorade
    // Lemon-Lime for "lemon" and $49.97 infant formula for "milk".
    expect(sql).not.toMatch(/price\s+DESC/i);
  });

  test('filters age-restricted rows and VEPI is_not', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'lemon');
    const [sql] = db.query.mock.calls[0];
    expect(sql).toMatch(/is_age_restricted\s*=\s*FALSE/);
    expect(sql).toContain("product_intel->'is_not'");
  });

  test('the category tier reads product_type, never product_subtype', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'garlic');
    const [sql] = db.query.mock.calls[0];
    // Strip SQL comments first: the tier-3 block explains in prose why it
    // avoids product_subtype, and the word appears there harmlessly.
    const code = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    const tier3 = code.slice(code.indexOf('THEN 2'), code.indexOf('THEN 3'));
    expect(tier3).toContain('product_type');
    // subtype holds the flavour: Ragu Simply Roasted Garlic is type
    // "pasta sauce", subtype "roasted garlic". Matching subtype here served
    // a jar of pasta sauce for "3 cloves garlic, minced".
    expect(tier3).not.toContain('product_subtype');
  });

  test('minTier is bound so a caller can demand category agreement', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'lemon', { minTier: 3 });
    const [, params] = db.query.mock.calls[0];
    expect(params[4]).toBe(3);
  });

  test('defaults to accepting looser tiers when no minTier is given', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'lemon');
    const [, params] = db.query.mock.calls[0];
    expect(params[4]).toBe(5);
  });

  test('binds the head noun separately from the full noun', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'shredded cheddar cheese');
    const [, params] = db.query.mock.calls[0];
    expect(params[0]).toEqual(expect.arrayContaining(['cheddar cheese']));
    expect(params[5]).toEqual(expect.arrayContaining(['cheese']));
    expect(params[6]).toEqual(['cheddar', 'cheese']);
  });

  test('a single-word ingredient still gets head forms, for "Russet Potatoes"', async () => {
    const db = fakeDb();
    await resolveIngredient(db, 'potatoes');
    const [, params] = db.query.mock.calls[0];
    expect(params[5]).toEqual(expect.arrayContaining(['potatoes', 'potato']));
  });

  test('returns the row when one comes back', async () => {
    const db = fakeDb([{ barcode: 'WMT-1', name: 'Fresh Lemons, 2 lb Bag', tier: 2 }]);
    const r = await resolveIngredient(db, 'lemon');
    expect(r.name).toBe('Fresh Lemons, 2 lb Bag');
  });

  test('returns null rather than a wrong product when nothing matches', async () => {
    // Avi's rule: the ingredient has to be the exact ingredient. With no
    // fresh garlic stocked, the row keeps the recipe's wording and no barcode.
    const r = await resolveIngredient(fakeDb([]), '3 cloves garlic, minced');
    expect(r).toBeNull();
  });
});

describe('headNoun', () => {
  // Produce names trail the part of the plant you buy, so the last word is not
  // always the food.
  test.each([
    ['Ginger Root', 'ginger'],
    ['Whole Garlic Bulb', 'garlic'],
    ['Peeled Garlic Cloves', 'garlic'],
    ['Basil Leaves', 'basil'],
    ['Celery Stalks', 'celery'],
    ['Broccoli Florets', 'broccoli'],
    ['Russet Potatoes', 'potatoes'],
    ['Lemons', 'lemons'],
  ])('%s -> %s', (raw, want) => {
    expect(headNoun(raw)).toBe(want);
  });

  // The guard: preparations are NOT plant parts. Adding 'powder', 'rings' or
  // 'chips' to PLANT_PARTS would make Garlic Powder answer "garlic" and undo
  // the whole category check.
  test.each([
    ['Garlic Powder', 'powder'],
    ['Onion Rings', 'rings'],
    ['Potato Chips', 'chips'],
    ['Garlic Salt', 'salt'],
    ['Tomato Paste', 'paste'],
    ['Garlic Bread', 'bread'],
  ])('%s -> %s (a preparation, not the ingredient)', (raw, want) => {
    expect(headNoun(raw)).toBe(want);
  });

  test('strips several trailing parts, not just one', () => {
    expect(headNoun('Garlic Bulb Cloves')).toBe('garlic');
  });

  test('empty and junk input give an empty head', () => {
    for (const v of ['', '   ', null, undefined, '123', '!!!']) {
      expect(headNoun(v)).toBe('');
    }
  });

  test('a phrase of nothing but plant parts does not vanish into a wildcard', () => {
    // Stripping everything would leave '' and must not become a match-all.
    expect(headNoun('root')).toBe('root');
  });
});

describe('plainest-member ranking', () => {
  test('qualifier words are counted against a candidate', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await resolveIngredient(db, 'garlic');
    const [sql, params] = db.query.mock.calls[0];
    // $8 carries the ignorable words: generic filler plus plant parts. Without
    // it every qualifier counts and "Fresh Whole Garlic Bulb" looks as
    // qualified as "Elephant Garlic".
    expect(params[7]).toEqual(expect.arrayContaining(['fresh', 'whole', 'bulb', 'cloves']));
    expect(sql).toContain('$8::text[]');
    // Four products are genuinely garlic; the cheapest plain one must win, so
    // the qualifier count has to be ordered before name length.
    const order = sql.slice(sql.indexOf('ORDER BY'));
    expect(order.indexOf('$8::text[]')).toBeLessThan(order.indexOf('length(c.name)'));
  });

  test('a preparation word is not in the ignorable list', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await resolveIngredient(db, 'garlic');
    const [, params] = db.query.mock.calls[0];
    for (const w of ['minced', 'elephant', 'powder', 'roasted']) {
      expect(params[7]).not.toContain(w);
    }
  });
});

describe('ranking priority', () => {
  test('being stocked at the asked-for store outranks plainness and imagery', async () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    await resolveIngredient(db, 'salt', { storeId: '34851509-6ef9-45dd-af1a-65e2a3ccc661' });
    const [sql] = db.query.mock.calls[0];
    const order = sql.slice(sql.indexOf('ORDER BY'));
    const stocked = order.indexOf('sp.store_id = $4::uuid');
    const plainest = order.indexOf('$8::text[]');
    const image = order.indexOf('image_url IS NULL');
    const len = order.indexOf('length(c.name)');
    // With one chain loaded every candidate was a Walmart product so this
    // never mattered. With four, ranking plainness first returned items the
    // queried store does not sell - "salt" at Store 100 resolved to a Whole
    // Foods jar priced nowhere the shopper is.
    expect(stocked).toBeGreaterThan(-1);
    expect(stocked).toBeLessThan(plainest);
    expect(stocked).toBeLessThan(image);
    expect(stocked).toBeLessThan(len);
  });

  test('the store-price term appears once in the ORDER BY, not twice', () => {
    const db = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    return resolveIngredient(db, 'salt').then(() => {
      const [sql] = db.query.mock.calls[0];
      const order = sql.slice(sql.indexOf('ORDER BY'));
      expect(order.match(/sp\.store_id = \$4::uuid/g)).toHaveLength(1);
    });
  });
});
