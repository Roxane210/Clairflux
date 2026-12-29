import {
  AiCategorizationRunSchema,
  AiMonthlyBriefResponseSchema,
  AiReviewItemSchema,
  AiRuleSuggestionSchema,
  ApiErrorEnvelopeSchema,
  BalanceAnchorSchema,
  BudgetConfigSchema,
  BudgetMonthlyOverrideSchema,
  BudgetSettingsSchema,
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  CategorizationRuleSchema,
  CategorySchema,
  ConsolidateRevolutResultSchema,
  GeminiKeyStatusSchema,
  GeminiModelSettingsSchema,
  MergeAccountsResultSchema,
  ReconcileTransfersResponseSchema,
  RecurringSeriesSchema,
  ResolvePendingAccountApprovalResultSchema,
  TestGeminiKeyResponseSchema,
  parseRuleId,
  toSyncRevision,
  type AccountId,
  type AiCategorizationRun,
  type AiMonthlyBrief,
  type AiReviewItem,
  type AiRuleSuggestion,
  type BalanceAnchor,
  type Bank,
  type BudgetConfig,
  type BudgetGroup,
  type BudgetMonth,
  type BudgetMonthlyOverride,
  type BudgetSettings,
  type BulkUpsertBudgetConfigsBody,
  type CategorizationRule,
  type Category,
  type CategoryId,
  type ConsolidateRevolutResult,
  type CreateRecurringSeriesBody,
  type DetectedTransferPair,
  type DriveSyncRunSummary,
  type GeminiKeyStatus,
  type GeminiModelSettings,
  type GenerateAiMonthlyBriefBody,
  type MergeAccountsBody,
  type MergeAccountsResult,
  type RecurringSeries,
  type ResolveAiReviewDecision,
  type ResolvePendingAccountApprovalBody,
  type ResolvePendingAccountApprovalResult,
  type ResolveTransferPairBody,
  type RuleId,
  type TestGeminiKeyResponse,
  type Transaction,
  type TransactionId,
  type TransactionNote,
  type UpdateBudgetSettingsBody,
  type UpdateGeminiKeyBody,
  type UpdateGeminiModelSettingsBody,
  type UpdateRecurringSeriesBody,
  type UpsertBalanceAnchorBody,
  type UpsertBudgetConfigBody,
  type UpsertBudgetOverrideBody,
} from '@clairflux/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { z } from 'zod';
import { createAuthAwareFetcher } from '../features/auth/authClient';
import type { ClairFluxDataset } from '../features/dashboard/types';
import { buildApiEndpointUrl } from './apiUrl';
import {
  applyDeltaToDataset,
  canTriggerDriveSync,
  flushOutbox,
  pullDelta,
  reapplyRulesOnTransactions,
  setupAndroidBridge,
  type AndroidBridgeHandle,
  type FetchLike,
} from './deltaSyncEngine';
import {
  createOfflineStore,
  type OfflineStore,
  type OutboxMutation,
} from './indexedDbStore';

// ============================================================================
// Public Types (Contract with main.tsx, TransactionsSection & BottomSheetNoteDialog)
// ============================================================================

export const CATEGORY_OFFLINE_MESSAGE =
  'Gestion des catégories indisponible hors-ligne — connexion requise.' as const;

export const AI_OFFLINE_MESSAGE =
  'Catégorisation IA Gemini indisponible hors-ligne — connexion requise.' as const;

export const BUDGET_OFFLINE_MESSAGE =
  'Édition des budgets indisponible hors-ligne — connexion requise.' as const;

export const RECURRING_OFFLINE_MESSAGE =
  'Gestion des échéances récurrentes indisponible hors-ligne — connexion requise.' as const;

export const AI_BRIEF_OFFLINE_MESSAGE =
  'Génération du bilan IA mensuel indisponible hors-ligne — connexion requise.' as const;

export const BALANCE_ANCHOR_OFFLINE_MESSAGE =
  'La gestion des soldes réels de référence nécessite une connexion active.' as const;

export const TRANSFER_OFFLINE_MESSAGE =
  'La réconciliation des virements inter-comptes nécessite une connexion active.' as const;

export const SETTINGS_OFFLINE_MESSAGE =
  'La configuration des paramètres IA nécessite une connexion active.' as const;

export const REVOLUT_CONSOLIDATION_OFFLINE_MESSAGE =
  'La consolidation des comptes Revolut nécessite une connexion active.' as const;

export const ACCOUNT_GOVERNANCE_OFFLINE_MESSAGE =
  'La validation et la fusion des comptes nécessitent une connexion active.' as const;

export const BUDGET_SETTINGS_OFFLINE_MESSAGE =
  'La modification de l’objectif d’épargne mensuel nécessite une connexion active.' as const;

export const RULES_OFFLINE_MESSAGE =
  'La gestion des règles de catégorisation nécessite une connexion active.' as const;

export interface AiBackfillStatusSummary {
  readonly run: AiCategorizationRun | null;
  readonly pending_review_count: number;
  readonly uncategorized_eligible_count: number;
}

export type AiActionResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type BudgetActionResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type RecurringActionResult =
  | { readonly ok: true; readonly message: string; readonly series?: RecurringSeries | undefined }
  | { readonly ok: false; readonly message: string };

export type BalanceAnchorActionResult =
  | { readonly ok: true; readonly message: string; readonly anchor?: BalanceAnchor | undefined }
  | { readonly ok: false; readonly message: string };

export type TransferActionResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type AiBriefActionResult =
  | {
      readonly ok: true;
      readonly message: string;
      readonly brief: AiMonthlyBrief;
      readonly cached: boolean;
    }
  | { readonly ok: false; readonly message: string };

export type GeminiKeyActionResult =
  | { readonly ok: true; readonly status: GeminiKeyStatus; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type GeminiModelSettingsActionResult =
  | { readonly ok: true; readonly settings: GeminiModelSettings; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type TestGeminiKeyActionResult =
  | { readonly ok: true; readonly result: TestGeminiKeyResponse }
  | { readonly ok: false; readonly message: string };

export type ConsolidateRevolutActionResult =
  | { readonly ok: true; readonly result: ConsolidateRevolutResult; message: string }
  | { readonly ok: false; readonly message: string };

export type MergeAccountsActionResult =
  | { readonly ok: true; readonly result: MergeAccountsResult; readonly message: string }
  | { readonly ok: false; readonly message: string };

export type ResolvePendingApprovalActionResult =
  | {
      readonly ok: true;
      readonly result: ResolvePendingAccountApprovalResult;
      readonly message: string;
    }
  | { readonly ok: false; readonly message: string };

export type BudgetSettingsActionResult =
  | { readonly ok: true; readonly settings: BudgetSettings; readonly message: string }
  | { readonly ok: false; readonly message: string };

export interface CreateCategoryInput {
  readonly parent_id: CategoryId | null;
  readonly name: string;
  readonly budget_group: BudgetGroup;
  readonly color_token?: string | undefined;
  readonly sort_order?: number | undefined;
}

export interface UpdateCategoryInput {
  readonly id: CategoryId;
  readonly name?: string | undefined;
  readonly budget_group?: BudgetGroup | undefined;
  readonly color_token?: string | undefined;
  readonly sort_order?: number | undefined;
  readonly is_archived?: boolean | undefined;
}

export interface MergeCategoryInput {
  readonly sourceCategoryId: CategoryId;
  readonly target_category_id: CategoryId;
  readonly target_subcategory_id?: CategoryId | null | undefined;
}

export interface DeleteCategoryInput {
  readonly id: CategoryId;
  readonly reassign_to_category_id: CategoryId;
  readonly reassign_to_subcategory_id?: CategoryId | null | undefined;
}

export type CategoryActionResult =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string };

export interface SaveRuleInput {
  readonly id?: RuleId | undefined;
  readonly name: string;
  readonly pattern: string;
  readonly targetCategory: string;
  readonly bankFilter: Bank | null;
  readonly accountIdFilter: AccountId | null;
}

export interface OfflineStoreApi {
  readonly dataset: ClairFluxDataset;
  readonly isOnline: boolean;
  readonly isSyncingDrive: boolean;
  readonly pendingOutboxCount: number;
  readonly syncMessage: string | null;
  readonly aiBackfillStatus: AiBackfillStatusSummary | null;
  readonly aiReviewItems: readonly AiReviewItem[];
  readonly aiRuleSuggestions: readonly AiRuleSuggestion[];
  readonly pendingTransferPairs: readonly DetectedTransferPair[];
  readonly isAiLoading: boolean;
  readonly saveQuickNote: (transactionId: TransactionId, content: string) => Promise<void>;
  readonly updateManualCategory: (
    transactionId: TransactionId,
    category: string,
    isInternalTransfer: boolean,
  ) => Promise<void>;
  readonly createCategory: (input: CreateCategoryInput) => Promise<CategoryActionResult>;
  readonly updateCategory: (input: UpdateCategoryInput) => Promise<CategoryActionResult>;
  readonly mergeCategory: (input: MergeCategoryInput) => Promise<CategoryActionResult>;
  readonly deleteCategory: (input: DeleteCategoryInput) => Promise<CategoryActionResult>;
  readonly saveRule: (input: SaveRuleInput) => Promise<void>;
  readonly reorderRule: (ruleId: RuleId, direction: 'up' | 'down') => Promise<void>;
  readonly toggleRule: (ruleId: RuleId) => Promise<void>;
  readonly reapplyRules: () => Promise<void>;
  readonly triggerDriveSync: () => Promise<void>;
  readonly refreshAiStatus: () => Promise<AiBackfillStatusSummary | null>;
  readonly triggerAiBackfill: () => Promise<AiActionResult>;
  readonly cancelAiBackfill: () => Promise<AiActionResult>;
  readonly fetchAiReviewQueue: () => Promise<readonly AiReviewItem[]>;
  readonly resolveAiReviewDecisions: (
    decisions: readonly ResolveAiReviewDecision[],
  ) => Promise<AiActionResult>;
  readonly acceptAiRuleSuggestion: (id: string) => Promise<AiActionResult>;
  readonly dismissAiRuleSuggestion: (id: string) => Promise<AiActionResult>;
  readonly upsertBudgetConfig: (
    categoryId: string,
    payload: UpsertBudgetConfigBody,
  ) => Promise<BudgetActionResult>;
  readonly applyBudgetConfigsBatch: (
    payload: BulkUpsertBudgetConfigsBody,
  ) => Promise<BudgetActionResult>;
  readonly deleteBudgetConfig: (categoryId: string) => Promise<BudgetActionResult>;
  readonly upsertBudgetOverride: (
    categoryId: string,
    month: BudgetMonth,
    payload: UpsertBudgetOverrideBody,
  ) => Promise<BudgetActionResult>;
  readonly createRecurringSeries: (
    payload: CreateRecurringSeriesBody,
  ) => Promise<RecurringActionResult>;
  readonly updateRecurringSeries: (
    id: string,
    payload: UpdateRecurringSeriesBody,
  ) => Promise<RecurringActionResult>;
  readonly deleteRecurringSeries: (id: string) => Promise<RecurringActionResult>;
  readonly upsertBalanceAnchor: (
    payload: UpsertBalanceAnchorBody,
  ) => Promise<BalanceAnchorActionResult>;
  readonly deleteBalanceAnchor: (id: string) => Promise<BalanceAnchorActionResult>;
  readonly reconcileTransfers: (useAi?: boolean) => Promise<TransferActionResult>;
  readonly resolveTransferPair: (
    payload: ResolveTransferPairBody,
  ) => Promise<TransferActionResult>;
  readonly unmarkTransferGroup: (transferGroupId: string) => Promise<TransferActionResult>;
  readonly generateAiMonthlyBrief: (
    payload: GenerateAiMonthlyBriefBody,
  ) => Promise<AiBriefActionResult>;
  readonly getGeminiKeyStatus: () => Promise<GeminiKeyActionResult>;
  readonly updateGeminiKey: (payload: UpdateGeminiKeyBody) => Promise<GeminiKeyActionResult>;
  readonly resetGeminiKey: () => Promise<GeminiKeyActionResult>;
  readonly testGeminiKey: () => Promise<TestGeminiKeyActionResult>;
  readonly getGeminiModelSettings: () => Promise<GeminiModelSettingsActionResult>;
  readonly updateGeminiModelSettings: (
    payload: UpdateGeminiModelSettingsBody,
  ) => Promise<GeminiModelSettingsActionResult>;
  readonly resetGeminiModelSettings: () => Promise<GeminiModelSettingsActionResult>;
  readonly consolidateRevolutAccounts: () => Promise<ConsolidateRevolutActionResult>;
  readonly mergeAccounts: (payload: MergeAccountsBody) => Promise<MergeAccountsActionResult>;
  readonly resolvePendingAccountApproval: (
    approvalId: string,
    payload: ResolvePendingAccountApprovalBody,
  ) => Promise<ResolvePendingApprovalActionResult>;
  readonly updateBudgetSettings: (
    payload: UpdateBudgetSettingsBody,
  ) => Promise<BudgetSettingsActionResult>;
  readonly syncFromServer: () => Promise<void>;
  readonly flushNow: () => Promise<void>;
  readonly clearLocalCache: () => Promise<void>;
}

export interface OfflineStoreState {
  readonly dataset: ClairFluxDataset;
  readonly isOnline: boolean;
  readonly isSyncingDrive: boolean;
  readonly lastDriveRunStatus: 'running' | 'completed' | 'partial_error' | 'failed' | null;
  readonly pendingOutboxCount: number;
  readonly syncMessage: string | null;
  readonly aiBackfillStatus: AiBackfillStatusSummary | null;
  readonly aiReviewItems: readonly AiReviewItem[];
  readonly aiRuleSuggestions: readonly AiRuleSuggestion[];
  readonly pendingTransferPairs: readonly DetectedTransferPair[];
  readonly isAiLoading: boolean;
}

export interface OfflineControllerOptions {
  readonly store?: OfflineStore | undefined;
  readonly apiBaseUrl?: string | undefined;
  readonly fetcher?: FetchLike | undefined;
  readonly initialOnline?: boolean | undefined;
  readonly nowProvider?: (() => string) | undefined;
  readonly uuidProvider?: (() => string) | undefined;
  readonly onHaptic?: (() => Promise<void>) | undefined;
  readonly onUnauthorized?: (() => void) | undefined;
}

export interface OfflineController {
  getState(): OfflineStoreState;
  subscribe(listener: (state: OfflineStoreState) => void): () => void;
  hydrate(): Promise<void>;
  setOnline(isOnline: boolean): Promise<void>;
  saveQuickNote(transactionId: TransactionId, content: string): Promise<void>;
  updateManualCategory(
    transactionId: TransactionId,
    category: string,
    isInternalTransfer: boolean,
  ): Promise<void>;
  createCategory(input: CreateCategoryInput): Promise<CategoryActionResult>;
  updateCategory(input: UpdateCategoryInput): Promise<CategoryActionResult>;
  mergeCategory(input: MergeCategoryInput): Promise<CategoryActionResult>;
  deleteCategory(input: DeleteCategoryInput): Promise<CategoryActionResult>;
  saveRule(input: SaveRuleInput): Promise<void>;
  reorderRule(ruleId: RuleId, direction: 'up' | 'down'): Promise<void>;
  toggleRule(ruleId: RuleId): Promise<void>;
  reapplyRules(): Promise<void>;
  triggerDriveSync(): Promise<void>;
  refreshAiStatus(): Promise<AiBackfillStatusSummary | null>;
  triggerAiBackfill(): Promise<AiActionResult>;
  cancelAiBackfill(): Promise<AiActionResult>;
  fetchAiReviewQueue(): Promise<readonly AiReviewItem[]>;
  resolveAiReviewDecisions(decisions: readonly ResolveAiReviewDecision[]): Promise<AiActionResult>;
  acceptAiRuleSuggestion(id: string): Promise<AiActionResult>;
  dismissAiRuleSuggestion(id: string): Promise<AiActionResult>;
  upsertBudgetConfig(
    categoryId: string,
    payload: UpsertBudgetConfigBody,
  ): Promise<BudgetActionResult>;
  applyBudgetConfigsBatch(payload: BulkUpsertBudgetConfigsBody): Promise<BudgetActionResult>;
  deleteBudgetConfig(categoryId: string): Promise<BudgetActionResult>;
  upsertBudgetOverride(
    categoryId: string,
    month: BudgetMonth,
    payload: UpsertBudgetOverrideBody,
  ): Promise<BudgetActionResult>;
  createRecurringSeries(payload: CreateRecurringSeriesBody): Promise<RecurringActionResult>;
  updateRecurringSeries(
    id: string,
    payload: UpdateRecurringSeriesBody,
  ): Promise<RecurringActionResult>;
  deleteRecurringSeries(id: string): Promise<RecurringActionResult>;
  upsertBalanceAnchor(payload: UpsertBalanceAnchorBody): Promise<BalanceAnchorActionResult>;
  deleteBalanceAnchor(id: string): Promise<BalanceAnchorActionResult>;
  reconcileTransfers(useAi?: boolean): Promise<TransferActionResult>;
  resolveTransferPair(payload: ResolveTransferPairBody): Promise<TransferActionResult>;
  unmarkTransferGroup(transferGroupId: string): Promise<TransferActionResult>;
  generateAiMonthlyBrief(payload: GenerateAiMonthlyBriefBody): Promise<AiBriefActionResult>;
  getGeminiKeyStatus(): Promise<GeminiKeyActionResult>;
  updateGeminiKey(payload: UpdateGeminiKeyBody): Promise<GeminiKeyActionResult>;
  resetGeminiKey(): Promise<GeminiKeyActionResult>;
  testGeminiKey(): Promise<TestGeminiKeyActionResult>;
  getGeminiModelSettings(): Promise<GeminiModelSettingsActionResult>;
  updateGeminiModelSettings(
    payload: UpdateGeminiModelSettingsBody,
  ): Promise<GeminiModelSettingsActionResult>;
  resetGeminiModelSettings(): Promise<GeminiModelSettingsActionResult>;
  consolidateRevolutAccounts(): Promise<ConsolidateRevolutActionResult>;
  mergeAccounts(payload: MergeAccountsBody): Promise<MergeAccountsActionResult>;
  resolvePendingAccountApproval(
    approvalId: string,
    payload: ResolvePendingAccountApprovalBody,
  ): Promise<ResolvePendingApprovalActionResult>;
  updateBudgetSettings(payload: UpdateBudgetSettingsBody): Promise<BudgetSettingsActionResult>;
  syncFromServer(): Promise<void>;
  flushNow(): Promise<void>;
  clearLocalCache(): Promise<void>;
}

const AiStatusResponseSchema = z.object({
  run: AiCategorizationRunSchema.nullable(),
  pending_review_count: z.number().int().min(0),
  uncategorized_eligible_count: z.number().int().min(0),
});

const AiReviewQueueResponseSchema = z.object({
  items: z.array(AiReviewItemSchema),
  total_pending: z.number().int().min(0).optional(),
});

const AiRuleSuggestionsResponseSchema = z.object({
  suggestions: z.array(AiRuleSuggestionSchema),
});

// ============================================================================
// Pure Dataset Mutation Helpers
// ============================================================================

function defaultNowIso(): string {
  return new Date().toISOString();
}

function defaultUuid(): string {
  return globalThis.crypto.randomUUID();
}

function detectInitialOnlineStatus(): boolean {
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
    return navigator.onLine;
  }
  return true;
}

function resolveApiBaseUrl(): string {
  if (typeof import.meta !== 'undefined' && 'env' in import.meta) {
    const envObj: unknown = Reflect.get(import.meta, 'env');
    if (typeof envObj === 'object' && envObj !== null) {
      const apiUrl: unknown = Reflect.get(envObj, 'VITE_API_BASE_URL');
      if (typeof apiUrl === 'string' && apiUrl.trim().length > 0) {
        return apiUrl.trim();
      }
    }
  }
  return '';
}

function upsertNoteInList(
  notes: readonly TransactionNote[],
  transactionId: TransactionId,
  content: string,
  revision: number,
  updatedAt: string,
): readonly TransactionNote[] {
  const trimmed = content.trim();
  const remaining = notes.filter((note) => note.transaction_id !== transactionId);
  if (trimmed.length === 0) {
    return remaining;
  }
  const nextNote: TransactionNote = {
    transaction_id: transactionId,
    content: trimmed,
    revision: toSyncRevision(revision),
    updated_at: updatedAt,
  };
  return [nextNote, ...remaining];
}

function renumberRulePriorities(
  rules: readonly CategorizationRule[],
): readonly CategorizationRule[] {
  return rules.map((rule, index) => ({
    ...rule,
    priority: Math.min(10000, (index + 1) * 10),
  }));
}

// ============================================================================
// Framework-Agnostic Offline Controller (Testability + React Hook Backing)
// ============================================================================

export function createOfflineController(
  initialSeed: ClairFluxDataset,
  options: OfflineControllerOptions = {},
): OfflineController {
  const store = options.store ?? createOfflineStore();
  const apiBaseUrl = options.apiBaseUrl ?? resolveApiBaseUrl();
  const fetcher: FetchLike =
    options.fetcher ?? createAuthAwareFetcher((input, init) => globalThis.fetch(input, init));
  const nowProvider = options.nowProvider ?? defaultNowIso;
  const uuidProvider = options.uuidProvider ?? defaultUuid;

  let state: OfflineStoreState = {
    dataset: initialSeed,
    isOnline: options.initialOnline ?? detectInitialOnlineStatus(),
    isSyncingDrive: false,
    lastDriveRunStatus: null,
    pendingOutboxCount: 0,
    syncMessage: null,
    aiBackfillStatus: null,
    aiReviewItems: [],
    aiRuleSuggestions: initialSeed.ai_rule_suggestions ?? [],
    pendingTransferPairs: [],
    isAiLoading: false,
  };

  const listeners = new Set<(next: OfflineStoreState) => void>();

  const emit = (patch: Partial<OfflineStoreState>): void => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      listener(state);
    }
  };

  const persistSnapshot = async (dataset: ClairFluxDataset): Promise<void> => {
    try {
      await store.saveSnapshot(dataset, { trusted: true });
    } catch {
      // Keep optimistic state if storage quota is temporarily unavailable
    }
  };

  let inFlightSyncPromise: Promise<void> | null = null;
  const runExclusiveSync = async (task: () => Promise<void>): Promise<void> => {
    if (inFlightSyncPromise !== null) {
      await inFlightSyncPromise;
      return;
    }
    inFlightSyncPromise = task().finally(() => {
      inFlightSyncPromise = null;
    });
    await inFlightSyncPromise;
  };

  type PullCompleteResult =
    | {
        readonly ok: true;
        readonly dataset: ClairFluxDataset;
        readonly lastRun: DriveSyncRunSummary | null;
      }
    | {
        readonly ok: false;
        readonly message: string;
        readonly unauthorized: boolean;
      };

  const pullCompleteDelta = async (baseDataset: ClairFluxDataset): Promise<PullCompleteResult> => {
    const needsSchemaResync = baseDataset.local_schema_version !== CLAIRFLUX_DELTA_SCHEMA_VERSION;
    let workingDataset: ClairFluxDataset = needsSchemaResync
      ? { ...baseDataset, revision: 0 }
      : baseDataset;
    let cursor = needsSchemaResync ? 0 : baseDataset.revision;
    let lastRun: DriveSyncRunSummary | null = null;
    const maxPages = 250;

    for (let page = 0; page < maxPages; page += 1) {
      const pullResult = await pullDelta(apiBaseUrl, cursor, fetcher);
      if (!pullResult.ok) {
        return {
          ok: false,
          message: pullResult.message,
          unauthorized: pullResult.status === 401,
        };
      }

      const delta = pullResult.data;
      if (page === 0 && cursor > delta.latest_revision && !delta.full_resync_required) {
        const resyncResult = await pullDelta(apiBaseUrl, 0, fetcher);
        if (!resyncResult.ok) {
          return {
            ok: false,
            message: resyncResult.message,
            unauthorized: resyncResult.status === 401,
          };
        }
        lastRun = resyncResult.data.drive_sync_status.last_run;
        workingDataset = applyDeltaToDataset(workingDataset, {
          ...resyncResult.data,
          full_resync_required: true,
        });
        if (!resyncResult.data.has_more) {
          return { ok: true, dataset: workingDataset, lastRun };
        }
        cursor = resyncResult.data.batch_end_revision;
        continue;
      }

      lastRun = delta.drive_sync_status.last_run;
      const effectiveDelta =
        page === 0 && needsSchemaResync ? { ...delta, full_resync_required: true } : delta;
      workingDataset = applyDeltaToDataset(workingDataset, effectiveDelta);
      if (
        !delta.has_more ||
        (delta.batch_end_revision <= cursor && !effectiveDelta.full_resync_required)
      ) {
        return { ok: true, dataset: workingDataset, lastRun };
      }
      cursor = delta.batch_end_revision;
    }

    return { ok: true, dataset: workingDataset, lastRun };
  };

  const runFlushNowInternal = async (): Promise<void> => {
    if (!state.isOnline) {
      const pending = await store.listOutbox();
      emit({
        pendingOutboxCount: pending.length,
        syncMessage: 'Synchronisation impossible hors-ligne.',
      });
      return;
    }

    const flushResult = await flushOutbox(store, apiBaseUrl, fetcher);
    if (!flushResult.ok) {
      if (flushResult.status === 401) {
        options.onUnauthorized?.();
      }
      emit({
        pendingOutboxCount: flushResult.remainingCount,
        syncMessage: flushResult.message,
      });
      return;
    }

    let nextDataset = state.dataset;
    const syncedTotal = flushResult.appliedCount + flushResult.duplicateCount;
    const pullOutcome = await pullCompleteDelta(state.dataset);
    if (pullOutcome.ok) {
      nextDataset = pullOutcome.dataset;
      await persistSnapshot(nextDataset);
    } else {
      if (pullOutcome.unauthorized) {
        options.onUnauthorized?.();
      }
      if (flushResult.latestRevision !== null) {
        nextDataset = {
          ...state.dataset,
          revision: Math.max(state.dataset.revision, flushResult.latestRevision),
          syncedAt: nowProvider(),
        };
        await persistSnapshot(nextDataset);
      }
    }

    const nextMessage =
      flushResult.rejectedCount > 0
        ? `${syncedTotal} mutation(s) synchronisée(s), ${flushResult.rejectedCount} rejetée(s).`
        : syncedTotal > 0
          ? `Outbox synchronisée (${syncedTotal} modification(s)).`
          : pullOutcome.ok
            ? `Données à jour (révision #${nextDataset.revision}).`
            : state.syncMessage;

    emit({
      dataset: nextDataset,
      pendingOutboxCount: flushResult.remainingCount,
      syncMessage: nextMessage,
    });
  };

  const flushNow = (): Promise<void> => runExclusiveSync(runFlushNowInternal);

  const runSyncFromServerInternal = async (): Promise<void> => {
    if (!state.isOnline) {
      return;
    }

    const pending = await store.listOutbox();
    if (pending.some((item) => item.status === 'pending')) {
      await runFlushNowInternal();
      return;
    }

    const pullOutcome = await pullCompleteDelta(state.dataset);
    if (!pullOutcome.ok) {
      if (pullOutcome.unauthorized) {
        options.onUnauthorized?.();
        return;
      }
      emit({ syncMessage: pullOutcome.message });
      return;
    }

    await persistSnapshot(pullOutcome.dataset);
    const failedRunMessage =
      pullOutcome.lastRun?.status === 'failed' && pullOutcome.lastRun.error_summary
        ? `Échec synchronisation Drive : ${pullOutcome.lastRun.error_summary}`
        : null;
    const archiveFailedCount = pullOutcome.dataset.driveFiles.filter(
      (f) => f.archive_status === 'archive_failed',
    ).length;
    const archiveWarningMessage =
      archiveFailedCount > 0
        ? `Relevés importés en base, mais archivage Drive impossible pour ${archiveFailedCount} fichier(s) : vérifiez le droit Éditeur sur Google Drive.`
        : null;
    emit({
      dataset: pullOutcome.dataset,
      lastDriveRunStatus: pullOutcome.lastRun?.status ?? null,
      ...(pullOutcome.dataset.ai_rule_suggestions !== undefined
        ? { aiRuleSuggestions: pullOutcome.dataset.ai_rule_suggestions }
        : {}),
      syncMessage:
        failedRunMessage ??
        archiveWarningMessage ??
        (pullOutcome.dataset.revision > 0
          ? `Données synchronisées (révision #${pullOutcome.dataset.revision}).`
          : null),
    });
  };

  const syncFromServer = (): Promise<void> => runExclusiveSync(runSyncFromServerInternal);

    const requestJsonApi = async (
      path: `/api/${string}`,
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
      bodyPayload: Record<string, unknown> | null,
      fallbackError: string,
      offlineMessage: string,
    ): Promise<
      | { readonly ok: true; readonly json: unknown }
      | { readonly ok: false; readonly message: string }
    > => {
      if (!state.isOnline) {
        emit({ syncMessage: offlineMessage });
        return { ok: false, message: offlineMessage };
      }

      try {
        const response = await fetcher(buildApiEndpointUrl(apiBaseUrl, path), {
          method,
          credentials: 'include',
          headers: {
            ...(bodyPayload !== null ? { 'Content-Type': 'application/json' } : {}),
            Accept: 'application/json',
            'X-Clairflux-Client': 'web',
          },
          ...(bodyPayload !== null ? { body: JSON.stringify(bodyPayload) } : {}),
        });

        if (response.status === 401) {
          options.onUnauthorized?.();
          const msg = 'Session expirée — veuillez vous reconnecter.';
          emit({ syncMessage: msg });
          return { ok: false, message: msg };
        }

        if (!response.ok) {
          let detailed = `${fallbackError} (HTTP ${response.status}).`;
          try {
            const parsedErr = ApiErrorEnvelopeSchema.safeParse(await response.json());
            if (parsedErr.success) {
              detailed = parsedErr.data.error.message;
            }
          } catch {
            // Keep HTTP fallback message
          }
          emit({ syncMessage: detailed });
          return { ok: false, message: detailed };
        }

        let json: unknown = null;
        try {
          json = await response.json();
        } catch {
          // Non-JSON body still succeeds
        }
        return { ok: true, json };
      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : fallbackError;
        emit({ syncMessage: msg });
        return { ok: false, message: msg };
      }
    };

    const requestCategoryApi = (
      path: `/api/${string}`,
      method: 'POST' | 'PATCH' | 'DELETE',
      bodyPayload: Record<string, unknown>,
      fallbackError: string,
    ): Promise<
      | { readonly ok: true; readonly json: unknown }
      | { readonly ok: false; readonly message: string }
    > => requestJsonApi(path, method, bodyPayload, fallbackError, CATEGORY_OFFLINE_MESSAGE);

    const finalizeCategoryDataset = async (
      optimisticDataset: ClairFluxDataset,
      successMessage: string,
    ): Promise<CategoryActionResult> => {
      await persistSnapshot(optimisticDataset);
      let finalDataset = optimisticDataset;
      const pullOutcome = await pullCompleteDelta(optimisticDataset);
      if (pullOutcome.ok) {
        finalDataset = pullOutcome.dataset;
        await persistSnapshot(finalDataset);
      }
      emit({ dataset: finalDataset, syncMessage: successMessage });
      return { ok: true, message: successMessage };
    };

    async function createCategory(input: CreateCategoryInput): Promise<CategoryActionResult> {
      const apiOutcome = await requestCategoryApi(
        '/api/categories',
        'POST',
        {
          parent_id: input.parent_id,
          name: input.name.trim(),
          budget_group: input.budget_group,
          ...(input.color_token !== undefined ? { color_token: input.color_token } : {}),
          ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
        },
        'Impossible de créer la catégorie',
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let nextDataset = state.dataset;
      if (
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'category' in apiOutcome.json
      ) {
        const parsedCat = CategorySchema.safeParse(Reflect.get(apiOutcome.json, 'category'));
        if (parsedCat.success) {
          const existing = (state.dataset.categories ?? []).filter(
            (cat) => cat.id !== parsedCat.data.id,
          );
          nextDataset = {
            ...state.dataset,
            categories: [...existing, parsedCat.data],
            syncedAt: nowProvider(),
          };
        }
      }
      return finalizeCategoryDataset(nextDataset, `Catégorie « ${input.name.trim()} » créée.`);
    }

    async function updateCategory(input: UpdateCategoryInput): Promise<CategoryActionResult> {
      const apiOutcome = await requestCategoryApi(
        `/api/categories/${encodeURIComponent(input.id)}`,
        'PATCH',
        {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.budget_group !== undefined ? { budget_group: input.budget_group } : {}),
          ...(input.color_token !== undefined ? { color_token: input.color_token } : {}),
          ...(input.sort_order !== undefined ? { sort_order: input.sort_order } : {}),
          ...(input.is_archived !== undefined ? { is_archived: input.is_archived } : {}),
        },
        'Impossible de modifier la catégorie',
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let nextDataset = state.dataset;
      if (
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'category' in apiOutcome.json
      ) {
        const parsedCat = CategorySchema.safeParse(Reflect.get(apiOutcome.json, 'category'));
        if (parsedCat.success) {
          const prevCat = (state.dataset.categories ?? []).find(
            (cat) => cat.id === parsedCat.data.id,
          );
          nextDataset = {
            ...state.dataset,
            categories: (state.dataset.categories ?? []).map((cat) =>
              cat.id === parsedCat.data.id ? parsedCat.data : cat,
            ),
            transactions:
              prevCat !== undefined && prevCat.name !== parsedCat.data.name
                ? state.dataset.transactions.map((tx) =>
                    tx.category === prevCat.name ? { ...tx, category: parsedCat.data.name } : tx,
                  )
                : state.dataset.transactions,
            syncedAt: nowProvider(),
          };
        }
      }
      return finalizeCategoryDataset(nextDataset, 'Catégorie mise à jour.');
    }

    async function mergeCategory(input: MergeCategoryInput): Promise<CategoryActionResult> {
      const apiOutcome = await requestCategoryApi(
        `/api/categories/${encodeURIComponent(input.sourceCategoryId)}/merge`,
        'POST',
        {
          target_category_id: input.target_category_id,
          ...(input.target_subcategory_id !== undefined
            ? { target_subcategory_id: input.target_subcategory_id }
            : {}),
        },
        'Impossible de fusionner la catégorie',
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const targetCat = (state.dataset.categories ?? []).find(
        (cat) => cat.id === (input.target_subcategory_id ?? input.target_category_id),
      );
      const sourceCat = (state.dataset.categories ?? []).find(
        (cat) => cat.id === input.sourceCategoryId,
      );
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        categories: (state.dataset.categories ?? []).filter(
          (cat) => cat.id !== input.sourceCategoryId,
        ),
        transactions:
          sourceCat !== undefined && targetCat !== undefined
            ? state.dataset.transactions.map((tx) =>
                tx.category === sourceCat.name ? { ...tx, category: targetCat.name } : tx,
              )
            : state.dataset.transactions,
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(nextDataset, 'Catégorie fusionnée et opérations réaffectées.');
    }

    async function deleteCategory(input: DeleteCategoryInput): Promise<CategoryActionResult> {
      const apiOutcome = await requestCategoryApi(
        `/api/categories/${encodeURIComponent(input.id)}`,
        'DELETE',
        {
          reassign_to_category_id: input.reassign_to_category_id,
          ...(input.reassign_to_subcategory_id !== undefined
            ? { reassign_to_subcategory_id: input.reassign_to_subcategory_id }
            : {}),
        },
        'Impossible de supprimer la catégorie',
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const targetCat = (state.dataset.categories ?? []).find(
        (cat) => cat.id === (input.reassign_to_subcategory_id ?? input.reassign_to_category_id),
      );
      const sourceCat = (state.dataset.categories ?? []).find((cat) => cat.id === input.id);
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        categories: (state.dataset.categories ?? []).filter((cat) => cat.id !== input.id),
        transactions:
          sourceCat !== undefined && targetCat !== undefined
            ? state.dataset.transactions.map((tx) =>
                tx.category === sourceCat.name ? { ...tx, category: targetCat.name } : tx,
              )
            : state.dataset.transactions,
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(nextDataset, 'Catégorie supprimée et opérations réaffectées.');
    }

    async function refreshAiStatus(): Promise<AiBackfillStatusSummary | null> {
      if (!state.isOnline) {
        return null;
      }
      const outcome = await requestJsonApi(
        '/api/ai/categorize/status',
        'GET',
        null,
        'Impossible de lire le statut IA',
        AI_OFFLINE_MESSAGE,
      );
      if (!outcome.ok) {
        return null;
      }
      const parsed = AiStatusResponseSchema.safeParse(outcome.json);
      if (!parsed.success) {
        return null;
      }
      emit({
        aiBackfillStatus: parsed.data,
        dataset: {
          ...state.dataset,
          pending_ai_review_count: parsed.data.pending_review_count,
        },
      });
      return parsed.data;
    }

    async function triggerAiBackfill(): Promise<AiActionResult> {
      if (!state.isOnline) {
        emit({ syncMessage: AI_OFFLINE_MESSAGE });
        return { ok: false, message: AI_OFFLINE_MESSAGE };
      }
      emit({ isAiLoading: true });
      try {
        const outcome = await requestJsonApi(
          '/api/ai/categorize/backfill',
          'POST',
          {},
          'Impossible de lancer la catégorisation IA',
          AI_OFFLINE_MESSAGE,
        );
        if (!outcome.ok) {
          return outcome;
        }
        await refreshAiStatus();
        const msg = 'Catégorisation IA Gemini lancée en lots de 50 opérations.';
        emit({ syncMessage: msg });
        return { ok: true, message: msg };
      } finally {
        emit({ isAiLoading: false });
      }
    }

    async function cancelAiBackfill(): Promise<AiActionResult> {
      if (!state.isOnline) {
        emit({ syncMessage: AI_OFFLINE_MESSAGE });
        return { ok: false, message: AI_OFFLINE_MESSAGE };
      }
      emit({ isAiLoading: true });
      try {
        const activeRunId = state.aiBackfillStatus?.run?.id;
        const outcome = await requestJsonApi(
          '/api/ai/categorize/cancel',
          'POST',
          activeRunId ? { run_id: activeRunId } : {},
          'Impossible d’annuler la catégorisation IA',
          AI_OFFLINE_MESSAGE,
        );
        if (!outcome.ok) {
          return outcome;
        }
        await refreshAiStatus();
        const msg = 'Annulation de la catégorisation IA demandée.';
        emit({ syncMessage: msg });
        return { ok: true, message: msg };
      } finally {
        emit({ isAiLoading: false });
      }
    }

    async function fetchAiReviewQueue(): Promise<readonly AiReviewItem[]> {
      if (!state.isOnline) {
        return state.aiReviewItems;
      }
      emit({ isAiLoading: true });
      try {
        const [queueOutcome, suggestionsOutcome] = await Promise.all([
          requestJsonApi(
            '/api/ai/review-queue?limit=50&offset=0',
            'GET',
            null,
            'Impossible de charger la boîte de révision IA',
            AI_OFFLINE_MESSAGE,
          ),
          requestJsonApi(
            '/api/ai/rule-suggestions?status=pending',
            'GET',
            null,
            'Impossible de charger les suggestions de règles',
            AI_OFFLINE_MESSAGE,
          ),
        ]);

        let nextItems = state.aiReviewItems;
        let nextPendingCount = state.dataset.pending_ai_review_count ?? 0;
        if (queueOutcome.ok) {
          const parsedQueue = AiReviewQueueResponseSchema.safeParse(queueOutcome.json);
          if (parsedQueue.success) {
            nextItems = parsedQueue.data.items;
            nextPendingCount = parsedQueue.data.total_pending ?? parsedQueue.data.items.length;
          }
        }

        let nextSuggestions = state.aiRuleSuggestions;
        if (suggestionsOutcome.ok) {
          const parsedSuggestions = AiRuleSuggestionsResponseSchema.safeParse(
            suggestionsOutcome.json,
          );
          if (parsedSuggestions.success) {
            nextSuggestions = parsedSuggestions.data.suggestions;
          }
        }

        emit({
          aiReviewItems: nextItems,
          aiRuleSuggestions: nextSuggestions,
          dataset: {
            ...state.dataset,
            ai_rule_suggestions: nextSuggestions,
            pending_ai_review_count: nextPendingCount,
          },
        });
        return nextItems;
      } finally {
        emit({ isAiLoading: false });
      }
    }

    async function resolveAiReviewDecisions(
      decisions: readonly ResolveAiReviewDecision[],
    ): Promise<AiActionResult> {
      if (!state.isOnline) {
        emit({ syncMessage: AI_OFFLINE_MESSAGE });
        return { ok: false, message: AI_OFFLINE_MESSAGE };
      }
      if (decisions.length === 0) {
        return { ok: true, message: 'Aucune décision à enregistrer.' };
      }
      emit({ isAiLoading: true });
      try {
        const outcome = await requestJsonApi(
          '/api/ai/review-queue/resolve',
          'POST',
          { decisions },
          'Impossible de valider la révision IA',
          AI_OFFLINE_MESSAGE,
        );
        if (!outcome.ok) {
          return outcome;
        }
        const resolvedIds = new Set(decisions.map((d) => d.transaction_id));
        const remainingItems = state.aiReviewItems.filter(
          (item) => !resolvedIds.has(item.transaction_id),
        );
        emit({
          aiReviewItems: remainingItems,
          dataset: {
            ...state.dataset,
            pending_ai_review_count: remainingItems.length,
          },
        });
        await syncFromServer();
        await fetchAiReviewQueue();
        await refreshAiStatus();
        const msg = `${decisions.length} opération(s) traitée(s) dans la boîte de révision IA.`;
        emit({ syncMessage: msg });
        return { ok: true, message: msg };
      } finally {
        emit({ isAiLoading: false });
      }
    }

    async function handleRuleSuggestionAction(
      id: string,
      verb: 'accept' | 'dismiss',
      fallbackError: string,
      successMessage: string,
    ): Promise<AiActionResult> {
      if (!state.isOnline) {
        emit({ syncMessage: AI_OFFLINE_MESSAGE });
        return { ok: false, message: AI_OFFLINE_MESSAGE };
      }
      emit({ isAiLoading: true });
      try {
        const outcome = await requestJsonApi(
          `/api/ai/rule-suggestions/${encodeURIComponent(id)}/${verb}`,
          'POST',
          {},
          fallbackError,
          AI_OFFLINE_MESSAGE,
        );
        if (!outcome.ok) {
          return outcome;
        }
        const nextSuggestions = state.aiRuleSuggestions.filter((sug) => sug.id !== id);
        emit({
          aiRuleSuggestions: nextSuggestions,
          dataset: {
            ...state.dataset,
            ai_rule_suggestions: nextSuggestions,
          },
        });
        await syncFromServer();
        await refreshAiStatus();
        emit({ syncMessage: successMessage });
        return { ok: true, message: successMessage };
      } finally {
        emit({ isAiLoading: false });
      }
    }

    const acceptAiRuleSuggestion = (id: string): Promise<AiActionResult> =>
      handleRuleSuggestionAction(
        id,
        'accept',
        'Impossible d’accepter la suggestion de règle',
        'Règle automatique créée et appliquée aux opérations éligibles.',
      );

    const dismissAiRuleSuggestion = (id: string): Promise<AiActionResult> =>
      handleRuleSuggestionAction(
        id,
        'dismiss',
        'Impossible d’ignorer la suggestion de règle',
        'Suggestion de règle ignorée.',
      );

    async function upsertBudgetConfig(
      categoryId: string,
      payload: UpsertBudgetConfigBody,
    ): Promise<BudgetActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/budgets/configs/${encodeURIComponent(categoryId)}`,
        'PUT',
        { ...payload },
        'Impossible d’enregistrer le budget',
        BUDGET_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let nextConfigs: readonly BudgetConfig[] = state.dataset.budgetConfigs ?? [];
      let subcapWarning = false;
      if (typeof apiOutcome.json === 'object' && apiOutcome.json !== null) {
        if ('config' in apiOutcome.json) {
          const parsedConfig = BudgetConfigSchema.safeParse(
            Reflect.get(apiOutcome.json, 'config'),
          );
          if (parsedConfig.success) {
            nextConfigs = [
              ...nextConfigs.filter(
                (cfg) =>
                  cfg.id !== parsedConfig.data.id &&
                  cfg.category_id !== parsedConfig.data.category_id,
              ),
              parsedConfig.data,
            ];
          }
        }
        if ('subcaps_exceed_parent_warning' in apiOutcome.json) {
          subcapWarning = Reflect.get(apiOutcome.json, 'subcaps_exceed_parent_warning') === true;
        }
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        budgetConfigs: nextConfigs,
        syncedAt: nowProvider(),
      };
      const message = subcapWarning
        ? 'Budget enregistré (attention : la somme des sous-plafonds dépasse le plafond parent).'
        : 'Budget enregistré.';
      return finalizeCategoryDataset(nextDataset, message);
    }

    async function applyBudgetConfigsBatch(
      payload: BulkUpsertBudgetConfigsBody,
    ): Promise<BudgetActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/budgets/configs/bulk',
        'PUT',
        { ...payload },
        'Impossible d’enregistrer les budgets',
        BUDGET_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const deletedCategoryIds = new Set<string>();
      const upsertedConfigs: BudgetConfig[] = [];
      if (typeof apiOutcome.json === 'object' && apiOutcome.json !== null) {
        const rawDeleted = Reflect.get(apiOutcome.json, 'deleted_category_ids');
        if (Array.isArray(rawDeleted)) {
          for (const id of rawDeleted) {
            if (typeof id === 'string') deletedCategoryIds.add(id);
          }
        }
        const rawConfigs = Reflect.get(apiOutcome.json, 'configs');
        if (Array.isArray(rawConfigs)) {
          for (const rawCfg of rawConfigs) {
            const parsed = BudgetConfigSchema.safeParse(rawCfg);
            if (parsed.success) {
              upsertedConfigs.push(parsed.data);
            }
          }
        }
      }

      const upsertedByCatId = new Map(upsertedConfigs.map((cfg) => [cfg.category_id, cfg]));
      const nextConfigs: readonly BudgetConfig[] = [
        ...(state.dataset.budgetConfigs ?? []).filter(
          (cfg) => !deletedCategoryIds.has(cfg.category_id) && !upsertedByCatId.has(cfg.category_id),
        ),
        ...upsertedConfigs,
      ];
      const nextOverrides: readonly BudgetMonthlyOverride[] = (
        state.dataset.budgetMonthlyOverrides ?? []
      ).filter((ov) => !deletedCategoryIds.has(ov.category_id));

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        budgetConfigs: nextConfigs,
        budgetMonthlyOverrides: nextOverrides,
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(
        nextDataset,
        `Budget mis à jour (${upsertedConfigs.length} ligne(s) enregistrée(s)).`,
      );
    }

    async function deleteBudgetConfig(categoryId: string): Promise<BudgetActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/budgets/configs/${encodeURIComponent(categoryId)}`,
        'DELETE',
        null,
        'Impossible de supprimer le budget',
        BUDGET_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        budgetConfigs: (state.dataset.budgetConfigs ?? []).filter(
          (cfg) => cfg.category_id !== categoryId,
        ),
        budgetMonthlyOverrides: (state.dataset.budgetMonthlyOverrides ?? []).filter(
          (ov) => ov.category_id !== categoryId,
        ),
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(nextDataset, 'Budget supprimé.');
    }

    async function upsertBudgetOverride(
      categoryId: string,
      month: BudgetMonth,
      payload: UpsertBudgetOverrideBody,
    ): Promise<BudgetActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/budgets/overrides/${encodeURIComponent(categoryId)}/${encodeURIComponent(month)}`,
        'PUT',
        { ...payload },
        'Impossible d’enregistrer l’ajustement mensuel',
        BUDGET_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let nextOverrides: readonly BudgetMonthlyOverride[] =
        state.dataset.budgetMonthlyOverrides ?? [];
      if (
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'override' in apiOutcome.json
      ) {
        const parsedOv = BudgetMonthlyOverrideSchema.safeParse(
          Reflect.get(apiOutcome.json, 'override'),
        );
        if (parsedOv.success) {
          nextOverrides = [
            ...nextOverrides.filter(
              (ov) =>
                ov.id !== parsedOv.data.id &&
                !(
                  ov.category_id === parsedOv.data.category_id &&
                  ov.budget_month === parsedOv.data.budget_month
                ),
            ),
            parsedOv.data,
          ];
        }
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        budgetMonthlyOverrides: nextOverrides,
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(nextDataset, `Ajustement enregistré pour ${month}.`);
    }

    function upsertRecurringSeriesInList(
      existing: readonly RecurringSeries[] | undefined,
      saved: RecurringSeries,
    ): readonly RecurringSeries[] {
      const filtered = (existing ?? []).filter((item) => item.id !== saved.id);
      return [...filtered, saved].sort(
        (left, right) =>
          left.next_expected_date.localeCompare(right.next_expected_date) ||
          left.display_name.localeCompare(right.display_name, 'fr'),
      );
    }

    async function createRecurringSeries(
      payload: CreateRecurringSeriesBody,
    ): Promise<RecurringActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/analytics/recurring',
        'POST',
        { ...payload },
        'Impossible d’ajouter l’échéance récurrente',
        RECURRING_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let created: RecurringSeries | undefined;
      let nextSeries = state.dataset.recurringSeries ?? [];
      if (
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'series' in apiOutcome.json
      ) {
        const parsed = RecurringSeriesSchema.safeParse(Reflect.get(apiOutcome.json, 'series'));
        if (parsed.success) {
          created = parsed.data;
          nextSeries = upsertRecurringSeriesInList(nextSeries, parsed.data);
        }
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        recurringSeries: nextSeries,
        syncedAt: nowProvider(),
      };
      const outcome = await finalizeCategoryDataset(
        nextDataset,
        `Échéance « ${payload.display_name} » ajoutée.`,
      );
      if (!outcome.ok) {
        return outcome;
      }
      return created !== undefined
        ? { ok: true, message: outcome.message, series: created }
        : { ok: true, message: outcome.message };
    }

    async function updateRecurringSeries(
      id: string,
      payload: UpdateRecurringSeriesBody,
    ): Promise<RecurringActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/analytics/recurring/${encodeURIComponent(id)}`,
        'PATCH',
        { ...payload },
        'Impossible de mettre à jour l’échéance récurrente',
        RECURRING_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let updated: RecurringSeries | undefined;
      let nextSeries = state.dataset.recurringSeries ?? [];
      if (
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'series' in apiOutcome.json
      ) {
        const parsed = RecurringSeriesSchema.safeParse(Reflect.get(apiOutcome.json, 'series'));
        if (parsed.success) {
          updated = parsed.data;
          nextSeries = upsertRecurringSeriesInList(nextSeries, parsed.data);
        }
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        recurringSeries: nextSeries,
        syncedAt: nowProvider(),
      };
      const outcome = await finalizeCategoryDataset(nextDataset, 'Échéance récurrente mise à jour.');
      if (!outcome.ok) {
        return outcome;
      }
      return updated !== undefined
        ? { ok: true, message: outcome.message, series: updated }
        : { ok: true, message: outcome.message };
    }

    async function deleteRecurringSeries(id: string): Promise<RecurringActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/analytics/recurring/${encodeURIComponent(id)}`,
        'DELETE',
        null,
        'Impossible de supprimer l’échéance récurrente',
        RECURRING_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        recurringSeries: (state.dataset.recurringSeries ?? []).filter((item) => item.id !== id),
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(nextDataset, 'Échéance récurrente supprimée.');
    }

    async function generateAiMonthlyBrief(
      payload: GenerateAiMonthlyBriefBody,
    ): Promise<AiBriefActionResult> {
      if (!state.isOnline) {
        emit({ syncMessage: AI_BRIEF_OFFLINE_MESSAGE });
        return { ok: false, message: AI_BRIEF_OFFLINE_MESSAGE };
      }

      emit({ isAiLoading: true });
      try {
        const apiOutcome = await requestJsonApi(
          '/api/ai/monthly-brief',
          'POST',
          { ...payload },
          'Impossible de générer le bilan IA mensuel',
          AI_BRIEF_OFFLINE_MESSAGE,
        );
        if (!apiOutcome.ok) {
          return apiOutcome;
        }

        const parsed = AiMonthlyBriefResponseSchema.safeParse(apiOutcome.json);
        if (!parsed.success) {
          const msg = 'Réponse du bilan IA mensuel non conforme au contrat Zod.';
          emit({ syncMessage: msg });
          return { ok: false, message: msg };
        }

        const optimisticDataset: ClairFluxDataset = {
          ...state.dataset,
          latestAiBrief: parsed.data.brief,
          syncedAt: nowProvider(),
        };
        await persistSnapshot(optimisticDataset);
        let finalDataset = optimisticDataset;
        const pullOutcome = await pullCompleteDelta(optimisticDataset);
        if (pullOutcome.ok) {
          const pulledBrief = pullOutcome.dataset.latestAiBrief;
          finalDataset = {
            ...pullOutcome.dataset,
            latestAiBrief:
              pulledBrief !== null &&
              pulledBrief !== undefined &&
              pulledBrief.revision > parsed.data.brief.revision
                ? pulledBrief
                : parsed.data.brief,
          };
          await persistSnapshot(finalDataset);
        }
        const message = parsed.data.cached
          ? 'Bilan IA mensuel chargé depuis le cache.'
          : 'Bilan IA mensuel généré par Gemini.';
        emit({ dataset: finalDataset, syncMessage: message });
        return {
          ok: true,
          message,
          brief: parsed.data.brief,
          cached: parsed.data.cached,
        };
      } finally {
        emit({ isAiLoading: false });
      }
    }

    async function upsertBalanceAnchor(
      payload: UpsertBalanceAnchorBody,
    ): Promise<BalanceAnchorActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/balance-anchors',
        'POST',
        { ...payload },
        'Impossible d’enregistrer le solde réel de référence',
        BALANCE_ANCHOR_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      let savedAnchor: BalanceAnchor | undefined;
      let nextAnchors = state.dataset.balanceAnchors ?? [];
      if (
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'anchor' in apiOutcome.json
      ) {
        const parsed = BalanceAnchorSchema.safeParse(Reflect.get(apiOutcome.json, 'anchor'));
        if (parsed.success) {
          savedAnchor = parsed.data;
          nextAnchors = [
            parsed.data,
            ...nextAnchors.filter(
              (a) =>
                a.id !== parsed.data.id &&
                !(a.account_id === parsed.data.account_id && a.anchor_date === parsed.data.anchor_date),
            ),
          ].sort(
            (left, right) =>
              right.anchor_date.localeCompare(left.anchor_date) ||
              left.account_id.localeCompare(right.account_id),
          );
        }
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        balanceAnchors: nextAnchors,
        syncedAt: nowProvider(),
      };
      const outcome = await finalizeCategoryDataset(
        nextDataset,
        `Solde réel au ${payload.anchor_date} enregistré.`,
      );
      if (!outcome.ok) {
        return outcome;
      }
      return savedAnchor !== undefined
        ? { ok: true, message: outcome.message, anchor: savedAnchor }
        : { ok: true, message: outcome.message };
    }

    async function deleteBalanceAnchor(id: string): Promise<BalanceAnchorActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/balance-anchors/${encodeURIComponent(id)}`,
        'DELETE',
        null,
        'Impossible de supprimer le solde réel de référence',
        BALANCE_ANCHOR_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        balanceAnchors: (state.dataset.balanceAnchors ?? []).filter((item) => item.id !== id),
        syncedAt: nowProvider(),
      };
      return finalizeCategoryDataset(nextDataset, 'Solde réel de référence supprimé.');
    }

    async function reconcileTransfers(useAi = true): Promise<TransferActionResult> {
      if (!state.isOnline) {
        emit({ syncMessage: TRANSFER_OFFLINE_MESSAGE });
        return { ok: false, message: TRANSFER_OFFLINE_MESSAGE };
      }

      emit({ isAiLoading: true });
      try {
        const apiOutcome = await requestJsonApi(
          '/api/transfers/reconcile',
          'POST',
          { use_ai: useAi },
          'Impossible d’analyser les virements inter-comptes',
          TRANSFER_OFFLINE_MESSAGE,
        );
        if (!apiOutcome.ok) {
          return apiOutcome;
        }

        const parsed = ReconcileTransfersResponseSchema.safeParse(apiOutcome.json);
        if (!parsed.success) {
          const msg = 'Réponse de réconciliation des virements non conforme au contrat Zod.';
          emit({ syncMessage: msg });
          return { ok: false, message: msg };
        }

        if (parsed.data.auto_reconciled_count > 0) {
          await syncFromServer();
        }

        const message =
          parsed.data.auto_reconciled_count > 0 || parsed.data.pending_review_pairs.length > 0
            ? `${parsed.data.auto_reconciled_count} virement(s) réconcilié(s) automatiquement${parsed.data.auto_reconciled_by_ai_count > 0 ? ` (dont ${parsed.data.auto_reconciled_by_ai_count} via IA)` : ''}, ${parsed.data.pending_review_pairs.length} paire(s) à confirmer.`
            : 'Aucun nouveau virement inter-comptes détecté.';

        emit({
          pendingTransferPairs: parsed.data.pending_review_pairs,
          syncMessage: message,
        });
        return { ok: true, message };
      } finally {
        emit({ isAiLoading: false });
      }
    }

    async function resolveTransferPair(
      payload: ResolveTransferPairBody,
    ): Promise<TransferActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/transfers/resolve',
        'POST',
        { ...payload },
        'Impossible d’enregistrer votre choix sur ce virement',
        TRANSFER_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      const pairKey = `${payload.debit_tx_id}:${payload.credit_tx_id}`;
      emit({
        pendingTransferPairs: state.pendingTransferPairs.filter((p) => p.pair_key !== pairKey),
      });
      await syncFromServer();
      const message =
        payload.action === 'confirm_transfer'
          ? 'Virement interne confirmé et exclu des revenus/dépenses.'
          : 'Paire écartée : opérations conservées comme mouvements normaux.';
      emit({ syncMessage: message });
      return { ok: true, message };
    }

    async function unmarkTransferGroup(transferGroupId: string): Promise<TransferActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/transfers/unmark',
        'POST',
        { transfer_group_id: transferGroupId },
        'Impossible d’annuler ce transfert interne',
        TRANSFER_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }

      await syncFromServer();
      const message = 'Transfert interne annulé : les deux opérations redeviennent normales.';
      emit({ syncMessage: message });
      return { ok: true, message };
    }

    async function getGeminiKeyStatus(): Promise<GeminiKeyActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-key',
        'GET',
        null,
        'Impossible de lire le statut de la clé IA',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = GeminiKeyStatusSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse statut clé IA non conforme au contrat Zod.';
        return { ok: false, message: msg };
      }
      return { ok: true, status: parsed.data, message: 'Statut clé IA récupéré.' };
    }

    async function updateGeminiKey(
      payload: UpdateGeminiKeyBody,
    ): Promise<GeminiKeyActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-key',
        'PUT',
        { ...payload },
        'Impossible d’enregistrer la nouvelle clé IA',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = GeminiKeyStatusSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse mise à jour clé IA non conforme au contrat Zod.';
        return { ok: false, message: msg };
      }
      const message = 'Clé IA mise à jour et vérifiée avec succès.';
      emit({ syncMessage: message });
      return { ok: true, status: parsed.data, message };
    }

    async function resetGeminiKey(): Promise<GeminiKeyActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-key',
        'DELETE',
        null,
        'Impossible de réinitialiser la clé IA',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = GeminiKeyStatusSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse réinitialisation clé IA non conforme au contrat Zod.';
        return { ok: false, message: msg };
      }
      const message = 'Clé IA personnalisée supprimée (retour à la configuration serveur).';
      emit({ syncMessage: message });
      return { ok: true, status: parsed.data, message };
    }

    async function testGeminiKey(): Promise<TestGeminiKeyActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-key/test',
        'POST',
        {},
        'Impossible de tester la clé IA active',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = TestGeminiKeyResponseSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        return { ok: false, message: 'Réponse test clé IA non conforme au contrat Zod.' };
      }
      return { ok: true, result: parsed.data };
    }

    async function getGeminiModelSettings(): Promise<GeminiModelSettingsActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-model',
        'GET',
        null,
        'Impossible de lire le modèle Gemini configuré',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = GeminiModelSettingsSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        return { ok: false, message: 'Réponse configuration modèle Gemini invalide.' };
      }
      return { ok: true, settings: parsed.data, message: 'Configuration modèle Gemini chargée.' };
    }

    async function updateGeminiModelSettings(
      payload: UpdateGeminiModelSettingsBody,
    ): Promise<GeminiModelSettingsActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-model',
        'PUT',
        { ...payload },
        'Impossible d’enregistrer le modèle Gemini',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = GeminiModelSettingsSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        return { ok: false, message: 'Réponse mise à jour modèle Gemini invalide.' };
      }
      const message = `Modèle Gemini enregistré : ${parsed.data.model} (effort ${parsed.data.thinking_level}).`;
      emit({ syncMessage: message });
      return { ok: true, settings: parsed.data, message };
    }

    async function resetGeminiModelSettings(): Promise<GeminiModelSettingsActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/settings/gemini-model',
        'DELETE',
        null,
        'Impossible de réinitialiser le modèle Gemini',
        SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = GeminiModelSettingsSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        return { ok: false, message: 'Réponse réinitialisation modèle Gemini invalide.' };
      }
      const message = `Modèle Gemini réinitialisé par défaut (${parsed.data.model} · effort ${parsed.data.thinking_level}).`;
      emit({ syncMessage: message });
      return { ok: true, settings: parsed.data, message };
    }

    async function consolidateRevolutAccounts(): Promise<ConsolidateRevolutActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/accounts/consolidate-revolut',
        'POST',
        {},
        'Impossible de consolider les comptes Revolut',
        REVOLUT_CONSOLIDATION_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = ConsolidateRevolutResultSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse consolidation Revolut non conforme au contrat Zod.';
        emit({ syncMessage: msg });
        return { ok: false, message: msg };
      }

      await syncFromServer();
      const summary = parsed.data;
      const message =
        summary.merged_accounts_count > 0
          ? `Comptes Revolut consolidés : ${summary.merged_accounts_count} doublon(s) fusionné(s), ${summary.deduplicated_transactions_count} doublon(s) d’opération supprimé(s) — ${summary.remaining_revolut_accounts} compte(s) Revolut restant(s).`
          : 'Aucun doublon de compte Revolut à fusionner.';
      emit({ syncMessage: message });
      return { ok: true, result: summary, message };
    }

    async function mergeAccounts(payload: MergeAccountsBody): Promise<MergeAccountsActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/accounts/merge',
        'POST',
        { ...payload },
        'Impossible de fusionner ces comptes',
        ACCOUNT_GOVERNANCE_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = MergeAccountsResultSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse de fusion multi-comptes non conforme au contrat Zod.';
        emit({ syncMessage: msg });
        return { ok: false, message: msg };
      }

      const result = parsed.data;
      if (result.dry_run) {
        return {
          ok: true,
          result,
          message: `Aperçu prêt : ${result.merged_accounts_count} compte(s) à fusionner, ${result.reassigned_transactions_count} opération(s) conservée(s), ${result.deduplicated_transactions_count} doublon(s) ignoré(s).`,
        };
      }

      await syncFromServer();
      const message = `Fusion confirmée vers « ${result.target_account.nickname} » : ${result.merged_accounts_count} compte(s) fusionné(s), ${result.reassigned_transactions_count} opération(s) rattachée(s), ${result.deduplicated_transactions_count} doublon(s) supprimé(s).`;
      emit({ syncMessage: message });
      return { ok: true, result, message };
    }

    async function resolvePendingAccountApproval(
      approvalId: string,
      payload: ResolvePendingAccountApprovalBody,
    ): Promise<ResolvePendingApprovalActionResult> {
      const apiOutcome = await requestJsonApi(
        `/api/accounts/pending-approvals/${encodeURIComponent(approvalId)}/resolve`,
        'POST',
        { ...payload },
        'Impossible d’enregistrer votre décision sur ce compte',
        ACCOUNT_GOVERNANCE_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = ResolvePendingAccountApprovalResultSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse de validation compte non conforme au contrat Zod.';
        emit({ syncMessage: msg });
        return { ok: false, message: msg };
      }

      await syncFromServer();
      const res = parsed.data;
      let actionLabel = 'Compte ignoré pour les futurs imports.';
      if (res.approval.status === 'approved_new') {
        actionLabel = res.created_account
          ? `Nouveau compte « ${res.created_account.nickname} » créé.`
          : 'Nouveau compte approuvé.';
      } else if (res.approval.status === 'merged_existing') {
        actionLabel = 'Relevé rattaché au compte existant.';
      }
      const suffix = res.worker_resume_pending
        ? ' Le traitement différé du relevé reprendra automatiquement lors du prochain scan.'
        : res.resumed_checkpoints_count > 0
          ? ' Le relevé en attente a été importé.'
          : '';
      const message = `${actionLabel}${suffix}`;
      emit({ syncMessage: message });
      return { ok: true, result: res, message };
    }

    async function updateBudgetSettings(
      payload: UpdateBudgetSettingsBody,
    ): Promise<BudgetSettingsActionResult> {
      const apiOutcome = await requestJsonApi(
        '/api/budgets/settings',
        'PUT',
        { ...payload },
        'Impossible d’enregistrer l’objectif d’épargne mensuel',
        BUDGET_SETTINGS_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        return apiOutcome;
      }
      const parsed = BudgetSettingsSchema.safeParse(apiOutcome.json);
      if (!parsed.success) {
        const msg = 'Réponse objectif d’épargne non conforme au contrat Zod.';
        emit({ syncMessage: msg });
        return { ok: false, message: msg };
      }

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        budgetSettings: parsed.data,
        syncedAt: nowProvider(),
      };
      const message =
        parsed.data.monthly_savings_goal_cents !== null
          ? 'Objectif d’épargne mensuel enregistré.'
          : 'Objectif d’épargne mensuel effacé.';
      const finalized = await finalizeCategoryDataset(nextDataset, message);
      if (!finalized.ok) {
        return finalized;
      }
      return { ok: true, settings: parsed.data, message: finalized.message };
    }

    return {
      getState(): OfflineStoreState {
      return state;
    },

    subscribe(listener: (next: OfflineStoreState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async hydrate(): Promise<void> {
      try {
        const cached = await store.loadSnapshot();
        let outbox = await store.listOutbox();
        const stuckSyncingIds = outbox
          .filter((item) => item.status === 'syncing')
          .map((item) => item.client_mutation_id);
        if (stuckSyncingIds.length > 0) {
          await store.updateOutboxStatus(stuckSyncingIds, 'pending');
          outbox = await store.listOutbox();
        }
        if (cached !== null) {
          emit({
            dataset: cached,
            aiRuleSuggestions: cached.ai_rule_suggestions ?? [],
            pendingOutboxCount: outbox.length,
          });
        } else {
          await persistSnapshot(state.dataset);
          emit({ pendingOutboxCount: outbox.length });
        }
        if (state.isOnline && outbox.some((item) => item.status === 'pending')) {
          await flushNow();
        }
      } catch {
        // Fallback cleanly to initialSeed in memory
      }
    },

    async setOnline(isOnline: boolean): Promise<void> {
      const wasOffline = !state.isOnline;
      emit({
        isOnline,
        syncMessage: isOnline
          ? wasOffline
            ? 'Connexion rétablie.'
            : state.syncMessage
          : 'Mode hors-ligne actif — consultation locale disponible.',
      });
      if (isOnline && wasOffline) {
        const outbox = await store.listOutbox();
        if (outbox.length > 0) {
          await flushNow();
        }
      }
    },

    async saveQuickNote(transactionId: TransactionId, content: string): Promise<void> {
      const nowIso = nowProvider();
      const nextRevision = state.dataset.revision + 1;
      const nextNotes = upsertNoteInList(
        state.dataset.notes,
        transactionId,
        content,
        nextRevision,
        nowIso,
      );
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        notes: nextNotes,
        syncedAt: nowIso,
      };

      const mutation: OutboxMutation = {
        client_mutation_id: uuidProvider(),
        kind: 'upsert_note',
        transactionId,
        payload: { content: content.trim() },
        createdAt: nowIso,
        status: 'pending',
      };

      await persistSnapshot(nextDataset);
      await store.enqueueOutbox(mutation);
      const outbox = await store.listOutbox();

      emit({
        dataset: nextDataset,
        pendingOutboxCount: outbox.length,
        syncMessage: state.isOnline
          ? 'Note enregistrée.'
          : 'Note enregistrée localement dans l’outbox — synchro auto au retour réseau.',
      });

      if (options.onHaptic !== undefined) {
        await options.onHaptic();
      }

      if (state.isOnline) {
        await flushNow();
      }
    },

    async updateManualCategory(
      transactionId: TransactionId,
      category: string,
      isInternalTransfer: boolean,
    ): Promise<void> {
      const trimmedCategory = category.trim();
      if (trimmedCategory.length === 0) {
        return;
      }

      const previousTx = state.dataset.transactions.find((tx) => tx.id === transactionId);
      if (previousTx === undefined) {
        return;
      }

      const categoryChanged = previousTx.category !== trimmedCategory;
      const transferOverrideChanged = previousTx.is_internal_transfer !== isInternalTransfer;
      if (!categoryChanged && !transferOverrideChanged) {
        return;
      }

      const nowIso = nowProvider();
      const matchedCat = categoryChanged
        ? (state.dataset.categories ?? []).find(
            (cat) => cat.name.toLowerCase() === trimmedCategory.toLowerCase(),
          )
        : undefined;
      const optimisticCategoryPatch =
        categoryChanged && matchedCat !== undefined
          ? {
              category_id: matchedCat.parent_id !== null ? matchedCat.parent_id : matchedCat.id,
              subcategory_id: matchedCat.parent_id !== null ? matchedCat.id : null,
              category_source: 'manual' as const,
            }
          : categoryChanged
            ? { category_source: 'manual' as const }
            : {};

      const nextTransactions = state.dataset.transactions.map((tx): Transaction => {
        if (tx.id !== transactionId) {
          return tx;
        }
        return {
          ...tx,
          category: categoryChanged ? trimmedCategory : tx.category,
          ...optimisticCategoryPatch,
          is_manual_category: categoryChanged ? true : tx.is_manual_category,
          matched_rule_id: categoryChanged ? null : tx.matched_rule_id,
          is_internal_transfer: isInternalTransfer,
          is_manual_transfer_override: transferOverrideChanged
            ? true
            : tx.is_manual_transfer_override,
          transfer_group_id:
            transferOverrideChanged && !isInternalTransfer ? null : tx.transfer_group_id,
          updated_at: nowIso,
        };
      });

      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        transactions: nextTransactions,
        syncedAt: nowIso,
      };

      const mutation: OutboxMutation = {
        client_mutation_id: uuidProvider(),
        kind: 'update_category',
        transactionId,
        payload: {
          category: trimmedCategory,
          isInternalTransfer,
          categoryChanged,
          transferOverrideChanged,
        },
        createdAt: nowIso,
        status: 'pending',
      };

      await persistSnapshot(nextDataset);
      await store.enqueueOutbox(mutation);
      const outbox = await store.listOutbox();

      const actionMessage = categoryChanged
        ? state.isOnline
          ? `Catégorie manuelle « ${trimmedCategory} » enregistrée.`
          : 'Catégorie manuelle mise en file locale (outbox).'
        : state.isOnline
          ? 'Statut transfert interne mis à jour.'
          : 'Statut transfert interne mis en file locale (outbox).';

      emit({
        dataset: nextDataset,
        pendingOutboxCount: outbox.length,
        syncMessage: actionMessage,
      });

      if (state.isOnline) {
        await flushNow();
      }
    },

    createCategory,
    updateCategory,
    mergeCategory,
    deleteCategory,

    async saveRule(input: SaveRuleInput): Promise<void> {
      const trimmedName = input.name.trim();
      const trimmedPattern = input.pattern.trim();
      const trimmedCategory = input.targetCategory.trim();
      if (
        trimmedName.length === 0 ||
        trimmedPattern.length === 0 ||
        trimmedCategory.length === 0
      ) {
        return;
      }
      if (!state.isOnline) {
        emit({ syncMessage: RULES_OFFLINE_MESSAGE });
        return;
      }

      const nowIso = nowProvider();
      const existingIndex =
        input.id !== undefined
          ? state.dataset.rules.findIndex((rule) => rule.id === input.id)
          : -1;
      const isEdit = existingIndex >= 0 && input.id !== undefined;
      const maxPriority = state.dataset.rules.reduce(
        (max, rule) => Math.max(max, rule.priority),
        0,
      );
      const nextPriority = Math.min(10000, maxPriority + 10);
      const markAsInternalTransfer = trimmedCategory === 'Transfert interne';

      const apiOutcome = isEdit
        ? await requestJsonApi(
            `/api/rules/${encodeURIComponent(input.id!)}`,
            'PATCH',
            {
              name: trimmedName,
              pattern: trimmedPattern,
              target_category: trimmedCategory,
              bank_filter: input.bankFilter,
              account_id_filter: input.accountIdFilter,
              mark_as_internal_transfer: markAsInternalTransfer,
            },
            'Impossible de modifier la règle',
            RULES_OFFLINE_MESSAGE,
          )
        : await requestJsonApi(
            '/api/rules',
            'POST',
            {
              name: trimmedName,
              priority: nextPriority,
              bank_filter: input.bankFilter,
              account_id_filter: input.accountIdFilter,
              account_type_filter: null,
              match_mode: 'contains',
              pattern: trimmedPattern,
              target_category: trimmedCategory,
              mark_as_internal_transfer: markAsInternalTransfer,
              is_active: true,
            },
            'Impossible de créer la règle',
            RULES_OFFLINE_MESSAGE,
          );
      if (!apiOutcome.ok) {
        emit({ syncMessage: apiOutcome.message });
        return;
      }

      const nextRevision = toSyncRevision(state.dataset.revision + 1);
      const serverRuleRaw =
        typeof apiOutcome.json === 'object' &&
        apiOutcome.json !== null &&
        'rule' in apiOutcome.json
          ? Reflect.get(apiOutcome.json, 'rule')
          : null;
      const parsedServerRule = CategorizationRuleSchema.safeParse(serverRuleRaw);

      let nextRules: CategorizationRule[];
      if (isEdit) {
        nextRules = state.dataset.rules.map((rule, index): CategorizationRule => {
          if (index !== existingIndex) {
            return rule;
          }
          return parsedServerRule.success
            ? parsedServerRule.data
            : {
                ...rule,
                name: trimmedName,
                pattern: trimmedPattern,
                target_category: trimmedCategory,
                bank_filter: input.bankFilter,
                account_id_filter: input.accountIdFilter,
                mark_as_internal_transfer: markAsInternalTransfer,
                revision: nextRevision,
                updated_at: nowIso,
              };
        });
      } else {
        const createdRule: CategorizationRule = parsedServerRule.success
          ? parsedServerRule.data
          : {
              id: input.id ?? parseRuleId(uuidProvider()),
              name: trimmedName,
              priority: nextPriority,
              bank_filter: input.bankFilter,
              account_id_filter: input.accountIdFilter,
              account_type_filter: null,
              match_mode: 'contains',
              pattern: trimmedPattern,
              target_category: trimmedCategory,
              mark_as_internal_transfer: markAsInternalTransfer,
              is_active: true,
              revision: nextRevision,
              updated_at: nowIso,
            };
        nextRules = [...state.dataset.rules, createdRule];
      }

      const reapplied = reapplyRulesOnTransactions(state.dataset.transactions, nextRules);
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        rules: nextRules,
        transactions: reapplied.transactions,
        syncedAt: nowIso,
      };

      await persistSnapshot(nextDataset);
      emit({
        dataset: nextDataset,
        syncMessage: `Règle « ${trimmedName} » enregistrée (${reapplied.updatedCount} opération(s) mise(s) à jour).`,
      });
      await syncFromServer();
    },

    async reorderRule(ruleId: RuleId, direction: 'up' | 'down'): Promise<void> {
      if (!state.isOnline) {
        emit({ syncMessage: RULES_OFFLINE_MESSAGE });
        return;
      }
      const sorted = [...state.dataset.rules].sort((left, right) => left.priority - right.priority);
      const index = sorted.findIndex((rule) => rule.id === ruleId);
      if (index < 0) {
        return;
      }
      const targetIndex = direction === 'up' ? index - 1 : index + 1;
      const currentRule = sorted[index];
      const neighborRule = sorted[targetIndex];
      if (currentRule === undefined || neighborRule === undefined) {
        return;
      }

      sorted[index] = neighborRule;
      sorted[targetIndex] = currentRule;

      const renumbered = renumberRulePriorities(sorted);
      const apiOutcome = await requestJsonApi(
        '/api/rules/reorder',
        'POST',
        {
          items: renumbered.map((rule) => ({
            id: rule.id,
            priority: rule.priority,
          })),
        },
        'Impossible de réordonner les règles',
        RULES_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        emit({ syncMessage: apiOutcome.message });
        return;
      }

      const reapplied = reapplyRulesOnTransactions(state.dataset.transactions, renumbered);
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        rules: renumbered,
        transactions: reapplied.transactions,
        syncedAt: nowProvider(),
      };

      await persistSnapshot(nextDataset);
      emit({
        dataset: nextDataset,
        syncMessage: 'Ordre de priorité des règles mis à jour.',
      });
      await syncFromServer();
    },

    async toggleRule(ruleId: RuleId): Promise<void> {
      if (!state.isOnline) {
        emit({ syncMessage: RULES_OFFLINE_MESSAGE });
        return;
      }
      const targetRule = state.dataset.rules.find((rule) => rule.id === ruleId);
      if (targetRule === undefined) {
        return;
      }
      const nextActive = !targetRule.is_active;
      const apiOutcome = await requestJsonApi(
        `/api/rules/${encodeURIComponent(ruleId)}`,
        'PATCH',
        { is_active: nextActive },
        'Impossible de modifier le statut de la règle',
        RULES_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        emit({ syncMessage: apiOutcome.message });
        return;
      }

      const nowIso = nowProvider();
      const nextRules = state.dataset.rules.map((rule): CategorizationRule =>
        rule.id === ruleId
          ? {
              ...rule,
              is_active: nextActive,
              updated_at: nowIso,
            }
          : rule,
      );

      const reapplied = reapplyRulesOnTransactions(state.dataset.transactions, nextRules);
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        rules: nextRules,
        transactions: reapplied.transactions,
        syncedAt: nowIso,
      };

      await persistSnapshot(nextDataset);
      emit({
        dataset: nextDataset,
        syncMessage: 'Statut de la règle mis à jour.',
      });
      await syncFromServer();
    },

    async reapplyRules(): Promise<void> {
      if (!state.isOnline) {
        emit({ syncMessage: RULES_OFFLINE_MESSAGE });
        return;
      }
      const apiOutcome = await requestJsonApi(
        '/api/rules/reapply',
        'POST',
        {},
        'Impossible de réappliquer les règles',
        RULES_OFFLINE_MESSAGE,
      );
      if (!apiOutcome.ok) {
        emit({ syncMessage: apiOutcome.message });
        return;
      }

      const result = reapplyRulesOnTransactions(
        state.dataset.transactions,
        state.dataset.rules,
      );
      const nextDataset: ClairFluxDataset = {
        ...state.dataset,
        transactions: result.transactions,
        syncedAt: nowProvider(),
      };

      await persistSnapshot(nextDataset);
      emit({
        dataset: nextDataset,
        syncMessage: `Règles réappliquées : ${result.updatedCount} mise(s) à jour, ${result.skippedManualCount} protégée(s) (manuel/transfert).`,
      });
      await syncFromServer();
    },

    async triggerDriveSync(): Promise<void> {
      const guard = canTriggerDriveSync(state.isOnline);
      if (!guard.allowed) {
        emit({ syncMessage: guard.reason });
        return;
      }
      if (state.isSyncingDrive) {
        return;
      }

      emit({ isSyncingDrive: true });
      try {
        const response = await fetcher(buildApiEndpointUrl(apiBaseUrl, '/api/sync/drive'), {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Clairflux-Client': 'web',
          },
          body: '{}',
        });

        if (response.status === 401) {
          options.onUnauthorized?.();
          emit({
            syncMessage: 'Session expirée — veuillez vous reconnecter.',
          });
          return;
        }

        if (!response.ok) {
          let detailedMessage: string | null = null;
          try {
            const rawError: unknown = await response.json();
            const parsedError = ApiErrorEnvelopeSchema.safeParse(rawError);
            if (parsedError.success) {
              detailedMessage = parsedError.data.error.message;
            }
          } catch {
            // Keep generic fallback message if body is not valid JSON
          }
          emit({
            syncMessage:
              detailedMessage !== null
                ? `${detailedMessage} (HTTP ${response.status}).`
                : `Synchronisation Drive/Gemini indisponible (HTTP ${response.status}).`,
          });
          return;
        }

        const pullOutcome = await pullCompleteDelta(state.dataset);
        if (pullOutcome.ok) {
          await persistSnapshot(pullOutcome.dataset);
          const nextDriveStatus = pullOutcome.lastRun?.status ?? 'running';
          const failedSummary =
            pullOutcome.lastRun?.status === 'failed' && pullOutcome.lastRun.error_summary
              ? `Échec synchronisation Drive : ${pullOutcome.lastRun.error_summary}`
              : null;
          const archiveFailedCount = pullOutcome.dataset.driveFiles.filter(
            (f) => f.archive_status === 'archive_failed',
          ).length;
          const archiveWarning =
            archiveFailedCount > 0
              ? `Relevés importés en base, mais archivage Drive impossible pour ${archiveFailedCount} fichier(s) : vérifiez le droit Éditeur sur Google Drive.`
              : null;
          emit({
            dataset: pullOutcome.dataset,
            lastDriveRunStatus: nextDriveStatus,
            syncMessage:
              failedSummary ??
              archiveWarning ??
              'Synchronisation Drive/Gemini déclenchée sur les 2 dossiers autorisés.',
          });
        } else {
          emit({
            syncMessage: 'Synchronisation Drive/Gemini déclenchée sur les 2 dossiers autorisés.',
          });
        }
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : 'Erreur réseau lors du déclenchement Drive.';
        emit({ syncMessage: message });
      } finally {
        emit({ isSyncingDrive: false });
      }
    },

    refreshAiStatus,
    triggerAiBackfill,
    cancelAiBackfill,
    fetchAiReviewQueue,
    resolveAiReviewDecisions,
    acceptAiRuleSuggestion,
    dismissAiRuleSuggestion,
    upsertBudgetConfig,
    applyBudgetConfigsBatch,
    deleteBudgetConfig,
    upsertBudgetOverride,
    createRecurringSeries,
    updateRecurringSeries,
    deleteRecurringSeries,
    upsertBalanceAnchor,
    deleteBalanceAnchor,
    reconcileTransfers,
    resolveTransferPair,
    unmarkTransferGroup,
    generateAiMonthlyBrief,
    getGeminiKeyStatus,
    updateGeminiKey,
    resetGeminiKey,
    testGeminiKey,
    getGeminiModelSettings,
    updateGeminiModelSettings,
    resetGeminiModelSettings,
    consolidateRevolutAccounts,
    mergeAccounts,
    resolvePendingAccountApproval,
    updateBudgetSettings,
    syncFromServer,
    flushNow,
    async clearLocalCache(): Promise<void> {
      try {
        await store.clearAll();
      } catch {
        // Ignore IDB clear failure in memory-only test environments
      }
      emit({
        dataset: initialSeed,
        lastDriveRunStatus: null,
        pendingOutboxCount: 0,
        aiBackfillStatus: null,
        aiReviewItems: [],
        aiRuleSuggestions: initialSeed.ai_rule_suggestions ?? [],
        pendingTransferPairs: [],
        syncMessage: null,
      });
    },
  };
}

// ============================================================================
// React Hook (`useOfflineStore`)
// ============================================================================

export function useOfflineStore(
  initialSeed: ClairFluxDataset,
  options?: { readonly onUnauthorized?: (() => void) | undefined },
): OfflineStoreApi {
  const bridgeRef = useRef<AndroidBridgeHandle | null>(null);
  const controllerRef = useRef<OfflineController | null>(null);
  const onUnauthorizedRef = useRef(options?.onUnauthorized);
  onUnauthorizedRef.current = options?.onUnauthorized;

  if (controllerRef.current === null) {
    controllerRef.current = createOfflineController(initialSeed, {
      onHaptic: async () => {
        await bridgeRef.current?.triggerLightHaptic();
      },
      onUnauthorized: () => {
        onUnauthorizedRef.current?.();
      },
    });
  }

  const controller = controllerRef.current;
  const [state, setState] = useState<OfflineStoreState>(() => controller.getState());
  const prevRunStatusRef = useRef<AiCategorizationRun['status'] | null>(null);

  useEffect(() => {
    const unsubscribe = controller.subscribe(setState);
    const bridge = setupAndroidBridge({
      onOnlineStatusChange: (nextOnline) => {
        void controller.setOnline(nextOnline);
      },
    });
    bridgeRef.current = bridge;
    void controller.hydrate();

    return () => {
      unsubscribe();
      bridge.dispose();
      bridgeRef.current = null;
    };
  }, [controller]);

  const currentRunStatus = state.aiBackfillStatus?.run?.status ?? null;
  const currentDriveRunStatus = state.lastDriveRunStatus;

  useEffect(() => {
    const prevStatus = prevRunStatusRef.current;
    prevRunStatusRef.current = currentRunStatus;

    if (
      prevStatus === 'running' &&
      currentRunStatus !== null &&
      currentRunStatus !== 'running' &&
      state.isOnline
    ) {
      void controller.syncFromServer();
      void controller.fetchAiReviewQueue();
    }
  }, [controller, currentRunStatus, state.isOnline]);

  useEffect(() => {
    if (!state.isOnline || currentRunStatus !== 'running') {
      return undefined;
    }
    const isDocumentHidden = (): boolean =>
      typeof document !== 'undefined' && document.visibilityState === 'hidden';

    let timer: ReturnType<typeof setInterval> | null = null;
    const stopPolling = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startPolling = (): void => {
      if (timer === null && !isDocumentHidden()) {
        timer = setInterval(() => {
          if (!isDocumentHidden()) {
            void controller.refreshAiStatus();
          }
        }, 2000);
      }
    };
    const handleVisibilityChange = (): void => {
      if (isDocumentHidden()) {
        stopPolling();
      } else {
        void controller.refreshAiStatus();
        startPolling();
      }
    };
    startPolling();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [controller, currentRunStatus, state.isOnline]);

  useEffect(() => {
    if (!state.isOnline || currentDriveRunStatus !== 'running') {
      return undefined;
    }
    const isDocumentHidden = (): boolean =>
      typeof document !== 'undefined' && document.visibilityState === 'hidden';

    let timer: ReturnType<typeof setInterval> | null = null;
    const stopPolling = (): void => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startPolling = (): void => {
      if (timer === null && !isDocumentHidden()) {
        timer = setInterval(() => {
          if (!isDocumentHidden()) {
            void controller.syncFromServer();
          }
        }, 4000);
      }
    };
    const handleVisibilityChange = (): void => {
      if (isDocumentHidden()) {
        stopPolling();
      } else {
        void controller.syncFromServer();
        startPolling();
      }
    };
    startPolling();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    return () => {
      stopPolling();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      }
    };
  }, [controller, currentDriveRunStatus, state.isOnline]);

  const saveQuickNote = useCallback(
    (transactionId: TransactionId, content: string) =>
      controller.saveQuickNote(transactionId, content),
    [controller],
  );

  const updateManualCategory = useCallback(
    (transactionId: TransactionId, category: string, isInternalTransfer: boolean) =>
      controller.updateManualCategory(transactionId, category, isInternalTransfer),
    [controller],
  );

  const createCategory = useCallback(
    (input: CreateCategoryInput) => controller.createCategory(input),
    [controller],
  );

  const updateCategory = useCallback(
    (input: UpdateCategoryInput) => controller.updateCategory(input),
    [controller],
  );

  const mergeCategory = useCallback(
    (input: MergeCategoryInput) => controller.mergeCategory(input),
    [controller],
  );

  const deleteCategory = useCallback(
    (input: DeleteCategoryInput) => controller.deleteCategory(input),
    [controller],
  );

  const saveRule = useCallback(
    (input: SaveRuleInput) => controller.saveRule(input),
    [controller],
  );

  const reorderRule = useCallback(
    (ruleId: RuleId, direction: 'up' | 'down') => controller.reorderRule(ruleId, direction),
    [controller],
  );

  const toggleRule = useCallback(
    (ruleId: RuleId) => controller.toggleRule(ruleId),
    [controller],
  );

  const reapplyRules = useCallback(() => controller.reapplyRules(), [controller]);
  const triggerDriveSync = useCallback(() => controller.triggerDriveSync(), [controller]);
  const refreshAiStatus = useCallback(() => controller.refreshAiStatus(), [controller]);
  const triggerAiBackfill = useCallback(() => controller.triggerAiBackfill(), [controller]);
  const cancelAiBackfill = useCallback(() => controller.cancelAiBackfill(), [controller]);
  const fetchAiReviewQueue = useCallback(() => controller.fetchAiReviewQueue(), [controller]);
  const resolveAiReviewDecisions = useCallback(
    (decisions: readonly ResolveAiReviewDecision[]) =>
      controller.resolveAiReviewDecisions(decisions),
    [controller],
  );
  const acceptAiRuleSuggestion = useCallback(
    (id: string) => controller.acceptAiRuleSuggestion(id),
    [controller],
  );
  const dismissAiRuleSuggestion = useCallback(
    (id: string) => controller.dismissAiRuleSuggestion(id),
    [controller],
  );
  const upsertBudgetConfig = useCallback(
    (categoryId: string, payload: UpsertBudgetConfigBody) =>
      controller.upsertBudgetConfig(categoryId, payload),
    [controller],
  );
  const applyBudgetConfigsBatch = useCallback(
    (payload: BulkUpsertBudgetConfigsBody) => controller.applyBudgetConfigsBatch(payload),
    [controller],
  );
  const deleteBudgetConfig = useCallback(
    (categoryId: string) => controller.deleteBudgetConfig(categoryId),
    [controller],
  );
  const upsertBudgetOverride = useCallback(
    (categoryId: string, month: BudgetMonth, payload: UpsertBudgetOverrideBody) =>
      controller.upsertBudgetOverride(categoryId, month, payload),
    [controller],
  );
  const createRecurringSeries = useCallback(
    (payload: CreateRecurringSeriesBody) => controller.createRecurringSeries(payload),
    [controller],
  );
  const updateRecurringSeries = useCallback(
    (id: string, payload: UpdateRecurringSeriesBody) =>
      controller.updateRecurringSeries(id, payload),
    [controller],
  );
  const deleteRecurringSeries = useCallback(
    (id: string) => controller.deleteRecurringSeries(id),
    [controller],
  );
  const upsertBalanceAnchor = useCallback(
    (payload: UpsertBalanceAnchorBody) => controller.upsertBalanceAnchor(payload),
    [controller],
  );
  const deleteBalanceAnchor = useCallback(
    (id: string) => controller.deleteBalanceAnchor(id),
    [controller],
  );
  const reconcileTransfers = useCallback(
    (useAi = true) => controller.reconcileTransfers(useAi),
    [controller],
  );
  const resolveTransferPair = useCallback(
    (payload: ResolveTransferPairBody) => controller.resolveTransferPair(payload),
    [controller],
  );
  const unmarkTransferGroup = useCallback(
    (transferGroupId: string) => controller.unmarkTransferGroup(transferGroupId),
    [controller],
  );
  const generateAiMonthlyBrief = useCallback(
    (payload: GenerateAiMonthlyBriefBody) => controller.generateAiMonthlyBrief(payload),
    [controller],
  );
  const getGeminiKeyStatus = useCallback(
    () => controller.getGeminiKeyStatus(),
    [controller],
  );
  const updateGeminiKey = useCallback(
    (payload: UpdateGeminiKeyBody) => controller.updateGeminiKey(payload),
    [controller],
  );
  const resetGeminiKey = useCallback(
    () => controller.resetGeminiKey(),
    [controller],
  );
  const testGeminiKey = useCallback(
    () => controller.testGeminiKey(),
    [controller],
  );
  const getGeminiModelSettings = useCallback(
    () => controller.getGeminiModelSettings(),
    [controller],
  );
  const updateGeminiModelSettings = useCallback(
    (payload: UpdateGeminiModelSettingsBody) => controller.updateGeminiModelSettings(payload),
    [controller],
  );
  const resetGeminiModelSettings = useCallback(
    () => controller.resetGeminiModelSettings(),
    [controller],
  );
  const consolidateRevolutAccounts = useCallback(
    () => controller.consolidateRevolutAccounts(),
    [controller],
  );
  const mergeAccounts = useCallback(
    (payload: MergeAccountsBody) => controller.mergeAccounts(payload),
    [controller],
  );
  const resolvePendingAccountApproval = useCallback(
    (approvalId: string, payload: ResolvePendingAccountApprovalBody) =>
      controller.resolvePendingAccountApproval(approvalId, payload),
    [controller],
  );
  const updateBudgetSettings = useCallback(
    (payload: UpdateBudgetSettingsBody) => controller.updateBudgetSettings(payload),
    [controller],
  );
  const syncFromServer = useCallback(() => controller.syncFromServer(), [controller]);
  const flushNow = useCallback(() => controller.flushNow(), [controller]);
  const clearLocalCache = useCallback(() => controller.clearLocalCache(), [controller]);

  return useMemo(
    () => ({
      dataset: state.dataset,
      isOnline: state.isOnline,
      isSyncingDrive: state.isSyncingDrive,
      pendingOutboxCount: state.pendingOutboxCount,
      syncMessage: state.syncMessage,
      aiBackfillStatus: state.aiBackfillStatus,
      aiReviewItems: state.aiReviewItems,
      aiRuleSuggestions: state.aiRuleSuggestions,
      pendingTransferPairs: state.pendingTransferPairs,
      isAiLoading: state.isAiLoading,
      saveQuickNote,
      updateManualCategory,
      createCategory,
      updateCategory,
      mergeCategory,
      deleteCategory,
      saveRule,
      reorderRule,
      toggleRule,
      reapplyRules,
      triggerDriveSync,
      refreshAiStatus,
      triggerAiBackfill,
      cancelAiBackfill,
      fetchAiReviewQueue,
      resolveAiReviewDecisions,
      acceptAiRuleSuggestion,
      dismissAiRuleSuggestion,
      upsertBudgetConfig,
      applyBudgetConfigsBatch,
      deleteBudgetConfig,
      upsertBudgetOverride,
      createRecurringSeries,
      updateRecurringSeries,
      deleteRecurringSeries,
      upsertBalanceAnchor,
      deleteBalanceAnchor,
      reconcileTransfers,
      resolveTransferPair,
      unmarkTransferGroup,
      generateAiMonthlyBrief,
      getGeminiKeyStatus,
      updateGeminiKey,
      resetGeminiKey,
      testGeminiKey,
      getGeminiModelSettings,
      updateGeminiModelSettings,
      resetGeminiModelSettings,
      consolidateRevolutAccounts,
      mergeAccounts,
      resolvePendingAccountApproval,
      updateBudgetSettings,
      syncFromServer,
      flushNow,
      clearLocalCache,
    }),
    [
      state.dataset,
      state.isOnline,
      state.isSyncingDrive,
      state.pendingOutboxCount,
      state.syncMessage,
      state.aiBackfillStatus,
      state.aiReviewItems,
      state.aiRuleSuggestions,
      state.pendingTransferPairs,
      state.isAiLoading,
      saveQuickNote,
      updateManualCategory,
      createCategory,
      updateCategory,
      mergeCategory,
      deleteCategory,
      saveRule,
      reorderRule,
      toggleRule,
      reapplyRules,
      triggerDriveSync,
      refreshAiStatus,
      triggerAiBackfill,
      cancelAiBackfill,
      fetchAiReviewQueue,
      resolveAiReviewDecisions,
      acceptAiRuleSuggestion,
      dismissAiRuleSuggestion,
      upsertBudgetConfig,
      applyBudgetConfigsBatch,
      deleteBudgetConfig,
      upsertBudgetOverride,
      createRecurringSeries,
      updateRecurringSeries,
      deleteRecurringSeries,
      upsertBalanceAnchor,
      deleteBalanceAnchor,
      reconcileTransfers,
      resolveTransferPair,
      unmarkTransferGroup,
      generateAiMonthlyBrief,
      getGeminiKeyStatus,
      updateGeminiKey,
      resetGeminiKey,
      testGeminiKey,
      getGeminiModelSettings,
      updateGeminiModelSettings,
      resetGeminiModelSettings,
      consolidateRevolutAccounts,
      mergeAccounts,
      resolvePendingAccountApproval,
      updateBudgetSettings,
      syncFromServer,
      flushNow,
      clearLocalCache,
    ],
  );
}

export { reapplyRulesOnTransactions };
