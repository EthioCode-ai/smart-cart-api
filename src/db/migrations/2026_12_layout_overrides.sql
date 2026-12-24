-- ============================================================
-- AUTHORITATIVE LAYOUT PLACEMENTS
-- December 2026.
--
-- WHY A SEPARATE TABLE AND NOT A COLUMN
-- store_layout.aisles is REBUILT from every approved walk each time anybody
-- submits one. An operator who drags a corridor into the right place and has
-- it silently reverted by the next shopper's walk has not been given an
-- editor, they have been given a suggestion box. Overrides live apart from
-- the assembled consensus precisely so assembly cannot touch them.
--
-- PRECEDENCE, HIGHEST FIRST
--   1. this table      - a named person said so, on purpose
--   2. contributor median from store_layout - what shoppers agreed
--   3. deduced from stock and format convention
-- Each level is reported to the client as its own source, so a floor plan can
-- always say which of the three it is showing rather than presenting a
-- convention as a measurement.
--
-- ONE TABLE FOR ALL FOUR KINDS. An aisle, a department, a landmark and a
-- lane are placed the same way - a point, a direction and a size - and
-- splitting them across four tables would mean four of every query.
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS store_layout_overrides (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  store_id    UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,

  -- 'aisle' | 'zone' | 'landmark' | 'lane'
  kind        TEXT NOT NULL CHECK (kind IN ('aisle', 'zone', 'landmark', 'lane')),
  -- The aisle number, zone key, landmark type, or lane identity. For an
  -- aisle this is the BAY ("A1|A2") when the operator placed a corridor, so
  -- both faces move together.
  ref         TEXT NOT NULL,

  -- Fractions of the floor, 0..1, so a placement means the same thing on a
  -- phone, a laptop and whatever renders it next.
  x           NUMERIC(6,4) CHECK (x >= 0 AND x <= 1),
  y           NUMERIC(6,4) CHECK (y >= 0 AND y <= 1),
  orientation TEXT CHECK (orientation IN ('vertical', 'horizontal')),
  -- A multiplier on the kind's default box, not an absolute size.
  size        NUMERIC(4,2) CHECK (size >= 0.3 AND size <= 4),
  label_turn  TEXT CHECK (label_turn IN ('up', 'down', 'flat')),

  -- An operator may name something the catalogue has no name for.
  label       TEXT,
  -- Hide a thing the data insists exists but the shop does not have.
  hidden      BOOLEAN NOT NULL DEFAULT FALSE,

  note        TEXT,
  updated_by  UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

  UNIQUE (store_id, kind, ref)
);

CREATE INDEX IF NOT EXISTS idx_layout_overrides_store
  ON store_layout_overrides (store_id);

COMMENT ON TABLE store_layout_overrides IS
  'Authoritative placements set by staff. Outranks the contributor median and '
  'the format convention, and is never rewritten by walk re-assembly.';
