import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { serve } from '@hono/node-server';
import { Pool, neon } from '@neondatabase/serverless';
import {
  AccountTypeSchema,
  AiTriggerSourceSchema,
  ArchiveStatusSchema,
  BankSchema,
  CLAIRFLUX_BUILD_VERSION,
  CentsSchema,
  CheckpointErrorCodeSchema,
  CurrencySchema,
  DEFAULT_GEMINI_4_MODEL,
  DEFAULT_GEMINI_THINKING_LEVEL,
  EUR_FX_RATE_MICRO,
  FxRateMicroSchema,
  FxSourceSchema,
  GEMINI_MODEL_SETTING_KEY,
  INTERNAL_TRANSFER_SUBCATEGORY_ID,
  IsoDateSchema,
  RuleMatchModeSchema,
  TRANSFERS_ROOT_CATEGORY_ID,
  UNCATEGORIZED_CATEGORY_ID,
  assertNever,
  buildGeminiFallbackChain,
  classifyRevolutAccountCanonical,
  convertToEurCents,
  extractGeminiOutputText,
  isAllowedDriveFolderId,
  parseStoredGeminiModelSettings,
  resolveThinkingLevelForModel,
  toCents,
  toFxRateMicro,
  type AccountType,
  type AiTriggerSource,
  type AllowedDriveFolderId,
  type ArchiveStatus,
  type Bank,
  type Cents,
  type CheckpointErrorCode,
  type CheckpointStatus,
  type Currency,
  type DetectedTransferPair,
  type FxRateMicro,
  type Gemini4Model,
  type GeminiGenerativeModelName,
  type GeminiModelSettingsSource,
  type GeminiThinkingLevel,
  type PendingAccountSampleTx,
  type FxSource,
  type RuleMatchMode,
  type SyncRunStatus,
} from '@clairflux/shared';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import {
  matchInternalTransferPairs,
  normalizeLabel,
  shiftIsoDateDays,
  type MatchedTransferPairRecord,
  type TransferCandidateRecord,
} from './transfer-matcher.js';
export {
  matchInternalTransferPairs,
  normalizeLabel,
  type MatchedTransferPairRecord,
  type TransferCandidateRecord,
};
import { drizzle as drizzleHttp, type NeonHttpDatabase } from 'drizzle-orm/neon-http';
import { drizzle as drizzleServerless, type NeonDatabase } from 'drizzle-orm/neon-serverless';
import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  ALLOWED_DRIVE_FOLDER_ENTRIES,
  DriveDownloadError,
  InvalidDriveFolderScopeError,
  PdfUnreadableError,
  assertAllowedDriveFolderId,
  createDriveAccessTokenProvider,
  createGoogleDriveClient,
  extractPdfPagesInSubprocess,
  inferAccountMetadata,
  isSupportedStatementFile,
  prepareDrivePdfBatches,
  type DiscoveredDrivePdf,
  type FetchLike,
  type GoogleDriveClient,
  type PdfTextBatch,
  type PdfTextExtractor,
  type PreparedPdfStatement,
} from './drive-pdf.js';
import { parseBankCsvStatement } from './csv-statement.js';
import {
  NeonAiCategorizationStore,
  createHttpGeminiCategorizerClient,
  runAiCategorizationBackfill,
  type AiCategorizationRunResult,
  type CancelAiBackfillResult,
  type GeminiModelExecutionConfig,
  type TriggerAiBackfillResult,
} from './ai-categorizer.js';
import {
  AiMonthlyBriefRequestSchema,
  createHttpGeminiMonthlyBriefClient,
  generateAiMonthlyBrief,
  type AiMonthlyBriefRequest,
  type GenerateWorkerMonthlyBriefResult,
} from './ai-monthly-brief.js';
import {
  WorkerTransferDecisionRequestSchema,
  evaluateTransferPairsWithGeminiDecisions,
  type EvaluateTransferPairsWorkerResult,
  type TransferPairDecisionItem,
} from './ai-transfer-decisions.js';
import {
  STATEMENT_EXTRACTION_SYSTEM_INSTRUCTION,
  buildStatementExtractionPrompt,
  checkStatementBalanceCoherence,
} from './extraction-prompt.js';
import { decryptSecret } from './secret-crypto.js';

// ============================================================================
// Constants & Canonical Error Types
// ============================================================================

export const GEMINI_FALLBACK_MODELS: readonly GeminiGenerativeModelName[] =
  buildGeminiFallbackChain(DEFAULT_GEMINI_4_MODEL);

export type GeminiModelName = GeminiGenerativeModelName;

const DEFAULT_GEMINI_TIMEOUT_MS = 120_000;
const MS_PER_DAY = 86_400_000;
const MAX_REGEX_PATTERN_LENGTH = 120;

export class PipelineStepError extends Error {
  public readonly code: CheckpointErrorCode;

  public constructor(code: CheckpointErrorCode, message: string) {
    super(message);
    this.name = 'PipelineStepError';
    this.code = code;
  }
}

export function mapUnknownToCheckpointError(err: unknown): {
  readonly code: CheckpointErrorCode;
  readonly message: string;
} {
  if (err instanceof PipelineStepError) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof DriveDownloadError || err instanceof InvalidDriveFolderScopeError) {
    return { code: 'DRIVE_DOWNLOAD_ERROR', message: err.message };
  }
  if (err instanceof PdfUnreadableError) {
    return { code: 'PDF_UNREADABLE', message: err.message };
  }
  if (err instanceof Error) {
    return { code: 'GEMINI_SCHEMA_INVALID', message: err.message };
  }
  return { code: 'GEMINI_SCHEMA_INVALID', message: String(err) };
}

// ============================================================================
// Worker Environment Validation (Zod Boundary)
// ============================================================================

const emptyStringToUndefined = (value: unknown): unknown => {
  if (typeof value === 'string' && value.trim() === '') {
    return undefined;
  }
  return value;
};

const NeonDatabaseUrlSchema = z
  .string({ required_error: 'DATABASE_URL est requis.' })
  .trim()
  .min(1, 'DATABASE_URL ne peut pas être vide.')
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return (
          (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') &&
          Boolean(parsed.hostname) &&
          parsed.searchParams.get('sslmode') === 'require'
        );
      } catch {
        return false;
      }
    },
    {
      message:
        'DATABASE_URL doit être une URL PostgreSQL valide incluant sslmode=require.',
    },
  );

export const WorkerEnvSchema = z
  .object({
    DATABASE_URL: NeonDatabaseUrlSchema,
    GEMINI_API_KEY: z
      .string({ required_error: 'GEMINI_API_KEY est requis.' })
      .trim()
      .min(1, 'GEMINI_API_KEY ne peut pas être vide.'),
    GOOGLE_DRIVE_ACCESS_TOKEN: z.preprocess(
      emptyStringToUndefined,
      z.string().trim().min(1).optional(),
    ),
    GOOGLE_DRIVE_CREDENTIALS_PATH: z.preprocess(
      emptyStringToUndefined,
      z.string().trim().min(1).optional(),
    ),
    INTERNAL_WORKER_TOKEN: z
      .string({ required_error: 'INTERNAL_WORKER_TOKEN est requis.' })
      .min(16, 'INTERNAL_WORKER_TOKEN doit contenir au moins 16 caractères.'),
    APP_SECRETS_ENCRYPTION_KEY: z.preprocess(
      emptyStringToUndefined,
      z
        .string()
        .trim()
        .min(32, 'APP_SECRETS_ENCRYPTION_KEY doit contenir au moins 32 caractères.')
        .optional(),
    ),
    PORT: z.preprocess(
      emptyStringToUndefined,
      z.coerce.number().int().min(1).max(65535).default(4001),
    ),
    NODE_ENV: z.preprocess(
      emptyStringToUndefined,
      z.enum(['development', 'test', 'production']).default('development'),
    ),
  })
  .superRefine((env, ctx) => {
    if (
      env.GOOGLE_DRIVE_ACCESS_TOKEN === undefined &&
      env.GOOGLE_DRIVE_CREDENTIALS_PATH === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GOOGLE_DRIVE_ACCESS_TOKEN'],
        message:
          'GOOGLE_DRIVE_ACCESS_TOKEN ou GOOGLE_DRIVE_CREDENTIALS_PATH est requis.',
      });
    }
  });

export type WorkerEnv = Readonly<z.infer<typeof WorkerEnvSchema>>;

export class WorkerEnvValidationError extends Error {
  public readonly issues: ReadonlyArray<{ readonly path: string; readonly message: string }>;

  public constructor(
    issues: ReadonlyArray<{ readonly path: string; readonly message: string }>,
  ) {
    const summary = issues.map((i) => `${i.path}: ${i.message}`).join('; ');
    super(`Configuration worker invalide : ${summary}`);
    this.name = 'WorkerEnvValidationError';
    this.issues = issues;
  }
}

export function parseWorkerEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): WorkerEnv {
  const parsed = WorkerEnvSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.join('.') : 'env',
      message: issue.message,
    }));
    throw new WorkerEnvValidationError(issues);
  }
  return parsed.data;
}

// ============================================================================
// Gemini Extraction Zod Schemas (Zero Float, Strict Calendar Dates)
// ============================================================================

export const CalendarIsoDateSchema = IsoDateSchema.refine((value) => {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}, 'Date calendaire ISO invalide');

export const GeminiExtractedAccountSchema = z.object({
  detected_name: z.string().trim().min(1).max(120),
  external_ref_masked: z.string().trim().min(1).max(64),
  account_type: AccountTypeSchema,
  currency: CurrencySchema,
  opening_balance_cents: CentsSchema.nullable().optional(),
  closing_balance_cents: CentsSchema,
});
export type GeminiExtractedAccount = z.infer<typeof GeminiExtractedAccountSchema>;

export const GeminiExtractedTransactionSchema = z.object({
  account_ref_masked: z.string().trim().min(1).max(64),
  currency: CurrencySchema,
  booking_date: CalendarIsoDateSchema,
  value_date: CalendarIsoDateSchema.nullable().optional(),
  raw_label: z.string().trim().min(1),
  clean_label: z.string().trim().min(1).max(255),
  amount_cents: CentsSchema.refine((v) => v !== 0, {
    message: 'Le montant en centimes ne peut pas être égal à 0',
  }),
  statement_fx_rate_micro: FxRateMicroSchema.nullable().optional(),
});
export type GeminiExtractedTransaction = z.infer<typeof GeminiExtractedTransactionSchema>;

export const GeminiStatementExtractionSchema = z.object({
  statement_period_start: CalendarIsoDateSchema,
  statement_period_end: CalendarIsoDateSchema,
  accounts: z.array(GeminiExtractedAccountSchema).min(1),
  transactions: z.array(GeminiExtractedTransactionSchema),
});
export type GeminiStatementExtraction = z.infer<typeof GeminiStatementExtractionSchema>;

export const GeminiBatchExtractionSchema = z
  .object({
    statement_period_start: CalendarIsoDateSchema,
    statement_period_end: CalendarIsoDateSchema,
    accounts: z.array(GeminiExtractedAccountSchema),
    transactions: z.array(GeminiExtractedTransactionSchema),
  })
  .refine(
    (value) => value.transactions.length === 0 || value.accounts.length > 0,
    {
      message: 'Au moins un compte requis lorsque des transactions sont présentes.',
      path: ['accounts'],
    },
  );

export const CheckpointBatchRecordSchema = z.object({
  batchIndex: z.number().int().nonnegative(),
  pageStart: z.number().int().positive(),
  pageEnd: z.number().int().positive(),
  extraction: GeminiBatchExtractionSchema,
});
export type CheckpointBatchRecord = z.infer<typeof CheckpointBatchRecordSchema>;

export const CheckpointPayloadEnvelopeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('partial_batches'),
    totalBatches: z.number().int().positive(),
    completedBatches: z.array(CheckpointBatchRecordSchema),
  }),
  z.object({
    kind: z.literal('complete_statement'),
    statement: GeminiStatementExtractionSchema,
  }),
]);
export type CheckpointPayloadEnvelope = z.infer<typeof CheckpointPayloadEnvelopeSchema>;

// ============================================================================
// Gemini Client & Multi-Model Fallback Extraction Engine
// ============================================================================

export type GeminiCallErrorCode = Extract<
  CheckpointErrorCode,
  'GEMINI_TIMEOUT' | 'GEMINI_SCHEMA_INVALID' | 'GEMINI_QUOTA_EXCEEDED'
>;

export interface GeminiGenerateRequest {
  readonly model: GeminiModelName;
  readonly prompt: string;
  readonly systemInstruction?: string | undefined;
  readonly timeoutMs: number;
  readonly pdfInlineBase64?: string | undefined;
  readonly thinkingLevel?: GeminiThinkingLevel | undefined;
}

export type GeminiModelResponse =
  | { readonly ok: true; readonly rawJsonText: string }
  | {
      readonly ok: false;
      readonly errorCode: GeminiCallErrorCode;
      readonly authInvalid?: boolean | undefined;
      readonly message: string;
    };

export interface GeminiModelClient {
  generateStructuredStatement(
    request: GeminiGenerateRequest,
  ): Promise<GeminiModelResponse>;
}

const GeminiRestApiResponseSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(
                z.object({
                  text: z.string().optional(),
                  thought: z.boolean().optional(),
                }),
              )
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

const GeminiHttpErrorBodySchema = z.object({
  error: z
    .object({
      message: z.string().optional(),
      status: z.string().optional(),
    })
    .optional(),
});

async function extractGeminiHttpErrorDetail(response: Response): Promise<string> {
  try {
    const rawText = (await response.text()).trim();
    if (rawText.length === 0) {
      return '';
    }
    try {
      const parsed = GeminiHttpErrorBodySchema.safeParse(JSON.parse(rawText));
      const apiMsg = parsed.success ? parsed.data.error?.message?.trim() : undefined;
      if (apiMsg !== undefined && apiMsg.length > 0) {
        return apiMsg.slice(0, 240);
      }
    } catch {
      // Not JSON; fall through to raw text snippet
    }
    return rawText.slice(0, 240);
  } catch {
    return '';
  }
}

function stripMarkdownJsonFence(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/iu.exec(trimmed);
  return fenced?.[1] !== undefined ? fenced[1].trim() : trimmed;
}

export interface GeminiKeyTestResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly message: string;
}

const GEMINI_KEY_TEST_TIMEOUT_MS = 15_000;
const GEMINI_KEY_CACHE_TTL_MS = 10_000;
export const GEMINI_APP_SECRET_KEY = 'gemini_api_key' as const;

/**
 * Tests a Google Gemini API key against `GET /v1beta/models?pageSize=1` strictly using
 * the `'x-goog-api-key'` header (zero tokens consumed, never in URL query string).
 */
export async function testGeminiApiKey(
  apiKey: string,
  fetchFn: FetchLike = globalThis.fetch,
): Promise<GeminiKeyTestResult> {
  const trimmed = apiKey.trim();
  if (trimmed.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      message: 'Clé API Gemini absente ou vide.',
    };
  }

  let response: Response;
  try {
    response = await fetchFn(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-goog-api-key': trimmed,
        },
        signal: AbortSignal.timeout(GEMINI_KEY_TEST_TIMEOUT_MS),
      },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      statusCode: 504,
      message: `Impossible de contacter Google Gemini pour vérifier la clé : ${message}`,
    };
  }

  if (response.ok) {
    return {
      ok: true,
      statusCode: response.status,
      message: 'Clé API Gemini valide et opérationnelle.',
    };
  }

  const detail = await extractGeminiHttpErrorDetail(response);
  const suffix = detail.length > 0 ? ` — ${detail}` : '';
  if (response.status === 400 || response.status === 401 || response.status === 403) {
    return {
      ok: false,
      statusCode: response.status,
      message: `Clé API Gemini refusée par Google (HTTP ${response.status})${suffix}.`,
    };
  }

  return {
    ok: false,
    statusCode: response.status,
    message: `Erreur Google Gemini lors de la vérification (HTTP ${response.status})${suffix}.`,
  };
}

export function createHttpGeminiClient(options: {
  readonly apiKey: string | (() => Promise<string> | string);
  readonly fetchFn?: FetchLike | undefined;
}): GeminiModelClient {
  const fetchFn: FetchLike = options.fetchFn ?? globalThis.fetch;
  const resolveApiKey = async (): Promise<string> => {
    const raw = typeof options.apiKey === 'function' ? await options.apiKey() : options.apiKey;
    return raw.trim();
  };

  return {
    async generateStructuredStatement(
      request: GeminiGenerateRequest,
    ): Promise<GeminiModelResponse> {
      const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.model)}:generateContent`;
      const apiKey = await resolveApiKey();
      if (apiKey.length === 0) {
        return {
          ok: false,
          errorCode: 'GEMINI_SCHEMA_INVALID',
          authInvalid: true,
          message:
            'Clé API Gemini absente ou vide. Mettez à jour votre clé dans Paramètres > Clé API Gemini.',
        };
      }

      const requestParts: Array<
        | { readonly text: string }
        | { readonly inlineData: { readonly mimeType: 'application/pdf'; readonly data: string } }
      > =
        request.pdfInlineBase64 !== undefined
          ? [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: request.pdfInlineBase64,
                },
              },
              { text: request.prompt },
            ]
          : [{ text: request.prompt }];

      const resolvedThinkingLevel =
        request.thinkingLevel !== undefined
          ? resolveThinkingLevelForModel(request.model, request.thinkingLevel)
          : undefined;

      let response: Response;
      try {
        response = await fetchFn(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            ...(request.systemInstruction !== undefined
              ? {
                  systemInstruction: {
                    parts: [{ text: request.systemInstruction }],
                  },
                }
              : {}),
            contents: [{ role: 'user', parts: requestParts }],
            generationConfig: {
              temperature: 0,
              maxOutputTokens: 65536,
              responseMimeType: 'application/json',
              ...(resolvedThinkingLevel !== undefined
                ? { thinkingConfig: { thinkingLevel: resolvedThinkingLevel } }
                : {}),
            },
          }),
          signal: AbortSignal.timeout(request.timeoutMs),
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (
          err instanceof Error &&
          (err.name === 'AbortError' || err.name === 'TimeoutError' || /timed?\s*out/iu.test(message))
        ) {
          return {
            ok: false,
            errorCode: 'GEMINI_TIMEOUT',
            message: `Timeout Gemini (${request.model}) : ${message}`,
          };
        }
        return {
          ok: false,
          errorCode: 'GEMINI_TIMEOUT',
          message: `Erreur réseau Gemini (${request.model}) : ${message}`,
        };
      }

      if (response.status === 401 || response.status === 403) {
        const detail = await extractGeminiHttpErrorDetail(response);
        const suffix = detail.length > 0 ? ` — ${detail}` : '';
        return {
          ok: false,
          errorCode: 'GEMINI_SCHEMA_INVALID',
          authInvalid: true,
          message: `Clé API Gemini invalide ou expirée (HTTP ${response.status} sur ${request.model}${suffix}). Mettez à jour votre clé dans Paramètres > Clé API Gemini.`,
        };
      }

      if (response.status === 429) {
        return {
          ok: false,
          errorCode: 'GEMINI_QUOTA_EXCEEDED',
          message: `Quota Gemini dépassé sur ${request.model} (HTTP 429).`,
        };
      }

      if (response.status === 504 || response.status === 408) {
        return {
          ok: false,
          errorCode: 'GEMINI_TIMEOUT',
          message: `Délai Gemini dépassé sur ${request.model} (HTTP ${response.status}).`,
        };
      }

      if (!response.ok) {
        const detail = await extractGeminiHttpErrorDetail(response);
        const suffix = detail.length > 0 ? ` — ${detail}` : '';
        return {
          ok: false,
          errorCode: 'GEMINI_SCHEMA_INVALID',
          message: `Erreur HTTP Gemini ${response.status} sur ${request.model}${suffix}.`,
        };
      }

      let rawBody: unknown;
      try {
        rawBody = await response.json();
      } catch {
        return {
          ok: false,
          errorCode: 'GEMINI_SCHEMA_INVALID',
          message: `Réponse HTTP non-JSON reçue de ${request.model}.`,
        };
      }

      const envelope = GeminiRestApiResponseSchema.safeParse(rawBody);
      const rawText = envelope.success
        ? extractGeminiOutputText(envelope.data.candidates?.[0]?.content?.parts)
        : undefined;

      if (rawText === undefined || rawText.trim().length === 0) {
        return {
          ok: false,
          errorCode: 'GEMINI_SCHEMA_INVALID',
          message: `Aucun texte JSON structuré retourné par ${request.model}.`,
        };
      }

      return { ok: true, rawJsonText: rawText };
    },
  };
}

export interface BatchExtractionResult {
  readonly extraction: GeminiStatementExtraction;
  readonly modelUsed: GeminiModelName;
  readonly attempts: ReadonlyArray<{
    readonly model: GeminiModelName;
    readonly errorCode?: GeminiCallErrorCode | undefined;
    readonly message?: string | undefined;
  }>;
}

const ACCOUNT_TYPE_ALIAS_MAP: Readonly<Record<string, AccountType>> = {
  courant: 'courant',
  checking: 'courant',
  current: 'courant',
  main: 'courant',
  principal: 'courant',
  personal: 'courant',
  epargne: 'epargne',
  savings: 'epargne',
  livret: 'epargne',
  carte_differee: 'carte_differee',
  'carte differee': 'carte_differee',
  deferred_card: 'carte_differee',
  credit_card: 'carte_differee',
  credit: 'carte_differee',
  multi_devises: 'multi_devises',
  'multi-devises': 'multi_devises',
  multi_currency: 'multi_devises',
  multicurrency: 'multi_devises',
  coffre: 'coffre',
  vault: 'coffre',
  pocket: 'coffre',
  poche: 'coffre',
  autre: 'autre',
  other: 'autre',
  investissement: 'autre',
  investment: 'autre',
  trading: 'autre',
  actions: 'autre',
  bourse: 'autre',
  crypto: 'autre',
};

function normalizeAccountType(rawType: unknown, fallback: AccountType): AccountType {
  if (typeof rawType !== 'string') {
    return fallback;
  }
  const normalized = rawType
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '');
  if (normalized.length === 0) {
    return fallback;
  }
  return ACCOUNT_TYPE_ALIAS_MAP[normalized] ?? 'autre';
}

function parseSupportedCurrency(rawCurrency: unknown, fallback: Currency): Currency | null {
  if (typeof rawCurrency !== 'string' || rawCurrency.trim().length === 0) {
    return fallback;
  }
  const upper = rawCurrency.trim().toUpperCase();
  const parsed = CurrencySchema.safeParse(upper);
  return parsed.success ? parsed.data : null;
}

function normalizeMaskedAccountRef(rawRef: string): string {
  const trimmed = rawRef.trim();
  const collapsedStars = trimmed.replace(/\*{2,}/gu, '****');
  return collapsedStars.slice(0, 64);
}

/**
 * Normalizes any Revolut statement account into a stable canonical identity so
 * consecutive PDF statements reuse the exact same account row instead of creating duplicates.
 */
export function canonicalizeRevolutAccount(input: {
  readonly detectedName: string;
  readonly accountType: AccountType;
  readonly currency: Currency;
  readonly rawRef: string;
}): {
  readonly externalRefMasked: string;
  readonly accountType: AccountType;
  readonly detectedName: string;
} {
  const canonical = classifyRevolutAccountCanonical({
    nickname: input.detectedName,
    detectedName: input.detectedName,
    accountType: input.accountType,
    externalRefMasked: input.rawRef,
    currency: input.currency,
  });
  return {
    externalRefMasked: canonical.canonicalRef,
    accountType: canonical.canonicalAccountType,
    detectedName: canonical.canonicalNickname,
  };
}

function normalizeGeminiStatementPayload(
  rawJson: unknown,
  context: {
    readonly bank: Bank;
    readonly inferredAccountType: AccountType;
    readonly inferredCurrency: Currency;
  },
): unknown {
  let candidate: unknown = rawJson;
  if (Array.isArray(rawJson)) {
    const objectItems = rawJson.filter((item): item is Record<string, unknown> => isPlainRecord(item));
    if (objectItems.length === 1) {
      candidate = objectItems[0];
    } else if (objectItems.length > 1) {
      const firstItem = objectItems[0];
      const mergedAccounts: unknown[] = [];
      const mergedTransactions: unknown[] = [];
      for (const item of objectItems) {
        if (Array.isArray(item['accounts'])) {
          mergedAccounts.push(...item['accounts']);
        }
        if (Array.isArray(item['transactions'])) {
          mergedTransactions.push(...item['transactions']);
        }
      }
      candidate = {
        ...firstItem,
        accounts: mergedAccounts,
        transactions: mergedTransactions,
      };
    }
  }

  if (!isPlainRecord(candidate)) {
    return candidate;
  }

  const refMapping = new Map<string, string>();
  const ignoredAccountRefs = new Set<string>();
  const rawAccounts = Array.isArray(candidate['accounts']) ? candidate['accounts'] : [];
  const normalizedAccounts: unknown[] = [];

  for (const acc of rawAccounts) {
    if (!isPlainRecord(acc)) {
      normalizedAccounts.push(acc);
      continue;
    }

    const supportedCurrency = parseSupportedCurrency(acc['currency'], context.inferredCurrency);
    const accType = normalizeAccountType(acc['account_type'], context.inferredAccountType);
    const rawRef =
      typeof acc['external_ref_masked'] === 'string' ? acc['external_ref_masked'].trim() : '';

    if (supportedCurrency === null) {
      const rawCurrencyLabel =
        typeof acc['currency'] === 'string' ? acc['currency'].trim().toUpperCase() : 'INCONNUE';
      console.warn(
        `[sync-worker] Compte en devise non supportée ignoré (${rawCurrencyLabel}) dans ${context.bank}.`,
      );
      if (rawRef.length > 0) {
        ignoredAccountRefs.add(rawRef);
        ignoredAccountRefs.add(normalizeMaskedAccountRef(rawRef));
      }
      continue;
    }

    const fallbackRef = `${context.bank.toUpperCase()}-${accType.toUpperCase()}-${supportedCurrency}`;
    let normalizedRef = rawRef.length > 0 ? normalizeMaskedAccountRef(rawRef) : fallbackRef;
    let resolvedAccountType = accType;
    let resolvedDetectedName =
      typeof acc['detected_name'] === 'string' && acc['detected_name'].trim().length > 0
        ? acc['detected_name'].trim()
        : `${context.bank} ${supportedCurrency}`;

    if (context.bank === 'revolut') {
      const canonical = canonicalizeRevolutAccount({
        detectedName: resolvedDetectedName,
        accountType: accType,
        currency: supportedCurrency,
        rawRef,
      });
      normalizedRef = canonical.externalRefMasked;
      resolvedAccountType = canonical.accountType;
      resolvedDetectedName = canonical.detectedName;
    }

    if (rawRef.length > 0) {
      refMapping.set(rawRef, normalizedRef);
      refMapping.set(normalizeMaskedAccountRef(rawRef), normalizedRef);
    }

    normalizedAccounts.push({
      ...acc,
      detected_name: resolvedDetectedName,
      account_type: resolvedAccountType,
      currency: supportedCurrency,
      external_ref_masked: normalizedRef,
    });
  }

  const defaultAccountRef =
    normalizedAccounts.length === 1 &&
    isPlainRecord(normalizedAccounts[0]) &&
    typeof normalizedAccounts[0]['external_ref_masked'] === 'string'
      ? normalizedAccounts[0]['external_ref_masked']
      : context.bank === 'revolut'
        ? canonicalizeRevolutAccount({
            detectedName: `${context.bank} ${context.inferredCurrency}`,
            accountType: context.inferredAccountType,
            currency: context.inferredCurrency,
            rawRef: '',
          }).externalRefMasked
        : `${context.bank.toUpperCase()}-${context.inferredAccountType.toUpperCase()}-${context.inferredCurrency}`;

  const rawTransactions = Array.isArray(candidate['transactions']) ? candidate['transactions'] : [];
  const normalizedTransactions: unknown[] = [];

  for (const tx of rawTransactions) {
    if (!isPlainRecord(tx)) {
      normalizedTransactions.push(tx);
      continue;
    }

    const rawTxRef =
      typeof tx['account_ref_masked'] === 'string' ? tx['account_ref_masked'].trim() : '';
    const supportedCurrency = parseSupportedCurrency(tx['currency'], context.inferredCurrency);
    if (
      supportedCurrency === null ||
      (rawTxRef.length > 0 &&
        (ignoredAccountRefs.has(rawTxRef) ||
          ignoredAccountRefs.has(normalizeMaskedAccountRef(rawTxRef))))
    ) {
      continue;
    }

    const mappedRef =
      rawTxRef.length === 0
        ? defaultAccountRef
        : refMapping.get(rawTxRef) ?? normalizeMaskedAccountRef(rawTxRef);

    normalizedTransactions.push({
      ...tx,
      currency: supportedCurrency,
      account_ref_masked: mappedRef,
    });
  }

  return {
    ...candidate,
    accounts: normalizedAccounts,
    transactions: normalizedTransactions,
  };
}

export async function extractBatchWithFallback(input: {
  readonly client: GeminiModelClient;
  readonly bank: Bank;
  readonly fileName: string;
  readonly inferredAccountType: AccountType;
  readonly inferredCurrency: Currency;
  readonly batch: PdfTextBatch;
  readonly timeoutMs?: number | undefined;
  readonly pdfInlineBase64?: string | undefined;
  readonly modelConfig?: GeminiModelExecutionConfig | undefined;
}): Promise<BatchExtractionResult> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const primaryModel: Gemini4Model = input.modelConfig?.model ?? DEFAULT_GEMINI_4_MODEL;
  const thinkingLevel: GeminiThinkingLevel =
    input.modelConfig?.thinkingLevel ?? DEFAULT_GEMINI_THINKING_LEVEL;
  const fallbackChain = buildGeminiFallbackChain(primaryModel);
  const prompt = buildStatementExtractionPrompt({
    bank: input.bank,
    fileName: input.fileName,
    inferredAccountType: input.inferredAccountType,
    inferredCurrency: input.inferredCurrency,
    batch: input.batch,
  });

  const attempts: Array<{
    readonly model: GeminiModelName;
    readonly errorCode?: GeminiCallErrorCode | undefined;
    readonly message?: string | undefined;
  }> = [];

  for (const model of fallbackChain) {
    const resolvedThinkingLevel = resolveThinkingLevelForModel(model, thinkingLevel);
    const response = await input.client.generateStructuredStatement({
      model,
      prompt,
      systemInstruction: STATEMENT_EXTRACTION_SYSTEM_INSTRUCTION,
      timeoutMs,
      ...(input.pdfInlineBase64 !== undefined
        ? { pdfInlineBase64: input.pdfInlineBase64 }
        : {}),
      ...(resolvedThinkingLevel !== undefined ? { thinkingLevel: resolvedThinkingLevel } : {}),
    });

    if (!response.ok) {
      console.warn(
        `[sync-worker] Gemini ${model} lot ${input.batch.batchIndex + 1}/${input.batch.totalBatches} (${input.fileName}) en échec: ${response.errorCode} — ${response.message}`,
      );
      attempts.push({
        model,
        errorCode: response.errorCode,
        message: response.message,
      });
      if (response.authInvalid === true) {
        throw new PipelineStepError('GEMINI_SCHEMA_INVALID', response.message);
      }
      continue;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripMarkdownJsonFence(response.rawJsonText));
    } catch {
      console.warn(
        `[sync-worker] Gemini ${model} lot ${input.batch.batchIndex + 1}/${input.batch.totalBatches} (${input.fileName}): JSON invalide`,
      );
      attempts.push({
        model,
        errorCode: 'GEMINI_SCHEMA_INVALID',
        message: `JSON invalide retourné par ${model}.`,
      });
      continue;
    }

    const normalizedJson = normalizeGeminiStatementPayload(parsedJson, {
      bank: input.bank,
      inferredAccountType: input.inferredAccountType,
      inferredCurrency: input.inferredCurrency,
    });
    const batchSchema =
      input.batch.totalBatches > 1
        ? GeminiBatchExtractionSchema
        : GeminiStatementExtractionSchema;
    const validated = batchSchema.safeParse(normalizedJson);
    if (!validated.success) {
      const firstIssue = validated.error.issues[0];
      const issueMsg = `Validation Zod échouée (${model}) : ${firstIssue?.path.join('.') ?? 'root'} - ${firstIssue?.message ?? 'invalid'}`;
      console.warn(
        `[sync-worker] Gemini ${model} lot ${input.batch.batchIndex + 1}/${input.batch.totalBatches} (${input.fileName}): ${issueMsg}`,
      );
      attempts.push({
        model,
        errorCode: 'GEMINI_SCHEMA_INVALID',
        message: issueMsg,
      });
      continue;
    }

    attempts.push({ model });
    return {
      extraction: validated.data,
      modelUsed: model,
      attempts,
    };
  }

  const lastAttempt = attempts[attempts.length - 1];
  const fallbackCode: GeminiCallErrorCode =
    lastAttempt?.errorCode ?? 'GEMINI_SCHEMA_INVALID';
  const summary = attempts
    .map((a) => `${a.model}: ${a.errorCode ?? 'ok'} (${a.message ?? ''})`)
    .join(' | ');

  throw new PipelineStepError(
    fallbackCode,
    `Échec d'extraction Gemini après fallback complet [${fallbackChain.join(' -> ')}] : ${summary}`,
  );
}

export function mergeBatchExtractions(
  batchRecords: readonly CheckpointBatchRecord[],
): GeminiStatementExtraction {
  const sorted = [...batchRecords].sort((a, b) => a.batchIndex - b.batchIndex);
  const first = sorted[0];
  if (first === undefined) {
    throw new PipelineStepError(
      'GEMINI_SCHEMA_INVALID',
      'Aucun lot extrait à fusionner.',
    );
  }

  let periodStart = first.extraction.statement_period_start;
  let periodEnd = first.extraction.statement_period_end;
  const accountByKey = new Map<string, GeminiExtractedAccount>();
  const allTransactions: GeminiExtractedTransaction[] = [];

  for (const record of sorted) {
    const ext = record.extraction;
    if (ext.statement_period_start < periodStart) {
      periodStart = ext.statement_period_start;
    }
    if (ext.statement_period_end > periodEnd) {
      periodEnd = ext.statement_period_end;
    }
    for (const account of ext.accounts) {
      const key = `${account.external_ref_masked}|${account.currency}`;
      const existing = accountByKey.get(key);
      if (existing === undefined) {
        accountByKey.set(key, account);
      } else {
        const keepPriorClosingBalance =
          ext.transactions.length === 0 &&
          account.closing_balance_cents === 0 &&
          existing.closing_balance_cents !== 0;
        accountByKey.set(key, {
          ...existing,
          closing_balance_cents: keepPriorClosingBalance
            ? existing.closing_balance_cents
            : account.closing_balance_cents,
          opening_balance_cents:
            existing.opening_balance_cents ?? account.opening_balance_cents,
        });
      }
    }
    allTransactions.push(...ext.transactions);
  }

  const accountsByCurrency = new Map<Currency, GeminiExtractedAccount[]>();
  for (const account of accountByKey.values()) {
    const list = accountsByCurrency.get(account.currency) ?? [];
    list.push(account);
    accountsByCurrency.set(account.currency, list);
  }

  const alignedTransactions = allTransactions.map((tx) => {
    const exactKey = `${tx.account_ref_masked}|${tx.currency}`;
    if (accountByKey.has(exactKey)) {
      return tx;
    }
    const matchingCurrencyAccounts = accountsByCurrency.get(tx.currency) ?? [];
    const soleAccount =
      matchingCurrencyAccounts.length === 1 ? matchingCurrencyAccounts[0] : undefined;
    if (soleAccount !== undefined) {
      return {
        ...tx,
        account_ref_masked: soleAccount.external_ref_masked,
      };
    }
    return tx;
  });

  return GeminiStatementExtractionSchema.parse({
    statement_period_start: periodStart,
    statement_period_end: periodEnd,
    accounts: [...accountByKey.values()],
    transactions: alignedTransactions,
  });
}

// ============================================================================
// FX Rate Conversion & Date-Based Cache/Fallback (fx_rate_micro EUR <-> USD)
// ============================================================================

export interface FxRateLookupHit {
  readonly rateDate: string;
  readonly rateMicro: FxRateMicro;
  readonly source: FxSource;
}

export interface FxRateStore {
  getExactRate(
    rateDate: string,
    baseCurrency: Currency,
    quoteCurrency: Currency,
  ): Promise<{ readonly rateMicro: FxRateMicro; readonly source: FxSource } | null>;
  getNearestPriorRate(
    rateDate: string,
    baseCurrency: Currency,
    quoteCurrency: Currency,
    maxLookbackDays: number,
  ): Promise<FxRateLookupHit | null>;
  saveRate(entry: {
    readonly rateDate: string;
    readonly baseCurrency: Currency;
    readonly quoteCurrency: Currency;
    readonly rateMicro: FxRateMicro;
    readonly source: FxSource;
  }): Promise<void>;
}

export type ExternalFxRateFetcher = (
  rateDate: string,
  baseCurrency: Currency,
  quoteCurrency: Currency,
) => Promise<{ readonly rateDate: string; readonly rateMicro: FxRateMicro; readonly source: FxSource } | null>;

const FX_HTTP_TIMEOUT_MS = 10_000;
const FX_MAX_LOOKBACK_DAYS = 14;

const FrankfurterRangeResponseSchema = z.object({
  rates: z.record(z.string(), z.record(z.string(), z.number().positive())),
});

const EcbSdmxResponseSchema = z.object({
  dataSets: z
    .array(
      z.object({
        series: z.record(
          z.string(),
          z.object({
            observations: z.record(z.string(), z.array(z.number().positive()).min(1)),
          }),
        ),
      }),
    )
    .min(1),
  structure: z.object({
    dimensions: z.object({
      observation: z
        .array(
          z.object({
            values: z.array(z.object({ id: z.string() })),
          }),
        )
        .min(1),
    }),
  }),
});

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const utcMs = Date.parse(`${isoDate}T00:00:00.000Z`);
  return new Date(utcMs + deltaDays * MS_PER_DAY).toISOString().slice(0, 10);
}

function lookupRateInDateMap(
  ratesByDate: ReadonlyMap<string, FxRateMicro>,
  targetDate: string,
  maxLookbackDays: number,
): { readonly rateDate: string; readonly rateMicro: FxRateMicro } | null {
  for (let offset = 0; offset <= maxLookbackDays; offset += 1) {
    const candidate = offset === 0 ? targetDate : shiftIsoDate(targetDate, -offset);
    const hit = ratesByDate.get(candidate);
    if (hit !== undefined) {
      return { rateDate: candidate, rateMicro: hit };
    }
  }
  return null;
}

async function fetchFrankfurterRange(
  url: string,
  quoteCurrency: Currency,
  fetchFn: typeof fetch,
): Promise<Map<string, FxRateMicro> | null> {
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FX_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) {
      return null;
    }
    const parsed = FrankfurterRangeResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      return null;
    }
    const map = new Map<string, FxRateMicro>();
    for (const [dateKey, quoteMap] of Object.entries(parsed.data.rates)) {
      const rateNum = quoteMap[quoteCurrency];
      if (typeof rateNum === 'number' && Number.isFinite(rateNum) && rateNum > 0) {
        map.set(dateKey, toFxRateMicro(Math.max(1, Math.round(rateNum * 1_000_000))));
      }
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  }
}

async function fetchEcbSdmxRange(
  startDate: string,
  endDate: string,
  baseCurrency: Currency,
  quoteCurrency: Currency,
  fetchFn: typeof fetch,
): Promise<Map<string, FxRateMicro> | null> {
  if (baseCurrency === quoteCurrency) {
    return null;
  }
  const url = `https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=${startDate}&endPeriod=${endDate}&format=jsondata`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FX_HTTP_TIMEOUT_MS),
    });
    if (!res.ok) {
      return null;
    }
    const parsed = EcbSdmxResponseSchema.safeParse(await res.json());
    if (!parsed.success) {
      return null;
    }
    const firstDataset = parsed.data.dataSets[0];
    const firstObsDim = parsed.data.structure.dimensions.observation[0];
    if (firstDataset === undefined || firstObsDim === undefined) {
      return null;
    }
    const firstSeries = Object.values(firstDataset.series)[0];
    if (firstSeries === undefined) {
      return null;
    }
    const map = new Map<string, FxRateMicro>();
    for (let idx = 0; idx < firstObsDim.values.length; idx += 1) {
      const dateEntry = firstObsDim.values[idx];
      const obsValues = firstSeries.observations[String(idx)];
      const usdPerEur = obsValues?.[0];
      if (
        dateEntry === undefined ||
        typeof usdPerEur !== 'number' ||
        !Number.isFinite(usdPerEur) ||
        usdPerEur <= 0
      ) {
        continue;
      }
      const eurToUsdMicro = toFxRateMicro(Math.max(1, Math.round(usdPerEur * 1_000_000)));
      const rateMicro =
        baseCurrency === 'EUR' ? eurToUsdMicro : invertFxRateMicro(eurToUsdMicro);
      map.set(dateEntry.id, rateMicro);
    }
    return map.size > 0 ? map : null;
  } catch {
    return null;
  }
}

/**
 * Fetches official ECB EUR <-> USD reference rates per calendar year (including late December
 * of the previous year for New Year holidays) with an in-memory range cache and 3-provider fallback.
 */
export function createEcbReferenceFxFetcher(
  fetchFn: typeof fetch = fetch,
): ExternalFxRateFetcher {
  const yearRangeCache = new Map<string, Map<string, FxRateMicro>>();

  return async (rateDate, baseCurrency, quoteCurrency) => {
    if (baseCurrency === quoteCurrency) {
      return { rateDate, rateMicro: EUR_FX_RATE_MICRO, source: 'ecb_reference' };
    }

    const validDate = CalendarIsoDateSchema.parse(rateDate);
    const year = Number(validDate.slice(0, 4));
    const cacheKey = `${year}|${baseCurrency}|${quoteCurrency}`;

    let ratesByDate = yearRangeCache.get(cacheKey);
    if (ratesByDate === undefined) {
      const todayUtc = new Date().toISOString().slice(0, 10);
      const startDate = `${year - 1}-12-15`;
      const rawEndDate = `${year}-12-31`;
      const endDate = rawEndDate <= todayUtc ? rawEndDate : todayUtc;

      const effectiveStart = startDate <= endDate ? startDate : shiftIsoDate(endDate, -FX_MAX_LOOKBACK_DAYS);
      ratesByDate =
        (await fetchFrankfurterRange(
          `https://api.frankfurter.dev/v1/${effectiveStart}..${endDate}?base=${baseCurrency}&symbols=${quoteCurrency}`,
          quoteCurrency,
          fetchFn,
        )) ??
        (await fetchFrankfurterRange(
          `https://api.frankfurter.app/${effectiveStart}..${endDate}?from=${baseCurrency}&to=${quoteCurrency}`,
          quoteCurrency,
          fetchFn,
        )) ??
        (await fetchEcbSdmxRange(
          effectiveStart,
          endDate,
          baseCurrency,
          quoteCurrency,
          fetchFn,
        )) ??
        undefined;

      if (ratesByDate !== undefined) {
        yearRangeCache.set(cacheKey, ratesByDate);
      } else {
        console.warn(
          `[sync-worker] Échec récupération taux FX BCE (${baseCurrency}/${quoteCurrency}, plage ${effectiveStart}..${endDate}).`,
        );
        return null;
      }
    }

    const hit = lookupRateInDateMap(ratesByDate, validDate, FX_MAX_LOOKBACK_DAYS);
    if (hit === null) {
      return null;
    }
    return {
      rateDate: hit.rateDate,
      rateMicro: hit.rateMicro,
      source: 'ecb_reference',
    };
  };
}

const MICRO_UNIT_NUMERATOR = 1_000_000_000_000n;

export function invertFxRateMicro(rateMicro: FxRateMicro): FxRateMicro {
  const divisor = BigInt(rateMicro);
  const quotient = MICRO_UNIT_NUMERATOR / divisor;
  const remainder = MICRO_UNIT_NUMERATOR % divisor;
  const rounded = remainder * 2n >= divisor ? quotient + 1n : quotient;
  const numeric = Number(rounded);
  return toFxRateMicro(Math.max(1, numeric));
}

/**
 * Converts integer cents between `EUR` and `USD` using `rateMicro` (where `rateMicro`
 * expresses `1 fromCurrency = rateMicro / 1_000_000 toCurrency`) without floats.
 */
export function convertAmountCents(
  amountCents: Cents,
  fromCurrency: Currency,
  toCurrency: Currency,
  rateMicro: FxRateMicro,
): Cents {
  if (fromCurrency === toCurrency) {
    return amountCents;
  }
  return convertToEurCents(amountCents, rateMicro);
}

export interface FxRateService {
  resolveRateMicro(input: {
    readonly rateDate: string;
    readonly baseCurrency: Currency;
    readonly quoteCurrency: Currency;
    readonly statementFxRateMicro?: FxRateMicro | null | undefined;
  }): Promise<{ readonly rateMicro: FxRateMicro; readonly source: FxSource }>;
}

export function createFxRateService(options: {
  readonly store: FxRateStore;
  readonly fetchReferenceRate?: ExternalFxRateFetcher | undefined;
  readonly maxLookbackDays?: number | undefined;
}): FxRateService {
  const memoryCache = new Map<string, { readonly rateMicro: FxRateMicro; readonly source: FxSource }>();
  const maxLookbackDays = options.maxLookbackDays ?? 7;

  function cacheKey(dateStr: string, base: Currency, quote: Currency): string {
    return `${dateStr}|${base}|${quote}`;
  }

  function rememberBothDirections(
    dateStr: string,
    base: Currency,
    quote: Currency,
    rateMicro: FxRateMicro,
    source: FxSource,
  ): void {
    memoryCache.set(cacheKey(dateStr, base, quote), { rateMicro, source });
    memoryCache.set(cacheKey(dateStr, quote, base), {
      rateMicro: invertFxRateMicro(rateMicro),
      source,
    });
  }

  return {
    async resolveRateMicro(input): Promise<{
      readonly rateMicro: FxRateMicro;
      readonly source: FxSource;
    }> {
      const validDate = CalendarIsoDateSchema.parse(input.rateDate);

      if (input.baseCurrency === input.quoteCurrency) {
        return { rateMicro: EUR_FX_RATE_MICRO, source: 'revolut_statement' };
      }

      if (
        input.statementFxRateMicro !== undefined &&
        input.statementFxRateMicro !== null
      ) {
        rememberBothDirections(
          validDate,
          input.baseCurrency,
          input.quoteCurrency,
          input.statementFxRateMicro,
          'revolut_statement',
        );
        await options.store.saveRate({
          rateDate: validDate,
          baseCurrency: input.baseCurrency,
          quoteCurrency: input.quoteCurrency,
          rateMicro: input.statementFxRateMicro,
          source: 'revolut_statement',
        });
        return {
          rateMicro: input.statementFxRateMicro,
          source: 'revolut_statement',
        };
      }

      const cached = memoryCache.get(
        cacheKey(validDate, input.baseCurrency, input.quoteCurrency),
      );
      if (cached !== undefined) {
        return cached;
      }

      const exactDirect = await options.store.getExactRate(
        validDate,
        input.baseCurrency,
        input.quoteCurrency,
      );
      if (exactDirect !== null) {
        rememberBothDirections(
          validDate,
          input.baseCurrency,
          input.quoteCurrency,
          exactDirect.rateMicro,
          exactDirect.source,
        );
        return exactDirect;
      }

      const exactInverse = await options.store.getExactRate(
        validDate,
        input.quoteCurrency,
        input.baseCurrency,
      );
      if (exactInverse !== null) {
        const inverted = invertFxRateMicro(exactInverse.rateMicro);
        rememberBothDirections(
          validDate,
          input.baseCurrency,
          input.quoteCurrency,
          inverted,
          exactInverse.source,
        );
        return { rateMicro: inverted, source: exactInverse.source };
      }

      if (options.fetchReferenceRate !== undefined) {
        const fetched = await options.fetchReferenceRate(
          validDate,
          input.baseCurrency,
          input.quoteCurrency,
        );
        if (fetched !== null) {
          const resolvedSource: FxSource =
            fetched.rateDate === validDate ? fetched.source : 'nearest_business_day';
          rememberBothDirections(
            validDate,
            input.baseCurrency,
            input.quoteCurrency,
            fetched.rateMicro,
            resolvedSource,
          );
          await options.store.saveRate({
            rateDate: validDate,
            baseCurrency: input.baseCurrency,
            quoteCurrency: input.quoteCurrency,
            rateMicro: fetched.rateMicro,
            source: resolvedSource,
          });
          return { rateMicro: fetched.rateMicro, source: resolvedSource };
        }
      }

      const nearestDirect = await options.store.getNearestPriorRate(
        validDate,
        input.baseCurrency,
        input.quoteCurrency,
        maxLookbackDays,
      );
      if (nearestDirect !== null) {
        rememberBothDirections(
          validDate,
          input.baseCurrency,
          input.quoteCurrency,
          nearestDirect.rateMicro,
          'nearest_business_day',
        );
        await options.store.saveRate({
          rateDate: validDate,
          baseCurrency: input.baseCurrency,
          quoteCurrency: input.quoteCurrency,
          rateMicro: nearestDirect.rateMicro,
          source: 'nearest_business_day',
        });
        return {
          rateMicro: nearestDirect.rateMicro,
          source: 'nearest_business_day',
        };
      }

      const nearestInverse = await options.store.getNearestPriorRate(
        validDate,
        input.quoteCurrency,
        input.baseCurrency,
        maxLookbackDays,
      );
      if (nearestInverse !== null) {
        const inverted = invertFxRateMicro(nearestInverse.rateMicro);
        rememberBothDirections(
          validDate,
          input.baseCurrency,
          input.quoteCurrency,
          inverted,
          'nearest_business_day',
        );
        await options.store.saveRate({
          rateDate: validDate,
          baseCurrency: input.baseCurrency,
          quoteCurrency: input.quoteCurrency,
          rateMicro: inverted,
          source: 'nearest_business_day',
        });
        return { rateMicro: inverted, source: 'nearest_business_day' };
      }

      throw new Error(
        `Aucun taux FX disponible pour ${input.baseCurrency}/${input.quoteCurrency} à la date ${validDate} (fenêtre ${maxLookbackDays} jours).`,
      );
    },
  };
}

// ============================================================================
// Pure Dedup Hash, Categorization Rules & Internal Transfer / FX Matching
// ============================================================================

export function computeDedupHash(input: {
  readonly accountId: string;
  readonly currency: Currency;
  readonly bookingDate: string;
  readonly amountCents: number;
  readonly rawLabel: string;
  readonly occurrenceIndex: number;
}): string {
  const normalizedLabel = normalizeLabel(input.rawLabel);
  if (normalizedLabel.length === 0) {
    throw new Error('rawLabel must not be blank after normalization');
  }
  const canonical = `${input.accountId}|${input.currency}|${input.bookingDate}|${input.amountCents}|${normalizedLabel}|${input.occurrenceIndex}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface ActiveRuleRecord {
  readonly id: string;
  readonly priority: number;
  readonly bankFilter: Bank | null;
  readonly accountIdFilter: string | null;
  readonly accountTypeFilter: AccountType | null;
  readonly pattern: string;
  readonly matchMode: RuleMatchMode;
  readonly targetCategory: string;
  readonly targetCategoryId?: string | null | undefined;
  readonly targetSubcategoryId?: string | null | undefined;
  readonly markAsInternalTransfer: boolean;
}

function matchesRulePattern(
  rule: ActiveRuleRecord,
  rawLabel: string,
  cleanLabel: string,
): boolean {
  const candidates = [normalizeLabel(rawLabel), normalizeLabel(cleanLabel)];
  const normalizedPattern = normalizeLabel(rule.pattern);

  switch (rule.matchMode) {
    case 'contains':
      return candidates.some((c) => c.includes(normalizedPattern));
    case 'starts_with':
      return candidates.some((c) => c.startsWith(normalizedPattern));
    case 'exact':
      return candidates.some((c) => c === normalizedPattern);
    case 'regex': {
      if (rule.pattern.length > MAX_REGEX_PATTERN_LENGTH) {
        return false;
      }
      try {
        const regex = new RegExp(rule.pattern, 'iu');
        return regex.test(rawLabel) || regex.test(cleanLabel);
      } catch {
        return false;
      }
    }
    default:
      return assertNever(rule.matchMode);
  }
}

export function evaluateCategorizationRules(input: {
  readonly rules: readonly ActiveRuleRecord[];
  readonly bank: Bank;
  readonly accountId: string;
  readonly accountType: AccountType;
  readonly rawLabel: string;
  readonly cleanLabel: string;
}): {
  readonly category: string;
  readonly targetCategoryId: string | null;
  readonly targetSubcategoryId: string | null;
  readonly matchedRuleId: string | null;
  readonly isInternalTransfer: boolean;
} {
  for (const rule of input.rules) {
    if (rule.bankFilter !== null && rule.bankFilter !== input.bank) {
      continue;
    }
    if (rule.accountIdFilter !== null && rule.accountIdFilter !== input.accountId) {
      continue;
    }
    if (
      rule.accountTypeFilter !== null &&
      rule.accountTypeFilter !== input.accountType
    ) {
      continue;
    }
    if (matchesRulePattern(rule, input.rawLabel, input.cleanLabel)) {
      return {
        category: rule.targetCategory,
        targetCategoryId: rule.targetCategoryId ?? null,
        targetSubcategoryId: rule.targetSubcategoryId ?? null,
        matchedRuleId: rule.id,
        isInternalTransfer: rule.markAsInternalTransfer,
      };
    }
  }

  return {
    category: 'Non catégorisé',
    targetCategoryId: UNCATEGORIZED_CATEGORY_ID,
    targetSubcategoryId: null,
    matchedRuleId: null,
    isInternalTransfer: false,
  };
}

// ============================================================================
// Neon Drizzle Schema & CheckpointStore Contract
// ============================================================================

const bankEnum = pgEnum('bank_enum', ['boursobank', 'revolut']);
const accountTypeEnum = pgEnum('account_type_enum', [
  'courant',
  'epargne',
  'carte_differee',
  'multi_devises',
  'coffre',
  'autre',
]);
const currencyEnum = pgEnum('currency_enum', ['EUR', 'USD']);
const fxSourceEnum = pgEnum('fx_source_enum', [
  'revolut_statement',
  'ecb_reference',
  'nearest_business_day',
  'manual_override',
]);
const ruleMatchModeEnum = pgEnum('rule_match_mode_enum', [
  'contains',
  'starts_with',
  'exact',
  'regex',
]);
const syncTriggerEnum = pgEnum('sync_trigger_enum', ['manual']);
const syncRunStatusEnum = pgEnum('sync_run_status_enum', [
  'running',
  'completed',
  'partial_error',
  'failed',
]);
const checkpointStatusEnum = pgEnum('checkpoint_status_enum', [
  'pending',
  'skipped',
  'extracting',
  'parsed',
  'awaiting_account_approval',
  'committing',
  'committed',
  'failed',
]);
const categorySourceEnum = pgEnum('category_source_enum', [
  'manual',
  'rule',
  'ai_auto',
  'ai_validated',
  'uncategorized',
]);

const nextRevisionDefault = sql`nextval('sync_revision_seq')`;

export const accountsTable = pgTable('accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  bank: bankEnum('bank').notNull(),
  accountType: accountTypeEnum('account_type').notNull(),
  nickname: varchar('nickname', { length: 80 }).notNull(),
  detectedName: varchar('detected_name', { length: 120 }).notNull(),
  externalRefMasked: varchar('external_ref_masked', { length: 64 }).notNull(),
  currency: currencyEnum('currency').notNull(),
  currentBalanceCents: bigint('current_balance_cents', { mode: 'number' }).notNull().default(0),
  balanceUpdatedAt: timestamp('balance_updated_at', { withTimezone: true, mode: 'date' }),
  lastStatementClosingDate: date('last_statement_closing_date', { mode: 'string' }),
  isArchived: boolean('is_archived').notNull().default(false),
  revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
});

export const fxRatesTable = pgTable('fx_rates', {
  id: uuid('id').primaryKey().defaultRandom(),
  rateDate: date('rate_date', { mode: 'string' }).notNull(),
  baseCurrency: currencyEnum('base_currency').notNull(),
  quoteCurrency: currencyEnum('quote_currency').notNull(),
  rateMicro: bigint('rate_micro', { mode: 'number' }).notNull(),
  source: fxSourceEnum('source').notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const driveSyncRunsTable = pgTable('drive_sync_runs', {
  id: uuid('id').primaryKey().defaultRandom(),
  triggerMode: syncTriggerEnum('trigger_mode').notNull().default('manual'),
  status: syncRunStatusEnum('status').notNull().default('running'),
  totalFilesDiscovered: integer('total_files_discovered').notNull().default(0),
  filesSkippedUnchanged: integer('files_skipped_unchanged').notNull().default(0),
  filesCommitted: integer('files_committed').notNull().default(0),
  filesFailed: integer('files_failed').notNull().default(0),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
  errorSummary: text('error_summary'),
  revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
});

export const driveFilesTable = pgTable('drive_files', {
  id: uuid('id').primaryKey().defaultRandom(),
  driveFileId: varchar('drive_file_id', { length: 128 }).notNull(),
  driveFolderId: varchar('drive_folder_id', { length: 64 }).notNull(),
  bank: bankEnum('bank').notNull(),
  fileName: varchar('file_name', { length: 255 }).notNull(),
  md5Checksum: varchar('md5_checksum', { length: 64 }).notNull(),
  fileSizeBytes: bigint('file_size_bytes', { mode: 'number' }).notNull(),
  driveModifiedTime: timestamp('drive_modified_time', { withTimezone: true, mode: 'date' }).notNull(),
  isMissingOnDrive: boolean('is_missing_on_drive').notNull().default(false),
  lastSeenInRunId: uuid('last_seen_in_run_id').notNull(),
  firstCommittedAt: timestamp('first_committed_at', { withTimezone: true, mode: 'date' }),
  archiveStatus: varchar('archive_status', { length: 24 })
    .$type<ArchiveStatus>()
    .notNull()
    .default('pending'),
  archiveErrorMessage: text('archive_error_message'),
  archivedAt: timestamp('archived_at', { withTimezone: true, mode: 'date' }),
  revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const pdfIngestionCheckpointsTable = pgTable('pdf_ingestion_checkpoints', {
  id: uuid('id').primaryKey().defaultRandom(),
  driveFileRecordId: uuid('drive_file_record_id').notNull().unique(),
  lastRunId: uuid('last_run_id').notNull(),
  status: checkpointStatusEnum('status').notNull().default('pending'),
  attemptCount: integer('attempt_count').notNull().default(0),
  totalPages: integer('total_pages'),
  parsedPayloadHash: varchar('parsed_payload_hash', { length: 64 }),
  parsedPayloadJson: jsonb('parsed_payload_json').$type<Record<string, unknown>>(),
  statementPeriodStart: date('statement_period_start', { mode: 'string' }),
  statementPeriodEnd: date('statement_period_end', { mode: 'string' }),
  detectedAccountsCount: integer('detected_accounts_count').notNull().default(0),
  insertedTxCount: integer('inserted_tx_count').notNull().default(0),
  dedupSkippedTxCount: integer('dedup_skipped_tx_count').notNull().default(0),
  errorCode: varchar('error_code', { length: 64 }).$type<CheckpointErrorCode>(),
  errorMessage: text('error_message'),
  startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
  committedAt: timestamp('committed_at', { withTimezone: true, mode: 'date' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const categorizationRulesTable = pgTable('categorization_rules', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull(),
  priority: integer('priority').notNull().default(100),
  bankFilter: bankEnum('bank_filter'),
  accountIdFilter: uuid('account_id_filter'),
  accountTypeFilter: accountTypeEnum('account_type_filter'),
  pattern: varchar('pattern', { length: 200 }).notNull(),
  matchMode: ruleMatchModeEnum('match_mode').notNull().default('contains'),
  targetCategory: varchar('target_category', { length: 64 }).notNull(),
  targetCategoryId: uuid('target_category_id'),
  targetSubcategoryId: uuid('target_subcategory_id'),
  markAsInternalTransfer: boolean('mark_as_internal_transfer').notNull().default(false),
  isActive: boolean('is_active').notNull().default(true),
  revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
});

export const transactionsTable = pgTable('transactions', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountId: uuid('account_id').notNull(),
  sourceDriveFileId: uuid('source_drive_file_id').notNull(),
  bookingDate: date('booking_date', { mode: 'string' }).notNull(),
  valueDate: date('value_date', { mode: 'string' }),
  rawLabel: text('raw_label').notNull(),
  cleanLabel: varchar('clean_label', { length: 255 }).notNull(),
  amountCents: bigint('amount_cents', { mode: 'number' }).notNull(),
  currency: currencyEnum('currency').notNull(),
  fxRateMicro: bigint('fx_rate_micro', { mode: 'number' }).notNull(),
  amountEurCents: bigint('amount_eur_cents', { mode: 'number' }).notNull(),
  category: varchar('category', { length: 64 }).notNull().default('Non catégorisé'),
  categoryId: uuid('category_id'),
  subcategoryId: uuid('subcategory_id'),
  categorySource: categorySourceEnum('category_source').notNull().default('uncategorized'),
  matchedRuleId: uuid('matched_rule_id'),
  isManualCategory: boolean('is_manual_category').notNull().default(false),
  isInternalTransfer: boolean('is_internal_transfer').notNull().default(false),
  isManualTransferOverride: boolean('is_manual_transfer_override').notNull().default(false),
  transferGroupId: uuid('transfer_group_id'),
  statementOccurrenceIndex: integer('statement_occurrence_index').notNull().default(1),
  dedupHash: varchar('dedup_hash', { length: 64 }).notNull().unique(),
  revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true, mode: 'date' }),
});

export const appSecretsTable = pgTable('app_secrets', {
  key: varchar('key', { length: 64 }).primaryKey(),
  encryptedValue: text('encrypted_value').notNull(),
  maskedHint: varchar('masked_hint', { length: 32 }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const appSettingsTable = pgTable('app_settings', {
  key: varchar('key', { length: 64 }).primaryKey(),
  valueJson: jsonb('value_json').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const accountAliasesTable = pgTable('account_aliases', {
  id: uuid('id').primaryKey().defaultRandom(),
  bank: bankEnum('bank').notNull(),
  externalRefMasked: varchar('external_ref_masked', { length: 64 }).notNull(),
  currency: currencyEnum('currency').notNull(),
  targetAccountId: uuid('target_account_id').notNull(),
  detectedNameSample: varchar('detected_name_sample', { length: 120 }),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
});

export const pendingAccountApprovalsTable = pgTable('pending_account_approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  bank: bankEnum('bank').notNull(),
  externalRefMasked: varchar('external_ref_masked', { length: 64 }).notNull(),
  currency: currencyEnum('currency').notNull(),
  detectedName: varchar('detected_name', { length: 120 }).notNull(),
  accountType: accountTypeEnum('account_type').notNull(),
  closingBalanceCents: bigint('closing_balance_cents', { mode: 'number' }).notNull().default(0),
  statementPeriodStart: date('statement_period_start', { mode: 'string' }),
  statementPeriodEnd: date('statement_period_end', { mode: 'string' }),
  driveFileRecordId: uuid('drive_file_record_id').notNull(),
  checkpointId: uuid('checkpoint_id').notNull(),
  transactionCount: integer('transaction_count').notNull().default(0),
  sampleTransactionsJson: jsonb('sample_transactions_json')
    .$type<readonly PendingAccountSampleTx[]>()
    .notNull()
    .default([]),
  status: varchar('status', { length: 24 }).notNull().default('pending'),
  resolvedAccountId: uuid('resolved_account_id'),
  revision: bigint('revision', { mode: 'number' }).notNull().default(nextRevisionDefault),
  createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'date' }),
});

const workerSchema = {
  accounts: accountsTable,
  fxRates: fxRatesTable,
  driveSyncRuns: driveSyncRunsTable,
  driveFiles: driveFilesTable,
  pdfIngestionCheckpoints: pdfIngestionCheckpointsTable,
  categorizationRules: categorizationRulesTable,
  transactions: transactionsTable,
  appSecrets: appSecretsTable,
  appSettings: appSettingsTable,
  accountAliases: accountAliasesTable,
  pendingAccountApprovals: pendingAccountApprovalsTable,
} as const;

export interface ResolvedAccountRef {
  readonly id: string;
  readonly accountType: AccountType;
}

export type StatementAccountPrepareOutcome =
  | {
      readonly kind: 'ready';
      readonly resolvedAccountByKey: ReadonlyMap<string, ResolvedAccountRef>;
      readonly rejectedAccountKeys: readonly string[];
    }
  | {
      readonly kind: 'awaiting_approval';
      readonly pendingCount: number;
    }
  | {
      readonly kind: 'all_rejected_skip';
    };

export type ResumeCheckpointOutcome =
  | {
      readonly kind: 'committed';
      readonly driveFileRecordId: string;
      readonly driveFileId: string;
      readonly driveFolderId: string;
      readonly bank: Bank;
      readonly fileName: string;
      readonly md5Checksum: string;
      readonly insertedTxCount: number;
    }
  | { readonly kind: 'skipped' }
  | { readonly kind: 'awaiting_approval' }
  | { readonly kind: 'already_finalized' }
  | { readonly kind: 'not_found' };

export interface PendingAccountQueueCandidate {
  readonly account: GeminiStatementExtraction['accounts'][number];
  readonly transactionCount: number;
  readonly sampleTransactions: readonly PendingAccountSampleTx[];
}

export interface StatementAccountsResolutionPlan {
  readonly resolvedAccountByKey: ReadonlyMap<string, ResolvedAccountRef>;
  readonly rejectedAccountKeys: readonly string[];
  readonly missingAccountsToQueue: readonly PendingAccountQueueCandidate[];
  readonly pendingCount: number;
  readonly allAccountsRejected: boolean;
}

/**
 * Pure resolution planner checking active accounts, permanent aliases, and existing checkpoint
 * approvals. Ensures a `'rejected'` approval is never resurrected to `'pending'` (`B4`).
 */
export function resolveStatementAccountsPlan(input: {
  readonly bank: Bank;
  readonly statement: GeminiStatementExtraction;
  readonly activeAccounts: readonly {
    readonly id: string;
    readonly bank: Bank;
    readonly externalRefMasked: string;
    readonly currency: Currency;
    readonly accountType: AccountType;
  }[];
  readonly aliases: readonly {
    readonly bank: Bank;
    readonly externalRefMasked: string;
    readonly currency: Currency;
    readonly targetAccountId: string;
    readonly targetAccountType: AccountType;
  }[];
  readonly existingApprovals: readonly {
    readonly bank: Bank;
    readonly externalRefMasked: string;
    readonly currency: Currency;
    readonly status: string;
  }[];
}): StatementAccountsResolutionPlan {
  const activeByKey = new Map<string, ResolvedAccountRef>();
  for (const acc of input.activeAccounts) {
    if (acc.bank !== input.bank) continue;
    activeByKey.set(`${acc.externalRefMasked}|${acc.currency}`, {
      id: acc.id,
      accountType: acc.accountType,
    });
  }

  const aliasByKey = new Map<string, ResolvedAccountRef>();
  for (const alias of input.aliases) {
    if (alias.bank !== input.bank) continue;
    aliasByKey.set(`${alias.externalRefMasked}|${alias.currency}`, {
      id: alias.targetAccountId,
      accountType: alias.targetAccountType,
    });
  }

  const approvalStatusByKey = new Map<string, string>();
  for (const approval of input.existingApprovals) {
    if (approval.bank !== input.bank) continue;
    approvalStatusByKey.set(
      `${approval.externalRefMasked}|${approval.currency}`,
      approval.status,
    );
  }

  const resolvedAccountByKey = new Map<string, ResolvedAccountRef>();
  const rejectedAccountKeys: string[] = [];
  const missingAccountsToQueue: PendingAccountQueueCandidate[] = [];
  let pendingCount = 0;

  for (const acct of input.statement.accounts) {
    const key = `${acct.external_ref_masked}|${acct.currency}`;
    const existingStatus = approvalStatusByKey.get(key);

    if (existingStatus === 'rejected') {
      rejectedAccountKeys.push(key);
      continue;
    }

    const directMatch = activeByKey.get(key);
    if (directMatch !== undefined) {
      resolvedAccountByKey.set(key, directMatch);
      continue;
    }

    const aliasMatch = aliasByKey.get(key);
    if (aliasMatch !== undefined) {
      resolvedAccountByKey.set(key, aliasMatch);
      continue;
    }

    pendingCount += 1;
    if (existingStatus !== 'pending') {
      const matchingTxs = input.statement.transactions.filter(
        (tx) =>
          tx.account_ref_masked === acct.external_ref_masked && tx.currency === acct.currency,
      );
      const sampleTransactions: PendingAccountSampleTx[] = matchingTxs
        .slice(0, 3)
        .map((tx) => ({
          booking_date: tx.booking_date,
          clean_label: tx.clean_label.slice(0, 160),
          amount_cents: toCents(tx.amount_cents),
          currency: tx.currency,
        }));
      missingAccountsToQueue.push({
        account: acct,
        transactionCount: matchingTxs.length,
        sampleTransactions,
      });
    }
  }

  const allAccountsRejected =
    input.statement.accounts.length > 0 &&
    pendingCount === 0 &&
    resolvedAccountByKey.size === 0 &&
    rejectedAccountKeys.length === input.statement.accounts.length;

  return {
    resolvedAccountByKey,
    rejectedAccountKeys,
    missingAccountsToQueue,
    pendingCount,
    allAccountsRejected,
  };
}

export interface CheckpointStateRecord {
  readonly checkpointId: string;
  readonly driveFileRecordId: string;
  readonly lastRunId: string;
  readonly status: CheckpointStatus;
  readonly attemptCount: number;
  readonly totalPages: number | null;
  readonly parsedPayloadHash: string | null;
  readonly parsedPayload: CheckpointPayloadEnvelope | null;
  readonly errorCode: CheckpointErrorCode | null;
  readonly errorMessage: string | null;
}

export interface FileCommitOutcome {
  readonly detectedAccountsCount: number;
  readonly insertedTxCount: number;
  readonly dedupSkippedTxCount: number;
  readonly matchedTransferPairsCount: number;
  readonly alreadyFinalized?: boolean | undefined;
}

export interface ResolvedTransactionFx {
  readonly fxRateMicro: FxRateMicro;
  readonly amountEurCents: Cents;
  readonly fxSource: FxSource;
}

export interface CommittedDuplicateFileRecord {
  readonly driveFileRecordId: string;
  readonly checkpointId: string;
  readonly driveFileId: string;
  readonly fileName: string;
  readonly archiveStatus: ArchiveStatus;
}

export interface CheckpointStore extends FxRateStore {
  ensureArchiveSchema?(): Promise<void>;
  ensureRun(runId?: string): Promise<{ readonly runId: string }>;
  reconcileOrphanedRuns?(reason: string): Promise<number>;
  finalizeRun(input: {
    readonly runId: string;
    readonly status: Exclude<SyncRunStatus, 'running'>;
    readonly totalFilesDiscovered: number;
    readonly filesSkippedUnchanged: number;
    readonly filesCommitted: number;
    readonly filesFailed: number;
    readonly errorSummary: string | null;
  }): Promise<void>;
  findCommittedDuplicateByMd5(input: {
    readonly bank: Bank;
    readonly md5Checksum: string;
  }): Promise<CommittedDuplicateFileRecord | null>;
  upsertDriveFileAndLoadCheckpoint(input: {
    readonly runId: string;
    readonly file: DiscoveredDrivePdf;
  }): Promise<CheckpointStateRecord>;
  markFileSkipped(input: {
    readonly checkpointId: string;
    readonly runId: string;
  }): Promise<void>;
  markFileArchived(input: {
    readonly driveFileRecordId: string;
    readonly archivesFolderId: string;
    readonly archivedFileName: string;
  }): Promise<void>;
  markFileArchiveFailed(input: {
    readonly driveFileRecordId: string;
    readonly message: string;
  }): Promise<void>;
  markFileExtracting(input: {
    readonly checkpointId: string;
    readonly runId: string;
    readonly totalPages?: number | undefined;
  }): Promise<void>;
  savePartialBatch(input: {
    readonly checkpointId: string;
    readonly totalPages: number;
    readonly totalBatches: number;
    readonly batchRecord: CheckpointBatchRecord;
  }): Promise<void>;
  markFileParsed(input: {
    readonly checkpointId: string;
    readonly totalPages: number;
    readonly statement: GeminiStatementExtraction;
    readonly payloadHash: string;
  }): Promise<void>;
  markFileFailed(input: {
    readonly checkpointId: string;
    readonly runId: string;
    readonly errorCode: CheckpointErrorCode;
    readonly errorMessage: string;
  }): Promise<void>;
  prepareOrPauseAccounts?(input: {
    readonly checkpointId: string;
    readonly driveFileRecordId: string;
    readonly runId: string;
    readonly bank: Bank;
    readonly statement: GeminiStatementExtraction;
  }): Promise<StatementAccountPrepareOutcome>;
  resumeCheckpointAfterApproval?(input: {
    readonly checkpointId: string;
    readonly fxRateService: FxRateService;
  }): Promise<ResumeCheckpointOutcome>;
  commitParsedStatement(input: {
    readonly checkpointId: string;
    readonly driveFileRecordId: string;
    readonly bank: Bank;
    readonly statement: GeminiStatementExtraction;
    readonly fxByTxIndex: ReadonlyMap<number, ResolvedTransactionFx>;
    readonly resolvedAccountByKey?: ReadonlyMap<string, ResolvedAccountRef> | undefined;
    readonly rejectedAccountKeys?: readonly string[] | undefined;
  }): Promise<FileCommitOutcome>;
}

function parseEnvelopeSafely(
  rawJson: Record<string, unknown> | null,
): CheckpointPayloadEnvelope | null {
  if (rawJson === null) {
    return null;
  }
  const parsed = CheckpointPayloadEnvelopeSchema.safeParse(rawJson);
  return parsed.success ? parsed.data : null;
}

export function computeStatementPayloadHash(
  statement: GeminiStatementExtraction,
): string {
  return createHash('sha256')
    .update(JSON.stringify(statement), 'utf8')
    .digest('hex');
}

// ============================================================================
// Neon PostgreSQL + Drizzle Implementation of CheckpointStore
// ============================================================================

export class NeonCheckpointStore implements CheckpointStore {
  private readonly httpDb: NeonHttpDatabase<typeof workerSchema>;
  private readonly poolDb: NeonDatabase<typeof workerSchema>;
  private readonly pool: Pool;

  public constructor(databaseUrl: string) {
    const validatedUrl = NeonDatabaseUrlSchema.parse(databaseUrl);
    const sqlClient = neon(validatedUrl);
    this.httpDb = drizzleHttp(sqlClient, { schema: workerSchema });
    this.pool = new Pool({
      connectionString: validatedUrl,
      max: 5,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 10_000,
    });
    this.pool.on('error', (err: unknown) => {
      console.error('[sync-worker] Erreur Neon Pool (non bloquante):', err);
    });
    this.poolDb = drizzleServerless(this.pool, { schema: workerSchema });
  }

  public getHttpDb(): NeonHttpDatabase<typeof workerSchema> {
    return this.httpDb;
  }

  public async close(): Promise<void> {
    await this.pool.end();
  }

  public async ensureArchiveSchema(): Promise<void> {
    const statements: readonly string[] = [
      `ALTER TABLE drive_files
        ADD COLUMN IF NOT EXISTS archive_status varchar(24) NOT NULL DEFAULT 'pending',
        ADD COLUMN IF NOT EXISTS archive_error_message text,
        ADD COLUMN IF NOT EXISTS archived_at timestamptz;`,
      `DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'chk_drive_files_archive_status_enum'
        ) THEN
          ALTER TABLE drive_files
            ADD CONSTRAINT chk_drive_files_archive_status_enum
            CHECK (archive_status IN ('pending', 'archived', 'archive_failed'));
        END IF;
      END $$;`,
      `CREATE INDEX IF NOT EXISTS idx_drive_files_bank_md5
        ON drive_files (bank, md5_checksum);`,
      `CREATE INDEX IF NOT EXISTS idx_drive_files_archive_status
        ON drive_files (archive_status)
        WHERE archive_status <> 'archived';`,
      `CREATE TABLE IF NOT EXISTS app_secrets (
        key varchar(64) PRIMARY KEY,
        encrypted_value text NOT NULL,
        masked_hint varchar(32) NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_app_secrets_key_non_empty CHECK (char_length(trim(key)) > 0),
        CONSTRAINT chk_app_secrets_value_non_empty CHECK (char_length(trim(encrypted_value)) > 0)
      );`,
      `CREATE TABLE IF NOT EXISTS app_settings (
        key varchar(64) PRIMARY KEY,
        value_json jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_app_settings_key_non_empty CHECK (char_length(trim(key)) > 0)
      );`,
      `ALTER TYPE checkpoint_status_enum ADD VALUE IF NOT EXISTS 'awaiting_account_approval';`,
      `CREATE TABLE IF NOT EXISTS account_aliases (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bank bank_enum NOT NULL,
        external_ref_masked varchar(64) NOT NULL,
        currency currency_enum NOT NULL,
        target_account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
        detected_name_sample varchar(120),
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_account_aliases_identity UNIQUE (bank, external_ref_masked, currency),
        CONSTRAINT chk_account_aliases_ref_non_empty CHECK (char_length(trim(external_ref_masked)) > 0)
      );`,
      `CREATE TABLE IF NOT EXISTS pending_account_approvals (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        bank bank_enum NOT NULL,
        external_ref_masked varchar(64) NOT NULL,
        currency currency_enum NOT NULL,
        detected_name varchar(120) NOT NULL,
        account_type account_type_enum NOT NULL,
        closing_balance_cents bigint NOT NULL DEFAULT 0,
        statement_period_start date,
        statement_period_end date,
        drive_file_record_id uuid NOT NULL REFERENCES drive_files(id) ON DELETE CASCADE,
        checkpoint_id uuid NOT NULL REFERENCES pdf_ingestion_checkpoints(id) ON DELETE CASCADE,
        transaction_count integer NOT NULL DEFAULT 0,
        sample_transactions_json jsonb NOT NULL DEFAULT '[]'::jsonb,
        status varchar(24) NOT NULL DEFAULT 'pending',
        resolved_account_id uuid REFERENCES accounts(id) ON DELETE SET NULL,
        revision bigint NOT NULL DEFAULT nextval('sync_revision_seq'),
        created_at timestamptz NOT NULL DEFAULT now(),
        resolved_at timestamptz,
        CONSTRAINT uq_pending_approval_checkpoint_acct UNIQUE (checkpoint_id, bank, external_ref_masked, currency),
        CONSTRAINT chk_pending_approval_status CHECK (status IN ('pending', 'approved_new', 'merged_existing', 'rejected')),
        CONSTRAINT chk_pending_approval_tx_count CHECK (transaction_count >= 0)
      );`,
    ];
    const enumStmt = statements.find((s) => s.startsWith('ALTER TYPE'));
    if (enumStmt !== undefined) {
      await this.poolDb.execute(sql.raw(enumStmt));
    }
    await this.poolDb.transaction(async (tx) => {
      for (const stmt of statements) {
        if (stmt.startsWith('ALTER TYPE')) continue;
        await tx.execute(sql.raw(stmt));
      }
    });
  }

  public async ensureRun(runId?: string): Promise<{ readonly runId: string }> {
    const targetId = runId ?? randomUUID();
    const existing = await this.httpDb
      .select({ id: driveSyncRunsTable.id })
      .from(driveSyncRunsTable)
      .where(eq(driveSyncRunsTable.id, targetId))
      .limit(1);

    if (existing[0] !== undefined) {
      return { runId: existing[0].id };
    }

    const inserted = await this.httpDb
      .insert(driveSyncRunsTable)
      .values({
        id: targetId,
        triggerMode: 'manual',
        status: 'running',
      })
      .returning({ id: driveSyncRunsTable.id });

    const created = inserted[0];
    if (created === undefined) {
      throw new Error('Impossible de créer la ligne drive_sync_runs dans Neon.');
    }
    return { runId: created.id };
  }

  public async finalizeRun(input: {
    readonly runId: string;
    readonly status: Exclude<SyncRunStatus, 'running'>;
    readonly totalFilesDiscovered: number;
    readonly filesSkippedUnchanged: number;
    readonly filesCommitted: number;
    readonly filesFailed: number;
    readonly errorSummary: string | null;
  }): Promise<void> {
    await this.httpDb
      .update(driveSyncRunsTable)
      .set({
        status: input.status,
        totalFilesDiscovered: input.totalFilesDiscovered,
        filesSkippedUnchanged: input.filesSkippedUnchanged,
        filesCommitted: input.filesCommitted,
        filesFailed: input.filesFailed,
        finishedAt: new Date(),
        errorSummary: input.errorSummary,
        revision: sql`nextval('sync_revision_seq')`,
      })
      .where(eq(driveSyncRunsTable.id, input.runId));
  }

  public async reconcileOrphanedRuns(reason: string): Promise<number> {
    const now = new Date();
    const updatedRuns = await this.httpDb
      .update(driveSyncRunsTable)
      .set({
        status: 'failed',
        finishedAt: now,
        errorSummary: reason,
        revision: sql`nextval('sync_revision_seq')`,
      })
      .where(eq(driveSyncRunsTable.status, 'running'))
      .returning({ id: driveSyncRunsTable.id });

    await this.httpDb
      .update(pdfIngestionCheckpointsTable)
      .set({
        status: 'failed',
        errorCode: 'GEMINI_TIMEOUT',
        errorMessage: reason,
        updatedAt: now,
      })
      .where(inArray(pdfIngestionCheckpointsTable.status, ['extracting', 'committing']));

    return updatedRuns.length;
  }

  public async getExactRate(
    rateDate: string,
    baseCurrency: Currency,
    quoteCurrency: Currency,
  ): Promise<{ readonly rateMicro: FxRateMicro; readonly source: FxSource } | null> {
    const rows = await this.httpDb
      .select({
        rateMicro: fxRatesTable.rateMicro,
        source: fxRatesTable.source,
      })
      .from(fxRatesTable)
      .where(
        and(
          eq(fxRatesTable.rateDate, rateDate),
          eq(fxRatesTable.baseCurrency, baseCurrency),
          eq(fxRatesTable.quoteCurrency, quoteCurrency),
        ),
      )
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      rateMicro: toFxRateMicro(row.rateMicro),
      source: FxSourceSchema.parse(row.source),
    };
  }

  public async getNearestPriorRate(
    rateDate: string,
    baseCurrency: Currency,
    quoteCurrency: Currency,
    maxLookbackDays: number,
  ): Promise<FxRateLookupHit | null> {
    const targetMs = Date.parse(`${rateDate}T00:00:00.000Z`);
    const minDate = new Date(targetMs - maxLookbackDays * MS_PER_DAY)
      .toISOString()
      .slice(0, 10);

    const rows = await this.httpDb
      .select({
        rateDate: fxRatesTable.rateDate,
        rateMicro: fxRatesTable.rateMicro,
        source: fxRatesTable.source,
      })
      .from(fxRatesTable)
      .where(
        and(
          eq(fxRatesTable.baseCurrency, baseCurrency),
          eq(fxRatesTable.quoteCurrency, quoteCurrency),
          lte(fxRatesTable.rateDate, rateDate),
          sql`${fxRatesTable.rateDate} >= ${minDate}`,
        ),
      )
      .orderBy(desc(fxRatesTable.rateDate))
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      rateDate: row.rateDate,
      rateMicro: toFxRateMicro(row.rateMicro),
      source: FxSourceSchema.parse(row.source),
    };
  }

  public async saveRate(entry: {
    readonly rateDate: string;
    readonly baseCurrency: Currency;
    readonly quoteCurrency: Currency;
    readonly rateMicro: FxRateMicro;
    readonly source: FxSource;
  }): Promise<void> {
    await this.httpDb
      .insert(fxRatesTable)
      .values({
        rateDate: entry.rateDate,
        baseCurrency: entry.baseCurrency,
        quoteCurrency: entry.quoteCurrency,
        rateMicro: entry.rateMicro,
        source: entry.source,
      })
      .onConflictDoNothing();
  }

  public async findCommittedDuplicateByMd5(input: {
    readonly bank: Bank;
    readonly md5Checksum: string;
  }): Promise<CommittedDuplicateFileRecord | null> {
    const normalizedMd5 = input.md5Checksum.trim().toLowerCase();
    const rows = await this.httpDb
      .select({
        driveFileRecordId: driveFilesTable.id,
        checkpointId: pdfIngestionCheckpointsTable.id,
        driveFileId: driveFilesTable.driveFileId,
        fileName: driveFilesTable.fileName,
        archiveStatus: driveFilesTable.archiveStatus,
      })
      .from(driveFilesTable)
      .innerJoin(
        pdfIngestionCheckpointsTable,
        eq(pdfIngestionCheckpointsTable.driveFileRecordId, driveFilesTable.id),
      )
      .where(
        and(
          eq(driveFilesTable.bank, input.bank),
          sql`lower(${driveFilesTable.md5Checksum}) = ${normalizedMd5}`,
          eq(pdfIngestionCheckpointsTable.status, 'committed'),
        ),
      )
      .orderBy(desc(pdfIngestionCheckpointsTable.committedAt))
      .limit(1);

    const row = rows[0];
    if (row === undefined) {
      return null;
    }

    const parsedArchive = ArchiveStatusSchema.safeParse(row.archiveStatus);
    return {
      driveFileRecordId: row.driveFileRecordId,
      checkpointId: row.checkpointId,
      driveFileId: row.driveFileId,
      fileName: row.fileName,
      archiveStatus: parsedArchive.success ? parsedArchive.data : 'pending',
    };
  }

  public async upsertDriveFileAndLoadCheckpoint(input: {
    readonly runId: string;
    readonly file: DiscoveredDrivePdf;
  }): Promise<CheckpointStateRecord> {
    assertAllowedDriveFolderId(input.file.driveFolderId);

    return this.poolDb.transaction(async (tx) => {
      const fileRows = await tx
        .insert(driveFilesTable)
        .values({
          driveFileId: input.file.driveFileId,
          driveFolderId: input.file.driveFolderId,
          bank: input.file.bank,
          fileName: input.file.fileName,
          md5Checksum: input.file.md5Checksum,
          fileSizeBytes: input.file.fileSizeBytes,
          driveModifiedTime: input.file.driveModifiedTime,
          isMissingOnDrive: false,
          lastSeenInRunId: input.runId,
        })
        .onConflictDoUpdate({
          target: [driveFilesTable.driveFileId, driveFilesTable.md5Checksum],
          set: {
            fileName: input.file.fileName,
            fileSizeBytes: input.file.fileSizeBytes,
            driveModifiedTime: input.file.driveModifiedTime,
            isMissingOnDrive: false,
            lastSeenInRunId: input.runId,
            updatedAt: new Date(),
          },
        })
        .returning({ id: driveFilesTable.id });

      const driveFileRecord = fileRows[0];
      if (driveFileRecord === undefined) {
        throw new Error('Échec upsert drive_files.');
      }

      await tx
        .insert(pdfIngestionCheckpointsTable)
        .values({
          driveFileRecordId: driveFileRecord.id,
          lastRunId: input.runId,
          status: 'pending',
          attemptCount: 0,
        })
        .onConflictDoNothing();

      const checkpointRows = await tx
        .select()
        .from(pdfIngestionCheckpointsTable)
        .where(eq(pdfIngestionCheckpointsTable.driveFileRecordId, driveFileRecord.id))
        .limit(1);

      const cp = checkpointRows[0];
      if (cp === undefined) {
        throw new Error('Checkpoint introuvable après insertion.');
      }

      return {
        checkpointId: cp.id,
        driveFileRecordId: cp.driveFileRecordId,
        lastRunId: cp.lastRunId,
        status: cp.status,
        attemptCount: cp.attemptCount,
        totalPages: cp.totalPages,
        parsedPayloadHash: cp.parsedPayloadHash,
        parsedPayload: parseEnvelopeSafely(cp.parsedPayloadJson),
        errorCode:
          cp.errorCode !== null
            ? CheckpointErrorCodeSchema.parse(cp.errorCode)
            : null,
        errorMessage: cp.errorMessage,
      };
    });
  }

  public async markFileSkipped(input: {
    readonly checkpointId: string;
    readonly runId: string;
  }): Promise<void> {
    await this.httpDb
      .update(pdfIngestionCheckpointsTable)
      .set({
        lastRunId: input.runId,
        updatedAt: new Date(),
      })
      .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));
  }

  public async markFileArchived(input: {
    readonly driveFileRecordId: string;
    readonly archivesFolderId: string;
    readonly archivedFileName: string;
  }): Promise<void> {
    const now = new Date();
    await this.httpDb
      .update(driveFilesTable)
      .set({
        archiveStatus: 'archived',
        archiveErrorMessage: null,
        archivedAt: now,
        revision: sql`nextval('sync_revision_seq')`,
        updatedAt: now,
      })
      .where(eq(driveFilesTable.id, input.driveFileRecordId));
  }

  public async markFileArchiveFailed(input: {
    readonly driveFileRecordId: string;
    readonly message: string;
  }): Promise<void> {
    const now = new Date();
    const safeMessage = input.message.trim().slice(0, 1000) || 'Erreur archivage Google Drive.';
    await this.httpDb
      .update(driveFilesTable)
      .set({
        archiveStatus: 'archive_failed',
        archiveErrorMessage: safeMessage,
        revision: sql`nextval('sync_revision_seq')`,
        updatedAt: now,
      })
      .where(eq(driveFilesTable.id, input.driveFileRecordId));
  }

  public async markFileExtracting(input: {
    readonly checkpointId: string;
    readonly runId: string;
    readonly totalPages?: number | undefined;
  }): Promise<void> {
    const now = new Date();
    await this.httpDb
      .update(pdfIngestionCheckpointsTable)
      .set({
        lastRunId: input.runId,
        status: 'extracting',
        attemptCount: sql`${pdfIngestionCheckpointsTable.attemptCount} + 1`,
        ...(input.totalPages !== undefined ? { totalPages: input.totalPages } : {}),
        errorCode: null,
        errorMessage: null,
        startedAt: now,
        updatedAt: now,
      })
      .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));
  }

  public async savePartialBatch(input: {
    readonly checkpointId: string;
    readonly totalPages: number;
    readonly totalBatches: number;
    readonly batchRecord: CheckpointBatchRecord;
  }): Promise<void> {
    await this.poolDb.transaction(async (tx) => {
      const existingRows = await tx
        .select({ parsedPayloadJson: pdfIngestionCheckpointsTable.parsedPayloadJson })
        .from(pdfIngestionCheckpointsTable)
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId))
        .limit(1);

      const existingEnvelope = parseEnvelopeSafely(
        existingRows[0]?.parsedPayloadJson ?? null,
      );
      const priorBatches: CheckpointBatchRecord[] =
        existingEnvelope?.kind === 'partial_batches' &&
        existingEnvelope.totalBatches === input.totalBatches
          ? existingEnvelope.completedBatches.filter(
              (b) => b.batchIndex !== input.batchRecord.batchIndex,
            )
          : [];

      const nextEnvelope: CheckpointPayloadEnvelope = {
        kind: 'partial_batches',
        totalBatches: input.totalBatches,
        completedBatches: [...priorBatches, input.batchRecord].sort(
          (a, b) => a.batchIndex - b.batchIndex,
        ),
      };

      await tx
        .update(pdfIngestionCheckpointsTable)
        .set({
          totalPages: input.totalPages,
          parsedPayloadJson: nextEnvelope,
          updatedAt: new Date(),
        })
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));
    });
  }

  public async markFileParsed(input: {
    readonly checkpointId: string;
    readonly totalPages: number;
    readonly statement: GeminiStatementExtraction;
    readonly payloadHash: string;
  }): Promise<void> {
    const envelope: CheckpointPayloadEnvelope = {
      kind: 'complete_statement',
      statement: input.statement,
    };
    await this.httpDb
      .update(pdfIngestionCheckpointsTable)
      .set({
        status: 'parsed',
        totalPages: input.totalPages,
        parsedPayloadHash: input.payloadHash,
        parsedPayloadJson: envelope,
        statementPeriodStart: input.statement.statement_period_start,
        statementPeriodEnd: input.statement.statement_period_end,
        detectedAccountsCount: input.statement.accounts.length,
        errorCode: null,
        errorMessage: null,
        updatedAt: new Date(),
      })
      .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));
  }

  public async markFileFailed(input: {
    readonly checkpointId: string;
    readonly runId: string;
    readonly errorCode: CheckpointErrorCode;
    readonly errorMessage: string;
  }): Promise<void> {
    await this.httpDb
      .update(pdfIngestionCheckpointsTable)
      .set({
        lastRunId: input.runId,
        status: 'failed',
        errorCode: input.errorCode,
        errorMessage: input.errorMessage,
        updatedAt: new Date(),
      })
      .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));
  }

  public async prepareOrPauseAccounts(input: {
    readonly checkpointId: string;
    readonly driveFileRecordId: string;
    readonly runId: string;
    readonly bank: Bank;
    readonly statement: GeminiStatementExtraction;
  }): Promise<StatementAccountPrepareOutcome> {
    return this.poolDb.transaction(async (tx) => {
      await tx
        .select({ id: pdfIngestionCheckpointsTable.id })
        .from(pdfIngestionCheckpointsTable)
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId))
        .for('update');

      const [activeAccountRows, aliasRows, existingApprovalRows] = await Promise.all([
        tx
          .select({
            id: accountsTable.id,
            bank: accountsTable.bank,
            externalRefMasked: accountsTable.externalRefMasked,
            currency: accountsTable.currency,
            accountType: accountsTable.accountType,
          })
          .from(accountsTable)
          .where(and(eq(accountsTable.bank, input.bank), isNull(accountsTable.deletedAt))),
        tx
          .select({
            bank: accountAliasesTable.bank,
            externalRefMasked: accountAliasesTable.externalRefMasked,
            currency: accountAliasesTable.currency,
            targetAccountId: accountAliasesTable.targetAccountId,
            targetAccountType: accountsTable.accountType,
          })
          .from(accountAliasesTable)
          .innerJoin(accountsTable, eq(accountAliasesTable.targetAccountId, accountsTable.id))
          .where(and(eq(accountAliasesTable.bank, input.bank), isNull(accountsTable.deletedAt))),
        tx
          .select({
            bank: pendingAccountApprovalsTable.bank,
            externalRefMasked: pendingAccountApprovalsTable.externalRefMasked,
            currency: pendingAccountApprovalsTable.currency,
            status: pendingAccountApprovalsTable.status,
          })
          .from(pendingAccountApprovalsTable)
          .where(eq(pendingAccountApprovalsTable.checkpointId, input.checkpointId)),
      ]);

      const plan = resolveStatementAccountsPlan({
        bank: input.bank,
        statement: input.statement,
        activeAccounts: activeAccountRows.map((a) => ({
          id: a.id,
          bank: a.bank,
          externalRefMasked: a.externalRefMasked,
          currency: a.currency,
          accountType: AccountTypeSchema.parse(a.accountType),
        })),
        aliases: aliasRows.map((al) => ({
          bank: al.bank,
          externalRefMasked: al.externalRefMasked,
          currency: al.currency,
          targetAccountId: al.targetAccountId,
          targetAccountType: AccountTypeSchema.parse(al.targetAccountType),
        })),
        existingApprovals: existingApprovalRows,
      });

      const now = new Date();
      for (const missing of plan.missingAccountsToQueue) {
        await tx
          .insert(pendingAccountApprovalsTable)
          .values({
            bank: input.bank,
            externalRefMasked: missing.account.external_ref_masked,
            currency: missing.account.currency,
            detectedName: missing.account.detected_name.slice(0, 120),
            accountType: missing.account.account_type,
            closingBalanceCents: missing.account.closing_balance_cents,
            statementPeriodStart: input.statement.statement_period_start,
            statementPeriodEnd: input.statement.statement_period_end,
            driveFileRecordId: input.driveFileRecordId,
            checkpointId: input.checkpointId,
            transactionCount: missing.transactionCount,
            sampleTransactionsJson: missing.sampleTransactions,
            status: 'pending',
            revision: sql`nextval('sync_revision_seq')`,
            createdAt: now,
          })
          .onConflictDoUpdate({
            target: [
              pendingAccountApprovalsTable.checkpointId,
              pendingAccountApprovalsTable.bank,
              pendingAccountApprovalsTable.externalRefMasked,
              pendingAccountApprovalsTable.currency,
            ],
            set: {
              detectedName: missing.account.detected_name.slice(0, 120),
              accountType: missing.account.account_type,
              closingBalanceCents: missing.account.closing_balance_cents,
              statementPeriodStart: input.statement.statement_period_start,
              statementPeriodEnd: input.statement.statement_period_end,
              transactionCount: missing.transactionCount,
              sampleTransactionsJson: missing.sampleTransactions,
              status: 'pending',
              resolvedAccountId: null,
              resolvedAt: null,
              revision: sql`nextval('sync_revision_seq')`,
              createdAt: now,
            },
            setWhere: sql`${pendingAccountApprovalsTable.status} IN ('approved_new', 'merged_existing')`,
          });
      }

      if (plan.pendingCount > 0) {
        await tx
          .update(pdfIngestionCheckpointsTable)
          .set({
            status: 'awaiting_account_approval',
            lastRunId: input.runId,
            errorCode: null,
            errorMessage: null,
            updatedAt: now,
          })
          .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));

        await tx
          .update(driveFilesTable)
          .set({
            revision: sql`nextval('sync_revision_seq')`,
            updatedAt: now,
          })
          .where(eq(driveFilesTable.id, input.driveFileRecordId));

        return { kind: 'awaiting_approval', pendingCount: plan.pendingCount };
      }

      if (plan.allAccountsRejected) {
        await tx
          .update(pdfIngestionCheckpointsTable)
          .set({
            status: 'skipped',
            lastRunId: input.runId,
            parsedPayloadJson: null,
            errorCode: null,
            errorMessage: null,
            updatedAt: now,
          })
          .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));

        await tx
          .update(driveFilesTable)
          .set({
            revision: sql`nextval('sync_revision_seq')`,
            updatedAt: now,
          })
          .where(eq(driveFilesTable.id, input.driveFileRecordId));

        return { kind: 'all_rejected_skip' };
      }

      return {
        kind: 'ready',
        resolvedAccountByKey: plan.resolvedAccountByKey,
        rejectedAccountKeys: plan.rejectedAccountKeys,
      };
    });
  }

  public async resumeCheckpointAfterApproval(input: {
    readonly checkpointId: string;
    readonly fxRateService: FxRateService;
  }): Promise<ResumeCheckpointOutcome> {
    const preflight = await this.poolDb.transaction(async (tx) => {
      const rows = await tx
        .select({
          checkpoint: pdfIngestionCheckpointsTable,
          file: driveFilesTable,
        })
        .from(pdfIngestionCheckpointsTable)
        .innerJoin(driveFilesTable, eq(pdfIngestionCheckpointsTable.driveFileRecordId, driveFilesTable.id))
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId))
        .for('update');

      const found = rows[0];
      if (found === undefined) {
        return { kind: 'not_found' as const };
      }
      if (found.checkpoint.status === 'committed' || found.checkpoint.status === 'skipped') {
        return { kind: 'already_finalized' as const };
      }
      const envelope = parseEnvelopeSafely(found.checkpoint.parsedPayloadJson);
      if (envelope?.kind !== 'complete_statement') {
        return { kind: 'already_finalized' as const };
      }

      return {
        kind: 'loaded' as const,
        checkpoint: found.checkpoint,
        file: found.file,
        statement: envelope.statement,
      };
    });

    if (preflight.kind !== 'loaded') {
      return preflight;
    }

    const prep = await this.prepareOrPauseAccounts({
      checkpointId: preflight.checkpoint.id,
      driveFileRecordId: preflight.file.id,
      runId: preflight.checkpoint.lastRunId,
      bank: preflight.file.bank,
      statement: preflight.statement,
    });

    if (prep.kind === 'awaiting_approval') {
      return { kind: 'awaiting_approval' };
    }
    if (prep.kind === 'all_rejected_skip') {
      return { kind: 'skipped' };
    }

    const fxByTxIndex = await resolveTransactionsFx(preflight.statement, input.fxRateService);
    const commitOutcome = await this.commitParsedStatement({
      checkpointId: preflight.checkpoint.id,
      driveFileRecordId: preflight.file.id,
      bank: preflight.file.bank,
      statement: preflight.statement,
      fxByTxIndex,
      resolvedAccountByKey: prep.resolvedAccountByKey,
      rejectedAccountKeys: prep.rejectedAccountKeys,
    });

    if (commitOutcome.alreadyFinalized === true) {
      return { kind: 'already_finalized' };
    }

    return {
      kind: 'committed',
      driveFileRecordId: preflight.file.id,
      driveFileId: preflight.file.driveFileId,
      driveFolderId: preflight.file.driveFolderId,
      bank: preflight.file.bank,
      fileName: preflight.file.fileName,
      md5Checksum: preflight.file.md5Checksum,
      insertedTxCount: commitOutcome.insertedTxCount,
    };
  }

  public async commitParsedStatement(input: {
    readonly checkpointId: string;
    readonly driveFileRecordId: string;
    readonly bank: Bank;
    readonly statement: GeminiStatementExtraction;
    readonly fxByTxIndex: ReadonlyMap<number, ResolvedTransactionFx>;
    readonly resolvedAccountByKey?: ReadonlyMap<string, ResolvedAccountRef> | undefined;
    readonly rejectedAccountKeys?: readonly string[] | undefined;
  }): Promise<FileCommitOutcome> {
    return this.poolDb.transaction(async (tx) => {
      const now = new Date();
      const [lockedCheckpoint] = await tx
        .select({ status: pdfIngestionCheckpointsTable.status })
        .from(pdfIngestionCheckpointsTable)
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId))
        .for('update');

      if (lockedCheckpoint?.status === 'committed' || lockedCheckpoint?.status === 'skipped') {
        return {
          detectedAccountsCount: 0,
          insertedTxCount: 0,
          dedupSkippedTxCount: 0,
          matchedTransferPairsCount: 0,
          alreadyFinalized: true,
        };
      }

      await tx
        .update(pdfIngestionCheckpointsTable)
        .set({ status: 'committing', updatedAt: now })
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));

      const rejectedSet = new Set(input.rejectedAccountKeys ?? []);
      const accountMap = new Map<
        string,
        { readonly id: string; readonly accountType: AccountType }
      >();

      for (const acct of input.statement.accounts) {
        const key = `${acct.external_ref_masked}|${acct.currency}`;
        if (rejectedSet.has(key)) {
          continue;
        }

        const preResolved = input.resolvedAccountByKey?.get(key);
        if (preResolved !== undefined) {
          await tx
            .update(accountsTable)
            .set({
              currentBalanceCents: sql`CASE WHEN ${input.statement.statement_period_end} >= COALESCE(${accountsTable.lastStatementClosingDate}, '1900-01-01') THEN ${acct.closing_balance_cents} ELSE ${accountsTable.currentBalanceCents} END`,
              balanceUpdatedAt: sql`CASE WHEN ${input.statement.statement_period_end} >= COALESCE(${accountsTable.lastStatementClosingDate}, '1900-01-01') THEN ${now} ELSE ${accountsTable.balanceUpdatedAt} END`,
              lastStatementClosingDate: sql`CASE WHEN ${input.statement.statement_period_end} >= COALESCE(${accountsTable.lastStatementClosingDate}, '1900-01-01') THEN ${input.statement.statement_period_end} ELSE ${accountsTable.lastStatementClosingDate} END`,
              revision: sql`nextval('sync_revision_seq')`,
              updatedAt: now,
            })
            .where(eq(accountsTable.id, preResolved.id));

          accountMap.set(key, {
            id: preResolved.id,
            accountType: preResolved.accountType,
          });
          continue;
        }

        const defaultNickname = `${acct.detected_name.slice(0, 60)}`.trim();
        const upsertedAccounts = await tx
          .insert(accountsTable)
          .values({
            bank: input.bank,
            accountType: acct.account_type,
            nickname: defaultNickname,
            detectedName: acct.detected_name,
            externalRefMasked: acct.external_ref_masked,
            currency: acct.currency,
            currentBalanceCents: acct.closing_balance_cents,
            balanceUpdatedAt: now,
            lastStatementClosingDate: input.statement.statement_period_end,
          })
          .onConflictDoUpdate({
            target: [
              accountsTable.bank,
              accountsTable.externalRefMasked,
              accountsTable.currency,
            ],
            set: {
              detectedName: acct.detected_name,
              accountType: acct.account_type,
              currentBalanceCents: sql`CASE WHEN ${input.statement.statement_period_end} >= COALESCE(${accountsTable.lastStatementClosingDate}, '1900-01-01') THEN ${acct.closing_balance_cents} ELSE ${accountsTable.currentBalanceCents} END`,
              balanceUpdatedAt: sql`CASE WHEN ${input.statement.statement_period_end} >= COALESCE(${accountsTable.lastStatementClosingDate}, '1900-01-01') THEN ${now} ELSE ${accountsTable.balanceUpdatedAt} END`,
              lastStatementClosingDate: sql`CASE WHEN ${input.statement.statement_period_end} >= COALESCE(${accountsTable.lastStatementClosingDate}, '1900-01-01') THEN ${input.statement.statement_period_end} ELSE ${accountsTable.lastStatementClosingDate} END`,
              revision: sql`nextval('sync_revision_seq')`,
              updatedAt: now,
            },
          })
          .returning({
            id: accountsTable.id,
            accountType: accountsTable.accountType,
          });

        const savedAccount = upsertedAccounts[0];
        if (savedAccount === undefined) {
          throw new Error(`Échec upsert du compte ${acct.external_ref_masked}.`);
        }
        accountMap.set(key, {
          id: savedAccount.id,
          accountType: AccountTypeSchema.parse(savedAccount.accountType),
        });
      }

      const rawRules = await tx
        .select()
        .from(categorizationRulesTable)
        .where(
          and(
            eq(categorizationRulesTable.isActive, true),
            isNull(categorizationRulesTable.deletedAt),
          ),
        )
        .orderBy(
          asc(categorizationRulesTable.priority),
          asc(categorizationRulesTable.createdAt),
          asc(categorizationRulesTable.id),
        );

      const activeRules: ActiveRuleRecord[] = rawRules.map((r) => ({
        id: r.id,
        priority: r.priority,
        bankFilter: r.bankFilter !== null ? BankSchema.parse(r.bankFilter) : null,
        accountIdFilter: r.accountIdFilter,
        accountTypeFilter:
          r.accountTypeFilter !== null
            ? AccountTypeSchema.parse(r.accountTypeFilter)
            : null,
        pattern: r.pattern,
        matchMode: RuleMatchModeSchema.parse(r.matchMode),
        targetCategory: r.targetCategory,
        targetCategoryId: r.targetCategoryId,
        targetSubcategoryId: r.targetSubcategoryId,
        markAsInternalTransfer: r.markAsInternalTransfer,
      }));

      const occurrenceCounters = new Map<string, number>();
      let insertedTxCount = 0;
      let dedupSkippedTxCount = 0;
      const insertRows: Array<typeof transactionsTable.$inferInsert> = [];

      for (let i = 0; i < input.statement.transactions.length; i += 1) {
        const entry = input.statement.transactions[i];
        if (entry === undefined) {
          continue;
        }
        const txAcctKey = `${entry.account_ref_masked}|${entry.currency}`;
        if (rejectedSet.has(txAcctKey)) {
          continue;
        }
        const resolvedAccount = accountMap.get(txAcctKey);
        if (resolvedAccount === undefined) {
          throw new PipelineStepError(
            'GEMINI_SCHEMA_INVALID',
            `Transaction référençant un compte absent du relevé : ${entry.account_ref_masked} (${entry.currency}).`,
          );
        }

        const fx = input.fxByTxIndex.get(i);
        if (fx === undefined) {
          throw new Error(`Taux FX manquant pour la transaction d'index ${i}.`);
        }

        const normalizedLabel = normalizeLabel(entry.raw_label);
        const bucketKey = `${resolvedAccount.id}|${entry.currency}|${entry.booking_date}|${entry.amount_cents}|${normalizedLabel}`;
        const occurrenceIndex = (occurrenceCounters.get(bucketKey) ?? 0) + 1;
        occurrenceCounters.set(bucketKey, occurrenceIndex);

        const dedupHash = computeDedupHash({
          accountId: resolvedAccount.id,
          currency: entry.currency,
          bookingDate: entry.booking_date,
          amountCents: entry.amount_cents,
          rawLabel: entry.raw_label,
          occurrenceIndex,
        });

        const ruleMatch = evaluateCategorizationRules({
          rules: activeRules,
          bank: input.bank,
          accountId: resolvedAccount.id,
          accountType: resolvedAccount.accountType,
          rawLabel: entry.raw_label,
          cleanLabel: entry.clean_label,
        });

        insertRows.push({
          accountId: resolvedAccount.id,
          sourceDriveFileId: input.driveFileRecordId,
          bookingDate: entry.booking_date,
          valueDate: entry.value_date ?? null,
          rawLabel: entry.raw_label,
          cleanLabel: entry.clean_label,
          amountCents: entry.amount_cents,
          currency: entry.currency,
          fxRateMicro: fx.fxRateMicro,
          amountEurCents: fx.amountEurCents,
          category: ruleMatch.category,
          categoryId: ruleMatch.targetCategoryId,
          subcategoryId: ruleMatch.targetSubcategoryId,
          categorySource: ruleMatch.matchedRuleId !== null ? 'rule' : 'uncategorized',
          matchedRuleId: ruleMatch.matchedRuleId,
          isManualCategory: false,
          isInternalTransfer: ruleMatch.isInternalTransfer,
          isManualTransferOverride: false,
          transferGroupId: null,
          statementOccurrenceIndex: occurrenceIndex,
          dedupHash,
        });
      }

      const INSERT_CHUNK_SIZE = 400;
      for (let offset = 0; offset < insertRows.length; offset += INSERT_CHUNK_SIZE) {
        const chunk = insertRows.slice(offset, offset + INSERT_CHUNK_SIZE);
        const inserted = await tx
          .insert(transactionsTable)
          .values(chunk)
          .onConflictDoNothing({ target: transactionsTable.dedupHash })
          .returning({ id: transactionsTable.id });
        insertedTxCount += inserted.length;
        dedupSkippedTxCount += chunk.length - inserted.length;
      }

      // Reconcile internal transfers & Revolut EUR <-> USD currency exchanges within ±3d window
      let pairs: readonly MatchedTransferPairRecord[] = [];
      if (insertRows.length > 0) {
        let minDate = insertRows[0]!.bookingDate;
        let maxDate = insertRows[0]!.bookingDate;
        for (const row of insertRows) {
          if (row.bookingDate < minDate) minDate = row.bookingDate;
          if (row.bookingDate > maxDate) maxDate = row.bookingDate;
        }
        const transferWindowStart = shiftIsoDateDays(minDate, -3);
        const transferWindowEnd = shiftIsoDateDays(maxDate, 3);

        const candidateRows = await tx
          .select({
            id: transactionsTable.id,
            accountId: transactionsTable.accountId,
            bank: accountsTable.bank,
            currency: transactionsTable.currency,
            bookingDate: transactionsTable.bookingDate,
            amountCents: transactionsTable.amountCents,
            amountEurCents: transactionsTable.amountEurCents,
            rawLabel: transactionsTable.rawLabel,
            cleanLabel: transactionsTable.cleanLabel,
            transferGroupId: transactionsTable.transferGroupId,
            isManualTransferOverride: transactionsTable.isManualTransferOverride,
            deletedAt: transactionsTable.deletedAt,
          })
          .from(transactionsTable)
          .innerJoin(accountsTable, eq(transactionsTable.accountId, accountsTable.id))
          .where(
            and(
              isNull(transactionsTable.deletedAt),
              isNull(transactionsTable.transferGroupId),
              eq(transactionsTable.isManualTransferOverride, false),
              gte(transactionsTable.bookingDate, transferWindowStart),
              lte(transactionsTable.bookingDate, transferWindowEnd),
            ),
          );

        pairs = matchInternalTransferPairs(
          candidateRows.map((row) => ({
            id: row.id,
            accountId: row.accountId,
            bank: row.bank,
            currency: row.currency,
            bookingDate: row.bookingDate,
            amountCents: row.amountCents,
            amountEurCents: row.amountEurCents,
            rawLabel: row.rawLabel,
            cleanLabel: row.cleanLabel,
            transferGroupId: row.transferGroupId,
            isManualTransferOverride: row.isManualTransferOverride,
            deletedAt: row.deletedAt,
          })),
        );
      }

      if (pairs.length > 0) {
        const pairUpdates: Array<{ readonly txId: string; readonly groupId: string }> = [];
        for (const pair of pairs) {
          const groupId = randomUUID();
          pairUpdates.push(
            { txId: pair.debitTxId, groupId },
            { txId: pair.creditTxId, groupId },
          );
        }
        const PAIR_CHUNK_SIZE = 200;
        for (let offset = 0; offset < pairUpdates.length; offset += PAIR_CHUNK_SIZE) {
          const chunk = pairUpdates.slice(offset, offset + PAIR_CHUNK_SIZE);
          const valueRows = sql.join(
            chunk.map((item) => sql`(${item.txId}::uuid, ${item.groupId}::uuid)`),
            sql`, `,
          );
          await tx.execute(sql`
            UPDATE transactions AS t
            SET
              transfer_group_id = v.group_id,
              is_internal_transfer = true,
              category = CASE WHEN t.is_manual_category THEN t.category ELSE 'Transfert interne' END,
              category_id = CASE WHEN t.is_manual_category THEN t.category_id ELSE ${TRANSFERS_ROOT_CATEGORY_ID}::uuid END,
              subcategory_id = CASE WHEN t.is_manual_category THEN t.subcategory_id ELSE ${INTERNAL_TRANSFER_SUBCATEGORY_ID}::uuid END,
              category_source = CASE WHEN t.is_manual_category THEN t.category_source ELSE 'rule'::category_source_enum END,
              matched_rule_id = CASE WHEN t.is_manual_category THEN t.matched_rule_id ELSE NULL END,
              revision = nextval('sync_revision_seq'),
              updated_at = ${now}
            FROM (VALUES ${valueRows}) AS v(tx_id, group_id)
            WHERE t.id = v.tx_id
          `);
        }
      }

      await tx
        .update(pdfIngestionCheckpointsTable)
        .set({
          status: 'committed',
          committedAt: now,
          parsedPayloadJson: null,
          statementPeriodStart: input.statement.statement_period_start,
          statementPeriodEnd: input.statement.statement_period_end,
          detectedAccountsCount: accountMap.size,
          insertedTxCount,
          dedupSkippedTxCount,
          errorCode: null,
          errorMessage: null,
          updatedAt: now,
        })
        .where(eq(pdfIngestionCheckpointsTable.id, input.checkpointId));

      await tx
        .update(driveFilesTable)
        .set({
          firstCommittedAt: sql`COALESCE(${driveFilesTable.firstCommittedAt}, ${now})`,
          revision: sql`nextval('sync_revision_seq')`,
          updatedAt: now,
        })
        .where(eq(driveFilesTable.id, input.driveFileRecordId));

      return {
        detectedAccountsCount: accountMap.size,
        insertedTxCount,
        dedupSkippedTxCount,
        matchedTransferPairsCount: pairs.length,
      };
    });
  }
}

// ============================================================================
// Pipeline Orchestrator (Checkpoint Resume per File & Batch, Zero Duplicate)
// ============================================================================

export interface SyncRunFileResult {
  readonly driveFileId: string;
  readonly fileName: string;
  readonly status: 'committed' | 'skipped' | 'failed';
  readonly insertedTxCount: number;
  readonly dedupSkippedTxCount: number;
  readonly errorCode: CheckpointErrorCode | null;
  readonly errorMessage: string | null;
  readonly archiveStatus?: ArchiveStatus | undefined;
  readonly archiveErrorMessage?: string | null | undefined;
}

export interface SyncRunResult {
  readonly runId: string;
  readonly status: Exclude<SyncRunStatus, 'running'>;
  readonly totalFilesDiscovered: number;
  readonly filesSkippedUnchanged: number;
  readonly filesCommitted: number;
  readonly filesFailed: number;
  readonly fileResults: readonly SyncRunFileResult[];
}

export interface IngestionPipelineDependencies {
  readonly driveClient: GoogleDriveClient;
  readonly geminiClient: GeminiModelClient;
  readonly checkpointStore: CheckpointStore;
  readonly fxRateService: FxRateService;
  readonly extractPdfPages?: PdfTextExtractor | undefined;
  readonly geminiTimeoutMs?: number | undefined;
  readonly allowRawPdfOcr?: boolean | undefined;
  readonly getModelConfig?:
    | (() => Promise<GeminiModelExecutionConfig> | GeminiModelExecutionConfig)
    | undefined;
}

async function resolveTransactionsFx(
  statement: GeminiStatementExtraction,
  fxRateService: FxRateService,
  rejectedAccountKeys?: readonly string[],
): Promise<ReadonlyMap<number, ResolvedTransactionFx>> {
  const rejectedSet = new Set(rejectedAccountKeys ?? []);
  const result = new Map<number, ResolvedTransactionFx>();
  for (let i = 0; i < statement.transactions.length; i += 1) {
    const tx = statement.transactions[i];
    if (tx === undefined) {
      continue;
    }
    if (rejectedSet.has(`${tx.account_ref_masked}|${tx.currency}`)) {
      continue;
    }
    if (tx.currency === 'EUR') {
      result.set(i, {
        fxRateMicro: EUR_FX_RATE_MICRO,
        amountEurCents: toCents(tx.amount_cents),
        fxSource: 'revolut_statement',
      });
      continue;
    }
    const resolved = await fxRateService.resolveRateMicro({
      rateDate: tx.booking_date,
      baseCurrency: 'USD',
      quoteCurrency: 'EUR',
      statementFxRateMicro: tx.statement_fx_rate_micro ?? null,
    });
    const eurCents = convertAmountCents(
      toCents(tx.amount_cents),
      'USD',
      'EUR',
      resolved.rateMicro,
    );
    result.set(i, {
      fxRateMicro: resolved.rateMicro,
      amountEurCents: eurCents,
      fxSource: resolved.source,
    });
  }
  return result;
}

const MAX_INLINE_GEMINI_PDF_BYTES = 18 * 1024 * 1024;

function buildNativePdfOcrFallbackPrepared(
  file: DiscoveredDrivePdf,
): PreparedPdfStatement {
  const metadata = inferAccountMetadata({
    bank: file.bank,
    fileName: file.fileName,
    textSample: file.fileName,
  });
  const ocrInstruction =
    'Document PDF binaire joint en pièce jointe : effectue une lecture OCR complète de toutes les pages et extrais toutes les opérations bancaires et soldes sans en omettre.';
  return {
    file,
    metadata,
    totalPages: 1,
    removedBoilerplateLines: 0,
    batches: [
      {
        batchIndex: 0,
        totalBatches: 1,
        pageStart: 1,
        pageEnd: 1,
        text: ocrInstruction,
        charCount: ocrInstruction.length,
      },
    ],
  };
}

export async function runIngestionPipeline(
  deps: IngestionPipelineDependencies,
  options?: {
    readonly runId?: string | undefined;
    readonly targetDriveFileId?: string | undefined;
  },
): Promise<SyncRunResult> {
  const { runId } = await deps.checkpointStore.ensureRun(options?.runId);

  let totalFilesDiscovered = 0;
  let filesSkippedUnchanged = 0;
  let filesCommitted = 0;
  let filesFailed = 0;
  const fileResults: SyncRunFileResult[] = [];

  const attemptDriveArchive = async (input: {
    readonly file: DiscoveredDrivePdf;
    readonly driveFileRecordId: string;
  }): Promise<{ readonly archiveStatus: ArchiveStatus; readonly archiveErrorMessage: string | null }> => {
    try {
      const archived = await deps.driveClient.archivePdfFile({
        driveFileId: input.file.driveFileId,
        driveFolderId: input.file.driveFolderId,
        fileName: input.file.fileName,
        md5Checksum: input.file.md5Checksum,
      });
      await deps.checkpointStore.markFileArchived({
        driveFileRecordId: input.driveFileRecordId,
        archivesFolderId: archived.archivesFolderId,
        archivedFileName: archived.archivedFileName,
      });
      console.info(
        `[sync-worker] Fichier archivé dans Drive/Archives: [${input.file.bank}] ${archived.archivedFileName}`,
      );
      return { archiveStatus: 'archived', archiveErrorMessage: null };
    } catch (archiveErr) {
      const message =
        archiveErr instanceof Error
          ? archiveErr.message
          : 'Archivage Google Drive impossible — vérifiez le droit Éditeur sur Google Drive.';
      console.warn(
        `[sync-worker] Échec archivage Drive (transactions conservées committed) pour ${input.file.fileName} : ${message}`,
      );
      try {
        await deps.checkpointStore.markFileArchiveFailed({
          driveFileRecordId: input.driveFileRecordId,
          message,
        });
      } catch (persistErr) {
        console.error(
          `[sync-worker] Impossible d'enregistrer archive_failed pour ${input.file.fileName}:`,
          persistErr,
        );
      }
      return { archiveStatus: 'archive_failed', archiveErrorMessage: message };
    }
  };

  try {
    console.info(
      `[sync-worker] v${CLAIRFLUX_BUILD_VERSION} démarrage découverte Google Drive (run=${runId}).`,
    );
    const discovered = await deps.driveClient.discoverAllAllowedPdfs();

    const filesToProcess =
      options?.targetDriveFileId !== undefined
        ? discovered.filter((f) => f.driveFileId === options.targetDriveFileId)
        : discovered;
    totalFilesDiscovered = filesToProcess.length;
    console.info(
      `[sync-worker] Run ${runId}: ${totalFilesDiscovered} PDF(s) à traiter sur les 2 dossiers autorisés.`,
    );

    for (const file of filesToProcess) {
      assertAllowedDriveFolderId(file.driveFolderId);

      const committedMatch = await deps.checkpointStore.findCommittedDuplicateByMd5({
        bank: file.bank,
        md5Checksum: file.md5Checksum,
      });

      if (committedMatch !== null) {
        if (committedMatch.driveFileId === file.driveFileId) {
          await deps.checkpointStore.upsertDriveFileAndLoadCheckpoint({
            runId,
            file,
          });
        }
        await deps.checkpointStore.markFileSkipped({
          checkpointId: committedMatch.checkpointId,
          runId,
        });
        filesSkippedUnchanged += 1;
        console.info(
          `[sync-worker] Fichier déjà importé (${committedMatch.driveFileId === file.driveFileId ? 'rattrapage Archives' : 'copie MD5 bloquée avant Gemini'}): [${file.bank}] ${file.fileName}`,
        );
        const archiveOutcome = await attemptDriveArchive({
          file,
          driveFileRecordId: committedMatch.driveFileRecordId,
        });
        fileResults.push({
          driveFileId: file.driveFileId,
          fileName: file.fileName,
          status: 'skipped',
          insertedTxCount: 0,
          dedupSkippedTxCount: 0,
          errorCode: null,
          errorMessage: null,
          archiveStatus: archiveOutcome.archiveStatus,
          archiveErrorMessage: archiveOutcome.archiveErrorMessage,
        });
        continue;
      }

      const checkpoint =
        await deps.checkpointStore.upsertDriveFileAndLoadCheckpoint({
          runId,
          file,
        });

      if (checkpoint.status === 'skipped' && checkpoint.parsedPayload?.kind !== 'complete_statement') {
        filesSkippedUnchanged += 1;
        console.info(`[sync-worker] Fichier précédemment ignoré conservé intact: [${file.bank}] ${file.fileName}`);
        fileResults.push({
          driveFileId: file.driveFileId,
          fileName: file.fileName,
          status: 'skipped',
          insertedTxCount: 0,
          dedupSkippedTxCount: 0,
          errorCode: null,
          errorMessage: null,
        });
        continue;
      }

      if (checkpoint.status === 'committed') {
        await deps.checkpointStore.markFileSkipped({
          checkpointId: checkpoint.checkpointId,
          runId,
        });
        filesSkippedUnchanged += 1;
        console.info(`[sync-worker] Fichier inchangé ignoré: [${file.bank}] ${file.fileName}`);
        const archiveOutcome = await attemptDriveArchive({
          file,
          driveFileRecordId: checkpoint.driveFileRecordId,
        });
        fileResults.push({
          driveFileId: file.driveFileId,
          fileName: file.fileName,
          status: 'skipped',
          insertedTxCount: 0,
          dedupSkippedTxCount: 0,
          errorCode: null,
          errorMessage: null,
          archiveStatus: archiveOutcome.archiveStatus,
          archiveErrorMessage: archiveOutcome.archiveErrorMessage,
        });
        continue;
      }

      let commitOutcome: FileCommitOutcome | null = null;
      try {
        let statementToCommit: GeminiStatementExtraction;

        // Exact resume from already-parsed statement (e.g., DB failure during Phase 2 commit)
        if (checkpoint.parsedPayload?.kind === 'complete_statement') {
          console.info(
            `[sync-worker] Reprise SQL directe (déjà parsé): [${file.bank}] ${file.fileName}`,
          );
          statementToCommit = checkpoint.parsedPayload.statement;
        } else {
          await deps.checkpointStore.markFileExtracting({
            checkpointId: checkpoint.checkpointId,
            runId,
          });

          const isCsvFile =
            file.fileFormat === 'csv' ||
            isSupportedStatementFile({ name: file.fileName }) === 'csv';

          console.info(
            `[sync-worker] Téléchargement ${isCsvFile ? 'CSV' : 'PDF'}: [${file.bank}] ${file.fileName} (${file.fileSizeBytes} o)...`,
          );
          const pdfBytes = await deps.driveClient.downloadPdfFile({
            driveFileId: file.driveFileId,
            driveFolderId: file.driveFolderId,
          });

          let parsedTotalPages = 1;
          if (isCsvFile) {
            console.info(
              `[sync-worker] CSV téléchargé (${file.fileName}): ${pdfBytes.byteLength} o, parsing déterministe sans Gemini...`,
            );
            statementToCommit = GeminiStatementExtractionSchema.parse(
              parseBankCsvStatement({
                bank: file.bank,
                fileName: file.fileName,
                csvBytes: pdfBytes,
              }),
            );
            console.info(
              `[sync-worker] CSV parsé (${file.fileName}): ${statementToCommit.accounts.length} compte(s), ${statementToCommit.transactions.length} op.`,
            );
          } else {
            console.info(
              `[sync-worker] PDF téléchargé (${file.fileName}): ${pdfBytes.byteLength} o, extraction texte pdfjs isolée...`,
            );

            let prepared: PreparedPdfStatement;
            let pdfInlineBase64: string | undefined;
            try {
              prepared = await prepareDrivePdfBatches({
                file,
                pdfBytes,
                extractPdfPages: deps.extractPdfPages ?? extractPdfPagesInSubprocess,
              });
              console.info(
                `[sync-worker] PDF extrait (${file.fileName}): ${prepared.totalPages} page(s), ${prepared.batches.length} lot(s).`,
              );
            } catch (pdfErr) {
              const pdfMsg = pdfErr instanceof Error ? pdfErr.message : String(pdfErr);
              const allowRawPdfOcr = deps.allowRawPdfOcr === true;
              if (!allowRawPdfOcr || pdfBytes.byteLength > MAX_INLINE_GEMINI_PDF_BYTES) {
                if (!allowRawPdfOcr) {
                  console.warn(
                    `[sync-worker] Extraction pdfjs indisponible (${file.fileName}: ${pdfMsg}) — bascule OCR binaire désactivée (ALLOW_RAW_PDF_GEMINI_OCR=true requis).`,
                  );
                }
                throw pdfErr;
              }
              console.warn(
                `[sync-worker] Extraction pdfjs indisponible (${file.fileName}: ${pdfMsg}) — bascule OCR natif Gemini PDF...`,
              );
              prepared = buildNativePdfOcrFallbackPrepared(file);
              pdfInlineBase64 = Buffer.from(pdfBytes).toString('base64');
            }

            const existingCompletedBatches =
              checkpoint.parsedPayload?.kind === 'partial_batches' &&
              checkpoint.parsedPayload.totalBatches === prepared.batches.length
                ? checkpoint.parsedPayload.completedBatches
                : [];

            const batchMap = new Map<number, CheckpointBatchRecord>();
            for (const prior of existingCompletedBatches) {
              batchMap.set(prior.batchIndex, prior);
            }

            for (const batch of prepared.batches) {
              if (batchMap.has(batch.batchIndex)) {
                continue;
              }

              console.info(
                `[sync-worker] Extraction Gemini lot ${batch.batchIndex + 1}/${prepared.batches.length} (${file.fileName}, pages ${batch.pageStart}-${batch.pageEnd}${pdfInlineBase64 !== undefined ? ', OCR PDF natif' : ''})...`,
              );
              const batchModelConfig =
                deps.getModelConfig !== undefined ? await deps.getModelConfig() : undefined;
              const batchExtraction = await extractBatchWithFallback({
                client: deps.geminiClient,
                bank: file.bank,
                fileName: file.fileName,
                inferredAccountType: prepared.metadata.accountType,
                inferredCurrency: prepared.metadata.currency,
                batch,
                timeoutMs: deps.geminiTimeoutMs,
                pdfInlineBase64,
                modelConfig: batchModelConfig,
              });
              console.info(
                `[sync-worker] Lot ${batch.batchIndex + 1}/${prepared.batches.length} extrait via ${batchExtraction.modelUsed} (${batchExtraction.extraction.transactions.length} op.).`,
              );

              const batchRecord: CheckpointBatchRecord = {
                batchIndex: batch.batchIndex,
                pageStart: batch.pageStart,
                pageEnd: batch.pageEnd,
                extraction: batchExtraction.extraction,
              };

              batchMap.set(batch.batchIndex, batchRecord);
              await deps.checkpointStore.savePartialBatch({
                checkpointId: checkpoint.checkpointId,
                totalPages: prepared.totalPages,
                totalBatches: prepared.batches.length,
                batchRecord,
              });
            }

            statementToCommit = mergeBatchExtractions([...batchMap.values()]);
            parsedTotalPages = prepared.totalPages;
          }

          const coherenceWarnings = checkStatementBalanceCoherence(statementToCommit);
          for (const warn of coherenceWarnings) {
            console.warn(
              `[sync-worker] Écart de cohérence comptable détecté sur ${file.fileName} (${warn.externalRefMasked} ${warn.currency}) : ouverture=${warn.openingBalanceCents} + ops=${warn.transactionsSumCents} != clôture=${warn.closingBalanceCents} (delta=${warn.deltaCents} cts).`,
            );
          }
          const payloadHash = computeStatementPayloadHash(statementToCommit);

          await deps.checkpointStore.markFileParsed({
            checkpointId: checkpoint.checkpointId,
            totalPages: parsedTotalPages,
            statement: statementToCommit,
            payloadHash,
          });
        }

        let resolvedAccountByKey: ReadonlyMap<string, ResolvedAccountRef> | undefined;
        let rejectedAccountKeys: readonly string[] | undefined;

        if (deps.checkpointStore.prepareOrPauseAccounts !== undefined) {
          const prep = await deps.checkpointStore.prepareOrPauseAccounts({
            checkpointId: checkpoint.checkpointId,
            driveFileRecordId: checkpoint.driveFileRecordId,
            runId,
            bank: file.bank,
            statement: statementToCommit,
          });
          if (prep.kind === 'awaiting_approval') {
            console.info(
              `[sync-worker] En attente validation compte(s) pour ${file.fileName} (${prep.pendingCount} en attente).`,
            );
            fileResults.push({
              driveFileId: file.driveFileId,
              fileName: file.fileName,
              status: 'skipped',
              insertedTxCount: 0,
              dedupSkippedTxCount: 0,
              errorCode: null,
              errorMessage: null,
            });
            continue;
          }
          if (prep.kind === 'all_rejected_skip') {
            filesSkippedUnchanged += 1;
            fileResults.push({
              driveFileId: file.driveFileId,
              fileName: file.fileName,
              status: 'skipped',
              insertedTxCount: 0,
              dedupSkippedTxCount: 0,
              errorCode: null,
              errorMessage: null,
            });
            continue;
          }
          resolvedAccountByKey = prep.resolvedAccountByKey;
          rejectedAccountKeys = prep.rejectedAccountKeys;
        }

        const fxByTxIndex = await resolveTransactionsFx(
          statementToCommit,
          deps.fxRateService,
          rejectedAccountKeys,
        );

        commitOutcome = await deps.checkpointStore.commitParsedStatement({
          checkpointId: checkpoint.checkpointId,
          driveFileRecordId: checkpoint.driveFileRecordId,
          bank: file.bank,
          statement: statementToCommit,
          fxByTxIndex,
          resolvedAccountByKey,
          rejectedAccountKeys,
        });

        filesCommitted += 1;
        console.info(
          `[sync-worker] Fichier importé (${file.fileName}): ${commitOutcome.insertedTxCount} ajoutée(s), ${commitOutcome.dedupSkippedTxCount} doublon(s) ignoré(s).`,
        );
      } catch (err) {
        const mapped = mapUnknownToCheckpointError(err);
        console.error(
          `[sync-worker] Échec fichier ${file.fileName} (${mapped.code}): ${mapped.message}`,
        );
        await deps.checkpointStore.markFileFailed({
          checkpointId: checkpoint.checkpointId,
          runId,
          errorCode: mapped.code,
          errorMessage: mapped.message,
        });
        filesFailed += 1;
        fileResults.push({
          driveFileId: file.driveFileId,
          fileName: file.fileName,
          status: 'failed',
          insertedTxCount: 0,
          dedupSkippedTxCount: 0,
          errorCode: mapped.code,
          errorMessage: mapped.message,
        });
      }

      if (commitOutcome !== null) {
        const archiveOutcome = await attemptDriveArchive({
          file,
          driveFileRecordId: checkpoint.driveFileRecordId,
        });
        fileResults.push({
          driveFileId: file.driveFileId,
          fileName: file.fileName,
          status: 'committed',
          insertedTxCount: commitOutcome.insertedTxCount,
          dedupSkippedTxCount: commitOutcome.dedupSkippedTxCount,
          errorCode: null,
          errorMessage: null,
          archiveStatus: archiveOutcome.archiveStatus,
          archiveErrorMessage: archiveOutcome.archiveErrorMessage,
        });
      }
    }

    let runStatus: Exclude<SyncRunStatus, 'running'>;
    if (filesFailed === 0) {
      runStatus = 'completed';
    } else if (filesCommitted > 0 || filesSkippedUnchanged > 0) {
      runStatus = 'partial_error';
    } else {
      runStatus = 'failed';
    }

    const errorSummary =
      filesFailed > 0
        ? `${filesFailed} fichier(s) PDF en échec lors de la synchronisation.`
        : null;

    await deps.checkpointStore.finalizeRun({
      runId,
      status: runStatus,
      totalFilesDiscovered,
      filesSkippedUnchanged,
      filesCommitted,
      filesFailed,
      errorSummary,
    });
    console.info(
      `[sync-worker] Run ${runId} terminé (${runStatus}): ${filesCommitted} importé(s), ${filesSkippedUnchanged} inchangé(s), ${filesFailed} en échec.`,
    );

    return {
      runId,
      status: runStatus,
      totalFilesDiscovered,
      filesSkippedUnchanged,
      filesCommitted,
      filesFailed,
      fileResults,
    };
  } catch (err) {
    const rawMessage = err instanceof Error ? err.message : String(err);
    const errorSummary = rawMessage.trim().slice(0, 500) || 'Erreur interne lors de la synchronisation Drive/Gemini.';
    console.error(`[sync-worker] Run ${runId} en échec global: ${errorSummary}`);
    try {
      await deps.checkpointStore.finalizeRun({
        runId,
        status: 'failed',
        totalFilesDiscovered,
        filesSkippedUnchanged,
        filesCommitted,
        filesFailed,
        errorSummary,
      });
    } catch (finalizeErr) {
      console.error('[sync-worker] Impossible de finaliser le run en échec:', finalizeErr);
    }

    return {
      runId,
      status: 'failed',
      totalFilesDiscovered,
      filesSkippedUnchanged,
      filesCommitted,
      filesFailed,
      fileResults,
    };
  }
}

// ============================================================================
// Internal HTTP Server (createWorkerApp) & Graceful Shutdown Entrypoint
// ============================================================================

export type {
  AiCategorizationRunResult,
  CancelAiBackfillResult,
  TriggerAiBackfillResult,
} from './ai-categorizer.js';
export type {
  AiMonthlyBriefRequest,
  GenerateWorkerMonthlyBriefResult,
} from './ai-monthly-brief.js';
export type {
  EvaluateTransferPairsWorkerResult,
  TransferPairDecisionItem,
} from './ai-transfer-decisions.js';

const InternalRunRequestSchema = z
  .object({
    run_id: z.string().uuid().optional(),
    drive_file_id: z.string().trim().min(1).max(128).optional(),
  })
  .strict();

const InternalAiBackfillRequestSchema = z.object({
  run_id: z.string().uuid().optional(),
  runId: z.string().uuid().optional(),
  limit: z.number().int().min(1).max(10_000).optional(),
  trigger_source: AiTriggerSourceSchema.optional(),
  triggerSource: AiTriggerSourceSchema.optional(),
});

const InternalAiCancelRequestSchema = z.object({
  run_id: z.string().uuid().optional(),
  runId: z.string().uuid().optional(),
});

export type TriggerWorkerRunResult =
  | { readonly ok: true; readonly runId: string; readonly acceptedAt: string }
  | { readonly ok: false; readonly reason: 'already_running'; readonly activeRunId: string }
  | { readonly ok: false; readonly reason: 'upstream_error'; readonly message: string };

const InternalGeminiKeyTestRequestSchema = z.object({
  api_key: z.string().trim().min(1).max(256).optional(),
});

export interface DynamicGeminiApiKeyProvider {
  getApiKey(): Promise<string>;
  getSource(): Promise<'database' | 'env'>;
  invalidateCache(): void;
}

export function createDynamicGeminiApiKeyProvider(options: {
  readonly databaseUrl: string;
  readonly internalWorkerToken: string;
  readonly encryptionKey?: string | undefined;
  readonly fallbackEnvKey: string;
  readonly httpDb?: NeonHttpDatabase<typeof workerSchema> | undefined;
  readonly nowMs?: (() => number) | undefined;
}): DynamicGeminiApiKeyProvider {
  const validatedUrl = NeonDatabaseUrlSchema.parse(options.databaseUrl);
  const httpDb = options.httpDb ?? drizzleHttp(neon(validatedUrl), { schema: workerSchema });
  const decryptionSecret = options.encryptionKey?.trim() || options.internalWorkerToken;
  const getNowMs = options.nowMs ?? (() => Date.now());

  let cached: { readonly apiKey: string; readonly source: 'database' | 'env'; readonly expiresAtMs: number } | null =
    null;

  const refresh = async (): Promise<{ readonly apiKey: string; readonly source: 'database' | 'env' }> => {
    const nowMs = getNowMs();
    if (cached !== null && nowMs < cached.expiresAtMs) {
      return { apiKey: cached.apiKey, source: cached.source };
    }

    try {
      const rows = await httpDb
        .select({ encryptedValue: appSecretsTable.encryptedValue })
        .from(appSecretsTable)
        .where(eq(appSecretsTable.key, GEMINI_APP_SECRET_KEY))
        .limit(1);

      const encrypted = rows[0]?.encryptedValue;
      if (encrypted !== undefined && encrypted.trim().length > 0) {
        let decryptedRaw: string;
        try {
          decryptedRaw = decryptSecret(encrypted, decryptionSecret, { aad: GEMINI_APP_SECRET_KEY });
        } catch (primaryErr) {
          if (decryptionSecret !== options.internalWorkerToken) {
            decryptedRaw = decryptSecret(encrypted, options.internalWorkerToken, {
              aad: GEMINI_APP_SECRET_KEY,
            });
          } else {
            throw primaryErr;
          }
        }
        const decrypted = decryptedRaw.trim();
        if (decrypted.length > 0) {
          cached = {
            apiKey: decrypted,
            source: 'database',
            expiresAtMs: nowMs + GEMINI_KEY_CACHE_TTL_MS,
          };
          return { apiKey: decrypted, source: 'database' };
        }
      }
    } catch (err) {
      console.warn(
        '[sync-worker] Lecture clé Gemini en base indisponible, repli variable serveur:',
        err instanceof Error ? err.message : String(err),
      );
    }

    const fallback = options.fallbackEnvKey.trim();
    cached = {
      apiKey: fallback,
      source: 'env',
      expiresAtMs: nowMs + GEMINI_KEY_CACHE_TTL_MS,
    };
    return { apiKey: fallback, source: 'env' };
  };

  return {
    async getApiKey(): Promise<string> {
      const resolved = await refresh();
      return resolved.apiKey;
    },
    async getSource(): Promise<'database' | 'env'> {
      const resolved = await refresh();
      return resolved.source;
    },
    invalidateCache(): void {
      cached = null;
    },
  };
}

const GEMINI_CONFIG_CACHE_TTL_MS = 10_000;

export interface ResolvedGeminiModelConfig extends GeminiModelExecutionConfig {
  readonly source: GeminiModelSettingsSource;
}

export interface DynamicGeminiConfigProvider {
  getModelConfig(): Promise<ResolvedGeminiModelConfig>;
  invalidateCache(): void;
}

export function createDynamicGeminiConfigProvider(options: {
  readonly databaseUrl: string;
  readonly httpDb?: NeonHttpDatabase<typeof workerSchema> | undefined;
  readonly nowMs?: (() => number) | undefined;
}): DynamicGeminiConfigProvider {
  const validatedUrl = NeonDatabaseUrlSchema.parse(options.databaseUrl);
  const httpDb = options.httpDb ?? drizzleHttp(neon(validatedUrl), { schema: workerSchema });
  const getNowMs = options.nowMs ?? (() => Date.now());

  let cached: (ResolvedGeminiModelConfig & { readonly expiresAtMs: number }) | null = null;
  let cacheGeneration = 0;

  const refresh = async (): Promise<ResolvedGeminiModelConfig> => {
    const nowMs = getNowMs();
    if (cached !== null && nowMs < cached.expiresAtMs) {
      return {
        model: cached.model,
        thinkingLevel: cached.thinkingLevel,
        source: cached.source,
      };
    }

    const reqGeneration = cacheGeneration;
    const fallback: ResolvedGeminiModelConfig = {
      model: DEFAULT_GEMINI_4_MODEL,
      thinkingLevel: DEFAULT_GEMINI_THINKING_LEVEL,
      source: 'default',
    };

    try {
      const rows = await httpDb
        .select({ valueJson: appSettingsTable.valueJson })
        .from(appSettingsTable)
        .where(eq(appSettingsTable.key, GEMINI_MODEL_SETTING_KEY))
        .limit(1);

      const rawValue = rows[0]?.valueJson;
      if (rawValue !== undefined) {
        const parsed = parseStoredGeminiModelSettings(rawValue);
        if (parsed.ok) {
          const resolved: ResolvedGeminiModelConfig = {
            model: parsed.value.model,
            thinkingLevel: parsed.value.thinking_level,
            source: 'database',
          };
          if (reqGeneration === cacheGeneration) {
            cached = { ...resolved, expiresAtMs: getNowMs() + GEMINI_CONFIG_CACHE_TTL_MS };
          }
          return resolved;
        }
        console.warn(
          '[sync-worker] Configuration modèle Gemini invalide en base, repli par défaut:',
          parsed.reason,
        );
      }

      if (reqGeneration === cacheGeneration) {
        cached = { ...fallback, expiresAtMs: getNowMs() + GEMINI_CONFIG_CACHE_TTL_MS };
      }
      return fallback;
    } catch (err) {
      console.warn(
        '[sync-worker] Lecture configuration modèle Gemini en base indisponible, repli par défaut:',
        err instanceof Error ? err.message : String(err),
      );
      return fallback;
    }
  };

  return {
    getModelConfig: refresh,
    invalidateCache(): void {
      cached = null;
      cacheGeneration += 1;
    },
  };
}

export interface WorkerAppDependencies {
  readonly internalWorkerToken: string;
  readonly now?: (() => Date) | undefined;
  readonly getActiveRunId?: (() => string | null) | undefined;
  readonly triggerSync: (input: {
    readonly runId?: string | undefined;
    readonly driveFileId?: string | undefined;
  }) => Promise<TriggerWorkerRunResult>;
  readonly getActiveAiRunId?: (() => string | null) | undefined;
  readonly triggerAiBackfill?:
    | ((input: {
        readonly runId?: string | undefined;
        readonly limit?: number | undefined;
        readonly triggerSource?: AiTriggerSource | undefined;
      }) => Promise<TriggerAiBackfillResult>)
    | undefined;
  readonly cancelAiBackfill?:
    | ((input: { readonly runId?: string | undefined }) => Promise<CancelAiBackfillResult>)
    | undefined;
  readonly generateMonthlyBrief?:
    | ((request: AiMonthlyBriefRequest) => Promise<GenerateWorkerMonthlyBriefResult>)
    | undefined;
  readonly evaluateTransferPairs?:
    | ((pairs: readonly DetectedTransferPair[]) => Promise<EvaluateTransferPairsWorkerResult>)
    | undefined;
  readonly testGeminiKey?:
    | ((apiKey?: string | undefined) => Promise<GeminiKeyTestResult>)
    | undefined;
  readonly reloadGeminiKey?: (() => void) | undefined;
  readonly reloadGeminiModelConfig?: (() => void) | undefined;
  readonly resumeCheckpointCommit?:
    | ((checkpointId: string) => Promise<ResumeCheckpointOutcome>)
    | undefined;
}

function verifyInternalWorkerToken(provided: string, expected: string): boolean {
  if (provided.length === 0 || expected.length === 0) {
    return false;
  }
  const hmacKey = randomBytes(32);
  const providedDigest = createHmac('sha256', hmacKey)
    .update(provided, 'utf8')
    .digest();
  const expectedDigest = createHmac('sha256', hmacKey)
    .update(expected, 'utf8')
    .digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

function extractInternalBearerToken(c: Context): string | null {
  const authHeader = c.req.header('Authorization');
  if (authHeader !== undefined) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    const token = match?.[1]?.trim();
    return token !== undefined && token.length > 0 ? token : null;
  }
  const workerTokenHeader = c.req.header('X-Internal-Worker-Token')?.trim();
  if (workerTokenHeader !== undefined && workerTokenHeader.length > 0) {
    return workerTokenHeader;
  }
  const shortInternalHeader = c.req.header('X-Internal-Token')?.trim();
  return shortInternalHeader !== undefined && shortInternalHeader.length > 0
    ? shortInternalHeader
    : null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAuthorizedInternalRequest(c: Context, expectedToken: string): boolean {
  const providedToken = extractInternalBearerToken(c);
  return providedToken !== null && verifyInternalWorkerToken(providedToken, expectedToken);
}

export function createWorkerApp(deps: WorkerAppDependencies): Hono {
  const app = new Hono();
  const getNow = deps.now ?? (() => new Date());

  app.get('/healthz', (c) => {
    return c.json({ status: 'ok' as const, service: 'sync-worker' as const }, 200);
  });

  app.get('/internal/runs/active', (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    return c.json(
      {
        active_run_id: deps.getActiveRunId?.() ?? null,
      },
      200,
    );
  });

  app.post('/internal/runs', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const rawText = await c.req.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return c.json(
          {
            error: {
              code: 'BAD_REQUEST' as const,
              message: 'Corps JSON malformé.',
            },
          },
          400,
        );
      }
    }

    if (isPlainRecord(parsedJson)) {
      const folderCandidate =
        typeof parsedJson['folder_id'] === 'string'
          ? parsedJson['folder_id']
          : typeof parsedJson['drive_folder_id'] === 'string'
            ? parsedJson['drive_folder_id']
            : undefined;

      if (folderCandidate !== undefined && !isAllowedDriveFolderId(folderCandidate)) {
        return c.json(
          {
            error: {
              code: 'INVALID_DRIVE_FOLDER_SCOPE' as const,
              message:
                'Périmètre Google Drive interdit : seuls les 2 dossiers configurés sont autorisés.',
              details: { folder_id: folderCandidate },
            },
          },
          403,
        );
      }
    }

    const validated = InternalRunRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR' as const,
            message: 'Paramètres de lancement sync-worker invalides.',
            details: {
              issues: validated.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          },
        },
        422,
      );
    }

    const result = await deps.triggerSync({
      runId: validated.data.run_id,
      driveFileId: validated.data.drive_file_id,
    });

    if (result.ok) {
      return c.json(
        {
          run_id: result.runId,
          status: 'running' as const,
          allowed_folders: ALLOWED_DRIVE_FOLDER_ENTRIES.map((e) => ({
            folder_id: e.folderId,
            bank: e.bank,
          })),
          accepted_at: result.acceptedAt ?? getNow().toISOString(),
        },
        202,
      );
    }

    switch (result.reason) {
      case 'already_running':
        return c.json(
          {
            error: {
              code: 'SYNC_ALREADY_RUNNING' as const,
              message: 'Une ingestion PDF est déjà en cours dans le sync-worker.',
              details: { active_run_id: result.activeRunId },
            },
          },
          409,
        );
      case 'upstream_error':
        return c.json(
          {
            error: {
              code: 'UPSTREAM_DRIVE_ERROR' as const,
              message: result.message,
            },
          },
          502,
        );
      default:
        return assertNever(result);
    }
  });

  app.get('/internal/ai/categorize/active', (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    return c.json(
      {
        active_run_id: deps.getActiveAiRunId?.() ?? null,
      },
      200,
    );
  });

  app.post('/internal/ai/categorize/backfill', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const rawText = await c.req.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return c.json(
          {
            error: {
              code: 'BAD_REQUEST' as const,
              message: 'Corps JSON malformé.',
            },
          },
          400,
        );
      }
    }

    const validated = InternalAiBackfillRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR' as const,
            message: 'Paramètres de lancement de catégorisation IA invalides.',
            details: {
              issues: validated.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          },
        },
        422,
      );
    }

    if (deps.triggerAiBackfill === undefined) {
      return c.json(
        {
          error: {
            code: 'AI_WORKER_UNAVAILABLE' as const,
            message: 'Le moteur de catégorisation IA n’est pas activé sur ce sync-worker.',
          },
        },
        502,
      );
    }

    const result = await deps.triggerAiBackfill({
      runId: validated.data.run_id ?? validated.data.runId,
      limit: validated.data.limit,
      triggerSource: validated.data.trigger_source ?? validated.data.triggerSource,
    });

    if (result.ok) {
      return c.json(
        {
          run_id: result.runId,
          status: 'running' as const,
          accepted_at: result.acceptedAt ?? getNow().toISOString(),
        },
        202,
      );
    }

    switch (result.reason) {
      case 'already_running':
        return c.json(
          {
            error: {
              code: 'AI_BACKFILL_ALREADY_RUNNING' as const,
              message: 'Une catégorisation IA est déjà en cours dans le sync-worker.',
              details: { active_run_id: result.activeRunId },
            },
          },
          409,
        );
      case 'upstream_error':
        return c.json(
          {
            error: {
              code: 'AI_WORKER_UNAVAILABLE' as const,
              message: result.message,
            },
          },
          502,
        );
      default:
        return assertNever(result);
    }
  });

  app.post('/internal/ai/categorize/cancel', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const rawText = await c.req.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return c.json(
          {
            error: {
              code: 'BAD_REQUEST' as const,
              message: 'Corps JSON malformé.',
            },
          },
          400,
        );
      }
    }

    const validated = InternalAiCancelRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR' as const,
            message: 'Paramètres d’annulation de catégorisation IA invalides.',
            details: {
              issues: validated.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          },
        },
        422,
      );
    }

    if (deps.cancelAiBackfill === undefined) {
      return c.json(
        {
          error: {
            code: 'AI_BACKFILL_NOT_RUNNING' as const,
            message: 'Aucune catégorisation IA en cours.',
          },
        },
        409,
      );
    }

    const result = await deps.cancelAiBackfill({
      runId: validated.data.run_id ?? validated.data.runId,
    });

    if (result.ok) {
      return c.json(
        {
          run_id: result.runId,
          status: result.status,
          cancelled_at: result.cancelledAt ?? getNow().toISOString(),
        },
        200,
      );
    }

    return c.json(
      {
        error: {
          code: 'AI_BACKFILL_NOT_RUNNING' as const,
          message: result.message,
        },
      },
      409,
    );
  });

  app.post('/internal/ai/monthly-brief', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const rawText = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = rawText.trim().length > 0 ? JSON.parse(rawText) : null;
    } catch {
      return c.json(
        {
          error: {
            code: 'BAD_REQUEST' as const,
            message: 'Corps JSON malformé.',
          },
        },
        400,
      );
    }

    const validated = AiMonthlyBriefRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR' as const,
            message: 'Agrégats anonymisés du bilan IA mensuel invalides.',
            details: {
              issues: validated.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          },
        },
        422,
      );
    }

    if (deps.generateMonthlyBrief === undefined) {
      return c.json(
        {
          error: {
            code: 'AI_WORKER_UNAVAILABLE' as const,
            message: 'Le générateur de bilan IA mensuel n’est pas activé sur ce sync-worker.',
          },
        },
        502,
      );
    }

    const result = await deps.generateMonthlyBrief(validated.data);
    if (result.ok) {
      return c.json(
        {
          summary: result.summary,
          model_used: result.modelUsed,
        },
        200,
      );
    }

    return c.json(
      {
        error: {
          code: 'UPSTREAM_GEMINI_ERROR' as const,
          message: result.message,
        },
      },
      502,
    );
  });

  app.post('/internal/ai/transfer-decisions', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const rawText = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = rawText.trim().length > 0 ? JSON.parse(rawText) : null;
    } catch {
      return c.json(
        {
          error: {
            code: 'BAD_REQUEST' as const,
            message: 'Corps JSON malformé.',
          },
        },
        400,
      );
    }

    const validated = WorkerTransferDecisionRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR' as const,
            message: 'Paires de virements à évaluer invalides.',
            details: {
              issues: validated.error.issues.map((issue) => ({
                path: issue.path.join('.'),
                message: issue.message,
              })),
            },
          },
        },
        422,
      );
    }

    if (deps.evaluateTransferPairs === undefined) {
      return c.json(
        {
          error: {
            code: 'AI_WORKER_UNAVAILABLE' as const,
            message: 'L’évaluation IA des virements n’est pas activée sur ce sync-worker.',
          },
        },
        502,
      );
    }

    const result = await deps.evaluateTransferPairs(validated.data.pairs);
    if (result.ok) {
      return c.json({ decisions: result.decisions }, 200);
    }

    return c.json(
      {
        error: {
          code: 'UPSTREAM_GEMINI_ERROR' as const,
          message: result.message,
        },
      },
      502,
    );
  });

  app.post('/internal/settings/gemini-key/test', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const rawText = await c.req.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        return c.json(
          {
            error: {
              code: 'BAD_REQUEST' as const,
              message: 'Corps JSON malformé.',
            },
          },
          400,
        );
      }
    }

    const validated = InternalGeminiKeyTestRequestSchema.safeParse(parsedJson);
    if (!validated.success) {
      return c.json(
        {
          error: {
            code: 'VALIDATION_ERROR' as const,
            message: 'Paramètres de test de clé Gemini invalides.',
          },
        },
        422,
      );
    }

    if (deps.testGeminiKey === undefined) {
      return c.json(
        {
          ok: false,
          status_code: 502,
          message: 'Service de vérification Gemini indisponible sur ce worker.',
        },
        502,
      );
    }

    const testResult = await deps.testGeminiKey(validated.data.api_key);
    return c.json(
      {
        ok: testResult.ok,
        status_code: testResult.statusCode,
        message: testResult.message,
      },
      200,
    );
  });

  app.post('/internal/settings/gemini-key/reload', (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    deps.reloadGeminiKey?.();
    return c.json({ ok: true as const }, 200);
  });

  app.post('/internal/settings/gemini-model/reload', (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    deps.reloadGeminiModelConfig?.();
    return c.json({ ok: true as const }, 200);
  });

  app.post('/internal/checkpoints/:checkpointId/resume-commit', async (c) => {
    if (!isAuthorizedInternalRequest(c, deps.internalWorkerToken)) {
      return c.json(
        {
          error: {
            code: 'UNAUTHORIZED' as const,
            message: 'Jeton interne sync-worker absent ou invalide.',
          },
        },
        401,
      );
    }

    const parsedId = z.string().uuid().safeParse(c.req.param('checkpointId'));
    if (!parsedId.success) {
      return c.json(
        {
          error: {
            code: 'BAD_REQUEST' as const,
            message: 'Identifiant checkpoint invalide.',
          },
        },
        400,
      );
    }

    if (deps.resumeCheckpointCommit === undefined) {
      return c.json(
        {
          error: {
            code: 'AI_WORKER_UNAVAILABLE' as const,
            message: 'Reprise de checkpoint indisponible sur ce worker.',
          },
        },
        502,
      );
    }

    const result = await deps.resumeCheckpointCommit(parsedId.data);
    return c.json(
      {
        ok: true as const,
        status: result.kind,
        inserted_tx_count: result.kind === 'committed' ? result.insertedTxCount : 0,
      },
      200,
    );
  });

  app.notFound((c) => {
    return c.json(
      {
        error: {
          code: 'RESOURCE_NOT_FOUND' as const,
          message: 'Route interne introuvable.',
        },
      },
      404,
    );
  });

  return app;
}

function isMainEntrypoint(importMetaUrl: string, argv1: string | undefined): boolean {
  if (argv1 === undefined || argv1.trim().length === 0) {
    return false;
  }
  return pathToFileURL(argv1).href === importMetaUrl;
}

export function startWorkerRuntime(rawEnv: Readonly<Record<string, string | undefined>> = process.env): {
  close(): Promise<void>;
} {
  const env = parseWorkerEnv(rawEnv);
  const store = new NeonCheckpointStore(env.DATABASE_URL);
  const aiStore = new NeonAiCategorizationStore(env.DATABASE_URL);
  const driveClient = createGoogleDriveClient({
    getAccessToken: createDriveAccessTokenProvider({
      credentialsPath: env.GOOGLE_DRIVE_CREDENTIALS_PATH,
      staticAccessToken: env.GOOGLE_DRIVE_ACCESS_TOKEN,
    }),
  });
  const geminiKeyProvider = createDynamicGeminiApiKeyProvider({
    databaseUrl: env.DATABASE_URL,
    internalWorkerToken: env.INTERNAL_WORKER_TOKEN,
    encryptionKey: env.APP_SECRETS_ENCRYPTION_KEY,
    fallbackEnvKey: env.GEMINI_API_KEY,
    httpDb: store.getHttpDb(),
  });
  const geminiConfigProvider = createDynamicGeminiConfigProvider({
    databaseUrl: env.DATABASE_URL,
    httpDb: store.getHttpDb(),
  });
  const geminiClient = createHttpGeminiClient({
    apiKey: () => geminiKeyProvider.getApiKey(),
  });
  const aiGeminiClient = createHttpGeminiCategorizerClient({
    apiKey: () => geminiKeyProvider.getApiKey(),
  });
  const aiMonthlyBriefClient = createHttpGeminiMonthlyBriefClient({
    apiKey: () => geminiKeyProvider.getApiKey(),
  });
  const fxRateService = createFxRateService({
    store,
    fetchReferenceRate: createEcbReferenceFxFetcher(),
    maxLookbackDays: FX_MAX_LOOKBACK_DAYS,
  });

  const startupReconcilePromise = Promise.all([
    store
      .ensureArchiveSchema()
      .catch((err: unknown) => {
        console.error('[sync-worker] Échec vérification schéma archive drive_files:', err);
      }),
    store
      .reconcileOrphanedRuns('Synchronisation interrompue (redémarrage du service sync-worker).')
      .catch((err: unknown) => {
        console.error('[sync-worker] Échec réconciliation des runs Drive orphelins au démarrage:', err);
        return 0;
      }),
    aiStore
      .reconcileOrphanedRuns(
        'Catégorisation IA interrompue (redémarrage du service sync-worker).',
      )
      .catch((err: unknown) => {
        console.error('[sync-worker] Échec réconciliation des runs IA orphelins au démarrage:', err);
        return 0;
      }),
  ]).then(([, driveCount, aiCount]) => {
    console.info(
      `[sync-worker] v${CLAIRFLUX_BUILD_VERSION} prêt sur le port ${env.PORT} (${driveCount} run(s) Drive et ${aiCount} run(s) IA orphelin(s) réconcilié(s)).`,
    );
    return driveCount + aiCount;
  });

  let activeRunId: string | null = null;
  let activePromise: Promise<SyncRunResult> | null = null;

  let activeAiRunId: string | null = null;
  let activeAiCancelRequested = false;
  let activeAiPromise: Promise<AiCategorizationRunResult> | null = null;

  const triggerAiBackfill = async (input: {
    readonly runId?: string | undefined;
    readonly limit?: number | undefined;
    readonly triggerSource?: AiTriggerSource | undefined;
  }): Promise<TriggerAiBackfillResult> => {
    await startupReconcilePromise;

    if (activeAiRunId !== null) {
      return {
        ok: false,
        reason: 'already_running',
        activeRunId: activeAiRunId,
      };
    }

    const triggerSource: AiTriggerSource = input.triggerSource ?? 'manual_backfill';
    const runId = input.runId ?? randomUUID();

    try {
      await aiStore.ensureRun({
        runId,
        triggerSource,
        totalCandidates: 0,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        reason: 'upstream_error',
        message: `Impossible d’initialiser le run de catégorisation IA : ${message}`,
      };
    }

    activeAiRunId = runId;
    activeAiCancelRequested = false;

    const promise = runAiCategorizationBackfill(
      {
        store: aiStore,
        geminiClient: aiGeminiClient,
        isCancelRequested: () => activeAiCancelRequested,
        getModelConfig: () => geminiConfigProvider.getModelConfig(),
      },
      {
        runId,
        limit: input.limit,
        triggerSource,
      },
    ).finally(() => {
      activeAiRunId = null;
      activeAiCancelRequested = false;
      activeAiPromise = null;
    });

    activeAiPromise = promise;
    void promise.catch((err: unknown) => {
      console.error(`[sync-worker] Erreur fatale sur le run IA ${runId}:`, err);
    });

    return {
      ok: true,
      runId,
      acceptedAt: new Date().toISOString(),
    };
  };

  const cancelAiBackfill = async (input: {
    readonly runId?: string | undefined;
  }): Promise<CancelAiBackfillResult> => {
    if (
      activeAiRunId === null ||
      (input.runId !== undefined && input.runId !== activeAiRunId)
    ) {
      return {
        ok: false,
        reason: 'not_running',
        message: 'Aucune catégorisation IA en cours.',
      };
    }

    activeAiCancelRequested = true;
    return {
      ok: true,
      runId: activeAiRunId,
      status: 'cancelling',
      cancelledAt: new Date().toISOString(),
    };
  };

  const app = createWorkerApp({
    internalWorkerToken: env.INTERNAL_WORKER_TOKEN,
    getActiveRunId: () => activeRunId,
    getActiveAiRunId: () => activeAiRunId,
    triggerAiBackfill,
    cancelAiBackfill,
    async generateMonthlyBrief(request): Promise<GenerateWorkerMonthlyBriefResult> {
      try {
        const modelConfig = await geminiConfigProvider.getModelConfig();
        const generated = await generateAiMonthlyBrief({
          request,
          client: aiMonthlyBriefClient,
          modelConfig,
        });
        return {
          ok: true,
          summary: generated.summary,
          modelUsed: generated.model_used,
        };
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Erreur interne lors de la génération du bilan IA mensuel.';
        console.error('[sync-worker] Échec génération bilan IA mensuel:', message);
        return {
          ok: false,
          reason: 'upstream_error',
          message,
        };
      }
    },
    async evaluateTransferPairs(pairs): Promise<EvaluateTransferPairsWorkerResult> {
      try {
        return await evaluateTransferPairsWithGeminiDecisions({
          pairs,
          apiKey: () => geminiKeyProvider.getApiKey(),
        });
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Erreur interne lors de l’évaluation IA des virements.';
        console.error('[sync-worker] Échec évaluation IA virements:', message);
        return {
          ok: false,
          message,
        };
      }
    },
    async testGeminiKey(apiKey): Promise<GeminiKeyTestResult> {
      const candidate =
        apiKey !== undefined && apiKey.trim().length > 0
          ? apiKey.trim()
          : await geminiKeyProvider.getApiKey();
      return testGeminiApiKey(candidate);
    },
    reloadGeminiKey(): void {
      geminiKeyProvider.invalidateCache();
    },
    reloadGeminiModelConfig(): void {
      geminiConfigProvider.invalidateCache();
    },
    async resumeCheckpointCommit(checkpointId): Promise<ResumeCheckpointOutcome> {
      await startupReconcilePromise;
      const result = await store.resumeCheckpointAfterApproval({
        checkpointId,
        fxRateService,
      });

      if (result.kind === 'committed') {
        try {
          const archived = await driveClient.archivePdfFile({
            driveFileId: result.driveFileId,
            driveFolderId: result.driveFolderId,
            fileName: result.fileName,
            md5Checksum: result.md5Checksum,
          });
          await store.markFileArchived({
            driveFileRecordId: result.driveFileRecordId,
            archivesFolderId: archived.archivesFolderId,
            archivedFileName: archived.archivedFileName,
          });
        } catch (archiveErr: unknown) {
          const message =
            archiveErr instanceof Error
              ? archiveErr.message
              : 'Archivage Google Drive impossible après validation de compte.';
          await store
            .markFileArchiveFailed({
              driveFileRecordId: result.driveFileRecordId,
              message,
            })
            .catch(() => undefined);
        }

        if (result.insertedTxCount > 0 && activeAiRunId === null) {
          void aiStore
            .countEligibleCandidates()
            .then((eligibleCount) => {
              if (eligibleCount > 0 && activeAiRunId === null) {
                return triggerAiBackfill({ triggerSource: 'post_pdf_sync' });
              }
              return undefined;
            })
            .catch(() => undefined);
        }
      }

      return result;
    },
    async triggerSync(input): Promise<TriggerWorkerRunResult> {
      await startupReconcilePromise;

      if (activeRunId !== null) {
        return {
          ok: false,
          reason: 'already_running',
          activeRunId,
        };
      }

      const runId = input.runId ?? randomUUID();
      await store.ensureRun(runId);
      activeRunId = runId;

      const promise = runIngestionPipeline(
        {
          driveClient,
          geminiClient,
          checkpointStore: store,
          fxRateService,
          allowRawPdfOcr: rawEnv['ALLOW_RAW_PDF_GEMINI_OCR'] === 'true',
          getModelConfig: () => geminiConfigProvider.getModelConfig(),
        },
        {
          runId,
          targetDriveFileId: input.driveFileId,
        },
      )
        .then((syncResult) => {
          const totalInsertedTx = syncResult.fileResults.reduce(
            (acc, fileRes) => acc + fileRes.insertedTxCount,
            0,
          );
          if (totalInsertedTx > 0 && activeAiRunId === null) {
            void aiStore
              .countEligibleCandidates()
              .then((eligibleCount) => {
                if (eligibleCount > 0 && activeAiRunId === null) {
                  return triggerAiBackfill({ triggerSource: 'post_pdf_sync' });
                }
                return undefined;
              })
              .catch((aiErr: unknown) => {
                console.error(
                  '[sync-worker] Échec non-bloquant du passage IA post-PDF:',
                  aiErr,
                );
              });
          }
          return syncResult;
        })
        .finally(() => {
          activeRunId = null;
          activePromise = null;
        });

      activePromise = promise;
      void promise.catch((err: unknown) => {
        console.error(`[sync-worker] Erreur fatale sur le run ${runId}:`, err);
      });

      return {
        ok: true,
        runId,
        acceptedAt: new Date().toISOString(),
      };
    },
  });

  const server = serve({
    fetch: app.fetch,
    port: env.PORT,
  });

  let shuttingDown = false;
  const close = async (): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    activeAiCancelRequested = true;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (activePromise !== null) {
      await activePromise.catch(() => undefined);
    }
    if (activeAiPromise !== null) {
      await activeAiPromise.catch(() => undefined);
    }
    await Promise.all([store.close(), aiStore.close()]);
  };

  const handleSignal = (signal: NodeJS.Signals): void => {
    console.info(`[sync-worker] Signal ${signal} reçu, arrêt gracieux...`);
    void close().finally(() => {
      process.exit(0);
    });
  };

  process.once('SIGTERM', handleSignal);
  process.once('SIGINT', handleSignal);
  process.on('uncaughtException', (err: Error) => {
    console.error('[sync-worker] uncaughtException fatale, arrêt pour redémarrage propre:', err);
    void close().finally(() => {
      process.exit(1);
    });
  });
  process.on('unhandledRejection', (reason: unknown) => {
    console.error('[sync-worker] unhandledRejection détectée:', reason);
  });

  return { close };
}

if (isMainEntrypoint(import.meta.url, process.argv[1])) {
  startWorkerRuntime(process.env);
}
