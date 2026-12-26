import type { AccountType, Currency } from './index.js';

export interface CanonicalRevolutClassification {
  readonly canonicalRef: string;
  readonly canonicalAccountType: AccountType;
  readonly canonicalNickname: string;
}

const POCKET_PATTERN = /\b(?:pocket|pockets|coffre|vault|poche)\b/iu;
const INVEST_PATTERN = /\b(?:invest|investissement|trading|actions|bourse|stock)\b/iu;
const JUNIOR_PATTERN =
  /\b(?:appartenant\s+a|junior|<18|moins\s+de\s+18)\s+([a-z0-9_-]{2,32})/iu;

function normalizeAsciiText(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function normalizeRevolutTxLabel(rawLabel: string): string {
  return rawLabel
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/**
 * Classifies any Revolut account into its canonical group identity (`REVOLUT-COURANT-EUR`,
 * `REVOLUT-POCKETS-EUR`, `REVOLUT-INVEST-USD`, `REVOLUT-JUNIOR-...`) so historical accounts
 * and incoming PDF statements converge cleanly without touching BoursoBank.
 */
export function classifyRevolutAccountCanonical(input: {
  readonly nickname: string;
  readonly detectedName: string;
  readonly accountType: AccountType;
  readonly externalRefMasked: string;
  readonly currency: Currency;
}): CanonicalRevolutClassification {
  const asciiNick = normalizeAsciiText(input.nickname);
  const asciiDetected = normalizeAsciiText(input.detectedName);
  const asciiRef = normalizeAsciiText(input.externalRefMasked);
  const combined = `${asciiNick} ${asciiDetected} ${asciiRef}`;

  if (input.accountType === 'coffre' || POCKET_PATTERN.test(combined)) {
    return {
      canonicalRef: `REVOLUT-POCKETS-${input.currency}`,
      canonicalAccountType: 'coffre',
      canonicalNickname:
        input.currency === 'EUR' ? 'Pockets Revolut' : `Pockets Revolut ${input.currency}`,
    };
  }

  if (INVEST_PATTERN.test(combined)) {
    return {
      canonicalRef: `REVOLUT-INVEST-${input.currency}`,
      canonicalAccountType: 'autre',
      canonicalNickname: `Investissement Revolut ${input.currency}`,
    };
  }

  const juniorMatch =
    JUNIOR_PATTERN.exec(asciiNick) ?? JUNIOR_PATTERN.exec(asciiDetected);
  const holderCandidate =
    juniorMatch?.[1] ??
    (/\bcassiopee\b/iu.test(combined) ? 'Cassiopée' : null);

  if (holderCandidate !== null) {
    const asciiCandidate = normalizeAsciiText(holderCandidate);
    const slug = asciiCandidate
      .toUpperCase()
      .replace(/[^A-Z0-9]+/gu, '')
      .slice(0, 20);
    if (slug.length > 0) {
      const displayHolder =
        asciiCandidate.toLowerCase() === 'cassiopee'
          ? 'Cassiopée'
          : holderCandidate.charAt(0).toUpperCase() + holderCandidate.slice(1).toLowerCase();
      return {
        canonicalRef: `REVOLUT-JUNIOR-${slug}-${input.currency}`,
        canonicalAccountType: 'courant',
        canonicalNickname: `Compte ${displayHolder} Revolut`,
      };
    }
  }

  return {
    canonicalRef: `REVOLUT-COURANT-${input.currency}`,
    canonicalAccountType: 'courant',
    canonicalNickname:
      input.currency === 'EUR'
        ? 'Compte Courant Revolut'
        : `Compte Courant Revolut ${input.currency}`,
  };
}

export interface RevolutTxScoreInput {
  readonly hasNote: boolean;
  readonly isManualCategory: boolean;
  readonly categorySource: string;
  readonly transferGroupId: string | null;
  readonly createdAtMs: number;
}

export function scoreTransactionRichness(tx: RevolutTxScoreInput): number {
  let score = 0;
  if (tx.hasNote) score += 1000;
  if (tx.isManualCategory) score += 500;
  if (tx.categorySource === 'ai_validated') score += 300;
  else if (tx.categorySource === 'rule') score += 200;
  else if (tx.categorySource === 'ai_auto') score += 100;
  if (tx.transferGroupId !== null) score += 50;
  return score;
}

export function selectBestTransactionIndex(items: readonly RevolutTxScoreInput[]): number {
  let bestIdx = 0;
  let bestScore = -1;
  let bestCreatedAt = Number.POSITIVE_INFINITY;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    const score = scoreTransactionRichness(item);
    if (score > bestScore || (score === bestScore && item.createdAtMs < bestCreatedAt)) {
      bestScore = score;
      bestCreatedAt = item.createdAtMs;
      bestIdx = i;
    }
  }
  return bestIdx;
}
