import { z } from 'zod';
import {
  AI_MAX_REASON_LENGTH,
  AiRuleSuggestionSchema,
} from './ai.js';
import {
  AiMonthlyBriefSchema,
  RecurringSeriesIdSchema,
  RecurringSeriesSchema,
} from './analytics.js';
import { scaleAmountByMicroRate } from './budgets.js';
import {
  BalanceAnchorIdSchema,
  BalanceAnchorSchema,
} from './balance-anchors.js';
import {
  BudgetConfigSchema,
  BudgetMonthlyOverrideSchema,
} from './budgets.js';
import {
  AiReviewStatusSchema,
  CategoryIdSchema,
  CategorySchema,
  CategorySourceSchema,
} from './categories.js';

export * from './ai.js';
export * from './analytics.js';
export * from './balance-anchors.js';
export * from './budget-table.js';
export * from './budgets.js';
export * from './categories.js';
export * from './revolut.js';
export * from './transfers.js';

// ============================================================================
// Branded Primitives & Safe Constructors
// ============================================================================

const SafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

export const AccountIdSchema = z.string().uuid().brand<'AccountId'>();
export type AccountId = z.infer<typeof AccountIdSchema>;

export const TransactionIdSchema = z.string().uuid().brand<'TransactionId'>();
export type TransactionId = z.infer<typeof TransactionIdSchema>;

export const RuleIdSchema = z.string().uuid().brand<'RuleId'>();
export type RuleId = z.infer<typeof RuleIdSchema>;

export const DriveFileIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .brand<'DriveFileId'>();
export type DriveFileId = z.infer<typeof DriveFileIdSchema>;

export const CentsSchema = SafeIntSchema.brand<'Cents'>();
export type Cents = z.infer<typeof CentsSchema>;

export const FxRateMicroSchema = SafeIntSchema.positive().brand<'FxRateMicro'>();
export type FxRateMicro = z.infer<typeof FxRateMicroSchema>;

export const SyncRevisionSchema = SafeIntSchema.nonnegative().brand<'SyncRevision'>();
export type SyncRevision = z.infer<typeof SyncRevisionSchema>;

export function parseAccountId(value: unknown): AccountId {
  return AccountIdSchema.parse(value);
}

export function parseTransactionId(value: unknown): TransactionId {
  return TransactionIdSchema.parse(value);
}

export function parseRuleId(value: unknown): RuleId {
  return RuleIdSchema.parse(value);
}

export function parseDriveFileId(value: unknown): DriveFileId {
  return DriveFileIdSchema.parse(value);
}

export function toCents(value: number): Cents {
  const normalized = Object.is(value, -0) ? 0 : value;
  if (Number.isSafeInteger(normalized)) {
    return normalized as Cents;
  }
  return CentsSchema.parse(normalized);
}

export function toFxRateMicro(value: number): FxRateMicro {
  return FxRateMicroSchema.parse(value);
}

export function toSyncRevision(value: number): SyncRevision {
  const normalized = Object.is(value, -0) ? 0 : value;
  if (Number.isSafeInteger(normalized) && normalized >= 0) {
    return normalized as SyncRevision;
  }
  return SyncRevisionSchema.parse(normalized);
}

// ============================================================================
// Normative Enums & Drive Scope Constants
// ============================================================================

export const BankSchema = z.enum(['boursobank', 'revolut']);
export type Bank = z.infer<typeof BankSchema>;

export const AccountTypeSchema = z.enum([
  'courant',
  'epargne',
  'carte_differee',
  'multi_devises',
  'coffre',
  'autre',
]);
export type AccountType = z.infer<typeof AccountTypeSchema>;

export const CurrencySchema = z.enum(['EUR', 'USD']);
export type Currency = z.infer<typeof CurrencySchema>;

export const FxSourceSchema = z.enum([
  'revolut_statement',
  'ecb_reference',
  'nearest_business_day',
  'manual_override',
]);
export type FxSource = z.infer<typeof FxSourceSchema>;

export const RuleMatchModeSchema = z.enum([
  'contains',
  'starts_with',
  'exact',
  'regex',
]);
export type RuleMatchMode = z.infer<typeof RuleMatchModeSchema>;

export const SyncTriggerSchema = z.enum(['manual']);
export type SyncTrigger = z.infer<typeof SyncTriggerSchema>;

export const SyncRunStatusSchema = z.enum([
  'running',
  'completed',
  'partial_error',
  'failed',
]);
export type SyncRunStatus = z.infer<typeof SyncRunStatusSchema>;

export const CheckpointStatusSchema = z.enum([
  'pending',
  'skipped',
  'extracting',
  'parsed',
  'awaiting_account_approval',
  'committing',
  'committed',
  'failed',
]);
export type CheckpointStatus = z.infer<typeof CheckpointStatusSchema>;

export const ArchiveStatusSchema = z.enum([
  'pending',
  'archived',
  'archive_failed',
]);
export type ArchiveStatus = z.infer<typeof ArchiveStatusSchema>;

export const CheckpointErrorCodeSchema = z.enum([
  'GEMINI_TIMEOUT',
  'GEMINI_SCHEMA_INVALID',
  'GEMINI_QUOTA_EXCEEDED',
  'PDF_UNREADABLE',
  'DRIVE_DOWNLOAD_ERROR',
]);
export type CheckpointErrorCode = z.infer<typeof CheckpointErrorCodeSchema>;

export const ApiErrorCodeSchema = z.enum([
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'INVALID_CREDENTIALS',
  'INVALID_DRIVE_FOLDER_SCOPE',
  'CSRF_ORIGIN_MISMATCH',
  'RESOURCE_NOT_FOUND',
  'SYNC_ALREADY_RUNNING',
  'FILE_NOT_RETRYABLE',
  'VALIDATION_ERROR',
  'CATEGORY_DEPTH_EXCEEDED',
  'CATEGORY_REASSIGN_REQUIRED',
  'CATEGORY_CONFLICT',
  'CATEGORY_HAS_CHILDREN_OR_SYSTEM',
  'AI_BACKFILL_ALREADY_RUNNING',
  'AI_BACKFILL_NOT_RUNNING',
  'AI_SUGGESTION_NOT_FOUND',
  'AI_WORKER_UNAVAILABLE',
  'AI_INVALID_DECISION',
  'RECURRING_AUTO_SERIES_USE_DISMISS',
  'RATE_LIMITED',
  'UPSTREAM_DRIVE_ERROR',
  'UPSTREAM_GEMINI_ERROR',
  'DATABASE_UNAVAILABLE',
  'INTERNAL_ERROR',
]);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ALLOWED_DRIVE_FOLDERS = {
  boursobank: '1pGDvmcePbmIjxJ-lyKdeBMt974GxEx_h',
  revolut: '1cO74NPbgA7kp67Z3rkjAOMqFMDe_Ujus',
} as const satisfies Record<Bank, string>;

export type AllowedDriveFolderId =
  (typeof ALLOWED_DRIVE_FOLDERS)[keyof typeof ALLOWED_DRIVE_FOLDERS];

export const AllowedDriveFolderIdSchema = z.enum([
  ALLOWED_DRIVE_FOLDERS.boursobank,
  ALLOWED_DRIVE_FOLDERS.revolut,
]);

export const EUR_FX_RATE_MICRO: FxRateMicro = toFxRateMicro(1_000_000);
export const CLAIRFLUX_DELTA_SCHEMA_VERSION = '2.0.0' as const;
export const CLAIRFLUX_BUILD_VERSION = '1.6.0' as const;

export function isAllowedDriveFolderId(
  folderId: string,
): folderId is AllowedDriveFolderId {
  return (
    folderId === ALLOWED_DRIVE_FOLDERS.boursobank ||
    folderId === ALLOWED_DRIVE_FOLDERS.revolut
  );
}

export function getBankForDriveFolder(folderId: string): Bank | null {
  if (folderId === ALLOWED_DRIVE_FOLDERS.boursobank) {
    return 'boursobank';
  }
  if (folderId === ALLOWED_DRIVE_FOLDERS.revolut) {
    return 'revolut';
  }
  return null;
}

// ============================================================================
// Core Domain & Delta Sync Zod Schemas
// ============================================================================

export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO calendar date YYYY-MM-DD');

export const IsoMonthSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/, 'Expected ISO calendar month YYYY-MM');

export const IsoDateTimeSchema = z.string().datetime({ offset: true });

export const AccountSchema = z.object({
  id: AccountIdSchema,
  bank: BankSchema,
  account_type: AccountTypeSchema,
  nickname: z.string().trim().min(1).max(80),
  external_ref_masked: z.string().trim().min(1).max(64),
  currency: CurrencySchema,
  current_balance_cents: CentsSchema,
  current_balance_eur_cents: CentsSchema,
  balance_updated_at: IsoDateTimeSchema.nullable(),
  revision: SyncRevisionSchema,
  updated_at: IsoDateTimeSchema,
});
export type Account = z.infer<typeof AccountSchema>;

export const TransactionSchema = z.object({
  id: TransactionIdSchema,
  account_id: AccountIdSchema,
  bank: BankSchema,
  account_type: AccountTypeSchema,
  external_ref_masked: z.string().trim().min(1).max(64),
  booking_date: IsoDateSchema,
  value_date: IsoDateSchema.nullable(),
  raw_label: z.string().min(1),
  clean_label: z.string().min(1).max(255),
  amount_cents: CentsSchema.refine((value) => value !== 0, {
    message: 'Transaction amount_cents cannot be 0',
  }),
  currency: CurrencySchema,
  fx_rate_micro: FxRateMicroSchema,
  amount_eur_cents: CentsSchema,
  category: z.string().trim().min(1).max(64),
  category_id: CategoryIdSchema.nullable().optional(),
  subcategory_id: CategoryIdSchema.nullable().optional(),
  category_source: CategorySourceSchema.optional(),
  ai_review_status: AiReviewStatusSchema.optional(),
  ai_confidence_bp: z.number().int().min(0).max(10000).nullable().optional(),
  ai_suggested_category_id: z.string().uuid().nullable().optional(),
  ai_suggested_subcategory_id: z.string().uuid().nullable().optional(),
  ai_reason: z.string().max(AI_MAX_REASON_LENGTH).nullable().optional(),
  ai_model: z.string().max(80).nullable().optional(),
  recurring_series_id: z.string().uuid().nullable().optional(),
  is_manual_category: z.boolean(),
  matched_rule_id: RuleIdSchema.nullable(),
  is_internal_transfer: z.boolean(),
  is_manual_transfer_override: z.boolean(),
  transfer_group_id: z.string().uuid().nullable(),
  source_drive_file_id: z.string().uuid(),
  revision: SyncRevisionSchema,
  updated_at: IsoDateTimeSchema,
});
export type Transaction = z.infer<typeof TransactionSchema>;

export const TransactionNoteSchema = z.object({
  transaction_id: TransactionIdSchema,
  content: z.string().trim().min(1).max(2000),
  revision: SyncRevisionSchema,
  updated_at: IsoDateTimeSchema,
});
export type TransactionNote = z.infer<typeof TransactionNoteSchema>;

export const CategorizationRuleSchema = z.object({
  id: RuleIdSchema,
  name: z.string().trim().min(1).max(100),
  priority: z.number().int().min(1).max(10000),
  bank_filter: BankSchema.nullable(),
  account_id_filter: AccountIdSchema.nullable(),
  account_type_filter: AccountTypeSchema.nullable(),
  match_mode: RuleMatchModeSchema,
  pattern: z.string().trim().min(1).max(200),
  target_category: z.string().trim().min(1).max(64),
  target_category_id: CategoryIdSchema.nullable().optional(),
  target_subcategory_id: CategoryIdSchema.nullable().optional(),
  mark_as_internal_transfer: z.boolean(),
  is_active: z.boolean(),
  revision: SyncRevisionSchema,
  updated_at: IsoDateTimeSchema,
});
export type CategorizationRule = z.infer<typeof CategorizationRuleSchema>;

export const DriveSyncRunSummarySchema = z.object({
  id: z.string().uuid(),
  status: SyncRunStatusSchema,
  trigger_mode: SyncTriggerSchema,
  started_at: IsoDateTimeSchema,
  finished_at: IsoDateTimeSchema.nullable(),
  total_files_discovered: z.number().int().nonnegative(),
  files_committed: z.number().int().nonnegative(),
  files_skipped_unchanged: z.number().int().nonnegative(),
  files_failed: z.number().int().nonnegative(),
  error_summary: z.string().nullable().optional(),
});
export type DriveSyncRunSummary = z.infer<typeof DriveSyncRunSummarySchema>;

export const DriveSyncFileStatusSchema = z.object({
  drive_file_id: DriveFileIdSchema,
  drive_folder_id: AllowedDriveFolderIdSchema,
  bank: BankSchema,
  file_name: z.string().trim().min(1).max(255),
  status: CheckpointStatusSchema,
  attempt_count: z.number().int().nonnegative(),
  error_code: CheckpointErrorCodeSchema.nullable(),
  error_message: z.string().nullable(),
  archive_status: ArchiveStatusSchema.default('pending'),
  archive_error_message: z.string().nullable().default(null),
  archived_at: IsoDateTimeSchema.nullable().default(null),
  revision: SyncRevisionSchema,
  updated_at: IsoDateTimeSchema,
});
export type DriveSyncFileStatus = z.infer<typeof DriveSyncFileStatusSchema>;

export const DriveSyncStatusSchema = z.object({
  last_run: DriveSyncRunSummarySchema.nullable(),
  files: z.array(DriveSyncFileStatusSchema),
});
export type DriveSyncStatus = z.infer<typeof DriveSyncStatusSchema>;

export const AggregateKpisSchema = z.object({
  consolidated_balance_cents: CentsSchema,
  month_income_cents: CentsSchema,
  month_expenses_excl_transfers_cents: CentsSchema,
  month_internal_transfers_cents: CentsSchema,
});
export type AggregateKpis = z.infer<typeof AggregateKpisSchema>;

export const CumulativeBalancePointSchema = z.object({
  month: IsoMonthSchema,
  label: z.string().min(1),
  closing_balance_cents: CentsSchema,
  net_change_cents: CentsSchema,
});
export type CumulativeBalancePoint = z.infer<typeof CumulativeBalancePointSchema>;

export const ExpenseComparisonItemSchema = z.object({
  category: z.string().min(1).max(64),
  m_minus_1_cents: CentsSchema,
  avg_3m_cents: CentsSchema,
  delta_percent: z.number().finite(),
  transaction_count_m1: z.number().int().nonnegative(),
});
export type ExpenseComparisonItem = z.infer<typeof ExpenseComparisonItemSchema>;

export const ScopeAggregateViewSchema = z.object({
  display_currency: CurrencySchema,
  reference_month: IsoMonthSchema,
  kpis: AggregateKpisSchema,
  cumulative_balance_6m: z.array(CumulativeBalancePointSchema),
  expenses_m1_vs_avg3m: z.array(ExpenseComparisonItemSchema),
});
export type ScopeAggregateView = z.infer<typeof ScopeAggregateViewSchema>;

export const AggregatesSnapshotSchema = z.object({
  computed_at: IsoDateTimeSchema,
  data_revision: SyncRevisionSchema,
  by_scope: z.record(z.string(), ScopeAggregateViewSchema),
});
export type AggregatesSnapshot = z.infer<typeof AggregatesSnapshotSchema>;

export const DeltaSyncResponseSchema = z.object({
  schema_version: z.string().optional(),
  since_revision: SyncRevisionSchema,
  batch_end_revision: SyncRevisionSchema,
  latest_revision: SyncRevisionSchema,
  has_more: z.boolean(),
  full_resync_required: z.boolean(),
  server_time: IsoDateTimeSchema,
  accounts: z.object({
    upserted: z.array(AccountSchema),
    deleted_ids: z.array(AccountIdSchema),
  }),
  transactions: z.object({
    upserted: z.array(TransactionSchema),
    deleted_ids: z.array(TransactionIdSchema),
  }),
  transaction_notes: z.object({
    upserted: z.array(TransactionNoteSchema),
    deleted_transaction_ids: z.array(TransactionIdSchema),
  }),
  categorization_rules: z.object({
    upserted: z.array(CategorizationRuleSchema),
    deleted_ids: z.array(RuleIdSchema),
  }),
  categories: z
    .object({
      upserted: z.array(CategorySchema),
      deleted_ids: z.array(CategoryIdSchema),
    })
    .optional(),
  budget_configs: z
    .object({
      upserted: z.array(BudgetConfigSchema),
      deleted_ids: z.array(z.string().uuid()),
    })
    .optional(),
  budget_monthly_overrides: z
    .object({
      upserted: z.array(BudgetMonthlyOverrideSchema),
      deleted_ids: z.array(z.string().uuid()),
    })
    .optional(),
  ai_rule_suggestions: z.array(AiRuleSuggestionSchema).optional(),
  pending_ai_review_count: z.number().int().min(0).optional(),
  recurring_series: z
    .object({
      upserted: z.array(RecurringSeriesSchema),
      deleted_ids: z.array(RecurringSeriesIdSchema),
    })
    .optional(),
  balance_anchors: z
    .object({
      upserted: z.array(BalanceAnchorSchema),
      deleted_ids: z.array(BalanceAnchorIdSchema),
    })
    .optional(),
  latest_ai_brief: AiMonthlyBriefSchema.nullable().optional(),
  budget_settings: z
    .object({
      monthly_savings_goal_cents: CentsSchema.nullable(),
      revision: SyncRevisionSchema,
      updated_at: IsoDateTimeSchema,
    })
    .nullable()
    .optional(),
  pending_account_approvals: z
    .array(
      z.object({
        id: z.string().uuid(),
        bank: BankSchema,
        external_ref_masked: z.string().trim().min(1).max(64),
        currency: CurrencySchema,
        detected_name: z.string().trim().min(1).max(120),
        account_type: AccountTypeSchema,
        closing_balance_cents: CentsSchema,
        statement_period_start: IsoDateSchema.nullable(),
        statement_period_end: IsoDateSchema.nullable(),
        drive_file_record_id: z.string().uuid(),
        drive_file_name: z.string().trim().min(1).max(255),
        checkpoint_id: z.string().uuid(),
        transaction_count: z.number().int().nonnegative(),
        sample_transactions: z
          .array(
            z.object({
              booking_date: IsoDateSchema,
              clean_label: z.string().trim().min(1).max(160),
              amount_cents: CentsSchema,
              currency: CurrencySchema,
            }),
          )
          .max(3),
        status: z.enum(['pending', 'approved_new', 'merged_existing', 'rejected']),
        resolved_account_id: AccountIdSchema.nullable(),
        revision: SyncRevisionSchema,
        created_at: IsoDateTimeSchema,
        resolved_at: IsoDateTimeSchema.nullable(),
      }),
    )
    .optional(),
  drive_sync_status: DriveSyncStatusSchema,
  aggregates_snapshot: AggregatesSnapshotSchema.nullable(),
});
export type DeltaSyncResponse = z.infer<typeof DeltaSyncResponseSchema>;

export const ApiErrorEnvelopeSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
    retryable: z.boolean().optional(),
    request_id: z.string().optional(),
  }),
});
export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

// ============================================================================
// Settings & Account Consolidation Contracts
// ============================================================================

export const GeminiKeySourceSchema = z.enum(['database', 'env']);
export type GeminiKeySource = z.infer<typeof GeminiKeySourceSchema>;

export const GeminiKeyStatusSchema = z.object({
  configured: z.boolean(),
  source: GeminiKeySourceSchema,
  masked_hint: z.string().trim().min(1).max(32).nullable(),
  updated_at: IsoDateTimeSchema.nullable(),
});
export type GeminiKeyStatus = z.infer<typeof GeminiKeyStatusSchema>;

export const UpdateGeminiKeyBodySchema = z
  .object({
    api_key: z
      .string()
      .trim()
      .min(10, 'La clé API Gemini doit contenir au moins 10 caractères.')
      .max(256, 'La clé API Gemini est trop longue.'),
  })
  .strict();
export type UpdateGeminiKeyBody = z.infer<typeof UpdateGeminiKeyBodySchema>;

export const TestGeminiKeyResponseSchema = z.object({
  valid: z.boolean(),
  message: z.string().min(1),
  status_code: z.number().int().nullable(),
});
export type TestGeminiKeyResponse = z.infer<typeof TestGeminiKeyResponseSchema>;

export const ConsolidateRevolutResultSchema = z.object({
  groups_consolidated: z.number().int().nonnegative(),
  merged_accounts_count: z.number().int().nonnegative(),
  deduplicated_transactions_count: z.number().int().nonnegative(),
  reassigned_anchors_count: z.number().int().nonnegative(),
  remaining_revolut_accounts: z.number().int().nonnegative(),
  latest_revision: SyncRevisionSchema,
});
export type ConsolidateRevolutResult = z.infer<typeof ConsolidateRevolutResultSchema>;

// ============================================================================
// Lot 1 (v1.4.0): Account Governance, Manual Merge & Budget Settings
// ============================================================================

export const AccountBalanceMergeModeSchema = z.enum(['latest_statement', 'sum_balances']);
export type AccountBalanceMergeMode = z.infer<typeof AccountBalanceMergeModeSchema>;

export const MergeAccountsBodySchema = z
  .object({
    target_account_id: AccountIdSchema,
    source_account_ids: z.array(AccountIdSchema).min(1).max(50),
    balance_mode: AccountBalanceMergeModeSchema.default('latest_statement'),
    target_nickname: z.string().trim().min(1).max(80).optional(),
    dry_run: z.boolean().default(false),
  })
  .strict()
  .superRefine((value, ctx) => {
    const seen = new Set<string>();
    for (let idx = 0; idx < value.source_account_ids.length; idx += 1) {
      const srcId = value.source_account_ids[idx];
      if (srcId === undefined) continue;
      if (srcId === value.target_account_id) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['source_account_ids', idx],
          message: 'Le compte cible ne peut pas figurer dans les comptes sources à fusionner.',
        });
      }
      if (seen.has(srcId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['source_account_ids', idx],
          message: 'Doublon détecté dans source_account_ids.',
        });
      }
      seen.add(srcId);
    }
  });
export type MergeAccountsBody = z.infer<typeof MergeAccountsBodySchema>;

export const MergeAccountsResultSchema = z.object({
  dry_run: z.boolean(),
  target_account: AccountSchema,
  merged_accounts_count: z.number().int().nonnegative(),
  reassigned_transactions_count: z.number().int().nonnegative(),
  deduplicated_transactions_count: z.number().int().nonnegative(),
  reassigned_anchors_count: z.number().int().nonnegative(),
  created_aliases_count: z.number().int().nonnegative(),
  latest_revision: SyncRevisionSchema,
});
export type MergeAccountsResult = z.infer<typeof MergeAccountsResultSchema>;

export const PendingAccountApprovalStatusSchema = z.enum([
  'pending',
  'approved_new',
  'merged_existing',
  'rejected',
]);
export type PendingAccountApprovalStatus = z.infer<
  typeof PendingAccountApprovalStatusSchema
>;

export const PendingAccountSampleTxSchema = z.object({
  booking_date: IsoDateSchema,
  clean_label: z.string().trim().min(1).max(160),
  amount_cents: CentsSchema,
  currency: CurrencySchema,
});
export type PendingAccountSampleTx = z.infer<typeof PendingAccountSampleTxSchema>;

export const PendingAccountApprovalSchema = z.object({
  id: z.string().uuid(),
  bank: BankSchema,
  external_ref_masked: z.string().trim().min(1).max(64),
  currency: CurrencySchema,
  detected_name: z.string().trim().min(1).max(120),
  account_type: AccountTypeSchema,
  closing_balance_cents: CentsSchema,
  statement_period_start: IsoDateSchema.nullable(),
  statement_period_end: IsoDateSchema.nullable(),
  drive_file_record_id: z.string().uuid(),
  drive_file_name: z.string().trim().min(1).max(255),
  checkpoint_id: z.string().uuid(),
  transaction_count: z.number().int().nonnegative(),
  sample_transactions: z.array(PendingAccountSampleTxSchema).max(3),
  status: PendingAccountApprovalStatusSchema,
  resolved_account_id: AccountIdSchema.nullable(),
  revision: SyncRevisionSchema,
  created_at: IsoDateTimeSchema,
  resolved_at: IsoDateTimeSchema.nullable(),
});
export type PendingAccountApproval = z.infer<typeof PendingAccountApprovalSchema>;

export const PendingAccountApprovalsListResponseSchema = z.object({
  approvals: z.array(PendingAccountApprovalSchema),
  latest_revision: SyncRevisionSchema,
});
export type PendingAccountApprovalsListResponse = z.infer<
  typeof PendingAccountApprovalsListResponseSchema
>;

export const ResolvePendingAccountApprovalBodySchema = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('merge_existing'),
      target_account_id: AccountIdSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('create_new'),
      nickname: z.string().trim().min(1).max(80),
      account_type: AccountTypeSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('reject'),
    })
    .strict(),
]);
export type ResolvePendingAccountApprovalBody = z.infer<
  typeof ResolvePendingAccountApprovalBodySchema
>;

export const ResolvePendingAccountApprovalResultSchema = z.object({
  approval: PendingAccountApprovalSchema,
  resolved_approvals_count: z.number().int().min(1),
  created_account: AccountSchema.nullable(),
  resumed_checkpoints_count: z.number().int().nonnegative(),
  worker_resume_pending: z.boolean(),
  latest_revision: SyncRevisionSchema,
});
export type ResolvePendingAccountApprovalResult = z.infer<
  typeof ResolvePendingAccountApprovalResultSchema
>;

export const BudgetSettingsSchema = z.object({
  monthly_savings_goal_cents: CentsSchema.nullable(),
  revision: SyncRevisionSchema,
  updated_at: IsoDateTimeSchema,
});
export type BudgetSettings = z.infer<typeof BudgetSettingsSchema>;

export const UpdateBudgetSettingsBodySchema = z
  .object({
    monthly_savings_goal_cents: z
      .number()
      .int()
      .min(0)
      .max(Number.MAX_SAFE_INTEGER)
      .nullable(),
  })
  .strict();
export type UpdateBudgetSettingsBody = z.infer<typeof UpdateBudgetSettingsBodySchema>;

// ============================================================================
// Pure Monetary Arithmetic & Exhaustiveness Helpers
// ============================================================================

/**
 * Converts a signed integer amount in cents into EUR cents using a micro-unit
 * FX rate (`1.000000` = `1_000_000`), avoiding intermediate float overflow and
 * matching `Math.round((amountCents * fxRateMicro) / 1_000_000)` semantics.
 */
export function convertToEurCents(
  amountCents: Cents,
  fxRateMicro: FxRateMicro,
): Cents {
  if (fxRateMicro === EUR_FX_RATE_MICRO) {
    return amountCents;
  }
  return toCents(scaleAmountByMicroRate(amountCents, fxRateMicro));
}

const MONEY_FORMATTERS: Readonly<Record<Currency, Intl.NumberFormat>> = {
  EUR: new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }),
  USD: new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }),
};

/**
 * Formats an integer cents amount for display using `fr-FR` locale rules.
 * Division by 100 is strictly confined to UI presentation.
 */
export function formatMoney(cents: Cents, currency: Currency): string {
  const safeValue = cents === 0 ? 0 : cents;
  return MONEY_FORMATTERS[currency].format(safeValue / 100);
}

/**
 * Parses a decimal monetary string (`"12,34"`, `"-45.6"`, `"1 200,50 €"`) into integer cents
 * via exact string splitting without floating-point rounding drift.
 */
export function parseDecimalMoneyToCents(raw: string): Cents | null {
  const cleaned = raw.trim().replace(/[\s\u00A0\u202F€$]/gu, '').replace(',', '.');
  if (cleaned.length === 0) {
    return null;
  }
  const match = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/u.exec(cleaned);
  if (match === null) {
    return null;
  }
  const sign = match[1] === '-' ? -1 : 1;
  const intPart = match[2] ?? '0';
  const fracRaw = match[3] ?? match[4] ?? '';
  if (fracRaw.length > 2) {
    return null;
  }
  const fracPadded = fracRaw.padEnd(2, '0');
  const numeric = Number(`${intPart}${fracPadded}`) * sign;
  if (!Number.isSafeInteger(numeric)) {
    return null;
  }
  return toCents(numeric === 0 ? 0 : numeric);
}

/**
 * Returns the local calendar month (`YYYY-MM`) for the given Date (defaults to now).
 */
export function getLocalCalendarMonth(date: Date = new Date()): string {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Returns the local calendar ISO date (`YYYY-MM-DD`) for the given Date (defaults to now).
 */
export function getLocalIsoDate(date: Date = new Date()): string {
  const month = getLocalCalendarMonth(date);
  const day = String(date.getDate()).padStart(2, '0');
  return `${month}-${day}`;
}

/**
 * Compile-time and runtime exhaustiveness guard for discriminated unions and enums.
 */
export function assertNever(value: never, message?: string): never {
  throw new Error(
    message ?? `Unexpected value in exhaustive check: ${String(value)}`,
  );
}
