// src/routes/products.detail.test.js
// ============================================================
// Tests for GET /api/products/:barcode/detail - the single round trip
// behind the Product Detail screen.
//
// The contract that matters most here is what is NOT returned. The import
// bundle notes for the Store 100 drops say, verbatim:
//   "Keep label shots private for extraction."
//   "...extra gallery photos are historical catalog matches by item ID."
// So nutrition and ingredient label photos must never be served, and the
// gallery must not present unverified historical photos as this product's.
// ============================================================

jest.mock('../models/db', () => ({
  query: jest.fn(),
  successResponse: (res, data, status = 200) => res.status(status).json(data),
  errorResponse: (res, status, message) => res.status(status).json({ error: message }),
}));
jest.mock('../middleware/auth', () => ({
  authenticate: (req, _res, next) => { req.user = { id: 'user-1' }; next(); },
  optionalAuth: (req, _res, next) => { next(); },
}));
// These pull in network/AI clients the detail route never touches.
jest.mock('../services/marketPriceWriter', () => ({ writeMarketPrice: jest.fn() }));
jest.mock('../utils/priceValidator', () => ({ validatePriceWrite: jest.fn() }));
jest.mock('../services/pointsService', () => ({ awardPoints: jest.fn(), POINT_VALUES: {} }));
jest.mock('../services/fraudDetector', () => ({}));
jest.mock('../services/visionIntel', () => ({
  extractSearchIntel: jest.fn(), scoreProductForSearch: jest.fn(), HARD_EXCLUDE: [],
}));
jest.mock('cloudinary', () => ({ v2: { config: jest.fn(), uploader: { upload: jest.fn() } } }));

const express = require('express');
const http = require('http');
const { query } = require('../models/db');
const router = require('./products');

function app() {
  const a = express();
  a.use(express.json());
  a.use('/api/products', router);
  return a;
}
function call(appInst, path) {
  return new Promise((resolve, reject) => {
    const server = appInst.listen(0, () => {
      const { port } = server.address();
      const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(b || '{}') }); });
      });
      req.on('error', (e) => { server.close(); reject(e); });
      req.end();
    });
  });
}

const BARCODE = 'WMT-10452371';
const STORE = 'store-uuid-1';

const PRODUCT_ROW = {
  barcode: BARCODE,
  name: 'Great Value Low-Moisture Part-Skim Mozzarella Finely Shredded Cheese, 8 oz Bag',
  brand: 'Great Value',
  category: 'Cheese',
  department: 'Dairy',
  subcategory: 'Cheese',
  product_type: 'Shredded Cheese',
  image_url: 'https://res.cloudinary.com/x/smartcart/products/WMT-10452371.jpg',
  price: '0',
  unit_price: '0.25',
  unit_price_uom: 'oz',
  taxonomy_source: 'walmart_listing',
  nutrition: null,
  ingredients: null,
  allergens: null,
  dietary_tags: null,
  product_intel: { product_type: 'Shredded Cheese' },
  created_at: '2026-12-10T00:00:00.000Z',
  updated_at: '2026-12-10T00:00:00.000Z',
};

beforeEach(() => query.mockReset());

describe('GET /api/products/:barcode/detail', () => {
  test('404 when the barcode is unknown', async () => {
    query.mockResolvedValueOnce({ rows: [] });
    const { status, body } = await call(app(), `/api/products/NOPE/detail`);
    expect(status).toBe(404);
    expect(body.error).toBe('Product not found');
  });

  test('returns the full four-level taxonomy', async () => {
    query
      .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })  // product
      .mockResolvedValueOnce({ rows: [] })             // listing
      .mockResolvedValueOnce({ rows: [] });            // images
    const { status, body } = await call(app(), `/api/products/${BARCODE}/detail`);
    expect(status).toBe(200);
    expect(body.product.department).toBe('Dairy');
    expect(body.product.category).toBe('Cheese');
    expect(body.product.subcategory).toBe('Cheese');
    expect(body.product.productType).toBe('Shredded Cheese');
  });

  test('pairs the unit price with its unit, never bare', async () => {
    query
      .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
    expect(body.product.unitPrice).toBe(0.25);
    expect(body.product.unitPriceUom).toBe('oz');
  });

  test('falls back to product_intel.product_type when the column is empty', async () => {
    query
      .mockResolvedValueOnce({ rows: [{ ...PRODUCT_ROW, product_type: null }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [] });
    const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
    expect(body.product.productType).toBe('Shredded Cheese');
  });

  describe('imagery', () => {
    test('never serves nutrition or ingredient label shots', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      await call(app(), `/api/products/${BARCODE}/detail`);

      const imageSql = query.mock.calls[2][0];
      expect(imageSql).toMatch(/is_nutrition_label\s*=\s*FALSE/);
      expect(imageSql).toMatch(/is_ingredient_label\s*=\s*FALSE/);
    });

    test('only serves assets that have been published to our own storage', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      await call(app(), `/api/products/${BARCODE}/detail`);
      // Local-only rows (url IS NULL) are unpublished originals and must
      // not leak as a hotlink or a dead entry in the gallery.
      expect(query.mock.calls[2][0]).toMatch(/url\s+IS\s+NOT\s+NULL/);
    });

    test('puts the canonical display image first even if product_images is empty', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(body.images).toEqual([
        { url: PRODUCT_ROW.image_url, position: 0, width: null, height: null },
      ]);
    });

    test('does not duplicate the display image when product_images already has it', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({
          rows: [{ url: PRODUCT_ROW.image_url, position: 1, width: 328, height: 328 }],
        });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(body.images).toHaveLength(1);
      expect(body.images[0].position).toBe(1);
    });

    test('survives a database that has not run the product_images migration', async () => {
      const missingTable = Object.assign(new Error('relation does not exist'), { code: '42P01' });
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockRejectedValueOnce(missingTable);
      const { status, body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(status).toBe(200);
      expect(body.images).toEqual([
        { url: PRODUCT_ROW.image_url, position: 0, width: null, height: null },
      ]);
    });
  });

  describe('store scoping', () => {
    test('without storeId it does not query store_prices at all', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(body.storePrice).toBeNull();
      expect(query.mock.calls.some((c) => /FROM store_prices/.test(c[0]))).toBe(false);
    });

    test('with storeId it returns that store price, aisle and unit', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({
          rows: [{
            price: '1.97', regular_price: null, unit_price: '0.25', unit_price_uom: 'oz',
            price_uom: null, is_weight_based: false, aisle_number: 'A26',
            source: 'walk_scan', updated_at: '2026-12-15T00:00:00.000Z',
            store_name: 'Walmart Supercenter',
          }],
        })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail?storeId=${STORE}`);
      expect(body.storePrice).toMatchObject({
        storeId: STORE,
        storeName: 'Walmart Supercenter',
        price: 1.97,
        unitPrice: 0.25,
        unitPriceUom: 'oz',
        aisleNumber: 'A26',
        isWeightBased: false,
      });
    });

    test('weight-based rows keep the unit the price is quoted in', async () => {
      query
        .mockResolvedValueOnce({ rows: [{ ...PRODUCT_ROW, name: 'Fresh Bananas' }] })
        .mockResolvedValueOnce({
          rows: [{
            price: '0.50', regular_price: null, unit_price: '0.50', unit_price_uom: 'lb',
            price_uom: 'lb', is_weight_based: true, aisle_number: 'A1',
            source: 'walk_scan', updated_at: '2026-12-15T00:00:00.000Z',
            store_name: 'Walmart Supercenter',
          }],
        })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail?storeId=${STORE}`);
      // 0.50 is a RATE, not what the shopper pays. The unit has to survive.
      expect(body.storePrice.priceUom).toBe('lb');
      expect(body.storePrice.isWeightBased).toBe(true);
    });
  });

  describe('retailer listing facts', () => {
    test('surfaces rating, stock, SNAP and pack size', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({
          rows: [{
            observed_date: '2026-12-01', price_usd: '1.97', price_uom: null,
            is_weight_based: false, estimated_price_usd: null, estimated_weight_lb: null,
            unit_price_value: '0.25', unit_price_uom: 'oz',
            previous_price_usd: null, regular_price_usd: null,
            aisle: 'A26', inventory_status: 'In stock', rating: '4.6', review_count: 1203,
            snap_eligible: true, pack_count: null, variation: '8 oz',
            description: 'Shredded mozzarella cheese.', product_url: 'https://example.test/x',
            source: 'walmart_listing',
          }],
        })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(body.listing).toMatchObject({
        rating: 4.6,
        reviewCount: 1203,
        inventoryStatus: 'In stock',
        snapEligible: true,
        variation: '8 oz',
        unitPrice: 0.25,
        unitPriceUom: 'oz',
      });
    });

    test('survives a database without the product_listings table', async () => {
      const missingTable = Object.assign(new Error('relation does not exist'), { code: '42P01' });
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockRejectedValueOnce(missingTable)
        .mockResolvedValueOnce({ rows: [] });
      const { status, body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(status).toBe(200);
      expect(body.listing).toBeNull();
      expect(body.product.name).toBe(PRODUCT_ROW.name);
    });

    test('a real database error is not swallowed as a missing table', async () => {
      const boom = Object.assign(new Error('connection reset'), { code: '08006' });
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockRejectedValueOnce(boom);
      const { status, body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(status).toBe(500);
      expect(body.error).toBe('Failed to load product detail');
    });
  });

  describe('nutrition', () => {
    test('is null when the product has none, so the app renders no panel', async () => {
      query
        .mockResolvedValueOnce({ rows: [PRODUCT_ROW] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(body.nutrition).toBeNull();
    });

    test('is served as a structured panel, not as a label photo', async () => {
      const withPanel = {
        ...PRODUCT_ROW,
        ingredients: 'CULTURED PASTEURIZED MILK, SALT, ENZYMES',
        nutrition: {
          source: 'walmart_catalog_prior',
          calories: '80',
          serving_size: '1/4 cup (28g)',
          panel: {
            calorieInfo: { mainNutrient: { name: 'Calories', amount: '80', dvp: '' } },
            servingInfo: { values: [{ name: 'Serving Size', value: '1/4 cup (28g)' }] },
            keyNutrients: {
              values: [{ mainNutrient: { name: 'Total Fat', amount: '4.5g', dvp: '6%' } }],
            },
          },
        },
      };
      query
        .mockResolvedValueOnce({ rows: [withPanel] })
        .mockResolvedValueOnce({ rows: [] })
        .mockResolvedValueOnce({ rows: [] });
      const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
      expect(body.nutrition.shape).toBe('panel');
      expect(body.nutrition.servingSize).toBe('1/4 cup (28g)');
      expect(body.nutrition.rows[0]).toEqual({
        name: 'Total Fat', amount: '4.5g', dailyValue: '6%', indent: 0,
      });
      expect(body.nutrition.ingredients).toBe('CULTURED PASTEURIZED MILK, SALT, ENZYMES');
      expect(body.nutrition.source).toBe('walmart_catalog_prior');
    });
  });
});

describe('an unread allergen panel is not a clean one', () => {
  // THE BUG THIS PINS. The response did `allergens: p.allergens || []` with
  // nothing alongside it, so a product whose label has never been read came
  // back identical to one read and found clear - an empty list either way.
  // 1326 of 1361 products are unread, so the app was being told that almost
  // the whole catalogue contains no allergens.
  const withAllergens = (over) => ({ ...PRODUCT_ROW, ...over });

  const fetchDetail = async (row) => {
    query
      .mockResolvedValueOnce({ rows: [row] })   // product
      .mockResolvedValueOnce({ rows: [] })      // listing
      .mockResolvedValueOnce({ rows: [] });     // images
    const { body } = await call(app(), `/api/products/${BARCODE}/detail`);
    return body.product;
  };

  test('never screened: empty list, but the status says so', async () => {
    const p = await fetchDetail(withAllergens({
      allergens: null, allergen_screen_status: 'not_screened', allergen_traces: null,
    }));
    expect(p.allergens).toEqual([]);
    expect(p.allergenScreenStatus).toBe('not_screened');
  });

  test('screened and clean: the same empty list, a DIFFERENT status', async () => {
    const p = await fetchDetail(withAllergens({
      allergens: [], allergen_screen_status: 'ingredients', allergen_traces: [],
    }));
    expect(p.allergens).toEqual([]);
    expect(p.allergenScreenStatus).toBe('ingredients');
    // The two cases are only distinguishable because of this field.
  });

  test('a declared panel reports its allergens and its basis', async () => {
    const p = await fetchDetail(withAllergens({
      allergens: ['dairy', 'wheat'], allergen_screen_status: 'declared', allergen_traces: [],
    }));
    expect(p.allergens).toEqual(['dairy', 'wheat']);
    expect(p.allergenScreenStatus).toBe('declared');
  });

  test('traces come back separately, never folded into allergens', async () => {
    const p = await fetchDetail(withAllergens({
      allergens: ['peanuts'], allergen_screen_status: 'declared',
      allergen_traces: ['tree nuts'],
    }));
    expect(p.allergens).toEqual(['peanuts']);
    expect(p.allergenTraces).toEqual(['tree nuts']);
    expect(p.allergens).not.toContain('tree nuts');
  });

  test('a row predating the columns still answers, defaulting to not_screened', async () => {
    const p = await fetchDetail(PRODUCT_ROW);   // no allergen_* keys at all
    expect(p.allergenScreenStatus).toBe('not_screened');
    expect(p.allergenTraces).toEqual([]);
  });
});
