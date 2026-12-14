import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_DRIVE_FOLDERS,
  ApiErrorEnvelopeSchema,
  BudgetPlanResponseSchema,
  BudgetYearPlanSchema,
  DEFAULT_FRENCH_CATEGORY_PACK,
  DeltaSyncResponseSchema,
  computeBudgetPlanForMonth,
  computeBudgetYearPlan,
  parseAccountId,
  parseCategoryId,
  parseDriveFileId,
  toCents,
  toSyncRevision,
  type BudgetConfig,
  type BudgetMonthlyOverride,
  type BudgetTransactionInput,
  type DeltaSyncResponse,
  type SyncRevision,
} from '@clairflux/shared';
import {
  createApp,
  signSessionToken,
  type AppDependencies,
  type BudgetItem,
  type BudgetMonarchRepository,
  type BudgetsRepository,
} from './app.js';
import { computeBudgetAlert } from './routes/contracts.js';

const TEST_SESSION_SECRET = 'clairflux-test-session-secret-minimum-32-chars';
const FIXED_NOW = new Date('2026-11-29T14:00:00.000Z');
const VALID_JTI = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const ACC_BOURSO_ID = parseAccountId('11111111-1111-4111-8111-111111111111');
const ACC_REVOLUT_USD_ID = parseAccountId('22222222-2222-4222-8222-222222222222');
const CAT_REVENUS_ID = parseCategoryId('c1000000-0000-4000-8000-000000000001');
const CAT_ALIM_ID = parseCategoryId('c1000000-0000-4000-8000-000000000040');
const SUB_COURSES_ID = parseCategoryId('c1000000-0000-4000-8000-000000000041');
const SUB_RESTAU_ID = parseCategoryId('c1000000-0000-4000-8000-000000000042');
const CAT_VOYAGES_ID = parseCategoryId('c1000000-0000-4000-8000-000000000080');
const UNKNOWN_CAT_ID = '99999999-9999-4999-8999-999999999999';

function createToken(): string {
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

function createMonarchBudgetHarness(options?: {
  useDefaultBudgetMonarchRepository?: boolean;
  extraTransactions?: BudgetTransactionInput[];
  extraAccounts?: Array<{ id: ReturnType<typeof parseAccountId>; bank: 'boursobank' | 'revolut'; currency: 'EUR' | 'USD' }>;
}) {
  let rev = 3000;
  const nextRev = (): SyncRevision => {
    rev += 1;
    return toSyncRevision(rev);
  };

  const categoriesById = new Map(DEFAULT_FRENCH_CATEGORY_PACK.map((c) => [c.id, c]));
  const configsMap = new Map<string, BudgetConfig>();
  const deletedConfigIds: string[] = [];
  const overridesMap = new Map<string, BudgetMonthlyOverride>();
  const deletedOverrideIds: string[] = [];
  const v1BudgetLimits = new Map<
    string,
    { category: string; limitCents: number; currency: 'EUR' | 'USD'; revision: SyncRevision; updatedAt: string }
  >();

  const transactions: BudgetTransactionInput[] = [
    // Revenus Nov 2026: +3500.00 EUR
    {
      id: '33333333-3333-4333-8333-333333333001',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-01',
      amount_cents: 350000,
      currency: 'EUR',
      amount_eur_cents: 350000,
      category_id: CAT_REVENUS_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
    },
    // Alimentation > Courses: Sept 400 EUR, Oct 450 EUR, Nov 300 EUR
    {
      id: '33333333-3333-4333-8333-333333333002',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-09-12',
      amount_cents: -40000,
      currency: 'EUR',
      amount_eur_cents: -40000,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_COURSES_ID,
      is_internal_transfer: false,
      deleted_at: null,
    },
    {
      id: '33333333-3333-4333-8333-333333333003',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-10-14',
      amount_cents: -45000,
      currency: 'EUR',
      amount_eur_cents: -45000,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_COURSES_ID,
      is_internal_transfer: false,
      deleted_at: null,
    },
    {
      id: '33333333-3333-4333-8333-333333333004',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-15',
      amount_cents: -30000,
      currency: 'EUR',
      amount_eur_cents: -30000,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_COURSES_ID,
      is_internal_transfer: false,
      deleted_at: null,
    },
    // Alimentation > Restaurants Nov 100 EUR (total Alimentation Nov = 400 EUR)
    {
      id: '33333333-3333-4333-8333-333333333005',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-18',
      amount_cents: -10000,
      currency: 'EUR',
      amount_eur_cents: -10000,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_RESTAU_ID,
      is_internal_transfer: false,
      deleted_at: null,
    },
    // Voyages & Vacances (non_monthly): Sept 100 EUR, Oct 50 EUR, Nov 120 EUR
    {
      id: '33333333-3333-4333-8333-333333333006',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-09-20',
      amount_cents: -10000,
      currency: 'EUR',
      amount_eur_cents: -10000,
      category_id: CAT_VOYAGES_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
    },
    {
      id: '33333333-3333-4333-8333-333333333007',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-10-20',
      amount_cents: -5000,
      currency: 'EUR',
      amount_eur_cents: -5000,
      category_id: CAT_VOYAGES_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
    },
    {
      id: '33333333-3333-4333-8333-333333333008',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-22',
      amount_cents: -12000,
      currency: 'EUR',
      amount_eur_cents: -12000,
      category_id: CAT_VOYAGES_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
    },
    // Transfert interne exclu
    {
      id: '33333333-3333-4333-8333-333333333009',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-25',
      amount_cents: -50000,
      currency: 'EUR',
      amount_eur_cents: -50000,
      category_id: CAT_ALIM_ID,
      subcategory_id: null,
      is_internal_transfer: true,
      deleted_at: null,
    },
    ...(options?.extraTransactions ?? []),
  ];

  const budgetMonarchRepository: BudgetMonarchRepository = {
    async getPlan(query) {
      const configs = [...configsMap.values()];
      const overrides = [...overridesMap.values()];
      const accounts = [
        { id: ACC_BOURSO_ID, bank: 'boursobank' as const, currency: 'EUR' as const },
        ...(options?.extraAccounts ?? []),
      ];

      if (query.view === 'year') {
        const yearPlan = computeBudgetYearPlan({
          year: query.year,
          scope: query.scope,
          categories: DEFAULT_FRENCH_CATEGORY_PACK,
          configs,
          overrides,
          transactions,
          accounts,
        });
        return {
          view: 'year',
          year_plan: yearPlan,
          latest_revision: rev,
        };
      }

      return computeBudgetPlanForMonth({
        month: query.month,
        scope: query.scope,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        configs,
        overrides,
        transactions,
        accounts,
        latest_revision: rev,
      });
    },

    async upsertConfig(categoryId, input) {
      const cat = categoriesById.get(parseCategoryId(categoryId));
      if (cat === undefined) {
        return { ok: false, reason: 'category_not_found', message: 'Catégorie introuvable.' };
      }

      const newRev = nextRev();
      const nowIso = FIXED_NOW.toISOString();
      const existing = configsMap.get(categoryId);
      const saved: BudgetConfig = {
        id: existing?.id ?? randomUUID(),
        category_id: categoryId,
        monthly_limit_cents: input.monthly_limit_cents,
        currency: input.currency,
        rollover_enabled: input.rollover_enabled,
        rollover_start_month: input.rollover_enabled ? (input.rollover_start_month ?? null) : null,
        rollover_cap_cents: input.rollover_cap_cents ?? null,
        is_active: input.is_active,
        revision: newRev,
        created_at: existing?.created_at ?? nowIso,
        updated_at: nowIso,
        deleted_at: null,
      };
      configsMap.set(categoryId, saved);

      if (cat.parent_id === null) {
        if (input.is_active && input.currency === 'EUR') {
          v1BudgetLimits.set(cat.name, {
            category: cat.name,
            limitCents: input.monthly_limit_cents,
            currency: 'EUR',
            revision: newRev,
            updatedAt: nowIso,
          });
        } else {
          v1BudgetLimits.delete(cat.name);
        }
      }

      const parentIdToCheck = cat.parent_id === null ? cat.id : cat.parent_id;
      const parentCfg = configsMap.get(parentIdToCheck);
      let subcapsExceedParentWarning = false;
      if (parentCfg !== undefined && parentCfg.is_active) {
        let subSum = 0;
        for (const cfg of configsMap.values()) {
          if (!cfg.is_active || cfg.currency !== parentCfg.currency) continue;
          const cfgCat = categoriesById.get(parseCategoryId(cfg.category_id));
          if (cfgCat?.parent_id === parentIdToCheck) {
            subSum += cfg.monthly_limit_cents;
          }
        }
        subcapsExceedParentWarning = subSum > parentCfg.monthly_limit_cents;
      }

      return {
        ok: true,
        data: {
          config: saved,
          subcaps_exceed_parent_warning: subcapsExceedParentWarning,
          latest_revision: newRev,
        },
      };
    },

    async bulkUpsertConfigs(input) {
      for (const item of input.items) {
        if (!categoriesById.has(parseCategoryId(item.category_id))) {
          return {
            ok: false,
            reason: 'category_not_found',
            message: `Catégorie introuvable (${item.category_id}).`,
          };
        }
      }

      const newRev = nextRev();
      const nowIso = FIXED_NOW.toISOString();
      const configs: BudgetConfig[] = [];
      const deletedCategoryIds: string[] = [];

      for (const item of input.items) {
        const cat = categoriesById.get(parseCategoryId(item.category_id));
        if (cat === undefined) continue;
        if (item.monthly_limit_cents === 0) {
          const existing = configsMap.get(item.category_id);
          if (existing !== undefined) {
            configsMap.delete(item.category_id);
            deletedConfigIds.push(existing.id);
          }
          if (cat.parent_id === null) {
            v1BudgetLimits.delete(cat.name);
          }
          deletedCategoryIds.push(item.category_id);
          continue;
        }
        const existing = configsMap.get(item.category_id);
        const saved: BudgetConfig = {
          id: existing?.id ?? randomUUID(),
          category_id: item.category_id,
          monthly_limit_cents: item.monthly_limit_cents,
          currency: input.currency,
          rollover_enabled: item.rollover_enabled,
          rollover_start_month: item.rollover_enabled ? (item.rollover_start_month ?? null) : null,
          rollover_cap_cents: item.rollover_cap_cents ?? null,
          is_active: item.is_active,
          revision: newRev,
          created_at: existing?.created_at ?? nowIso,
          updated_at: nowIso,
          deleted_at: null,
        };
        configsMap.set(item.category_id, saved);
        configs.push(saved);
      }

      return {
        ok: true,
        data: {
          configs,
          deleted_category_ids: deletedCategoryIds,
          latest_revision: newRev,
        },
      };
    },

    async deleteConfig(categoryId) {
      const existing = configsMap.get(categoryId);
      if (existing === undefined) {
        return { ok: false, reason: 'not_found', message: 'Configuration introuvable.' };
      }
      const newRev = nextRev();
      configsMap.delete(categoryId);
      deletedConfigIds.push(existing.id);

      for (const [key, ov] of overridesMap.entries()) {
        if (ov.budget_config_id === existing.id) {
          overridesMap.delete(key);
          deletedOverrideIds.push(ov.id);
        }
      }

      const cat = categoriesById.get(parseCategoryId(categoryId));
      if (cat !== undefined && cat.parent_id === null) {
        v1BudgetLimits.delete(cat.name);
      }

      return {
        ok: true,
        data: {
          deleted_category_id: categoryId,
          latest_revision: newRev,
        },
      };
    },

    async upsertOverride(categoryId, month, input) {
      const cfg = configsMap.get(categoryId);
      if (cfg === undefined) {
        return { ok: false, reason: 'config_not_found', message: 'Configuration introuvable.' };
      }

      const newRev = nextRev();
      const key = `${categoryId}|${month}`;
      const existing = overridesMap.get(key);
      const saved: BudgetMonthlyOverride = {
        id: existing?.id ?? randomUUID(),
        budget_config_id: cfg.id,
        category_id: categoryId,
        budget_month: month,
        override_limit_cents: input.override_limit_cents ?? null,
        rollover_adjustment_cents: input.rollover_adjustment_cents,
        note: input.note ?? null,
        revision: newRev,
        updated_at: FIXED_NOW.toISOString(),
        deleted_at: null,
      };
      overridesMap.set(key, saved);

      return {
        ok: true,
        data: {
          override: saved,
          latest_revision: newRev,
        },
      };
    },
  };

  const budgetsRepository: BudgetsRepository = {
    async listBudgets(query) {
      const items: BudgetItem[] = [...v1BudgetLimits.values()].map((entry) => {
        const alert = computeBudgetAlert(toCents(0), toCents(entry.limitCents));
        return {
          category: entry.category,
          monthly_limit_cents: toCents(entry.limitCents),
          currency: entry.currency,
          spent_cents: toCents(0),
          remaining_cents: alert.remaining_cents,
          usage_percent: alert.usage_percent,
          alert_status: alert.status,
          revision: entry.revision,
          updated_at: entry.updatedAt,
        };
      });
      return {
        month: query.month,
        budgets: items,
        latest_revision: toSyncRevision(rev),
      };
    },
    async upsertBudget(input) {
      const newRev = nextRev();
      const nowIso = FIXED_NOW.toISOString();
      v1BudgetLimits.set(input.category, {
        category: input.category,
        limitCents: input.monthly_limit_cents,
        currency: input.currency,
        revision: newRev,
        updatedAt: nowIso,
      });
      const alert = computeBudgetAlert(toCents(0), input.monthly_limit_cents);
      return {
        budget: {
          category: input.category,
          monthly_limit_cents: input.monthly_limit_cents,
          currency: input.currency,
          spent_cents: toCents(0),
          remaining_cents: alert.remaining_cents,
          usage_percent: alert.usage_percent,
          alert_status: alert.status,
          revision: newRev,
          updated_at: nowIso,
        },
        latest_revision: newRev,
      };
    },
    async deleteBudget(category) {
      if (!v1BudgetLimits.has(category)) {
        return null;
      }
      v1BudgetLimits.delete(category);
      return {
        deleted_category: category,
        latest_revision: nextRev(),
      };
    },
  };

  const deps: AppDependencies = {
    sessionSecret: TEST_SESSION_SECRET,
    now: () => FIXED_NOW,
    healthRepository: { async ping() { return true; } },
    accountsRepository: {
      async listAccounts() {
        return { accounts: [], latest_revision: toSyncRevision(rev) };
      },
    },
    budgetsRepository,
    ...(options?.useDefaultBudgetMonarchRepository ? {} : { budgetMonarchRepository }),
    syncDeltaRepository: {
      async getDelta(query): Promise<DeltaSyncResponse> {
        return {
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
          budget_configs: {
            upserted: [...configsMap.values()].filter((c) => c.revision > query.since),
            deleted_ids: deletedConfigIds,
          },
          budget_monthly_overrides: {
            upserted: [...overridesMap.values()].filter((o) => o.revision > query.since),
            deleted_ids: deletedOverrideIds,
          },
          drive_sync_status: {
            last_run: null,
            files: [
              {
                drive_file_id: parseDriveFileId('1Bourso_2026_11'),
                drive_folder_id: ALLOWED_DRIVE_FOLDERS.boursobank,
                bank: 'boursobank',
                file_name: 'Bourso_2026_11.pdf',
                status: 'committed',
                attempt_count: 1,
                error_code: null,
                error_message: null,
                archive_status: 'archived',
                archive_error_message: null,
                archived_at: FIXED_NOW.toISOString(),
                revision: toSyncRevision(2990),
                updated_at: FIXED_NOW.toISOString(),
              },
            ],
          },
          aggregates_snapshot: null,
        };
      },
    },
    driveSyncService: {
      async triggerManualSync() {
        return { ok: false, reason: 'upstream_error', message: 'Non utilisé dans ce test' };
      },
    },
  };

  return { app: createApp(deps) };
}

describe('ClairFlux API — Lot 3 Budget Monarch, Rollover & Overrides (/api/budgets/*)', () => {
  it('exige 401 UNAUTHORIZED sur les 4 routes Monarch sans session', async () => {
    const { app } = createMonarchBudgetHarness();
    const endpoints: ReadonlyArray<{ path: string; method?: string }> = [
      { path: '/api/budgets/plan' },
      { path: `/api/budgets/configs/${CAT_ALIM_ID}`, method: 'PUT' },
      { path: `/api/budgets/configs/${CAT_ALIM_ID}`, method: 'DELETE' },
      { path: `/api/budgets/overrides/${CAT_ALIM_ID}/2026-11`, method: 'PUT' },
    ];

    for (const ep of endpoints) {
      const res = await app.request(ep.path, {
        ...(ep.method !== undefined ? { method: ep.method } : {}),
      });
      expect(res.status).toBe(401);
      expect(ApiErrorEnvelopeSchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
    }
  });

  it('gère PUT/DELETE /api/budgets/configs/:categoryId (422 rollover sans start_month, 404, subcaps_exceed_parent_warning, miroir v1)', async () => {
    const { app } = createMonarchBudgetHarness();
    const token = createToken();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // 422 si rollover_enabled=true sans rollover_start_month
    const invalidRolloverRes = await app.request(`/api/budgets/configs/${CAT_ALIM_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: true,
      }),
    });
    expect(invalidRolloverRes.status).toBe(422);
    expect(ApiErrorEnvelopeSchema.parse(await invalidRolloverRes.json()).error.code).toBe(
      'VALIDATION_ERROR',
    );

    // 404 catégorie inconnue
    const unknownCatRes = await app.request(`/api/budgets/configs/${UNKNOWN_CAT_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        monthly_limit_cents: 50000,
        currency: 'EUR',
      }),
    });
    expect(unknownCatRes.status).toBe(404);

    // Création config parent Alimentation (500 EUR) -> miroir v1 présent
    const parentRes = await app.request(`/api/budgets/configs/${CAT_ALIM_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: false,
      }),
    });
    expect(parentRes.status).toBe(200);
    const parentBody = (await parentRes.json()) as {
      config: BudgetConfig;
      subcaps_exceed_parent_warning: boolean;
      latest_revision: SyncRevision;
    };
    expect(parentBody.subcaps_exceed_parent_warning).toBe(false);
    expect(parentBody.config.monthly_limit_cents).toBe(50000);

    // Vérifier rétrocompatibilité GET /api/budgets v1
    const v1ListRes = await app.request('/api/budgets?month=2026-11', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(v1ListRes.status).toBe(200);
    const v1ListBody = (await v1ListRes.json()) as { budgets: BudgetItem[] };
    expect(v1ListBody.budgets.some((b) => b.category === 'Alimentation' && b.monthly_limit_cents === 50000)).toBe(true);

    // Ajout sous-plafond Courses = 400 EUR (400 <= 500 -> warning false)
    const sub1Res = await app.request(`/api/budgets/configs/${SUB_COURSES_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ monthly_limit_cents: 40000, currency: 'EUR' }),
    });
    expect(sub1Res.status).toBe(200);
    expect(((await sub1Res.json()) as { subcaps_exceed_parent_warning: boolean }).subcaps_exceed_parent_warning).toBe(false);

    // Ajout sous-plafond Restaurants = 200 EUR (400 + 200 = 600 > 500 -> warning true)
    const sub2Res = await app.request(`/api/budgets/configs/${SUB_RESTAU_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ monthly_limit_cents: 20000, currency: 'EUR' }),
    });
    expect(sub2Res.status).toBe(200);
    expect(((await sub2Res.json()) as { subcaps_exceed_parent_warning: boolean }).subcaps_exceed_parent_warning).toBe(true);

    // Suppression config Restaurants -> 200
    const delRes = await app.request(`/api/budgets/configs/${SUB_RESTAU_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { deleted_category_id: string };
    expect(delBody.deleted_category_id).toBe(SUB_RESTAU_ID);

    // Suppression config absente -> 404
    const delMissingRes = await app.request(`/api/budgets/configs/${SUB_RESTAU_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delMissingRes.status).toBe(404);
  });

  it('gère overrides mensuels, rollover multi-mois, zéro double-comptage (view=month), view=year (12 mois) et Delta Sync', async () => {
    const { app } = createMonarchBudgetHarness();
    const token = createToken();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    // Override sans config -> 404
    const missingOvRes = await app.request(`/api/budgets/overrides/${CAT_VOYAGES_ID}/2026-11`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ override_limit_cents: 30000, rollover_adjustment_cents: 0 }),
    });
    expect(missingOvRes.status).toBe(404);

    // Config parent Alimentation = 500 EUR
    await app.request(`/api/budgets/configs/${CAT_ALIM_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ monthly_limit_cents: 50000, currency: 'EUR', rollover_enabled: false }),
    });

    // Sous-plafond Courses = 400 EUR (sous Alimentation -> NE DOIT PAS être double-compté!)
    await app.request(`/api/budgets/configs/${SUB_COURSES_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ monthly_limit_cents: 40000, currency: 'EUR', rollover_enabled: false }),
    });

    // Config Voyages & Vacances = 200 EUR/mois avec rollover depuis 2026-09 et cap 250 EUR
    await app.request(`/api/budgets/configs/${CAT_VOYAGES_ID}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        monthly_limit_cents: 20000,
        currency: 'EUR',
        rollover_enabled: true,
        rollover_start_month: '2026-09',
        rollover_cap_cents: 25000,
      }),
    });

    // Ajustement mensuel sur Voyages en 2026-11 : +50 EUR de bonus exceptionnel
    const ovRes = await app.request(`/api/budgets/overrides/${CAT_VOYAGES_ID}/2026-11`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        override_limit_cents: 25000,
        rollover_adjustment_cents: 5000,
        note: 'Rallonge pont de novembre',
      }),
    });
    expect(ovRes.status).toBe(200);

    // Calcul attendu Voyages 2026-09 -> 2026-11 :
    // - Sept: limit 20000, spent 10000 -> avail 10000
    // - Oct: carry 10000, limit 20000, spent 5000 -> avail 25000 (<= cap 25000)
    // - Nov: base_carry 25000 + adj 5000 = carried 30000, effective_limit 25000, spent 12000 -> avail 43000
    const monthPlanRes = await app.request(
      '/api/budgets/plan?month=2026-11&scope=all_eur&view=month',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(monthPlanRes.status).toBe(200);
    const monthPlan = BudgetPlanResponseSchema.parse(await monthPlanRes.json());

    const alimItem = monthPlan.items.find((i) => i.category_id === CAT_ALIM_ID);
    const coursesItem = monthPlan.items.find((i) => i.category_id === SUB_COURSES_ID);
    const voyagesItem = monthPlan.items.find((i) => i.category_id === CAT_VOYAGES_ID);

    expect(alimItem?.spent_cents).toBe(40000); // Courses (300) + Restau (100)
    expect(coursesItem?.spent_cents).toBe(30000);
    expect(coursesItem?.is_subcap_under_budgeted_parent).toBe(true);

    expect(voyagesItem?.carried_rollover_cents).toBe(30000);
    expect(voyagesItem?.effective_limit_cents).toBe(25000);
    expect(voyagesItem?.spent_cents).toBe(12000);
    expect(voyagesItem?.available_cents).toBe(43000);
    expect(voyagesItem?.rollover_breakdown).toHaveLength(3);
    expect(voyagesItem?.override_note).toBe('Rallonge pont de novembre');

    // Zéro double-comptage dans les totaux : Alimentation (500 + spent 400) + Voyages (250 + spent 120)
    expect(monthPlan.summary.total_budgeted_cents).toBe(75000);
    expect(monthPlan.summary.total_spent_cents).toBe(52000);
    expect(monthPlan.summary.month_income_cents).toBe(350000);
    expect(monthPlan.summary.unbudgeted_spent_cents).toBe(0);

    // Vue annuelle 12 mois (view=year&year=2026)
    const yearPlanRes = await app.request(
      '/api/budgets/plan?view=year&year=2026&scope=all_eur',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(yearPlanRes.status).toBe(200);
    const yearBody = (await yearPlanRes.json()) as {
      view: string;
      year_plan: unknown;
      latest_revision: number;
    };
    expect(yearBody.view).toBe('year');
    const parsedYear = BudgetYearPlanSchema.parse(yearBody.year_plan);
    expect(parsedYear.months).toHaveLength(12);
    expect(parsedYear.monthly_totals).toHaveLength(12);
    const novTotal = parsedYear.monthly_totals[10];
    expect(novTotal?.month).toBe('2026-11');
    expect(novTotal?.total_budgeted_cents).toBe(75000);
    expect(novTotal?.total_spent_cents).toBe(52000);

    // Delta Sync v2 expose budget_configs & budget_monthly_overrides
    const deltaRes = await app.request('/api/sync/delta?since=0&limit=500', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deltaRes.status).toBe(200);
    const deltaBody = DeltaSyncResponseSchema.parse(await deltaRes.json());
    expect(deltaBody.budget_configs?.upserted).toHaveLength(3);
    expect(deltaBody.budget_monthly_overrides?.upserted).toHaveLength(1);
    expect(deltaBody.budget_monthly_overrides?.upserted[0]?.budget_month).toBe('2026-11');
  });

  it('isole strictement EUR/USD pour subcaps_exceed_parent_warning et les scopes all_eur / usd_only', async () => {
    const token = createToken();

    // 1) Vérification sur le repository in-memory par défaut de register-routes.ts
    const { app: defaultApp } = createMonarchBudgetHarness({
      useDefaultBudgetMonarchRepository: true,
    });

    const parentEurRes = await defaultApp.request(`/api/budgets/configs/${CAT_ALIM_ID}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: false,
      }),
    });
    expect(parentEurRes.status).toBe(200);

    // Sous-catégorie en USD (600 USD > 500 EUR en valeur brute, mais devise différente => false)
    const subUsdRes = await defaultApp.request(`/api/budgets/configs/${SUB_COURSES_ID}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monthly_limit_cents: 60000,
        currency: 'USD',
        rollover_enabled: false,
      }),
    });
    expect(subUsdRes.status).toBe(200);
    const subUsdBody = (await subUsdRes.json()) as { subcaps_exceed_parent_warning: boolean };
    expect(subUsdBody.subcaps_exceed_parent_warning).toBe(false);

    // Sous-catégorie en EUR (600 EUR > 500 EUR => true)
    const subEurRes = await defaultApp.request(`/api/budgets/configs/${SUB_RESTAU_ID}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monthly_limit_cents: 60000,
        currency: 'EUR',
        rollover_enabled: false,
      }),
    });
    expect(subEurRes.status).toBe(200);
    const subEurBody = (await subEurRes.json()) as { subcaps_exceed_parent_warning: boolean };
    expect(subEurBody.subcaps_exceed_parent_warning).toBe(true);

    // 2) Vérification GET /api/budgets/plan avec transactions & configs EUR + USD
    const { app } = createMonarchBudgetHarness({
      extraAccounts: [{ id: ACC_REVOLUT_USD_ID, bank: 'revolut', currency: 'USD' }],
      extraTransactions: [
        {
          id: '44444444-4444-4444-8444-444444444001',
          account_id: ACC_REVOLUT_USD_ID,
          bank: 'revolut',
          booking_date: '2026-11-18',
          amount_cents: -10000,
          currency: 'USD',
          amount_eur_cents: -9200,
          category_id: CAT_VOYAGES_ID,
          subcategory_id: null,
          is_internal_transfer: false,
          deleted_at: null,
        },
      ],
    });

    await app.request(`/api/budgets/configs/${CAT_ALIM_ID}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monthly_limit_cents: 50000,
        currency: 'EUR',
        rollover_enabled: false,
      }),
    });
    await app.request(`/api/budgets/configs/${CAT_VOYAGES_ID}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        monthly_limit_cents: 20000,
        currency: 'USD',
        rollover_enabled: false,
      }),
    });

    // all_eur ignore la config USD de Voyages et classe les dépenses Voyages (12000 EUR + 9200 EUR converti) en non-budgété
    const allEurRes = await app.request('/api/budgets/plan?view=month&month=2026-11&scope=all_eur', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(allEurRes.status).toBe(200);
    const allEurPlan = BudgetPlanResponseSchema.parse(await allEurRes.json());
    expect(allEurPlan.display_currency).toBe('EUR');
    expect(allEurPlan.summary.total_budgeted_cents).toBe(50000);
    expect(allEurPlan.summary.unbudgeted_spent_cents).toBe(21200);
    expect(allEurPlan.items.some((i) => i.category_id === CAT_VOYAGES_ID)).toBe(false);

    // usd_only applique uniquement la config USD de Voyages et ignore les configs/transactions EUR
    const usdOnlyRes = await app.request('/api/budgets/plan?view=month&month=2026-11&scope=usd_only', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(usdOnlyRes.status).toBe(200);
    const usdOnlyPlan = BudgetPlanResponseSchema.parse(await usdOnlyRes.json());
    expect(usdOnlyPlan.display_currency).toBe('USD');
    expect(usdOnlyPlan.summary.total_budgeted_cents).toBe(20000);
    expect(usdOnlyPlan.summary.total_spent_cents).toBe(10000);
    expect(usdOnlyPlan.items.some((i) => i.category_id === CAT_ALIM_ID)).toBe(false);
    const voyagesUsd = usdOnlyPlan.items.find((i) => i.category_id === CAT_VOYAGES_ID);
    expect(voyagesUsd?.currency).toBe('USD');
    expect(voyagesUsd?.spent_cents).toBe(10000);
  });

  it('PUT /api/budgets/configs/bulk enregistre et supprime en lot (revenus + dépenses) de façon atomique', async () => {
    const CAT_REVENUS_ID = 'c1000000-0000-4000-8000-000000000001';
    const { app } = createMonarchBudgetHarness();
    const token = createToken();

    const bulkRes = await app.request('/api/budgets/configs/bulk', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currency: 'EUR',
        items: [
          { category_id: CAT_REVENUS_ID, monthly_limit_cents: 350000, rollover_enabled: false },
          { category_id: CAT_ALIM_ID, monthly_limit_cents: 55000, rollover_enabled: false },
        ],
      }),
    });
    expect(bulkRes.status).toBe(200);
    const bulkBody = (await bulkRes.json()) as {
      configs: BudgetConfig[];
      deleted_category_ids: string[];
      latest_revision: number;
    };
    expect(bulkBody.configs).toHaveLength(2);
    expect(bulkBody.deleted_category_ids).toHaveLength(0);
    expect(
      bulkBody.configs.find((cfg) => cfg.category_id === CAT_REVENUS_ID)?.monthly_limit_cents,
    ).toBe(350000);

    // Remise à zéro d'une catégorie via monthly_limit_cents = 0
    const zeroRes = await app.request('/api/budgets/configs/bulk', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currency: 'EUR',
        items: [{ category_id: CAT_ALIM_ID, monthly_limit_cents: 0 }],
      }),
    });
    expect(zeroRes.status).toBe(200);
    const zeroBody = (await zeroRes.json()) as { deleted_category_ids: string[] };
    expect(zeroBody.deleted_category_ids).toEqual([CAT_ALIM_ID]);

    const deltaRes = await app.request('/api/sync/delta?since=0&limit=500', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deltaRes.status).toBe(200);
    const deltaBody = (await deltaRes.json()) as {
      budget_configs?: { upserted: BudgetConfig[] };
    };
    expect(deltaBody.budget_configs?.upserted.some((cfg) => cfg.category_id === CAT_ALIM_ID)).toBe(
      false,
    );
    expect(
      deltaBody.budget_configs?.upserted.some((cfg) => cfg.category_id === CAT_REVENUS_ID),
    ).toBe(true);

    // Catégorie inexistante -> 404 sans toucher aux configs existantes
    const invalidRes = await app.request('/api/budgets/configs/bulk', {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        currency: 'EUR',
        items: [{ category_id: UNKNOWN_CAT_ID, monthly_limit_cents: 10000 }],
      }),
    });
    expect(invalidRes.status).toBe(404);
  });
});
