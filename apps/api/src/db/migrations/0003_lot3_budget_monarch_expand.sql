-- ClairFlux v1.1.0-build.3 — Lot 3 Expand Migration (100% additive, idempotent, non-destructive)
-- Creates budget_configs, budget_monthly_overrides, and backfills active v1 budget_limits without touching budget_limits.

CREATE TABLE IF NOT EXISTS budget_configs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  monthly_limit_cents bigint NOT NULL,
  currency currency_enum NOT NULL DEFAULT 'EUR',
  rollover_enabled boolean NOT NULL DEFAULT false,
  rollover_start_month varchar(7),
  rollover_cap_cents bigint,
  is_active boolean NOT NULL DEFAULT true,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT chk_budget_configs_limit_positive CHECK (monthly_limit_cents > 0),
  CONSTRAINT chk_budget_configs_rollover_cap_non_negative CHECK (
    rollover_cap_cents IS NULL OR rollover_cap_cents >= 0
  ),
  CONSTRAINT chk_budget_configs_rollover_start_format CHECK (
    rollover_start_month IS NULL OR rollover_start_month ~ '^\d{4}-(0[1-9]|1[0-2])$'
  ),
  CONSTRAINT chk_budget_configs_rollover_requires_start CHECK (
    rollover_enabled = false OR rollover_start_month IS NOT NULL
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_configs_active_category
  ON budget_configs (category_id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_budget_configs_revision
  ON budget_configs (revision);

CREATE TABLE IF NOT EXISTS budget_monthly_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  budget_config_id uuid NOT NULL REFERENCES budget_configs(id) ON DELETE CASCADE,
  budget_month varchar(7) NOT NULL,
  override_limit_cents bigint,
  rollover_adjustment_cents bigint NOT NULL DEFAULT 0,
  note varchar(300),
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT uq_budget_monthly_overrides_config_month UNIQUE (budget_config_id, budget_month),
  CONSTRAINT chk_budget_overrides_month_format CHECK (
    budget_month ~ '^\d{4}-(0[1-9]|1[0-2])$'
  ),
  CONSTRAINT chk_budget_overrides_limit_non_negative CHECK (
    override_limit_cents IS NULL OR override_limit_cents >= 0
  )
);

CREATE INDEX IF NOT EXISTS idx_budget_overrides_revision
  ON budget_monthly_overrides (revision);

INSERT INTO budget_configs (
  category_id,
  monthly_limit_cents,
  currency,
  rollover_enabled,
  is_active,
  revision,
  updated_at
)
SELECT
  categories.id,
  budget_limits.limit_cents,
  budget_limits.currency,
  false,
  true,
  nextval('sync_revision_seq'),
  budget_limits.updated_at
FROM budget_limits
JOIN categories
  ON lower(trim(categories.name)) = lower(trim(budget_limits.category))
 AND categories.parent_id IS NULL
 AND categories.deleted_at IS NULL
WHERE NOT EXISTS (
  SELECT 1
    FROM budget_configs bc
   WHERE bc.category_id = categories.id
     AND bc.deleted_at IS NULL
)
ON CONFLICT DO NOTHING;
