-- ============================================================
-- Sign-in provenance
-- ============================================================
-- Until now a sign-in left no trace beyond a row in refresh_tokens
-- holding only (user_id, token, expires_at, created_at). There was no
-- way to answer "where did this account come from?", which is exactly
-- the question three unrecognised accounts raised.
--
-- PRIVACY NOTE, read before widening anything here.
--   ip_prefix is the /24 (IPv4) or /48 (IPv6) network, and is always
--   recorded. It groups accounts that share an origin, which is the
--   abuse question, while identifying a household rather than a person.
--
--   ip is the exact address and is only written when the environment
--   sets CAPTURE_SIGNIN_IP=true. It is personal data under GDPR and
--   CCPA, so it is opt-in at the application layer rather than implied
--   by the schema. The column exists regardless so enabling it never
--   needs another migration.
--
--   Nothing here stores a token value, a password, or a Google ID
--   token. recordLoginEvent() is the only writer.
-- ============================================================

-- ── LOGIN EVENTS ────────────────────────────────────────────
-- One row per authentication attempt, successful or not.
--
-- user_id is nullable and ON DELETE SET NULL rather than CASCADE: a
-- failed attempt against an address that was never registered has no
-- user to point at, and deleting an account should not erase the
-- evidence of an attack against it. email is kept alongside so such a
-- row still says who was targeted.

CREATE TABLE IF NOT EXISTS login_events (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id         UUID REFERENCES users(id) ON DELETE SET NULL,
  email           VARCHAR(255),

  event           VARCHAR(32)  NOT NULL,   -- register | login | google | refresh
  outcome         VARCHAR(16)  NOT NULL,   -- success | failure
  failure_reason  VARCHAR(120),            -- set only when outcome = 'failure'
  auth_method     VARCHAR(32),             -- password | google

  -- Client identity. All of these arrive as request headers that the
  -- mobile app did not send before this change; they are null for any
  -- caller that does not send them, including older installs.
  client          VARCHAR(32),             -- mobile | admin-portal | unknown
  platform        VARCHAR(32),             -- ios | android | web
  app_version     VARCHAR(32),
  os_version      VARCHAR(32),
  device_model    VARCHAR(64),
  user_agent      TEXT,

  ip_prefix       VARCHAR(64),             -- always: /24 or /48 network
  ip              INET,                    -- only when CAPTURE_SIGNIN_IP=true

  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The user drawer reads "this account's recent events, newest first".
CREATE INDEX IF NOT EXISTS idx_login_events_user
  ON login_events(user_id, created_at DESC);

-- "What happened across the whole system lately", and the retention sweep.
CREATE INDEX IF NOT EXISTS idx_login_events_created
  ON login_events(created_at DESC);

-- "Which accounts share an origin" - the question that started this.
-- Partial, because a null prefix would otherwise dominate the index.
CREATE INDEX IF NOT EXISTS idx_login_events_ip_prefix
  ON login_events(ip_prefix, created_at DESC)
  WHERE ip_prefix IS NOT NULL;

-- Failures are a small fraction of rows but are always queried as a
-- group, so they get their own partial index.
CREATE INDEX IF NOT EXISTS idx_login_events_failures
  ON login_events(created_at DESC)
  WHERE outcome = 'failure';


-- ── USERS: first/last seen and signup provenance ────────────
-- created_at already records when the account was made. These record
-- HOW, and when it was last actually used, which created_at cannot say.

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_seen_at         TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_client        VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_platform      VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_app_version   VARCHAR(32);
ALTER TABLE users ADD COLUMN IF NOT EXISTS signup_ip_prefix     VARCHAR(64);

-- Accounts that predate this migration have no provenance and never
-- will; leaving these null is the honest representation. The portal
-- renders null as "not recorded" rather than inventing a value.


-- ── REFRESH TOKENS: which device holds this session ─────────
-- So the portal can show "active devices" instead of a bare count, and
-- so revoking a session is an informed decision rather than a blind one.

ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS client       VARCHAR(32);
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS platform     VARCHAR(32);
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS app_version  VARCHAR(32);
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS device_model VARCHAR(64);
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS ip_prefix    VARCHAR(64);
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;

-- refresh_tokens already self-prunes in POST /api/auth/refresh
-- ("DELETE ... WHERE expires_at < now() - interval '1 day'"), so these
-- columns inherit that lifetime and need no sweep of their own.
