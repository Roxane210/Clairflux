import { randomUUID } from 'node:crypto';
import {
  DEFAULT_FRENCH_CATEGORY_PACK,
  INTERNAL_TRANSFER_SUBCATEGORY_ID,
  TRANSFERS_ROOT_CATEGORY_ID,
  UNCATEGORIZED_CATEGORY_ID,
  slugifyCategoryName,
  type Category,
} from '@clairflux/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { NeonClients } from './client.js';
import { categories, categorizationRules, transactions } from './schema.js';

type NeonTx = Parameters<Parameters<NeonClients['poolDb']['transaction']>[0]>[0];

interface ActiveCategoryLookup {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly slug: string;
}

const LOT1_DDL_STATEMENTS: readonly string[] = [
  `DO $$
BEGIN
  CREATE TYPE budget_group_enum AS ENUM (
    'fixed',
    'variable',
    'non_monthly',
    'income',
    'savings',
    'transfer'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `DO $$
BEGIN
  CREATE TYPE category_source_enum AS ENUM (
    'manual',
    'rule',
    'ai_auto',
    'ai_validated',
    'uncategorized'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `DO $$
BEGIN
  CREATE TYPE ai_review_status_enum AS ENUM (
    'none',
    'pending_review',
    'accepted',
    'rejected'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `CREATE TABLE IF NOT EXISTS categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES categories(id) ON DELETE RESTRICT,
  name varchar(64) NOT NULL,
  slug varchar(80) NOT NULL,
  budget_group budget_group_enum NOT NULL,
  color_token varchar(32) NOT NULL DEFAULT 'slate',
  sort_order integer NOT NULL DEFAULT 0,
  is_system boolean NOT NULL DEFAULT false,
  is_archived boolean NOT NULL DEFAULT false,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  CONSTRAINT chk_categories_name_non_empty CHECK (char_length(trim(name)) > 0),
  CONSTRAINT chk_categories_slug_non_empty CHECK (char_length(trim(slug)) > 0),
  CONSTRAINT chk_categories_color_non_empty CHECK (char_length(trim(color_token)) > 0),
  CONSTRAINT chk_categories_sort_non_negative CHECK (sort_order >= 0),
  CONSTRAINT chk_categories_no_self_parent CHECK (parent_id IS NULL OR parent_id <> id)
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_active_slug
  ON categories (slug)
  WHERE deleted_at IS NULL;`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_categories_active_sibling_name
  ON categories (
    COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
    lower(trim(name))
  )
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_categories_parent_sort
  ON categories (parent_id, sort_order)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_categories_budget_group
  ON categories (budget_group)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_categories_revision
  ON categories (revision);`,
  `CREATE OR REPLACE FUNCTION enforce_category_max_depth_2()
RETURNS TRIGGER AS $$
DECLARE
  v_parent_parent_id uuid;
  v_parent_found boolean;
BEGIN
  IF NEW.deleted_at IS NULL AND NEW.parent_id IS NOT NULL THEN
    SELECT TRUE, parent_id
      INTO v_parent_found, v_parent_parent_id
      FROM categories
     WHERE id = NEW.parent_id
       AND deleted_at IS NULL;

    IF NOT COALESCE(v_parent_found, FALSE) THEN
      RAISE EXCEPTION 'CATEGORY_PARENT_NOT_FOUND: parent category % does not exist or is inactive', NEW.parent_id
        USING ERRCODE = 'foreign_key_violation';
    END IF;

    IF v_parent_parent_id IS NOT NULL THEN
      RAISE EXCEPTION 'CATEGORY_DEPTH_EXCEEDED: maximum category hierarchy depth is 2 levels'
        USING ERRCODE = 'check_violation';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM categories
       WHERE parent_id = NEW.id
         AND deleted_at IS NULL
    ) THEN
      RAISE EXCEPTION 'CATEGORY_DEPTH_EXCEEDED: cannot nest a root category that already has children'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;`,
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_trigger
     WHERE tgname = 'trg_categories_max_depth_2'
       AND tgrelid = 'categories'::regclass
  ) THEN
    CREATE TRIGGER trg_categories_max_depth_2
      BEFORE INSERT OR UPDATE OF parent_id, deleted_at ON categories
      FOR EACH ROW
      EXECUTE FUNCTION enforce_category_max_depth_2();
  END IF;
END $$;`,
  `ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS subcategory_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS category_source category_source_enum NOT NULL DEFAULT 'uncategorized',
  ADD COLUMN IF NOT EXISTS ai_suggested_category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ai_suggested_subcategory_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ai_confidence_bp integer,
  ADD COLUMN IF NOT EXISTS ai_review_status ai_review_status_enum NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS ai_reason varchar(240),
  ADD COLUMN IF NOT EXISTS ai_model varchar(64);`,
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_subcat_requires_cat'
  ) THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_subcat_requires_cat
      CHECK (subcategory_id IS NULL OR category_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_ai_subcat_requires_cat'
  ) THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_ai_subcat_requires_cat
      CHECK (ai_suggested_subcategory_id IS NULL OR ai_suggested_category_id IS NOT NULL);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_tx_ai_confidence_bp_range'
  ) THEN
    ALTER TABLE transactions
      ADD CONSTRAINT chk_tx_ai_confidence_bp_range
      CHECK (ai_confidence_bp IS NULL OR (ai_confidence_bp >= 0 AND ai_confidence_bp <= 10000));
  END IF;
END $$;`,
  `CREATE INDEX IF NOT EXISTS idx_tx_category_booking
  ON transactions (category_id, subcategory_id, booking_date DESC)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_tx_ai_review_queue
  ON transactions (ai_review_status, ai_confidence_bp DESC, booking_date DESC)
  WHERE ai_review_status = 'pending_review' AND deleted_at IS NULL;`,
  `ALTER TABLE categorization_rules
  ADD COLUMN IF NOT EXISTS target_category_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS target_subcategory_id uuid REFERENCES categories(id) ON DELETE SET NULL;`,
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_rules_subcat_requires_cat'
  ) THEN
    ALTER TABLE categorization_rules
      ADD CONSTRAINT chk_rules_subcat_requires_cat
      CHECK (target_subcategory_id IS NULL OR target_category_id IS NOT NULL);
  END IF;
END $$;`,
];

async function insertSeedItem(tx: NeonTx, item: Category): Promise<void> {
  await tx.execute(sql`
    INSERT INTO categories (
      id,
      parent_id,
      name,
      slug,
      budget_group,
      color_token,
      sort_order,
      is_system,
      is_archived,
      revision
    )
    VALUES (
      ${item.id}::uuid,
      ${item.parent_id}::uuid,
      ${item.name},
      ${item.slug},
      ${item.budget_group}::budget_group_enum,
      ${item.color_token},
      ${item.sort_order},
      ${item.is_system},
      false,
      nextval('sync_revision_seq')
    )
    ON CONFLICT (slug) WHERE deleted_at IS NULL DO NOTHING
  `);
}

function buildCategoryResolvers(rows: readonly ActiveCategoryLookup[]): {
  readonly byLowerName: Map<string, ActiveCategoryLookup>;
  readonly bySlug: Map<string, ActiveCategoryLookup>;
} {
  const byLowerName = new Map<string, ActiveCategoryLookup>();
  const bySlug = new Map<string, ActiveCategoryLookup>();

  // Prefer root categories first when multiple nodes share a name, then keep first match.
  const ordered = [...rows].sort((a, b) => {
    if (a.parentId === null && b.parentId !== null) {
      return -1;
    }
    if (a.parentId !== null && b.parentId === null) {
      return 1;
    }
    return a.name.localeCompare(b.name, 'fr');
  });

  for (const row of ordered) {
    const lowerKey = row.name.trim().toLowerCase();
    if (!byLowerName.has(lowerKey)) {
      byLowerName.set(lowerKey, row);
    }
    if (!bySlug.has(row.slug)) {
      bySlug.set(row.slug, row);
    }
  }

  return { byLowerName, bySlug };
}

function resolveCategoryIds(
  label: string,
  resolvers: {
    readonly byLowerName: Map<string, ActiveCategoryLookup>;
    readonly bySlug: Map<string, ActiveCategoryLookup>;
  },
): { readonly categoryId: string; readonly subcategoryId: string | null } {
  const trimmed = label.trim();
  const lower = trimmed.toLowerCase();
  if (trimmed.length === 0) {
    return { categoryId: UNCATEGORIZED_CATEGORY_ID, subcategoryId: null };
  }

  const direct =
    resolvers.byLowerName.get(lower) ?? resolvers.bySlug.get(slugifyCategoryName(trimmed));

  if (direct !== undefined) {
    if (direct.parentId !== null) {
      return { categoryId: direct.parentId, subcategoryId: direct.id };
    }
    return { categoryId: direct.id, subcategoryId: null };
  }

  return { categoryId: UNCATEGORIZED_CATEGORY_ID, subcategoryId: null };
}

/**
 * Ensures the Lot 1 categories DDL, starter French category pack, custom legacy category
 * migration, and non-destructive backfill of `transactions` / `categorization_rules`
 * are applied idempotently on API startup.
 */
export async function ensureLot1CategoriesSchemaAndSeed(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of LOT1_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }

    const existingCountRows = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(categories);
    const totalCategoryRows = existingCountRows[0]?.count ?? 0;

    if (totalCategoryRows === 0) {
      const roots = DEFAULT_FRENCH_CATEGORY_PACK.filter((item) => item.parent_id === null);
      const children = DEFAULT_FRENCH_CATEGORY_PACK.filter((item) => item.parent_id !== null);

      for (const root of roots) {
        await insertSeedItem(tx, root);
      }
      for (const child of children) {
        await insertSeedItem(tx, child);
      }
    } else {
      // Always guarantee protected fallback & internal transfer system categories exist.
      const requiredIds = new Set<string>([
        UNCATEGORIZED_CATEGORY_ID,
        TRANSFERS_ROOT_CATEGORY_ID,
        INTERNAL_TRANSFER_SUBCATEGORY_ID,
      ]);
      const requiredItems = DEFAULT_FRENCH_CATEGORY_PACK.filter((item) =>
        requiredIds.has(item.id),
      ).sort((a, b) => (a.parent_id === null ? -1 : b.parent_id === null ? 1 : 0));

      for (const item of requiredItems) {
        await insertSeedItem(tx, item);
      }
    }

    const [txDistinctRows, ruleDistinctRows] = await Promise.all([
      tx
        .selectDistinct({ label: transactions.category })
        .from(transactions)
        .where(and(isNull(transactions.deletedAt), isNull(transactions.categoryId))),
      tx
        .selectDistinct({ label: categorizationRules.targetCategory })
        .from(categorizationRules)
        .where(and(isNull(categorizationRules.deletedAt), isNull(categorizationRules.targetCategoryId))),
    ]);

    const initialActiveCategories = await tx
      .select({
        id: categories.id,
        parentId: categories.parentId,
        name: categories.name,
        slug: categories.slug,
      })
      .from(categories)
      .where(isNull(categories.deletedAt));

    let resolvers = buildCategoryResolvers(initialActiveCategories);

    const legacyLabels = new Set<string>();
    for (const row of txDistinctRows) {
      const trimmed = row.label.trim();
      if (trimmed.length > 0) {
        legacyLabels.add(trimmed);
      }
    }
    for (const row of ruleDistinctRows) {
      const trimmed = row.label.trim();
      if (trimmed.length > 0) {
        legacyLabels.add(trimmed);
      }
    }

    let createdCustomCategory = false;
    for (const label of legacyLabels) {
      const lower = label.toLowerCase();
      const slug = slugifyCategoryName(label);
      if (resolvers.byLowerName.has(lower) || resolvers.bySlug.has(slug)) {
        continue;
      }

      const customName = label.slice(0, 64);
      await tx.execute(sql`
        INSERT INTO categories (
          id,
          parent_id,
          name,
          slug,
          budget_group,
          color_token,
          sort_order,
          is_system,
          is_archived,
          revision
        )
        VALUES (
          ${randomUUID()}::uuid,
          NULL,
          ${customName},
          ${slug},
          'variable'::budget_group_enum,
          'slate',
          500,
          false,
          false,
          nextval('sync_revision_seq')
        )
        ON CONFLICT (slug) WHERE deleted_at IS NULL DO NOTHING
      `);
      createdCustomCategory = true;
    }

    if (createdCustomCategory) {
      const refreshedActiveCategories = await tx
        .select({
          id: categories.id,
          parentId: categories.parentId,
          name: categories.name,
          slug: categories.slug,
        })
        .from(categories)
        .where(isNull(categories.deletedAt));
      resolvers = buildCategoryResolvers(refreshedActiveCategories);
    }

    for (const row of ruleDistinctRows) {
      const target = resolveCategoryIds(row.label, resolvers);
      await tx
        .update(categorizationRules)
        .set({
          targetCategoryId: target.categoryId,
          targetSubcategoryId: target.subcategoryId,
        })
        .where(
          and(
            isNull(categorizationRules.deletedAt),
            isNull(categorizationRules.targetCategoryId),
            eq(categorizationRules.targetCategory, row.label),
          ),
        );
    }

    for (const row of txDistinctRows) {
      const target = resolveCategoryIds(row.label, resolvers);
      await tx.execute(sql`
        UPDATE transactions
        SET
          category_id = ${target.categoryId}::uuid,
          subcategory_id = ${target.subcategoryId}::uuid,
          category_source = CASE
            WHEN is_manual_category = true THEN 'manual'::category_source_enum
            WHEN matched_rule_id IS NOT NULL THEN 'rule'::category_source_enum
            ELSE 'uncategorized'::category_source_enum
          END
        WHERE deleted_at IS NULL
          AND category_id IS NULL
          AND category = ${row.label}
      `);
    }
  });
}

const LOT2_AI_DDL_STATEMENTS: readonly string[] = [
  `DO $$
BEGIN
  CREATE TYPE ai_backfill_run_status AS ENUM (
    'running',
    'completed',
    'partial_error',
    'failed',
    'cancelled'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `DO $$
BEGIN
  CREATE TYPE ai_rule_suggestion_status AS ENUM (
    'pending',
    'accepted',
    'dismissed'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `CREATE TABLE IF NOT EXISTS ai_categorization_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  status ai_backfill_run_status NOT NULL DEFAULT 'running',
  trigger_source varchar(32) NOT NULL DEFAULT 'manual_backfill',
  cursor_tx_id uuid,
  model_used varchar(80),
  total_candidates integer NOT NULL DEFAULT 0,
  processed_count integer NOT NULL DEFAULT 0,
  auto_applied_count integer NOT NULL DEFAULT 0,
  queued_review_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  estimated_tokens integer NOT NULL DEFAULT 0,
  last_error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ai_runs_counts_non_negative CHECK (
    total_candidates >= 0
    AND processed_count >= 0
    AND auto_applied_count >= 0
    AND queued_review_count >= 0
    AND failed_count >= 0
    AND estimated_tokens >= 0
  ),
  CONSTRAINT chk_ai_runs_trigger_source CHECK (
    trigger_source IN ('manual_backfill', 'post_pdf_sync')
  ),
  CONSTRAINT chk_ai_runs_finished_ts CHECK (
    status = 'running' OR finished_at IS NOT NULL
  )
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_runs_single_running
  ON ai_categorization_runs (status)
  WHERE status = 'running';`,
  `CREATE INDEX IF NOT EXISTS idx_ai_runs_status_started
  ON ai_categorization_runs (status, started_at DESC);`,
  `CREATE TABLE IF NOT EXISTS ai_rule_suggestions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_pattern varchar(200) NOT NULL,
  match_mode rule_match_mode_enum NOT NULL DEFAULT 'contains',
  target_category_id uuid NOT NULL REFERENCES categories(id) ON DELETE RESTRICT,
  target_subcategory_id uuid REFERENCES categories(id) ON DELETE SET NULL,
  sample_count integer NOT NULL DEFAULT 1,
  status ai_rule_suggestion_status NOT NULL DEFAULT 'pending',
  accepted_rule_id uuid REFERENCES categorization_rules(id) ON DELETE SET NULL,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_ai_rule_suggestions_pattern_non_empty CHECK (char_length(trim(merchant_pattern)) > 0),
  CONSTRAINT chk_ai_rule_suggestions_sample_min CHECK (sample_count >= 1),
  CONSTRAINT chk_ai_rule_suggestions_distinct_subcat CHECK (
    target_subcategory_id IS NULL OR target_subcategory_id <> target_category_id
  )
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_ai_rule_suggestions_merchant_pattern
  ON ai_rule_suggestions (merchant_pattern);`,
  `CREATE INDEX IF NOT EXISTS idx_ai_rule_suggestions_status
  ON ai_rule_suggestions (status, sample_count DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_ai_rule_suggestions_revision
  ON ai_rule_suggestions (revision);`,
  `DROP INDEX IF EXISTS idx_tx_ai_review_status_pending;`,
  `CREATE INDEX IF NOT EXISTS idx_tx_ai_eligible
  ON transactions (booking_date)
  WHERE deleted_at IS NULL AND is_manual_category = false AND is_internal_transfer = false AND matched_rule_id IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_tx_matched_rule
  ON transactions (matched_rule_id)
  WHERE matched_rule_id IS NOT NULL AND deleted_at IS NULL;`,
];

/**
 * Applies the Lot 2 AI categorization DDL objects (`ai_categorization_runs`,
 * `ai_rule_suggestions`, enums, and partial indexes) idempotently and non-destructively.
 */
export async function ensureLot2AiSchema(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of LOT2_AI_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

const LOT3_BUDGET_DDL_AND_BACKFILL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS budget_configs (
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
    rollover_start_month IS NULL OR rollover_start_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'
  ),
  CONSTRAINT chk_budget_configs_rollover_requires_start CHECK (
    rollover_enabled = false OR rollover_start_month IS NOT NULL
  )
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_budget_configs_active_category
  ON budget_configs (category_id)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_budget_configs_revision
  ON budget_configs (revision);`,
  `CREATE TABLE IF NOT EXISTS budget_monthly_overrides (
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
    budget_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'
  ),
  CONSTRAINT chk_budget_overrides_limit_non_negative CHECK (
    override_limit_cents IS NULL OR override_limit_cents >= 0
  )
);`,
  `CREATE INDEX IF NOT EXISTS idx_budget_overrides_revision
  ON budget_monthly_overrides (revision);`,
  `INSERT INTO budget_configs (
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
ON CONFLICT DO NOTHING;`,
];

/**
 * Applies the Lot 3 Monarch budget DDL objects (`budget_configs`, `budget_monthly_overrides`)
 * and backfills existing v1 `budget_limits` rows idempotently and non-destructively.
 */
export async function ensureLot3BudgetMonarchSchema(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of LOT3_BUDGET_DDL_AND_BACKFILL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

const LOT4_ANALYTICS_RECURRING_DDL_STATEMENTS: readonly string[] = [
  `DO $$
BEGIN
  CREATE TYPE recurring_cadence_enum AS ENUM (
    'weekly',
    'monthly',
    'quarterly',
    'yearly'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `DO $$
BEGIN
  CREATE TYPE recurring_status_enum AS ENUM (
    'detected',
    'confirmed',
    'dismissed',
    'cancelled'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `DO $$
BEGIN
  CREATE TYPE recurring_source_enum AS ENUM (
    'auto_detected',
    'manual'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `DO $$
BEGIN
  CREATE TYPE recurring_direction_enum AS ENUM (
    'expense',
    'income'
  );
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;`,
  `CREATE TABLE IF NOT EXISTS recurring_series (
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
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_recurring_series_identity
  ON recurring_series (merchant_key, currency, cadence, direction)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_status_next
  ON recurring_series (status, next_expected_date)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_source_status
  ON recurring_series (source, status)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_recurring_revision
  ON recurring_series (revision);`,
  `CREATE TABLE IF NOT EXISTS ai_monthly_briefs (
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
  CONSTRAINT chk_ai_briefs_month_format CHECK (month ~ '^\\d{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT chk_ai_briefs_scope_non_empty CHECK (char_length(trim(scope_key)) > 0)
);`,
  `CREATE INDEX IF NOT EXISTS idx_ai_monthly_briefs_revision
  ON ai_monthly_briefs (revision);`,
  `ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS recurring_series_id uuid REFERENCES recurring_series(id) ON DELETE SET NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_tx_recurring_series
  ON transactions (recurring_series_id, booking_date DESC)
  WHERE recurring_series_id IS NOT NULL AND deleted_at IS NULL;`,
];

/**
 * Applies the Lot 4 analytics, recurring series, and AI monthly brief DDL objects
 * (`recurring_series`, `ai_monthly_briefs`, enums, and `transactions.recurring_series_id`)
 * idempotently and non-destructively.
 */
export async function ensureLot4AnalyticsRecurringSchema(
  clients: NeonClients,
): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of LOT4_ANALYTICS_RECURRING_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

export const DRIVE_ARCHIVES_DDL_STATEMENTS: readonly string[] = [
  `ALTER TABLE drive_files
  ADD COLUMN IF NOT EXISTS archive_status varchar(24) NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS archive_error_message text,
  ADD COLUMN IF NOT EXISTS archived_at timestamptz;`,
  `DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_drive_files_archive_status_enum'
  ) THEN
    ALTER TABLE drive_files
      ADD CONSTRAINT chk_drive_files_archive_status_enum
      CHECK (archive_status IN ('pending', 'archived', 'archive_failed'));
  END IF;
END $$;`,
  `CREATE INDEX IF NOT EXISTS idx_drive_files_bank_md5
  ON drive_files (bank, md5_checksum);`,
  `CREATE INDEX IF NOT EXISTS idx_drive_files_archive_status
  ON drive_files (archive_status)
  WHERE archive_status <> 'archived';`,
];

/**
 * Applies the Drive Archives & MD5 dedup additive DDL objects on `drive_files`
 * idempotently and non-destructively at API startup.
 */
export async function ensureDriveArchivesSchema(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of DRIVE_ARCHIVES_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

export const BALANCE_ANCHORS_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS account_balance_anchors (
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
);`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_balance_anchors_account_date
  ON account_balance_anchors (account_id, anchor_date)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_balance_anchors_account_date
  ON account_balance_anchors (account_id, anchor_date DESC)
  WHERE deleted_at IS NULL;`,
  `CREATE INDEX IF NOT EXISTS idx_balance_anchors_revision
  ON account_balance_anchors (revision);`,
];

/**
 * Applies the Lot 2 balance anchors DDL objects (`account_balance_anchors` and
 * targeted indexes) idempotently and non-destructively at API startup.
 */
export async function ensureBalanceAnchorsSchema(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of BALANCE_ANCHORS_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

export const APP_SECRETS_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS app_secrets (
  key varchar(64) PRIMARY KEY,
  encrypted_value text NOT NULL,
  masked_hint varchar(32) NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_app_secrets_key_non_empty CHECK (char_length(trim(key)) > 0),
  CONSTRAINT chk_app_secrets_value_non_empty CHECK (char_length(trim(encrypted_value)) > 0)
);`,
];

/**
 * Applies the encrypted server secrets DDL (`app_secrets`) idempotently at API startup.
 */
export async function ensureAppSecretsSchema(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of APP_SECRETS_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

export const APP_SETTINGS_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS app_settings (
  key varchar(64) PRIMARY KEY,
  value_json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_app_settings_key_non_empty CHECK (char_length(trim(key)) > 0),
  CONSTRAINT chk_app_settings_value_object CHECK (jsonb_typeof(value_json) = 'object')
);`,
];

/**
 * Applies the runtime configuration table DDL (`app_settings`) idempotently at API startup.
 */
export async function ensureAppSettingsSchema(clients: NeonClients): Promise<void> {
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of APP_SETTINGS_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}

export const GOVERNANCE_AND_BUDGET_SETTINGS_ENUM_DDL =
  `ALTER TYPE checkpoint_status_enum ADD VALUE IF NOT EXISTS 'awaiting_account_approval';` as const;

export const GOVERNANCE_AND_BUDGET_SETTINGS_DDL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS account_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank bank_enum NOT NULL,
  external_ref_masked varchar(64) NOT NULL,
  currency currency_enum NOT NULL,
  target_account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  detected_name_sample varchar(120),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_account_aliases_identity UNIQUE (bank, external_ref_masked, currency),
  CONSTRAINT chk_account_aliases_ref_non_empty CHECK (char_length(trim(external_ref_masked)) > 0)
);`,
  `CREATE INDEX IF NOT EXISTS idx_account_aliases_target
  ON account_aliases (target_account_id);`,
  `CREATE TABLE IF NOT EXISTS pending_account_approvals (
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
);`,
  `CREATE INDEX IF NOT EXISTS idx_pending_approvals_status_rev
  ON pending_account_approvals (status, revision);`,
  `CREATE INDEX IF NOT EXISTS idx_pending_approvals_identity
  ON pending_account_approvals (bank, external_ref_masked, currency)
  WHERE status = 'pending';`,
  `CREATE INDEX IF NOT EXISTS idx_pending_approvals_revision
  ON pending_account_approvals (revision);`,
  `CREATE TABLE IF NOT EXISTS budget_settings (
  id varchar(32) PRIMARY KEY DEFAULT 'default',
  monthly_savings_goal_cents bigint,
  revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_budget_settings_goal_non_negative CHECK (monthly_savings_goal_cents IS NULL OR monthly_savings_goal_cents >= 0)
);`,
  `CREATE TABLE IF NOT EXISTS revoked_sessions (
  jti varchar(64) PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);`,
  `CREATE INDEX IF NOT EXISTS idx_revoked_sessions_expires_at
  ON revoked_sessions (expires_at);`,
];

/**
 * Applies the Lot 1 (v1.4.0) account governance and budget settings additive DDL
 * (`awaiting_account_approval`, `account_aliases`, `pending_account_approvals`, `budget_settings`)
 * idempotently at API startup.
 */
export async function ensureGovernanceAndBudgetSettingsSchema(
  clients: NeonClients,
): Promise<void> {
  await clients.poolDb.execute(sql.raw(GOVERNANCE_AND_BUDGET_SETTINGS_ENUM_DDL));
  await clients.poolDb.transaction(async (tx) => {
    for (const statement of GOVERNANCE_AND_BUDGET_SETTINGS_DDL_STATEMENTS) {
      await tx.execute(sql.raw(statement));
    }
  });
}
