-- ClairFlux v1.1.0-build.4 — Lot 4 Expand Migration (100% additive, idempotent, non-destructive)
-- Creates recurring enums, recurring_series, ai_monthly_briefs, and transactions.recurring_series_id.

DO $$
BEGIN
  CREATE TYPE recurring_cadence_enum AS ENUM (
    'weekly',
    'monthly',
    'quarterly',
    'yearly'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE recurring_status_enum AS ENUM (
    'detected',
    'confirmed',
    'dismissed',
    'cancelled'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE recurring_source_enum AS ENUM (
    'auto_detected',
    'manual'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE recurring_direction_enum AS ENUM (
    'expense',
    'income'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS recurring_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_key varchar(160) NOT NULL,
  display_name varchar(160) NOT NULL,
  account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  cadence recurring_cadence_enum NOT NULL,
  source recurring_source_enum NOT NULL DEFAULT 'auto_detected',
  direction recurring_direction_enum NOT NULL DEFAULT 'expense',
  expected_amount_cents bigint NOT NULL,
  currency currency_enum NOT NULL,
  tolerance_bp integer NOT NULL DEFAULT 500,
  billing_day integer,
  last_seen_date date NOT NULL,
  next_expected_date date NOT NULL,
  previous_amount_cents bigint,
  price_change_pct_bp integer,
  status recurring_status_enum NOT NULL DEFAULT 'detected',
  cancelled_at date,
  notes varchar(240),
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT chk_recurring_merchant_non_empty CHECK (
    char_length(trim(merchant_key)) > 0 AND char_length(trim(display_name)) > 0
  ),
  CONSTRAINT chk_recurring_amount_nonzero CHECK (expected_amount_cents <> 0),
  CONSTRAINT chk_recurring_direction_sign CHECK (
    (direction = 'expense' AND expected_amount_cents < 0)
    OR (direction = 'income' AND expected_amount_cents > 0)
  ),
  CONSTRAINT chk_recurring_tolerance_bp CHECK (tolerance_bp >= 0 AND tolerance_bp <= 5000),
  CONSTRAINT chk_recurring_billing_day CHECK (
    billing_day IS NULL OR (billing_day >= 1 AND billing_day <= 31)
  ),
  CONSTRAINT chk_recurring_cancelled_date CHECK (
    status <> 'cancelled' OR cancelled_at IS NOT NULL
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_recurring_series_identity
  ON recurring_series (merchant_key, currency, cadence, direction)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_recurring_status_next
  ON recurring_series (status, next_expected_date)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_recurring_source_status
  ON recurring_series (source, status)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_recurring_revision
  ON recurring_series (revision);

CREATE TABLE IF NOT EXISTS ai_monthly_briefs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month varchar(7) NOT NULL,
  scope_key varchar(80) NOT NULL,
  display_currency currency_enum NOT NULL,
  summary_json jsonb NOT NULL,
  model_used varchar(64) NOT NULL,
  data_revision bigint NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  CONSTRAINT uq_ai_monthly_briefs_key UNIQUE (month, scope_key, display_currency),
  CONSTRAINT chk_ai_briefs_month_format CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT chk_ai_briefs_scope_non_empty CHECK (char_length(trim(scope_key)) > 0)
);

CREATE INDEX IF NOT EXISTS idx_ai_monthly_briefs_revision
  ON ai_monthly_briefs (revision);

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS recurring_series_id uuid REFERENCES recurring_series(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tx_recurring_series
  ON transactions (recurring_series_id, booking_date DESC)
  WHERE recurring_series_id IS NOT NULL AND deleted_at IS NULL;
