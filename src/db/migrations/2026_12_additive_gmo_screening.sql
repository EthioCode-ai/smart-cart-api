-- ============================================================
-- ADDITIVE, PRESERVATIVE AND GMO SCREENING
-- December 2026. Companion to src/data/screening/*.csv.
--
-- WHAT THIS IS FOR
-- A shopper should be able to ask "is there anything in this I have told the
-- app I care about?" and get an answer that is either a finding with a source,
-- or an honest "nobody has read this label yet".
--
-- THE THIRD STATE IS THE POINT
-- 334 of the 353 Walmart products have no ingredient text at all. If an
-- unread label looks the same as a read-and-clean one, a shopper with alerts
-- switched on will read silence as a clean bill of health - and the
-- dictionary's own README forbids exactly that: "Unknown includes all
-- unreviewed packages. Do not convert unknown to false." So `screen_status`
-- is stored as a fact rather than inferred from the absence of rows.
-- ============================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── The dictionary, as shipped ──────────────────────────────
-- Mirrors additives.csv. `screen` is the tier that decides whether a finding
-- ever reaches a shopper; `source` is the agency page behind it, because a
-- warning owes a reason.
CREATE TABLE IF NOT EXISTS additives (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  screen        TEXT NOT NULL,
  role          TEXT,
  note          TEXT,
  terms         TEXT NOT NULL,          -- pipe-separated aliases, incl. E-numbers
  source        TEXT NOT NULL,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE additives IS
  'Selected, expandable watchlist. A hit identifies label wording for review; '
  'it is not a finding of harm. Never sum hits into a health score.';
COMMENT ON COLUMN additives.screen IS
  'regulatory|transition|assessment|policy|curing|context = agency action. '
  'pku|sensitivity|renal_context|tolerance = personal need, opt-in. '
  'inventory = neutral, never alerts.';

-- The 14 USDA Bioengineered Foods. Source clues only: corn syrup cannot
-- establish GMO status, which is why these never set a status on their own.
CREATE TABLE IF NOT EXISTS usda_be_foods (
  food          TEXT PRIMARY KEY,
  scope         TEXT,
  terms         TEXT NOT NULL,
  source        TEXT
);

-- Whole product-level claim wording. Matched in FULL, never as a substring:
-- "no bioengineered food ingredients" contains "bioengineered food".
CREATE TABLE IF NOT EXISTS gmo_claims (
  signal        TEXT PRIMARY KEY,
  terms         TEXT NOT NULL,
  source        TEXT
);

-- ── What we found, per product ──────────────────────────────
CREATE TABLE IF NOT EXISTS product_additives (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  barcode       TEXT NOT NULL,
  additive_id   TEXT NOT NULL REFERENCES additives(id) ON DELETE CASCADE,
  -- The exact wording that matched, kept verbatim. "yellow prussiate of soda"
  -- is what the salt label says; sodium_ferrocyanide is what we call it. A
  -- shopper shown the finding should see their own label's words.
  matched_alias TEXT NOT NULL,
  screen        TEXT NOT NULL,
  -- Provisional until somebody checks the panel. The README is explicit that
  -- every hit from prior text is provisional: nested ingredients, negations
  -- and lake colours all need eyes on the package.
  review        TEXT NOT NULL DEFAULT 'pending'
                CHECK (review IN ('pending', 'confirmed', 'rejected')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (barcode, additive_id, matched_alias)
);

CREATE INDEX IF NOT EXISTS idx_product_additives_barcode ON product_additives (barcode);
CREATE INDEX IF NOT EXISTS idx_product_additives_screen  ON product_additives (screen);

-- ── Per-product screening state ─────────────────────────────
ALTER TABLE products ADD COLUMN IF NOT EXISTS ingredients_text TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS ingredients_source TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS ingredients_read_at TIMESTAMPTZ;

-- 'unread'  nobody has read this label. NOT a clean result.
-- 'read'    a panel was screened; findings are in product_additives, and
--           none there means none found in the text we had.
ALTER TABLE products ADD COLUMN IF NOT EXISTS additive_screen_status TEXT
  NOT NULL DEFAULT 'unread'
  CHECK (additive_screen_status IN ('unread', 'read'));

ALTER TABLE products ADD COLUMN IF NOT EXISTS additive_screened_at TIMESTAMPTZ;

-- GMO. Default 'unknown' and it means unknown: USDA distinguishes a
-- bioengineering disclosure from a health or safety assessment, so this
-- column carries no health meaning at all.
ALTER TABLE products ADD COLUMN IF NOT EXISTS gmo_status TEXT
  NOT NULL DEFAULT 'unknown'
  CHECK (gmo_status IN (
    'be_disclosed', 'derived_disclosed', 'gmo_claim', 'verification_mark',
    'non_gmo_claim', 'organic_mark', 'link_pending', 'review_conflict', 'unknown'
  ));
ALTER TABLE products ADD COLUMN IF NOT EXISTS gmo_signals TEXT[];
-- POSSIBLE sources from the ingredient list. Not evidence of GMO content.
ALTER TABLE products ADD COLUMN IF NOT EXISTS gmo_source_clues TEXT[];
-- A package photo still has to be inspected for symbols, disclosure links and
-- SMS/phone directions. Text screening cannot replace that.
ALTER TABLE products ADD COLUMN IF NOT EXISTS gmo_package_review TEXT
  NOT NULL DEFAULT 'pending'
  CHECK (gmo_package_review IN ('pending', 'reviewed'));

CREATE INDEX IF NOT EXISTS idx_products_screen_status ON products (additive_screen_status);

-- ── Adopt the panels we already had ─────────────────────────
-- 34 products carry ingredient text in the old `ingredients` TEXT column.
-- They are labels we already hold and there is no reason to screen the 19
-- Walmart panels and ignore them. Copied rather than read in place because
-- the old column's contract is muddled - one migration declares it JSONB
-- while the product route writes a raw string into it - and the screening
-- path should not inherit that ambiguity.
--
-- 'prior_import', NOT 'open_food_facts'. The first run of this stamped the
-- latter on all 34 on the grounds that products.js has an Open Food Facts
-- path - but 17 of them are WMT-keyed, which OFF has no data for, and all 17
-- turned out byte-identical to Avi's Walmart drop. Guessing a provenance and
-- storing it as fact is the same mistake as a defaulted wall becoming
-- evidence. The loader re-stamps what it can actually attribute.
--
-- Idempotent: only fills where nothing has been recorded yet, so re-running
-- never overwrites a better capture.
UPDATE products
   SET ingredients_text = btrim(ingredients),
       ingredients_source = COALESCE(ingredients_source, 'prior_import'),
       ingredients_read_at = COALESCE(ingredients_read_at, now())
 WHERE ingredients_text IS NULL
   AND ingredients IS NOT NULL
   AND btrim(ingredients) <> ''
   AND btrim(ingredients) NOT IN ('[]', 'null', '""');

-- ── What a shopper asked to be told about ───────────────────
-- Default FALSE on both. An alert about someone's food is not something to
-- switch on for them.
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS additive_alerts BOOLEAN NOT NULL DEFAULT FALSE;

-- The personal-need tiers this person opted into: pku, sensitivity,
-- renal_context, tolerance. Separate from additive_alerts because someone with
-- phenylketonuria wants aspartame flagged and nobody else does.
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS additive_needs TEXT[] NOT NULL DEFAULT '{}';

-- Worded as a preference, not a warning, wherever it surfaces.
ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS gmo_alerts BOOLEAN NOT NULL DEFAULT FALSE;
