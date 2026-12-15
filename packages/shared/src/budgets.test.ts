import { describe, expect, it } from 'vitest';
import {
  BudgetAlertStatusSchema,
  BudgetConfigSchema,
  BudgetMonthSchema,
  BudgetMonthlyOverrideSchema,
  CLAIRFLUX_BUILD_VERSION,
  DeltaSyncResponseSchema,
  MergeAccountsBodySchema,
  ResolvePendingAccountApprovalBodySchema,
  UpsertBudgetConfigBodySchema,
  UpsertBudgetOverrideBodySchema,
  addMonthsToBudgetMonth,
  buildBudgetAlertsForMonth,
  compareBudgetMonths,
  computeBudgetPlanForMonth,
  computeBudgetYearPlan,
  computeMonthProgressPercent,
  computeSavingsGoalProrataCents,
  diffCalendarDaysInclusive,
  enumerateBudgetMonths,
  type BudgetAccountScopeInput,
  type BudgetCategoryInput,
  type BudgetConfig,
  type BudgetMonthlyOverride,
  type BudgetTransactionInput,
} from './index.js';

const ISO_NOW = '2026-11-29T12:00:00.000Z';

const CAT_INCOME = 'c1000000-0000-4000-8000-000000000001';
const CAT_HOUSING = 'c1000000-0000-4000-8000-000000000010';
const CAT_ALIM = 'c1000000-0000-4000-8000-000000000040';
const SUB_COURSES = 'c1000000-0000-4000-8000-000000000041';
const SUB_RESTAU = 'c1000000-0000-4000-8000-000000000042';
const CAT_HOLIDAYS = 'c1000000-0000-4000-8000-000000000080';
const CAT_SHOPPING = 'c1000000-0000-4000-8000-000000000060';
const SUB_PHARMA = 'c1000000-0000-4000-8000-000000000062';

const ACC_BOURSO = '11111111-1111-4111-8111-111111111111';
const ACC_REV_USD = '22222222-2222-4222-8222-222222222222';

const SAMPLE_CATEGORIES: readonly BudgetCategoryInput[] = [
  { id: CAT_INCOME, parent_id: null, name: 'Revenus', budget_group: 'income', sort_order: 10 },
  { id: CAT_HOUSING, parent_id: null, name: 'Logement', budget_group: 'fixed', sort_order: 20 },
  { id: CAT_ALIM, parent_id: null, name: 'Alimentation', budget_group: 'variable', sort_order: 50 },
  { id: SUB_COURSES, parent_id: CAT_ALIM, name: 'Courses', budget_group: 'variable', sort_order: 51 },
  { id: SUB_RESTAU, parent_id: CAT_ALIM, name: 'Restaurants', budget_group: 'variable', sort_order: 52 },
  { id: CAT_SHOPPING, parent_id: null, name: 'Vie quotidienne', budget_group: 'variable', sort_order: 70 },
  { id: SUB_PHARMA, parent_id: CAT_SHOPPING, name: 'Pharmacie', budget_group: 'variable', sort_order: 72 },
  { id: CAT_HOLIDAYS, parent_id: null, name: 'Voyages', budget_group: 'non_monthly', sort_order: 90 },
];

const SAMPLE_ACCOUNTS: readonly BudgetAccountScopeInput[] = [
  { id: ACC_BOURSO, bank: 'boursobank', currency: 'EUR' },
  { id: ACC_REV_USD, bank: 'revolut', currency: 'USD' },
];

function makeConfig(
  overrides: Partial<BudgetConfig> & { readonly id: string; readonly category_id: string },
): BudgetConfig {
  const { id, category_id, ...rest } = overrides;
  return BudgetConfigSchema.parse({
    id,
    category_id,
    monthly_limit_cents: 50000,
    currency: 'EUR',
    rollover_enabled: false,
    rollover_start_month: null,
    rollover_cap_cents: null,
    is_active: true,
    revision: 1,
    created_at: ISO_NOW,
    updated_at: ISO_NOW,
    ...rest,
  });
}

function makeOverride(
  overrides: Partial<BudgetMonthlyOverride> & {
    readonly id: string;
    readonly budget_config_id: string;
    readonly category_id: string;
    readonly budget_month: string;
  },
): BudgetMonthlyOverride {
  const { id, budget_config_id, category_id, budget_month, ...rest } = overrides;
  return BudgetMonthlyOverrideSchema.parse({
    id,
    budget_config_id,
    category_id,
    budget_month,
    override_limit_cents: null,
    rollover_adjustment_cents: 0,
    note: null,
    revision: 2,
    updated_at: ISO_NOW,
    ...rest,
  });
}

function makeTx(
  overrides: Partial<BudgetTransactionInput> & {
    readonly id: string;
    readonly booking_date: string;
    readonly amount_eur_cents: number;
  },
): BudgetTransactionInput {
  const { id, booking_date, amount_eur_cents, ...rest } = overrides;
  return {
    id,
    account_id: ACC_BOURSO,
    bank: 'boursobank',
    booking_date,
    amount_cents: amount_eur_cents,
    currency: 'EUR',
    amount_eur_cents,
    category_id: CAT_ALIM,
    subcategory_id: null,
    is_internal_transfer: false,
    deleted_at: null,
    ...rest,
  };
}

describe('Budget schemas & month utilities', () => {
  it('validates build version format, Zod contracts, and DeltaSyncResponseSchema backward compatibility', () => {
    expect(CLAIRFLUX_BUILD_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-build\.\d+)?$/);
    expect(BudgetMonthSchema.safeParse('2026-11').success).toBe(true);
    expect(BudgetMonthSchema.safeParse('2026-13').success).toBe(false);
    expect(BudgetAlertStatusSchema.options).toEqual(['ok', 'warning', 'exceeded']);

    expect(
      UpsertBudgetConfigBodySchema.safeParse({
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: true,
      }).success,
    ).toBe(false);

    expect(
      UpsertBudgetConfigBodySchema.safeParse({
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: true,
        rollover_start_month: '2026-09',
        rollover_cap_cents: 20000,
      }).success,
    ).toBe(true);

    expect(
      UpsertBudgetOverrideBodySchema.parse({
        override_limit_cents: 0,
        rollover_adjustment_cents: -2500,
        note: 'Reset décembre',
      }),
    ).toEqual({
      override_limit_cents: 0,
      rollover_adjustment_cents: -2500,
      note: 'Reset décembre',
    });

    const cfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000001',
      category_id: CAT_ALIM,
    });
    const ov = makeOverride({
      id: 'b2000000-0000-4000-8000-000000000001',
      budget_config_id: cfg.id,
      category_id: CAT_ALIM,
      budget_month: '2026-11',
      override_limit_cents: 65000,
    });

    expect(
      DeltaSyncResponseSchema.safeParse({
        since_revision: 0,
        batch_end_revision: 5,
        latest_revision: 5,
        has_more: false,
        full_resync_required: false,
        server_time: ISO_NOW,
        accounts: { upserted: [], deleted_ids: [] },
        transactions: { upserted: [], deleted_ids: [] },
        transaction_notes: { upserted: [], deleted_transaction_ids: [] },
        categorization_rules: { upserted: [], deleted_ids: [] },
        budget_configs: { upserted: [cfg], deleted_ids: [] },
        budget_monthly_overrides: { upserted: [ov], deleted_ids: [] },
        drive_sync_status: { last_run: null, files: [] },
        aggregates_snapshot: null,
      }).success,
    ).toBe(true);
  });

  it('compares, shifts, and enumerates YYYY-MM budget months across year boundaries', () => {
    expect(compareBudgetMonths('2026-09', '2026-11')).toBe(-1);
    expect(compareBudgetMonths('2026-11', '2026-11')).toBe(0);
    expect(compareBudgetMonths('2027-01', '2026-12')).toBe(1);
    expect(addMonthsToBudgetMonth('2026-11', 2)).toBe('2027-01');
    expect(addMonthsToBudgetMonth('2026-01', -1)).toBe('2025-12');
    expect(enumerateBudgetMonths('2026-10', '2027-01')).toEqual([
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
    ]);
    expect(enumerateBudgetMonths('2026-12', '2026-10')).toEqual([]);
    expect(enumerateBudgetMonths('0100-01', '0100-03')).toEqual([
      '0100-01',
      '0100-02',
      '0100-03',
    ]);
  });

  it('bounds rollover calculation to MAX_ROLLOVER_MONTHS (120) and rollover_breakdown to 24 months', () => {
    const cfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000099',
      category_id: CAT_HOLIDAYS,
      monthly_limit_cents: 1000,
      rollover_enabled: true,
      rollover_start_month: '2010-01',
    });

    const plan = computeBudgetPlanForMonth({
      month: '2026-11',
      categories: SAMPLE_CATEGORIES,
      configs: [cfg],
      overrides: [],
      transactions: [],
    });
    const item = plan.items[0]!;
    // 120-month window: 119 prior months * 1000 = 119000 carried, 120000 available
    expect(item.carried_rollover_cents).toBe(119000);
    expect(item.available_cents).toBe(120000);
    expect(item.rollover_breakdown).toHaveLength(24);
    expect(item.rollover_breakdown[0]?.month).toBe('2024-12');
    expect(item.rollover_breakdown[23]?.month).toBe('2026-11');
  });
});

describe('computeBudgetPlanForMonth — multi-month rollover, caps, deficits & overrides', () => {
  it('computes 3-month cumulative rollover with positive cap, full negative deficit carry, signed adjustment, and zero override', () => {
    const holidaysCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000001',
      category_id: CAT_HOLIDAYS,
      monthly_limit_cents: 30000,
      rollover_enabled: true,
      rollover_start_month: '2026-09',
      rollover_cap_cents: 20000,
    });

    const overrides: readonly BudgetMonthlyOverride[] = [
      // Oct: signed manual adjustment +2500
      makeOverride({
        id: 'b2000000-0000-4000-8000-000000000001',
        budget_config_id: holidaysCfg.id,
        category_id: CAT_HOLIDAYS,
        budget_month: '2026-10',
        rollover_adjustment_cents: 2500,
        note: 'Prime vacances',
      }),
      // Dec: punctual override limit set to 0 cents
      makeOverride({
        id: 'b2000000-0000-4000-8000-000000000002',
        budget_config_id: holidaysCfg.id,
        category_id: CAT_HOLIDAYS,
        budget_month: '2026-12',
        override_limit_cents: 0,
        note: 'Gel décembre',
      }),
    ];

    // Sep: limit 30000, spent 5000 -> available = 25000 -> capped at 20000 for Oct
    // Oct: limit 30000, baseCarry = 20000, adj = +2500 -> carried = 22500, spent = 60000 -> available = -7500 (deficit)
    // Nov: limit 30000, baseCarry = -7500 (deficit carried in full), carried = -7500, spent = 10000 -> available = 12500
    // Dec: limit 0, baseCarry = 12500, spent = 12500 -> available = 0
    const txs: readonly BudgetTransactionInput[] = [
      makeTx({ id: 't1', booking_date: '2026-09-10', amount_eur_cents: -5000, category_id: CAT_HOLIDAYS }),
      makeTx({ id: 't2', booking_date: '2026-10-15', amount_eur_cents: -60000, category_id: CAT_HOLIDAYS }),
      makeTx({ id: 't3', booking_date: '2026-11-12', amount_eur_cents: -10000, category_id: CAT_HOLIDAYS }),
      makeTx({ id: 't4', booking_date: '2026-12-05', amount_eur_cents: -12500, category_id: CAT_HOLIDAYS }),
    ];

    const novPlan = computeBudgetPlanForMonth({
      month: '2026-11',
      categories: SAMPLE_CATEGORIES,
      configs: [holidaysCfg],
      overrides,
      transactions: txs,
    });

    const novItem = novPlan.items[0]!;
    expect(novItem.carried_rollover_cents).toBe(-7500);
    expect(novItem.spent_cents).toBe(10000);
    expect(novItem.available_cents).toBe(12500);
    expect(novItem.alert_status).toBe('ok');
    expect(novItem.rollover_breakdown).toEqual([
      {
        month: '2026-09',
        effective_limit_cents: 30000,
        base_carry_cents: 0,
        rollover_adjustment_cents: 0,
        carried_rollover_cents: 0,
        spent_cents: 5000,
        available_cents: 25000,
      },
      {
        month: '2026-10',
        effective_limit_cents: 30000,
        base_carry_cents: 20000,
        rollover_adjustment_cents: 2500,
        carried_rollover_cents: 22500,
        spent_cents: 60000,
        available_cents: -7500,
      },
      {
        month: '2026-11',
        effective_limit_cents: 30000,
        base_carry_cents: -7500,
        rollover_adjustment_cents: 0,
        carried_rollover_cents: -7500,
        spent_cents: 10000,
        available_cents: 12500,
      },
    ]);

    const decPlan = computeBudgetPlanForMonth({
      month: '2026-12',
      categories: SAMPLE_CATEGORIES,
      configs: [holidaysCfg],
      overrides,
      transactions: txs,
    });
    const decItem = decPlan.items[0]!;
    expect(decItem.override_limit_cents).toBe(0);
    expect(decItem.effective_limit_cents).toBe(0);
    expect(decItem.carried_rollover_cents).toBe(12500);
    expect(decItem.available_cents).toBe(0);
    expect(decItem.override_note).toBe('Gel décembre');
    expect(decItem.alert_status).toBe('exceeded');
  });

  it('handles zero-limit zero-spend gracefully as ok and zero-limit positive-spend as exceeded', () => {
    const cfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000002',
      category_id: CAT_ALIM,
      monthly_limit_cents: 40000,
    });
    const zeroOv = makeOverride({
      id: 'b2000000-0000-4000-8000-000000000003',
      budget_config_id: cfg.id,
      category_id: CAT_ALIM,
      budget_month: '2026-11',
      override_limit_cents: 0,
    });

    const emptySpend = computeBudgetPlanForMonth({
      month: '2026-11',
      categories: SAMPLE_CATEGORIES,
      configs: [cfg],
      overrides: [zeroOv],
      transactions: [],
    });
    expect(emptySpend.items[0]?.alert_status).toBe('ok');
    expect(emptySpend.items[0]?.available_cents).toBe(0);

    const overSpend = computeBudgetPlanForMonth({
      month: '2026-11',
      categories: SAMPLE_CATEGORIES,
      configs: [cfg],
      overrides: [zeroOv],
      transactions: [makeTx({ id: 't1', booking_date: '2026-11-05', amount_eur_cents: -500 })],
    });
    expect(overSpend.items[0]?.alert_status).toBe('exceeded');
    expect(overSpend.items[0]?.available_cents).toBe(-500);
  });
});

describe('computeBudgetPlanForMonth — zero double-counting, subcaps, refunds & scopes', () => {
  it('avoids double-counting parent and subcaps and sets subcaps_exceed_parent_warning accurately', () => {
    const parentCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000010',
      category_id: CAT_ALIM,
      monthly_limit_cents: 50000,
    });
    const subCoursesCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000011',
      category_id: SUB_COURSES,
      monthly_limit_cents: 35000,
    });
    const subRestauCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000012',
      category_id: SUB_RESTAU,
      monthly_limit_cents: 20000, // 35000 + 20000 = 55000 > 50000
    });
    // Disjoint subcap WITHOUT budgeted parent (Vie quotidienne -> Pharmacie)
    const disjointSubCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000013',
      category_id: SUB_PHARMA,
      monthly_limit_cents: 10000,
    });

    const txs: readonly BudgetTransactionInput[] = [
      // Income 3000 EUR
      makeTx({
        id: 'inc1',
        booking_date: '2026-11-01',
        amount_eur_cents: 300000,
        category_id: CAT_INCOME,
      }),
      // Direct expense on Alimentation (no subcat): 5000
      makeTx({
        id: 'tx1',
        booking_date: '2026-11-03',
        amount_eur_cents: -5000,
        category_id: CAT_ALIM,
        subcategory_id: null,
      }),
      // Courses: -30000 + 2000 refund = net 28000
      makeTx({
        id: 'tx2',
        booking_date: '2026-11-04',
        amount_eur_cents: -30000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_COURSES,
      }),
      makeTx({
        id: 'tx3',
        booking_date: '2026-11-06',
        amount_eur_cents: 2000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_COURSES,
      }),
      // Restaurants: -12000
      makeTx({
        id: 'tx4',
        booking_date: '2026-11-08',
        amount_eur_cents: -12000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_RESTAU,
      }),
      // Pharmacie (budgeted subcap without parent budget): -8000
      makeTx({
        id: 'tx5',
        booking_date: '2026-11-10',
        amount_eur_cents: -8000,
        category_id: CAT_SHOPPING,
        subcategory_id: SUB_PHARMA,
      }),
      // Direct unbudgeted expense on Vie quotidienne: -4500
      makeTx({
        id: 'tx6',
        booking_date: '2026-11-11',
        amount_eur_cents: -4500,
        category_id: CAT_SHOPPING,
        subcategory_id: null,
      }),
      // Internal transfer: must be excluded
      makeTx({
        id: 'tx7',
        booking_date: '2026-11-12',
        amount_eur_cents: -75000,
        category_id: CAT_ALIM,
        is_internal_transfer: true,
      }),
      // Deleted tx: must be excluded
      makeTx({
        id: 'tx8',
        booking_date: '2026-11-12',
        amount_eur_cents: -99999,
        category_id: CAT_ALIM,
        deleted_at: ISO_NOW,
      }),
      // Big refund exceeding debit on Voyages (unbudgeted) -> clamped to 0
      makeTx({
        id: 'tx9',
        booking_date: '2026-11-14',
        amount_eur_cents: -1000,
        category_id: CAT_HOLIDAYS,
      }),
      makeTx({
        id: 'tx10',
        booking_date: '2026-11-15',
        amount_eur_cents: 3000,
        category_id: CAT_HOLIDAYS,
      }),
    ];

    const plan = computeBudgetPlanForMonth({
      month: '2026-11',
      categories: SAMPLE_CATEGORIES,
      configs: [parentCfg, subCoursesCfg, subRestauCfg, disjointSubCfg],
      overrides: [],
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
    });

    const parentItem = plan.items.find((i) => i.category_id === CAT_ALIM)!;
    const coursesItem = plan.items.find((i) => i.category_id === SUB_COURSES)!;
    const restauItem = plan.items.find((i) => i.category_id === SUB_RESTAU)!;
    const pharmaItem = plan.items.find((i) => i.category_id === SUB_PHARMA)!;

    // Parent spent = 5000 + (30000 - 2000) + 12000 = 45000
    expect(parentItem.spent_cents).toBe(45000);
    expect(parentItem.available_cents).toBe(5000);
    expect(parentItem.usage_percent).toBe(90);
    expect(parentItem.alert_status).toBe('warning');
    expect(parentItem.subcaps_exceed_parent_warning).toBe(true);
    expect(parentItem.is_subcap_under_budgeted_parent).toBe(false);

    expect(coursesItem.spent_cents).toBe(28000);
    expect(coursesItem.is_subcap_under_budgeted_parent).toBe(true);
    expect(coursesItem.alert_status).toBe('warning');

    expect(restauItem.spent_cents).toBe(12000);
    expect(restauItem.is_subcap_under_budgeted_parent).toBe(true);
    expect(restauItem.alert_status).toBe('ok');

    // Disjoint subcap contributes to global & variable group!
    expect(pharmaItem.spent_cents).toBe(8000);
    expect(pharmaItem.is_subcap_under_budgeted_parent).toBe(false);
    expect(pharmaItem.alert_status).toBe('warning');

    // Global totals = Parent (50000, spent 45000) + Disjoint Pharma (10000, spent 8000)
    expect(plan.summary.total_budgeted_cents).toBe(60000);
    expect(plan.summary.total_spent_cents).toBe(53000);
    expect(plan.summary.total_available_cents).toBe(7000);
    expect(plan.summary.unbudgeted_spent_cents).toBe(4500);
    // Income = 300000 only (refunds on Courses & Voyages reduce spent_cents without inflating income!)
    expect(plan.summary.month_income_cents).toBe(300000);
    expect(plan.summary.planned_savings_cents).toBe(240000);
    expect(plan.summary.actual_savings_cents).toBe(300000 - (53000 + 4500));

    const variableGroup = plan.groups.find((g) => g.budget_group === 'variable')!;
    expect(variableGroup.budgeted_cents).toBe(60000);
    expect(variableGroup.spent_cents).toBe(53000);
  });

  it('strictly isolates EUR vs USD budget configs between all_eur and usd_only scopes', () => {
    const eurCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000020',
      category_id: CAT_ALIM,
      monthly_limit_cents: 50000,
      currency: 'EUR',
    });
    const usdCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000021',
      category_id: CAT_SHOPPING,
      monthly_limit_cents: 40000,
      currency: 'USD',
    });

    const txs: readonly BudgetTransactionInput[] = [
      makeTx({
        id: 'eur1',
        account_id: ACC_BOURSO,
        bank: 'boursobank',
        booking_date: '2026-11-05',
        currency: 'EUR',
        amount_cents: -10000,
        amount_eur_cents: -10000,
        category_id: CAT_ALIM,
      }),
      makeTx({
        id: 'usd1',
        account_id: ACC_REV_USD,
        bank: 'revolut',
        booking_date: '2026-11-06',
        currency: 'USD',
        amount_cents: -20000,
        amount_eur_cents: -18490,
        category_id: CAT_ALIM,
      }),
      makeTx({
        id: 'usd2',
        account_id: ACC_REV_USD,
        bank: 'revolut',
        booking_date: '2026-11-07',
        currency: 'USD',
        amount_cents: -15000,
        amount_eur_cents: -13867,
        category_id: CAT_SHOPPING,
      }),
    ];

    const eurPlan = computeBudgetPlanForMonth({
      month: '2026-11',
      scope: 'all_eur',
      categories: SAMPLE_CATEGORIES,
      configs: [eurCfg, usdCfg],
      overrides: [],
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(eurPlan.display_currency).toBe('EUR');
    expect(eurPlan.items.map((i) => i.category_id)).toEqual([CAT_ALIM]);
    expect(eurPlan.items[0]?.spent_cents).toBe(28490);
    expect(eurPlan.summary.total_budgeted_cents).toBe(50000);
    expect(eurPlan.summary.unbudgeted_spent_cents).toBe(13867);

    const usdPlan = computeBudgetPlanForMonth({
      month: '2026-11',
      scope: 'usd_only',
      categories: SAMPLE_CATEGORIES,
      configs: [eurCfg, usdCfg],
      overrides: [],
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(usdPlan.display_currency).toBe('USD');
    expect(usdPlan.items.map((i) => i.category_id)).toEqual([CAT_SHOPPING]);
    expect(usdPlan.items[0]?.spent_cents).toBe(15000);
    expect(usdPlan.summary.total_budgeted_cents).toBe(40000);
    expect(usdPlan.summary.unbudgeted_spent_cents).toBe(20000);

    const revolutPlan = computeBudgetPlanForMonth({
      month: '2026-11',
      scope: 'bank:revolut',
      categories: SAMPLE_CATEGORIES,
      configs: [eurCfg, usdCfg],
      overrides: [],
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(revolutPlan.display_currency).toBe('EUR');
    expect(revolutPlan.items.map((i) => i.category_id)).toEqual([CAT_ALIM]);
    expect(revolutPlan.items[0]?.spent_cents).toBe(18490);
  });
});

describe('computeBudgetYearPlan — 12-month matrix', () => {
  it('produces 12 monthly columns, annual totals, and avoids subcap double-counting', () => {
    const housingCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000030',
      category_id: CAT_HOUSING,
      monthly_limit_cents: 100000,
    });
    const alimCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000031',
      category_id: CAT_ALIM,
      monthly_limit_cents: 40000,
    });
    const coursesSubCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000032',
      category_id: SUB_COURSES,
      monthly_limit_cents: 25000,
    });

    const decOverride = makeOverride({
      id: 'b2000000-0000-4000-8000-000000000030',
      budget_config_id: alimCfg.id,
      category_id: CAT_ALIM,
      budget_month: '2026-12',
      override_limit_cents: 60000,
    });

    const yearPlan = computeBudgetYearPlan({
      year: 2026,
      categories: SAMPLE_CATEGORIES,
      configs: [housingCfg, alimCfg, coursesSubCfg],
      overrides: [decOverride],
      transactions: [
        makeTx({
          id: 'y1',
          booking_date: '2026-03-05',
          amount_eur_cents: -95000,
          category_id: CAT_HOUSING,
        }),
        makeTx({
          id: 'y2',
          booking_date: '2026-12-10',
          amount_eur_cents: -50000,
          category_id: CAT_ALIM,
          subcategory_id: SUB_COURSES,
        }),
      ],
    });

    expect(yearPlan.year).toBe('2026');
    expect(yearPlan.months).toHaveLength(12);
    expect(yearPlan.months[0]).toBe('2026-01');
    expect(yearPlan.months[11]).toBe('2026-12');
    expect(yearPlan.rows).toHaveLength(3);

    const alimRow = yearPlan.rows.find((r) => r.category_id === CAT_ALIM)!;
    expect(alimRow.annual_budgeted_cents).toBe(11 * 40000 + 60000);
    expect(alimRow.annual_spent_cents).toBe(50000);
    expect(alimRow.annual_available_cents).toBe(11 * 40000 + 60000 - 50000);
    expect(alimRow.months[11]?.effective_limit_cents).toBe(60000);

    const coursesRow = yearPlan.rows.find((r) => r.category_id === SUB_COURSES)!;
    expect(coursesRow.is_subcap_under_budgeted_parent).toBe(true);

    // December total budgeted excludes subcap Courses: 100000 + 60000 = 160000
    expect(yearPlan.monthly_totals[11]?.total_budgeted_cents).toBe(160000);
    expect(yearPlan.monthly_totals[11]?.total_spent_cents).toBe(50000);
  });

  it('uses full annual cumulative available when rollover_start_month is after year-12', () => {
    const futureRolloverCfg = makeConfig({
      id: 'b1000000-0000-4000-8000-000000000040',
      category_id: CAT_HOLIDAYS,
      monthly_limit_cents: 10000,
      rollover_enabled: true,
      rollover_start_month: '2027-02',
    });

    const yearPlan = computeBudgetYearPlan({
      year: 2026,
      categories: SAMPLE_CATEGORIES,
      configs: [futureRolloverCfg],
      overrides: [],
      transactions: [
        makeTx({
          id: 'f1',
          booking_date: '2026-06-15',
          amount_eur_cents: -15000,
          category_id: CAT_HOLIDAYS,
        }),
      ],
    });

    const row = yearPlan.rows[0]!;
    expect(row.annual_budgeted_cents).toBe(120000);
    expect(row.annual_spent_cents).toBe(15000);
    expect(row.annual_available_cents).toBe(105000);
  });
});

describe('Lot 1 v1.4.0 — prorata épargne, rythme du mois, alertes & schémas gouvernance', () => {
  it('calcule les jours inclusifs et le prorata exact en centimes sans flottant', () => {
    expect(diffCalendarDaysInclusive('2026-11-01', '2026-11-30')).toBe(30);
    expect(diffCalendarDaysInclusive('2026-11-15', '2026-11-15')).toBe(1);
    expect(diffCalendarDaysInclusive('2026-11-20', '2026-11-10')).toBe(1);

    expect(computeSavingsGoalProrataCents(60000, '2026-11-01', '2026-11-30')).toEqual({
      daysInclusive: 30,
      proratedCents: 60000,
    });
    expect(computeSavingsGoalProrataCents(60000, '2026-11-01', '2026-11-15')).toEqual({
      daysInclusive: 15,
      proratedCents: 30000,
    });
    expect(computeSavingsGoalProrataCents(50000, '2026-12-01', '2026-12-01')).toEqual({
      daysInclusive: 1,
      proratedCents: Math.round(50000 / 30),
    });
  });

  it('calcule computeMonthProgressPercent de manière déterministe selon referenceDate', () => {
    expect(computeMonthProgressPercent(new Date(Date.UTC(2026, 1, 1)))).toBe(4);
    expect(computeMonthProgressPercent(new Date(Date.UTC(2026, 1, 14)))).toBe(50);
    expect(computeMonthProgressPercent(new Date(Date.UTC(2024, 1, 29)))).toBe(100);
    expect(computeMonthProgressPercent(new Date(Date.UTC(2026, 11, 15)))).toBe(48);
  });

  it('construit buildBudgetAlertsForMonth trié par sévérité avec exceptions et rythme du mois', () => {
    const plan = computeBudgetPlanForMonth({
      month: '2026-12',
      categories: SAMPLE_CATEGORIES,
      configs: [
        makeConfig({
          id: 'b1000000-0000-4000-8000-000000000050',
          category_id: CAT_HOUSING,
          monthly_limit_cents: 100000,
        }),
        makeConfig({
          id: 'b1000000-0000-4000-8000-000000000051',
          category_id: CAT_ALIM,
          monthly_limit_cents: 40000,
        }),
        makeConfig({
          id: 'b1000000-0000-4000-8000-000000000052',
          category_id: SUB_COURSES,
          monthly_limit_cents: 25000,
        }),
      ],
      overrides: [
        makeOverride({
          id: 'b2000000-0000-4000-8000-000000000051',
          budget_config_id: 'b1000000-0000-4000-8000-000000000051',
          category_id: CAT_ALIM,
          budget_month: '2026-12',
          override_limit_cents: 30000,
        }),
      ],
      transactions: [
        makeTx({ id: 'a1', booking_date: '2026-12-03', amount_eur_cents: -100000, category_id: CAT_HOUSING }),
        makeTx({ id: 'a2', booking_date: '2026-12-10', amount_eur_cents: -26000, category_id: SUB_COURSES }),
      ],
    });

    const summary = buildBudgetAlertsForMonth({
      monthPlan: plan,
      referenceDate: new Date(Date.UTC(2026, 11, 15)),
    });

    expect(summary.month_progress_percent).toBe(48);
    expect(summary.alerts).toHaveLength(2);
    expect(summary.alerts[0]?.category_id).toBe(CAT_HOUSING);
    expect(summary.alerts[0]?.alert_status).toBe('exceeded');
    expect(summary.alerts[1]?.category_id).toBe(CAT_ALIM);
    expect(summary.alerts[1]?.limit_cents).toBe(30000);
    expect(summary.alerts[1]?.alert_status).toBe('warning');
  });

  it('valide MergeAccountsBodySchema et ResolvePendingAccountApprovalBodySchema', () => {
    const targetId = '11111111-1111-4111-8111-111111111111';
    const srcId = '22222222-2222-4222-8222-222222222222';

    expect(
      MergeAccountsBodySchema.safeParse({
        target_account_id: targetId,
        source_account_ids: [srcId],
      }).success,
    ).toBe(true);

    expect(
      MergeAccountsBodySchema.safeParse({
        target_account_id: targetId,
        source_account_ids: [targetId],
      }).success,
    ).toBe(false);

    expect(
      ResolvePendingAccountApprovalBodySchema.safeParse({
        action: 'merge_existing',
        target_account_id: targetId,
      }).success,
    ).toBe(true);
    expect(
      ResolvePendingAccountApprovalBodySchema.safeParse({
        action: 'create_new',
        nickname: 'Revolut Epargne',
        account_type: 'epargne',
      }).success,
    ).toBe(true);
    expect(
      ResolvePendingAccountApprovalBodySchema.safeParse({
        action: 'reject',
      }).success,
    ).toBe(true);
  });
});
