-- ============================================================
-- 2026_12_account_deletion.sql
-- Account deletion support (App Store Guideline 5.1.1(v))
-- ============================================================
--
-- WHY THIS EXISTS
-- ---------------
-- Apple requires in-app account deletion for any app that supports
-- account creation. Smart Cart had no deletion path at all, which is
-- what got 2.0.9 (20) rejected under Guideline 2.1.
--
-- Deleting a user is not straightforward here, for two reasons found
-- by auditing every FK that references users(id):
--
--   1. Seven columns reference users(id) with NO ON DELETE clause,
--      i.e. NO ACTION. Postgres refuses to delete any user that is
--      referenced by them (error 23503). Every real user is referenced
--      by at least one, because adding a list item sets
--      list_items.added_by.
--
--   2. The two crowdsourced contribution tables are
--      NOT NULL ... ON DELETE CASCADE. So a plain DELETE would silently
--      destroy the user's contributed aisle and store data — the exact
--      opposite of the chosen policy. NOT NULL also means they cannot
--      simply be set to NULL.
--
-- POLICY: anonymize, don't destroy.
-- Personal data is deleted. Crowdsourced contributions are reassigned
-- to a reserved sentinel user so the community data other shoppers
-- depend on survives, no longer linked to a person.
--
-- Price data needs no special handling: scan_metrics.user_id,
-- fraud_signals.user_id and market_prices_pending.scanned_by are
-- already ON DELETE SET NULL and anonymize themselves.
--
-- SAFE TO RE-RUN. Idempotent.
--
-- RUN WITH:
--   psql "$DATABASE_URL" -f src/db/migrations/2026_12_account_deletion.sql
-- ============================================================

BEGIN;

-- ── 1. Verify this database matches the audited constraint map ──────────────
--
-- The DELETE /api/auth/account endpoint hardcodes the list of columns it
-- must NULL out before deleting a user. If this database has a FK that
-- blocks deletion and is NOT in that list, the endpoint will fail at
-- runtime with a 23503. Rather than discover that in production, abort here
-- and name the offending column.
--
-- Only blocking rules (NO ACTION / RESTRICT) are fatal. CASCADE and
-- SET NULL FKs need no action from the endpoint, and tables that do not
-- exist yet (e.g. allergen_overrides, which ships dormant) are ignored.

DO $$
DECLARE
  unexpected TEXT;
BEGIN
  WITH handled(table_name, column_name) AS (
    VALUES
      -- nullable: the endpoint sets these to NULL before deleting
      ('store_entrances',      'created_by'),
      ('store_aisles',         'created_by'),
      ('aisle_departments',    'created_by'),
      ('aisle_products',       'created_by'),
      ('layout_contributions', 'reviewed_by'),
      ('list_items',           'added_by'),
      ('recipes',              'created_by'),
      ('store_prices',         'scanned_by'),
      -- NOT NULL on both sides: a link needs two people, so when one
      -- leaves the row is DELETED rather than nulled. Handled separately
      -- in the endpoint; listed here so the audit knows it is covered.
      ('family_links',         'inviter_id'),
      ('family_links',         'invitee_id')
  ),
  blocking AS (
    SELECT
      tc.table_name::text  AS table_name,
      kcu.column_name::text AS column_name,
      rc.delete_rule::text  AS delete_rule
    FROM information_schema.table_constraints tc
    JOIN information_schema.key_column_usage kcu
      ON  tc.constraint_name = kcu.constraint_name
      AND tc.table_schema    = kcu.table_schema
    JOIN information_schema.referential_constraints rc
      ON  tc.constraint_name = rc.constraint_name
      AND tc.table_schema    = rc.constraint_schema
    JOIN information_schema.constraint_column_usage ccu
      ON  tc.constraint_name = ccu.constraint_name
      AND tc.table_schema    = ccu.table_schema
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema    = 'public'
      AND ccu.table_name     = 'users'
      AND ccu.column_name    = 'id'
      AND rc.delete_rule IN ('NO ACTION', 'RESTRICT')
  )
  SELECT string_agg(
           format('  - %s.%s (%s)', b.table_name, b.column_name, b.delete_rule),
           E'\n' ORDER BY b.table_name, b.column_name
         )
    INTO unexpected
    FROM blocking b
    LEFT JOIN handled h
      ON  h.table_name  = b.table_name
      AND h.column_name = b.column_name
   WHERE h.table_name IS NULL;

  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION E'Account deletion: this database has blocking foreign keys that the endpoint does not handle:\n%\n\nDELETE /api/auth/account will fail with error 23503 for any user referenced by the column(s) above.\nAdd them to RELEASE_COLUMNS in src/routes/auth.js and to the handled() list in this migration, then re-run.', unexpected;
  END IF;

  RAISE NOTICE 'Account deletion: constraint map verified, no unhandled blocking foreign keys.';
END $$;


-- ── 2. Reserved sentinel user ───────────────────────────────────────────────
--
-- Crowdsourced contributions are reassigned here on account deletion.
-- Holds no personal data and must never be able to authenticate:
--   * the email is in the reserved .invalid TLD, so it can never receive mail
--     and can never be registered by a real person
--   * password_hash is deliberately not a valid bcrypt hash, so
--     bcrypt.compare can never return true for it
--
-- NOTE: migration 001_users.sql declares an is_active column, but the live
-- users table has no such column - the schema files and production have
-- drifted. The sentinel relies on the reserved .invalid address and the
-- unusable password hash instead, which do not depend on it.
--
-- It will not appear on leaderboards: user_points rows are CASCADE-deleted
-- with each departing user, so the sentinel accumulates no points.

INSERT INTO users (id, email, password_hash, name)
VALUES (
  '00000000-0000-0000-0000-0000000000de',
  'deleted@smartcart.invalid',
  'ACCOUNT_DELETED_NO_LOGIN',
  'Deleted User'
)
ON CONFLICT (id) DO NOTHING;


-- ── 3. Verification ─────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM users WHERE id = '00000000-0000-0000-0000-0000000000de'
  ) THEN
    RAISE EXCEPTION 'Account deletion: sentinel user was not created.';
  END IF;
  RAISE NOTICE 'Account deletion: sentinel user present. Migration complete.';
END $$;

COMMIT;

-- ============================================================
-- POST-RUN CHECKS (optional, run by hand)
-- ============================================================
-- -- 1. Sentinel exists and cannot log in
-- SELECT id, email, name FROM users
--  WHERE id = '00000000-0000-0000-0000-0000000000de';
-- -- expect: deleted@smartcart.invalid | Deleted User
--
-- -- 2. Full FK map referencing users, for the record
-- SELECT tc.table_name, kcu.column_name, rc.delete_rule
--   FROM information_schema.table_constraints tc
--   JOIN information_schema.key_column_usage kcu
--     ON tc.constraint_name = kcu.constraint_name
--   JOIN information_schema.referential_constraints rc
--     ON tc.constraint_name = rc.constraint_name
--   JOIN information_schema.constraint_column_usage ccu
--     ON tc.constraint_name = ccu.constraint_name
--  WHERE tc.constraint_type = 'FOREIGN KEY' AND ccu.table_name = 'users'
--  ORDER BY rc.delete_rule, tc.table_name;
-- ============================================================
