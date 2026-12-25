// src/services/screeningService.test.js
// ============================================================
// WHAT A SHOPPER GETS TOLD, AND WHAT THEY MUST NEVER BE TOLD.
//
// The dangerous failures for this feature are not crashes. They are:
//  - telling somebody the citric acid in their cottage cheese is a problem,
//    which teaches them to ignore the warning about sodium nitrite;
//  - letting an unread label look identical to a clean one;
//  - turning an alert off on somebody's behalf.
// Each has a test here.
// ============================================================
jest.mock('../models/db', () => ({ query: jest.fn() }));

const { query } = require('../models/db');
const svc = require('./screeningService');

const SETTINGS = (over = {}) => ({
  additiveAlerts: false, needs: [], gmoAlerts: false, allergens: [], ...over,
});

// products row, then product_additives JOIN additives rows
function mockDb(products, findings) {
  query.mockResolvedValueOnce({ rows: products });
  query.mockResolvedValueOnce({ rows: findings });
}

const product = (over = {}) => ({
  barcode: 'B1', additive_screen_status: 'read', allergens: null,
  gmo_status: 'unknown', gmo_source_clues: null, ...over,
});
const finding = (screen, name, alias, over = {}) => ({
  barcode: 'B1', matched_alias: alias, screen, review: 'pending',
  additive_id: name.toLowerCase().replace(/\W+/g, '_'), name,
  role: null, note: null, source: 'https://www.fda.gov/x', ...over,
});

beforeEach(() => jest.clearAllMocks());

describe('neutral additives are never reported', () => {
  test('citric acid and guar gum stay silent with everything switched on', async () => {
    mockDb([product()], [
      finding('inventory', 'Citric acid', 'Citric acid'),
      finding('inventory', 'Guar gum', 'Guar gum'),
    ]);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({
      additiveAlerts: true, needs: ['pku', 'sensitivity', 'renal_context', 'tolerance'],
    }));
    expect(r.get('B1').additives).toEqual([]);
    expect(svc.hasAlert(r.get('B1'))).toBe(false);
  });

  test('a neutral finding does not hide a real one on the same product', async () => {
    mockDb([product()], [
      finding('inventory', 'Lecithin', 'Lecithin'),
      finding('policy', 'Red 40', 'Red 40'),
    ]);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }));
    expect(r.get('B1').additives.map((a) => a.name)).toEqual(['Red 40']);
  });
});

describe('unread is not clean', () => {
  test('an unread label says so', async () => {
    mockDb([product({ additive_screen_status: 'unread' })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }));
    expect(r.get('B1').screenStatus).toBe('unread');
    expect(r.get('B1').additives).toEqual([]);
  });

  test('read-and-clean is distinguishable from never-read', async () => {
    // Both have no findings. The ONLY thing telling them apart is
    // screenStatus, which is why it is returned on every item.
    mockDb([product({ additive_screen_status: 'read' })], []);
    const read = (await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }))).get('B1');
    jest.clearAllMocks();
    mockDb([product({ additive_screen_status: 'unread' })], []);
    const unread = (await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }))).get('B1');
    expect(read.additives).toEqual(unread.additives);
    expect(read.screenStatus).not.toBe(unread.screenStatus);
  });

  test('a barcode we hold no product for is unread, not clean', async () => {
    mockDb([], []);
    const r = await svc.screenBarcodes(['NOPE'], SETTINGS({ additiveAlerts: true }));
    expect(r.get('NOPE')).toEqual({
      screenStatus: 'unread', additives: [], allergens: [], gmo: null,
    });
  });
});

describe('the allergen warning fires for the words people actually pick', () => {
  // THE BUG: this matched the shopper's declared allergens to the
  // catalogue's with a plain lowercase string comparison. Settings offered
  // 'milk' and 'nuts'; the catalogue stores 'dairy' and 'tree nuts'. So the
  // add-to-list warning did not fire for the two commonest allergens in the
  // US. This is the path that actually warns somebody, so it matters more
  // than the identical fault in allergenOverrideService.
  test("declaring 'milk' warns on a product labelled 'dairy'", async () => {
    mockDb([product({ allergens: ['dairy'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['milk'] }));
    expect(r.get('B1').allergens).toEqual(['dairy']);
  });

  test("declaring 'nuts' warns on a product labelled 'tree nuts'", async () => {
    mockDb([product({ allergens: ['tree nuts'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['nuts'] }));
    expect(r.get('B1').allergens).toEqual(['tree nuts']);
  });

  test('Open Food Facts wording on the product side still matches', async () => {
    mockDb([product({ allergens: ['crustaceans', 'gluten'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['shellfish'] }));
    expect(r.get('B1').allergens).toEqual(['shellfish']);
  });

  test('peanuts do NOT warn someone who only declared tree nuts', async () => {
    // Over-warning is its own failure: separate FDA allergens.
    mockDb([product({ allergens: ['peanuts'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['tree nuts'] }));
    expect(r.get('B1').allergens).toEqual([]);
  });

  test("a declared 'sulfites' warns about nothing here - it is an additive", async () => {
    mockDb([product({ allergens: ['dairy'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['sulfites'] }));
    expect(r.get('B1').allergens).toEqual([]);
  });

  test('an unscreened product warns about nothing, declaring anything', async () => {
    // allergens NULL is "never read", and must not behave like a match.
    mockDb([product({ allergens: null })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['milk'] }));
    expect(r.get('B1').allergens).toEqual([]);
  });

  test('declaring nothing reports no allergens even on a labelled product', async () => {
    mockDb([product({ allergens: ['dairy'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: [] }));
    expect(r.get('B1').allergens).toEqual([]);
  });
});

describe('the switches decide, and default to off', () => {
  test('alerts off means nothing is reported, even for a phase-out dye', async () => {
    mockDb([product()], [finding('policy', 'Red 40', 'Red 40')]);
    const r = await svc.screenBarcodes(['B1'], SETTINGS());
    expect(r.get('B1').additives).toEqual([]);
  });

  test('a personal need does not ride on the main switch', async () => {
    mockDb([product()], [finding('pku', 'Aspartame', 'Aspartame')]);
    const on = await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }));
    expect(on.get('B1').additives).toEqual([]);

    jest.clearAllMocks();
    mockDb([product()], [finding('pku', 'Aspartame', 'Aspartame')]);
    const opted = await svc.screenBarcodes(['B1'], SETTINGS({ needs: ['pku'] }));
    expect(opted.get('B1').additives.map((a) => a.name)).toEqual(['Aspartame']);
  });

  test('alertForBarcode does no work at all when nothing is switched on', async () => {
    query.mockResolvedValueOnce({ rows: [{
      additive_alerts: false, additive_needs: [], gmo_alerts: false, allergens: [],
    }] });
    expect(await svc.alertForBarcode('B1', 'u1')).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);   // settings only; no screening query
  });

  test('a brand-new account has every alert off', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    expect(await svc.settingsFor('new-user')).toEqual({
      additiveAlerts: false, needs: [], gmoAlerts: false, allergens: [],
    });
  });
});

describe('the finding carries its evidence', () => {
  test('the label\u2019s own wording and the agency page come back with it', async () => {
    mockDb(
      [product()],
      [finding('assessment', 'Sodium ferrocyanide', 'yellow prussiate of soda', {
        source: 'https://www.fda.gov/food/food-additives-petitions/substances-added-food-formerly-eafus',
        note: 'Track only.',
      })],
    );
    const [a] = (await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }))).get('B1').additives;
    // What the package says, not what we call it internally.
    expect(a.matched).toBe('yellow prussiate of soda');
    expect(a.name).toBe('Sodium ferrocyanide');
    expect(a.source).toMatch(/^https:\/\/www\.fda\.gov\//);
    expect(a.review).toBe('pending');
  });

  test('nothing is counted, graded or totalled', async () => {
    mockDb([product()], [
      finding('policy', 'Red 40', 'Red 40'),
      finding('policy', 'Blue 1', 'Blue 1'),
      finding('inventory', 'Lecithin', 'Lecithin'),
    ]);
    const r = (await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }))).get('B1');
    expect(Object.keys(r).sort()).toEqual(['additives', 'allergens', 'gmo', 'screenStatus']);
    expect(r).not.toHaveProperty('score');
    expect(r).not.toHaveProperty('grade');
  });
});

describe('allergens ride the same path', () => {
  // These two now assert the CANONICAL name rather than the catalogue's
  // raw string. The matching behaviour they were written to protect is
  // unchanged - case and padding are still ignored - but the reported
  // value is canonicalised, so a chip reads 'peanuts' instead of the
  // stored '  Peanuts ' with its leading and trailing spaces. Returning
  // the raw form was an artifact of comparing strings, not a requirement.
  test('a declared allergen the shopper listed is reported', async () => {
    mockDb([product({ allergens: ['Milk', 'Soy'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['soy'] }));
    expect(r.get('B1').allergens).toEqual(['soy']);
  });

  test('matching ignores case and padding, because people type both', async () => {
    mockDb([product({ allergens: ['  Peanuts '] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['PEANUTS'] }));
    expect(r.get('B1').allergens).toEqual(['peanuts']);
  });

  test('an allergen nobody listed is not reported', async () => {
    mockDb([product({ allergens: ['Milk'] })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ allergens: ['soy'] }));
    expect(r.get('B1').allergens).toEqual([]);
  });
});

describe('GMO is sourcing information, not a warning', () => {
  test('it is silent unless asked for', async () => {
    mockDb([product({ gmo_status: 'be_disclosed' })], []);
    const off = await svc.screenBarcodes(['B1'], SETTINGS({ additiveAlerts: true }));
    expect(off.get('B1').gmo).toBeNull();
  });

  test('unknown is never reported as a finding', async () => {
    // Every product in the catalogue is currently 'unknown'. Reporting that
    // as GMO information would be converting unknown to false's opposite.
    mockDb([product({ gmo_status: 'unknown' })], []);
    const r = await svc.screenBarcodes(['B1'], SETTINGS({ gmoAlerts: true }));
    expect(r.get('B1').gmo).toBeNull();
  });

  test('a real disclosure comes back with its clues, kept apart from additives', async () => {
    mockDb([product({ gmo_status: 'be_disclosed', gmo_source_clues: ['Corn'] })], []);
    const r = (await svc.screenBarcodes(['B1'], SETTINGS({ gmoAlerts: true }))).get('B1');
    expect(r.gmo).toEqual({ status: 'be_disclosed', clues: ['Corn'] });
    expect(r.additives).toEqual([]);
  });
});

describe('input handling', () => {
  test('rubbish barcodes are dropped rather than queried', async () => {
    const r = await svc.screenBarcodes([null, undefined, '', '   ', 42], SETTINGS());
    expect(r.size).toBe(0);
    expect(query).not.toHaveBeenCalled();
  });

  test('duplicates are screened once', async () => {
    mockDb([product()], []);
    await svc.screenBarcodes(['B1', 'B1', 'B1'], SETTINGS({ additiveAlerts: true }));
    expect(query.mock.calls[0][1][0]).toEqual(['B1']);
  });
});
