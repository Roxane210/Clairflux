-- ClairFlux v1.3.0 / v1.4.0 / v1.5.0 — Expand Migration (100% additive, idempotent, non-destructive)
-- Consolidates account_balance_anchors, app_secrets, awaiting_account_approval,
-- account_aliases, pending_account_approvals, budget_settings, and revoked_sessions.

ALTER TYPE checkpoint_status_enum ADD VALUE IF NOT EXISTS 'awaiting_account_approval';
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS account_balance_anchors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  anchor_date date NOT NULL,
  balance_cents bigint NOT NULL,
  currency currency_enum NOT NULL,
  note varchar(240),
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS uq_balance_anchors_account_date
  ON account_balance_anchors (account_id, anchor_date)
  WHERE deleted_at IS NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_balance_anchors_account_date
  ON account_balance_anchors (account_id, anchor_date DESC)
  WHERE deleted_at IS NULL;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_balance_anchors_revision
  ON account_balance_anchors (revision);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS app_secrets (
  key varchar(64) PRIMARY KEY,
  encrypted_value text NOT NULL,
  masked_hint varchar(32) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_app_secrets_key_non_empty CHECK (char_length(trim(key)) > 0),
  CONSTRAINT chk_app_secrets_value_non_empty CHECK (char_length(trim(encrypted_value)) > 0)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS account_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank bank_enum NOT NULL,
  external_ref_masked varchar(64) NOT NULL,
  currency currency_enum NOT NULL,
  target_account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  detected_name_sample varchar(120),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_account_aliases_identity UNIQUE (bank, external_ref_masked, currency),
  CONSTRAINT chk_account_aliases_ref_non_empty CHECK (char_length(trim(external_ref_masked)) > 0)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_account_aliases_target
  ON account_aliases (target_account_id);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS pending_account_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank bank_enum NOT NULL,
  external_ref_masked varchar(64) NOT NULL,
  currency currency_enum NOT NULL,
  detected_name varchar(120) NOT NULL,
  account_type account_type_enum NOT NULL,
  closing_balance_cents bigint NOT NULL DEFAULT 0,
  statement_period_start date,
  statement_period_end date,
  drive_file_record_id uuid NOT NULL REFERENCES drive_files(id) ON DELETE CASCADE,
  checkpoint_id uuid NOT NULL REFERENCES pdf_ingestion_checkpoints(id) ON DELETE CASCADE,
  transaction_count integer NOT NULL DEFAULT 0,
  sample_transactions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  status varchar(24) NOT NULL DEFAULT 'pending',
  resolved_account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  CONSTRAINT uq_pending_approval_checkpoint_acct UNIQUE (checkpoint_id, bank, external_ref_masked, currency),
  CONSTRAINT chk_pending_approval_status CHECK (status IN ('pending', 'approved_new', 'merged_existing', 'rejected')),
  CONSTRAINT chk_pending_approval_tx_count CHECK (transaction_count >= 0)
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_pending_approvals_status_rev
  ON pending_account_approvals (status, revision);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_pending_approvals_identity
  ON pending_account_approvals (bank, external_ref_masked, currency)
  WHERE status = 'pending';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_pending_approvals_revision
  ON pending_account_approvals (revision);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS budget_settings (
  id varchar(32) PRIMARY KEY DEFAULT 'default',
  monthly_savings_goal_cents bigint,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_budget_settings_goal_non_negative CHECK (monthly_savings_goal_cents IS NULL OR monthly_savings_goal_cents >= 0)
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti varchar(64) PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires_at
  ON revoked_sessions (expires_at);
