import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { serve, type ServerType } from '@hono/node-server';
import { z } from 'zod';
import {
  ALLOWED_DRIVE_FOLDERS,
  AiCategorizationRunSchema,
  AiMonthlyBriefSummarySchema,
  AiReviewItemSchema,
  AiRuleSuggestionSchema,
  ArchiveStatusSchema,
  BudgetMonthSchema,
  BudgetScopeSchema,
  CLAIRFLUX_BUILD_VERSION,
  CLAIRFLUX_DELTA_SCHEMA_VERSION,
  DEFAULT_GEMINI_4_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  GEMINI_MODEL_SETTING_KEY,
  INTERNAL_TRANSFER_SUBCATEGORY_ID,
  TRANSFERS_ROOT_CATEGORY_ID,
  UNCATEGORIZED_CATEGORY_ID,
  UpdateGeminiModelSettingsBodySchema,
  parseStoredGeminiModelSettings,
  addMonthsToBudgetMonth,
  computeBudgetPlanForMonth,
  computeBudgetYearPlan,
  computeCashflowAndSankey,
  computeCategoryAnalytics,
  computeForecast,
  computeRecurringCalendarForMonth,
  computeTopMerchants,
  convertToEurCents,
  detectCandidateTransferPairs,
  extractMerchantPatternForRule,
  getBankForDriveFolder,
  isProtectedSystemCategory,
  normalizeMerchantKey,
  parseAccountId,
  parseAiMonthlyBriefId,
  parseBalanceAnchorId,
  parseCategoryId,
  parseDriveFileId,
  parseRecurringSeriesId,
  parseRuleId,
  parseTransactionId,
  reconcileAndDetectRecurringSeries,
  slugifyCategoryName,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  validateCategoryParentDepth,
  type Account,
  type AccountId,
  type AiCategorizationRun,
  type AiMonthlyBrief,
  type AiReviewItem,
  type AiRuleSuggestion,
  type BalanceAnchor,
  type BalanceAnchorId,
  type Bank,
  type BudgetConfig,
  type BudgetMonthlyOverride,
  type BudgetScope,
  type Category,
  type CategoryId,
  type Currency,
  type DeltaSyncResponse,
  type DetectedTransferPair,
  type GeminiKeyStatus,
  type GeminiModelSettings,
  type PendingAccountApproval,
  type PendingAccountApprovalStatus,
  type RecurringSeries,
  type RecurringStatus,
  type RuleId,
  type SyncRevision,
  type TransactionId,
  type UpdateGeminiModelSettingsBody,
} from '@clairflux/shared';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { createApp, type AppDependencies } from './app.js';
import { EnvValidationError, parseApiEnv, type ApiEnv } from './config/env.js';
import { encryptSecret, maskApiKey } from './config/secret-crypto.js';
import { createNeonClients, type NeonClients } from './db/client.js';
import { consolidateRevolutAccountsInTx } from './db/consolidate-revolut.js';
import {
  ensureAppSecretsSchema,
  ensureAppSettingsSchema,
  ensureBalanceAnchorsSchema,
  ensureDriveArchivesSchema,
  ensureGovernanceAndBudgetSettingsSchema,
  ensureLot1CategoriesSchemaAndSeed,
  ensureLot2AiSchema,
  ensureLot3BudgetMonarchSchema,
  ensureLot4AnalyticsRecurringSchema,
} from './db/ensure-v2-schema.js';
import { mergeAccountsInTx } from './db/merge-accounts.js';
import {
  accountAliases,
  accountBalanceAnchors,
  accounts,
  aiCategorizationRuns,
  aiMonthlyBriefs,
  aiRuleSuggestions,
  appSecrets,
  appSettings,
  appliedClientMutations,
  budgetConfigs,
  budgetLimits,
  budgetMonthlyOverrides,
  budgetSettings,
  categories,
  categorizationRules,
  driveFiles,
  driveSyncRuns,
  fxRates,
  pdfIngestionCheckpoints,
  pendingAccountApprovals,
  recurringSeries,
  revokedSessions,
  syncMeta,
  transactionNotes,
  transactions,
} from './db/schema.js';
import {
  ApkStatusSchema,
  computeAnalyticsOverview,
  computeBudgetAlert,
  computeRuleReapplication,
  isSafeRegexPattern,
  type AiBackfillDispatcher,
  type AiCategorizationRepository,
  type AiMonthlyBriefAggregatesInput,
  type AiMonthlyBriefDispatcher,
  type AnalyticsAccountInput,
  type AnalyticsMonarchRepository,
  type AnalyticsTransactionInput,
  type ApkArtifactRepository,
  type ApkStatus,
  type BalanceAnchorsRepository,
  type BudgetItem,
  type BudgetMonarchRepository,
  type CategoriesRepository,
  type CategoryView,
  type DeltaMutationRepository,
  type OutboxMutation,
  type OutboxMutationOutcome,
  type PatchTransactionResult,
  type PostSyncDeltaResponse,
  type PutBudgetInput,
  type RuleEvalRule,
  type RuleEvalTransaction,
  type RuleView,
  type SessionRepository,
  type SettingsService,
  type TransactionDetail,
  type TransactionPatchInput,
  type TransferDecisionDispatcher,
  type TransferDecisionItem,
  type TransferReconciliationRepository,
} from './routes/contracts.js';

const DEFAULT_USD_TO_EUR_MICRO = 924_500;

const InternalWorkerTokenEnvSchema = z.object({
  INTERNAL_WORKER_TOKEN: z
    .string({ required_error: 'INTERNAL_WORKER_TOKEN est requis.' })
    .trim()
    .min(16, 'INTERNAL_WORKER_TOKEN doit contenir au moins 16 caractères.'),
});

export function parseInternalWorkerToken(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const parsed = InternalWorkerTokenEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join('.') : 'INTERNAL_WORKER_TOKEN',
      message: issue.message,
    }));
    throw new EnvValidationError(issues);
  }
  return parsed.data.INTERNAL_WORKER_TOKEN;
}

const MaxRevRowSchema = z.object({
  max_rev: z.union([z.number(), z.string()]).transform((value) => Number(value)),
});

const NextRevRowSchema = z.object({
  next_rev: z.union([z.number(), z.string()]).transform((value) => Number(value)),
});

async function fetchLatestUsdToEurMicro(clients: NeonClients): Promise<number> {
  const rows = await clients.httpDb
    .select({ rateMicro: fxRates.rateMicro })
    .from(fxRates)
    .where(and(eq(fxRates.baseCurrency, 'USD'), eq(fxRates.quoteCurrency, 'EUR')))
    .orderBy(desc(fxRates.rateDate))
    .limit(1);

  return rows[0]?.rateMicro ?? DEFAULT_USD_TO_EUR_MICRO;
}

async function fetchLatestSyncRevision(clients: NeonClients): Promise<SyncRevision> {
  const rows = await clients.httpDb.execute(
    sql`SELECT GREATEST(
      COALESCE((SELECT MAX(revision) FROM accounts), 0),
      COALESCE((SELECT MAX(revision) FROM categories), 0),
      COALESCE((SELECT MAX(revision) FROM transactions), 0),
      COALESCE((SELECT MAX(revision) FROM transaction_notes), 0),
      COALESCE((SELECT MAX(revision) FROM categorization_rules), 0),
      COALESCE((SELECT MAX(revision) FROM ai_rule_suggestions), 0),
      COALESCE((SELECT MAX(revision) FROM budget_limits), 0),
      COALESCE((SELECT MAX(revision) FROM budget_configs), 0),
      COALESCE((SELECT MAX(revision) FROM budget_monthly_overrides), 0),
      COALESCE((SELECT MAX(revision) FROM recurring_series), 0),
      COALESCE((SELECT MAX(revision) FROM ai_monthly_briefs), 0),
      COALESCE((SELECT MAX(revision) FROM account_balance_anchors), 0),
      COALESCE((SELECT MAX(revision) FROM budget_settings), 0),
      COALESCE((SELECT MAX(revision) FROM pending_account_approvals), 0),
      COALESCE((SELECT MAX(revision) FROM drive_files), 0),
      COALESCE((SELECT MAX(revision) FROM drive_sync_runs), 0)
    )::bigint AS max_rev`,
  );
  const parsed = MaxRevRowSchema.safeParse(rows.rows[0]);
  const rawRev = parsed.success ? parsed.data.max_rev : 0;
  return toSyncRevision(Number.isSafeInteger(rawRev) && rawRev >= 0 ? rawRev : 0);
}

async function fetchLatestAnalyticsDataRevision(clients: NeonClients): Promise<SyncRevision> {
  const rows = await clients.httpDb.execute(
    sql`SELECT GREATEST(
      COALESCE((SELECT MAX(revision) FROM accounts), 0),
      COALESCE((SELECT MAX(revision) FROM categories), 0),
      COALESCE((SELECT MAX(revision) FROM transactions), 0),
      COALESCE((SELECT MAX(revision) FROM transaction_notes), 0),
      COALESCE((SELECT MAX(revision) FROM categorization_rules), 0),
      COALESCE((SELECT MAX(revision) FROM ai_rule_suggestions), 0),
      COALESCE((SELECT MAX(revision) FROM budget_limits), 0),
      COALESCE((SELECT MAX(revision) FROM budget_configs), 0),
      COALESCE((SELECT MAX(revision) FROM budget_monthly_overrides), 0),
      COALESCE((SELECT MAX(revision) FROM budget_settings), 0),
      COALESCE((SELECT MAX(revision) FROM recurring_series), 0),
      COALESCE((SELECT MAX(revision) FROM account_balance_anchors), 0)
    )::bigint AS max_rev`,
  );
  const parsed = MaxRevRowSchema.safeParse(rows.rows[0]);
  const rawRev = parsed.success ? parsed.data.max_rev : 0;
  return toSyncRevision(Number.isSafeInteger(rawRev) && rawRev >= 0 ? rawRev : 0);
}

type NeonTx = Parameters<Parameters<NeonClients['poolDb']['transaction']>[0]>[0];

async function allocateNextRevision(tx: NeonTx): Promise<SyncRevision> {
  const result = await tx.execute(sql`SELECT nextval('sync_revision_seq')::bigint AS next_rev`);
  const parsed = NextRevRowSchema.safeParse(result.rows[0]);
  const rev = parsed.success ? parsed.data.next_rev : 1;
  return toSyncRevision(Number.isSafeInteger(rev) && rev >= 0 ? rev : 1);
}

// ============================================================================
// Outbox Idempotency (Canonical Payload SHA-256 + SQL Persistence)
// ============================================================================

export interface AppliedClientMutationRecord {
  readonly clientMutationId: string;
  readonly payloadHash: string;
  readonly appliedAt: Date;
  readonly resultStatus: string;
  readonly resultRevision: number;
}

export interface OutboxMutationPersistence {
  findAppliedMutation(clientMutationId: string): Promise<AppliedClientMutationRecord | null>;
  applyAndRecordMutation(params: {
    readonly mutation: OutboxMutation;
    readonly payloadHash: string;
  }): Promise<
    | { readonly kind: 'applied'; readonly revision: SyncRevision }
    | { readonly kind: 'duplicate'; readonly revision: SyncRevision }
    | { readonly kind: 'not_found' }
    | { readonly kind: 'conflict' }
  >;
  getLatestRevision(): Promise<SyncRevision>;
}

export function computeCanonicalMutationPayloadHash(mutation: OutboxMutation): string {
  const canonicalPayload = (() => {
    switch (mutation.kind) {
      case 'upsert_note':
        return {
          kind: mutation.kind,
          transaction_id: mutation.transaction_id,
          note: mutation.note,
        };
      case 'set_category':
        return {
          kind: mutation.kind,
          transaction_id: mutation.transaction_id,
          category: mutation.category,
          ...(mutation.category_id !== undefined ? { category_id: mutation.category_id } : {}),
          ...(mutation.subcategory_id !== undefined
            ? { subcategory_id: mutation.subcategory_id }
            : {}),
        };
      case 'set_internal_transfer':
        return {
          kind: mutation.kind,
          transaction_id: mutation.transaction_id,
          is_internal_transfer: mutation.is_internal_transfer,
        };
    }
  })();

  return createHash('sha256')
    .update(JSON.stringify(canonicalPayload), 'utf8')
    .digest('hex');
}

export function createIdempotentDeltaMutationRepository(
  persistence: OutboxMutationPersistence,
): DeltaMutationRepository {
  return {
    async applyOutboxBatch(mutations): Promise<PostSyncDeltaResponse> {
      const results: OutboxMutationOutcome[] = [];
      let latestRev = await persistence.getLatestRevision();

      for (const mutation of mutations) {
        const payloadHash = computeCanonicalMutationPayloadHash(mutation);
        const existing = await persistence.findAppliedMutation(mutation.client_mutation_id);
        if (existing !== null) {
          if (existing.payloadHash !== payloadHash) {
            results.push({
              client_mutation_id: mutation.client_mutation_id,
              status: 'rejected',
              reason: 'CONFLICT',
              message: 'client_mutation_id déjà enregistré avec un payload différent.',
            });
            continue;
          }
          const existingRev = toSyncRevision(existing.resultRevision);
          latestRev = toSyncRevision(Math.max(latestRev, existingRev));
          results.push({
            client_mutation_id: mutation.client_mutation_id,
            status: 'duplicate',
            revision: existingRev,
          });
          continue;
        }

        const applied = await persistence.applyAndRecordMutation({ mutation, payloadHash });
        switch (applied.kind) {
          case 'applied':
            latestRev = toSyncRevision(Math.max(latestRev, applied.revision));
            results.push({
              client_mutation_id: mutation.client_mutation_id,
              status: 'applied',
              revision: applied.revision,
            });
            break;
          case 'duplicate':
            latestRev = toSyncRevision(Math.max(latestRev, applied.revision));
            results.push({
              client_mutation_id: mutation.client_mutation_id,
              status: 'duplicate',
              revision: applied.revision,
            });
            break;
          case 'not_found':
            results.push({
              client_mutation_id: mutation.client_mutation_id,
              status: 'rejected',
              reason: 'RESOURCE_NOT_FOUND',
              message: 'Transaction introuvable.',
            });
            break;
          case 'conflict':
            results.push({
              client_mutation_id: mutation.client_mutation_id,
              status: 'rejected',
              reason: 'CONFLICT',
              message: 'client_mutation_id déjà enregistré avec un payload différent.',
            });
            break;
        }
      }

      return {
        results,
        latest_revision: latestRev,
      };
    },
  };
}

// ============================================================================
// Filesystem Android APK Artifact Repository
// ============================================================================

const DEFAULT_APK_PATH = '/shared-apk/clairflux-release.apk';
const DEFAULT_APK_VERSION = CLAIRFLUX_BUILD_VERSION;
const APK_DOWNLOAD_FILENAME = 'clairflux-release.apk';

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolveHash, rejectHash) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('end', () => {
      resolveHash(hash.digest('hex'));
    });
    stream.on('error', rejectHash);
  });
}

async function resolveApkSha256(apkPath: string): Promise<string> {
  try {
    const sidecarRaw = await readFile(`${apkPath}.sha256`, 'utf8');
    const match = /^([a-f0-9]{64})(?:\s|$)/i.exec(sidecarRaw.trim());
    if (match !== null && match[1] !== undefined) {
      return match[1].toLowerCase();
    }
  } catch {
    // Sidecar missing or unreadable: fall back to streaming SHA-256 of the APK file
  }
  return computeFileSha256(apkPath);
}

export function createFilesystemApkRepository(
  apkPath: string = process.env['APK_OUTPUT_PATH']?.trim() || DEFAULT_APK_PATH,
  version: string = process.env['CLAIRFLUX_APP_VERSION']?.trim() || DEFAULT_APK_VERSION,
): ApkArtifactRepository {
  const unavailableStatus = (): ApkStatus => ({
    available: false,
    version,
    sizeBytes: null,
    sha256: null,
    builtAt: null,
  });

  return {
    async getStatus(): Promise<ApkStatus> {
      try {
        const fileStat = await stat(apkPath);
        if (!fileStat.isFile()) {
          return unavailableStatus();
        }
        const sha256 = await resolveApkSha256(apkPath);
        return ApkStatusSchema.parse({
          available: true,
          version,
          sizeBytes: fileStat.size,
          sha256,
          builtAt: fileStat.mtime.toISOString(),
        });
      } catch {
        return unavailableStatus();
      }
    },

    async readBinary() {
      try {
        const fileStat = await stat(apkPath);
        if (!fileStat.isFile()) {
          return null;
        }
        const buf = await readFile(apkPath);
        return {
          bytes: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
          sizeBytes: buf.byteLength,
          filename: APK_DOWNLOAD_FILENAME,
        };
      } catch {
        return null;
      }
    },

    async openStream() {
      try {
        const fileStat = await stat(apkPath);
        if (!fileStat.isFile()) {
          return null;
        }
        const nodeStream = createReadStream(apkPath);
        const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
        return {
          stream: webStream,
          sizeBytes: fileStat.size,
          filename: APK_DOWNLOAD_FILENAME,
        };
      } catch {
        return null;
      }
    },
  };
}

function mapAccountRow(row: typeof accounts.$inferSelect, usdRateMicro: number): Account {
  const nativeBalance = toCents(row.currentBalanceCents);
  const eurBalance =
    row.currency === 'EUR'
      ? nativeBalance
      : convertToEurCents(nativeBalance, toFxRateMicro(usdRateMicro));

  return {
    id: parseAccountId(row.id),
    bank: row.bank,
    account_type: row.accountType,
    nickname: row.nickname,
    external_ref_masked: row.externalRefMasked,
    currency: row.currency,
    current_balance_cents: nativeBalance,
    current_balance_eur_cents: eurBalance,
    balance_updated_at: row.balanceUpdatedAt !== null ? row.balanceUpdatedAt.toISOString() : null,
    revision: toSyncRevision(row.revision),
    updated_at: row.updatedAt.toISOString(),
  };
}

function mapPendingApprovalRow(
  row: typeof pendingAccountApprovals.$inferSelect,
  driveFileName: string,
): PendingAccountApproval {
  const status: PendingAccountApprovalStatus =
    row.status === 'approved_new' ||
    row.status === 'merged_existing' ||
    row.status === 'rejected'
      ? row.status
      : 'pending';

  return {
    id: row.id,
    bank: row.bank,
    external_ref_masked: row.externalRefMasked,
    currency: row.currency,
    detected_name: row.detectedName,
    account_type: row.accountType,
    closing_balance_cents: toCents(row.closingBalanceCents),
    statement_period_start: row.statementPeriodStart,
    statement_period_end: row.statementPeriodEnd,
    drive_file_record_id: row.driveFileRecordId,
    drive_file_name: driveFileName,
    checkpoint_id: row.checkpointId,
    transaction_count: row.transactionCount,
    sample_transactions: row.sampleTransactionsJson.slice(0, 3),
    status,
    resolved_account_id:
      row.resolvedAccountId !== null ? parseAccountId(row.resolvedAccountId) : null,
    revision: toSyncRevision(row.revision),
    created_at: row.createdAt.toISOString(),
    resolved_at: row.resolvedAt !== null ? row.resolvedAt.toISOString() : null,
  };
}

function mapBalanceAnchorRow(
  row: typeof accountBalanceAnchors.$inferSelect,
  usdRateMicro: number,
): BalanceAnchor {
  const nativeBalance = toCents(row.balanceCents);
  const eurBalance =
    row.currency === 'EUR'
      ? nativeBalance
      : convertToEurCents(nativeBalance, toFxRateMicro(usdRateMicro));

  return {
    id: parseBalanceAnchorId(row.id),
    account_id: row.accountId,
    anchor_date: row.anchorDate,
    balance_cents: nativeBalance,
    balance_eur_cents: eurBalance,
    currency: row.currency,
    note: row.note ?? null,
    revision: toSyncRevision(row.revision),
    updated_at: row.updatedAt.toISOString(),
  };
}

class ConcurrentMutationConflictError extends Error {
  public constructor() {
    super('Concurrent client_mutation_id conflict');
    this.name = 'ConcurrentMutationConflictError';
  }
}

export function createInMemorySessionRepository(): SessionRepository {
  const revokedJtis = new Set<string>();
  let revokedBeforeEpochSeconds: number | null = null;

  return {
    async isSessionRevoked(jti: string, iat?: number): Promise<boolean> {
      if (revokedJtis.has(jti)) {
        return true;
      }
      if (
        revokedBeforeEpochSeconds !== null &&
        iat !== undefined &&
        iat <= revokedBeforeEpochSeconds
      ) {
        return true;
      }
      return false;
    },
    async revokeSession(jti: string): Promise<void> {
      revokedJtis.add(jti);
    },
    async revokeAllSessions(beforeEpochSeconds: number): Promise<void> {
      revokedBeforeEpochSeconds =
        revokedBeforeEpochSeconds === null
          ? beforeEpochSeconds
          : Math.max(revokedBeforeEpochSeconds, beforeEpochSeconds);
    },
  };
}

const REVOKED_ALL_SENTINEL_JTI = '__revoked_before__';
const REVOKED_SESSION_RETENTION_MS = 8 * 86_400_000;

export function createNeonSessionRepository(clients: NeonClients): SessionRepository {
  return {
    async isSessionRevoked(jti: string, iat?: number): Promise<boolean> {
      const rows = await clients.httpDb
        .select({ jti: revokedSessions.jti, expiresAt: revokedSessions.expiresAt })
        .from(revokedSessions)
        .where(
          or(
            eq(revokedSessions.jti, jti),
            eq(revokedSessions.jti, REVOKED_ALL_SENTINEL_JTI),
          ),
        );

      for (const row of rows) {
        if (row.jti === jti) {
          return true;
        }
        if (
          row.jti === REVOKED_ALL_SENTINEL_JTI &&
          iat !== undefined &&
          iat <= Math.floor(row.expiresAt.getTime() / 1000)
        ) {
          return true;
        }
      }
      return false;
    },
    async revokeSession(jti: string): Promise<void> {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + REVOKED_SESSION_RETENTION_MS);
      await clients.httpDb
        .insert(revokedSessions)
        .values({ jti, expiresAt, revokedAt: now })
        .onConflictDoNothing({ target: revokedSessions.jti });

      try {
        await clients.httpDb
          .delete(revokedSessions)
          .where(
            and(
              ne(revokedSessions.jti, REVOKED_ALL_SENTINEL_JTI),
              lt(revokedSessions.expiresAt, now),
            ),
          );
      } catch {
        // Non-critical housekeeping of expired JTIs
      }
    },
    async revokeAllSessions(beforeEpochSeconds: number): Promise<void> {
      const now = new Date();
      const cutoffDate = new Date(beforeEpochSeconds * 1000);
      await clients.httpDb
        .insert(revokedSessions)
        .values({
          jti: REVOKED_ALL_SENTINEL_JTI,
          expiresAt: cutoffDate,
          revokedAt: now,
        })
        .onConflictDoUpdate({
          target: revokedSessions.jti,
          set: {
            expiresAt: sql`GREATEST(${revokedSessions.expiresAt}, ${cutoffDate})`,
            revokedAt: now,
          },
        });
    },
  };
}

const WorkerActiveRunResponseSchema = z.object({
  active_run_id: z.string().uuid().nullable(),
});

const WorkerConflictResponseSchema = z.object({
  error: z
    .object({
      details: z
        .object({
          active_run_id: z.string().uuid().optional(),
        })
        .optional(),
    })
    .optional(),
});

const ORPHAN_RUN_GRACE_MS = 5_000;
const WORKER_UNREACHABLE_STALE_MS = 300_000;
const WORKER_CONTROL_TIMEOUT_MS = 3_000;

export interface DriveSyncRunStore {
  findActiveRunningRuns(): Promise<ReadonlyArray<{ readonly id: string; readonly startedAt: Date }>>;
  createRunningRun(): Promise<{ readonly id: string; readonly startedAt: Date } | null>;
  markRunFailed(runId: string, summary: string): Promise<void>;
}

export function createResilientDriveSyncService(options: {
  readonly store: DriveSyncRunStore;
  readonly syncWorkerUrl: string;
  readonly internalWorkerToken: string;
  readonly fetchFn?: typeof fetch | undefined;
  readonly now?: (() => Date) | undefined;
}): AppDependencies['driveSyncService'] {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const getNow = options.now ?? (() => new Date());

  async function probeWorkerActiveRunId(): Promise<
    { readonly ok: true; readonly activeRunId: string | null } | { readonly ok: false }
  > {
    try {
      const res = await fetchFn(`${options.syncWorkerUrl}/internal/runs/active`, {
        method: 'GET',
        headers: {
          'X-Internal-Worker-Token': options.internalWorkerToken,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(WORKER_CONTROL_TIMEOUT_MS),
      });
      if (!res.ok) {
        return { ok: false };
      }
      const parsed = WorkerActiveRunResponseSchema.safeParse(await res.json());
      if (!parsed.success) {
        return { ok: false };
      }
      return { ok: true, activeRunId: parsed.data.active_run_id };
    } catch {
      return { ok: false };
    }
  }

  return {
    async triggerManualSync() {
      const runningRows = await options.store.findActiveRunningRuns();
      const firstActive = runningRows[0];

      if (firstActive !== undefined) {
        const probe = await probeWorkerActiveRunId();
        const nowMs = getNow().getTime();

        if (probe.ok) {
          if (probe.activeRunId !== null) {
            return {
              ok: false,
              reason: 'already_running',
              activeRunId: probe.activeRunId,
            };
          }

          const stillInGrace = runningRows.find(
            (row) => nowMs - row.startedAt.getTime() < ORPHAN_RUN_GRACE_MS,
          );
          if (stillInGrace !== undefined) {
            return {
              ok: false,
              reason: 'already_running',
              activeRunId: stillInGrace.id,
            };
          }

          for (const orphan of runningRows) {
            await options.store.markRunFailed(
              orphan.id,
              'Synchronisation précédente interrompue (aucun traitement actif dans sync-worker).',
            );
          }
        } else if (nowMs - firstActive.startedAt.getTime() < WORKER_UNREACHABLE_STALE_MS) {
          return {
            ok: false,
            reason: 'already_running',
            activeRunId: firstActive.id,
          };
        } else {
          return {
            ok: false,
            reason: 'upstream_error',
            message:
              'Le service sync-worker est injoignable pour vérifier la synchronisation précédente.',
          };
        }
      }

      const createdRun = await options.store.createRunningRun();
      if (createdRun === null) {
        return {
          ok: false,
          reason: 'upstream_error',
          message: 'Impossible de créer le run de synchronisation Drive.',
        };
      }

      const safeMarkFailed = async (summary: string): Promise<void> => {
        try {
          await options.store.markRunFailed(createdRun.id, summary);
        } catch {
          // Best-effort cleanup so failed worker dispatch does not swallow the primary error
        }
      };

      try {
        const response = await fetchFn(`${options.syncWorkerUrl}/internal/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Internal-Worker-Token': options.internalWorkerToken,
          },
          body: JSON.stringify({ run_id: createdRun.id }),
          signal: AbortSignal.timeout(10_000),
        });

        if (response.status === 409) {
          let activeRunId = createdRun.id;
          try {
            const parsedConflict = WorkerConflictResponseSchema.safeParse(await response.json());
            if (parsedConflict.success && parsedConflict.data.error?.details?.active_run_id) {
              activeRunId = parsedConflict.data.error.details.active_run_id;
            }
          } catch {
            // Keep createdRun.id fallback
          }
          await safeMarkFailed('Synchronisation déjà active côté sync-worker (HTTP 409).');
          return {
            ok: false,
            reason: 'already_running',
            activeRunId,
          };
        }

        if (!response.ok) {
          const message = `Le sync-worker a répondu avec le statut HTTP ${response.status}.`;
          await safeMarkFailed(message);
          return {
            ok: false,
            reason: 'upstream_error',
            message,
          };
        }
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Erreur de communication avec sync-worker.';
        await safeMarkFailed(message);
        return {
          ok: false,
          reason: 'upstream_error',
          message,
        };
      }

      return {
        ok: true,
        run: {
          id: createdRun.id,
          status: 'running',
          trigger_mode: 'manual',
          allowed_folders: [
            { folder_id: ALLOWED_DRIVE_FOLDERS.boursobank, bank: 'boursobank' as Bank },
            { folder_id: ALLOWED_DRIVE_FOLDERS.revolut, bank: 'revolut' as Bank },
          ],
          started_at: createdRun.startedAt.toISOString(),
        },
      };
    },
  };
}

const WorkerAiBackfillAcceptedSchema = z.object({
  run_id: z.string().uuid(),
  status: z.literal('running'),
  accepted_at: z.string().datetime({ offset: true }),
});

const WorkerAiCancelResponseSchema = z.object({
  run_id: z.string().uuid(),
  status: z.enum(['cancelling', 'cancelled']),
  cancelled_at: z.string().datetime({ offset: true }),
});

export interface AiBackfillRunStore {
  findActiveRunningRuns(): Promise<ReadonlyArray<{ readonly id: string; readonly startedAt: Date }>>;
  markRunFailed(runId: string, summary: string): Promise<void>;
  markRunCancelled(runId: string): Promise<void>;
}

export function createHttpAiBackfillDispatcher(options: {
  readonly syncWorkerUrl: string;
  readonly internalWorkerToken: string;
  readonly store?: AiBackfillRunStore | undefined;
  readonly fetchFn?: typeof fetch | undefined;
  readonly now?: (() => Date) | undefined;
}): AiBackfillDispatcher {
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const getNow = options.now ?? (() => new Date());

  async function probeActiveWorkerAiRun(): Promise<
    { readonly ok: true; readonly activeRunId: string | null } | { readonly ok: false }
  > {
    try {
      const res = await fetchFn(`${options.syncWorkerUrl}/internal/ai/categorize/active`, {
        method: 'GET',
        headers: {
          'X-Internal-Worker-Token': options.internalWorkerToken,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(WORKER_CONTROL_TIMEOUT_MS),
      });
      if (!res.ok) {
        return { ok: false };
      }
      const parsed = WorkerActiveRunResponseSchema.safeParse(await res.json());
      if (!parsed.success) {
        return { ok: false };
      }
      return { ok: true, activeRunId: parsed.data.active_run_id };
    } catch {
      return { ok: false };
    }
  }

  return {
    async triggerBackfill(input) {
      if (options.store !== undefined) {
        const runningRows = await options.store.findActiveRunningRuns();
        const firstActive = runningRows[0];
        if (firstActive !== undefined) {
          const probe = await probeActiveWorkerAiRun();
          const nowMs = getNow().getTime();
          if (probe.ok) {
            if (probe.activeRunId !== null) {
              return {
                ok: false,
                reason: 'already_running',
                activeRunId: probe.activeRunId,
              };
            }
            const inGrace = runningRows.find(
              (row) => nowMs - row.startedAt.getTime() < ORPHAN_RUN_GRACE_MS,
            );
            if (inGrace !== undefined) {
              return {
                ok: false,
                reason: 'already_running',
                activeRunId: inGrace.id,
              };
            }
            for (const orphan of runningRows) {
              await options.store.markRunFailed(
                orphan.id,
                'Lot IA précédent interrompu (aucun traitement actif dans sync-worker).',
              );
            }
          } else if (nowMs - firstActive.startedAt.getTime() < WORKER_UNREACHABLE_STALE_MS) {
            return {
              ok: false,
              reason: 'already_running',
              activeRunId: firstActive.id,
            };
          } else {
            return {
              ok: false,
              reason: 'worker_unavailable',
              message: 'Le service sync-worker est injoignable pour lancer le rattrapage IA.',
            };
          }
        }
      }

      try {
        const response = await fetchFn(`${options.syncWorkerUrl}/internal/ai/categorize/backfill`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Internal-Worker-Token': options.internalWorkerToken,
          },
          body: JSON.stringify({
            triggerSource: 'manual_backfill',
            ...(input.limit !== undefined ? { limit: input.limit } : {}),
          }),
          signal: AbortSignal.timeout(WORKER_CONTROL_TIMEOUT_MS),
        });

        if (response.status === 409) {
          let activeRunId = '00000000-0000-4000-8000-000000000000';
          try {
            const parsedConflict = WorkerConflictResponseSchema.safeParse(await response.json());
            if (parsedConflict.success && parsedConflict.data.error?.details?.active_run_id) {
              activeRunId = parsedConflict.data.error.details.active_run_id;
            }
          } catch {
            // Keep fallback activeRunId
          }
          return { ok: false, reason: 'already_running', activeRunId };
        }

        if (!response.ok) {
          return {
            ok: false,
            reason: 'worker_unavailable',
            message: `Le sync-worker IA a répondu avec le statut HTTP ${response.status}.`,
          };
        }

        const parsedAccepted = WorkerAiBackfillAcceptedSchema.safeParse(await response.json());
        if (!parsedAccepted.success) {
          return {
            ok: false,
            reason: 'worker_unavailable',
            message: 'Réponse invalide du sync-worker lors du lancement IA.',
          };
        }

        return {
          ok: true,
          run_id: parsedAccepted.data.run_id,
          status: parsedAccepted.data.status,
          accepted_at: parsedAccepted.data.accepted_at,
        };
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Erreur de communication avec sync-worker IA.';
        return {
          ok: false,
          reason: 'worker_unavailable',
          message,
        };
      }
    },

    async cancelBackfill(input) {
      try {
        const response = await fetchFn(`${options.syncWorkerUrl}/internal/ai/categorize/cancel`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Internal-Worker-Token': options.internalWorkerToken,
          },
          body: JSON.stringify({
            ...(input.run_id !== undefined ? { run_id: input.run_id } : {}),
          }),
          signal: AbortSignal.timeout(WORKER_CONTROL_TIMEOUT_MS),
        });

        if (response.status === 409) {
          return {
            ok: false,
            reason: 'not_running',
            message: 'Aucun traitement de catégorisation IA actif à annuler.',
          };
        }

        if (response.ok) {
          const parsedCancel = WorkerAiCancelResponseSchema.safeParse(await response.json());
          if (parsedCancel.success) {
            return {
              ok: true,
              run_id: parsedCancel.data.run_id,
              status: parsedCancel.data.status,
              cancelled_at: parsedCancel.data.cancelled_at,
            };
          }
        }
      } catch {
        // Fallback to DB cancellation below if store has an active run
      }

      if (options.store !== undefined) {
        const activeRuns = await options.store.findActiveRunningRuns();
        const target =
          input.run_id !== undefined
            ? activeRuns.find((row) => row.id === input.run_id)
            : activeRuns[0];
        if (target !== undefined) {
          await options.store.markRunCancelled(target.id);
          return {
            ok: true,
            run_id: target.id,
            status: 'cancelled',
            cancelled_at: getNow().toISOString(),
          };
        }
      }

      return {
        ok: false,
        reason: 'worker_unavailable',
        message: 'Le service sync-worker est injoignable pour annuler le traitement IA.',
      };
    },
  };
}

const WorkerAiMonthlyBriefResponseSchema = z.object({
  summary: AiMonthlyBriefSummarySchema,
  model_used: z.string().trim().min(1).max(64),
});

const WorkerAiErrorResponseSchema = z.object({
  error: z
    .object({
      code: z.string().optional(),
      message: z.string().optional(),
    })
    .optional(),
});

const WORKER_BRIEF_TIMEOUT_MS = 30_000;

export function createHttpAiMonthlyBriefDispatcher(options: {
  readonly syncWorkerUrl: string;
  readonly internalWorkerToken: string;
  readonly fetchFn?: typeof fetch | undefined;
}): AiMonthlyBriefDispatcher {
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  return {
    async generateBrief(input: AiMonthlyBriefAggregatesInput) {
      try {
        const response = await fetchFn(`${options.syncWorkerUrl}/internal/ai/monthly-brief`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Internal-Token': options.internalWorkerToken,
            'X-Internal-Worker-Token': options.internalWorkerToken,
          },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(WORKER_BRIEF_TIMEOUT_MS),
        });

        if (!response.ok) {
          let errCode: string | undefined;
          let errMessage = `Le sync-worker IA a répondu avec le statut HTTP ${response.status}.`;
          try {
            const parsedErr = WorkerAiErrorResponseSchema.safeParse(await response.json());
            if (parsedErr.success) {
              errCode = parsedErr.data.error?.code;
              if (parsedErr.data.error?.message) {
                errMessage = parsedErr.data.error.message;
              }
            }
          } catch {
            // Keep default HTTP error message
          }
          if (errCode === 'UPSTREAM_GEMINI_ERROR' || response.status === 502 || response.status === 429) {
            return {
              ok: false,
              reason: 'upstream_gemini_error',
              message: errMessage,
            };
          }
          return {
            ok: false,
            reason: 'worker_unavailable',
            message: errMessage,
          };
        }

        const parsedBody = WorkerAiMonthlyBriefResponseSchema.safeParse(await response.json());
        if (!parsedBody.success) {
          return {
            ok: false,
            reason: 'upstream_gemini_error',
            message: 'Réponse JSON invalide reçue du service de bilan IA.',
          };
        }

        return {
          ok: true,
          summary: parsedBody.data.summary,
          model_used: parsedBody.data.model_used,
        };
      } catch (err) {
        return {
          ok: false,
          reason: 'worker_unavailable',
          message:
            err instanceof Error
              ? err.message
              : 'Impossible de contacter le sync-worker pour générer le bilan IA.',
        };
      }
    },
  };
}

const WorkerTransferDecisionsResponseSchema = z.object({
  decisions: z.array(
    z.object({
      pair_key: z.string().min(1),
      verdict: z.enum(['internal_transfer', 'external_operation']),
      confidence_bp: z.number().int().min(0).max(10000),
      reason: z.string().max(240),
      model: z.string().max(80),
    }),
  ),
});

const WORKER_TRANSFER_DECISIONS_TIMEOUT_MS = 20_000;

export function createHttpTransferDecisionDispatcher(options: {
  readonly syncWorkerUrl: string;
  readonly internalWorkerToken: string;
  readonly fetchFn?: typeof fetch | undefined;
}): TransferDecisionDispatcher {
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  return {
    async evaluatePairs(pairs: readonly DetectedTransferPair[]) {
      if (pairs.length === 0) {
        return { ok: true, decisions: [] };
      }

      const decisions: TransferDecisionItem[] = [];
      for (let i = 0; i < pairs.length; i += 50) {
        const chunk = pairs.slice(i, i + 50);
        try {
          const response = await fetchFn(
            `${options.syncWorkerUrl}/internal/ai/transfer-decisions`,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-Internal-Token': options.internalWorkerToken,
                'X-Internal-Worker-Token': options.internalWorkerToken,
              },
              body: JSON.stringify({ pairs: chunk }),
              signal: AbortSignal.timeout(WORKER_TRANSFER_DECISIONS_TIMEOUT_MS),
            },
          );

          if (!response.ok) {
            return {
              ok: false,
              message: `Le sync-worker a répondu HTTP ${response.status} sur /internal/ai/transfer-decisions.`,
            };
          }

          const parsed = WorkerTransferDecisionsResponseSchema.safeParse(await response.json());
          if (!parsed.success) {
            return {
              ok: false,
              message: 'Réponse JSON invalide reçue de /internal/ai/transfer-decisions.',
            };
          }
          decisions.push(...parsed.data.decisions);
        } catch (err) {
          return {
            ok: false,
            message:
              err instanceof Error
                ? err.message
                : 'Impossible de contacter sync-worker pour analyser les virements ambigus.',
          };
        }
      }

      return { ok: true, decisions };
    },
  };
}

function mapRecurringSeriesRow(row: typeof recurringSeries.$inferSelect): RecurringSeries {
  return {
    id: parseRecurringSeriesId(row.id),
    merchant_key: row.merchantKey,
    display_name: row.displayName,
    account_id: row.accountId,
    category_id: row.categoryId,
    cadence: row.cadence,
    source: row.source,
    direction: row.direction,
    expected_amount_cents: row.expectedAmountCents,
    currency: row.currency,
    tolerance_bp: row.toleranceBp,
    billing_day: row.billingDay,
    last_seen_date: row.lastSeenDate,
    next_expected_date: row.nextExpectedDate,
    previous_amount_cents: row.previousAmountCents,
    price_change_pct_bp: row.priceChangePctBp,
    status: row.status,
    cancelled_at: row.cancelledAt,
    notes: row.notes,
    revision: toSyncRevision(row.revision),
    updated_at: row.updatedAt.toISOString(),
    deleted_at: row.deletedAt !== null ? row.deletedAt.toISOString() : null,
  };
}

function mapAiMonthlyBriefRow(row: typeof aiMonthlyBriefs.$inferSelect): AiMonthlyBrief {
  return {
    id: parseAiMonthlyBriefId(row.id),
    month: BudgetMonthSchema.parse(row.month),
    scope_key: BudgetScopeSchema.parse(row.scopeKey),
    display_currency: row.displayCurrency,
    summary_json: row.summaryJson,
    model_used: row.modelUsed,
    data_revision: row.dataRevision,
    generated_at: row.generatedAt.toISOString(),
    revision: toSyncRevision(row.revision),
  };
}

function lastDayOfMonthIso(ym: string): string {
  const year = Number(ym.slice(0, 4));
  const month = Number(ym.slice(5, 7));
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${ym}-${String(lastDay).padStart(2, '0')}`;
}

export function createNeonAnalyticsRepository(clients: NeonClients): AnalyticsMonarchRepository {
  async function loadScopedInputs(options: {
    readonly scope?: string | undefined;
    readonly minDate?: string | undefined;
    readonly maxDate?: string | undefined;
    readonly includeLabels?: boolean | undefined;
  }) {
    const [catRows, accRows, usdRateMicro, latestRevision] = await Promise.all([
      clients.httpDb
        .select()
        .from(categories)
        .where(isNull(categories.deletedAt))
        .orderBy(asc(categories.sortOrder), asc(categories.name)),
      clients.httpDb.select().from(accounts).where(isNull(accounts.deletedAt)),
      fetchLatestUsdToEurMicro(clients),
      fetchLatestSyncRevision(clients),
    ]);

    const txConditions = [
      isNull(transactions.deletedAt),
      isNull(accounts.deletedAt),
      eq(transactions.isInternalTransfer, false),
    ];
    if (options.minDate !== undefined) {
      txConditions.push(gte(transactions.bookingDate, options.minDate));
    }
    if (options.maxDate !== undefined) {
      txConditions.push(lte(transactions.bookingDate, options.maxDate));
    }

    let skipTxQuery = false;
    const scope = options.scope;
    if (scope === 'usd_only') {
      txConditions.push(eq(transactions.currency, 'USD'));
    } else if (scope !== undefined && scope.startsWith('account:')) {
      txConditions.push(eq(transactions.accountId, scope.slice('account:'.length)));
    } else if (scope === 'bank:boursobank' || scope === 'bank:revolut') {
      const targetBank: Bank = scope === 'bank:boursobank' ? 'boursobank' : 'revolut';
      const matchingIds = accRows.filter((a) => a.bank === targetBank).map((a) => a.id);
      if (matchingIds.length === 0) {
        skipTxQuery = true;
      } else {
        txConditions.push(inArray(transactions.accountId, matchingIds));
      }
    }

    const baseTxSelect = {
      id: transactions.id,
      accountId: transactions.accountId,
      bank: accounts.bank,
      bookingDate: transactions.bookingDate,
      amountCents: transactions.amountCents,
      currency: transactions.currency,
      amountEurCents: transactions.amountEurCents,
      categoryId: transactions.categoryId,
      subcategoryId: transactions.subcategoryId,
      isInternalTransfer: transactions.isInternalTransfer,
      recurringSeriesId: transactions.recurringSeriesId,
    };

    const txRows = skipTxQuery
      ? []
      : options.includeLabels
        ? await clients.httpDb
            .select({
              ...baseTxSelect,
              rawLabel: transactions.rawLabel,
              cleanLabel: transactions.cleanLabel,
            })
            .from(transactions)
            .innerJoin(accounts, eq(transactions.accountId, accounts.id))
            .where(and(...txConditions))
        : await clients.httpDb
            .select(baseTxSelect)
            .from(transactions)
            .innerJoin(accounts, eq(transactions.accountId, accounts.id))
            .where(and(...txConditions))
            .then((rows) =>
              rows.map((r) => ({
                ...r,
                rawLabel: undefined as string | undefined,
                cleanLabel: undefined as string | undefined,
              })),
            );

    const categoryInputs = catRows.map((c) => ({
      id: c.id,
      parent_id: c.parentId,
      name: c.name,
      budget_group: c.budgetGroup,
      sort_order: c.sortOrder,
      color_token: c.colorToken,
      deleted_at: c.deletedAt,
    }));

    const accountInputs = accRows.map((a) => ({
      id: a.id,
      bank: a.bank,
      currency: a.currency,
    }));

    const txInputs = txRows.map((t) => ({
      id: t.id,
      account_id: t.accountId,
      bank: t.bank,
      booking_date: t.bookingDate,
      amount_cents: t.amountCents,
      currency: t.currency,
      amount_eur_cents: t.amountEurCents,
      category_id: t.categoryId,
      subcategory_id: t.subcategoryId,
      is_internal_transfer: t.isInternalTransfer,
      recurring_series_id: t.recurringSeriesId,
      ...(options.includeLabels && t.rawLabel !== undefined ? { raw_label: t.rawLabel } : {}),
      ...(options.includeLabels && t.cleanLabel !== undefined ? { clean_label: t.cleanLabel } : {}),
    }));

    return {
      accRows,
      usdRateMicro,
      latestRevision,
      categoryInputs,
      accountInputs,
      txInputs,
    };
  }

  function resolveDisplayCurrencyForScope(
    scope: string,
    accRows: ReadonlyArray<typeof accounts.$inferSelect>,
  ): 'EUR' | 'USD' {
    if (scope === 'usd_only') {
      return 'USD';
    }
    if (scope.startsWith('account:')) {
      const targetId = scope.slice('account:'.length);
      const match = accRows.find((a) => a.id === targetId);
      if (match?.currency === 'USD') {
        return 'USD';
      }
    }
    return 'EUR';
  }

  function toMerchantKeySafe(displayName: string): string {
    const normalized = normalizeMerchantKey(displayName);
    return normalized.length > 0
      ? normalized.slice(0, 160)
      : displayName.trim().toLowerCase().slice(0, 160);
  }

  return {
    async getCategoriesAnalytics(query) {
      const avgWindowStart = `${addMonthsToBudgetMonth(query.to.slice(0, 7), -3)}-01`;
      const minDate = query.from < avgWindowStart ? query.from : avgWindowStart;
      const loaded = await loadScopedInputs({
        scope: query.scope,
        minDate,
        maxDate: query.to,
      });
      return computeCategoryAnalytics({
        scope: query.scope,
        from: query.from,
        to: query.to,
        parent_category_id: query.parent_category_id,
        categories: loaded.categoryInputs,
        transactions: loaded.txInputs,
        accounts: loaded.accountInputs,
        data_revision: loaded.latestRevision,
      });
    },

    async getCashflow(query) {
      const windowStart = `${addMonthsToBudgetMonth(query.to.slice(0, 7), -(query.months - 1))}-01`;
      const minDate = query.from < windowStart ? query.from : windowStart;
      const loaded = await loadScopedInputs({
        scope: query.scope,
        minDate,
        maxDate: query.to,
      });
      return computeCashflowAndSankey({
        scope: query.scope,
        from: query.from,
        to: query.to,
        months: query.months,
        categories: loaded.categoryInputs,
        transactions: loaded.txInputs,
        accounts: loaded.accountInputs,
        data_revision: loaded.latestRevision,
      });
    },

    async getForecast(query) {
      const lookbackStart = `${addMonthsToBudgetMonth(query.reference_month, -2)}-01`;
      const lookbackEnd = lastDayOfMonthIso(query.reference_month);
      const [loaded, seriesRows] = await Promise.all([
        loadScopedInputs({
          scope: query.scope,
          minDate: lookbackStart,
          maxDate: lookbackEnd,
        }),
        clients.httpDb.select().from(recurringSeries).where(isNull(recurringSeries.deletedAt)),
      ]);

      const mappedAccounts = loaded.accRows.map((a) => mapAccountRow(a, loaded.usdRateMicro));
      let startingBalanceCents = 0;
      if (query.scope === 'usd_only') {
        startingBalanceCents = mappedAccounts
          .filter((a) => a.currency === 'USD')
          .reduce((sum, a) => sum + a.current_balance_cents, 0);
      } else if (query.scope.startsWith('account:')) {
        const targetId = query.scope.slice('account:'.length);
        const match = mappedAccounts.find((a) => a.id === targetId);
        if (match !== undefined) {
          startingBalanceCents =
            match.currency === 'USD' ? match.current_balance_cents : match.current_balance_eur_cents;
        }
      } else if (query.scope === 'bank:boursobank' || query.scope === 'bank:revolut') {
        const targetBank: Bank = query.scope === 'bank:boursobank' ? 'boursobank' : 'revolut';
        startingBalanceCents = mappedAccounts
          .filter((a) => a.bank === targetBank)
          .reduce((sum, a) => sum + a.current_balance_eur_cents, 0);
      } else {
        startingBalanceCents = mappedAccounts.reduce(
          (sum, a) => sum + a.current_balance_eur_cents,
          0,
        );
      }

      return computeForecast({
        scope: query.scope,
        horizon: query.horizon,
        reference_month: query.reference_month,
        starting_balance_cents: startingBalanceCents,
        categories: loaded.categoryInputs,
        transactions: loaded.txInputs,
        series: seriesRows.map(mapRecurringSeriesRow),
        accounts: loaded.accountInputs,
        usd_to_eur_micro: loaded.usdRateMicro,
        data_revision: loaded.latestRevision,
      });
    },

    async getTopMerchants(query) {
      const loaded = await loadScopedInputs({
        scope: query.scope,
        minDate: query.from,
        maxDate: query.to,
        includeLabels: true,
      });
      return computeTopMerchants({
        scope: query.scope,
        from: query.from,
        to: query.to,
        limit: query.limit,
        categories: loaded.categoryInputs,
        transactions: loaded.txInputs,
        accounts: loaded.accountInputs,
        data_revision: loaded.latestRevision,
      });
    },

    async getRecurringCalendar(query) {
      const monthStart = `${query.month}-01`;
      const monthEnd = lastDayOfMonthIso(query.month);
      const todayMonth = new Date().toISOString().slice(0, 7);
      const maxHorizonMonth = todayMonth > query.month ? todayMonth : query.month;
      const reconcileMinDate = `${addMonthsToBudgetMonth(query.month, -18)}-01`;
      const reconcileMaxDate = lastDayOfMonthIso(maxHorizonMonth);

      const [monthLoaded, unlinkedCandidateRows, seriesRows] = await Promise.all([
        loadScopedInputs({
          scope: query.scope,
          minDate: monthStart,
          maxDate: monthEnd,
          includeLabels: false,
        }),
        clients.httpDb
          .select({
            id: transactions.id,
            accountId: transactions.accountId,
            bank: accounts.bank,
            bookingDate: transactions.bookingDate,
            amountCents: transactions.amountCents,
            currency: transactions.currency,
            amountEurCents: transactions.amountEurCents,
            categoryId: transactions.categoryId,
            subcategoryId: transactions.subcategoryId,
            isInternalTransfer: transactions.isInternalTransfer,
            rawLabel: transactions.rawLabel,
            cleanLabel: transactions.cleanLabel,
            recurringSeriesId: transactions.recurringSeriesId,
          })
          .from(transactions)
          .innerJoin(accounts, eq(transactions.accountId, accounts.id))
          .where(
            and(
              isNull(transactions.deletedAt),
              isNull(accounts.deletedAt),
              eq(transactions.isInternalTransfer, false),
              isNull(transactions.recurringSeriesId),
              gte(transactions.bookingDate, reconcileMinDate),
              lte(transactions.bookingDate, reconcileMaxDate),
            ),
          ),
        clients.httpDb.select().from(recurringSeries).where(isNull(recurringSeries.deletedAt)),
      ]);

      const existingSeries = seriesRows.map(mapRecurringSeriesRow);
      let finalSeries = existingSeries;
      let finalMonthTxs = monthLoaded.txInputs;
      let finalRevision: number = monthLoaded.latestRevision;

      // Court-circuit complet si aucune transaction active non liée dans la fenêtre
      if (unlinkedCandidateRows.length > 0) {
        const candidateInputs = unlinkedCandidateRows.map((t) => ({
          id: t.id,
          account_id: t.accountId,
          bank: t.bank,
          booking_date: t.bookingDate,
          amount_cents: t.amountCents,
          currency: t.currency,
          amount_eur_cents: t.amountEurCents,
          category_id: t.categoryId,
          subcategory_id: t.subcategoryId,
          is_internal_transfer: t.isInternalTransfer,
          recurring_series_id: t.recurringSeriesId,
          raw_label: t.rawLabel,
          clean_label: t.cleanLabel,
        }));

        const reconciled = reconcileAndDetectRecurringSeries({
          existingSeries,
          transactions: candidateInputs,
        });

        if (
          reconciled.updated_series.length > 0 ||
          reconciled.created_series.length > 0 ||
          reconciled.transaction_links.length > 0
        ) {
          const now = new Date();
          const { committedRev, resolvedLinksByTxId } = await clients.poolDb.transaction(
            async (tx) => {
              const rev = await allocateNextRevision(tx);

              if (reconciled.updated_series.length > 0) {
                await Promise.all(
                  reconciled.updated_series.map((updated) =>
                    tx
                      .update(recurringSeries)
                      .set({
                        expectedAmountCents: updated.expected_amount_cents,
                        previousAmountCents: updated.previous_amount_cents,
                        priceChangePctBp: updated.price_change_pct_bp,
                        lastSeenDate: updated.last_seen_date,
                        nextExpectedDate: updated.next_expected_date,
                        status: updated.status,
                        revision: rev,
                        updatedAt: now,
                      })
                      .where(eq(recurringSeries.id, updated.id)),
                  ),
                );
              }

              const resolvedCreatedIdByTempId = new Map<string, string>();
              if (reconciled.created_series.length > 0) {
                const insertedRows = await tx
                  .insert(recurringSeries)
                  .values(
                    reconciled.created_series.map((created) => ({
                      id: created.id,
                      merchantKey: created.merchant_key,
                      displayName: created.display_name,
                      accountId: created.account_id,
                      categoryId: created.category_id,
                      cadence: created.cadence,
                      source: created.source,
                      direction: created.direction,
                      expectedAmountCents: created.expected_amount_cents,
                      currency: created.currency,
                      toleranceBp: created.tolerance_bp,
                      billingDay: created.billing_day,
                      lastSeenDate: created.last_seen_date,
                      nextExpectedDate: created.next_expected_date,
                      previousAmountCents: created.previous_amount_cents,
                      priceChangePctBp: created.price_change_pct_bp,
                      status: created.status,
                      cancelledAt: created.cancelled_at,
                      notes: created.notes,
                      revision: rev,
                      updatedAt: now,
                      deletedAt: null,
                    })),
                  )
                  .onConflictDoNothing()
                  .returning({
                    id: recurringSeries.id,
                    merchantKey: recurringSeries.merchantKey,
                    currency: recurringSeries.currency,
                    cadence: recurringSeries.cadence,
                    direction: recurringSeries.direction,
                  });

                const idByIdentity = new Map<string, string>(
                  insertedRows.map((row) => [
                    `${row.merchantKey}|${row.currency}|${row.cadence}|${row.direction}`,
                    row.id,
                  ]),
                );

                // Résolution des conflits concurrents éventuels sur uq_recurring_series_identity (zéro FK 23503)
                const missingCreated = reconciled.created_series.filter(
                  (c) =>
                    !idByIdentity.has(
                      `${c.merchant_key}|${c.currency}|${c.cadence}|${c.direction}`,
                    ),
                );
                if (missingCreated.length > 0) {
                  const winningRows = await tx
                    .select({
                      id: recurringSeries.id,
                      merchantKey: recurringSeries.merchantKey,
                      currency: recurringSeries.currency,
                      cadence: recurringSeries.cadence,
                      direction: recurringSeries.direction,
                    })
                    .from(recurringSeries)
                    .where(
                      and(
                        inArray(
                          recurringSeries.merchantKey,
                          missingCreated.map((c) => c.merchant_key),
                        ),
                        isNull(recurringSeries.deletedAt),
                      ),
                    );
                  for (const row of winningRows) {
                    idByIdentity.set(
                      `${row.merchantKey}|${row.currency}|${row.cadence}|${row.direction}`,
                      row.id,
                    );
                  }
                }

                for (const created of reconciled.created_series) {
                  const winningId = idByIdentity.get(
                    `${created.merchant_key}|${created.currency}|${created.cadence}|${created.direction}`,
                  );
                  if (winningId !== undefined) {
                    resolvedCreatedIdByTempId.set(created.id, winningId);
                  }
                }
              }

              const txIdsBySeriesId = new Map<string, string[]>();
              const linksMap = new Map<string, string>();
              const createdTempIdSet = new Set<string>(
                reconciled.created_series.map((c) => c.id),
              );

              for (const link of reconciled.transaction_links) {
                const resolvedSeriesId = createdTempIdSet.has(link.series_id)
                  ? resolvedCreatedIdByTempId.get(link.series_id)
                  : link.series_id;
                if (resolvedSeriesId === undefined) {
                  continue;
                }
                linksMap.set(link.transaction_id, resolvedSeriesId);
                const list = txIdsBySeriesId.get(resolvedSeriesId);
                if (list !== undefined) {
                  list.push(link.transaction_id);
                } else {
                  txIdsBySeriesId.set(resolvedSeriesId, [link.transaction_id]);
                }
              }

              if (txIdsBySeriesId.size > 0) {
                await Promise.all(
                  [...txIdsBySeriesId.entries()].map(([seriesId, txIds]) =>
                    tx
                      .update(transactions)
                      .set({
                        recurringSeriesId: seriesId,
                        revision: rev,
                        updatedAt: now,
                      })
                      .where(
                        and(
                          inArray(transactions.id, txIds),
                          isNull(transactions.recurringSeriesId),
                        ),
                      ),
                  ),
                );
              }

              return { committedRev: rev, resolvedLinksByTxId: linksMap };
            },
          );

          finalRevision = committedRev;
          const refreshedSeriesRows = await clients.httpDb
            .select()
            .from(recurringSeries)
            .where(isNull(recurringSeries.deletedAt));
          finalSeries = refreshedSeriesRows.map(mapRecurringSeriesRow);
          finalMonthTxs = monthLoaded.txInputs.map((t) => {
            const linkedId = resolvedLinksByTxId.get(t.id);
            return linkedId !== undefined ? { ...t, recurring_series_id: linkedId } : t;
          });
        }
      }

      return computeRecurringCalendarForMonth({
        month: query.month,
        include_income: query.include_income,
        scope: query.scope,
        status_filter: query.status,
        series: finalSeries,
        transactions: finalMonthTxs,
        accounts: monthLoaded.accountInputs,
        usd_to_eur_micro: monthLoaded.usdRateMicro,
        data_revision: finalRevision,
      });
    },

    async createRecurringSeries(input) {
      return clients.poolDb.transaction(async (tx) => {
        if (input.account_id !== undefined && input.account_id !== null) {
          const [acc] = await tx
            .select({ id: accounts.id })
            .from(accounts)
            .where(and(eq(accounts.id, input.account_id), isNull(accounts.deletedAt)))
            .limit(1);
          if (acc === undefined) {
            return {
              ok: false,
              reason: 'invalid_reference',
              message: 'Compte bancaire référencé introuvable.',
            } as const;
          }
        }

        if (input.category_id !== undefined && input.category_id !== null) {
          const [cat] = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, input.category_id), isNull(categories.deletedAt)))
            .limit(1);
          if (cat === undefined) {
            return {
              ok: false,
              reason: 'invalid_reference',
              message: 'Catégorie référencée introuvable.',
            } as const;
          }
        }

        const merchantKey = toMerchantKeySafe(input.display_name);
        const signedExpectedCents =
          input.direction === 'expense'
            ? -Math.abs(input.expected_amount_cents)
            : Math.abs(input.expected_amount_cents);
        const billingDay = input.billing_day ?? Number(input.next_expected_date.slice(8, 10));

        const [existing] = await tx
          .select()
          .from(recurringSeries)
          .where(
            and(
              eq(recurringSeries.merchantKey, merchantKey),
              eq(recurringSeries.currency, input.currency),
              eq(recurringSeries.cadence, input.cadence),
              eq(recurringSeries.direction, input.direction),
              isNull(recurringSeries.deletedAt),
            ),
          )
          .limit(1);

        if (
          existing !== undefined &&
          existing.source === 'manual' &&
          existing.status !== 'cancelled' &&
          existing.status !== 'dismissed'
        ) {
          return {
            ok: false,
            reason: 'conflict',
            message: 'Une échéance récurrente identique existe déjà.',
          } as const;
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);

        let savedRow: typeof recurringSeries.$inferSelect | undefined;
        if (existing !== undefined) {
          const [updated] = await tx
            .update(recurringSeries)
            .set({
              displayName: input.display_name,
              accountId: input.account_id ?? null,
              categoryId: input.category_id ?? null,
              source: 'manual',
              expectedAmountCents: signedExpectedCents,
              toleranceBp: input.tolerance_bp,
              billingDay,
              nextExpectedDate: input.next_expected_date,
              status: 'confirmed',
              cancelledAt: null,
              notes: input.notes ?? null,
              revision: rev,
              updatedAt: now,
            })
            .where(eq(recurringSeries.id, existing.id))
            .returning();
          savedRow = updated;
        } else {
          const [inserted] = await tx
            .insert(recurringSeries)
            .values({
              merchantKey,
              displayName: input.display_name,
              accountId: input.account_id ?? null,
              categoryId: input.category_id ?? null,
              cadence: input.cadence,
              source: 'manual',
              direction: input.direction,
              expectedAmountCents: signedExpectedCents,
              currency: input.currency,
              toleranceBp: input.tolerance_bp,
              billingDay,
              lastSeenDate: input.next_expected_date,
              nextExpectedDate: input.next_expected_date,
              previousAmountCents: null,
              priceChangePctBp: null,
              status: 'confirmed',
              cancelledAt: null,
              notes: input.notes ?? null,
              revision: rev,
              updatedAt: now,
              deletedAt: null,
            })
            .returning();
          savedRow = inserted;
        }

        if (savedRow === undefined) {
          throw new Error('Failed to persist recurring_series row');
        }

        return {
          ok: true,
          data: {
            series: mapRecurringSeriesRow(savedRow),
            latest_revision: rev,
          },
        } as const;
      });
    },

    async updateRecurringSeries(id, input) {
      return clients.poolDb.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(recurringSeries)
          .where(and(eq(recurringSeries.id, id), isNull(recurringSeries.deletedAt)))
          .limit(1);

        if (existing === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Série récurrente introuvable.',
          } as const;
        }

        if (input.category_id !== undefined && input.category_id !== null) {
          const [cat] = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(and(eq(categories.id, input.category_id), isNull(categories.deletedAt)))
            .limit(1);
          if (cat === undefined) {
            return {
              ok: false,
              reason: 'invalid_reference',
              message: 'Catégorie référencée introuvable.',
            } as const;
          }
        }

        const nextCadence = input.cadence ?? existing.cadence;
        if (nextCadence !== existing.cadence) {
          const [collision] = await tx
            .select({ id: recurringSeries.id })
            .from(recurringSeries)
            .where(
              and(
                eq(recurringSeries.merchantKey, existing.merchantKey),
                eq(recurringSeries.currency, existing.currency),
                eq(recurringSeries.cadence, nextCadence),
                eq(recurringSeries.direction, existing.direction),
                isNull(recurringSeries.deletedAt),
                ne(recurringSeries.id, id),
              ),
            )
            .limit(1);
          if (collision !== undefined) {
            return {
              ok: false,
              reason: 'conflict',
              message: 'Une série récurrente active utilise déjà cette cadence pour ce marchand.',
            } as const;
          }
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        const nextStatus: RecurringStatus = input.status ?? existing.status;
        const todayUtc = now.toISOString().slice(0, 10);
        const nextCancelledAt =
          nextStatus === 'cancelled'
            ? (input.cancelled_at ?? existing.cancelledAt ?? todayUtc)
            : input.cancelled_at !== undefined
              ? input.cancelled_at
              : existing.status === 'cancelled'
                ? null
                : existing.cancelledAt;
        const nextExpectedCents =
          input.expected_amount_cents !== undefined
            ? existing.direction === 'expense'
              ? -Math.abs(input.expected_amount_cents)
              : Math.abs(input.expected_amount_cents)
            : existing.expectedAmountCents;

        const [updated] = await tx
          .update(recurringSeries)
          .set({
            status: nextStatus,
            displayName: input.display_name ?? existing.displayName,
            billingDay: input.billing_day !== undefined ? input.billing_day : existing.billingDay,
            cadence: nextCadence,
            expectedAmountCents: nextExpectedCents,
            nextExpectedDate: input.next_expected_date ?? existing.nextExpectedDate,
            categoryId: input.category_id !== undefined ? input.category_id : existing.categoryId,
            cancelledAt: nextCancelledAt,
            notes: input.notes !== undefined ? input.notes : existing.notes,
            revision: rev,
            updatedAt: now,
          })
          .where(eq(recurringSeries.id, id))
          .returning();

        if (updated === undefined) {
          throw new Error('Failed to update recurring_series row');
        }

        return {
          ok: true,
          data: {
            series: mapRecurringSeriesRow(updated),
            latest_revision: rev,
          },
        } as const;
      });
    },

    async deleteRecurringSeries(id) {
      return clients.poolDb.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(recurringSeries)
          .where(and(eq(recurringSeries.id, id), isNull(recurringSeries.deletedAt)))
          .limit(1);

        if (existing === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Série récurrente introuvable.',
          } as const;
        }

        if (existing.source === 'auto_detected') {
          return {
            ok: false,
            reason: 'auto_series_use_dismiss',
            message: 'Une série auto-détectée doit être ignorée (dismiss) plutôt que supprimée.',
          } as const;
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);

        await tx
          .update(recurringSeries)
          .set({
            deletedAt: now,
            revision: rev,
            updatedAt: now,
          })
          .where(eq(recurringSeries.id, id));

        await tx
          .update(transactions)
          .set({
            recurringSeriesId: null,
            revision: rev,
            updatedAt: now,
          })
          .where(and(eq(transactions.recurringSeriesId, id), isNull(transactions.deletedAt)));

        return {
          ok: true,
          data: {
            deleted_series_id: id,
            latest_revision: rev,
          },
        } as const;
      });
    },

    async getAiMonthlyBrief(query) {
      const [accRows, latestRevision] = await Promise.all([
        clients.httpDb.select().from(accounts).where(isNull(accounts.deletedAt)),
        fetchLatestSyncRevision(clients),
      ]);
      const displayCurrency = resolveDisplayCurrencyForScope(query.scope, accRows);

      const [existing] = await clients.httpDb
        .select()
        .from(aiMonthlyBriefs)
        .where(
          and(
            eq(aiMonthlyBriefs.month, query.month),
            eq(aiMonthlyBriefs.scopeKey, query.scope),
            eq(aiMonthlyBriefs.displayCurrency, displayCurrency),
          ),
        )
        .limit(1);

      return {
        cached: existing !== undefined,
        brief: existing !== undefined ? mapAiMonthlyBriefRow(existing) : null,
        latest_revision: latestRevision,
      };
    },

    async generateOrGetAiMonthlyBrief(input, dispatcher) {
      const [accRows, latestDataRevision, latestSyncRevision] = await Promise.all([
        clients.httpDb.select().from(accounts).where(isNull(accounts.deletedAt)),
        fetchLatestAnalyticsDataRevision(clients),
        fetchLatestSyncRevision(clients),
      ]);
      const displayCurrency = resolveDisplayCurrencyForScope(input.scope, accRows);

      const [existing] = await clients.httpDb
        .select()
        .from(aiMonthlyBriefs)
        .where(
          and(
            eq(aiMonthlyBriefs.month, input.month),
            eq(aiMonthlyBriefs.scopeKey, input.scope),
            eq(aiMonthlyBriefs.displayCurrency, displayCurrency),
          ),
        )
        .limit(1);

      if (
        existing !== undefined &&
        existing.dataRevision === latestDataRevision &&
        !input.force_regenerate
      ) {
        return {
          ok: true,
          data: {
            cached: true,
            brief: mapAiMonthlyBriefRow(existing),
            latest_revision: latestSyncRevision,
          },
        } as const;
      }

      const monthStart = `${input.month}-01`;
      const monthEnd = lastDayOfMonthIso(input.month);
      const avgWindowStart = `${addMonthsToBudgetMonth(input.month, -3)}-01`;

      const [loaded, cfgRows, ovRows, seriesRows] = await Promise.all([
        loadScopedInputs({
          scope: input.scope,
          minDate: avgWindowStart,
          maxDate: monthEnd,
        }),
        clients.httpDb
          .select()
          .from(budgetConfigs)
          .where(and(isNull(budgetConfigs.deletedAt), eq(budgetConfigs.isActive, true))),
        clients.httpDb
          .select({
            override: budgetMonthlyOverrides,
            categoryId: budgetConfigs.categoryId,
          })
          .from(budgetMonthlyOverrides)
          .innerJoin(budgetConfigs, eq(budgetMonthlyOverrides.budgetConfigId, budgetConfigs.id))
          .where(
            and(
              isNull(budgetMonthlyOverrides.deletedAt),
              isNull(budgetConfigs.deletedAt),
              eq(budgetConfigs.isActive, true),
              lte(budgetMonthlyOverrides.budgetMonth, input.month),
            ),
          ),
        clients.httpDb
          .select()
          .from(recurringSeries)
          .where(isNull(recurringSeries.deletedAt)),
      ]);

      const categoryAnalytics = computeCategoryAnalytics({
        scope: input.scope,
        from: monthStart,
        to: monthEnd,
        categories: loaded.categoryInputs,
        transactions: loaded.txInputs,
        accounts: loaded.accountInputs,
        data_revision: latestDataRevision,
      });

      const cashflow = computeCashflowAndSankey({
        scope: input.scope,
        from: monthStart,
        to: monthEnd,
        months: 3,
        categories: loaded.categoryInputs,
        transactions: loaded.txInputs,
        accounts: loaded.accountInputs,
        data_revision: latestDataRevision,
      });
      const currentMonthPoint = cashflow.monthly_cashflow.find((p) => p.month === input.month);

      const budgetPlan = computeBudgetPlanForMonth({
        month: input.month,
        scope: input.scope,
        categories: loaded.categoryInputs,
        configs: cfgRows.map((row) => ({
          id: row.id,
          category_id: row.categoryId,
          monthly_limit_cents: row.monthlyLimitCents,
          currency: row.currency,
          rollover_enabled: row.rolloverEnabled,
          rollover_start_month: row.rolloverStartMonth,
          rollover_cap_cents: row.rolloverCapCents,
          is_active: row.isActive,
          revision: toSyncRevision(row.revision),
          created_at: row.createdAt.toISOString(),
          updated_at: row.updatedAt.toISOString(),
          deleted_at: row.deletedAt !== null ? row.deletedAt.toISOString() : null,
        })),
        overrides: ovRows.map(({ override, categoryId }) => ({
          id: override.id,
          budget_config_id: override.budgetConfigId,
          category_id: categoryId,
          budget_month: override.budgetMonth,
          override_limit_cents: override.overrideLimitCents,
          rollover_adjustment_cents: override.rolloverAdjustmentCents,
          note: override.note,
          revision: toSyncRevision(override.revision),
          updated_at: override.updatedAt.toISOString(),
          deleted_at: override.deletedAt !== null ? override.deletedAt.toISOString() : null,
        })),
        transactions: loaded.txInputs,
        accounts: loaded.accountInputs,
        latest_revision: latestDataRevision,
      });

      const budgetWarnings = budgetPlan.items
        .filter(
          (item): item is typeof item & { readonly alert_status: 'warning' | 'exceeded' } =>
            item.alert_status === 'warning' || item.alert_status === 'exceeded',
        )
        .slice(0, 6)
        .map((item) => ({
          category_name: item.category_name,
          limit_cents: item.effective_limit_cents,
          spent_cents: item.spent_cents,
          available_cents: item.available_cents,
          status: item.alert_status,
        }));

      const accountById = new Map(accRows.map((a) => [a.id, a]));
      const targetBank: Bank | null =
        input.scope === 'bank:boursobank'
          ? 'boursobank'
          : input.scope === 'bank:revolut'
            ? 'revolut'
            : null;
      const targetAccountId = input.scope.startsWith('account:')
        ? input.scope.slice('account:'.length)
        : null;

      const recurringAlerts = seriesRows
        .filter((s): s is typeof s & { readonly priceChangePctBp: number } => {
          if (
            (s.status !== 'detected' && s.status !== 'confirmed') ||
            s.priceChangePctBp === null ||
            s.priceChangePctBp <= 0
          ) {
            return false;
          }
          if (displayCurrency === 'USD' && s.currency !== 'USD') {
            return false;
          }
          if (targetAccountId !== null && s.accountId !== null && s.accountId !== targetAccountId) {
            return false;
          }
          if (targetBank !== null && s.accountId !== null) {
            const acc = accountById.get(s.accountId);
            if (acc !== undefined && acc.bank !== targetBank) {
              return false;
            }
          }
          return true;
        })
        .sort((a, b) => b.priceChangePctBp - a.priceChangePctBp)
        .slice(0, 6)
        .map((s) => ({
          display_name: s.displayName,
          expected_amount_cents: s.expectedAmountCents,
          price_change_pct_bp: s.priceChangePctBp,
        }));

      const dispatched = await dispatcher.generateBrief({
        month: input.month,
        scope_key: input.scope,
        display_currency: displayCurrency,
        aggregates: {
          income_cents: currentMonthPoint?.income_cents ?? cashflow.period_summary.income_cents,
          expenses_cents:
            currentMonthPoint?.expenses_cents ?? cashflow.period_summary.expenses_cents,
          net_savings_cents:
            currentMonthPoint?.net_savings_cents ?? cashflow.period_summary.net_savings_cents,
          savings_rate_bp:
            currentMonthPoint?.savings_rate_bp ?? cashflow.period_summary.savings_rate_bp,
          top_categories: categoryAnalytics.categories.slice(0, 6).map((cat) => ({
            name: cat.name,
            spent_cents: cat.spent_cents,
            share_bp: cat.share_bp,
            avg_3m_cents: cat.avg_3m_cents,
          })),
          budget_warnings: budgetWarnings,
          recurring_alerts: recurringAlerts,
        },
      });

      if (!dispatched.ok) {
        return dispatched;
      }

      const now = new Date();
      const savedRow = await clients.poolDb.transaction(async (tx) => {
        const rev = await allocateNextRevision(tx);
        const [upserted] = await tx
          .insert(aiMonthlyBriefs)
          .values({
            month: input.month,
            scopeKey: input.scope,
            displayCurrency,
            summaryJson: dispatched.summary,
            modelUsed: dispatched.model_used,
            dataRevision: latestDataRevision,
            generatedAt: now,
            revision: rev,
          })
          .onConflictDoUpdate({
            target: [
              aiMonthlyBriefs.month,
              aiMonthlyBriefs.scopeKey,
              aiMonthlyBriefs.displayCurrency,
            ],
            set: {
              summaryJson: dispatched.summary,
              modelUsed: dispatched.model_used,
              dataRevision: latestDataRevision,
              generatedAt: now,
              revision: rev,
            },
          })
          .returning();

        if (upserted === undefined) {
          throw new Error('Failed to persist ai_monthly_briefs row');
        }
        return upserted;
      });

      const mapped = mapAiMonthlyBriefRow(savedRow);
      return {
        ok: true,
        data: {
          cached: false,
          brief: mapped,
          latest_revision: mapped.revision,
        },
      } as const;
    },
  };
}

export function createNeonAppDependencies(
  env: ApiEnv,
  clients: NeonClients,
  internalWorkerToken: string = parseInternalWorkerToken(),
  apkRepository: ApkArtifactRepository = createFilesystemApkRepository(),
  options?: { readonly isSchemaReady?: () => boolean },
): AppDependencies & { readonly apk: ApkArtifactRepository } {
  const healthRepository: AppDependencies['healthRepository'] = {
    async ping(): Promise<boolean> {
      if (options?.isSchemaReady !== undefined && !options.isSchemaReady()) {
        return false;
      }
      try {
        await clients.httpDb.execute(sql`SELECT 1`);
        return true;
      } catch {
        return false;
      }
    },
  };

  const callWorkerResumeCheckpoint = async (checkpointId: string): Promise<boolean> => {
    try {
      const response = await fetch(
        `${env.SYNC_WORKER_URL}/internal/checkpoints/${encodeURIComponent(checkpointId)}/resume-commit`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Internal-Token': internalWorkerToken,
            'X-Internal-Worker-Token': internalWorkerToken,
          },
          body: '{}',
          signal: AbortSignal.timeout(15_000),
        },
      );
      return response.ok;
    } catch {
      return false;
    }
  };

  const accountsRepository: AppDependencies['accountsRepository'] = {
    async listAccounts(filter) {
      const conditions = [isNull(accounts.deletedAt)];
      if (filter.bank !== undefined) {
        conditions.push(eq(accounts.bank, filter.bank));
      }
      if (filter.currency !== undefined) {
        conditions.push(eq(accounts.currency, filter.currency));
      }

      const [rows, usdRateMicro, latestRevision] = await Promise.all([
        clients.httpDb
          .select()
          .from(accounts)
          .where(and(...conditions))
          .orderBy(asc(accounts.bank), asc(accounts.nickname)),
        fetchLatestUsdToEurMicro(clients),
        fetchLatestSyncRevision(clients),
      ]);

      return {
        accounts: rows.map((row) => mapAccountRow(row, usdRateMicro)),
        latest_revision: latestRevision,
      };
    },
    async consolidateRevolutAccounts() {
      return clients.poolDb.transaction((tx) => consolidateRevolutAccountsInTx(tx));
    },
    async mergeAccounts(input) {
      const usdRateMicro = await fetchLatestUsdToEurMicro(clients);
      return clients.poolDb.transaction((tx) => mergeAccountsInTx(tx, input, usdRateMicro));
    },
    async listPendingApprovals() {
      const [rows, latestRevision] = await Promise.all([
        clients.httpDb
          .select({
            approval: pendingAccountApprovals,
            fileName: driveFiles.fileName,
          })
          .from(pendingAccountApprovals)
          .innerJoin(driveFiles, eq(pendingAccountApprovals.driveFileRecordId, driveFiles.id))
          .where(eq(pendingAccountApprovals.status, 'pending'))
          .orderBy(desc(pendingAccountApprovals.createdAt)),
        fetchLatestSyncRevision(clients),
      ]);

      return {
        approvals: rows.map((item) => mapPendingApprovalRow(item.approval, item.fileName)),
        latest_revision: latestRevision,
      };
    },
    async resolvePendingApproval(id, input) {
      const usdRateMicro = await fetchLatestUsdToEurMicro(clients);
      const txResult = await clients.poolDb.transaction(async (tx) => {
        const [found] = await tx
          .select({
            approval: pendingAccountApprovals,
            fileName: driveFiles.fileName,
          })
          .from(pendingAccountApprovals)
          .innerJoin(driveFiles, eq(pendingAccountApprovals.driveFileRecordId, driveFiles.id))
          .where(eq(pendingAccountApprovals.id, id))
          .limit(1);

        if (found === undefined) {
          return {
            ok: false as const,
            reason: 'not_found' as const,
            message: 'Demande de création de compte introuvable.',
          };
        }

        const targetApproval = found.approval;
        if (targetApproval.status !== 'pending') {
          return {
            ok: false as const,
            reason: 'conflict' as const,
            message: 'Cette demande de validation de compte a déjà été traitée.',
          };
        }

        const siblingPending =
          input.action === 'reject'
            ? [targetApproval]
            : await tx
                .select()
                .from(pendingAccountApprovals)
                .where(
                  and(
                    eq(pendingAccountApprovals.bank, targetApproval.bank),
                    eq(
                      pendingAccountApprovals.externalRefMasked,
                      targetApproval.externalRefMasked,
                    ),
                    eq(pendingAccountApprovals.currency, targetApproval.currency),
                    eq(pendingAccountApprovals.status, 'pending'),
                  ),
                );

        const impactedCheckpointIds = [
          ...new Set([
            targetApproval.checkpointId,
            ...siblingPending.map((row) => row.checkpointId),
          ]),
        ].sort((a, b) => a.localeCompare(b));

        await tx
          .select({ id: pdfIngestionCheckpoints.id })
          .from(pdfIngestionCheckpoints)
          .where(inArray(pdfIngestionCheckpoints.id, impactedCheckpointIds))
          .orderBy(asc(pdfIngestionCheckpoints.id))
          .for('update');

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        let createdAccount: Account | null = null;
        let updatedRow: typeof pendingAccountApprovals.$inferSelect = targetApproval;
        let resolvedCount = 1;

        if (input.action === 'merge_existing') {
          const [targetAcc] = await tx
            .select()
            .from(accounts)
            .where(and(eq(accounts.id, input.target_account_id), isNull(accounts.deletedAt)))
            .limit(1);

          if (targetAcc === undefined) {
            return {
              ok: false as const,
              reason: 'not_found' as const,
              message: 'Le compte existant sélectionné est introuvable.',
            };
          }
          if (
            targetAcc.bank !== targetApproval.bank ||
            targetAcc.currency !== targetApproval.currency
          ) {
            return {
              ok: false as const,
              reason: 'validation_error' as const,
              message:
                'Vous ne pouvez joindre ce relevé qu’à un compte de la même banque et de la même devise.',
            };
          }

          await tx
            .insert(accountAliases)
            .values({
              bank: targetApproval.bank,
              externalRefMasked: targetApproval.externalRefMasked,
              currency: targetApproval.currency,
              targetAccountId: targetAcc.id,
              detectedNameSample: targetApproval.detectedName,
              createdAt: now,
            })
            .onConflictDoUpdate({
              target: [
                accountAliases.bank,
                accountAliases.externalRefMasked,
                accountAliases.currency,
              ],
              set: {
                targetAccountId: targetAcc.id,
                detectedNameSample: targetApproval.detectedName,
              },
            });

          const updatedRows = await tx
            .update(pendingAccountApprovals)
            .set({
              status: 'merged_existing',
              resolvedAccountId: targetAcc.id,
              resolvedAt: now,
              revision: rev,
            })
            .where(
              and(
                eq(pendingAccountApprovals.bank, targetApproval.bank),
                eq(pendingAccountApprovals.externalRefMasked, targetApproval.externalRefMasked),
                eq(pendingAccountApprovals.currency, targetApproval.currency),
                eq(pendingAccountApprovals.status, 'pending'),
              ),
            )
            .returning();

          resolvedCount = Math.max(1, updatedRows.length);
          updatedRow =
            updatedRows.find((r) => r.id === targetApproval.id) ?? updatedRows[0] ?? targetApproval;
        } else if (input.action === 'create_new') {
          const [existingActive] = await tx
            .select()
            .from(accounts)
            .where(
              and(
                eq(accounts.bank, targetApproval.bank),
                eq(accounts.externalRefMasked, targetApproval.externalRefMasked),
                eq(accounts.currency, targetApproval.currency),
                isNull(accounts.deletedAt),
              ),
            )
            .limit(1);

          let resolvedAccRow: typeof accounts.$inferSelect | undefined = existingActive;
          if (resolvedAccRow === undefined) {
            const conflictingSoftDeleted = await tx
              .select({ id: accounts.id, externalRefMasked: accounts.externalRefMasked })
              .from(accounts)
              .where(
                and(
                  eq(accounts.bank, targetApproval.bank),
                  eq(accounts.externalRefMasked, targetApproval.externalRefMasked),
                  eq(accounts.currency, targetApproval.currency),
                  sql`deleted_at IS NOT NULL`,
                ),
              );
            for (const softRow of conflictingSoftDeleted) {
              await tx
                .update(accounts)
                .set({
                  externalRefMasked:
                    `${softRow.externalRefMasked.slice(0, 46)}__d_${softRow.id.slice(0, 8)}`.slice(
                      0,
                      64,
                    ),
                })
                .where(eq(accounts.id, softRow.id));
            }

            const [inserted] = await tx
              .insert(accounts)
              .values({
                bank: targetApproval.bank,
                accountType: input.account_type,
                nickname: input.nickname,
                detectedName: targetApproval.detectedName,
                externalRefMasked: targetApproval.externalRefMasked,
                currency: targetApproval.currency,
                currentBalanceCents: targetApproval.closingBalanceCents,
                balanceUpdatedAt: now,
                lastStatementClosingDate: targetApproval.statementPeriodEnd,
                revision: rev,
                createdAt: now,
                updatedAt: now,
              })
              .returning();
            resolvedAccRow = inserted;
          }

          if (resolvedAccRow === undefined) {
            throw new Error('Impossible de créer le nouveau compte approuvé.');
          }
          createdAccount = mapAccountRow(resolvedAccRow, usdRateMicro);

          const updatedRows = await tx
            .update(pendingAccountApprovals)
            .set({
              status: 'approved_new',
              resolvedAccountId: resolvedAccRow.id,
              resolvedAt: now,
              revision: rev,
            })
            .where(
              and(
                eq(pendingAccountApprovals.bank, targetApproval.bank),
                eq(pendingAccountApprovals.externalRefMasked, targetApproval.externalRefMasked),
                eq(pendingAccountApprovals.currency, targetApproval.currency),
                eq(pendingAccountApprovals.status, 'pending'),
              ),
            )
            .returning();

          resolvedCount = Math.max(1, updatedRows.length);
          updatedRow =
            updatedRows.find((r) => r.id === targetApproval.id) ?? updatedRows[0] ?? targetApproval;
        } else {
          const updatedRows = await tx
            .update(pendingAccountApprovals)
            .set({
              status: 'rejected',
              resolvedAt: now,
              revision: rev,
            })
            .where(
              and(
                eq(pendingAccountApprovals.id, targetApproval.id),
                eq(pendingAccountApprovals.status, 'pending'),
              ),
            )
            .returning();

          resolvedCount = Math.max(1, updatedRows.length);
          updatedRow = updatedRows[0] ?? targetApproval;
        }

        const stillPendingRows = await tx
          .select({ checkpointId: pendingAccountApprovals.checkpointId })
          .from(pendingAccountApprovals)
          .where(
            and(
              inArray(pendingAccountApprovals.checkpointId, impactedCheckpointIds),
              eq(pendingAccountApprovals.status, 'pending'),
            ),
          );
        const stillPendingCheckpoints = new Set(stillPendingRows.map((r) => r.checkpointId));
        const checkpointsReadyToResume = impactedCheckpointIds.filter(
          (cpId) => !stillPendingCheckpoints.has(cpId),
        );

        return {
          ok: true as const,
          approval: mapPendingApprovalRow(updatedRow, found.fileName),
          resolvedCount,
          createdAccount,
          latestRevision: rev,
          checkpointsReadyToResume,
        };
      });

      if (!txResult.ok) {
        return txResult;
      }

      const resumeResults = await Promise.all(
        txResult.checkpointsReadyToResume.map((cpId) => callWorkerResumeCheckpoint(cpId)),
      );
      let resumedCheckpointsCount = 0;
      let workerResumePending = false;
      for (const ok of resumeResults) {
        if (ok) {
          resumedCheckpointsCount += 1;
        } else {
          workerResumePending = true;
        }
      }

      const finalLatestRevision = await fetchLatestSyncRevision(clients);
      return {
        ok: true,
        data: {
          approval: txResult.approval,
          resolved_approvals_count: txResult.resolvedCount,
          created_account: txResult.createdAccount,
          resumed_checkpoints_count: resumedCheckpointsCount,
          worker_resume_pending: workerResumePending,
          latest_revision: toSyncRevision(
            Math.max(txResult.latestRevision, finalLatestRevision),
          ),
        },
      };
    },
  };

  const GEMINI_SECRET_KEY = 'gemini_api_key';
  const WorkerGeminiTestResponseSchema = z.object({
    ok: z.boolean(),
    status_code: z.number().int().nullable().optional(),
    message: z.string().min(1),
  });

  const callWorkerGeminiKeyTest = async (apiKey?: string): Promise<
    | { readonly reachable: true; readonly valid: boolean; readonly statusCode: number | null; readonly message: string }
    | { readonly reachable: false; readonly message: string }
  > => {
    try {
      const response = await fetch(`${env.SYNC_WORKER_URL}/internal/settings/gemini-key/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Token': internalWorkerToken,
          'X-Internal-Worker-Token': internalWorkerToken,
        },
        body: JSON.stringify(apiKey !== undefined ? { api_key: apiKey } : {}),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        return {
          reachable: false,
          message: `Le sync-worker a répondu HTTP ${response.status} lors du test de la clé Gemini.`,
        };
      }
      const parsed = WorkerGeminiTestResponseSchema.safeParse(await response.json());
      if (!parsed.success) {
        return {
          reachable: false,
          message: 'Réponse invalide reçue du sync-worker lors du test Gemini.',
        };
      }
      return {
        reachable: true,
        valid: parsed.data.ok,
        statusCode: parsed.data.status_code ?? null,
        message: parsed.data.message,
      };
    } catch (err) {
      return {
        reachable: false,
        message:
          err instanceof Error
            ? err.message
            : 'Impossible de joindre le sync-worker pour tester la clé Gemini.',
      };
    }
  };

  const notifyWorkerReload = async (path: string, label: string): Promise<void> => {
    try {
      const response = await fetch(`${env.SYNC_WORKER_URL}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Token': internalWorkerToken,
          'X-Internal-Worker-Token': internalWorkerToken,
        },
        body: '{}',
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) {
        console.warn(
          `[api] Notification reload ${label} vers sync-worker refusée (HTTP ${response.status} — sera rafraîchie sous 10s).`,
        );
      }
    } catch (err) {
      console.warn(
        `[api] Notification reload ${label} vers sync-worker échouée (sera rafraîchie sous 10s):`,
        err instanceof Error ? err.message : String(err),
      );
    }
  };

  const settingsService: SettingsService = {
    async getGeminiKeyStatus(): Promise<GeminiKeyStatus> {
      const rows = await clients.httpDb
        .select()
        .from(appSecrets)
        .where(eq(appSecrets.key, GEMINI_SECRET_KEY))
        .limit(1);
      const row = rows[0];
      if (row !== undefined) {
        return {
          configured: true,
          source: 'database',
          masked_hint: row.maskedHint,
          updated_at: row.updatedAt.toISOString(),
        };
      }
      return {
        configured: true,
        source: 'env',
        masked_hint: null,
        updated_at: null,
      };
    },

    async updateGeminiKey(apiKey: string) {
      const trimmed = apiKey.trim();
      const testOutcome = await callWorkerGeminiKeyTest(trimmed);
      if (!testOutcome.reachable) {
        return { ok: false, reason: 'worker_unavailable', message: testOutcome.message } as const;
      }
      if (!testOutcome.valid) {
        return { ok: false, reason: 'invalid_key', message: testOutcome.message } as const;
      }

      const now = new Date();
      const encryptionSecret = env.APP_SECRETS_ENCRYPTION_KEY ?? internalWorkerToken;
      const encryptedValue = encryptSecret(trimmed, encryptionSecret, { aad: GEMINI_SECRET_KEY });
      const maskedHint = maskApiKey(trimmed);

      await clients.httpDb
        .insert(appSecrets)
        .values({
          key: GEMINI_SECRET_KEY,
          encryptedValue,
          maskedHint,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: appSecrets.key,
          set: {
            encryptedValue,
            maskedHint,
            updatedAt: now,
          },
        });

      await notifyWorkerReload('/internal/settings/gemini-key/reload', 'clé Gemini');

      return {
        ok: true,
        status: {
          configured: true,
          source: 'database',
          masked_hint: maskedHint,
          updated_at: now.toISOString(),
        },
      } as const;
    },

    async resetGeminiKey(): Promise<GeminiKeyStatus> {
      await clients.httpDb.delete(appSecrets).where(eq(appSecrets.key, GEMINI_SECRET_KEY));
      await notifyWorkerReload('/internal/settings/gemini-key/reload', 'clé Gemini');
      return {
        configured: true,
        source: 'env',
        masked_hint: null,
        updated_at: null,
      };
    },

    async testActiveGeminiKey() {
      const testOutcome = await callWorkerGeminiKeyTest();
      if (!testOutcome.reachable) {
        return {
          valid: false,
          message: testOutcome.message,
          status_code: null,
        };
      }
      return {
        valid: testOutcome.valid,
        message: testOutcome.message,
        status_code: testOutcome.statusCode,
      };
    },

    async getGeminiModelSettings(): Promise<GeminiModelSettings> {
      const rows = await clients.httpDb
        .select()
        .from(appSettings)
        .where(eq(appSettings.key, GEMINI_MODEL_SETTING_KEY))
        .limit(1);
      const row = rows[0];
      if (row !== undefined) {
        const parsed = parseStoredGeminiModelSettings(row.valueJson);
        if (parsed.ok) {
          return {
            model: parsed.value.model,
            thinking_level: parsed.value.thinking_level,
            source: 'database',
            updated_at: row.updatedAt.toISOString(),
          };
        }
        console.warn(
          '[api] Configuration modèle Gemini invalide en base, repli par défaut:',
          parsed.reason,
        );
      }
      return {
        model: DEFAULT_GEMINI_4_MODEL,
        thinking_level: DEFAULT_GEMINI_THINKING_LEVEL,
        source: 'default',
        updated_at: null,
      };
    },

    async updateGeminiModelSettings(
      input: UpdateGeminiModelSettingsBody,
    ): Promise<GeminiModelSettings> {
      const validated = UpdateGeminiModelSettingsBodySchema.parse(input);
      const now = new Date();
      const valueJson: Record<string, unknown> = {
        model: validated.model,
        thinking_level: validated.thinking_level,
      };

      await clients.httpDb
        .insert(appSettings)
        .values({
          key: GEMINI_MODEL_SETTING_KEY,
          valueJson,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: appSettings.key,
          set: {
            valueJson,
            updatedAt: now,
          },
        });

      await notifyWorkerReload('/internal/settings/gemini-model/reload', 'modèle Gemini');

      return {
        model: validated.model,
        thinking_level: validated.thinking_level,
        source: 'database',
        updated_at: now.toISOString(),
      };
    },

    async resetGeminiModelSettings(): Promise<GeminiModelSettings> {
      await clients.httpDb
        .delete(appSettings)
        .where(eq(appSettings.key, GEMINI_MODEL_SETTING_KEY));
      await notifyWorkerReload('/internal/settings/gemini-model/reload', 'modèle Gemini');
      return {
        model: DEFAULT_GEMINI_4_MODEL,
        thinking_level: DEFAULT_GEMINI_THINKING_LEVEL,
        source: 'default',
        updated_at: null,
      };
    },
  };

  const balanceAnchorsRepository: BalanceAnchorsRepository = {
    async listAnchors(accountId) {
      const conditions = [isNull(accountBalanceAnchors.deletedAt)];
      if (accountId !== undefined) {
        conditions.push(eq(accountBalanceAnchors.accountId, accountId));
      }

      const [rows, usdRateMicro, latestRevision] = await Promise.all([
        clients.httpDb
          .select()
          .from(accountBalanceAnchors)
          .where(and(...conditions))
          .orderBy(desc(accountBalanceAnchors.anchorDate), asc(accountBalanceAnchors.accountId)),
        fetchLatestUsdToEurMicro(clients),
        fetchLatestSyncRevision(clients),
      ]);

      return {
        anchors: rows.map((row) => mapBalanceAnchorRow(row, usdRateMicro)),
        latest_revision: latestRevision,
      };
    },

    async upsertAnchor(input) {
      return clients.poolDb.transaction(async (tx) => {
        const [accountRow] = await tx
          .select()
          .from(accounts)
          .where(and(eq(accounts.id, input.account_id), isNull(accounts.deletedAt)))
          .limit(1);

        if (accountRow === undefined) {
          return {
            ok: false,
            reason: 'account_not_found',
            message: `Compte introuvable : ${input.account_id}.`,
          } as const;
        }

        const usdRateMicro = await fetchLatestUsdToEurMicro(clients);
        const rev = await allocateNextRevision(tx);
        const now = new Date();
        const normalizedNote =
          input.note !== undefined && input.note !== null && input.note.trim().length > 0
            ? input.note.trim()
            : null;

        const [existing] = await tx
          .select()
          .from(accountBalanceAnchors)
          .where(
            and(
              eq(accountBalanceAnchors.accountId, input.account_id),
              eq(accountBalanceAnchors.anchorDate, input.anchor_date),
              isNull(accountBalanceAnchors.deletedAt),
            ),
          )
          .limit(1);

        if (existing !== undefined) {
          const [updated] = await tx
            .update(accountBalanceAnchors)
            .set({
              balanceCents: input.balance_cents,
              currency: accountRow.currency,
              note: normalizedNote,
              revision: rev,
              updatedAt: now,
            })
            .where(eq(accountBalanceAnchors.id, existing.id))
            .returning();

          if (updated === undefined) {
            throw new Error('Failed to update account balance anchor');
          }

          return {
            ok: true,
            created: false,
            data: {
              anchor: mapBalanceAnchorRow(updated, usdRateMicro),
              latest_revision: rev,
            },
          } as const;
        }

        const [inserted] = await tx
          .insert(accountBalanceAnchors)
          .values({
            accountId: input.account_id,
            anchorDate: input.anchor_date,
            balanceCents: input.balance_cents,
            currency: accountRow.currency,
            note: normalizedNote,
            revision: rev,
            createdAt: now,
            updatedAt: now,
          })
          .returning();

        if (inserted === undefined) {
          throw new Error('Failed to insert account balance anchor');
        }

        return {
          ok: true,
          created: true,
          data: {
            anchor: mapBalanceAnchorRow(inserted, usdRateMicro),
            latest_revision: rev,
          },
        } as const;
      });
    },

    async deleteAnchor(id) {
      return clients.poolDb.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(accountBalanceAnchors)
          .where(and(eq(accountBalanceAnchors.id, id), isNull(accountBalanceAnchors.deletedAt)))
          .limit(1);

        if (existing === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: `Solde réel de référence introuvable : ${id}.`,
          } as const;
        }

        const rev = await allocateNextRevision(tx);
        const now = new Date();
        await tx
          .update(accountBalanceAnchors)
          .set({
            deletedAt: now,
            revision: rev,
            updatedAt: now,
          })
          .where(eq(accountBalanceAnchors.id, id));

        return {
          ok: true,
          data: {
            deleted_anchor_id: id,
            latest_revision: rev,
          },
        } as const;
      });
    },
  };

  const transferReconciliationRepository: TransferReconciliationRepository = {
    async reconcileTransfers(options, dispatcher) {
      const txRows = await clients.httpDb
        .select({
          tx: transactions,
          bank: accounts.bank,
        })
        .from(transactions)
        .innerJoin(accounts, eq(transactions.accountId, accounts.id))
        .where(and(isNull(transactions.deletedAt), isNull(accounts.deletedAt)));

      const candidates = detectCandidateTransferPairs(
        txRows.map(({ tx, bank }) => ({
          id: tx.id,
          account_id: tx.accountId,
          bank,
          booking_date: tx.bookingDate,
          raw_label: tx.rawLabel,
          clean_label: tx.cleanLabel,
          amount_cents: tx.amountCents,
          currency: tx.currency,
          amount_eur_cents: tx.amountEurCents,
          is_internal_transfer: tx.isInternalTransfer,
          is_manual_transfer_override: tx.isManualTransferOverride,
          transfer_group_id: tx.transferGroupId,
        })),
      );

      const autoPairs: DetectedTransferPair[] = [];
      const ambiguousPairs: DetectedTransferPair[] = [];
      for (const pair of candidates) {
        if (pair.tier === 'auto_exact') {
          autoPairs.push(pair);
        } else {
          ambiguousPairs.push(pair);
        }
      }

      const aiDecisionsByKey = new Map<string, TransferDecisionItem>();
      if (options.use_ai && dispatcher !== undefined && ambiguousPairs.length > 0) {
        const aiResult = await dispatcher.evaluatePairs(ambiguousPairs);
        if (aiResult.ok) {
          for (const decision of aiResult.decisions) {
            aiDecisionsByKey.set(decision.pair_key, decision);
          }
        }
      }

      const aiPromotedPairs: DetectedTransferPair[] = [];
      const pendingReviewPairs: DetectedTransferPair[] = [];
      for (const pair of ambiguousPairs) {
        const decision = aiDecisionsByKey.get(pair.pair_key);
        if (
          decision !== undefined &&
          decision.verdict === 'internal_transfer' &&
          decision.confidence_bp >= 8500
        ) {
          aiPromotedPairs.push(pair);
        } else {
          pendingReviewPairs.push({
            ...pair,
            ai_confidence_bp: decision?.confidence_bp ?? null,
            ai_reason: decision?.reason ?? null,
            ai_model: decision?.model ?? null,
          });
        }
      }

      const allToCommit = [...autoPairs, ...aiPromotedPairs];
      if (allToCommit.length === 0) {
        return {
          auto_reconciled_count: 0,
          auto_reconciled_by_ai_count: 0,
          pending_review_pairs: pendingReviewPairs,
          latest_revision: await fetchLatestSyncRevision(clients),
        };
      }

      const rowById = new Map(txRows.map(({ tx }) => [tx.id, tx]));
      const now = new Date();
      let latestRev = toSyncRevision(0);

      await clients.poolDb.transaction(async (dbTx) => {
        const bulkUpdates: Array<{
          readonly txId: string;
          readonly groupId: string;
          readonly updateCategory: boolean;
        }> = [];
        for (const pair of allToCommit) {
          const debitRow = rowById.get(pair.debit_tx_id);
          const creditRow = rowById.get(pair.credit_tx_id);
          if (debitRow === undefined || creditRow === undefined) {
            continue;
          }
          const groupId = randomUUID();
          bulkUpdates.push(
            { txId: debitRow.id, groupId, updateCategory: !debitRow.isManualCategory },
            { txId: creditRow.id, groupId, updateCategory: !creditRow.isManualCategory },
          );
        }

        const CHUNK_SIZE = 200;
        for (let offset = 0; offset < bulkUpdates.length; offset += CHUNK_SIZE) {
          const chunk = bulkUpdates.slice(offset, offset + CHUNK_SIZE);
          const valueRows = sql.join(
            chunk.map(
              (u) => sql`(${u.txId}::uuid, ${u.groupId}::uuid, ${u.updateCategory}::boolean)`,
            ),
            sql`, `,
          );
          const res = await dbTx.execute(sql`
            UPDATE transactions AS t
            SET
              is_internal_transfer = true,
              is_manual_transfer_override = false,
              transfer_group_id = v.group_id,
              category = CASE WHEN v.update_cat THEN 'Transfert interne' ELSE t.category END,
              category_id = CASE WHEN v.update_cat THEN ${TRANSFERS_ROOT_CATEGORY_ID}::uuid ELSE t.category_id END,
              subcategory_id = CASE WHEN v.update_cat THEN ${INTERNAL_TRANSFER_SUBCATEGORY_ID}::uuid ELSE t.subcategory_id END,
              category_source = CASE WHEN v.update_cat THEN 'rule'::category_source_enum ELSE t.category_source END,
              ai_review_status = CASE WHEN v.update_cat THEN 'none'::ai_review_status_enum ELSE t.ai_review_status END,
              revision = nextval('sync_revision_seq'),
              updated_at = ${now}
            FROM (VALUES ${valueRows}) AS v(tx_id, group_id, update_cat)
            WHERE t.id = v.tx_id
            RETURNING t.revision
          `);
          for (const row of res.rows) {
            const revVal = Number((row as { revision?: number | string }).revision ?? 0);
            if (Number.isFinite(revVal) && revVal > latestRev) {
              latestRev = toSyncRevision(revVal);
            }
          }
        }
      });

      const effectiveLatest =
        latestRev > 0 ? latestRev : await fetchLatestSyncRevision(clients);

      return {
        auto_reconciled_count: allToCommit.length,
        auto_reconciled_by_ai_count: aiPromotedPairs.length,
        pending_review_pairs: pendingReviewPairs,
        latest_revision: effectiveLatest,
      };
    },

    async resolveTransferPair(input) {
      return clients.poolDb.transaction(async (dbTx) => {
        const rows = await dbTx
          .select()
          .from(transactions)
          .where(
            and(
              inArray(transactions.id, [input.debit_tx_id, input.credit_tx_id]),
              isNull(transactions.deletedAt),
            ),
          );

        if (rows.length < 2) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Une ou les deux opérations du virement sont introuvables.',
          } as const;
        }

        const now = new Date();
        const groupId = input.action === 'confirm_transfer' ? randomUUID() : null;
        let latestRev = toSyncRevision(0);

        for (const row of rows) {
          const rev = await allocateNextRevision(dbTx);
          latestRev = toSyncRevision(Math.max(latestRev, rev));

          if (input.action === 'confirm_transfer') {
            await dbTx
              .update(transactions)
              .set({
                isInternalTransfer: true,
                isManualTransferOverride: true,
                transferGroupId: groupId,
                ...(row.isManualCategory
                  ? {}
                  : {
                      category: 'Transfert interne',
                      categoryId: TRANSFERS_ROOT_CATEGORY_ID,
                      subcategoryId: INTERNAL_TRANSFER_SUBCATEGORY_ID,
                      categorySource: 'manual',
                      aiReviewStatus: 'none',
                    }),
                revision: rev,
                updatedAt: now,
              })
              .where(eq(transactions.id, row.id));
          } else {
            await dbTx
              .update(transactions)
              .set({
                isInternalTransfer: false,
                isManualTransferOverride: true,
                transferGroupId: null,
                revision: rev,
                updatedAt: now,
              })
              .where(eq(transactions.id, row.id));
          }
        }

        return {
          ok: true,
          data: {
            resolved_pair_key: `${input.debit_tx_id}:${input.credit_tx_id}`,
            action: input.action,
            transfer_group_id: groupId,
            latest_revision: latestRev,
          },
        } as const;
      });
    },

    async unmarkTransferGroup(transferGroupId) {
      return clients.poolDb.transaction(async (dbTx) => {
        const rows = await dbTx
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.transferGroupId, transferGroupId),
              isNull(transactions.deletedAt),
            ),
          );

        if (rows.length === 0) {
          return {
            ok: false,
            reason: 'not_found',
            message: `Groupe de transfert introuvable : ${transferGroupId}.`,
          } as const;
        }

        const now = new Date();
        let latestRev = toSyncRevision(0);
        for (const row of rows) {
          const rev = await allocateNextRevision(dbTx);
          latestRev = toSyncRevision(Math.max(latestRev, rev));
          const resetTransferCat =
            row.category === 'Transfert interne' ||
            row.subcategoryId === INTERNAL_TRANSFER_SUBCATEGORY_ID;

          await dbTx
            .update(transactions)
            .set({
              isInternalTransfer: false,
              isManualTransferOverride: true,
              transferGroupId: null,
              ...(resetTransferCat
                ? {
                    category: 'Non catégorisé',
                    categoryId: UNCATEGORIZED_CATEGORY_ID,
                    subcategoryId: null,
                    categorySource: 'uncategorized',
                  }
                : {}),
              revision: rev,
              updatedAt: now,
            })
            .where(eq(transactions.id, row.id));
        }

        return {
          ok: true,
          data: {
            unmarked_count: rows.length,
            latest_revision: latestRev,
          },
        } as const;
      });
    },
  };

  async function resolveCategoryDualWriteInTx(
    tx: NeonTx,
    input: {
      readonly categoryId?: CategoryId | null | undefined;
      readonly subcategoryId?: CategoryId | null | undefined;
      readonly categoryLabel?: string | undefined;
    },
  ): Promise<{
    readonly categoryId: CategoryId | null;
    readonly subcategoryId: CategoryId | null;
    readonly label: string;
  }> {
    if (input.subcategoryId !== undefined && input.subcategoryId !== null) {
      const subRows = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.id, input.subcategoryId), isNull(categories.deletedAt)))
        .limit(1);
      const sub = subRows[0];
      if (sub !== undefined) {
        const resolvedCatId =
          sub.parentId !== null
            ? parseCategoryId(sub.parentId)
            : input.categoryId !== undefined && input.categoryId !== null
              ? input.categoryId
              : parseCategoryId(sub.id);
        return {
          categoryId: resolvedCatId,
          subcategoryId: sub.parentId !== null ? parseCategoryId(sub.id) : null,
          label: input.categoryLabel?.trim() || sub.name,
        };
      }
    }

    if (input.categoryId !== undefined && input.categoryId !== null) {
      const catRows = await tx
        .select()
        .from(categories)
        .where(and(eq(categories.id, input.categoryId), isNull(categories.deletedAt)))
        .limit(1);
      const cat = catRows[0];
      if (cat !== undefined) {
        if (cat.parentId !== null) {
          return {
            categoryId: parseCategoryId(cat.parentId),
            subcategoryId: parseCategoryId(cat.id),
            label: input.categoryLabel?.trim() || cat.name,
          };
        }
        return {
          categoryId: parseCategoryId(cat.id),
          subcategoryId: null,
          label: input.categoryLabel?.trim() || cat.name,
        };
      }
    }

    if (input.categoryId === null) {
      return {
        categoryId: null,
        subcategoryId: null,
        label: input.categoryLabel?.trim() || 'Non catégorisé',
      };
    }

    const trimmedLabel = input.categoryLabel?.trim();
    if (trimmedLabel !== undefined && trimmedLabel.length > 0) {
      const matchingRows = await tx
        .select()
        .from(categories)
        .where(
          and(
            isNull(categories.deletedAt),
            sql`lower(trim(${categories.name})) = lower(trim(${trimmedLabel}))`,
          ),
        )
        .orderBy(asc(categories.sortOrder))
        .limit(5);
      const match = matchingRows.find((r) => r.parentId === null) ?? matchingRows[0];
      if (match !== undefined) {
        if (match.parentId !== null) {
          return {
            categoryId: parseCategoryId(match.parentId),
            subcategoryId: parseCategoryId(match.id),
            label: trimmedLabel,
          };
        }
        return {
          categoryId: parseCategoryId(match.id),
          subcategoryId: null,
          label: trimmedLabel,
        };
      }
      return {
        categoryId: null,
        subcategoryId: null,
        label: trimmedLabel,
      };
    }

    return {
      categoryId: UNCATEGORIZED_CATEGORY_ID,
      subcategoryId: null,
      label: 'Non catégorisé',
    };
  }

  async function patchTransactionInTx(
    tx: NeonTx,
    id: TransactionId,
    patch: TransactionPatchInput,
  ): Promise<PatchTransactionResult> {
    const existingRows = await tx
      .select({
        txRow: transactions,
        account: accounts,
      })
      .from(transactions)
      .innerJoin(accounts, eq(transactions.accountId, accounts.id))
      .where(and(eq(transactions.id, id), isNull(transactions.deletedAt)))
      .limit(1);

    const existing = existingRows[0];
    if (existing === undefined) {
      return { ok: false, reason: 'not_found' };
    }

    const now = new Date();
    let highestRevision = await allocateNextRevision(tx);

    const updatePayload: Partial<typeof transactions.$inferInsert> = {
      updatedAt: now,
      revision: highestRevision,
    };

    if (
      patch.category !== undefined ||
      patch.category_id !== undefined ||
      patch.subcategory_id !== undefined
    ) {
      const resolved = await resolveCategoryDualWriteInTx(tx, {
        categoryId: patch.category_id,
        subcategoryId: patch.subcategory_id,
        categoryLabel: patch.category,
      });
      updatePayload.category = resolved.label;
      updatePayload.categoryId = resolved.categoryId;
      updatePayload.subcategoryId = resolved.subcategoryId;
      updatePayload.categorySource = 'manual';
      updatePayload.isManualCategory = true;
      updatePayload.matchedRuleId = null;
    } else if (patch.is_manual_category !== undefined) {
      updatePayload.isManualCategory = patch.is_manual_category;
    }

    if (patch.is_internal_transfer !== undefined) {
      updatePayload.isInternalTransfer = patch.is_internal_transfer;
      updatePayload.isManualTransferOverride = true;
      if (!patch.is_internal_transfer) {
        updatePayload.transferGroupId = null;
      }
    }

    const [updatedTx] = await tx
      .update(transactions)
      .set(updatePayload)
      .where(eq(transactions.id, id))
      .returning();

    if (updatedTx === undefined) {
      return { ok: false, reason: 'not_found' };
    }

    let noteView: { content: string; updated_at: string } | null = null;
    if (patch.note !== undefined) {
      const noteRev = await allocateNextRevision(tx);
      highestRevision = noteRev;
      if (patch.note === null) {
        await tx
          .update(transactionNotes)
          .set({ deletedAt: now, updatedAt: now, revision: noteRev })
          .where(eq(transactionNotes.transactionId, id));
        noteView = null;
      } else {
        const [upsertedNote] = await tx
          .insert(transactionNotes)
          .values({
            transactionId: id,
            content: patch.note,
            revision: noteRev,
            updatedAt: now,
            deletedAt: null,
          })
          .onConflictDoUpdate({
            target: transactionNotes.transactionId,
            set: {
              content: patch.note,
              revision: noteRev,
              updatedAt: now,
              deletedAt: null,
            },
          })
          .returning();
        if (upsertedNote !== undefined) {
          noteView = {
            content: upsertedNote.content,
            updated_at: upsertedNote.updatedAt.toISOString(),
          };
        }
      }
    } else {
      const currentNoteRows = await tx
        .select()
        .from(transactionNotes)
        .where(and(eq(transactionNotes.transactionId, id), isNull(transactionNotes.deletedAt)))
        .limit(1);
      const currentNote = currentNoteRows[0];
      if (currentNote !== undefined) {
        noteView = {
          content: currentNote.content,
          updated_at: currentNote.updatedAt.toISOString(),
        };
      }
    }

    const detail: TransactionDetail = {
      id: parseTransactionId(updatedTx.id),
      account_id: parseAccountId(updatedTx.accountId),
      bank: existing.account.bank,
      account_type: existing.account.accountType,
      account_nickname: existing.account.nickname,
      external_ref_masked: existing.account.externalRefMasked,
      booking_date: updatedTx.bookingDate,
      value_date: updatedTx.valueDate,
      raw_label: updatedTx.rawLabel,
      clean_label: updatedTx.cleanLabel,
      amount_cents: toCents(updatedTx.amountCents),
      currency: updatedTx.currency,
      fx_rate_micro: toFxRateMicro(updatedTx.fxRateMicro),
      amount_eur_cents: toCents(updatedTx.amountEurCents),
      category: updatedTx.category,
      category_id: updatedTx.categoryId !== null ? parseCategoryId(updatedTx.categoryId) : null,
      subcategory_id:
        updatedTx.subcategoryId !== null ? parseCategoryId(updatedTx.subcategoryId) : null,
      category_source: updatedTx.categorySource,
      ai_review_status: updatedTx.aiReviewStatus,
      is_manual_category: updatedTx.isManualCategory,
      matched_rule_id:
        updatedTx.matchedRuleId !== null ? parseRuleId(updatedTx.matchedRuleId) : null,
      is_internal_transfer: updatedTx.isInternalTransfer,
      is_manual_transfer_override: updatedTx.isManualTransferOverride,
      transfer_group_id: updatedTx.transferGroupId,
      source_drive_file_id: updatedTx.sourceDriveFileId,
      note: noteView,
      revision: toSyncRevision(updatedTx.revision),
      updated_at: updatedTx.updatedAt.toISOString(),
    };

    return {
      ok: true,
      transaction: detail,
      latest_revision: highestRevision,
    };
  }

  const transactionsRepository: NonNullable<AppDependencies['transactionsRepository']> = {
    async listTransactions(filter) {
      const conditions = [isNull(transactions.deletedAt), isNull(accounts.deletedAt)];

      if (filter.bank !== undefined) {
        conditions.push(eq(accounts.bank, filter.bank));
      }
      if (filter.account_id !== undefined) {
        conditions.push(eq(transactions.accountId, filter.account_id));
      }
      if (filter.currency !== undefined) {
        conditions.push(eq(transactions.currency, filter.currency));
      }
      if (filter.from !== undefined) {
        conditions.push(gte(transactions.bookingDate, filter.from));
      }
      if (filter.to !== undefined) {
        conditions.push(lte(transactions.bookingDate, filter.to));
      }
      if (filter.has_notes === true) {
        const hasNoteCond = and(
          isNotNull(transactionNotes.id),
          isNull(transactionNotes.deletedAt),
        );
        if (hasNoteCond !== undefined) {
          conditions.push(hasNoteCond);
        }
      } else if (filter.has_notes === false) {
        const noNoteCond = or(
          isNull(transactionNotes.id),
          isNotNull(transactionNotes.deletedAt),
        );
        if (noNoteCond !== undefined) {
          conditions.push(noNoteCond);
        }
      }
      if (filter.search !== undefined) {
        const escaped = filter.search.replace(/[\\%_]/gu, '\\$&');
        const pattern = `%${escaped}%`;
        const searchCond = or(
          ilike(transactions.cleanLabel, pattern),
          ilike(transactions.rawLabel, pattern),
          ilike(transactionNotes.content, pattern),
        );
        if (searchCond !== undefined) {
          conditions.push(searchCond);
        }
      }

      const rows = await clients.httpDb
        .select({
          tx: transactions,
          account: accounts,
          note: transactionNotes,
        })
        .from(transactions)
        .innerJoin(accounts, eq(transactions.accountId, accounts.id))
        .leftJoin(
          transactionNotes,
          and(
            eq(transactionNotes.transactionId, transactions.id),
            isNull(transactionNotes.deletedAt),
          ),
        )
        .where(and(...conditions))
        .orderBy(desc(transactions.bookingDate), desc(transactions.revision))
        .limit(filter.limit);

      const latestRevision = await fetchLatestSyncRevision(clients);

      const items: TransactionDetail[] = rows.map(({ tx, account, note }) => ({
        id: parseTransactionId(tx.id),
        account_id: parseAccountId(tx.accountId),
        bank: account.bank,
        account_type: account.accountType,
        account_nickname: account.nickname,
        external_ref_masked: account.externalRefMasked,
        booking_date: tx.bookingDate,
        value_date: tx.valueDate,
        raw_label: tx.rawLabel,
        clean_label: tx.cleanLabel,
        amount_cents: toCents(tx.amountCents),
        currency: tx.currency,
        fx_rate_micro: toFxRateMicro(tx.fxRateMicro),
        amount_eur_cents: toCents(tx.amountEurCents),
        category: tx.category,
        category_id: tx.categoryId !== null ? parseCategoryId(tx.categoryId) : null,
        subcategory_id: tx.subcategoryId !== null ? parseCategoryId(tx.subcategoryId) : null,
        category_source: tx.categorySource,
        ai_review_status: tx.aiReviewStatus,
        is_manual_category: tx.isManualCategory,
        matched_rule_id: tx.matchedRuleId !== null ? parseRuleId(tx.matchedRuleId) : null,
        is_internal_transfer: tx.isInternalTransfer,
        is_manual_transfer_override: tx.isManualTransferOverride,
        transfer_group_id: tx.transferGroupId,
        source_drive_file_id: tx.sourceDriveFileId,
        note:
          note !== null && note.deletedAt === null
            ? { content: note.content, updated_at: note.updatedAt.toISOString() }
            : null,
        revision: toSyncRevision(tx.revision),
        updated_at: tx.updatedAt.toISOString(),
      }));

      return {
        items,
        total_count: items.length,
        latest_revision: latestRevision,
      };
    },

    async patchTransaction(id, patch) {
      return clients.poolDb.transaction((tx) => patchTransactionInTx(tx, id, patch));
    },
  };

  async function runRuleRecalcInTx(
    tx: Parameters<Parameters<NeonClients['poolDb']['transaction']>[0]>[0],
    options?: { readonly protectInternalTransfers?: boolean | undefined },
  ): Promise<{ updatedCount: number; skippedProtectedCount: number; latestRevision: SyncRevision | null }> {
    const [ruleRows, txRows] = await Promise.all([
      tx
        .select()
        .from(categorizationRules)
        .where(isNull(categorizationRules.deletedAt))
        .orderBy(
          asc(categorizationRules.priority),
          asc(categorizationRules.createdAt),
          asc(categorizationRules.id),
        ),
      tx
        .select({
          tx: transactions,
          account: accounts,
        })
        .from(transactions)
        .innerJoin(accounts, eq(transactions.accountId, accounts.id))
        .where(isNull(transactions.deletedAt)),
    ]);

    const evalRules: RuleEvalRule[] = ruleRows.map((r) => ({
      id: parseRuleId(r.id),
      priority: r.priority,
      bank_filter: r.bankFilter,
      account_id_filter: r.accountIdFilter !== null ? parseAccountId(r.accountIdFilter) : null,
      account_type_filter: r.accountTypeFilter,
      match_mode: r.matchMode,
      pattern: r.pattern,
      target_category: r.targetCategory,
      target_category_id: r.targetCategoryId !== null ? parseCategoryId(r.targetCategoryId) : null,
      target_subcategory_id:
        r.targetSubcategoryId !== null ? parseCategoryId(r.targetSubcategoryId) : null,
      mark_as_internal_transfer: r.markAsInternalTransfer,
      is_active: r.isActive,
      deleted_at: r.deletedAt,
      created_at_ms: r.createdAt.getTime(),
    }));

    const evalTxs: RuleEvalTransaction[] = txRows.map(({ tx: t, account }) => ({
      id: parseTransactionId(t.id),
      account_id: parseAccountId(t.accountId),
      bank: account.bank,
      account_type: account.accountType,
      raw_label: t.rawLabel,
      clean_label: t.cleanLabel,
      category: t.category,
      matched_rule_id: t.matchedRuleId !== null ? parseRuleId(t.matchedRuleId) : null,
      is_manual_category: t.isManualCategory,
      is_internal_transfer: t.isInternalTransfer,
      is_manual_transfer_override:
        t.isManualTransferOverride ||
        (options?.protectInternalTransfers === true && t.isInternalTransfer),
      transfer_group_id: t.transferGroupId,
      deleted_at: t.deletedAt,
    }));
    const pendingReviewTxIds = new Set(
      txRows
        .filter(({ tx: t }) => t.aiReviewStatus === 'pending_review')
        .map(({ tx: t }) => t.id),
    );

    const plan = computeRuleReapplication(evalRules, evalTxs);
    const now = new Date();
    let latestRevision: SyncRevision | null = null;

    const CHUNK_SIZE = 400;
    for (let offset = 0; offset < plan.changes.length; offset += CHUNK_SIZE) {
      const chunk = plan.changes.slice(offset, offset + CHUNK_SIZE);
      const valueRows = sql.join(
        chunk.map((change) => {
          const nextCategoryId =
            change.nextMatchedRuleId !== null
              ? (change.nextTargetCategoryId ?? null)
              : UNCATEGORIZED_CATEGORY_ID;
          const nextSubcategoryId =
            change.nextMatchedRuleId !== null ? (change.nextTargetSubcategoryId ?? null) : null;
          const nextCategorySource =
            change.nextMatchedRuleId !== null ? 'rule' : 'uncategorized';
          const shouldClearPendingReview =
            change.nextMatchedRuleId !== null && pendingReviewTxIds.has(change.transactionId);
          return sql`(${change.transactionId}::uuid, ${change.nextCategory}::text, ${nextCategoryId}::uuid, ${nextSubcategoryId}::uuid, ${nextCategorySource}::category_source_enum, ${change.nextMatchedRuleId}::uuid, ${change.nextIsInternalTransfer}::boolean, ${shouldClearPendingReview}::boolean)`;
        }),
        sql`, `,
      );

      const res = await tx.execute(sql`
        UPDATE transactions AS t
        SET
          category = v.next_category,
          category_id = v.next_category_id,
          subcategory_id = v.next_subcategory_id,
          category_source = v.next_category_source,
          matched_rule_id = v.next_matched_rule_id,
          is_internal_transfer = v.next_is_internal_transfer,
          ai_review_status = CASE WHEN v.clear_pending_review THEN 'accepted'::ai_review_status_enum ELSE t.ai_review_status END,
          revision = nextval('sync_revision_seq'),
          updated_at = ${now}
        FROM (VALUES ${valueRows}) AS v(
          tx_id,
          next_category,
          next_category_id,
          next_subcategory_id,
          next_category_source,
          next_matched_rule_id,
          next_is_internal_transfer,
          clear_pending_review
        )
        WHERE t.id = v.tx_id
        RETURNING t.revision
      `);
      for (const row of res.rows) {
        const revVal = Number((row as { revision?: number | string }).revision ?? 0);
        if (Number.isFinite(revVal) && (latestRevision === null || revVal > latestRevision)) {
          latestRevision = toSyncRevision(revVal);
        }
      }
    }

    return {
      updatedCount: plan.changes.length,
      skippedProtectedCount: plan.skippedProtectedCount,
      latestRevision,
    };
  }

  function mapRuleView(
    row: typeof categorizationRules.$inferSelect,
    matchedCount: number,
  ): RuleView {
    return {
      id: parseRuleId(row.id),
      name: row.name,
      priority: row.priority,
      bank_filter: row.bankFilter,
      account_id_filter: row.accountIdFilter !== null ? parseAccountId(row.accountIdFilter) : null,
      account_type_filter: row.accountTypeFilter,
      match_mode: row.matchMode,
      pattern: row.pattern,
      target_category: row.targetCategory,
      target_category_id:
        row.targetCategoryId !== null ? parseCategoryId(row.targetCategoryId) : null,
      target_subcategory_id:
        row.targetSubcategoryId !== null ? parseCategoryId(row.targetSubcategoryId) : null,
      mark_as_internal_transfer: row.markAsInternalTransfer,
      is_active: row.isActive,
      matched_transactions_count: matchedCount,
      revision: toSyncRevision(row.revision),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  const rulesRepository: NonNullable<AppDependencies['rulesRepository']> = {
    async listRules() {
      const [rows, countRows, latestRevision] = await Promise.all([
        clients.httpDb
          .select()
          .from(categorizationRules)
          .where(isNull(categorizationRules.deletedAt))
          .orderBy(
            asc(categorizationRules.priority),
            asc(categorizationRules.createdAt),
            asc(categorizationRules.id),
          ),
        clients.httpDb
          .select({
            ruleId: transactions.matchedRuleId,
            count: sql<number>`count(*)::int`,
          })
          .from(transactions)
          .where(and(isNull(transactions.deletedAt), isNotNull(transactions.matchedRuleId)))
          .groupBy(transactions.matchedRuleId),
        fetchLatestSyncRevision(clients),
      ]);

      const countMap = new Map<string, number>();
      for (const cRow of countRows) {
        if (cRow.ruleId !== null) {
          countMap.set(cRow.ruleId, cRow.count);
        }
      }

      return {
        rules: rows.map((row) => mapRuleView(row, countMap.get(row.id) ?? 0)),
        latest_revision: latestRevision,
      };
    },

    async createRule(input) {
      return clients.poolDb.transaction(async (tx) => {
        const ruleRev = await allocateNextRevision(tx);
        const now = new Date();
        const resolvedTarget = await resolveCategoryDualWriteInTx(tx, {
          categoryId: input.target_category_id,
          subcategoryId: input.target_subcategory_id,
          categoryLabel: input.target_category,
        });
        const [inserted] = await tx
          .insert(categorizationRules)
          .values({
            name: input.name,
            priority: input.priority,
            bankFilter: input.bank_filter,
            accountIdFilter: input.account_id_filter,
            accountTypeFilter: input.account_type_filter,
            matchMode: input.match_mode,
            pattern: input.pattern,
            targetCategory: resolvedTarget.label,
            targetCategoryId: resolvedTarget.categoryId,
            targetSubcategoryId: resolvedTarget.subcategoryId,
            markAsInternalTransfer: input.mark_as_internal_transfer,
            isActive: input.is_active,
            revision: ruleRev,
            updatedAt: now,
          })
          .returning();

        if (inserted === undefined) {
          throw new Error('Failed to insert categorization rule');
        }

        const recalc = await runRuleRecalcInTx(tx);
        const matchedCountRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(and(eq(transactions.matchedRuleId, inserted.id), isNull(transactions.deletedAt)));

        const matchedCount = matchedCountRows[0]?.count ?? 0;

        return {
          rule: mapRuleView(inserted, matchedCount),
          retroactive_stats: {
            updated_count: recalc.updatedCount,
            skipped_protected_count: recalc.skippedProtectedCount,
          },
          latest_revision: recalc.latestRevision ?? ruleRev,
        };
      });
    },

    async updateRule(id, input) {
      return clients.poolDb.transaction(async (tx) => {
        const existingRows = await tx
          .select()
          .from(categorizationRules)
          .where(and(eq(categorizationRules.id, id), isNull(categorizationRules.deletedAt)))
          .limit(1);

        const existing = existingRows[0];
        if (existing === undefined) {
          return { ok: false, reason: 'not_found' } as const;
        }

        const nextMode = input.match_mode ?? existing.matchMode;
        const nextPattern = input.pattern ?? existing.pattern;
        if (nextMode === 'regex' && !isSafeRegexPattern(nextPattern)) {
          return { ok: false, reason: 'invalid_regex' } as const;
        }

        const ruleRev = await allocateNextRevision(tx);
        const now = new Date();
        const updateSet: Partial<typeof categorizationRules.$inferInsert> = {
          revision: ruleRev,
          updatedAt: now,
        };
        if (input.name !== undefined) updateSet.name = input.name;
        if (input.priority !== undefined) updateSet.priority = input.priority;
        if (input.bank_filter !== undefined) updateSet.bankFilter = input.bank_filter;
        if (input.account_id_filter !== undefined) updateSet.accountIdFilter = input.account_id_filter;
        if (input.account_type_filter !== undefined) updateSet.accountTypeFilter = input.account_type_filter;
        if (input.match_mode !== undefined) updateSet.matchMode = input.match_mode;
        if (input.pattern !== undefined) updateSet.pattern = input.pattern;
        if (
          input.target_category !== undefined ||
          input.target_category_id !== undefined ||
          input.target_subcategory_id !== undefined
        ) {
          const resolvedTarget = await resolveCategoryDualWriteInTx(tx, {
            categoryId:
              input.target_category_id !== undefined
                ? input.target_category_id
                : existing.targetCategoryId !== null
                  ? parseCategoryId(existing.targetCategoryId)
                  : undefined,
            subcategoryId:
              input.target_subcategory_id !== undefined
                ? input.target_subcategory_id
                : existing.targetSubcategoryId !== null
                  ? parseCategoryId(existing.targetSubcategoryId)
                  : undefined,
            categoryLabel: input.target_category,
          });
          updateSet.targetCategory = resolvedTarget.label;
          updateSet.targetCategoryId = resolvedTarget.categoryId;
          updateSet.targetSubcategoryId = resolvedTarget.subcategoryId;
        }
        if (input.mark_as_internal_transfer !== undefined) {
          updateSet.markAsInternalTransfer = input.mark_as_internal_transfer;
        }
        if (input.is_active !== undefined) updateSet.isActive = input.is_active;

        const [updated] = await tx
          .update(categorizationRules)
          .set(updateSet)
          .where(eq(categorizationRules.id, id))
          .returning();

        if (updated === undefined) {
          return { ok: false, reason: 'not_found' } as const;
        }

        const recalc = await runRuleRecalcInTx(tx);
        const matchedCountRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(and(eq(transactions.matchedRuleId, updated.id), isNull(transactions.deletedAt)));

        return {
          ok: true,
          data: {
            rule: mapRuleView(updated, matchedCountRows[0]?.count ?? 0),
            retroactive_stats: {
              updated_count: recalc.updatedCount,
              skipped_protected_count: recalc.skippedProtectedCount,
            },
            latest_revision: recalc.latestRevision ?? ruleRev,
          },
        } as const;
      });
    },

    async deleteRule(id) {
      return clients.poolDb.transaction(async (tx) => {
        const delRev = await allocateNextRevision(tx);
        const now = new Date();
        const [deleted] = await tx
          .update(categorizationRules)
          .set({ deletedAt: now, updatedAt: now, revision: delRev })
          .where(and(eq(categorizationRules.id, id), isNull(categorizationRules.deletedAt)))
          .returning();

        if (deleted === undefined) {
          return { ok: false, reason: 'not_found' } as const;
        }

        const recalc = await runRuleRecalcInTx(tx);

        return {
          ok: true,
          data: {
            deleted_rule_id: parseRuleId(deleted.id),
            retroactive_stats: {
              updated_count: recalc.updatedCount,
              skipped_protected_count: recalc.skippedProtectedCount,
            },
            latest_revision: recalc.latestRevision ?? delRev,
          },
        } as const;
      });
    },

    async reorderRules(items) {
      return clients.poolDb.transaction(async (tx) => {
        const now = new Date();
        let latestRevision = await allocateNextRevision(tx);

        for (const item of items) {
          const rev = await allocateNextRevision(tx);
          latestRevision = rev;
          await tx
            .update(categorizationRules)
            .set({ priority: item.priority, revision: rev, updatedAt: now })
            .where(and(eq(categorizationRules.id, item.id), isNull(categorizationRules.deletedAt)));
        }

        const recalc = await runRuleRecalcInTx(tx);
        const [rows, countRows] = await Promise.all([
          tx
            .select()
            .from(categorizationRules)
            .where(isNull(categorizationRules.deletedAt))
            .orderBy(asc(categorizationRules.priority), asc(categorizationRules.createdAt)),
          tx
            .select({
              ruleId: transactions.matchedRuleId,
              count: sql<number>`count(*)::int`,
            })
            .from(transactions)
            .where(and(isNull(transactions.deletedAt), isNotNull(transactions.matchedRuleId)))
            .groupBy(transactions.matchedRuleId),
        ]);

        const countMap = new Map<string, number>();
        for (const cRow of countRows) {
          if (cRow.ruleId !== null) {
            countMap.set(cRow.ruleId, cRow.count);
          }
        }

        return {
          rules: rows.map((row) => mapRuleView(row, countMap.get(row.id) ?? 0)),
          retroactive_stats: {
            updated_count: recalc.updatedCount,
            skipped_protected_count: recalc.skippedProtectedCount,
          },
          latest_revision: recalc.latestRevision ?? latestRevision,
        };
      });
    },

    async reapplyRules() {
      return clients.poolDb.transaction(async (tx) => {
        const recalc = await runRuleRecalcInTx(tx);
        const latestRevision =
          recalc.latestRevision ?? (await fetchLatestSyncRevision(clients));
        return {
          retroactive_stats: {
            updated_count: recalc.updatedCount,
            skipped_protected_count: recalc.skippedProtectedCount,
          },
          latest_revision: latestRevision,
        };
      });
    },
  };

  function mapCategoryRow(row: typeof categories.$inferSelect): Category {
    return {
      id: parseCategoryId(row.id),
      parent_id: row.parentId !== null ? parseCategoryId(row.parentId) : null,
      name: row.name,
      slug: row.slug,
      budget_group: row.budgetGroup,
      color_token: row.colorToken,
      sort_order: row.sortOrder,
      is_system: row.isSystem,
      is_archived: row.isArchived,
      revision: toSyncRevision(row.revision),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  function mapCategoryView(
    row: typeof categories.$inferSelect,
    transactionCount: number,
  ): CategoryView {
    return {
      ...mapCategoryRow(row),
      transaction_count: transactionCount,
    };
  }

  async function resolveCategoryTargetInTx(
    tx: NeonTx,
    targetCategoryId: CategoryId,
    targetSubcategoryId: CategoryId | null | undefined,
  ): Promise<
    | {
        readonly ok: true;
        readonly categoryId: CategoryId;
        readonly subcategoryId: CategoryId | null;
        readonly label: string;
      }
    | { readonly ok: false }
  > {
    const [target] = await tx
      .select()
      .from(categories)
      .where(and(eq(categories.id, targetCategoryId), isNull(categories.deletedAt)))
      .limit(1);

    if (target === undefined) {
      return { ok: false };
    }

    if (targetSubcategoryId !== undefined && targetSubcategoryId !== null) {
      const [sub] = await tx
        .select()
        .from(categories)
        .where(
          and(
            eq(categories.id, targetSubcategoryId),
            eq(categories.parentId, target.id),
            isNull(categories.deletedAt),
          ),
        )
        .limit(1);
      if (sub === undefined) {
        return { ok: false };
      }
      return {
        ok: true,
        categoryId: parseCategoryId(target.id),
        subcategoryId: parseCategoryId(sub.id),
        label: sub.name,
      };
    }

    if (target.parentId !== null) {
      return {
        ok: true,
        categoryId: parseCategoryId(target.parentId),
        subcategoryId: parseCategoryId(target.id),
        label: target.name,
      };
    }

    return {
      ok: true,
      categoryId: parseCategoryId(target.id),
      subcategoryId: null,
      label: target.name,
    };
  }

  async function reassignCategoryReferencesInTx(
    tx: NeonTx,
    sourceIds: readonly string[],
    target: {
      readonly categoryId: CategoryId;
      readonly subcategoryId: CategoryId | null;
      readonly label: string;
    },
    now: Date,
  ): Promise<number> {
    if (sourceIds.length === 0) {
      return 0;
    }

    const txCond = and(
      isNull(transactions.deletedAt),
      or(
        inArray(transactions.categoryId, [...sourceIds]),
        inArray(transactions.subcategoryId, [...sourceIds]),
      ),
    );
    const matchingTxs = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(txCond);

    if (matchingTxs.length > 0) {
      await tx
        .update(transactions)
        .set({
          category: target.label,
          categoryId: target.categoryId,
          subcategoryId: target.subcategoryId,
          revision: sql<number>`nextval('sync_revision_seq')`,
          updatedAt: now,
        })
        .where(txCond);
    }

    await tx
      .update(transactions)
      .set({
        aiSuggestedCategoryId: null,
        aiSuggestedSubcategoryId: null,
      })
      .where(
        and(
          isNull(transactions.deletedAt),
          or(
            inArray(transactions.aiSuggestedCategoryId, [...sourceIds]),
            inArray(transactions.aiSuggestedSubcategoryId, [...sourceIds]),
          ),
        ),
      );

    const ruleCond = and(
      isNull(categorizationRules.deletedAt),
      or(
        inArray(categorizationRules.targetCategoryId, [...sourceIds]),
        inArray(categorizationRules.targetSubcategoryId, [...sourceIds]),
      ),
    );
    const matchingRules = await tx
      .select({ id: categorizationRules.id })
      .from(categorizationRules)
      .where(ruleCond);

    if (matchingRules.length > 0) {
      const ruleRev = await allocateNextRevision(tx);
      await tx
        .update(categorizationRules)
        .set({
          targetCategory: target.label,
          targetCategoryId: target.categoryId,
          targetSubcategoryId: target.subcategoryId,
          revision: ruleRev,
          updatedAt: now,
        })
        .where(ruleCond);
    }

    return matchingTxs.length;
  }

  const categoriesRepository: CategoriesRepository = {
    async listCategories(options) {
      const includeArchived = options?.include_archived ?? false;
      const catConditions = [isNull(categories.deletedAt)];
      if (!includeArchived) {
        catConditions.push(eq(categories.isArchived, false));
      }

      const [rows, txCountRows, latestRevision] = await Promise.all([
        clients.httpDb
          .select()
          .from(categories)
          .where(and(...catConditions))
          .orderBy(asc(categories.sortOrder), asc(categories.name)),
        clients.httpDb
          .select({
            categoryId: transactions.categoryId,
            subcategoryId: transactions.subcategoryId,
            count: sql<number>`count(*)::int`,
          })
          .from(transactions)
          .where(isNull(transactions.deletedAt))
          .groupBy(transactions.categoryId, transactions.subcategoryId),
        fetchLatestSyncRevision(clients),
      ]);

      const rootCounts = new Map<string, number>();
      const subCounts = new Map<string, number>();
      for (const row of txCountRows) {
        if (row.categoryId !== null) {
          rootCounts.set(row.categoryId, (rootCounts.get(row.categoryId) ?? 0) + row.count);
        }
        if (row.subcategoryId !== null) {
          subCounts.set(row.subcategoryId, (subCounts.get(row.subcategoryId) ?? 0) + row.count);
        }
      }

      return {
        categories: rows.map((row) =>
          mapCategoryView(
            row,
            row.parentId === null ? (rootCounts.get(row.id) ?? 0) : (subCounts.get(row.id) ?? 0),
          ),
        ),
        latest_revision: latestRevision,
      };
    },

    async createCategory(input) {
      return clients.poolDb.transaction(async (tx) => {
        let parentSlug: string | undefined;
        if (input.parent_id !== null) {
          const [parent] = await tx
            .select()
            .from(categories)
            .where(and(eq(categories.id, input.parent_id), isNull(categories.deletedAt)))
            .limit(1);

          if (parent === undefined) {
            return {
              ok: false,
              reason: 'parent_not_found',
              message: 'Catégorie parente introuvable.',
            } as const;
          }

          const depthCheck = validateCategoryParentDepth({ parent_id: parent.parentId });
          if (!depthCheck.ok) {
            return {
              ok: false,
              reason: 'depth_exceeded',
              message: depthCheck.message,
            } as const;
          }
          parentSlug = parent.slug;
        }

        const slug = slugifyCategoryName(input.name, parentSlug);
        const siblingCond =
          input.parent_id === null
            ? isNull(categories.parentId)
            : eq(categories.parentId, input.parent_id);

        const conflicts = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(
            and(
              isNull(categories.deletedAt),
              or(
                eq(categories.slug, slug),
                and(
                  siblingCond,
                  sql`lower(trim(${categories.name})) = lower(trim(${input.name}))`,
                ),
              ),
            ),
          )
          .limit(1);

        if (conflicts.length > 0) {
          return {
            ok: false,
            reason: 'conflict',
            message: 'Une catégorie avec ce nom ou ce slug existe déjà à ce niveau.',
          } as const;
        }

        const rev = await allocateNextRevision(tx);
        const now = new Date();
        const [inserted] = await tx
          .insert(categories)
          .values({
            parentId: input.parent_id,
            name: input.name,
            slug,
            budgetGroup: input.budget_group,
            colorToken: input.color_token,
            sortOrder: input.sort_order,
            isSystem: false,
            isArchived: false,
            revision: rev,
            updatedAt: now,
          })
          .returning();

        if (inserted === undefined) {
          throw new Error('Failed to insert category');
        }

        return {
          ok: true,
          data: {
            category: mapCategoryView(inserted, 0),
            latest_revision: rev,
          },
        } as const;
      });
    },

    async updateCategory(id, input) {
      return clients.poolDb.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
          .limit(1);

        if (existing === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Catégorie introuvable.',
          } as const;
        }

        const now = new Date();
        const updateSet: Partial<typeof categories.$inferInsert> = {
          updatedAt: now,
        };

        if (input.name !== undefined) {
          let nextSlug = existing.slug;
          if (!existing.isSystem) {
            let parentSlug: string | undefined;
            if (existing.parentId !== null) {
              const [parent] = await tx
                .select({ slug: categories.slug })
                .from(categories)
                .where(eq(categories.id, existing.parentId))
                .limit(1);
              parentSlug = parent?.slug;
            }
            nextSlug = slugifyCategoryName(input.name, parentSlug);
          }

          const siblingCond =
            existing.parentId === null
              ? isNull(categories.parentId)
              : eq(categories.parentId, existing.parentId);

          const conflicts = await tx
            .select({ id: categories.id })
            .from(categories)
            .where(
              and(
                isNull(categories.deletedAt),
                ne(categories.id, id),
                or(
                  ...(!existing.isSystem ? [eq(categories.slug, nextSlug)] : []),
                  and(
                    siblingCond,
                    sql`lower(trim(${categories.name})) = lower(trim(${input.name}))`,
                  ),
                ),
              ),
            )
            .limit(1);

          if (conflicts.length > 0) {
            return {
              ok: false,
              reason: 'conflict',
              message: 'Une catégorie avec ce nom ou ce slug existe déjà à ce niveau.',
            } as const;
          }

          updateSet.name = input.name;
          updateSet.slug = nextSlug;
        }

        if (input.budget_group !== undefined) updateSet.budgetGroup = input.budget_group;
        if (input.color_token !== undefined) updateSet.colorToken = input.color_token;
        if (input.sort_order !== undefined) updateSet.sortOrder = input.sort_order;
        if (input.is_archived !== undefined) updateSet.isArchived = input.is_archived;

        const catRev = await allocateNextRevision(tx);
        updateSet.revision = catRev;

        const [updated] = await tx
          .update(categories)
          .set(updateSet)
          .where(eq(categories.id, id))
          .returning();

        if (updated === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Catégorie introuvable.',
          } as const;
        }

        let updatedTxCount = 0;
        let latestRevision = catRev;

        if (input.name !== undefined && updated.name !== existing.name) {
          const txCond =
            updated.parentId === null
              ? and(
                  isNull(transactions.deletedAt),
                  eq(transactions.categoryId, id),
                  isNull(transactions.subcategoryId),
                )
              : and(isNull(transactions.deletedAt), eq(transactions.subcategoryId, id));

          const matchingTxs = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(txCond);

          if (matchingTxs.length > 0) {
            await tx
              .update(transactions)
              .set({
                category: updated.name,
                revision: sql<number>`nextval('sync_revision_seq')`,
                updatedAt: now,
              })
              .where(txCond);
            latestRevision = await allocateNextRevision(tx);
            updatedTxCount = matchingTxs.length;
          }

          const ruleCond =
            updated.parentId === null
              ? and(
                  isNull(categorizationRules.deletedAt),
                  eq(categorizationRules.targetCategoryId, id),
                  isNull(categorizationRules.targetSubcategoryId),
                )
              : and(
                  isNull(categorizationRules.deletedAt),
                  eq(categorizationRules.targetSubcategoryId, id),
                );

          const matchingRules = await tx
            .select({ id: categorizationRules.id })
            .from(categorizationRules)
            .where(ruleCond);

          if (matchingRules.length > 0) {
            const ruleRev = await allocateNextRevision(tx);
            latestRevision = ruleRev;
            await tx
              .update(categorizationRules)
              .set({ targetCategory: updated.name, revision: ruleRev, updatedAt: now })
              .where(ruleCond);
          }
        }

        const countWhere =
          updated.parentId === null
            ? and(isNull(transactions.deletedAt), eq(transactions.categoryId, id))
            : and(isNull(transactions.deletedAt), eq(transactions.subcategoryId, id));
        const [countRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(countWhere);

        return {
          ok: true,
          data: {
            category: mapCategoryView(updated, countRow?.count ?? 0),
            updated_transactions_count: updatedTxCount,
            latest_revision: latestRevision,
          },
        } as const;
      });
    },

    async mergeCategory(id, input) {
      if (id === input.target_category_id) {
        return {
          ok: false,
          reason: 'same_category',
          message: 'La catégorie cible doit être différente de la catégorie source.',
        } as const;
      }

      return clients.poolDb.transaction(async (tx) => {
        const [source] = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
          .limit(1);

        if (source === undefined) {
          return {
            ok: false,
            reason: 'source_not_found',
            message: 'Catégorie source introuvable.',
          } as const;
        }

        if (isProtectedSystemCategory(source)) {
          return {
            ok: false,
            reason: 'protected_or_has_children',
            message: 'Impossible de fusionner une catégorie système protégée.',
          } as const;
        }

        const resolvedTarget = await resolveCategoryTargetInTx(
          tx,
          input.target_category_id,
          input.target_subcategory_id,
        );
        if (!resolvedTarget.ok) {
          return {
            ok: false,
            reason: 'target_not_found',
            message: 'Catégorie cible introuvable.',
          } as const;
        }

        const activeChildren = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.parentId, id), isNull(categories.deletedAt)));

        const now = new Date();
        const extraReassignIds: string[] = [];

        if (activeChildren.length > 0) {
          if (resolvedTarget.subcategoryId !== null) {
            return {
              ok: false,
              reason: 'depth_exceeded',
              message: 'Impossible de fusionner une catégorie parente avec sous-catégories vers une sous-catégorie.',
            } as const;
          }

          const [targetRoot] = await tx
            .select()
            .from(categories)
            .where(eq(categories.id, resolvedTarget.categoryId))
            .limit(1);
          const targetChildren = await tx
            .select()
            .from(categories)
            .where(
              and(
                eq(categories.parentId, resolvedTarget.categoryId),
                isNull(categories.deletedAt),
              ),
            );
          const targetChildrenByLowerName = new Map(
            targetChildren.map((c) => [c.name.trim().toLowerCase(), c]),
          );

          for (const child of activeChildren) {
            const colliding = targetChildrenByLowerName.get(child.name.trim().toLowerCase());
            if (colliding !== undefined) {
              await reassignCategoryReferencesInTx(
                tx,
                [child.id],
                {
                  categoryId: resolvedTarget.categoryId,
                  subcategoryId: parseCategoryId(colliding.id),
                  label: colliding.name,
                },
                now,
              );
              const childDelRev = await allocateNextRevision(tx);
              await tx
                .update(categories)
                .set({ deletedAt: now, updatedAt: now, revision: childDelRev })
                .where(eq(categories.id, child.id));
            } else {
              const reparentRev = await allocateNextRevision(tx);
              const nextChildSlug = slugifyCategoryName(child.name, targetRoot?.slug);
              await tx
                .update(categories)
                .set({
                  parentId: resolvedTarget.categoryId,
                  slug: nextChildSlug,
                  revision: reparentRev,
                  updatedAt: now,
                })
                .where(eq(categories.id, child.id));
              // Also keep parent category_id aligned on transactions belonging to reparented child
              await tx
                .update(transactions)
                .set({
                  categoryId: resolvedTarget.categoryId,
                  revision: reparentRev,
                  updatedAt: now,
                })
                .where(and(isNull(transactions.deletedAt), eq(transactions.subcategoryId, child.id)));
              await tx
                .update(categorizationRules)
                .set({
                  targetCategoryId: resolvedTarget.categoryId,
                  revision: reparentRev,
                  updatedAt: now,
                })
                .where(
                  and(
                    isNull(categorizationRules.deletedAt),
                    eq(categorizationRules.targetSubcategoryId, child.id),
                  ),
                );
            }
          }
        }

        const reassignedCount = await reassignCategoryReferencesInTx(
          tx,
          [source.id, ...extraReassignIds],
          resolvedTarget,
          now,
        );

        const delRev = await allocateNextRevision(tx);
        await tx
          .update(categories)
          .set({ deletedAt: now, updatedAt: now, revision: delRev })
          .where(eq(categories.id, id));

        return {
          ok: true,
          data: {
            merged_from_id: id,
            target_category_id: input.target_category_id,
            reassigned_transactions_count: reassignedCount,
            latest_revision: delRev,
          },
        } as const;
      });
    },

    async deleteCategory(id, input) {
      return clients.poolDb.transaction(async (tx) => {
        const [source] = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
          .limit(1);

        if (source === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Catégorie introuvable.',
          } as const;
        }

        if (isProtectedSystemCategory(source)) {
          return {
            ok: false,
            reason: 'has_children_or_system',
            message: 'Impossible de supprimer une catégorie système protégée.',
          } as const;
        }

        const activeChildren = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(and(eq(categories.parentId, id), isNull(categories.deletedAt)))
          .limit(1);

        if (activeChildren.length > 0) {
          return {
            ok: false,
            reason: 'has_children_or_system',
            message: 'Impossible de supprimer une catégorie possédant des sous-catégories actives.',
          } as const;
        }

        const [txRefRows, ruleRefRows] = await Promise.all([
          tx
            .select({ count: sql<number>`count(*)::int` })
            .from(transactions)
            .where(
              and(
                isNull(transactions.deletedAt),
                or(eq(transactions.categoryId, id), eq(transactions.subcategoryId, id)),
              ),
            ),
          tx
            .select({ count: sql<number>`count(*)::int` })
            .from(categorizationRules)
            .where(
              and(
                isNull(categorizationRules.deletedAt),
                or(
                  eq(categorizationRules.targetCategoryId, id),
                  eq(categorizationRules.targetSubcategoryId, id),
                ),
              ),
            ),
        ]);

        const hasReferences =
          (txRefRows[0]?.count ?? 0) > 0 || (ruleRefRows[0]?.count ?? 0) > 0;
        const reassignTargetId = input?.reassign_to_category_id;

        if (reassignTargetId === id) {
          return {
            ok: false,
            reason: 'reassign_required',
            message: 'La catégorie de réaffectation doit être différente de la catégorie supprimée.',
          } as const;
        }

        if (hasReferences && reassignTargetId === undefined) {
          return {
            ok: false,
            reason: 'reassign_required',
            message: 'Cette catégorie est référencée : fournissez reassign_to_category_id.',
          } as const;
        }

        const now = new Date();
        let reassignedCount = 0;

        if (reassignTargetId !== undefined) {
          const resolvedTarget = await resolveCategoryTargetInTx(
            tx,
            reassignTargetId,
            input?.reassign_to_subcategory_id,
          );
          if (!resolvedTarget.ok) {
            return {
              ok: false,
              reason: 'target_not_found',
              message: 'Catégorie de réaffectation introuvable.',
            } as const;
          }
          reassignedCount = await reassignCategoryReferencesInTx(tx, [id], resolvedTarget, now);
        }

        const delRev = await allocateNextRevision(tx);
        await tx
          .update(categories)
          .set({ deletedAt: now, updatedAt: now, revision: delRev })
          .where(eq(categories.id, id));

        return {
          ok: true,
          data: {
            deleted_category_id: id,
            reassigned_transactions_count: reassignedCount,
            latest_revision: delRev,
          },
        } as const;
      });
    },
  };

  function mapAiRunRow(row: typeof aiCategorizationRuns.$inferSelect): AiCategorizationRun {
    const triggerSource = row.triggerSource === 'post_pdf_sync' ? 'post_pdf_sync' : 'manual_backfill';
    return AiCategorizationRunSchema.parse({
      id: row.id,
      status: row.status,
      trigger_source: triggerSource,
      model_used: row.modelUsed,
      total_candidates: row.totalCandidates,
      processed_count: row.processedCount,
      auto_applied_count: row.autoAppliedCount,
      queued_review_count: row.queuedReviewCount,
      failed_count: row.failedCount,
      last_error: row.lastError,
      started_at: row.startedAt.toISOString(),
      finished_at: row.finishedAt !== null ? row.finishedAt.toISOString() : null,
      updated_at: row.updatedAt.toISOString(),
    });
  }

  function mapAiRuleSuggestionRow(
    row: typeof aiRuleSuggestions.$inferSelect,
    catNamesById: ReadonlyMap<string, string>,
  ): AiRuleSuggestion {
    const targetCategoryName = catNamesById.get(row.targetCategoryId) ?? 'Non catégorisé';
    const targetSubcategoryName =
      row.targetSubcategoryId !== null ? (catNamesById.get(row.targetSubcategoryId) ?? null) : null;
    return AiRuleSuggestionSchema.parse({
      id: row.id,
      merchant_pattern: row.merchantPattern,
      match_mode: row.matchMode,
      target_category_id: row.targetCategoryId,
      target_subcategory_id: row.targetSubcategoryId,
      target_category_name: targetCategoryName,
      target_subcategory_name: targetSubcategoryName,
      sample_count: row.sampleCount,
      status: row.status,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      revision: toSyncRevision(row.revision),
    });
  }

  const aiCategorizationRepository: AiCategorizationRepository = {
    async getStatus(options) {
      const [runRows, pendingRows, eligibleRows] = await Promise.all([
        options?.run_id !== undefined
          ? clients.httpDb
              .select()
              .from(aiCategorizationRuns)
              .where(eq(aiCategorizationRuns.id, options.run_id))
              .limit(1)
          : clients.httpDb
              .select()
              .from(aiCategorizationRuns)
              .orderBy(desc(aiCategorizationRuns.startedAt))
              .limit(1),
        clients.httpDb
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(and(isNull(transactions.deletedAt), eq(transactions.aiReviewStatus, 'pending_review'))),
        clients.httpDb
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(
            and(
              isNull(transactions.deletedAt),
              eq(transactions.isManualCategory, false),
              eq(transactions.isInternalTransfer, false),
              isNull(transactions.matchedRuleId),
              eq(transactions.categorySource, 'uncategorized'),
              eq(transactions.aiReviewStatus, 'none'),
            ),
          ),
      ]);

      const runRow = runRows[0];
      return {
        run: runRow !== undefined ? mapAiRunRow(runRow) : null,
        pending_review_count: pendingRows[0]?.count ?? 0,
        uncategorized_eligible_count: eligibleRows[0]?.count ?? 0,
      };
    },

    async getReviewQueue(options) {
      const [txRows, pendingRows, catRows, accountRows] = await Promise.all([
        clients.httpDb
          .select()
          .from(transactions)
          .where(and(isNull(transactions.deletedAt), eq(transactions.aiReviewStatus, 'pending_review')))
          .orderBy(desc(transactions.bookingDate), desc(transactions.revision))
          .limit(options.limit)
          .offset(options.offset),
        clients.httpDb
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(and(isNull(transactions.deletedAt), eq(transactions.aiReviewStatus, 'pending_review'))),
        clients.httpDb
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(isNull(categories.deletedAt)),
        clients.httpDb
          .select({ id: accounts.id, bank: accounts.bank, nickname: accounts.nickname })
          .from(accounts)
          .where(isNull(accounts.deletedAt)),
      ]);

      const catNamesById = new Map<string, string>(catRows.map((c) => [c.id, c.name]));
      const accountById = new Map(accountRows.map((a) => [a.id, a]));
      const items: AiReviewItem[] = txRows.map((tx) => {
        const suggestedCatId = tx.aiSuggestedCategoryId ?? UNCATEGORIZED_CATEGORY_ID;
        const suggestedSubId = tx.aiSuggestedSubcategoryId;
        const account = accountById.get(tx.accountId);
        return AiReviewItemSchema.parse({
          transaction_id: tx.id,
          date: tx.bookingDate,
          clean_label: tx.cleanLabel,
          amount_cents: tx.amountCents,
          currency: tx.currency,
          amount_eur_cents: tx.amountEurCents,
          account_id: tx.accountId,
          ...(account !== undefined ? { bank: account.bank, account_nickname: account.nickname } : {}),
          suggested_category_id: suggestedCatId,
          suggested_subcategory_id: suggestedSubId,
          suggested_category_name: catNamesById.get(suggestedCatId) ?? 'Non catégorisé',
          suggested_subcategory_name:
            suggestedSubId !== null ? (catNamesById.get(suggestedSubId) ?? null) : null,
          ai_confidence_bp: tx.aiConfidenceBp ?? 0,
          ai_reason: tx.aiReason,
          ai_model: tx.aiModel,
          ai_review_status: tx.aiReviewStatus,
          updated_at: tx.updatedAt.toISOString(),
        });
      });

      return {
        items,
        total_pending: pendingRows[0]?.count ?? 0,
        limit: options.limit,
        offset: options.offset,
      };
    },

    async resolveReviewDecisions(decisions) {
      return clients.poolDb.transaction(async (tx) => {
        const activeCategories = await tx
          .select()
          .from(categories)
          .where(isNull(categories.deletedAt));
        const catById = new Map(activeCategories.map((c) => [c.id, c]));

        const now = new Date();
        let resolvedCount = 0;
        let createdRulesCount = 0;
        let latestRevision = toSyncRevision(0);

        for (const decision of decisions) {
          const [txRow] = await tx
            .select()
            .from(transactions)
            .where(and(eq(transactions.id, decision.transaction_id), isNull(transactions.deletedAt)))
            .limit(1);

          if (txRow === undefined) {
            return {
              ok: false,
              reason: 'not_found',
              message: `Transaction introuvable : ${decision.transaction_id}.`,
            } as const;
          }

          if (decision.action === 'reject') {
            const rev = await allocateNextRevision(tx);
            latestRevision = toSyncRevision(Math.max(latestRevision, rev));
            await tx
              .update(transactions)
              .set({
                category: 'Non catégorisé',
                categoryId: UNCATEGORIZED_CATEGORY_ID,
                subcategoryId: null,
                categorySource: 'uncategorized',
                aiReviewStatus: 'rejected',
                revision: rev,
                updatedAt: now,
              })
              .where(eq(transactions.id, txRow.id));
            resolvedCount += 1;
            continue;
          }

          let targetCatId: string | null = null;
          let targetSubId: string | null = null;
          let targetLabel = 'Non catégorisé';

          if (decision.action === 'accept') {
            if (txRow.aiSuggestedCategoryId === null) {
              return {
                ok: false,
                reason: 'invalid_decision',
                message: `Aucune suggestion IA à accepter pour ${txRow.id}.`,
              } as const;
            }
            const cat = catById.get(txRow.aiSuggestedCategoryId);
            if (cat === undefined) {
              return {
                ok: false,
                reason: 'invalid_decision',
                message: 'La catégorie suggérée par l’IA n’est plus active.',
              } as const;
            }
            if (txRow.aiSuggestedSubcategoryId !== null) {
              const sub = catById.get(txRow.aiSuggestedSubcategoryId);
              if (sub === undefined || sub.parentId !== cat.id) {
                return {
                  ok: false,
                  reason: 'invalid_decision',
                  message: 'La sous-catégorie suggérée par l’IA n’est plus valide.',
                } as const;
              }
              targetCatId = cat.id;
              targetSubId = sub.id;
              targetLabel = sub.name;
            } else if (cat.parentId !== null) {
              targetCatId = cat.parentId;
              targetSubId = cat.id;
              targetLabel = cat.name;
            } else {
              targetCatId = cat.id;
              targetSubId = null;
              targetLabel = cat.name;
            }
          } else {
            // decision.action === 'override'
            const requestedCatId = decision.category_id;
            if (requestedCatId === undefined) {
              return {
                ok: false,
                reason: 'invalid_decision',
                message: 'category_id est requis pour corriger la suggestion.',
              } as const;
            }
            const cat = catById.get(requestedCatId);
            if (cat === undefined) {
              return {
                ok: false,
                reason: 'invalid_decision',
                message: `Catégorie cible introuvable : ${requestedCatId}.`,
              } as const;
            }
            const requestedSubId = decision.subcategory_id ?? null;
            if (requestedSubId !== null) {
              const sub = catById.get(requestedSubId);
              if (sub === undefined || sub.parentId !== cat.id) {
                return {
                  ok: false,
                  reason: 'invalid_decision',
                  message: `Sous-catégorie cible invalide pour ${cat.name}.`,
                } as const;
              }
              targetCatId = cat.id;
              targetSubId = sub.id;
              targetLabel = sub.name;
            } else if (cat.parentId !== null) {
              targetCatId = cat.parentId;
              targetSubId = cat.id;
              targetLabel = cat.name;
            } else {
              targetCatId = cat.id;
              targetSubId = null;
              targetLabel = cat.name;
            }
          }

          const txRev = await allocateNextRevision(tx);
          latestRevision = toSyncRevision(Math.max(latestRevision, txRev));
          await tx
            .update(transactions)
            .set({
              category: targetLabel,
              categoryId: targetCatId,
              subcategoryId: targetSubId,
              categorySource: decision.action === 'accept' ? 'ai_validated' : 'manual',
              isManualCategory: true,
              matchedRuleId: null,
              aiReviewStatus: decision.action === 'accept' ? 'accepted' : 'rejected',
              revision: txRev,
              updatedAt: now,
            })
            .where(eq(transactions.id, txRow.id));
          resolvedCount += 1;

          if (decision.create_rule === true && targetCatId !== null) {
            const rawPattern =
              decision.rule_pattern?.trim() ||
              extractMerchantPatternForRule(txRow.cleanLabel) ||
              txRow.cleanLabel.trim();
            const pattern = rawPattern.slice(0, 200);
            if (pattern.length > 0) {
              const ruleRev = await allocateNextRevision(tx);
              latestRevision = toSyncRevision(Math.max(latestRevision, ruleRev));
              const [insertedRule] = await tx
                .insert(categorizationRules)
                .values({
                  name: pattern.slice(0, 100),
                  priority: 100,
                  bankFilter: null,
                  accountIdFilter: null,
                  accountTypeFilter: null,
                  matchMode: 'contains',
                  pattern,
                  targetCategory: targetLabel,
                  targetCategoryId: targetCatId,
                  targetSubcategoryId: targetSubId,
                  markAsInternalTransfer: false,
                  isActive: true,
                  revision: ruleRev,
                  updatedAt: now,
                })
                .returning();

              if (insertedRule !== undefined) {
                createdRulesCount += 1;
                const sugRev = await allocateNextRevision(tx);
                latestRevision = toSyncRevision(Math.max(latestRevision, sugRev));
                await tx
                  .update(aiRuleSuggestions)
                  .set({
                    status: 'accepted',
                    acceptedRuleId: insertedRule.id,
                    revision: sugRev,
                    updatedAt: now,
                  })
                  .where(
                    and(
                      eq(aiRuleSuggestions.status, 'pending'),
                      sql`lower(trim(${aiRuleSuggestions.merchantPattern})) = lower(trim(${pattern}))`,
                    ),
                  );
              }
            }
          }
        }

        let retroactiveUpdatedCount = 0;
        if (createdRulesCount > 0) {
          const recalc = await runRuleRecalcInTx(tx, { protectInternalTransfers: true });
          retroactiveUpdatedCount = recalc.updatedCount;
          if (recalc.latestRevision !== null) {
            latestRevision = toSyncRevision(Math.max(latestRevision, recalc.latestRevision));
          }
        }

        const [pendingRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(and(isNull(transactions.deletedAt), eq(transactions.aiReviewStatus, 'pending_review')));

        return {
          ok: true,
          data: {
            resolved_count: resolvedCount,
            created_rules_count: createdRulesCount,
            retroactive_updated_count: retroactiveUpdatedCount,
            current_revision: latestRevision,
            pending_review_count: pendingRow?.count ?? 0,
          },
        } as const;
      });
    },

    async listRuleSuggestions(options) {
      const targetStatus = options?.status ?? 'pending';
      const [rows, catRows] = await Promise.all([
        clients.httpDb
          .select()
          .from(aiRuleSuggestions)
          .where(eq(aiRuleSuggestions.status, targetStatus))
          .orderBy(desc(aiRuleSuggestions.sampleCount), desc(aiRuleSuggestions.updatedAt)),
        clients.httpDb
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(isNull(categories.deletedAt)),
      ]);

      const catNamesById = new Map<string, string>(catRows.map((c) => [c.id, c.name]));
      return {
        suggestions: rows.map((row) => mapAiRuleSuggestionRow(row, catNamesById)),
      };
    },

    async acceptRuleSuggestion(id) {
      return clients.poolDb.transaction(async (tx) => {
        const [suggestion] = await tx
          .select()
          .from(aiRuleSuggestions)
          .where(eq(aiRuleSuggestions.id, id))
          .limit(1);

        if (suggestion === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Suggestion de règle IA introuvable.',
          } as const;
        }

        if (suggestion.status !== 'pending') {
          return {
            ok: false,
            reason: 'already_resolved',
            message: 'Cette suggestion de règle IA a déjà été traitée.',
          } as const;
        }

        const activeCats = await tx
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(isNull(categories.deletedAt));
        const catNamesById = new Map<string, string>(activeCats.map((c) => [c.id, c.name]));

        const targetLabel =
          (suggestion.targetSubcategoryId !== null
            ? catNamesById.get(suggestion.targetSubcategoryId)
            : undefined) ??
          catNamesById.get(suggestion.targetCategoryId) ??
          'Non catégorisé';

        const now = new Date();
        const ruleRev = await allocateNextRevision(tx);
        const [createdRuleRow] = await tx
          .insert(categorizationRules)
          .values({
            name: suggestion.merchantPattern.slice(0, 100),
            priority: 100,
            bankFilter: null,
            accountIdFilter: null,
            accountTypeFilter: null,
            matchMode: suggestion.matchMode,
            pattern: suggestion.merchantPattern,
            targetCategory: targetLabel,
            targetCategoryId: suggestion.targetCategoryId,
            targetSubcategoryId: suggestion.targetSubcategoryId,
            markAsInternalTransfer: false,
            isActive: true,
            revision: ruleRev,
            updatedAt: now,
          })
          .returning();

        if (createdRuleRow === undefined) {
          throw new Error('Failed to create categorization rule from AI suggestion');
        }

        const recalc = await runRuleRecalcInTx(tx, { protectInternalTransfers: true });
        const sugRev = await allocateNextRevision(tx);
        const [updatedSuggestion] = await tx
          .update(aiRuleSuggestions)
          .set({
            status: 'accepted',
            acceptedRuleId: createdRuleRow.id,
            revision: sugRev,
            updatedAt: now,
          })
          .where(eq(aiRuleSuggestions.id, id))
          .returning();

        if (updatedSuggestion === undefined) {
          throw new Error('Failed to update AI rule suggestion');
        }

        const [matchedCountRow] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(
            and(eq(transactions.matchedRuleId, createdRuleRow.id), isNull(transactions.deletedAt)),
          );

        const latestRev = toSyncRevision(
          Math.max(sugRev, recalc.latestRevision ?? ruleRev),
        );

        return {
          ok: true,
          data: {
            suggestion: mapAiRuleSuggestionRow(updatedSuggestion, catNamesById),
            created_rule: mapRuleView(createdRuleRow, matchedCountRow?.count ?? 0),
            retroactive_updated_count: recalc.updatedCount,
            current_revision: latestRev,
          },
        } as const;
      });
    },

    async dismissRuleSuggestion(id) {
      return clients.poolDb.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(aiRuleSuggestions)
          .where(eq(aiRuleSuggestions.id, id))
          .limit(1);

        if (existing === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Suggestion de règle IA introuvable.',
          } as const;
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        const [updated] = await tx
          .update(aiRuleSuggestions)
          .set({ status: 'dismissed', revision: rev, updatedAt: now })
          .where(eq(aiRuleSuggestions.id, id))
          .returning();

        if (updated === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Suggestion de règle IA introuvable.',
          } as const;
        }

        const catRows = await tx
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(isNull(categories.deletedAt));
        const catNamesById = new Map<string, string>(catRows.map((c) => [c.id, c.name]));

        return {
          ok: true,
          data: {
            suggestion: mapAiRuleSuggestionRow(updated, catNamesById),
            current_revision: rev,
          },
        } as const;
      });
    },
  };

  async function computeMonthlySpentByCategory(
    month: string,
    currency: Currency,
  ): Promise<ReadonlyMap<string, number>> {
    const startDate = `${month}-01`;
    const [yStr, mStr] = month.split('-');
    const lastDay = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
    const endDate = `${month}-${String(lastDay).padStart(2, '0')}`;

    const rows = await clients.httpDb
      .select({
        category: transactions.category,
        amountCents: transactions.amountCents,
        amountEurCents: transactions.amountEurCents,
      })
      .from(transactions)
      .where(
        and(
          isNull(transactions.deletedAt),
          eq(transactions.isInternalTransfer, false),
          gte(transactions.bookingDate, startDate),
          lte(transactions.bookingDate, endDate),
        ),
      );

    const totals = new Map<string, number>();
    for (const row of rows) {
      const amount = currency === 'EUR' ? row.amountEurCents : row.amountCents;
      if (amount < 0) {
        totals.set(row.category, (totals.get(row.category) ?? 0) + Math.abs(amount));
      }
    }
    return totals;
  }

  const budgetsRepository: NonNullable<AppDependencies['budgetsRepository']> = {
    async listBudgets(query) {
      const rowsPromise =
        query.currency !== undefined
          ? clients.httpDb
              .select()
              .from(budgetLimits)
              .where(eq(budgetLimits.currency, query.currency))
              .orderBy(asc(budgetLimits.category))
          : clients.httpDb
              .select()
              .from(budgetLimits)
              .orderBy(asc(budgetLimits.category));

      const [rows, latestRev, spentEurMap, spentUsdMap] = await Promise.all([
        rowsPromise,
        fetchLatestSyncRevision(clients),
        computeMonthlySpentByCategory(query.month, 'EUR'),
        computeMonthlySpentByCategory(query.month, 'USD'),
      ]);

      const budgets: BudgetItem[] = rows.map((row) => {
        const limitCents = toCents(row.limitCents);
        const spentRaw =
          row.currency === 'EUR'
            ? (spentEurMap.get(row.category) ?? 0)
            : (spentUsdMap.get(row.category) ?? 0);
        const spentCents = toCents(spentRaw);
        const alert = computeBudgetAlert(spentCents, limitCents);
        return {
          category: row.category,
          monthly_limit_cents: limitCents,
          currency: row.currency,
          spent_cents: spentCents,
          remaining_cents: alert.remaining_cents,
          usage_percent: alert.usage_percent,
          alert_status: alert.status,
          revision: toSyncRevision(row.revision),
          updated_at: row.updatedAt.toISOString(),
        };
      });

      return {
        month: query.month,
        budgets,
        latest_revision: latestRev,
      };
    },

    async upsertBudget(input: PutBudgetInput) {
      const now = new Date();
      const upserted = await clients.poolDb.transaction(async (tx) => {
        const rev = await allocateNextRevision(tx);
        const [row] = await tx
          .insert(budgetLimits)
          .values({
            category: input.category,
            limitCents: input.monthly_limit_cents,
            currency: input.currency,
            revision: rev,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: budgetLimits.category,
            set: {
              limitCents: input.monthly_limit_cents,
              currency: input.currency,
              revision: rev,
              updatedAt: now,
            },
          })
          .returning();

        if (row === undefined) {
          throw new Error('Failed to upsert budget limit');
        }
        return row;
      });

      const currentMonth = now.toISOString().slice(0, 7);
      const spentMap = await computeMonthlySpentByCategory(currentMonth, upserted.currency);
      const spentCents = toCents(spentMap.get(upserted.category) ?? 0);
      const limitCents = toCents(upserted.limitCents);
      const alert = computeBudgetAlert(spentCents, limitCents);
      const rev = toSyncRevision(upserted.revision);

      return {
        budget: {
          category: upserted.category,
          monthly_limit_cents: limitCents,
          currency: upserted.currency,
          spent_cents: spentCents,
          remaining_cents: alert.remaining_cents,
          usage_percent: alert.usage_percent,
          alert_status: alert.status,
          revision: rev,
          updated_at: upserted.updatedAt.toISOString(),
        },
        latest_revision: rev,
      };
    },

    async deleteBudget(category: string) {
      return clients.poolDb.transaction(async (tx) => {
        const [deleted] = await tx
          .delete(budgetLimits)
          .where(eq(budgetLimits.category, category))
          .returning();

        if (deleted === undefined) {
          return null;
        }

        const rev = await allocateNextRevision(tx);
        return {
          deleted_category: deleted.category,
          latest_revision: rev,
        };
      });
    },
  };

  function mapBudgetConfigRow(row: typeof budgetConfigs.$inferSelect): BudgetConfig {
    return {
      id: row.id,
      category_id: row.categoryId,
      monthly_limit_cents: row.monthlyLimitCents,
      currency: row.currency,
      rollover_enabled: row.rolloverEnabled,
      rollover_start_month: row.rolloverStartMonth,
      rollover_cap_cents: row.rolloverCapCents,
      is_active: row.isActive,
      revision: toSyncRevision(row.revision),
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
      deleted_at: row.deletedAt !== null ? row.deletedAt.toISOString() : null,
    };
  }

  function mapBudgetOverrideRow(
    row: typeof budgetMonthlyOverrides.$inferSelect,
    categoryId: string,
  ): BudgetMonthlyOverride {
    return {
      id: row.id,
      budget_config_id: row.budgetConfigId,
      category_id: categoryId,
      budget_month: row.budgetMonth,
      override_limit_cents: row.overrideLimitCents,
      rollover_adjustment_cents: row.rolloverAdjustmentCents,
      note: row.note,
      revision: toSyncRevision(row.revision),
      updated_at: row.updatedAt.toISOString(),
      deleted_at: row.deletedAt !== null ? row.deletedAt.toISOString() : null,
    };
  }

  const budgetMonarchRepository: BudgetMonarchRepository = {
    async getPlan(query) {
      const endMonth = query.view === 'year' ? `${query.year}-12` : query.month;
      const baseStartMonth = query.view === 'year' ? `${query.year}-01` : query.month;
      const endDate =
        query.view === 'year'
          ? `${query.year}-12-31`
          : (() => {
              const [yStr, mStr] = query.month.split('-');
              const lastDay = new Date(Date.UTC(Number(yStr), Number(mStr), 0)).getUTCDate();
              return `${query.month}-${String(lastDay).padStart(2, '0')}`;
            })();

      const [catRows, cfgRows, accRows] = await Promise.all([
        clients.httpDb
          .select()
          .from(categories)
          .where(isNull(categories.deletedAt))
          .orderBy(asc(categories.sortOrder), asc(categories.name)),
        clients.httpDb
          .select()
          .from(budgetConfigs)
          .where(and(isNull(budgetConfigs.deletedAt), eq(budgetConfigs.isActive, true))),
        clients.httpDb.select().from(accounts).where(isNull(accounts.deletedAt)),
      ]);

      const earliestAllowedRolloverMonth = addMonthsToBudgetMonth(endMonth, -119);
      let minMonth = baseStartMonth;
      for (const cfg of cfgRows) {
        if (cfg.rolloverEnabled && cfg.rolloverStartMonth !== null) {
          const clampedStart =
            cfg.rolloverStartMonth < earliestAllowedRolloverMonth
              ? earliestAllowedRolloverMonth
              : cfg.rolloverStartMonth;
          if (clampedStart < minMonth) {
            minMonth = clampedStart;
          }
        }
      }
      const minStartDate = `${minMonth}-01`;

      const txConditions = [
        isNull(transactions.deletedAt),
        isNull(accounts.deletedAt),
        eq(transactions.isInternalTransfer, false),
        gte(transactions.bookingDate, minStartDate),
        lte(transactions.bookingDate, endDate),
      ];

      let skipTxQuery = false;
      if (query.scope === 'usd_only') {
        txConditions.push(eq(transactions.currency, 'USD'));
      } else if (query.scope.startsWith('account:')) {
        txConditions.push(eq(transactions.accountId, query.scope.slice('account:'.length)));
      } else if (query.scope === 'bank:boursobank' || query.scope === 'bank:revolut') {
        const targetBank: Bank = query.scope === 'bank:boursobank' ? 'boursobank' : 'revolut';
        const matchingAccountIds = accRows
          .filter((a) => a.bank === targetBank)
          .map((a) => a.id);
        if (matchingAccountIds.length === 0) {
          skipTxQuery = true;
        } else {
          txConditions.push(inArray(transactions.accountId, matchingAccountIds));
        }
      }

      const [ovRows, txRows, latestRevision] = await Promise.all([
        clients.httpDb
          .select({
            override: budgetMonthlyOverrides,
            categoryId: budgetConfigs.categoryId,
          })
          .from(budgetMonthlyOverrides)
          .innerJoin(budgetConfigs, eq(budgetMonthlyOverrides.budgetConfigId, budgetConfigs.id))
          .where(
            and(
              isNull(budgetMonthlyOverrides.deletedAt),
              isNull(budgetConfigs.deletedAt),
              eq(budgetConfigs.isActive, true),
              lte(budgetMonthlyOverrides.budgetMonth, endMonth),
            ),
          ),
        skipTxQuery
          ? Promise.resolve([])
          : clients.httpDb
              .select({
                id: transactions.id,
                accountId: transactions.accountId,
                bank: accounts.bank,
                bookingDate: transactions.bookingDate,
                amountCents: transactions.amountCents,
                currency: transactions.currency,
                amountEurCents: transactions.amountEurCents,
                categoryId: transactions.categoryId,
                subcategoryId: transactions.subcategoryId,
                isInternalTransfer: transactions.isInternalTransfer,
              })
              .from(transactions)
              .innerJoin(accounts, eq(transactions.accountId, accounts.id))
              .where(and(...txConditions)),
        fetchLatestSyncRevision(clients),
      ]);

      const categoryInputs = catRows.map((c) => ({
        id: c.id,
        parent_id: c.parentId,
        name: c.name,
        budget_group: c.budgetGroup,
        sort_order: c.sortOrder,
        deleted_at: c.deletedAt,
      }));

      const configInputs = cfgRows.map(mapBudgetConfigRow);
      const overrideInputs = ovRows.map(({ override, categoryId }) =>
        mapBudgetOverrideRow(override, categoryId),
      );
      const accountInputs = accRows.map((a) => ({
        id: a.id,
        bank: a.bank,
        currency: a.currency,
      }));
      const txInputs = txRows.map((t) => ({
        id: t.id,
        account_id: t.accountId,
        bank: t.bank,
        booking_date: t.bookingDate,
        amount_cents: t.amountCents,
        currency: t.currency,
        amount_eur_cents: t.amountEurCents,
        category_id: t.categoryId,
        subcategory_id: t.subcategoryId,
        is_internal_transfer: t.isInternalTransfer,
      }));

      if (query.view === 'year') {
        const yearPlan = computeBudgetYearPlan({
          year: query.year,
          scope: query.scope,
          categories: categoryInputs,
          configs: configInputs,
          overrides: overrideInputs,
          transactions: txInputs,
          accounts: accountInputs,
        });
        return {
          view: 'year',
          year_plan: yearPlan,
          latest_revision: latestRevision,
        };
      }

      return computeBudgetPlanForMonth({
        month: query.month,
        scope: query.scope,
        categories: categoryInputs,
        configs: configInputs,
        overrides: overrideInputs,
        transactions: txInputs,
        accounts: accountInputs,
        latest_revision: latestRevision,
      });
    },

    async upsertConfig(categoryId, input) {
      return clients.poolDb.transaction(async (tx) => {
        const [cat] = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.id, categoryId), isNull(categories.deletedAt)))
          .limit(1);

        if (cat === undefined) {
          return {
            ok: false,
            reason: 'category_not_found',
            message: 'Catégorie introuvable.',
          } as const;
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        const rolloverStartMonth = input.rollover_enabled
          ? (input.rollover_start_month ?? null)
          : null;
        const rolloverCapCents = input.rollover_cap_cents ?? null;

        const [existing] = await tx
          .select()
          .from(budgetConfigs)
          .where(and(eq(budgetConfigs.categoryId, categoryId), isNull(budgetConfigs.deletedAt)))
          .limit(1);

        let savedRow: typeof budgetConfigs.$inferSelect | undefined;
        if (existing !== undefined) {
          const [updated] = await tx
            .update(budgetConfigs)
            .set({
              monthlyLimitCents: input.monthly_limit_cents,
              currency: input.currency,
              rolloverEnabled: input.rollover_enabled,
              rolloverStartMonth,
              rolloverCapCents,
              isActive: input.is_active,
              revision: rev,
              updatedAt: now,
            })
            .where(eq(budgetConfigs.id, existing.id))
            .returning();
          savedRow = updated;
        } else {
          const [inserted] = await tx
            .insert(budgetConfigs)
            .values({
              categoryId,
              monthlyLimitCents: input.monthly_limit_cents,
              currency: input.currency,
              rolloverEnabled: input.rollover_enabled,
              rolloverStartMonth,
              rolloverCapCents,
              isActive: input.is_active,
              revision: rev,
              updatedAt: now,
            })
            .returning();
          savedRow = inserted;
        }

        if (savedRow === undefined) {
          throw new Error('Failed to upsert budget config');
        }

        const isExpenseMirrorGroup =
          cat.budgetGroup === 'fixed' ||
          cat.budgetGroup === 'variable' ||
          cat.budgetGroup === 'non_monthly';

        // Expand mirror into v1 budget_limits for active EUR expense root categories
        if (cat.parentId === null) {
          if (isExpenseMirrorGroup && input.is_active && input.currency === 'EUR') {
            await tx
              .insert(budgetLimits)
              .values({
                category: cat.name,
                limitCents: input.monthly_limit_cents,
                currency: 'EUR',
                revision: rev,
                updatedAt: now,
              })
              .onConflictDoUpdate({
                target: budgetLimits.category,
                set: {
                  limitCents: input.monthly_limit_cents,
                  currency: 'EUR',
                  revision: rev,
                  updatedAt: now,
                },
              });
          } else {
            await tx.delete(budgetLimits).where(eq(budgetLimits.category, cat.name));
          }
        }

        let subcapsExceedParentWarning = false;
        const parentIdToCheck = cat.parentId === null ? cat.id : cat.parentId;
        let parentCfg: typeof savedRow | undefined;
        if (cat.parentId === null) {
          parentCfg = savedRow.isActive ? savedRow : undefined;
        } else {
          const [foundParentCfg] = await tx
            .select()
            .from(budgetConfigs)
            .where(
              and(
                eq(budgetConfigs.categoryId, cat.parentId),
                isNull(budgetConfigs.deletedAt),
                eq(budgetConfigs.isActive, true),
              ),
            )
            .limit(1);
          parentCfg = foundParentCfg;
        }

        if (parentCfg !== undefined) {
          const subRows = await tx
            .select({ monthlyLimitCents: budgetConfigs.monthlyLimitCents })
            .from(budgetConfigs)
            .innerJoin(categories, eq(budgetConfigs.categoryId, categories.id))
            .where(
              and(
                eq(categories.parentId, parentIdToCheck),
                isNull(categories.deletedAt),
                isNull(budgetConfigs.deletedAt),
                eq(budgetConfigs.isActive, true),
                eq(budgetConfigs.currency, parentCfg.currency),
              ),
            );
          const subSum = subRows.reduce((sum, r) => sum + r.monthlyLimitCents, 0);
          subcapsExceedParentWarning = subSum > parentCfg.monthlyLimitCents;
        }

        return {
          ok: true,
          data: {
            config: mapBudgetConfigRow(savedRow),
            subcaps_exceed_parent_warning: subcapsExceedParentWarning,
            latest_revision: rev,
          },
        } as const;
      });
    },

    async bulkUpsertConfigs(input) {
      return clients.poolDb.transaction(async (tx) => {
        const deduped = new Map<string, (typeof input.items)[number]>();
        for (const item of input.items) {
          deduped.set(item.category_id, item);
        }
        const uniqueCategoryIds = [...deduped.keys()];

        const catRows = await tx
          .select()
          .from(categories)
          .where(and(inArray(categories.id, uniqueCategoryIds), isNull(categories.deletedAt)));
        const catById = new Map(catRows.map((row) => [row.id, row]));

        for (const catId of uniqueCategoryIds) {
          if (!catById.has(catId)) {
            return {
              ok: false,
              reason: 'category_not_found',
              message: `Catégorie introuvable (${catId}).`,
            } as const;
          }
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        const existingRows = await tx
          .select()
          .from(budgetConfigs)
          .where(and(inArray(budgetConfigs.categoryId, uniqueCategoryIds), isNull(budgetConfigs.deletedAt)));
        const existingByCatId = new Map(existingRows.map((row) => [row.categoryId, row]));

        const savedConfigs: BudgetConfig[] = [];
        const deletedCategoryIds: string[] = [];

        for (const item of deduped.values()) {
          const cat = catById.get(item.category_id);
          if (cat === undefined) continue;
          const existing = existingByCatId.get(item.category_id);

          if (item.monthly_limit_cents === 0) {
            if (existing !== undefined) {
              await tx
                .update(budgetConfigs)
                .set({ deletedAt: now, updatedAt: now, revision: rev })
                .where(eq(budgetConfigs.id, existing.id));
              await tx
                .update(budgetMonthlyOverrides)
                .set({ deletedAt: now, updatedAt: now, revision: rev })
                .where(
                  and(
                    eq(budgetMonthlyOverrides.budgetConfigId, existing.id),
                    isNull(budgetMonthlyOverrides.deletedAt),
                  ),
                );
            }
            if (cat.parentId === null) {
              await tx.delete(budgetLimits).where(eq(budgetLimits.category, cat.name));
            }
            deletedCategoryIds.push(item.category_id);
            continue;
          }

          const rolloverStartMonth = item.rollover_enabled
            ? (item.rollover_start_month ?? null)
            : null;
          const rolloverCapCents = item.rollover_cap_cents ?? null;

          let savedRow: typeof budgetConfigs.$inferSelect | undefined;
          if (existing !== undefined) {
            const [updated] = await tx
              .update(budgetConfigs)
              .set({
                monthlyLimitCents: item.monthly_limit_cents,
                currency: input.currency,
                rolloverEnabled: item.rollover_enabled,
                rolloverStartMonth,
                rolloverCapCents,
                isActive: item.is_active,
                revision: rev,
                updatedAt: now,
              })
              .where(eq(budgetConfigs.id, existing.id))
              .returning();
            savedRow = updated;
          } else {
            const [inserted] = await tx
              .insert(budgetConfigs)
              .values({
                categoryId: item.category_id,
                monthlyLimitCents: item.monthly_limit_cents,
                currency: input.currency,
                rolloverEnabled: item.rollover_enabled,
                rolloverStartMonth,
                rolloverCapCents,
                isActive: item.is_active,
                revision: rev,
                updatedAt: now,
              })
              .returning();
            savedRow = inserted;
          }

          if (savedRow === undefined) {
            throw new Error('Failed to bulk upsert budget config');
          }

          const isExpenseMirrorGroup =
            cat.budgetGroup === 'fixed' ||
            cat.budgetGroup === 'variable' ||
            cat.budgetGroup === 'non_monthly';
          if (cat.parentId === null) {
            if (isExpenseMirrorGroup && item.is_active && input.currency === 'EUR') {
              await tx
                .insert(budgetLimits)
                .values({
                  category: cat.name,
                  limitCents: item.monthly_limit_cents,
                  currency: 'EUR',
                  revision: rev,
                  updatedAt: now,
                })
                .onConflictDoUpdate({
                  target: budgetLimits.category,
                  set: {
                    limitCents: item.monthly_limit_cents,
                    currency: 'EUR',
                    revision: rev,
                    updatedAt: now,
                  },
                });
            } else {
              await tx.delete(budgetLimits).where(eq(budgetLimits.category, cat.name));
            }
          }

          savedConfigs.push(mapBudgetConfigRow(savedRow));
        }

        return {
          ok: true,
          data: {
            configs: savedConfigs,
            deleted_category_ids: deletedCategoryIds,
            latest_revision: rev,
          },
        } as const;
      });
    },

    async deleteConfig(categoryId) {
      return clients.poolDb.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(budgetConfigs)
          .where(and(eq(budgetConfigs.categoryId, categoryId), isNull(budgetConfigs.deletedAt)))
          .limit(1);

        if (existing === undefined) {
          return {
            ok: false,
            reason: 'not_found',
            message: 'Configuration budgétaire introuvable.',
          } as const;
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        await tx
          .update(budgetConfigs)
          .set({ deletedAt: now, updatedAt: now, revision: rev })
          .where(eq(budgetConfigs.id, existing.id));

        await tx
          .update(budgetMonthlyOverrides)
          .set({ deletedAt: now, updatedAt: now, revision: rev })
          .where(
            and(
              eq(budgetMonthlyOverrides.budgetConfigId, existing.id),
              isNull(budgetMonthlyOverrides.deletedAt),
            ),
          );

        const [cat] = await tx
          .select({ parentId: categories.parentId, name: categories.name })
          .from(categories)
          .where(eq(categories.id, categoryId))
          .limit(1);

        if (cat !== undefined && cat.parentId === null) {
          await tx.delete(budgetLimits).where(eq(budgetLimits.category, cat.name));
        }

        return {
          ok: true,
          data: {
            deleted_category_id: categoryId,
            latest_revision: rev,
          },
        } as const;
      });
    },

    async upsertOverride(categoryId, month, input) {
      return clients.poolDb.transaction(async (tx) => {
        const [cfg] = await tx
          .select()
          .from(budgetConfigs)
          .where(and(eq(budgetConfigs.categoryId, categoryId), isNull(budgetConfigs.deletedAt)))
          .limit(1);

        if (cfg === undefined) {
          return {
            ok: false,
            reason: 'config_not_found',
            message: 'Aucune configuration budgétaire active pour cette catégorie.',
          } as const;
        }

        const now = new Date();
        const rev = await allocateNextRevision(tx);
        const [saved] = await tx
          .insert(budgetMonthlyOverrides)
          .values({
            budgetConfigId: cfg.id,
            budgetMonth: month,
            overrideLimitCents: input.override_limit_cents ?? null,
            rolloverAdjustmentCents: input.rollover_adjustment_cents,
            note: input.note ?? null,
            revision: rev,
            updatedAt: now,
            deletedAt: null,
          })
          .onConflictDoUpdate({
            target: [budgetMonthlyOverrides.budgetConfigId, budgetMonthlyOverrides.budgetMonth],
            set: {
              overrideLimitCents: input.override_limit_cents ?? null,
              rolloverAdjustmentCents: input.rollover_adjustment_cents,
              note: input.note ?? null,
              revision: rev,
              updatedAt: now,
              deletedAt: null,
            },
          })
          .returning();

        if (saved === undefined) {
          throw new Error('Failed to upsert budget monthly override');
        }

        return {
          ok: true,
          data: {
            override: mapBudgetOverrideRow(saved, categoryId),
            latest_revision: rev,
          },
        } as const;
      });
    },

    async getBudgetSettings() {
      const [row] = await clients.httpDb
        .select()
        .from(budgetSettings)
        .where(eq(budgetSettings.id, 'default'))
        .limit(1);

      if (row === undefined) {
        return {
          monthly_savings_goal_cents: null,
          revision: toSyncRevision(0),
          updated_at: new Date().toISOString(),
        };
      }

      return {
        monthly_savings_goal_cents:
          row.monthlySavingsGoalCents !== null ? toCents(row.monthlySavingsGoalCents) : null,
        revision: toSyncRevision(row.revision),
        updated_at: row.updatedAt.toISOString(),
      };
    },

    async updateBudgetSettings(input) {
      return clients.poolDb.transaction(async (tx) => {
        const now = new Date();
        const rev = await allocateNextRevision(tx);
        const [saved] = await tx
          .insert(budgetSettings)
          .values({
            id: 'default',
            monthlySavingsGoalCents: input.monthly_savings_goal_cents,
            revision: rev,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: budgetSettings.id,
            set: {
              monthlySavingsGoalCents: input.monthly_savings_goal_cents,
              revision: rev,
              updatedAt: now,
            },
          })
          .returning();

        if (saved === undefined) {
          throw new Error('Failed to upsert budget_settings');
        }

        return {
          monthly_savings_goal_cents:
            saved.monthlySavingsGoalCents !== null ? toCents(saved.monthlySavingsGoalCents) : null,
          revision: toSyncRevision(saved.revision),
          updated_at: saved.updatedAt.toISOString(),
        };
      });
    },
  };

  const analyticsRepository: NonNullable<AppDependencies['analyticsRepository']> = {
    async getOverview(query) {
      const [accountRows, txRows, usdRateMicro, latestRevision] = await Promise.all([
        clients.httpDb.select().from(accounts).where(isNull(accounts.deletedAt)),
        clients.httpDb
          .select({
            tx: transactions,
            bank: accounts.bank,
          })
          .from(transactions)
          .innerJoin(accounts, eq(transactions.accountId, accounts.id))
          .where(and(isNull(transactions.deletedAt), isNull(accounts.deletedAt))),
        fetchLatestUsdToEurMicro(clients),
        fetchLatestSyncRevision(clients),
      ]);

      const accountInputs: AnalyticsAccountInput[] = accountRows.map((row) => {
        const mapped = mapAccountRow(row, usdRateMicro);
        return {
          id: mapped.id,
          bank: mapped.bank,
          currency: mapped.currency,
          current_balance_cents: mapped.current_balance_cents,
          current_balance_eur_cents: mapped.current_balance_eur_cents,
        };
      });

      const txInputs: AnalyticsTransactionInput[] = txRows.map(({ tx, bank }) => ({
        id: parseTransactionId(tx.id),
        account_id: parseAccountId(tx.accountId),
        bank,
        booking_date: tx.bookingDate,
        raw_label: tx.rawLabel,
        clean_label: tx.cleanLabel,
        amount_cents: toCents(tx.amountCents),
        currency: tx.currency,
        amount_eur_cents: toCents(tx.amountEurCents),
        category: tx.category,
        is_internal_transfer: tx.isInternalTransfer,
      }));

      return computeAnalyticsOverview({
        query,
        accounts: accountInputs,
        transactions: txInputs,
        dataRevision: latestRevision,
        now: new Date(),
      });
    },
  };

  const syncDeltaRepository: AppDependencies['syncDeltaRepository'] = {
    async getDelta(query): Promise<DeltaSyncResponse> {
      const latestRevision = await fetchLatestSyncRevision(clients);
      const fullResyncRequired = query.since > latestRevision;
      const effectiveSince = fullResyncRequired ? 0 : query.since;
      const sinceDate =
        !fullResyncRequired && query.since_timestamp !== undefined
          ? new Date(query.since_timestamp)
          : null;

      if (!fullResyncRequired && effectiveSince === latestRevision && sinceDate === null) {
        const [pendingReviewRows, latestRunRows, latestAiBriefRows] = await Promise.all([
          clients.httpDb
            .select({ count: sql<number>`count(*)::int` })
            .from(transactions)
            .where(
              and(
                isNull(transactions.deletedAt),
                eq(transactions.aiReviewStatus, 'pending_review'),
              ),
            ),
          clients.httpDb
            .select()
            .from(driveSyncRuns)
            .orderBy(desc(driveSyncRuns.startedAt))
            .limit(1),
          clients.httpDb
            .select()
            .from(aiMonthlyBriefs)
            .where(eq(aiMonthlyBriefs.scopeKey, 'all_eur'))
            .orderBy(desc(aiMonthlyBriefs.month), desc(aiMonthlyBriefs.generatedAt))
            .limit(1),
        ]);
        const lastRunRow = latestRunRows[0];
        const latestBriefRow = latestAiBriefRows[0];
        return {
          schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
          since_revision: query.since,
          batch_end_revision: latestRevision,
          latest_revision: latestRevision,
          has_more: false,
          full_resync_required: false,
          server_time: new Date().toISOString(),
          accounts: { upserted: [], deleted_ids: [] },
          transactions: { upserted: [], deleted_ids: [] },
          transaction_notes: { upserted: [], deleted_transaction_ids: [] },
          categorization_rules: { upserted: [], deleted_ids: [] },
          categories: { upserted: [], deleted_ids: [] },
          budget_configs: { upserted: [], deleted_ids: [] },
          budget_monthly_overrides: { upserted: [], deleted_ids: [] },
          ai_rule_suggestions: [],
          pending_ai_review_count: pendingReviewRows[0]?.count ?? 0,
          recurring_series: { upserted: [], deleted_ids: [] },
          balance_anchors: { upserted: [], deleted_ids: [] },
          latest_ai_brief:
            latestBriefRow !== undefined ? mapAiMonthlyBriefRow(latestBriefRow) : null,
          pending_account_approvals: [],
          drive_sync_status: {
            last_run:
              lastRunRow !== undefined
                ? {
                    id: lastRunRow.id,
                    status: lastRunRow.status,
                    trigger_mode: lastRunRow.triggerMode,
                    started_at: lastRunRow.startedAt.toISOString(),
                    finished_at:
                      lastRunRow.finishedAt !== null ? lastRunRow.finishedAt.toISOString() : null,
                    total_files_discovered: lastRunRow.totalFilesDiscovered,
                    files_committed: lastRunRow.filesCommitted,
                    files_skipped_unchanged: lastRunRow.filesSkippedUnchanged,
                    files_failed: lastRunRow.filesFailed,
                    error_summary: lastRunRow.errorSummary,
                  }
                : null,
            files: [],
          },
          aggregates_snapshot: null,
        };
      }

      const usdRateMicro = await fetchLatestUsdToEurMicro(clients);

      const accountFilter =
        sinceDate !== null
          ? or(gt(accounts.revision, effectiveSince), gt(accounts.updatedAt, sinceDate))
          : gt(accounts.revision, effectiveSince);

      const txFilter =
        sinceDate !== null
          ? or(gt(transactions.revision, effectiveSince), gt(transactions.updatedAt, sinceDate))
          : gt(transactions.revision, effectiveSince);

      const noteFilter =
        sinceDate !== null
          ? or(gt(transactionNotes.revision, effectiveSince), gt(transactionNotes.updatedAt, sinceDate))
          : gt(transactionNotes.revision, effectiveSince);

      const ruleFilter =
        sinceDate !== null
          ? or(
              gt(categorizationRules.revision, effectiveSince),
              gt(categorizationRules.updatedAt, sinceDate),
            )
          : gt(categorizationRules.revision, effectiveSince);

      const categoryFilter =
        sinceDate !== null
          ? or(gt(categories.revision, effectiveSince), gt(categories.updatedAt, sinceDate))
          : gt(categories.revision, effectiveSince);

      const aiSuggestionFilter =
        sinceDate !== null
          ? or(
              gt(aiRuleSuggestions.revision, effectiveSince),
              gt(aiRuleSuggestions.updatedAt, sinceDate),
            )
          : gt(aiRuleSuggestions.revision, effectiveSince);

      const budgetConfigFilter =
        sinceDate !== null
          ? or(gt(budgetConfigs.revision, effectiveSince), gt(budgetConfigs.updatedAt, sinceDate))
          : gt(budgetConfigs.revision, effectiveSince);

      const budgetOverrideFilter =
        sinceDate !== null
          ? or(
              gt(budgetMonthlyOverrides.revision, effectiveSince),
              gt(budgetMonthlyOverrides.updatedAt, sinceDate),
            )
          : gt(budgetMonthlyOverrides.revision, effectiveSince);

      const recurringSeriesFilter =
        sinceDate !== null
          ? or(
              gt(recurringSeries.revision, effectiveSince),
              gt(recurringSeries.updatedAt, sinceDate),
            )
          : gt(recurringSeries.revision, effectiveSince);

      const balanceAnchorFilter =
        sinceDate !== null
          ? or(
              gt(accountBalanceAnchors.revision, effectiveSince),
              gt(accountBalanceAnchors.updatedAt, sinceDate),
            )
          : gt(accountBalanceAnchors.revision, effectiveSince);

      const deltaQueries = [
        clients.httpDb.select().from(accounts).where(accountFilter),
        clients.httpDb
          .select({ tx: transactions, account: accounts })
          .from(transactions)
          .innerJoin(accounts, eq(transactions.accountId, accounts.id))
          .where(txFilter)
          .orderBy(asc(transactions.revision))
          .limit(query.limit + 1),
        clients.httpDb.select().from(transactionNotes).where(noteFilter),
        clients.httpDb.select().from(categorizationRules).where(ruleFilter),
        clients.httpDb
          .select()
          .from(categories)
          .where(categoryFilter)
          .orderBy(asc(categories.sortOrder), asc(categories.name)),
        clients.httpDb.select().from(budgetConfigs).where(budgetConfigFilter),
        clients.httpDb
          .select({
            override: budgetMonthlyOverrides,
            categoryId: budgetConfigs.categoryId,
          })
          .from(budgetMonthlyOverrides)
          .innerJoin(budgetConfigs, eq(budgetMonthlyOverrides.budgetConfigId, budgetConfigs.id))
          .where(budgetOverrideFilter),
        clients.httpDb
          .select()
          .from(recurringSeries)
          .where(recurringSeriesFilter)
          .orderBy(asc(recurringSeries.revision)),
        clients.httpDb
          .select()
          .from(accountBalanceAnchors)
          .where(balanceAnchorFilter)
          .orderBy(asc(accountBalanceAnchors.revision)),
        clients.httpDb
          .select()
          .from(aiMonthlyBriefs)
          .where(eq(aiMonthlyBriefs.scopeKey, 'all_eur'))
          .orderBy(desc(aiMonthlyBriefs.month), desc(aiMonthlyBriefs.generatedAt))
          .limit(1),
        clients.httpDb
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(isNull(categories.deletedAt)),
        clients.httpDb
          .select()
          .from(aiRuleSuggestions)
          .where(aiSuggestionFilter)
          .orderBy(desc(aiRuleSuggestions.sampleCount)),
        clients.httpDb
          .select({ count: sql<number>`count(*)::int` })
          .from(transactions)
          .where(
            and(
              isNull(transactions.deletedAt),
              eq(transactions.aiReviewStatus, 'pending_review'),
            ),
          ),
        clients.httpDb
          .select()
          .from(driveSyncRuns)
          .orderBy(desc(driveSyncRuns.startedAt))
          .limit(1),
        clients.httpDb
          .select({ file: driveFiles, checkpoint: pdfIngestionCheckpoints })
          .from(driveFiles)
          .leftJoin(
            pdfIngestionCheckpoints,
            eq(pdfIngestionCheckpoints.driveFileRecordId, driveFiles.id),
          )
          .where(gt(driveFiles.revision, effectiveSince)),
        clients.httpDb
          .select()
          .from(budgetSettings)
          .where(eq(budgetSettings.id, 'default'))
          .limit(1),
        clients.httpDb
          .select({
            approval: pendingAccountApprovals,
            fileName: driveFiles.fileName,
          })
          .from(pendingAccountApprovals)
          .innerJoin(driveFiles, eq(pendingAccountApprovals.driveFileRecordId, driveFiles.id))
          .where(gt(pendingAccountApprovals.revision, effectiveSince))
          .orderBy(asc(pendingAccountApprovals.revision)),
      ] as const;

      const batchCandidate = (
        clients.httpDb as unknown as {
          readonly batch?: (queries: readonly unknown[]) => Promise<readonly unknown[]>;
        }
      ).batch;

      const [
        accRows,
        txRows,
        noteRows,
        ruleRows,
        categoryRows,
        budgetConfigRows,
        budgetOverrideRows,
        recurringSeriesRows,
        balanceAnchorRows,
        latestAiBriefRows,
        allActiveCategoryNames,
        aiSuggestionRows,
        pendingReviewRows,
        latestRunRows,
        fileRows,
        budgetSettingsRows,
        pendingApprovalDeltaRows,
      ] = (
        typeof batchCandidate === 'function'
          ? await batchCandidate.call(clients.httpDb, deltaQueries)
          : await Promise.all(deltaQueries)
      ) as [
        Awaited<ReturnType<(typeof deltaQueries)[0]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[1]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[2]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[3]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[4]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[5]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[6]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[7]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[8]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[9]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[10]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[11]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[12]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[13]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[14]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[15]['execute']>>,
        Awaited<ReturnType<(typeof deltaQueries)[16]['execute']>>,
      ];

      let hasMore = txRows.length > query.limit;
      let pageTxRows = hasMore ? txRows.slice(0, query.limit) : txRows;
      if (hasMore && pageTxRows.length > 0) {
        const cutRow = pageTxRows[pageTxRows.length - 1];
        const nextRow = txRows[query.limit];
        if (
          cutRow !== undefined &&
          nextRow !== undefined &&
          cutRow.tx.revision === nextRow.tx.revision
        ) {
          const splitRev = cutRow.tx.revision;
          const trimmed = pageTxRows.filter((row) => row.tx.revision < splitRev);
          if (trimmed.length > 0) {
            pageTxRows = trimmed;
          } else {
            const overflowSameRev = await clients.httpDb
              .select({ tx: transactions, account: accounts })
              .from(transactions)
              .innerJoin(accounts, eq(transactions.accountId, accounts.id))
              .where(and(txFilter, eq(transactions.revision, splitRev)))
              .orderBy(asc(transactions.id));
            const existingIds = new Set(pageTxRows.map((row) => row.tx.id));
            const extraRows = overflowSameRev.filter((row) => !existingIds.has(row.tx.id));
            if (extraRows.length > 0) {
              pageTxRows = [...pageTxRows, ...extraRows];
            }
            const anyBeyondSplitRows = await clients.httpDb
              .select({ id: transactions.id })
              .from(transactions)
              .where(and(txFilter, gt(transactions.revision, splitRev)))
              .limit(1);
            hasMore = anyBeyondSplitRows.length > 0;
          }
        }
      }

      const upsertedAccounts: Account[] = [];
      const deletedAccountIds: AccountId[] = [];
      for (const row of accRows) {
        if (row.deletedAt !== null) {
          deletedAccountIds.push(parseAccountId(row.id));
        } else {
          upsertedAccounts.push(mapAccountRow(row, usdRateMicro));
        }
      }

      const upsertedTxs: DeltaSyncResponse['transactions']['upserted'] = [];
      const deletedTxIds: TransactionId[] = [];
      let txMaxRev: number = effectiveSince;
      let maxPageRev: number = effectiveSince;

      for (const { tx, account } of pageTxRows) {
        txMaxRev = Math.max(txMaxRev, tx.revision);
        maxPageRev = Math.max(maxPageRev, tx.revision);
        if (tx.deletedAt !== null) {
          deletedTxIds.push(parseTransactionId(tx.id));
        } else {
          upsertedTxs.push({
            id: parseTransactionId(tx.id),
            account_id: parseAccountId(tx.accountId),
            bank: account.bank,
            account_type: account.accountType,
            external_ref_masked: account.externalRefMasked,
            booking_date: tx.bookingDate,
            value_date: tx.valueDate,
            raw_label: tx.rawLabel,
            clean_label: tx.cleanLabel,
            amount_cents: toCents(tx.amountCents),
            currency: tx.currency,
            fx_rate_micro: toFxRateMicro(tx.fxRateMicro),
            amount_eur_cents: toCents(tx.amountEurCents),
            category: tx.category,
            category_id: tx.categoryId !== null ? parseCategoryId(tx.categoryId) : null,
            subcategory_id: tx.subcategoryId !== null ? parseCategoryId(tx.subcategoryId) : null,
            category_source: tx.categorySource,
            ai_review_status: tx.aiReviewStatus,
            ai_confidence_bp: tx.aiConfidenceBp,
            ai_suggested_category_id: tx.aiSuggestedCategoryId,
            ai_suggested_subcategory_id: tx.aiSuggestedSubcategoryId,
            ai_reason: tx.aiReason,
            ai_model: tx.aiModel,
            recurring_series_id: tx.recurringSeriesId,
            is_manual_category: tx.isManualCategory,
            matched_rule_id: tx.matchedRuleId !== null ? parseRuleId(tx.matchedRuleId) : null,
            is_internal_transfer: tx.isInternalTransfer,
            is_manual_transfer_override: tx.isManualTransferOverride,
            transfer_group_id: tx.transferGroupId,
            source_drive_file_id: tx.sourceDriveFileId,
            revision: toSyncRevision(tx.revision),
            updated_at: tx.updatedAt.toISOString(),
          });
        }
      }

      const upsertedNotes: DeltaSyncResponse['transaction_notes']['upserted'] = [];
      const deletedNoteTxIds: TransactionId[] = [];
      for (const n of noteRows) {
        maxPageRev = Math.max(maxPageRev, n.revision);
        if (n.deletedAt !== null) {
          deletedNoteTxIds.push(parseTransactionId(n.transactionId));
        } else {
          upsertedNotes.push({
            transaction_id: parseTransactionId(n.transactionId),
            content: n.content,
            revision: toSyncRevision(n.revision),
            updated_at: n.updatedAt.toISOString(),
          });
        }
      }

      const upsertedRules: DeltaSyncResponse['categorization_rules']['upserted'] = [];
      const deletedRuleIds: RuleId[] = [];
      for (const r of ruleRows) {
        maxPageRev = Math.max(maxPageRev, r.revision);
        if (r.deletedAt !== null) {
          deletedRuleIds.push(parseRuleId(r.id));
        } else {
          upsertedRules.push({
            id: parseRuleId(r.id),
            name: r.name,
            priority: r.priority,
            bank_filter: r.bankFilter,
            account_id_filter: r.accountIdFilter !== null ? parseAccountId(r.accountIdFilter) : null,
            account_type_filter: r.accountTypeFilter,
            match_mode: r.matchMode,
            pattern: r.pattern,
            target_category: r.targetCategory,
            target_category_id:
              r.targetCategoryId !== null ? parseCategoryId(r.targetCategoryId) : null,
            target_subcategory_id:
              r.targetSubcategoryId !== null ? parseCategoryId(r.targetSubcategoryId) : null,
            mark_as_internal_transfer: r.markAsInternalTransfer,
            is_active: r.isActive,
            revision: toSyncRevision(r.revision),
            updated_at: r.updatedAt.toISOString(),
          });
        }
      }

      const upsertedCategories: Category[] = [];
      const deletedCategoryIds: CategoryId[] = [];
      for (const cat of categoryRows) {
        maxPageRev = Math.max(maxPageRev, cat.revision);
        if (cat.deletedAt !== null) {
          deletedCategoryIds.push(parseCategoryId(cat.id));
        } else {
          upsertedCategories.push(mapCategoryRow(cat));
        }
      }

      const catNamesById = new Map<string, string>(
        allActiveCategoryNames.map((c) => [c.id, c.name]),
      );
      const upsertedAiSuggestions: AiRuleSuggestion[] = [];
      for (const s of aiSuggestionRows) {
        maxPageRev = Math.max(maxPageRev, s.revision);
        upsertedAiSuggestions.push(mapAiRuleSuggestionRow(s, catNamesById));
      }
      const upsertedBudgetConfigs: BudgetConfig[] = [];
      const deletedBudgetConfigIds: string[] = [];
      for (const cfg of budgetConfigRows) {
        maxPageRev = Math.max(maxPageRev, cfg.revision);
        if (cfg.deletedAt !== null) {
          deletedBudgetConfigIds.push(cfg.id);
        } else {
          upsertedBudgetConfigs.push(mapBudgetConfigRow(cfg));
        }
      }

      const upsertedBudgetOverrides: BudgetMonthlyOverride[] = [];
      const deletedBudgetOverrideIds: string[] = [];
      for (const { override, categoryId } of budgetOverrideRows) {
        maxPageRev = Math.max(maxPageRev, override.revision);
        if (override.deletedAt !== null) {
          deletedBudgetOverrideIds.push(override.id);
        } else {
          upsertedBudgetOverrides.push(mapBudgetOverrideRow(override, categoryId));
        }
      }

      const upsertedRecurringSeries: RecurringSeries[] = [];
      const deletedRecurringSeriesIds: ReturnType<typeof parseRecurringSeriesId>[] = [];
      for (const row of recurringSeriesRows) {
        maxPageRev = Math.max(maxPageRev, row.revision);
        if (row.deletedAt !== null) {
          deletedRecurringSeriesIds.push(parseRecurringSeriesId(row.id));
        } else {
          upsertedRecurringSeries.push(mapRecurringSeriesRow(row));
        }
      }

      const upsertedBalanceAnchors: BalanceAnchor[] = [];
      const deletedBalanceAnchorIds: BalanceAnchorId[] = [];
      for (const row of balanceAnchorRows) {
        maxPageRev = Math.max(maxPageRev, row.revision);
        if (row.deletedAt !== null) {
          deletedBalanceAnchorIds.push(parseBalanceAnchorId(row.id));
        } else {
          upsertedBalanceAnchors.push(mapBalanceAnchorRow(row, usdRateMicro));
        }
      }

      const latestBriefRow = latestAiBriefRows[0];
      const latestAiBrief: AiMonthlyBrief | null =
        latestBriefRow !== undefined ? mapAiMonthlyBriefRow(latestBriefRow) : null;

      const budgetSettingsRow = budgetSettingsRows[0];
      const hasBudgetSettingsDelta =
        budgetSettingsRow !== undefined &&
        (effectiveSince === 0 || budgetSettingsRow.revision > effectiveSince);
      if (hasBudgetSettingsDelta) {
        maxPageRev = Math.max(maxPageRev, budgetSettingsRow.revision);
      }
      const deltaBudgetSettings = hasBudgetSettingsDelta
        ? {
            monthly_savings_goal_cents:
              budgetSettingsRow.monthlySavingsGoalCents !== null
                ? toCents(budgetSettingsRow.monthlySavingsGoalCents)
                : null,
            revision: toSyncRevision(budgetSettingsRow.revision),
            updated_at: budgetSettingsRow.updatedAt.toISOString(),
          }
        : effectiveSince === 0
          ? null
          : undefined;

      const deltaPendingApprovals: PendingAccountApproval[] = pendingApprovalDeltaRows.map(
        ({ approval, fileName }) => {
          maxPageRev = Math.max(maxPageRev, approval.revision);
          return mapPendingApprovalRow(approval, fileName);
        },
      );

      const pendingAiReviewCount = pendingReviewRows[0]?.count ?? 0;

      const lastRunRow = latestRunRows[0];
      const filesStatus: DeltaSyncResponse['drive_sync_status']['files'] = [];
      for (const { file, checkpoint } of fileRows) {
        const bankFromFolder = getBankForDriveFolder(file.driveFolderId);
        if (bankFromFolder === null) {
          continue;
        }
        const folderId =
          file.driveFolderId === ALLOWED_DRIVE_FOLDERS.boursobank
            ? ALLOWED_DRIVE_FOLDERS.boursobank
            : ALLOWED_DRIVE_FOLDERS.revolut;
        const parsedArchiveStatus = ArchiveStatusSchema.safeParse(file.archiveStatus);

        filesStatus.push({
          drive_file_id: parseDriveFileId(file.driveFileId),
          drive_folder_id: folderId,
          bank: bankFromFolder,
          file_name: file.fileName,
          status: checkpoint?.status ?? 'pending',
          attempt_count: checkpoint?.attemptCount ?? 0,
          error_code: checkpoint?.errorCode ?? null,
          error_message: checkpoint?.errorMessage ?? null,
          archive_status: parsedArchiveStatus.success ? parsedArchiveStatus.data : 'pending',
          archive_error_message: file.archiveErrorMessage ?? null,
          archived_at: file.archivedAt !== null ? file.archivedAt.toISOString() : null,
          revision: toSyncRevision(file.revision),
          updated_at: file.updatedAt.toISOString(),
        });
      }

      const batchEndRevision = hasMore
        ? toSyncRevision(txMaxRev)
        : toSyncRevision(Math.max(latestRevision, maxPageRev));

      return {
        schema_version: CLAIRFLUX_DELTA_SCHEMA_VERSION,
        since_revision: query.since,
        batch_end_revision: batchEndRevision,
        latest_revision: latestRevision,
        has_more: hasMore,
        full_resync_required: fullResyncRequired,
        server_time: new Date().toISOString(),
        accounts: { upserted: upsertedAccounts, deleted_ids: deletedAccountIds },
        transactions: { upserted: upsertedTxs, deleted_ids: deletedTxIds },
        transaction_notes: {
          upserted: upsertedNotes,
          deleted_transaction_ids: deletedNoteTxIds,
        },
        categorization_rules: { upserted: upsertedRules, deleted_ids: deletedRuleIds },
        categories: { upserted: upsertedCategories, deleted_ids: deletedCategoryIds },
        budget_configs: { upserted: upsertedBudgetConfigs, deleted_ids: deletedBudgetConfigIds },
        budget_monthly_overrides: {
          upserted: upsertedBudgetOverrides,
          deleted_ids: deletedBudgetOverrideIds,
        },
        ai_rule_suggestions: upsertedAiSuggestions,
        pending_ai_review_count: pendingAiReviewCount,
        recurring_series: {
          upserted: upsertedRecurringSeries,
          deleted_ids: deletedRecurringSeriesIds,
        },
        balance_anchors: {
          upserted: upsertedBalanceAnchors,
          deleted_ids: deletedBalanceAnchorIds,
        },
        latest_ai_brief: latestAiBrief,
        ...(deltaBudgetSettings !== undefined ? { budget_settings: deltaBudgetSettings } : {}),
        pending_account_approvals: deltaPendingApprovals,
        drive_sync_status: {
          last_run:
            lastRunRow !== undefined
              ? {
                  id: lastRunRow.id,
                  status: lastRunRow.status,
                  trigger_mode: lastRunRow.triggerMode,
                  started_at: lastRunRow.startedAt.toISOString(),
                  finished_at:
                    lastRunRow.finishedAt !== null ? lastRunRow.finishedAt.toISOString() : null,
                  total_files_discovered: lastRunRow.totalFilesDiscovered,
                  files_committed: lastRunRow.filesCommitted,
                  files_skipped_unchanged: lastRunRow.filesSkippedUnchanged,
                  files_failed: lastRunRow.filesFailed,
                  error_summary: lastRunRow.errorSummary,
                }
              : null,
          files: filesStatus,
        },
        aggregates_snapshot: null,
      };
    },
  };

  const findAppliedMutationInDb = async (
    clientMutationId: string,
  ): Promise<AppliedClientMutationRecord | null> => {
    const rows = await clients.httpDb
      .select()
      .from(appliedClientMutations)
      .where(eq(appliedClientMutations.clientMutationId, clientMutationId))
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      clientMutationId: row.clientMutationId,
      payloadHash: row.payloadHash,
      appliedAt: row.appliedAt,
      resultStatus: row.resultStatus,
      resultRevision: row.resultRevision,
    };
  };

  const deltaMutationRepository = createIdempotentDeltaMutationRepository({
    findAppliedMutation: findAppliedMutationInDb,
    getLatestRevision: () => fetchLatestSyncRevision(clients),
    async applyAndRecordMutation({ mutation, payloadHash }) {
      const patch: TransactionPatchInput = {
        ...(mutation.kind === 'upsert_note' ? { note: mutation.note } : {}),
        ...(mutation.kind === 'set_category'
          ? {
              category: mutation.category,
              ...(mutation.category_id !== undefined ? { category_id: mutation.category_id } : {}),
              ...(mutation.subcategory_id !== undefined
                ? { subcategory_id: mutation.subcategory_id }
                : {}),
            }
          : {}),
        ...(mutation.kind === 'set_internal_transfer'
          ? { is_internal_transfer: mutation.is_internal_transfer }
          : {}),
      };

      try {
        return await clients.poolDb.transaction(async (tx) => {
          const existingRows = await tx
            .select()
            .from(appliedClientMutations)
            .where(eq(appliedClientMutations.clientMutationId, mutation.client_mutation_id))
            .limit(1);

          const existing = existingRows[0];
          if (existing !== undefined) {
            if (existing.payloadHash !== payloadHash) {
              return { kind: 'conflict' } as const;
            }
            return {
              kind: 'duplicate',
              revision: toSyncRevision(existing.resultRevision),
            } as const;
          }

          const patchResult = await patchTransactionInTx(tx, mutation.transaction_id, patch);
          if (!patchResult.ok) {
            return { kind: 'not_found' } as const;
          }

          const [inserted] = await tx
            .insert(appliedClientMutations)
            .values({
              clientMutationId: mutation.client_mutation_id,
              payloadHash,
              appliedAt: new Date(),
              resultStatus: 'applied',
              resultRevision: patchResult.latest_revision,
            })
            .onConflictDoNothing({ target: appliedClientMutations.clientMutationId })
            .returning();

          if (inserted === undefined) {
            throw new ConcurrentMutationConflictError();
          }

          return {
            kind: 'applied',
            revision: patchResult.latest_revision,
          } as const;
        });
      } catch (err) {
        if (err instanceof ConcurrentMutationConflictError) {
          const winner = await findAppliedMutationInDb(mutation.client_mutation_id);
          if (winner !== null) {
            if (winner.payloadHash !== payloadHash) {
              return { kind: 'conflict' };
            }
            return {
              kind: 'duplicate',
              revision: toSyncRevision(winner.resultRevision),
            };
          }
        }
        throw err;
      }
    },
  });

  const driveSyncService = createResilientDriveSyncService({
    syncWorkerUrl: env.SYNC_WORKER_URL,
    internalWorkerToken,
    store: {
      async findActiveRunningRuns() {
        return clients.httpDb
          .select({ id: driveSyncRuns.id, startedAt: driveSyncRuns.startedAt })
          .from(driveSyncRuns)
          .where(eq(driveSyncRuns.status, 'running'))
          .orderBy(desc(driveSyncRuns.startedAt));
      },
      async createRunningRun() {
        const [createdRun] = await clients.poolDb.transaction(async (tx) => {
          const rev = await allocateNextRevision(tx);
          return tx
            .insert(driveSyncRuns)
            .values({
              triggerMode: 'manual',
              status: 'running',
              revision: rev,
            })
            .returning({ id: driveSyncRuns.id, startedAt: driveSyncRuns.startedAt });
        });
        return createdRun ?? null;
      },
      async markRunFailed(runId: string, summary: string) {
        await clients.poolDb.transaction(async (tx) => {
          const failRev = await allocateNextRevision(tx);
          await tx
            .update(driveSyncRuns)
            .set({
              status: 'failed',
              finishedAt: new Date(),
              errorSummary: summary,
              revision: failRev,
            })
            .where(eq(driveSyncRuns.id, runId));
        });
      },
    },
  });

  const aiBackfillDispatcher = createHttpAiBackfillDispatcher({
    syncWorkerUrl: env.SYNC_WORKER_URL,
    internalWorkerToken,
    store: {
      async findActiveRunningRuns() {
        return clients.httpDb
          .select({ id: aiCategorizationRuns.id, startedAt: aiCategorizationRuns.startedAt })
          .from(aiCategorizationRuns)
          .where(eq(aiCategorizationRuns.status, 'running'))
          .orderBy(desc(aiCategorizationRuns.startedAt));
      },
      async markRunFailed(runId: string, summary: string) {
        const now = new Date();
        await clients.poolDb
          .update(aiCategorizationRuns)
          .set({
            status: 'failed',
            lastError: summary,
            finishedAt: now,
            updatedAt: now,
          })
          .where(eq(aiCategorizationRuns.id, runId));
      },
      async markRunCancelled(runId: string) {
        const now = new Date();
        await clients.poolDb
          .update(aiCategorizationRuns)
          .set({
            status: 'cancelled',
            finishedAt: now,
            updatedAt: now,
          })
          .where(eq(aiCategorizationRuns.id, runId));
      },
    },
  });

  const analyticsMonarchRepository = createNeonAnalyticsRepository(clients);
  const aiMonthlyBriefDispatcher = createHttpAiMonthlyBriefDispatcher({
    syncWorkerUrl: env.SYNC_WORKER_URL,
    internalWorkerToken,
  });
  const transferDecisionDispatcher = createHttpTransferDecisionDispatcher({
    syncWorkerUrl: env.SYNC_WORKER_URL,
    internalWorkerToken,
  });

  return {
    sessionSecret: env.CLAIRFLUX_SESSION_SECRET,
    allowedWebOrigin: env.CLAIRFLUX_WEB_ORIGIN,
    accessSecretHash: env.CLAIRFLUX_ACCESS_SECRET_HASH,
    sessionRepository: createNeonSessionRepository(clients),
    getLatestRevision: () => fetchLatestSyncRevision(clients),
    healthRepository,
    accountsRepository,
    syncDeltaRepository,
    driveSyncService,
    transactionsRepository,
    rulesRepository,
    categoriesRepository,
    aiCategorizationRepository,
    aiBackfillDispatcher,
    budgetsRepository,
    budgetMonarchRepository,
    analyticsRepository,
    analyticsMonarchRepository,
    aiMonthlyBriefDispatcher,
    deltaMutationRepository,
    balanceAnchorsRepository,
    transferReconciliationRepository,
    transferDecisionDispatcher,
    settingsService,
    apk: apkRepository,
  };
}

export interface RunningApiServer {
  readonly server: ServerType;
  readonly shutdown: () => Promise<void>;
  readonly ready: Promise<void>;
}

async function ensureAllStartupSchemas(clients: NeonClients): Promise<void> {
  await ensureLot1CategoriesSchemaAndSeed(clients);
  await ensureLot2AiSchema(clients);
  await ensureLot3BudgetMonarchSchema(clients);
  await ensureLot4AnalyticsRecurringSchema(clients);
  await ensureDriveArchivesSchema(clients);
  await ensureBalanceAnchorsSchema(clients);
  await ensureAppSecretsSchema(clients);
  await ensureAppSettingsSchema(clients);
  await ensureGovernanceAndBudgetSettingsSchema(clients);
  try {
    await clients.poolDb
      .update(syncMeta)
      .set({ schemaVersion: CLAIRFLUX_DELTA_SCHEMA_VERSION, updatedAt: new Date() });
  } catch {
    // sync_meta table may not be present in minimal test databases
  }
}

export function startServer(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): RunningApiServer {
  const env = parseApiEnv(rawEnv);
  if (
    env.NODE_ENV === 'production' &&
    !env.CLAIRFLUX_ACCESS_SECRET_HASH.startsWith('$argon2id$') &&
    !env.CLAIRFLUX_ACCESS_SECRET_HASH.startsWith('$scrypt$') &&
    !env.CLAIRFLUX_ACCESS_SECRET_HASH.startsWith('scrypt:')
  ) {
    console.warn(
      '[api] AVERTISSEMENT SÉCURITÉ : CLAIRFLUX_ACCESS_SECRET_HASH utilise un format legacy (SHA-256) ou un hash altéré par interpolation `$` dans Docker Compose/Arcane. Utilisez `scrypt:<salt>:<hash>` ou doublez les `$$` pour `$argon2id$`.',
    );
  }
  const internalWorkerToken = parseInternalWorkerToken(rawEnv);
  const clients = createNeonClients(env.DATABASE_URL);
  let schemaReady = false;
  const ready = ensureAllStartupSchemas(clients)
    .then(() => {
      schemaReady = true;
    })
    .catch((err: unknown) => {
      const errName = err instanceof Error ? err.name : 'UnknownError';
      const errMessage = err instanceof Error ? err.message : String(err);
      console.error(`[api] Échec critique initialisation schéma (${errName}): ${errMessage}`);
    });

  const deps = createNeonAppDependencies(
    env,
    clients,
    internalWorkerToken,
    createFilesystemApkRepository(),
    { isSchemaReady: () => schemaReady },
  );
  const app = createApp(deps);

  const server = serve({
    fetch: async (request, envInfo) => {
      const pathname = new URL(request.url, 'http://localhost').pathname;
      if (
        pathname !== '/healthz' &&
        pathname !== '/api/healthz' &&
        pathname !== '/readyz' &&
        pathname !== '/api/readyz'
      ) {
        await ready;
        if (!schemaReady) {
          return new Response(
            JSON.stringify({
              error: {
                code: 'DATABASE_UNAVAILABLE',
                message: 'Initialisation du schéma SQL en échec ou incomplète.',
                retryable: true,
                request_id: 'startup',
              },
            }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/json; charset=utf-8' },
            },
          );
        }
      }
      return app.fetch(request, envInfo);
    },
    port: env.PORT,
  });
  console.info(`[api] ClairFlux API v${CLAIRFLUX_BUILD_VERSION} démarrée sur le port ${env.PORT}.`);

  let shutdownPromise: Promise<void> | null = null;

  const shutdown = (): Promise<void> => {
    if (shutdownPromise !== null) {
      return shutdownPromise;
    }

    shutdownPromise = new Promise<void>((resolveShutdown) => {
      const forceTimer = setTimeout(() => {
        void clients.close().finally(resolveShutdown);
      }, 10_000);
      forceTimer.unref();

      server.close(() => {
        clearTimeout(forceTimer);
        void clients.close().finally(resolveShutdown);
      });
    });

    return shutdownPromise;
  };

  const handleSignal = (_signal: NodeJS.Signals): void => {
    void shutdown().then(() => {
      process.exit(0);
    });
  };

  process.on('SIGTERM', handleSignal);
  process.on('SIGINT', handleSignal);

  return { server, shutdown, ready };
}

const isMainModule =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isMainModule) {
  startServer();
}
