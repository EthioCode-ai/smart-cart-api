-- ============================================================
-- Make the floor-dimensions check NULL-safe
-- ============================================================
-- The constraint added in 2026_12_floor_geometry.sql did not do what it
-- said. It read:
--
--   CHECK ((floor_w IS NULL AND floor_h IS NULL)
--       OR (floor_w BETWEEN 300 AND 6000 AND floor_h BETWEEN 300 AND 6000))
--
-- and a half-set floor passed it. floor_w = 1200 with floor_h = NULL
-- evaluates as:
--
--   first branch  : FALSE
--   second branch : TRUE AND (NULL BETWEEN 300 AND 6000) -> TRUE AND NULL -> NULL
--   whole         : FALSE OR NULL -> NULL
--
-- and a CHECK constraint ACCEPTS a row whose expression is NULL. Only
-- FALSE rejects. Verified against the live table: the too-small and
-- too-large cases were refused with 23514, and "w set, h null" was
-- accepted.
--
-- That combination is not harmless. Placements are fractions of the
-- floor, and both ends test `floor_w && floor_h` together before using
-- either - so a row with one of them set silently falls back to the
-- default shape while the database claims a size was chosen. The failure
-- is invisible in exactly the place it matters.
--
-- The rewrite compares the two IS NULL tests, which are themselves never
-- NULL, so every combination resolves to TRUE or FALSE:
--
--   both NULL      : TRUE = TRUE  -> TRUE, and the range test is skipped
--   both in range  : FALSE = FALSE -> TRUE, range test TRUE
--   one NULL       : TRUE = FALSE -> FALSE                     (refused)
--   out of range   : FALSE = FALSE -> TRUE, range test FALSE   (refused)
-- ============================================================

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_floor_dimensions_check;

ALTER TABLE stores ADD CONSTRAINT stores_floor_dimensions_check CHECK (
  (floor_w IS NULL) = (floor_h IS NULL)
  AND (
    floor_w IS NULL
    OR (floor_w BETWEEN 300 AND 6000 AND floor_h BETWEEN 300 AND 6000)
  )
);

-- Nothing to repair: no store has been sized yet, so no row can already
-- be half-set. Checked before applying - 0 of 164 stores have floor_w.
