import {
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  DeltaSyncResponseSchema,
  SyncRevisionSchema,
  type CategorizationRule,
  type DeltaSyncResponse,
  type Transaction,
} from '@clairflux/shared';
import { z } from 'zod';
import { buildApiEndpointUrl } from './apiUrl';
import type { ClairFluxDataset } from '../features/dashboard/types';
import type { OfflineStore, OutboxMutation } from './indexedDbStore';

// ============================================================================
// Constants & Shared Types
// ============================================================================

export const DRIVE_SYNC_OFFLINE_MESSAGE =
  'Synchronisation Drive/Gemini indisponible hors-ligne.' as const;

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type PullDeltaResult =
  | { readonly ok: true; readonly data: DeltaSyncResponse }
  | { readonly ok: false; readonly message: string; readonly status?: number | undefined };

export type FlushOutboxResult =
  | {
      readonly ok: true;
      readonly appliedCount: number;
      readonly duplicateCount: number;
      readonly rejectedCount: number;
      readonly remainingCount: number;
      readonly latestRevision: number | null;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly remainingCount: number;
      readonly status?: number | undefined;
    };

export type DriveSyncGuardResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string };

export interface AndroidBridgeCallbacks {
  readonly onOnlineStatusChange: (isOnline: boolean) => void;
  readonly onBackButtonWithoutDialog?: (() => void) | undefined;
}

export interface AndroidBridgeHandle {
  readonly triggerLightHaptic: () => Promise<void>;
  readonly dispose: () => void;
}

// ============================================================================
// Zod Schemas for POST /api/sync/delta Acknowledgement
// ============================================================================

const OutboxMutationOutcomeSchema = z.discriminatedUnion('status', [
  z.object({
    client_mutation_id: z.string().uuid(),
    status: z.literal('applied'),
    revision: SyncRevisionSchema,
  }),
  z.object({
    client_mutation_id: z.string().uuid(),
    status: z.literal('duplicate'),
    revision: SyncRevisionSchema,
  }),
  z.object({
    client_mutation_id: z.string().uuid(),
    status: z.literal('rejected'),
    reason: z.string().optional(),
    message: z.string().optional(),
  }),
]);

const PostSyncDeltaResponseSchema = z.object({
  results: z.array(OutboxMutationOutcomeSchema),
  latest_revision: z.number().int().nonnegative().optional(),
});

// ============================================================================
// Helpers
// ============================================================================

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return globalThis.fetch(input, init);
}

function deriveSecondaryMutationUuid(primaryUuid: string): string {
  const lastChar = primaryUuid.at(-1);
  if (lastChar === undefined) {
    return primaryUuid;
  }
  const parsed = Number.parseInt(lastChar, 16);
  const nextHex = Number.isNaN(parsed) ? '0' : ((parsed + 1) % 16).toString(16);
  return `${primaryUuid.slice(0, -1)}${nextHex}`;
}

function toIsoUtcTimestamp(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString();
  }
  return parsed.toISOString();
}

// ============================================================================
// Pull Delta (`GET /api/sync/delta?since=...`)
// ============================================================================

export async function pullDelta(
  apiBaseUrl: string,
  sinceRevision: number,
  fetcher: FetchLike = defaultFetch,
): Promise<PullDeltaResult> {
  const safeSince = Number.isSafeInteger(sinceRevision) && sinceRevision >= 0 ? sinceRevision : 0;
  const url = buildApiEndpointUrl(
    apiBaseUrl,
    `/api/sync/delta?since=${encodeURIComponent(String(safeSince))}`,
  );

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'GET',
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'X-Clairflux-Client': 'web',
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Erreur réseau lors du pull delta.';
    return { ok: false, message };
  }

  if (!response.ok) {
    return {
      ok: false,
      message: `Échec pull delta (HTTP ${response.status}).`,
      status: response.status,
    };
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    return {
      ok: false,
      message: 'Réponse JSON invalide reçue depuis GET /api/sync/delta.',
      status: response.status,
    };
  }

  const parsed = DeltaSyncResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    return {
      ok: false,
      message: 'Payload GET /api/sync/delta non conforme au contrat Zod.',
      status: response.status,
    };
  }

  return { ok: true, data: parsed.data };
}

export function applyDeltaToDataset(
  current: ClairFluxDataset,
  delta: DeltaSyncResponse,
): ClairFluxDataset {
  const reset = delta.full_resync_required;

  const accountMap = new Map(
    (reset ? [] : current.accounts).map((acc) => [acc.id, acc] as const),
  );
  for (const deletedId of delta.accounts.deleted_ids) {
    accountMap.delete(deletedId);
  }
  for (const account of delta.accounts.upserted) {
    accountMap.set(account.id, account);
  }

  const txMap = new Map(
    (reset ? [] : current.transactions).map((tx) => [tx.id, tx] as const),
  );
  for (const deletedId of delta.transactions.deleted_ids) {
    txMap.delete(deletedId);
  }
  for (const tx of delta.transactions.upserted) {
    txMap.set(tx.id, tx);
  }

  const noteMap = new Map(
    (reset ? [] : current.notes).map((note) => [note.transaction_id, note] as const),
  );
  for (const deletedTxId of delta.transaction_notes.deleted_transaction_ids) {
    noteMap.delete(deletedTxId);
  }
  for (const note of delta.transaction_notes.upserted) {
    noteMap.set(note.transaction_id, note);
  }

  const ruleMap = new Map(
    (reset ? [] : current.rules).map((rule) => [rule.id, rule] as const),
  );
  for (const deletedId of delta.categorization_rules.deleted_ids) {
    ruleMap.delete(deletedId);
  }
  for (const rule of delta.categorization_rules.upserted) {
    ruleMap.set(rule.id, rule);
  }

  const categoryMap = new Map(
    (reset ? [] : (current.categories ?? [])).map((cat) => [cat.id, cat] as const),
  );
  if (delta.categories !== undefined) {
    for (const deletedId of delta.categories.deleted_ids) {
      categoryMap.delete(deletedId);
    }
    for (const category of delta.categories.upserted) {
      categoryMap.set(category.id, category);
    }
  }

  const driveFileMap = new Map(
    (reset ? [] : current.driveFiles).map((file) => [file.drive_file_id, file] as const),
  );
  for (const file of delta.drive_sync_status.files) {
    driveFileMap.set(file.drive_file_id, file);
  }
  const driveFiles = [...driveFileMap.values()];

  const sortedTransactions = [...txMap.values()].sort((left, right) =>
    left.booking_date < right.booking_date
      ? 1
      : left.booking_date > right.booking_date
        ? -1
        : 0,
  );
  const sortedRules = [...ruleMap.values()].sort((left, right) => left.priority - right.priority);
  const sortedCategories = [...categoryMap.values()].sort((left, right) =>
    left.sort_order !== right.sort_order
      ? left.sort_order - right.sort_order
      : left.name.localeCompare(right.name, 'fr'),
  );

  const suggestionMap = new Map(
    (reset ? [] : (current.ai_rule_suggestions ?? [])).map((sug) => [sug.id, sug] as const),
  );
  if (delta.ai_rule_suggestions !== undefined) {
    for (const suggestion of delta.ai_rule_suggestions) {
      suggestionMap.set(suggestion.id, suggestion);
    }
  }
  const sortedSuggestions = [...suggestionMap.values()].sort((left, right) => {
    if (left.sample_count !== right.sample_count) {
      return right.sample_count - left.sample_count;
    }
    return left.merchant_pattern.localeCompare(right.merchant_pattern, 'fr');
  });

  const nextPendingAiReviewCount =
    delta.pending_ai_review_count !== undefined
      ? delta.pending_ai_review_count
      : reset
        ? 0
        : current.pending_ai_review_count;

  const budgetConfigMap = new Map(
    (reset ? [] : (current.budgetConfigs ?? [])).map((cfg) => [cfg.id, cfg] as const),
  );
  if (delta.budget_configs !== undefined) {
    for (const deletedId of delta.budget_configs.deleted_ids) {
      budgetConfigMap.delete(deletedId);
    }
    for (const cfg of delta.budget_configs.upserted) {
      budgetConfigMap.set(cfg.id, cfg);
    }
  }
  const sortedBudgetConfigs = [...budgetConfigMap.values()].sort((left, right) =>
    left.category_id.localeCompare(right.category_id),
  );

  const budgetOverrideMap = new Map(
    (reset ? [] : (current.budgetMonthlyOverrides ?? [])).map((ov) => [ov.id, ov] as const),
  );
  if (delta.budget_monthly_overrides !== undefined) {
    for (const deletedId of delta.budget_monthly_overrides.deleted_ids) {
      budgetOverrideMap.delete(deletedId);
    }
    for (const ov of delta.budget_monthly_overrides.upserted) {
      budgetOverrideMap.set(ov.id, ov);
    }
  }
  const sortedBudgetOverrides = [...budgetOverrideMap.values()].sort((left, right) =>
    left.budget_month.localeCompare(right.budget_month),
  );

  const recurringSeriesMap = new Map(
    (reset ? [] : (current.recurringSeries ?? [])).map((series) => [series.id, series] as const),
  );
  if (delta.recurring_series !== undefined) {
    for (const deletedId of delta.recurring_series.deleted_ids) {
      recurringSeriesMap.delete(deletedId);
    }
    for (const series of delta.recurring_series.upserted) {
      recurringSeriesMap.set(series.id, series);
    }
  }
  const sortedRecurringSeries = [...recurringSeriesMap.values()].sort(
    (left, right) =>
      left.next_expected_date.localeCompare(right.next_expected_date) ||
      left.display_name.localeCompare(right.display_name, 'fr'),
  );

  const balanceAnchorMap = new Map(
    (reset ? [] : (current.balanceAnchors ?? [])).map((anchor) => [anchor.id, anchor] as const),
  );
  if (delta.balance_anchors !== undefined) {
    for (const deletedId of delta.balance_anchors.deleted_ids) {
      balanceAnchorMap.delete(deletedId);
    }
    for (const anchor of delta.balance_anchors.upserted) {
      balanceAnchorMap.set(anchor.id, anchor);
    }
  }
  const sortedBalanceAnchors = [...balanceAnchorMap.values()].sort(
    (left, right) =>
      right.anchor_date.localeCompare(left.anchor_date) ||
      left.account_id.localeCompare(right.account_id),
  );

  const nextLatestAiBrief =
    delta.latest_ai_brief !== undefined
      ? delta.latest_ai_brief
      : reset
        ? null
        : current.latestAiBrief;

  const pendingApprovalMap = new Map(
    (reset ? [] : (current.pendingAccountApprovals ?? [])).map((item) => [item.id, item] as const),
  );
  if (delta.pending_account_approvals !== undefined) {
    for (const approval of delta.pending_account_approvals) {
      pendingApprovalMap.set(approval.id, approval);
    }
  }
  const sortedPendingApprovals = [...pendingApprovalMap.values()].sort((left, right) =>
    right.created_at.localeCompare(left.created_at),
  );

  const nextBudgetSettings =
    delta.budget_settings !== undefined
      ? delta.budget_settings
      : reset
        ? null
        : current.budgetSettings;

  return {
    local_schema_version: delta.schema_version ?? CLAIRFLUX_DELTA_SCHEMA_VERSION,
    accounts: [...accountMap.values()],
    transactions: sortedTransactions,
    notes: [...noteMap.values()],
    rules: sortedRules,
    ...(current.categories !== undefined || delta.categories !== undefined || reset
      ? { categories: sortedCategories }
      : {}),
    ...(current.ai_rule_suggestions !== undefined ||
    delta.ai_rule_suggestions !== undefined ||
    reset
      ? { ai_rule_suggestions: sortedSuggestions }
      : {}),
    ...(nextPendingAiReviewCount !== undefined
      ? { pending_ai_review_count: nextPendingAiReviewCount }
      : {}),
    ...(current.budgetConfigs !== undefined || delta.budget_configs !== undefined || reset
      ? { budgetConfigs: sortedBudgetConfigs }
      : {}),
    ...(current.budgetMonthlyOverrides !== undefined ||
    delta.budget_monthly_overrides !== undefined ||
    reset
      ? { budgetMonthlyOverrides: sortedBudgetOverrides }
      : {}),
    ...(nextBudgetSettings !== undefined ? { budgetSettings: nextBudgetSettings } : {}),
    ...(current.pendingAccountApprovals !== undefined ||
    delta.pending_account_approvals !== undefined ||
    reset
      ? { pendingAccountApprovals: sortedPendingApprovals }
      : {}),
    ...(current.recurringSeries !== undefined || delta.recurring_series !== undefined || reset
      ? { recurringSeries: sortedRecurringSeries }
      : {}),
    ...(current.balanceAnchors !== undefined || delta.balance_anchors !== undefined || reset
      ? { balanceAnchors: sortedBalanceAnchors }
      : {}),
    ...(nextLatestAiBrief !== undefined ? { latestAiBrief: nextLatestAiBrief } : {}),
    budgets: current.budgets,
    driveFiles,
    revision: delta.has_more ? delta.batch_end_revision : delta.latest_revision,
    syncedAt: delta.server_time,
  };
}

// ============================================================================
// Flush Outbox (`POST /api/sync/delta` with idempotent `client_mutation_id`)
// ============================================================================

interface ApiOutboxMutationWire {
  readonly client_mutation_id: string;
  readonly kind: 'upsert_note' | 'set_category' | 'set_internal_transfer';
  readonly transaction_id: string;
  readonly note?: string | null;
  readonly category?: string;
  readonly is_internal_transfer?: boolean;
  readonly client_updated_at: string;
}

function serializeOutboxBatch(batch: readonly OutboxMutation[]): {
  readonly wireMutations: readonly ApiOutboxMutationWire[];
  readonly wireToParentId: ReadonlyMap<string, string>;
  readonly parentExpectedCount: ReadonlyMap<string, number>;
} {
  const wireMutations: ApiOutboxMutationWire[] = [];
  const wireToParentId = new Map<string, string>();
  const parentExpectedCount = new Map<string, number>();

  for (const item of batch) {
    const timestamp = toIsoUtcTimestamp(item.createdAt);

    if (item.kind === 'upsert_note') {
      const trimmed = item.payload.content.trim();
      wireMutations.push({
        client_mutation_id: item.client_mutation_id,
        kind: 'upsert_note',
        transaction_id: item.transactionId,
        note: trimmed.length > 0 ? trimmed : null,
        client_updated_at: timestamp,
      });
      wireToParentId.set(item.client_mutation_id, item.client_mutation_id);
      parentExpectedCount.set(item.client_mutation_id, 1);
      continue;
    }

    const emitCategory = item.payload.categoryChanged ?? true;
    const emitTransfer = item.payload.transferOverrideChanged ?? false;

    if (emitCategory && emitTransfer) {
      wireMutations.push({
        client_mutation_id: item.client_mutation_id,
        kind: 'set_category',
        transaction_id: item.transactionId,
        category: item.payload.category,
        client_updated_at: timestamp,
      });
      wireToParentId.set(item.client_mutation_id, item.client_mutation_id);

      const secondaryId = deriveSecondaryMutationUuid(item.client_mutation_id);
      wireMutations.push({
        client_mutation_id: secondaryId,
        kind: 'set_internal_transfer',
        transaction_id: item.transactionId,
        is_internal_transfer: item.payload.isInternalTransfer,
        client_updated_at: timestamp,
      });
      wireToParentId.set(secondaryId, item.client_mutation_id);
      parentExpectedCount.set(item.client_mutation_id, 2);
      continue;
    }

    if (emitTransfer && !emitCategory) {
      wireMutations.push({
        client_mutation_id: item.client_mutation_id,
        kind: 'set_internal_transfer',
        transaction_id: item.transactionId,
        is_internal_transfer: item.payload.isInternalTransfer,
        client_updated_at: timestamp,
      });
      wireToParentId.set(item.client_mutation_id, item.client_mutation_id);
      parentExpectedCount.set(item.client_mutation_id, 1);
      continue;
    }

    wireMutations.push({
      client_mutation_id: item.client_mutation_id,
      kind: 'set_category',
      transaction_id: item.transactionId,
      category: item.payload.category,
      client_updated_at: timestamp,
    });
    wireToParentId.set(item.client_mutation_id, item.client_mutation_id);
    parentExpectedCount.set(item.client_mutation_id, 1);
  }

  return { wireMutations, wireToParentId, parentExpectedCount };
}

async function flushOutboxBatchInternal(
  store: OfflineStore,
  apiBaseUrl: string,
  fetcher: FetchLike,
  batch: readonly OutboxMutation[],
): Promise<
  | {
      readonly ok: true;
      readonly appliedCount: number;
      readonly duplicateCount: number;
      readonly rejectedCount: number;
      readonly latestRevision: number | null;
    }
  | {
      readonly ok: false;
      readonly message: string;
      readonly status?: number | undefined;
    }
> {
  const batchIds = batch.map((item) => item.client_mutation_id);
  await store.updateOutboxStatus(batchIds, 'syncing');

  const { wireMutations, wireToParentId, parentExpectedCount } = serializeOutboxBatch(batch);
  const url = buildApiEndpointUrl(apiBaseUrl, '/api/sync/delta');

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Clairflux-Client': 'web',
      },
      body: JSON.stringify({ mutations: wireMutations }),
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Erreur réseau lors du flush outbox.';
    await store.updateOutboxStatus(batchIds, 'pending', message);
    return { ok: false, message };
  }

  if (!response.ok) {
    const retryable =
      response.status === 401 || response.status === 429 || response.status >= 500;
    const message = `Échec synchronisation outbox (HTTP ${response.status}).`;

    // Poison-pill isolation: if a multi-item batch fails with 4xx, probe 1-by-1 so valid mutations commit
    if (!retryable && batch.length > 1) {
      await store.updateOutboxStatus(batchIds, 'pending');
      let appliedCount = 0;
      let duplicateCount = 0;
      let rejectedCount = 0;
      let latestRevision: number | null = null;
      for (const singleItem of batch) {
        const singleRes = await flushOutboxBatchInternal(store, apiBaseUrl, fetcher, [singleItem]);
        if (singleRes.ok) {
          appliedCount += singleRes.appliedCount;
          duplicateCount += singleRes.duplicateCount;
          rejectedCount += singleRes.rejectedCount;
          if (
            singleRes.latestRevision !== null &&
            (latestRevision === null || singleRes.latestRevision > latestRevision)
          ) {
            latestRevision = singleRes.latestRevision;
          }
        } else {
          rejectedCount += 1;
        }
      }
      return { ok: true, appliedCount, duplicateCount, rejectedCount, latestRevision };
    }

    await store.updateOutboxStatus(batchIds, retryable ? 'pending' : 'failed', message);
    return { ok: false, message, status: response.status };
  }

  let rawJson: unknown;
  try {
    rawJson = await response.json();
  } catch {
    const message = 'Réponse JSON invalide depuis POST /api/sync/delta.';
    await store.updateOutboxStatus(batchIds, 'pending', message);
    return { ok: false, message, status: response.status };
  }

  const parsed = PostSyncDeltaResponseSchema.safeParse(rawJson);
  if (!parsed.success) {
    const message = 'Acquittement POST /api/sync/delta invalide.';
    await store.updateOutboxStatus(batchIds, 'pending', message);
    return { ok: false, message, status: response.status };
  }

  let appliedCount = 0;
  let duplicateCount = 0;
  let rejectedCount = 0;

  const ackedWireByParent = new Map<string, number>();
  const rejectedParents = new Map<string, string>();

  for (const outcome of parsed.data.results) {
    const parentId = wireToParentId.get(outcome.client_mutation_id);
    if (parentId === undefined) {
      continue;
    }
    if (outcome.status === 'applied') {
      appliedCount += 1;
      ackedWireByParent.set(parentId, (ackedWireByParent.get(parentId) ?? 0) + 1);
    } else if (outcome.status === 'duplicate') {
      duplicateCount += 1;
      ackedWireByParent.set(parentId, (ackedWireByParent.get(parentId) ?? 0) + 1);
    } else {
      rejectedCount += 1;
      rejectedParents.set(
        parentId,
        outcome.message ?? outcome.reason ?? 'Mutation rejetée par le serveur.',
      );
    }
  }

  const acknowledgedParentIds: string[] = [];
  const unacknowledgedParentIds: string[] = [];

  for (const parentId of batchIds) {
    const rejectedMessage = rejectedParents.get(parentId);
    if (rejectedMessage !== undefined) {
      await store.updateOutboxStatus([parentId], 'failed', rejectedMessage);
      continue;
    }

    const expected = parentExpectedCount.get(parentId) ?? 1;
    const acked = ackedWireByParent.get(parentId) ?? 0;
    if (acked >= expected) {
      acknowledgedParentIds.push(parentId);
    } else {
      unacknowledgedParentIds.push(parentId);
    }
  }

  if (acknowledgedParentIds.length > 0) {
    await store.removeOutboxMutations(acknowledgedParentIds);
  }
  if (unacknowledgedParentIds.length > 0) {
    await store.updateOutboxStatus(
      unacknowledgedParentIds,
      'pending',
      'Acquittement serveur partiel — en attente de reprise.',
    );
  }

  return {
    ok: true,
    appliedCount,
    duplicateCount,
    rejectedCount,
    latestRevision: parsed.data.latest_revision ?? null,
  };
}

export async function flushOutbox(
  store: OfflineStore,
  apiBaseUrl: string,
  fetcher: FetchLike = defaultFetch,
): Promise<FlushOutboxResult> {
  const allMutations = await store.listOutbox();
  const batch = allMutations.filter((item) => item.status === 'pending');

  if (batch.length === 0) {
    return {
      ok: true,
      appliedCount: 0,
      duplicateCount: 0,
      rejectedCount: 0,
      remainingCount: allMutations.length,
      latestRevision: null,
    };
  }

  const result = await flushOutboxBatchInternal(store, apiBaseUrl, fetcher, batch);
  const remaining = await store.listOutbox();
  if (!result.ok) {
    return {
      ok: false,
      message: result.message,
      remainingCount: remaining.length,
      status: result.status,
    };
  }

  return {
    ok: true,
    appliedCount: result.appliedCount,
    duplicateCount: result.duplicateCount,
    rejectedCount: result.rejectedCount,
    remainingCount: remaining.length,
    latestRevision: result.latestRevision,
  };
}

// ============================================================================
// Drive/Gemini Offline Guard
// ============================================================================

export function canTriggerDriveSync(isOnline: boolean): DriveSyncGuardResult {
  if (!isOnline) {
    return {
      allowed: false,
      reason: DRIVE_SYNC_OFFLINE_MESSAGE,
    };
  }
  return { allowed: true };
}

// ============================================================================
// Pure Retroactive Rule Engine (Respects is_manual_category & transfer locks)
// ============================================================================

const NESTED_QUANTIFIER_PATTERN =
  /(?:\([^)]*[+*][^)]*\)\s*[+*?{])|(?:[+*]\s*[+*?])/u;

export function isSafeRegexPattern(pattern: string): boolean {
  const trimmed = pattern.trim();
  if (trimmed.length === 0 || trimmed.length > 120) {
    return false;
  }
  return !NESTED_QUANTIFIER_PATTERN.test(trimmed);
}

interface CompiledRuleEntry {
  readonly rule: CategorizationRule;
  readonly upperPattern: string;
  readonly regex: RegExp | null;
}

function compileRuleEntry(rule: CategorizationRule): CompiledRuleEntry | null {
  const pattern = rule.pattern.trim();
  if (pattern.length === 0) {
    return null;
  }
  if (rule.match_mode === 'regex') {
    if (!isSafeRegexPattern(pattern)) {
      return null;
    }
    try {
      return { rule, upperPattern: '', regex: new RegExp(pattern, 'i') };
    } catch {
      return null;
    }
  }
  return { rule, upperPattern: pattern.toUpperCase(), regex: null };
}

function matchesCompiledRule(entry: CompiledRuleEntry, tx: Transaction): boolean {
  const { rule } = entry;
  if (rule.bank_filter !== null && rule.bank_filter !== tx.bank) {
    return false;
  }
  if (rule.account_id_filter !== null && rule.account_id_filter !== tx.account_id) {
    return false;
  }
  if (rule.account_type_filter !== null && rule.account_type_filter !== tx.account_type) {
    return false;
  }

  const candidates = [tx.raw_label, tx.clean_label];
  switch (rule.match_mode) {
    case 'contains':
      return candidates.some((label) => label.toUpperCase().includes(entry.upperPattern));
    case 'starts_with':
      return candidates.some((label) => label.toUpperCase().startsWith(entry.upperPattern));
    case 'exact':
      return candidates.some((label) => label.toUpperCase() === entry.upperPattern);
    case 'regex':
      return entry.regex !== null && candidates.some((label) => entry.regex!.test(label));
  }
}

export interface ReapplyRulesResult {
  readonly transactions: readonly Transaction[];
  readonly updatedCount: number;
  readonly skippedManualCount: number;
}

export function reapplyRulesOnTransactions(
  transactions: readonly Transaction[],
  rules: readonly CategorizationRule[],
): ReapplyRulesResult {
  const compiledSortedRules = [...rules]
    .filter((rule) => rule.is_active)
    .sort((left, right) => {
      if (left.priority !== right.priority) {
        return left.priority - right.priority;
      }
      return left.id.localeCompare(right.id);
    })
    .map(compileRuleEntry)
    .filter((entry): entry is CompiledRuleEntry => entry !== null);

  let updatedCount = 0;
  let skippedManualCount = 0;

  const nextTransactions = transactions.map((tx): Transaction => {
    if (
      tx.is_manual_category ||
      tx.is_manual_transfer_override ||
      tx.transfer_group_id !== null
    ) {
      skippedManualCount += 1;
      return tx;
    }

    const matchedEntry = compiledSortedRules.find((entry) => matchesCompiledRule(entry, tx));
    const matchedRule = matchedEntry?.rule;
    if (matchedRule !== undefined) {
      const changed =
        tx.category !== matchedRule.target_category ||
        tx.matched_rule_id !== matchedRule.id ||
        tx.is_internal_transfer !== matchedRule.mark_as_internal_transfer;

      if (!changed) {
        return tx;
      }

      updatedCount += 1;
      return {
        ...tx,
        category: matchedRule.target_category,
        matched_rule_id: matchedRule.id,
        is_internal_transfer: matchedRule.mark_as_internal_transfer,
      };
    }

    if (tx.matched_rule_id !== null) {
      updatedCount += 1;
      return {
        ...tx,
        category: 'Non catégorisé',
        matched_rule_id: null,
        is_internal_transfer: false,
      };
    }

    return tx;
  });

  return {
    transactions: nextTransactions,
    updatedCount,
    skippedManualCount,
  };
}

// ============================================================================
// Capacitor Android Bridge (Feature-Detected, Zero Mandatory @capacitor/* Dep)
// ============================================================================

interface CapacitorPluginHandle {
  readonly remove: () => Promise<void> | void;
}

interface CapacitorNetworkPlugin {
  readonly getStatus?: () => Promise<{ readonly connected: boolean }>;
  readonly addListener?: (
    eventName: 'networkStatusChange',
    listener: (status: { readonly connected: boolean }) => void,
  ) => Promise<CapacitorPluginHandle> | CapacitorPluginHandle;
}

interface CapacitorAppPlugin {
  readonly addListener?: (
    eventName: 'backButton',
    listener: () => void,
  ) => Promise<CapacitorPluginHandle> | CapacitorPluginHandle;
}

interface CapacitorHapticsPlugin {
  readonly impact?: (options: { readonly style: 'LIGHT' | 'MEDIUM' | 'HEAVY' }) => Promise<void>;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function getCapacitorPlugins(): {
  readonly network: CapacitorNetworkPlugin | null;
  readonly app: CapacitorAppPlugin | null;
  readonly haptics: CapacitorHapticsPlugin | null;
} {
  if (typeof globalThis === 'undefined') {
    return { network: null, app: null, haptics: null };
  }
  const capacitor: unknown = Reflect.get(globalThis, 'Capacitor');
  if (!isObjectRecord(capacitor)) {
    return { network: null, app: null, haptics: null };
  }
  const plugins: unknown = Reflect.get(capacitor, 'Plugins');
  if (!isObjectRecord(plugins)) {
    return { network: null, app: null, haptics: null };
  }

  const rawNetwork = Reflect.get(plugins, 'Network');
  const rawApp = Reflect.get(plugins, 'App');
  const rawHaptics = Reflect.get(plugins, 'Haptics');

  return {
    network: isObjectRecord(rawNetwork) ? (rawNetwork as CapacitorNetworkPlugin) : null,
    app: isObjectRecord(rawApp) ? (rawApp as CapacitorAppPlugin) : null,
    haptics: isObjectRecord(rawHaptics) ? (rawHaptics as CapacitorHapticsPlugin) : null,
  };
}

function closeActiveDialogIfPresent(): boolean {
  if (typeof document === 'undefined') {
    return false;
  }
  const openPopover = document.querySelector('[popover]:popover-open');
  if (
    openPopover !== null &&
    'hidePopover' in openPopover &&
    typeof openPopover.hidePopover === 'function'
  ) {
    openPopover.hidePopover();
    return true;
  }
  const activeDialog = document.querySelector('dialog[open]');
  if (activeDialog === null) {
    return false;
  }
  if ('close' in activeDialog && typeof activeDialog.close === 'function') {
    activeDialog.close();
    return true;
  }
  return false;
}

export function setupAndroidBridge(callbacks: AndroidBridgeCallbacks): AndroidBridgeHandle {
  const cleanups: Array<() => void> = [];
  let disposed = false;

  const { network, app, haptics } = getCapacitorPlugins();

  const registerHandle = (
    maybeHandlePromise: Promise<CapacitorPluginHandle> | CapacitorPluginHandle | undefined,
  ): void => {
    if (maybeHandlePromise === undefined) {
      return;
    }
    void Promise.resolve(maybeHandlePromise)
      .then((handle) => {
        if (disposed) {
          void handle.remove();
          return;
        }
        cleanups.push(() => {
          void handle.remove();
        });
      })
      .catch(() => undefined);
  };

  if (typeof window !== 'undefined') {
    const handleOnline = (): void => {
      callbacks.onOnlineStatusChange(true);
    };
    const handleOffline = (): void => {
      callbacks.onOnlineStatusChange(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    cleanups.push(() => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    });
  }

  if (network !== null) {
    if (typeof network.getStatus === 'function') {
      void network
        .getStatus()
        .then((status) => {
          if (!disposed) {
            callbacks.onOnlineStatusChange(status.connected);
          }
        })
        .catch(() => undefined);
    }
    if (typeof network.addListener === 'function') {
      registerHandle(
        network.addListener('networkStatusChange', (status) => {
          callbacks.onOnlineStatusChange(status.connected);
        }),
      );
    }
  }

  if (app !== null && typeof app.addListener === 'function') {
    registerHandle(
      app.addListener('backButton', () => {
        const closedDialog = closeActiveDialogIfPresent();
        if (!closedDialog) {
          callbacks.onBackButtonWithoutDialog?.();
        }
      }),
    );
  }

  return {
    async triggerLightHaptic(): Promise<void> {
      if (haptics !== null && typeof haptics.impact === 'function') {
        try {
          await haptics.impact({ style: 'LIGHT' });
        } catch {
          // Ignore haptic failures on unsupported devices
        }
      }
    },

    dispose(): void {
      disposed = true;
      for (const cleanup of cleanups) {
        cleanup();
      }
      cleanups.length = 0;
    },
  };
}
