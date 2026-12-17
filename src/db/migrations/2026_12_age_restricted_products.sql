-- 2026_12_age_restricted_products.sql
-- ============================================================
-- Keeps age-restricted products in the catalogue but out of the app.
--
-- Alcohol was previously handled by deleting it: the bundle importer
-- quarantines it on the way in, and seventeen legacy wines were removed on
-- 2026-12-17. That threw away good data - every one of those seventeen had a
-- correct name and a plausible price - and it means the moat can never track
-- a price it has already observed.
--
-- A flag is the better answer. The row stays, prices keep accumulating, and
-- every user-facing read path filters it out. If an age gate is ever added,
-- the data is already there to show.
--
-- Safe to re-run.
-- ============================================================

BEGIN;

ALTER TABLE products
  ADD COLUMN IF NOT EXISTS is_age_restricted BOOLEAN NOT NULL DEFAULT FALSE;

COMMENT ON COLUMN products.is_age_restricted IS
  'TRUE for alcohol and anything else that must not surface in the app. Every user-facing read path filters on this; background workers (categorisation, vision intel, allergens) deliberately do not, so these rows still get enriched.';

-- Most rows are FALSE, so a plain index would not help the hot path. A
-- partial index on the restricted rows is small and makes auditing cheap.
CREATE INDEX IF NOT EXISTS products_age_restricted_idx
  ON products (barcode) WHERE is_age_restricted = TRUE;

-- ── Self-verify ──
DO $$
DECLARE
  has_col int;
  wrong_default int;
BEGIN
  SELECT COUNT(*) INTO has_col FROM information_schema.columns
   WHERE table_name = 'products' AND column_name = 'is_age_restricted';
  IF has_col = 0 THEN
    RAISE EXCEPTION 'products.is_age_restricted was not created';
  END IF;

  SELECT COUNT(*) INTO wrong_default FROM information_schema.columns
   WHERE table_name = 'products' AND column_name = 'is_age_restricted'
     AND (is_nullable <> 'NO' OR column_default IS DISTINCT FROM 'false');
  IF wrong_default > 0 THEN
    RAISE EXCEPTION 'products.is_age_restricted must be NOT NULL DEFAULT FALSE';
  END IF;

  RAISE NOTICE 'products.is_age_restricted ready; % row(s) currently restricted',
    (SELECT COUNT(*) FROM products WHERE is_age_restricted);
END $$;

COMMIT;
