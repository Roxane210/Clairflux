import type { Bank, Currency } from '@clairflux/shared';

const MS_PER_DAY = 86_400_000;
const SAME_CURRENCY_TRANSFER_MAX_DAYS = 3;
const REVOLUT_FX_TRANSFER_MAX_DAYS = 1;
const REVOLUT_FX_MIN_TOLERANCE_CENTS = 200;
const REVOLUT_FX_TOLERANCE_RATIO = 0.03;
const FX_EXCHANGE_HINT_PATTERN = /\b(?:exchanged\s+to|conversion|fx|change|eur|usd)\b/u;
const ISO_CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/u;

export interface TransferCandidateRecord {
  readonly id: string;
  readonly accountId: string;
  readonly bank: Bank;
  readonly currency: Currency;
  readonly bookingDate: string;
  readonly amountCents: number;
  readonly amountEurCents: number;
  readonly rawLabel: string;
  readonly cleanLabel?: string | null | undefined;
  readonly transferGroupId: string | null;
  readonly isManualTransferOverride: boolean;
  readonly deletedAt: Date | null;
}

export interface MatchedTransferPairRecord {
  readonly debitTxId: string;
  readonly creditTxId: string;
  readonly kind: 'same_currency' | 'revolut_fx_exchange';
  readonly dateDeltaDays: number;
  readonly eurDeltaCents: number;
}

export function normalizeLabel(rawLabel: string): string {
  return rawLabel
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

function parseIsoEpochDay(dateIso: string): number {
  const match = ISO_CALENDAR_DATE_PATTERN.exec(dateIso);
  if (match === null) {
    throw new Error(`Date ISO invalide pour appariement transfert : ${dateIso}`);
  }
  const utcMs = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Math.floor(utcMs / MS_PER_DAY);
}

/**
 * Shifts a `YYYY-MM-DD` calendar date by `deltaDays` (negative or positive).
 */
export function shiftIsoDateDays(dateIso: string, deltaDays: number): string {
  const match = ISO_CALENDAR_DATE_PATTERN.exec(dateIso);
  if (match === null) {
    return dateIso;
  }
  const utc = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays));
  const y = String(utc.getUTCFullYear()).padStart(4, '0');
  const m = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const d = String(utc.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function isTransferEligible(tx: TransferCandidateRecord): boolean {
  return (
    tx.deletedAt === null &&
    tx.transferGroupId === null &&
    tx.isManualTransferOverride === false
  );
}

function hasFxLexicalHint(tx: TransferCandidateRecord): boolean {
  if (FX_EXCHANGE_HINT_PATTERN.test(normalizeLabel(tx.rawLabel))) {
    return true;
  }
  if (tx.cleanLabel !== undefined && tx.cleanLabel !== null) {
    return FX_EXCHANGE_HINT_PATTERN.test(normalizeLabel(tx.cleanLabel));
  }
  return false;
}

/**
 * Matches eligible opposing internal transfer pairs in O(N log N) using a chronologically
 * sorted sliding window bounded to `SAME_CURRENCY_TRANSFER_MAX_DAYS` (3 days), without Zod
 * parsing inside pair loops.
 */
export function matchInternalTransferPairs(
  candidates: readonly TransferCandidateRecord[],
): readonly MatchedTransferPairRecord[] {
  interface IndexedCandidate {
    readonly origIndex: number;
    readonly epochDay: number;
    readonly hasFxHint: boolean;
    readonly tx: TransferCandidateRecord;
  }

  interface ScoredPair {
    readonly i: number;
    readonly j: number;
    readonly debitTxId: string;
    readonly creditTxId: string;
    readonly kind: 'same_currency' | 'revolut_fx_exchange';
    readonly dateDeltaDays: number;
    readonly eurDeltaCents: number;
  }

  const eligible: IndexedCandidate[] = [];
  for (let idx = 0; idx < candidates.length; idx += 1) {
    const tx = candidates[idx];
    if (tx === undefined || !isTransferEligible(tx) || tx.amountCents === 0) {
      continue;
    }
    eligible.push({
      origIndex: idx,
      epochDay: parseIsoEpochDay(tx.bookingDate),
      hasFxHint: hasFxLexicalHint(tx),
      tx,
    });
  }

  eligible.sort((left, right) => {
    if (left.epochDay !== right.epochDay) {
      return left.epochDay - right.epochDay;
    }
    return left.origIndex - right.origIndex;
  });

  const scored: ScoredPair[] = [];

  for (let idxA = 0; idxA < eligible.length; idxA += 1) {
    const entryA = eligible[idxA];
    if (entryA === undefined) {
      continue;
    }
    const a = entryA.tx;

    for (let idxB = idxA + 1; idxB < eligible.length; idxB += 1) {
      const entryB = eligible[idxB];
      if (entryB === undefined) {
        continue;
      }
      const dateDeltaDays = entryB.epochDay - entryA.epochDay;
      if (dateDeltaDays > SAME_CURRENCY_TRANSFER_MAX_DAYS) {
        break;
      }
      const b = entryB.tx;
      if (a.accountId === b.accountId) {
        continue;
      }

      const oppositeSigns =
        (a.amountCents < 0 && b.amountCents > 0) ||
        (a.amountCents > 0 && b.amountCents < 0);
      if (!oppositeSigns) {
        continue;
      }

      const lowIdx = Math.min(entryA.origIndex, entryB.origIndex);
      const highIdx = Math.max(entryA.origIndex, entryB.origIndex);
      const debit = a.amountCents < 0 ? a : b;
      const credit = a.amountCents > 0 ? a : b;

      if (a.currency === b.currency) {
        if (a.amountCents === -b.amountCents) {
          scored.push({
            i: lowIdx,
            j: highIdx,
            debitTxId: debit.id,
            creditTxId: credit.id,
            kind: 'same_currency',
            dateDeltaDays,
            eurDeltaCents: Math.abs(a.amountEurCents + b.amountEurCents),
          });
        }
        continue;
      }

      if (a.bank !== 'revolut' || b.bank !== 'revolut') {
        continue;
      }
      if (dateDeltaDays > REVOLUT_FX_TRANSFER_MAX_DAYS) {
        continue;
      }
      if (!entryA.hasFxHint && !entryB.hasFxHint) {
        continue;
      }

      const maxAbsEur = Math.max(Math.abs(a.amountEurCents), Math.abs(b.amountEurCents));
      const tolerance = Math.max(
        REVOLUT_FX_MIN_TOLERANCE_CENTS,
        Math.round(REVOLUT_FX_TOLERANCE_RATIO * maxAbsEur),
      );
      const eurDeltaCents = Math.abs(a.amountEurCents + b.amountEurCents);
      if (eurDeltaCents <= tolerance) {
        scored.push({
          i: lowIdx,
          j: highIdx,
          debitTxId: debit.id,
          creditTxId: credit.id,
          kind: 'revolut_fx_exchange',
          dateDeltaDays,
          eurDeltaCents,
        });
      }
    }
  }

  scored.sort((left, right) => {
    if (left.dateDeltaDays !== right.dateDeltaDays) {
      return left.dateDeltaDays - right.dateDeltaDays;
    }
    if (left.eurDeltaCents !== right.eurDeltaCents) {
      return left.eurDeltaCents - right.eurDeltaCents;
    }
    if (left.i !== right.i) {
      return left.i - right.i;
    }
    return left.j - right.j;
  });

  const used = new Set<number>();
  const matched: MatchedTransferPairRecord[] = [];
  for (const pair of scored) {
    if (used.has(pair.i) || used.has(pair.j)) {
      continue;
    }
    used.add(pair.i);
    used.add(pair.j);
    matched.push({
      debitTxId: pair.debitTxId,
      creditTxId: pair.creditTxId,
      kind: pair.kind,
      dateDeltaDays: pair.dateDeltaDays,
      eurDeltaCents: pair.eurDeltaCents,
    });
  }

  return matched;
}
