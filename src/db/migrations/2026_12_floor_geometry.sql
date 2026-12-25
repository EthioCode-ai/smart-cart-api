-- ============================================================
-- Floor geometry: an extendable floor, and boxes with two dimensions
-- ============================================================
-- Two limits in the floor editor, both of them in the data rather than
-- the drawing.
--
-- 1. THE FLOOR WAS A CONSTANT. W = 900, H = 620, hard-coded in the
--    editor. A long narrow store and a square one were drawn into the
--    same rectangle, so the operator either ran out of room or left half
--    the canvas empty, and the phone had no idea which shape it was
--    rendering.
--
--    Placements are fractions of the floor (0..1), which is what makes
--    them portable - but a fraction of WHAT was never recorded. These
--    columns say. Extending the floor in the editor rescales the existing
--    fractions so nothing on the plan moves: adding depth at the back
--    must not drag the front wall with it.
--
-- 2. A BOX HAD ONE SIZE. `size` multiplies the kind's default box, and
--    for a section it scaled both axes together - so Produce could be
--    bigger or smaller but never long and thin. A real produce wall runs
--    the length of a side; a bakery counter is square-ish. One number
--    cannot say both.
--
--    size_across adds the second dimension. NULL keeps exactly today's
--    behaviour, which is what every existing row gets: for a section the
--    across axis follows `size`, for everything else it stays at the
--    kind's default depth. So this migration changes no drawing until
--    somebody drags a handle.
-- ============================================================

-- ── THE FLOOR ───────────────────────────────────────────────
-- On stores, not on store_layout: store_layout is rebuilt by walk
-- re-assembly, and a floor an operator sized must survive that for the
-- same reason their placements live in store_layout_overrides.
--
-- Units are the editor's own coordinates, the same 900x620 it has always
-- drawn, so an untouched store renders exactly as before. Only the RATIO
-- matters downstream - the phone scales to its screen - but keeping the
-- numbers concrete makes "this store is twice as deep as it is wide"
-- legible in a query.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS floor_w INTEGER;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS floor_h INTEGER;

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_floor_dimensions_check;
ALTER TABLE stores ADD CONSTRAINT stores_floor_dimensions_check CHECK (
  (floor_w IS NULL AND floor_h IS NULL)
  OR (floor_w BETWEEN 300 AND 6000 AND floor_h BETWEEN 300 AND 6000)
);

COMMENT ON COLUMN stores.floor_w IS
  'Editor floor width in its own coordinates. NULL means the default 900x620. Placements are fractions of this, so changing it without rescaling them moves everything.';
COMMENT ON COLUMN stores.floor_h IS
  'Editor floor height. See floor_w.';


-- ── THE SECOND DIMENSION ────────────────────────────────────
-- `size` already means "along the piece". This is "across" it.
--
-- NULL is not zero and not one: it means "unset", and the renderer falls
-- back to the old rule. That distinction is why this is nullable rather
-- than DEFAULT 1 - defaulting to 1 would silently flatten every section
-- that currently scales both ways.
ALTER TABLE store_layout_overrides
  ADD COLUMN IF NOT EXISTS size_across NUMERIC(4,2);

ALTER TABLE store_layout_overrides
  DROP CONSTRAINT IF EXISTS store_layout_overrides_size_across_check;
ALTER TABLE store_layout_overrides
  ADD CONSTRAINT store_layout_overrides_size_across_check
  CHECK (size_across IS NULL OR (size_across >= 0.3 AND size_across <= 4));

COMMENT ON COLUMN store_layout_overrides.size_across IS
  'Multiplier on the box depth, across the piece. NULL = unset: a section follows `size` on both axes as before, anything else keeps its default depth. Never DEFAULT 1 - that would flatten existing sections.';
