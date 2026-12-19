const fs = require('fs');
const path = require('path');
const { landmarksForFormat, PRESETS, GENERIC } = require('./storeLandmarks');

// ============================================================
// THE BUG THIS FILE EXISTS TO PREVENT
// storeLandmarks.js offered 26 landmark types. store_entrances.entrance_type
// permitted 18, and 16 of the 26 were not among them. POST /:storeId/path
// inserts landmarks inside one transaction, so a contributor tapping "Carts"
// - the second button on the screen - lost their whole walk to a constraint
// violation. Nothing failed in CI, because nothing compared the two lists.
//
// These tests read the vocabulary straight out of the migration, so adding a
// preset without adding it to the constraint fails here rather than in a
// shop, on someone's phone, after a half-hour walk.
// ============================================================

const MIGRATION = path.join(__dirname, '../db/migrations/2026_12_entrance_type_vocabulary.sql');

/** The entrance_type values the database will actually accept. */
function allowedTypes() {
  const sql = fs.readFileSync(MIGRATION, 'utf8');
  // The CHECK list, not the verification block that follows it.
  const check = sql.slice(sql.indexOf('CHECK (entrance_type IN ('));
  const body = check.slice(0, check.indexOf('));'));
  return new Set([...body.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
}

const everyPresetType = () => {
  const out = new Set();
  for (const list of [...Object.values(PRESETS), GENERIC]) for (const l of list) out.add(l.type);
  return out;
};

describe('every landmark the app offers can actually be stored', () => {
  test('the migration file is present and parses to a vocabulary', () => {
    const allowed = allowedTypes();
    expect(allowed.size).toBeGreaterThan(30);
    expect(allowed.has('main_entrance')).toBe(true);
  });

  test('NO preset type is missing from the database constraint', () => {
    const allowed = allowedTypes();
    const missing = [...everyPresetType()].filter((t) => !allowed.has(t)).sort();
    // If this fails: add the type to 2026_12_entrance_type_vocabulary.sql and
    // apply the migration. Do not delete it from here to make the test pass.
    expect(missing).toEqual([]);
  });

  test.each([...everyPresetType()].sort())('%s is an accepted entrance_type', (type) => {
    expect(allowedTypes().has(type)).toBe(true);
  });

  test('the types that used to be rejected are now allowed', () => {
    const allowed = allowedTypes();
    for (const t of ['shopping_carts', 'vision_center', 'butcher_counter', 'produce_section',
      'auto_care', 'money_services', 'grocery_pickup', 'seafood_counter', 'guest_services',
      'cafe', 'order_pickup', 'fitting_rooms', 'grocery_section', 'specialty_cheese',
      'prepared_foods', 'coffee_bar']) {
      expect(allowed.has(t)).toBe(true);
    }
  });

  test('the legacy vocabulary is preserved, so existing rows stay valid', () => {
    const allowed = allowedTypes();
    // 10 live rows use these; dropping one would orphan them.
    for (const t of ['main_entrance', 'customer_service', 'pharmacy', 'restrooms',
      'cash_registers', 'self_checkout', 'bakery_counter']) {
      expect(allowed.has(t)).toBe(true);
    }
  });
});

describe('a Supercenter has more than one door', () => {
  const doors = (f) => landmarksForFormat(f).landmarks.filter((l) => /entrance/.test(l.type));

  test('Grocery, Home/GM and Garden are offered separately', () => {
    expect(doors('walmart:supercenter').map((d) => d.type)).toEqual([
      'grocery_entrance', 'general_merchandise_entrance', 'garden_entrance',
    ]);
  });

  test('each door is labelled by the half of the store it opens into', () => {
    const labels = doors('walmart:supercenter').map((d) => d.label);
    expect(labels).toEqual(['Grocery Entrance', 'Home / GM Entrance', 'Garden Entrance']);
  });

  test('a Supercenter is NOT offered a bare "Entrance"', () => {
    // One ambiguous button is why Store 100 holds three indistinguishable
    // main_entrance rows and no position on any of them.
    expect(doors('walmart:supercenter').map((d) => d.type)).not.toContain('main_entrance');
  });

  test('Target offers its main and grocery doors', () => {
    expect(doors('target:standard').map((d) => d.type)).toEqual(['main_entrance', 'grocery_entrance']);
  });

  test('a grocery-only format still has exactly one door', () => {
    expect(doors('walmart:neighborhood_market')).toHaveLength(1);
    expect(doors('whole_foods_market:standard')).toHaveLength(1);
  });

  test('an unknown format falls back to a single generic entrance', () => {
    expect(doors('costco:warehouse').map((d) => d.type)).toEqual(['main_entrance']);
  });

  test('every format offers at least one way in', () => {
    for (const f of [...Object.keys(PRESETS), 'unknown:format']) {
      expect(doors(f).length).toBeGreaterThan(0);
    }
  });
});
