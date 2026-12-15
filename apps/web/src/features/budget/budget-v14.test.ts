import {
  DEFAULT_FRENCH_CATEGORY_PACK,
  buildBudgetAlertsForMonth,
  computeBudgetPlanForMonth,
  computeMonthProgressPercent,
  computeSavingsGoalProrataCents,
  parseAccountId,
  parseTransactionId,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type Account,
  type BudgetConfig,
  type Transaction,
} from '@clairflux/shared';
import { describe, expect, it } from 'vitest';
import {
  matchesCrossNavigationFilter,
  type LedgerCrossNavigationFilter,
} from '../ledger/TransactionsSection';
import { formatYearCellAriaLabel, resolveCategorySubtreeNames } from './BudgetSection';

describe('Lot 1 v1.4.0 — Objectif d’épargne, Vue Année & Navigation croisée', () => {
  it('calcule le prorata indicatif entier avec diffCalendarDays + 1', () => {
    const res30 = computeSavingsGoalProrataCents(60000, '2026-11-01', '2026-11-30');
    expect(res30).toEqual({ daysInclusive: 30, proratedCents: 60000 });

    const res10 = computeSavingsGoalProrataCents(50000, '2026-12-01', '2026-12-10');
    // Math.round((50000 * 10) / 30) = Math.round(16666.666...) = 16667
    expect(res10).toEqual({ daysInclusive: 10, proratedCents: 16667 });
  });

  it('génère des aria-label explicites (catégorie + mois + année) pour la grille mobile Vue Année (m3)', () => {
    expect(formatYearCellAriaLabel('Alimentation', 0, '2026')).toBe(
      "Alimentation — Janvier 2026 : modifier l'exception mensuelle",
    );
    expect(formatYearCellAriaLabel('Vacances', 11, '2026')).toBe(
      "Vacances — Décembre 2026 : modifier l'exception mensuelle",
    );
  });

  it('résout parent + sous-catégories pour la navigation croisée hors-ligne', () => {
    const alimentation = DEFAULT_FRENCH_CATEGORY_PACK.find(
      (cat) => cat.parent_id === null && cat.name === 'Alimentation',
    );
    expect(alimentation).toBeDefined();
    const names = resolveCategorySubtreeNames(
      alimentation!.id,
      alimentation!.name,
      DEFAULT_FRENCH_CATEGORY_PACK,
    );
    expect(names).toContain('Alimentation');
    expect(names.length).toBeGreaterThan(1);
  });

  it('alimente Alertes Synthèse depuis les plans réels et le rythme injecté du mois (m2)', () => {
    const accId = parseAccountId('11111111-1111-4111-8111-111111111111');
    const nowIso = '2026-12-15T12:00:00.000Z';
    const account: Account = {
      id: accId,
      bank: 'boursobank',
      account_type: 'courant',
      nickname: 'Bourso Principal',
      external_ref_masked: '****1234',
      currency: 'EUR',
      current_balance_cents: toCents(300000),
      current_balance_eur_cents: toCents(300000),
      balance_updated_at: nowIso,
      revision: toSyncRevision(1),
      updated_at: nowIso,
    };

    const alimentation = DEFAULT_FRENCH_CATEGORY_PACK.find(
      (cat) => cat.parent_id === null && cat.name === 'Alimentation',
    )!;
    const config: BudgetConfig = {
      id: '22222222-2222-4222-8222-222222222222',
      category_id: alimentation.id,
      currency: 'EUR',
      monthly_limit_cents: toCents(20000),
      rollover_enabled: false,
      rollover_start_month: null,
      rollover_cap_cents: null,
      is_active: true,
      deleted_at: null,
      revision: toSyncRevision(10),
      created_at: nowIso,
      updated_at: nowIso,
    };

    const tx: Transaction = {
      id: parseTransactionId('33333333-3333-4333-8333-333333333333'),
      account_id: accId,
      bank: 'boursobank',
      account_type: 'courant',
      external_ref_masked: '****1234',
      booking_date: '2026-12-10',
      value_date: null,
      amount_cents: toCents(-22500),
      currency: 'EUR',
      fx_rate_micro: toFxRateMicro(1_000_000),
      amount_eur_cents: toCents(-22500),
      raw_label: 'CARREFOUR',
      clean_label: 'Carrefour',
      category: alimentation.name,
      category_id: alimentation.id,
      is_internal_transfer: false,
      is_manual_category: true,
      category_source: 'manual',
      matched_rule_id: null,
      is_manual_transfer_override: false,
      transfer_group_id: null,
      source_drive_file_id: '44444444-4444-4444-8444-444444444444',
      revision: toSyncRevision(11),
      updated_at: nowIso,
    };

    const monthPlan = computeBudgetPlanForMonth({
      month: '2026-12',
      scope: 'all_eur',
      categories: DEFAULT_FRENCH_CATEGORY_PACK,
      configs: [config],
      overrides: [],
      transactions: [tx],
      accounts: [account],
    });

    const refDate = new Date(Date.UTC(2026, 11, 15));
    expect(computeMonthProgressPercent(refDate)).toBe(48);
    const { month_progress_percent, alerts } = buildBudgetAlertsForMonth({
      monthPlan,
      referenceDate: refDate,
    });
    expect(month_progress_percent).toBe(48);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.alert_status).toBe('exceeded');
    expect(alerts[0]?.spent_cents).toBe(22500);

    // Cross-navigation offline filter: inclut catégorie parente + sous-catégories et borne les dates
    const childSubcat = DEFAULT_FRENCH_CATEGORY_PACK.find(
      (cat) => cat.parent_id === alimentation.id,
    )!;
    const categoryNames = resolveCategorySubtreeNames(
      alimentation.id,
      alimentation.name,
      DEFAULT_FRENCH_CATEGORY_PACK,
    );
    const crossFilter: LedgerCrossNavigationFilter = {
      label: alimentation.name,
      categoryNames,
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      sourceTab: 'budget',
    };
    expect(matchesCrossNavigationFilter(tx, crossFilter)).toBe(true);
    expect(
      matchesCrossNavigationFilter(
        { ...tx, category: childSubcat.name, category_id: childSubcat.id },
        crossFilter,
      ),
    ).toBe(true);
    expect(
      matchesCrossNavigationFilter({ ...tx, booking_date: '2026-11-30' }, crossFilter),
    ).toBe(false);
    expect(matchesCrossNavigationFilter({ ...tx, category: 'Transports' }, crossFilter)).toBe(
      false,
    );
  });
});
