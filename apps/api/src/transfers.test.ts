import { describe, expect, it } from 'vitest';
import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  toSyncRevision,
  type DetectedTransferPair,
} from '@clairflux/shared';
import {
  createApp,
  signSessionToken,
  type AppDependencies,
  type TransferReconciliationRepository,
} from './app.js';

const TEST_SESSION_SECRET = 'clairflux-test-session-secret-minimum-32-chars';
const FIXED_NOW = new Date('2026-12-08T14:00:00.000Z');
const DEBIT_TX_ID = '33333333-3333-4333-8333-333333333001';
const CREDIT_TX_ID = '33333333-3333-4333-8333-333333333002';
const GROUP_ID = '44444444-4444-4444-8444-444444444001';
const MISSING_GROUP_ID = '99999999-9999-4999-8999-999999999999';

function createToken(): string {
  const nowSec = Math.floor(FIXED_NOW.getTime() / 1000);
  return signSessionToken(
    {
      jti: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      client_kind: 'web',
      iat: nowSec - 60,
      exp: nowSec + 3600,
    },
    TEST_SESSION_SECRET,
  );
}

const SAMPLE_PENDING_PAIR: DetectedTransferPair = {
  pair_key: `${DEBIT_TX_ID}:${CREDIT_TX_ID}`,
  debit_tx_id: DEBIT_TX_ID,
  credit_tx_id: CREDIT_TX_ID,
  debit_account_id: '11111111-1111-4111-8111-111111111111',
  credit_account_id: '22222222-2222-4222-8222-222222222222',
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
  debit_label: 'VIREMENT REVOLUT',
  credit_label: 'Top up USD',
  match_kind: 'cross_currency_fx',
  tier: 'ambiguous_review',
  date_delta_days: 4,
  eur_delta_cents: 800,
  ai_confidence_bp: 7200,
  ai_reason: 'Hésitation : Virement interne (72 %) vs Opération externe (28 %).',
  ai_model: 'gemini-decision-1',
};

function makeDeps(transferReconciliationRepository?: TransferReconciliationRepository): AppDependencies {
  return {
    sessionSecret: TEST_SESSION_SECRET,
    now: () => FIXED_NOW,
    healthRepository: { async ping() { return true; } },
    accountsRepository: {
      async listAccounts() {
        return { accounts: [], latest_revision: toSyncRevision(1) };
      },
    },
    syncDeltaRepository: {
      async getDelta(query) {
        return {
          schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
          since_revision: query.since,
          batch_end_revision: toSyncRevision(1),
          latest_revision: toSyncRevision(1),
          has_more: false,
          full_resync_required: false,
          server_time: FIXED_NOW.toISOString(),
          accounts: { upserted: [], deleted_ids: [] },
          transactions: { upserted: [], deleted_ids: [] },
          transaction_notes: { upserted: [], deleted_transaction_ids: [] },
          categorization_rules: { upserted: [], deleted_ids: [] },
          drive_sync_status: { last_run: null, files: [] },
          aggregates_snapshot: null,
        };
      },
    },
    driveSyncService: {
      async triggerManualSync() {
        return { ok: false, reason: 'upstream_error', message: 'Non testé ici.' };
      },
    },
    ...(transferReconciliationRepository !== undefined ? { transferReconciliationRepository } : {}),
  };
}

describe('Inter-Account Transfer Reconciliation API (/api/transfers/*)', () => {
  it('enforces authentication and validates reconcile / resolve / unmark flows', async () => {
    let unmarked = false;
    const repo: TransferReconciliationRepository = {
      async reconcileTransfers() {
        return {
          auto_reconciled_count: 2,
          auto_reconciled_by_ai_count: 1,
          pending_review_pairs: [SAMPLE_PENDING_PAIR],
          latest_revision: toSyncRevision(2201),
        };
      },
      async resolveTransferPair(input) {
        if (input.debit_tx_id !== DEBIT_TX_ID || input.credit_tx_id !== CREDIT_TX_ID) {
          return { ok: false, reason: 'not_found', message: 'Introuvable.' };
        }
        return {
          ok: true,
          data: {
            resolved_pair_key: `${input.debit_tx_id}:${input.credit_tx_id}`,
            action: input.action,
            transfer_group_id: input.action === 'confirm_transfer' ? GROUP_ID : null,
            latest_revision: toSyncRevision(2202),
          },
        };
      },
      async unmarkTransferGroup(transferGroupId) {
        if (transferGroupId === MISSING_GROUP_ID || unmarked) {
          return { ok: false, reason: 'not_found', message: 'Groupe introuvable.' };
        }
        unmarked = true;
        return {
          ok: true,
          data: { unmarked_count: 2, latest_revision: toSyncRevision(2203) },
        };
      },
    };

    const app = createApp(makeDeps(repo));

    const unauth = await app.request('/api/transfers/reconcile', { method: 'POST' });
    expect(unauth.status).toBe(401);

    const headers = {
      Authorization: `Bearer ${createToken()}`,
      'Content-Type': 'application/json',
    };

    const reconcileRes = await app.request('/api/transfers/reconcile', {
      method: 'POST',
      headers,
      body: JSON.stringify({ use_ai: true }),
    });
    expect(reconcileRes.status).toBe(200);
    const reconcileJson = (await reconcileRes.json()) as {
      auto_reconciled_count: number;
      auto_reconciled_by_ai_count: number;
      pending_review_pairs: DetectedTransferPair[];
    };
    expect(reconcileJson.auto_reconciled_count).toBe(2);
    expect(reconcileJson.auto_reconciled_by_ai_count).toBe(1);
    expect(reconcileJson.pending_review_pairs).toHaveLength(1);

    // Confirm transfer
    const confirmRes = await app.request('/api/transfers/resolve', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        debit_tx_id: DEBIT_TX_ID,
        credit_tx_id: CREDIT_TX_ID,
        action: 'confirm_transfer',
      }),
    });
    expect(confirmRes.status).toBe(200);

    // Reject same debit/credit ID -> 400
    const sameIdRes = await app.request('/api/transfers/resolve', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        debit_tx_id: DEBIT_TX_ID,
        credit_tx_id: DEBIT_TX_ID,
        action: 'confirm_transfer',
      }),
    });
    expect(sameIdRes.status).toBe(400);

    // Unmark reversible group -> 200, then second call -> 404
    const unmarkRes = await app.request('/api/transfers/unmark', {
      method: 'POST',
      headers,
      body: JSON.stringify({ transfer_group_id: GROUP_ID }),
    });
    expect(unmarkRes.status).toBe(200);

    const unmarkMissing = await app.request('/api/transfers/unmark', {
      method: 'POST',
      headers,
      body: JSON.stringify({ transfer_group_id: MISSING_GROUP_ID }),
    });
    expect(unmarkMissing.status).toBe(404);
  });
});
