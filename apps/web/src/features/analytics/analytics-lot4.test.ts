import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  DEFAULT_FRENCH_CATEGORY_PACK,
  computeCashflowAndSankey,
  parseAiMonthlyBriefId,
  parseRecurringSeriesId,
  toCents,
  toSyncRevision,
  type AiMonthlyBrief,
  type DeltaSyncResponse,
  type RecurringSeries,
  type Transaction,
} from '@clairflux/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { applyDeltaToDataset, type FetchLike } from '../../offline/deltaSyncEngine';
import { ClairFluxDatasetSchema, createMemoryOfflineStore } from '../../offline/indexedDbStore';
import {
  AI_BRIEF_OFFLINE_MESSAGE,
  RECURRING_OFFLINE_MESSAGE,
  createOfflineController,
} from '../../offline/useOfflineStore';
import { INITIAL_SEED_DATASET, resolveDateBounds } from '../dashboard/types';
import { BudgetSection } from '../budget/BudgetSection';
import { RecurringCalendarTab } from '../budget/RecurringCalendarTab';
import { CashflowSankeyDesktop } from './CashflowSankeyDesktop';
import {
  OverviewAnalyticsPanel,
  doesBriefMatchContext,
  filterScopedActiveRecurringSeries,
} from './OverviewAnalyticsPanel';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = resolve(CURRENT_DIR, '../../../index.html');
const APP_CSS_PATH = resolve(CURRENT_DIR, '../../styles/app.css');

const SERIES_NETFLIX_ID = parseRecurringSeriesId('a1000000-0000-4000-8000-000000000001');
const SERIES_ASSURANCE_ID = parseRecurringSeriesId('a1000000-0000-4000-8000-000000000002');
const SERIES_SALAIRE_ID = parseRecurringSeriesId('a1000000-0000-4000-8000-000000000003');
const BRIEF_ID = parseAiMonthlyBriefId('b1000000-0000-4000-8000-000000000001');

function makeRecurringFixtures(): readonly RecurringSeries[] {
  return [
    {
      id: SERIES_NETFLIX_ID,
      merchant_key: 'netflix',
      display_name: 'Netflix',
      account_id: INITIAL_SEED_DATASET.accounts[0]?.id ?? null,
      category_id: 'c1000000-0000-4000-8000-000000000050',
      cadence: 'monthly',
      source: 'auto_detected',
      direction: 'expense',
      expected_amount_cents: -1799,
      currency: 'EUR',
      tolerance_bp: 500,
      billing_day: 12,
      last_seen_date: '2026-10-12',
      next_expected_date: '2026-11-12',
      previous_amount_cents: -1399,
      price_change_pct_bp: 2859,
      status: 'detected',
      cancelled_at: null,
      notes: null,
      revision: 1801,
    },
    {
      id: SERIES_ASSURANCE_ID,
      merchant_key: 'maif assurance',
      display_name: 'Assurance Habitation MAIF',
      account_id: INITIAL_SEED_DATASET.accounts[0]?.id ?? null,
      category_id: 'c1000000-0000-4000-8000-000000000010',
      cadence: 'yearly',
      source: 'manual',
      direction: 'expense',
      expected_amount_cents: -24000,
      currency: 'EUR',
      tolerance_bp: 500,
      billing_day: 28,
      last_seen_date: '2026-11-28',
      next_expected_date: '2026-11-28',
      previous_amount_cents: null,
      price_change_pct_bp: null,
      status: 'confirmed',
      cancelled_at: null,
      notes: 'Échéance annuelle lissée',
      revision: 1802,
    },
    {
      id: SERIES_SALAIRE_ID,
      merchant_key: 'employeur sas',
      display_name: 'Salaire Mensuel',
      account_id: INITIAL_SEED_DATASET.accounts[0]?.id ?? null,
      category_id: null,
      cadence: 'monthly',
      source: 'auto_detected',
      direction: 'income',
      expected_amount_cents: 350000,
      currency: 'EUR',
      tolerance_bp: 500,
      billing_day: 29,
      last_seen_date: '2026-10-29',
      next_expected_date: '2026-11-29',
      previous_amount_cents: 350000,
      price_change_pct_bp: 0,
      status: 'confirmed',
      cancelled_at: null,
      notes: null,
      revision: 1803,
    },
  ];
}

function makeBriefFixture(): AiMonthlyBrief {
  return {
    id: BRIEF_ID,
    month: '2026-11',
    scope_key: 'all_eur',
    display_currency: 'EUR',
    summary_json: {
      headline: 'Épargne mensuelle bien orientée malgré une hausse Netflix.',
      highlights: ['Alimentation maîtrisée sur le mois.'],
      budget_warnings: ['Hausse détectée sur Netflix (+28,6 %).'],
      savings_note: 'Trajectoire positive à 6 mois.',
    },
    model_used: 'gemini-2.5-flash',
    data_revision: 1803,
    generated_at: '2026-11-25T10:00:00.000Z',
    revision: 1804,
  };
}

describe('Lot 4 — Analytique Monarch, Sankey Desktop, Simulateur Offline & Récurrents', () => {
  it('valide les contrats CSS Pixel 8 Portrait/Paysage, 320px et migration Delta Sync v2 (local_schema_version !== 2.0.0)', async () => {
    const html = `${readFileSync(INDEX_HTML_PATH, 'utf8')}\n${readFileSync(APP_CSS_PATH, 'utf8')}`;
    expect(html).toContain('.cf-recurring-layout');
    expect(html).toContain('.cf-cal-scroll');
    expect(html).toContain('.cf-cal-grid');
    expect(html).toContain('.cf-range-control');
    expect(html).toContain('.cf-cashflow-card');
    expect(html).toContain('minmax(352px, 1fr)');
    expect(html).toContain('--mobile-nav-height: 64px');
    expect(html).toContain('@media (min-width: 1024px)');
    expect(html).toContain('@media (orientation: landscape) and (max-height: 500px)');

    const series = makeRecurringFixtures();
    const brief = makeBriefFixture();

    const v1Seed = {
      ...INITIAL_SEED_DATASET,
      local_schema_version: '1.0.0',
      revision: 1482,
    };

    const requestedSince: string[] = [];
    const fetcher: FetchLike = async (input) => {
      const url = new URL(input, 'https://api.clairflux.local');
      requestedSince.push(url.searchParams.get('since') ?? '');
      const delta: DeltaSyncResponse = {
        schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
        since_revision: toSyncRevision(0),
        batch_end_revision: toSyncRevision(1804),
        latest_revision: toSyncRevision(1804),
        has_more: false,
        full_resync_required: false,
        server_time: '2026-11-30T10:00:00.000Z',
        accounts: { upserted: [...INITIAL_SEED_DATASET.accounts], deleted_ids: [] },
        transactions: { upserted: [...INITIAL_SEED_DATASET.transactions], deleted_ids: [] },
        transaction_notes: { upserted: [], deleted_transaction_ids: [] },
        categorization_rules: { upserted: [], deleted_ids: [] },
        recurring_series: { upserted: [...series], deleted_ids: [] },
        latest_ai_brief: brief,
        drive_sync_status: { last_run: null, files: [] },
        aggregates_snapshot: null,
      };
      return new Response(JSON.stringify(delta), { status: 200 });
    };

    const controller = createOfflineController(v1Seed, {
      store: createMemoryOfflineStore(),
      apiBaseUrl: 'https://api.clairflux.local',
      fetcher,
      initialOnline: true,
    });

    await controller.syncFromServer();
    expect(requestedSince).toEqual(['0']);
    const next = controller.getState().dataset;
    expect(next.local_schema_version).toBe(CLAIRFLUX_DELTA_SCHEMA_VERSION);
    expect(next.recurringSeries).toHaveLength(3);
    expect(next.latestAiBrief?.id).toBe(BRIEF_ID);
    expect(ClairFluxDatasetSchema.safeParse(next).success).toBe(true);

    const afterDelete = applyDeltaToDataset(next, {
      schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
      since_revision: toSyncRevision(1804),
      batch_end_revision: toSyncRevision(1805),
      latest_revision: toSyncRevision(1805),
      has_more: false,
      full_resync_required: false,
      server_time: '2026-11-30T10:05:00.000Z',
      accounts: { upserted: [], deleted_ids: [] },
      transactions: { upserted: [], deleted_ids: [] },
      transaction_notes: { upserted: [], deleted_transaction_ids: [] },
      categorization_rules: { upserted: [], deleted_ids: [] },
      recurring_series: { upserted: [], deleted_ids: [SERIES_ASSURANCE_ID] },
      drive_sync_status: { last_run: null, files: [] },
      aggregates_snapshot: null,
    });
    expect(afterDelete.recurringSeries).toHaveLength(2);
  });

  it('bloque les mutations récurrents et bilan IA hors-ligne et exécute les appels en ligne', async () => {
    const series = makeRecurringFixtures();
    const brief = makeBriefFixture();
    const calls: Array<{ readonly method: string; readonly path: string }> = [];

    const fetcher: FetchLike = async (input, init) => {
      const url = new URL(input, 'https://api.clairflux.local');
      calls.push({ method: init?.method ?? 'GET', path: url.pathname });
      if (init?.method === 'POST' && url.pathname === '/api/analytics/recurring') {
        return new Response(JSON.stringify({ series: series[1], latest_revision: 1810 }), {
          status: 201,
        });
      }
      if (init?.method === 'PATCH' && url.pathname.startsWith('/api/analytics/recurring/')) {
        return new Response(
          JSON.stringify({
            series: { ...series[0]!, status: 'confirmed', revision: 1811 },
            latest_revision: 1811,
          }),
          { status: 200 },
        );
      }
      if (init?.method === 'DELETE' && url.pathname.startsWith('/api/analytics/recurring/')) {
        return new Response(
          JSON.stringify({ deleted_series_id: SERIES_ASSURANCE_ID, latest_revision: 1812 }),
          { status: 200 },
        );
      }
      if (init?.method === 'POST' && url.pathname === '/api/ai/monthly-brief') {
        return new Response(
          JSON.stringify({ cached: false, brief, latest_revision: 1813 }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    const controller = createOfflineController(INITIAL_SEED_DATASET, {
      store: createMemoryOfflineStore(),
      apiBaseUrl: 'https://api.clairflux.local',
      fetcher,
      initialOnline: false,
    });

    expect(
      await controller.createRecurringSeries({
        display_name: 'Assurance Habitation MAIF',
        expected_amount_cents: -24000,
        currency: 'EUR',
        cadence: 'yearly',
        direction: 'expense',
        billing_day: 28,
        next_expected_date: '2026-11-28',
        tolerance_bp: 500,
      }),
    ).toEqual({ ok: false, message: RECURRING_OFFLINE_MESSAGE });
    expect(
      await controller.generateAiMonthlyBrief({
        month: '2026-11',
        scope: 'all_eur',
        force_regenerate: false,
      }),
    ).toEqual({ ok: false, message: AI_BRIEF_OFFLINE_MESSAGE });
    expect(calls).toHaveLength(0);

    await controller.setOnline(true);
    const created = await controller.createRecurringSeries({
      display_name: 'Assurance Habitation MAIF',
      expected_amount_cents: -24000,
      currency: 'EUR',
      cadence: 'yearly',
      direction: 'expense',
      billing_day: 28,
      next_expected_date: '2026-11-28',
      tolerance_bp: 500,
    });
    expect(created.ok).toBe(true);
    expect(controller.getState().dataset.recurringSeries).toHaveLength(1);

    const patched = await controller.updateRecurringSeries(SERIES_NETFLIX_ID, {
      status: 'confirmed',
    });
    expect(patched.ok).toBe(true);

    const deleted = await controller.deleteRecurringSeries(SERIES_ASSURANCE_ID);
    expect(deleted.ok).toBe(true);

    const briefRes = await controller.generateAiMonthlyBrief({
      month: '2026-11',
      scope: 'all_eur',
      force_regenerate: false,
    });
    expect(briefRes.ok).toBe(true);
    expect(controller.getState().dataset.latestAiBrief?.id).toBe(BRIEF_ID);
  });

  it('rend OverviewAnalyticsPanel (fallback mobile + simulateur offline + radar + bilan IA) et CashflowSankeyDesktop', () => {
    const dateBounds = resolveDateBounds(
      { preset: '1m' },
      INITIAL_SEED_DATASET.transactions,
      '2026-11-30',
    );
    const series = makeRecurringFixtures();
    const brief = makeBriefFixture();

    const mobileHtml = renderToStaticMarkup(
      createElement(OverviewAnalyticsPanel, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: INITIAL_SEED_DATASET.transactions,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        recurringSeries: series,
        latestAiBrief: brief,
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        dateBounds,
        startingBalanceCents: 412840,
        isOnline: false,
        isAiLoading: false,
        prefersReducedMotion: true,
        onOpenRecurringCalendar: () => undefined,
        onGenerateAiMonthlyBrief: async () => ({
          ok: true,
          message: 'OK',
          brief,
          cached: true,
        }),
      }),
    );

    expect(mobileHtml).toContain('Dépenses par catégorie');
    expect(mobileHtml).toContain('Cash Flow &amp; Taux d&#x27;épargne');
    expect(mobileHtml).toContain('Ventilation des flux (barres tactiles');
    expect(mobileHtml).toContain('Simulateur « Et si… » (100 % hors-ligne)');
    expect(mobileHtml).toContain('Radar des récurrents &amp; Top marchands');
    expect(mobileHtml).toContain('Gérer le calendrier →');
    expect(mobileHtml).toContain('Hausse +28,6 %');
    expect(mobileHtml).toContain('Bilan IA Mensuel Gemini');
    expect(mobileHtml).toContain(brief.summary_json.headline);
    expect(mobileHtml).toContain('Connexion requise');

    const cashflow = computeCashflowAndSankey({
      scope: 'all_eur',
      from: dateBounds.from,
      to: dateBounds.to,
      months: 6,
      categories: DEFAULT_FRENCH_CATEGORY_PACK,
      transactions: INITIAL_SEED_DATASET.transactions,
      accounts: INITIAL_SEED_DATASET.accounts,
    });
    const sankeyHtml = renderToStaticMarkup(
      createElement(CashflowSankeyDesktop, { cashflow }),
    );
    expect(sankeyHtml).toContain('Diagramme Sankey des flux de trésorerie');
    expect(sankeyHtml).toContain('viewBox="0 0 1120 500"');
    expect(sankeyHtml).toContain('Équivalent tabulaire des flux Sankey');

    // Isolation stricte usd_only et bank:* dans le Radar et doesBriefMatchContext
    const usdOnlySeries: RecurringSeries = {
      ...series[0]!,
      id: parseRecurringSeriesId('a1000000-0000-4000-8000-000000000099'),
      display_name: 'Cursor Pro USD',
      account_id: INITIAL_SEED_DATASET.accounts[2]?.id ?? null,
      currency: 'USD',
      status: 'confirmed',
    };
    const usdFiltered = filterScopedActiveRecurringSeries(
      [...series, usdOnlySeries],
      INITIAL_SEED_DATASET.accounts,
      'all',
      'usd_only',
    );
    expect(usdFiltered).toHaveLength(1);
    expect(usdFiltered[0]?.display_name).toBe('Cursor Pro USD');

    const revolutFiltered = filterScopedActiveRecurringSeries(
      [...series, usdOnlySeries],
      INITIAL_SEED_DATASET.accounts,
      'revolut',
      'eur_consolidated',
    );
    expect(revolutFiltered.some((s) => s.display_name === 'Netflix')).toBe(false);

    expect(doesBriefMatchContext(brief, '2026-11', 'all_eur')).toBe(true);
    expect(doesBriefMatchContext(brief, '2026-10', 'all_eur')).toBe(false);
    expect(doesBriefMatchContext(brief, '2026-11', 'usd_only')).toBe(false);

    const mismatchedBriefHtml = renderToStaticMarkup(
      createElement(OverviewAnalyticsPanel, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: INITIAL_SEED_DATASET.transactions,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        recurringSeries: [...series, usdOnlySeries],
        latestAiBrief: brief,
        bankFilter: 'all',
        currencyMode: 'usd_only',
        dateBounds,
        startingBalanceCents: 185000,
        isOnline: true,
        isAiLoading: false,
        prefersReducedMotion: true,
        onOpenRecurringCalendar: () => undefined,
        onGenerateAiMonthlyBrief: async () => ({
          ok: true,
          message: 'OK',
          brief,
          cached: true,
        }),
      }),
    );
    expect(mismatchedBriefHtml).toContain('Générer le bilan IA du mois');
    expect(mismatchedBriefHtml).toContain('Cursor Pro USD');
    expect(mismatchedBriefHtml).not.toContain('Assurance Habitation MAIF');
  });

  it('rend RecurringCalendarTab avec 3 compteurs lissés, include_income et filtre par jour, et sous-onglet Budget', () => {
    const series = makeRecurringFixtures();
    const paidTx: Transaction = {
      ...INITIAL_SEED_DATASET.transactions[0]!,
      id: '33333333-3333-4333-8333-333333333991' as Transaction['id'],
      booking_date: '2026-11-12',
      amount_cents: toCents(-1799),
      amount_eur_cents: toCents(-1799),
      recurring_series_id: SERIES_NETFLIX_ID,
    };

    const htmlDefault = renderToStaticMarkup(
      createElement(RecurringCalendarTab, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: [paidTx],
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        recurringSeries: series,
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        isOnline: true,
        initialMonth: '2026-11',
        initialIncludeIncome: false,
        onCreateSeries: async () => ({ ok: true, message: 'OK' }),
        onUpdateSeries: async () => ({ ok: true, message: 'OK' }),
        onDeleteSeries: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(htmlDefault).toContain('Total mensuel lissé');
    expect(htmlDefault).toContain('lissés d&#x27;échéances annuelles/trimestrielles');
    expect(htmlDefault).toContain('Déjà prélevé ce mois');
    expect(htmlDefault).toContain('Reste à venir d&#x27;ici fin de mois');
    expect(htmlDefault).toContain('Netflix');
    expect(htmlDefault).toContain('Assurance Habitation MAIF');
    expect(htmlDefault).toContain('Prélevé');
    expect(htmlDefault).toContain('À venir');
    expect(htmlDefault).toContain('Ajout manuel');
    expect(htmlDefault).toContain('Confirmer');
    expect(htmlDefault).toContain('Supprimer');
    expect(htmlDefault).not.toContain('Salaire Mensuel');

    const htmlWithIncomeAndDayFilter = renderToStaticMarkup(
      createElement(RecurringCalendarTab, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: [paidTx],
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        recurringSeries: series,
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        isOnline: false,
        initialMonth: '2026-11',
        initialIncludeIncome: true,
        initialSelectedDay: '2026-11-29',
        onCreateSeries: async () => ({ ok: true, message: 'OK' }),
        onUpdateSeries: async () => ({ ok: true, message: 'OK' }),
        onDeleteSeries: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(htmlWithIncomeAndDayFilter).toContain('Échéances du 2026-11-29');
    expect(htmlWithIncomeAndDayFilter).toContain('Tout le mois');
    expect(htmlWithIncomeAndDayFilter).toContain('Salaire Mensuel');
    expect(htmlWithIncomeAndDayFilter).toContain('Revenu');
    expect(htmlWithIncomeAndDayFilter).not.toContain('Assurance Habitation MAIF');

    const budgetTabHtml = renderToStaticMarkup(
      createElement(BudgetSection, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: [paidTx],
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        budgetConfigs: [],
        budgetMonthlyOverrides: [],
        recurringSeries: series,
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        isOnline: true,
        activeSubTab: 'recurring',
        onUpsertBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onDeleteBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onUpsertBudgetOverride: async () => ({ ok: true, message: 'OK' }),
      }),
    );
    expect(budgetTabHtml).toContain('Plan budgétaire');
    expect(budgetTabHtml).toContain('Récurrents &amp; Calendrier');
    expect(budgetTabHtml).toContain('Chargement du calendrier des récurrents');
  });
});
