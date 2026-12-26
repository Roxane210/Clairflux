import { z } from 'zod';
import {
  BudgetMonthSchema,
  BudgetScopeSchema,
  computeBudgetPlanForMonth,
  enumerateBudgetMonths,
  type BudgetAccountScopeInput,
  type BudgetCategoryInput,
  type BudgetConfig,
  type BudgetMonth,
  type BudgetMonthlyOverride,
  type BudgetPlanItem,
  type BudgetScope,
  type BudgetTransactionInput,
  isValidIsoCalendarDate,
} from './budgets.js';
import { UNCATEGORIZED_CATEGORY_ID, type BudgetGroup } from './categories.js';

const FR_COLLATOR = new Intl.Collator('fr');
const AVERAGE_MONTH_DAYS = 30.4375;

const TableSafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

// ============================================================================
// Schemas & Types (Lot 4 — Budget Table, Period Selection & Statistical Build)
// ============================================================================

export const BudgetPeriodModeSchema = z.enum(['month', 'year', 'custom']);
export type BudgetPeriodMode = z.infer<typeof BudgetPeriodModeSchema>;

export const BudgetHistoryWindowSchema = z.union([
  z.literal(3),
  z.literal(6),
  z.literal(12),
  z.literal('all'),
]);
export type BudgetHistoryWindow = z.infer<typeof BudgetHistoryWindowSchema>;

export const IsoCalendarDateSchema = z
  .string()
  .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'Expected YYYY-MM-DD date')
  .refine(isValidIsoCalendarDate, 'Invalid calendar date');

export const BulkBudgetConfigItemSchema = z
  .object({
    category_id: z.string().uuid(),
    monthly_limit_cents: TableSafeIntSchema.nonnegative(),
    rollover_enabled: z.boolean().default(false),
    rollover_start_month: BudgetMonthSchema.nullable().optional(),
    rollover_cap_cents: TableSafeIntSchema.nonnegative().nullable().optional(),
    is_active: z.boolean().default(true),
  })
  .refine(
    (value) =>
      value.monthly_limit_cents === 0 ||
      !value.rollover_enabled ||
      (value.rollover_start_month !== null && value.rollover_start_month !== undefined),
    {
      path: ['rollover_start_month'],
      message: 'rollover_start_month (YYYY-MM) est obligatoire lorsque le rollover est activé.',
    },
  );
export type BulkBudgetConfigItem = z.infer<typeof BulkBudgetConfigItemSchema>;

export const BulkUpsertBudgetConfigsBodySchema = z.object({
  currency: z.enum(['EUR', 'USD']).default('EUR'),
  items: z.array(BulkBudgetConfigItemSchema).min(1).max(200),
});
export type BulkUpsertBudgetConfigsBody = z.infer<typeof BulkUpsertBudgetConfigsBodySchema>;

export interface ResolvedBudgetPeriod {
  readonly mode: BudgetPeriodMode;
  readonly startDate: string;
  readonly endDate: string;
  readonly monthMultiplier: number;
  readonly monthsInRange: readonly BudgetMonth[];
  readonly referenceMonth: BudgetMonth;
  readonly label: string;
}

export type BudgetTableOverrunStatus =
  | 'ok'
  | 'warning'
  | 'exceeded'
  | 'shortfall'
  | 'unbudgeted'
  | 'neutral';

export interface BudgetTableRow {
  readonly category_id: string;
  readonly parent_id: string | null;
  readonly category_name: string;
  readonly budget_group: BudgetGroup;
  readonly level: 0 | 1;
  readonly is_income: boolean;
  readonly is_subcap_under_budgeted_parent: boolean;
  readonly has_children: boolean;
  readonly has_config: boolean;
  readonly config_id: string | null;
  readonly rollover_enabled: boolean;
  readonly period_override_applied: boolean;
  readonly monthly_allocated_signed_cents: number;
  readonly direct_monthly_allocated_signed_cents: number;
  readonly period_allocated_signed_cents: number;
  readonly period_actual_signed_cents: number;
  readonly period_variance_signed_cents: number;
  readonly overrun_cents: number;
  readonly usage_percent: number;
  readonly status: BudgetTableOverrunStatus;
  readonly historical_monthly_signed_cents: number;
  readonly historical_period_signed_cents: number;
  readonly direct_historical_monthly_signed_cents: number;
  readonly subcaps_exceed_parent_warning: boolean;
  readonly plan_item: BudgetPlanItem | null;
}

export interface BudgetTableSummary {
  readonly display_currency: 'EUR' | 'USD';
  readonly scope: BudgetScope;
  readonly period: ResolvedBudgetPeriod;
  readonly history_window: BudgetHistoryWindow;
  readonly history_months_used: readonly BudgetMonth[];
  readonly excluded_internal_transfer_tx_count: number;
  readonly total_income_allocated_cents: number;
  readonly total_income_actual_cents: number;
  readonly total_income_historical_cents: number;
  readonly total_expense_allocated_signed_cents: number;
  readonly total_expense_actual_signed_cents: number;
  readonly total_expense_historical_signed_cents: number;
  readonly unbudgeted_expense_actual_signed_cents: number;
  readonly planned_net_savings_cents: number;
  readonly actual_net_savings_cents: number;
  readonly historical_net_savings_cents: number;
}

export interface BudgetTableSnapshot {
  readonly summary: BudgetTableSummary;
  readonly rows: readonly BudgetTableRow[];
}

export interface StatisticalBudgetProposal {
  readonly category_id: string;
  readonly parent_id: string | null;
  readonly category_name: string;
  readonly budget_group: BudgetGroup;
  readonly is_income: boolean;
  readonly is_subcap: boolean;
  readonly monthly_limit_cents: number;
  readonly signed_monthly_cents: number;
}

export interface StatisticalBudgetBuildResult {
  readonly display_currency: 'EUR' | 'USD';
  readonly history_window: BudgetHistoryWindow;
  readonly history_months_used: readonly BudgetMonth[];
  readonly excluded_internal_transfer_tx_count: number;
  readonly proposals: readonly StatisticalBudgetProposal[];
  readonly proposed_income_monthly_cents: number;
  readonly proposed_expense_monthly_signed_cents: number;
  readonly proposed_net_savings_monthly_cents: number;
}

export interface ComputeBudgetTableInput {
  readonly mode: BudgetPeriodMode;
  readonly month: BudgetMonth;
  readonly year: string;
  readonly customStartDate?: string | undefined;
  readonly customEndDate?: string | undefined;
  readonly historyWindow?: BudgetHistoryWindow | undefined;
  readonly scope?: string | undefined;
  readonly categories: readonly BudgetCategoryInput[];
  readonly configs: readonly BudgetConfig[];
  readonly overrides: readonly BudgetMonthlyOverride[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
}

export interface BuildStatisticalBudgetInput {
  readonly referenceMonth: BudgetMonth;
  readonly historyWindow?: BudgetHistoryWindow | undefined;
  readonly scope?: string | undefined;
  readonly categories: readonly BudgetCategoryInput[];
  readonly transactions: readonly BudgetTransactionInput[];
  readonly accounts?: readonly BudgetAccountScopeInput[] | undefined;
  readonly roundToWholeUnit?: boolean | undefined;
}

// ============================================================================
// Pure Period Helpers
// ============================================================================

const MONTH_SHORT_FR = [
  'Janv.',
  'Fév.',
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
] as const;

function getLastDayOfMonth(ym: BudgetMonth): number {
  const [yStr, mStr] = ym.split('-');
  return new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
}

function getMonthEndDate(ym: BudgetMonth): string {
  return `${ym}-${String(getLastDayOfMonth(ym)).padStart(2, '0')}`;
}

function formatMonthFr(ym: BudgetMonth): string {
  const [yStr, mStr] = ym.split('-');
  const idx = Number(mStr) - 1;
  return `${MONTH_SHORT_FR[idx] ?? mStr} ${yStr}`;
}

function daysBetweenInclusive(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  const startUtc = Date.UTC(sy ?? 2026, (sm ?? 1) - 1, sd ?? 1);
  const endUtc = Date.UTC(ey ?? 2026, (em ?? 1) - 1, ed ?? 1);
  const diffDays = Math.floor((endUtc - startUtc) / 86_400_000) + 1;
  return Math.max(1, diffDays);
}

/**
 * Resolves a Month, Year, or Custom date interval into canonical start/end dates,
 * touched calendar months, and a stable monthly multiplier.
 */
export function resolveBudgetTablePeriod(input: {
  readonly mode: BudgetPeriodMode;
  readonly month: BudgetMonth;
  readonly year: string;
  readonly customStartDate?: string | undefined;
  readonly customEndDate?: string | undefined;
}): ResolvedBudgetPeriod {
  if (input.mode === 'year') {
    const cleanYear = /^\d{4}$/u.test(input.year.trim())
      ? input.year.trim()
      : input.month.slice(0, 4);
    const startDate = `${cleanYear}-01-01`;
    const endDate = `${cleanYear}-12-31`;
    return {
      mode: 'year',
      startDate,
      endDate,
      monthMultiplier: 12,
      monthsInRange: enumerateBudgetMonths(`${cleanYear}-01`, `${cleanYear}-12`),
      referenceMonth: `${cleanYear}-12`,
      label: `Année ${cleanYear}`,
    };
  }

  if (input.mode === 'custom') {
    const defaultStart = `${input.month}-01`;
    const defaultEnd = getMonthEndDate(input.month);
    const rawStart =
      input.customStartDate !== undefined && IsoCalendarDateSchema.safeParse(input.customStartDate).success
        ? input.customStartDate
        : defaultStart;
    const rawEnd =
      input.customEndDate !== undefined && IsoCalendarDateSchema.safeParse(input.customEndDate).success
        ? input.customEndDate
        : defaultEnd;
    const startDate = rawStart <= rawEnd ? rawStart : rawEnd;
    const endDate = rawStart <= rawEnd ? rawEnd : rawStart;

    const startMonth = startDate.slice(0, 7);
    const endMonth = endDate.slice(0, 7);
    const monthsInRange = enumerateBudgetMonths(startMonth, endMonth);
    const isExactCalendarMonths =
      startDate.endsWith('-01') && endDate === getMonthEndDate(endMonth);
    const monthMultiplier = isExactCalendarMonths
      ? Math.max(1, monthsInRange.length)
      : Math.max(1 / 31, daysBetweenInclusive(startDate, endDate) / AVERAGE_MONTH_DAYS);

    return {
      mode: 'custom',
      startDate,
      endDate,
      monthMultiplier,
      monthsInRange,
      referenceMonth: endMonth,
      label: `${startDate} → ${endDate}`,
    };
  }

  const validMonth = BudgetMonthSchema.parse(input.month);
  return {
    mode: 'month',
    startDate: `${validMonth}-01`,
    endDate: getMonthEndDate(validMonth),
    monthMultiplier: 1,
    monthsInRange: [validMonth],
    referenceMonth: validMonth,
    label: formatMonthFr(validMonth),
  };
}

export function scaleMonthlyCentsToPeriod(monthlyCents: number, multiplier: number): number {
  if (monthlyCents === 0) return 0;
  return Math.round(monthlyCents * multiplier);
}

// ============================================================================
// Signed Budget Input Normalizer (+/-)
// ============================================================================

/**
 * Parses user numeric input (with or without explicit `+` or `-` sign) into
 * period signed cents (`>= 0` for income, `<= 0` for expense) and its
 * monthly magnitude in positive integer cents (`>= 0`, `0` = remove budget).
 */
export function parseSignedBudgetInput(input: {
  readonly rawValue: string | number;
  readonly isIncome: boolean;
  readonly monthMultiplier: number;
}): {
  readonly ok: boolean;
  readonly periodSignedCents: number;
  readonly monthlyLimitCents: number;
} {
  const normalized =
    typeof input.rawValue === 'number'
      ? input.rawValue
      : Number(
          input.rawValue
            .trim()
            .replace(/\s+/gu, '')
            .replace(',', '.'),
        );

  if (!Number.isFinite(normalized)) {
    return { ok: false, periodSignedCents: 0, monthlyLimitCents: 0 };
  }

  const absPeriodCents = Math.round(Math.abs(normalized) * 100);
  if (absPeriodCents === 0) {
    return { ok: true, periodSignedCents: 0, monthlyLimitCents: 0 };
  }

  const periodSignedCents = input.isIncome ? absPeriodCents : -absPeriodCents;
  const safeMultiplier = input.monthMultiplier > 0 ? input.monthMultiplier : 1;
  const monthlyLimitCents = Math.max(1, Math.round(absPeriodCents / safeMultiplier));

  return {
    ok: true,
    periodSignedCents,
    monthlyLimitCents,
  };
}

// ============================================================================
// Pure Historical Statistics & Table Computation
// ============================================================================

interface FlowAcc {
  signedCents: number;
  debitsCents: number;
  creditsCents: number;
}

function addFlow(map: Map<string, FlowAcc>, key: string, signedCents: number): void {
  let acc = map.get(key);
  if (acc === undefined) {
    acc = { signedCents: 0, debitsCents: 0, creditsCents: 0 };
    map.set(key, acc);
  }
  acc.signedCents += signedCents;
  if (signedCents < 0) {
    acc.debitsCents += Math.abs(signedCents);
  } else if (signedCents > 0) {
    acc.creditsCents += signedCents;
  }
}

function parseBudgetScope(raw: string): BudgetScope {
  const parsed = BudgetScopeSchema.parse(raw);
  if (
    parsed === 'all_eur' ||
    parsed === 'usd_only' ||
    parsed === 'bank:boursobank' ||
    parsed === 'bank:revolut'
  ) {
    return parsed;
  }
  return `account:${parsed.slice('account:'.length)}`;
}

function resolveDisplayCurrency(
  scope: BudgetScope,
  accounts: readonly BudgetAccountScopeInput[] | undefined,
): 'EUR' | 'USD' {
  if (scope === 'usd_only') return 'USD';
  if (scope.startsWith('account:')) {
    const accId = scope.slice('account:'.length);
    const acc = accounts?.find((item) => item.id === accId);
    if (acc?.currency === 'USD') return 'USD';
  }
  return 'EUR';
}

function filterTransactionsByScope(
  transactions: readonly BudgetTransactionInput[],
  scope: BudgetScope,
  accounts: readonly BudgetAccountScopeInput[] | undefined,
  categoryById: ReadonlyMap<string, BudgetCategoryInput>,
): {
  readonly eligibleTransactions: readonly BudgetTransactionInput[];
  readonly excludedInternalTransferTxCount: number;
} {
  const accountById = new Map<string, BudgetAccountScopeInput>();
  for (const acc of accounts ?? []) {
    accountById.set(acc.id, acc);
  }

  const targetBank =
    scope === 'bank:boursobank' ? 'boursobank' : scope === 'bank:revolut' ? 'revolut' : null;
  const targetAccountId = scope.startsWith('account:') ? scope.slice('account:'.length) : null;

  const eligibleTransactions: BudgetTransactionInput[] = [];
  let excludedInternalTransferTxCount = 0;

  for (const tx of transactions) {
    if (tx.deleted_at !== null && tx.deleted_at !== undefined) continue;
    if (scope === 'usd_only' && tx.currency !== 'USD') continue;
    if (targetBank !== null) {
      const txBank = tx.bank ?? accountById.get(tx.account_id)?.bank;
      if (txBank !== targetBank) continue;
    }
    if (targetAccountId !== null && tx.account_id !== targetAccountId) continue;

    const primaryCat =
      tx.category_id !== null && tx.category_id !== undefined
        ? categoryById.get(tx.category_id)
        : undefined;
    const subCat =
      tx.subcategory_id !== null && tx.subcategory_id !== undefined
        ? categoryById.get(tx.subcategory_id)
        : undefined;
    const effectiveCat = subCat ?? primaryCat;

    if (tx.is_internal_transfer || effectiveCat?.budget_group === 'transfer') {
      excludedInternalTransferTxCount += 1;
      continue;
    }

    eligibleTransactions.push(tx);
  }

  return { eligibleTransactions, excludedInternalTransferTxCount };
}

function getTxCategoryBucket(
  tx: BudgetTransactionInput,
  categoryById: ReadonlyMap<string, BudgetCategoryInput>,
): { readonly directCategoryId: string | null; readonly rootCategoryId: string | null } {
  const subCat =
    tx.subcategory_id !== null && tx.subcategory_id !== undefined
      ? categoryById.get(tx.subcategory_id)
      : undefined;
  const primaryCat =
    tx.category_id !== null && tx.category_id !== undefined
      ? categoryById.get(tx.category_id)
      : undefined;

  if (subCat !== undefined) {
    return {
      directCategoryId: subCat.id,
      rootCategoryId: subCat.parent_id ?? primaryCat?.id ?? subCat.id,
    };
  }
  if (primaryCat !== undefined) {
    return {
      directCategoryId: primaryCat.id,
      rootCategoryId: primaryCat.parent_id ?? primaryCat.id,
    };
  }
  return {
    directCategoryId: UNCATEGORIZED_CATEGORY_ID,
    rootCategoryId: UNCATEGORIZED_CATEGORY_ID,
  };
}

function selectHistoryMonths(
  eligibleTransactions: readonly BudgetTransactionInput[],
  referenceMonth: BudgetMonth,
  historyWindow: BudgetHistoryWindow,
): readonly BudgetMonth[] {
  const allMonthsSet = new Set<BudgetMonth>();
  const upToRefSet = new Set<BudgetMonth>();

  for (const tx of eligibleTransactions) {
    const ym = tx.booking_date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/u.test(ym)) continue;
    allMonthsSet.add(ym);
    if (ym <= referenceMonth) {
      upToRefSet.add(ym);
    }
  }

  const baseMonths = [...(upToRefSet.size > 0 ? upToRefSet : allMonthsSet)].sort();
  if (baseMonths.length === 0) return [];
  if (historyWindow === 'all') return baseMonths;
  return baseMonths.slice(-historyWindow);
}

const GROUP_ORDER: Readonly<Record<BudgetGroup, number>> = {
  income: 0,
  fixed: 1,
  variable: 2,
  non_monthly: 3,
  savings: 4,
  transfer: 5,
};

function sortCategoriesForTable(
  categories: readonly BudgetCategoryInput[],
): {
  readonly roots: readonly BudgetCategoryInput[];
  readonly childrenByParent: ReadonlyMap<string, readonly BudgetCategoryInput[]>;
} {
  const byId = new Map<string, BudgetCategoryInput>(
    categories.map((cat) => [cat.id, cat]),
  );
  const roots: BudgetCategoryInput[] = [];
  const childrenByParent = new Map<string, BudgetCategoryInput[]>();

  for (const cat of categories) {
    if (cat.budget_group === 'transfer') continue;
    const parent = cat.parent_id !== null ? byId.get(cat.parent_id) : undefined;
    if (cat.parent_id === null || parent === undefined || parent.budget_group === 'transfer') {
      roots.push(cat);
    } else {
      const list = childrenByParent.get(cat.parent_id);
      if (list !== undefined) list.push(cat);
      else childrenByParent.set(cat.parent_id, [cat]);
    }
  }

  const compareCat = (a: BudgetCategoryInput, b: BudgetCategoryInput): number => {
    const ga = GROUP_ORDER[a.budget_group];
    const gb = GROUP_ORDER[b.budget_group];
    if (ga !== gb) return ga - gb;
    const oa = a.sort_order ?? 0;
    const ob = b.sort_order ?? 0;
    if (oa !== ob) return oa - ob;
    return FR_COLLATOR.compare(a.name, b.name);
  };

  roots.sort(compareCat);
  for (const children of childrenByParent.values()) {
    children.sort(compareCat);
  }

  return { roots, childrenByParent };
}

function roundStatisticalLimitCents(absAvgCents: number, roundToWholeUnit: boolean): number {
  if (absAvgCents <= 0) return 0;
  if (!roundToWholeUnit || absAvgCents < 100) {
    return Math.round(absAvgCents);
  }
  return Math.max(100, Math.round(absAvgCents / 100) * 100);
}

/**
 * Computes statistical monthly budget proposals for BOTH income and expense categories
 * strictly excluding reconciled inter-account transfers (`is_internal_transfer`).
 */
export function buildStatisticalBudgetProposals(
  input: BuildStatisticalBudgetInput,
): StatisticalBudgetBuildResult {
  const scope = parseBudgetScope(input.scope ?? 'all_eur');
  const displayCurrency = resolveDisplayCurrency(scope, input.accounts);
  const historyWindow = input.historyWindow ?? 6;
  const roundToWholeUnit = input.roundToWholeUnit ?? true;

  const activeCategories = input.categories.filter(
    (c) =>
      (c.deleted_at === null || c.deleted_at === undefined) &&
      c.budget_group !== 'transfer',
  );
  const categoryById = new Map(activeCategories.map((c) => [c.id, c]));

  const { eligibleTransactions, excludedInternalTransferTxCount } = filterTransactionsByScope(
    input.transactions,
    scope,
    input.accounts,
    categoryById,
  );

  const historyMonthsUsed = selectHistoryMonths(
    eligibleTransactions,
    BudgetMonthSchema.parse(input.referenceMonth),
    historyWindow,
  );
  const monthCount = Math.max(1, historyMonthsUsed.length);
  const historyMonthSet = new Set(historyMonthsUsed);

  const directAccByCat = new Map<string, FlowAcc>();
  for (const tx of eligibleTransactions) {
    const ym = tx.booking_date.slice(0, 7);
    if (!historyMonthSet.has(ym)) continue;
    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents === 0) continue;

    const bucket = getTxCategoryBucket(tx, categoryById);
    if (bucket.directCategoryId !== null && categoryById.has(bucket.directCategoryId)) {
      addFlow(directAccByCat, bucket.directCategoryId, signedCents);
    }
  }

  const { roots, childrenByParent } = sortCategoriesForTable(activeCategories);
  const proposals: StatisticalBudgetProposal[] = [];
  let proposedIncomeMonthlyCents = 0;
  let proposedExpenseMonthlySignedCents = 0;

  const computeMonthlyAvgMagnitude = (cat: BudgetCategoryInput, acc: FlowAcc | undefined): number => {
    if (acc === undefined) return 0;
    const raw =
      cat.budget_group === 'income'
        ? Math.max(0, Math.round(acc.signedCents / monthCount))
        : Math.max(0, Math.round(-acc.signedCents / monthCount));
    return roundStatisticalLimitCents(raw, roundToWholeUnit);
  };

  for (const root of roots) {
    const children = childrenByParent.get(root.id) ?? [];
    const rootDirectLimit = computeMonthlyAvgMagnitude(root, directAccByCat.get(root.id));
    const childProposals: StatisticalBudgetProposal[] = [];

    for (const child of children) {
      const childLimit = computeMonthlyAvgMagnitude(child, directAccByCat.get(child.id));
      if (childLimit > 0) {
        const isIncome = child.budget_group === 'income';
        childProposals.push({
          category_id: child.id,
          parent_id: root.id,
          category_name: child.name,
          budget_group: child.budget_group,
          is_income: isIncome,
          is_subcap: rootDirectLimit > 0,
          monthly_limit_cents: childLimit,
          signed_monthly_cents: isIncome ? childLimit : -childLimit,
        });
      }
    }

    if (childProposals.length === 0) {
      if (rootDirectLimit > 0) {
        const isIncome = root.budget_group === 'income';
        proposals.push({
          category_id: root.id,
          parent_id: null,
          category_name: root.name,
          budget_group: root.budget_group,
          is_income: isIncome,
          is_subcap: false,
          monthly_limit_cents: rootDirectLimit,
          signed_monthly_cents: isIncome ? rootDirectLimit : -rootDirectLimit,
        });
        if (isIncome) proposedIncomeMonthlyCents += rootDirectLimit;
        else proposedExpenseMonthlySignedCents -= rootDirectLimit;
      }
      continue;
    }

    if (rootDirectLimit > 0) {
      const subSum = childProposals.reduce((sum, item) => sum + item.monthly_limit_cents, 0);
      const totalRootLimit = rootDirectLimit + subSum;
      const isIncome = root.budget_group === 'income';
      proposals.push({
        category_id: root.id,
        parent_id: null,
        category_name: root.name,
        budget_group: root.budget_group,
        is_income: isIncome,
        is_subcap: false,
        monthly_limit_cents: totalRootLimit,
        signed_monthly_cents: isIncome ? totalRootLimit : -totalRootLimit,
      });
      if (isIncome) proposedIncomeMonthlyCents += totalRootLimit;
      else proposedExpenseMonthlySignedCents -= totalRootLimit;
      proposals.push(...childProposals);
    } else {
      for (const childProp of childProposals) {
        proposals.push(childProp);
        if (childProp.is_income) proposedIncomeMonthlyCents += childProp.monthly_limit_cents;
        else proposedExpenseMonthlySignedCents -= childProp.monthly_limit_cents;
      }
    }
  }

  return {
    display_currency: displayCurrency,
    history_window: historyWindow,
    history_months_used: historyMonthsUsed,
    excluded_internal_transfer_tx_count: excludedInternalTransferTxCount,
    proposals,
    proposed_income_monthly_cents: proposedIncomeMonthlyCents,
    proposed_expense_monthly_signed_cents: proposedExpenseMonthlySignedCents,
    proposed_net_savings_monthly_cents:
      proposedIncomeMonthlyCents + proposedExpenseMonthlySignedCents,
  };
}

/**
 * Computes the complete interactive category + subcategory budget table for any
 * Month, Year, or Custom period using signed `+` incomes / `-` expenses.
 */
export function computeBudgetTable(input: ComputeBudgetTableInput): BudgetTableSnapshot {
  const scope = parseBudgetScope(input.scope ?? 'all_eur');
  const displayCurrency = resolveDisplayCurrency(scope, input.accounts);
  const historyWindow = input.historyWindow ?? 6;
  const period = resolveBudgetTablePeriod({
    mode: input.mode,
    month: input.month,
    year: input.year,
    customStartDate: input.customStartDate,
    customEndDate: input.customEndDate,
  });

  const activeCategories = input.categories.filter(
    (c) =>
      (c.deleted_at === null || c.deleted_at === undefined) &&
      c.budget_group !== 'transfer',
  );
  const categoryById = new Map(activeCategories.map((c) => [c.id, c]));

  const activeConfigs = input.configs.filter(
    (cfg) =>
      cfg.is_active &&
      cfg.currency === displayCurrency &&
      (cfg.deleted_at === null || cfg.deleted_at === undefined) &&
      categoryById.has(cfg.category_id),
  );
  const configByCategoryId = new Map(activeConfigs.map((cfg) => [cfg.category_id, cfg]));

  const monthPlanForRef =
    period.mode === 'month'
      ? computeBudgetPlanForMonth({
          month: period.referenceMonth,
          scope,
          categories: activeCategories,
          configs: activeConfigs,
          overrides: input.overrides,
          transactions: input.transactions,
          accounts: input.accounts,
        })
      : null;
  const planItemByCatId = new Map<string, BudgetPlanItem>();
  if (monthPlanForRef !== null) {
    for (const item of monthPlanForRef.items) {
      planItemByCatId.set(item.category_id, item);
    }
  }

  const overrideByConfigMonth = new Map<string, BudgetMonthlyOverride>();
  for (const ov of input.overrides) {
    if (ov.deleted_at !== null && ov.deleted_at !== undefined) continue;
    overrideByConfigMonth.set(`${ov.budget_config_id}|${ov.budget_month}`, ov);
  }

  const { eligibleTransactions, excludedInternalTransferTxCount } = filterTransactionsByScope(
    input.transactions,
    scope,
    input.accounts,
    categoryById,
  );

  const historyMonthsUsed = selectHistoryMonths(
    eligibleTransactions,
    period.referenceMonth,
    historyWindow,
  );
  const historyMonthSet = new Set(historyMonthsUsed);
  const historyMonthCount = Math.max(1, historyMonthsUsed.length);

  const directPeriodByCat = new Map<string, number>();
  const directHistoryByCat = new Map<string, number>();

  for (const tx of eligibleTransactions) {
    const signedCents = displayCurrency === 'USD' ? tx.amount_cents : tx.amount_eur_cents;
    if (signedCents === 0) continue;

    const bucket = getTxCategoryBucket(tx, categoryById);
    const catId = bucket.directCategoryId;
    if (catId === null) continue;

    if (tx.booking_date >= period.startDate && tx.booking_date <= period.endDate) {
      directPeriodByCat.set(catId, (directPeriodByCat.get(catId) ?? 0) + signedCents);
    }
    const ym = tx.booking_date.slice(0, 7);
    if (historyMonthSet.has(ym)) {
      directHistoryByCat.set(catId, (directHistoryByCat.get(catId) ?? 0) + signedCents);
    }
  }

  const { roots, childrenByParent } = sortCategoriesForTable(activeCategories);
  const rows: BudgetTableRow[] = [];

  let totalIncomeAllocatedCents = 0;
  let totalIncomeActualCents = 0;
  let totalIncomeHistoricalCents = 0;
  let totalExpenseAllocatedSignedCents = 0;
  let totalExpenseActualSignedCents = 0;
  let totalExpenseHistoricalSignedCents = 0;
  let unbudgetedExpenseActualSignedCents = 0;

  const computeAllocatedForCategory = (
    cat: BudgetCategoryInput,
    cfg: BudgetConfig | undefined,
  ): {
    readonly monthlySigned: number;
    readonly periodSigned: number;
    readonly hasOverride: boolean;
    readonly planItem: BudgetPlanItem | null;
  } => {
    const isIncome = cat.budget_group === 'income';
    const sign = isIncome ? 1 : -1;
    if (cfg === undefined) {
      return { monthlySigned: 0, periodSigned: 0, hasOverride: false, planItem: null };
    }

    const planItem = planItemByCatId.get(cat.id) ?? null;
    if (period.mode === 'month' && planItem !== null) {
      const periodCapacity = Math.max(0, planItem.effective_limit_cents + planItem.carried_rollover_cents);
      return {
        monthlySigned: sign * cfg.monthly_limit_cents,
        periodSigned: sign * periodCapacity,
        hasOverride: planItem.override_limit_cents !== null || planItem.rollover_adjustment_cents !== 0,
        planItem,
      };
    }

    if (period.mode === 'year') {
      let annualMag = 0;
      let hasOverride = false;
      for (const ym of period.monthsInRange) {
        const ov = overrideByConfigMonth.get(`${cfg.id}|${ym}`);
        if (ov !== undefined && (ov.override_limit_cents !== null || ov.rollover_adjustment_cents !== 0)) {
          hasOverride = true;
        }
        annualMag += ov?.override_limit_cents ?? cfg.monthly_limit_cents;
      }
      return {
        monthlySigned: sign * cfg.monthly_limit_cents,
        periodSigned: sign * annualMag,
        hasOverride,
        planItem: null,
      };
    }

    const scaledMag = scaleMonthlyCentsToPeriod(cfg.monthly_limit_cents, period.monthMultiplier);
    return {
      monthlySigned: sign * cfg.monthly_limit_cents,
      periodSigned: sign * scaledMag,
      hasOverride: false,
      planItem: null,
    };
  };

  const evaluateStatus = (
    isIncome: boolean,
    allocatedSigned: number,
    actualSigned: number,
  ): {
    readonly varianceSigned: number;
    readonly overrunCents: number;
    readonly usagePercent: number;
    readonly status: BudgetTableOverrunStatus;
  } => {
    const varianceSigned = actualSigned - allocatedSigned;
    if (isIncome) {
      const target = allocatedSigned;
      const usagePercent =
        target > 0 ? Math.round((Math.max(0, actualSigned) * 1000) / target) / 10 : 0;
      if (target === 0) {
        return {
          varianceSigned,
          overrunCents: 0,
          usagePercent: 0,
          status: actualSigned > 0 ? 'ok' : 'neutral',
        };
      }
      if (actualSigned >= target) {
        return { varianceSigned, overrunCents: 0, usagePercent, status: 'ok' };
      }
      return {
        varianceSigned,
        overrunCents: target - actualSigned,
        usagePercent,
        status: 'shortfall',
      };
    }

    // Expense (or savings outflow) convention: allocated <= 0, actual <= 0 (or > 0 if net refund)
    const limitAbs = Math.abs(allocatedSigned);
    const spentAbs = actualSigned < 0 ? Math.abs(actualSigned) : 0;
    if (limitAbs === 0) {
      return {
        varianceSigned,
        overrunCents: spentAbs,
        usagePercent: 0,
        status: spentAbs > 0 ? 'unbudgeted' : 'neutral',
      };
    }
    const usagePercent = Math.round((spentAbs * 1000) / limitAbs) / 10;
    const overrunCents = spentAbs > limitAbs ? spentAbs - limitAbs : 0;
    if (spentAbs > limitAbs) {
      return { varianceSigned, overrunCents, usagePercent, status: 'exceeded' };
    }
    if (spentAbs * 100 >= limitAbs * 80) {
      return { varianceSigned, overrunCents: 0, usagePercent, status: 'warning' };
    }
    return { varianceSigned, overrunCents: 0, usagePercent, status: 'ok' };
  };

  for (const root of roots) {
    const children = childrenByParent.get(root.id) ?? [];
    const rootConfig = configByCategoryId.get(root.id);
    const isRootIncome = root.budget_group === 'income';
    const rootAlloc = computeAllocatedForCategory(root, rootConfig);

    const directActualRoot = directPeriodByCat.get(root.id) ?? 0;
    const directHistRootMonthly = Math.round(
      (directHistoryByCat.get(root.id) ?? 0) / historyMonthCount,
    );

    let childrenActualSum = 0;
    let childrenHistMonthlySum = 0;
    let subcapsMonthlyAbsSum = 0;

    const childRows: BudgetTableRow[] = [];
    for (const child of children) {
      const childConfig = configByCategoryId.get(child.id);
      const isChildIncome = child.budget_group === 'income';
      const childAlloc = computeAllocatedForCategory(child, childConfig);
      const childActual = directPeriodByCat.get(child.id) ?? 0;
      const childHistMonthly = Math.round(
        (directHistoryByCat.get(child.id) ?? 0) / historyMonthCount,
      );
      const childHistPeriod = scaleMonthlyCentsToPeriod(
        childHistMonthly,
        period.monthMultiplier,
      );

      childrenActualSum += childActual;
      childrenHistMonthlySum += childHistMonthly;
      if (childConfig !== undefined) {
        subcapsMonthlyAbsSum += Math.abs(childAlloc.monthlySigned);
      }

      const isSubcapUnderBudgetedParent = rootConfig !== undefined;
      const childEval = evaluateStatus(isChildIncome, childAlloc.periodSigned, childActual);

      childRows.push({
        category_id: child.id,
        parent_id: root.id,
        category_name: child.name,
        budget_group: child.budget_group,
        level: 1,
        is_income: isChildIncome,
        is_subcap_under_budgeted_parent: isSubcapUnderBudgetedParent,
        has_children: false,
        has_config: childConfig !== undefined,
        config_id: childConfig?.id ?? null,
        rollover_enabled: childConfig?.rollover_enabled ?? false,
        period_override_applied: childAlloc.hasOverride,
        monthly_allocated_signed_cents: childAlloc.monthlySigned,
        direct_monthly_allocated_signed_cents: childAlloc.monthlySigned,
        period_allocated_signed_cents: childAlloc.periodSigned,
        period_actual_signed_cents: childActual,
        period_variance_signed_cents: childEval.varianceSigned,
        overrun_cents: childEval.overrunCents,
        usage_percent: childEval.usagePercent,
        status: childEval.status,
        historical_monthly_signed_cents: childHistMonthly,
        historical_period_signed_cents: childHistPeriod,
        direct_historical_monthly_signed_cents: childHistMonthly,
        subcaps_exceed_parent_warning: false,
        plan_item: childAlloc.planItem,
      });

      if (!isSubcapUnderBudgetedParent) {
        if (isChildIncome) {
          totalIncomeAllocatedCents += childAlloc.periodSigned;
        } else {
          totalExpenseAllocatedSignedCents += childAlloc.periodSigned;
          if (childConfig === undefined && childActual < 0) {
            unbudgetedExpenseActualSignedCents += childActual;
          }
        }
      }
    }

    const rollupActualRoot = directActualRoot + childrenActualSum;
    const rollupHistRootMonthly = directHistRootMonthly + childrenHistMonthlySum;
    const rollupHistRootPeriod = scaleMonthlyCentsToPeriod(
      rollupHistRootMonthly,
      period.monthMultiplier,
    );

    const effectiveParentAllocatedSigned =
      rootConfig !== undefined
        ? rootAlloc.periodSigned
        : childRows.reduce((sum, r) => sum + r.period_allocated_signed_cents, 0);
    const effectiveParentMonthlySigned =
      rootConfig !== undefined
        ? rootAlloc.monthlySigned
        : childRows.reduce((sum, r) => sum + r.monthly_allocated_signed_cents, 0);

    const rootEval = evaluateStatus(
      isRootIncome,
      effectiveParentAllocatedSigned,
      rollupActualRoot,
    );

    const subcapsExceedParentWarning =
      rootAlloc.planItem?.subcaps_exceed_parent_warning ??
      (rootConfig !== undefined && subcapsMonthlyAbsSum > Math.abs(rootAlloc.monthlySigned));

    rows.push({
      category_id: root.id,
      parent_id: null,
      category_name: root.name,
      budget_group: root.budget_group,
      level: 0,
      is_income: isRootIncome,
      is_subcap_under_budgeted_parent: false,
      has_children: children.length > 0,
      has_config: rootConfig !== undefined,
      config_id: rootConfig?.id ?? null,
      rollover_enabled: rootConfig?.rollover_enabled ?? false,
      period_override_applied: rootAlloc.hasOverride,
      monthly_allocated_signed_cents: effectiveParentMonthlySigned,
      direct_monthly_allocated_signed_cents: rootAlloc.monthlySigned,
      period_allocated_signed_cents: effectiveParentAllocatedSigned,
      period_actual_signed_cents: rollupActualRoot,
      period_variance_signed_cents: rootEval.varianceSigned,
      overrun_cents: rootEval.overrunCents,
      usage_percent: rootEval.usagePercent,
      status: rootEval.status,
      historical_monthly_signed_cents: rollupHistRootMonthly,
      historical_period_signed_cents: rollupHistRootPeriod,
      direct_historical_monthly_signed_cents: directHistRootMonthly,
      subcaps_exceed_parent_warning: subcapsExceedParentWarning,
      plan_item: rootAlloc.planItem,
    });
    rows.push(...childRows);

    if (isRootIncome) {
      if (rootConfig !== undefined) {
        totalIncomeAllocatedCents += rootAlloc.periodSigned;
      }
      totalIncomeActualCents += rollupActualRoot;
      totalIncomeHistoricalCents += rollupHistRootPeriod;
    } else {
      if (rootConfig !== undefined) {
        totalExpenseAllocatedSignedCents += rootAlloc.periodSigned;
      } else if (directActualRoot < 0) {
        unbudgetedExpenseActualSignedCents += directActualRoot;
      }
      totalExpenseActualSignedCents += rollupActualRoot;
      totalExpenseHistoricalSignedCents += rollupHistRootPeriod;
    }
  }

  return {
    summary: {
      display_currency: displayCurrency,
      scope,
      period,
      history_window: historyWindow,
      history_months_used: historyMonthsUsed,
      excluded_internal_transfer_tx_count: excludedInternalTransferTxCount,
      total_income_allocated_cents: totalIncomeAllocatedCents,
      total_income_actual_cents: totalIncomeActualCents,
      total_income_historical_cents: totalIncomeHistoricalCents,
      total_expense_allocated_signed_cents: totalExpenseAllocatedSignedCents,
      total_expense_actual_signed_cents: totalExpenseActualSignedCents,
      total_expense_historical_signed_cents: totalExpenseHistoricalSignedCents,
      unbudgeted_expense_actual_signed_cents: unbudgetedExpenseActualSignedCents,
      planned_net_savings_cents: totalIncomeAllocatedCents + totalExpenseAllocatedSignedCents,
      actual_net_savings_cents: totalIncomeActualCents + totalExpenseActualSignedCents,
      historical_net_savings_cents:
        totalIncomeHistoricalCents + totalExpenseHistoricalSignedCents,
    },
    rows,
  };
}
