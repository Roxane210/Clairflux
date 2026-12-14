import { describe, expect, it } from 'vitest';
import {
  BudgetConfigSchema,
  BulkUpsertBudgetConfigsBodySchema,
  buildStatisticalBudgetProposals,
  computeBudgetTable,
  parseSignedBudgetInput,
  resolveBudgetTablePeriod,
  type BudgetAccountScopeInput,
  type BudgetCategoryInput,
  type BudgetConfig,
  type BudgetTransactionInput,
} from './index.js';

const ISO_NOW = '2026-11-30T12:00:00.000Z';

const ACC_BOURSO = '11111111-1111-4111-8111-111111111111';
const ACC_REVOLUT = '22222222-2222-4222-8222-222222222222';

const CAT_INCOME = 'c1000000-0000-4000-8000-000000000001';
const SUB_SALARY = 'c1000000-0000-4000-8000-000000000002';
const CAT_HOUSING = 'c1000000-0000-4000-8000-000000000010';
const CAT_ALIM = 'c1000000-0000-4000-8000-000000000040';
const SUB_COURSES = 'c1000000-0000-4000-8000-000000000041';
const SUB_RESTAU = 'c1000000-0000-4000-8000-000000000042';
const CAT_TRANSFER = 'c1000000-0000-4000-8000-000000000090';

const CATEGORIES: readonly BudgetCategoryInput[] = [
  { id: CAT_INCOME, parent_id: null, name: 'Revenus', budget_group: 'income', sort_order: 10 },
  { id: SUB_SALARY, parent_id: CAT_INCOME, name: 'Salaire', budget_group: 'income', sort_order: 11 },
  { id: CAT_HOUSING, parent_id: null, name: 'Logement', budget_group: 'fixed', sort_order: 20 },
  { id: CAT_ALIM, parent_id: null, name: 'Alimentation', budget_group: 'variable', sort_order: 50 },
  { id: SUB_COURSES, parent_id: CAT_ALIM, name: 'Courses', budget_group: 'variable', sort_order: 51 },
  { id: SUB_RESTAU, parent_id: CAT_ALIM, name: 'Restaurants', budget_group: 'variable', sort_order: 52 },
  { id: CAT_TRANSFER, parent_id: null, name: 'Virements internes', budget_group: 'transfer', sort_order: 99 },
];

const ACCOUNTS: readonly BudgetAccountScopeInput[] = [
  { id: ACC_BOURSO, bank: 'boursobank', currency: 'EUR' },
  { id: ACC_REVOLUT, bank: 'revolut', currency: 'EUR' },
];

function makeConfig(
  categoryId: string,
  monthlyLimitCents: number,
  idSuffix = '01',
): BudgetConfig {
  return BudgetConfigSchema.parse({
    id: `b1000000-0000-4000-8000-0000000000${idSuffix}`,
    category_id: categoryId,
    monthly_limit_cents: monthlyLimitCents,
    currency: 'EUR',
    rollover_enabled: false,
    rollover_start_month: null,
    rollover_cap_cents: null,
    is_active: true,
    revision: 1,
    created_at: ISO_NOW,
    updated_at: ISO_NOW,
  });
}

function makeTx(
  idSuffix: string,
  bookingDate: string,
  amountEurCents: number,
  options: {
    readonly accountId?: string | undefined;
    readonly categoryId?: string | null | undefined;
    readonly subcategoryId?: string | null | undefined;
    readonly isInternalTransfer?: boolean | undefined;
  } = {},
): BudgetTransactionInput {
  return {
    id: `t1000000-0000-4000-8000-000000000${idSuffix}`,
    account_id: options.accountId ?? ACC_BOURSO,
    bank: (options.accountId ?? ACC_BOURSO) === ACC_REVOLUT ? 'revolut' : 'boursobank',
    booking_date: bookingDate,
    amount_cents: amountEurCents,
    currency: 'EUR',
    amount_eur_cents: amountEurCents,
    category_id: options.categoryId ?? CAT_ALIM,
    subcategory_id: options.subcategoryId ?? null,
    is_internal_transfer: options.isInternalTransfer ?? false,
    deleted_at: null,
  };
}

describe('Lot 4 — Moteur statistique, périodes (mois/année/custom) et tableau budgétaire +/-', () => {
  it('résout correctement les périodes Mois, Année et Custom (calendar months vs jours)', () => {
    const monthPeriod = resolveBudgetTablePeriod({
      mode: 'month',
      month: '2026-11',
      year: '2026',
    });
    expect(monthPeriod.startDate).toBe('2026-11-01');
    expect(monthPeriod.endDate).toBe('2026-11-30');
    expect(monthPeriod.monthMultiplier).toBe(1);

    const yearPeriod = resolveBudgetTablePeriod({
      mode: 'year',
      month: '2026-11',
      year: '2026',
    });
    expect(yearPeriod.startDate).toBe('2026-01-01');
    expect(yearPeriod.endDate).toBe('2026-12-31');
    expect(yearPeriod.monthMultiplier).toBe(12);
    expect(yearPeriod.monthsInRange).toHaveLength(12);

    const quarterCustom = resolveBudgetTablePeriod({
      mode: 'custom',
      month: '2026-11',
      year: '2026',
      customStartDate: '2026-09-01',
      customEndDate: '2026-11-30',
    });
    expect(quarterCustom.monthMultiplier).toBe(3);
    expect(quarterCustom.monthsInRange).toEqual(['2026-09', '2026-10', '2026-11']);

    const halfCustom = resolveBudgetTablePeriod({
      mode: 'custom',
      month: '2026-11',
      year: '2026',
      customStartDate: '2026-11-01',
      customEndDate: '2026-11-15',
    });
    expect(halfCustom.monthMultiplier).toBeCloseTo(15 / 30.4375, 4);
  });

  it('normalise les saisies signées (+ / - / 0) sans perte de signe ni flottant', () => {
    expect(
      parseSignedBudgetInput({ rawValue: '-450,50', isIncome: false, monthMultiplier: 1 }),
    ).toEqual({
      ok: true,
      periodSignedCents: -45050,
      monthlyLimitCents: 45050,
    });

    // Saisie sans signe sur une ligne dépense -> reste une enveloppe négative
    expect(
      parseSignedBudgetInput({ rawValue: '500', isIncome: false, monthMultiplier: 1 }),
    ).toEqual({
      ok: true,
      periodSignedCents: -50000,
      monthlyLimitCents: 50000,
    });

    // Sur une période Année (12 mois), -6000 €/an => 500 €/mois
    expect(
      parseSignedBudgetInput({ rawValue: '-6000', isIncome: false, monthMultiplier: 12 }),
    ).toEqual({
      ok: true,
      periodSignedCents: -600000,
      monthlyLimitCents: 50000,
    });

    expect(
      parseSignedBudgetInput({ rawValue: '+3200', isIncome: true, monthMultiplier: 1 }),
    ).toEqual({
      ok: true,
      periodSignedCents: 320000,
      monthlyLimitCents: 320000,
    });

    expect(
      parseSignedBudgetInput({ rawValue: '0', isIncome: false, monthMultiplier: 1 }),
    ).toEqual({
      ok: true,
      periodSignedCents: 0,
      monthlyLimitCents: 0,
    });

    expect(
      BulkUpsertBudgetConfigsBodySchema.safeParse({
        currency: 'EUR',
        items: [{ category_id: CAT_HOUSING, monthly_limit_cents: 0 }],
      }).success,
    ).toBe(true);
  });

  it('construit les propositions statistiques (revenus + dépenses) en excluant les virements inter-comptes réconciliés', () => {
    const txs: readonly BudgetTransactionInput[] = [
      // Mois Octobre 2026
      makeTx('001', '2026-10-01', 350000, { categoryId: CAT_INCOME, subcategoryId: SUB_SALARY }),
      makeTx('002', '2026-10-03', -120000, { categoryId: CAT_HOUSING }),
      makeTx('003', '2026-10-10', -40000, { categoryId: CAT_ALIM, subcategoryId: SUB_COURSES }),
      // Virement inter-comptes réconcilié BoursoBank -> Revolut (NE DOIT PAS compter en revenu ni en dépense)
      makeTx('004', '2026-10-12', -80000, {
        accountId: ACC_BOURSO,
        categoryId: CAT_TRANSFER,
        isInternalTransfer: true,
      }),
      makeTx('005', '2026-10-12', 80000, {
        accountId: ACC_REVOLUT,
        categoryId: CAT_INCOME,
        isInternalTransfer: true,
      }),
      // Mois Novembre 2026
      makeTx('006', '2026-11-01', 350000, { categoryId: CAT_INCOME, subcategoryId: SUB_SALARY }),
      makeTx('007', '2026-11-04', -120000, { categoryId: CAT_HOUSING }),
      makeTx('008', '2026-11-14', -50000, { categoryId: CAT_ALIM, subcategoryId: SUB_COURSES }),
      makeTx('009', '2026-11-18', -10000, { categoryId: CAT_ALIM, subcategoryId: SUB_RESTAU }),
    ];

    const stats = buildStatisticalBudgetProposals({
      referenceMonth: '2026-11',
      historyWindow: 6,
      scope: 'all_eur',
      categories: CATEGORIES,
      transactions: txs,
      accounts: ACCOUNTS,
    });

    expect(stats.excluded_internal_transfer_tx_count).toBe(2);
    expect(stats.history_months_used).toEqual(['2026-10', '2026-11']);

    // Revenu moyen = 3 500 € (les +800 € du virement interne Revolut sont bien exclus)
    expect(stats.proposed_income_monthly_cents).toBe(350000);
    // Dépenses moyennes : Logement 1200 + Courses 450 + Restaurants 50 = -1700 €
    expect(stats.proposed_expense_monthly_signed_cents).toBe(-170000);
    expect(stats.proposed_net_savings_monthly_cents).toBe(180000);

    const salaryProposal = stats.proposals.find((p) => p.category_id === SUB_SALARY);
    expect(salaryProposal?.signed_monthly_cents).toBe(350000);
    const coursesProposal = stats.proposals.find((p) => p.category_id === SUB_COURSES);
    expect(coursesProposal?.signed_monthly_cents).toBe(-45000);
  });

  it('calcule le tableau complet avec convention +/-, dépassements, épargne prévue et zéro double-comptage', () => {
    const txs: readonly BudgetTransactionInput[] = [
      makeTx('101', '2026-10-01', 300000, { categoryId: CAT_INCOME, subcategoryId: SUB_SALARY }),
      makeTx('102', '2026-10-05', -100000, { categoryId: CAT_HOUSING }),
      makeTx('103', '2026-10-12', -40000, { categoryId: CAT_ALIM, subcategoryId: SUB_COURSES }),
      makeTx('104', '2026-11-01', 320000, { categoryId: CAT_INCOME, subcategoryId: SUB_SALARY }),
      makeTx('105', '2026-11-05', -100000, { categoryId: CAT_HOUSING }),
      makeTx('106', '2026-11-12', -52000, { categoryId: CAT_ALIM, subcategoryId: SUB_COURSES }),
      makeTx('107', '2026-11-15', -15000, { categoryId: CAT_ALIM, subcategoryId: SUB_RESTAU }),
      makeTx('108', '2026-11-20', 90000, {
        accountId: ACC_REVOLUT,
        categoryId: CAT_INCOME,
        isInternalTransfer: true,
      }),
    ];

    const configs: readonly BudgetConfig[] = [
      makeConfig(SUB_SALARY, 300000, '01'),
      makeConfig(CAT_HOUSING, 100000, '02'),
      makeConfig(CAT_ALIM, 60000, '03'),
      makeConfig(SUB_COURSES, 45000, '04'), // sous-plafond interne sous Alimentation (ne doit pas doubler)
    ];

    const snapshot = computeBudgetTable({
      mode: 'month',
      month: '2026-11',
      year: '2026',
      historyWindow: 6,
      scope: 'all_eur',
      categories: CATEGORIES,
      configs,
      overrides: [],
      transactions: txs,
      accounts: ACCOUNTS,
    });

    // Virements internes exclus du tableau également
    expect(snapshot.summary.excluded_internal_transfer_tx_count).toBe(1);
    expect(snapshot.summary.total_income_allocated_cents).toBe(300000);
    expect(snapshot.summary.total_income_actual_cents).toBe(320000);
    // Dépenses budgétées = Logement (-1000) + Alimentation (-600) = -1600 € (Courses -450 n'est pas compté deux fois !)
    expect(snapshot.summary.total_expense_allocated_signed_cents).toBe(-160000);
    // Dépenses réelles = -1000 - 520 - 150 = -1670 €
    expect(snapshot.summary.total_expense_actual_signed_cents).toBe(-167000);
    // Épargne prévue = +3000 - 1600 = +1400 € ; Épargne réelle = +3200 - 1670 = +1530 €
    expect(snapshot.summary.planned_net_savings_cents).toBe(140000);
    expect(snapshot.summary.actual_net_savings_cents).toBe(153000);

    const alimRow = snapshot.rows.find((r) => r.category_id === CAT_ALIM);
    expect(alimRow?.period_allocated_signed_cents).toBe(-60000);
    expect(alimRow?.period_actual_signed_cents).toBe(-67000);
    expect(alimRow?.status).toBe('exceeded');
    expect(alimRow?.overrun_cents).toBe(7000);

    const coursesRow = snapshot.rows.find((r) => r.category_id === SUB_COURSES);
    expect(coursesRow?.is_subcap_under_budgeted_parent).toBe(true);
    expect(coursesRow?.status).toBe('exceeded');
    expect(coursesRow?.overrun_cents).toBe(7000);

    const salaryRow = snapshot.rows.find((r) => r.category_id === SUB_SALARY);
    expect(salaryRow?.is_income).toBe(true);
    expect(salaryRow?.period_allocated_signed_cents).toBe(300000);
    expect(salaryRow?.status).toBe('ok');
    expect(salaryRow?.historical_monthly_signed_cents).toBe(310000);
  });
});
