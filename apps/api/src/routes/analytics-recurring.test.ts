import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWED_DRIVE_FOLDERS,
  AiMonthlyBriefResponseSchema,
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  CashflowAnalyticsResponseSchema,
  CategoryAnalyticsResponseSchema,
  DEFAULT_FRENCH_CATEGORY_PACK,
  DeltaSyncResponseSchema,
  ForecastResponseSchema,
  RecurringCalendarResponseSchema,
  RecurringSeriesSchema,
  TopMerchantsResponseSchema,
  computeCashflowAndSankey,
  computeCategoryAnalytics,
  computeForecast,
  computeRecurringCalendarForMonth,
  computeTopMerchants,
  normalizeMerchantKey,
  parseAccountId,
  parseAiMonthlyBriefId,
  parseCategoryId,
  parseDriveFileId,
  parseRecurringSeriesId,
  parseTransactionId,
  reconcileAndDetectRecurringSeries,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type AiMonthlyBrief,
  type AnalyticsRichTransactionInput,
  type DeltaSyncResponse,
  type RecurringSeries,
  type SyncRevision,
} from '@clairflux/shared';
import { createApp, signSessionToken, type AppDependencies } from '../app.js';
import { createHttpAiMonthlyBriefDispatcher } from '../server.js';
import {
  type AiMonthlyBriefAggregatesInput,
  type AiMonthlyBriefDispatcher,
  type AnalyticsMonarchRepository,
} from './contracts.js';

const TEST_SESSION_SECRET = 'clairflux-test-session-secret-minimum-32-chars';
const FIXED_NOW = new Date('2026-11-29T14:00:00.000Z');
const VALID_JTI = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

const ACC_BOURSO_ID = parseAccountId('11111111-1111-4111-8111-111111111111');
const CAT_REVENUS_ID = parseCategoryId('c1000000-0000-4000-8000-000000000001');
const CAT_LOGEMENT_ID = parseCategoryId('c1000000-0000-4000-8000-000000000020');
const CAT_ALIM_ID = parseCategoryId('c1000000-0000-4000-8000-000000000040');
const SUB_COURSES_ID = parseCategoryId('c1000000-0000-4000-8000-000000000041');
const CAT_VOYAGES_ID = parseCategoryId('c1000000-0000-4000-8000-000000000080');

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

function createLot4AnalyticsHarness() {
  let rev = 4000;
  let dataRev = 4000;
  const nextRev = (): SyncRevision => {
    rev += 1;
    dataRev = rev;
    return toSyncRevision(rev);
  };
  const nextBriefRev = (): SyncRevision => {
    rev += 1;
    return toSyncRevision(rev);
  };

  const accounts = [
    { id: ACC_BOURSO_ID, bank: 'boursobank' as const, currency: 'EUR' as const },
  ];

  const txs: AnalyticsRichTransactionInput[] = [
    // Revenus Nov 2026: +3850.00 EUR
    {
      id: '33333333-3333-4333-8333-333333334001',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-01',
      amount_cents: 385000,
      currency: 'EUR',
      amount_eur_cents: 385000,
      category_id: CAT_REVENUS_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'VIR SEPA EMPLOYEUR SALAIRE',
      clean_label: 'Salaire Employeur',
      recurring_series_id: null,
    },
    // Loyer Nov 2026: -945.00 EUR
    {
      id: '33333333-3333-4333-8333-333333334002',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-05',
      amount_cents: -94500,
      currency: 'EUR',
      amount_eur_cents: -94500,
      category_id: CAT_LOGEMENT_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'PRLV SEPA BAILLEUR LOYER',
      clean_label: 'Loyer Bailleur',
      recurring_series_id: null,
    },
    // Courses Biocoop Sept / Oct / Nov 2026
    {
      id: '33333333-3333-4333-8333-333333334003',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-09-14',
      amount_cents: -12000,
      currency: 'EUR',
      amount_eur_cents: -12000,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_COURSES_ID,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'CARTE 14/09 BIOCOOP PARIS',
      clean_label: 'Biocoop Paris',
      recurring_series_id: null,
    },
    {
      id: '33333333-3333-4333-8333-333333334004',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-10-14',
      amount_cents: -18000,
      currency: 'EUR',
      amount_eur_cents: -18000,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_COURSES_ID,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'CARTE 14/10 BIOCOOP PARIS',
      clean_label: 'Biocoop Paris',
      recurring_series_id: null,
    },
    {
      id: '33333333-3333-4333-8333-333333334005',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-14',
      amount_cents: -34200,
      currency: 'EUR',
      amount_eur_cents: -34200,
      category_id: CAT_ALIM_ID,
      subcategory_id: SUB_COURSES_ID,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'CARTE 14/11 BIOCOOP PARIS',
      clean_label: 'Biocoop Paris',
      recurring_series_id: null,
    },
    // Netflix Oct & Nov 2026 (auto-detected)
    {
      id: '33333333-3333-4333-8333-333333334006',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-10-10',
      amount_cents: -1799,
      currency: 'EUR',
      amount_eur_cents: -1799,
      category_id: CAT_VOYAGES_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'CARTE 10/10 NETFLIX COM',
      clean_label: 'Netflix',
      recurring_series_id: null,
    },
    {
      id: '33333333-3333-4333-8333-333333334007',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-10',
      amount_cents: -1799,
      currency: 'EUR',
      amount_eur_cents: -1799,
      category_id: CAT_VOYAGES_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'CARTE 10/11 NETFLIX COM',
      clean_label: 'Netflix',
      recurring_series_id: null,
    },
    // Salaire Oct 2026 (to test auto-detected income + include_income toggle)
    {
      id: '33333333-3333-4333-8333-333333334008',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-10-01',
      amount_cents: 385000,
      currency: 'EUR',
      amount_eur_cents: 385000,
      category_id: CAT_REVENUS_ID,
      subcategory_id: null,
      is_internal_transfer: false,
      deleted_at: null,
      raw_label: 'VIR SEPA EMPLOYEUR SALAIRE',
      clean_label: 'Salaire Employeur',
      recurring_series_id: null,
    },
    // Transfert interne exclu
    {
      id: '33333333-3333-4333-8333-333333334009',
      account_id: ACC_BOURSO_ID,
      bank: 'boursobank',
      booking_date: '2026-11-20',
      amount_cents: -150000,
      currency: 'EUR',
      amount_eur_cents: -150000,
      category_id: CAT_ALIM_ID,
      subcategory_id: null,
      is_internal_transfer: true,
      deleted_at: null,
      raw_label: 'VIR INTERNE LIVRET A',
      clean_label: 'Virement interne',
      recurring_series_id: null,
    },
  ];

  const seriesMap = new Map<string, RecurringSeries>();
  const deletedSeriesIds: ReturnType<typeof parseRecurringSeriesId>[] = [];
  const briefsMap = new Map<string, AiMonthlyBrief>();

  const dispatcherCalls: AiMonthlyBriefAggregatesInput[] = [];
  const aiMonthlyBriefDispatcher: AiMonthlyBriefDispatcher = {
    async generateBrief(input) {
      dispatcherCalls.push(input);
      return {
        ok: true,
        summary: {
          headline: `Synthèse ${input.month} : épargne solide de ${(input.aggregates.net_savings_cents / 100).toFixed(2)} €`,
          highlights: [
            `Revenus ${(input.aggregates.income_cents / 100).toFixed(2)} € vs dépenses ${(input.aggregates.expenses_cents / 100).toFixed(2)} €`,
          ],
          budget_warnings: [],
          savings_note: 'Trajectoire mensuelle maîtrisée.',
        },
        model_used: 'gemini-4-hydrogen',
      };
    },
  };

  const analyticsMonarchRepository: AnalyticsMonarchRepository = {
    async getCategoriesAnalytics(query) {
      return computeCategoryAnalytics({
        scope: query.scope,
        from: query.from,
        to: query.to,
        parent_category_id: query.parent_category_id,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: txs,
        accounts,
        data_revision: rev,
      });
    },
    async getCashflow(query) {
      return computeCashflowAndSankey({
        scope: query.scope,
        from: query.from,
        to: query.to,
        months: query.months,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: txs,
        accounts,
        data_revision: rev,
      });
    },
    async getForecast(query) {
      return computeForecast({
        scope: query.scope,
        horizon: query.horizon,
        reference_month: query.reference_month,
        starting_balance_cents: 1245080,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: txs,
        series: [...seriesMap.values()],
        accounts,
        data_revision: rev,
      });
    },
    async getTopMerchants(query) {
      return computeTopMerchants({
        scope: query.scope,
        from: query.from,
        to: query.to,
        limit: query.limit,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: txs,
        accounts,
        data_revision: rev,
      });
    },
    async getRecurringCalendar(query) {
      const reconciled = reconcileAndDetectRecurringSeries({
        existingSeries: [...seriesMap.values()],
        transactions: txs,
      });
      if (
        reconciled.updated_series.length > 0 ||
        reconciled.created_series.length > 0 ||
        reconciled.transaction_links.length > 0
      ) {
        const newRev = nextRev();
        const linksByTxId = new Map(
          reconciled.transaction_links.map((l) => [l.transaction_id, l.series_id]),
        );
        for (const updated of reconciled.updated_series) {
          seriesMap.set(updated.id, { ...updated, revision: newRev });
        }
        for (const created of reconciled.created_series) {
          seriesMap.set(created.id, { ...created, revision: newRev });
        }
        for (let i = 0; i < txs.length; i += 1) {
          const current = txs[i]!;
          const linked = linksByTxId.get(current.id);
          if (linked !== undefined) {
            txs[i] = { ...current, recurring_series_id: linked };
          }
        }
      }
      return computeRecurringCalendarForMonth({
        month: query.month,
        include_income: query.include_income,
        scope: query.scope,
        status_filter: query.status,
        series: [...seriesMap.values()],
        transactions: txs,
        accounts,
        data_revision: rev,
      });
    },
    async createRecurringSeries(input) {
      const merchantKey = normalizeMerchantKey(input.display_name);
      const signedCents =
        input.direction === 'expense'
          ? -Math.abs(input.expected_amount_cents)
          : Math.abs(input.expected_amount_cents);
      const newRev = nextRev();
      const saved: RecurringSeries = {
        id: parseRecurringSeriesId(randomUUID()),
        merchant_key: merchantKey,
        display_name: input.display_name,
        account_id: input.account_id ?? null,
        category_id: input.category_id ?? null,
        cadence: input.cadence,
        source: 'manual',
        direction: input.direction,
        expected_amount_cents: signedCents,
        currency: input.currency,
        tolerance_bp: input.tolerance_bp,
        billing_day: input.billing_day ?? Number(input.next_expected_date.slice(8, 10)),
        last_seen_date: input.next_expected_date,
        next_expected_date: input.next_expected_date,
        previous_amount_cents: null,
        price_change_pct_bp: null,
        status: 'confirmed',
        cancelled_at: null,
        notes: input.notes ?? null,
        revision: newRev,
        updated_at: FIXED_NOW.toISOString(),
        deleted_at: null,
      };
      seriesMap.set(saved.id, saved);
      return { ok: true, data: { series: saved, latest_revision: newRev } };
    },
    async updateRecurringSeries(id, input) {
      const existing = seriesMap.get(id);
      if (existing === undefined || (existing.deleted_at !== null && existing.deleted_at !== undefined)) {
        return { ok: false, reason: 'not_found', message: 'Série récurrente introuvable.' };
      }
      const nextStatus = input.status ?? existing.status;
      const todayUtc = FIXED_NOW.toISOString().slice(0, 10);
      const nextCancelledAt =
        nextStatus === 'cancelled'
          ? (input.cancelled_at ?? existing.cancelled_at ?? todayUtc)
          : input.cancelled_at !== undefined
            ? input.cancelled_at
            : existing.status === 'cancelled'
              ? null
              : existing.cancelled_at;
      const newRev = nextRev();
      const updated: RecurringSeries = {
        ...existing,
        status: nextStatus,
        display_name: input.display_name ?? existing.display_name,
        billing_day: input.billing_day !== undefined ? input.billing_day : existing.billing_day,
        cadence: input.cadence ?? existing.cadence,
        expected_amount_cents:
          input.expected_amount_cents !== undefined
            ? existing.direction === 'expense'
              ? -Math.abs(input.expected_amount_cents)
              : Math.abs(input.expected_amount_cents)
            : existing.expected_amount_cents,
        next_expected_date: input.next_expected_date ?? existing.next_expected_date,
        category_id: input.category_id !== undefined ? input.category_id : existing.category_id,
        cancelled_at: nextCancelledAt,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        revision: newRev,
        updated_at: FIXED_NOW.toISOString(),
      };
      seriesMap.set(id, updated);
      return { ok: true, data: { series: updated, latest_revision: newRev } };
    },
    async deleteRecurringSeries(id) {
      const existing = seriesMap.get(id);
      if (existing === undefined || (existing.deleted_at !== null && existing.deleted_at !== undefined)) {
        return { ok: false, reason: 'not_found', message: 'Série récurrente introuvable.' };
      }
      if (existing.source === 'auto_detected') {
        return {
          ok: false,
          reason: 'auto_series_use_dismiss',
          message: 'Une série auto-détectée doit être ignorée (dismiss) plutôt que supprimée.',
        };
      }
      const newRev = nextRev();
      seriesMap.delete(id);
      deletedSeriesIds.push(parseRecurringSeriesId(id));
      return { ok: true, data: { deleted_series_id: id, latest_revision: newRev } };
    },
    async getAiMonthlyBrief(query) {
      const displayCurrency = query.scope === 'usd_only' ? 'USD' : 'EUR';
      const key = `${query.month}|${query.scope}|${displayCurrency}`;
      const existing = briefsMap.get(key) ?? null;
      return {
        cached: existing !== null,
        brief: existing,
        latest_revision: toSyncRevision(rev),
      };
    },
    async generateOrGetAiMonthlyBrief(input, dispatcher) {
      const displayCurrency = input.scope === 'usd_only' ? 'USD' : 'EUR';
      const key = `${input.month}|${input.scope}|${displayCurrency}`;
      const existing = briefsMap.get(key);
      if (existing !== undefined && existing.data_revision === dataRev && !input.force_regenerate) {
        return {
          ok: true,
          data: { cached: true, brief: existing, latest_revision: rev },
        };
      }
      const catStats = computeCategoryAnalytics({
        scope: input.scope,
        from: `${input.month}-01`,
        to: `${input.month}-30`,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: txs,
        accounts,
        data_revision: dataRev,
      });
      const cashflow = computeCashflowAndSankey({
        scope: input.scope,
        from: `${input.month}-01`,
        to: `${input.month}-30`,
        months: 3,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: txs,
        accounts,
        data_revision: dataRev,
      });
      const monthPoint = cashflow.monthly_cashflow.find((p) => p.month === input.month);
      const currentDataRevision = dataRev;
      const dispatched = await dispatcher.generateBrief({
        month: input.month,
        scope_key: input.scope,
        display_currency: displayCurrency,
        aggregates: {
          income_cents: monthPoint?.income_cents ?? 0,
          expenses_cents: monthPoint?.expenses_cents ?? 0,
          net_savings_cents: monthPoint?.net_savings_cents ?? 0,
          savings_rate_bp: monthPoint?.savings_rate_bp ?? 0,
          top_categories: catStats.categories.slice(0, 6).map((c) => ({
            name: c.name,
            spent_cents: c.spent_cents,
            share_bp: c.share_bp,
            avg_3m_cents: c.avg_3m_cents,
          })),
          budget_warnings: [],
          recurring_alerts: [],
        },
      });
      if (!dispatched.ok) {
        return dispatched;
      }
      const newRev = nextBriefRev();
      const saved: AiMonthlyBrief = {
        id: existing?.id ?? parseAiMonthlyBriefId(randomUUID()),
        month: input.month,
        scope_key: input.scope,
        display_currency: displayCurrency,
        summary_json: dispatched.summary,
        model_used: dispatched.model_used,
        data_revision: currentDataRevision,
        generated_at: FIXED_NOW.toISOString(),
        revision: newRev,
      };
      briefsMap.set(key, saved);
      return {
        ok: true,
        data: { cached: false, brief: saved, latest_revision: newRev },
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
    analyticsMonarchRepository,
    aiMonthlyBriefDispatcher,
    syncDeltaRepository: {
      async getDelta(query): Promise<DeltaSyncResponse> {
        const latestBrief =
          [...briefsMap.values()].find((b) => b.scope_key === 'all_eur') ?? null;
        return {
          schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
          since_revision: query.since,
          batch_end_revision: toSyncRevision(rev),
          latest_revision: toSyncRevision(rev),
          has_more: false,
          full_resync_required: false,
          server_time: FIXED_NOW.toISOString(),
          accounts: { upserted: [], deleted_ids: [] },
          transactions: {
            upserted: txs.map((t) => ({
              id: parseTransactionId(t.id),
              account_id: parseAccountId(t.account_id),
              bank: 'boursobank',
              account_type: 'courant',
              external_ref_masked: 'FR76••••1111',
              booking_date: t.booking_date,
              value_date: t.booking_date,
              raw_label: t.raw_label ?? 'OP',
              clean_label: t.clean_label ?? 'OP',
              amount_cents: toCents(t.amount_cents),
              currency: t.currency,
              fx_rate_micro: toFxRateMicro(1_000_000),
              amount_eur_cents: toCents(t.amount_eur_cents),
              category: 'Alimentation',
              recurring_series_id: t.recurring_series_id ?? null,
              is_manual_category: true,
              matched_rule_id: null,
              is_internal_transfer: t.is_internal_transfer,
              is_manual_transfer_override: false,
              transfer_group_id: null,
              source_drive_file_id: '11111111-1111-4111-8111-111111111111',
              revision: toSyncRevision(rev),
              updated_at: FIXED_NOW.toISOString(),
            })),
            deleted_ids: [],
          },
          transaction_notes: { upserted: [], deleted_transaction_ids: [] },
          categorization_rules: { upserted: [], deleted_ids: [] },
          recurring_series: {
            upserted: [...seriesMap.values()].filter((s) => s.revision > query.since),
            deleted_ids: deletedSeriesIds,
          },
          latest_ai_brief: latestBrief,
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
                revision: toSyncRevision(3900),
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
        return { ok: false, reason: 'upstream_error', message: 'Non utilisé' };
      },
    },
  };

  return { app: createApp(deps), dispatcherCalls, txs };
}

describe('ClairFlux API — Lot 4 Analytique Monarch, Récurrents, Projections & Bilan IA', () => {
  it('exige 401 UNAUTHORIZED sans session sur les routes Lot 4', async () => {
    const { app } = createLot4AnalyticsHarness();
    const endpoints = [
      '/api/analytics/categories',
      '/api/analytics/cashflow',
      '/api/analytics/forecast',
      '/api/analytics/merchants',
      '/api/analytics/recurring',
      '/api/ai/monthly-brief',
    ];
    for (const path of endpoints) {
      const res = await app.request(path);
      expect(res.status).toBe(401);
    }

    const postBriefRes = await app.request('/api/ai/monthly-brief', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ month: '2026-11' }),
    });
    expect(postBriefRes.status).toBe(401);
  });

  it('expose /api/analytics/categories, cashflow (Sankey), forecast et merchants sans transferts internes', async () => {
    const { app } = createLot4AnalyticsHarness();
    const token = createToken();
    const auth = { Authorization: `Bearer ${token}` };

    const catRes = await app.request(
      '/api/analytics/categories?scope=all_eur&from=2026-11-01&to=2026-11-30',
      { headers: auth },
    );
    expect(catRes.status).toBe(200);
    const catBody = CategoryAnalyticsResponseSchema.parse(await catRes.json());
    expect(catBody.display_currency).toBe('EUR');
    // Loyer (94500) + Biocoop (34200) + Netflix (1799) = 130499 (transfert interne -150000 exclu)
    expect(catBody.total_expenses_cents).toBe(130499);
    const alim = catBody.categories.find((c) => c.category_id === CAT_ALIM_ID);
    expect(alim?.spent_cents).toBe(34200);
    expect(alim?.subcategories[0]?.category_id).toBe(SUB_COURSES_ID);

    const cashflowRes = await app.request(
      '/api/analytics/cashflow?scope=all_eur&from=2026-09-01&to=2026-11-30&months=3',
      { headers: auth },
    );
    expect(cashflowRes.status).toBe(200);
    const cashflowBody = CashflowAnalyticsResponseSchema.parse(await cashflowRes.json());
    expect(cashflowBody.monthly_cashflow).toHaveLength(3);
    expect(cashflowBody.sankey_nodes.length).toBeGreaterThan(0);
    expect(cashflowBody.sankey_links.every((l) => l.value_cents > 0)).toBe(true);

    const forecastRes = await app.request(
      '/api/analytics/forecast?scope=all_eur&horizon=6&reference_month=2026-11',
      { headers: auth },
    );
    expect(forecastRes.status).toBe(200);
    const forecastBody = ForecastResponseSchema.parse(await forecastRes.json());
    expect(forecastBody.horizon).toBe(6);
    expect(forecastBody.points).toHaveLength(6);
    expect(forecastBody.starting_balance_cents).toBe(1245080);

    const merchantsRes = await app.request(
      '/api/analytics/merchants?scope=all_eur&from=2026-09-01&to=2026-11-30&limit=5',
      { headers: auth },
    );
    expect(merchantsRes.status).toBe(200);
    const merchantsBody = TopMerchantsResponseSchema.parse(await merchantsRes.json());
    expect(merchantsBody.merchants[0]?.merchant_key).toBe('loyer bailleur');
    expect(merchantsBody.merchants.some((m) => m.merchant_key.includes('interne'))).toBe(false);
  });

  it('gère le cycle CRUD /api/analytics/recurring, rapprochement sans doublon d’une série manuelle, cancelled_at auto et 409 sur auto_detected', async () => {
    const { app, txs } = createLot4AnalyticsHarness();
    const token = createToken();
    const authJson = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // 1. Création manuelle d'une série avec montant positif sur direction=expense -> serveur force signe négatif
    const createRes = await app.request('/api/analytics/recurring', {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({
        display_name: 'Loyer Bailleur',
        expected_amount_cents: 94500,
        currency: 'EUR',
        cadence: 'monthly',
        direction: 'expense',
        billing_day: 5,
        next_expected_date: '2026-11-05',
        account_id: ACC_BOURSO_ID,
        category_id: CAT_LOGEMENT_ID,
        notes: 'Échéance loyer mensuelle',
      }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = (await createRes.json()) as {
      series: unknown;
      latest_revision: number;
    };
    const manualSeries = RecurringSeriesSchema.parse(createdBody.series);
    expect(manualSeries.source).toBe('manual');
    expect(manualSeries.status).toBe('confirmed');
    expect(manualSeries.expected_amount_cents).toBe(-94500);
    expect(manualSeries.last_seen_date).toBe('2026-11-05');

    // 2. GET /api/analytics/recurring : rapproche la transaction loyer sur la série manuelle sans doublon
    // et auto-détecte Netflix (expense) + Salaire Employeur (income)
    const calWithoutIncomeRes = await app.request(
      '/api/analytics/recurring?month=2026-11&include_income=false&scope=all_eur',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(calWithoutIncomeRes.status).toBe(200);
    const calWithoutIncome = RecurringCalendarResponseSchema.parse(
      await calWithoutIncomeRes.json(),
    );
    const loyerMatches = calWithoutIncome.series.filter((s) =>
      s.merchant_key.includes('loyer bailleur'),
    );
    expect(loyerMatches).toHaveLength(1);
    expect(loyerMatches[0]?.id).toBe(manualSeries.id);
    expect(calWithoutIncome.occurrences.some((o) => o.direction === 'income')).toBe(false);

    // La transaction loyer a bien reçu recurring_series_id
    const loyerTx = txs.find((t) => t.id === '33333333-3333-4333-8333-333333334002');
    expect(loyerTx?.recurring_series_id).toBe(manualSeries.id);

    // Un second appel sans nouvelle transaction non liée est strictement idempotent (zéro incrément de révision)
    const calSecondRes = await app.request(
      '/api/analytics/recurring?month=2026-11&include_income=false&scope=all_eur',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(calSecondRes.status).toBe(200);
    const calSecond = RecurringCalendarResponseSchema.parse(await calSecondRes.json());
    expect(calSecond.data_revision).toBe(calWithoutIncome.data_revision);

    // include_income=true expose le revenu récurrent auto-détecté
    const calWithIncomeRes = await app.request(
      '/api/analytics/recurring?month=2026-11&include_income=true&scope=all_eur',
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(calWithIncomeRes.status).toBe(200);
    const calWithIncome = RecurringCalendarResponseSchema.parse(await calWithIncomeRes.json());
    expect(calWithIncome.occurrences.some((o) => o.direction === 'income')).toBe(true);

    const autoNetflix = calWithoutIncome.series.find(
      (s) => s.source === 'auto_detected' && s.merchant_key.includes('netflix'),
    );
    expect(autoNetflix).toBeDefined();

    // 3. DELETE sur auto_detected -> 409 RECURRING_AUTO_SERIES_USE_DISMISS
    const delAutoRes = await app.request(`/api/analytics/recurring/${autoNetflix!.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delAutoRes.status).toBe(409);
    const delAutoErr = (await delAutoRes.json()) as { error: { code: string } };
    expect(delAutoErr.error.code).toBe('RECURRING_AUTO_SERIES_USE_DISMISS');

    // 4. PATCH status=cancelled sans cancelled_at -> date UTC du jour renseignée automatiquement
    const cancelRes = await app.request(`/api/analytics/recurring/${autoNetflix!.id}`, {
      method: 'PATCH',
      headers: authJson,
      body: JSON.stringify({ status: 'cancelled' }),
    });
    expect(cancelRes.status).toBe(200);
    const cancelBody = (await cancelRes.json()) as { series: unknown };
    const cancelledSeries = RecurringSeriesSchema.parse(cancelBody.series);
    expect(cancelledSeries.status).toBe('cancelled');
    expect(cancelledSeries.cancelled_at).toBe('2026-11-29');

    // 5. DELETE sur série manuelle -> 200 OK
    const delManualRes = await app.request(`/api/analytics/recurring/${manualSeries.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delManualRes.status).toBe(200);
  });

  it('gère le cache SQL /api/ai/monthly-brief (0 appel Gemini sur hit), force_regenerate, le dispatcher HTTP et Delta Sync v2', async () => {
    const { app, dispatcherCalls } = createLot4AnalyticsHarness();
    const token = createToken();
    const authJson = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    };

    // Avant génération : GET retourne brief=null
    const beforeRes = await app.request('/api/ai/monthly-brief?month=2026-11&scope=all_eur', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(beforeRes.status).toBe(200);
    const beforeBody = (await beforeRes.json()) as { cached: boolean; brief: unknown };
    expect(beforeBody.cached).toBe(false);
    expect(beforeBody.brief).toBeNull();

    // 1er POST : génère et enregistre en base (1 appel dispatcher)
    const gen1Res = await app.request('/api/ai/monthly-brief', {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ month: '2026-11', scope: 'all_eur', force_regenerate: false }),
    });
    expect(gen1Res.status).toBe(200);
    const gen1Body = AiMonthlyBriefResponseSchema.parse(await gen1Res.json());
    expect(gen1Body.cached).toBe(false);
    expect(gen1Body.brief.model_used).toBe('gemini-4-hydrogen');
    expect(dispatcherCalls).toHaveLength(1);

    // 2e POST sans modification de données : cache hit (0 nouvel appel dispatcher)
    const gen2Res = await app.request('/api/ai/monthly-brief', {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ month: '2026-11', scope: 'all_eur', force_regenerate: false }),
    });
    expect(gen2Res.status).toBe(200);
    const gen2Body = AiMonthlyBriefResponseSchema.parse(await gen2Res.json());
    expect(gen2Body.cached).toBe(true);
    expect(dispatcherCalls).toHaveLength(1);

    // 3e POST avec force_regenerate=true : régénère (2e appel dispatcher)
    const gen3Res = await app.request('/api/ai/monthly-brief', {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({ month: '2026-11', scope: 'all_eur', force_regenerate: true }),
    });
    expect(gen3Res.status).toBe(200);
    const gen3Body = AiMonthlyBriefResponseSchema.parse(await gen3Res.json());
    expect(gen3Body.cached).toBe(false);
    expect(dispatcherCalls).toHaveLength(2);

    // GET retourne maintenant le bilan en cache
    const afterRes = await app.request('/api/ai/monthly-brief?month=2026-11&scope=all_eur', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(afterRes.status).toBe(200);
    const afterBody = (await afterRes.json()) as { cached: boolean; brief: { id: string } | null };
    expect(afterBody.cached).toBe(true);
    expect(afterBody.brief?.id).toBe(gen3Body.brief.id);

    // Création série pour vérifier Delta Sync v2 (schema_version=2.0.0, recurring_series, latest_ai_brief, recurring_series_id)
    await app.request('/api/analytics/recurring', {
      method: 'POST',
      headers: authJson,
      body: JSON.stringify({
        display_name: 'Assurance Habitation',
        expected_amount_cents: -23950,
        currency: 'EUR',
        cadence: 'yearly',
        direction: 'expense',
        billing_day: 28,
        next_expected_date: '2026-11-28',
      }),
    });

    const deltaRes = await app.request('/api/sync/delta?since=0&limit=500', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(deltaRes.status).toBe(200);
    const deltaBody = DeltaSyncResponseSchema.parse(await deltaRes.json());
    expect(deltaBody.schema_version).toBe(CLAIRFLUX_DELTA_SCHEMA_VERSION);
    expect(deltaBody.recurring_series?.upserted.length).toBeGreaterThanOrEqual(1);
    expect(deltaBody.latest_ai_brief?.id).toBe(gen3Body.brief.id);
    expect(deltaBody.transactions.upserted.some((t) => t.recurring_series_id === null)).toBe(true);
  });

  it('createHttpAiMonthlyBriefDispatcher envoie les bons headers internes et gère les erreurs worker/Gemini', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('X-Internal-Token')).toBe('worker-secret-token-1234');
      expect(headers.get('X-Internal-Worker-Token')).toBe('worker-secret-token-1234');
      return new Response(
        JSON.stringify({
          summary: {
            headline: 'Mois équilibré.',
            highlights: ['Dépenses stables.'],
            budget_warnings: [],
            savings_note: 'Épargne positive.',
          },
          model_used: 'gemini-4-hydrogen',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const dispatcher = createHttpAiMonthlyBriefDispatcher({
      syncWorkerUrl: 'http://sync-worker:4001',
      internalWorkerToken: 'worker-secret-token-1234',
      fetchFn: fetchMock,
    });

    const okResult = await dispatcher.generateBrief({
      month: '2026-11',
      scope_key: 'all_eur',
      display_currency: 'EUR',
      aggregates: {
        income_cents: 385000,
        expenses_cents: 194230,
        net_savings_cents: 190770,
        savings_rate_bp: 4955,
        top_categories: [],
        budget_warnings: [],
        recurring_alerts: [],
      },
    });
    expect(okResult.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const errDispatcher = createHttpAiMonthlyBriefDispatcher({
      syncWorkerUrl: 'http://sync-worker:4001',
      internalWorkerToken: 'worker-secret-token-1234',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            error: { code: 'UPSTREAM_GEMINI_ERROR', message: 'Quota dépassé' },
          }),
          { status: 502, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    const errResult = await errDispatcher.generateBrief({
      month: '2026-11',
      scope_key: 'all_eur',
      display_currency: 'EUR',
      aggregates: {
        income_cents: 0,
        expenses_cents: 0,
        net_savings_cents: 0,
        savings_rate_bp: 0,
        top_categories: [],
        budget_warnings: [],
        recurring_alerts: [],
      },
    });
    expect(errResult.ok).toBe(false);
    if (!errResult.ok) {
      expect(errResult.reason).toBe('upstream_gemini_error');
    }
  });
});
