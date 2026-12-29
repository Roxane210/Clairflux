import {
  ALLOWED_DRIVE_FOLDERS,
  AccountTypeSchema,
  AiBackfillRunStatusSchema,
  AiReviewStatusSchema,
  AiRuleSuggestionStatusSchema,
  ArchiveStatusSchema,
  BankSchema,
  BudgetGroupSchema,
  CategorySourceSchema,
  CheckpointErrorCodeSchema,
  CheckpointStatusSchema,
  CurrencySchema,
  FxSourceSchema,
  RecurringCadenceSchema,
  RecurringDirectionSchema,
  RecurringSourceSchema,
  RecurringStatusSchema,
  RuleMatchModeSchema,
  SyncRunStatusSchema,
  SyncTriggerSchema,
  type AiMonthlyBriefSummary,
  type ArchiveStatus,
  type CheckpointErrorCode,
  type PendingAccountSampleTx,
} from '@clairflux/shared';
import { relations, sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

export {
  ALLOWED_DRIVE_FOLDERS,
  AccountTypeSchema,
  AiBackfillRunStatusSchema,
  AiReviewStatusSchema,
  AiRuleSuggestionStatusSchema,
  ArchiveStatusSchema,
  BankSchema,
  BudgetGroupSchema,
  CategorySourceSchema,
  CheckpointErrorCodeSchema,
  CheckpointStatusSchema,
  CurrencySchema,
  FxSourceSchema,
  RecurringCadenceSchema,
  RecurringDirectionSchema,
  RecurringSourceSchema,
  RecurringStatusSchema,
  RuleMatchModeSchema,
  SyncRunStatusSchema,
  SyncTriggerSchema,
};

export const CHECKPOINT_ERROR_CODES = CheckpointErrorCodeSchema.options;

// ============================================================================
// PostgreSQL Sequence & Enums
// ============================================================================

export const syncRevisionSeq = pgSequence('sync_revision_seq', {
  startWith: 1,
  increment: 1,
  cache: 1,
});

export const bankEnum = pgEnum('bank_enum', ['boursobank', 'revolut']);

export const accountTypeEnum = pgEnum('account_type_enum', [
  'courant',
  'epargne',
  'carte_differee',
  'multi_devises',
  'coffre',
  'autre',
]);

export const currencyEnum = pgEnum('currency_enum', ['EUR', 'USD']);

export const fxSourceEnum = pgEnum('fx_source_enum', [
  'revolut_statement',
  'ecb_reference',
  'nearest_business_day',
  'manual_override',
]);

export const ruleMatchModeEnum = pgEnum('rule_match_mode_enum', [
  'contains',
  'starts_with',
  'exact',
  'regex',
]);

export const syncTriggerEnum = pgEnum('sync_trigger_enum', ['manual']);

export const syncRunStatusEnum = pgEnum('sync_run_status_enum', [
  'running',
  'completed',
  'partial_error',
  'failed',
]);

export const checkpointStatusEnum = pgEnum('checkpoint_status_enum', [
  'pending',
  'skipped',
  'extracting',
  'parsed',
  'awaiting_account_approval',
  'committing',
  'committed',
  'failed',
]);

export const budgetGroupEnum = pgEnum('budget_group_enum', [
  'fixed',
  'variable',
  'non_monthly',
  'income',
  'savings',
  'transfer',
]);

export const categorySourceEnum = pgEnum('category_source_enum', [
  'manual',
  'rule',
  'ai_auto',
  'ai_validated',
  'uncategorized',
]);

export const aiReviewStatusEnum = pgEnum('ai_review_status_enum', [
  'none',
  'pending_review',
  'accepted',
  'rejected',
]);

export const aiBackfillRunStatusEnum = pgEnum('ai_backfill_run_status', [
  'running',
  'completed',
  'partial_error',
  'failed',
  'cancelled',
]);

export const aiRuleSuggestionStatusEnum = pgEnum('ai_rule_suggestion_status', [
  'pending',
  'accepted',
  'dismissed',
]);

export const recurringCadenceEnum = pgEnum('recurring_cadence_enum', [
  'weekly',
  'monthly',
  'quarterly',
  'yearly',
]);

export const recurringStatusEnum = pgEnum('recurring_status_enum', [
  'detected',
  'confirmed',
  'dismissed',
  'cancelled',
]);

export const recurringSourceEnum = pgEnum('recurring_source_enum', [
  'auto_detected',
  'manual',
]);

export const recurringDirectionEnum = pgEnum('recurring_direction_enum', [
  'expense',
  'income',
]);

const nextRevisionDefault = sql`nextval('sync_revision_seq')`;

// ============================================================================
// Tables (Fat-Database Constraints & Targeted Indexes)
// ============================================================================

export const accounts = pgTable(
  'accounts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bank: bankEnum('bank').notNull(),
    accountType: accountTypeEnum('account_type').notNull(),
    nickname: varchar('nickname', { length: 80 }).notNull(),
    detectedName: varchar('detected_name', { length: 120 }).notNull(),
    externalRefMasked: varchar('external_ref_masked', { length: 64 }).notNull(),
    currency: currencyEnum('currency').notNull(),
    currentBalanceCents: bigint('current_balance_cents', { mode: 'number' }).notNull().default(0),
    balanceUpdatedAt: timestamp('balance_updated_at', { withTimezone: true, mode: 'date' }),
    lastStatementClosingDate: date('last_statement_closing_date', { mode: 'string' }),
    isArchived: boolean('is_archived').notNull().default(false),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    unique('uq_accounts_identity').on(t.bank, t.externalRefMasked, t.currency),
    check('chk_accounts_nickname_non_empty', sql`char_length(trim(nickname)) > 0`),
    check('chk_accounts_external_ref_non_empty', sql`char_length(trim(external_ref_masked)) > 0`),
    index('idx_accounts_revision').on(t.revision),
    index('idx_accounts_bank_currency')
      .on(t.bank, t.currency)
      .where(sql`deleted_at IS NULL`),
  ],
);

export const fxRates = pgTable(
  'fx_rates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    rateDate: date('rate_date', { mode: 'string' }).notNull(),
    baseCurrency: currencyEnum('base_currency').notNull(),
    quoteCurrency: currencyEnum('quote_currency').notNull(),
    rateMicro: bigint('rate_micro', { mode: 'number' }).notNull(),
    source: fxSourceEnum('source').notNull(),
    fetchedAt: timestamp('fetched_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_fx_rates_pair_date').on(t.rateDate, t.baseCurrency, t.quoteCurrency),
    check('chk_fx_rates_positive', sql`rate_micro > 0`),
    check('chk_fx_rates_distinct_currencies', sql`base_currency <> quote_currency`),
    index('idx_fx_rates_lookup').on(t.baseCurrency, t.quoteCurrency, t.rateDate.desc()),
  ],
);

export const driveSyncRuns = pgTable(
  'drive_sync_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    triggerMode: syncTriggerEnum('trigger_mode').notNull().default('manual'),
    status: syncRunStatusEnum('status').notNull().default('running'),
    totalFilesDiscovered: integer('total_files_discovered').notNull().default(0),
    filesSkippedUnchanged: integer('files_skipped_unchanged').notNull().default(0),
    filesCommitted: integer('files_committed').notNull().default(0),
    filesFailed: integer('files_failed').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
    errorSummary: text('error_summary'),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  },
  (t) => [
    check('chk_drive_sync_runs_manual_only', sql`trigger_mode = 'manual'`),
    check(
      'chk_drive_sync_runs_counts_non_negative',
      sql`total_files_discovered >= 0 AND files_skipped_unchanged >= 0 AND files_committed >= 0 AND files_failed >= 0`,
    ),
    index('idx_drive_sync_runs_started').on(t.startedAt.desc()),
    index('idx_drive_sync_runs_revision').on(t.revision),
  ],
);

export const driveFiles = pgTable(
  'drive_files',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    driveFileId: varchar('drive_file_id', { length: 128 }).notNull(),
    driveFolderId: varchar('drive_folder_id', { length: 64 }).notNull(),
    bank: bankEnum('bank').notNull(),
    fileName: varchar('file_name', { length: 255 }).notNull(),
    md5Checksum: varchar('md5_checksum', { length: 64 }).notNull(),
    fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull(),
    driveModifiedTime: timestamp('drive_modified_time', { withTimezone: true, mode: 'date' }).notNull(),
    isMissingOnDrive: boolean('is_missing_on_drive').notNull().default(false),
    lastSeenInRunId: uuid('last_seen_in_run_id')
      .notNull()
      .references(() => driveSyncRuns.id, { onDelete: 'restrict' }),
    firstCommittedAt: timestamp('first_committed_at', { withTimezone: true, mode: 'date' }),
    archiveStatus: varchar('archive_status', { length: 24 })
      .$type<ArchiveStatus>()
      .notNull()
      .default('pending'),
    archiveErrorMessage: text('archive_error_message'),
    archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_drive_files_file_md5').on(t.driveFileId, t.md5Checksum),
    check('chk_drive_files_file_size_non_negative', sql`file_size_bytes >= 0`),
    check(
      'chk_drive_files_exclusive_folders',
      sql`drive_folder_id IN ('1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h', '1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus')`,
    ),
    check(
      'chk_drive_files_folder_bank_match',
      sql`(drive_folder_id = '1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h' AND bank = 'boursobank') OR (drive_folder_id = '1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus' AND bank = 'revolut')`,
    ),
    check(
      'chk_drive_files_archive_status_enum',
      sql`archive_status IN ('pending', 'archived', 'archive_failed')`,
    ),
    index('idx_drive_files_folder_missing').on(t.driveFolderId, t.isMissingOnDrive),
    index('idx_drive_files_bank_md5').on(t.bank, t.md5Checksum),
    index('idx_drive_files_archive_status')
      .on(t.archiveStatus)
      .where(sql`archive_status <> 'archived'`),
    index('idx_drive_files_revision').on(t.revision),
  ],
);

export const pdfIngestionCheckpoints = pgTable(
  'pdf_ingestion_checkpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    driveFileRecordId: uuid('drive_file_record_id')
      .notNull()
      .unique()
      .references(() => driveFiles.id, { onDelete: 'restrict' }),
    lastRunId: uuid('last_run_id')
      .notNull()
      .references(() => driveSyncRuns.id, { onDelete: 'restrict' }),
    status: checkpointStatusEnum('status').notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    totalPages: integer('total_pages'),
    parsedPayloadHash: varchar('parsed_payload_hash', { length: 64 }),
    parsedPayloadJson: jsonb('parsed_payload_json').$type<Record<string, unknown>>(),
    statementPeriodStart: date('statement_period_start', { mode: 'string' }),
    statementPeriodEnd: date('statement_period_end', { mode: 'string' }),
    detectedAccountsCount: integer('detected_accounts_count').notNull().default(0),
    insertedTxCount: integer('inserted_tx_count').notNull().default(0),
    dedupSkippedTxCount: integer('dedup_skipped_tx_count').notNull().default(0),
    errorCode: varchar('error_code', { length: 64 }).$type<CheckpointErrorCode>(),
    errorMessage: text('error_message'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    committedAt: timestamp('committed_at', { withTimezone: true, mode: 'date' }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'chk_checkpoint_counts_non_negative',
      sql`attempt_count >= 0 AND detected_accounts_count >= 0 AND inserted_tx_count >= 0 AND dedup_skipped_tx_count >= 0`,
    ),
    check('chk_checkpoint_total_pages_positive', sql`total_pages IS NULL OR total_pages > 0`),
    check('chk_checkpoint_committed_ts', sql`status <> 'committed' OR committed_at IS NOT NULL`),
    check('chk_checkpoint_failed_code', sql`status <> 'failed' OR error_code IS NOT NULL`),
    check(
      'chk_checkpoint_error_code_enum',
      sql`error_code IS NULL OR error_code IN ('GEMINI_TIMEOUT', 'GEMINI_SCHEMA_INVALID', 'GEMINI_QUOTA_EXCEEDED', 'PDF_UNREADABLE', 'DRIVE_DOWNLOAD_ERROR')`,
    ),
    index('idx_checkpoints_status').on(t.status, t.updatedAt.desc()),
  ],
);

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, {
      onDelete: 'restrict',
    }),
    name: varchar('name', { length: 64 }).notNull(),
    slug: varchar('slug', { length: 80 }).notNull(),
    budgetGroup: budgetGroupEnum('budget_group').notNull(),
    colorToken: varchar('color_token', { length: 32 }).notNull().default('slate'),
    sortOrder: integer('sort_order').notNull().default(0),
    isSystem: boolean('is_system').notNull().default(false),
    isArchived: boolean('is_archived').notNull().default(false),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    check('chk_categories_name_non_empty', sql`char_length(trim(name)) > 0`),
    check('chk_categories_slug_non_empty', sql`char_length(trim(slug)) > 0`),
    check('chk_categories_color_non_empty', sql`char_length(trim(color_token)) > 0`),
    check('chk_categories_sort_non_negative', sql`sort_order >= 0`),
    check('chk_categories_no_self_parent', sql`parent_id IS NULL OR parent_id <> id`),
    uniqueIndex('uq_categories_active_slug')
      .on(t.slug)
      .where(sql`deleted_at IS NULL`),
    uniqueIndex('uq_categories_active_sibling_name')
      .on(
        sql`COALESCE(parent_id, '00000000-0000-0000-0000-000000000000'::uuid)`,
        sql`lower(trim(name))`,
      )
      .where(sql`deleted_at IS NULL`),
    index('idx_categories_parent_sort')
      .on(t.parentId, t.sortOrder)
      .where(sql`deleted_at IS NULL`),
    index('idx_categories_budget_group')
      .on(t.budgetGroup)
      .where(sql`deleted_at IS NULL`),
    index('idx_categories_revision').on(t.revision),
  ],
);

export const categorizationRules = pgTable(
  'categorization_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull(),
    priority: integer('priority').notNull().default(100),
    bankFilter: bankEnum('bank_filter'),
    accountIdFilter: uuid('account_id_filter').references(() => accounts.id, {
      onDelete: 'set null',
    }),
    accountTypeFilter: accountTypeEnum('account_type_filter'),
    pattern: varchar('pattern', { length: 200 }).notNull(),
    matchMode: ruleMatchModeEnum('match_mode').notNull().default('contains'),
    targetCategory: varchar('target_category', { length: 64 }).notNull(),
    targetCategoryId: uuid('target_category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    targetSubcategoryId: uuid('target_subcategory_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    markAsInternalTransfer: boolean('mark_as_internal_transfer').notNull().default(false),
    isActive: boolean('is_active').notNull().default(true),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    check('chk_rules_name_non_empty', sql`char_length(trim(name)) > 0`),
    check('chk_rules_priority_range', sql`priority >= 1 AND priority <= 10000`),
    check('chk_rules_pattern_non_empty', sql`char_length(trim(pattern)) > 0`),
    check('chk_rules_target_category_non_empty', sql`char_length(trim(target_category)) > 0`),
    check(
      'chk_rules_subcat_requires_cat',
      sql`target_subcategory_id IS NULL OR target_category_id IS NOT NULL`,
    ),
    index('idx_rules_evaluation')
      .on(t.priority.asc(), t.createdAt.asc(), t.id.asc())
      .where(sql`is_active = true AND deleted_at IS NULL`),
    index('idx_rules_revision').on(t.revision),
  ],
);

export const transactions = pgTable(
  'transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'restrict' }),
    sourceDriveFileId: uuid('source_drive_file_id')
      .notNull()
      .references(() => driveFiles.id, { onDelete: 'restrict' }),
    bookingDate: date('booking_date', { mode: 'string' }).notNull(),
    valueDate: date('value_date', { mode: 'string' }),
    rawLabel: text('raw_label').notNull(),
    cleanLabel: varchar('clean_label', { length: 255 }).notNull(),
    amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
    currency: currencyEnum('currency').notNull(),
    fxRateMicro: bigint('fx_rate_micro', { mode: 'number' }).notNull(),
    amountEurCents: bigint('amount_eur_cents', { mode: 'number' }).notNull(),
    category: varchar('category', { length: 64 }).notNull().default('Non catégorisé'),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    subcategoryId: uuid('subcategory_id').references(() => categories.id, { onDelete: 'set null' }),
    categorySource: categorySourceEnum('category_source').notNull().default('uncategorized'),
    aiSuggestedCategoryId: uuid('ai_suggested_category_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    aiSuggestedSubcategoryId: uuid('ai_suggested_subcategory_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    aiConfidenceBp: integer('ai_confidence_bp'),
    aiReviewStatus: aiReviewStatusEnum('ai_review_status').notNull().default('none'),
    aiReason: varchar('ai_reason', { length: 240 }),
    aiModel: varchar('ai_model', { length: 64 }),
    recurringSeriesId: uuid('recurring_series_id').references((): AnyPgColumn => recurringSeries.id, {
      onDelete: 'set null',
    }),
    matchedRuleId: uuid('matched_rule_id').references(() => categorizationRules.id, {
      onDelete: 'set null',
    }),
    isManualCategory: boolean('is_manual_category').notNull().default(false),
    isInternalTransfer: boolean('is_internal_transfer').notNull().default(false),
    isManualTransferOverride: boolean('is_manual_transfer_override').notNull().default(false),
    transferGroupId: uuid('transfer_group_id'),
    statementOccurrenceIndex: integer('statement_occurrence_index').notNull().default(1),
    dedupHash: varchar('dedup_hash', { length: 64 }).notNull().unique(),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    check('chk_tx_amount_nonzero', sql`amount_cents <> 0`),
    check('chk_tx_fx_positive', sql`fx_rate_micro > 0`),
    check(
      'chk_tx_eur_identity',
      sql`currency <> 'EUR' OR (fx_rate_micro = 1000000 AND amount_eur_cents = amount_cents)`,
    ),
    check('chk_tx_occurrence_min', sql`statement_occurrence_index >= 1`),
    check('chk_tx_subcat_requires_cat', sql`subcategory_id IS NULL OR category_id IS NOT NULL`),
    check(
      'chk_tx_ai_subcat_requires_cat',
      sql`ai_suggested_subcategory_id IS NULL OR ai_suggested_category_id IS NOT NULL`,
    ),
    check(
      'chk_tx_ai_confidence_bp_range',
      sql`ai_confidence_bp IS NULL OR (ai_confidence_bp >= 0 AND ai_confidence_bp <= 10000)`,
    ),
    index('idx_tx_account_date')
      .on(t.accountId, t.bookingDate.desc())
      .where(sql`deleted_at IS NULL`),
    index('idx_tx_booking_date')
      .on(t.bookingDate.desc())
      .where(sql`deleted_at IS NULL`),
    index('idx_tx_aggregates')
      .on(t.isInternalTransfer, t.bookingDate, t.category)
      .where(sql`deleted_at IS NULL`),
    index('idx_tx_category_booking')
      .on(t.categoryId, t.subcategoryId, t.bookingDate.desc())
      .where(sql`deleted_at IS NULL`),
    index('idx_tx_ai_review_queue')
      .on(t.aiReviewStatus, t.aiConfidenceBp.desc(), t.bookingDate.desc())
      .where(sql`ai_review_status = 'pending_review' AND deleted_at IS NULL`),
    index('idx_tx_ai_eligible')
      .on(t.bookingDate)
      .where(
        sql`deleted_at IS NULL AND is_manual_category = false AND is_internal_transfer = false AND matched_rule_id IS NULL`,
      ),
    index('idx_tx_matched_rule')
      .on(t.matchedRuleId)
      .where(sql`matched_rule_id IS NOT NULL AND deleted_at IS NULL`),
    index('idx_tx_recurring_series')
      .on(t.recurringSeriesId, t.bookingDate.desc())
      .where(sql`recurring_series_id IS NOT NULL AND deleted_at IS NULL`),
    index('idx_tx_transfer_group')
      .on(t.transferGroupId)
      .where(sql`transfer_group_id IS NOT NULL AND deleted_at IS NULL`),
    index('idx_tx_transfer_candidates')
      .on(t.currency, t.bookingDate, t.amountCents)
      .where(
        sql`transfer_group_id IS NULL AND is_manual_transfer_override = false AND deleted_at IS NULL`,
      ),
    index('idx_tx_rules_recalc')
      .on(t.isManualCategory, t.isManualTransferOverride)
      .where(sql`deleted_at IS NULL AND transfer_group_id IS NULL`),
    index('idx_tx_revision').on(t.revision),
  ],
);

export const transactionNotes = pgTable(
  'transaction_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    transactionId: uuid('transaction_id')
      .notNull()
      .unique()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    check(
      'chk_tx_notes_content_length',
      sql`char_length(trim(content)) > 0 AND char_length(content) <= 2000`,
    ),
    index('idx_tx_notes_revision').on(t.revision),
  ],
);

export const syncMeta = pgTable('sync_meta', {
  key: varchar('key', { length: 64 }).primaryKey(),
  lastRecalculationRevision: bigint('last_recalculation_revision', { mode: 'number' })
    .notNull()
    .default(0),
  schemaVersion: varchar('schema_version', { length: 32 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const budgetLimits = pgTable(
  'budget_limits',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    category: varchar('category', { length: 80 }).notNull().unique(),
    limitCents: bigint('limit_cents', { mode: 'number' }).notNull(),
    currency: currencyEnum('currency').notNull().default('EUR'),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check('chk_budget_limits_category_non_empty', sql`char_length(trim(category)) > 0`),
    check('chk_budget_limits_positive', sql`limit_cents > 0`),
    index('idx_budget_limits_revision').on(t.revision),
  ],
);

export const appliedClientMutations = pgTable(
  'applied_client_mutations',
  {
    clientMutationId: uuid('client_mutation_id').primaryKey(),
    payloadHash: varchar('payload_hash', { length: 64 }).notNull(),
    appliedAt: timestamp('applied_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    resultStatus: varchar('result_status', { length: 24 }).notNull(),
    resultRevision: bigint('result_revision', { mode: 'number' }).notNull(),
  },
  (t) => [
    check(
      'chk_applied_client_mutations_payload_hash_non_empty',
      sql`char_length(trim(payload_hash)) > 0`,
    ),
    check(
      'chk_applied_client_mutations_result_status',
      sql`result_status IN ('applied', 'duplicate', 'rejected')`,
    ),
    index('idx_applied_client_mutations_applied_at').on(t.appliedAt.desc()),
  ],
);

export const aiCategorizationRuns = pgTable(
  'ai_categorization_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    status: aiBackfillRunStatusEnum('status').notNull().default('running'),
    triggerSource: varchar('trigger_source', { length: 32 }).notNull().default('manual_backfill'),
    cursorTxId: uuid('cursor_tx_id'),
    modelUsed: varchar('model_used', { length: 80 }),
    totalCandidates: integer('total_candidates').notNull().default(0),
    processedCount: integer('processed_count').notNull().default(0),
    autoAppliedCount: integer('auto_applied_count').notNull().default(0),
    queuedReviewCount: integer('queued_review_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    estimatedTokens: integer('estimated_tokens').notNull().default(0),
    lastError: text('last_error'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'chk_ai_runs_counts_non_negative',
      sql`total_candidates >= 0 AND processed_count >= 0 AND auto_applied_count >= 0 AND queued_review_count >= 0 AND failed_count >= 0 AND estimated_tokens >= 0`,
    ),
    check(
      'chk_ai_runs_trigger_source',
      sql`trigger_source IN ('manual_backfill', 'post_pdf_sync')`,
    ),
    check('chk_ai_runs_finished_ts', sql`status = 'running' OR finished_at IS NOT NULL`),
    uniqueIndex('uq_ai_runs_single_running')
      .on(t.status)
      .where(sql`status = 'running'`),
    index('idx_ai_runs_status_started').on(t.status, t.startedAt.desc()),
  ],
);

export const aiRuleSuggestions = pgTable(
  'ai_rule_suggestions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    merchantPattern: varchar('merchant_pattern', { length: 200 }).notNull(),
    matchMode: ruleMatchModeEnum('match_mode').notNull().default('contains'),
    targetCategoryId: uuid('target_category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    targetSubcategoryId: uuid('target_subcategory_id').references(() => categories.id, {
      onDelete: 'set null',
    }),
    sampleCount: integer('sample_count').notNull().default(1),
    status: aiRuleSuggestionStatusEnum('status').notNull().default('pending'),
    acceptedRuleId: uuid('accepted_rule_id').references(() => categorizationRules.id, {
      onDelete: 'set null',
    }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'chk_ai_rule_suggestions_pattern_non_empty',
      sql`char_length(trim(merchant_pattern)) > 0`,
    ),
    check('chk_ai_rule_suggestions_sample_min', sql`sample_count >= 1`),
    check(
      'chk_ai_rule_suggestions_distinct_subcat',
      sql`target_subcategory_id IS NULL OR target_subcategory_id <> target_category_id`,
    ),
    uniqueIndex('uq_ai_rule_suggestions_merchant_pattern').on(t.merchantPattern),
    index('idx_ai_rule_suggestions_status').on(t.status, t.sampleCount.desc()),
    index('idx_ai_rule_suggestions_revision').on(t.revision),
  ],
);

export const budgetConfigs = pgTable(
  'budget_configs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    categoryId: uuid('category_id')
      .notNull()
      .references(() => categories.id, { onDelete: 'restrict' }),
    monthlyLimitCents: bigint('monthly_limit_cents', { mode: 'number' }).notNull(),
    currency: currencyEnum('currency').notNull().default('EUR'),
    rolloverEnabled: boolean('rollover_enabled').notNull().default(false),
    rolloverStartMonth: varchar('rollover_start_month', { length: 7 }),
    rolloverCapCents: bigint('rollover_cap_cents', { mode: 'number' }),
    isActive: boolean('is_active').notNull().default(true),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    uniqueIndex('uq_budget_configs_active_category')
      .on(t.categoryId)
      .where(sql`deleted_at IS NULL`),
    check('chk_budget_configs_limit_positive', sql`monthly_limit_cents > 0`),
    check(
      'chk_budget_configs_rollover_cap_non_negative',
      sql`rollover_cap_cents IS NULL OR rollover_cap_cents >= 0`,
    ),
    check(
      'chk_budget_configs_rollover_start_format',
      sql`rollover_start_month IS NULL OR rollover_start_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'`,
    ),
    check(
      'chk_budget_configs_rollover_requires_start',
      sql`rollover_enabled = false OR rollover_start_month IS NOT NULL`,
    ),
    index('idx_budget_configs_revision').on(t.revision),
  ],
);

export const budgetMonthlyOverrides = pgTable(
  'budget_monthly_overrides',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    budgetConfigId: uuid('budget_config_id')
      .notNull()
      .references(() => budgetConfigs.id, { onDelete: 'cascade' }),
    budgetMonth: varchar('budget_month', { length: 7 }).notNull(),
    overrideLimitCents: bigint('override_limit_cents', { mode: 'number' }),
    rolloverAdjustmentCents: bigint('rollover_adjustment_cents', { mode: 'number' })
      .notNull()
      .default(0),
    note: varchar('note', { length: 300 }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    unique('uq_budget_monthly_overrides_config_month').on(t.budgetConfigId, t.budgetMonth),
    check(
      'chk_budget_overrides_month_format',
      sql`budget_month ~ '^\\d{4}-(0[1-9]|1[0-2])$'`,
    ),
    check(
      'chk_budget_overrides_limit_non_negative',
      sql`override_limit_cents IS NULL OR override_limit_cents >= 0`,
    ),
    index('idx_budget_overrides_revision').on(t.revision),
  ],
);

export const recurringSeries = pgTable(
  'recurring_series',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    merchantKey: varchar('merchant_key', { length: 160 }).notNull(),
    displayName: varchar('display_name', { length: 160 }).notNull(),
    accountId: uuid('account_id').references(() => accounts.id, { onDelete: 'set null' }),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    cadence: recurringCadenceEnum('cadence').notNull(),
    source: recurringSourceEnum('source').notNull().default('auto_detected'),
    direction: recurringDirectionEnum('direction').notNull().default('expense'),
    expectedAmountCents: bigint('expected_amount_cents', { mode: 'number' }).notNull(),
    currency: currencyEnum('currency').notNull(),
    toleranceBp: integer('tolerance_bp').notNull().default(500),
    billingDay: integer('billing_day'),
    lastSeenDate: date('last_seen_date', { mode: 'string' }).notNull(),
    nextExpectedDate: date('next_expected_date', { mode: 'string' }).notNull(),
    previousAmountCents: bigint('previous_amount_cents', { mode: 'number' }),
    priceChangePctBp: integer('price_change_pct_bp'),
    status: recurringStatusEnum('status').notNull().default('detected'),
    cancelledAt: date('cancelled_at', { mode: 'string' }),
    notes: varchar('notes', { length: 240 }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    uniqueIndex('uq_recurring_series_identity')
      .on(t.merchantKey, t.currency, t.cadence, t.direction)
      .where(sql`deleted_at IS NULL`),
    check(
      'chk_recurring_merchant_non_empty',
      sql`char_length(trim(merchant_key)) > 0 AND char_length(trim(display_name)) > 0`,
    ),
    check('chk_recurring_amount_nonzero', sql`expected_amount_cents <> 0`),
    check(
      'chk_recurring_direction_sign',
      sql`(direction = 'expense' AND expected_amount_cents < 0) OR (direction = 'income' AND expected_amount_cents > 0)`,
    ),
    check('chk_recurring_tolerance_bp', sql`tolerance_bp >= 0 AND tolerance_bp <= 5000`),
    check(
      'chk_recurring_billing_day',
      sql`billing_day IS NULL OR (billing_day >= 1 AND billing_day <= 31)`,
    ),
    check('chk_recurring_cancelled_date', sql`status <> 'cancelled' OR cancelled_at IS NOT NULL`),
    index('idx_recurring_status_next')
      .on(t.status, t.nextExpectedDate)
      .where(sql`deleted_at IS NULL`),
    index('idx_recurring_source_status')
      .on(t.source, t.status)
      .where(sql`deleted_at IS NULL`),
    index('idx_recurring_revision').on(t.revision),
  ],
);

export const aiMonthlyBriefs = pgTable(
  'ai_monthly_briefs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    month: varchar('month', { length: 7 }).notNull(),
    scopeKey: varchar('scope_key', { length: 80 }).notNull(),
    displayCurrency: currencyEnum('display_currency').notNull(),
    summaryJson: jsonb('summary_json').$type<AiMonthlyBriefSummary>().notNull(),
    modelUsed: varchar('model_used', { length: 64 }).notNull(),
    dataRevision: bigint('data_revision', { mode: 'number' }).notNull(),
    generatedAt: timestamp('generated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  },
  (t) => [
    unique('uq_ai_monthly_briefs_key').on(t.month, t.scopeKey, t.displayCurrency),
    check('chk_ai_briefs_month_format', sql`month ~ '^\\d{4}-(0[1-9]|1[0-2])$'`),
    check('chk_ai_briefs_scope_non_empty', sql`char_length(trim(scope_key)) > 0`),
    index('idx_ai_monthly_briefs_revision').on(t.revision),
  ],
);

export const accountBalanceAnchors = pgTable(
  'account_balance_anchors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    anchorDate: date('anchor_date', { mode: 'string' }).notNull(),
    balanceCents: bigint('balance_cents', { mode: 'number' }).notNull(),
    currency: currencyEnum('currency').notNull(),
    note: varchar('note', { length: 240 }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    uniqueIndex('uq_balance_anchors_account_date')
      .on(t.accountId, t.anchorDate)
      .where(sql`deleted_at IS NULL`),
    index('idx_balance_anchors_account_date')
      .on(t.accountId, t.anchorDate.desc())
      .where(sql`deleted_at IS NULL`),
    index('idx_balance_anchors_revision').on(t.revision),
  ],
);

export const appSecrets = pgTable(
  'app_secrets',
  {
    key: varchar('key', { length: 64 }).primaryKey(),
    encryptedValue: text('encrypted_value').notNull(),
    maskedHint: varchar('masked_hint', { length: 32 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('chk_app_secrets_key_non_empty', sql`char_length(trim(key)) > 0`),
    check('chk_app_secrets_value_non_empty', sql`char_length(trim(encrypted_value)) > 0`),
  ],
);

export const appSettings = pgTable(
  'app_settings',
  {
    key: varchar('key', { length: 64 }).primaryKey(),
    valueJson: jsonb('value_json').$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('chk_app_settings_key_non_empty', sql`char_length(trim(key)) > 0`),
    check('chk_app_settings_value_object', sql`jsonb_typeof(value_json) = 'object'`),
  ],
);

export const accountAliases = pgTable(
  'account_aliases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bank: bankEnum('bank').notNull(),
    externalRefMasked: varchar('external_ref_masked', { length: 64 }).notNull(),
    currency: currencyEnum('currency').notNull(),
    targetAccountId: uuid('target_account_id')
      .notNull()
      .references(() => accounts.id, { onDelete: 'cascade' }),
    detectedNameSample: varchar('detected_name_sample', { length: 120 }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_account_aliases_identity').on(t.bank, t.externalRefMasked, t.currency),
    check('chk_account_aliases_ref_non_empty', sql`char_length(trim(external_ref_masked)) > 0`),
    index('idx_account_aliases_target').on(t.targetAccountId),
  ],
);

export const pendingAccountApprovals = pgTable(
  'pending_account_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    bank: bankEnum('bank').notNull(),
    externalRefMasked: varchar('external_ref_masked', { length: 64 }).notNull(),
    currency: currencyEnum('currency').notNull(),
    detectedName: varchar('detected_name', { length: 120 }).notNull(),
    accountType: accountTypeEnum('account_type').notNull(),
    closingBalanceCents: bigint('closing_balance_cents', { mode: 'number' }).notNull().default(0),
    statementPeriodStart: date('statement_period_start', { mode: 'string' }),
    statementPeriodEnd: date('statement_period_end', { mode: 'string' }),
    driveFileRecordId: uuid('drive_file_record_id')
      .notNull()
      .references(() => driveFiles.id, { onDelete: 'cascade' }),
    checkpointId: uuid('checkpoint_id')
      .notNull()
      .references(() => pdfIngestionCheckpoints.id, { onDelete: 'cascade' }),
    transactionCount: integer('transaction_count').notNull().default(0),
    sampleTransactionsJson: jsonb('sample_transactions_json')
      .$type<readonly PendingAccountSampleTx[]>()
      .notNull()
      .default([]),
    status: varchar('status', { length: 24 }).notNull().default('pending'),
    resolvedAccountId: uuid('resolved_account_id').references(() => accounts.id, {
      onDelete: 'set null',
    }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
  },
  (t) => [
    unique('uq_pending_approval_checkpoint_acct').on(
      t.checkpointId,
      t.bank,
      t.externalRefMasked,
      t.currency,
    ),
    check(
      'chk_pending_approval_status',
      sql`status IN ('pending', 'approved_new', 'merged_existing', 'rejected')`,
    ),
    check('chk_pending_approval_tx_count', sql`transaction_count >= 0`),
    index('idx_pending_approvals_status_rev').on(t.status, t.revision),
    index('idx_pending_approvals_identity')
      .on(t.bank, t.externalRefMasked, t.currency)
      .where(sql`status = 'pending'`),
    index('idx_pending_approvals_revision').on(t.revision),
  ],
);

export const revokedSessions = pgTable(
  'revoked_sessions',
  {
    jti: varchar('jti', { length: 64 }).primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'date' }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [index('idx_revoked_sessions_expires_at').on(t.expiresAt)],
);

export const budgetSettings = pgTable(
  'budget_settings',
  {
    id: varchar('id', { length: 32 }).primaryKey().default('default'),
    monthlySavingsGoalCents: bigint('monthly_savings_goal_cents', { mode: 'number' }),
    revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'chk_budget_settings_goal_non_negative',
      sql`monthly_savings_goal_cents IS NULL OR monthly_savings_goal_cents >= 0`,
    ),
  ],
);

// ============================================================================
// Drizzle Relations
// ============================================================================

export const accountsRelations = relations(accounts, ({ many }) => ({
  transactions: many(transactions),
  categorizationRules: many(categorizationRules),
  balanceAnchors: many(accountBalanceAnchors),
}));

export const accountBalanceAnchorsRelations = relations(accountBalanceAnchors, ({ one }) => ({
  account: one(accounts, {
    fields: [accountBalanceAnchors.accountId],
    references: [accounts.id],
  }),
}));

export const driveSyncRunsRelations = relations(driveSyncRuns, ({ many }) => ({
  driveFiles: many(driveFiles),
  checkpoints: many(pdfIngestionCheckpoints),
}));

export const driveFilesRelations = relations(driveFiles, ({ one, many }) => ({
  lastSeenInRun: one(driveSyncRuns, {
    fields: [driveFiles.lastSeenInRunId],
    references: [driveSyncRuns.id],
  }),
  checkpoint: one(pdfIngestionCheckpoints, {
    fields: [driveFiles.id],
    references: [pdfIngestionCheckpoints.driveFileRecordId],
  }),
  transactions: many(transactions),
}));

export const pdfIngestionCheckpointsRelations = relations(pdfIngestionCheckpoints, ({ one }) => ({
  driveFile: one(driveFiles, {
    fields: [pdfIngestionCheckpoints.driveFileRecordId],
    references: [driveFiles.id],
  }),
  lastRun: one(driveSyncRuns, {
    fields: [pdfIngestionCheckpoints.lastRunId],
    references: [driveSyncRuns.id],
  }),
}));

export const categoriesRelations = relations(categories, ({ one, many }) => ({
  parent: one(categories, {
    fields: [categories.parentId],
    references: [categories.id],
    relationName: 'category_parent_child',
  }),
  children: many(categories, {
    relationName: 'category_parent_child',
  }),
}));

export const categorizationRulesRelations = relations(categorizationRules, ({ one, many }) => ({
  accountFilter: one(accounts, {
    fields: [categorizationRules.accountIdFilter],
    references: [accounts.id],
  }),
  targetCategoryRef: one(categories, {
    fields: [categorizationRules.targetCategoryId],
    references: [categories.id],
    relationName: 'rule_target_category',
  }),
  targetSubcategoryRef: one(categories, {
    fields: [categorizationRules.targetSubcategoryId],
    references: [categories.id],
    relationName: 'rule_target_subcategory',
  }),
  matchedTransactions: many(transactions),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  account: one(accounts, {
    fields: [transactions.accountId],
    references: [accounts.id],
  }),
  sourceDriveFile: one(driveFiles, {
    fields: [transactions.sourceDriveFileId],
    references: [driveFiles.id],
  }),
  matchedRule: one(categorizationRules, {
    fields: [transactions.matchedRuleId],
    references: [categorizationRules.id],
  }),
  categoryRef: one(categories, {
    fields: [transactions.categoryId],
    references: [categories.id],
    relationName: 'transaction_category',
  }),
  subcategoryRef: one(categories, {
    fields: [transactions.subcategoryId],
    references: [categories.id],
    relationName: 'transaction_subcategory',
  }),
  aiSuggestedCategoryRef: one(categories, {
    fields: [transactions.aiSuggestedCategoryId],
    references: [categories.id],
    relationName: 'transaction_ai_suggested_category',
  }),
  aiSuggestedSubcategoryRef: one(categories, {
    fields: [transactions.aiSuggestedSubcategoryId],
    references: [categories.id],
    relationName: 'transaction_ai_suggested_subcategory',
  }),
  recurringSeriesRef: one(recurringSeries, {
    fields: [transactions.recurringSeriesId],
    references: [recurringSeries.id],
  }),
  note: one(transactionNotes, {
    fields: [transactions.id],
    references: [transactionNotes.transactionId],
  }),
}));

export const transactionNotesRelations = relations(transactionNotes, ({ one }) => ({
  transaction: one(transactions, {
    fields: [transactionNotes.transactionId],
    references: [transactions.id],
  }),
}));

export const aiRuleSuggestionsRelations = relations(aiRuleSuggestions, ({ one }) => ({
  targetCategoryRef: one(categories, {
    fields: [aiRuleSuggestions.targetCategoryId],
    references: [categories.id],
    relationName: 'ai_suggestion_target_category',
  }),
  targetSubcategoryRef: one(categories, {
    fields: [aiRuleSuggestions.targetSubcategoryId],
    references: [categories.id],
    relationName: 'ai_suggestion_target_subcategory',
  }),
  acceptedRule: one(categorizationRules, {
    fields: [aiRuleSuggestions.acceptedRuleId],
    references: [categorizationRules.id],
  }),
}));

export const budgetConfigsRelations = relations(budgetConfigs, ({ one, many }) => ({
  category: one(categories, {
    fields: [budgetConfigs.categoryId],
    references: [categories.id],
  }),
  overrides: many(budgetMonthlyOverrides),
}));

export const budgetMonthlyOverridesRelations = relations(budgetMonthlyOverrides, ({ one }) => ({
  budgetConfig: one(budgetConfigs, {
    fields: [budgetMonthlyOverrides.budgetConfigId],
    references: [budgetConfigs.id],
  }),
}));

export const recurringSeriesRelations = relations(recurringSeries, ({ one, many }) => ({
  account: one(accounts, {
    fields: [recurringSeries.accountId],
    references: [accounts.id],
  }),
  category: one(categories, {
    fields: [recurringSeries.categoryId],
    references: [categories.id],
  }),
  transactions: many(transactions),
}));

// ============================================================================
// Single Source of Truth Inferred Row Types
// ============================================================================

export type AccountRow = typeof accounts.$inferSelect;
export type NewAccountRow = typeof accounts.$inferInsert;

export type FxRateRow = typeof fxRates.$inferSelect;
export type NewFxRateRow = typeof fxRates.$inferInsert;

export type DriveSyncRunRow = typeof driveSyncRuns.$inferSelect;
export type NewDriveSyncRunRow = typeof driveSyncRuns.$inferInsert;

export type DriveFileRow = typeof driveFiles.$inferSelect;
export type NewDriveFileRow = typeof driveFiles.$inferInsert;

export type PdfIngestionCheckpointRow = typeof pdfIngestionCheckpoints.$inferSelect;
export type NewPdfIngestionCheckpointRow = typeof pdfIngestionCheckpoints.$inferInsert;

export type CategoryRow = typeof categories.$inferSelect;
export type NewCategoryRow = typeof categories.$inferInsert;

export type CategorizationRuleRow = typeof categorizationRules.$inferSelect;
export type NewCategorizationRuleRow = typeof categorizationRules.$inferInsert;

export type TransactionRow = typeof transactions.$inferSelect;
export type NewTransactionRow = typeof transactions.$inferInsert;

export type TransactionNoteRow = typeof transactionNotes.$inferSelect;
export type NewTransactionNoteRow = typeof transactionNotes.$inferInsert;

export type SyncMetaRow = typeof syncMeta.$inferSelect;
export type NewSyncMetaRow = typeof syncMeta.$inferInsert;

export type BudgetLimitRow = typeof budgetLimits.$inferSelect;
export type NewBudgetLimitRow = typeof budgetLimits.$inferInsert;

export type AppliedClientMutationRow = typeof appliedClientMutations.$inferSelect;
export type NewAppliedClientMutationRow = typeof appliedClientMutations.$inferInsert;

export type AiCategorizationRunRow = typeof aiCategorizationRuns.$inferSelect;
export type NewAiCategorizationRunRow = typeof aiCategorizationRuns.$inferInsert;

export type AiRuleSuggestionRow = typeof aiRuleSuggestions.$inferSelect;
export type NewAiRuleSuggestionRow = typeof aiRuleSuggestions.$inferInsert;

export type BudgetConfigRow = typeof budgetConfigs.$inferSelect;
export type NewBudgetConfigRow = typeof budgetConfigs.$inferInsert;

export type BudgetMonthlyOverrideRow = typeof budgetMonthlyOverrides.$inferSelect;
export type NewBudgetMonthlyOverrideRow = typeof budgetMonthlyOverrides.$inferInsert;

export type RecurringSeriesRow = typeof recurringSeries.$inferSelect;
export type NewRecurringSeriesRow = typeof recurringSeries.$inferInsert;

export type AiMonthlyBriefRow = typeof aiMonthlyBriefs.$inferSelect;
export type NewAiMonthlyBriefRow = typeof aiMonthlyBriefs.$inferInsert;

export type AccountBalanceAnchorRow = typeof accountBalanceAnchors.$inferSelect;
export type NewAccountBalanceAnchorRow = typeof accountBalanceAnchors.$inferInsert;

export type AppSecretRow = typeof appSecrets.$inferSelect;
export type NewAppSecretRow = typeof appSecrets.$inferInsert;

export type AppSettingRow = typeof appSettings.$inferSelect;
export type NewAppSettingRow = typeof appSettings.$inferInsert;

export type AccountAliasRow = typeof accountAliases.$inferSelect;
export type NewAccountAliasRow = typeof accountAliases.$inferInsert;

export type PendingAccountApprovalRow = typeof pendingAccountApprovals.$inferSelect;
export type NewPendingAccountApprovalRow = typeof pendingAccountApprovals.$inferInsert;

export type BudgetSettingsRow = typeof budgetSettings.$inferSelect;
export type NewBudgetSettingsRow = typeof budgetSettings.$inferInsert;

export const schema = {
  syncRevisionSeq,
  bankEnum,
  accountTypeEnum,
  currencyEnum,
  fxSourceEnum,
  ruleMatchModeEnum,
  syncTriggerEnum,
  syncRunStatusEnum,
  checkpointStatusEnum,
  budgetGroupEnum,
  categorySourceEnum,
  aiReviewStatusEnum,
  aiBackfillRunStatusEnum,
  aiRuleSuggestionStatusEnum,
  recurringCadenceEnum,
  recurringStatusEnum,
  recurringSourceEnum,
  recurringDirectionEnum,
  accounts,
  fxRates,
  driveSyncRuns,
  driveFiles,
  pdfIngestionCheckpoints,
  categories,
  categorizationRules,
  transactions,
  transactionNotes,
  syncMeta,
  budgetLimits,
  appliedClientMutations,
  aiCategorizationRuns,
  aiRuleSuggestions,
  budgetConfigs,
  budgetMonthlyOverrides,
  recurringSeries,
  aiMonthlyBriefs,
  accountBalanceAnchors,
  appSecrets,
  appSettings,
  accountAliases,
  pendingAccountApprovals,
  budgetSettings,
  accountsRelations,
  accountBalanceAnchorsRelations,
  driveSyncRunsRelations,
  driveFilesRelations,
  pdfIngestionCheckpointsRelations,
  categoriesRelations,
  categorizationRulesRelations,
  transactionsRelations,
  transactionNotesRelations,
  aiRuleSuggestionsRelations,
  budgetConfigsRelations,
  budgetMonthlyOverridesRelations,
  recurringSeriesRelations,
} as const;
