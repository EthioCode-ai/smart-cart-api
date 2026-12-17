-- ============================================================
-- 2026_12_product_taxonomy_and_unit_price.sql
-- ============================================================
-- Gives products a real four-level taxonomy and a unit price that carries
-- its unit.
--
-- BEFORE: products.category held the DEPARTMENT ("Dairy"), product type was
-- buried in product_intel JSONB, there was no category or subcategory layer
-- at all, and unit price existed nowhere a query could reach.
--
-- WHAT THE SOURCE ACTUALLY PROVIDES
--   department    yes - 5 values
--   product_type  yes - 12 to 43 distinct per department
--   category      NO  - not present in any bundle
--   subcategory   NO  - not present in any bundle
--
-- So department and product_type are IMPORTED; category is DERIVED by a
-- dictionary in scripts/import-store-bundle.js, and subcategory is set to
-- the source product_type. taxonomy_source records which is which, so a
-- derived value is never mistaken for retailer truth.
--
-- Resulting hierarchy:
--   department   Dairy            (source)
--   category     Cheese           (derived)
--   subcategory  String Cheese    (source product_type)
--
-- NOTE ON products.category: for the 230 imported rows it currently holds
-- the department. This migration backfills department from it, then the
-- importer rewrites category to the derived mid-level. Pre-existing
-- non-WMT products are left untouched - their category keeps whatever
-- meaning it already had.
--
-- ADDITIVE. No column is dropped or retyped.
--
-- RUN:
--   node scripts/run-sql-migration.js src/db/migrations/2026_12_product_taxonomy_and_unit_price.sql
-- ============================================================

BEGIN;

-- ── 1. Taxonomy columns ─────────────────────────────────────────────────────
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS department      VARCHAR(80),
  ADD COLUMN IF NOT EXISTS subcategory     VARCHAR(120),
  ADD COLUMN IF NOT EXISTS product_type    VARCHAR(120),
  ADD COLUMN IF NOT EXISTS taxonomy_source VARCHAR(32);

CREATE INDEX IF NOT EXISTS idx_products_department  ON products (department);
CREATE INDEX IF NOT EXISTS idx_products_subcategory ON products (subcategory);
CREATE INDEX IF NOT EXISTS idx_products_prodtype    ON products (product_type);
-- the common app query: browse a department, grouped by category
CREATE INDEX IF NOT EXISTS idx_products_dept_cat    ON products (department, category);

-- ── 2. Unit price, WITH ITS UNIT ────────────────────────────────────────────
-- A bare unit_price numeric is unusable: BrandPickerModal.js renders every
-- one as "/lb" while the real units here are lb, oz, fl oz, bunch, ea, bag
-- and count. Storing the uom alongside is what makes display safe.
ALTER TABLE products
  ADD COLUMN IF NOT EXISTS unit_price      NUMERIC(10,4),
  ADD COLUMN IF NOT EXISTS unit_price_uom  VARCHAR(24);

ALTER TABLE store_prices
  ADD COLUMN IF NOT EXISTS unit_price_uom  VARCHAR(24),
  ADD COLUMN IF NOT EXISTS price_uom       VARCHAR(24),
  ADD COLUMN IF NOT EXISTS is_weight_based BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE market_prices
  ADD COLUMN IF NOT EXISTS unit_price_uom  VARCHAR(24),
  ADD COLUMN IF NOT EXISTS price_uom       VARCHAR(24),
  ADD COLUMN IF NOT EXISTS is_weight_based BOOLEAN NOT NULL DEFAULT FALSE;

-- ── 3. Backfill department from the existing category value ─────────────────
-- Only for rows this import created; everything else is left alone.
UPDATE products
   SET department = category,
       taxonomy_source = 'walmart_listing'
 WHERE barcode LIKE 'WMT-%' AND department IS NULL;

-- ── 4. Verification ─────────────────────────────────────────────────────────
DO $$
DECLARE missing TEXT := '';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name='products' AND column_name='department')
    THEN missing := missing || ' products.department'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name='products' AND column_name='subcategory')
    THEN missing := missing || ' products.subcategory'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name='products' AND column_name='unit_price_uom')
    THEN missing := missing || ' products.unit_price_uom'; END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name='store_prices' AND column_name='unit_price_uom')
    THEN missing := missing || ' store_prices.unit_price_uom'; END IF;
  IF missing <> '' THEN RAISE EXCEPTION 'missing columns:%', missing; END IF;

  RAISE NOTICE 'taxonomy + unit price columns present. departments backfilled: %',
    (SELECT COUNT(*) FROM products WHERE barcode LIKE 'WMT-%' AND department IS NOT NULL);
END $$;

COMMIT;

-- ============================================================
-- POST-RUN
-- ============================================================
-- SELECT department, category, subcategory, COUNT(*)
--   FROM products WHERE barcode LIKE 'WMT-%'
--  GROUP BY 1,2,3 ORDER BY 1,2,3;
--
-- SELECT name, unit_price, unit_price_uom FROM products
--  WHERE unit_price IS NOT NULL LIMIT 10;
-- ============================================================
