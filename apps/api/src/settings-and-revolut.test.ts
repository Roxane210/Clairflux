import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  ConsolidateRevolutResultSchema,
  DEFAULT_GEMINI_4_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  GeminiKeyStatusSchema,
  GeminiModelSettingsSchema,
  TestGeminiKeyResponseSchema,
  toSyncRevision,
  type DeltaSyncResponse,
  type Gemini4Model,
  type GeminiThinkingLevel,
  type UpdateGeminiModelSettingsBody,
} from '@clairflux/shared';
import { describe, expect, it, vi } from 'vitest';
import { createApp, signSessionToken, type AppDependencies } from './app.js';
import { SESSION_COOKIE_NAME } from './routes/auth-routes.js';
import { decryptSecret, encryptSecret, maskApiKey } from './config/secret-crypto.js';
import {
  classifyRevolutAccountCanonical,
  computeRevolutDedupHash,
  selectBestTransactionIndex,
} from './db/consolidate-revolut.js';
import type { SettingsService } from './routes/contracts.js';

const TEST_SESSION_SECRET = 'clairflux-test-session-secret-minimum-32-chars';
const MASTER_TOKEN = 'internal-worker-token-minimum-32-characters';
const FIXED_NOW = new Date('2026-12-15T12:00:00.000Z');
const VALID_JTI = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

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

describe('secret-crypto AES-256-GCM', () => {
  it('chiffre, déchiffre et masque une clé sans jamais exposer le préfixe', () => {
    const sampleSecret = 'test-gemini-credential-xyz9876';
    const encrypted = encryptSecret(sampleSecret, MASTER_TOKEN);
    expect(encrypted.startsWith('v1:')).toBe(true);
    expect(encrypted).not.toContain(sampleSecret);
    expect(decryptSecret(encrypted, MASTER_TOKEN)).toBe(sampleSecret);
    expect(maskApiKey(sampleSecret)).toBe('••••9876');
    expect(() => decryptSecret(encrypted, 'wrong-master-token-32-chars-minimum')).toThrow();
  });
});

describe('classifyRevolutAccountCanonical & helpers de déduplication', () => {
  it('regroupe les variantes Revolut tout en séparant EUR, USD, Pockets, Invest et Cassiopée', () => {
    expect(
      classifyRevolutAccountCanonical({
        nickname: 'Relevé EUR',
        detectedName: 'Compte (monnaie électronique)',
        accountType: 'courant',
        externalRefMasked: 'FR76 1111',
        currency: 'EUR',
      }),
    ).toEqual({
      canonicalRef: 'REVOLUT-COURANT-EUR',
      canonicalAccountType: 'courant',
      canonicalNickname: 'Compte Courant Revolut',
    });

    expect(
      classifyRevolutAccountCanonical({
        nickname: 'Compte (dépôt à la demande) USD',
        detectedName: 'Relevé USD',
        accountType: 'multi_devises',
        externalRefMasked: 'US-22',
        currency: 'USD',
      }),
    ).toEqual({
      canonicalRef: 'REVOLUT-COURANT-USD',
      canonicalAccountType: 'courant',
      canonicalNickname: 'Compte Courant Revolut USD',
    });

    expect(
      classifyRevolutAccountCanonical({
        nickname: 'Pocket Epargne',
        detectedName: 'Pocket',
        accountType: 'coffre',
        externalRefMasked: 'PK-1',
        currency: 'EUR',
      }).canonicalRef,
    ).toBe('REVOLUT-POCKETS-EUR');

    expect(
      classifyRevolutAccountCanonical({
        nickname: 'Investissement USD',
        detectedName: 'Revolut Trading',
        accountType: 'autre',
        externalRefMasked: 'TR-1',
        currency: 'USD',
      }).canonicalRef,
    ).toBe('REVOLUT-INVEST-USD');

    expect(
      classifyRevolutAccountCanonical({
        nickname: 'Compte appartenant à Cassiopée',
        detectedName: 'Cassiopée',
        accountType: 'courant',
        externalRefMasked: 'CASS-EUR',
        currency: 'EUR',
      }).canonicalRef,
    ).toBe('REVOLUT-JUNIOR-CASSIOPEE-EUR');
  });

  it('calcule un dedup_hash normalisé stable et sélectionne la meilleure opération en doublon', () => {
    const hash1 = computeRevolutDedupHash({
      accountId: 'acc-1',
      currency: 'EUR',
      bookingDate: '2026-11-12',
      amountCents: -1450,
      rawLabel: 'Café   de la Gare ',
      occurrenceIndex: 0,
    });
    const hash2 = computeRevolutDedupHash({
      accountId: 'acc-1',
      currency: 'EUR',
      bookingDate: '2026-11-12',
      amountCents: -1450,
      rawLabel: 'CAFE DE LA GARE',
      occurrenceIndex: 0,
    });
    expect(hash1).toBe(hash2);

    const bestIdx = selectBestTransactionIndex([
      {
        hasNote: false,
        isManualCategory: true,
        categorySource: 'manual',
        transferGroupId: null,
        createdAtMs: 100,
      },
      {
        hasNote: true,
        isManualCategory: false,
        categorySource: 'rule',
        transferGroupId: null,
        createdAtMs: 200,
      },
    ]);
    expect(bestIdx).toBe(1);
  });
});

describe('Routes /api/settings/gemini-key et /api/accounts/consolidate-revolut', () => {
  function createSettingsHarness() {
    let source: 'env' | 'database' = 'env';
    let currentKey = 'env-default-key-1234';
    let updatedAt: string | null = null;
    let modelSource: 'default' | 'database' = 'default';
    let currentModel: Gemini4Model = DEFAULT_GEMINI_4_MODEL;
    let currentThinkingLevel: GeminiThinkingLevel = DEFAULT_GEMINI_THINKING_LEVEL;
    let modelUpdatedAt: string | null = null;

    const consolidateSpy = vi.fn(async () => ({
      groups_consolidated: 2,
      merged_accounts_count: 20,
      deduplicated_transactions_count: 85,
      reassigned_anchors_count: 1,
      remaining_revolut_accounts: 5,
      latest_revision: toSyncRevision(1501),
    }));

    const settingsService: SettingsService = {
      async getGeminiKeyStatus() {
        return {
          configured: true,
          source,
          masked_hint: maskApiKey(currentKey),
          updated_at: updatedAt,
        };
      },
      async updateGeminiKey(apiKey: string) {
        if (apiKey.includes('invalid')) {
          return {
            ok: false,
            reason: 'invalid_key',
            message: 'La clé saisie a été refusée par Gemini.',
          };
        }
        source = 'database';
        currentKey = apiKey;
        updatedAt = FIXED_NOW.toISOString();
        return {
          ok: true,
          status: {
            configured: true,
            source,
            masked_hint: maskApiKey(currentKey),
            updated_at: updatedAt,
          },
        };
      },
      async resetGeminiKey() {
        source = 'env';
        currentKey = 'env-default-key-1234';
        updatedAt = null;
        return {
          configured: true,
          source: 'env',
          masked_hint: maskApiKey(currentKey),
          updated_at: null,
        };
      },
      async testActiveGeminiKey() {
        return {
          valid: true,
          message: 'Clé Gemini active valide.',
          status_code: 200,
        };
      },
      async getGeminiModelSettings() {
        return {
          model: currentModel,
          thinking_level: currentThinkingLevel,
          source: modelSource,
          updated_at: modelUpdatedAt,
        };
      },
      async updateGeminiModelSettings(input: UpdateGeminiModelSettingsBody) {
        modelSource = 'database';
        currentModel = input.model;
        currentThinkingLevel = input.thinking_level;
        modelUpdatedAt = FIXED_NOW.toISOString();
        return {
          model: currentModel,
          thinking_level: currentThinkingLevel,
          source: modelSource,
          updated_at: modelUpdatedAt,
        };
      },
      async resetGeminiModelSettings() {
        modelSource = 'default';
        currentModel = DEFAULT_GEMINI_4_MODEL;
        currentThinkingLevel = DEFAULT_GEMINI_THINKING_LEVEL;
        modelUpdatedAt = null;
        return {
          model: currentModel,
          thinking_level: currentThinkingLevel,
          source: modelSource,
          updated_at: modelUpdatedAt,
        };
      },
    };

    const deps: AppDependencies = {
      sessionSecret: TEST_SESSION_SECRET,
      allowedWebOrigin: 'http://localhost:8080',
      now: () => FIXED_NOW,
      healthRepository: { async ping() { return true; } },
      accountsRepository: {
        async listAccounts() {
          return { accounts: [], latest_revision: toSyncRevision(1500) };
        },
        consolidateRevolutAccounts: consolidateSpy,
      },
      syncDeltaRepository: {
        async getDelta(query): Promise<DeltaSyncResponse> {
          return {
            schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
            since_revision: query.since,
            batch_end_revision: toSyncRevision(1500),
            latest_revision: toSyncRevision(1500),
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
          return {
            ok: false as const,
            reason: 'upstream_error' as const,
            message: 'Non utilisé',
          };
        },
      },
      settingsService,
    };

    return { app: createApp(deps), consolidateSpy };
  }

  it('gère le cycle complet GET/PUT/POST-test/DELETE de la clé Gemini sans jamais renvoyer le secret en clair', async () => {
    const { app } = createSettingsHarness();
    const token = createWebToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Clairflux-Client': 'web',
    };

    const unauth = await app.request('/api/settings/gemini-key');
    expect(unauth.status).toBe(401);

    const statusRes = await app.request('/api/settings/gemini-key', { headers });
    expect(statusRes.status).toBe(200);
    const statusBody = GeminiKeyStatusSchema.parse(await statusRes.json());
    expect(statusBody.source).toBe('env');
    expect(statusBody.masked_hint).toBe('••••1234');

    const badPut = await app.request('/api/settings/gemini-key', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ api_key: 'invalid-secret-9999' }),
    });
    expect(badPut.status).toBe(422);

    const newSecret = 'brand-new-secret-key-5678';
    const goodPut = await app.request('/api/settings/gemini-key', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ api_key: newSecret }),
    });
    expect(goodPut.status).toBe(200);
    const rawPutText = await goodPut.text();
    expect(rawPutText).not.toContain(newSecret);
    const putBody = GeminiKeyStatusSchema.parse(JSON.parse(rawPutText));
    expect(putBody.source).toBe('database');
    expect(putBody.masked_hint).toBe('••••5678');

    const testRes = await app.request('/api/settings/gemini-key/test', {
      method: 'POST',
      headers,
      body: '{}',
    });
    expect(testRes.status).toBe(200);
    expect(TestGeminiKeyResponseSchema.parse(await testRes.json()).valid).toBe(true);

    const resetRes = await app.request('/api/settings/gemini-key', {
      method: 'DELETE',
      headers,
    });
    expect(resetRes.status).toBe(200);
    const resetBody = GeminiKeyStatusSchema.parse(await resetRes.json());
    expect(resetBody.source).toBe('env');
    expect(resetBody.masked_hint).toBe('••••1234');
  });

  it('protège et déclenche POST /api/accounts/consolidate-revolut', async () => {
    const { app, consolidateSpy } = createSettingsHarness();
    const token = createWebToken();

    const unauth = await app.request('/api/accounts/consolidate-revolut', { method: 'POST' });
    expect(unauth.status).toBe(401);

    const okRes = await app.request('/api/accounts/consolidate-revolut', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-Clairflux-Client': 'web',
      },
      body: '{}',
    });
    expect(okRes.status).toBe(200);
    expect(consolidateSpy).toHaveBeenCalledTimes(1);
    const body = ConsolidateRevolutResultSchema.parse(await okRes.json());
    expect(body.merged_accounts_count).toBe(20);
    expect(body.remaining_revolut_accounts).toBe(5);
  });

  it('gère le cycle GET/PUT/DELETE /api/settings/gemini-model et valide le couple modèle/effort', async () => {
    const { app } = createSettingsHarness();
    const token = createWebToken();
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'X-Clairflux-Client': 'web',
    };

    const unauth = await app.request('/api/settings/gemini-model');
    expect(unauth.status).toBe(401);

    const unauthPut = await app.request('/api/settings/gemini-model', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gemini-4-neon', thinking_level: 'high' }),
    });
    expect(unauthPut.status).toBe(401);

    const unauthDelete = await app.request('/api/settings/gemini-model', {
      method: 'DELETE',
    });
    expect(unauthDelete.status).toBe(401);

    const csrfMismatchPut = await app.request('/api/settings/gemini-model', {
      method: 'PUT',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${token}`,
        Origin: 'https://evil.example',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ model: 'gemini-4-neon', thinking_level: 'high' }),
    });
    expect(csrfMismatchPut.status).toBe(403);

    const csrfMissingClientDelete = await app.request('/api/settings/gemini-model', {
      method: 'DELETE',
      headers: {
        Cookie: `${SESSION_COOKIE_NAME}=${token}`,
        Origin: 'http://localhost:8080',
      },
    });
    expect(csrfMissingClientDelete.status).toBe(403);

    const defaultRes = await app.request('/api/settings/gemini-model', { headers });
    expect(defaultRes.status).toBe(200);
    const defaultBody = GeminiModelSettingsSchema.parse(await defaultRes.json());
    expect(defaultBody).toEqual({
      model: 'gemini-helium',
      thinking_level: 'medium',
      source: 'default',
      updated_at: null,
    });

    const invalidCarbonXhigh = await app.request('/api/settings/gemini-model', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ model: 'gemini-4-carbon', thinking_level: 'xhigh' }),
    });
    expect(invalidCarbonXhigh.status).toBe(400);

    const invalidHydrogenMinimal = await app.request('/api/settings/gemini-model', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ model: 'gemini-4-hydrogen', thinking_level: 'minimal' }),
    });
    expect(invalidHydrogenMinimal.status).toBe(400);

    const invalidUnknownModel = await app.request('/api/settings/gemini-model', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ model: 'gemini-2.5-flash', thinking_level: 'low' }),
    });
    expect(invalidUnknownModel.status).toBe(400);

    const updateRes = await app.request('/api/settings/gemini-model', {
      method: 'PUT',
      headers,
      body: JSON.stringify({ model: 'gemini-4-neon', thinking_level: 'xhigh' }),
    });
    expect(updateRes.status).toBe(200);
    const updatedBody = GeminiModelSettingsSchema.parse(await updateRes.json());
    expect(updatedBody).toEqual({
      model: 'gemini-4-neon',
      thinking_level: 'xhigh',
      source: 'database',
      updated_at: FIXED_NOW.toISOString(),
    });

    const resetRes = await app.request('/api/settings/gemini-model', {
      method: 'DELETE',
      headers,
    });
    expect(resetRes.status).toBe(200);
    const resetBody = GeminiModelSettingsSchema.parse(await resetRes.json());
    expect(resetBody).toEqual({
      model: 'gemini-helium',
      thinking_level: 'medium',
      source: 'default',
      updated_at: null,
    });
  });
});
