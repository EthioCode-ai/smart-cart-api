-- 2026_12_store_layout_capture.sql
-- ============================================================
-- Lets a shopper's walk become a store layout.
--
-- The pieces were already here and unused: store_aisles.position_index (0 of
-- 113 rows set) and store_aisles.aisle_side (0 of 113, CHECK left|right).
-- Together they ARE a schematic coordinate - how far along a walkway an aisle
-- sits, and which side of it. A contributor walking the main aisle and tapping
-- "A1 left, A2 right, A3 left" produces exactly that, one tap at a time, with
-- no typing, no camera and no indoor positioning.
--
-- What this adds:
--   1. a 'path' contribution type, so a walk can be stored as one row
--   2. position_index and an aisle hint on store_entrances, so landmarks sit
--      in the same sequence as aisles rather than floating with NULL lat/lng
--   3. an index for reading a store's aisles in walk order
--
-- Deliberately NOT added: latitude/longitude per aisle. Indoor GPS is 10-30 m
-- inside a steel-framed store, wider than an aisle, so a surveyed coordinate
-- would be false precision. The plan this produces is schematic: correct about
-- which aisle neighbours which and which side it is on, silent about metres.
--
-- Safe to re-run. Reports what it changed.
-- ============================================================

BEGIN;

-- ── 1. 'path' joins scan/manual/confirm/report ──
DO $$
DECLARE
  def text;
  cname text;
BEGIN
  SELECT conname, pg_get_constraintdef(oid) INTO cname, def
    FROM pg_constraint
   WHERE conrelid = 'layout_contributions'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) LIKE '%contribution_type%';

  IF cname IS NULL THEN
    RAISE NOTICE 'skip: no contribution_type check constraint found';
  ELSIF def LIKE '%path%' THEN
    RAISE NOTICE 'skip: contribution_type already allows path';
  ELSE
    EXECUTE format('ALTER TABLE layout_contributions DROP CONSTRAINT %I', cname);
    ALTER TABLE layout_contributions
      ADD CONSTRAINT layout_contributions_contribution_type_check
      -- 'entrance' is already in use on 10 rows; dropping it from the list
      -- would make the new constraint reject existing data.
      CHECK (contribution_type IN ('scan', 'manual', 'confirm', 'report', 'entrance', 'path', 'landmark'));
    RAISE NOTICE 'contribution_type now allows path and landmark';
  END IF;
END $$;

-- ── 2. Landmarks join the same sequence as aisles ──
--    position_index: how far along the walk this landmark was passed.
--    near_aisle: the aisle it sits beside, which is what a shopper actually
--    needs ("Pharmacy, past aisle 20") and what a plan can anchor to.
ALTER TABLE store_entrances ADD COLUMN IF NOT EXISTS position_index INTEGER;
ALTER TABLE store_entrances ADD COLUMN IF NOT EXISTS near_aisle VARCHAR(16);
ALTER TABLE store_entrances ADD COLUMN IF NOT EXISTS side VARCHAR(8);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                  WHERE conrelid = 'store_entrances'::regclass
                    AND conname = 'store_entrances_side_check') THEN
    ALTER TABLE store_entrances
      ADD CONSTRAINT store_entrances_side_check
      CHECK (side IS NULL OR side IN ('left', 'right', 'front', 'back'));
    RAISE NOTICE 'added store_entrances.side check';
  END IF;
END $$;

-- ── 3. Reading a store's aisles in walk order ──
CREATE INDEX IF NOT EXISTS idx_store_aisles_walk
  ON store_aisles (store_id, position_index NULLS LAST, aisle_number);

-- ── 4. Self-verify ──
DO $$
DECLARE
  n int;
BEGIN
  PERFORM 1 FROM pg_constraint
   WHERE conrelid = 'layout_contributions'::regclass
     AND pg_get_constraintdef(oid) LIKE '%path%';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'contribution_type still rejects path';
  END IF;

  SELECT count(*) INTO n FROM information_schema.columns
   WHERE table_name = 'store_entrances'
     AND column_name IN ('position_index', 'near_aisle', 'side');
  IF n <> 3 THEN
    RAISE EXCEPTION 'store_entrances is missing % of the 3 position columns', 3 - n;
  END IF;

  RAISE NOTICE 'layout capture schema verified';
  RAISE NOTICE 'aisles awaiting a position: % of %',
    (SELECT count(*) FROM store_aisles WHERE position_index IS NULL),
    (SELECT count(*) FROM store_aisles);
END $$;

COMMIT;
