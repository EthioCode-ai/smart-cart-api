// src/utils/listItems.test.js
const { listItemSelect, mapListItem } = require('./listItems');

const row = (over = {}) => ({
  id: 'i1', list_id: 'l1', name: 'whole milk', brand: null,
  price: '3.23', quantity: '2', unit: null, department: 'Dairy',
  checked: false, notes: null, barcode: null, image_url: null,
  weight_value: null, weight_unit: null, price_per_unit: null,
  added_by: 'u1', added_by_name: 'Avi', created_at: '2026-12-17T00:00:00Z',
  cat_department: null, cat_subcategory: null, cat_product_type: null,
  cat_image_url: null, rating: null, review_count: null,
  snap_eligible: null, inventory_status: null, store_aisle: null,
  ...over,
});

describe('listItemSelect', () => {
  test('binds the store to the given placeholder and nowhere else', () => {
    const sql = listItemSelect(2);
    expect(sql).toContain('sp.store_id = $2::uuid');
    expect([...new Set(sql.match(/\$\d+/g) || [])]).toEqual(['$2']);
  });

  test('guards the products join', () => {
    expect(listItemSelect(2)).toMatch(/is_age_restricted\s*=\s*FALSE/);
  });

  test('takes the aisle from store_prices, never from product_listings', () => {
    const sql = listItemSelect(2);
    expect(sql).toContain('sp.aisle_number AS store_aisle');
    // product_listings.aisle is store 100's for all 230 rows and disagrees
    // with #2686 on 173 of 197. It must not be selected here at all.
    const pl = sql.slice(sql.indexOf('FROM product_listings'));
    expect(pl.slice(0, 200)).not.toMatch(/\baisle\b/);
  });

  test('joins product_listings only for items that have a barcode', () => {
    expect(listItemSelect(2)).toContain('pl ON li.barcode IS NOT NULL');
  });

  test('the aisle join runs through the guarded products row', () => {
    // sp must hang off p.barcode, not li.barcode. Joining li.barcode directly
    // bypassed the age guard and printed an age-restricted item's aisle while
    // withholding its rating and taxonomy - telling the shopper where to go
    // while pretending not to know what it is.
    expect(listItemSelect(2)).toContain('ON sp.barcode = p.barcode');
    expect(listItemSelect(2)).not.toContain('ON sp.barcode = li.barcode');
  });
});

describe('mapListItem', () => {
  test('a barcode-less item maps with every enrichment field null', () => {
    // 356 of 368 existing rows look exactly like this, deliberately.
    const m = mapListItem(row());
    expect(m).toMatchObject({
      name: 'whole milk', price: 3.23, quantity: 2, barcode: null,
      rating: null, reviewCount: null, subcategory: null,
      productType: null, aisle: null, inventoryStatus: null,
    });
    expect(m.snapEligible).toBe(false);
  });

  test('an enriched item carries the catalogue detail', () => {
    const m = mapListItem(row({
      barcode: 'WMT-10450114', brand: 'Great Value',
      cat_department: 'Dairy', cat_subcategory: 'Milk', cat_product_type: 'Milk',
      rating: '4.6', review_count: 119780, snap_eligible: true,
      inventory_status: 'In stock', store_aisle: 'A27',
    }));
    expect(m).toMatchObject({
      brand: 'Great Value', subcategory: 'Milk', productType: 'Milk',
      rating: 4.6, reviewCount: 119780, snapEligible: true,
      inventoryStatus: 'In stock', aisle: 'A27',
    });
  });

  test('the fields GET / used to drop are present', () => {
    // brand, barcode, weightValue, weightUnit and pricePerUnit were returned
    // by GET /:id and silently missing from GET /, for the same item.
    const m = mapListItem(row({
      brand: 'Great Value', barcode: 'WMT-1', weight_value: '1.5',
      weight_unit: 'lb', price_per_unit: '2.72',
    }));
    expect(m.brand).toBe('Great Value');
    expect(m.barcode).toBe('WMT-1');
    expect(m.weightValue).toBe(1.5);
    expect(m.weightUnit).toBe('lb');
    expect(m.pricePerUnit).toBe(2.72);
  });

  test("the list row's own image beats the catalogue's", () => {
    const m = mapListItem(row({ image_url: 'chosen.jpg', cat_image_url: 'catalogue.jpg' }));
    expect(m.imageUrl).toBe('chosen.jpg');
  });

  test('the catalogue image fills in for an item saved before image plumbing', () => {
    const m = mapListItem(row({ image_url: null, cat_image_url: 'catalogue.jpg' }));
    expect(m.imageUrl).toBe('catalogue.jpg');
  });

  test('a zero rating is kept, not treated as missing', () => {
    expect(mapListItem(row({ rating: '0' })).rating).toBe(0);
  });

  test('a zero review count is kept, not coerced to null', () => {
    expect(mapListItem(row({ review_count: 0 })).reviewCount).toBe(0);
  });

  test('snapEligible is a boolean even when the column is null', () => {
    expect(mapListItem(row({ snap_eligible: null })).snapEligible).toBe(false);
    expect(mapListItem(row({ snap_eligible: false })).snapEligible).toBe(false);
  });

  test('a missing price is 0 and a missing quantity is 1, as before', () => {
    const m = mapListItem(row({ price: null, quantity: null }));
    expect(m.price).toBe(0);
    expect(m.quantity).toBe(1);
  });
});
