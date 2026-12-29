import {
  CurrencySchema,
  classifyRevolutAccountCanonical,
  parseDecimalMoneyToCents,
  toCents,
  type AccountType,
  type Bank,
  type Cents,
  type Currency,
} from '@clairflux/shared';
import { PdfUnreadableError, inferAccountMetadata } from './drive-pdf.js';

// ============================================================================
// Pure Deterministic CSV Statement Parser (Revolut FR/EN & BoursoBank FR)
// ============================================================================

export interface ParsedCsvAccount {
  readonly detected_name: string;
  readonly external_ref_masked: string;
  readonly account_type: AccountType;
  readonly currency: Currency;
  readonly opening_balance_cents: Cents | null;
  readonly closing_balance_cents: Cents;
}

export interface ParsedCsvTransaction {
  readonly account_ref_masked: string;
  readonly currency: Currency;
  readonly booking_date: string;
  readonly value_date: string | null;
  readonly raw_label: string;
  readonly clean_label: string;
  readonly amount_cents: Cents;
  readonly statement_fx_rate_micro: null;
}

export interface ParsedCsvStatement {
  readonly statement_period_start: string;
  readonly statement_period_end: string;
  readonly accounts: readonly ParsedCsvAccount[];
  readonly transactions: readonly ParsedCsvTransaction[];
}

const MAX_PREAMBLE_HEADER_SCAN_ROWS = 10;

function decodeCsvBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function findFirstNonEmptyLine(text: string): string | undefined {
  let cursor = 0;
  while (cursor < text.length) {
    const nlIndex = text.indexOf('\n', cursor);
    const end = nlIndex === -1 ? text.length : nlIndex;
    const line = text.slice(cursor, end).replace(/\r$/u, '');
    if (line.trim().length > 0) {
      return line;
    }
    if (nlIndex === -1) {
      break;
    }
    cursor = nlIndex + 1;
  }
  return undefined;
}

function detectDelimiter(headerLine: string): ',' | ';' | '\t' {
  let commaCount = 0;
  let semicolonCount = 0;
  let tabCount = 0;
  let inQuotes = false;

  for (let i = 0; i < headerLine.length; i += 1) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (inQuotes) {
      continue;
    }
    if (ch === ',') commaCount += 1;
    else if (ch === ';') semicolonCount += 1;
    else if (ch === '\t') tabCount += 1;
  }

  if (semicolonCount >= commaCount && semicolonCount >= tabCount && semicolonCount > 0) {
    return ';';
  }
  if (tabCount > commaCount && tabCount > semicolonCount) {
    return '\t';
  }
  return ',';
}

/**
 * RFC 4180 compliant CSV parser supporting UTF-8 BOM, quoted fields, escaped quotes (`""`),
 * unquoted literal quotes mid-field (e.g. `ECRAN 24" ASUS`), embedded delimiters/newlines,
 * and automatic `,` / `;` / `\t` detection.
 */
export function parseCsvRows(rawText: string): readonly (readonly string[])[] {
  const withoutBom = rawText.startsWith('\uFEFF') ? rawText.slice(1) : rawText;
  const firstNonEmptyLine = findFirstNonEmptyLine(withoutBom);
  if (firstNonEmptyLine === undefined) {
    return [];
  }

  const delimiter = detectDelimiter(firstNonEmptyLine);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < withoutBom.length; i += 1) {
    const ch = withoutBom[i];
    if (ch === undefined) continue;

    if (inQuotes) {
      if (ch === '"') {
        if (withoutBom[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (withoutBom[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentField);
      if (currentRow.some((cell) => cell.trim().length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      if (currentRow.some((cell) => cell.trim().length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  currentRow.push(currentField);
  if (currentRow.some((cell) => cell.trim().length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

/**
 * Parses CSV monetary values into integer cents, handling mixed thousands and decimal
 * separators (`1,234.56`, `1.234,56`, `1 234,56`, `-42.50`, `+2 500,00`) without floats.
 */
export function parseCsvMoneyToCents(raw: string): Cents | null {
  let cleaned = raw.trim().replace(/[\s\u00A0\u202F€$]/gu, '');
  if (cleaned.length === 0) {
    return null;
  }

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');

  if (lastComma !== -1 && lastDot !== -1) {
    if (lastDot > lastComma) {
      // EN style: 1,234.56 -> strip thousands commas
      cleaned = cleaned.replace(/,/gu, '');
    } else {
      // EU style: 1.234,56 -> strip thousands dots, keep comma as decimal
      cleaned = cleaned.replace(/\./gu, '');
    }
  } else if (lastComma !== -1) {
    // Multiple commas (1,234,567) or thousands-only (1,234) -> strip commas
    const commaCount = cleaned.split(',').length - 1;
    const digitsAfterComma = cleaned.length - lastComma - 1;
    if (commaCount > 1 || digitsAfterComma === 3) {
      cleaned = cleaned.replace(/,/gu, '');
    }
  } else if (lastDot !== -1) {
    const dotCount = cleaned.split('.').length - 1;
    const digitsAfterDot = cleaned.length - lastDot - 1;
    if (dotCount > 1 || digitsAfterDot === 3) {
      cleaned = cleaned.replace(/\./gu, '');
    }
  }

  return parseDecimalMoneyToCents(cleaned);
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[\s_-]+/gu, ' ')
    .trim();
}

function normalizeToken(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .trim();
}

function findColumnIndex(
  normalizedHeaders: readonly string[],
  candidates: readonly string[],
): number {
  for (const candidate of candidates) {
    const idx = normalizedHeaders.indexOf(candidate);
    if (idx !== -1) {
      return idx;
    }
  }
  return -1;
}

function isValidIsoCalendarDate(iso: string): boolean {
  const parsed = new Date(`${iso}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso;
}

function parseCsvDateAndSortKey(raw: string): {
  readonly isoDate: string;
  readonly sortKey: string;
} | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const isoMatch = /^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}:\d{2}:\d{2}))?/u.exec(trimmed);
  if (isoMatch?.[1] !== undefined && isValidIsoCalendarDate(isoMatch[1])) {
    const timePart = isoMatch[2] ?? '00:00:00';
    return {
      isoDate: isoMatch[1],
      sortKey: `${isoMatch[1]}T${timePart}`,
    };
  }

  const frMatch = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}:\d{2}:\d{2}))?/u.exec(trimmed);
  if (frMatch?.[1] !== undefined && frMatch[2] !== undefined && frMatch[3] !== undefined) {
    const iso = `${frMatch[3]}-${frMatch[2]}-${frMatch[1]}`;
    if (isValidIsoCalendarDate(iso)) {
      const timePart = frMatch[4] ?? '00:00:00';
      return {
        isoDate: iso,
        sortKey: `${iso}T${timePart}`,
      };
    }
  }

  return null;
}

function sanitizeCsvLabel(raw: string, fallback: string, maxLength = 255): string {
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F-\u009F\u00A0]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
  if (cleaned.length > 0) {
    return cleaned.slice(0, maxLength);
  }
  return fallback.slice(0, maxLength);
}

function inferRevolutProductAccountType(product: string): AccountType {
  const norm = normalizeToken(product);
  if (norm.includes('pocket') || norm.includes('coffre') || norm.includes('vault')) return 'coffre';
  if (norm.includes('invest') || norm.includes('trading') || norm.includes('action')) {
    return 'autre';
  }
  // Note: `classifyRevolutAccountCanonical` maps savings/epargne/current to canonical courant/epargne
  if (norm.includes('epargne') || norm.includes('saving')) return 'epargne';
  return 'courant';
}

function maskBoursoAccountRef(rawAccountNum: string, fallbackRef: string): string {
  const trimmed = rawAccountNum.trim();
  if (trimmed.length === 0) {
    return fallbackRef;
  }
  if (trimmed.includes('*')) {
    return trimmed.replace(/\*{2,}/gu, '****').slice(0, 64);
  }
  const compact = trimmed.replace(/\s+/gu, '');
  if (compact.length <= 4) {
    return `****${compact}`;
  }
  return `****${compact.slice(-4)}`;
}

function inferBucketIsNewestFirst<
  T extends {
    readonly sortKey: string;
    readonly balanceCents: Cents | null;
  },
>(
  bucket: readonly T[],
  getSignedAmountCents: (row: T) => Cents,
  defaultNewestFirst: boolean,
): boolean {
  const firstRaw = bucket[0];
  const lastRaw = bucket[bucket.length - 1];
  if (firstRaw === undefined || lastRaw === undefined) {
    return defaultNewestFirst;
  }
  if (firstRaw.sortKey > lastRaw.sortKey) {
    return true;
  }
  if (firstRaw.sortKey < lastRaw.sortKey) {
    return false;
  }
  // Same-day / same-timestamp rows: infer order from running balance progression when available
  const secondRaw = bucket[1];
  if (
    secondRaw !== undefined &&
    firstRaw.balanceCents !== null &&
    secondRaw.balanceCents !== null
  ) {
    const firstAmount = getSignedAmountCents(firstRaw);
    const secondAmount = getSignedAmountCents(secondRaw);
    const matchesNewestFirst = firstRaw.balanceCents - firstAmount === secondRaw.balanceCents;
    const matchesOldestFirst = firstRaw.balanceCents + secondAmount === secondRaw.balanceCents;
    if (matchesNewestFirst && !matchesOldestFirst) {
      return true;
    }
    if (matchesOldestFirst && !matchesNewestFirst) {
      return false;
    }
  }
  return defaultNewestFirst;
}

function findLastRowWithBalance<T extends { readonly balanceCents: Cents | null }>(
  rows: readonly T[],
): T | undefined {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row !== undefined && row.balanceCents !== null) {
      return row;
    }
  }
  return undefined;
}

const REVOLUT_COMPLETED_STATES: ReadonlySet<string> = new Set([
  'termine',
  'completed',
]);

function isRevolutHeader(normalizedHeaders: readonly string[]): boolean {
  const descriptionIdx = findColumnIndex(normalizedHeaders, ['description']);
  const amountIdx = findColumnIndex(normalizedHeaders, ['montant', 'amount']);
  const startedIdx = findColumnIndex(normalizedHeaders, ['date de debut', 'started date']);
  const completedIdx = findColumnIndex(normalizedHeaders, ['date de fin', 'completed date']);
  return descriptionIdx !== -1 && amountIdx !== -1 && (startedIdx !== -1 || completedIdx !== -1);
}

function isBoursoHeader(normalizedHeaders: readonly string[]): boolean {
  const dateOpIdx = findColumnIndex(normalizedHeaders, [
    'dateop',
    'date op',
    'date operation',
    'date comptable',
    'date',
  ]);
  const labelIdx = findColumnIndex(normalizedHeaders, [
    'label',
    'libelle',
    'description',
    'operation',
  ]);
  const amountIdx = findColumnIndex(normalizedHeaders, ['amount', 'montant']);
  const debitIdx = findColumnIndex(normalizedHeaders, ['debit']);
  const creditIdx = findColumnIndex(normalizedHeaders, ['credit']);
  return (
    dateOpIdx !== -1 &&
    labelIdx !== -1 &&
    (amountIdx !== -1 || (debitIdx !== -1 && creditIdx !== -1))
  );
}

function parseRevolutCsv(input: {
  readonly fileName: string;
  readonly normalizedHeaders: readonly string[];
  readonly dataRows: readonly (readonly string[])[];
}): ParsedCsvStatement {
  const typeIdx = findColumnIndex(input.normalizedHeaders, ['type']);
  const productIdx = findColumnIndex(input.normalizedHeaders, ['produit', 'product']);
  const startedIdx = findColumnIndex(input.normalizedHeaders, [
    'date de debut',
    'started date',
  ]);
  const completedIdx = findColumnIndex(input.normalizedHeaders, [
    'date de fin',
    'completed date',
  ]);
  const descriptionIdx = findColumnIndex(input.normalizedHeaders, ['description']);
  const amountIdx = findColumnIndex(input.normalizedHeaders, ['montant', 'amount']);
  const feeIdx = findColumnIndex(input.normalizedHeaders, ['frais', 'fee']);
  const currencyIdx = findColumnIndex(input.normalizedHeaders, ['devise', 'currency']);
  const stateIdx = findColumnIndex(input.normalizedHeaders, ['etat', 'state']);
  const balanceIdx = findColumnIndex(input.normalizedHeaders, ['solde', 'balance']);

  if (
    descriptionIdx === -1 ||
    amountIdx === -1 ||
    (startedIdx === -1 && completedIdx === -1)
  ) {
    throw new PdfUnreadableError(
      `En-têtes CSV Revolut non reconnus dans "${input.fileName}".`,
    );
  }

  interface RevolutParsedRow {
    readonly rowIndex: number;
    readonly canonicalRef: string;
    readonly canonicalNickname: string;
    readonly canonicalAccountType: AccountType;
    readonly currency: Currency;
    readonly bookingDate: string;
    readonly valueDate: string | null;
    readonly sortKey: string;
    readonly label: string;
    readonly netAmountCents: Cents;
    readonly balanceCents: Cents | null;
  }

  const parsedRows: RevolutParsedRow[] = [];

  for (let rowIndex = 0; rowIndex < input.dataRows.length; rowIndex += 1) {
    const row = input.dataRows[rowIndex];
    if (row === undefined) continue;

    if (stateIdx !== -1) {
      const rawState = row[stateIdx] ?? '';
      if (!REVOLUT_COMPLETED_STATES.has(normalizeToken(rawState))) {
        continue;
      }
    }

    const rawCurrency =
      (currencyIdx !== -1 ? row[currencyIdx] : undefined)?.trim().toUpperCase() ?? 'EUR';
    const parsedCurrency = CurrencySchema.safeParse(rawCurrency);
    if (!parsedCurrency.success) {
      continue;
    }

    const completedParsed =
      completedIdx !== -1 ? parseCsvDateAndSortKey(row[completedIdx] ?? '') : null;
    const startedParsed =
      startedIdx !== -1 ? parseCsvDateAndSortKey(row[startedIdx] ?? '') : null;
    const primaryDate = completedParsed ?? startedParsed;
    if (primaryDate === null) {
      continue;
    }

    const amountCents = parseCsvMoneyToCents(row[amountIdx] ?? '');
    if (amountCents === null) {
      continue;
    }
    const feeCents =
      feeIdx !== -1 && (row[feeIdx] ?? '').trim().length > 0
        ? (parseCsvMoneyToCents(row[feeIdx] ?? '') ?? toCents(0))
        : toCents(0);
    const netAmountCents = toCents(amountCents - Math.abs(feeCents));
    if (netAmountCents === 0) {
      continue;
    }

    const rawBalance = balanceIdx !== -1 ? (row[balanceIdx] ?? '').trim() : '';
    const balanceCents = rawBalance.length > 0 ? parseCsvMoneyToCents(rawBalance) : null;

    const rawProduct = sanitizeCsvLabel(
      productIdx !== -1 ? (row[productIdx] ?? '') : '',
      'Compte Courant',
      120,
    );
    const rawType = sanitizeCsvLabel(
      typeIdx !== -1 ? (row[typeIdx] ?? '') : '',
      'Opération Revolut',
      120,
    );
    const label = sanitizeCsvLabel(row[descriptionIdx] ?? '', rawType);

    const canonical = classifyRevolutAccountCanonical({
      nickname: rawProduct,
      detectedName: rawProduct,
      accountType: inferRevolutProductAccountType(rawProduct),
      externalRefMasked: rawProduct,
      currency: parsedCurrency.data,
    });

    parsedRows.push({
      rowIndex,
      canonicalRef: canonical.canonicalRef,
      canonicalNickname: canonical.canonicalNickname,
      canonicalAccountType: canonical.canonicalAccountType,
      currency: parsedCurrency.data,
      bookingDate: primaryDate.isoDate,
      valueDate: startedParsed?.isoDate ?? null,
      sortKey: primaryDate.sortKey,
      label,
      netAmountCents,
      balanceCents,
    });
  }

  const [firstParsed] = parsedRows;
  if (firstParsed === undefined) {
    throw new PdfUnreadableError(
      `Aucune opération Revolut terminée (EUR/USD) trouvée dans "${input.fileName}".`,
    );
  }

  const rowsByAccount = new Map<string, RevolutParsedRow[]>();
  for (const row of parsedRows) {
    const key = `${row.canonicalRef}|${row.currency}`;
    const bucket = rowsByAccount.get(key);
    if (bucket === undefined) {
      rowsByAccount.set(key, [row]);
    } else {
      bucket.push(row);
    }
  }

  const accounts: ParsedCsvAccount[] = [];
  const transactions: ParsedCsvTransaction[] = [];
  let minDate = firstParsed.bookingDate;
  let maxDate = firstParsed.bookingDate;

  for (const bucket of rowsByAccount.values()) {
    const isNewestFirst = inferBucketIsNewestFirst(
      bucket,
      (row) => row.netAmountCents,
      false,
    );

    const chronological = [...bucket].sort((a, b) => {
      if (a.sortKey !== b.sortKey) {
        return a.sortKey < b.sortKey ? -1 : 1;
      }
      return isNewestFirst ? b.rowIndex - a.rowIndex : a.rowIndex - b.rowIndex;
    });

    const first = chronological[0];
    const last = chronological[chronological.length - 1];
    if (first === undefined || last === undefined) {
      continue;
    }

    const lastWithBalance = findLastRowWithBalance(chronological);
    const sumCents = chronological.reduce((acc, r) => acc + r.netAmountCents, 0);
    const closingBalanceCents = lastWithBalance?.balanceCents ?? toCents(sumCents);
    const openingBalanceCents =
      first.balanceCents !== null
        ? toCents(first.balanceCents - first.netAmountCents)
        : null;

    accounts.push({
      detected_name: last.canonicalNickname,
      external_ref_masked: last.canonicalRef,
      account_type: last.canonicalAccountType,
      currency: last.currency,
      opening_balance_cents: openingBalanceCents,
      closing_balance_cents: closingBalanceCents,
    });

    for (const row of chronological) {
      if (row.bookingDate < minDate) minDate = row.bookingDate;
      if (row.bookingDate > maxDate) maxDate = row.bookingDate;
      transactions.push({
        account_ref_masked: row.canonicalRef,
        currency: row.currency,
        booking_date: row.bookingDate,
        value_date: row.valueDate,
        raw_label: row.label,
        clean_label: row.label,
        amount_cents: row.netAmountCents,
        statement_fx_rate_micro: null,
      });
    }
  }

  return {
    statement_period_start: minDate,
    statement_period_end: maxDate,
    accounts,
    transactions,
  };
}

function parseBoursoBankCsv(input: {
  readonly fileName: string;
  readonly normalizedHeaders: readonly string[];
  readonly dataRows: readonly (readonly string[])[];
}): ParsedCsvStatement {
  const dateOpIdx = findColumnIndex(input.normalizedHeaders, [
    'dateop',
    'date op',
    'date operation',
    'date comptable',
    'date',
  ]);
  const dateValIdx = findColumnIndex(input.normalizedHeaders, [
    'dateval',
    'date val',
    'date valeur',
    'date de valeur',
  ]);
  const labelIdx = findColumnIndex(input.normalizedHeaders, [
    'label',
    'libelle',
    'description',
    'operation',
  ]);
  const amountIdx = findColumnIndex(input.normalizedHeaders, ['amount', 'montant']);
  const debitIdx = findColumnIndex(input.normalizedHeaders, ['debit']);
  const creditIdx = findColumnIndex(input.normalizedHeaders, ['credit']);
  const accountNumIdx = findColumnIndex(input.normalizedHeaders, [
    'accountnum',
    'account num',
    'numero de compte',
    'num compte',
    'compte',
  ]);
  const accountLabelIdx = findColumnIndex(input.normalizedHeaders, [
    'accountlabel',
    'account label',
    'libelle compte',
    'nom compte',
  ]);
  const balanceIdx = findColumnIndex(input.normalizedHeaders, [
    'accountbalance',
    'account balance',
    'solde',
    'solde comptable',
  ]);
  const currencyIdx = findColumnIndex(input.normalizedHeaders, ['devise', 'currency']);

  const hasAmountSource = amountIdx !== -1 || (debitIdx !== -1 && creditIdx !== -1);
  if (dateOpIdx === -1 || labelIdx === -1 || !hasAmountSource) {
    throw new PdfUnreadableError(
      `En-têtes CSV BoursoBank non reconnus dans "${input.fileName}".`,
    );
  }

  interface BoursoParsedRow {
    readonly rowIndex: number;
    readonly accountRefMasked: string;
    readonly accountName: string;
    readonly accountType: AccountType;
    readonly currency: Currency;
    readonly bookingDate: string;
    readonly valueDate: string | null;
    readonly sortKey: string;
    readonly label: string;
    readonly amountCents: Cents;
    readonly balanceCents: Cents | null;
  }

  const parsedRows: BoursoParsedRow[] = [];

  for (let rowIndex = 0; rowIndex < input.dataRows.length; rowIndex += 1) {
    const row = input.dataRows[rowIndex];
    if (row === undefined) continue;

    const opDate = parseCsvDateAndSortKey(row[dateOpIdx] ?? '');
    if (opDate === null) {
      continue;
    }
    const valDate =
      dateValIdx !== -1 ? parseCsvDateAndSortKey(row[dateValIdx] ?? '') : null;

    let amountCents: Cents | null = null;
    if (amountIdx !== -1) {
      amountCents = parseCsvMoneyToCents(row[amountIdx] ?? '');
    } else {
      const debitRaw = (row[debitIdx] ?? '').trim();
      const creditRaw = (row[creditIdx] ?? '').trim();
      const debit = debitRaw.length > 0 ? parseCsvMoneyToCents(debitRaw) : toCents(0);
      const credit = creditRaw.length > 0 ? parseCsvMoneyToCents(creditRaw) : toCents(0);
      if (debit !== null && credit !== null) {
        amountCents = toCents(Math.abs(credit) - Math.abs(debit));
      }
    }
    if (amountCents === null || amountCents === 0) {
      continue;
    }

    const rawCurrency =
      (currencyIdx !== -1 ? row[currencyIdx] : undefined)?.trim().toUpperCase() || 'EUR';
    const parsedCurrency = CurrencySchema.safeParse(rawCurrency);
    if (!parsedCurrency.success) {
      continue;
    }

    const rawAccountLabel = sanitizeCsvLabel(
      accountLabelIdx !== -1 ? (row[accountLabelIdx] ?? '') : '',
      'Compte BoursoBank',
      120,
    );
    const inferred = inferAccountMetadata({
      bank: 'boursobank',
      fileName: input.fileName,
      textSample: rawAccountLabel,
    });
    const fallbackRef = `BOURSO-${inferred.accountType.toUpperCase()}-${parsedCurrency.data}`;
    const accountRefMasked = maskBoursoAccountRef(
      accountNumIdx !== -1 ? (row[accountNumIdx] ?? '') : '',
      fallbackRef,
    );

    const rawBalance = balanceIdx !== -1 ? (row[balanceIdx] ?? '').trim() : '';
    const balanceCents = rawBalance.length > 0 ? parseCsvMoneyToCents(rawBalance) : null;
    const label = sanitizeCsvLabel(row[labelIdx] ?? '', 'Opération BoursoBank');

    parsedRows.push({
      rowIndex,
      accountRefMasked,
      accountName: rawAccountLabel,
      accountType: inferred.accountType,
      currency: parsedCurrency.data,
      bookingDate: opDate.isoDate,
      valueDate: valDate?.isoDate ?? null,
      sortKey: opDate.sortKey,
      label,
      amountCents,
      balanceCents,
    });
  }

  const [firstParsed] = parsedRows;
  if (firstParsed === undefined) {
    throw new PdfUnreadableError(
      `Aucune opération BoursoBank valide (EUR/USD) trouvée dans "${input.fileName}".`,
    );
  }

  const rowsByAccount = new Map<string, BoursoParsedRow[]>();
  for (const row of parsedRows) {
    const key = `${row.accountRefMasked}|${row.currency}`;
    const bucket = rowsByAccount.get(key);
    if (bucket === undefined) {
      rowsByAccount.set(key, [row]);
    } else {
      bucket.push(row);
    }
  }

  const accounts: ParsedCsvAccount[] = [];
  const transactions: ParsedCsvTransaction[] = [];
  let minDate = firstParsed.bookingDate;
  let maxDate = firstParsed.bookingDate;

  for (const bucket of rowsByAccount.values()) {
    // BoursoBank exports are newest-first by default; infer from dates or balance progression
    const isNewestFirst = inferBucketIsNewestFirst(
      bucket,
      (row) => row.amountCents,
      true,
    );

    const chronological = [...bucket].sort((a, b) => {
      if (a.sortKey !== b.sortKey) {
        return a.sortKey < b.sortKey ? -1 : 1;
      }
      return isNewestFirst ? b.rowIndex - a.rowIndex : a.rowIndex - b.rowIndex;
    });

    const latestRow = chronological[chronological.length - 1];
    if (latestRow === undefined) {
      continue;
    }
    const latestWithBalance = findLastRowWithBalance(chronological);
    const sumCents = chronological.reduce((acc, r) => acc + r.amountCents, 0);

    accounts.push({
      detected_name: latestRow.accountName,
      external_ref_masked: latestRow.accountRefMasked,
      account_type: latestRow.accountType,
      currency: latestRow.currency,
      opening_balance_cents: null,
      closing_balance_cents: latestWithBalance?.balanceCents ?? toCents(sumCents),
    });

    for (const row of chronological) {
      if (row.bookingDate < minDate) minDate = row.bookingDate;
      if (row.bookingDate > maxDate) maxDate = row.bookingDate;
      transactions.push({
        account_ref_masked: row.accountRefMasked,
        currency: row.currency,
        booking_date: row.bookingDate,
        value_date: row.valueDate,
        raw_label: row.label,
        clean_label: row.label,
        amount_cents: row.amountCents,
        statement_fx_rate_micro: null,
      });
    }
  }

  return {
    statement_period_start: minDate,
    statement_period_end: maxDate,
    accounts,
    transactions,
  };
}

/**
 * Parses a Revolut or BoursoBank CSV bank statement deterministically in integer cents
 * without calling `pdfjs` or Gemini. Scans up to 10 leading rows to tolerate bank
 * metadata preambles before the header line.
 */
export function parseBankCsvStatement(input: {
  readonly bank: Bank;
  readonly fileName: string;
  readonly csvBytes: Uint8Array;
}): ParsedCsvStatement {
  const decoded = decodeCsvBytes(input.csvBytes);
  const rows = parseCsvRows(decoded);
  if (rows.length < 2) {
    throw new PdfUnreadableError(
      `Fichier CSV "${input.fileName}" vide ou sans lignes d'opérations.`,
    );
  }

  const maxScan = Math.min(rows.length - 1, MAX_PREAMBLE_HEADER_SCAN_ROWS);
  const matcher = input.bank === 'revolut' ? isRevolutHeader : isBoursoHeader;
  let headerRowIndex = 0;

  for (let i = 0; i < maxScan; i += 1) {
    const candidate = rows[i];
    if (candidate !== undefined && matcher(candidate.map(normalizeHeaderKey))) {
      headerRowIndex = i;
      break;
    }
  }

  const headerRow = rows[headerRowIndex];
  if (headerRow === undefined) {
    throw new PdfUnreadableError(
      `En-tête introuvable dans le fichier CSV "${input.fileName}".`,
    );
  }

  const normalizedHeaders = headerRow.map(normalizeHeaderKey);
  const dataRows = rows.slice(headerRowIndex + 1);

  if (input.bank === 'revolut') {
    return parseRevolutCsv({
      fileName: input.fileName,
      normalizedHeaders,
      dataRows,
    });
  }

  return parseBoursoBankCsv({
    fileName: input.fileName,
    normalizedHeaders,
    dataRows,
  });
}
