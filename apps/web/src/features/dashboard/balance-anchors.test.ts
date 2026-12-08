import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  parseBalanceAnchorId,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type Account,
  type BalanceAnchor,
  type DeltaSyncResponse,
  type Transaction,
} from '@clairflux/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { applyDeltaToDataset, type FetchLike } from '../../offline/deltaSyncEngine';
import { ClairFluxDatasetSchema, createMemoryOfflineStore } from '../../offline/indexedDbStore';
import {
  BALANCE_ANCHOR_OFFLINE_MESSAGE,
  createOfflineController,
} from '../../offline/useOfflineStore';
import { BalanceAnchorsDialog, parseDecimalMoneyToCents } from './BalanceAnchorsDialog';
import { DashboardCharts } from './DashboardCharts';
import {
  INITIAL_SEED_DATASET,
  buildCumulativeBalanceSeries,
  computeKpiMetrics,
  resolveDateBounds,
} from './types';

const ACC_BOURSO = INITIAL_SEED_DATASET.accounts[0]!;
const ACC_REVOLUT = INITIAL_SEED_DATASET.accounts[3]!;
const ANCHOR_1_ID = parseBalanceAnchorId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1');
const ANCHOR_2_ID = parseBalanceAnchorId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2');

describe('Lot 2C — Store hors-ligne, Delta Sync & Courbe/KPI ancrés sur soldes réels', () => {
  it('fusionne balance_anchors (upsert et delete) dans applyDeltaToDataset et valide ClairFluxDatasetSchema', () => {
    const anchor1: BalanceAnchor = {
      id: ANCHOR_1_ID,
      account_id: ACC_BOURSO.id,
      anchor_date: '2026-11-10',
      balance_cents: 400000,
      balance_eur_cents: 400000,
      currency: 'EUR',
      note: 'Point mi-novembre',
      revision: toSyncRevision(1500),
      updated_at: '2026-11-10T18:00:00.000Z',
    };

    const delta: DeltaSyncResponse = {
      schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
      since_revision: toSyncRevision(1482),
      batch_end_revision: toSyncRevision(1500),
      latest_revision: toSyncRevision(1500),
      has_more: false,
      full_resync_required: false,
      server_time: '2026-11-10T18:05:00.000Z',
      accounts: { upserted: [], deleted_ids: [] },
      transactions: { upserted: [], deleted_ids: [] },
      transaction_notes: { upserted: [], deleted_transaction_ids: [] },
      categorization_rules: { upserted: [], deleted_ids: [] },
      balance_anchors: { upserted: [anchor1], deleted_ids: [] },
      drive_sync_status: { last_run: null, files: [] },
      aggregates_snapshot: null,
    };

    const next = applyDeltaToDataset(INITIAL_SEED_DATASET, delta);
    expect(next.balanceAnchors).toHaveLength(1);
    expect(next.balanceAnchors?.[0]?.balance_cents).toBe(400000);
    expect(ClairFluxDatasetSchema.safeParse(next).success).toBe(true);

    const afterDelete = applyDeltaToDataset(next, {
      ...delta,
      since_revision: toSyncRevision(1500),
      batch_end_revision: toSyncRevision(1501),
      latest_revision: toSyncRevision(1501),
      balance_anchors: { upserted: [], deleted_ids: [ANCHOR_1_ID] },
    });
    expect(afterDelete.balanceAnchors).toHaveLength(0);
  });

  it('refuse upsertBalanceAnchor/deleteBalanceAnchor hors-ligne sans appel réseau et exécute en ligne', async () => {
    const calls: Array<{ method: string; path: string }> = [];
    const savedAnchor: BalanceAnchor = {
      id: ANCHOR_1_ID,
      account_id: ACC_BOURSO.id,
      anchor_date: '2026-11-15',
      balance_cents: 350000,
      balance_eur_cents: 350000,
      currency: 'EUR',
      note: 'Relevé vérifié',
      revision: toSyncRevision(1510),
      updated_at: '2026-11-15T12:00:00.000Z',
    };

    const fetcher: FetchLike = async (input, init) => {
      const url = new URL(input, 'https://api.clairflux.local');
      calls.push({ method: init?.method ?? 'GET', path: url.pathname });
      if (init?.method === 'POST' && url.pathname === '/api/balance-anchors') {
        return new Response(
          JSON.stringify({ anchor: savedAnchor, latest_revision: 1510 }),
          { status: 201 },
        );
      }
      if (init?.method === 'DELETE' && url.pathname.startsWith('/api/balance-anchors/')) {
        return new Response(
          JSON.stringify({ deleted_anchor_id: ANCHOR_1_ID, latest_revision: 1511 }),
          { status: 200 },
        );
      }
      if (url.pathname === '/api/sync/delta') {
        return new Response(
          JSON.stringify({
            schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
            since_revision: 1482,
            batch_end_revision: 1511,
            latest_revision: 1511,
            has_more: false,
            full_resync_required: false,
            server_time: '2026-11-15T12:05:00.000Z',
            accounts: { upserted: [], deleted_ids: [] },
            transactions: { upserted: [], deleted_ids: [] },
            transaction_notes: { upserted: [], deleted_transaction_ids: [] },
            categorization_rules: { upserted: [], deleted_ids: [] },
            balance_anchors: { upserted: [], deleted_ids: [] },
            drive_sync_status: { last_run: null, files: [] },
            aggregates_snapshot: null,
          }),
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
      await controller.upsertBalanceAnchor({
        account_id: ACC_BOURSO.id,
        anchor_date: '2026-11-15',
        balance_cents: 350000,
      }),
    ).toEqual({ ok: false, message: BALANCE_ANCHOR_OFFLINE_MESSAGE });
    expect(await controller.deleteBalanceAnchor(ANCHOR_1_ID)).toEqual({
      ok: false,
      message: BALANCE_ANCHOR_OFFLINE_MESSAGE,
    });
    expect(calls).toHaveLength(0);

    await controller.setOnline(true);
    const created = await controller.upsertBalanceAnchor({
      account_id: ACC_BOURSO.id,
      anchor_date: '2026-11-15',
      balance_cents: 350000,
      note: 'Relevé vérifié',
    });
    expect(created.ok).toBe(true);
    expect(controller.getState().dataset.balanceAnchors).toHaveLength(1);

    const deleted = await controller.deleteBalanceAnchor(ANCHOR_1_ID);
    expect(deleted.ok).toBe(true);
    expect(controller.getState().dataset.balanceAnchors).toHaveLength(0);
  });

  it('ancre buildCumulativeBalanceSeries (vue jour et mois) et computeKpiMetrics sur les soldes réels multi-dates', () => {
    const accounts: readonly Account[] = [
      { ...ACC_BOURSO, current_balance_cents: toCents(0), current_balance_eur_cents: toCents(0) },
      { ...ACC_REVOLUT, current_balance_cents: toCents(50000), current_balance_eur_cents: toCents(50000) },
    ];

    const transactions: readonly Transaction[] = [
      {
        ...INITIAL_SEED_DATASET.transactions[0]!,
        id: INITIAL_SEED_DATASET.transactions[0]!.id,
        account_id: ACC_BOURSO.id,
        bank: 'boursobank',
        booking_date: '2026-11-05',
        value_date: '2026-11-05',
        amount_cents: toCents(-5000),
        currency: 'EUR',
        fx_rate_micro: toFxRateMicro(1_000_000),
        amount_eur_cents: toCents(-5000),
      },
      {
        ...INITIAL_SEED_DATASET.transactions[1]!,
        id: INITIAL_SEED_DATASET.transactions[1]!.id,
        account_id: ACC_BOURSO.id,
        bank: 'boursobank',
        booking_date: '2026-11-12',
        value_date: '2026-11-12',
        amount_cents: toCents(-2500),
        currency: 'EUR',
        fx_rate_micro: toFxRateMicro(1_000_000),
        amount_eur_cents: toCents(-2500),
      },
    ];

    const anchors: readonly BalanceAnchor[] = [
      {
        id: ANCHOR_1_ID,
        account_id: ACC_BOURSO.id,
        anchor_date: '2026-11-10',
        balance_cents: 200000, // 2000.00 EUR at 2026-11-10
        balance_eur_cents: 200000,
        currency: 'EUR',
        note: null,
        revision: toSyncRevision(1),
        updated_at: '2026-11-10T18:00:00.000Z',
      },
      {
        id: ANCHOR_2_ID,
        account_id: ACC_BOURSO.id,
        anchor_date: '2026-11-15',
        balance_cents: 195000, // 1950.00 EUR real at 2026-11-15
        balance_eur_cents: 195000,
        currency: 'EUR',
        note: null,
        revision: toSyncRevision(2),
        updated_at: '2026-11-15T18:00:00.000Z',
      },
    ];

    const bounds = resolveDateBounds(
      { preset: 'custom', from: '2026-11-09', to: '2026-11-16' },
      transactions,
    );

    const series = buildCumulativeBalanceSeries(
      accounts,
      transactions,
      'boursobank',
      'eur_consolidated',
      bounds,
      anchors,
    );

    const pointNov10 = series.find((p) => p.month === '2026-11-10');
    const pointNov12 = series.find((p) => p.month === '2026-11-12');
    const pointNov15 = series.find((p) => p.month === '2026-11-15');
    expect(pointNov10?.closing_balance_cents).toBe(200000);
    expect(pointNov12?.closing_balance_cents).toBe(197500);
    expect(pointNov15?.closing_balance_cents).toBe(195000);

    // Total KPI across all accounts: Bourso anchored latest (195000) + Revolut unanchored (50000) = 245000
    const kpi = computeKpiMetrics(accounts, transactions, 'all', 'eur_consolidated', bounds, anchors);
    expect(kpi.balanceCents).toBe(245000);
  });

  it('rend DashboardCharts et BalanceAnchorsDialog avec états Réconcilié, Écart, parsing décimal et garde hors-ligne', () => {
    expect(parseDecimalMoneyToCents('2 450,50')).toBe(245050);
    expect(parseDecimalMoneyToCents('-642.10')).toBe(-64210);
    expect(parseDecimalMoneyToCents('abc')).toBeNull();

    const reconciledAnchors: readonly BalanceAnchor[] = [
      {
        id: ANCHOR_1_ID,
        account_id: ACC_BOURSO.id,
        anchor_date: '2026-11-10',
        balance_cents: 200000,
        balance_eur_cents: 200000,
        currency: 'EUR',
        note: 'Relevé mi-mois',
        revision: toSyncRevision(1),
        updated_at: '2026-11-10T18:00:00.000Z',
      },
      {
        id: ANCHOR_2_ID,
        account_id: ACC_BOURSO.id,
        anchor_date: '2026-11-15',
        balance_cents: 200000,
        balance_eur_cents: 200000,
        currency: 'EUR',
        note: 'Pointage final',
        revision: toSyncRevision(2),
        updated_at: '2026-11-15T18:00:00.000Z',
      },
    ];

    const bounds = resolveDateBounds(
      { preset: 'custom', from: '2026-11-01', to: '2026-11-30' },
      [],
    );

    const chartsReconciledHtml = renderToStaticMarkup(
      createElement(DashboardCharts, {
        accounts: [ACC_BOURSO],
        transactions: [],
        balanceAnchors: reconciledAnchors,
        bankFilter: 'boursobank',
        currencyMode: 'eur_consolidated',
        comparisonMode: 'none',
        dateBounds: bounds,
        isOnline: true,
        prefersReducedMotion: true,
        onChangeComparisonMode: () => undefined,
        onUpsertBalanceAnchor: async () => ({ ok: true, message: 'OK' }),
        onDeleteBalanceAnchor: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(chartsReconciledHtml).toContain('Soldes réels &amp; réconciliation');
    expect(chartsReconciledHtml).toContain('Ancré sur 1 compte(s) · Réconcilié');

    const discrepancyAnchors: readonly BalanceAnchor[] = [
      reconciledAnchors[0]!,
      {
        ...reconciledAnchors[1]!,
        balance_cents: 192500,
        balance_eur_cents: 192500,
      },
    ];

    const dialogDiscrepancyHtml = renderToStaticMarkup(
      createElement(BalanceAnchorsDialog, {
        open: true,
        accounts: [ACC_BOURSO],
        transactions: [],
        balanceAnchors: discrepancyAnchors,
        isOnline: false,
        onClose: () => undefined,
        onUpsertAnchor: async () => ({ ok: true, message: 'OK' }),
        onDeleteAnchor: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(dialogDiscrepancyHtml).toContain('Soldes réels de référence &amp; réconciliation');
    expect(dialogDiscrepancyHtml).toContain('Écart : -75,00');
    expect(dialogDiscrepancyHtml).toContain('Relevé PDF manquant ou opération non extraite');
    expect(dialogDiscrepancyHtml).toContain('Connexion requise');
  });
});
