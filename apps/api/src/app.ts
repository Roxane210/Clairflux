import { createHmac, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { compress } from 'hono/compress';
import { cors } from 'hono/cors';
import type { SyncRevision } from '@clairflux/shared';
import type { LoginRateLimiter } from './auth/rate-limit.js';
import {
  SESSION_COOKIE_NAME,
  normalizeOrigin,
  registerAuthRoutes,
} from './routes/auth-routes.js';
import {
  AccountsQuerySchema,
  ClientKindSchema,
  DeltaSyncQuerySchema,
  EXCLUSIVE_DRIVE_FOLDERS,
  SessionTokenPayloadSchema,
  errorResponse,
  resolveRequestId,
  type AcceptAiRuleSuggestionOutcome,
  type AcceptAiRuleSuggestionResult,
  type AccountsFilter,
  type AccountsListResult,
  type AccountsRepository,
  type AiBackfillCancelResult,
  type AiBackfillDispatchResult,
  type AiBackfillDispatcher,
  type AiCategorizationRepository,
  type AiMonthlyBriefAggregatesInput,
  type AiMonthlyBriefDispatchResult,
  type AiMonthlyBriefDispatcher,
  type AiReviewQueueResult,
  type AiRuleSuggestionsListResult,
  type AiStatusResult,
  type AllowedDriveFolderDescriptor,
  type AnalyticsMonarchRepository,
  type AnalyticsOverviewQuery,
  type AnalyticsOverviewResponse,
  type AnalyticsRepository,
  type AppEnv,
  type BalanceAnchorsListResult,
  type BalanceAnchorsRepository,
  type BudgetConfigDeleteResult,
  type BudgetConfigMutationResult,
  type BudgetDeleteResult,
  type BudgetItem,
  type BudgetMonarchRepository,
  type BudgetOverrideMutationResult,
  type BudgetPlanView,
  type BudgetUpsertResult,
  type BudgetYearPlanApiResult,
  type BudgetsListResult,
  type BudgetsRepository,
  type DeleteBudgetConfigOutcome,
  type DeleteRecurringSeriesOutcome,
  type DeleteRecurringSeriesResult,
  type GenerateAiMonthlyBriefOutcome,
  type GetAiMonthlyBriefResult,
  type CreateRecurringSeriesOutcome,
  type DeleteBalanceAnchorOutcome,
  type RecurringSeriesMutationResult,
  type ResolveTransferPairOutcome,
  type TransferDecisionDispatchResult,
  type TransferDecisionDispatcher,
  type TransferDecisionItem,
  type TransferReconciliationRepository,
  type UnmarkTransferGroupOutcome,
  type UpdateRecurringSeriesOutcome,
  type UpsertBalanceAnchorOutcome,
  type UpsertBudgetConfigOutcome,
  type UpsertBudgetOverrideOutcome,
  type CategoriesListResult,
  type CategoriesRepository,
  type CategoryDeleteResult,
  type CategoryMergeResult,
  type CategoryMutationResult,
  type CategoryView,
  type ClientKind,
  type CreateCategoryInput,
  type CreateCategoryOutcome,
  type CreateRuleInput,
  type DeleteCategoryInput,
  type DeleteCategoryOutcome,
  type DeleteRuleOutcome,
  type DeleteRuleResult,
  type DeltaMutationRepository,
  type DeltaSyncQuery,
  type DismissAiRuleSuggestionOutcome,
  type DismissAiRuleSuggestionResult,
  type DriveSyncRunStarted,
  type DriveSyncService,
  type HealthRepository,
  type MergeCategoryInput,
  type MergeCategoryOutcome,
  type OutboxMutation,
  type OutboxMutationOutcome,
  type PatchTransactionResult,
  type PostSyncDeltaResponse,
  type PutBudgetInput,
  type ReapplyRulesResult,
  type ReorderRuleItem,
  type ReorderRulesResult,
  type ResolveAiReviewBatchResult,
  type ResolveAiReviewOutcome,
  type RetroactiveStats,
  type RuleMutationResult,
  type RuleView,
  type RulesListResult,
  type RulesRepository,
  type SessionRepository,
  type SessionTokenPayload,
  type SettingsService,
  type SyncDeltaRepository,
  type TransactionDetail,
  type TransactionPatchInput,
  type TransactionsFilter,
  type TransactionsListResult,
  type TransactionsRepository,
  type TriggerDriveSyncResult,
  type UpdateCategoryInput,
  type UpdateCategoryOutcome,
  type UpdateRuleInput,
  type UpdateRuleResult,
} from './routes/contracts.js';
import { registerDomainRoutes } from './routes/register-routes.js';

export {
  AccountsQuerySchema,
  ClientKindSchema,
  DeltaSyncQuerySchema,
  EXCLUSIVE_DRIVE_FOLDERS,
  SessionTokenPayloadSchema,
};

export type {
  AcceptAiRuleSuggestionOutcome,
  AcceptAiRuleSuggestionResult,
  AccountsFilter,
  AccountsListResult,
  AccountsRepository,
  AiBackfillCancelResult,
  AiBackfillDispatchResult,
  AiBackfillDispatcher,
  AiCategorizationRepository,
  AiMonthlyBriefAggregatesInput,
  AiMonthlyBriefDispatchResult,
  AiMonthlyBriefDispatcher,
  AiReviewQueueResult,
  AiRuleSuggestionsListResult,
  AiStatusResult,
  AllowedDriveFolderDescriptor,
  AnalyticsMonarchRepository,
  AnalyticsOverviewQuery,
  AnalyticsOverviewResponse,
  AnalyticsRepository,
  AppEnv,
  BalanceAnchorsListResult,
  BalanceAnchorsRepository,
  BudgetConfigDeleteResult,
  BudgetConfigMutationResult,
  BudgetDeleteResult,
  BudgetItem,
  BudgetMonarchRepository,
  BudgetOverrideMutationResult,
  BudgetPlanView,
  BudgetUpsertResult,
  BudgetYearPlanApiResult,
  BudgetsListResult,
  BudgetsRepository,
  CreateRecurringSeriesOutcome,
  DeleteBalanceAnchorOutcome,
  DeleteBudgetConfigOutcome,
  DeleteRecurringSeriesOutcome,
  DeleteRecurringSeriesResult,
  GenerateAiMonthlyBriefOutcome,
  GetAiMonthlyBriefResult,
  RecurringSeriesMutationResult,
  ResolveTransferPairOutcome,
  TransferDecisionDispatchResult,
  TransferDecisionDispatcher,
  TransferDecisionItem,
  TransferReconciliationRepository,
  UnmarkTransferGroupOutcome,
  UpdateRecurringSeriesOutcome,
  UpsertBalanceAnchorOutcome,
  UpsertBudgetConfigOutcome,
  UpsertBudgetOverrideOutcome,
  CategoriesListResult,
  CategoriesRepository,
  CategoryDeleteResult,
  CategoryMergeResult,
  CategoryMutationResult,
  CategoryView,
  ClientKind,
  CreateCategoryInput,
  CreateCategoryOutcome,
  CreateRuleInput,
  DeleteCategoryInput,
  DeleteCategoryOutcome,
  DeleteRuleOutcome,
  DeleteRuleResult,
  DeltaMutationRepository,
  DeltaSyncQuery,
  DismissAiRuleSuggestionOutcome,
  DismissAiRuleSuggestionResult,
  DriveSyncRunStarted,
  DriveSyncService,
  HealthRepository,
  MergeCategoryInput,
  MergeCategoryOutcome,
  OutboxMutation,
  OutboxMutationOutcome,
  PatchTransactionResult,
  PostSyncDeltaResponse,
  PutBudgetInput,
  ReapplyRulesResult,
  ReorderRuleItem,
  ReorderRulesResult,
  ResolveAiReviewBatchResult,
  ResolveAiReviewOutcome,
  RetroactiveStats,
  RuleMutationResult,
  RuleView,
  RulesListResult,
  RulesRepository,
  SessionRepository,
  SessionTokenPayload,
  SyncDeltaRepository,
  TransactionDetail,
  TransactionPatchInput,
  TransactionsFilter,
  TransactionsListResult,
  TransactionsRepository,
  TriggerDriveSyncResult,
  UpdateCategoryInput,
  UpdateCategoryOutcome,
  UpdateRuleInput,
  UpdateRuleResult,
};

// ============================================================================
// Session Token Signing & Verification (HMAC-SHA256)
// ============================================================================

const TOKEN_PREFIX = 'cfx_v1' as const;

export type VerifySessionTokenResult =
  | { readonly ok: true; readonly payload: SessionTokenPayload }
  | { readonly ok: false; readonly reason: 'malformed' | 'invalid_signature' | 'expired' };

function computeTokenSignature(signingInput: string, sessionSecret: string): Buffer {
  return createHmac('sha256', sessionSecret).update(signingInput).digest();
}

export function signSessionToken(
  payload: SessionTokenPayload,
  sessionSecret: string,
): string {
  const validated = SessionTokenPayloadSchema.parse(payload);
  const encodedPayload = Buffer.from(JSON.stringify(validated), 'utf8').toString('base64url');
  const signingInput = `${TOKEN_PREFIX}.${encodedPayload}`;
  const signature = computeTokenSignature(signingInput, sessionSecret).toString('base64url');
  return `${signingInput}.${signature}`;
}

export function verifySessionToken(
  token: string,
  sessionSecret: string,
  now: Date = new Date(),
): VerifySessionTokenResult {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'malformed' };
  }

  const [prefix, encodedPayload, encodedSignature] = parts;
  if (
    prefix !== TOKEN_PREFIX ||
    encodedPayload === undefined ||
    encodedPayload.length === 0 ||
    encodedSignature === undefined ||
    encodedSignature.length === 0
  ) {
    return { ok: false, reason: 'malformed' };
  }

  const signingInput = `${prefix}.${encodedPayload}`;
  const expectedSig = computeTokenSignature(signingInput, sessionSecret);

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(encodedSignature, 'base64url');
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    return { ok: false, reason: 'invalid_signature' };
  }

  let rawJson: unknown;
  try {
    const decoded = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    rawJson = JSON.parse(decoded);
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  const parsedPayload = SessionTokenPayloadSchema.safeParse(rawJson);
  if (!parsedPayload.success) {
    return { ok: false, reason: 'malformed' };
  }

  const nowEpochSeconds = Math.floor(now.getTime() / 1000);
  if (parsedPayload.data.exp <= nowEpochSeconds) {
    return { ok: false, reason: 'expired' };
  }

  return { ok: true, payload: parsedPayload.data };
}

// ============================================================================
// Dependency Injection Contracts (Deep Modules Boundary)
// ============================================================================

export interface AppDependencies {
  readonly sessionSecret: string;
  readonly allowedWebOrigin?: string | undefined;
  readonly accessSecretHash?: string | undefined;
  readonly getLatestRevision?: (() => Promise<SyncRevision>) | undefined;
  readonly loginRateLimiter?: LoginRateLimiter | undefined;
  readonly now?: (() => Date) | undefined;
  readonly healthRepository: HealthRepository;
  readonly sessionRepository?: SessionRepository | undefined;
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
}

// ============================================================================
// Hono Application Factory
// ============================================================================

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type ExtractedCredential =
  | { readonly kind: 'none' }
  | { readonly kind: 'malformed_header' }
  | { readonly kind: 'token'; readonly token: string; readonly transport: 'bearer' | 'cookie' };

function extractCredential(c: Context<AppEnv>): ExtractedCredential {
  const authHeader = c.req.header('Authorization');
  if (authHeader !== undefined) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match === null) {
      return { kind: 'malformed_header' };
    }
    const token = match[1]?.trim();
    if (token === undefined || token.length === 0) {
      return { kind: 'malformed_header' };
    }
    return { kind: 'token', token, transport: 'bearer' };
  }

  const cookieToken = getCookie(c, SESSION_COOKIE_NAME);
  if (cookieToken !== undefined && cookieToken.trim().length > 0) {
    return { kind: 'token', token: cookieToken.trim(), transport: 'cookie' };
  }

  return { kind: 'none' };
}

function buildAllowedCorsOrigins(allowedWebOrigin: string | undefined): ReadonlySet<string> {
  const origins = new Set<string>(['capacitor://localhost', 'https://localhost']);
  const normalizedWebOrigin = normalizeOrigin(allowedWebOrigin);
  if (normalizedWebOrigin !== undefined) {
    origins.add(normalizedWebOrigin);
  }
  if (process.env['NODE_ENV'] !== 'production') {
    origins.add('http://localhost');
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
    origins.add('http://localhost:8080');
  }
  return origins;
}

export function createApp(deps: AppDependencies): Hono<AppEnv> {
  const app = new Hono<AppEnv>();
  const getNow = deps.now ?? (() => new Date());

  // Request-Id propagation on every response
  app.use('*', async (c, next) => {
    const requestId = resolveRequestId(c);
    c.set('requestId', requestId);
    await next();
    c.header('X-Request-Id', requestId);
  });

  const compressMiddleware = compress();
  app.use('/api/*', async (c, next) => {
    if (c.req.path === '/api/apk/download') {
      await next();
      return;
    }
    return compressMiddleware(c, next);
  });

  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 1024 * 1024,
      onError: (c) =>
        errorResponse(
          c,
          400,
          'BAD_REQUEST',
          'Corps de requête trop volumineux (limite 1 Mo).',
        ),
    }),
  );

  // Public Docker healthcheck & readiness probes (root and /api aliases)
  const handleHealthz = (c: Context<AppEnv>): Response => {
    return c.json({ status: 'ok' as const }, 200);
  };

  const handleReadyz = async (c: Context<AppEnv>): Promise<Response> => {
    try {
      const dbHealthy = await deps.healthRepository.ping();
      if (!dbHealthy) {
        return c.json({ status: 'degraded' as const, db: 'error' as const }, 503);
      }
      return c.json({ status: 'ready' as const, db: 'ok' as const }, 200);
    } catch {
      return c.json({ status: 'degraded' as const, db: 'error' as const }, 503);
    }
  };

  app.get('/healthz', handleHealthz);
  app.get('/api/healthz', handleHealthz);
  app.get('/readyz', handleReadyz);
  app.get('/api/readyz', handleReadyz);

  const allowedCorsOrigins = buildAllowedCorsOrigins(deps.allowedWebOrigin);
  app.use(
    '/api/*',
    cors({
      origin: (origin) => (allowedCorsOrigins.has(origin) ? origin : null),
      credentials: true,
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'Authorization',
        'X-Clairflux-Client',
        'X-Request-Id',
        'X-Client-Platform',
        'X-Client-Version',
      ],
    }),
  );

  // Personal single-user authentication middleware for all /api/* routes (except public probes and login)
  app.use('/api/*', async (c, next) => {
    if (
      c.req.path === '/api/healthz' ||
      c.req.path === '/api/readyz' ||
      (c.req.path === '/api/auth/login' && c.req.method === 'POST')
    ) {
      await next();
      return;
    }

    const credential = extractCredential(c);
    if (credential.kind !== 'token') {
      return errorResponse(
        c,
        401,
        'UNAUTHORIZED',
        'Authentification requise : session absente ou invalide.',
      );
    }

    const verification = verifySessionToken(
      credential.token,
      deps.sessionSecret,
      getNow(),
    );
    if (!verification.ok) {
      return errorResponse(
        c,
        401,
        'UNAUTHORIZED',
        'Session expirée ou signature invalide.',
        { details: { reason: verification.reason } },
      );
    }

    if (deps.sessionRepository !== undefined) {
      const revoked = await deps.sessionRepository.isSessionRevoked(
        verification.payload.jti,
        verification.payload.iat,
      );
      if (revoked) {
        return errorResponse(
          c,
          401,
          'UNAUTHORIZED',
          'Session révoquée. Veuillez vous reconnecter.',
        );
      }
    }

    if (
      credential.transport === 'cookie' &&
      MUTATING_METHODS.has(c.req.method)
    ) {
      const origin = normalizeOrigin(c.req.header('Origin'));
      const clientHeader = c.req.header('X-Clairflux-Client');
      const allowedOrigin = normalizeOrigin(deps.allowedWebOrigin);
      if (
        allowedOrigin === undefined ||
        clientHeader !== 'web' ||
        origin !== allowedOrigin
      ) {
        return errorResponse(
          c,
          403,
          'CSRF_ORIGIN_MISMATCH',
          'Origine ou en-tête client Web invalide.',
        );
      }
    }

    c.set('session', {
      payload: verification.payload,
      transport: credential.transport,
    });

    await next();
  });

  // Register authentication routes (/api/auth/login, /api/auth/session, /api/auth/logout)
  registerAuthRoutes(
    app,
    {
      sessionSecret: deps.sessionSecret,
      allowedWebOrigin: deps.allowedWebOrigin,
      accessSecretHash: deps.accessSecretHash,
      sessionRepository: deps.sessionRepository,
      getLatestRevision: deps.getLatestRevision,
      loginRateLimiter: deps.loginRateLimiter,
      signToken: signSessionToken,
    },
    getNow,
  );

  // Register all validated business & delta sync routes
  registerDomainRoutes(app, deps, getNow);

  app.notFound((c) => {
    return errorResponse(c, 404, 'RESOURCE_NOT_FOUND', 'Route API introuvable.');
  });

  app.onError((err, c) => {
    const requestId = c.get('requestId');
    const errName = err instanceof Error ? err.name : 'UnknownError';
    const errMsg = err instanceof Error ? err.message : String(err);
    console.error(`[api] HTTP 500 request_id=${requestId} method=${c.req.method} path=${c.req.path} ${errName}: ${errMsg}`);
    return errorResponse(
      c,
      500,
      'INTERNAL_ERROR',
      'Erreur interne inattendue du serveur.',
    );
  });

  return app;
}
