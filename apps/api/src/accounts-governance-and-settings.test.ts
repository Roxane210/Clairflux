import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  MergeAccountsResultSchema,
  PendingAccountApprovalsListResponseSchema,
  ResolvePendingAccountApprovalResultSchema,
  parseAccountId,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type Account,
  type DeltaSyncResponse,
  type MergeAccountsBody,
  type PendingAccountApproval,
} from '@clairflux/shared';
import { describe, expect, it, vi } from 'vitest';
import { createApp, signSessionToken, type AppDependencies } from './app.js';
import {
  computeDeletedDedupHash,
  computeMergedDedupHash,
  pickLatestStatementAccount,
} from './db/merge-accounts.js';

const TEST_SESSION_SECRET = 'clairflux-test-session-secret-minimum-32-chars';
const FIXED_NOW = new Date('2026-12-15T12:00:00.000Z');
const VALID_JTI = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const ACC_REV_TARGET = parseAccountId('11111111-1111-4111-8111-111111111111');
const ACC_REV_SRC_1 = parseAccountId('11111111-1111-4111-8111-111111111112');
const ACC_BOURSO_1 = parseAccountId('22222222-2222-4222-8222-222222222221');

function createWebToken(): string {
  const nowSec = Math.floor(FIXED_NOW.getTime() / 1000);
  return signSessionToken(
    {
      jti: VALID_JTI,
      client_kind: 'web',
      iat: nowSec - 60,
      exp: nowSec + 3600,
    },
    TEST_SESSION_SECRET,
  );
}

describe('merge-accounts pure helpers (dedup_hash, soft-delete hash, NULLS LAST)', () => {
  it('calcule computeMergedDedupHash et computeDeletedDedupHash sans collision', () => {
    const h1 = computeMergedDedupHash({
      targetAccountId: ACC_REV_TARGET,
      currency: 'EUR',
      bookingDate: '2026-11-12',
      amountCents: -1450,
      rawLabel: 'Café   de la Gare',
      occurrenceIndex: 1,
    });
    const h2 = computeMergedDedupHash({
      targetAccountId: ACC_REV_TARGET,
      currency: 'EUR',
      bookingDate: '2026-11-12',
      amountCents: -1450,
      rawLabel: 'CAFE DE LA GARE',
      occurrenceIndex: 1,
    });
    const hOcc2 = computeMergedDedupHash({
      targetAccountId: ACC_REV_TARGET,
      currency: 'EUR',
      bookingDate: '2026-11-12',
      amountCents: -1450,
      rawLabel: 'CAFE DE LA GARE',
      occurrenceIndex: 2,
    });
    expect(h1).toBe(h2);
    expect(hOcc2).not.toBe(h1);
    expect(h1).toHaveLength(64);

    const hDel = computeDeletedDedupHash('tx-123');
    expect(hDel).toHaveLength(64);
    expect(hDel).not.toBe(h1);
  });

  it('choisit le relevé le plus récent NULLS LAST et conserve target en cas d’égalité', () => {
    const target = { id: ACC_REV_TARGET, lastStatementClosingDate: null as string | null };
    const srcWithDate = { id: ACC_REV_SRC_1, lastStatementClosingDate: '2026-11-30' };
    expect(pickLatestStatementAccount(target, [target, srcWithDate]).id).toBe(ACC_REV_SRC_1);

    const targetWithTie = { id: ACC_REV_TARGET, lastStatementClosingDate: '2026-11-30' };
    expect(pickLatestStatementAccount(targetWithTie, [targetWithTie, srcWithDate]).id).toBe(
      ACC_REV_TARGET,
    );

    const srcNull = { id: ACC_REV_SRC_1, lastStatementClosingDate: null as string | null };
    expect(pickLatestStatementAccount(target, [target, srcNull]).id).toBe(ACC_REV_TARGET);
  });
});

describe('Routes gouvernance comptes & budget_settings (v1.4.0 Lot 1)', () => {
  function createHarness() {
    let rev = 2000;
    const nextRev = () => {
      rev += 1;
      return toSyncRevision(rev);
    };

    const accountsList: Account[] = [
      {
        id: ACC_REV_TARGET,
        bank: 'revolut',
        account_type: 'courant',
        nickname: 'Revolut Principal',
        external_ref_masked: 'REVOLUT-COURANT-EUR',
        currency: 'EUR',
        current_balance_cents: toCents(120000),
        current_balance_eur_cents: toCents(120000),
        balance_updated_at: FIXED_NOW.toISOString(),
        revision: toSyncRevision(1900),
        updated_at: FIXED_NOW.toISOString(),
      },
      {
        id: ACC_REV_SRC_1,
        bank: 'revolut',
        account_type: 'coffre',
        nickname: 'Pockets EUR',
        external_ref_masked: 'REVOLUT-POCKETS-EUR',
        currency: 'EUR',
        current_balance_cents: toCents(30000),
        current_balance_eur_cents: toCents(30000),
        balance_updated_at: FIXED_NOW.toISOString(),
        revision: toSyncRevision(1901),
        updated_at: FIXED_NOW.toISOString(),
      },
      {
        id: ACC_BOURSO_1,
        bank: 'boursobank',
        account_type: 'courant',
        nickname: 'BoursoBank Principal',
        external_ref_masked: '****4709',
        currency: 'EUR',
        current_balance_cents: toCents(200000),
        current_balance_eur_cents: toCents(200000),
        balance_updated_at: FIXED_NOW.toISOString(),
        revision: toSyncRevision(1902),
        updated_at: FIXED_NOW.toISOString(),
      },
    ];

    const approvals: PendingAccountApproval[] = [
      {
        id: '91000000-0000-4000-8000-000000000001',
        bank: 'revolut',
        external_ref_masked: 'LT88••••0099',
        currency: 'EUR',
        detected_name: 'Revolut Epargne Bonus',
        account_type: 'epargne',
        closing_balance_cents: toCents(55000),
        statement_period_start: '2026-11-01',
        statement_period_end: '2026-11-30',
        drive_file_record_id: '81000000-0000-4000-8000-000000000001',
        drive_file_name: 'account-statement_2026-11.pdf',
        checkpoint_id: '71000000-0000-4000-8000-000000000001',
        transaction_count: 14,
        sample_transactions: [
          {
            booking_date: '2026-11-12',
            clean_label: 'Virement Pockets',
            amount_cents: toCents(25000),
            currency: 'EUR',
          },
        ],
        status: 'pending',
        resolved_account_id: null,
        revision: toSyncRevision(1990),
        created_at: FIXED_NOW.toISOString(),
        resolved_at: null,
      },
      {
        id: '91000000-0000-4000-8000-000000000002',
        bank: 'revolut',
        external_ref_masked: 'US77••••8800',
        currency: 'USD',
        detected_name: 'Revolut Trading USD',
        account_type: 'autre',
        closing_balance_cents: toCents(12000),
        statement_period_start: '2026-11-01',
        statement_period_end: '2026-11-30',
        drive_file_record_id: '81000000-0000-4000-8000-000000000001',
        drive_file_name: 'account-statement_2026-11.pdf',
        checkpoint_id: '71000000-0000-4000-8000-000000000001',
        transaction_count: 3,
        sample_transactions: [],
        status: 'pending',
        resolved_account_id: null,
        revision: toSyncRevision(1991),
        created_at: FIXED_NOW.toISOString(),
        resolved_at: null,
      },
    ];

    const mergeAccountsSpy = vi.fn(async (input: MergeAccountsBody) => {
      const target = accountsList.find((a) => a.id === input.target_account_id);
      if (!target) {
        return { ok: false as const, reason: 'not_found' as const, message: 'Introuvable.' };
      }
      for (const sid of input.source_account_ids) {
        const src = accountsList.find((a) => a.id === sid);
        if (!src) {
          return { ok: false as const, reason: 'not_found' as const, message: 'Introuvable.' };
        }
        if (src.bank !== target.bank || src.currency !== target.currency) {
          return {
            ok: false as const,
            reason: 'validation_error' as const,
            message: 'Banque et devise identiques requises.',
          };
        }
      }
      const nextRevVal = input.dry_run ? target.revision : nextRev();
      const summedCents =
        input.balance_mode === 'sum_balances'
          ? toCents(
              target.current_balance_cents +
                accountsList
                  .filter((a) => input.source_account_ids.includes(a.id))
                  .reduce((sum, a) => sum + a.current_balance_cents, 0),
            )
          : target.current_balance_cents;

      return {
        ok: true as const,
        data: {
          dry_run: input.dry_run,
          target_account: {
            ...target,
            nickname: input.target_nickname ?? target.nickname,
            current_balance_cents: summedCents,
            current_balance_eur_cents: summedCents,
            revision: nextRevVal,
          },
          merged_accounts_count: input.source_account_ids.length,
          reassigned_transactions_count: 18,
          deduplicated_transactions_count: 2,
          reassigned_anchors_count: 1,
          created_aliases_count: input.source_account_ids.length,
          latest_revision: nextRevVal,
        },
      };
    });

    const deps: AppDependencies = {
      sessionSecret: TEST_SESSION_SECRET,
      now: () => FIXED_NOW,
      healthRepository: { async ping() { return true; } },
      accountsRepository: {
        async listAccounts() {
          return { accounts: accountsList, latest_revision: toSyncRevision(rev) };
        },
        mergeAccounts: mergeAccountsSpy,
        async listPendingApprovals() {
          return {
            approvals: approvals.filter((a) => a.status === 'pending'),
            latest_revision: toSyncRevision(rev),
          };
        },
        async resolvePendingApproval(id, input) {
          const idx = approvals.findIndex((a) => a.id === id);
          if (idx < 0) {
            return { ok: false as const, reason: 'not_found' as const, message: 'Absente.' };
          }
          const existing = approvals[idx]!;
          if (existing.status !== 'pending') {
            return { ok: false as const, reason: 'conflict' as const, message: 'Déjà résolue.' };
          }
          const r = nextRev();
          if (input.action === 'reject') {
            const updated: PendingAccountApproval = {
              ...existing,
              status: 'rejected',
              revision: r,
              resolved_at: FIXED_NOW.toISOString(),
            };
            approvals[idx] = updated;
            return {
              ok: true as const,
              data: {
                approval: updated,
                resolved_approvals_count: 1,
                created_account: null,
                resumed_checkpoints_count: 0,
                worker_resume_pending: false,
                latest_revision: r,
              },
            };
          }
          const nextAccId =
            input.action === 'merge_existing'
              ? input.target_account_id
              : parseAccountId('33333333-3333-4333-8333-333333333333');
          const createdAcc: Account | null =
            input.action === 'create_new'
              ? {
                  id: nextAccId,
                  bank: existing.bank,
                  account_type: input.account_type,
                  nickname: input.nickname,
                  external_ref_masked: existing.external_ref_masked,
                  currency: existing.currency,
                  current_balance_cents: existing.closing_balance_cents,
                  current_balance_eur_cents: existing.closing_balance_cents,
                  balance_updated_at: FIXED_NOW.toISOString(),
                  revision: r,
                  updated_at: FIXED_NOW.toISOString(),
                }
              : null;
          const updated: PendingAccountApproval = {
            ...existing,
            status: input.action === 'merge_existing' ? 'merged_existing' : 'approved_new',
            resolved_account_id: nextAccId,
            revision: r,
            resolved_at: FIXED_NOW.toISOString(),
          };
          approvals[idx] = updated;
          return {
            ok: true as const,
            data: {
              approval: updated,
              resolved_approvals_count: 1,
              created_account: createdAcc,
              resumed_checkpoints_count: 0,
              worker_resume_pending: true,
              latest_revision: r,
            },
          };
        },
      },
      syncDeltaRepository: {
        async getDelta(query): Promise<DeltaSyncResponse> {
          return {
            schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
            since_revision: query.since,
            batch_end_revision: toSyncRevision(rev),
            latest_revision: toSyncRevision(rev),
            has_more: false,
            full_resync_required: false,
            server_time: FIXED_NOW.toISOString(),
            accounts: { upserted: [], deleted_ids: [] },
            transactions: { upserted: [], deleted_ids: [] },
            transaction_notes: { upserted: [], deleted_transaction_ids: [] },
            categorization_rules: { upserted: [], deleted_ids: [] },
            budget_settings: {
              monthly_savings_goal_cents: toCents(60000),
              revision: toSyncRevision(rev),
              updated_at: FIXED_NOW.toISOString(),
            },
            pending_account_approvals: approvals.filter((a) => a.revision > query.since),
            drive_sync_status: { last_run: null, files: [] },
            aggregates_snapshot: null,
          };
        },
      },
      driveSyncService: {
        async triggerManualSync() {
          return { ok: false as const, reason: 'upstream_error' as const, message: 'Stub' };
        },
      },
    };

    return { app: createApp(deps), approvals };
  }

  it('valide POST /api/accounts/merge (422 inter-banques, dry_run et sum_balances)', async () => {
    const { app } = createHarness();
    const token = createWebToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Clairflux-Client': 'web',
    };

    const crossBank = await app.request('/api/accounts/merge', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        target_account_id: ACC_REV_TARGET,
        source_account_ids: [ACC_BOURSO_1],
      }),
    });
    expect(crossBank.status).toBe(422);

    const preview = await app.request('/api/accounts/merge', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        target_account_id: ACC_REV_TARGET,
        source_account_ids: [ACC_REV_SRC_1],
        balance_mode: 'sum_balances',
        dry_run: true,
      }),
    });
    expect(preview.status).toBe(200);
    const parsedPreview = MergeAccountsResultSchema.parse(await preview.json());
    expect(parsedPreview.dry_run).toBe(true);
    expect(parsedPreview.target_account.current_balance_cents).toBe(150000);
    expect(parsedPreview.created_aliases_count).toBe(1);
  });

  it('gère GET/PUT /api/budgets/settings et le cycle pending-approvals + reject isolé + Delta Sync', async () => {
    const { app, approvals } = createHarness();
    const token = createWebToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Clairflux-Client': 'web',
    };

    const putGoal = await app.request('/api/budgets/settings', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ monthly_savings_goal_cents: 65000 }),
    });
    expect(putGoal.status).toBe(200);
    expect((await putGoal.json() as { monthly_savings_goal_cents: number }).monthly_savings_goal_cents).toBe(65000);

    const listPending = await app.request('/api/accounts/pending-approvals', { headers });
    expect(listPending.status).toBe(200);
    expect(PendingAccountApprovalsListResponseSchema.parse(await listPending.json()).approvals).toHaveLength(2);

    // Rejecting #1 MUST leave #2 on the same multi-account checkpoint still pending (B3)
    const rejectOne = await app.request(`/api/accounts/pending-approvals/${approvals[0]!.id}/resolve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action: 'reject' }),
    });
    expect(rejectOne.status).toBe(200);
    const rejParsed = ResolvePendingAccountApprovalResultSchema.parse(await rejectOne.json());
    expect(rejParsed.approval.status).toBe('rejected');

    const listPendingAfterReject = await app.request('/api/accounts/pending-approvals', { headers });
    expect(PendingAccountApprovalsListResponseSchema.parse(await listPendingAfterReject.json()).approvals).toHaveLength(1);

    // Resolving #2 as create_new returns worker_resume_pending cleanly if worker unreachable (B4)
    const createTwo = await app.request(`/api/accounts/pending-approvals/${approvals[1]!.id}/resolve`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        action: 'create_new',
        nickname: 'Trading USD Perso',
        account_type: 'autre',
      }),
    });
    expect(createTwo.status).toBe(200);
    const createdParsed = ResolvePendingAccountApprovalResultSchema.parse(await createTwo.json());
    expect(createdParsed.created_account?.nickname).toBe('Trading USD Perso');
    expect(createdParsed.worker_resume_pending).toBe(true);

    // Delta Sync returns BOTH resolved approvals on revision > 1995 (B2)
    const deltaRes = await app.request('/api/sync/delta?since=1995', { headers });
    expect(deltaRes.status).toBe(200);
    const deltaJson = (await deltaRes.json()) as DeltaSyncResponse;
    expect(deltaJson.pending_account_approvals).toHaveLength(2);
    expect(deltaJson.budget_settings?.monthly_savings_goal_cents).toBe(60000);
  });
});
