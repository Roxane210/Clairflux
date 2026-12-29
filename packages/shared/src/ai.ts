import { z } from 'zod';
import { AiReviewStatusSchema } from './categories.js';

// ============================================================================
// Normative Constants (Lot 2 — Gemini Hybrid Categorization)
// ============================================================================

export const AI_AUTO_APPLY_CONFIDENCE_BP = 8500;
export const AI_BATCH_SIZE = 50;
export const AI_RULE_SUGGESTION_MIN_SAMPLES = 3;
export const AI_MAX_REASON_LENGTH = 240;
export const AI_MAX_LABEL_LENGTH = 160;

// ============================================================================
// Normative Constants & Helpers (Gemini 4 Model & Effort Selection)
// ============================================================================

export const GEMINI_4_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-4-carbon',
] as const;

export const Gemini4ModelSchema = z.enum(GEMINI_4_MODELS);
export type Gemini4Model = z.infer<typeof Gemini4ModelSchema>;

export const DEFAULT_GEMINI_4_MODEL: Gemini4Model = 'gemini-helium';

export const GEMINI_THINKING_LEVELS = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

export const GeminiThinkingLevelSchema = z.enum(GEMINI_THINKING_LEVELS);
export type GeminiThinkingLevel = z.infer<typeof GeminiThinkingLevelSchema>;

export const DEFAULT_GEMINI_THINKING_LEVEL: GeminiThinkingLevel = 'medium';

export const GEMINI_LEGACY_FALLBACK_MODELS = [
  'gemini-3.8-flash',
  'gemini-3.1-flash-lite',
] as const;

export type GeminiLegacyFallbackModel = (typeof GEMINI_LEGACY_FALLBACK_MODELS)[number];
export type GeminiGenerativeModelName = Gemini4Model | GeminiLegacyFallbackModel;

export const GEMINI_4_MODEL_THINKING_LEVELS: Readonly<
  Record<Gemini4Model, readonly GeminiThinkingLevel[]>
> = {
  'gemini-helium': ['minimal', 'low', 'medium', 'high', 'xhigh'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
};

export interface Gemini4ModelCatalogEntry {
  readonly id: Gemini4Model;
  readonly label: string;
  readonly description: string;
  readonly supportedThinkingLevels: readonly GeminiThinkingLevel[];
}

export const GEMINI_MODEL_SETTING_KEY = 'gemini_model_config' as const;

export const GEMINI_4_MODEL_CATALOG_BY_ID: Readonly<
  Record<Gemini4Model, Gemini4ModelCatalogEntry>
> = {
  'gemini-helium': {
    id: 'gemini-helium',
    label: 'Gemini Helium (défaut)',
    description: 'Rapide, économique et polyvalent — recommandé par défaut.',
    supportedThinkingLevels: GEMINI_4_MODEL_THINKING_LEVELS['gemini-helium'],
  },
  'gemini-4-hydrogen': {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    description: 'Exécution courante et structuration fiable.',
    supportedThinkingLevels: GEMINI_4_MODEL_THINKING_LEVELS['gemini-4-hydrogen'],
  },
  'gemini-4-neon': {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon',
    description: 'Raisonnement approfondi et analyse détaillée.',
    supportedThinkingLevels: GEMINI_4_MODEL_THINKING_LEVELS['gemini-4-neon'],
  },
  'gemini-4-carbon': {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon',
    description: 'Raisonnement avancé pour les relevés ou cas complexes.',
    supportedThinkingLevels: GEMINI_4_MODEL_THINKING_LEVELS['gemini-4-carbon'],
  },
};

export const GEMINI_4_MODEL_CATALOG: readonly Gemini4ModelCatalogEntry[] =
  GEMINI_4_MODELS.map((id) => GEMINI_4_MODEL_CATALOG_BY_ID[id]);

export const GEMINI_THINKING_LEVEL_LABELS: Readonly<Record<GeminiThinkingLevel, string>> = {
  minimal: 'Minimal — ultra-rapide et économique',
  low: 'Faible — rapide pour cas simples',
  medium: 'Moyen (défaut) — équilibré',
  high: 'Élevé — raisonnement approfondi',
  xhigh: 'Très élevé — réflexion maximale',
};

export function isGemini4Model(model: string): model is Gemini4Model {
  return (GEMINI_4_MODELS as readonly string[]).includes(model);
}

export function isThinkingLevelSupportedForModel(
  model: Gemini4Model,
  level: GeminiThinkingLevel,
): boolean {
  return GEMINI_4_MODEL_THINKING_LEVELS[model].includes(level);
}

/**
 * Resolves the effective `thinkingLevel` for a generative Gemini model.
 * Legacy fallback models (`gemini-3.8-flash`, `gemini-3.1-flash-lite`) receive `undefined`
 * so no incompatible `thinkingConfig` payload is sent. Unsupported bounds on Gemini 4
 * models are safely clamped (`minimal -> low`, `xhigh -> high`).
 */
export function resolveThinkingLevelForModel(
  model: GeminiGenerativeModelName,
  level: GeminiThinkingLevel,
): GeminiThinkingLevel | undefined {
  if (!isGemini4Model(model)) {
    return undefined;
  }
  if (isThinkingLevelSupportedForModel(model, level)) {
    return level;
  }
  if (level === 'minimal') {
    return 'low';
  }
  if (level === 'xhigh') {
    return 'high';
  }
  return DEFAULT_GEMINI_THINKING_LEVEL;
}

/**
 * Builds the ordered, deduplicated generative fallback chain starting with `primaryModel`,
 * followed by `gemini-helium`, `gemini-4-hydrogen`, and legacy Flash fallbacks.
 */
export function buildGeminiFallbackChain(
  primaryModel: Gemini4Model,
): readonly GeminiGenerativeModelName[] {
  const candidates: readonly GeminiGenerativeModelName[] = [
    primaryModel,
    'gemini-helium',
    'gemini-4-hydrogen',
    ...GEMINI_LEGACY_FALLBACK_MODELS,
  ];
  const chain: GeminiGenerativeModelName[] = [];
  const seen = new Set<GeminiGenerativeModelName>();
  for (const candidate of candidates) {
    if (!seen.has(candidate)) {
      seen.add(candidate);
      chain.push(candidate);
    }
  }
  return chain;
}

// ============================================================================
// Normative Enums & Zod Schemas
// ============================================================================

const AiSafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

const AiIsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO calendar date YYYY-MM-DD');

const AiIsoDateTimeSchema = z.string().datetime({ offset: true });
const AiCurrencySchema = z.enum(['EUR', 'USD']);
const AiBankSchema = z.enum(['boursobank', 'revolut']);
const AiRuleMatchModeSchema = z.enum(['contains', 'starts_with', 'exact', 'regex']);

export const AiBackfillRunStatusSchema = z.enum([
  'running',
  'completed',
  'partial_error',
  'failed',
  'cancelled',
]);
export type AiBackfillRunStatus = z.infer<typeof AiBackfillRunStatusSchema>;

export const AiRuleSuggestionStatusSchema = z.enum([
  'pending',
  'accepted',
  'dismissed',
]);
export type AiRuleSuggestionStatus = z.infer<typeof AiRuleSuggestionStatusSchema>;

export const AiTriggerSourceSchema = z.enum(['manual_backfill', 'post_pdf_sync']);
export type AiTriggerSource = z.infer<typeof AiTriggerSourceSchema>;

export const AiCategorizationRunSchema = z.object({
  id: z.string().uuid(),
  status: AiBackfillRunStatusSchema,
  trigger_source: AiTriggerSourceSchema,
  model_used: z.string().trim().min(1).max(80).nullable(),
  total_candidates: z.number().int().min(0),
  processed_count: z.number().int().min(0),
  auto_applied_count: z.number().int().min(0),
  queued_review_count: z.number().int().min(0),
  failed_count: z.number().int().min(0),
  last_error: z.string().max(1000).nullable(),
  started_at: AiIsoDateTimeSchema,
  finished_at: AiIsoDateTimeSchema.nullable(),
  updated_at: AiIsoDateTimeSchema,
});
export type AiCategorizationRun = z.infer<typeof AiCategorizationRunSchema>;

export const AiReviewItemSchema = z.object({
  transaction_id: z.string().uuid(),
  date: AiIsoDateSchema,
  clean_label: z.string().trim().min(1).max(255),
  amount_cents: AiSafeIntSchema,
  currency: AiCurrencySchema,
  amount_eur_cents: AiSafeIntSchema,
  account_id: z.string().uuid(),
  bank: AiBankSchema.optional(),
  account_nickname: z.string().trim().min(1).max(80).optional(),
  suggested_category_id: z.string().uuid(),
  suggested_subcategory_id: z.string().uuid().nullable(),
  suggested_category_name: z.string().trim().min(1).max(64),
  suggested_subcategory_name: z.string().trim().min(1).max(64).nullable(),
  ai_confidence_bp: z.number().int().min(0).max(10000),
  ai_reason: z.string().max(AI_MAX_REASON_LENGTH).nullable(),
  ai_model: z.string().max(80).nullable(),
  ai_review_status: AiReviewStatusSchema,
  updated_at: AiIsoDateTimeSchema,
});
export type AiReviewItem = z.infer<typeof AiReviewItemSchema>;

export const AiRuleSuggestionSchema = z.object({
  id: z.string().uuid(),
  merchant_pattern: z.string().trim().min(1).max(200),
  match_mode: AiRuleMatchModeSchema,
  target_category_id: z.string().uuid(),
  target_subcategory_id: z.string().uuid().nullable(),
  target_category_name: z.string().trim().min(1).max(64),
  target_subcategory_name: z.string().trim().min(1).max(64).nullable(),
  sample_count: z.number().int().min(1),
  status: AiRuleSuggestionStatusSchema,
  created_at: AiIsoDateTimeSchema,
  updated_at: AiIsoDateTimeSchema,
  revision: AiSafeIntSchema.nonnegative(),
});
export type AiRuleSuggestion = z.infer<typeof AiRuleSuggestionSchema>;

export const AiReviewActionSchema = z.enum(['accept', 'override', 'reject']);
export type AiReviewAction = z.infer<typeof AiReviewActionSchema>;

export const ResolveAiReviewDecisionSchema = z
  .object({
    transaction_id: z.string().uuid(),
    action: AiReviewActionSchema,
    category_id: z.string().uuid().optional(),
    subcategory_id: z.string().uuid().nullable().optional(),
    create_rule: z.boolean().optional(),
    rule_pattern: z.string().trim().min(1).max(200).optional(),
  })
  .superRefine((decision, ctx) => {
    if (decision.action === 'override' && decision.category_id === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['category_id'],
        message: "category_id est requis lorsque action vaut 'override'.",
      });
    }
    if (
      decision.action === 'override' &&
      decision.subcategory_id !== undefined &&
      decision.subcategory_id !== null &&
      decision.category_id === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['category_id'],
        message: 'category_id est requis lorsqu’une sous-catégorie est précisée.',
      });
    }
  });
export type ResolveAiReviewDecision = z.infer<typeof ResolveAiReviewDecisionSchema>;

export const ResolveAiReviewBatchSchema = z.object({
  decisions: z.array(ResolveAiReviewDecisionSchema).min(1).max(100),
});
export type ResolveAiReviewBatch = z.infer<typeof ResolveAiReviewBatchSchema>;

export const AiErrorCodeSchema = z.enum([
  'AI_BACKFILL_ALREADY_RUNNING',
  'AI_BACKFILL_NOT_RUNNING',
  'AI_SUGGESTION_NOT_FOUND',
  'AI_WORKER_UNAVAILABLE',
  'AI_INVALID_DECISION',
]);
export type AiErrorCode = z.infer<typeof AiErrorCodeSchema>;

export const GeminiModelSettingsSourceSchema = z.enum(['default', 'database']);
export type GeminiModelSettingsSource = z.infer<typeof GeminiModelSettingsSourceSchema>;

export const GeminiModelSettingsSchema = z.object({
  model: Gemini4ModelSchema,
  thinking_level: GeminiThinkingLevelSchema,
  source: GeminiModelSettingsSourceSchema,
  updated_at: AiIsoDateTimeSchema.nullable(),
});
export type GeminiModelSettings = z.infer<typeof GeminiModelSettingsSchema>;

export const UpdateGeminiModelSettingsBodySchema = z
  .object({
    model: Gemini4ModelSchema,
    thinking_level: GeminiThinkingLevelSchema,
  })
  .strict()
  .superRefine((value, ctx) => {
    if (!isThinkingLevelSupportedForModel(value.model, value.thinking_level)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['thinking_level'],
        message: `Le niveau d’effort '${value.thinking_level}' n’est pas supporté par le modèle '${value.model}'.`,
      });
    }
  });
export type UpdateGeminiModelSettingsBody = z.infer<typeof UpdateGeminiModelSettingsBodySchema>;

export interface GeminiContentPart {
  readonly text?: string | undefined;
  readonly thought?: boolean | undefined;
}

/**
 * Extracts and concatenates non-thought text parts returned by Gemini `generateContent`,
 * safely skipping `thought: true` reasoning blocks and returning `undefined` when blank.
 */
export function extractGeminiOutputText(
  parts: readonly GeminiContentPart[] | undefined,
): string | undefined {
  if (parts === undefined || parts.length === 0) {
    return undefined;
  }
  const outputChunks: string[] = [];
  for (const part of parts) {
    if (part.thought !== true && typeof part.text === 'string' && part.text.length > 0) {
      outputChunks.push(part.text);
    }
  }
  const combined = outputChunks.join('');
  return combined.trim().length > 0 ? combined : undefined;
}

/**
 * Validates a persisted `app_settings` JSON payload against `UpdateGeminiModelSettingsBodySchema`
 * and returns a structured reason on failure so callers can log a warning before falling back.
 */
export function parseStoredGeminiModelSettings(
  raw: unknown,
):
  | { readonly ok: true; readonly value: UpdateGeminiModelSettingsBody }
  | { readonly ok: false; readonly reason: string } {
  const parsed = UpdateGeminiModelSettingsBodySchema.safeParse(raw);
  if (parsed.success) {
    return { ok: true, value: parsed.data };
  }
  const first = parsed.error.issues[0];
  const path = first !== undefined && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
  return {
    ok: false,
    reason: `${path}${first?.message ?? 'format invalide'}`,
  };
}

// ============================================================================
// Pure Anti-Prompt-Injection, Confidence & Pattern Helpers
// ============================================================================

const CONTROL_CHARS_TO_SPACE_PATTERN = /[\t\r\n]+/gu;
const OTHER_CONTROL_CHARS_PATTERN = /[\u0000-\u001F\u007F-\u009F]/gu;
const AI_IBAN_PATTERN = /\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]{2,4}){3,7}\b/giu;
const AI_BIC_LABELED_PATTERN = /\b(?:BIC|SWIFT)\s*[:#-]?\s*[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?\b/giu;
const AI_CARD_PAN_PATTERN = /\b(?:\d[ -]?){13,19}\b/gu;
const AI_LONG_DIGITS_PATTERN = /\b\d{8,}\b/gu;
const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)(?:\s+instructions?)?/giu,
  /disregard\s+(?:all\s+)?(?:previous|prior|above)(?:\s+instructions?)?/giu,
  /\b(?:system|assistant|developer|user)\s*:/giu,
  /```+/gu,
  /<\s*\/[^>]*>?/gu,
  /<\s*\//gu,
];

/**
 * Strips control characters, redacts sensitive banking identifiers (IBAN, BIC, card PANs,
 * long numeric references), collapses whitespace, neutralizes prompt-injection markers
 * (`ignore previous`, `system:`, `assistant:`, `</`, triple backticks), and bounds length
 * to `AI_MAX_LABEL_LENGTH` before passing bank labels as passive JSON data to Gemini.
 */
export function sanitizeBankLabelForAi(rawLabel: string): string {
  let cleaned = rawLabel
    .replace(CONTROL_CHARS_TO_SPACE_PATTERN, ' ')
    .replace(OTHER_CONTROL_CHARS_PATTERN, '')
    .replace(AI_IBAN_PATTERN, '[IBAN]')
    .replace(AI_BIC_LABELED_PATTERN, '[BIC]')
    .replace(AI_CARD_PAN_PATTERN, '[CARTE]')
    .replace(AI_LONG_DIGITS_PATTERN, '[REF]');

  for (const pattern of PROMPT_INJECTION_PATTERNS) {
    cleaned = cleaned.replace(pattern, ' ');
  }

  cleaned = cleaned.replace(/\s+/gu, ' ').trim();
  if (cleaned.length <= AI_MAX_LABEL_LENGTH) {
    return cleaned;
  }

  return cleaned.slice(0, AI_MAX_LABEL_LENGTH).trim();
}

/**
 * Returns true if and only if `confidenceBp` is an integer >= `AI_AUTO_APPLY_CONFIDENCE_BP` (8500).
 */
export function shouldAutoApplyAiSuggestion(confidenceBp: number): boolean {
  return Number.isInteger(confidenceBp) && confidenceBp >= AI_AUTO_APPLY_CONFIDENCE_BP;
}

const BANKING_PREFIX_PATTERN =
  /^(?:carte(?:\s+bancaire)?|cb|prlv(?:\s+sepa)?|prelevement(?:\s+sepa)?|sepa|vir(?:ement)?(?:\s+sepa)?|paiement(?:\s+cb)?|achat(?:\s+cb)?|retrait(?:\s+dab)?|dab|avoir)\b/iu;
const ISO_DATE_TOKEN_PATTERN = /\b\d{4}-\d{2}-\d{2}\b/gu;
const SLASH_DATE_TOKEN_PATTERN = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gu;
const STANDALONE_DIGITS_OR_REF_PATTERN = /(?:^|\s)[*#]?\d+(?:[*#/-]\d+)*(?=\s|$)/gu;
const EDGE_PUNCTUATION_PATTERN = /^[*#/:;,\-_.\s]+|[*#/:;,\-_.\s]+$/gu;
const PURELY_NUMERIC_OR_SYMBOL_PATTERN = /^[\d\s*#/:;,\-_.]+$/u;

/**
 * Normalizes a cleaned bank label into a deterministic merchant rule pattern by stripping
 * banking prefixes (`CARTE`, `CB`, `PRLV`, `SEPA`, `VIR`), calendar dates, and isolated
 * reference digits. Returns `null` if the resulting pattern is < 3 chars or purely numeric.
 */
export function extractMerchantPatternForRule(cleanLabel: string): string | null {
  let working = cleanLabel
    .replace(CONTROL_CHARS_TO_SPACE_PATTERN, ' ')
    .replace(OTHER_CONTROL_CHARS_PATTERN, '')
    .replace(/\s+/gu, ' ')
    .trim();

  if (working.length === 0) {
    return null;
  }

  // Strip repeated leading banking tokens (e.g. "PRLV SEPA ..." or "CARTE 12/04 ...").
  for (let i = 0; i < 4; i += 1) {
    const prev = working;
    working = working
      .replace(BANKING_PREFIX_PATTERN, ' ')
      .replace(ISO_DATE_TOKEN_PATTERN, ' ')
      .replace(SLASH_DATE_TOKEN_PATTERN, ' ')
      .replace(STANDALONE_DIGITS_OR_REF_PATTERN, ' ')
      .replace(EDGE_PUNCTUATION_PATTERN, '')
      .replace(/\s+/gu, ' ')
      .trim();
    if (working === prev) {
      break;
    }
  }

  working = working
    .replace(ISO_DATE_TOKEN_PATTERN, ' ')
    .replace(SLASH_DATE_TOKEN_PATTERN, ' ')
    .replace(STANDALONE_DIGITS_OR_REF_PATTERN, ' ')
    .replace(/\s+/gu, ' ')
    .replace(EDGE_PUNCTUATION_PATTERN, '')
    .toLowerCase()
    .trim();

  if (working.length < 3 || PURELY_NUMERIC_OR_SYMBOL_PATTERN.test(working)) {
    return null;
  }

  return working.slice(0, 200).trim();
}
