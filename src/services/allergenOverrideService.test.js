// src/services/allergenOverrideService.test.js
// ============================================================
// Track 2 commit 12: allergen-override state-transition tests.
//
// db.query is mocked. The 3x-IN CASE logic itself executes in
// Postgres (verified by the migration smoke-check); here we lock:
//   - the dormant-in-v1 path (no intersection → zero writes)
//   - SQL shape + params (threshold, ON CONFLICT, prev-state CTE)
//   - correct interpretation of RETURNING into {recorded, transitioned}
//     across the full lifecycle (1st → 2nd → 3rd purchase →
//     already-normalized re-purchase)
//   - per-allergen independence + item_match_key (barcode vs name)
// ============================================================

jest.mock('../models/db', () => ({ query: jest.fn() }));

const { query } = require('../models/db');
const svc = require('./allergenOverrideService');

beforeEach(() => query.mockReset());

describe('guards', () => {
  test('missing userId or item → no-op, no query', async () => {
    expect(await svc.recordPurchaseSignal({})).toEqual({ recorded: [], transitioned: [] });
    expect(await svc.recordPurchaseSignal({ userId: 'u' })).toEqual({ recorded: [], transitioned: [] });
    expect(query).not.toHaveBeenCalled();
  });
});

describe('DORMANT in v1 — no allergen intersection', () => {
  test('empty intersection → no upsert at all (the v1 common case)', async () => {
    query.mockResolvedValueOnce({ rows: [] }); // _intersectAllergens → none
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { id: 'i1', name: 'Milk', barcode: '012345' },
    });
    expect(out).toEqual({ recorded: [], transitioned: [] });
    expect(query).toHaveBeenCalledTimes(1); // only the intersect query
  });

  test('intersect SQL keys on barcode, falls back to lower(name)', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    await svc.recordPurchaseSignal({ userId: 'u1', item: { name: '  Whole Milk ', barcode: null } });
    const params = query.mock.calls[0][1];
    expect(params[0]).toBeNull();            // barcode
    expect(params[1]).toBe('whole milk');    // lower(trim(name))
    expect(params[2]).toBe('u1');            // userId
    expect(query.mock.calls[0][0]).toMatch(/products.allergens|FROM products/);
  });
});

describe('the vocabulary mismatch that made milk unmatchable', () => {
  // THE BUG: the intersection was `JOIN hh ON pa.a = hh.a`, an exact
  // string equality. Settings offered 'milk' and 'nuts'; the catalogue
  // stored 'dairy' and 'tree nuts'. So a shopper who declared a milk
  // allergy was warned about nothing, and the two commonest allergens in
  // the US were the two that could never match.
  function intersect(productAllergens, householdAllergens) {
    query.mockResolvedValueOnce({
      rows: [{ product_allergens: productAllergens, household_allergens: householdAllergens }],
    });
    query.mockResolvedValueOnce({
      rows: [{ current_state: 'strikethrough', purchase_count: 1, old_state: null }],
    });
  }

  test("declared 'milk' now matches a product labelled 'dairy'", async () => {
    intersect(['dairy'], ['milk']);
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Whole Milk', barcode: 'B1' },
    });
    expect(out.recorded.map((r) => r.allergen)).toEqual(['dairy']);
  });

  test("declared 'nuts' now matches a product labelled 'tree nuts'", async () => {
    intersect(['tree nuts'], ['nuts']);
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Trail Mix', barcode: 'B2' },
    });
    expect(out.recorded.map((r) => r.allergen)).toEqual(['tree nuts']);
  });

  test('Open Food Facts wording on the product side matches too', async () => {
    intersect(['crustaceans'], ['shellfish']);
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Shrimp', barcode: 'B3' },
    });
    expect(out.recorded.map((r) => r.allergen)).toEqual(['shellfish']);
  });

  test('peanuts still do NOT match a tree-nut declaration', async () => {
    // Over-matching is its own failure: these are separate FDA allergens.
    intersect(['peanuts'], ['tree nuts']);
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Peanut Butter', barcode: 'B4' },
    });
    expect(out.recorded).toEqual([]);
    expect(query).toHaveBeenCalledTimes(1);   // intersect only, no upsert
  });

  test("a declared 'sulfites' matches nothing here - it is an additive", async () => {
    intersect(['dairy'], ['sulfites']);
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Wine', barcode: 'B5' },
    });
    expect(out.recorded).toEqual([]);
  });

  test('an unscreened product (no allergens recorded) writes nothing', async () => {
    // null is "we never looked", and must not behave like "none".
    intersect(null, ['dairy']);
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Mystery Item', barcode: 'B6' },
    });
    expect(out.recorded).toEqual([]);
  });
});

describe('3x-IN lifecycle', () => {
  // helper: 1st mock = the intersect query, 2nd = the upsert RETURNING.
  //
  // The intersect query now returns the two SETS rather than a
  // pre-joined list, because the intersection is done in JS against the
  // canonical vocabulary - see _intersectAllergens. Both sides are given
  // the same names here so these lifecycle tests stay about the state
  // machine; the naming mismatch itself is covered separately below.
  function mockCycle(intersect, upsertReturn) {
    query.mockResolvedValueOnce({
      rows: [{ product_allergens: intersect, household_allergens: intersect }],
    });
    query.mockResolvedValueOnce({ rows: [upsertReturn] });
  }

  test('1st purchase: fresh INSERT → strikethrough, count 1, NOT transitioned', async () => {
    mockCycle(['dairy'], { current_state: 'strikethrough', purchase_count: 1, old_state: null });
    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { id: 'i1', name: 'Milk', barcode: 'B1' },
    });
    expect(out.recorded).toEqual([{ allergen: 'dairy', current_state: 'strikethrough', purchase_count: 1 }]);
    expect(out.transitioned).toEqual([]); // old_state null → first purchase never "transitions"
    // upsert params: userId, item_match_key (barcode wins), allergen
    expect(query.mock.calls[1][1]).toEqual(['u1', 'B1', 'dairy']);
    const sql = query.mock.calls[1][0];
    expect(sql).toMatch(/ON CONFLICT \(user_id, item_match_key, allergen\)/);
    expect(sql).toMatch(/>= 3/);              // NORMALIZE_THRESHOLD inlined
    expect(sql).toMatch(/WITH prev AS/);      // prev-state capture
  });

  test('2nd purchase: count 2, still strikethrough, NOT transitioned', async () => {
    mockCycle(['dairy'], { current_state: 'strikethrough', purchase_count: 2, old_state: 'strikethrough' });
    const out = await svc.recordPurchaseSignal({ userId: 'u1', item: { name: 'Milk' } });
    expect(out.recorded[0]).toMatchObject({ current_state: 'strikethrough', purchase_count: 2 });
    expect(out.transitioned).toEqual([]);
  });

  test('3rd purchase: flips strikethrough→normalized, count reset 0, TRANSITIONED', async () => {
    mockCycle(['dairy'], { current_state: 'normalized', purchase_count: 0, old_state: 'strikethrough' });
    const out = await svc.recordPurchaseSignal({ userId: 'u1', item: { name: 'Milk' } });
    expect(out.recorded[0]).toMatchObject({ current_state: 'normalized', purchase_count: 0 });
    expect(out.transitioned).toEqual(['dairy']); // old=strikethrough, new=normalized → reported once
  });

  test('already-normalized + another purchase: FROZEN, NOT re-transitioned', async () => {
    mockCycle(['dairy'], { current_state: 'normalized', purchase_count: 0, old_state: 'normalized' });
    const out = await svc.recordPurchaseSignal({ userId: 'u1', item: { name: 'Milk' } });
    expect(out.recorded[0]).toMatchObject({ current_state: 'normalized' });
    expect(out.transitioned).toEqual([]); // old already normalized → must NOT re-report
  });
});

describe('multiple allergens on one item', () => {
  test('each allergen upserted independently; transitions reported per-allergen', async () => {
    query.mockResolvedValueOnce({
      rows: [{ product_allergens: ['dairy', 'soy'], household_allergens: ['milk', 'soya'] }],
    });
    // dairy: flips; soy: still strikethrough
    query.mockResolvedValueOnce({ rows: [{ current_state: 'normalized', purchase_count: 0, old_state: 'strikethrough' }] });
    query.mockResolvedValueOnce({ rows: [{ current_state: 'strikethrough', purchase_count: 1, old_state: null }] });

    const out = await svc.recordPurchaseSignal({
      userId: 'u1', item: { name: 'Creamer', barcode: 'B9' },
    });
    expect(out.recorded).toHaveLength(2);
    expect(out.transitioned).toEqual(['dairy']);
    // 1 intersect + 2 upserts
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[1][1]).toEqual(['u1', 'B9', 'dairy']);
    expect(query.mock.calls[2][1]).toEqual(['u1', 'B9', 'soy']);
  });
});

describe('constants', () => {
  test('NORMALIZE_THRESHOLD is 3 (v1 spec)', () => {
    expect(svc.NORMALIZE_THRESHOLD).toBe(3);
  });
});
