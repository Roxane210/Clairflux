import { randomUUID } from 'node:crypto';
import type { Hono } from 'hono';
import {
  DEFAULT_FRENCH_CATEGORY_PACK,
  DEFAULT_GEMINI_4_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  addMonthsToBudgetMonth,
  assertNever,
  computeBudgetPlanForMonth,
  computeBudgetYearPlan,
  computeCashflowAndSankey,
  computeCategoryAnalytics,
  computeForecast,
  computeRecurringCalendarForMonth,
  computeTopMerchants,
  isAllowedDriveFolderId,
  isProtectedSystemCategory,
  normalizeMerchantKey,
  parseAiMonthlyBriefId,
  parseBalanceAnchorId,
  parseCategoryId,
  parseRecurringSeriesId,
  parseRuleId,
  reconcileAndDetectRecurringSeries,
  slugifyCategoryName,
  toCents,
  toSyncRevision,
  validateCategoryParentDepth,
  type AiMonthlyBrief,
  type BalanceAnchor,
  type BudgetConfig,
  type BudgetMonthlyOverride,
  type BudgetScope,
  type CategoryId,
  type Currency,
  type DeltaSyncResponse,
  type RecurringSeries,
  type RecurringStatus,
} from '@clairflux/shared';
import { z } from 'zod';
import {
  AccountsQuerySchema,
  AiBackfillBodySchema,
  AiCancelBodySchema,
  AiMonthlyBriefQuerySchema,
  AiReviewQueueQuerySchema,
  AiRuleSuggestionsQuerySchema,
  AiStatusQuerySchema,
  AiSuggestionIdParamSchema,
  AnalyticsCashflowQuerySchema,
  AnalyticsCategoriesQuerySchema,
  AnalyticsForecastQuerySchema,
  AnalyticsMerchantsQuerySchema,
  AnalyticsOverviewQuerySchema,
  AnalyticsRecurringQuerySchema,
  ApkStatusSchema,
  BalanceAnchorIdParamSchema,
  BalanceAnchorsQuerySchema,
  BudgetCategoryIdParamSchema,
  BudgetOverrideParamsSchema,
  BudgetPlanQuerySchema,
  BulkUpsertBudgetConfigsBodySchema,
  CategoriesQuerySchema,
  CategoryIdParamSchema,
  CreateCategoryBodySchema,
  CreateRecurringSeriesBodySchema,
  CreateRuleBodySchema,
  DeleteBudgetSchema,
  DeleteCategoryBodySchema,
  DeltaSyncQuerySchema,
  EXCLUSIVE_DRIVE_FOLDERS,
  GenerateAiMonthlyBriefBodySchema,
  GetBudgetsQuerySchema,
  MergeAccountsBodySchema,
  MergeCategoryBodySchema,
  PatchTransactionBodySchema,
  PendingAccountApprovalIdParamSchema,
  PostSyncDeltaBodySchema,
  PutBudgetBodySchema,
  ReapplyRulesBodySchema,
  ReconcileTransfersRequestSchema,
  RecurringSeriesIdParamSchema,
  ReorderRulesBodySchema,
  ResolveAiReviewBatchSchema,
  ResolvePendingAccountApprovalBodySchema,
  ResolveTransferPairBodySchema,
  RuleIdParamSchema,
  TransactionIdParamSchema,
  TransactionsQuerySchema,
  UnmarkTransferGroupBodySchema,
  UpdateBudgetSettingsBodySchema,
  UpdateCategoryBodySchema,
  UpdateGeminiKeyBodySchema,
  UpdateGeminiModelSettingsBodySchema,
  UpdateRecurringSeriesBodySchema,
  UpdateRuleBodySchema,
  UpsertBalanceAnchorBodySchema,
  UpsertBudgetConfigBodySchema,
  UpsertBudgetOverrideBodySchema,
  computeAnalyticsOverview,
  computeBudgetAlert,
  errorResponse,
  formatZodIssues,
  parseJsonBody,
  type AccountsFilter,
  type AccountsRepository,
  type AiBackfillDispatcher,
  type AiCategorizationRepository,
  type AiMonthlyBriefDispatcher,
  type AnalyticsMonarchRepository,
  type AnalyticsOverviewQuery,
  type AnalyticsRepository,
  type ApkArtifactRepository,
  type AppEnv,
  type BalanceAnchorsRepository,
  type BudgetMonarchRepository,
  type BudgetsRepository,
  type CategoriesRepository,
  type CategoryView,
  type DeltaMutationRepository,
  type DeltaSyncQuery,
  type DriveSyncService,
  type RulesRepository,
  type SettingsService,
  type SyncDeltaRepository,
  type TransactionPatchInput,
  type TransactionsFilter,
  type TransactionsRepository,
  type TransferDecisionDispatcher,
  type TransferReconciliationRepository,
} from './contracts.js';

export interface RouteDependencies {
  readonly accountsRepository: AccountsRepository;
  readonly syncDeltaRepository: SyncDeltaRepository;
  readonly driveSyncService: DriveSyncService;
  readonly transactionsRepository?: TransactionsRepository | undefined;
  readonly rulesRepository?: RulesRepository | undefined;
  readonly categoriesRepository?: CategoriesRepository | undefined;
  readonly aiCategorizationRepository?: AiCategorizationRepository | undefined;
  readonly aiBackfillDispatcher?: AiBackfillDispatcher | undefined;
  readonly budgetsRepository?: BudgetsRepository | undefined;
  readonly budgetMonarchRepository?: BudgetMonarchRepository | undefined;
  readonly analyticsRepository?: AnalyticsRepository | undefined;
  readonly analyticsMonarchRepository?: AnalyticsMonarchRepository | undefined;
  readonly aiMonthlyBriefDispatcher?: AiMonthlyBriefDispatcher | undefined;
  readonly deltaMutationRepository?: DeltaMutationRepository | undefined;
  readonly balanceAnchorsRepository?: BalanceAnchorsRepository | undefined;
  readonly transferReconciliationRepository?: TransferReconciliationRepository | undefined;
  readonly transferDecisionDispatcher?: TransferDecisionDispatcher | undefined;
  readonly settingsService?: SettingsService | undefined;
  readonly apk?: ApkArtifactRepository | undefined;
}

export type M2RouteDependencies = RouteDependencies;

const EmptyTriggerBodySchema = z.object({}).strict();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createDefaultTransactionsRepository(): TransactionsRepository {
  return {
    async listTransactions() {
      return {
        items: [],
        total_count: 0,
        latest_revision: toSyncRevision(0),
      };
    },
    async patchTransaction() {
      return { ok: false, reason: 'not_found' };
    },
  };
}

function createDefaultRulesRepository(getNow: () => Date): RulesRepository {
  return {
    async listRules() {
      return {
        rules: [],
        latest_revision: toSyncRevision(0),
      };
    },
    async createRule(input) {
      return {
        rule: {
          id: parseRuleId('00000000-0000-4000-8000-000000000001'),
          name: input.name,
          priority: input.priority,
          bank_filter: input.bank_filter,
          account_id_filter: input.account_id_filter,
          account_type_filter: input.account_type_filter,
          match_mode: input.match_mode,
          pattern: input.pattern,
          target_category: input.target_category,
          ...(input.target_category_id !== undefined
            ? { target_category_id: input.target_category_id }
            : {}),
          ...(input.target_subcategory_id !== undefined
            ? { target_subcategory_id: input.target_subcategory_id }
            : {}),
          mark_as_internal_transfer: input.mark_as_internal_transfer,
          is_active: input.is_active,
          matched_transactions_count: 0,
          revision: toSyncRevision(1),
          updated_at: getNow().toISOString(),
        },
        retroactive_stats: { updated_count: 0, skipped_protected_count: 0 },
        latest_revision: toSyncRevision(1),
      };
    },
    async updateRule() {
      return { ok: false, reason: 'not_found' };
    },
    async deleteRule() {
      return { ok: false, reason: 'not_found' };
    },
    async reorderRules() {
      return {
        rules: [],
        retroactive_stats: { updated_count: 0, skipped_protected_count: 0 },
        latest_revision: toSyncRevision(0),
      };
    },
    async reapplyRules() {
      return {
        retroactive_stats: { updated_count: 0, skipped_protected_count: 0 },
        latest_revision: toSyncRevision(0),
      };
    },
  };
}

function createDefaultBudgetsRepository(getNow: () => Date): BudgetsRepository {
  return {
    async listBudgets(query) {
      return {
        month: query.month,
        budgets: [],
        latest_revision: toSyncRevision(0),
      };
    },
    async upsertBudget(input) {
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
          revision: toSyncRevision(1),
          updated_at: getNow().toISOString(),
        },
        latest_revision: toSyncRevision(1),
      };
    },
    async deleteBudget() {
      return null;
    },
  };
}

function createDefaultAnalyticsRepository(getNow: () => Date): AnalyticsRepository {
  return {
    async getOverview(query) {
      return computeAnalyticsOverview({
        query,
        accounts: [],
        transactions: [],
        dataRevision: toSyncRevision(0),
        now: getNow(),
      });
    },
  };
}

function createDefaultDeltaMutationRepository(): DeltaMutationRepository {
  return {
    async applyOutboxBatch(mutations) {
      return {
        results: mutations.map((mutation) => ({
          client_mutation_id: mutation.client_mutation_id,
          status: 'rejected' as const,
          reason: 'RESOURCE_NOT_FOUND' as const,
          message: 'Transaction introuvable pour appliquer la mutation hors-ligne.',
        })),
        latest_revision: toSyncRevision(0),
      };
    },
  };
}

function createDefaultApkRepository(): ApkArtifactRepository {
  return {
    async getStatus() {
      return {
        available: false,
        version: '0.0.0',
        sizeBytes: null,
        sha256: null,
        builtAt: null,
      };
    },
    async readBinary() {
      return null;
    },
  };
}

function createDefaultCategoriesRepository(getNow: () => Date): CategoriesRepository {
  let revCounter = 100;
  const store = new Map<CategoryId, CategoryView & { deleted_at: string | null }>();

  for (const cat of DEFAULT_FRENCH_CATEGORY_PACK) {
    store.set(cat.id, {
      ...cat,
      transaction_count: 0,
      deleted_at: null,
    });
  }

  const nextRev = () => {
    revCounter += 1;
    return toSyncRevision(revCounter);
  };

  const toView = (entry: CategoryView & { deleted_at: string | null }): CategoryView => {
    const { deleted_at: _deleted, ...view } = entry;
    return view;
  };

  return {
    async listCategories(options) {
      const includeArchived = options?.include_archived ?? false;
      const items = [...store.values()]
        .filter((item) => item.deleted_at === null && (includeArchived || !item.is_archived))
        .sort((a, b) => (a.sort_order !== b.sort_order ? a.sort_order - b.sort_order : a.name.localeCompare(b.name, 'fr')))
        .map(toView);
      return {
        categories: items,
        latest_revision: toSyncRevision(revCounter),
      };
    },

    async createCategory(input) {
      const parent = input.parent_id !== null ? store.get(input.parent_id) : undefined;
      if (input.parent_id !== null && (parent === undefined || parent.deleted_at !== null)) {
        return { ok: false, reason: 'parent_not_found', message: 'Catégorie parente introuvable.' };
      }

      const depthValidation = validateCategoryParentDepth(parent ?? null);
      if (!depthValidation.ok) {
        return { ok: false, reason: 'depth_exceeded', message: depthValidation.message };
      }

      const normalizedName = input.name.trim().toLowerCase();
      const slug = slugifyCategoryName(input.name, parent?.slug);
      for (const existing of store.values()) {
        if (existing.deleted_at !== null) continue;
        if (
          (existing.parent_id === input.parent_id &&
            existing.name.trim().toLowerCase() === normalizedName) ||
          existing.slug === slug
        ) {
          return {
            ok: false,
            reason: 'conflict',
            message: 'Une catégorie avec ce nom existe déjà à ce niveau.',
          };
        }
      }

      const rev = nextRev();
      const id = parseCategoryId(randomUUID());
      const created: CategoryView & { deleted_at: string | null } = {
        id,
        parent_id: input.parent_id,
        name: input.name,
        slug,
        budget_group: input.budget_group,
        color_token: input.color_token,
        sort_order: input.sort_order,
        is_system: false,
        is_archived: false,
        transaction_count: 0,
        revision: rev,
        updated_at: getNow().toISOString(),
        deleted_at: null,
      };
      store.set(id, created);
      return {
        ok: true,
        data: {
          category: toView(created),
          latest_revision: rev,
        },
      };
    },

    async updateCategory(id, input) {
      const existing = store.get(id);
      if (existing === undefined || existing.deleted_at !== null) {
        return { ok: false, reason: 'not_found', message: 'Catégorie introuvable.' };
      }

      let nextSlug = existing.slug;
      if (input.name !== undefined && input.name.trim().toLowerCase() !== existing.name.trim().toLowerCase()) {
        const parent = existing.parent_id !== null ? store.get(existing.parent_id) : undefined;
        const candidateSlug = existing.is_system
          ? existing.slug
          : slugifyCategoryName(input.name, parent?.slug);
        const normalized = input.name.trim().toLowerCase();
        for (const other of store.values()) {
          if (other.deleted_at !== null || other.id === id) continue;
          if (
            (other.parent_id === existing.parent_id &&
              other.name.trim().toLowerCase() === normalized) ||
            (!existing.is_system && other.slug === candidateSlug)
          ) {
            return {
              ok: false,
              reason: 'conflict',
              message: 'Une catégorie avec ce nom existe déjà à ce niveau.',
            };
          }
        }
        nextSlug = candidateSlug;
      }

      const rev = nextRev();
      const updated: CategoryView & { deleted_at: string | null } = {
        ...existing,
        ...(input.name !== undefined ? { name: input.name } : {}),
        slug: nextSlug,
        ...(input.budget_group !== undefined ? { budget_group: input.budget_group } : {}),
        ...(input.color_token !== undefined ? { color_token: input.color_token } : {}),
        ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
        ...(input.is_archived !== undefined ? { is_archived: input.is_archived } : {}),
        revision: rev,
        updated_at: getNow().toISOString(),
      };
      store.set(id, updated);
      return {
        ok: true,
        data: {
          category: toView(updated),
          updated_transactions_count: 0,
          latest_revision: rev,
        },
      };
    },

    async mergeCategory(id, input) {
      if (id === input.target_category_id) {
        return {
          ok: false,
          reason: 'same_category',
          message: 'La catégorie cible doit être différente de la catégorie source.',
        };
      }
      const source = store.get(id);
      if (source === undefined || source.deleted_at !== null) {
        return { ok: false, reason: 'source_not_found', message: 'Catégorie source introuvable.' };
      }
      if (isProtectedSystemCategory(source)) {
        return {
          ok: false,
          reason: 'protected_or_has_children',
          message: 'Impossible de fusionner une catégorie système protégée.',
        };
      }
      const target = store.get(input.target_category_id);
      if (target === undefined || target.deleted_at !== null) {
        return { ok: false, reason: 'target_not_found', message: 'Catégorie cible introuvable.' };
      }

      const activeChildren = [...store.values()].filter(
        (item) => item.deleted_at === null && item.parent_id === id,
      );
      if (activeChildren.length > 0 && target.parent_id !== null) {
        return {
          ok: false,
          reason: 'depth_exceeded',
          message: 'Impossible de rattacher des sous-catégories sous une sous-catégorie.',
        };
      }

      const nowIso = getNow().toISOString();
      for (const child of activeChildren) {
        const childRev = nextRev();
        store.set(child.id, {
          ...child,
          parent_id: target.id,
          slug: slugifyCategoryName(child.name, target.slug),
          revision: childRev,
          updated_at: nowIso,
        });
      }

      const delRev = nextRev();
      store.set(id, { ...source, deleted_at: nowIso, revision: delRev, updated_at: nowIso });
      return {
        ok: true,
        data: {
          merged_from_id: id,
          target_category_id: input.target_category_id,
          reassigned_transactions_count: 0,
          latest_revision: delRev,
        },
      };
    },

    async deleteCategory(id, input) {
      const source = store.get(id);
      if (source === undefined || source.deleted_at !== null) {
        return { ok: false, reason: 'not_found', message: 'Catégorie introuvable.' };
      }
      if (isProtectedSystemCategory(source)) {
        return {
          ok: false,
          reason: 'has_children_or_system',
          message: 'Impossible de supprimer une catégorie système protégée.',
        };
      }
      const hasChildren = [...store.values()].some(
        (item) => item.deleted_at === null && item.parent_id === id,
      );
      if (hasChildren) {
        return {
          ok: false,
          reason: 'has_children_or_system',
          message: 'Impossible de supprimer une catégorie possédant des sous-catégories actives.',
        };
      }
      const reassignTargetId = input?.reassign_to_category_id;
      if (reassignTargetId === id) {
        return {
          ok: false,
          reason: 'reassign_required',
          message: 'La catégorie de réaffectation doit être différente de la catégorie supprimée.',
        };
      }
      if (source.transaction_count > 0 && reassignTargetId === undefined) {
        return {
          ok: false,
          reason: 'reassign_required',
          message: 'Cette catégorie est référencée : fournissez reassign_to_category_id.',
        };
      }
      if (reassignTargetId !== undefined) {
        const target = store.get(reassignTargetId);
        if (target === undefined || target.deleted_at !== null) {
          return {
            ok: false,
            reason: 'target_not_found',
            message: 'Catégorie de réaffectation introuvable.',
          };
        }
      }

      const delRev = nextRev();
      const nowIso = getNow().toISOString();
      store.set(id, { ...source, deleted_at: nowIso, revision: delRev, updated_at: nowIso });
      return {
        ok: true,
        data: {
          deleted_category_id: id,
          reassigned_transactions_count: 0,
          latest_revision: delRev,
        },
      };
    },
  };
}

function createDefaultAiCategorizationRepository(): AiCategorizationRepository {
  return {
    async getStatus() {
      return {
        run: null,
        pending_review_count: 0,
        uncategorized_eligible_count: 0,
      };
    },
    async getReviewQueue(options) {
      return {
        items: [],
        total_pending: 0,
        limit: options.limit,
        offset: options.offset,
      };
    },
    async resolveReviewDecisions() {
      return {
        ok: true,
        data: {
          resolved_count: 0,
          created_rules_count: 0,
          retroactive_updated_count: 0,
          current_revision: toSyncRevision(0),
          pending_review_count: 0,
        },
      };
    },
    async listRuleSuggestions() {
      return { suggestions: [] };
    },
    async acceptRuleSuggestion() {
      return {
        ok: false,
        reason: 'not_found',
        message: 'Suggestion de règle IA introuvable.',
      };
    },
    async dismissRuleSuggestion() {
      return {
        ok: false,
        reason: 'not_found',
        message: 'Suggestion de règle IA introuvable.',
      };
    },
  };
}

function createDefaultAiBackfillDispatcher(getNow: () => Date): AiBackfillDispatcher {
  return {
    async triggerBackfill() {
      return {
        ok: true,
        run_id: randomUUID(),
        status: 'running',
        accepted_at: getNow().toISOString(),
      };
    },
    async cancelBackfill() {
      return {
        ok: false,
        reason: 'not_running',
        message: 'Aucun traitement de catégorisation IA actif à annuler.',
      };
    },
  };
}

function createDefaultBudgetMonarchRepository(getNow: () => Date): BudgetMonarchRepository {
  let rev = 10;
  const nextRev = () => {
    rev += 1;
    return toSyncRevision(rev);
  };
  const configsByCategoryId = new Map<string, BudgetConfig>();
  const overridesByKey = new Map<string, BudgetMonthlyOverride>();
  const categoriesById = new Map(DEFAULT_FRENCH_CATEGORY_PACK.map((cat) => [cat.id, cat]));

  return {
    async getPlan(query) {
      const configs = [...configsByCategoryId.values()];
      const overrides = [...overridesByKey.values()];
      if (query.view === 'year') {
        const yearPlan = computeBudgetYearPlan({
          year: query.year,
          scope: query.scope,
          categories: DEFAULT_FRENCH_CATEGORY_PACK,
          configs,
          overrides,
          transactions: [],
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
        transactions: [],
        latest_revision: rev,
      });
    },

    async upsertConfig(categoryId, input) {
      const cat = categoriesById.get(parseCategoryId(categoryId));
      if (cat === undefined) {
        return { ok: false, reason: 'category_not_found', message: 'Catégorie introuvable.' };
      }

      const nowIso = getNow().toISOString();
      const existing = configsByCategoryId.get(categoryId);
      const newRev = nextRev();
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
      configsByCategoryId.set(categoryId, saved);

      let subcapsExceedParentWarning = false;
      if (cat.parent_id === null && saved.is_active) {
        let subSum = 0;
        for (const cfg of configsByCategoryId.values()) {
          if (!cfg.is_active || cfg.deleted_at !== null) continue;
          if (cfg.currency !== saved.currency) continue;
          const cfgCat = categoriesById.get(parseCategoryId(cfg.category_id));
          if (cfgCat?.parent_id === cat.id) {
            subSum += cfg.monthly_limit_cents;
          }
        }
        subcapsExceedParentWarning = subSum > saved.monthly_limit_cents;
      } else if (cat.parent_id !== null) {
        const parentCfg = configsByCategoryId.get(cat.parent_id);
        if (parentCfg !== undefined && parentCfg.is_active && parentCfg.deleted_at === null) {
          let subSum = 0;
          for (const cfg of configsByCategoryId.values()) {
            if (!cfg.is_active || cfg.deleted_at !== null) continue;
            if (cfg.currency !== parentCfg.currency) continue;
            const cfgCat = categoriesById.get(parseCategoryId(cfg.category_id));
            if (cfgCat?.parent_id === cat.parent_id) {
              subSum += cfg.monthly_limit_cents;
            }
          }
          subcapsExceedParentWarning = subSum > parentCfg.monthly_limit_cents;
        }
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
      const deduped = new Map<string, (typeof input.items)[number]>();
      for (const item of input.items) {
        if (!categoriesById.has(parseCategoryId(item.category_id))) {
          return {
            ok: false,
            reason: 'category_not_found',
            message: `Catégorie introuvable (${item.category_id}).`,
          };
        }
        deduped.set(item.category_id, item);
      }

      const newRev = nextRev();
      const nowIso = getNow().toISOString();
      const configs: BudgetConfig[] = [];
      const deletedCategoryIds: string[] = [];

      for (const item of deduped.values()) {
        if (item.monthly_limit_cents === 0) {
          if (configsByCategoryId.delete(item.category_id)) {
            for (const [key, ov] of overridesByKey.entries()) {
              if (ov.category_id === item.category_id) {
                overridesByKey.delete(key);
              }
            }
          }
          deletedCategoryIds.push(item.category_id);
          continue;
        }

        const existing = configsByCategoryId.get(item.category_id);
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
        configsByCategoryId.set(item.category_id, saved);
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
      const existing = configsByCategoryId.get(categoryId);
      if (existing === undefined || existing.deleted_at !== null) {
        return { ok: false, reason: 'not_found', message: 'Configuration budgétaire introuvable.' };
      }
      const newRev = nextRev();
      configsByCategoryId.delete(categoryId);
      for (const [key, ov] of overridesByKey.entries()) {
        if (ov.category_id === categoryId) {
          overridesByKey.delete(key);
        }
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
      const cfg = configsByCategoryId.get(categoryId);
      if (cfg === undefined || cfg.deleted_at !== null) {
        return {
          ok: false,
          reason: 'config_not_found',
          message: 'Aucune configuration budgétaire active pour cette catégorie.',
        };
      }
      const key = `${categoryId}|${month}`;
      const existing = overridesByKey.get(key);
      const newRev = nextRev();
      const saved: BudgetMonthlyOverride = {
        id: existing?.id ?? randomUUID(),
        budget_config_id: cfg.id,
        category_id: categoryId,
        budget_month: month,
        override_limit_cents: input.override_limit_cents ?? null,
        rollover_adjustment_cents: input.rollover_adjustment_cents,
        note: input.note ?? null,
        revision: newRev,
        updated_at: getNow().toISOString(),
        deleted_at: null,
      };
      overridesByKey.set(key, saved);
      return {
        ok: true,
        data: {
          override: saved,
          latest_revision: newRev,
        },
      };
    },
    async getBudgetSettings() {
      return {
        monthly_savings_goal_cents: null,
        revision: toSyncRevision(rev),
        updated_at: getNow().toISOString(),
      };
    },
    async updateBudgetSettings(input) {
      const next = nextRev();
      return {
        monthly_savings_goal_cents:
          input.monthly_savings_goal_cents !== null ? toCents(input.monthly_savings_goal_cents) : null,
        revision: next,
        updated_at: getNow().toISOString(),
      };
    },
  };
}

function lastDayOfMonthIso(ym: string): string {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${ym}-${String(lastDay).padStart(2, '0')}`;
}

function createDefaultAiMonthlyBriefDispatcher(): AiMonthlyBriefDispatcher {
  return {
    async generateBrief(input) {
      const topCat = input.aggregates.top_categories[0];
      const highlights: string[] = [
        `Revenus : ${(input.aggregates.income_cents / 100).toFixed(2)} ${input.display_currency}, dépenses : ${(input.aggregates.expenses_cents / 100).toFixed(2)} ${input.display_currency}.`,
      ];
      if (topCat !== undefined) {
        highlights.push(
          `Premier poste de dépense : ${topCat.name} (${(topCat.spent_cents / 100).toFixed(2)} ${input.display_currency}).`,
        );
      }
      const budgetWarnings = input.aggregates.budget_warnings.map(
        (w) =>
          `${w.category_name} : ${(w.spent_cents / 100).toFixed(2)} / ${(w.limit_cents / 100).toFixed(2)} ${input.display_currency}`,
      );
      return {
        ok: true,
        summary: {
          headline: `Bilan synthétique de ${input.month} (${input.scope_key}).`,
          highlights,
          budget_warnings: budgetWarnings,
          savings_note: `Épargne nette : ${(input.aggregates.net_savings_cents / 100).toFixed(2)} ${input.display_currency}.`,
        },
        model_used: 'clairflux-local-fallback',
      };
    },
  };
}

function createDefaultAnalyticsMonarchRepository(getNow: () => Date): AnalyticsMonarchRepository {
  let rev = 10;
  let dataRev = 10;
  const nextDataRev = (): ReturnType<typeof toSyncRevision> => {
    rev += 1;
    dataRev = rev;
    return toSyncRevision(rev);
  };
  const nextBriefRev = (): ReturnType<typeof toSyncRevision> => {
    rev += 1;
    return toSyncRevision(rev);
  };
  const seriesById = new Map<string, RecurringSeries>();
  const briefsByKey = new Map<string, AiMonthlyBrief>();

  const toMerchantKeySafe = (displayName: string): string => {
    const normalized = normalizeMerchantKey(displayName);
    return normalized.length > 0 ? normalized.slice(0, 160) : displayName.trim().toLowerCase().slice(0, 160);
  };

  return {
    async getCategoriesAnalytics(query) {
      return computeCategoryAnalytics({
        scope: query.scope,
        from: query.from,
        to: query.to,
        parent_category_id: query.parent_category_id,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: [],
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
        transactions: [],
        data_revision: rev,
      });
    },
    async getForecast(query) {
      return computeForecast({
        scope: query.scope,
        horizon: query.horizon,
        reference_month: query.reference_month,
        starting_balance_cents: 0,
        categories: DEFAULT_FRENCH_CATEGORY_PACK,
        transactions: [],
        series: [...seriesById.values()],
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
        transactions: [],
        data_revision: rev,
      });
    },
    async getRecurringCalendar(query) {
      const reconciled = reconcileAndDetectRecurringSeries({
        existingSeries: [...seriesById.values()],
        transactions: [],
      });
      for (const updated of reconciled.updated_series) {
        seriesById.set(updated.id, updated);
      }
      for (const created of reconciled.created_series) {
        seriesById.set(created.id, created);
      }
      return computeRecurringCalendarForMonth({
        month: query.month,
        include_income: query.include_income,
        scope: query.scope,
        status_filter: query.status,
        series: [...seriesById.values()],
        transactions: [],
        data_revision: rev,
      });
    },
    async createRecurringSeries(input) {
      const merchantKey = toMerchantKeySafe(input.display_name);
      const signedExpectedCents =
        input.direction === 'expense'
          ? -Math.abs(input.expected_amount_cents)
          : Math.abs(input.expected_amount_cents);

      const duplicate = [...seriesById.values()].find(
        (s) =>
          (s.deleted_at === null || s.deleted_at === undefined) &&
          s.merchant_key === merchantKey &&
          s.currency === input.currency &&
          s.cadence === input.cadence &&
          s.direction === input.direction,
      );
      if (duplicate !== undefined && duplicate.source === 'manual' && duplicate.status !== 'cancelled' && duplicate.status !== 'dismissed') {
        return {
          ok: false,
          reason: 'conflict',
          message: 'Une échéance récurrente identique existe déjà.',
        };
      }

      const newRev = nextDataRev();
      const nowIso = getNow().toISOString();
      const billingDay = input.billing_day ?? Number(input.next_expected_date.slice(8, 10));
      const saved: RecurringSeries = {
        id: duplicate?.id ?? parseRecurringSeriesId(randomUUID()),
        merchant_key: merchantKey,
        display_name: input.display_name,
        account_id: input.account_id ?? null,
        category_id: input.category_id ?? null,
        cadence: input.cadence,
        source: 'manual',
        direction: input.direction,
        expected_amount_cents: signedExpectedCents,
        currency: input.currency,
        tolerance_bp: input.tolerance_bp,
        billing_day: billingDay,
        last_seen_date: duplicate?.last_seen_date ?? input.next_expected_date,
        next_expected_date: input.next_expected_date,
        previous_amount_cents: duplicate?.previous_amount_cents ?? null,
        price_change_pct_bp: duplicate?.price_change_pct_bp ?? null,
        status: 'confirmed',
        cancelled_at: null,
        notes: input.notes ?? null,
        revision: newRev,
        updated_at: nowIso,
        deleted_at: null,
      };
      seriesById.set(saved.id, saved);
      return { ok: true, data: { series: saved, latest_revision: newRev } };
    },
    async updateRecurringSeries(id, input) {
      const existing = seriesById.get(id);
      if (existing === undefined || (existing.deleted_at !== null && existing.deleted_at !== undefined)) {
        return { ok: false, reason: 'not_found', message: 'Série récurrente introuvable.' };
      }

      const nextStatus: RecurringStatus = input.status ?? existing.status;
      const todayUtc = getNow().toISOString().slice(0, 10);
      const nextCancelledAt =
        nextStatus === 'cancelled'
          ? (input.cancelled_at ?? existing.cancelled_at ?? todayUtc)
          : input.cancelled_at !== undefined
            ? input.cancelled_at
            : existing.status === 'cancelled'
              ? null
              : existing.cancelled_at;
      const nextExpectedCents =
        input.expected_amount_cents !== undefined
          ? existing.direction === 'expense'
            ? -Math.abs(input.expected_amount_cents)
            : Math.abs(input.expected_amount_cents)
          : existing.expected_amount_cents;

      const newRev = nextDataRev();
      const updated: RecurringSeries = {
        ...existing,
        status: nextStatus,
        display_name: input.display_name ?? existing.display_name,
        billing_day: input.billing_day !== undefined ? input.billing_day : existing.billing_day,
        cadence: input.cadence ?? existing.cadence,
        expected_amount_cents: nextExpectedCents,
        next_expected_date: input.next_expected_date ?? existing.next_expected_date,
        category_id: input.category_id !== undefined ? input.category_id : existing.category_id,
        cancelled_at: nextCancelledAt,
        notes: input.notes !== undefined ? input.notes : existing.notes,
        revision: newRev,
        updated_at: getNow().toISOString(),
      };
      seriesById.set(id, updated);
      return { ok: true, data: { series: updated, latest_revision: newRev } };
    },
    async deleteRecurringSeries(id) {
      const existing = seriesById.get(id);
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
      const newRev = nextDataRev();
      const nowIso = getNow().toISOString();
      seriesById.set(id, {
        ...existing,
        revision: newRev,
        updated_at: nowIso,
        deleted_at: nowIso,
      });
      return { ok: true, data: { deleted_series_id: id, latest_revision: newRev } };
    },
    async getAiMonthlyBrief(query) {
      const displayCurrency = query.scope === 'usd_only' ? 'USD' : 'EUR';
      const key = `${query.month}|${query.scope}|${displayCurrency}`;
      const existing = briefsByKey.get(key) ?? null;
      return {
        cached: existing !== null,
        brief: existing,
        latest_revision: toSyncRevision(rev),
      };
    },
    async generateOrGetAiMonthlyBrief(input, dispatcher) {
      const displayCurrency = input.scope === 'usd_only' ? 'USD' : 'EUR';
      const key = `${input.month}|${input.scope}|${displayCurrency}`;
      const existing = briefsByKey.get(key);
      if (existing !== undefined && existing.data_revision === dataRev && !input.force_regenerate) {
        return {
          ok: true,
          data: { cached: true, brief: existing, latest_revision: rev },
        };
      }

      const dataRevision = dataRev;
      const dispatched = await dispatcher.generateBrief({
        month: input.month,
        scope_key: input.scope,
        display_currency: displayCurrency,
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
        data_revision: dataRevision,
        generated_at: getNow().toISOString(),
        revision: newRev,
      };
      briefsByKey.set(key, saved);
      return {
        ok: true,
        data: { cached: false, brief: saved, latest_revision: newRev },
      };
    },
  };
}

function createDefaultBalanceAnchorsRepository(getNow: () => Date): BalanceAnchorsRepository {
  const byId = new Map<string, BalanceAnchor & { deleted_at: string | null }>();
  let rev = 0;
  const nextRev = (): ReturnType<typeof toSyncRevision> => {
    rev += 1;
    return toSyncRevision(rev);
  };

  return {
    async listAnchors(accountId) {
      const active = [...byId.values()]
        .filter(
          (item) =>
            item.deleted_at === null && (accountId === undefined || item.account_id === accountId),
        )
        .sort((left, right) => right.anchor_date.localeCompare(left.anchor_date));
      return {
        anchors: active.map(({ deleted_at: _deleted, ...anchor }) => anchor),
        latest_revision: toSyncRevision(rev),
      };
    },
    async upsertAnchor(input) {
      const existing = [...byId.values()].find(
        (item) =>
          item.deleted_at === null &&
          item.account_id === input.account_id &&
          item.anchor_date === input.anchor_date,
      );
      const newRev = nextRev();
      const nowIso = getNow().toISOString();
      const id = existing?.id ?? parseBalanceAnchorId(randomUUID());
      const saved: BalanceAnchor & { deleted_at: string | null } = {
        id,
        account_id: input.account_id,
        anchor_date: input.anchor_date,
        balance_cents: input.balance_cents,
        balance_eur_cents: input.balance_cents,
        currency: 'EUR',
        note: input.note ?? null,
        revision: newRev,
        updated_at: nowIso,
        deleted_at: null,
      };
      byId.set(id, saved);
      const { deleted_at: _deleted, ...anchor } = saved;
      return {
        ok: true,
        created: existing === undefined,
        data: { anchor, latest_revision: newRev },
      };
    },
    async deleteAnchor(id) {
      const existing = byId.get(id);
      if (existing === undefined || existing.deleted_at !== null) {
        return {
          ok: false,
          reason: 'not_found',
          message: 'Solde réel de référence introuvable.',
        };
      }
      const newRev = nextRev();
      const nowIso = getNow().toISOString();
      byId.set(id, {
        ...existing,
        revision: newRev,
        updated_at: nowIso,
        deleted_at: nowIso,
      });
      return {
        ok: true,
        data: { deleted_anchor_id: id, latest_revision: newRev },
      };
    },
  };
}

function createDefaultTransferReconciliationRepository(): TransferReconciliationRepository {
  return {
    async reconcileTransfers() {
      return {
        auto_reconciled_count: 0,
        auto_reconciled_by_ai_count: 0,
        pending_review_pairs: [],
        latest_revision: toSyncRevision(0),
      };
    },
    async resolveTransferPair(input) {
      return {
        ok: true,
        data: {
          resolved_pair_key: `${input.debit_tx_id}:${input.credit_tx_id}`,
          action: input.action,
          transfer_group_id: input.action === 'confirm_transfer' ? randomUUID() : null,
          latest_revision: toSyncRevision(0),
        },
      };
    },
    async unmarkTransferGroup() {
      return {
        ok: false,
        reason: 'not_found',
        message: 'Groupe de transfert interne introuvable.',
      };
    },
  };
}

export function registerDomainRoutes(
  app: Hono<AppEnv>,
  deps: RouteDependencies,
  getNow: () => Date,
): void {
  const transactionsRepo =
    deps.transactionsRepository ?? createDefaultTransactionsRepository();
  const rulesRepo = deps.rulesRepository ?? createDefaultRulesRepository(getNow);
  const categoriesRepo =
    deps.categoriesRepository ?? createDefaultCategoriesRepository(getNow);
  const aiRepo =
    deps.aiCategorizationRepository ?? createDefaultAiCategorizationRepository();
  const aiDispatcher =
    deps.aiBackfillDispatcher ?? createDefaultAiBackfillDispatcher(getNow);
  const budgetsRepo = deps.budgetsRepository ?? createDefaultBudgetsRepository(getNow);
  const budgetMonarchRepo =
    deps.budgetMonarchRepository ?? createDefaultBudgetMonarchRepository(getNow);
  const analyticsRepo =
    deps.analyticsRepository ?? createDefaultAnalyticsRepository(getNow);
  const analyticsMonarchRepo =
    deps.analyticsMonarchRepository ?? createDefaultAnalyticsMonarchRepository(getNow);
  const aiMonthlyBriefDispatcher =
    deps.aiMonthlyBriefDispatcher ?? createDefaultAiMonthlyBriefDispatcher();
  const deltaMutationRepo =
    deps.deltaMutationRepository ?? createDefaultDeltaMutationRepository();
  const balanceAnchorsRepo =
    deps.balanceAnchorsRepository ?? createDefaultBalanceAnchorsRepository(getNow);
  const transferReconciliationRepo =
    deps.transferReconciliationRepository ?? createDefaultTransferReconciliationRepository();
  const apkRepo = deps.apk ?? createDefaultApkRepository();

  // ==========================================================================
  // GET /api/accounts
  // ==========================================================================
  app.get('/api/accounts', async (c) => {
    const rawQuery = {
      bank: c.req.query('bank'),
      currency: c.req.query('currency'),
    };
    const parsedQuery = AccountsQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de filtrage des comptes invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const filter: AccountsFilter = {
      ...(parsedQuery.data.bank !== undefined ? { bank: parsedQuery.data.bank } : {}),
      ...(parsedQuery.data.currency !== undefined
        ? { currency: parsedQuery.data.currency }
        : {}),
    };

    const result = await deps.accountsRepository.listAccounts(filter);
    return c.json(result, 200);
  });

  // ==========================================================================
  // POST /api/accounts/consolidate-revolut
  // ==========================================================================
  app.post('/api/accounts/consolidate-revolut', async (c) => {
    if (deps.accountsRepository.consolidateRevolutAccounts === undefined) {
      return errorResponse(
        c,
        500,
        'INTERNAL_ERROR',
        'La consolidation des comptes Revolut n’est pas activée sur cette instance.',
      );
    }

    const result = await deps.accountsRepository.consolidateRevolutAccounts();
    return c.json(result, 200);
  });

  // ==========================================================================
  // POST /api/accounts/merge
  // ==========================================================================
  app.post('/api/accounts/merge', async (c) => {
    if (deps.accountsRepository.mergeAccounts === undefined) {
      return errorResponse(
        c,
        500,
        'INTERNAL_ERROR',
        'La fusion manuelle des comptes n’est pas activée sur cette instance.',
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = MergeAccountsBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        422,
        'VALIDATION_ERROR',
        'Paramètres de fusion de comptes invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await deps.accountsRepository.mergeAccounts(parsedBody.data);
    if (!outcome.ok) {
      return errorResponse(
        c,
        outcome.reason === 'not_found' ? 404 : 422,
        outcome.reason === 'not_found' ? 'RESOURCE_NOT_FOUND' : 'VALIDATION_ERROR',
        outcome.message,
      );
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // GET /api/accounts/pending-approvals & POST /api/accounts/pending-approvals/:id/resolve
  // ==========================================================================
  app.get('/api/accounts/pending-approvals', async (c) => {
    if (deps.accountsRepository.listPendingApprovals === undefined) {
      return c.json(
        {
          approvals: [],
          latest_revision: toSyncRevision(0),
        },
        200,
      );
    }

    const result = await deps.accountsRepository.listPendingApprovals();
    return c.json(result, 200);
  });

  app.post('/api/accounts/pending-approvals/:id/resolve', async (c) => {
    if (deps.accountsRepository.resolvePendingApproval === undefined) {
      return errorResponse(
        c,
        500,
        'INTERNAL_ERROR',
        'La validation des comptes en attente n’est pas activée sur cette instance.',
      );
    }

    const parsedParam = PendingAccountApprovalIdParamSchema.safeParse({
      id: c.req.param('id'),
    });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de demande de compte invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = ResolvePendingAccountApprovalBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        422,
        'VALIDATION_ERROR',
        'Décision de validation de compte invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await deps.accountsRepository.resolvePendingApproval(
      parsedParam.data.id,
      parsedBody.data,
    );
    if (!outcome.ok) {
      const status =
        outcome.reason === 'not_found'
          ? 404
          : outcome.reason === 'conflict'
            ? 409
            : 422;
      const code =
        outcome.reason === 'not_found'
          ? 'RESOURCE_NOT_FOUND'
          : outcome.reason === 'conflict'
            ? 'BAD_REQUEST'
            : 'VALIDATION_ERROR';
      return errorResponse(c, status, code, outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // Settings: Gemini API Key Management (/api/settings/gemini-key)
  // ==========================================================================
  app.get('/api/settings/gemini-key', async (c) => {
    if (deps.settingsService === undefined) {
      return c.json(
        {
          configured: true,
          source: 'env' as const,
          masked_hint: null,
          updated_at: null,
        },
        200,
      );
    }
    const status = await deps.settingsService.getGeminiKeyStatus();
    return c.json(status, 200);
  });

  app.put('/api/settings/gemini-key', async (c) => {
    if (deps.settingsService === undefined) {
      return errorResponse(
        c,
        502,
        'AI_WORKER_UNAVAILABLE',
        'Gestionnaire de paramètres Gemini indisponible sur cette instance.',
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpdateGeminiKeyBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Clé API Gemini invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await deps.settingsService.updateGeminiKey(parsedBody.data.api_key);
    if (!outcome.ok) {
      if (outcome.reason === 'invalid_key') {
        return errorResponse(c, 422, 'VALIDATION_ERROR', outcome.message);
      }
      return errorResponse(c, 502, 'AI_WORKER_UNAVAILABLE', outcome.message, { retryable: true });
    }

    return c.json(outcome.status, 200);
  });

  app.delete('/api/settings/gemini-key', async (c) => {
    if (deps.settingsService === undefined) {
      return errorResponse(
        c,
        502,
        'AI_WORKER_UNAVAILABLE',
        'Gestionnaire de paramètres Gemini indisponible sur cette instance.',
      );
    }

    const status = await deps.settingsService.resetGeminiKey();
    return c.json(status, 200);
  });

  app.post('/api/settings/gemini-key/test', async (c) => {
    if (deps.settingsService === undefined) {
      return errorResponse(
        c,
        502,
        'AI_WORKER_UNAVAILABLE',
        'Gestionnaire de paramètres Gemini indisponible sur cette instance.',
      );
    }

    const result = await deps.settingsService.testActiveGeminiKey();
    return c.json(result, 200);
  });

  app.get('/api/settings/gemini-model', async (c) => {
    if (deps.settingsService?.getGeminiModelSettings === undefined) {
      return c.json(
        {
          model: DEFAULT_GEMINI_4_MODEL,
          thinking_level: DEFAULT_GEMINI_THINKING_LEVEL,
          source: 'default' as const,
          updated_at: null,
        },
        200,
      );
    }
    const settings = await deps.settingsService.getGeminiModelSettings();
    return c.json(settings, 200);
  });

  app.put('/api/settings/gemini-model', async (c) => {
    if (deps.settingsService?.updateGeminiModelSettings === undefined) {
      return errorResponse(
        c,
        502,
        'AI_WORKER_UNAVAILABLE',
        'Gestionnaire de modèle Gemini indisponible sur cette instance.',
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpdateGeminiModelSettingsBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Configuration modèle Gemini invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const settings = await deps.settingsService.updateGeminiModelSettings(parsedBody.data);
    return c.json(settings, 200);
  });

  app.delete('/api/settings/gemini-model', async (c) => {
    if (deps.settingsService?.resetGeminiModelSettings === undefined) {
      return errorResponse(
        c,
        502,
        'AI_WORKER_UNAVAILABLE',
        'Gestionnaire de modèle Gemini indisponible sur cette instance.',
      );
    }

    const settings = await deps.settingsService.resetGeminiModelSettings();
    return c.json(settings, 200);
  });

  // ==========================================================================
  // 1. Transactions: GET /api/transactions & PATCH /api/transactions/:id
  // ==========================================================================
  app.get('/api/transactions', async (c) => {
    const rawQuery = {
      bank: c.req.query('bank'),
      account_id: c.req.query('account_id'),
      currency: c.req.query('currency'),
      has_notes: c.req.query('has_notes'),
      search: c.req.query('search'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      limit: c.req.query('limit'),
    };
    const parsedQuery = TransactionsQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de filtrage des transactions invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const filter: TransactionsFilter = {
      ...(parsedQuery.data.bank !== undefined ? { bank: parsedQuery.data.bank } : {}),
      ...(parsedQuery.data.account_id !== undefined
        ? { account_id: parsedQuery.data.account_id }
        : {}),
      ...(parsedQuery.data.currency !== undefined
        ? { currency: parsedQuery.data.currency }
        : {}),
      ...(parsedQuery.data.has_notes !== undefined
        ? { has_notes: parsedQuery.data.has_notes }
        : {}),
      ...(parsedQuery.data.search !== undefined ? { search: parsedQuery.data.search } : {}),
      ...(parsedQuery.data.from !== undefined ? { from: parsedQuery.data.from } : {}),
      ...(parsedQuery.data.to !== undefined ? { to: parsedQuery.data.to } : {}),
      limit: parsedQuery.data.limit ?? 50,
    };

    const result = await transactionsRepo.listTransactions(filter);
    return c.json(result, 200);
  });

  app.patch('/api/transactions/:id', async (c) => {
    const parsedParam = TransactionIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de transaction invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = PatchTransactionBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de mise à jour de transaction invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const patchInput: TransactionPatchInput = {
      ...(parsedBody.data.note !== undefined ? { note: parsedBody.data.note } : {}),
      ...(parsedBody.data.category !== undefined ? { category: parsedBody.data.category } : {}),
      ...(parsedBody.data.category_id !== undefined
        ? { category_id: parsedBody.data.category_id }
        : {}),
      ...(parsedBody.data.subcategory_id !== undefined
        ? { subcategory_id: parsedBody.data.subcategory_id }
        : {}),
      ...(parsedBody.data.is_manual_category !== undefined
        ? { is_manual_category: parsedBody.data.is_manual_category }
        : {}),
      ...(parsedBody.data.is_internal_transfer !== undefined
        ? { is_internal_transfer: parsedBody.data.is_internal_transfer }
        : {}),
    };

    const outcome = await transactionsRepo.patchTransaction(parsedParam.data.id, patchInput);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', 'Transaction introuvable.');
    }

    return c.json(
      {
        transaction: outcome.transaction,
        latest_revision: outcome.latest_revision,
      },
      200,
    );
  });

  // ==========================================================================
  // 2. Categorization Rules: GET/POST/PATCH/DELETE + reorder + reapply
  // ==========================================================================
  app.get('/api/rules', async (c) => {
    const result = await rulesRepo.listRules();
    return c.json(result, 200);
  });

  app.post('/api/rules', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = CreateRuleBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de création de règle invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const result = await rulesRepo.createRule(parsedBody.data);
    return c.json(result, 201);
  });

  app.post('/api/rules/reorder', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = ReorderRulesBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de réorganisation des règles invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const result = await rulesRepo.reorderRules(parsedBody.data.items);
    return c.json(result, 200);
  });

  app.post('/api/rules/reapply', async (c) => {
    const rawBody = await c.req.text();
    if (rawBody.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return errorResponse(c, 400, 'BAD_REQUEST', 'Corps JSON malformé.');
      }
      const parsedBody = ReapplyRulesBodySchema.safeParse(parsedJson);
      if (!parsedBody.success) {
        return errorResponse(
          c,
          400,
          'BAD_REQUEST',
          'Paramètres de réapplication invalides.',
          { details: formatZodIssues(parsedBody.error) },
        );
      }
    }

    const result = await rulesRepo.reapplyRules();
    return c.json(result, 200);
  });

  app.patch('/api/rules/:id', async (c) => {
    const parsedParam = RuleIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de règle invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpdateRuleBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de modification de règle invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await rulesRepo.updateRule(parsedParam.data.id, parsedBody.data);
    if (!outcome.ok) {
      if (outcome.reason === 'invalid_regex') {
        return errorResponse(
          c,
          400,
          'BAD_REQUEST',
          'Expression régulière invalide ou non bornée (protection anti-ReDoS).',
        );
      }
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', 'Règle introuvable.');
    }

    return c.json(outcome.data, 200);
  });

  app.delete('/api/rules/:id', async (c) => {
    const parsedParam = RuleIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de règle invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const outcome = await rulesRepo.deleteRule(parsedParam.data.id);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', 'Règle introuvable.');
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // 2bis. Categories & Subcategories: GET/POST/PATCH/MERGE/DELETE
  // ==========================================================================
  app.get('/api/categories', async (c) => {
    const parsedQuery = CategoriesQuerySchema.safeParse({
      include_archived: c.req.query('include_archived'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de consultation des catégories invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const result = await categoriesRepo.listCategories({
      ...(parsedQuery.data.include_archived !== undefined
        ? { include_archived: parsedQuery.data.include_archived }
        : {}),
    });
    return c.json(result, 200);
  });

  app.post('/api/categories', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = CreateCategoryBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de création de catégorie invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await categoriesRepo.createCategory(parsedBody.data);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'parent_not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'depth_exceeded':
          return errorResponse(c, 422, 'CATEGORY_DEPTH_EXCEEDED', outcome.message);
        case 'conflict':
          return errorResponse(c, 409, 'CATEGORY_CONFLICT', outcome.message);
      }
    }

    return c.json(outcome.data, 201);
  });

  app.patch('/api/categories/:id', async (c) => {
    const parsedParam = CategoryIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de catégorie invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpdateCategoryBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de mise à jour de catégorie invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await categoriesRepo.updateCategory(parsedParam.data.id, parsedBody.data);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'conflict':
          return errorResponse(c, 409, 'CATEGORY_CONFLICT', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  app.post('/api/categories/:id/merge', async (c) => {
    const parsedParam = CategoryIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de catégorie source invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = MergeCategoryBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de fusion de catégorie invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await categoriesRepo.mergeCategory(parsedParam.data.id, parsedBody.data);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'source_not_found':
        case 'target_not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'same_category':
          return errorResponse(c, 422, 'VALIDATION_ERROR', outcome.message);
        case 'depth_exceeded':
          return errorResponse(c, 422, 'CATEGORY_DEPTH_EXCEEDED', outcome.message);
        case 'protected_or_has_children':
          return errorResponse(c, 409, 'CATEGORY_HAS_CHILDREN_OR_SYSTEM', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  app.delete('/api/categories/:id', async (c) => {
    const parsedParam = CategoryIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de catégorie invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const queryReassign = c.req.query('reassign_to_category_id');
    const queryReassignSub = c.req.query('reassign_to_subcategory_id');
    const rawBody = await c.req.text();
    let candidate: Record<string, unknown> = {};

    if (rawBody.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return errorResponse(c, 400, 'BAD_REQUEST', 'Corps JSON malformé.');
      }
      if (!isPlainRecord(parsedJson)) {
        return errorResponse(
          c,
          400,
          'BAD_REQUEST',
          'Corps de suppression de catégorie invalide.',
        );
      }
      candidate = { ...parsedJson };
    }

    if (queryReassign !== undefined && candidate['reassign_to_category_id'] === undefined) {
      candidate['reassign_to_category_id'] = queryReassign;
    }
    if (queryReassignSub !== undefined && candidate['reassign_to_subcategory_id'] === undefined) {
      candidate['reassign_to_subcategory_id'] = queryReassignSub;
    }

    const parsedBody = DeleteCategoryBodySchema.safeParse(candidate);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de suppression de catégorie invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await categoriesRepo.deleteCategory(parsedParam.data.id, parsedBody.data);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'not_found':
        case 'target_not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'reassign_required':
          return errorResponse(c, 422, 'CATEGORY_REASSIGN_REQUIRED', outcome.message);
        case 'has_children_or_system':
          return errorResponse(c, 409, 'CATEGORY_HAS_CHILDREN_OR_SYSTEM', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // 3. Budgets: GET /api/budgets, PUT /api/budgets, DELETE /api/budgets
  // ==========================================================================
  app.get('/api/budgets', async (c) => {
    const parsedQuery = GetBudgetsQuerySchema.safeParse({
      month: c.req.query('month'),
      currency: c.req.query('currency'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de consultation des budgets invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const targetMonth =
      parsedQuery.data.month ?? getNow().toISOString().slice(0, 7);

    const query: { readonly month: string; readonly currency?: Currency } = {
      month: targetMonth,
      ...(parsedQuery.data.currency !== undefined
        ? { currency: parsedQuery.data.currency }
        : {}),
    };

    const result = await budgetsRepo.listBudgets(query);
    return c.json(result, 200);
  });

  app.put('/api/budgets', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = PutBudgetBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Configuration de budget invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const result = await budgetsRepo.upsertBudget(parsedBody.data);
    return c.json(result, 200);
  });

  app.delete('/api/budgets', async (c) => {
    const queryCategory = c.req.query('category');
    let candidate: unknown;

    if (queryCategory !== undefined) {
      candidate = { category: queryCategory };
    } else {
      const jsonBody = await parseJsonBody(c);
      if (!jsonBody.ok) {
        return jsonBody.response;
      }
      candidate = jsonBody.data;
    }

    const parsed = DeleteBudgetSchema.safeParse(candidate);
    if (!parsed.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Catégorie de budget à supprimer invalide.',
        { details: formatZodIssues(parsed.error) },
      );
    }

    const deleted = await budgetsRepo.deleteBudget(parsed.data.category);
    if (deleted === null) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', 'Budget introuvable pour cette catégorie.');
    }

    return c.json(deleted, 200);
  });

  app.delete('/api/budgets/:category', async (c) => {
    const parsed = DeleteBudgetSchema.safeParse({ category: c.req.param('category') });
    if (!parsed.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Catégorie de budget à supprimer invalide.',
        { details: formatZodIssues(parsed.error) },
      );
    }

    const deleted = await budgetsRepo.deleteBudget(parsed.data.category);
    if (deleted === null) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', 'Budget introuvable pour cette catégorie.');
    }

    return c.json(deleted, 200);
  });

  // ==========================================================================
  // 3bis. Monarch Budgets, Rollover & Overrides (/api/budgets/plan|configs|overrides)
  // ==========================================================================
  app.get('/api/budgets/plan', async (c) => {
    const parsedQuery = BudgetPlanQuerySchema.safeParse({
      month: c.req.query('month'),
      scope: c.req.query('scope'),
      view: c.req.query('view'),
      year: c.req.query('year'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de consultation du plan budgétaire invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const defaultMonth = getNow().toISOString().slice(0, 7);
    const targetMonth = parsedQuery.data.month ?? defaultMonth;
    const targetYear = parsedQuery.data.year ?? targetMonth.slice(0, 4);

    const result = await budgetMonarchRepo.getPlan({
      month: targetMonth,
      scope: parsedQuery.data.scope,
      view: parsedQuery.data.view,
      year: targetYear,
    });
    return c.json(result, 200);
  });

  app.put('/api/budgets/configs/bulk', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = BulkUpsertBudgetConfigsBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      const isSemanticValidation = parsedBody.error.issues.some(
        (issue) => issue.code === 'custom' || issue.path.includes('rollover_start_month'),
      );
      return errorResponse(
        c,
        isSemanticValidation ? 422 : 400,
        isSemanticValidation ? 'VALIDATION_ERROR' : 'BAD_REQUEST',
        'Configuration budgétaire groupée invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await budgetMonarchRepo.bulkUpsertConfigs(parsedBody.data);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  app.put('/api/budgets/configs/:categoryId', async (c) => {
    const parsedParam = BudgetCategoryIdParamSchema.safeParse({
      categoryId: c.req.param('categoryId'),
    });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de catégorie budgétaire invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpsertBudgetConfigBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      const isSemanticValidation = parsedBody.error.issues.some(
        (issue) => issue.code === 'custom' || issue.path.includes('rollover_start_month'),
      );
      return errorResponse(
        c,
        isSemanticValidation ? 422 : 400,
        isSemanticValidation ? 'VALIDATION_ERROR' : 'BAD_REQUEST',
        'Configuration budgétaire invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await budgetMonarchRepo.upsertConfig(
      parsedParam.data.categoryId,
      parsedBody.data,
    );
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  app.delete('/api/budgets/configs/:categoryId', async (c) => {
    const parsedParam = BudgetCategoryIdParamSchema.safeParse({
      categoryId: c.req.param('categoryId'),
    });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de catégorie budgétaire invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const outcome = await budgetMonarchRepo.deleteConfig(parsedParam.data.categoryId);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  app.put('/api/budgets/overrides/:categoryId/:month', async (c) => {
    const parsedParams = BudgetOverrideParamsSchema.safeParse({
      categoryId: c.req.param('categoryId'),
      month: c.req.param('month'),
    });
    if (!parsedParams.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de surcharge mensuelle budgétaire invalides.',
        { details: formatZodIssues(parsedParams.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpsertBudgetOverrideBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps d’ajustement mensuel budgétaire invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await budgetMonarchRepo.upsertOverride(
      parsedParams.data.categoryId,
      parsedParams.data.month,
      parsedBody.data,
    );
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // 3.5 Budget Settings: GET & PUT /api/budgets/settings
  // ==========================================================================
  app.get('/api/budgets/settings', async (c) => {
    if (budgetMonarchRepo.getBudgetSettings === undefined) {
      return c.json(
        {
          monthly_savings_goal_cents: null,
          revision: toSyncRevision(0),
          updated_at: getNow().toISOString(),
        },
        200,
      );
    }

    const settings = await budgetMonarchRepo.getBudgetSettings();
    return c.json(settings, 200);
  });

  app.put('/api/budgets/settings', async (c) => {
    if (budgetMonarchRepo.updateBudgetSettings === undefined) {
      return errorResponse(
        c,
        500,
        'INTERNAL_ERROR',
        'La gestion des préférences budgétaires n’est pas activée sur cette instance.',
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpdateBudgetSettingsBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        422,
        'VALIDATION_ERROR',
        'Paramètres d’objectif d’épargne invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const saved = await budgetMonarchRepo.updateBudgetSettings(parsedBody.data);
    return c.json(saved, 200);
  });

  // ==========================================================================
  // 4. Analytics Overview: GET /api/analytics/overview
  // ==========================================================================
  app.get('/api/analytics/overview', async (c) => {
    const parsedQuery = AnalyticsOverviewQuerySchema.safeParse({
      scope: c.req.query('scope'),
      currency_mode: c.req.query('currency_mode'),
      expense_comparison: c.req.query('expense_comparison'),
      reference_month: c.req.query('reference_month'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres analytiques invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const query: AnalyticsOverviewQuery = {
      scope: parsedQuery.data.scope,
      currency_mode: parsedQuery.data.currency_mode,
      expense_comparison: parsedQuery.data.expense_comparison,
      reference_month:
        parsedQuery.data.reference_month ?? getNow().toISOString().slice(0, 7),
    };

    const overview = await analyticsRepo.getOverview(query);
    return c.json(overview, 200);
  });

  // ==========================================================================
  // 4b. Monarch Analytics, Forecast, Recurring & AI Monthly Brief (Lot 4)
  // ==========================================================================
  app.get('/api/analytics/categories', async (c) => {
    const parsedQuery = AnalyticsCategoriesQuerySchema.safeParse({
      scope: c.req.query('scope'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      parent_category_id: c.req.query('parent_category_id'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres analytiques par catégorie invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const currentMonth = getNow().toISOString().slice(0, 7);
    const from = parsedQuery.data.from ?? `${currentMonth}-01`;
    const to = parsedQuery.data.to ?? lastDayOfMonthIso(currentMonth);

    const result = await analyticsMonarchRepo.getCategoriesAnalytics({
      scope: parsedQuery.data.scope,
      from,
      to,
      ...(parsedQuery.data.parent_category_id !== undefined
        ? { parent_category_id: parsedQuery.data.parent_category_id }
        : {}),
    });
    return c.json(result, 200);
  });

  app.get('/api/analytics/cashflow', async (c) => {
    const parsedQuery = AnalyticsCashflowQuerySchema.safeParse({
      scope: c.req.query('scope'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      months: c.req.query('months'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de flux de trésorerie invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const currentMonth = getNow().toISOString().slice(0, 7);
    const months = parsedQuery.data.months;
    const to = parsedQuery.data.to ?? lastDayOfMonthIso(currentMonth);
    const from =
      parsedQuery.data.from ?? `${addMonthsToBudgetMonth(to.slice(0, 7), -(months - 1))}-01`;

    const result = await analyticsMonarchRepo.getCashflow({
      scope: parsedQuery.data.scope,
      from,
      to,
      months,
    });
    return c.json(result, 200);
  });

  app.get('/api/analytics/forecast', async (c) => {
    const parsedQuery = AnalyticsForecastQuerySchema.safeParse({
      scope: c.req.query('scope'),
      horizon: c.req.query('horizon'),
      reference_month: c.req.query('reference_month'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de projection financière invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const referenceMonth = parsedQuery.data.reference_month ?? getNow().toISOString().slice(0, 7);
    const result = await analyticsMonarchRepo.getForecast({
      scope: parsedQuery.data.scope,
      horizon: parsedQuery.data.horizon,
      reference_month: referenceMonth,
    });
    return c.json(result, 200);
  });

  app.get('/api/analytics/merchants', async (c) => {
    const parsedQuery = AnalyticsMerchantsQuerySchema.safeParse({
      scope: c.req.query('scope'),
      from: c.req.query('from'),
      to: c.req.query('to'),
      limit: c.req.query('limit'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de classement des marchands invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const result = await analyticsMonarchRepo.getTopMerchants({
      scope: parsedQuery.data.scope,
      limit: parsedQuery.data.limit,
      ...(parsedQuery.data.from !== undefined ? { from: parsedQuery.data.from } : {}),
      ...(parsedQuery.data.to !== undefined ? { to: parsedQuery.data.to } : {}),
    });
    return c.json(result, 200);
  });

  app.get('/api/analytics/recurring', async (c) => {
    const parsedQuery = AnalyticsRecurringQuerySchema.safeParse({
      month: c.req.query('month'),
      include_income: c.req.query('include_income'),
      scope: c.req.query('scope'),
      status: c.req.query('status'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres du calendrier récurrent invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const month = parsedQuery.data.month ?? getNow().toISOString().slice(0, 7);
    const result = await analyticsMonarchRepo.getRecurringCalendar({
      month,
      include_income: parsedQuery.data.include_income,
      scope: parsedQuery.data.scope,
      ...(parsedQuery.data.status !== undefined ? { status: parsedQuery.data.status } : {}),
    });
    return c.json(result, 200);
  });

  app.post('/api/analytics/recurring', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = CreateRecurringSeriesBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de création d’échéance récurrente invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await analyticsMonarchRepo.createRecurringSeries(parsedBody.data);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'conflict':
          return errorResponse(c, 409, 'VALIDATION_ERROR', outcome.message);
        case 'invalid_reference':
          return errorResponse(c, 422, 'VALIDATION_ERROR', outcome.message);
      }
    }

    return c.json(outcome.data, 201);
  });

  app.patch('/api/analytics/recurring/:id', async (c) => {
    const parsedParam = RecurringSeriesIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de série récurrente invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpdateRecurringSeriesBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de mise à jour d’échéance récurrente invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await analyticsMonarchRepo.updateRecurringSeries(
      parsedParam.data.id,
      parsedBody.data,
    );
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'conflict':
          return errorResponse(c, 409, 'VALIDATION_ERROR', outcome.message);
        case 'invalid_reference':
          return errorResponse(c, 422, 'VALIDATION_ERROR', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  app.delete('/api/analytics/recurring/:id', async (c) => {
    const parsedParam = RecurringSeriesIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de série récurrente invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const outcome = await analyticsMonarchRepo.deleteRecurringSeries(parsedParam.data.id);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'auto_series_use_dismiss':
          return errorResponse(c, 409, 'RECURRING_AUTO_SERIES_USE_DISMISS', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  app.get('/api/ai/monthly-brief', async (c) => {
    const parsedQuery = AiMonthlyBriefQuerySchema.safeParse({
      month: c.req.query('month'),
      scope: c.req.query('scope'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de lecture du bilan IA invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const month = parsedQuery.data.month ?? getNow().toISOString().slice(0, 7);
    const result = await analyticsMonarchRepo.getAiMonthlyBrief({
      month,
      scope: parsedQuery.data.scope,
    });
    return c.json(result, 200);
  });

  app.post('/api/ai/monthly-brief', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = GenerateAiMonthlyBriefBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Corps de génération du bilan IA invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await analyticsMonarchRepo.generateOrGetAiMonthlyBrief(
      parsedBody.data,
      aiMonthlyBriefDispatcher,
    );
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'worker_unavailable':
          return errorResponse(c, 502, 'AI_WORKER_UNAVAILABLE', outcome.message, {
            retryable: true,
          });
        case 'upstream_gemini_error':
          return errorResponse(c, 502, 'UPSTREAM_GEMINI_ERROR', outcome.message, {
            retryable: true,
          });
      }
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // 5. Delta Sync: GET /api/sync/delta & POST /api/sync/delta
  // ==========================================================================
  app.get('/api/sync/delta', async (c) => {
    const rawQuery = {
      since: c.req.query('since'),
      since_timestamp: c.req.query('since_timestamp'),
      limit: c.req.query('limit'),
    };
    const parsedQuery = DeltaSyncQuerySchema.safeParse(rawQuery);
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de synchronisation delta invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const deltaQuery: DeltaSyncQuery = {
      since: parsedQuery.data.since,
      limit: parsedQuery.data.limit ?? 500,
      ...(parsedQuery.data.since_timestamp !== undefined
        ? { since_timestamp: parsedQuery.data.since_timestamp }
        : {}),
    };

    const delta: DeltaSyncResponse = await deps.syncDeltaRepository.getDelta(deltaQuery);
    return c.json(delta, 200);
  });

  app.post('/api/sync/delta', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = PostSyncDeltaBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Lot de mutations Outbox invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const result = await deltaMutationRepo.applyOutboxBatch(parsedBody.data.mutations);
    return c.json(result, 200);
  });

  // ==========================================================================
  // 6. Drive Manual Trigger: POST /api/sync/drive
  // ==========================================================================
  app.post('/api/sync/drive', async (c) => {
    const rawBody = await c.req.text();
    if (rawBody.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return errorResponse(c, 400, 'BAD_REQUEST', 'Corps JSON malformé.');
      }

      if (isPlainRecord(parsedJson)) {
        const candidateFolderId =
          typeof parsedJson['folder_id'] === 'string'
            ? parsedJson['folder_id']
            : typeof parsedJson['drive_folder_id'] === 'string'
              ? parsedJson['drive_folder_id']
              : undefined;

        if (candidateFolderId !== undefined && !isAllowedDriveFolderId(candidateFolderId)) {
          return errorResponse(
            c,
            403,
            'INVALID_DRIVE_FOLDER_SCOPE',
            'Périmètre Google Drive interdit : seuls les 2 dossiers configurés sont autorisés.',
            { details: { folder_id: candidateFolderId } },
          );
        }
      }

      const validatedBody = EmptyTriggerBodySchema.safeParse(parsedJson);
      if (!validatedBody.success) {
        return errorResponse(
          c,
          422,
          'VALIDATION_ERROR',
          'Le déclenchement manuel Drive n’accepte aucun paramètre arbitraire.',
          { details: formatZodIssues(validatedBody.error) },
        );
      }
    }

    const syncResult = await deps.driveSyncService.triggerManualSync();

    if (syncResult.ok) {
      return c.json(
        {
          run: {
            ...syncResult.run,
            allowed_folders: EXCLUSIVE_DRIVE_FOLDERS,
          },
        },
        202,
      );
    }

    switch (syncResult.reason) {
      case 'already_running':
        return errorResponse(
          c,
          409,
          'SYNC_ALREADY_RUNNING',
          'Une synchronisation Google Drive est déjà en cours.',
          {
            retryable: true,
            details: { active_run_id: syncResult.activeRunId },
          },
        );
      case 'upstream_error':
        return errorResponse(
          c,
          502,
          'UPSTREAM_DRIVE_ERROR',
          syncResult.message,
          { retryable: true },
        );
      default:
        return assertNever(syncResult);
    }
  });

  // ==========================================================================
  // 7. Android APK Status & Download: GET /api/apk/status, GET /api/apk/download
  // ==========================================================================
  app.get('/api/apk/status', async (c) => {
    const status = ApkStatusSchema.parse(await apkRepo.getStatus());
    return c.json(status, 200);
  });

  app.get('/api/apk/download', async (c) => {
    if (apkRepo.openStream !== undefined) {
      const streamed = await apkRepo.openStream();
      if (streamed === null) {
        return errorResponse(
          c,
          404,
          'RESOURCE_NOT_FOUND',
          'APK ClairFlux non encore compilé.',
        );
      }
      const safeFilename =
        streamed.filename.replace(/["\\\r\n]/g, '').trim() || 'clairflux-release.apk';
      return new Response(streamed.stream, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.android.package-archive',
          'Content-Disposition': `attachment; filename="${safeFilename}"`,
          'Content-Length': String(streamed.sizeBytes),
          'Cache-Control': 'no-store',
        },
      });
    }

    const artifact = await apkRepo.readBinary();
    if (artifact === null) {
      return errorResponse(
        c,
        404,
        'RESOURCE_NOT_FOUND',
        'APK ClairFlux non encore compilé.',
      );
    }

    const safeFilename =
      artifact.filename.replace(/["\\\r\n]/g, '').trim() || 'clairflux-release.apk';

    return c.body(Buffer.from(artifact.bytes), 200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': `attachment; filename="${safeFilename}"`,
      'Content-Length': String(artifact.sizeBytes),
      'Cache-Control': 'no-store',
    });
  });

  // ==========================================================================
  // 8. AI Categorization, Review Queue & Rule Suggestions (/api/ai/*)
  // ==========================================================================
  app.post('/api/ai/categorize/backfill', async (c) => {
    let limit: number | undefined;
    const rawBody = await c.req.text();
    if (rawBody.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return errorResponse(c, 400, 'BAD_REQUEST', 'Corps JSON malformé.');
      }
      const parsedBody = AiBackfillBodySchema.safeParse(parsedJson);
      if (!parsedBody.success) {
        return errorResponse(
          c,
          400,
          'BAD_REQUEST',
          'Paramètres de rattrapage IA invalides.',
          { details: formatZodIssues(parsedBody.error) },
        );
      }
      limit = parsedBody.data.limit;
    }

    const result = await aiDispatcher.triggerBackfill({ limit });
    if (result.ok) {
      return c.json(
        {
          run_id: result.run_id,
          status: result.status,
          accepted_at: result.accepted_at,
        },
        202,
      );
    }

    switch (result.reason) {
      case 'already_running':
        return errorResponse(
          c,
          409,
          'AI_BACKFILL_ALREADY_RUNNING',
          'Une catégorisation IA par lots est déjà en cours.',
          {
            retryable: true,
            details: { active_run_id: result.activeRunId },
          },
        );
      case 'worker_unavailable':
        return errorResponse(c, 502, 'AI_WORKER_UNAVAILABLE', result.message, {
          retryable: true,
        });
      default:
        return assertNever(result);
    }
  });

  app.get('/api/ai/categorize/status', async (c) => {
    const parsedQuery = AiStatusQuerySchema.safeParse({
      run_id: c.req.query('run_id'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de statut IA invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const status = await aiRepo.getStatus({
      ...(parsedQuery.data.run_id !== undefined ? { run_id: parsedQuery.data.run_id } : {}),
    });
    return c.json(status, 200);
  });

  app.post('/api/ai/categorize/cancel', async (c) => {
    let runId: string | undefined;
    const rawBody = await c.req.text();
    if (rawBody.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return errorResponse(c, 400, 'BAD_REQUEST', 'Corps JSON malformé.');
      }
      const parsedBody = AiCancelBodySchema.safeParse(parsedJson);
      if (!parsedBody.success) {
        return errorResponse(
          c,
          400,
          'BAD_REQUEST',
          'Paramètres d’annulation IA invalides.',
          { details: formatZodIssues(parsedBody.error) },
        );
      }
      runId = parsedBody.data.run_id;
    }

    const result = await aiDispatcher.cancelBackfill({ run_id: runId });
    if (result.ok) {
      return c.json(
        {
          run_id: result.run_id,
          status: result.status,
          cancelled_at: result.cancelled_at,
        },
        200,
      );
    }

    switch (result.reason) {
      case 'not_running':
        return errorResponse(c, 409, 'AI_BACKFILL_NOT_RUNNING', result.message);
      case 'worker_unavailable':
        return errorResponse(c, 502, 'AI_WORKER_UNAVAILABLE', result.message, {
          retryable: true,
        });
      default:
        return assertNever(result);
    }
  });

  app.get('/api/ai/review-queue', async (c) => {
    const parsedQuery = AiReviewQueueQuerySchema.safeParse({
      limit: c.req.query('limit'),
      offset: c.req.query('offset'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de boîte de révision IA invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const result = await aiRepo.getReviewQueue({
      limit: parsedQuery.data.limit ?? 50,
      offset: parsedQuery.data.offset ?? 0,
    });
    return c.json(result, 200);
  });

  app.post('/api/ai/review-queue/resolve', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = ResolveAiReviewBatchSchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Décisions de révision IA invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await aiRepo.resolveReviewDecisions(parsedBody.data.decisions);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'not_found':
          return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
        case 'invalid_decision':
          return errorResponse(c, 422, 'AI_INVALID_DECISION', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  app.get('/api/ai/rule-suggestions', async (c) => {
    const parsedQuery = AiRuleSuggestionsQuerySchema.safeParse({
      status: c.req.query('status'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de filtrage des suggestions de règles invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const result = await aiRepo.listRuleSuggestions({
      ...(parsedQuery.data.status !== undefined ? { status: parsedQuery.data.status } : {}),
    });
    return c.json(result, 200);
  });

  app.post('/api/ai/rule-suggestions/:id/accept', async (c) => {
    const parsedParam = AiSuggestionIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de suggestion de règle invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const outcome = await aiRepo.acceptRuleSuggestion(parsedParam.data.id);
    if (!outcome.ok) {
      switch (outcome.reason) {
        case 'not_found':
          return errorResponse(c, 404, 'AI_SUGGESTION_NOT_FOUND', outcome.message);
        case 'already_resolved':
          return errorResponse(c, 409, 'AI_INVALID_DECISION', outcome.message);
      }
    }

    return c.json(outcome.data, 200);
  });

  app.post('/api/ai/rule-suggestions/:id/dismiss', async (c) => {
    const parsedParam = AiSuggestionIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de suggestion de règle invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const outcome = await aiRepo.dismissRuleSuggestion(parsedParam.data.id);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'AI_SUGGESTION_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // 9. Multi-Date Account Balance Anchors (/api/balance-anchors)
  // ==========================================================================
  app.get('/api/balance-anchors', async (c) => {
    const parsedQuery = BalanceAnchorsQuerySchema.safeParse({
      account_id: c.req.query('account_id'),
    });
    if (!parsedQuery.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de filtrage des soldes de référence invalides.',
        { details: formatZodIssues(parsedQuery.error) },
      );
    }

    const result = await balanceAnchorsRepo.listAnchors(parsedQuery.data.account_id);
    return c.json(result, 200);
  });

  app.post('/api/balance-anchors', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UpsertBalanceAnchorBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Données de solde réel de référence invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await balanceAnchorsRepo.upsertAnchor(parsedBody.data);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, outcome.created ? 201 : 200);
  });

  app.delete('/api/balance-anchors/:id', async (c) => {
    const parsedParam = BalanceAnchorIdParamSchema.safeParse({ id: c.req.param('id') });
    if (!parsedParam.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de solde de référence invalide.',
        { details: formatZodIssues(parsedParam.error) },
      );
    }

    const outcome = await balanceAnchorsRepo.deleteAnchor(parsedParam.data.id);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  // ==========================================================================
  // 10. Hybrid Inter-Account Transfer Reconciliation (/api/transfers/*)
  // ==========================================================================
  app.post('/api/transfers/reconcile', async (c) => {
    const rawBody = await c.req.text();
    let parsedJson: unknown = {};
    if (rawBody.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawBody);
      } catch {
        return errorResponse(c, 400, 'BAD_REQUEST', 'Corps JSON malformé.');
      }
    }

    const parsedBody = ReconcileTransfersRequestSchema.safeParse(parsedJson);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Paramètres de réconciliation des virements invalides.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const result = await transferReconciliationRepo.reconcileTransfers(
      parsedBody.data,
      deps.transferDecisionDispatcher,
    );
    return c.json(result, 200);
  });

  app.post('/api/transfers/resolve', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = ResolveTransferPairBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Décision de réconciliation de virement invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await transferReconciliationRepo.resolveTransferPair(parsedBody.data);
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });

  app.post('/api/transfers/unmark', async (c) => {
    const jsonBody = await parseJsonBody(c);
    if (!jsonBody.ok) {
      return jsonBody.response;
    }

    const parsedBody = UnmarkTransferGroupBodySchema.safeParse(jsonBody.data);
    if (!parsedBody.success) {
      return errorResponse(
        c,
        400,
        'BAD_REQUEST',
        'Identifiant de groupe de transfert invalide.',
        { details: formatZodIssues(parsedBody.error) },
      );
    }

    const outcome = await transferReconciliationRepo.unmarkTransferGroup(
      parsedBody.data.transfer_group_id,
    );
    if (!outcome.ok) {
      return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', outcome.message);
    }

    return c.json(outcome.data, 200);
  });
}
