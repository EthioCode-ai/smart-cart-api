-- ============================================================
-- 2026_12_product_listings_and_images.sql
-- ============================================================
-- Gives the retailer import somewhere to put the data it actually carries.
--
-- The first Store 100 import kept only name, brand, category, product_type,
-- ingredients, nutrition, one price, one aisle and ONE image. Everything
-- else in the source bundles was discarded because there was no column for
-- it: observed_date, price_basis, unit of measure, rating, review_count,
-- inventory_status, SNAP eligibility, pack_count, alcohol flag, the
-- weight-based price shape, the retailer URL, and 113 of 343 images.
--
-- Two of those losses mattered more than the rest:
--   * observed_date  - without it you cannot tell how stale a price is,
--                      which is the whole basis of crowdsourced pricing.
--   * price_basis / uom - nothing recorded that a $13.98 steak price is
--                      PER POUND, not per package. That is a misleading
--                      number with no way to detect it.
--
-- ADDITIVE ONLY. No existing table or column is altered. products.image_url
-- keeps working exactly as it does now and stays the display pointer.
--
-- RUN:
--   node scripts/run-sql-migration.js src/db/migrations/2026_12_product_listings_and_images.sql
--
-- Idempotent: safe to re-run.
-- ============================================================

BEGIN;

-- ── 1. product_images ───────────────────────────────────────────────────────
-- Every image the bundle supplies, not just the display shot. Label images
-- are the valuable ones: they are the inputs for ingredient and allergen
-- extraction, and they must stay distinguishable from marketing photos.
--
-- url is OUR hosted copy (Cloudinary) and stays NULL for images we choose
-- not to publish - label shots are kept private per the bundle notes.
-- source_url records where it came from, for provenance only.

CREATE TABLE IF NOT EXISTS product_images (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barcode             VARCHAR(50)  NOT NULL REFERENCES products(barcode) ON DELETE CASCADE,
  position            INTEGER      NOT NULL,
  url                 TEXT,
  source_url          TEXT,
  local_path          TEXT,
  width               INTEGER,
  height              INTEGER,
  sha256              CHAR(64),
  is_display          BOOLEAN      NOT NULL DEFAULT FALSE,
  is_nutrition_label  BOOLEAN      NOT NULL DEFAULT FALSE,
  is_ingredient_label BOOLEAN      NOT NULL DEFAULT FALSE,
  source              VARCHAR(64),
  created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (barcode, position)
);

CREATE INDEX IF NOT EXISTS idx_product_images_barcode   ON product_images (barcode);
CREATE INDEX IF NOT EXISTS idx_product_images_display   ON product_images (barcode) WHERE is_display;
CREATE INDEX IF NOT EXISTS idx_product_images_labels    ON product_images (barcode)
  WHERE is_nutrition_label OR is_ingredient_label;
-- sha256 identifies shared retailer assets (banners reused across items)
CREATE INDEX IF NOT EXISTS idx_product_images_sha256    ON product_images (sha256);


-- ── 2. product_listings ─────────────────────────────────────────────────────
-- One observation of one product at one store on one date. Keyed so that
-- re-importing the same day updates in place, while a new observation date
-- appends - the table accumulates price history instead of overwriting it.
--
-- This is also where price_uom finally lives. market_prices stores a bare
-- numeric with no unit, which is why unit prices could not be displayed
-- safely (BrandPickerModal hardcodes "/lb" while real units here include
-- oz, fl oz, bunch, ea, bag and count).

CREATE TABLE IF NOT EXISTS product_listings (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  barcode              VARCHAR(50)  NOT NULL REFERENCES products(barcode) ON DELETE CASCADE,
  store_id             UUID         NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  observed_date        DATE         NOT NULL,

  -- price, with the unit it is actually expressed in
  price_usd            NUMERIC(10,2),
  price_uom            VARCHAR(24),
  price_basis          VARCHAR(64),
  is_weight_based      BOOLEAN      NOT NULL DEFAULT FALSE,
  is_estimated         BOOLEAN      NOT NULL DEFAULT FALSE,
  estimated_price_usd  NUMERIC(10,2),
  estimated_weight_lb  NUMERIC(8,3),
  unit_price_value     NUMERIC(10,4),
  unit_price_uom       VARCHAR(24),
  unit_price_source    VARCHAR(32),
  previous_price_usd   NUMERIC(10,2),
  regular_price_usd    NUMERIC(10,2),

  -- what the listing said
  aisle                VARCHAR(24),
  inventory_status     VARCHAR(32),
  rating               NUMERIC(2,1),
  review_count         INTEGER,
  snap_eligible        BOOLEAN,
  sponsored            BOOLEAN,
  pack_count           INTEGER,
  is_alcoholic         BOOLEAN      NOT NULL DEFAULT FALSE,
  variation            TEXT,
  description          TEXT,

  -- provenance: how we came to believe this
  retailer_item_id     VARCHAR(32),
  retailer_store_id    VARCHAR(16),
  product_url          TEXT,
  listing_evidence     TEXT,
  source               VARCHAR(64)  NOT NULL DEFAULT 'walmart_listing',
  coordinate_source    TEXT,

  created_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  UNIQUE (barcode, store_id, observed_date)
);

CREATE INDEX IF NOT EXISTS idx_product_listings_barcode  ON product_listings (barcode);
CREATE INDEX IF NOT EXISTS idx_product_listings_store    ON product_listings (store_id, observed_date DESC);
CREATE INDEX IF NOT EXISTS idx_product_listings_item     ON product_listings (retailer_item_id);
-- lets the app exclude age-restricted items without parsing product names
CREATE INDEX IF NOT EXISTS idx_product_listings_alcohol  ON product_listings (is_alcoholic) WHERE is_alcoholic;


-- ── 3. Verification ─────────────────────────────────────────────────────────
DO $$
DECLARE
  missing TEXT := '';
BEGIN
  IF to_regclass('public.product_images')   IS NULL THEN missing := missing || ' product_images';   END IF;
  IF to_regclass('public.product_listings') IS NULL THEN missing := missing || ' product_listings'; END IF;
  IF missing <> '' THEN
    RAISE EXCEPTION 'migration did not create:%', missing;
  END IF;

  -- the upsert targets the importer relies on must exist
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'product_images'::regclass AND contype = 'u'
  ) THEN
    RAISE EXCEPTION 'product_images is missing its UNIQUE (barcode, position)';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'product_listings'::regclass AND contype = 'u'
  ) THEN
    RAISE EXCEPTION 'product_listings is missing its UNIQUE (barcode, store_id, observed_date)';
  END IF;

  RAISE NOTICE 'product_images and product_listings created and verified.';
END $$;

COMMIT;

-- ============================================================
-- POST-RUN CHECKS
-- ============================================================
-- SELECT COUNT(*) FROM product_images;      -- expect 343 after backfill
-- SELECT COUNT(*) FROM product_listings;    -- expect 250 after backfill
--
-- -- images per product, which was the question that prompted this:
-- SELECT p.barcode, COUNT(pi.id) AS images
--   FROM products p LEFT JOIN product_images pi ON pi.barcode = p.barcode
--  WHERE p.barcode LIKE 'WMT-%' GROUP BY p.barcode ORDER BY images DESC LIMIT 10;
--
-- -- the per-pound truth that market_prices cannot express:
-- SELECT barcode, price_usd, price_uom, is_weight_based, estimated_price_usd
--   FROM product_listings WHERE is_weight_based;
-- ============================================================
