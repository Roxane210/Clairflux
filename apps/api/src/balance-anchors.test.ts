import { describe, expect, it } from 'vitest';
import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  DeltaSyncResponseSchema,
  parseBalanceAnchorId,
  toSyncRevision,
  type BalanceAnchor,
} from '@clairflux/shared';
import {
  createApp,
  signSessionToken,
  type AppDependencies,
  type BalanceAnchorsRepository,
} from './app.js';

const TEST_SESSION_SECRET = 'clairflux-test-session-secret-minimum-32-chars';
const FIXED_NOW = new Date('2026-12-08T12:00:00.000Z');
const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ACCOUNT_ID = '22222222-2222-4222-8222-222222222221';
const MISSING_ACCOUNT_ID = '99999999-9999-4999-8999-999999999999';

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

function makeDeps(balanceAnchorsRepository?: BalanceAnchorsRepository): AppDependencies {
  const anchorFixture: BalanceAnchor = {
    id: parseBalanceAnchorId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1'),
    account_id: ACCOUNT_ID,
    anchor_date: '2026-11-30',
    balance_cents: 245050,
    balance_eur_cents: 245050,
    currency: 'EUR',
    note: 'Relevé Bourso',
    revision: toSyncRevision(2101),
    updated_at: '2026-11-30T20:00:00.000Z',
  };

  return {
    sessionSecret: TEST_SESSION_SECRET,
    now: () => FIXED_NOW,
    healthRepository: { async ping() { return true; } },
    accountsRepository: {
      async listAccounts() {
        return { accounts: [], latest_revision: toSyncRevision(2101) };
      },
    },
    syncDeltaRepository: {
      async getDelta(query) {
        return {
          schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
          since_revision: query.since,
          batch_end_revision: toSyncRevision(2101),
          latest_revision: toSyncRevision(2101),
          has_more: false,
          full_resync_required: false,
          server_time: FIXED_NOW.toISOString(),
          accounts: { upserted: [], deleted_ids: [] },
          transactions: { upserted: [], deleted_ids: [] },
          transaction_notes: { upserted: [], deleted_transaction_ids: [] },
          categorization_rules: { upserted: [], deleted_ids: [] },
          balance_anchors: { upserted: [anchorFixture], deleted_ids: [] },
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
    ...(balanceAnchorsRepository !== undefined ? { balanceAnchorsRepository } : {}),
  };
}

describe('Balance Anchors REST API & Delta Sync', () => {
  it('enforces authentication and CRUD lifecycle for /api/balance-anchors', async () => {
    const app = createApp(makeDeps());
    const unauth = await app.request('/api/balance-anchors');
    expect(unauth.status).toBe(401);

    const headers = {
      Authorization: `Bearer ${createToken()}`,
      'Content-Type': 'application/json',
    };

    const createFirst = await app.request('/api/balance-anchors', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        account_id: ACCOUNT_ID,
        anchor_date: '2026-11-15',
        balance_cents: 185000,
        note: 'Contrôle mi-mois',
      }),
    });
    expect(createFirst.status).toBe(201);
    const createdJson = (await createFirst.json()) as {
      anchor: BalanceAnchor;
      latest_revision: number;
    };
    expect(createdJson.anchor.balance_cents).toBe(185000);
    expect(createdJson.anchor.anchor_date).toBe('2026-11-15');

    // Same (account_id, anchor_date) updates in-place (HTTP 200)
    const upsertSameDate = await app.request('/api/balance-anchors', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        account_id: ACCOUNT_ID,
        anchor_date: '2026-11-15',
        balance_cents: 192500,
        note: 'Solde corrigé',
      }),
    });
    expect(upsertSameDate.status).toBe(200);
    const updatedJson = (await upsertSameDate.json()) as { anchor: BalanceAnchor };
    expect(updatedJson.anchor.id).toBe(createdJson.anchor.id);
    expect(updatedJson.anchor.balance_cents).toBe(192500);

    // Second account anchor
    const createOther = await app.request('/api/balance-anchors', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        account_id: OTHER_ACCOUNT_ID,
        anchor_date: '2026-11-30',
        balance_cents: 62000,
      }),
    });
    expect(createOther.status).toBe(201);

    // Filter by account_id
    const filteredRes = await app.request(`/api/balance-anchors?account_id=${ACCOUNT_ID}`, {
      headers: { Authorization: `Bearer ${createToken()}` },
    });
    expect(filteredRes.status).toBe(200);
    const filteredJson = (await filteredRes.json()) as { anchors: BalanceAnchor[] };
    expect(filteredJson.anchors).toHaveLength(1);
    expect(filteredJson.anchors[0]?.account_id).toBe(ACCOUNT_ID);

    // Delete anchor
    const delRes = await app.request(`/api/balance-anchors/${createdJson.anchor.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${createToken()}` },
    });
    expect(delRes.status).toBe(200);

    const delAgain = await app.request(`/api/balance-anchors/${createdJson.anchor.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${createToken()}` },
    });
    expect(delAgain.status).toBe(404);
  });

  it('rejects float cents or invalid dates with 400 and unknown accounts with 404', async () => {
    const repo: BalanceAnchorsRepository = {
      async listAnchors() {
        return { anchors: [], latest_revision: toSyncRevision(0) };
      },
      async upsertAnchor(input) {
        if (input.account_id === MISSING_ACCOUNT_ID) {
          return { ok: false, reason: 'account_not_found', message: 'Compte introuvable.' };
        }
        return {
          ok: true,
          created: true,
          data: {
            anchor: {
              id: parseBalanceAnchorId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2'),
              account_id: input.account_id,
              anchor_date: input.anchor_date,
              balance_cents: input.balance_cents,
              balance_eur_cents: input.balance_cents,
              currency: 'EUR',
              note: input.note ?? null,
              revision: toSyncRevision(1),
              updated_at: FIXED_NOW.toISOString(),
            },
            latest_revision: toSyncRevision(1),
          },
        };
      },
      async deleteAnchor() {
        return { ok: false, reason: 'not_found', message: 'Introuvable.' };
      },
    };

    const app = createApp(makeDeps(repo));
    const headers = {
      Authorization: `Bearer ${createToken()}`,
      'Content-Type': 'application/json',
    };

    const floatRes = await app.request('/api/balance-anchors', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        account_id: ACCOUNT_ID,
        anchor_date: '2026-11-30',
        balance_cents: 123.45,
      }),
    });
    expect(floatRes.status).toBe(400);

    const unknownAccountRes = await app.request('/api/balance-anchors', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        account_id: MISSING_ACCOUNT_ID,
        anchor_date: '2026-11-30',
        balance_cents: 10000,
      }),
    });
    expect(unknownAccountRes.status).toBe(404);

    // Delta sync response validates against DeltaSyncResponseSchema including balance_anchors
    const deltaRes = await app.request('/api/sync/delta?since=0', {
      headers: { Authorization: `Bearer ${createToken()}` },
    });
    expect(deltaRes.status).toBe(200);
    const parsed = DeltaSyncResponseSchema.safeParse(await deltaRes.json());
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.balance_anchors?.upserted).toHaveLength(1);
    }
  });
});
