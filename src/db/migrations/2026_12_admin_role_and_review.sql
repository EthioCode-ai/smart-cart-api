-- ============================================================
-- ADMIN ROLE, AND A REVIEW RECORD WORTH KEEPING
-- December 2026.
--
-- WHY A ROLE AT ALL
-- There was no staff concept in this database. Every authenticated account
-- was equal, so an admin endpoint would have been protected by nothing: any
-- shopper with a token could approve a correction or overrule a finding about
-- somebody's food. One column and one middleware is the smallest honest fix.
--
-- WHY THE REVIEW CARRIES A NAME AND A TIME
-- The screening dictionary's README is explicit about what a review has to
-- record: "Store the original panel, file hash, item ID, variant, capture
-- date, exact quote, reviewer and decision." A decision with nobody's name on
-- it cannot be questioned later, and these decisions are about what the app
-- tells people is in their food.
-- ============================================================

-- ── Who is staff ─────────────────────────────────────────────
-- Default 'user'. A migration that granted anybody admin by default would be
-- the whole problem again in one line.
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT
  NOT NULL DEFAULT 'user'
  CHECK (role IN ('user', 'admin'));

-- Partial: the table is almost entirely 'user', so only the admins are worth
-- indexing.
CREATE INDEX IF NOT EXISTS idx_users_admin ON users (role) WHERE role = 'admin';

COMMENT ON COLUMN users.role IS
  'user | admin. Grant with an explicit UPDATE; never defaulted, never set '
  'from anything a client can send.';

-- ── The review record ───────────────────────────────────────
ALTER TABLE product_additives ADD COLUMN IF NOT EXISTS reviewed_by UUID
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE product_additives ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
-- What the reviewer saw that the text did not say: a nested ingredient, a
-- negation, a lake colour, a damaged panel.
ALTER TABLE product_additives ADD COLUMN IF NOT EXISTS reviewer_note TEXT;

CREATE INDEX IF NOT EXISTS idx_product_additives_review
  ON product_additives (review) WHERE review = 'pending';

-- A panel that was read and found to say something other than the text we
-- held. Kept per product rather than per finding, because it is a fact about
-- the capture and not about any one ingredient.
ALTER TABLE products ADD COLUMN IF NOT EXISTS panel_reviewed_by UUID
  REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE products ADD COLUMN IF NOT EXISTS panel_reviewed_at TIMESTAMPTZ;
