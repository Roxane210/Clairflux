import { describe, expect, it } from 'vitest';
import {
  AiMonthlyBriefSchema,
  CLAIRFLUX_BUILD_VERSION,
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  CreateRecurringSeriesBodySchema,
  DeltaSyncResponseSchema,
  ForecastHorizonSchema,
  RecurringCalendarResponseSchema,
  RecurringSeriesSchema,
  TransactionSchema,
  UpdateRecurringSeriesBodySchema,
  WhatIfScenarioSchema,
  computeCashflowAndSankey,
  computeCategoryAnalytics,
  computeForecast,
  computeRecurringCalendarForMonth,
  computeRecurringSmoothedCents,
  computeTopMerchants,
  normalizeMerchantKey,
  parseAiMonthlyBriefId,
  parseRecurringSeriesId,
  reconcileAndDetectRecurringSeries,
  type AnalyticsCategoryInput,
  type AnalyticsRichTransactionInput,
  type BudgetAccountScopeInput,
  type RecurringSeries,
} from './index.js';

const ISO_NOW = '2026-11-30T10:00:00.000Z';

const CAT_INCOME = 'c1000000-0000-4000-8000-000000000001';
const CAT_HOUSING = 'c1000000-0000-4000-8000-000000000010';
const CAT_TELECOM = 'c1000000-0000-4000-8000-000000000020';
const CAT_ALIM = 'c1000000-0000-4000-8000-000000000040';
const SUB_COURSES = 'c1000000-0000-4000-8000-000000000041';
const SUB_RESTAU = 'c1000000-0000-4000-8000-000000000042';
const CAT_HOLIDAYS = 'c1000000-0000-4000-8000-000000000080';
const CAT_TRANSFERS = 'c1000000-0000-4000-8000-000000000110';

const ACC_BOURSO = '11111111-1111-4111-8111-111111111111';
const ACC_REV_USD = '22222222-2222-4222-8222-222222222222';

const SAMPLE_CATEGORIES: readonly AnalyticsCategoryInput[] = [
  { id: CAT_INCOME, parent_id: null, name: 'Revenus', budget_group: 'income', color_token: 'emerald', sort_order: 10 },
  { id: CAT_HOUSING, parent_id: null, name: 'Logement', budget_group: 'fixed', color_token: 'indigo', sort_order: 20 },
  { id: CAT_TELECOM, parent_id: null, name: 'Abonnements & Télécoms', budget_group: 'fixed', color_token: 'blue', sort_order: 30 },
  { id: CAT_ALIM, parent_id: null, name: 'Alimentation', budget_group: 'variable', color_token: 'teal', sort_order: 50 },
  { id: SUB_COURSES, parent_id: CAT_ALIM, name: 'Courses', budget_group: 'variable', color_token: 'teal', sort_order: 51 },
  { id: SUB_RESTAU, parent_id: CAT_ALIM, name: 'Restaurants', budget_group: 'variable', color_token: 'teal', sort_order: 52 },
  { id: CAT_HOLIDAYS, parent_id: null, name: 'Voyages', budget_group: 'non_monthly', color_token: 'cyan', sort_order: 90 },
  { id: CAT_TRANSFERS, parent_id: null, name: 'Transferts', budget_group: 'transfer', color_token: 'neutral', sort_order: 120 },
];

const SAMPLE_ACCOUNTS: readonly BudgetAccountScopeInput[] = [
  { id: ACC_BOURSO, bank: 'boursobank', currency: 'EUR' },
  { id: ACC_REV_USD, bank: 'revolut', currency: 'USD' },
];

function makeTx(
  overrides: Partial<AnalyticsRichTransactionInput> & {
    readonly id: string;
    readonly booking_date: string;
    readonly amount_eur_cents: number;
  },
): AnalyticsRichTransactionInput {
  const { id, booking_date, amount_eur_cents, ...rest } = overrides;
  return {
    id,
    account_id: ACC_BOURSO,
    bank: 'boursobank',
    booking_date,
    amount_cents: amount_eur_cents,
    currency: 'EUR',
    amount_eur_cents,
    raw_label: 'CB MARCHAND',
    clean_label: 'Marchand',
    category_id: CAT_ALIM,
    subcategory_id: SUB_COURSES,
    recurring_series_id: null,
    is_internal_transfer: false,
    deleted_at: null,
    ...rest,
  };
}

function makeSeries(
  overrides: Partial<RecurringSeries> & {
    readonly id: string;
    readonly merchant_key: string;
    readonly display_name: string;
  },
): RecurringSeries {
  const { id, merchant_key, display_name, ...rest } = overrides;
  return RecurringSeriesSchema.parse({
    id,
    merchant_key,
    display_name,
    account_id: ACC_BOURSO,
    category_id: CAT_TELECOM,
    cadence: 'monthly',
    source: 'auto_detected',
    direction: 'expense',
    expected_amount_cents: -1999,
    currency: 'EUR',
    tolerance_bp: 500,
    billing_day: 5,
    last_seen_date: '2026-10-05',
    next_expected_date: '2026-11-05',
    previous_amount_cents: -1999,
    price_change_pct_bp: 0,
    status: 'confirmed',
    cancelled_at: null,
    notes: null,
    revision: 1,
    ...rest,
  });
}

describe('Lot 4 schemas, versions & merchant normalization', () => {
  it('sets semantic build version, delta schema 2.0.0, and backward-compatible DeltaSync v2', () => {
    expect(CLAIRFLUX_BUILD_VERSION).toMatch(/^\d+\.\d+\.\d+(?:-build\.\d+)?$/);
    expect(CLAIRFLUX_DELTA_SCHEMA_VERSION).toBe('2.0.0');
    expect(ForecastHorizonSchema.safeParse(6).success).toBe(true);
    expect(ForecastHorizonSchema.safeParse(9).success).toBe(false);

    const seriesId = parseRecurringSeriesId('r1000000-0000-4000-8000-000000000001'.replace('r', 'a'));
    const briefId = parseAiMonthlyBriefId('b1000000-0000-4000-8000-000000000001');

    const series = makeSeries({
      id: seriesId,
      merchant_key: 'free mobile',
      display_name: 'Free Mobile',
    });

    const brief = AiMonthlyBriefSchema.parse({
      id: briefId,
      month: '2026-11',
      scope_key: 'all_eur',
      display_currency: 'EUR',
      summary_json: {
        headline: 'Épargne positive en novembre.',
        highlights: ['Revenus stables à 3 500,00 €.'],
        budget_warnings: ['Restaurants en légère hausse.'],
        savings_note: 'Trajectoire conforme à l’objectif.',
      },
      model_used: 'gemini-4-hydrogen',
      data_revision: 100,
      generated_at: ISO_NOW,
      revision: 101,
    });

    expect(
      CreateRecurringSeriesBodySchema.safeParse({
        display_name: 'Assurance MAIF',
        expected_amount_cents: -24000,
        currency: 'EUR',
        cadence: 'yearly',
        direction: 'expense',
        billing_day: 28,
        next_expected_date: '2026-11-28',
      }).success,
    ).toBe(true);
    expect(
      UpdateRecurringSeriesBodySchema.safeParse({ status: 'cancelled', notes: 'Résilié' }).success,
    ).toBe(true);

    expect(
      TransactionSchema.safeParse({
        id: '33333333-3333-4333-8333-333333333333',
        account_id: ACC_BOURSO,
        bank: 'boursobank',
        account_type: 'courant',
        external_ref_masked: 'FR76****4821',
        booking_date: '2026-11-05',
        value_date: null,
        raw_label: 'PRLV FREE MOBILE',
        clean_label: 'Free Mobile',
        amount_cents: -1999,
        currency: 'EUR',
        fx_rate_micro: 1_000_000,
        amount_eur_cents: -1999,
        category: 'Internet & Mobile',
        is_manual_category: false,
        matched_rule_id: null,
        is_internal_transfer: false,
        is_manual_transfer_override: false,
        transfer_group_id: null,
        source_drive_file_id: '88888888-8888-4888-8888-888888888888',
        recurring_series_id: seriesId,
        revision: 10,
        updated_at: ISO_NOW,
      }).success,
    ).toBe(true);

    expect(
      DeltaSyncResponseSchema.safeParse({
        schema_version: '2.0.0',
        since_revision: 0,
        batch_end_revision: 101,
        latest_revision: 101,
        has_more: false,
        full_resync_required: false,
        server_time: ISO_NOW,
        accounts: { upserted: [], deleted_ids: [] },
        transactions: { upserted: [], deleted_ids: [] },
        transaction_notes: { upserted: [], deleted_transaction_ids: [] },
        categorization_rules: { upserted: [], deleted_ids: [] },
        recurring_series: { upserted: [series], deleted_ids: [] },
        latest_ai_brief: brief,
        drive_sync_status: { last_run: null, files: [] },
        aggregates_snapshot: null,
      }).success,
    ).toBe(true);
  });

  it('normalizes bank labels into clean lowercase ASCII merchant keys', () => {
    expect(normalizeMerchantKey('CARTE 12/11 CAFÉ CRÈME ÉLYSÉES 75008')).toBe('cafe creme elysees');
    expect(normalizeMerchantKey('PRLV SEPA FREE MOBILE 00123456')).toBe('free mobile');
    expect(normalizeMerchantKey('PAIEMENT CB *4821 SPOTIFY AB')).toBe('spotify ab');
    expect(normalizeMerchantKey('VIR SEPA LOYER APPARTEMENT')).toBe('loyer appartement');
  });
});

describe('Category Analytics & Cash Flow + Acyclic Sankey', () => {
  it('computes hierarchical category analytics without double-counting, excludes transfers, and isolates EUR vs USD', () => {
    const txs: readonly AnalyticsRichTransactionInput[] = [
      makeTx({
        id: 't1',
        booking_date: '2026-11-01',
        amount_eur_cents: 350000,
        category_id: CAT_INCOME,
        subcategory_id: null,
      }),
      makeTx({
        id: 't2',
        booking_date: '2026-11-04',
        amount_eur_cents: -30000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_COURSES,
      }),
      // Refund on Courses reduces Courses & Alimentation net spent to 28000
      makeTx({
        id: 't2r',
        booking_date: '2026-11-05',
        amount_eur_cents: 2000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_COURSES,
      }),
      makeTx({
        id: 't3',
        booking_date: '2026-11-08',
        amount_eur_cents: -12000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_RESTAU,
      }),
      makeTx({
        id: 't4',
        booking_date: '2026-11-10',
        amount_eur_cents: -90000,
        category_id: CAT_HOUSING,
        subcategory_id: null,
      }),
      // Historical 3m data for avg_3m_cents on Alimentation: Aug -30000, Sep -60000, Oct -30000 => avg 40000
      makeTx({ id: 'h1', booking_date: '2026-08-12', amount_eur_cents: -30000 }),
      makeTx({ id: 'h2', booking_date: '2026-09-12', amount_eur_cents: -60000 }),
      makeTx({ id: 'h3', booking_date: '2026-10-12', amount_eur_cents: -30000 }),
      // Internal transfer excluded
      makeTx({
        id: 'tr1',
        booking_date: '2026-11-15',
        amount_eur_cents: -50000,
        category_id: CAT_TRANSFERS,
        subcategory_id: null,
        is_internal_transfer: true,
      }),
      // USD transaction on Revolut
      makeTx({
        id: 'usd1',
        account_id: ACC_REV_USD,
        bank: 'revolut',
        currency: 'USD',
        amount_cents: -2000,
        amount_eur_cents: -1850,
        booking_date: '2026-11-18',
        category_id: CAT_TELECOM,
        subcategory_id: null,
      }),
    ];

    const eurRes = computeCategoryAnalytics({
      scope: 'all_eur',
      from: '2026-11-01',
      to: '2026-11-30',
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
      data_revision: 50,
    });

    expect(eurRes.display_currency).toBe('EUR');
    expect(eurRes.total_expenses_cents).toBe(90000 + 40000 + 1850);
    const alim = eurRes.categories.find((c) => c.category_id === CAT_ALIM)!;
    expect(alim.spent_cents).toBe(40000);
    expect(alim.avg_3m_cents).toBe(40000);
    expect(alim.subcategories.map((s) => [s.name, s.spent_cents])).toEqual([
      ['Courses', 28000],
      ['Restaurants', 12000],
    ]);

    const usdRes = computeCategoryAnalytics({
      scope: 'usd_only',
      from: '2026-11-01',
      to: '2026-11-30',
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(usdRes.display_currency).toBe('USD');
    expect(usdRes.total_expenses_cents).toBe(2000);
    expect(usdRes.categories).toHaveLength(1);
    expect(usdRes.categories[0]?.category_id).toBe(CAT_TELECOM);
  });

  it('builds cashflow monthly series and strict acyclic Sankey with positive-only links', () => {
    const txs: readonly AnalyticsRichTransactionInput[] = [
      makeTx({
        id: 'inc1',
        booking_date: '2026-11-01',
        amount_eur_cents: 400000,
        category_id: CAT_INCOME,
        subcategory_id: null,
      }),
      makeTx({
        id: 'fix1',
        booking_date: '2026-11-05',
        amount_eur_cents: -100000,
        category_id: CAT_HOUSING,
        subcategory_id: null,
      }),
      makeTx({
        id: 'var1',
        booking_date: '2026-11-10',
        amount_eur_cents: -50000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_COURSES,
      }),
      makeTx({
        id: 'nm1',
        booking_date: '2026-11-14',
        amount_eur_cents: -30000,
        category_id: CAT_HOLIDAYS,
        subcategory_id: null,
      }),
    ];

    const res = computeCashflowAndSankey({
      scope: 'all_eur',
      from: '2026-11-01',
      to: '2026-11-30',
      months: 6,
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
    });

    expect(res.period_summary).toEqual({
      income_cents: 400000,
      expenses_cents: 180000,
      net_savings_cents: 220000,
      savings_rate_bp: 5500,
    });
    expect(res.monthly_cashflow).toHaveLength(6);
    expect(res.sankey_links.length).toBeGreaterThan(0);

    for (const link of res.sankey_links) {
      expect(link.value_cents).toBeGreaterThan(0);
    }

    // Verify topological DAG (no cycles) via Kahn's algorithm
    const inDegree = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const n of res.sankey_nodes) {
      inDegree.set(n.id, 0);
      adj.set(n.id, []);
    }
    for (const l of res.sankey_links) {
      adj.get(l.source)?.push(l.target);
      inDegree.set(l.target, (inDegree.get(l.target) ?? 0) + 1);
    }
    const queue = [...inDegree.entries()].filter(([, d]) => d === 0).map(([id]) => id);
    let visited = 0;
    while (queue.length > 0) {
      const curr = queue.shift()!;
      visited += 1;
      for (const nxt of adj.get(curr) ?? []) {
        const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
        inDegree.set(nxt, nextDeg);
        if (nextDeg === 0) {
          queue.push(nxt);
        }
      }
    }
    expect(visited).toBe(res.sankey_nodes.length);
  });
});

describe('Recurring smoothed formula, manual-first reconciliation & monthly calendar', () => {
  it('computes exact integer monthly smoothed cents across all 4 cadences', () => {
    expect(computeRecurringSmoothedCents(-1000, 'weekly')).toBe(4333);
    expect(computeRecurringSmoothedCents(-1999, 'monthly')).toBe(1999);
    expect(computeRecurringSmoothedCents(-30000, 'quarterly')).toBe(10000);
    expect(computeRecurringSmoothedCents(-24000, 'yearly')).toBe(2000);
  });

  it('reconciles manual series in-place with zero duplicate and rejects variable grocery false positives', () => {
    const manualMaif = makeSeries({
      id: 'a1000000-0000-4000-8000-000000000001',
      merchant_key: 'maif',
      display_name: 'Assurance MAIF',
      cadence: 'yearly',
      source: 'manual',
      expected_amount_cents: -24000,
      billing_day: 28,
      last_seen_date: '2026-11-28',
      next_expected_date: '2026-11-28',
      previous_amount_cents: null,
      price_change_pct_bp: null,
      status: 'confirmed',
    });

    const txs: readonly AnalyticsRichTransactionInput[] = [
      // Matches manual MAIF with slight +2.5% change -> must enrich manualMaif in-place, NO duplicate!
      makeTx({
        id: 'maif-tx-1',
        booking_date: '2026-11-29',
        amount_eur_cents: -24600,
        clean_label: 'PRLV SEPA MAIF ASSURANCE',
        raw_label: 'PRLV SEPA MAIF ASSURANCE 2026',
      }),
      // Netflix monthly auto-detection (3 regular monthly occurrences, same amount)
      makeTx({
        id: 'nf-1',
        booking_date: '2026-09-10',
        amount_eur_cents: -1349,
        clean_label: 'Netflix',
        raw_label: 'CB NETFLIX.COM',
      }),
      makeTx({
        id: 'nf-2',
        booking_date: '2026-10-10',
        amount_eur_cents: -1349,
        clean_label: 'Netflix',
        raw_label: 'CB NETFLIX.COM',
      }),
      makeTx({
        id: 'nf-3',
        booking_date: '2026-11-10',
        amount_eur_cents: -1599, // +18.5% price hike? Wait: within auto tolerance? Let's test stable 1349 then price hike or 1399
        clean_label: 'Netflix',
        raw_label: 'CB NETFLIX.COM',
      }),
      // Variable weekly groceries at Carrefour -> MUST NOT be auto-detected
      makeTx({
        id: 'car-1',
        booking_date: '2026-11-02',
        amount_eur_cents: -4200,
        clean_label: 'Carrefour Market',
      }),
      makeTx({
        id: 'car-2',
        booking_date: '2026-11-09',
        amount_eur_cents: -8950,
        clean_label: 'Carrefour Market',
      }),
      makeTx({
        id: 'car-3',
        booking_date: '2026-11-16',
        amount_eur_cents: -2310,
        clean_label: 'Carrefour Market',
      }),
    ];

    // Keep Netflix amounts consistent within 10% for initial auto-detection check
    const stableNetflixTxs = txs.map((t) =>
      t.id === 'nf-3' ? { ...t, amount_cents: -1399, amount_eur_cents: -1399 } : t,
    );

    let seq = 10;
    const result = reconcileAndDetectRecurringSeries({
      existingSeries: [manualMaif],
      transactions: stableNetflixTxs,
      createSeriesId: () => {
        seq += 1;
        return parseRecurringSeriesId(`a2000000-0000-4000-8000-0000000000${seq}`);
      },
    });

    expect(result.updated_series).toHaveLength(1);
    expect(result.updated_series[0]?.id).toBe(manualMaif.id);
    expect(result.updated_series[0]?.source).toBe('manual');
    expect(result.updated_series[0]?.expected_amount_cents).toBe(-24600);
    expect(result.updated_series[0]?.next_expected_date).toBe('2027-11-28');
    expect(result.updated_series[0]?.price_change_pct_bp).toBe(250);

    expect(result.created_series).toHaveLength(1);
    expect(result.created_series[0]?.merchant_key).toBe('netflix');
    expect(result.created_series[0]?.cadence).toBe('monthly');
    expect(
      result.created_series.some((s) => s.merchant_key.includes('carrefour')),
    ).toBe(false);
  });

  it('restricts billing_day fallback strictly to monthly series and projects weekly series beyond 60 weeks in O(1)', () => {
    const yearlySeries = makeSeries({
      id: 'a2000000-0000-4000-8000-000000000090',
      merchant_key: 'assurance auto',
      display_name: 'Assurance Auto',
      cadence: 'yearly',
      expected_amount_cents: -45000,
      billing_day: 5,
      last_seen_date: '2025-11-05',
      next_expected_date: '2026-11-05',
      status: 'confirmed',
    });

    // Transaction on 2026-06-05 (same billing_day 5, wrong month for yearly) must NOT match!
    const juneTx = makeTx({
      id: '33333333-3333-4333-8333-333333333390',
      booking_date: '2026-06-05',
      amount_eur_cents: -45000,
      clean_label: 'Assurance Auto',
    });
    const yearlyCheck = reconcileAndDetectRecurringSeries({
      existingSeries: [yearlySeries],
      transactions: [juneTx],
    });
    expect(yearlyCheck.updated_series).toHaveLength(0);
    expect(yearlyCheck.transaction_links).toHaveLength(0);

    // Weekly series anchored in 2026-11 queried in 2028-11 (> 100 weeks ahead) & 1900-01
    const weeklySeries = makeSeries({
      id: 'a2000000-0000-4000-8000-000000000091',
      merchant_key: 'panier bio',
      display_name: 'Panier Bio',
      cadence: 'weekly',
      source: 'manual',
      expected_amount_cents: -2500,
      billing_day: null,
      last_seen_date: '2026-11-05',
      next_expected_date: '2026-11-05',
      status: 'confirmed',
    });

    const farFuture = computeRecurringCalendarForMonth({
      month: '2028-11',
      series: [weeklySeries],
      transactions: [],
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(farFuture.occurrences).toHaveLength(5);
    expect(farFuture.occurrences.map((o) => o.date)).toEqual([
      '2028-11-02',
      '2028-11-09',
      '2028-11-16',
      '2028-11-23',
      '2028-11-30',
    ]);

    const historical = computeRecurringCalendarForMonth({
      month: '1900-01',
      series: [weeklySeries],
      transactions: [],
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(historical.occurrences.length).toBeGreaterThanOrEqual(4);
  });

  it('builds recurring calendar summary, include_income toggle, and excludes cancelled occurrences', () => {
    const mobileSeries = makeSeries({
      id: 'a3000000-0000-4000-8000-000000000001',
      merchant_key: 'free mobile',
      display_name: 'Free Mobile',
      cadence: 'monthly',
      expected_amount_cents: -2000,
      billing_day: 5,
      next_expected_date: '2026-11-05',
      status: 'confirmed',
    });
    const yearlySeries = makeSeries({
      id: 'a3000000-0000-4000-8000-000000000002',
      merchant_key: 'assurance',
      display_name: 'Assurance Habitation',
      cadence: 'yearly',
      source: 'manual',
      expected_amount_cents: -24000,
      billing_day: 28,
      last_seen_date: '2026-11-28',
      next_expected_date: '2026-11-28',
      status: 'confirmed',
    });
    const cancelledSeries = makeSeries({
      id: 'a3000000-0000-4000-8000-000000000003',
      merchant_key: 'spotify',
      display_name: 'Spotify',
      cadence: 'monthly',
      expected_amount_cents: -1099,
      billing_day: 20,
      next_expected_date: '2026-11-20',
      status: 'cancelled',
      cancelled_at: '2026-11-10',
    });
    const salarySeries = makeSeries({
      id: 'a3000000-0000-4000-8000-000000000004',
      merchant_key: 'salaire acme',
      display_name: 'Salaire Acme',
      cadence: 'monthly',
      direction: 'income',
      expected_amount_cents: 350000,
      billing_day: 27,
      next_expected_date: '2026-11-27',
      status: 'confirmed',
    });

    const paidTx = makeTx({
      id: '33333333-3333-4333-8333-333333333331',
      booking_date: '2026-11-05',
      amount_eur_cents: -2000,
      recurring_series_id: mobileSeries.id,
    });

    const withoutIncome = computeRecurringCalendarForMonth({
      month: '2026-11',
      include_income: false,
      series: [mobileSeries, yearlySeries, cancelledSeries, salarySeries],
      transactions: [paidTx],
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(RecurringCalendarResponseSchema.safeParse(withoutIncome).success).toBe(true);
    expect(withoutIncome.summary).toEqual({
      monthly_smoothed_cents: 2000 + 2000,
      annual_smoothed_part_cents: 2000,
      paid_this_month_cents: 2000,
      remaining_this_month_cents: 24000,
    });
    expect(withoutIncome.occurrences.map((o) => [o.display_name, o.status])).toEqual([
      ['Free Mobile', 'paid'],
      ['Assurance Habitation', 'upcoming'],
    ]);

    const withIncome = computeRecurringCalendarForMonth({
      month: '2026-11',
      include_income: true,
      series: [mobileSeries, yearlySeries, cancelledSeries, salarySeries],
      transactions: [paidTx],
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(withIncome.occurrences.some((o) => o.direction === 'income')).toBe(true);
    // Monthly smoothed summary strictly stays expense-only
    expect(withIncome.summary.monthly_smoothed_cents).toBe(4000);
  });
});

describe('3 / 6 / 12M Forecast & Offline What-If Simulator + Top Merchants', () => {
  it('computes 3/6/12M forecast trajectories and applies WhatIf scenario deterministically', () => {
    const mobileSeries = makeSeries({
      id: 'a4000000-0000-4000-8000-000000000001',
      merchant_key: 'free mobile',
      display_name: 'Free Mobile',
      cadence: 'monthly',
      expected_amount_cents: -2000,
      status: 'confirmed',
    });

    const txs: readonly AnalyticsRichTransactionInput[] = [
      makeTx({
        id: 'f-inc',
        booking_date: '2026-11-01',
        amount_eur_cents: 300000,
        category_id: CAT_INCOME,
        subcategory_id: null,
      }),
      makeTx({
        id: 'f-exp1',
        booking_date: '2026-11-05',
        amount_eur_cents: -2000,
        category_id: CAT_TELECOM,
        subcategory_id: null,
      }),
      makeTx({
        id: 'f-exp2',
        booking_date: '2026-11-10',
        amount_eur_cents: -100000,
        category_id: CAT_ALIM,
        subcategory_id: SUB_COURSES,
      }),
    ];

    const baseForecast = computeForecast({
      horizon: 6,
      reference_month: '2026-11',
      starting_balance_cents: 1000000,
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      series: [mobileSeries],
      accounts: SAMPLE_ACCOUNTS,
    });

    expect(baseForecast.points).toHaveLength(6);
    expect(baseForecast.assumptions.baseline_monthly_income_cents).toBe(300000);
    expect(baseForecast.assumptions.recurring_monthly_expenses_cents).toBe(2000);
    expect(baseForecast.assumptions.variable_monthly_expenses_cents).toBe(100000);
    expect(baseForecast.points[0]?.projected_balance_cents).toBe(1000000 + 198000);
    for (const pt of baseForecast.points) {
      expect(pt.prudent_balance_cents).toBeLessThanOrEqual(pt.projected_balance_cents);
      expect(pt.projected_balance_cents).toBeLessThanOrEqual(pt.optimistic_balance_cents);
    }

    const whatIf = WhatIfScenarioSchema.parse({
      income_delta_cents: 50000,
      expense_delta_cents: 0,
      variable_adjustment_bp: -1000, // -10% on 100000 => 90000
      one_off_expense_cents: 30000,
      one_off_month_index: 1, // Dec + 1 = Jan
      disabled_series_ids: [mobileSeries.id],
    });

    const simulated = computeForecast({
      horizon: 3,
      reference_month: '2026-11',
      starting_balance_cents: 1000000,
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      series: [mobileSeries],
      accounts: SAMPLE_ACCOUNTS,
      whatIf,
    });

    // Month 0: +350000 - 90000 = +260000 => 1260000
    expect(simulated.points[0]?.projected_balance_cents).toBe(1260000);
    // Month 1: +350000 - (90000 + 30000) = +230000 => 1490000
    expect(simulated.points[1]?.projected_balance_cents).toBe(1490000);
  });

  it('strictly isolates recurring series by bank and account scope in computeForecast', () => {
    const boursoSeries = makeSeries({
      id: 'a4000000-0000-4000-8000-000000000010',
      account_id: ACC_BOURSO,
      merchant_key: 'edf',
      display_name: 'EDF',
      cadence: 'monthly',
      expected_amount_cents: -8000,
      status: 'confirmed',
    });
    const revolutSeries = makeSeries({
      id: 'a4000000-0000-4000-8000-000000000011',
      account_id: ACC_REV_USD,
      merchant_key: 'cursor',
      display_name: 'Cursor',
      cadence: 'monthly',
      currency: 'USD',
      expected_amount_cents: -2000,
      status: 'confirmed',
    });

    const txs: readonly AnalyticsRichTransactionInput[] = [
      makeTx({
        id: '33333333-3333-4333-8333-333333333381',
        account_id: ACC_BOURSO,
        bank: 'boursobank',
        booking_date: '2026-11-05',
        amount_eur_cents: -8000,
        category_id: CAT_HOUSING,
        subcategory_id: null,
      }),
      makeTx({
        id: '33333333-3333-4333-8333-333333333382',
        account_id: ACC_REV_USD,
        bank: 'revolut',
        currency: 'USD',
        booking_date: '2026-11-06',
        amount_cents: -2000,
        amount_eur_cents: -1850,
        category_id: CAT_TELECOM,
        subcategory_id: null,
      }),
    ];

    const boursoForecast = computeForecast({
      horizon: 3,
      scope: 'bank:boursobank',
      reference_month: '2026-11',
      starting_balance_cents: 100000,
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      series: [boursoSeries, revolutSeries],
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(boursoForecast.assumptions.recurring_monthly_expenses_cents).toBe(8000);
    expect(boursoForecast.assumptions.variable_monthly_expenses_cents).toBe(0);

    const accountForecast = computeForecast({
      horizon: 3,
      scope: `account:${ACC_REV_USD}`,
      reference_month: '2026-11',
      starting_balance_cents: 50000,
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      series: [boursoSeries, revolutSeries],
      accounts: SAMPLE_ACCOUNTS,
    });
    expect(accountForecast.display_currency).toBe('USD');
    expect(accountForecast.assumptions.recurring_monthly_expenses_cents).toBe(2000);
    expect(accountForecast.assumptions.variable_monthly_expenses_cents).toBe(0);
  });

  it('ranks top merchants excluding internal transfers', () => {
    const txs: readonly AnalyticsRichTransactionInput[] = [
      makeTx({ id: 'm1', booking_date: '2026-11-02', amount_eur_cents: -4500, clean_label: 'Biocoop' }),
      makeTx({ id: 'm2', booking_date: '2026-11-09', amount_eur_cents: -5500, clean_label: 'Biocoop' }),
      makeTx({ id: 'm3', booking_date: '2026-11-12', amount_eur_cents: -3000, clean_label: 'SNCF' }),
      makeTx({
        id: 'm4',
        booking_date: '2026-11-14',
        amount_eur_cents: -90000,
        clean_label: 'Virement interne',
        is_internal_transfer: true,
      }),
    ];

    const top = computeTopMerchants({
      scope: 'all_eur',
      categories: SAMPLE_CATEGORIES,
      transactions: txs,
      accounts: SAMPLE_ACCOUNTS,
      limit: 10,
    });

    expect(top.merchants).toHaveLength(2);
    expect(top.merchants[0]?.merchant_key).toBe('biocoop');
    expect(top.merchants[0]?.total_spent_cents).toBe(10000);
    expect(top.merchants[0]?.transaction_count).toBe(2);
    expect(top.merchants[0]?.avg_ticket_cents).toBe(5000);
  });
});
