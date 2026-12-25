-- ============================================================
-- Allergen labels
-- ============================================================
-- products.allergens existed and was populated only opportunistically,
-- from Open Food Facts, during a barcode lookup. Nothing ever derived
-- allergens from our own ingredient text, which is why allergen_overrides
-- has been dormant since May waiting for "products.allergens" to fill.
--
-- THE DISTINCTION THIS MIGRATION EXISTS TO MAKE.
--   allergens = []   means SCREENED AND NONE FOUND
--   allergens = NULL means NOT SCREENED
--
-- Those are not the same claim and must never render the same way. A
-- missed allergen can put somebody in hospital, so the app has to be able
-- to say "we have not read this label" rather than implying it is safe.
-- allergen_screen_status is what makes that difference legible without
-- relying on the difference between NULL and an empty array surviving
-- every ORM, join and JSON round trip between here and the phone.
--
-- A TRACE IS NOT AN INGREDIENT. "May contain peanuts" and "contains
-- peanuts" are different statements, and the Open Food Facts import
-- currently folds them together - it concatenates allergens_tags with
-- traces_tags. A cookie made in a facility that also handles peanuts is
-- then indistinguishable from a peanut cookie. allergen_traces separates
-- them; the two are reported separately and never merged.
-- ============================================================

-- ── SCHEMA DRIFT, RECONCILED ────────────────────────────────
-- products.allergens, products.ingredients and products.dietary_tags are
-- written by src/routes/products.js and read by the additive screening
-- migration, but NO migration in this repository ever created them. They
-- exist in production because they were added out of band, which means a
-- fresh deploy from this repo would break on the first barcode lookup.
--
-- ADD COLUMN IF NOT EXISTS is a no-op against production, where they
-- already exist, and repairs any environment built from the repo alone.
-- The types match what the code already writes: text[] for the two array
-- columns, TEXT for the free-text panel.
ALTER TABLE products ADD COLUMN IF NOT EXISTS allergens     TEXT[];
ALTER TABLE products ADD COLUMN IF NOT EXISTS dietary_tags  TEXT[];
ALTER TABLE products ADD COLUMN IF NOT EXISTS ingredients   TEXT;


-- ── ALLERGEN SCREENING STATE ────────────────────────────────

-- Traces, kept apart from allergens on purpose. See the header.
ALTER TABLE products ADD COLUMN IF NOT EXISTS allergen_traces TEXT[];

-- not_screened  no usable ingredient text, so nothing was read. The
--               DEFAULT, because that is the honest state of every row
--               until a screener has actually looked at it.
-- declared      a "Contains:" statement was parsed. Highest confidence:
--               it is the manufacturer's own FALCPA declaration.
-- ingredients   no Contains statement; the ingredient list was scanned
--               term by term. Good, but a panel can omit a declaration
--               and still be complete, so this is a notch below.
-- prior_import  the value predates screening and came from Open Food
--               Facts, where traces and ingredients were merged. Kept
--               distinct so it can be re-screened and so nobody mistakes
--               it for something we verified.
ALTER TABLE products ADD COLUMN IF NOT EXISTS allergen_screen_status TEXT
  NOT NULL DEFAULT 'not_screened';

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_allergen_screen_status_check;
ALTER TABLE products ADD CONSTRAINT products_allergen_screen_status_check
  CHECK (allergen_screen_status IN
    ('not_screened', 'declared', 'ingredients', 'prior_import'));

-- When the label was last read, so a re-screen after a dictionary change
-- can find the stale rows.
ALTER TABLE products ADD COLUMN IF NOT EXISTS allergen_screened_at TIMESTAMPTZ;

-- The wording that matched, per allergen: {"dairy": ["whey"], ...}.
-- Kept so a finding can be checked against the package rather than taken
-- on trust - the same reason product_additives keeps matched_alias.
ALTER TABLE products ADD COLUMN IF NOT EXISTS allergen_evidence JSONB;

COMMENT ON COLUMN products.allergens IS
  'Canonical allergen names (allergenVocabulary.ALLERGENS). Empty array means screened and none found; NULL means not screened - see allergen_screen_status.';
COMMENT ON COLUMN products.allergen_traces IS
  'May-contain / shared-facility warnings only. NEVER merged into allergens: a trace is a different claim from an ingredient.';
COMMENT ON COLUMN products.allergen_screen_status IS
  'not_screened | declared (Contains: statement parsed) | ingredients (list scanned) | prior_import (pre-screening Open Food Facts value, traces merged - re-screen).';


-- ── MARK WHAT CAME FROM THE OLD IMPORT ──────────────────────
-- Rows that already carry allergens got them from Open Food Facts before
-- any screener existed. They are not wrong, but they are unverified and
-- their traces are merged in, so they are labelled as such rather than
-- being passed off as screened. Nothing is deleted: an existing warning
-- keeps working while the re-screen is pending.
UPDATE products
   SET allergen_screen_status = 'prior_import'
 WHERE allergens IS NOT NULL
   AND array_length(allergens, 1) > 0
   AND allergen_screen_status = 'not_screened';


-- ── INDEXES ─────────────────────────────────────────────────

-- "What still needs screening" - the worklist, and the only query the
-- loader runs at scale.
CREATE INDEX IF NOT EXISTS idx_products_allergen_screen_status
  ON products(allergen_screen_status);

-- "Which products contain X" - a containment search over the array.
CREATE INDEX IF NOT EXISTS idx_products_allergens_gin
  ON products USING GIN (allergens);
