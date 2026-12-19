-- 2026_12_listing_aisle_width.sql
-- ============================================================
-- product_listings.aisle was varchar(24), sized when every listing came from
-- Walmart, where an aisle is a short code: A27, AP11, G43.
--
-- Whole Foods does not number most of its store. Of 300 Rogers listings, only
-- 100 carry a numeric aisle; the rest give a named department as the location,
-- and that name is the actual wayfinding answer a shopper needs:
--
--   "Specialty Cheese and Foods"   26 characters
--   "Prepared Foods", "Seafood", "Meat", "Dairy"
--
-- 24 characters truncates the longest to "Specialty Cheese and Fo", which is
-- worse than useless on a shelf. Widened to 64, which covers every value in
-- the Rogers drop with room for longer department names elsewhere.
--
-- store_prices.aisle_number stays varchar(10) on purpose: it holds the short
-- code that the app renders as an "Aisle {x}" badge, and a named department
-- does not belong there. Whole Foods rows carry aisle_number only for the 100
-- that really have a number.
--
-- Safe to re-run. Reports what it changed. Widening never truncates.
-- ============================================================

BEGIN;

DO $$
DECLARE
  cur int;
BEGIN
  SELECT character_maximum_length INTO cur
    FROM information_schema.columns
   WHERE table_name = 'product_listings' AND column_name = 'aisle';

  IF cur IS NULL THEN
    RAISE NOTICE 'skip: product_listings.aisle not found or not varchar';
  ELSIF cur >= 64 THEN
    RAISE NOTICE 'skip: product_listings.aisle already varchar(%)', cur;
  ELSE
    ALTER TABLE product_listings ALTER COLUMN aisle TYPE VARCHAR(64);
    RAISE NOTICE 'widened product_listings.aisle from varchar(%) to varchar(64)', cur;
  END IF;
END $$;

DO $$
DECLARE
  w int;
  n int;
BEGIN
  SELECT character_maximum_length INTO w
    FROM information_schema.columns
   WHERE table_name = 'product_listings' AND column_name = 'aisle';
  IF w < 64 THEN
    RAISE EXCEPTION 'product_listings.aisle is still varchar(%)', w;
  END IF;

  -- Nothing may have been lost on the way: no existing value should sit at the
  -- old ceiling, which would suggest it was truncated before this ran.
  SELECT COUNT(*) INTO n FROM product_listings WHERE length(aisle) = 24;
  IF n > 0 THEN
    RAISE NOTICE 'WARNING: % existing aisle value(s) are exactly 24 chars and may already be truncated', n;
  END IF;

  RAISE NOTICE 'product_listings.aisle verified at varchar(64)';
END $$;

COMMIT;
