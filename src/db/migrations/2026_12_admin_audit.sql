-- ============================================================
-- AN AUDIT TRAIL FOR THE OPERATOR CONSOLE
-- December 2026.
--
-- The portal is about to be able to rename products, re-price them, flag
-- them age-restricted, move aisles and grant admin. Every one of those is a
-- change to live data that a shopper will see, and until now the only record
-- of such a change has been whatever a commit message happened to say.
--
-- WHY before/after AND NOT JUST THE ACTION
-- "Avi edited product X" is nearly useless three weeks later. The question
-- that actually gets asked is "this price looks wrong, what was it before and
-- who changed it" - which needs the old value. Storing both also makes an
-- edit reversible by reading the row rather than by guessing.
--
-- This is deliberately NOT a general event log. It records writes made
-- through the admin console by a named person. Shopper contributions already
-- have layout_contributions, and prices have their own history.
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS admin_audit (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  -- SET NULL rather than CASCADE: deleting a staff account must not erase
  -- the record of what they changed.
  actor_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  actor_email TEXT,                       -- denormalised, survives the delete
  action      TEXT NOT NULL,              -- 'product.update', 'user.role', ...
  target_type TEXT NOT NULL,              -- 'product' | 'user' | 'store' | 'aisle'
  target_id   TEXT NOT NULL,
  before      JSONB,
  after       JSONB,
  note        TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_target  ON admin_audit (target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_admin_audit_actor   ON admin_audit (actor_id);

COMMENT ON TABLE admin_audit IS
  'Writes made through the admin console, by a named person, with the value '
  'before and after. Not a general event log.';
