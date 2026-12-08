import { z } from 'zod';

// ============================================================================
// Normative Schemas & Types (Hybrid Inter-Account Transfer Reconciliation)
// ============================================================================

const TransferSafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

const TransferIsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO calendar date YYYY-MM-DD');

const TransferCurrencySchema = z.enum(['EUR', 'USD']);
const TransferBankSchema = z.enum(['boursobank', 'revolut']);

export const TransferPairConfidenceTierSchema = z.enum(['auto_exact', 'ambiguous_review']);
export type TransferPairConfidenceTier = z.infer<typeof TransferPairConfidenceTierSchema>;

export const TransferPairMatchKindSchema = z.enum([
  'same_currency_exact',
  'same_currency_delayed',
  'same_currency_near_amount',
  'cross_currency_fx',
]);
export type TransferPairMatchKind = z.infer<typeof TransferPairMatchKindSchema>;

export const DetectedTransferPairSchema = z.object({
  pair_key: z.string().min(1),
  debit_tx_id: z.string().uuid(),
  credit_tx_id: z.string().uuid(),
  debit_account_id: z.string().uuid(),
  credit_account_id: z.string().uuid(),
  debit_bank: TransferBankSchema,
  credit_bank: TransferBankSchema,
  debit_date: TransferIsoDateSchema,
  credit_date: TransferIsoDateSchema,
  debit_amount_cents: TransferSafeIntSchema,
  credit_amount_cents: TransferSafeIntSchema,
  debit_currency: TransferCurrencySchema,
  credit_currency: TransferCurrencySchema,
  debit_amount_eur_cents: TransferSafeIntSchema,
  credit_amount_eur_cents: TransferSafeIntSchema,
  debit_label: z.string().trim().min(1).max(255),
  credit_label: z.string().trim().min(1).max(255),
  match_kind: TransferPairMatchKindSchema,
  tier: TransferPairConfidenceTierSchema,
  date_delta_days: z.number().int().min(0),
  eur_delta_cents: z.number().int().min(0),
  ai_confidence_bp: z.number().int().min(0).max(10000).nullable().optional().default(null),
  ai_reason: z.string().max(240).nullable().optional().default(null),
  ai_model: z.string().max(80).nullable().optional().default(null),
});
export type DetectedTransferPair = z.infer<typeof DetectedTransferPairSchema>;

export const ReconcileTransfersRequestSchema = z
  .object({
    use_ai: z.boolean().optional().default(true),
  })
  .strict();
export type ReconcileTransfersRequest = z.infer<typeof ReconcileTransfersRequestSchema>;

export const ReconcileTransfersResponseSchema = z.object({
  auto_reconciled_count: z.number().int().min(0),
  auto_reconciled_by_ai_count: z.number().int().min(0),
  pending_review_pairs: z.array(DetectedTransferPairSchema),
  latest_revision: TransferSafeIntSchema.nonnegative(),
});
export type ReconcileTransfersResponse = z.infer<typeof ReconcileTransfersResponseSchema>;

export const ResolveTransferPairActionSchema = z.enum([
  'confirm_transfer',
  'reject_not_transfer',
]);
export type ResolveTransferPairAction = z.infer<typeof ResolveTransferPairActionSchema>;

export const ResolveTransferPairBodySchema = z
  .object({
    debit_tx_id: z.string().uuid(),
    credit_tx_id: z.string().uuid(),
    action: ResolveTransferPairActionSchema,
  })
  .strict()
  .refine((v) => v.debit_tx_id !== v.credit_tx_id, {
    message: 'Les deux opérations doivent être distinctes.',
    path: ['credit_tx_id'],
  });
export type ResolveTransferPairBody = z.infer<typeof ResolveTransferPairBodySchema>;

export const UnmarkTransferGroupBodySchema = z
  .object({
    transfer_group_id: z.string().uuid(),
  })
  .strict();
export type UnmarkTransferGroupBody = z.infer<typeof UnmarkTransferGroupBodySchema>;

export interface TransferDetectionTxLike {
  readonly id: string;
  readonly account_id: string;
  readonly bank: 'boursobank' | 'revolut';
  readonly booking_date: string;
  readonly raw_label?: string | undefined;
  readonly clean_label: string;
  readonly amount_cents: number;
  readonly currency: 'EUR' | 'USD';
  readonly amount_eur_cents: number;
  readonly is_internal_transfer: boolean;
  readonly is_manual_transfer_override: boolean;
  readonly transfer_group_id: string | null;
}

// ============================================================================
// Pure 1-to-1 Detection Engine (Integer Cents Only)
// ============================================================================

const MS_PER_DAY = 86_400_000;
const AUTO_EXACT_MAX_DAYS = 4;
const DELAYED_EXACT_MAX_DAYS = 7;
const NEAR_AMOUNT_MAX_DAYS = 5;
const NEAR_AMOUNT_MIN_TOLERANCE_CENTS = 500;
const NEAR_AMOUNT_TOLERANCE_RATIO = 0.02;
const REVOLUT_AUTO_FX_MAX_DAYS = 2;
const REVOLUT_AUTO_FX_MIN_TOLERANCE_CENTS = 200;
const REVOLUT_AUTO_FX_TOLERANCE_RATIO = 0.03;
const AMBIGUOUS_FX_MAX_DAYS = 5;
const AMBIGUOUS_FX_MIN_TOLERANCE_CENTS = 500;
const AMBIGUOUS_FX_TOLERANCE_RATIO = 0.05;

const FX_EXCHANGE_HINT_PATTERN = /\b(?:exchanged\s+to|conversion|fx|change|eur|usd)\b/i;
const TRANSFER_KEYWORD_PATTERN =
  /\b(?:virement|vir\b|sepa|transfer|transfert|revolut|bourso|boursorama|top[\s-]?up|aliment|compte|epargne|interne)\b/i;

function calendarDaysApart(dateA: string, dateB: string): number {
  const msA = Date.parse(`${dateA}T00:00:00.000Z`);
  const msB = Date.parse(`${dateB}T00:00:00.000Z`);
  if (!Number.isFinite(msA) || !Number.isFinite(msB)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Math.round(Math.abs(msA - msB) / MS_PER_DAY);
}

function hasTextMatch(pattern: RegExp, tx: TransferDetectionTxLike): boolean {
  if (pattern.test(tx.clean_label)) {
    return true;
  }
  if (tx.raw_label !== undefined && pattern.test(tx.raw_label)) {
    return true;
  }
  return false;
}

function evaluatePairCandidate(
  debit: TransferDetectionTxLike,
  credit: TransferDetectionTxLike,
): DetectedTransferPair | null {
  if (debit.account_id === credit.account_id) {
    return null;
  }
  if (debit.amount_cents >= 0 || credit.amount_cents <= 0) {
    return null;
  }

  const dateDeltaDays = calendarDaysApart(debit.booking_date, credit.booking_date);
  const eurDeltaCents = Math.abs(debit.amount_eur_cents + credit.amount_eur_cents);

  let matchKind: TransferPairMatchKind | null = null;
  let tier: TransferPairConfidenceTier | null = null;

  if (debit.currency === credit.currency) {
    const absDebit = Math.abs(debit.amount_cents);
    const absCredit = Math.abs(credit.amount_cents);
    const amountDiff = Math.abs(absDebit - absCredit);

    if (amountDiff === 0) {
      if (dateDeltaDays <= AUTO_EXACT_MAX_DAYS) {
        matchKind = 'same_currency_exact';
        tier = 'auto_exact';
      } else if (dateDeltaDays <= DELAYED_EXACT_MAX_DAYS) {
        matchKind = 'same_currency_delayed';
        tier = 'ambiguous_review';
      }
    } else if (dateDeltaDays <= NEAR_AMOUNT_MAX_DAYS) {
      const tolerance = Math.max(
        NEAR_AMOUNT_MIN_TOLERANCE_CENTS,
        Math.round(Math.max(absDebit, absCredit) * NEAR_AMOUNT_TOLERANCE_RATIO),
      );
      if (
        amountDiff <= tolerance &&
        (hasTextMatch(TRANSFER_KEYWORD_PATTERN, debit) ||
          hasTextMatch(TRANSFER_KEYWORD_PATTERN, credit))
      ) {
        matchKind = 'same_currency_near_amount';
        tier = 'ambiguous_review';
      }
    }
  } else {
    const maxEur = Math.max(Math.abs(debit.amount_eur_cents), Math.abs(credit.amount_eur_cents));
    const revolutAutoTolerance = Math.max(
      REVOLUT_AUTO_FX_MIN_TOLERANCE_CENTS,
      Math.round(maxEur * REVOLUT_AUTO_FX_TOLERANCE_RATIO),
    );
    const isRevolutAutoFx =
      debit.bank === 'revolut' &&
      credit.bank === 'revolut' &&
      dateDeltaDays <= REVOLUT_AUTO_FX_MAX_DAYS &&
      eurDeltaCents <= revolutAutoTolerance &&
      (hasTextMatch(FX_EXCHANGE_HINT_PATTERN, debit) ||
        hasTextMatch(FX_EXCHANGE_HINT_PATTERN, credit));

    if (isRevolutAutoFx) {
      matchKind = 'cross_currency_fx';
      tier = 'auto_exact';
    } else if (dateDeltaDays <= AMBIGUOUS_FX_MAX_DAYS) {
      const ambiguousTolerance = Math.max(
        AMBIGUOUS_FX_MIN_TOLERANCE_CENTS,
        Math.round(maxEur * AMBIGUOUS_FX_TOLERANCE_RATIO),
      );
      if (eurDeltaCents <= ambiguousTolerance) {
        matchKind = 'cross_currency_fx';
        tier = 'ambiguous_review';
      }
    }
  }

  if (matchKind === null || tier === null) {
    return null;
  }

  return {
    pair_key: `${debit.id}:${credit.id}`,
    debit_tx_id: debit.id,
    credit_tx_id: credit.id,
    debit_account_id: debit.account_id,
    credit_account_id: credit.account_id,
    debit_bank: debit.bank,
    credit_bank: credit.bank,
    debit_date: debit.booking_date,
    credit_date: credit.booking_date,
    debit_amount_cents: debit.amount_cents,
    credit_amount_cents: credit.amount_cents,
    debit_currency: debit.currency,
    credit_currency: credit.currency,
    debit_amount_eur_cents: debit.amount_eur_cents,
    credit_amount_eur_cents: credit.amount_eur_cents,
    debit_label: debit.clean_label,
    credit_label: credit.clean_label,
    match_kind: matchKind,
    tier,
    date_delta_days: dateDeltaDays,
    eur_delta_cents: eurDeltaCents,
    ai_confidence_bp: null,
    ai_reason: null,
    ai_model: null,
  };
}

/**
 * Finds deterministic 1-to-1 candidate internal transfer pairs across eligible
 * transactions (excluding already reconciled or manually overridden ones).
 */
export function detectCandidateTransferPairs(
  transactions: readonly TransferDetectionTxLike[],
): readonly DetectedTransferPair[] {
  const eligible = transactions.filter(
    (tx) =>
      !tx.is_internal_transfer &&
      !tx.is_manual_transfer_override &&
      tx.transfer_group_id === null &&
      tx.amount_cents !== 0,
  );

  const debits = eligible.filter((tx) => tx.amount_cents < 0);
  const credits = eligible.filter((tx) => tx.amount_cents > 0);
  const candidates: DetectedTransferPair[] = [];

  for (const debit of debits) {
    for (const credit of credits) {
      const pair = evaluatePairCandidate(debit, credit);
      if (pair !== null) {
        candidates.push(pair);
      }
    }
  }

  // Deterministic greedy 1-to-1 assignment: auto_exact first, then smallest EUR delta & date delta
  candidates.sort((left, right) => {
    if (left.tier !== right.tier) {
      return left.tier === 'auto_exact' ? -1 : 1;
    }
    if (left.eur_delta_cents !== right.eur_delta_cents) {
      return left.eur_delta_cents - right.eur_delta_cents;
    }
    if (left.date_delta_days !== right.date_delta_days) {
      return left.date_delta_days - right.date_delta_days;
    }
    return left.pair_key.localeCompare(right.pair_key);
  });

  const usedTxIds = new Set<string>();
  const matched: DetectedTransferPair[] = [];
  for (const candidate of candidates) {
    if (usedTxIds.has(candidate.debit_tx_id) || usedTxIds.has(candidate.credit_tx_id)) {
      continue;
    }
    usedTxIds.add(candidate.debit_tx_id);
    usedTxIds.add(candidate.credit_tx_id);
    matched.push(candidate);
  }

  return matched;
}
