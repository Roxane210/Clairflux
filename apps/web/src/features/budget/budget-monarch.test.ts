import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FRENCH_CATEGORY_PACK,
  toCents,
  toSyncRevision,
  type BudgetConfig,
  type BudgetMonthlyOverride,
  type DeltaSyncResponse,
  type Transaction,
} from '@clairflux/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BottomTabBar, DesktopSidebar } from '../dashboard/DashboardChrome';
import { INITIAL_SEED_DATASET } from '../dashboard/types';
import { applyDeltaToDataset, type FetchLike } from '../../offline/deltaSyncEngine';
import { ClairFluxDatasetSchema, createMemoryOfflineStore } from '../../offline/indexedDbStore';
import {
  BUDGET_OFFLINE_MESSAGE,
  createOfflineController,
} from '../../offline/useOfflineStore';
import { BudgetSection } from './BudgetSection';

const CURRENT_DIR = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = resolve(CURRENT_DIR, '../../../index.html');
const APP_CSS_PATH = resolve(CURRENT_DIR, '../../styles/app.css');
const MAIN_TSX_PATH = resolve(CURRENT_DIR, '../../main.tsx');

const ROOT_ALIM_ID = 'c1000000-0000-4000-8000-000000000040';
const SUB_COURSES_ID = 'c1000000-0000-4000-8000-000000000041';
const ROOT_LOGEMENT_ID = 'c1000000-0000-4000-8000-000000000010';
const ROOT_VOYAGES_ID = 'c1000000-0000-4000-8000-000000000080';

function makeBudgetConfig(overrides: Partial<BudgetConfig> = {}): BudgetConfig {
  return {
    id: 'b1000000-0000-4000-8000-000000000001',
    category_id: ROOT_ALIM_ID,
    monthly_limit_cents: 50000,
    currency: 'EUR',
    rollover_enabled: true,
    rollover_start_month: '2026-10',
    rollover_cap_cents: null,
    is_active: true,
    revision: 1601,
    created_at: '2026-10-01T08:00:00.000Z',
    updated_at: '2026-10-01T08:00:00.000Z',
    ...overrides,
  };
}

function makeBudgetOverride(overrides: Partial<BudgetMonthlyOverride> = {}): BudgetMonthlyOverride {
  return {
    id: 'b2000000-0000-4000-8000-000000000001',
    budget_config_id: 'b1000000-0000-4000-8000-000000000001',
    category_id: ROOT_ALIM_ID,
    budget_month: '2026-11',
    override_limit_cents: 55000,
    rollover_adjustment_cents: 0,
    note: 'Réception familiale',
    revision: 1602,
    updated_at: '2026-11-02T10:00:00.000Z',
    ...overrides,
  };
}

describe('Lot 3 — Onglet Budget Monarch, Rollover, Vue Année & 4 Onglets', () => {
  it('expose les 4 onglets principaux (Synthèse, Budget, Transactions, Synchro) et la grille 4 colonnes mobile', () => {
    const html = `${readFileSync(INDEX_HTML_PATH, 'utf8')}\n${readFileSync(APP_CSS_PATH, 'utf8')}`;
    expect(html).toContain('grid-template-columns: repeat(4, minmax(0, 1fr))');
    expect(html).toContain('--mobile-nav-height: 64px');
    expect(html).toContain('[popover].cf-popover');
    expect(html).toContain('overscroll-behavior-x: contain');

    const mainTsx = readFileSync(MAIN_TSX_PATH, 'utf8');
    expect(mainTsx).toContain("budget: 'budget-heading'");
    expect(mainTsx).toContain('BudgetAlertsPanel');

    const bottomHtml = renderToStaticMarkup(
      createElement(BottomTabBar, {
        activeTab: { kind: 'budget' },
        pendingOutboxCount: 0,
        onSelectTab: () => undefined,
      }),
    );
    expect(bottomHtml).toContain('Synthèse');
    expect(bottomHtml).toContain('Budget');
    expect(bottomHtml).toContain('Transactions');
    expect(bottomHtml).toContain('Synchro');
    expect(bottomHtml).toContain('aria-current="page"');

    const railHtml = renderToStaticMarkup(
      createElement(DesktopSidebar, {
        activeTab: { kind: 'budget' },
        isOnline: true,
        revision: 1600,
        pendingOutboxCount: 0,
        onSelectTab: () => undefined,
      }),
    );
    expect(railHtml).toContain('Budget');
    expect(railHtml).toContain('Synchro');
  });

  it('valide ClairFluxDatasetSchema et fusionne budget_configs & budget_monthly_overrides dans applyDeltaToDataset', () => {
    const config = makeBudgetConfig();
    const override = makeBudgetOverride();

    const delta: DeltaSyncResponse = {
      since_revision: toSyncRevision(1482),
      batch_end_revision: toSyncRevision(1602),
      latest_revision: toSyncRevision(1602),
      has_more: false,
      full_resync_required: false,
      server_time: '2026-11-29T12:00:00.000Z',
      accounts: { upserted: [], deleted_ids: [] },
      transactions: { upserted: [], deleted_ids: [] },
      transaction_notes: { upserted: [], deleted_transaction_ids: [] },
      categorization_rules: { upserted: [], deleted_ids: [] },
      budget_configs: { upserted: [config], deleted_ids: [] },
      budget_monthly_overrides: { upserted: [override], deleted_ids: [] },
      drive_sync_status: { last_run: null, files: [] },
      aggregates_snapshot: null,
    };

    const next = applyDeltaToDataset(INITIAL_SEED_DATASET, delta);
    expect(next.budgetConfigs).toHaveLength(1);
    expect(next.budgetMonthlyOverrides).toHaveLength(1);
    expect(ClairFluxDatasetSchema.safeParse(next).success).toBe(true);
  });

  it('refuse les mutations budget hors-ligne sans requête réseau et exécute PUT/DELETE /api/budgets/* en ligne', async () => {
    const store = createMemoryOfflineStore();
    const calls: Array<{ method: string; path: string }> = [];
    const config = makeBudgetConfig();
    const override = makeBudgetOverride();

    const fetcher: FetchLike = async (input, init) => {
      const url = new URL(input, 'https://api.clairflux.local');
      calls.push({ method: init?.method ?? 'GET', path: url.pathname });

      if (init?.method === 'PUT' && url.pathname === '/api/budgets/configs/bulk') {
        return new Response(
          JSON.stringify({
            configs: [config],
            deleted_category_ids: [ROOT_LOGEMENT_ID],
            latest_revision: 1605,
          }),
          { status: 200 },
        );
      }
      if (init?.method === 'PUT' && url.pathname.startsWith('/api/budgets/configs/')) {
        return new Response(
          JSON.stringify({ config, subcaps_exceed_parent_warning: false, latest_revision: 1601 }),
          { status: 200 },
        );
      }
      if (init?.method === 'PUT' && url.pathname.startsWith('/api/budgets/overrides/')) {
        return new Response(
          JSON.stringify({ override, latest_revision: 1602 }),
          { status: 200 },
        );
      }
      if (init?.method === 'DELETE' && url.pathname.startsWith('/api/budgets/configs/')) {
        return new Response(
          JSON.stringify({ deleted_category_id: ROOT_ALIM_ID, latest_revision: 1603 }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/sync/delta') {
        const delta: DeltaSyncResponse = {
          since_revision: toSyncRevision(1482),
          batch_end_revision: toSyncRevision(1602),
          latest_revision: toSyncRevision(1602),
          has_more: false,
          full_resync_required: false,
          server_time: '2026-11-29T12:05:00.000Z',
          accounts: { upserted: [], deleted_ids: [] },
          transactions: { upserted: [], deleted_ids: [] },
          transaction_notes: { upserted: [], deleted_transaction_ids: [] },
          categorization_rules: { upserted: [], deleted_ids: [] },
          drive_sync_status: { last_run: null, files: [] },
          aggregates_snapshot: null,
        };
        return new Response(JSON.stringify(delta), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    };

    const controller = createOfflineController(INITIAL_SEED_DATASET, {
      store,
      apiBaseUrl: 'https://api.clairflux.local',
      fetcher,
      initialOnline: false,
    });

    expect(
      await controller.upsertBudgetConfig(ROOT_ALIM_ID, {
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: true,
        rollover_start_month: '2026-10',
        rollover_cap_cents: null,
        is_active: true,
      }),
    ).toEqual({ ok: false, message: BUDGET_OFFLINE_MESSAGE });
    expect(await controller.deleteBudgetConfig(ROOT_ALIM_ID)).toEqual({
      ok: false,
      message: BUDGET_OFFLINE_MESSAGE,
    });
    expect(
      await controller.upsertBudgetOverride(ROOT_ALIM_ID, '2026-11', {
        override_limit_cents: 55000,
        rollover_adjustment_cents: 0,
        note: 'Test',
      }),
    ).toEqual({ ok: false, message: BUDGET_OFFLINE_MESSAGE });
    expect(
      await controller.applyBudgetConfigsBatch({
        currency: 'EUR',
        items: [{ category_id: ROOT_ALIM_ID, monthly_limit_cents: 50000, rollover_enabled: false, is_active: true }],
      }),
    ).toEqual({ ok: false, message: BUDGET_OFFLINE_MESSAGE });
    expect(calls).toHaveLength(0);

    await controller.setOnline(true);
    const upserted = await controller.upsertBudgetConfig(ROOT_ALIM_ID, {
      monthly_limit_cents: 50000,
      currency: 'EUR',
      rollover_enabled: true,
      rollover_start_month: '2026-10',
      rollover_cap_cents: null,
      is_active: true,
    });
    expect(upserted.ok).toBe(true);
    expect(controller.getState().dataset.budgetConfigs).toHaveLength(1);

    const ovResult = await controller.upsertBudgetOverride(ROOT_ALIM_ID, '2026-11', {
      override_limit_cents: 55000,
      rollover_adjustment_cents: 0,
      note: 'Réception familiale',
    });
    expect(ovResult.ok).toBe(true);
    expect(controller.getState().dataset.budgetMonthlyOverrides).toHaveLength(1);

    const delResult = await controller.deleteBudgetConfig(ROOT_ALIM_ID);
    expect(delResult.ok).toBe(true);
    expect(controller.getState().dataset.budgetConfigs).toHaveLength(0);

    const batchResult = await controller.applyBudgetConfigsBatch({
      currency: 'EUR',
      items: [
        { category_id: ROOT_ALIM_ID, monthly_limit_cents: 50000, rollover_enabled: false, is_active: true },
        { category_id: ROOT_LOGEMENT_ID, monthly_limit_cents: 0, rollover_enabled: false, is_active: true },
      ],
    });
    expect(batchResult.ok).toBe(true);
    expect(controller.getState().dataset.budgetConfigs).toHaveLength(1);
    expect(controller.getState().dataset.budgetConfigs?.[0]?.category_id).toBe(ROOT_ALIM_ID);
  });

  it('rend BudgetSection avec Rollover, sous-plafond sans double-comptage, 3 groupes Monarch et garde hors-ligne', () => {
    const baseTx = INITIAL_SEED_DATASET.transactions[3];
    if (!baseTx) throw new Error('Seed transaction missing');

    const txs: readonly Transaction[] = [
      {
        ...baseTx,
        booking_date: '2026-10-12',
        amount_cents: toCents(-30000),
        amount_eur_cents: toCents(-30000),
        category_id: ROOT_ALIM_ID as Transaction['category_id'],
        subcategory_id: SUB_COURSES_ID as Transaction['subcategory_id'],
      },
      {
        ...baseTx,
        id: '33333333-3333-4333-8333-333333333499' as Transaction['id'],
        booking_date: '2026-11-10',
        amount_cents: toCents(-42000),
        amount_eur_cents: toCents(-42000),
        category_id: ROOT_ALIM_ID as Transaction['category_id'],
        subcategory_id: SUB_COURSES_ID as Transaction['subcategory_id'],
      },
    ];

    const configs: readonly BudgetConfig[] = [
      makeBudgetConfig({
        id: 'b1000000-0000-4000-8000-000000000001',
        category_id: ROOT_ALIM_ID,
        monthly_limit_cents: 50000,
        rollover_enabled: true,
        rollover_start_month: '2026-10',
      }),
      makeBudgetConfig({
        id: 'b1000000-0000-4000-8000-000000000002',
        category_id: SUB_COURSES_ID,
        monthly_limit_cents: 40000,
        rollover_enabled: false,
        rollover_start_month: null,
      }),
      makeBudgetConfig({
        id: 'b1000000-0000-4000-8000-000000000003',
        category_id: ROOT_LOGEMENT_ID,
        monthly_limit_cents: 100000,
        rollover_enabled: false,
        rollover_start_month: null,
      }),
      makeBudgetConfig({
        id: 'b1000000-0000-4000-8000-000000000004',
        category_id: ROOT_VOYAGES_ID,
        monthly_limit_cents: 25000,
        rollover_enabled: false,
        rollover_start_month: null,
      }),
    ];

    const html = renderToStaticMarkup(
      createElement(BudgetSection, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: txs,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        budgetConfigs: configs,
        budgetMonthlyOverrides: [],
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        isOnline: false,
        onUpsertBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onDeleteBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onUpsertBudgetOverride: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(html).toContain('Plan budgétaire');
    expect(html).toContain('Revenus − Dépenses = Reste à épargner');
    expect(html).toContain('Charges fixes');
    expect(html).toContain('Dépenses variables');
    expect(html).toContain('Non-mensuelles');
    expect(html).toContain('Alimentation');
    expect(html).toContain('Courses &amp; Supermarché');
    expect(html).toContain('Sous-plafond interne');
    expect(html).toContain('Rollover');
    expect(html).toContain('Mode hors-ligne');
    expect(html).toContain('Connexion requise');

    const yearHtml = renderToStaticMarkup(
      createElement(BudgetSection, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: txs,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        budgetConfigs: configs,
        budgetMonthlyOverrides: [],
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        isOnline: false,
        initialViewMode: 'year',
        onUpsertBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onDeleteBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onUpsertBudgetOverride: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(yearHtml).toContain('Vue Année 2026 (12 mois)');
    expect(yearHtml).toContain('Total annuel');
    expect(yearHtml).toContain('Dépassé');
  });

  it('rend le tableau Lot 4 par catégorie/sous-catégorie avec périodes Mois/Année/Custom, constructeur statistique, sliders +/- et rappel virements', () => {
    const baseTx = INITIAL_SEED_DATASET.transactions[3];
    if (!baseTx) throw new Error('Seed transaction missing');

    const CAT_INCOME_ID = 'c1000000-0000-4000-8000-000000000001';
    const txs: readonly Transaction[] = [
      {
        ...baseTx,
        id: '33333333-3333-4333-8333-333333333601' as Transaction['id'],
        booking_date: '2026-11-02',
        amount_cents: toCents(340000),
        amount_eur_cents: toCents(340000),
        category_id: CAT_INCOME_ID as Transaction['category_id'],
        subcategory_id: null,
        is_internal_transfer: false,
      },
      {
        ...baseTx,
        id: '33333333-3333-4333-8333-333333333602' as Transaction['id'],
        booking_date: '2026-11-08',
        amount_cents: toCents(-52000),
        amount_eur_cents: toCents(-52000),
        category_id: ROOT_ALIM_ID as Transaction['category_id'],
        subcategory_id: SUB_COURSES_ID as Transaction['subcategory_id'],
        is_internal_transfer: false,
      },
      {
        ...baseTx,
        id: '33333333-3333-4333-8333-333333333603' as Transaction['id'],
        booking_date: '2026-11-12',
        amount_cents: toCents(80000),
        amount_eur_cents: toCents(80000),
        category_id: CAT_INCOME_ID as Transaction['category_id'],
        subcategory_id: null,
        is_internal_transfer: true,
      },
    ];

    const customHtml = renderToStaticMarkup(
      createElement(BudgetSection, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: txs,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        budgetConfigs: [
          makeBudgetConfig({
            id: 'b1000000-0000-4000-8000-000000000010',
            category_id: CAT_INCOME_ID,
            monthly_limit_cents: 340000,
            rollover_enabled: false,
            rollover_start_month: null,
          }),
          makeBudgetConfig({
            id: 'b1000000-0000-4000-8000-000000000011',
            category_id: ROOT_ALIM_ID,
            monthly_limit_cents: 45000,
            rollover_enabled: false,
            rollover_start_month: null,
          }),
        ],
        budgetMonthlyOverrides: [],
        bankFilter: 'all',
        currencyMode: 'eur_consolidated',
        isOnline: true,
        pendingTransferPairCount: 2,
        initialViewMode: 'custom',
        onUpsertBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onApplyBudgetBatch: async () => ({ ok: true, message: 'Batch OK' }),
        onDeleteBudgetConfig: async () => ({ ok: true, message: 'OK' }),
        onUpsertBudgetOverride: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(customHtml).toContain('Personnalisée');
    expect(customHtml).toContain('type="date"');
    expect(customHtml).toContain('Statistiques historiques');
    expect(customHtml).toContain('Construire depuis l’historique');
    expect(customHtml).toContain('1 virement(s) inter-comptes exclus');
    expect(customHtml).toContain('2 paire(s) de virements possibles attendent votre confirmation');
    expect(customHtml).toContain('Catégorie / Sous-catégorie');
    expect(customHtml).toContain('Budget alloué (curseur ou +/-)');
    expect(customHtml).toContain('type="range"');
    expect(customHtml).toContain('inputMode="decimal"');
    expect(customHtml).toContain('Dépassement / Écart');
    expect(customHtml).toContain('Épargne prévue (Revenus + − Dépenses −)');
  });
});
