-- 2026_12_barcode_column_width.sql
-- ============================================================
-- Every column that holds a product key must be able to hold every key the
-- system mints. Two could not:
--
--   products.barcode          varchar(50)   <- canonical
--   market_prices.barcode     varchar(50)
--   product_images.barcode    varchar(50)
--   product_listings.barcode  varchar(50)
--   store_prices.barcode      varchar(20)   <- too narrow
--   list_items.barcode        varchar(20)   <- too narrow
--
-- A SCAN-<16 hex> key from src/utils/barcodeKey.js is 21 characters. It fits
-- the catalogue and overflows the price and list tables, so a product could
-- exist but never be priced or added to a list - the merge hit exactly that
-- and rolled back.
--
-- Widening is the fix rather than shortening the key: 50 is what the
-- canonical column already uses, and shrinking every future key format to a
-- legacy width is the wrong constraint to inherit.
--
-- Safe to re-run. Widening a varchar never truncates.
-- ============================================================

BEGIN;

DO $$
DECLARE
  t text;
  cur int;
BEGIN
  FOREACH t IN ARRAY ARRAY['store_prices', 'list_items'] LOOP
    SELECT character_maximum_length INTO cur
      FROM information_schema.columns
     WHERE table_name = t AND column_name = 'barcode';

    IF cur IS NULL THEN
      RAISE NOTICE 'skip %.barcode (column absent or unbounded)', t;
    ELSIF cur >= 50 THEN
      RAISE NOTICE 'skip %.barcode (already %)', t, cur;
    ELSE
      EXECUTE format('ALTER TABLE %I ALTER COLUMN barcode TYPE varchar(50)', t);
      RAISE NOTICE 'widened %.barcode from varchar(%) to varchar(50)', t, cur;
    END IF;
  END LOOP;
END $$;

-- ── Self-verify: every key column must now hold the longest key we mint ──
DO $$
DECLARE
  too_narrow int;
  offenders text;
BEGIN
  SELECT COUNT(*), STRING_AGG(table_name || '(' || character_maximum_length || ')', ', ')
    INTO too_narrow, offenders
    FROM information_schema.columns
   WHERE column_name = 'barcode'
     AND table_name IN ('products','store_prices','market_prices','list_items',
                        'product_images','product_listings')
     AND character_maximum_length < 50;

  IF too_narrow > 0 THEN
    RAISE EXCEPTION 'barcode column still too narrow in: %', offenders;
  END IF;

  RAISE NOTICE 'all barcode columns hold at least 50 characters';
END $$;

COMMIT;
