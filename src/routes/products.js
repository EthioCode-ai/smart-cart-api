// src/routes/products.js
// ============================================================
// Products Routes — barcode lookup via Open Food Facts API
// ============================================================
const express = require('express');
const { query, successResponse, errorResponse } = require('../models/db');
const { optionalAuth, authenticate } = require('../middleware/auth');
const { writeMarketPrice } = require('../services/marketPriceWriter');
const { formatScopeSql } = require('../utils/marketScope');
const { headNounForms } = require('../utils/ingredientMatch');
const screeningService = require('../services/screeningService');
const { tierAlerts } = require('../utils/additiveScreen');
const { validatePriceWrite } = require('../utils/priceValidator');
const { awardPoints, POINT_VALUES } = require('../services/pointsService');
const fraudDetector = require('../services/fraudDetector');
const {
  extractSearchIntel,
  scoreProductForSearch,
  HARD_EXCLUDE,
} = require('../services/visionIntel');
const { normalizeNutrition } = require('../utils/nutritionPanel');
const { resolveUnitPrice } = require('../utils/unitPrice');
const { resolveProductKey, isUsableBarcode, rejectionReason } = require('../utils/barcodeKey');
const router = express.Router();

// ── Cloudinary Setup ─────────────────────────────────────────
const cloudinary = require('cloudinary').v2;
cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const uploadToCloudinary = async (base64Image, barcode) => {
  try {
    if (!process.env.CLOUDINARY_CLOUD_NAME) {
      console.warn('Cloudinary not configured — skipping image upload');
      return null;
    }
    const result = await cloudinary.uploader.upload(
      `data:image/jpeg;base64,${base64Image}`,
      {
        folder: 'smart-cart/products',
        public_id: `product_${barcode}_${Date.now()}`,
        transformation: [
          { width: 400, height: 400, crop: 'limit', quality: 'auto:good', format: 'webp' }
        ],
      }
    );
    return result.secure_url;
  } catch (err) {
    console.error('Cloudinary upload error:', err.message);
    return null;
  }
};

// ── Category mapping from Open Food Facts tags ─────────────
const mapCategory = (categories) => {
  if (!categories) return 'grocery';
  const cat = categories.toLowerCase();
  if (cat.includes('dairy') || cat.includes('milk') || cat.includes('cheese') || cat.includes('yogurt')) return 'dairy';
  if (cat.includes('meat') || cat.includes('beef') || cat.includes('chicken') || cat.includes('pork') || cat.includes('poultry')) return 'meat';
  if (cat.includes('seafood') || cat.includes('fish') || cat.includes('shrimp')) return 'seafood';
  if (cat.includes('fruit') || cat.includes('vegetable') || cat.includes('produce') || cat.includes('salad')) return 'produce';
  if (cat.includes('bread') || cat.includes('baked') || cat.includes('bakery') || cat.includes('pastry')) return 'bakery';
  if (cat.includes('frozen')) return 'frozen';
  if (cat.includes('beverage') || cat.includes('drink') || cat.includes('juice') || cat.includes('soda') || cat.includes('water')) return 'beverages';
  if (cat.includes('snack') || cat.includes('chip') || cat.includes('cookie') || cat.includes('cracker')) return 'snacks';
  if (cat.includes('cereal') || cat.includes('breakfast')) return 'breakfast';
  if (cat.includes('sauce') || cat.includes('condiment') || cat.includes('spice') || cat.includes('seasoning')) return 'condiments';
  if (cat.includes('canned') || cat.includes('soup')) return 'canned';
  if (cat.includes('pasta') || cat.includes('rice') || cat.includes('grain') || cat.includes('noodle')) return 'pasta & grains';
  if (cat.includes('organic') || cat.includes('health') || cat.includes('natural')) return 'organic';
  if (cat.includes('baby')) return 'baby';
  if (cat.includes('pet')) return 'pet';
  if (cat.includes('clean') || cat.includes('paper') || cat.includes('household')) return 'household';
  return 'grocery';
};

// ── POST /api/products/lookup ───────────────────────────────
// Looks up a barcode using Open Food Facts (free, no API key needed)

// ── GET /api/products/by-barcode ───────────────────────────────
// Local DB-only barcode lookup (no external APIs)
router.get('/by-barcode', optionalAuth, async (req, res) => {
  try {
    // storeId is optional and additive: with it the market price is scoped to
    // that store's chain+format, without it the lookup stays zone-only.
    const { barcode, lat, lng, storeId } = req.query;
    if (!barcode) {
      return errorResponse(res, 400, 'Barcode is required');
    }
    const result = await query(
      `SELECT p.*,
        (SELECT json_agg(json_build_object(
          'storeId', sp.store_id,
          'storeName', s.name,
          'price', sp.price,
          'unitPrice', sp.unit_price,
          'regularPrice', sp.regular_price,
          'updatedAt', sp.updated_at
        ))
        FROM store_prices sp
        JOIN stores s ON sp.store_id = s.id
        WHERE sp.barcode = p.barcode
        ) as store_prices
       FROM products p
       WHERE p.barcode = $1
         AND p.is_age_restricted = FALSE`,
      [barcode]
    );
    if (result.rows.length === 0) {
      return successResponse(res, { found: false, product: null });
    }
    const p = result.rows[0];
    let marketPrice = null;

    // Check market price within 50 miles if location provided
    if (lat && lng) {
      try {
        const mpResult = await query(
          `SELECT price, unit_price, regular_price,
             (6371 * acos(
               cos(radians($2)) * cos(radians(COALESCE(anchor_latitude, latitude))) *
               cos(radians(COALESCE(anchor_longitude, longitude)) - radians($3)) +
               sin(radians($2)) * sin(radians(COALESCE(anchor_latitude, latitude)))
             )) AS distance_km
           FROM market_prices
           WHERE barcode = $1
             AND (6371 * acos(
               cos(radians($2)) * cos(radians(COALESCE(anchor_latitude, latitude))) *
               cos(radians(COALESCE(anchor_longitude, longitude)) - radians($3)) +
               sin(radians($2)) * sin(radians(COALESCE(anchor_latitude, latitude)))
             )) < 80.5
             AND ${formatScopeSql(4)}
           ORDER BY distance_km
           LIMIT 1`,
          [barcode, parseFloat(lat), parseFloat(lng), storeId || null]
        );
        if (mpResult.rows.length > 0) {
          marketPrice = {
            price: parseFloat(mpResult.rows[0].price),
            unitPrice: mpResult.rows[0].unit_price ? parseFloat(mpResult.rows[0].unit_price) : null,
            regularPrice: mpResult.rows[0].regular_price ? parseFloat(mpResult.rows[0].regular_price) : null,
            distanceKm: parseFloat(mpResult.rows[0].distance_km),
          };
        }
      } catch (mpErr) {
        console.error('Market price lookup error:', mpErr.message);
      }
    }

    const bestPrice = marketPrice ? marketPrice.price : (parseFloat(p.price) || 0);

    successResponse(res, {
      found: true,
      product: {
        id: p.id,
        barcode: p.barcode,
        name: p.name,
        brand: p.brand || null,
        category: p.category,
        price: bestPrice,
        basePrice: parseFloat(p.price) || 0,
        marketPrice: marketPrice,
        imageUrl: p.image_url,
        storePrices: p.store_prices || [],
        priceSource: marketPrice ? 'market' : 'catalog',
      },
    });
  } catch (error) {
    console.error('By-barcode lookup error:', error);
    errorResponse(res, 500, 'Failed to look up product');
  }
});

router.post('/lookup', optionalAuth, async (req, res) => {
  try {
    const { barcode, type } = req.body;

    if (!barcode) {
      return errorResponse(res, 400, 'Barcode is required');
    }

    // Clean barcode — strip whitespace
    const cleanBarcode = barcode.trim();

    // ── Handle QR codes that contain URLs (e.g., Walmart, Target) ──
    const isUrl = cleanBarcode.startsWith('http') || cleanBarcode.includes('w-mt.co') || cleanBarcode.includes('wmt.co') || cleanBarcode.includes('walmart.com') || cleanBarcode.includes('target.com') || cleanBarcode.includes('samsclub.com') || cleanBarcode.includes('kroger.com');
    if (isUrl) {
      const fullUrl = cleanBarcode.startsWith('http') ? cleanBarcode : `https://${cleanBarcode}`;
      let productName = null;
      let productId = null;
      let brand = null;
      let productPrice = 0;
      let productImage = null;
      let source = 'qr_url';

      // Walmart shortened URLs: w-mt.co/q/... → follow redirect to get product ID
      if (fullUrl.includes('w-mt.co') || fullUrl.includes('wmt.co')) {
        try {
          const redirectRes = await fetch(fullUrl, { redirect: 'manual' });
          const redirectUrl = redirectRes.headers.get('location') || '';

          // Extract Walmart product ID from redirect URL
          const idMatch = redirectUrl.match(/\/ip\/[^/]*?\/(\d+)/);
          if (idMatch) {
            productId = idMatch[1];

            // Try UPCitemdb search by Walmart product ID
            try {
              const searchRes = await fetch(`https://api.upcitemdb.com/prod/trial/search?s=${productId}&type=product`);
              const searchData = await searchRes.json();
              if (searchData.items && searchData.items.length > 0) {
                const item = searchData.items[0];
                productName = item.title;
                brand = item.brand || null;
                productPrice = item.lowest_recorded_price || 0;
                productImage = (item.images && item.images.length > 0) ? item.images[0] : null;
                source = 'walmart_qr';
              }
            } catch (searchErr) {
              // UPCitemdb search failed
            }

            // If UPCitemdb didn't find it, use the URL slug as fallback
            if (!productName) {
              const slugMatch = redirectUrl.match(/\/ip\/([^/?]+)/);
              if (slugMatch && slugMatch[1].length > 3 && slugMatch[1] !== 'seort') {
                productName = slugMatch[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
              } else {
                productName = `Walmart Product #${productId}`;
              }
              source = 'walmart_qr';
            }
          }
        } catch (redirErr) {
          console.error('Walmart QR error:', redirErr);
        }
      }

   
      // Walmart: https://www.walmart.com/ip/Great-Value-Whole-Milk-1-Gallon/123456789
      const walmartMatch = cleanBarcode.match(/walmart\.com\/ip\/([^/]+?)(?:\/(\d+))?(?:\?|$)/);
      if (walmartMatch) {
        const slug = walmartMatch[1];
        productId = walmartMatch[2] || slug;
        // Convert URL slug to readable name: "Great-Value-Whole-Milk" → "Great Value Whole Milk"
        productName = slug.replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        source = 'walmart_qr';
      }

      // Target: https://www.target.com/p/product-name/-/A-12345678
      const targetMatch = cleanBarcode.match(/target\.com\/p\/([^/]+)\/-\/A-(\d+)/);
      if (targetMatch) {
        productName = targetMatch[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        productId = targetMatch[2];
        source = 'target_qr';
      }

      // Sam's Club: https://www.samsclub.com/p/product-name/prod12345678
      const samsMatch = cleanBarcode.match(/samsclub\.com\/p\/([^/]+)\/(\w+)/);
      if (samsMatch) {
        productName = samsMatch[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        productId = samsMatch[2];
        source = 'samsclub_qr';
      }

      // Kroger: https://www.kroger.com/p/product-name/0001234567890
      const krogerMatch = cleanBarcode.match(/kroger\.com\/p\/([^/]+)\/(\d+)/);
      if (krogerMatch) {
        productName = krogerMatch[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        productId = krogerMatch[2];
        source = 'kroger_qr';
      }

      if (productName) {
        return successResponse(res, {
          product: {
            name: productName,
            brand: brand,
            category: 'grocery',
            price: productPrice,
            barcode: productId || cleanBarcode,
            imageUrl: productImage,
          },
          source,
        });
      }

      // Unknown URL — return what we can
      return successResponse(res, {
        product: null,
        message: 'Unrecognized QR code URL',
        url: cleanBarcode,
      });
    }

    // Check local cache first, supplement with store-specific crowdsourced prices
    const cached = await query(
      'SELECT * FROM products WHERE barcode = $1 AND is_age_restricted = FALSE',
      [cleanBarcode]
    );

    // Get store-specific price (prefer same store, fallback to any store)
    const storeId = req.body.storeId || null;
    let storeSpecificPrice = null;
    try {
      if (storeId) {
        // First: exact store match
       const exactMatch = await query(
          'SELECT price, regular_price, confidence FROM store_prices WHERE barcode = $1 AND store_id = $2',
          [cleanBarcode, storeId]
        );
        if (exactMatch.rows.length > 0) {
          storeSpecificPrice = exactMatch.rows[0];
        }
      }
      // Step 2: Same-chain nearby store (propagation with confidence decay)
      if (!storeSpecificPrice && storeId) {
        try {
          const nearbyChain = await query(
            `SELECT sp.price, sp.regular_price, sp.store_id,
                    s.name AS store_name,
                    (6371 * acos(
                      cos(radians(ref.latitude)) * cos(radians(s.latitude)) *
                      cos(radians(s.longitude) - radians(ref.longitude)) +
                      sin(radians(ref.latitude)) * sin(radians(s.latitude))
                    )) AS distance_km
             FROM store_prices sp
             JOIN stores s ON s.id = sp.store_id
             JOIN stores ref ON ref.id = $2
             WHERE sp.barcode = $1
               AND sp.store_id != $2
               AND LOWER(SPLIT_PART(s.name, ' ', 1)) = LOWER(SPLIT_PART(ref.name, ' ', 1))
               AND sp.updated_at > NOW() - INTERVAL '14 days'
             ORDER BY distance_km ASC
             LIMIT 1`,
            [cleanBarcode, storeId]
          );
          if (nearbyChain.rows.length > 0) {
            const row = nearbyChain.rows[0];
            const distKm = parseFloat(row.distance_km);
            // Confidence decay: 0-16km=0.95, 16-48km=0.85, 48-160km=0.70
            let confidence = 0.95;
            if (distKm > 16) confidence = 0.85;
            if (distKm > 48) confidence = 0.70;
            if (distKm > 160) confidence = 0; // too far, don't propagate

            if (confidence > 0) {
              storeSpecificPrice = { price: row.price, regular_price: row.regular_price };
              // Save propagated price to this store's cache
              query(
                `INSERT INTO store_prices (store_id, barcode, price, regular_price, source, scanned_by, propagated_from, confidence)
                 VALUES ($1, $2, $3, $4, 'propagated', $5, $6, $7)
                 ON CONFLICT (store_id, barcode) DO NOTHING`,
                [storeId, cleanBarcode, row.price, row.regular_price, req.user?.id || null, row.store_id, confidence]
              ).catch(() => {});
            }
          }
        } catch (propErr) {
          // Propagation failed, continue to fallback
        }
      }

      // Step 3: Fallback — most recent price from any store
      if (!storeSpecificPrice) {
        const anyStore = await query(
          'SELECT price, regular_price, confidence FROM store_prices WHERE barcode = $1 ORDER BY updated_at DESC LIMIT 1',
          [cleanBarcode]
        );
        if (anyStore.rows.length > 0) {
          storeSpecificPrice = anyStore.rows[0];
        }
      }
    } catch (spErr) {
      // store_prices check failed, continue
    }

    // Apply crowdsourced price to cached product
    let priceConfidence = 1.00;
    if (cached.rows.length > 0 && storeSpecificPrice) {
      cached.rows[0].price = storeSpecificPrice.price;
      priceConfidence = parseFloat(storeSpecificPrice.confidence ?? 1.00);
    }

    if (cached.rows.length > 0) {
      const row = cached.rows[0];

      return successResponse(res, {
        product: {
          name: row.name,
          brand: row.brand,
          category: row.category,
          price: parseFloat(row.price) || 0,
          barcode: row.barcode,
          imageUrl: row.image_url,
          ingredients: row.ingredients || null,
          // Label screening is deliberately NOT here. This is POST /lookup,
          // the cache-first scan path with a stated under-two-seconds promise,
          // and the scan result does not display a finding. Two extra queries
          // on every scan for data nobody reads is the wrong trade. The
          // screening lives on GET /:barcode/detail, which is where somebody
          // has actually opened the product to look at it.
          allergens: row.allergens || [],
          dietaryTags: row.dietary_tags || [],
          confidence: priceConfidence,
        },
        source: 'cache',
      });
    }

    // Query Open Food Facts API
    const url = `https://world.openfoodfacts.org/api/v2/product/${cleanBarcode}.json`;
    const response = await fetch(url);
    const data = await response.json();

    if (data.status !== 1 || !data.product) {
      // Fallback: try UPCitemdb (free trial, 100 lookups/day)
      try {
        const upcRes = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${cleanBarcode}`);
        const upcData = await upcRes.json();

        if (upcData.code === 'OK' && upcData.items && upcData.items.length > 0) {
          const item = upcData.items[0];
          const upcProduct = {
            name: item.title || 'Unknown Product',
            brand: item.brand || null,
            category: mapCategory(item.category || ''),
            price: item.lowest_recorded_price || 0,
            barcode: cleanBarcode,
            imageUrl: (item.images && item.images.length > 0) ? item.images[0] : null,
          };

          // Cache in local DB
          query(
            `INSERT INTO products (barcode, name, brand, category, price, image_url)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (barcode) DO UPDATE SET
               name = EXCLUDED.name,
               brand = EXCLUDED.brand,
               category = EXCLUDED.category,
               price = EXCLUDED.price,
               image_url = EXCLUDED.image_url,
               updated_at = NOW()`,
            [cleanBarcode, upcProduct.name, upcProduct.brand, upcProduct.category, upcProduct.price, upcProduct.imageUrl]
          ).catch(() => {});

          // Save to store_prices if store context exists
          if (storeId && upcProduct.price > 0) {
            query(
              `INSERT INTO store_prices (store_id, barcode, price, source, scanned_by)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (store_id, barcode) DO UPDATE SET
                 price = CASE WHEN $3 <> store_prices.price THEN $3 ELSE store_prices.price END,
                 source = $4,
                 scanned_by = $5,
                 updated_at = NOW()`,
              [storeId, cleanBarcode, upcProduct.price, 'barcode_scan', req.user?.id || null]
            ).catch(() => {});
          }
          return successResponse(res, { product: upcProduct, source: 'upcitemdb' });
        }
      } catch (upcErr) {
        console.error('UPCitemdb fallback error:', upcErr);
      }

      return successResponse(res, { product: null, message: 'Product not found' });
    }

    const p = data.product;
    const productName = p.product_name || p.product_name_en || 'Unknown Product';
    const brand = p.brands || null;
    const categories = p.categories || p.categories_tags?.join(', ') || '';
    const category = mapCategory(categories);
    const imageUrl = p.image_front_url || p.image_url || null;
    const quantity = p.quantity || null;

    // ── Extract ingredients & allergens from Open Food Facts ──
    const ingredients = p.ingredients_text || p.ingredients_text_en || null;

    // Parse allergens from tags: ["en:milk", "en:gluten"] → ["dairy", "wheat"]
    const allergenMap = {
      'milk': 'dairy', 'lactose': 'dairy',
      'eggs': 'eggs', 'egg': 'eggs',
      'peanuts': 'peanuts', 'peanut': 'peanuts',
      'nuts': 'tree nuts', 'tree-nuts': 'tree nuts', 'almonds': 'tree nuts', 'cashews': 'tree nuts', 'walnuts': 'tree nuts', 'pecans': 'tree nuts',
      'wheat': 'wheat', 'gluten': 'wheat',
      'soybeans': 'soy', 'soy': 'soy', 'soya': 'soy',
      'fish': 'fish',
      'shellfish': 'shellfish', 'crustaceans': 'shellfish', 'shrimp': 'shellfish',
      'sesame': 'sesame', 'sesame-seeds': 'sesame',
    };
    const rawAllergens = [
      ...(p.allergens_tags || []),
      ...(p.traces_tags || []),
    ].map(tag => tag.replace('en:', '').toLowerCase());
    const allergens = [...new Set(
      rawAllergens.map(a => allergenMap[a] || null).filter(Boolean)
    )];

    // Parse dietary tags from labels: ["en:organic", "en:vegan"] → ["organic", "vegan"]
    const dietaryMap = {
      'organic': 'organic', 'vegan': 'vegan', 'vegetarian': 'vegetarian',
      'gluten-free': 'gluten-free', 'kosher': 'kosher', 'halal': 'halal',
      'sugar-free': 'sugar-free', 'no-sugar-added': 'sugar-free',
      'lactose-free': 'lactose-free', 'dairy-free': 'dairy-free',
      'keto': 'keto', 'paleo': 'paleo', 'low-sodium': 'low-sodium',
      'no-gluten': 'gluten-free', 'sans-gluten': 'gluten-free',
    };
    const rawLabels = (p.labels_tags || []).map(tag => tag.replace('en:', '').toLowerCase());
    const dietaryTags = [...new Set(
      rawLabels.map(l => dietaryMap[l] || null).filter(Boolean)
    )];

    const product = {
      name: brand ? `${brand} ${productName}` : productName,
      brand: brand,
      category: category,
      price: 0,
      barcode: cleanBarcode,
      imageUrl: imageUrl,
      quantity: quantity,
      ingredients: ingredients,
      allergens: allergens,
      dietaryTags: dietaryTags,
      nutrition: {
        calories: p.nutriments?.['energy-kcal_100g'] || null,
        fat: p.nutriments?.fat_100g || null,
        carbs: p.nutriments?.carbohydrates_100g || null,
        protein: p.nutriments?.proteins_100g || null,
        sugar: p.nutriments?.sugars_100g || null,
        sodium: p.nutriments?.sodium_100g || null,
      },
    };

    // Supplement with UPCitemdb for price data
    if (!product.price || product.price === 0) {
      try {
        const upcRes = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${cleanBarcode}`);
        const upcData = await upcRes.json();
        if (upcData.code === 'OK' && upcData.items && upcData.items.length > 0) {
          const item = upcData.items[0];
          if (item.lowest_recorded_price) product.price = item.lowest_recorded_price;
          if (!product.imageUrl && item.images && item.images.length > 0) product.imageUrl = item.images[0];
        }
      } catch (upcErr) {
        // UPCitemdb supplement failed, continue without price
      }
    }

    // Cache in local DB (non-blocking)
    query(
      `INSERT INTO products (barcode, name, brand, category, price, image_url, nutrition, ingredients, allergens, dietary_tags)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (barcode) DO UPDATE SET
         name = EXCLUDED.name,
         brand = EXCLUDED.brand,
         category = EXCLUDED.category,
         price = COALESCE(NULLIF(EXCLUDED.price, 0), products.price),
         image_url = COALESCE(EXCLUDED.image_url, products.image_url),
         ingredients = COALESCE(EXCLUDED.ingredients, products.ingredients),
         allergens = COALESCE(EXCLUDED.allergens, products.allergens),
         dietary_tags = COALESCE(EXCLUDED.dietary_tags, products.dietary_tags),
         updated_at = NOW()`,
      [cleanBarcode, product.name, brand, category, product.price, product.imageUrl || imageUrl, JSON.stringify(product.nutrition), ingredients, allergens.length > 0 ? allergens : null, dietaryTags.length > 0 ? dietaryTags : null]
    ).catch(() => {});

   // Apply crowdsourced store price if API didn't return one
    if ((!product.price || product.price === 0) && storeSpecificPrice) {
      product.price = parseFloat(storeSpecificPrice.price);
    }

    // Save to store_prices if we have a store context and any price
    if (storeId && product.price > 0) {
      query(
        `INSERT INTO store_prices (store_id, barcode, price, source, scanned_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (store_id, barcode) DO UPDATE SET
           price = CASE WHEN $3 <> store_prices.price THEN $3 ELSE store_prices.price END,
           source = $4,
           scanned_by = $5,
           updated_at = NOW()`,
        [storeId, cleanBarcode, product.price, 'barcode_scan', req.user?.id || null]
      ).catch(() => {});
    }

    successResponse(res, { product, source: 'open_food_facts' });
  } catch (error) {
    console.error('Product lookup error:', error);
    errorResponse(res, 500, 'Failed to look up product');
  }
});

// ── GET /api/products/search ────────────────────────────────
// Search Open Food Facts by name
router.get('/search', optionalAuth, async (req, res) => {
  try {
    const { q, limit = 10 } = req.query;

    if (!q || q.trim().length < 2) {
      return successResponse(res, { products: [] });
    }

    const url = `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&json=1&page_size=${limit}`;
    const response = await fetch(url);
    const data = await response.json();

    const products = (data.products || []).map((p) => ({
      name: p.product_name || p.product_name_en || 'Unknown',
      brand: p.brands || null,
      category: mapCategory(p.categories || ''),
      barcode: p.code || null,
      imageUrl: p.image_front_small_url || null,
    }));

    successResponse(res, { products });
  } catch (error) {
    console.error('Product search error:', error);
    errorResponse(res, 500, 'Failed to search products');
  }
});

// ── GET /api/products/brand-options ────────────────────────────
// Returns matching products with brands and store prices for list item selection
router.get('/brand-options', optionalAuth, async (req, res) => {
  try {
    const { q, storeId, lat, lng, limit = 20, category } = req.query;
    if (!q || q.trim().length < 2) {
      return successResponse(res, { options: [] });
    }

    // SCA v2.0.9: optional category filter. When the caller knows the
    // editing item's department (the frontend BrandPickerModal passes
    // brandPickerItem.department/category), filter to products in that
    // same category. This is what eliminates the "Ragu search returns
    // hummus and veggie fries" noise - the noise still substring-matches
    // on individual words like 'roasted', but a category filter cuts it.
    const categoryFilter = category && category.trim().length > 0 ? category.trim() : null;

    const words = q.trim().toLowerCase().split(/\s+/).filter(w => w.length >= 2);
    const searchTerm = `%${q.trim().toLowerCase()}%`;
   

    // Search local products with store prices
    let queryText, params;

    // SCA: category filter clauses spliced in only when categoryFilter is set.
    // BACKFILL-TOLERANT: we include p.category = 'grocery' as a passthrough
    // so products the worker hasn't categorized yet still appear. Without
    // this, during the ~hour backfill window the filter excludes most of
    // the catalog and the picker returns an empty modal (Avi-reported
    // 2026-06-04). As backfill completes, 'grocery' rows shrink to ~0
    // and the filter becomes increasingly tight on its own.
    const catClause = categoryFilter
      ? ` AND (LOWER(p.category) = LOWER($CAT_IDX) OR LOWER(p.category) = 'grocery') `
      : '';

    if (storeId) {
      // Prefer prices from the specified store, fall back to any store
      const catParamIdx = 4;
      queryText = `
        SELECT DISTINCT ON (p.id)
          p.id, p.name, p.brand, p.category, p.barcode, p.image_url, p.product_intel,
          p.department, p.subcategory, p.product_type,
          pl.rating, pl.review_count, pl.snap_eligible, pl.inventory_status,
          -- AISLE IS STORE-SPECIFIC. product_listings holds one listing per
          -- barcode, all scraped at store 100; its aisle agrees with #100 on
          -- all 228 rows and disagrees with Neighborhood Market #2686 on 173
          -- of 197. Prefer the aisle observed at the store the caller named
          -- and fall back to nothing - a wrong aisle is worse than no aisle.
          sp_store.aisle_number AS aisle,
          COALESCE(sp_store.price, sp_any.price, p.price) AS price,
          COALESCE(sp_store.regular_price, sp_any.regular_price) AS regular_price,
          COALESCE(sp_store.unit_price, sp_any.unit_price) AS unit_price,
          -- the unit a unit_price is expressed in. Without it the client
          -- cannot render it: real values include oz, fl oz, lb, ea, bunch.
          COALESCE(sp_store.unit_price_uom, sp_any.unit_price_uom, p.unit_price_uom) AS unit_price_uom,
          -- the catalogue keeps four decimal places where store_prices keeps
          -- two; resolveUnitPrice serves whichever is precise and in the
          -- same unit, so cheap per-ounce rates are not rounded 25% high.
          p.unit_price AS product_unit_price,
          p.unit_price_uom AS product_unit_price_uom,
          CASE
            WHEN sp_store.price IS NOT NULL THEN 'store'
            WHEN sp_any.price IS NOT NULL THEN 'other_store'
            ELSE 'product'
          END AS price_source
        FROM products p
        LEFT JOIN store_prices sp_store
          ON sp_store.barcode = p.barcode AND sp_store.store_id = $2
        LEFT JOIN LATERAL (
          SELECT price, regular_price, unit_price, unit_price_uom
          FROM store_prices
          WHERE barcode = p.barcode AND store_id != $2
          ORDER BY updated_at DESC
          LIMIT 1
        ) sp_any ON true
        LEFT JOIN LATERAL (
          SELECT rating, review_count, aisle, snap_eligible, inventory_status
          FROM product_listings
          WHERE barcode = p.barcode
          ORDER BY observed_date DESC NULLS LAST
          LIMIT 1
        ) pl ON true
        WHERE (LOWER(p.name) LIKE $1
          OR LOWER(p.brand) LIKE $1
          OR LOWER(p.category) LIKE $1)
          AND p.is_age_restricted = FALSE
          ${catClause.replace('$CAT_IDX', `$${catParamIdx}`)}
        ORDER BY p.id, sp_store.price NULLS LAST
        LIMIT $3
      `;
      params = [searchTerm, storeId, parseInt(limit)];
      if (categoryFilter) params.push(categoryFilter);
    } else {
      const catParamIdx = 3;
      queryText = `
        SELECT DISTINCT ON (p.id)
          p.id, p.name, p.brand, p.category, p.barcode, p.image_url, p.product_intel,
          p.department, p.subcategory, p.product_type,
          pl.rating, pl.review_count, pl.snap_eligible, pl.inventory_status,
          -- No store named, so no aisle. product_listings' aisle is store
          -- 100's and would be wrong at any other store; until 2686 was
          -- loaded #100 was the only priced store, which is why serving it
          -- unconditionally looked correct. See the storeId branch above.
          NULL::varchar AS aisle,
          COALESCE(sp.price, p.price) AS price,
          sp.regular_price,
          sp.unit_price,
          COALESCE(sp.unit_price_uom, p.unit_price_uom) AS unit_price_uom,
          p.unit_price AS product_unit_price,
          p.unit_price_uom AS product_unit_price_uom,
          CASE WHEN sp.price IS NOT NULL THEN 'store' ELSE 'product' END AS price_source
        FROM products p
        LEFT JOIN LATERAL (
          SELECT price, regular_price, unit_price, unit_price_uom
          FROM store_prices
          WHERE barcode = p.barcode
          ORDER BY updated_at DESC
          LIMIT 1
        ) sp ON true
        LEFT JOIN LATERAL (
          SELECT rating, review_count, aisle, snap_eligible, inventory_status
          FROM product_listings
          WHERE barcode = p.barcode
          ORDER BY observed_date DESC NULLS LAST
          LIMIT 1
        ) pl ON true
        WHERE (LOWER(p.name) LIKE $1
          OR LOWER(p.brand) LIKE $1
          OR LOWER(p.category) LIKE $1)
          AND p.is_age_restricted = FALSE
          ${catClause.replace('$CAT_IDX', `$${catParamIdx}`)}
        ORDER BY p.id
        LIMIT $2
      `;
      params = [searchTerm, parseInt(limit)];
      if (categoryFilter) params.push(categoryFilter);
    }

    let result = await query(queryText, params);

    // ── Widen to OTHER BRANDS OF THE SAME THING ──
    // The Brand Picker asks "which brand of this?" and the caller passes the
    // item's full name. A full name LIKE-matches only itself, so this used to
    // fall straight through to an any-word OR match: for "Great Value Whole
    // Vitamin D Milk, Gallon" that returned Hunt's WHOLE Tomatoes, Ziploc
    // GALLON Bags and Great American Blackberry Cobbler. Only 4 of 20 rows
    // were milk.
    //
    // The catalogue already records what a product IS. Take product_type from
    // the row we matched (or from the query when nothing matched), reduce it
    // to its head noun, and return that whole category: "Milk" -> every milk,
    // which is the question actually being asked.
    if (result.rows.length < parseInt(limit) && words.length > 0) {
      try {
        const seedType = result.rows[0]?.product_type
          || result.rows[0]?.product_intel?.product_type
          || q;
        const catForms = headNounForms(seedType);
        if (catForms.length > 0) {
          const catResult = await query(
            `SELECT DISTINCT ON (p.id)
               p.id, p.name, p.brand, p.category, p.barcode, p.image_url, p.product_intel,
               p.department, p.subcategory, p.product_type,
               pl.rating, pl.review_count, pl.snap_eligible, pl.inventory_status,
               COALESCE(sp_store.price, p.price) AS price,
               sp_store.regular_price,
               COALESCE(sp_store.unit_price, p.unit_price) AS unit_price,
               COALESCE(sp_store.unit_price_uom, p.unit_price_uom) AS unit_price_uom,
               p.unit_price AS product_unit_price,
               p.unit_price_uom AS product_unit_price_uom,
               sp_store.aisle_number AS aisle,
               CASE WHEN sp_store.price IS NOT NULL THEN 'store' ELSE 'product' END AS price_source
             FROM products p
             LEFT JOIN store_prices sp_store
               ON sp_store.barcode = p.barcode AND sp_store.store_id = $2::uuid
             LEFT JOIN LATERAL (
               SELECT rating, review_count, snap_eligible, inventory_status
                 FROM product_listings WHERE barcode = p.barcode
                ORDER BY observed_date DESC NULLS LAST LIMIT 1
             ) pl ON true
            WHERE p.is_age_restricted = FALSE
              AND LOWER(regexp_replace(COALESCE(p.product_intel->>'product_type', p.product_type, ''),
                                       '^.*[[:space:]]', '')) = ANY($1::text[])
            ORDER BY p.id, sp_store.price NULLS LAST
            LIMIT $3`,
            [catForms, storeId || null, parseInt(limit)],
          );
          const seen = new Set(result.rows.map((r) => r.id));
          const add = catResult.rows.filter((r) => !seen.has(r.id));
          result = { rows: [...result.rows, ...add].slice(0, parseInt(limit)) };
        }
      } catch (catErr) {
        console.error('Brand-options category widening error:', catErr.message);
      }
    }

    // Last resort only. Still nothing, so try individual words. This is the
    // noisy path, so it now fires only when the category widening also came
    // back empty - i.e. the query names no catalogued category at all.
    if (result.rows.length === 0 && words.length > 0) {
      try {
        const wordConditions = words.map((_, i) => `(LOWER(p.name) LIKE $${i + 1} OR LOWER(p.brand) LIKE $${i + 1} OR LOWER(p.category) LIKE $${i + 1})`).join(' OR ');
        // SCA: category filter on the fallback path too. This is the path
        // that surfaced the Ragu->hummus/veggie-fries noise in Avi's
        // screenshot - per-word substring match catches anything with
        // "roasted" in the name. With category filter, those distinct-
        // category products are excluded.
        const wordParams = words.map(w => `%${w}%`);
        const catWordClause = categoryFilter
          ? ` AND (LOWER(p.category) = LOWER($${wordParams.length + 1}) OR LOWER(p.category) = 'grocery') `
          : '';
        if (categoryFilter) wordParams.push(categoryFilter);
        const wordResult = await query(
          `SELECT DISTINCT p.id, p.name, p.brand, p.category, p.barcode, p.image_url, p.product_intel, p.price,
             NULL as regular_price, p.unit_price, p.unit_price_uom,
             p.unit_price AS product_unit_price, p.unit_price_uom AS product_unit_price_uom,
             p.department, p.subcategory, p.product_type,
             pl.rating, pl.review_count, pl.snap_eligible, pl.inventory_status,
             -- see above: an aisle without a store is a guess
             NULL::varchar AS aisle,
             'product' as price_source
           FROM products p
           LEFT JOIN LATERAL (
             SELECT rating, review_count, aisle, snap_eligible, inventory_status
             FROM product_listings
             WHERE barcode = p.barcode
             ORDER BY observed_date DESC NULLS LAST
             LIMIT 1
           ) pl ON true
           WHERE (${wordConditions})
             AND p.is_age_restricted = FALSE
             ${catWordClause}
           LIMIT 20`,
          wordParams
        );
        const existingIds = new Set(result.rows.map(r => r.id));
        const newRows = wordResult.rows.filter(r => !existingIds.has(r.id));
        result = { rows: [...result.rows, ...newRows] };
      } catch (wordErr) {
        console.error('Word search fallback error:', wordErr.message);
      }
    }

    let options = result.rows.map(row => {
      const unit = resolveUnitPrice({
        preciseValue: row.product_unit_price,
        preciseUom: row.product_unit_price_uom,
        rowValue: row.unit_price,
        rowUom: row.unit_price_uom,
      });
      return {
        id: row.id,
        name: row.name,
        brand: row.brand || null,
        category: row.category,
        // Full taxonomy so the picker can show where a product sits, not
        // just its legacy category. Populated for 280 of 599 products.
        department: row.department || null,
        subcategory: row.subcategory || null,
        productType: row.product_type || null,
        // Retailer listing facts. Present for the 230 products that have a
        // product_listings row; null elsewhere, so the client must treat
        // every one of these as optional.
        rating: row.rating !== null && row.rating !== undefined ? parseFloat(row.rating) : null,
        reviewCount: row.review_count !== null && row.review_count !== undefined ? parseInt(row.review_count, 10) : null,
        aisle: row.aisle || null,
        snapEligible: typeof row.snap_eligible === 'boolean' ? row.snap_eligible : null,
        inventoryStatus: row.inventory_status || null,
        barcode: row.barcode,
        imageUrl: row.image_url,
        price: parseFloat(row.price) || 0,
        regularPrice: row.regular_price ? parseFloat(row.regular_price) : null,
        unitPrice: unit.value,
        // never send a unit price without the unit it is measured in
        unitPriceUom: unit.uom,
        priceSource: row.price_source,
        // _productIntel is internal to the re-rank step below; stripped
        // before the response so the frontend keeps the same contract.
        _productIntel: row.product_intel || null,
      };
    });

    // Overlay market prices if location provided
    if (lat && lng && options.length > 0) {
      try {
        const barcodes = options.filter(o => o.barcode).map(o => o.barcode);
        if (barcodes.length > 0) {
          const mpResult = await query(
            `SELECT DISTINCT ON (barcode) barcode, price, unit_price, unit_price_uom, regular_price
             FROM market_prices
             WHERE barcode = ANY($1)
               AND (6371 * acos(
                 cos(radians($2)) * cos(radians(COALESCE(anchor_latitude, latitude))) *
                 cos(radians(COALESCE(anchor_longitude, longitude)) - radians($3)) +
                 sin(radians($2)) * sin(radians(COALESCE(anchor_latitude, latitude)))
               )) < 80.5
               AND ${formatScopeSql(4)}
             ORDER BY barcode, (6371 * acos(
                 cos(radians($2)) * cos(radians(COALESCE(anchor_latitude, latitude))) *
                 cos(radians(COALESCE(anchor_longitude, longitude)) - radians($3)) +
                 sin(radians($2)) * sin(radians(COALESCE(anchor_latitude, latitude)))
               ))`,
            [barcodes, parseFloat(lat), parseFloat(lng), storeId || null]
          );
          const marketMap = {};
          mpResult.rows.forEach(mp => { marketMap[mp.barcode] = mp; });
          options = options.map(opt => {
            const mp = opt.barcode ? marketMap[opt.barcode] : null;
            // PRICES ARE STORE SPECIFIC. market_prices is anchored by
            // geography, not by store, and its radius is 80.5 km - inside
            // that it cannot tell two stores apart. Bentonville's
            // Neighborhood Market #2686 sits 3.2 km from Supercenter #100
            // and prices differently, so an unconditional overlay would
            // quietly replace a shelf price actually observed at the store
            // the caller asked about with one from a different store.
            //
            // So the overlay only fills a gap: it applies when we have no
            // store-observed price at all and are falling back to the
            // catalogue list price. A 'store' price (this store) and an
            // 'other_store' price (one identifiable store's real shelf) both
            // outrank a geographic aggregate and are left alone.
            //
            // This is latent rather than visible today: all 259 overlapping
            // market prices were written by the single Store 100 import, so
            // they agree with it to the cent. Loading a second store is what
            // makes them diverge.
            const fillsAGap = opt.priceSource === 'product';
            if (mp && fillsAGap) {
              return {
                ...opt,
                price: parseFloat(mp.price) || opt.price,
                unitPrice: mp.unit_price ? parseFloat(mp.unit_price) : opt.unitPrice,
                // keep the unit aligned with whichever unit price won
                unitPriceUom: mp.unit_price ? (mp.unit_price_uom || null) : opt.unitPriceUom,
                regularPrice: mp.regular_price ? parseFloat(mp.regular_price) : opt.regularPrice,
                priceSource: 'market',
              };
            }
            return opt;
          });
        }
      } catch (mpErr) {
        console.error('Market price overlay error:', mpErr.message);
      }
    }

    // ── VEPI re-rank (2026-06-04) ─────────────────────────────
    // After all candidates are collected and market prices overlaid,
    // re-rank by Vision-Enhanced Product Intelligence: parse the
    // user's query into structured form, score each candidate by
    // type/subtype/is_a/is_not overlap, exclude HARD_EXCLUDE
    // (search_type appearing in product's is_not - the "Red Baron
    // Cheese Pizza dropped from cheese search" guarantee).
    //
    // Graceful degradation: if OpenAI is unavailable or extractSearchIntel
    // returns null, we skip the re-rank entirely and return options
    // in their original order. Products without product_intel score 0
    // (unprocessed by the worker) and naturally sort behind processed
    // products with positive scores - but they still appear, so the
    // backfill window doesn't blank out the picker.
    try {
      const searchIntel = await extractSearchIntel(q);
      if (searchIntel) {
        const scored = options.map(opt => ({
          opt,
          score: scoreProductForSearch(opt._productIntel, searchIntel),
        }));
        const filtered = scored.filter(s => s.score !== HARD_EXCLUDE);
        filtered.sort((a, b) => b.score - a.score);
        options = filtered.map(s => s.opt);
      }
    } catch (vepiErr) {
      // VEPI failure must NEVER break the endpoint - log and continue
      // with the un-re-ranked options.
      console.error('VEPI re-rank error:', vepiErr.message);
    }

    // Strip the internal _productIntel field before responding.
    options = options.map(({ _productIntel, ...rest }) => rest);

    successResponse(res, { options });
  } catch (error) {
    console.error('Brand options error:', error);
    errorResponse(res, 500, 'Failed to fetch brand options');
  }
});

// ── POST /api/products/batch-price ─────────────────────────
// Batch save scanned products with prices from Walk & Scan
router.post('/batch-price', optionalAuth, async (req, res) => {
  try {
    const { storeId, aisleNumber, products, latitude, longitude } = req.body;

    if (!products || !Array.isArray(products) || products.length === 0) {
      return errorResponse(res, 400, 'Products array is required');
    }

    // ── Anti-fraud passive check (fire-and-forget) ──
    // Layer 2 of the Phase 2 anti-fraud design: log suspicious patterns
    // at write-paths but do NOT enforce. Enforcement decisions come later
    // after we see what real signals look like.
    if (req.user?.id) {
      fraudDetector.analyzeAndLog(req.user.id, { action: 'price_scan' })
        .catch(err => console.error('[fraud] analyzeAndLog failed:', err.message));
    }

    let saved = 0;
    let pricesUpdated = 0;
    // Per-row outcomes — surfaced in response so the client can see what
    // got accepted, quarantined, or failed (Part D).
    const results = [];

    for (const product of products) {
      const { barcode: rawBarcode, name, price, regularPrice, source, imageUrl } = product;

      // ── Identity gate ──
      // This used to be `if (!barcode) continue`, which accepted whatever the
      // client sent. Walmart shelf tags print a QR short-link beside the
      // price, the vision OCR returned it as the "upc", and it became the
      // product's primary key - 303 products ended up keyed by a w-mt.co
      // link, with 32 names duplicated 2-7 times because each photo produced
      // a new token. A rate of scans became a pile of one-off products.
      //
      // Now an unusable value falls back to a key derived from the product
      // name, which is stable across captures, so the second scan of a tag
      // lands on the row the first one made.
      const resolved = resolveProductKey({ barcode: rawBarcode, name });
      if (!resolved.key) {
        results.push({
          barcode: rawBarcode || null,
          products: `rejected:${resolved.reason}`,
          storePrice: null,
          marketPrice: null,
        });
        continue;
      }
      const barcode = resolved.key;

      const rowResult = {
        barcode,
        // Tell the client when the key it sent was not used, and why, so a
        // broken scanner shows up instead of silently fragmenting the
        // catalogue the way this one did for ten months.
        submittedBarcode: resolved.source === 'derived' ? (rawBarcode || null) : undefined,
        keySource: resolved.source,
        keyReason: resolved.reason || undefined,
        products: null,
        storePrice: null,
        marketPrice: null,
      };

      // ── Pre-validation: gate products.price on bounds + confidence (Part C) ──
      // The writer does full validation (incl. delta) inside its own transaction.
      // This pre-check protects the products.price fallback used by /by-barcode
      // when no zone match exists, so a low-confidence / out-of-bounds scan
      // never poisons that read path.
      const preValidation = validatePriceWrite({
        barcode,
        price,
        confidence: product.confidence,
        source,
      });
      // If pre-validation fails, pass null — the upsert's `CASE WHEN $5 > 0`
      // clause then preserves the existing products.price.
      const productsPriceArg = preValidation.decision === 'accept' ? (price || 0) : null;

      try {
        await query(
          `INSERT INTO products (barcode, name, brand, category, price, image_url)
           VALUES ($1, $2, $3, COALESCE(NULLIF($4, ''), 'grocery'), $5, $6)
           ON CONFLICT (barcode) DO UPDATE SET
             name = COALESCE(NULLIF($2, ''), products.name),
             brand = COALESCE(NULLIF($3, ''), products.brand),
             category = COALESCE(NULLIF($4, ''), products.category),
             price = CASE WHEN $5 > 0 THEN $5 ELSE products.price END,
             image_url = COALESCE(NULLIF($6, ''), products.image_url),
             updated_at = NOW()`,
          [barcode, name || null, product.brand || null, product.category || null, productsPriceArg, imageUrl || null]
        );
        saved++;
        if (productsPriceArg && productsPriceArg > 0) pricesUpdated++;
        rowResult.products = preValidation.decision === 'accept'
          ? 'ok'
          : `metadata_only:${preValidation.reason}`;
      } catch (insertErr) {
        console.error(`Batch insert error for ${barcode}:`, insertErr.message);
        rowResult.products = `error:${insertErr.message}`;
      }

      if (storeId && price > 0) {
        try {
          await query(
            `INSERT INTO store_prices (store_id, barcode, price, regular_price, unit_price, aisle_number, source, scanned_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (store_id, barcode) DO UPDATE SET
               price = $3,
               regular_price = COALESCE($4, store_prices.regular_price),
               unit_price = COALESCE($5, store_prices.unit_price),
               aisle_number = COALESCE($6, store_prices.aisle_number),
               source = $7,
               scanned_by = $8,
               updated_at = NOW()`,
            [storeId, barcode, price, regularPrice || null, product.unitPrice || null, aisleNumber || null, source || 'walk_scan', req.user?.id || null]
          );
          rowResult.storePrice = 'ok';
        } catch (priceErr) {
          if (priceErr.code !== '42P01') {
            console.error(`Store price insert error for ${barcode}:`, priceErr.message);
          }
          rowResult.storePrice = `error:${priceErr.message}`;
        }
      } else {
        rowResult.storePrice = !storeId ? 'skipped:no_store' : 'skipped:no_price';
      }

      // ── Market pricing (50-mile zones) — transactional writer ──
      if (latitude && longitude && price > 0) {
        try {
          const writerResult = await writeMarketPrice({
            barcode,
            price,
            storeId: storeId || null,
            unitPrice: product.unitPrice,
            regularPrice: regularPrice || null,
            latitude,
            longitude,
            source: source || 'walk_scan',
            scannedBy: req.user?.id || null,
            confidence: product.confidence,
          });
          rowResult.marketPrice = {
            decision: writerResult.decision,
            reason: writerResult.reason,
          };

          // ── PACS gamification: award points for accepted/promoted scans ──
          // No reward for quarantine/reject/skipped/error - low-quality data
          // shouldn't earn points. (PR 2 commit 3.) Wrapped to never fail
          // the batch if points fail; logged for observability.
          const decision = writerResult.decision;
          if (req.user?.id && (decision === 'accept' || decision === 'promoted')) {
            try {
              await awardPoints(
                req.user.id,
                POINT_VALUES.price_scan,
                'price_scan',
                null,        // contribution_id - layout-only concept
                storeId || null,
              );
              rowResult.pointsAwarded = POINT_VALUES.price_scan;
            } catch (pointsErr) {
              console.error('[points] awardPoints failed for price_scan:', pointsErr.message);
              rowResult.pointsAwarded = 0;
            }
          }
        } catch (marketErr) {
          console.error(`Market price error for ${barcode}:`, marketErr.message);
          rowResult.marketPrice = { decision: 'error', reason: marketErr.message };
        }
      } else {
        rowResult.marketPrice = {
          decision: 'skipped',
          reason: !latitude || !longitude ? 'no_location' : 'no_price',
        };
      }

      // ── ROLLBACK SAFETY ─────────────────────────────────────────────────
      // The previous inline market_prices block is preserved below for one
      // deploy. To revert: comment out the writeMarketPrice block above and
      // uncomment this block. REMOVE on next deploy after verifying writer
      // is stable in production.
      /* if (latitude && longitude && price > 0) {
        try {
          const marketResult = await query(
            `SELECT id, price FROM market_prices
             WHERE barcode = $1
               AND (6371 * acos(
                 cos(radians($2)) * cos(radians(latitude)) *
                 cos(radians(longitude) - radians($3)) +
                 sin(radians($2)) * sin(radians(latitude))
               )) < 80.5
             ORDER BY (6371 * acos(
                 cos(radians($2)) * cos(radians(latitude)) *
                 cos(radians(longitude) - radians($3)) +
                 sin(radians($2)) * sin(radians(latitude))
               ))
             LIMIT 1`,
            [barcode, latitude, longitude]
          );
          if (marketResult.rows.length === 0) {
            await query(
              `INSERT INTO market_prices (barcode, price, unit_price, regular_price, latitude, longitude, source, scanned_by)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
              [barcode, price, product.unitPrice || null, regularPrice || null, latitude, longitude, source || 'walk_scan', req.user?.id || null]
            );
          } else {
            const existing = marketResult.rows[0];
            if (parseFloat(existing.price) !== parseFloat(price)) {
              await query(
                `UPDATE market_prices SET
                   price = $1, unit_price = $2, regular_price = $3,
                   latitude = $4, longitude = $5,
                   scanned_by = $6, updated_at = NOW()
                 WHERE id = $7`,
                [price, product.unitPrice || null, regularPrice || null, latitude, longitude, req.user?.id || null, existing.id]
              );
            }
          }
        } catch (marketErr) {
          console.error(`Market price error for ${barcode}:`, marketErr.message);
        }
      } */

      results.push(rowResult);
    }
    successResponse(res, { saved, pricesUpdated, total: products.length, results });
  } catch (error) {
    console.error('Batch price error:', error);
    errorResponse(res, 500, 'Failed to save batch prices');
  }
});

// ── POST /api/products/upload-image ─────────────────────────
// Upload a product photo captured during Walk & Scan
router.post('/upload-image', optionalAuth, async (req, res) => {
  try {
    const { barcode, imageBase64 } = req.body;

    if (!barcode || !imageBase64) {
      return errorResponse(res, 400, 'Barcode and imageBase64 are required');
    }

    const imageUrl = await uploadToCloudinary(imageBase64, barcode);

    if (!imageUrl) {
      return errorResponse(res, 500, 'Image upload failed');
    }

    // Update products table with the new image
    await query(
      `UPDATE products SET image_url = $1, updated_at = NOW()
       WHERE barcode = $2 AND (image_url IS NULL OR image_url = '')`,
      [imageUrl, barcode]
    );

    successResponse(res, { imageUrl, barcode });
  } catch (error) {
    console.error('Upload image error:', error);
    errorResponse(res, 500, 'Failed to upload image');
  }
});

// ─── GPT-4o Vision OCR for Walk & Scan ───
router.post('/ocr-vision', authenticate, async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) return res.status(400).json({ error: 'imageBase64 required' });

    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o',
        max_tokens: 200,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Read this grocery shelf price tag AND any visible product packaging or labels in the image. Return ONLY valid JSON with no markdown:\n{"product_name": "...", "brand": null, "category": "...", "price": 0.00, "regular_price": null, "unit_price": null, "upc": null, "confidence": 0.0}\n\nRules:\n- price = the main shelf price customers pay (the large number)\n- regular_price = only if there is a separate higher regular/was/original price\n- unit_price = per oz/per lb/per fl oz price if shown\n- product_name = combine info from BOTH the shelf tag AND visible product packaging to give the full, human-readable product name (e.g., if tag says "CON TOM SAUCE" and package says "Contadina", return "Contadina Tomato Sauce")\n- brand = the brand name from product packaging first, shelf tag second\n- category = classify as one of: produce, dairy, meat, seafood, bakery, deli, frozen, beverages, snacks, pantry, household, wine, beer, spirits, health, baby, pets, other\n- upc = ONLY the barcode digits printed on the tag, and only if there are exactly 8, 12, 13 or 14 of them. NEVER return a URL, a QR code, a short-link such as w-mt.co/q/..., a SKU, an item number, or any string containing letters, dots or slashes. If no printed digits are legible, return null. A wrong upc permanently splits one product into many in our database, which is worse than no upc at all\n- confidence = your honest 0.0-1.0 certainty about the PRICE you returned. Calibrate as: 0.95+ for sharp, clearly-readable shelf tag with matching packaging; 0.80-0.95 for clear price but partial info; 0.60-0.80 for partial/uncertain reads where the digits are slightly blurry or you had to infer; below 0.60 if you are guessing because the tag is obscured, glared, or you cannot clearly see the price digits. Be honest — false confidence poisons the price database for every user nationwide.\n- All prices as numbers, not strings\n- If you cannot read a field, use null (but ALWAYS return a confidence number, never null)\n- IMPORTANT: Expand abbreviations (CON = Contadina, TOM = Tomato, CKN = Chicken, etc.)',
            },
            {
              type: 'image_url',
              image_url: {
                url: `data:image/jpeg;base64,${imageBase64}`,
                detail: 'low',
              },
            },
          ],
        }],
      }),
    });

    const data = await response.json();
    const text = data.choices?.[0]?.message?.content || '';
    const cleaned = text.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(cleaned);

    let finalName = parsed.product_name || null;
    let finalBrand = parsed.brand || null;
    let finalCategory = parsed.category || null;

    // Fuzzy match against products database if Vision returned a name.
    // Capped at 100ms via Promise.race so a slow pg_trgm query never blocks
    // the scan response. If it times out, the client gets the raw Vision
    // result; the next /lookup or /batch-price call will still benefit
    // from the fuzzy enrichment via the products table cache.
    if (finalName) {
      const FUZZY_TIMEOUT_MS = 100;
      const fuzzyPromise = (async () => {
        try {
          const fuzzyResult = await query(
            `SELECT name, brand, category, similarity(LOWER(name), LOWER($1)) AS sim
             FROM products
             WHERE similarity(LOWER(name), LOWER($1)) > 0.25
               AND is_age_restricted = FALSE
             ORDER BY sim DESC
             LIMIT 1`,
            [finalName]
          );
          if (fuzzyResult.rows.length > 0 && fuzzyResult.rows[0].sim > 0.3) {
            return fuzzyResult.rows[0];
          }
        } catch (fuzzyErr) {
          console.error('Fuzzy match error:', fuzzyErr.message);
        }
        return null;
      })();
      const TIMEOUT_SENTINEL = '__fuzzy_timeout__';
      const result = await Promise.race([
        fuzzyPromise,
        new Promise((resolve) => setTimeout(() => resolve(TIMEOUT_SENTINEL), FUZZY_TIMEOUT_MS)),
      ]);
      if (result && result !== TIMEOUT_SENTINEL) {
        finalName = result.name;
        finalBrand = finalBrand || result.brand;
        finalCategory = finalCategory || result.category;
      } else if (result === TIMEOUT_SENTINEL) {
        console.warn(`[ocr-vision] fuzzy match exceeded ${FUZZY_TIMEOUT_MS}ms, returning raw Vision name`);
      }
    }

    // Normalize confidence: clamp to [0, 1], or null if not a finite number.
    // The validator treats null as "missing" and degrades to assumed-good
    // (0.85 default), so an old GPT response without confidence still works.
    const rawConf = Number(parsed.confidence);
    const confidence = Number.isFinite(rawConf)
      ? Math.max(0, Math.min(1, rawConf))
      : null;

    res.json({
      product_name: finalName,
      brand: finalBrand,
      category: finalCategory,
      price: parsed.price || null,
      regular_price: parsed.regular_price || null,
      unit_price: parsed.unit_price || null,
      // The prompt forbids URLs, SKUs and short-links here, but a prompt is a
      // request, not a guarantee - a shelf-tag link came back as the "upc"
      // often enough to key 303 products. Drop anything that is not a real
      // code rather than passing it on to become a primary key.
      upc: isUsableBarcode(parsed.upc) ? String(parsed.upc).trim() : null,
      upcRejected: (parsed.upc && !isUsableBarcode(parsed.upc))
        ? rejectionReason(parsed.upc)
        : undefined,
      confidence,
      source: 'gpt_vision',
    });
  } catch (err) {
    console.error('GPT Vision OCR error:', err.message);
    res.status(500).json({ error: 'Vision OCR failed' });
  }
});

// ── GET /api/products/:barcode/detail ───────────────────────
// Everything the Product Detail screen needs in one round trip:
// identity, the four-level taxonomy, the price in its real unit, the
// store-specific listing facts, and a normalised nutrition panel.
//
// Images: only assets that carry a hosted `url` are returned. The import
// bundle notes are explicit that label shots stay private for extraction
// and that extra gallery photos are "historical catalog matches by item
// ID" - unverified for the current product. So the gallery is built from
// published display assets only, and nutrition is served as the extracted
// structured panel rather than as a photo of a label.
//
// `?storeId=` scopes price/aisle/listing facts to one store. Without it
// the catalogue price is returned and `listing` is the most recent
// observation anywhere.
// ── GET /api/products/:barcode/alert ────────────────────────
// Does this product carry anything the shopper asked to be warned about?
//
// WHY THIS IS ITS OWN ENDPOINT AND NOT PART OF /lookup.
// The scan path has a stated under-two-seconds promise, and POST /lookup
// deliberately carries no screening for that reason. But a shopper
// standing in the aisle with the product in their hand is exactly who
// needs to know, and the scan result card used to say only "Product
// Found" - the warning did not appear until they had already added it.
//
// So the scanner calls this AFTER the card renders. The card is never
// delayed by it; the warning arrives a moment later and the decision to
// add is still ahead of the shopper. Cost here is one settings read, and
// alertForBarcode does no further work at all when every switch is off -
// which is the default for every account.
//
// optionalAuth: an anonymous caller has no settings, so settingsFor
// returns everything off and this answers "nothing to say" immediately.
// Returns { alert: null } rather than 404 when there is nothing to
// report, so the client has one shape to handle.
router.get('/:barcode/alert', optionalAuth, async (req, res) => {
  try {
    const { barcode } = req.params;
    const alert = await screeningService.alertForBarcode(barcode, req.user?.id || null);
    return successResponse(res, { alert: alert && alert.alert ? alert : null });
  } catch (error) {
    // Non-fatal, like every other screening read: a failure here must not
    // break a scan. Saying nothing is the safe answer for a WARNING - the
    // shopper is no worse off than before this endpoint existed.
    console.error('[screening] scan alert failed (non-fatal):', error.message);
    return successResponse(res, { alert: null });
  }
});

router.get('/:barcode/detail', optionalAuth, async (req, res) => {
  const { barcode } = req.params;
  const storeId = typeof req.query.storeId === 'string' && req.query.storeId.trim()
    ? req.query.storeId.trim()
    : null;

  try {
    const productResult = await query(
      `SELECT barcode, name, brand, category, department, subcategory, product_type,
              image_url, price, unit_price, unit_price_uom, taxonomy_source,
              nutrition, ingredients, allergens, dietary_tags, product_intel,
              additive_screen_status, ingredients_text, ingredients_source,
              allergen_screen_status, allergen_traces,
              gmo_status, gmo_source_clues,
              created_at, updated_at
         FROM products
        WHERE barcode = $1
          AND is_age_restricted = FALSE`,
      [barcode]
    );
    if (productResult.rows.length === 0) {
      return errorResponse(res, 404, 'Product not found');
    }
    const p = productResult.rows[0];

    // ── Store-scoped price, aisle and freshness ──
    let storePrice = null;
    if (storeId) {
      const spResult = await query(
        `SELECT sp.price, sp.regular_price, sp.unit_price, sp.unit_price_uom,
                sp.price_uom, sp.is_weight_based, sp.aisle_number,
                sp.source, sp.updated_at,
                s.name AS store_name
           FROM store_prices sp
           JOIN stores s ON s.id = sp.store_id
          WHERE sp.store_id = $1 AND sp.barcode = $2`,
        [storeId, barcode]
      );
      if (spResult.rows.length > 0) {
        const sp = spResult.rows[0];
        // store_prices.unit_price is numeric(10,2); the catalogue column keeps
        // four places. Serve the precise figure when both mean the same unit.
        const unit = resolveUnitPrice({
          preciseValue: p.unit_price,
          preciseUom: p.unit_price_uom,
          rowValue: sp.unit_price,
          rowUom: sp.unit_price_uom,
        });
        storePrice = {
          storeId,
          storeName: sp.store_name,
          price: sp.price !== null ? parseFloat(sp.price) : null,
          regularPrice: sp.regular_price !== null ? parseFloat(sp.regular_price) : null,
          unitPrice: unit.value,
          unitPriceUom: unit.uom,
          priceUom: sp.price_uom || null,
          isWeightBased: sp.is_weight_based === true,
          aisleNumber: sp.aisle_number,
          source: sp.source,
          lastScannedAt: sp.updated_at,
        };
      }
    }

    // ── Retailer listing facts (rating, stock, SNAP, pack size...) ──
    // product_listings is a newer table; a database that has not run the
    // migration yet must still serve the rest of the payload.
    let listing = null;
    try {
      const params = storeId ? [barcode, storeId] : [barcode];
      const listingResult = await query(
        `SELECT observed_date, price_usd, price_uom, is_weight_based,
                estimated_price_usd, estimated_weight_lb,
                unit_price_value, unit_price_uom,
                previous_price_usd, regular_price_usd,
                aisle, inventory_status, rating, review_count,
                snap_eligible, pack_count, variation, description,
                product_url, source
           FROM product_listings
          WHERE barcode = $1
            ${storeId ? 'AND store_id = $2' : ''}
          ORDER BY observed_date DESC NULLS LAST
          LIMIT 1`,
        params
      );
      if (listingResult.rows.length > 0) {
        const l = listingResult.rows[0];
        listing = {
          observedDate: l.observed_date,
          priceUsd: l.price_usd !== null ? parseFloat(l.price_usd) : null,
          priceUom: l.price_uom || null,
          isWeightBased: l.is_weight_based === true,
          estimatedPriceUsd: l.estimated_price_usd !== null ? parseFloat(l.estimated_price_usd) : null,
          estimatedWeightLb: l.estimated_weight_lb !== null ? parseFloat(l.estimated_weight_lb) : null,
          unitPrice: l.unit_price_value !== null ? parseFloat(l.unit_price_value) : null,
          unitPriceUom: l.unit_price_uom || null,
          previousPriceUsd: l.previous_price_usd !== null ? parseFloat(l.previous_price_usd) : null,
          regularPriceUsd: l.regular_price_usd !== null ? parseFloat(l.regular_price_usd) : null,
          aisle: l.aisle || null,
          inventoryStatus: l.inventory_status || null,
          rating: l.rating !== null ? parseFloat(l.rating) : null,
          reviewCount: l.review_count !== null ? parseInt(l.review_count, 10) : null,
          snapEligible: l.snap_eligible === true,
          packCount: l.pack_count !== null ? parseInt(l.pack_count, 10) : null,
          variation: l.variation || null,
          description: l.description || null,
          source: l.source || null,
        };
      }
    } catch (listingErr) {
      if (listingErr.code !== '42P01' && listingErr.code !== '42703') throw listingErr;
    }

    // ── Published display imagery only (see note above) ──
    let images = [];
    try {
      const imageResult = await query(
        `SELECT url, position, width, height
           FROM product_images
          WHERE barcode = $1
            AND url IS NOT NULL
            AND is_nutrition_label = FALSE
            AND is_ingredient_label = FALSE
          ORDER BY position ASC`,
        [barcode]
      );
      images = imageResult.rows.map((r) => ({
        url: r.url,
        position: r.position,
        width: r.width,
        height: r.height,
      }));
    } catch (imgErr) {
      if (imgErr.code !== '42P01' && imgErr.code !== '42703') throw imgErr;
    }
    // products.image_url is the canonical display asset; make sure it leads
    // even if product_images has not been populated for this barcode.
    if (p.image_url && !images.some((i) => i.url === p.image_url)) {
      images.unshift({ url: p.image_url, position: 0, width: null, height: null });
    }

    // ── What the label screening found ─────────────────────
    // Agency-action findings show whether or not alerts are switched on: the
    // shopper opened this page to look, and an FDA reassessment is a fact
    // about the additive rather than a preference. Personal-need findings
    // need the opt-in. Neutral entries are counted, never listed - "inventory
    // is neutral. Exclude from health alerts."
    let screenedAdditives = [];
    let neutralAdditiveCount = 0;
    try {
      const prefs = await screeningService.settingsFor(req.user?.id || null);
      const f = await query(
        `SELECT pa.matched_alias, pa.screen, pa.review,
                a.id, a.name, a.role, a.note, a.source
           FROM product_additives pa
           JOIN additives a ON a.id = pa.additive_id
          WHERE pa.barcode = $1
          ORDER BY a.name`,
        [barcode],
      );
      neutralAdditiveCount = f.rows.filter((x) => x.screen === 'inventory').length;
      screenedAdditives = f.rows
        .filter((x) => tierAlerts(x.screen, { additiveAlerts: true, needs: prefs.needs }))
        .map((x) => ({
          additiveId: x.id,
          name: x.name,
          matched: x.matched_alias,
          screen: x.screen,
          role: x.role || null,
          note: x.note || null,
          source: x.source,
          review: x.review,
        }));
    } catch (scrErr) {
      console.error('[screening] detail failed (non-fatal):', scrErr.message);
    }

    // ingredients_text first: the Ingredients section must show the panel
    // the allergen and additive findings were actually read from.
    const nutrition = normalizeNutrition(p.nutrition, p.ingredients, p.ingredients_text);

    successResponse(res, {
      product: {
        barcode: p.barcode,
        name: p.name,
        brand: p.brand || null,
        department: p.department || null,
        category: p.category || null,
        subcategory: p.subcategory || null,
        productType: p.product_type || (p.product_intel && p.product_intel.product_type) || null,
        taxonomySource: p.taxonomy_source || null,
        imageUrl: p.image_url || null,
        catalogPrice: p.price !== null ? parseFloat(p.price) : null,
        unitPrice: p.unit_price !== null ? parseFloat(p.unit_price) : null,
        unitPriceUom: p.unit_price_uom || null,
        // ── Allergens ────────────────────────────────────────
        // allergenScreenStatus is what makes the empty list readable.
        // `allergens: []` with status 'not_screened' means NOBODY HAS READ
        // THIS LABEL; the same empty list with 'declared' or 'ingredients'
        // means read and none found. Collapsing NULL to [] without saying
        // which is which told the app that 1326 unread products had no
        // allergens - the exact mistake the additive section below was
        // built to avoid, made one field higher up.
        allergens: p.allergens || [],
        allergenScreenStatus: p.allergen_screen_status || 'not_screened',
        // May-contain / shared-facility warnings. A DIFFERENT claim from an
        // ingredient and never merged into allergens.
        allergenTraces: p.allergen_traces || [],
        // ── Label screening ──────────────────────────────────
        // 'read' or 'unread', STATED. The page renders a different thing for
        // each, because a product with no findings and a product nobody has
        // read must not look the same - 1326 of 1361 are unread.
        screenStatus: p.additive_screen_status || 'unread',
        ingredientsText: p.ingredients_text || null,
        ingredientsSource: p.ingredients_source || null,
        additives: screenedAdditives,
        // Tracked, deliberately not flagged, reported as a plain count.
        neutralAdditiveCount: neutralAdditiveCount,
        // Sourcing information. USDA keeps this apart from any safety
        // assessment, and so does the page that renders it.
        gmoStatus: p.gmo_status || 'unknown',
        gmoSourceClues: p.gmo_source_clues || [],
        dietaryTags: p.dietary_tags || [],
        updatedAt: p.updated_at,
      },
      storePrice,
      listing,
      images,
      nutrition,
    });
  } catch (error) {
    console.error('Product detail error:', error);
    errorResponse(res, 500, 'Failed to load product detail');
  }
});

module.exports = router;