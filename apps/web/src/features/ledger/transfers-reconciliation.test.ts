import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type DetectedTransferPair,
  type Transaction,
} from '@clairflux/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { createMemoryOfflineStore } from '../../offline/indexedDbStore';
import {
  TRANSFER_OFFLINE_MESSAGE,
  createOfflineController,
} from '../../offline/useOfflineStore';
import { INITIAL_SEED_DATASET } from '../dashboard/types';
import { TransferReconciliationPanel } from './TransferReconciliationPanel';

const DEBIT_ID = '33333333-3333-4333-8333-333333333001';
const CREDIT_ID = '33333333-3333-4333-8333-333333333002';
const GROUP_ID = '44444444-4444-4444-8444-444444444001';

const SAMPLE_PAIR: DetectedTransferPair = {
  pair_key: `${DEBIT_ID}:${CREDIT_ID}`,
  debit_tx_id: DEBIT_ID,
  credit_tx_id: CREDIT_ID,
  debit_account_id: INITIAL_SEED_DATASET.accounts[0]!.id,
  credit_account_id: INITIAL_SEED_DATASET.accounts[4]!.id,
  debit_bank: 'boursobank',
  credit_bank: 'revolut',
  debit_date: '2026-11-10',
  credit_date: '2026-11-14',
  debit_amount_cents: -50000,
  credit_amount_cents: 53500,
  debit_currency: 'EUR',
  credit_currency: 'USD',
  debit_amount_eur_cents: -50000,
  credit_amount_eur_cents: 49200,
  debit_label: 'VIREMENT REVOLUT USD',
  credit_label: 'Top up USD',
  match_kind: 'cross_currency_fx',
  tier: 'ambiguous_review',
  date_delta_days: 4,
  eur_delta_cents: 800,
  ai_confidence_bp: 7400,
  ai_reason: 'Hésitation : Virement interne (74 %) vs Opération externe (26 %).',
  ai_model: 'gemini-decision-1',
};

describe('Lot 3D — Réconciliation hybride des virements inter-comptes (Web & Offline)', () => {
  it('bloque reconcileTransfers / resolveTransferPair / unmarkTransferGroup hors-ligne et exécute en ligne', async () => {
    const calls: Array<{ method: string; path: string }> = [];

    const controller = createOfflineController(INITIAL_SEED_DATASET, {
      store: createMemoryOfflineStore(),
      apiBaseUrl: 'https://api.clairflux.local',
      initialOnline: false,
      fetcher: async (input, init) => {
        const url = new URL(input, 'https://api.clairflux.local');
        calls.push({ method: init?.method ?? 'GET', path: url.pathname });

        if (url.pathname === '/api/transfers/reconcile') {
          return new Response(
            JSON.stringify({
              auto_reconciled_count: 1,
              auto_reconciled_by_ai_count: 0,
              pending_review_pairs: [SAMPLE_PAIR],
              latest_revision: 1600,
            }),
            { status: 200 },
          );
        }
        if (url.pathname === '/api/transfers/resolve') {
          return new Response(
            JSON.stringify({
              resolved_pair_key: SAMPLE_PAIR.pair_key,
              action: 'confirm_transfer',
              transfer_group_id: GROUP_ID,
              latest_revision: 1601,
            }),
            { status: 200 },
          );
        }
        if (url.pathname === '/api/transfers/unmark') {
          return new Response(
            JSON.stringify({ unmarked_count: 2, latest_revision: 1602 }),
            { status: 200 },
          );
        }
        if (url.pathname === '/api/sync/delta') {
          return new Response(
            JSON.stringify({
              schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
              since_revision: 1482,
              batch_end_revision: 1602,
              latest_revision: 1602,
              has_more: false,
              full_resync_required: false,
              server_time: '2026-12-08T14:00:00.000Z',
              accounts: { upserted: [], deleted_ids: [] },
              transactions: { upserted: [], deleted_ids: [] },
              transaction_notes: { upserted: [], deleted_transaction_ids: [] },
              categorization_rules: { upserted: [], deleted_ids: [] },
              drive_sync_status: { last_run: null, files: [] },
              aggregates_snapshot: null,
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      },
    });

    expect(await controller.reconcileTransfers(true)).toEqual({
      ok: false,
      message: TRANSFER_OFFLINE_MESSAGE,
    });
    expect(
      await controller.resolveTransferPair({
        debit_tx_id: DEBIT_ID,
        credit_tx_id: CREDIT_ID,
        action: 'confirm_transfer',
      }),
    ).toEqual({ ok: false, message: TRANSFER_OFFLINE_MESSAGE });
    expect(await controller.unmarkTransferGroup(GROUP_ID)).toEqual({
      ok: false,
      message: TRANSFER_OFFLINE_MESSAGE,
    });
    expect(calls).toHaveLength(0);

    await controller.setOnline(true);
    const reconcileOutcome = await controller.reconcileTransfers(true);
    expect(reconcileOutcome.ok).toBe(true);
    expect(controller.getState().pendingTransferPairs).toHaveLength(1);

    const resolveOutcome = await controller.resolveTransferPair({
      debit_tx_id: DEBIT_ID,
      credit_tx_id: CREDIT_ID,
      action: 'confirm_transfer',
    });
    expect(resolveOutcome.ok).toBe(true);
    expect(controller.getState().pendingTransferPairs).toHaveLength(0);

    const unmarkOutcome = await controller.unmarkTransferGroup(GROUP_ID);
    expect(unmarkOutcome.ok).toBe(true);
  });

  it('rend TransferReconciliationPanel avec banque, confiance gemini-decision-1, actions 1 clic, section annulable et garde hors-ligne', () => {
    const reconciledTx: Transaction = {
      ...INITIAL_SEED_DATASET.transactions[0]!,
      id: '33333333-3333-4333-8333-333333333099' as Transaction['id'],
      bank: 'boursobank',
      booking_date: '2026-11-05',
      clean_label: 'Virement mensuel Revolut',
      amount_cents: toCents(-100000),
      fx_rate_micro: toFxRateMicro(1_000_000),
      amount_eur_cents: toCents(-100000),
      is_internal_transfer: true,
      transfer_group_id: GROUP_ID,
      revision: toSyncRevision(1500),
    };

    const onlineHtml = renderToStaticMarkup(
      createElement(TransferReconciliationPanel, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: [reconciledTx],
        pendingTransferPairs: [SAMPLE_PAIR],
        isOnline: true,
        isAiLoading: false,
        onReconcileTransfers: async () => ({ ok: true, message: 'OK' }),
        onResolveTransferPair: async () => ({ ok: true, message: 'OK' }),
        onUnmarkTransferGroup: async () => ({ ok: true, message: 'OK' }),
      }),
    );

    expect(onlineHtml).toContain('Virements entre vos comptes');
    expect(onlineHtml).toContain('Analyser &amp; réconcilier (IA)');
    expect(onlineHtml).toContain('BoursoBank');
    expect(onlineHtml).toContain('Revolut');
    expect(onlineHtml).toContain('Confiance IA : 74 %');
    expect(onlineHtml).toContain('gemini-decision-1');
    expect(onlineHtml).toContain('Hésitation : Virement interne (74 %) vs Opération externe (26 %).');
    expect(onlineHtml).toContain('Confirmer transfert');
    expect(onlineHtml).toContain('C&#x27;est un vrai revenu / opération');
    expect(onlineHtml).toContain('Virements réconciliés (1 paire(s) annulable(s))');
    expect(onlineHtml).toContain('Annuler ce transfert');

    const offlineHtml = renderToStaticMarkup(
      createElement(TransferReconciliationPanel, {
        accounts: INITIAL_SEED_DATASET.accounts,
        transactions: [],
        pendingTransferPairs: [],
        isOnline: false,
        isAiLoading: false,
        onReconcileTransfers: async () => ({ ok: true, message: 'OK' }),
        onResolveTransferPair: async () => ({ ok: true, message: 'OK' }),
        onUnmarkTransferGroup: async () => ({ ok: true, message: 'OK' }),
      }),
    );
    expect(offlineHtml).toContain('Connexion requise');
  });
});
