import { z } from 'zod';
import {
  BudgetGroupSchema,
  UNCATEGORIZED_CATEGORY_ID,
  type BudgetGroup,
} from './categories.js';

export const MAX_ROLLOVER_MONTHS = 120;
export const MAX_ROLLOVER_BREAKDOWN_MONTHS = 24;

const FR_COLLATOR = new Intl.Collator('fr');

// ============================================================================
// Normative Schemas & Types (Lot 3 — Monarch Budgets, Rollover & Subcaps)
// ============================================================================

const BudgetSafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

const BudgetIsoDateTimeSchema = z.string().datetime({ offset: true });
const BudgetCurrencySchema = z.enum(['EUR', 'USD']);

export const BudgetMonthSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected budget month YYYY-MM');
export type BudgetMonth = z.infer<typeof BudgetMonthSchema>;

export const BudgetAlertStatusSchema = z.enum(['ok', 'warning', 'exceeded']);
export type BudgetAlertStatus = z.infer<typeof BudgetAlertStatusSchema>;

export const BudgetMonarchGroupSchema = z.enum(['fixed', 'variable', 'non_monthly']);
export type BudgetMonarchGroup = z.infer<typeof BudgetMonarchGroupSchema>;

export const BudgetScopeSchema = z
  .string()
  .trim()
  .refine(
    (value) =>
      value === 'all_eur' ||
      value === 'usd_only' ||
      value === 'bank:boursobank' ||
      value === 'bank:revolut' ||
      /^account:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(value),
    'Expected budget scope (all_eur, usd_only, bank:boursobank, bank:revolut, or account:<uuid>)',
  );
export type BudgetScope =
  | 'all_eur'
  | 'usd_only'
  | 'bank:boursobank'
  | 'bank:revolut'
  | `account:${string}`;

export const BudgetConfigSchema = z.object({
  id: z.string().uuid(),
  category_id: z.string().uuid(),
  monthly_limit_cents: BudgetSafeIntSchema.positive(),
  currency: BudgetCurrencySchema,
  rollover_enabled: z.boolean(),
  rollover_start_month: BudgetMonthSchema.nullable(),
  rollover_cap_cents: BudgetSafeIntSchema.nonnegative().nullable(),
  is_active: z.boolean(),
  revision: BudgetSafeIntSchema.nonnegative(),
  created_at: BudgetIsoDateTimeSchema,
  updated_at: BudgetIsoDateTimeSchema,
  deleted_at: BudgetIsoDateTimeSchema.nullable().optional(),
});
export type BudgetConfig = z.infer<typeof BudgetConfigSchema>;

export const BudgetMonthlyOverrideSchema = z.object({
  id: z.string().uuid(),
  budget_config_id: z.string().uuid(),
  category_id: z.string().uuid(),
  budget_month: BudgetMonthSchema,
  override_limit_cents: BudgetSafeIntSchema.nonnegative().nullable(),
  rollover_adjustment_cents: BudgetSafeIntSchema,
  note: z.string().trim().max(300).nullable(),
  revision: BudgetSafeIntSchema.nonnegative(),
  updated_at: BudgetIsoDateTimeSchema,
  deleted_at: BudgetIsoDateTimeSchema.nullable().optional(),
});
export type BudgetMonthlyOverride = z.infer<typeof BudgetMonthlyOverrideSchema>;

export const UpsertBudgetConfigBodySchema = z
  .object({
    monthly_limit_cents: BudgetSafeIntSchema.positive(),
    currency: BudgetCurrencySchema.default('EUR'),
    rollover_enabled: z.boolean().default(false),
    rollover_start_month: BudgetMonthSchema.nullable().optional(),
    rollover_cap_cents: BudgetSafeIntSchema.nonnegative().nullable().optional(),
    is_active: z.boolean().default(true),
  })
  .refine(
    (value) =>
      !value.rollover_enabled ||
      (value.rollover_start_month !== null && value.rollover_start_month !== undefined),
    {
      path: ['rollover_start_month'],
      message: 'rollover_start_month (YYYY-MM) est obligatoire lorsque le rollover est activé.',
    },
  );
export type UpsertBudgetConfigBody = z.infer<typeof UpsertBudgetConfigBodySchema>;

export const UpsertBudgetOverrideBodySchema = z.object({
  override_limit_cents: BudgetSafeIntSchema.nonnegative().nullable().optional(),
  rollover_adjustment_cents: BudgetSafeIntSchema.default(0),
  note: z.string().trim().max(300).nullable().optional(),
});
export type UpsertBudgetOverrideBody = z.infer<typeof UpsertBudgetOverrideBodySchema>;

export const RolloverBreakdownStepSchema = z.object({
  month: BudgetMonthSchema,
  effective_limit_cents: BudgetSafeIntSchema.nonnegative(),
  base_carry_cents: BudgetSafeIntSchema,
  rollover_adjustment_cents: BudgetSafeIntSchema,
  carried_rollover_cents: BudgetSafeIntSchema,
  spent_cents: BudgetSafeIntSchema.nonnegative(),
  available_cents: BudgetSafeIntSchema,
});
export type RolloverBreakdownStep = z.infer<typeof RolloverBreakdownStepSchema>;

export const BudgetPlanItemSchema = z.object({
  budget_config_id: z.string().uuid(),
  category_id: z.string().uuid(),
  parent_id: z.string().uuid().nullable(),
  category_name: z.string().trim().min(1).max(64),
  budget_group: BudgetGroupSchema,
  currency: BudgetCurrencySchema,
  monthly_limit_cents: BudgetSafeIntSchema.positive(),
  override_limit_cents: BudgetSafeIntSchema.nonnegative().nullable(),
  effective_limit_cents: BudgetSafeIntSchema.nonnegative(),
  rollover_enabled: z.boolean(),
  rollover_start_month: BudgetMonthSchema.nullable(),
  rollover_cap_cents: BudgetSafeIntSchema.nonnegative().nullable(),
  carried_rollover_cents: BudgetSafeIntSchema,
  rollover_adjustment_cents: BudgetSafeIntSchema,
  spent_cents: BudgetSafeIntSchema.nonnegative(),
  available_cents: BudgetSafeIntSchema,
  usage_percent: z.number().finite().nonnegative(),
  alert_status: BudgetAlertStatusSchema,
  subcaps_exceed_parent_warning: z.boolean(),
  override_note: z.string().max(300).nullable(),
  revision: BudgetSafeIntSchema.nonnegative(),
  is_subcap_under_budgeted_parent: z.boolean(),
  rollover_breakdown: z.array(RolloverBreakdownStepSchema),
});
export type BudgetPlanItem = z.infer<typeof BudgetPlanItemSchema>;

export const BudgetPlanGroupSummarySchema = z.object({
  budget_group: BudgetMonarchGroupSchema,
  budgeted_cents: BudgetSafeIntSchema.nonnegative(),
  carried_rollover_cents: BudgetSafeIntSchema,
  spent_cents: BudgetSafeIntSchema.nonnegative(),
  available_cents: BudgetSafeIntSchema,
});
export type BudgetPlanGroupSummary = z.infer<typeof BudgetPlanGroupSummarySchema>;

export const BudgetPlanSummarySchema = z.object({
  total_budgeted_cents: BudgetSafeIntSchema.nonnegative(),
  total_carried_rollover_cents: BudgetSafeIntSchema,
  total_available_cents: BudgetSafeIntSchema,
  total_spent_cents: BudgetSafeIntSchema.nonnegative(),
  month_income_cents: BudgetSafeIntSchema.nonnegative(),
  unbudgeted_spent_cents: BudgetSafeIntSchema.nonnegative(),
  planned_savings_cents: BudgetSafeIntSchema,
  actual_savings_cents: BudgetSafeIntSchema,
});
export type BudgetPlanSummary = z.infer<typeof BudgetPlanSummarySchema>;

export const BudgetPlanResponseSchema = z.object({
  month: BudgetMonthSchema,
  scope: BudgetScopeSchema,
  display_currency: BudgetCurrencySchema,
  summary: BudgetPlanSummarySchema,
  groups: z.array(BudgetPlanGroupSummarySchema),
  items: z.array(BudgetPlanItemSchema),
  latest_revision: BudgetSafeIntSchema.nonnegative(),
});
export type BudgetPlanResponse = z.infer<typeof BudgetPlanResponseSchema>;

export const BudgetYearMonthCellSchema = z.object({
  month: BudgetMonthSchema,
  effective_limit_cents: BudgetSafeIntSchema.nonnegative(),
  carried_rollover_cents: BudgetSafeIntSchema,
  spent_cents: BudgetSafeIntSchema.nonnegative(),
  available_cents: BudgetSafeIntSchema,
  alert_status: BudgetAlertStatusSchema,
});
export type BudgetYearMonthCell = z.infer<typeof BudgetYearMonthCellSchema>;

export const BudgetYearRowSchema = z.object({
  budget_config_id: z.string().uuid(),
  category_id: z.string().uuid(),
  parent_id: z.string().uuid().nullable(),
  category_name: z.string().trim().min(1).max(64),
  budget_group: BudgetGroupSchema,
  is_subcap_under_budgeted_parent: z.boolean(),
  months: z.array(BudgetYearMonthCellSchema).length(12),
  annual_budgeted_cents: BudgetSafeIntSchema.nonnegative(),
  annual_spent_cents: BudgetSafeIntSchema.nonnegative(),
  annual_available_cents: BudgetSafeIntSchema,
});
export type BudgetYearRow = z.infer<typeof BudgetYearRowSchema>;

export const BudgetYearMonthlyTotalSchema = z.object({
  month: BudgetMonthSchema,
  total_budgeted_cents: BudgetSafeIntSchema.nonnegative(),
  total_carried_rollover_cents: BudgetSafeIntSchema,
  total_spent_cents: BudgetSafeIntSchema.nonnegative(),
  total_available_cents: BudgetSafeIntSchema,
  month_income_cents: BudgetSafeIntSchema.nonnegative(),
  planned_savings_cents: BudgetSafeIntSchema,
  actual_savings_cents: BudgetSafeIntSchema,
});
export type BudgetYearMonthlyTotal = z.infer<typeof BudgetYearMonthlyTotalSchema>;

export const BudgetYearPlanSchema = z.object({
  year: z.string().regex(/^\d{4}$/, 'Expected 4-digit year YYYY'),
  scope: BudgetScopeSchema,
  display_currency: BudgetCurrencySchema,
  months: z.array(BudgetMonthSchema).length(12),
  monthly_totals: z.array(BudgetYearMonthlyTotalSchema).length(12),
  rows: z.array(BudgetYearRowSchema),
});
export type BudgetYearPlan = z.infer<typeof BudgetYearPlanSchema>;

// ============================================================================
// Pure Budget Month Utilities
// ============================================================================

function parseBudgetMonthToIndex(ym: string): number {
  const valid = BudgetMonthSchema.parse(ym);
  const year = Number(valid.slice(0, 4));
  const month = Number(valid.slice(5, 7));
  return year * 12 + (month - 1);
}

function indexToBudgetMonth(index: number): BudgetMonth {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  if (year < 0 || year > 9999) {
    throw new Error('Budget year out of range 0000..9999');
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`;
}

export function compareBudgetMonths(a: string, b: string): number {
  const validA = BudgetMonthSchema.parse(a);
  const validB = BudgetMonthSchema.parse(b);
  if (validA < validB) {
    return -1;
  }
  if (validA > validB) {
    return 1;
  }
  return 0;
}

export function addMonthsToBudgetMonth(ym: string, delta: number): BudgetMonth {
  if (!Number.isInteger(delta)) {
    throw new Error('delta must be an integer number of months');
  }
  return indexToBudgetMonth(parseBudgetMonthToIndex(ym) + delta);
}

export function enumerateBudgetMonths(start: string, end: string): readonly BudgetMonth[] {
  const startIdx = parseBudgetMonthToIndex(start);
  const endIdx = parseBudgetMonthToIndex(end);
  if (startIdx > endIdx) {
    return [];
  }

  const result: BudgetMonth[] = [];
  for (let idx = startIdx; idx <= endIdx; idx += 1) {
    result.push(indexToBudgetMonth(idx));
  }
  return result;
}

// ============================================================================
// Pure Integer-Cent Monarch Budget & Multi-Month Rollover Engine
// ============================================================================

export interface BudgetCategoryInput {
  readonly id: string;
  readonly parent_id: string | null;
  readonly name: string;
  readonly budget_group: BudgetGroup;
  readonly sort_order?: number | undefined;
  readonly deleted_at?: Date | string | null | undefined;
}

export interface BudgetAccountScopeInput {
  readonly id: string;
  readonly bank: 'boursobank' | 'revolut';
  readonly currency: 'EUR' | 'USD';
}

export interface BudgetTransactionInput {
  readonly id: string;
  readonly account_id: string;
  readonly bank?: 'boursobank' | 'revolut' | undefined;
  readonly booking_date: string;
  readonly amount_cents: number;
  readonly currency: 'EUR' | 'USD';
  readonly amount_eur_cents: number;
  readonly category_id?: string | null | undefined;
  readonly subcategory_id?: string | null | undefined;
  readonly is_internal_transfer: boolean;
  readonly deleted_at?: Date | string | null | undefined;
}

export interface ComputeBudgetPlanInput {
  readonly month: string;
  readonly scope?: string | undefined;
  readonly categories: readonly BudgetCategoryInput[];
  readonly configs: readonly BudgetConfig[];
  readonly overrides: readonly BudgetMonthlyOverride[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly latest_revision?: number | undefined;
}

export interface ComputeBudgetYearPlanInput {
  readonly year: number | string;
  readonly scope?: string | undefined;
  readonly categories: readonly BudgetCategoryInput[];
  readonly configs: readonly BudgetConfig[];
  readonly overrides: readonly BudgetMonthlyOverride[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
}

interface DebitsCreditsAccumulator {
  debits: number;
  credits: number;
}

const MONARCH_GROUPS: readonly BudgetMonarchGroup[] = ['fixed', 'variable', 'non_monthly'];

function resolveDisplayCurrency(
  scope: string,
  accounts: readonly BudgetAccountScopeInput[] | undefined,
): 'EUR' | 'USD' {
  if (scope === 'usd_only') {
    return 'USD';
  }
  if (scope.startsWith('account:')) {
    const targetAccountId = scope.slice('account:'.length);
    const matched = accounts?.find((acc) => acc.id === targetAccountId);
    if (matched?.currency === 'USD') {
      return 'USD';
    }
  }
  return 'EUR';
}

function isMonarchExpenseGroup(group: BudgetGroup): group is BudgetMonarchGroup {
  return group === 'fixed' || group === 'variable' || group === 'non_monthly';
}

function computeBudgetAlertStatus(
  spentCents: number,
  effectiveLimitCents: number,
  carriedRolloverCents: number,
  availableCents: number,
): { readonly usage_percent: number; readonly alert_status: BudgetAlertStatus } {
  const rawCapacity = effectiveLimitCents + carriedRolloverCents;
  const capacity = Math.max(1, rawCapacity);
  const usagePercent = Math.round((spentCents * 10000) / capacity) / 100;

  if (availableCents < 0 || (rawCapacity > 0 && spentCents * 100 >= rawCapacity * 100)) {
    return { usage_percent: usagePercent, alert_status: 'exceeded' };
  }
  if (rawCapacity > 0 && spentCents * 100 >= rawCapacity * 80) {
    return { usage_percent: usagePercent, alert_status: 'warning' };
  }
  return { usage_percent: usagePercent, alert_status: 'ok' };
}

interface PreparedBudgetContext {
  readonly scope: string;
  readonly displayCurrency: 'EUR' | 'USD';
  readonly activeCategories: readonly BudgetCategoryInput[];
  readonly categoryById: ReadonlyMap<string, BudgetCategoryInput>;
  readonly activeConfigs: readonly BudgetConfig[];
  readonly budgetedRootIds: ReadonlySet<string>;
  readonly activeSubconfigsByParentId: ReadonlyMap<string, readonly BudgetConfig[]>;
  readonly overrideByConfigMonth: ReadonlyMap<string, BudgetMonthlyOverride>;
  readonly rootTotalsByMonth: ReadonlyMap<string, DebitsCreditsAccumulator>;
  readonly directRootTotalsByMonth: ReadonlyMap<string, DebitsCreditsAccumulator>;
  readonly subTotalsByMonth: ReadonlyMap<string, DebitsCreditsAccumulator>;
  readonly unlinkedTotalsByMonth: ReadonlyMap<string, DebitsCreditsAccumulator>;
  readonly incomeByMonth: ReadonlyMap<string, number>;
  readonly latestRevision: number;
}

function addToAccumulator(
  map: Map<string, DebitsCreditsAccumulator>,
  key: string,
  amountCents: number,
): void {
  let entry = map.get(key);
  if (entry === undefined) {
    entry = { debits: 0, credits: 0 };
    map.set(key, entry);
  }
  if (amountCents < 0) {
    entry.debits += Math.abs(amountCents);
  } else if (amountCents > 0) {
    entry.credits += amountCents;
  }
}

function netSpentFromAcc(acc: DebitsCreditsAccumulator | undefined): number {
  if (acc === undefined) {
    return 0;
  }
  return Math.max(0, acc.debits - acc.credits);
}

function prepareBudgetContext(input: {
  readonly scope?: string | undefined;
  readonly categories: readonly BudgetCategoryInput[];
  readonly configs: readonly BudgetConfig[];
  readonly overrides: readonly BudgetMonthlyOverride[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly latest_revision?: number | undefined;
}): PreparedBudgetContext {
  const scope = BudgetScopeSchema.parse(input.scope ?? 'all_eur');
  const displayCurrency = resolveDisplayCurrency(scope, input.accounts);

  const accountById = new Map<string, BudgetAccountScopeInput>();
  for (const acc of input.accounts ?? []) {
    accountById.set(acc.id, acc);
  }

  const activeCategories = input.categories.filter(
    (cat) => cat.deleted_at === null || cat.deleted_at === undefined,
  );
  const categoryById = new Map<string, BudgetCategoryInput>();
  for (const cat of activeCategories) {
    categoryById.set(cat.id, cat);
  }

  const activeConfigs = input.configs
    .filter(
      (cfg) =>
        cfg.is_active &&
        cfg.currency === displayCurrency &&
        (cfg.deleted_at === null || cfg.deleted_at === undefined) &&
        categoryById.has(cfg.category_id),
    )
    .sort((a, b) => {
      const catA = categoryById.get(a.category_id);
      const catB = categoryById.get(b.category_id);
      const orderA = catA?.sort_order ?? 0;
      const orderB = catB?.sort_order ?? 0;
      if (orderA !== orderB) {
        return orderA - orderB;
      }
      return FR_COLLATOR.compare(catA?.name ?? '', catB?.name ?? '');
    });

  const budgetedRootIds = new Set<string>();
  const activeSubconfigsByParentId = new Map<string, BudgetConfig[]>();
  for (const cfg of activeConfigs) {
    const cat = categoryById.get(cfg.category_id);
    if (cat === undefined) {
      continue;
    }
    if (cat.parent_id === null) {
      budgetedRootIds.add(cat.id);
    } else {
      const list = activeSubconfigsByParentId.get(cat.parent_id);
      if (list !== undefined) {
        list.push(cfg);
      } else {
        activeSubconfigsByParentId.set(cat.parent_id, [cfg]);
      }
    }
  }

  const overrideByConfigMonth = new Map<string, BudgetMonthlyOverride>();
  for (const ov of input.overrides) {
    if (ov.deleted_at !== null && ov.deleted_at !== undefined) {
      continue;
    }
    overrideByConfigMonth.set(`${ov.budget_config_id}|${ov.budget_month}`, ov);
  }

  const rootTotalsByMonth = new Map<string, DebitsCreditsAccumulator>();
  const directRootTotalsByMonth = new Map<string, DebitsCreditsAccumulator>();
  const subTotalsByMonth = new Map<string, DebitsCreditsAccumulator>();
  const unlinkedTotalsByMonth = new Map<string, DebitsCreditsAccumulator>();
  const incomeByMonth = new Map<string, number>();

  const targetBank =
    scope === 'bank:boursobank'
      ? 'boursobank'
      : scope === 'bank:revolut'
        ? 'revolut'
        : null;
  const targetAccountId = scope.startsWith('account:')
    ? scope.slice('account:'.length)
    : null;

  for (const tx of input.transactions) {
    if (tx.deleted_at !== null && tx.deleted_at !== undefined) {
      continue;
    }
    if (tx.is_internal_transfer) {
      continue;
    }
    if (scope === 'usd_only' && tx.currency !== 'USD') {
      continue;
    }
    if (targetBank !== null) {
      const txBank = tx.bank ?? accountById.get(tx.account_id)?.bank;
      if (txBank !== targetBank) {
        continue;
      }
    }
    if (targetAccountId !== null && tx.account_id !== targetAccountId) {
      continue;
    }

    const txMonth = tx.booking_date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(txMonth)) {
      continue;
    }

    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents === 0) {
      continue;
    }

    const primaryCat =
      tx.category_id !== null && tx.category_id !== undefined
        ? categoryById.get(tx.category_id)
        : undefined;
    const subCat =
      tx.subcategory_id !== null && tx.subcategory_id !== undefined
        ? categoryById.get(tx.subcategory_id)
        : undefined;

    const effectiveCategory = subCat ?? primaryCat;
    const effectiveGroup = effectiveCategory?.budget_group;
    const isUncategorizedCategory = effectiveCategory?.id === UNCATEGORIZED_CATEGORY_ID;
    const isExpenseRefund =
      signedCents > 0 &&
      effectiveGroup !== undefined &&
      isMonarchExpenseGroup(effectiveGroup) &&
      !isUncategorizedCategory;

    if (signedCents > 0) {
      if (effectiveGroup === 'transfer') {
        continue;
      }
      if (!isExpenseRefund) {
        incomeByMonth.set(txMonth, (incomeByMonth.get(txMonth) ?? 0) + signedCents);
        continue;
      }
    }

    if (subCat !== undefined) {
      const rootId = subCat.parent_id ?? primaryCat?.id;
      if (rootId !== undefined) {
        addToAccumulator(rootTotalsByMonth, `${txMonth}|${rootId}`, signedCents);
      }
      addToAccumulator(subTotalsByMonth, `${txMonth}|${subCat.id}`, signedCents);
      continue;
    }

    if (primaryCat !== undefined) {
      if (primaryCat.parent_id !== null) {
        addToAccumulator(rootTotalsByMonth, `${txMonth}|${primaryCat.parent_id}`, signedCents);
        addToAccumulator(subTotalsByMonth, `${txMonth}|${primaryCat.id}`, signedCents);
      } else {
        addToAccumulator(rootTotalsByMonth, `${txMonth}|${primaryCat.id}`, signedCents);
        addToAccumulator(directRootTotalsByMonth, `${txMonth}|${primaryCat.id}`, signedCents);
      }
      continue;
    }

    addToAccumulator(unlinkedTotalsByMonth, txMonth, signedCents);
  }

  let latestRevision = input.latest_revision ?? 0;
  if (input.latest_revision === undefined) {
    for (const cfg of activeConfigs) {
      if (cfg.revision > latestRevision) {
        latestRevision = cfg.revision;
      }
    }
    for (const ov of input.overrides) {
      if (ov.revision > latestRevision) {
        latestRevision = ov.revision;
      }
    }
  }

  return {
    scope,
    displayCurrency,
    activeCategories,
    categoryById,
    activeConfigs,
    budgetedRootIds,
    activeSubconfigsByParentId,
    overrideByConfigMonth,
    rootTotalsByMonth,
    directRootTotalsByMonth,
    subTotalsByMonth,
    unlinkedTotalsByMonth,
    incomeByMonth,
    latestRevision,
  };
}

function getCategoryNetSpentInMonth(
  ctx: PreparedBudgetContext,
  category: BudgetCategoryInput,
  month: BudgetMonth,
): number {
  if (category.parent_id === null) {
    return netSpentFromAcc(ctx.rootTotalsByMonth.get(`${month}|${category.id}`));
  }
  return netSpentFromAcc(ctx.subTotalsByMonth.get(`${month}|${category.id}`));
}

function computeItemForMonth(
  ctx: PreparedBudgetContext,
  config: BudgetConfig,
  category: BudgetCategoryInput,
  month: BudgetMonth,
): BudgetPlanItem {
  const hasActiveRolloverWindow =
    config.rollover_enabled &&
    config.rollover_start_month !== null &&
    compareBudgetMonths(month, config.rollover_start_month) >= 0;

  let overrideLimitCents: number | null = null;
  let effectiveLimitCents = config.monthly_limit_cents;
  let carriedRolloverCents = 0;
  let rolloverAdjustmentCents = 0;
  let spentCents = 0;
  let availableCents = 0;
  let overrideNote: string | null = null;
  const rolloverBreakdown: RolloverBreakdownStep[] = [];

  if (hasActiveRolloverWindow && config.rollover_start_month !== null) {
    const startIdx = parseBudgetMonthToIndex(config.rollover_start_month);
    const endIdx = parseBudgetMonthToIndex(month);
    const effectiveStartIdx = Math.max(startIdx, endIdx - (MAX_ROLLOVER_MONTHS - 1));
    const breakdownStartIdx = Math.max(
      effectiveStartIdx,
      endIdx - (MAX_ROLLOVER_BREAKDOWN_MONTHS - 1),
    );
    let prevAvailable = 0;

    for (let idx = effectiveStartIdx; idx <= endIdx; idx += 1) {
      const stepMonth = indexToBudgetMonth(idx);
      const ov = ctx.overrideByConfigMonth.get(`${config.id}|${stepMonth}`);
      const stepOverrideLimit = ov?.override_limit_cents ?? null;
      const stepEffectiveLimit = stepOverrideLimit ?? config.monthly_limit_cents;
      const stepAdjustment = ov?.rollover_adjustment_cents ?? 0;

      let baseCarry = 0;
      if (idx !== effectiveStartIdx) {
        if (config.rollover_cap_cents !== null && prevAvailable > config.rollover_cap_cents) {
          baseCarry = config.rollover_cap_cents;
        } else {
          baseCarry = prevAvailable;
        }
      }

      const stepCarried = baseCarry + stepAdjustment;
      const stepSpent = getCategoryNetSpentInMonth(ctx, category, stepMonth);
      const stepAvailable = stepEffectiveLimit + stepCarried - stepSpent;

      if (idx >= breakdownStartIdx) {
        rolloverBreakdown.push({
          month: stepMonth,
          effective_limit_cents: stepEffectiveLimit,
          base_carry_cents: baseCarry,
          rollover_adjustment_cents: stepAdjustment,
          carried_rollover_cents: stepCarried,
          spent_cents: stepSpent,
          available_cents: stepAvailable,
        });
      }

      prevAvailable = stepAvailable;

      if (idx === endIdx) {
        overrideLimitCents = stepOverrideLimit;
        effectiveLimitCents = stepEffectiveLimit;
        rolloverAdjustmentCents = stepAdjustment;
        carriedRolloverCents = stepCarried;
        spentCents = stepSpent;
        availableCents = stepAvailable;
        overrideNote = ov?.note ?? null;
      }
    }
  } else {
    const ov = ctx.overrideByConfigMonth.get(`${config.id}|${month}`);
    overrideLimitCents = ov?.override_limit_cents ?? null;
    effectiveLimitCents = overrideLimitCents ?? config.monthly_limit_cents;
    rolloverAdjustmentCents = ov?.rollover_adjustment_cents ?? 0;
    carriedRolloverCents = rolloverAdjustmentCents;
    spentCents = getCategoryNetSpentInMonth(ctx, category, month);
    availableCents = effectiveLimitCents + carriedRolloverCents - spentCents;
    overrideNote = ov?.note ?? null;
  }

  const alert = computeBudgetAlertStatus(
    spentCents,
    effectiveLimitCents,
    carriedRolloverCents,
    availableCents,
  );

  let subcapsExceedParentWarning = false;
  if (category.parent_id === null) {
    const subconfigs = ctx.activeSubconfigsByParentId.get(category.id) ?? [];
    if (subconfigs.length > 0) {
      let subcapsEffectiveSum = 0;
      for (const subCfg of subconfigs) {
        const subOv = ctx.overrideByConfigMonth.get(`${subCfg.id}|${month}`);
        subcapsEffectiveSum += subOv?.override_limit_cents ?? subCfg.monthly_limit_cents;
      }
      subcapsExceedParentWarning = subcapsEffectiveSum > effectiveLimitCents;
    }
  }

  const isSubcapUnderBudgetedParent =
    category.parent_id !== null && ctx.budgetedRootIds.has(category.parent_id);

  return {
    budget_config_id: config.id,
    category_id: category.id,
    parent_id: category.parent_id,
    category_name: category.name,
    budget_group: category.budget_group,
    currency: config.currency,
    monthly_limit_cents: config.monthly_limit_cents,
    override_limit_cents: overrideLimitCents,
    effective_limit_cents: effectiveLimitCents,
    rollover_enabled: config.rollover_enabled,
    rollover_start_month: config.rollover_start_month,
    rollover_cap_cents: config.rollover_cap_cents,
    carried_rollover_cents: carriedRolloverCents,
    rollover_adjustment_cents: rolloverAdjustmentCents,
    spent_cents: spentCents,
    available_cents: availableCents,
    usage_percent: alert.usage_percent,
    alert_status: alert.alert_status,
    subcaps_exceed_parent_warning: subcapsExceedParentWarning,
    override_note: overrideNote,
    revision: config.revision,
    is_subcap_under_budgeted_parent: isSubcapUnderBudgetedParent,
    rollover_breakdown: rolloverBreakdown,
  };
}

function computeUnbudgetedSpentForMonth(
  ctx: PreparedBudgetContext,
  budgetedSubcategoryIds: ReadonlySet<string>,
  month: BudgetMonth,
): number {
  let unbudgetedSpentCents = netSpentFromAcc(ctx.unlinkedTotalsByMonth.get(month));
  for (const cat of ctx.activeCategories) {
    if (!isMonarchExpenseGroup(cat.budget_group)) {
      continue;
    }
    if (cat.parent_id === null) {
      if (!ctx.budgetedRootIds.has(cat.id)) {
        unbudgetedSpentCents += netSpentFromAcc(
          ctx.directRootTotalsByMonth.get(`${month}|${cat.id}`),
        );
      }
      continue;
    }
    if (!ctx.budgetedRootIds.has(cat.parent_id) && !budgetedSubcategoryIds.has(cat.id)) {
      unbudgetedSpentCents += netSpentFromAcc(ctx.subTotalsByMonth.get(`${month}|${cat.id}`));
    }
  }
  return unbudgetedSpentCents;
}

function computePlanFromContext(
  ctx: PreparedBudgetContext,
  month: BudgetMonth,
): BudgetPlanResponse {
  const items: BudgetPlanItem[] = [];
  for (const cfg of ctx.activeConfigs) {
    const cat = ctx.categoryById.get(cfg.category_id);
    if (cat === undefined) {
      continue;
    }
    items.push(computeItemForMonth(ctx, cfg, cat, month));
  }

  const groupAccumulators = new Map<
    BudgetMonarchGroup,
    { budgeted: number; carried: number; spent: number; available: number }
  >();
  for (const grp of MONARCH_GROUPS) {
    groupAccumulators.set(grp, { budgeted: 0, carried: 0, spent: 0, available: 0 });
  }

  let totalBudgetedCents = 0;
  let totalCarriedRolloverCents = 0;
  let totalSpentCents = 0;
  let totalAvailableCents = 0;
  const budgetedSubcategoryIds = new Set<string>();

  for (const item of items) {
    if (item.parent_id !== null) {
      budgetedSubcategoryIds.add(item.category_id);
    }
    if (item.is_subcap_under_budgeted_parent) {
      continue;
    }
    if (!isMonarchExpenseGroup(item.budget_group)) {
      continue;
    }

    const grpAcc = groupAccumulators.get(item.budget_group);
    if (grpAcc !== undefined) {
      grpAcc.budgeted += item.effective_limit_cents;
      grpAcc.carried += item.carried_rollover_cents;
      grpAcc.spent += item.spent_cents;
      grpAcc.available += item.available_cents;
    }

    totalBudgetedCents += item.effective_limit_cents;
    totalCarriedRolloverCents += item.carried_rollover_cents;
    totalSpentCents += item.spent_cents;
    totalAvailableCents += item.available_cents;
  }

  const unbudgetedSpentCents = computeUnbudgetedSpentForMonth(ctx, budgetedSubcategoryIds, month);

  const monthIncomeCents = ctx.incomeByMonth.get(month) ?? 0;
  const totalMonthExpensesCents = totalSpentCents + unbudgetedSpentCents;

  const groups: BudgetPlanGroupSummary[] = MONARCH_GROUPS.map((grp) => {
    const acc = groupAccumulators.get(grp) ?? {
      budgeted: 0,
      carried: 0,
      spent: 0,
      available: 0,
    };
    return {
      budget_group: grp,
      budgeted_cents: acc.budgeted,
      carried_rollover_cents: acc.carried,
      spent_cents: acc.spent,
      available_cents: acc.available,
    };
  });

  return {
    month,
    scope: ctx.scope,
    display_currency: ctx.displayCurrency,
    summary: {
      total_budgeted_cents: totalBudgetedCents,
      total_carried_rollover_cents: totalCarriedRolloverCents,
      total_available_cents: totalAvailableCents,
      total_spent_cents: totalSpentCents,
      month_income_cents: monthIncomeCents,
      unbudgeted_spent_cents: unbudgetedSpentCents,
      planned_savings_cents: monthIncomeCents - totalBudgetedCents,
      actual_savings_cents: monthIncomeCents - totalMonthExpensesCents,
    },
    groups,
    items,
    latest_revision: ctx.latestRevision,
  };
}

/**
 * Pure Monarch budget & cumulative rollover engine (shared between API server and offline Web).
 * Guarantees integer-cent arithmetic and zero double-counting between parent categories and subcaps.
 */
export function computeBudgetPlanForMonth(input: ComputeBudgetPlanInput): BudgetPlanResponse {
  const month = BudgetMonthSchema.parse(input.month);
  const ctx = prepareBudgetContext(input);
  return computePlanFromContext(ctx, month);
}

/**
 * Computes the 12-month Monarch budget matrix (`YYYY-01` .. `YYYY-12`) in integer cents
 * in a single cumulative pass per category without double-counting subcaps under budgeted parents.
 */
export function computeBudgetYearPlan(input: ComputeBudgetYearPlanInput): BudgetYearPlan {
  const yearStr = String(input.year).trim();
  if (!/^\d{4}$/u.test(yearStr)) {
    throw new Error('Expected 4-digit year YYYY');
  }

  const yearStartMonth: BudgetMonth = `${yearStr}-01`;
  const yearEndMonth: BudgetMonth = `${yearStr}-12`;
  const yearStartIdx = parseBudgetMonthToIndex(yearStartMonth);
  const yearEndIdx = parseBudgetMonthToIndex(yearEndMonth);
  const months = enumerateBudgetMonths(yearStartMonth, yearEndMonth);
  const ctx = prepareBudgetContext(input);

  const budgetedSubcategoryIds = new Set<string>();
  for (const cfg of ctx.activeConfigs) {
    const cat = ctx.categoryById.get(cfg.category_id);
    if (cat !== undefined && cat.parent_id !== null) {
      budgetedSubcategoryIds.add(cat.id);
    }
  }

  const totalBudgetedByMonth = new Array<number>(12).fill(0);
  const totalCarriedByMonth = new Array<number>(12).fill(0);
  const totalSpentByMonth = new Array<number>(12).fill(0);
  const totalAvailableByMonth = new Array<number>(12).fill(0);
  const rows: BudgetYearRow[] = [];

  for (const cfg of ctx.activeConfigs) {
    const cat = ctx.categoryById.get(cfg.category_id);
    if (cat === undefined) {
      continue;
    }

    const isSubcapUnderBudgetedParent =
      cat.parent_id !== null && ctx.budgetedRootIds.has(cat.parent_id);
    const countsTowardTotals = !isSubcapUnderBudgetedParent && isMonarchExpenseGroup(cat.budget_group);

    const cells: BudgetYearMonthCell[] = new Array<BudgetYearMonthCell>(12);
    let annualBudgetedCents = 0;
    let annualSpentCents = 0;

    const rolloverStartMonth = cfg.rollover_start_month;
    const hasActiveRolloverInYear =
      cfg.rollover_enabled && rolloverStartMonth !== null && rolloverStartMonth <= yearEndMonth;

    if (hasActiveRolloverInYear && rolloverStartMonth !== null) {
      const cfgStartIdx = parseBudgetMonthToIndex(rolloverStartMonth);
      const effectiveStartIdx = Math.max(cfgStartIdx, yearEndIdx - (MAX_ROLLOVER_MONTHS - 1));
      const loopStartIdx = Math.min(yearStartIdx, effectiveStartIdx);
      let prevAvailable = 0;

      for (let idx = loopStartIdx; idx <= yearEndIdx; idx += 1) {
        const stepMonth = indexToBudgetMonth(idx);
        const ov = ctx.overrideByConfigMonth.get(`${cfg.id}|${stepMonth}`);
        const effLimit = ov?.override_limit_cents ?? cfg.monthly_limit_cents;
        const adj = ov?.rollover_adjustment_cents ?? 0;

        let baseCarry = 0;
        if (idx > effectiveStartIdx) {
          if (cfg.rollover_cap_cents !== null && prevAvailable > cfg.rollover_cap_cents) {
            baseCarry = cfg.rollover_cap_cents;
          } else {
            baseCarry = prevAvailable;
          }
        }

        const carried = baseCarry + adj;
        const spent = getCategoryNetSpentInMonth(ctx, cat, stepMonth);
        const available = effLimit + carried - spent;

        if (idx >= effectiveStartIdx) {
          prevAvailable = available;
        }

        if (idx >= yearStartIdx && idx <= yearEndIdx) {
          const monthPos = idx - yearStartIdx;
          const alert = computeBudgetAlertStatus(spent, effLimit, carried, available);
          cells[monthPos] = {
            month: stepMonth,
            effective_limit_cents: effLimit,
            carried_rollover_cents: carried,
            spent_cents: spent,
            available_cents: available,
            alert_status: alert.alert_status,
          };
          annualBudgetedCents += effLimit;
          annualSpentCents += spent;

          if (countsTowardTotals) {
            totalBudgetedByMonth[monthPos] = (totalBudgetedByMonth[monthPos] ?? 0) + effLimit;
            totalCarriedByMonth[monthPos] = (totalCarriedByMonth[monthPos] ?? 0) + carried;
            totalSpentByMonth[monthPos] = (totalSpentByMonth[monthPos] ?? 0) + spent;
            totalAvailableByMonth[monthPos] = (totalAvailableByMonth[monthPos] ?? 0) + available;
          }
        }
      }
    } else {
      for (let monthPos = 0; monthPos < 12; monthPos += 1) {
        const stepMonth = months[monthPos]!;
        const ov = ctx.overrideByConfigMonth.get(`${cfg.id}|${stepMonth}`);
        const effLimit = ov?.override_limit_cents ?? cfg.monthly_limit_cents;
        const carried = ov?.rollover_adjustment_cents ?? 0;
        const spent = getCategoryNetSpentInMonth(ctx, cat, stepMonth);
        const available = effLimit + carried - spent;
        const alert = computeBudgetAlertStatus(spent, effLimit, carried, available);

        cells[monthPos] = {
          month: stepMonth,
          effective_limit_cents: effLimit,
          carried_rollover_cents: carried,
          spent_cents: spent,
          available_cents: available,
          alert_status: alert.alert_status,
        };
        annualBudgetedCents += effLimit;
        annualSpentCents += spent;

        if (countsTowardTotals) {
          totalBudgetedByMonth[monthPos] = (totalBudgetedByMonth[monthPos] ?? 0) + effLimit;
          totalCarriedByMonth[monthPos] = (totalCarriedByMonth[monthPos] ?? 0) + carried;
          totalSpentByMonth[monthPos] = (totalSpentByMonth[monthPos] ?? 0) + spent;
          totalAvailableByMonth[monthPos] = (totalAvailableByMonth[monthPos] ?? 0) + available;
        }
      }
    }

    const lastCell = cells[11];
    const annualCarriedCents = cells.reduce(
      (sum, cell) => sum + cell.carried_rollover_cents,
      0,
    );
    const annualAvailableCents = hasActiveRolloverInYear
      ? (lastCell?.available_cents ?? annualBudgetedCents - annualSpentCents)
      : annualBudgetedCents + annualCarriedCents - annualSpentCents;

    rows.push({
      budget_config_id: cfg.id,
      category_id: cat.id,
      parent_id: cat.parent_id,
      category_name: cat.name,
      budget_group: cat.budget_group,
      is_subcap_under_budgeted_parent: isSubcapUnderBudgetedParent,
      months: cells,
      annual_budgeted_cents: annualBudgetedCents,
      annual_spent_cents: annualSpentCents,
      annual_available_cents: annualAvailableCents,
    });
  }

  const monthlyTotals: BudgetYearMonthlyTotal[] = months.map((stepMonth, monthPos) => {
    const totalBudgetedCents = totalBudgetedByMonth[monthPos] ?? 0;
    const totalCarriedRolloverCents = totalCarriedByMonth[monthPos] ?? 0;
    const totalSpentCents = totalSpentByMonth[monthPos] ?? 0;
    const totalAvailableCents = totalAvailableByMonth[monthPos] ?? 0;
    const monthIncomeCents = ctx.incomeByMonth.get(stepMonth) ?? 0;
    const unbudgetedSpentCents = computeUnbudgetedSpentForMonth(
      ctx,
      budgetedSubcategoryIds,
      stepMonth,
    );

    return {
      month: stepMonth,
      total_budgeted_cents: totalBudgetedCents,
      total_carried_rollover_cents: totalCarriedRolloverCents,
      total_spent_cents: totalSpentCents,
      total_available_cents: totalAvailableCents,
      month_income_cents: monthIncomeCents,
      planned_savings_cents: monthIncomeCents - totalBudgetedCents,
      actual_savings_cents: monthIncomeCents - (totalSpentCents + unbudgetedSpentCents),
    };
  });

  return {
    year: yearStr,
    scope: ctx.scope,
    display_currency: ctx.displayCurrency,
    months: [...months],
    monthly_totals: monthlyTotals,
    rows,
  };
}

// ============================================================================
// Pure Savings Goal Prorata & Month Progress Alerts (Lot 1 — v1.4.0)
// ============================================================================

function parseIsoCalendarDayUtcMs(dateIso: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(dateIso.trim());
  if (match === null) {
    throw new Error(`Date ISO attendue (YYYY-MM-DD), reçu : ${dateIso}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    throw new Error(`Date calendaire ISO invalide : ${dateIso}`);
  }
  return utc.getTime();
}

export function isValidIsoCalendarDate(dateIso: string): boolean {
  try {
    parseIsoCalendarDayUtcMs(dateIso);
    return true;
  } catch {
    return false;
  }
}

const SHARED_MICRO_UNIT = 1_000_000n;
const SHARED_HALF_MICRO_UNIT = 500_000n;

/**
 * Pure BigInt conversion of a signed integer amount in cents by a micro-unit FX rate
 * (`1_000_000` = `1.000000`) with half-up rounding matching `Math.round` semantics.
 */
export function scaleAmountByMicroRate(amountCents: number, rateMicro: number): number {
  if (!Number.isSafeInteger(amountCents) || !Number.isSafeInteger(rateMicro) || rateMicro <= 0) {
    throw new Error('Paramètres invalides pour conversion FX BigInt.');
  }
  if (rateMicro === 1_000_000) {
    return amountCents === 0 ? 0 : amountCents;
  }
  const scaled = BigInt(amountCents) * BigInt(rateMicro);
  const quotient = scaled / SHARED_MICRO_UNIT;
  const remainder = scaled % SHARED_MICRO_UNIT;
  let rounded = quotient;
  if (remainder >= SHARED_HALF_MICRO_UNIT) {
    rounded += 1n;
  } else if (remainder < -SHARED_HALF_MICRO_UNIT) {
    rounded -= 1n;
  }
  const numeric = Number(rounded);
  return numeric === 0 ? 0 : numeric;
}

/**
 * Computes inclusive calendar day count between `dateFrom` and `dateTo` (UTC, minimum 1 day).
 */
export function diffCalendarDaysInclusive(dateFrom: string, dateTo: string): number {
  const fromMs = parseIsoCalendarDayUtcMs(dateFrom);
  const toMs = parseIsoCalendarDayUtcMs(dateTo);
  if (toMs < fromMs) {
    return 1;
  }
  const diffDays = Math.round((toMs - fromMs) / 86_400_000);
  return Math.max(1, diffDays + 1);
}

/**
 * Computes indicative prorated savings target in exact integer cents on a custom date range
 * using inclusive days (`daysInclusive = diff + 1`, 30-day reference month).
 */
export function computeSavingsGoalProrataCents(
  monthlyGoalCents: number,
  dateFrom: string,
  dateTo: string,
): { readonly daysInclusive: number; readonly proratedCents: number } {
  if (!Number.isSafeInteger(monthlyGoalCents) || monthlyGoalCents < 0) {
    throw new Error('monthlyGoalCents doit être un entier positif ou nul.');
  }
  const daysInclusive = diffCalendarDaysInclusive(dateFrom, dateTo);
  const proratedCents = Math.round((monthlyGoalCents * daysInclusive) / 30);
  return {
    daysInclusive,
    proratedCents: proratedCents === 0 ? 0 : proratedCents,
  };
}

/**
 * Computes calendar month progress percentage (`1..100`) deterministically from an injected `referenceDate`.
 */
export function computeMonthProgressPercent(referenceDate: Date): number {
  const year = referenceDate.getUTCFullYear();
  const month = referenceDate.getUTCMonth();
  const dayOfMonth = referenceDate.getUTCDate();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (daysInMonth <= 0) {
    return 100;
  }
  return Math.max(1, Math.min(100, Math.round((dayOfMonth / daysInMonth) * 100)));
}

export interface BudgetAlertEntry {
  readonly budget_config_id: string;
  readonly category_id: string;
  readonly parent_id: string | null;
  readonly category_name: string;
  readonly is_subcategory: boolean;
  readonly currency: 'EUR' | 'USD';
  readonly limit_cents: number;
  readonly spent_cents: number;
  readonly available_cents: number;
  readonly usage_percent: number;
  readonly alert_status: BudgetAlertStatus;
  readonly month: BudgetMonth;
}

const ALERT_SEVERITY_RANK: Readonly<Record<BudgetAlertStatus, number>> = {
  exceeded: 0,
  warning: 1,
  ok: 2,
};

/**
 * Derives sorted Overview budget alerts directly from an evaluated `BudgetPlanResponse`
 * and an explicit `referenceDate` (ensuring deterministic pacing calculations).
 */
export function buildBudgetAlertsForMonth(input: {
  readonly monthPlan: BudgetPlanResponse;
  readonly referenceDate: Date;
}): {
  readonly month_progress_percent: number;
  readonly alerts: readonly BudgetAlertEntry[];
} {
  const alerts: BudgetAlertEntry[] = input.monthPlan.items
    .filter(
      (item) =>
        isMonarchExpenseGroup(item.budget_group) &&
        !item.is_subcap_under_budgeted_parent &&
        item.effective_limit_cents > 0,
    )
    .map((item) => ({
      budget_config_id: item.budget_config_id,
      category_id: item.category_id,
      parent_id: item.parent_id,
      category_name: item.category_name,
      is_subcategory: item.parent_id !== null,
      currency: item.currency,
      limit_cents: item.effective_limit_cents,
      spent_cents: item.spent_cents,
      available_cents: item.available_cents,
      usage_percent: item.usage_percent,
      alert_status: item.alert_status,
      month: input.monthPlan.month,
    }))
    .sort((left, right) => {
      const rankDiff =
        ALERT_SEVERITY_RANK[left.alert_status] - ALERT_SEVERITY_RANK[right.alert_status];
      if (rankDiff !== 0) {
        return rankDiff;
      }
      if (right.usage_percent !== left.usage_percent) {
        return right.usage_percent - left.usage_percent;
      }
      return FR_COLLATOR.compare(left.category_name, right.category_name);
    });

  return {
    month_progress_percent: computeMonthProgressPercent(input.referenceDate),
    alerts,
  };
}
