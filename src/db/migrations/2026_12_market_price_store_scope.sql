-- 2026_12_market_price_store_scope.sql
-- ============================================================
-- "Prices are store specific." market_prices has never had a store_id. It is
-- anchored on geography alone, with an 80.5 km (50 mile) radius, so inside one
-- zone it cannot tell two stores apart. Bentonville's Neighborhood Market
-- #2686 sits 3.2 km from Supercenter #100 and prices 28 of 199 shared items
-- differently - 27 of them cheaper - so pooling the two is simply wrong.
--
-- The rule (Avi, 2026-05-19) is that a scanned price is reusable at another
-- store only when it is in the same market AND the same chain+format. The zone
-- radius already carries "same market". This migration adds the missing half.
--
-- WHY A FORMAT KEY AND NOT A store_id: a market price is deliberately shared
-- across the stores it may legitimately represent. Keying it to one store would
-- turn the moat back into per-store data and discard the pooling that makes it
-- useful. chain+format is the unit of "stores that price alike".
--
-- Backfill is possible because every zone anchor is the scanner's own location:
-- all five anchors in the table sit 0-47 m from a specific store. Rows whose
-- anchor cannot be resolved to a store within 100 m keep format_key NULL and
-- stay readable by every format - they are legacy rows of unknown provenance,
-- and inventing a format for them would be worse than admitting we don't know.
--
-- Safe to re-run. Reports what it changed. Touches no prices.
-- ============================================================

BEGIN;

-- ── 1. stores: chain + format, and the key the moat is scoped by ──
ALTER TABLE stores ADD COLUMN IF NOT EXISTS chain        VARCHAR(64);
ALTER TABLE stores ADD COLUMN IF NOT EXISTS store_format VARCHAR(64);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_name = 'stores' AND column_name = 'format_key') THEN
    -- Generated, so chain/format and the key can never drift apart.
    ALTER TABLE stores ADD COLUMN format_key VARCHAR(160)
      GENERATED ALWAYS AS (
        CASE WHEN chain IS NULL OR store_format IS NULL THEN NULL
             ELSE chain || ':' || store_format END
      ) STORED;
    RAISE NOTICE 'added stores.format_key';
  ELSE
    RAISE NOTICE 'skip stores.format_key (already present)';
  END IF;
END $$;

-- Derive from the name. Only the full format phrase is stripped, never a bare
-- "market" - that would turn Whole Foods Market into Whole Foods and, worse,
-- make it collide with nothing useful.
WITH derived AS (
  UPDATE stores s SET
    store_format = CASE
      WHEN s.name ILIKE '%neighborhood market%'                      THEN 'neighborhood_market'
      WHEN s.name ILIKE '%supercenter%' OR s.name ILIKE '%super center%' THEN 'supercenter'
      WHEN s.name ILIKE '%express%'                                  THEN 'express'
      WHEN s.name ILIKE '%warehouse%' OR s.name ILIKE '%wholesale%'  THEN 'warehouse'
      ELSE 'standard'
    END,
    chain = NULLIF(trim(both '_' from regexp_replace(
      regexp_replace(
        replace(lower(trim(s.name)), '''', ''),
        '\s*(neighborhood market|supercenter|super center|express|warehouse|wholesale)\s*', ' ', 'g'),
      '[^a-z0-9]+', '_', 'g')), '')
  WHERE s.chain IS NULL OR s.store_format IS NULL
  RETURNING 1
)
SELECT COUNT(*) AS stores_classified FROM derived;

-- ── 2. market_prices + pending: the scope column ──
ALTER TABLE market_prices         ADD COLUMN IF NOT EXISTS format_key VARCHAR(160);
ALTER TABLE market_prices_pending ADD COLUMN IF NOT EXISTS format_key VARCHAR(160);

CREATE INDEX IF NOT EXISTS idx_market_prices_barcode_format
  ON market_prices (barcode, format_key);

-- ── 3. Backfill from the zone anchor's nearest store, within 100 m.
--       The nearest-store lookup has to sit in its own CTE: an UPDATE target
--       is not part of the FROM clause, so a LATERAL cannot reference it. ──
WITH anchors AS (
  SELECT mp.id,
         COALESCE(mp.anchor_latitude,  mp.latitude)  AS alat,
         COALESCE(mp.anchor_longitude, mp.longitude) AS alng
    FROM market_prices mp
   WHERE mp.format_key IS NULL
     AND COALESCE(mp.anchor_latitude,  mp.latitude)  IS NOT NULL
     AND COALESCE(mp.anchor_longitude, mp.longitude) IS NOT NULL
),
nearest AS (
  SELECT a.id, n.format_key, n.metres
    FROM anchors a
    CROSS JOIN LATERAL (
      SELECT s.format_key,
             6371000 * 2 * asin(sqrt(
               power(sin(radians(s.latitude - a.alat) / 2), 2)
               + cos(radians(a.alat)) * cos(radians(s.latitude))
               * power(sin(radians(s.longitude - a.alng) / 2), 2)
             )) AS metres
        FROM stores s
       WHERE s.format_key IS NOT NULL
         AND s.latitude IS NOT NULL AND s.longitude IS NOT NULL
       ORDER BY metres ASC
       LIMIT 1
    ) n
),
attributed AS (
  UPDATE market_prices mp
     SET format_key = nearest.format_key
    FROM nearest
   WHERE nearest.id = mp.id
     AND nearest.metres <= 100
  RETURNING 1
)
SELECT COUNT(*) AS market_prices_attributed FROM attributed;

-- ── 4. Self-verify. Fail loudly rather than report a success that is not one. ──
DO $$
DECLARE
  unclassified int;
  bad_key      int;
  unattributed int;
  fmt_count    int;
BEGIN
  SELECT COUNT(*) INTO unclassified FROM stores WHERE format_key IS NULL;
  IF unclassified > 0 THEN
    RAISE EXCEPTION 'stores.format_key still NULL on % row(s)', unclassified;
  END IF;

  -- A key must have both halves; 'walmart:' or ':supercenter' would silently
  -- match nothing and look like a working scope.
  SELECT COUNT(*) INTO bad_key FROM stores
   WHERE format_key !~ '^[a-z0-9_]+:[a-z0-9_]+$';
  IF bad_key > 0 THEN
    RAISE EXCEPTION 'stores.format_key malformed on % row(s)', bad_key;
  END IF;

  -- The two Bentonville Walmarts must land in DIFFERENT scopes; that is the
  -- whole point of this migration.
  SELECT COUNT(DISTINCT format_key) INTO fmt_count FROM stores
   WHERE id IN ('34851509-6ef9-45dd-af1a-65e2a3ccc661',
                '6bb68ddd-a7ed-4ef4-b052-054e7d6209b2');
  IF fmt_count <> 2 THEN
    RAISE EXCEPTION 'Supercenter #100 and Neighborhood Market #2686 share a format scope';
  END IF;

  SELECT COUNT(*) INTO unattributed FROM market_prices WHERE format_key IS NULL;
  RAISE NOTICE 'market_prices rows left unscoped (legacy, readable by all): %', unattributed;
  RAISE NOTICE 'store formats: %', (SELECT string_agg(DISTINCT format_key, ', ') FROM stores);
  RAISE NOTICE 'market price scopes: %',
    (SELECT string_agg(k, ', ') FROM (
       SELECT COALESCE(format_key,'(null)') || '=' || COUNT(*) AS k
         FROM market_prices GROUP BY format_key ORDER BY 1) z);
END $$;

COMMIT;
