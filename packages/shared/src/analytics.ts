import { z } from 'zod';
import {
  BudgetMonthSchema,
  BudgetScopeSchema,
  addMonthsToBudgetMonth,
  scaleAmountByMicroRate,
  type BudgetAccountScopeInput,
  type BudgetCategoryInput,
  type BudgetMonth,
  type BudgetTransactionInput,
} from './budgets.js';
import {
  BudgetGroupSchema,
  UNCATEGORIZED_CATEGORY_ID,
  type BudgetGroup,
} from './categories.js';

// ============================================================================
// Normative Enums & Branded IDs (Lot 4 — Analytics, Recurring & AI Briefs)
// ============================================================================

const AnalyticsSafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

const AnalyticsIsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO calendar date YYYY-MM-DD');

const AnalyticsIsoDateTimeSchema = z.string().datetime({ offset: true });
const AnalyticsCurrencySchema = z.enum(['EUR', 'USD']);

export const RecurringCadenceSchema = z.enum(['weekly', 'monthly', 'quarterly', 'yearly']);
export type RecurringCadence = z.infer<typeof RecurringCadenceSchema>;

export const RecurringStatusSchema = z.enum([
  'detected',
  'confirmed',
  'dismissed',
  'cancelled',
]);
export type RecurringStatus = z.infer<typeof RecurringStatusSchema>;

export const RecurringSourceSchema = z.enum(['auto_detected', 'manual']);
export type RecurringSource = z.infer<typeof RecurringSourceSchema>;

export const RecurringDirectionSchema = z.enum(['expense', 'income']);
export type RecurringDirection = z.infer<typeof RecurringDirectionSchema>;

export const RecurringSeriesIdSchema = z.string().uuid().brand<'RecurringSeriesId'>();
export type RecurringSeriesId = z.infer<typeof RecurringSeriesIdSchema>;

export function parseRecurringSeriesId(value: unknown): RecurringSeriesId {
  return RecurringSeriesIdSchema.parse(value);
}

export const AiMonthlyBriefIdSchema = z.string().uuid().brand<'AiMonthlyBriefId'>();
export type AiMonthlyBriefId = z.infer<typeof AiMonthlyBriefIdSchema>;

export function parseAiMonthlyBriefId(value: unknown): AiMonthlyBriefId {
  return AiMonthlyBriefIdSchema.parse(value);
}

// ============================================================================
// Recurring Series & Calendar Contracts (§8.5)
// ============================================================================

export const RecurringSeriesSchema = z.object({
  id: RecurringSeriesIdSchema,
  merchant_key: z.string().trim().min(1).max(160),
  display_name: z.string().trim().min(1).max(160),
  account_id: z.string().uuid().nullable(),
  category_id: z.string().uuid().nullable(),
  cadence: RecurringCadenceSchema,
  source: RecurringSourceSchema,
  direction: RecurringDirectionSchema,
  expected_amount_cents: AnalyticsSafeIntSchema.refine((value) => value !== 0, {
    message: 'expected_amount_cents cannot be 0',
  }),
  currency: AnalyticsCurrencySchema,
  tolerance_bp: z.number().int().min(0).max(5000),
  billing_day: z.number().int().min(1).max(31).nullable(),
  last_seen_date: AnalyticsIsoDateSchema,
  next_expected_date: AnalyticsIsoDateSchema,
  previous_amount_cents: AnalyticsSafeIntSchema.nullable(),
  price_change_pct_bp: z.number().int().nullable(),
  status: RecurringStatusSchema,
  cancelled_at: AnalyticsIsoDateSchema.nullable(),
  notes: z.string().max(240).nullable(),
  revision: AnalyticsSafeIntSchema.nonnegative(),
  updated_at: AnalyticsIsoDateTimeSchema.optional(),
  deleted_at: AnalyticsIsoDateTimeSchema.nullable().optional(),
});
export type RecurringSeries = z.infer<typeof RecurringSeriesSchema>;

export const CreateRecurringSeriesBodySchema = z.object({
  display_name: z.string().trim().min(1).max(160),
  expected_amount_cents: AnalyticsSafeIntSchema.refine((value) => value !== 0, {
    message: 'expected_amount_cents cannot be 0',
  }),
  currency: AnalyticsCurrencySchema.default('EUR'),
  cadence: RecurringCadenceSchema,
  direction: RecurringDirectionSchema.default('expense'),
  billing_day: z.number().int().min(1).max(31).nullable().optional(),
  next_expected_date: AnalyticsIsoDateSchema,
  account_id: z.string().uuid().nullable().optional(),
  category_id: z.string().uuid().nullable().optional(),
  tolerance_bp: z.number().int().min(0).max(5000).default(500),
  notes: z.string().trim().max(240).nullable().optional(),
});
export type CreateRecurringSeriesBody = z.infer<typeof CreateRecurringSeriesBodySchema>;

export const UpdateRecurringSeriesBodySchema = z.object({
  status: RecurringStatusSchema.optional(),
  display_name: z.string().trim().min(1).max(160).optional(),
  billing_day: z.number().int().min(1).max(31).nullable().optional(),
  cadence: RecurringCadenceSchema.optional(),
  expected_amount_cents: AnalyticsSafeIntSchema.refine((value) => value !== 0, {
    message: 'expected_amount_cents cannot be 0',
  }).optional(),
  next_expected_date: AnalyticsIsoDateSchema.optional(),
  category_id: z.string().uuid().nullable().optional(),
  cancelled_at: AnalyticsIsoDateSchema.nullable().optional(),
  notes: z.string().trim().max(240).nullable().optional(),
});
export type UpdateRecurringSeriesBody = z.infer<typeof UpdateRecurringSeriesBodySchema>;

export const RecurringCalendarOccurrenceSchema = z.object({
  date: AnalyticsIsoDateSchema,
  status: z.enum(['paid', 'upcoming']),
  matched_transaction_id: z.string().uuid().nullable(),
  series_id: RecurringSeriesIdSchema,
  display_name: z.string().trim().min(1).max(160),
  cadence: RecurringCadenceSchema,
  source: RecurringSourceSchema,
  direction: RecurringDirectionSchema,
  amount_cents: AnalyticsSafeIntSchema,
  amount_eur_cents: AnalyticsSafeIntSchema,
  currency: AnalyticsCurrencySchema,
  price_change_pct_bp: z.number().int().nullable(),
});
export type RecurringCalendarOccurrence = z.infer<typeof RecurringCalendarOccurrenceSchema>;

export const RecurringCalendarSummarySchema = z.object({
  monthly_smoothed_cents: AnalyticsSafeIntSchema.nonnegative(),
  annual_smoothed_part_cents: AnalyticsSafeIntSchema.nonnegative(),
  paid_this_month_cents: AnalyticsSafeIntSchema.nonnegative(),
  remaining_this_month_cents: AnalyticsSafeIntSchema.nonnegative(),
});
export type RecurringCalendarSummary = z.infer<typeof RecurringCalendarSummarySchema>;

export const RecurringCalendarResponseSchema = z.object({
  month: BudgetMonthSchema,
  scope: BudgetScopeSchema,
  display_currency: AnalyticsCurrencySchema,
  include_income: z.boolean(),
  summary: RecurringCalendarSummarySchema,
  occurrences: z.array(RecurringCalendarOccurrenceSchema),
  series: z.array(RecurringSeriesSchema),
  data_revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type RecurringCalendarResponse = z.infer<typeof RecurringCalendarResponseSchema>;

// ============================================================================
// Category Analytics, Cash Flow, Sankey, Forecast & Top Merchants Contracts
// ============================================================================

export const CategoryAnalyticsSubItemSchema = z.object({
  category_id: z.string().uuid(),
  name: z.string().trim().min(1).max(64),
  spent_cents: AnalyticsSafeIntSchema.nonnegative(),
  share_bp: z.number().int().min(0).max(10000),
  transaction_count: z.number().int().nonnegative(),
});
export type CategoryAnalyticsSubItem = z.infer<typeof CategoryAnalyticsSubItemSchema>;

export const CategoryAnalyticsItemSchema = z.object({
  category_id: z.string().uuid(),
  name: z.string().trim().min(1).max(64),
  budget_group: BudgetGroupSchema,
  color_token: z.string().trim().min(1).max(32),
  spent_cents: AnalyticsSafeIntSchema.nonnegative(),
  share_bp: z.number().int().min(0).max(10000),
  transaction_count: z.number().int().nonnegative(),
  avg_3m_cents: AnalyticsSafeIntSchema.nonnegative(),
  subcategories: z.array(CategoryAnalyticsSubItemSchema),
});
export type CategoryAnalyticsItem = z.infer<typeof CategoryAnalyticsItemSchema>;

export const CategoryAnalyticsResponseSchema = z.object({
  scope: BudgetScopeSchema,
  display_currency: AnalyticsCurrencySchema,
  from: AnalyticsIsoDateSchema,
  to: AnalyticsIsoDateSchema,
  total_expenses_cents: AnalyticsSafeIntSchema.nonnegative(),
  categories: z.array(CategoryAnalyticsItemSchema),
  data_revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type CategoryAnalyticsResponse = z.infer<typeof CategoryAnalyticsResponseSchema>;

export const CashflowMonthPointSchema = z.object({
  month: BudgetMonthSchema,
  label: z.string().trim().min(1).max(24),
  income_cents: AnalyticsSafeIntSchema.nonnegative(),
  expenses_cents: AnalyticsSafeIntSchema.nonnegative(),
  net_savings_cents: AnalyticsSafeIntSchema,
  savings_rate_bp: z.number().int(),
});
export type CashflowMonthPoint = z.infer<typeof CashflowMonthPointSchema>;

export const SankeyNodeKindSchema = z.enum([
  'income',
  'pool',
  'budget_group',
  'category',
  'savings',
]);
export type SankeyNodeKind = z.infer<typeof SankeyNodeKindSchema>;

export const SankeyNodeSchema = z.object({
  id: z.string().trim().min(1).max(100),
  label: z.string().trim().min(1).max(80),
  kind: SankeyNodeKindSchema,
});
export type SankeyNode = z.infer<typeof SankeyNodeSchema>;

export const SankeyLinkSchema = z.object({
  source: z.string().trim().min(1).max(100),
  target: z.string().trim().min(1).max(100),
  value_cents: AnalyticsSafeIntSchema.positive(),
});
export type SankeyLink = z.infer<typeof SankeyLinkSchema>;

export const CashflowPeriodSummarySchema = z.object({
  income_cents: AnalyticsSafeIntSchema.nonnegative(),
  expenses_cents: AnalyticsSafeIntSchema.nonnegative(),
  net_savings_cents: AnalyticsSafeIntSchema,
  savings_rate_bp: z.number().int(),
});
export type CashflowPeriodSummary = z.infer<typeof CashflowPeriodSummarySchema>;

export const CashflowAnalyticsResponseSchema = z.object({
  scope: BudgetScopeSchema,
  display_currency: AnalyticsCurrencySchema,
  period_summary: CashflowPeriodSummarySchema,
  monthly_cashflow: z.array(CashflowMonthPointSchema),
  sankey_nodes: z.array(SankeyNodeSchema),
  sankey_links: z.array(SankeyLinkSchema),
  data_revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type CashflowAnalyticsResponse = z.infer<typeof CashflowAnalyticsResponseSchema>;

export const ForecastHorizonSchema = z.union([z.literal(3), z.literal(6), z.literal(12)]);
export type ForecastHorizon = z.infer<typeof ForecastHorizonSchema>;

export const ForecastPointSchema = z.object({
  month: BudgetMonthSchema,
  label: z.string().trim().min(1).max(24),
  projected_balance_cents: AnalyticsSafeIntSchema,
  prudent_balance_cents: AnalyticsSafeIntSchema,
  optimistic_balance_cents: AnalyticsSafeIntSchema,
  projected_income_cents: AnalyticsSafeIntSchema.nonnegative(),
  projected_expenses_cents: AnalyticsSafeIntSchema.nonnegative(),
});
export type ForecastPoint = z.infer<typeof ForecastPointSchema>;

export const ForecastAssumptionsSchema = z.object({
  baseline_monthly_income_cents: AnalyticsSafeIntSchema.nonnegative(),
  recurring_monthly_expenses_cents: AnalyticsSafeIntSchema.nonnegative(),
  variable_monthly_expenses_cents: AnalyticsSafeIntSchema.nonnegative(),
  uncertainty_band_bp: z.number().int().min(0).max(5000),
});
export type ForecastAssumptions = z.infer<typeof ForecastAssumptionsSchema>;

export const WhatIfScenarioSchema = z.object({
  income_delta_cents: AnalyticsSafeIntSchema.default(0),
  expense_delta_cents: AnalyticsSafeIntSchema.default(0),
  variable_adjustment_bp: z.number().int().min(-10000).max(20000).default(0),
  one_off_expense_cents: AnalyticsSafeIntSchema.nonnegative().default(0),
  one_off_month_index: z.number().int().min(0).max(11).nullable().optional(),
  disabled_series_ids: z.array(z.string().uuid()).default([]),
});
export type WhatIfScenario = z.infer<typeof WhatIfScenarioSchema>;

export const ForecastResponseSchema = z.object({
  scope: BudgetScopeSchema,
  display_currency: AnalyticsCurrencySchema,
  horizon: ForecastHorizonSchema,
  starting_balance_cents: AnalyticsSafeIntSchema,
  assumptions: ForecastAssumptionsSchema,
  points: z.array(ForecastPointSchema),
  data_revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type ForecastResponse = z.infer<typeof ForecastResponseSchema>;

export const TopMerchantItemSchema = z.object({
  merchant_key: z.string().trim().min(1).max(160),
  display_name: z.string().trim().min(1).max(160),
  category_id: z.string().uuid().nullable(),
  category_name: z.string().trim().min(1).max(64),
  total_spent_cents: AnalyticsSafeIntSchema.nonnegative(),
  transaction_count: z.number().int().positive(),
  avg_ticket_cents: AnalyticsSafeIntSchema.nonnegative(),
  last_booking_date: AnalyticsIsoDateSchema,
});
export type TopMerchantItem = z.infer<typeof TopMerchantItemSchema>;

export const TopMerchantsResponseSchema = z.object({
  scope: BudgetScopeSchema,
  display_currency: AnalyticsCurrencySchema,
  merchants: z.array(TopMerchantItemSchema),
  data_revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type TopMerchantsResponse = z.infer<typeof TopMerchantsResponseSchema>;

export const AiMonthlyBriefSummarySchema = z.object({
  headline: z.string().trim().min(1).max(240),
  highlights: z.array(z.string().trim().min(1).max(280)).max(6),
  budget_warnings: z.array(z.string().trim().min(1).max(280)).max(6),
  savings_note: z.string().trim().min(1).max(320),
});
export type AiMonthlyBriefSummary = z.infer<typeof AiMonthlyBriefSummarySchema>;

export const AiMonthlyBriefSchema = z.object({
  id: AiMonthlyBriefIdSchema,
  month: BudgetMonthSchema,
  scope_key: BudgetScopeSchema,
  display_currency: AnalyticsCurrencySchema,
  summary_json: AiMonthlyBriefSummarySchema,
  model_used: z.string().trim().min(1).max(64),
  data_revision: AnalyticsSafeIntSchema.nonnegative(),
  generated_at: AnalyticsIsoDateTimeSchema,
  revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type AiMonthlyBrief = z.infer<typeof AiMonthlyBriefSchema>;

export const GenerateAiMonthlyBriefBodySchema = z.object({
  month: BudgetMonthSchema,
  scope: BudgetScopeSchema.default('all_eur'),
  force_regenerate: z.boolean().default(false),
});
export type GenerateAiMonthlyBriefBody = z.infer<typeof GenerateAiMonthlyBriefBodySchema>;

export const AiMonthlyBriefResponseSchema = z.object({
  cached: z.boolean(),
  brief: AiMonthlyBriefSchema,
  latest_revision: AnalyticsSafeIntSchema.nonnegative(),
});
export type AiMonthlyBriefResponse = z.infer<typeof AiMonthlyBriefResponseSchema>;

// ============================================================================
// Pure Shared Helpers (Scope, Dates, Merchant Normalization, Labels)
// ============================================================================

export interface AnalyticsCategoryInput extends BudgetCategoryInput {
  readonly color_token?: string | undefined;
}

export interface AnalyticsRichTransactionInput extends BudgetTransactionInput {
  readonly raw_label?: string | undefined;
  readonly clean_label?: string | undefined;
  readonly recurring_series_id?: string | null | undefined;
}

const FRENCH_MONTH_LABELS: readonly string[] = [
  'Janv.',
  'Févr.',
  'Mars',
  'Avr.',
  'Mai',
  'Juin',
  'Juil.',
  'Août',
  'Sept.',
  'Oct.',
  'Nov.',
  'Déc.',
];

const GROUP_DISPLAY_LABELS: Readonly<Record<'fixed' | 'variable' | 'non_monthly' | 'savings', string>> = {
  fixed: 'Charges fixes',
  variable: 'Dépenses variables',
  non_monthly: 'Non-mensuelles',
  savings: 'Épargne & Placements',
};

const DEFAULT_USD_TO_EUR_MICRO = 924_500;

function getFrenchMonthShortLabel(ym: BudgetMonth): string {
  const monthIdx = Number(ym.slice(5, 7)) - 1;
  return FRENCH_MONTH_LABELS[monthIdx] ?? ym;
}

function resolveAnalyticsCurrency(
  scope: string,
  accounts: readonly BudgetAccountScopeInput[] | undefined,
): 'EUR' | 'USD' {
  if (scope === 'usd_only') {
    return 'USD';
  }
  if (scope.startsWith('account:')) {
    const accountId = scope.slice('account:'.length);
    const match = accounts?.find((acc) => acc.id === accountId);
    if (match?.currency === 'USD') {
      return 'USD';
    }
  }
  return 'EUR';
}

function filterScopedTransactions(
  scope: string,
  displayCurrency: 'EUR' | 'USD',
  transactions: readonly AnalyticsRichTransactionInput[],
  accounts: readonly BudgetAccountScopeInput[] | undefined,
): readonly AnalyticsRichTransactionInput[] {
  const accountById = new Map<string, BudgetAccountScopeInput>();
  for (const acc of accounts ?? []) {
    accountById.set(acc.id, acc);
  }

  const targetBank =
    scope === 'bank:boursobank'
      ? 'boursobank'
      : scope === 'bank:revolut'
        ? 'revolut'
        : null;
  const targetAccountId = scope.startsWith('account:')
    ? scope.slice('account:'.length)
    : null;

  return transactions.filter((tx) => {
    if (tx.deleted_at !== null && tx.deleted_at !== undefined) {
      return false;
    }
    if (tx.is_internal_transfer) {
      return false;
    }
    if (displayCurrency === 'USD' && tx.currency !== 'USD') {
      return false;
    }
    if (targetBank !== null) {
      const txBank = tx.bank ?? accountById.get(tx.account_id)?.bank;
      if (txBank !== targetBank) {
        return false;
      }
    }
    if (targetAccountId !== null && tx.account_id !== targetAccountId) {
      return false;
    }
    return true;
  });
}

function isExpenseCategoryGroup(group: BudgetGroup): boolean {
  return group === 'fixed' || group === 'variable' || group === 'non_monthly';
}

function buildCategoryIndex(categories: readonly AnalyticsCategoryInput[]): {
  readonly activeCategories: readonly AnalyticsCategoryInput[];
  readonly byId: ReadonlyMap<string, AnalyticsCategoryInput>;
} {
  const activeCategories = categories.filter(
    (cat) => cat.deleted_at === null || cat.deleted_at === undefined,
  );
  const byId = new Map<string, AnalyticsCategoryInput>();
  for (const cat of activeCategories) {
    byId.set(cat.id, cat);
  }
  return { activeCategories, byId };
}

function resolveTxCategoryPair(
  tx: AnalyticsRichTransactionInput,
  categoryById: ReadonlyMap<string, AnalyticsCategoryInput>,
): {
  readonly root: AnalyticsCategoryInput | undefined;
  readonly sub: AnalyticsCategoryInput | undefined;
  readonly effective: AnalyticsCategoryInput | undefined;
} {
  const primary =
    tx.category_id !== null && tx.category_id !== undefined
      ? categoryById.get(tx.category_id)
      : undefined;
  const sub =
    tx.subcategory_id !== null && tx.subcategory_id !== undefined
      ? categoryById.get(tx.subcategory_id)
      : undefined;

  if (sub !== undefined) {
    const root =
      (sub.parent_id !== null ? categoryById.get(sub.parent_id) : undefined) ?? primary;
    return { root, sub, effective: sub };
  }
  if (primary !== undefined) {
    if (primary.parent_id !== null) {
      return {
        root: categoryById.get(primary.parent_id),
        sub: primary,
        effective: primary,
      };
    }
    return { root: primary, sub: undefined, effective: primary };
  }
  return { root: undefined, sub: undefined, effective: undefined };
}

const MERCHANT_PREFIX_PATTERN =
  /^(?:carte(?:\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)?|cb(?:\s+\*?\d+)?|prlv(?:\s+sepa)?|prelevement(?:\s+sepa)?|vir(?:ement)?(?:\s+sepa|\s+instantane)?|paiement(?:\s+cb)?|achat(?:\s+cb)?|sepa|retrait(?:\s+dab)?|dab|avoir)\b/iu;
const ISO_DATE_PATTERN = /\b\d{4}-\d{2}-\d{2}\b/gu;
const SLASH_DATE_PATTERN = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gu;
const REF_DIGITS_PATTERN = /(?:^|\s)[*#]?\d+(?:[*#/-]\d+)*(?=\s|$)/gu;

/**
 * Normalizes a bank statement or cleaned merchant label into a deterministic lowercase ASCII key.
 */
export function normalizeMerchantKey(rawLabel: string): string {
  const ascii = rawLabel
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  if (ascii.length === 0) {
    return '';
  }

  let working = ascii;
  for (let i = 0; i < 4; i += 1) {
    const prev = working;
    working = working
      .replace(MERCHANT_PREFIX_PATTERN, ' ')
      .replace(ISO_DATE_PATTERN, ' ')
      .replace(SLASH_DATE_PATTERN, ' ')
      .replace(REF_DIGITS_PATTERN, ' ')
      .replace(/^[*#/:;,\-_.\s]+|[*#/:;,\-_.\s]+$/gu, '')
      .replace(/\s+/gu, ' ')
      .trim();
    if (working === prev) {
      break;
    }
  }

  const sanitized = working
    .replace(ISO_DATE_PATTERN, ' ')
    .replace(SLASH_DATE_PATTERN, ' ')
    .replace(REF_DIGITS_PATTERN, ' ')
    .replace(/[^a-z0-9\s.'&-]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

  if (sanitized.length > 0) {
    return sanitized.slice(0, 160).trim();
  }

  const fallback = ascii
    .replace(/[^a-z0-9\s]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  return fallback.slice(0, 160).trim();
}

// ============================================================================
// 1. Category Analytics & Drill-Down Engine
// ============================================================================

export interface ComputeCategoryAnalyticsInput {
  readonly scope?: string | undefined;
  readonly from: string;
  readonly to: string;
  readonly parent_category_id?: string | null | undefined;
  readonly categories: readonly AnalyticsCategoryInput[];
  readonly transactions: readonly AnalyticsRichTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly data_revision?: number | undefined;
}

interface SpentAndCountAcc {
  debits: number;
  credits: number;
  debitCount: number;
}

function addSpentAcc(
  map: Map<string, SpentAndCountAcc>,
  key: string,
  signedCents: number,
): void {
  let acc = map.get(key);
  if (acc === undefined) {
    acc = { debits: 0, credits: 0, debitCount: 0 };
    map.set(key, acc);
  }
  if (signedCents < 0) {
    acc.debits += Math.abs(signedCents);
    acc.debitCount += 1;
  } else if (signedCents > 0) {
    acc.credits += signedCents;
  }
}

export function computeCategoryAnalytics(
  input: ComputeCategoryAnalyticsInput,
): CategoryAnalyticsResponse {
  const scope = BudgetScopeSchema.parse(input.scope ?? 'all_eur');
  const from = AnalyticsIsoDateSchema.parse(input.from);
  const to = AnalyticsIsoDateSchema.parse(input.to);
  const displayCurrency = resolveAnalyticsCurrency(scope, input.accounts);
  const { activeCategories, byId } = buildCategoryIndex(input.categories);
  const scopedTxs = filterScopedTransactions(
    scope,
    displayCurrency,
    input.transactions,
    input.accounts,
  );

  const refMonth = BudgetMonthSchema.parse(to.slice(0, 7));
  const avgMonths = new Set<string>([
    addMonthsToBudgetMonth(refMonth, -3),
    addMonthsToBudgetMonth(refMonth, -2),
    addMonthsToBudgetMonth(refMonth, -1),
  ]);

  const rootPeriodAcc = new Map<string, SpentAndCountAcc>();
  const subPeriodAcc = new Map<string, SpentAndCountAcc>();
  const rootAvg3mAcc = new Map<string, SpentAndCountAcc>();

  for (const tx of scopedTxs) {
    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents === 0) {
      continue;
    }

    const { root, sub, effective } = resolveTxCategoryPair(tx, byId);
    const effectiveGroup = effective?.budget_group;
    if (effectiveGroup === 'transfer' || effectiveGroup === 'income') {
      continue;
    }
    if (signedCents > 0) {
      const isUncategorized = effective === undefined || effective.id === UNCATEGORIZED_CATEGORY_ID;
      if (isUncategorized || effectiveGroup === undefined || !isExpenseCategoryGroup(effectiveGroup)) {
        continue;
      }
    }

    const rootId = root?.id ?? UNCATEGORIZED_CATEGORY_ID;
    if (
      input.parent_category_id !== undefined &&
      input.parent_category_id !== null &&
      rootId !== input.parent_category_id
    ) {
      continue;
    }

    if (tx.booking_date >= from && tx.booking_date <= to) {
      addSpentAcc(rootPeriodAcc, rootId, signedCents);
      if (sub !== undefined) {
        addSpentAcc(subPeriodAcc, `${rootId}|${sub.id}`, signedCents);
      }
    }

    const txMonth = tx.booking_date.slice(0, 7);
    if (avgMonths.has(txMonth)) {
      addSpentAcc(rootAvg3mAcc, rootId, signedCents);
    }
  }

  let totalExpensesCents = 0;
  const rootSpentList: Array<{ readonly root: AnalyticsCategoryInput; readonly spent: number; readonly count: number }> = [];

  const rootCategories = activeCategories.filter((c) => c.parent_id === null);
  const seenRootIds = new Set<string>();
  const candidates: AnalyticsCategoryInput[] = [...rootCategories];
  if (!byId.has(UNCATEGORIZED_CATEGORY_ID) && rootPeriodAcc.has(UNCATEGORIZED_CATEGORY_ID)) {
    candidates.push({
      id: UNCATEGORIZED_CATEGORY_ID,
      parent_id: null,
      name: 'Non catégorisé',
      budget_group: 'variable',
      color_token: 'slate',
    });
  }

  for (const root of candidates) {
    if (seenRootIds.has(root.id)) {
      continue;
    }
    seenRootIds.add(root.id);
    if (
      input.parent_category_id !== undefined &&
      input.parent_category_id !== null &&
      root.id !== input.parent_category_id
    ) {
      continue;
    }
    const acc = rootPeriodAcc.get(root.id);
    if (acc === undefined) {
      continue;
    }
    const spent = Math.max(0, acc.debits - acc.credits);
    if (spent <= 0) {
      continue;
    }
    totalExpensesCents += spent;
    rootSpentList.push({ root, spent, count: acc.debitCount });
  }

  const childrenByParentId = new Map<string, AnalyticsCategoryInput[]>();
  for (const cat of activeCategories) {
    if (cat.parent_id !== null) {
      const list = childrenByParentId.get(cat.parent_id);
      if (list !== undefined) {
        list.push(cat);
      } else {
        childrenByParentId.set(cat.parent_id, [cat]);
      }
    }
  }

  const items: CategoryAnalyticsItem[] = rootSpentList
    .sort((a, b) => b.spent - a.spent || a.root.name.localeCompare(b.root.name, 'fr'))
    .map(({ root, spent, count }) => {
      const avgAcc = rootAvg3mAcc.get(root.id);
      const avg3mTotal = avgAcc !== undefined ? Math.max(0, avgAcc.debits - avgAcc.credits) : 0;
      const avg3mCents = Math.round(avg3mTotal / 3);
      const shareBp =
        totalExpensesCents > 0 ? Math.round((spent * 10000) / totalExpensesCents) : 0;

      const subList = (childrenByParentId.get(root.id) ?? [])
        .map((sub) => {
          const sAcc = subPeriodAcc.get(`${root.id}|${sub.id}`);
          const sSpent = sAcc !== undefined ? Math.max(0, sAcc.debits - sAcc.credits) : 0;
          if (sSpent <= 0 || sAcc === undefined) {
            return null;
          }
          return {
            category_id: sub.id,
            name: sub.name,
            spent_cents: sSpent,
            share_bp:
              totalExpensesCents > 0
                ? Math.round((sSpent * 10000) / totalExpensesCents)
                : 0,
            transaction_count: sAcc.debitCount,
          };
        })
        .filter((item): item is CategoryAnalyticsSubItem => item !== null)
        .sort((a, b) => b.spent_cents - a.spent_cents || a.name.localeCompare(b.name, 'fr'));

      return {
        category_id: root.id,
        name: root.name,
        budget_group: root.budget_group,
        color_token: root.color_token ?? 'slate',
        spent_cents: spent,
        share_bp: shareBp,
        transaction_count: count,
        avg_3m_cents: avg3mCents,
        subcategories: subList,
      };
    });

  return {
    scope,
    display_currency: displayCurrency,
    from,
    to,
    total_expenses_cents: totalExpensesCents,
    categories: items,
    data_revision: input.data_revision ?? 0,
  };
}

// ============================================================================
// 2. Cash Flow, Savings Rate & Acyclic Positive-Only Sankey Engine
// ============================================================================

export interface ComputeCashflowAndSankeyInput {
  readonly scope?: string | undefined;
  readonly from: string;
  readonly to: string;
  readonly months?: number | undefined;
  readonly categories: readonly AnalyticsCategoryInput[];
  readonly transactions: readonly AnalyticsRichTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly data_revision?: number | undefined;
}

export function computeCashflowAndSankey(
  input: ComputeCashflowAndSankeyInput,
): CashflowAnalyticsResponse {
  const scope = BudgetScopeSchema.parse(input.scope ?? 'all_eur');
  const from = AnalyticsIsoDateSchema.parse(input.from);
  const to = AnalyticsIsoDateSchema.parse(input.to);
  const monthsCount = Math.min(12, Math.max(3, Math.trunc(input.months ?? 6)));
  const displayCurrency = resolveAnalyticsCurrency(scope, input.accounts);
  const { byId } = buildCategoryIndex(input.categories);
  const scopedTxs = filterScopedTransactions(
    scope,
    displayCurrency,
    input.transactions,
    input.accounts,
  );

  const endMonth = BudgetMonthSchema.parse(to.slice(0, 7));
  const seriesMonths: BudgetMonth[] = [];
  for (let offset = -(monthsCount - 1); offset <= 0; offset += 1) {
    seriesMonths.push(addMonthsToBudgetMonth(endMonth, offset));
  }
  const monthSet = new Set<string>(seriesMonths);

  const periodIncomeBySource = new Map<string, { readonly label: string; amount: number }>();
  const periodCategoryExpenseAcc = new Map<string, SpentAndCountAcc>();
  const monthlyIncome = new Map<string, number>();
  const monthlyCategoryExpenseAcc = new Map<string, Map<string, SpentAndCountAcc>>();

  for (const tx of scopedTxs) {
    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents === 0) {
      continue;
    }

    const { root, effective } = resolveTxCategoryPair(tx, byId);
    const effectiveGroup = effective?.budget_group;
    if (effectiveGroup === 'transfer') {
      continue;
    }

    const isExpenseRefund =
      signedCents > 0 &&
      effective !== undefined &&
      effective.id !== UNCATEGORIZED_CATEGORY_ID &&
      effectiveGroup !== undefined &&
      isExpenseCategoryGroup(effectiveGroup);

    const txMonth = tx.booking_date.slice(0, 7);
    const inPeriod = tx.booking_date >= from && tx.booking_date <= to;
    const inSeries = monthSet.has(txMonth);

    if (signedCents > 0 && !isExpenseRefund) {
      if (inPeriod) {
        const incId = root?.id ?? 'revenus';
        const incLabel = root?.name ?? 'Revenus';
        const existing = periodIncomeBySource.get(incId);
        if (existing !== undefined) {
          existing.amount += signedCents;
        } else {
          periodIncomeBySource.set(incId, { label: incLabel, amount: signedCents });
        }
      }
      if (inSeries) {
        monthlyIncome.set(txMonth, (monthlyIncome.get(txMonth) ?? 0) + signedCents);
      }
      continue;
    }

    const rootKey = root?.id ?? UNCATEGORIZED_CATEGORY_ID;
    if (inPeriod) {
      addSpentAcc(periodCategoryExpenseAcc, rootKey, signedCents);
    }
    if (inSeries) {
      let monthMap = monthlyCategoryExpenseAcc.get(txMonth);
      if (monthMap === undefined) {
        monthMap = new Map<string, SpentAndCountAcc>();
        monthlyCategoryExpenseAcc.set(txMonth, monthMap);
      }
      addSpentAcc(monthMap, rootKey, signedCents);
    }
  }

  let periodIncomeCents = 0;
  for (const src of periodIncomeBySource.values()) {
    periodIncomeCents += src.amount;
  }

  const groupBuckets = new Map<
    'fixed' | 'variable' | 'non_monthly' | 'savings',
    Array<{ readonly id: string; readonly label: string; readonly cents: number }>
  >();

  let periodExpensesCents = 0;
  for (const [catId, acc] of periodCategoryExpenseAcc.entries()) {
    const net = Math.max(0, acc.debits - acc.credits);
    if (net <= 0) {
      continue;
    }
    periodExpensesCents += net;
    const cat = byId.get(catId);
    const grp = cat?.budget_group;
    const targetGroup: 'fixed' | 'variable' | 'non_monthly' | 'savings' =
      grp === 'fixed' || grp === 'non_monthly' || grp === 'savings' ? grp : 'variable';
    const label = cat?.name ?? 'Non catégorisé';
    const list = groupBuckets.get(targetGroup);
    if (list !== undefined) {
      list.push({ id: catId, label, cents: net });
    } else {
      groupBuckets.set(targetGroup, [{ id: catId, label, cents: net }]);
    }
  }

  const netSavingsCents = periodIncomeCents - periodExpensesCents;
  const periodSavingsRateBp =
    periodIncomeCents > 0 ? Math.round((netSavingsCents * 10000) / periodIncomeCents) : 0;

  const monthlyCashflow: CashflowMonthPoint[] = seriesMonths.map((ym) => {
    const inc = monthlyIncome.get(ym) ?? 0;
    const mMap = monthlyCategoryExpenseAcc.get(ym);
    let exp = 0;
    if (mMap !== undefined) {
      for (const acc of mMap.values()) {
        exp += Math.max(0, acc.debits - acc.credits);
      }
    }
    const net = inc - exp;
    const rateBp = inc > 0 ? Math.round((net * 10000) / inc) : 0;
    return {
      month: ym,
      label: getFrenchMonthShortLabel(ym),
      income_cents: inc,
      expenses_cents: exp,
      net_savings_cents: net,
      savings_rate_bp: rateBp,
    };
  });

  // Build strict DAG Sankey with strictly positive links (value_cents > 0).
  const nodeMap = new Map<string, SankeyNode>();
  const links: SankeyLink[] = [];
  const addNode = (node: SankeyNode): void => {
    if (!nodeMap.has(node.id)) {
      nodeMap.set(node.id, node);
    }
  };
  const addLink = (source: SankeyNode, target: SankeyNode, valueCents: number): void => {
    if (valueCents <= 0 || source.id === target.id) {
      return;
    }
    addNode(source);
    addNode(target);
    links.push({ source: source.id, target: target.id, value_cents: valueCents });
  };

  if (periodIncomeCents > 0 || periodExpensesCents > 0) {
    const poolNode: SankeyNode = {
      id: 'pool:total',
      label: periodIncomeCents > 0 ? 'Revenus nets' : 'Dépenses nettes',
      kind: 'pool',
    };

    for (const [srcId, src] of periodIncomeBySource.entries()) {
      if (src.amount > 0) {
        addLink(
          { id: `inc:${srcId}`, label: src.label, kind: 'income' },
          poolNode,
          src.amount,
        );
      }
    }

    if (periodExpensesCents > periodIncomeCents) {
      addLink(
        { id: 'inc:deficit', label: 'Puisé sur réserve', kind: 'income' },
        poolNode,
        periodExpensesCents - periodIncomeCents,
      );
    }

    const orderedGroups: ReadonlyArray<'fixed' | 'variable' | 'non_monthly' | 'savings'> = [
      'fixed',
      'variable',
      'non_monthly',
      'savings',
    ];

    for (const grp of orderedGroups) {
      const entries = (groupBuckets.get(grp) ?? []).sort((a, b) => b.cents - a.cents);
      const grpTotal = entries.reduce((sum, e) => sum + e.cents, 0);
      if (grpTotal <= 0) {
        continue;
      }

      const grpNode: SankeyNode = {
        id: `grp:${grp}`,
        label: GROUP_DISPLAY_LABELS[grp],
        kind: 'budget_group',
      };
      addLink(poolNode, grpNode, grpTotal);

      const topEntries = entries.slice(0, 5);
      const restEntries = entries.slice(5);
      for (const entry of topEntries) {
        addLink(
          grpNode,
          { id: `cat:${entry.id}`, label: entry.label, kind: 'category' },
          entry.cents,
        );
      }
      const restTotal = restEntries.reduce((sum, e) => sum + e.cents, 0);
      if (restTotal > 0) {
        addLink(
          grpNode,
          { id: `cat:other-${grp}`, label: 'Autres catégories', kind: 'category' },
          restTotal,
        );
      }
    }

    if (netSavingsCents > 0) {
      addLink(
        poolNode,
        { id: 'sav:net', label: 'Épargne nette', kind: 'savings' },
        netSavingsCents,
      );
    }
  }

  return {
    scope,
    display_currency: displayCurrency,
    period_summary: {
      income_cents: periodIncomeCents,
      expenses_cents: periodExpensesCents,
      net_savings_cents: netSavingsCents,
      savings_rate_bp: periodSavingsRateBp,
    },
    monthly_cashflow: monthlyCashflow,
    sankey_nodes: [...nodeMap.values()],
    sankey_links: links,
    data_revision: input.data_revision ?? 0,
  };
}

// ============================================================================
// 3. Recurring Smoothed Cost, Manual-First Reconciliation & Monthly Calendar
// ============================================================================

/**
 * Exact integer-cent smoothed monthly cost (§8.3 A):
 * - weekly: round(abs * 52 / 12)
 * - monthly: abs
 * - quarterly: round(abs / 3)
 * - yearly: round(abs / 12)
 */
export function computeRecurringSmoothedCents(
  expectedAmountCents: number,
  cadence: RecurringCadence,
): number {
  const absAmount = Math.abs(expectedAmountCents);
  switch (cadence) {
    case 'weekly':
      return Math.round((absAmount * 52) / 12);
    case 'monthly':
      return absAmount;
    case 'quarterly':
      return Math.round(absAmount / 3);
    case 'yearly':
      return Math.round(absAmount / 12);
  }
}

function daysBetweenIsoDates(a: string, b: string): number {
  const msA = Date.parse(`${a}T00:00:00.000Z`);
  const msB = Date.parse(`${b}T00:00:00.000Z`);
  return Math.round((msB - msA) / 86_400_000);
}

function addDaysIso(isoDate: string, days: number): string {
  const ms = Date.parse(`${isoDate}T00:00:00.000Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function clampDayInMonth(year: number, month1To12: number, day: number): string {
  const maxDay = new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
  const clamped = Math.min(Math.max(1, day), maxDay);
  return `${String(year).padStart(4, '0')}-${String(month1To12).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

function advanceRecurringDate(
  anchorDate: string,
  cadence: RecurringCadence,
  billingDay: number | null,
): string {
  if (cadence === 'weekly') {
    return addDaysIso(anchorDate, 7);
  }
  const offsetMonths = cadence === 'monthly' ? 1 : cadence === 'quarterly' ? 3 : 12;
  const targetYm = addMonthsToBudgetMonth(anchorDate.slice(0, 7), offsetMonths);
  const year = Number(targetYm.slice(0, 4));
  const month = Number(targetYm.slice(5, 7));
  const desiredDay = billingDay ?? Number(anchorDate.slice(8, 10));
  return clampDayInMonth(year, month, desiredDay);
}

function isWithinAmountTolerance(
  txAmountCents: number,
  expectedAmountCents: number,
  toleranceBp: number,
): boolean {
  const absTx = Math.abs(txAmountCents);
  const absExpected = Math.abs(expectedAmountCents);
  const allowedDelta = Math.max(100, Math.round((absExpected * toleranceBp) / 10000));
  return Math.abs(absTx - absExpected) <= allowedDelta;
}

function isSeriesMatchingScope(
  series: RecurringSeries,
  displayCurrency: 'EUR' | 'USD',
  targetBank: 'boursobank' | 'revolut' | null,
  targetAccountId: string | null,
  accountById: ReadonlyMap<string, BudgetAccountScopeInput>,
): boolean {
  if (series.deleted_at !== null && series.deleted_at !== undefined) {
    return false;
  }
  if (displayCurrency === 'USD' && series.currency !== 'USD') {
    return false;
  }
  if (targetAccountId !== null && series.account_id !== null && series.account_id !== targetAccountId) {
    return false;
  }
  if (targetBank !== null && series.account_id !== null) {
    const acc = accountById.get(series.account_id);
    if (acc !== undefined && acc.bank !== targetBank) {
      return false;
    }
  }
  return true;
}

function matchesMerchantWithDisplayKey(
  txNormalizedKey: string,
  series: RecurringSeries,
  displayKey: string,
): boolean {
  if (txNormalizedKey.length === 0) {
    return false;
  }
  if (txNormalizedKey === series.merchant_key || txNormalizedKey === displayKey) {
    return true;
  }
  if (
    series.merchant_key.length >= 3 &&
    (txNormalizedKey.includes(series.merchant_key) ||
      series.merchant_key.includes(txNormalizedKey))
  ) {
    return true;
  }
  if (
    displayKey.length >= 3 &&
    (txNormalizedKey.includes(displayKey) || displayKey.includes(txNormalizedKey))
  ) {
    return true;
  }
  return false;
}

export interface ReconcileRecurringInput {
  readonly existingSeries: readonly RecurringSeries[];
  readonly transactions: readonly AnalyticsRichTransactionInput[];
  readonly createSeriesId?: (() => RecurringSeriesId) | undefined;
}

export interface ReconcileRecurringResult {
  readonly updated_series: readonly RecurringSeries[];
  readonly created_series: readonly RecurringSeries[];
  readonly transaction_links: ReadonlyArray<{
    readonly transaction_id: string;
    readonly series_id: RecurringSeriesId;
  }>;
}

function detectCadenceFromGaps(gaps: readonly number[]): RecurringCadence | null {
  if (gaps.length === 0) {
    return null;
  }
  const sorted = [...gaps].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;

  if (median >= 5 && median <= 9 && gaps.every((g) => g >= 5 && g <= 9)) {
    return 'weekly';
  }
  if (median >= 25 && median <= 35 && gaps.every((g) => g >= 23 && g <= 38)) {
    return 'monthly';
  }
  if (median >= 80 && median <= 100 && gaps.every((g) => g >= 75 && g <= 105)) {
    return 'quarterly';
  }
  if (median >= 350 && median <= 380 && gaps.every((g) => g >= 345 && g <= 385)) {
    return 'yearly';
  }
  return null;
}

/**
 * Reconciles transactions against active recurring series (`source = 'manual'` first,
 * enriching in-place with zero duplicate creation) and detects new recurring subscriptions
 * with strict cadence/amount anti-false-positive guards.
 */
export function reconcileAndDetectRecurringSeries(
  input: ReconcileRecurringInput,
): ReconcileRecurringResult {
  const nextSeriesId =
    input.createSeriesId ??
    (() => parseRecurringSeriesId(globalThis.crypto.randomUUID()));

  const workingSeries = input.existingSeries.map((s) => ({ ...s }));
  const activeSeries = workingSeries
    .filter(
      (s) =>
        (s.deleted_at === null || s.deleted_at === undefined) &&
        (s.status === 'detected' || s.status === 'confirmed'),
    )
    .sort((a, b) => {
      if (a.source === 'manual' && b.source !== 'manual') {
        return -1;
      }
      if (a.source !== 'manual' && b.source === 'manual') {
        return 1;
      }
      return a.id.localeCompare(b.id);
    });

  const inactiveIdentityKeys = new Set<string>();
  for (const s of workingSeries) {
    if (
      (s.deleted_at === null || s.deleted_at === undefined) &&
      (s.status === 'dismissed' || s.status === 'cancelled')
    ) {
      inactiveIdentityKeys.add(`${s.merchant_key}|${s.currency}|${s.cadence}|${s.direction}`);
    }
  }

  const eligibleTxs = input.transactions
    .filter(
      (tx) =>
        (tx.deleted_at === null || tx.deleted_at === undefined) &&
        !tx.is_internal_transfer &&
        (tx.recurring_series_id === null || tx.recurring_series_id === undefined),
    )
    .sort(
      (a, b) =>
        a.booking_date.localeCompare(b.booking_date) || a.id.localeCompare(b.id),
    );

  const transactionLinks: Array<{
    readonly transaction_id: string;
    readonly series_id: RecurringSeriesId;
  }> = [];
  const updatedIds = new Set<RecurringSeriesId>();
  const remainingTxs: Array<{
    readonly tx: AnalyticsRichTransactionInput;
    readonly txKey: string;
  }> = [];

  interface ActiveSeriesEntry {
    readonly series: (typeof activeSeries)[number];
    readonly displayKey: string;
  }

  interface SeriesBucket {
    readonly all: ActiveSeriesEntry[];
    readonly exactByKey: Map<string, ActiveSeriesEntry[]>;
  }

  const bucketsByCurrencyDir = new Map<string, SeriesBucket>();
  const addExactKey = (
    map: Map<string, ActiveSeriesEntry[]>,
    key: string,
    entry: ActiveSeriesEntry,
  ): void => {
    if (key.length === 0) {
      return;
    }
    const existing = map.get(key);
    if (existing !== undefined) {
      if (!existing.includes(entry)) {
        existing.push(entry);
      }
    } else {
      map.set(key, [entry]);
    }
  };

  for (const s of activeSeries) {
    const entry: ActiveSeriesEntry = {
      series: s,
      displayKey: normalizeMerchantKey(s.display_name),
    };
    const bucketKey = `${s.currency}|${s.direction}`;
    let bucket = bucketsByCurrencyDir.get(bucketKey);
    if (bucket === undefined) {
      bucket = { all: [], exactByKey: new Map<string, ActiveSeriesEntry[]>() };
      bucketsByCurrencyDir.set(bucketKey, bucket);
    }
    bucket.all.push(entry);
    addExactKey(bucket.exactByKey, s.merchant_key, entry);
    addExactKey(bucket.exactByKey, entry.displayKey, entry);
  }

  const matchesCandidateEntry = (
    tx: AnalyticsRichTransactionInput,
    txKey: string,
    entry: ActiveSeriesEntry,
    checkLexical: boolean,
  ): boolean => {
    const candidate = entry.series;
    if (candidate.account_id !== null && candidate.account_id !== tx.account_id) {
      return false;
    }
    if (checkLexical && !matchesMerchantWithDisplayKey(txKey, candidate, entry.displayKey)) {
      return false;
    }
    if (
      !isWithinAmountTolerance(
        tx.amount_cents,
        candidate.expected_amount_cents,
        candidate.tolerance_bp,
      )
    ) {
      return false;
    }

    const deltaNext = Math.abs(
      daysBetweenIsoDates(candidate.next_expected_date, tx.booking_date),
    );
    if (deltaNext <= 7) {
      return true;
    }

    if (candidate.cadence === 'monthly' && candidate.billing_day !== null) {
      const billingAnchor = clampDayInMonth(
        Number(tx.booking_date.slice(0, 4)),
        Number(tx.booking_date.slice(5, 7)),
        candidate.billing_day,
      );
      return Math.abs(daysBetweenIsoDates(billingAnchor, tx.booking_date)) <= 7;
    }

    return false;
  };

  for (const tx of eligibleTxs) {
    const txKey = normalizeMerchantKey(tx.clean_label ?? tx.raw_label ?? '');
    const txDirection: RecurringDirection = tx.amount_cents < 0 ? 'expense' : 'income';
    const bucket = bucketsByCurrencyDir.get(`${tx.currency}|${txDirection}`);

    let matchedSeries: (typeof activeSeries)[number] | undefined;
    if (bucket !== undefined && txKey.length > 0) {
      const exactMatches = bucket.exactByKey.get(txKey);
      if (exactMatches !== undefined) {
        for (const entry of exactMatches) {
          if (matchesCandidateEntry(tx, txKey, entry, false)) {
            matchedSeries = entry.series;
            break;
          }
        }
      }
      if (matchedSeries === undefined) {
        for (const entry of bucket.all) {
          if (matchesCandidateEntry(tx, txKey, entry, true)) {
            matchedSeries = entry.series;
            break;
          }
        }
      }
    }

    if (matchedSeries !== undefined) {
      transactionLinks.push({
        transaction_id: tx.id,
        series_id: matchedSeries.id,
      });
      const prevAmt = matchedSeries.expected_amount_cents;
      const priceChangePctBp =
        Math.abs(prevAmt) > 0 && tx.amount_cents !== prevAmt
          ? Math.round(
              ((Math.abs(tx.amount_cents) - Math.abs(prevAmt)) * 10000) /
                Math.abs(prevAmt),
            )
          : 0;

      if (tx.booking_date >= matchedSeries.last_seen_date) {
        matchedSeries.previous_amount_cents = prevAmt;
        matchedSeries.expected_amount_cents = tx.amount_cents;
        matchedSeries.price_change_pct_bp = priceChangePctBp;
        matchedSeries.last_seen_date = tx.booking_date;
      }
      matchedSeries.next_expected_date = advanceRecurringDate(
        matchedSeries.last_seen_date,
        matchedSeries.cadence,
        matchedSeries.billing_day,
      );
      matchedSeries.status = 'confirmed';
      updatedIds.add(matchedSeries.id);
    } else {
      remainingTxs.push({ tx, txKey });
    }
  }

  // Step 2: auto-detect new series from remaining unmatched transactions
  const grouped = new Map<string, AnalyticsRichTransactionInput[]>();
  for (const { tx, txKey } of remainingTxs) {
    if (txKey.length < 3) {
      continue;
    }
    const direction: RecurringDirection = tx.amount_cents < 0 ? 'expense' : 'income';
    const groupKey = `${txKey}|${tx.currency}|${direction}`;
    const list = grouped.get(groupKey);
    if (list !== undefined) {
      list.push(tx);
    } else {
      grouped.set(groupKey, [tx]);
    }
  }

  const createdSeries: RecurringSeries[] = [];
  const activeIdentityKeys = new Set<string>(
    activeSeries.map(
      (s) => `${s.merchant_key}|${s.currency}|${s.cadence}|${s.direction}`,
    ),
  );

  for (const [groupKey, groupTxs] of grouped.entries()) {
    if (groupTxs.length < 2) {
      continue;
    }

    const sorted = [...groupTxs].sort((a, b) =>
      a.booking_date.localeCompare(b.booking_date),
    );
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i += 1) {
      const prev = sorted[i - 1]!;
      const curr = sorted[i]!;
      gaps.push(daysBetweenIsoDates(prev.booking_date, curr.booking_date));
    }

    const cadence = detectCadenceFromGaps(gaps);
    if (cadence === null) {
      continue;
    }

    const absAmounts = sorted.map((t) => Math.abs(t.amount_cents)).sort((a, b) => a - b);
    const medianAbs = absAmounts[Math.floor(absAmounts.length / 2)] ?? 0;
    const maxToleranceDelta = Math.max(100, Math.round((medianAbs * 1000) / 10000));
    const consistentAmounts = absAmounts.every(
      (amt) => Math.abs(amt - medianAbs) <= maxToleranceDelta,
    );
    if (!consistentAmounts) {
      continue;
    }

    const [merchantKey, currencyStr, directionStr] = groupKey.split('|');
    if (merchantKey === undefined || currencyStr === undefined || directionStr === undefined) {
      continue;
    }
    const currency: 'EUR' | 'USD' = currencyStr === 'USD' ? 'USD' : 'EUR';
    const direction: RecurringDirection = directionStr === 'income' ? 'income' : 'expense';
    const identityKey = `${merchantKey}|${currency}|${cadence}|${direction}`;
    if (inactiveIdentityKeys.has(identityKey) || activeIdentityKeys.has(identityKey)) {
      continue;
    }

    const latest = sorted[sorted.length - 1]!;
    const previous = sorted[sorted.length - 2];
    const billingDay =
      cadence === 'weekly' ? null : Number(latest.booking_date.slice(8, 10));
    const newId = nextSeriesId();
    const prevAmount = previous?.amount_cents ?? null;
    const priceChangePctBp =
      prevAmount !== null && Math.abs(prevAmount) > 0 && latest.amount_cents !== prevAmount
        ? Math.round(
            ((Math.abs(latest.amount_cents) - Math.abs(prevAmount)) * 10000) /
              Math.abs(prevAmount),
          )
        : 0;

    const created: RecurringSeries = {
      id: newId,
      merchant_key: merchantKey,
      display_name: (latest.clean_label ?? merchantKey).slice(0, 160),
      account_id: latest.account_id,
      category_id: latest.category_id ?? null,
      cadence,
      source: 'auto_detected',
      direction,
      expected_amount_cents: latest.amount_cents,
      currency,
      tolerance_bp: 500,
      billing_day: billingDay,
      last_seen_date: latest.booking_date,
      next_expected_date: advanceRecurringDate(latest.booking_date, cadence, billingDay),
      previous_amount_cents: prevAmount,
      price_change_pct_bp: priceChangePctBp,
      status: 'detected',
      cancelled_at: null,
      notes: null,
      revision: 0,
    };

    createdSeries.push(created);
    activeIdentityKeys.add(identityKey);
    for (const tx of sorted) {
      transactionLinks.push({
        transaction_id: tx.id,
        series_id: newId,
      });
    }
  }

  return {
    updated_series: activeSeries.filter((s) => updatedIds.has(s.id)),
    created_series: createdSeries,
    transaction_links: transactionLinks,
  };
}

export interface ComputeRecurringCalendarInput {
  readonly month: string;
  readonly scope?: string | undefined;
  readonly include_income?: boolean | undefined;
  readonly status_filter?: RecurringStatus | undefined;
  readonly series: readonly RecurringSeries[];
  readonly transactions: readonly AnalyticsRichTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly usd_to_eur_micro?: number | undefined;
  readonly data_revision?: number | undefined;
}

function toDisplayAmountCents(
  amountCents: number,
  seriesCurrency: 'EUR' | 'USD',
  displayCurrency: 'EUR' | 'USD',
  usdToEurMicro: number,
): number {
  if (displayCurrency === 'USD' || seriesCurrency === 'EUR') {
    return amountCents;
  }
  return scaleAmountByMicroRate(amountCents, usdToEurMicro);
}

function enumerateScheduledDatesInMonth(
  series: RecurringSeries,
  targetMonth: BudgetMonth,
): readonly string[] {
  const targetYear = Number(targetMonth.slice(0, 4));
  const targetM = Number(targetMonth.slice(5, 7));

  if (series.cadence === 'weekly') {
    const monthStart = `${targetMonth}-01`;
    const lastDay = new Date(Date.UTC(targetYear, targetM, 0)).getUTCDate();
    const monthEnd = `${targetMonth}-${String(lastDay).padStart(2, '0')}`;
    const diffDays = daysBetweenIsoDates(series.next_expected_date, monthStart);
    const weekOffset = Math.ceil(diffDays / 7);
    const normalizedOffset = Object.is(weekOffset, -0) ? 0 : weekOffset;
    let cursor = addDaysIso(series.next_expected_date, normalizedOffset * 7);

    const dates: string[] = [];
    while (cursor <= monthEnd) {
      if (
        cursor >= monthStart &&
        (series.source !== 'auto_detected' || cursor >= series.last_seen_date)
      ) {
        dates.push(cursor);
      }
      cursor = addDaysIso(cursor, 7);
    }
    return dates;
  }

  if (series.cadence === 'monthly') {
    const day = series.billing_day ?? Number(series.next_expected_date.slice(8, 10));
    return [clampDayInMonth(targetYear, targetM, day)];
  }

  const anchorMonth = Number(series.next_expected_date.slice(5, 7));
  const anchorYear = Number(series.next_expected_date.slice(0, 4));
  const monthDiff = (targetYear - anchorYear) * 12 + (targetM - anchorMonth);
  const step = series.cadence === 'quarterly' ? 3 : 12;
  if (monthDiff % step === 0) {
    const day = series.billing_day ?? Number(series.next_expected_date.slice(8, 10));
    return [clampDayInMonth(targetYear, targetM, day)];
  }
  return [];
}

/**
 * Builds the monthly Recurring & Calendar view with smoothed totals, paid vs upcoming occurrences,
 * `include_income` filtering, and cancellation cutoff handling (`cancelled_at <= date`).
 */
export function computeRecurringCalendarForMonth(
  input: ComputeRecurringCalendarInput,
): RecurringCalendarResponse {
  const month = BudgetMonthSchema.parse(input.month);
  const scope = BudgetScopeSchema.parse(input.scope ?? 'all_eur');
  const includeIncome = input.include_income ?? false;
  const displayCurrency = resolveAnalyticsCurrency(scope, input.accounts);
  const usdToEurMicro = input.usd_to_eur_micro ?? DEFAULT_USD_TO_EUR_MICRO;

  const accountById = new Map<string, BudgetAccountScopeInput>();
  for (const acc of input.accounts ?? []) {
    accountById.set(acc.id, acc);
  }
  const targetBank =
    scope === 'bank:boursobank'
      ? 'boursobank'
      : scope === 'bank:revolut'
        ? 'revolut'
        : null;
  const targetAccountId = scope.startsWith('account:')
    ? scope.slice('account:'.length)
    : null;

  const scopedSeries = input.series.filter((s) => {
    if (!isSeriesMatchingScope(s, displayCurrency, targetBank, targetAccountId, accountById)) {
      return false;
    }
    if (!includeIncome && s.direction === 'income') {
      return false;
    }
    if (input.status_filter !== undefined && s.status !== input.status_filter) {
      return false;
    }
    return true;
  });

  const scopedTxs = filterScopedTransactions(
    scope,
    displayCurrency,
    input.transactions,
    input.accounts,
  );
  const txsBySeriesInMonth = new Map<string, AnalyticsRichTransactionInput[]>();
  for (const tx of scopedTxs) {
    if (tx.booking_date.slice(0, 7) !== month) {
      continue;
    }
    if (tx.recurring_series_id === null || tx.recurring_series_id === undefined) {
      continue;
    }
    const list = txsBySeriesInMonth.get(tx.recurring_series_id);
    if (list !== undefined) {
      list.push(tx);
    } else {
      txsBySeriesInMonth.set(tx.recurring_series_id, [tx]);
    }
  }

  let monthlySmoothedCents = 0;
  let annualSmoothedPartCents = 0;
  let paidThisMonthCents = 0;
  let remainingThisMonthCents = 0;
  const occurrences: RecurringCalendarOccurrence[] = [];

  for (const s of scopedSeries) {
    const isActiveForTotals = s.status === 'detected' || s.status === 'confirmed';
    if (isActiveForTotals && s.direction === 'expense') {
      const expectedInDisplay = toDisplayAmountCents(
        s.expected_amount_cents,
        s.currency,
        displayCurrency,
        usdToEurMicro,
      );
      const smoothed = computeRecurringSmoothedCents(expectedInDisplay, s.cadence);
      monthlySmoothedCents += smoothed;
      if (s.cadence === 'quarterly' || s.cadence === 'yearly') {
        annualSmoothedPartCents += smoothed;
      }
    }

    if (s.status === 'dismissed') {
      continue;
    }

    const matchedTxs = [...(txsBySeriesInMonth.get(s.id) ?? [])].sort((a, b) =>
      a.booking_date.localeCompare(b.booking_date),
    );
    for (const tx of matchedTxs) {
      const amtEur = toDisplayAmountCents(
        tx.amount_eur_cents,
        'EUR',
        'EUR',
        usdToEurMicro,
      );
      occurrences.push({
        date: tx.booking_date,
        status: 'paid',
        matched_transaction_id: tx.id,
        series_id: s.id,
        display_name: s.display_name,
        cadence: s.cadence,
        source: s.source,
        direction: s.direction,
        amount_cents: tx.amount_cents,
        amount_eur_cents: amtEur,
        currency: tx.currency,
        price_change_pct_bp: s.price_change_pct_bp,
      });
      if (s.direction === 'expense') {
        const paidDisplay = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
        paidThisMonthCents += Math.abs(paidDisplay);
      }
    }

    const scheduledDates = enumerateScheduledDatesInMonth(s, month);
    for (const occDate of scheduledDates) {
      if (s.status === 'cancelled' && (s.cancelled_at === null || occDate >= s.cancelled_at)) {
        continue;
      }
      const alreadyPaidNear = matchedTxs.some(
        (tx) => Math.abs(daysBetweenIsoDates(occDate, tx.booking_date)) <= 7,
      );
      if (alreadyPaidNear) {
        continue;
      }

      const expectedEur =
        s.currency === 'EUR'
          ? s.expected_amount_cents
          : scaleAmountByMicroRate(s.expected_amount_cents, usdToEurMicro);
      occurrences.push({
        date: occDate,
        status: 'upcoming',
        matched_transaction_id: null,
        series_id: s.id,
        display_name: s.display_name,
        cadence: s.cadence,
        source: s.source,
        direction: s.direction,
        amount_cents: s.expected_amount_cents,
        amount_eur_cents: expectedEur,
        currency: s.currency,
        price_change_pct_bp: s.price_change_pct_bp,
      });

      if (s.direction === 'expense' && isActiveForTotals) {
        const expectedDisplay = toDisplayAmountCents(
          s.expected_amount_cents,
          s.currency,
          displayCurrency,
          usdToEurMicro,
        );
        remainingThisMonthCents += Math.abs(expectedDisplay);
      }
    }
  }

  occurrences.sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.display_name.localeCompare(b.display_name, 'fr'),
  );

  return {
    month,
    scope,
    display_currency: displayCurrency,
    include_income: includeIncome,
    summary: {
      monthly_smoothed_cents: monthlySmoothedCents,
      annual_smoothed_part_cents: annualSmoothedPartCents,
      paid_this_month_cents: paidThisMonthCents,
      remaining_this_month_cents: remainingThisMonthCents,
    },
    occurrences,
    series: scopedSeries,
    data_revision: input.data_revision ?? 0,
  };
}

// ============================================================================
// 4. Cash-Balance Forecast (3 / 6 / 12M) & Offline What-If Simulator
// ============================================================================

export interface ComputeForecastInput {
  readonly horizon: ForecastHorizon;
  readonly scope?: string | undefined;
  readonly reference_month: string;
  readonly starting_balance_cents: number;
  readonly categories: readonly AnalyticsCategoryInput[];
  readonly transactions: readonly AnalyticsRichTransactionInput[];
  readonly series: readonly RecurringSeries[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly whatIf?: WhatIfScenario | undefined;
  readonly usd_to_eur_micro?: number | undefined;
  readonly data_revision?: number | undefined;
}

export function computeForecast(input: ComputeForecastInput): ForecastResponse {
  const horizon = ForecastHorizonSchema.parse(input.horizon);
  const scope = BudgetScopeSchema.parse(input.scope ?? 'all_eur');
  const refMonth = BudgetMonthSchema.parse(input.reference_month);
  const displayCurrency = resolveAnalyticsCurrency(scope, input.accounts);
  const usdToEurMicro = input.usd_to_eur_micro ?? DEFAULT_USD_TO_EUR_MICRO;
  const { byId } = buildCategoryIndex(input.categories);
  const scopedTxs = filterScopedTransactions(
    scope,
    displayCurrency,
    input.transactions,
    input.accounts,
  );

  // Look back up to 3 completed/recent months ending at reference_month
  const lookbackMonths = new Set<string>([
    addMonthsToBudgetMonth(refMonth, -2),
    addMonthsToBudgetMonth(refMonth, -1),
    refMonth,
  ]);

  let totalIncomeLookback = 0;
  let totalExpenseLookback = 0;
  const activeMonthsSeen = new Set<string>();

  for (const tx of scopedTxs) {
    const txMonth = tx.booking_date.slice(0, 7);
    if (!lookbackMonths.has(txMonth)) {
      continue;
    }
    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents === 0) {
      continue;
    }
    const { effective } = resolveTxCategoryPair(tx, byId);
    if (effective?.budget_group === 'transfer') {
      continue;
    }

    activeMonthsSeen.add(txMonth);
    const isExpenseRefund =
      signedCents > 0 &&
      effective !== undefined &&
      effective.id !== UNCATEGORIZED_CATEGORY_ID &&
      isExpenseCategoryGroup(effective.budget_group);

    if (signedCents > 0 && !isExpenseRefund) {
      totalIncomeLookback += signedCents;
    } else if (signedCents < 0) {
      totalExpenseLookback += Math.abs(signedCents);
    } else if (isExpenseRefund) {
      totalExpenseLookback -= signedCents;
    }
  }

  const divisor = Math.max(1, activeMonthsSeen.size);
  const baselineMonthlyIncomeCents = Math.round(totalIncomeLookback / divisor);
  const avgMonthlyTotalExpenses = Math.round(Math.max(0, totalExpenseLookback) / divisor);

  const accountById = new Map<string, BudgetAccountScopeInput>();
  for (const acc of input.accounts ?? []) {
    accountById.set(acc.id, acc);
  }
  const targetBank =
    scope === 'bank:boursobank'
      ? 'boursobank'
      : scope === 'bank:revolut'
        ? 'revolut'
        : null;
  const targetAccountId = scope.startsWith('account:')
    ? scope.slice('account:'.length)
    : null;

  const disabledSeriesIds = new Set<string>(input.whatIf?.disabled_series_ids ?? []);
  let baselineRecurringExpensesCents = 0;
  let activeRecurringExpensesCents = 0;
  for (const s of input.series) {
    if (!isSeriesMatchingScope(s, displayCurrency, targetBank, targetAccountId, accountById)) {
      continue;
    }
    if (s.direction !== 'expense') {
      continue;
    }
    if (s.status !== 'confirmed' && s.status !== 'detected') {
      continue;
    }
    const expectedDisplay = toDisplayAmountCents(
      s.expected_amount_cents,
      s.currency,
      displayCurrency,
      usdToEurMicro,
    );
    const smoothed = computeRecurringSmoothedCents(expectedDisplay, s.cadence);
    baselineRecurringExpensesCents += smoothed;
    if (!disabledSeriesIds.has(s.id)) {
      activeRecurringExpensesCents += smoothed;
    }
  }

  const variableMonthlyExpensesCents = Math.max(
    0,
    avgMonthlyTotalExpenses - baselineRecurringExpensesCents,
  );
  const uncertaintyBandBp = 1500;

  const whatIf = input.whatIf;
  const projectedMonthlyIncome = Math.max(
    0,
    baselineMonthlyIncomeCents + (whatIf?.income_delta_cents ?? 0),
  );
  const adjustedVariableExpenses = Math.max(
    0,
    Math.round(
      (variableMonthlyExpensesCents * (10000 + (whatIf?.variable_adjustment_bp ?? 0))) /
        10000,
    ),
  );
  const baseProjectedMonthlyExpenses = Math.max(
    0,
    activeRecurringExpensesCents +
      adjustedVariableExpenses +
      (whatIf?.expense_delta_cents ?? 0),
  );

  let runningBalance = input.starting_balance_cents;
  let cumulativeMargin = 0;
  const points: ForecastPoint[] = [];

  for (let i = 0; i < horizon; i += 1) {
    const month = addMonthsToBudgetMonth(refMonth, i + 1);
    const oneOffExpense =
      whatIf?.one_off_month_index === i ? (whatIf.one_off_expense_cents ?? 0) : 0;
    const projectedExpenses = baseProjectedMonthlyExpenses + oneOffExpense;
    const netChange = projectedMonthlyIncome - projectedExpenses;
    runningBalance += netChange;

    const monthlyMargin = Math.max(
      1000,
      Math.round(((projectedMonthlyIncome + projectedExpenses) * uncertaintyBandBp) / 20000),
    );
    cumulativeMargin += monthlyMargin;

    points.push({
      month,
      label: getFrenchMonthShortLabel(month),
      projected_balance_cents: runningBalance,
      prudent_balance_cents: runningBalance - cumulativeMargin,
      optimistic_balance_cents: runningBalance + cumulativeMargin,
      projected_income_cents: projectedMonthlyIncome,
      projected_expenses_cents: projectedExpenses,
    });
  }

  return {
    scope,
    display_currency: displayCurrency,
    horizon,
    starting_balance_cents: input.starting_balance_cents,
    assumptions: {
      baseline_monthly_income_cents: baselineMonthlyIncomeCents,
      recurring_monthly_expenses_cents: activeRecurringExpensesCents,
      variable_monthly_expenses_cents: variableMonthlyExpensesCents,
      uncertainty_band_bp: uncertaintyBandBp,
    },
    points,
    data_revision: input.data_revision ?? 0,
  };
}

// ============================================================================
// 5. Top Merchants Engine
// ============================================================================

export interface ComputeTopMerchantsInput {
  readonly scope?: string | undefined;
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly limit?: number | undefined;
  readonly categories: readonly AnalyticsCategoryInput[];
  readonly transactions: readonly AnalyticsRichTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly data_revision?: number | undefined;
}

export function computeTopMerchants(
  input: ComputeTopMerchantsInput,
): TopMerchantsResponse {
  const scope = BudgetScopeSchema.parse(input.scope ?? 'all_eur');
  const limit = Math.min(50, Math.max(1, Math.trunc(input.limit ?? 15)));
  const displayCurrency = resolveAnalyticsCurrency(scope, input.accounts);
  const { byId } = buildCategoryIndex(input.categories);
  const scopedTxs = filterScopedTransactions(
    scope,
    displayCurrency,
    input.transactions,
    input.accounts,
  );

  const buckets = new Map<
    string,
    {
      displayName: string;
      categoryId: string | null;
      categoryName: string;
      totalSpentCents: number;
      transactionCount: number;
      lastBookingDate: string;
    }
  >();

  for (const tx of scopedTxs) {
    if (input.from !== undefined && tx.booking_date < input.from) {
      continue;
    }
    if (input.to !== undefined && tx.booking_date > input.to) {
      continue;
    }

    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents >= 0) {
      continue;
    }

    const { root, effective } = resolveTxCategoryPair(tx, byId);
    if (effective?.budget_group === 'transfer') {
      continue;
    }

    const merchantKey = normalizeMerchantKey(tx.clean_label ?? tx.raw_label ?? '');
    if (merchantKey.length === 0) {
      continue;
    }

    const absCents = Math.abs(signedCents);
    const catId = effective?.id ?? root?.id ?? null;
    const catName = effective?.name ?? root?.name ?? 'Non catégorisé';
    const cleanDisplay = (tx.clean_label ?? merchantKey).trim().slice(0, 160) || merchantKey;

    const existing = buckets.get(merchantKey);
    if (existing === undefined) {
      buckets.set(merchantKey, {
        displayName: cleanDisplay,
        categoryId: catId,
        categoryName: catName,
        totalSpentCents: absCents,
        transactionCount: 1,
        lastBookingDate: tx.booking_date,
      });
    } else {
      existing.totalSpentCents += absCents;
      existing.transactionCount += 1;
      if (tx.booking_date >= existing.lastBookingDate) {
        existing.lastBookingDate = tx.booking_date;
        existing.displayName = cleanDisplay;
        if (catId !== null) {
          existing.categoryId = catId;
          existing.categoryName = catName;
        }
      }
    }
  }

  const merchants: TopMerchantItem[] = [...buckets.entries()]
    .map(([merchantKey, b]) => ({
      merchant_key: merchantKey,
      display_name: b.displayName,
      category_id: b.categoryId,
      category_name: b.categoryName,
      total_spent_cents: b.totalSpentCents,
      transaction_count: b.transactionCount,
      avg_ticket_cents: Math.round(b.totalSpentCents / b.transactionCount),
      last_booking_date: b.lastBookingDate,
    }))
    .sort(
      (a, b) =>
        b.total_spent_cents - a.total_spent_cents ||
        b.transaction_count - a.transaction_count ||
        a.merchant_key.localeCompare(b.merchant_key),
    )
    .slice(0, limit);

  return {
    scope,
    display_currency: displayCurrency,
    merchants,
    data_revision: input.data_revision ?? 0,
  };
}
