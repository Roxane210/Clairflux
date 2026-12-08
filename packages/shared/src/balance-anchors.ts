import { z } from 'zod';

// ============================================================================
// Normative Schemas & Types (Multi-Date Balance Anchors & Reconciliation)
// ============================================================================

const AnchorSafeIntSchema = z
  .number()
  .int()
  .min(Number.MIN_SAFE_INTEGER)
  .max(Number.MAX_SAFE_INTEGER);

const AnchorIsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected ISO calendar date YYYY-MM-DD');

const AnchorIsoDateTimeSchema = z.string().datetime({ offset: true });
const AnchorCurrencySchema = z.enum(['EUR', 'USD']);
export type AnchorCurrency = z.infer<typeof AnchorCurrencySchema>;
export type AnchorBank = 'boursobank' | 'revolut';
export type AnchorCurrencyViewMode = 'eur_consolidated' | 'usd_only';
export type AnchorBankFilter = 'all' | 'boursobank' | 'revolut';

export const BalanceAnchorIdSchema = z.string().uuid().brand<'BalanceAnchorId'>();
export type BalanceAnchorId = z.infer<typeof BalanceAnchorIdSchema>;

export function parseBalanceAnchorId(raw: string): BalanceAnchorId {
  return BalanceAnchorIdSchema.parse(raw);
}

export const BalanceAnchorSchema = z.object({
  id: BalanceAnchorIdSchema,
  account_id: z.string().uuid(),
  anchor_date: AnchorIsoDateSchema,
  balance_cents: AnchorSafeIntSchema,
  balance_eur_cents: AnchorSafeIntSchema,
  currency: AnchorCurrencySchema,
  note: z.string().trim().max(240).nullable().optional().default(null),
  revision: AnchorSafeIntSchema.nonnegative(),
  updated_at: AnchorIsoDateTimeSchema,
});
export type BalanceAnchor = z.infer<typeof BalanceAnchorSchema>;

export const UpsertBalanceAnchorBodySchema = z
  .object({
    account_id: z.string().uuid(),
    anchor_date: AnchorIsoDateSchema,
    balance_cents: AnchorSafeIntSchema,
    note: z.string().trim().max(240).nullable().optional(),
  })
  .strict();
export type UpsertBalanceAnchorBody = z.infer<typeof UpsertBalanceAnchorBodySchema>;

export const ReconciliationSegmentStatusSchema = z.enum(['reconciled', 'discrepancy']);
export type ReconciliationSegmentStatus = z.infer<typeof ReconciliationSegmentStatusSchema>;

export interface BalanceAnchorAccountLike {
  readonly id: string;
  readonly bank: AnchorBank;
  readonly currency: AnchorCurrency;
  readonly current_balance_cents: number;
  readonly current_balance_eur_cents: number;
}

export interface BalanceAnchorTxLike {
  readonly account_id: string;
  readonly booking_date: string;
  readonly amount_cents: number;
  readonly amount_eur_cents: number;
  readonly currency: AnchorCurrency;
}

export interface ReconciliationSegment {
  readonly from_anchor_id: BalanceAnchorId;
  readonly to_anchor_id: BalanceAnchorId;
  readonly from_date: string;
  readonly to_date: string;
  readonly from_balance_cents: number;
  readonly to_balance_cents: number;
  readonly transactions_sum_cents: number;
  readonly transaction_count: number;
  readonly expected_balance_cents: number;
  readonly actual_balance_cents: number;
  readonly discrepancy_cents: number;
  readonly status: ReconciliationSegmentStatus;
}

export interface AccountReconciliationReport {
  readonly account_id: string;
  readonly currency: AnchorCurrency;
  readonly anchor_count: number;
  readonly segments: readonly ReconciliationSegment[];
  readonly discrepancy_count: number;
  readonly total_abs_discrepancy_cents: number;
}

export interface ReconciliationSummary {
  readonly anchored_account_count: number;
  readonly total_anchor_count: number;
  readonly total_segments: number;
  readonly discrepancy_segments: number;
  readonly reports: readonly AccountReconciliationReport[];
}

// ============================================================================
// Pure Monetary Arithmetic (Integer Cents Only)
// ============================================================================

export function sortAnchorsByDateAsc(
  anchors: readonly BalanceAnchor[],
): readonly BalanceAnchor[] {
  return [...anchors].sort(
    (left, right) =>
      left.anchor_date.localeCompare(right.anchor_date) ||
      left.id.localeCompare(right.id),
  );
}

function getAnchorDisplayBalanceCents(
  anchor: BalanceAnchor,
  currencyMode: AnchorCurrencyViewMode,
): number {
  return currencyMode === 'usd_only' ? anchor.balance_cents : anchor.balance_eur_cents;
}

function getTxDisplayAmountCents(
  tx: BalanceAnchorTxLike,
  currencyMode: AnchorCurrencyViewMode,
): number {
  return currencyMode === 'usd_only' ? tx.amount_cents : tx.amount_eur_cents;
}

/**
 * Computes the end-of-day balance of an account at `targetDate` (inclusive) in
 * integer cents.
 *
 * - If no anchor exists for the account, falls back to subtracting transactions
 *   after `targetDate` from `account.current_balance_*`.
 * - If anchors exist, each anchor `(T, B)` defines the exact end-of-day balance
 *   after all transactions up to and including `T`. Before the first anchor,
 *   we walk backward from `A_0`; on or after an anchor, we walk forward from the
 *   latest anchor `A_i <= targetDate`.
 * - Internal transfers are intentionally INCLUDED because they move real cash
 *   on each individual account.
 */
export function computeAnchoredAccountBalanceOnDate(input: {
  readonly account: BalanceAnchorAccountLike;
  readonly anchors: readonly BalanceAnchor[];
  readonly transactions: readonly BalanceAnchorTxLike[];
  readonly targetDate: string;
  readonly currencyMode: AnchorCurrencyViewMode;
}): number {
  const { account, anchors, transactions, targetDate, currencyMode } = input;
  const accountAnchors = sortAnchorsByDateAsc(
    anchors.filter((a) => a.account_id === account.id),
  );

  if (accountAnchors.length === 0) {
    const current =
      currencyMode === 'usd_only'
        ? account.current_balance_cents
        : account.current_balance_eur_cents;
    let postTargetSum = 0;
    for (const tx of transactions) {
      if (tx.account_id !== account.id) continue;
      if (tx.booking_date > targetDate) {
        postTargetSum += getTxDisplayAmountCents(tx, currencyMode);
      }
    }
    return current - postTargetSum;
  }

  const firstAnchor = accountAnchors[0];
  if (!firstAnchor) {
    return 0;
  }

  if (targetDate < firstAnchor.anchor_date) {
    let betweenSum = 0;
    for (const tx of transactions) {
      if (tx.account_id !== account.id) continue;
      if (tx.booking_date > targetDate && tx.booking_date <= firstAnchor.anchor_date) {
        betweenSum += getTxDisplayAmountCents(tx, currencyMode);
      }
    }
    return getAnchorDisplayBalanceCents(firstAnchor, currencyMode) - betweenSum;
  }

  let referenceAnchor = firstAnchor;
  for (let i = 1; i < accountAnchors.length; i += 1) {
    const candidate = accountAnchors[i];
    if (candidate && candidate.anchor_date <= targetDate) {
      referenceAnchor = candidate;
    } else {
      break;
    }
  }

  if (targetDate === referenceAnchor.anchor_date) {
    return getAnchorDisplayBalanceCents(referenceAnchor, currencyMode);
  }

  let deltaSum = 0;
  for (const tx of transactions) {
    if (tx.account_id !== account.id) continue;
    if (tx.booking_date > referenceAnchor.anchor_date && tx.booking_date <= targetDate) {
      deltaSum += getTxDisplayAmountCents(tx, currencyMode);
    }
  }
  return getAnchorDisplayBalanceCents(referenceAnchor, currencyMode) + deltaSum;
}

/**
 * Computes the latest known balance of an account anchored on its most recent
 * balance anchor (plus any transactions dated strictly after that anchor).
 */
export function computeAnchoredAccountCurrentBalance(input: {
  readonly account: BalanceAnchorAccountLike;
  readonly anchors: readonly BalanceAnchor[];
  readonly transactions: readonly BalanceAnchorTxLike[];
  readonly currencyMode: AnchorCurrencyViewMode;
}): number {
  const { account, anchors, transactions, currencyMode } = input;
  const accountAnchors = sortAnchorsByDateAsc(
    anchors.filter((a) => a.account_id === account.id),
  );
  const latestAnchor = accountAnchors[accountAnchors.length - 1];
  if (!latestAnchor) {
    return currencyMode === 'usd_only'
      ? account.current_balance_cents
      : account.current_balance_eur_cents;
  }

  let afterAnchorSum = 0;
  for (const tx of transactions) {
    if (tx.account_id !== account.id) continue;
    if (tx.booking_date > latestAnchor.anchor_date) {
      afterAnchorSum += getTxDisplayAmountCents(tx, currencyMode);
    }
  }
  return getAnchorDisplayBalanceCents(latestAnchor, currencyMode) + afterAnchorSum;
}

/**
 * Reconciles consecutive real balance anchors for a single account strictly in
 * the account's native currency (`balance_cents` and `tx.amount_cents`), so FX
 * fluctuations never cause false discrepancies on USD accounts.
 */
export function computeAccountReconciliation(
  account: BalanceAnchorAccountLike,
  anchors: readonly BalanceAnchor[],
  transactions: readonly BalanceAnchorTxLike[],
): AccountReconciliationReport {
  const accountAnchors = sortAnchorsByDateAsc(
    anchors.filter((a) => a.account_id === account.id),
  );
  const accountTxs = transactions.filter((tx) => tx.account_id === account.id);

  const segments: ReconciliationSegment[] = [];
  let discrepancyCount = 0;
  let totalAbsDiscrepancyCents = 0;

  for (let i = 0; i + 1 < accountAnchors.length; i += 1) {
    const fromAnchor = accountAnchors[i];
    const toAnchor = accountAnchors[i + 1];
    if (!fromAnchor || !toAnchor) {
      continue;
    }

    let transactionsSumCents = 0;
    let transactionCount = 0;
    for (const tx of accountTxs) {
      if (tx.booking_date > fromAnchor.anchor_date && tx.booking_date <= toAnchor.anchor_date) {
        transactionsSumCents += tx.amount_cents;
        transactionCount += 1;
      }
    }

    const expectedBalanceCents = fromAnchor.balance_cents + transactionsSumCents;
    const actualBalanceCents = toAnchor.balance_cents;
    const discrepancyCents = actualBalanceCents - expectedBalanceCents;
    const status: ReconciliationSegmentStatus =
      discrepancyCents === 0 ? 'reconciled' : 'discrepancy';

    if (status === 'discrepancy') {
      discrepancyCount += 1;
      totalAbsDiscrepancyCents += Math.abs(discrepancyCents);
    }

    segments.push({
      from_anchor_id: fromAnchor.id,
      to_anchor_id: toAnchor.id,
      from_date: fromAnchor.anchor_date,
      to_date: toAnchor.anchor_date,
      from_balance_cents: fromAnchor.balance_cents,
      to_balance_cents: toAnchor.balance_cents,
      transactions_sum_cents: transactionsSumCents,
      transaction_count: transactionCount,
      expected_balance_cents: expectedBalanceCents,
      actual_balance_cents: actualBalanceCents,
      discrepancy_cents: discrepancyCents,
      status,
    });
  }

  return {
    account_id: account.id,
    currency: account.currency,
    anchor_count: accountAnchors.length,
    segments,
    discrepancy_count: discrepancyCount,
    total_abs_discrepancy_cents: totalAbsDiscrepancyCents,
  };
}

/**
 * Aggregates reconciliation status across all accounts matching the active
 * dashboard filter (`bankFilter` and `currencyMode`).
 */
export function computeReconciliationSummary(
  accounts: readonly BalanceAnchorAccountLike[],
  anchors: readonly BalanceAnchor[],
  transactions: readonly BalanceAnchorTxLike[],
  bankFilter: AnchorBankFilter,
  currencyMode: AnchorCurrencyViewMode,
): ReconciliationSummary {
  const reports: AccountReconciliationReport[] = [];
  let anchoredAccountCount = 0;
  let totalAnchorCount = 0;
  let totalSegments = 0;
  let discrepancySegments = 0;

  for (const account of accounts) {
    if (bankFilter !== 'all' && account.bank !== bankFilter) {
      continue;
    }
    if (currencyMode === 'usd_only' && account.currency !== 'USD') {
      continue;
    }
    const report = computeAccountReconciliation(account, anchors, transactions);
    reports.push(report);
    if (report.anchor_count > 0) {
      anchoredAccountCount += 1;
      totalAnchorCount += report.anchor_count;
    }
    totalSegments += report.segments.length;
    discrepancySegments += report.discrepancy_count;
  }

  return {
    anchored_account_count: anchoredAccountCount,
    total_anchor_count: totalAnchorCount,
    total_segments: totalSegments,
    discrepancy_segments: discrepancySegments,
    reports,
  };
}
