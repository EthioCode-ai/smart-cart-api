-- 2026_12_unit_price_precision.sql
-- ============================================================
-- A unit price is a RATE, and rounding a rate to cents is lossy in a way
-- that rounding a price is not:
--
--   Great Value Purified Water   true 0.0080/fl oz  ->  0.01/fl oz   (+25%)
--   Great Value 2% Milk, gallon   true 0.0250/fl oz  ->  0.03/fl oz   (+20%)
--
-- products.unit_price is numeric(10,4) and kept the truth. store_prices and
-- market_prices are numeric(10,2) and rounded it. On the Store 100 catalogue
-- 149 of 230 rows disagree between the two, and 42 sit under $0.10 where the
-- error is plainly visible on screen.
--
-- This widens the two narrow columns to four decimal places and backfills
-- them from the catalogue where both columns describe the same unit, so the
-- rounded values already written are repaired rather than merely hidden.
--
-- Safe to re-run. Reports what it changed. Does not touch `price` or
-- `regular_price` - those are currency amounts and two places is correct.
-- ============================================================

BEGIN;

-- ── 1. Widen. numeric(12,4) keeps 8 integer digits, far more than any
--       per-unit rate needs, and never narrows an existing value. ──
DO $$
DECLARE
  t text;
  cur_scale int;
BEGIN
  FOREACH t IN ARRAY ARRAY['store_prices', 'market_prices'] LOOP
    SELECT numeric_scale INTO cur_scale
      FROM information_schema.columns
     WHERE table_name = t AND column_name = 'unit_price';

    IF cur_scale IS NULL THEN
      RAISE NOTICE 'skip %.unit_price (column absent)', t;
    ELSIF cur_scale >= 4 THEN
      RAISE NOTICE 'skip %.unit_price (already scale %)', t, cur_scale;
    ELSE
      EXECUTE format('ALTER TABLE %I ALTER COLUMN unit_price TYPE numeric(12,4)', t);
      RAISE NOTICE 'widened %.unit_price from scale % to 4', t, cur_scale;
    END IF;
  END LOOP;
END $$;

-- ── 2. Repair the rounded values from the catalogue column.
--       Only where both sides name the SAME unit - a different unit is a
--       different measurement, not a rounding artefact, and converting it
--       would invent data. Only where the two differ by less than a cent,
--       which is the signature of rounding rather than of two genuinely
--       different observations. ──
-- NOTE: updated_at is deliberately NOT touched. It is what the app shows as
-- "seen 3d ago", and nothing was re-observed here - only our storage
-- precision changed. Bumping it would claim a fresh scan that never happened.
WITH repaired AS (
  UPDATE store_prices sp
     SET unit_price = p.unit_price
    FROM products p
   WHERE p.barcode = sp.barcode
     AND p.unit_price IS NOT NULL
     AND sp.unit_price IS NOT NULL
     AND p.unit_price IS DISTINCT FROM sp.unit_price
     AND LOWER(TRIM(COALESCE(sp.unit_price_uom, p.unit_price_uom)))
       = LOWER(TRIM(p.unit_price_uom))
     AND ABS(p.unit_price - sp.unit_price) < 0.01
  RETURNING 1
)
SELECT COUNT(*) AS store_prices_repaired FROM repaired;

WITH repaired AS (
  UPDATE market_prices mp
     SET unit_price = p.unit_price
    FROM products p
   WHERE p.barcode = mp.barcode
     AND p.unit_price IS NOT NULL
     AND mp.unit_price IS NOT NULL
     AND p.unit_price IS DISTINCT FROM mp.unit_price
     AND LOWER(TRIM(COALESCE(mp.unit_price_uom, p.unit_price_uom)))
       = LOWER(TRIM(p.unit_price_uom))
     AND ABS(p.unit_price - mp.unit_price) < 0.01
  RETURNING 1
)
SELECT COUNT(*) AS market_prices_repaired FROM repaired;

-- ── 3. Self-verify. Fail loudly rather than report a success that is not
--       one - the same pattern the account-deletion migration uses. ──
DO $$
DECLARE
  bad_scale int;
  still_rounded int;
BEGIN
  SELECT COUNT(*) INTO bad_scale
    FROM information_schema.columns
   WHERE column_name = 'unit_price'
     AND table_name IN ('store_prices', 'market_prices')
     AND numeric_scale < 4;

  IF bad_scale > 0 THEN
    RAISE EXCEPTION 'unit_price still rounded to cents in % table(s)', bad_scale;
  END IF;

  SELECT COUNT(*) INTO still_rounded
    FROM store_prices sp
    JOIN products p ON p.barcode = sp.barcode
   WHERE p.unit_price IS NOT NULL
     AND sp.unit_price IS NOT NULL
     AND LOWER(TRIM(COALESCE(sp.unit_price_uom, p.unit_price_uom)))
       = LOWER(TRIM(p.unit_price_uom))
     AND ABS(p.unit_price - sp.unit_price) < 0.01
     AND p.unit_price IS DISTINCT FROM sp.unit_price;

  IF still_rounded > 0 THEN
    RAISE EXCEPTION 'store_prices still disagrees with the catalogue on % row(s)', still_rounded;
  END IF;

  RAISE NOTICE 'unit_price precision verified: scale 4 everywhere, catalogue and store agree';
END $$;

COMMIT;
