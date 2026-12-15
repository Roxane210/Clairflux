import { createHash } from 'node:crypto';
import {
  toSyncRevision,
  type AccountType,
  type ConsolidateRevolutResult,
  type Currency,
} from '@clairflux/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { NeonClients } from './client.js';
import {
  accountBalanceAnchors,
  accounts,
  categorizationRules,
  recurringSeries,
  transactionNotes,
  transactions,
} from './schema.js';

type NeonTx = Parameters<Parameters<NeonClients['poolDb']['transaction']>[0]>[0];

export interface CanonicalRevolutClassification {
  readonly canonicalRef: string;
  readonly canonicalAccountType: AccountType;
  readonly canonicalNickname: string;
}

const POCKET_PATTERN = /\b(?:pocket|pockets|coffre|vault|poche)\b/iu;
const INVEST_PATTERN = /\b(?:invest|investissement|trading|actions|bourse|stock)\b/iu;
const JUNIOR_PATTERN =
  /\b(?:appartenant\s+a|junior|<18|moins\s+de\s+18)\s+([a-z0-9_-]{2,32})/iu;

function normalizeAscii(value: string): string {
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

export function computeRevolutDedupHash(input: {
  readonly accountId: string;
  readonly currency: Currency;
  readonly bookingDate: string;
  readonly amountCents: number;
  readonly rawLabel: string;
  readonly occurrenceIndex: number;
}): string {
  const normalizedLabel = normalizeRevolutTxLabel(input.rawLabel);
  const safeLabel = normalizedLabel.length > 0 ? normalizedLabel : 'operation';
  const canonical = `${input.accountId}|${input.currency}|${input.bookingDate}|${input.amountCents}|${safeLabel}|${input.occurrenceIndex}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Classifies any Revolut account row into its canonical group identity so fragmented
 * historical statement accounts merge cleanly without touching BoursoBank.
 */
export function classifyRevolutAccountCanonical(input: {
  readonly nickname: string;
  readonly detectedName: string;
  readonly accountType: AccountType;
  readonly externalRefMasked: string;
  readonly currency: Currency;
}): CanonicalRevolutClassification {
  const asciiNick = normalizeAscii(input.nickname);
  const asciiDetected = normalizeAscii(input.detectedName);
  const asciiRef = normalizeAscii(input.externalRefMasked);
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
    const slug = normalizeAscii(holderCandidate)
      .toUpperCase()
      .replace(/[^A-Z0-9]+/gu, '')
      .slice(0, 20);
    if (slug.length > 0) {
      return {
        canonicalRef: `REVOLUT-JUNIOR-${slug}-${input.currency}`,
        canonicalAccountType: 'courant',
        canonicalNickname: `Compte ${holderCandidate} Revolut`,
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

async function allocateRevisionInTx(tx: NeonTx): Promise<number> {
  const res = await tx.execute(sql`SELECT nextval('sync_revision_seq')::bigint AS next_rev`);
  const raw = res.rows[0]?.['next_rev'];
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 1;
}

/**
 * Consolidates fragmented Revolut accounts in Neon inside a single ACID transaction:
 * - Groups active Revolut accounts by canonical identity (`REVOLUT-COURANT-EUR`, etc.)
 * - Reassigns balance anchors, categorization rules, and recurring series
 * - Deduplicates overlapping transactions while preserving notes & manual/rule/AI categories
 * - Recomputes `dedup_hash` in two passes to prevent `UNIQUE` constraint collisions
 * - Soft-deletes merged source accounts with disambiguated `external_ref_masked`
 */
export async function consolidateRevolutAccountsInTx(
  tx: NeonTx,
): Promise<ConsolidateRevolutResult> {
  const now = new Date();
  const revolutRows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.bank, 'revolut'), isNull(accounts.deletedAt)))
    .orderBy(asc(accounts.createdAt), asc(accounts.id));

  if (revolutRows.length === 0) {
    const rev = await allocateRevisionInTx(tx);
    return {
      groups_consolidated: 0,
      merged_accounts_count: 0,
      deduplicated_transactions_count: 0,
      reassigned_anchors_count: 0,
      remaining_revolut_accounts: 0,
      latest_revision: toSyncRevision(rev),
    };
  }

  const allAccountIds = revolutRows.map((a) => a.id);
  const txCountsRows = await tx
    .select({
      accountId: transactions.accountId,
      cnt: sql<number>`count(*)::int`,
    })
    .from(transactions)
    .where(and(inArray(transactions.accountId, allAccountIds), isNull(transactions.deletedAt)))
    .groupBy(transactions.accountId);

  const txCountByAccount = new Map<string, number>();
  for (const row of txCountsRows) {
    txCountByAccount.set(row.accountId, row.cnt);
  }

  type RevolutAccountRow = (typeof revolutRows)[number];
  interface AccountGroup {
    readonly classification: CanonicalRevolutClassification;
    readonly currency: Currency;
    readonly members: RevolutAccountRow[];
  }

  const groups = new Map<string, AccountGroup>();
  for (const acc of revolutRows) {
    const classification = classifyRevolutAccountCanonical({
      nickname: acc.nickname,
      detectedName: acc.detectedName,
      accountType: acc.accountType,
      externalRefMasked: acc.externalRefMasked,
      currency: acc.currency,
    });
    const groupKey = `${classification.canonicalRef}|${acc.currency}`;
    const existing = groups.get(groupKey);
    if (existing !== undefined) {
      existing.members.push(acc);
    } else {
      groups.set(groupKey, {
        classification,
        currency: acc.currency,
        members: [acc],
      });
    }
  }

  let groupsConsolidated = 0;
  let mergedAccountsCount = 0;
  let deduplicatedTxCount = 0;
  let reassignedAnchorsCount = 0;
  let latestRevision = 0;

  for (const group of groups.values()) {
    const { classification, members, currency } = group;
    const target = [...members].sort((a, b) => {
      const dateA = a.lastStatementClosingDate ?? '';
      const dateB = b.lastStatementClosingDate ?? '';
      if (dateA !== dateB) {
        return dateB.localeCompare(dateA);
      }
      const countA = txCountByAccount.get(a.id) ?? 0;
      const countB = txCountByAccount.get(b.id) ?? 0;
      if (countA !== countB) {
        return countB - countA;
      }
      const createdDelta = a.createdAt.getTime() - b.createdAt.getTime();
      if (createdDelta !== 0) {
        return createdDelta;
      }
      return a.id.localeCompare(b.id);
    })[0];

    if (!target) {
      continue;
    }

    const sources = members.filter((m) => m.id !== target.id);
    const needsCanonicalUpdate =
      target.externalRefMasked !== classification.canonicalRef ||
      target.accountType !== classification.canonicalAccountType ||
      target.nickname !== classification.canonicalNickname;

    if (sources.length === 0 && !needsCanonicalUpdate) {
      continue;
    }

    groupsConsolidated += 1;
    const sourceIds = sources.map((s) => s.id);
    const memberIds = members.map((m) => m.id);

    // 1. Determine latest closing balance & date across group members
    let bestClosingDate = target.lastStatementClosingDate;
    let bestBalanceCents = target.currentBalanceCents;
    let bestBalanceUpdatedAt = target.balanceUpdatedAt;
    for (const member of members) {
      if (
        member.lastStatementClosingDate !== null &&
        (bestClosingDate === null || member.lastStatementClosingDate > bestClosingDate)
      ) {
        bestClosingDate = member.lastStatementClosingDate;
        bestBalanceCents = member.currentBalanceCents;
        bestBalanceUpdatedAt = member.balanceUpdatedAt;
      }
    }

    if (sourceIds.length > 0) {
      // 2. Reassign balance anchors safely without colliding on (account_id, anchor_date)
      const allGroupAnchors = await tx
        .select()
        .from(accountBalanceAnchors)
        .where(
          and(
            inArray(accountBalanceAnchors.accountId, memberIds),
            isNull(accountBalanceAnchors.deletedAt),
          ),
        );

      const anchorsByDate = new Map<string, (typeof allGroupAnchors)[number][]>();
      for (const anchor of allGroupAnchors) {
        const list = anchorsByDate.get(anchor.anchorDate) ?? [];
        list.push(anchor);
        anchorsByDate.set(anchor.anchorDate, list);
      }

      for (const sameDateAnchors of anchorsByDate.values()) {
        const sorted = [...sameDateAnchors].sort(
          (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
        );
        const keeper = sorted[0];
        if (!keeper) continue;

        for (let idx = 1; idx < sorted.length; idx += 1) {
          const dup = sorted[idx];
          if (!dup) continue;
          const rev = await allocateRevisionInTx(tx);
          latestRevision = rev;
          await tx
            .update(accountBalanceAnchors)
            .set({ deletedAt: now, updatedAt: now, revision: rev })
            .where(eq(accountBalanceAnchors.id, dup.id));
        }

        if (keeper.accountId !== target.id) {
          const rev = await allocateRevisionInTx(tx);
          latestRevision = rev;
          await tx
            .update(accountBalanceAnchors)
            .set({ accountId: target.id, updatedAt: now, revision: rev })
            .where(eq(accountBalanceAnchors.id, keeper.id));
          reassignedAnchorsCount += 1;
        }
      }

      // 3. Reassign categorization rules and recurring series referencing source accounts
      const ruleRev = await allocateRevisionInTx(tx);
      latestRevision = ruleRev;
      await tx
        .update(categorizationRules)
        .set({ accountIdFilter: target.id, updatedAt: now, revision: ruleRev })
        .where(
          and(
            inArray(categorizationRules.accountIdFilter, sourceIds),
            isNull(categorizationRules.deletedAt),
          ),
        );

      const recurringRev = await allocateRevisionInTx(tx);
      latestRevision = recurringRev;
      await tx
        .update(recurringSeries)
        .set({ accountId: target.id, updatedAt: now, revision: recurringRev })
        .where(
          and(
            inArray(recurringSeries.accountId, sourceIds),
            isNull(recurringSeries.deletedAt),
          ),
        );

      // 4. Load active transactions & notes across all members for deduplication & account move
      const groupTxs = await tx
        .select()
        .from(transactions)
        .where(and(inArray(transactions.accountId, memberIds), isNull(transactions.deletedAt)))
        .orderBy(asc(transactions.bookingDate), asc(transactions.createdAt), asc(transactions.id));

      const groupTxIds = groupTxs.map((t) => t.id);
      const noteByTxId = new Map<string, typeof transactionNotes.$inferSelect>();
      if (groupTxIds.length > 0) {
        const notesRows = await tx
          .select()
          .from(transactionNotes)
          .where(
            and(
              inArray(transactionNotes.transactionId, groupTxIds),
              isNull(transactionNotes.deletedAt),
            ),
          );
        for (const note of notesRows) {
          noteByTxId.set(note.transactionId, note);
        }
      }

      // Deduplicate cross-account overlaps using logical signature
      const txsByLogicalKey = new Map<string, (typeof groupTxs)[number][]>();
      for (const txRow of groupTxs) {
        const logicalKey = `${txRow.currency}|${txRow.bookingDate}|${txRow.amountCents}|${normalizeRevolutTxLabel(txRow.rawLabel)}|${txRow.statementOccurrenceIndex}`;
        const bucket = txsByLogicalKey.get(logicalKey) ?? [];
        bucket.push(txRow);
        txsByLogicalKey.set(logicalKey, bucket);
      }

      const keepers: (typeof groupTxs)[number][] = [];
      for (const bucket of txsByLogicalKey.values()) {
        if (bucket.length === 1 && bucket[0]) {
          keepers.push(bucket[0]);
          continue;
        }
        const bestIdx = selectBestTransactionIndex(
          bucket.map((item) => ({
            hasNote: noteByTxId.has(item.id),
            isManualCategory: item.isManualCategory,
            categorySource: item.categorySource,
            transferGroupId: item.transferGroupId,
            createdAtMs: item.createdAt.getTime(),
          })),
        );
        const keeper = bucket[bestIdx] ?? bucket[0];
        if (!keeper) continue;
        keepers.push(keeper);

        for (let i = 0; i < bucket.length; i += 1) {
          if (i === bestIdx) continue;
          const dup = bucket[i];
          if (!dup) continue;

          const dupNote = noteByTxId.get(dup.id);
          if (dupNote !== undefined) {
            if (!noteByTxId.has(keeper.id)) {
              const noteRev = await allocateRevisionInTx(tx);
              latestRevision = noteRev;
              await tx
                .update(transactionNotes)
                .set({ transactionId: keeper.id, updatedAt: now, revision: noteRev })
                .where(eq(transactionNotes.id, dupNote.id));
              noteByTxId.set(keeper.id, dupNote);
            } else {
              const noteRev = await allocateRevisionInTx(tx);
              latestRevision = noteRev;
              await tx
                .update(transactionNotes)
                .set({ deletedAt: now, updatedAt: now, revision: noteRev })
                .where(eq(transactionNotes.id, dupNote.id));
            }
          }

          const dupRev = await allocateRevisionInTx(tx);
          latestRevision = dupRev;
          const dupHash = `${dup.dedupHash.slice(0, 48)}__dup_${dup.id.slice(0, 8)}`.slice(0, 64);
          await tx
            .update(transactions)
            .set({
              deletedAt: now,
              dedupHash: dupHash,
              updatedAt: now,
              revision: dupRev,
            })
            .where(eq(transactions.id, dup.id));
          deduplicatedTxCount += 1;
        }
      }

      // Also guard against any historical soft-deleted rows holding conflicting dedup_hash on target
      const txNeedingMove = keepers.filter((t) => t.accountId !== target.id);
      if (txNeedingMove.length > 0) {
        // Two-pass hash update to prevent transient UNIQUE collisions on dedup_hash
        for (const row of txNeedingMove) {
          await tx
            .update(transactions)
            .set({ dedupHash: `tmp_${row.id}`.slice(0, 64) })
            .where(eq(transactions.id, row.id));
        }

        const usedHashes = new Set<string>();
        const existingTargetHashes = await tx
          .select({ dedupHash: transactions.dedupHash })
          .from(transactions)
          .where(eq(transactions.accountId, target.id));
        for (const h of existingTargetHashes) {
          usedHashes.add(h.dedupHash);
        }
        for (const row of keepers) {
          if (row.accountId === target.id) {
            usedHashes.add(row.dedupHash);
          }
        }

        for (const row of txNeedingMove) {
          let occ = row.statementOccurrenceIndex;
          let nextHash = computeRevolutDedupHash({
            accountId: target.id,
            currency,
            bookingDate: row.bookingDate,
            amountCents: row.amountCents,
            rawLabel: row.rawLabel,
            occurrenceIndex: occ,
          });
          while (usedHashes.has(nextHash)) {
            occ += 1;
            nextHash = computeRevolutDedupHash({
              accountId: target.id,
              currency,
              bookingDate: row.bookingDate,
              amountCents: row.amountCents,
              rawLabel: row.rawLabel,
              occurrenceIndex: occ,
            });
          }
          usedHashes.add(nextHash);

          const txRev = await allocateRevisionInTx(tx);
          latestRevision = txRev;
          await tx
            .update(transactions)
            .set({
              accountId: target.id,
              statementOccurrenceIndex: occ,
              dedupHash: nextHash,
              updatedAt: now,
              revision: txRev,
            })
            .where(eq(transactions.id, row.id));
        }
      }

      // 5. Soft-delete source accounts AND disambiguate their external_ref_masked BEFORE updating target
      for (const source of sources) {
        const srcRev = await allocateRevisionInTx(tx);
        latestRevision = srcRev;
        const disambiguatedRef =
          `${source.externalRefMasked.slice(0, 48)}__m_${source.id.slice(0, 8)}`.slice(0, 64);
        await tx
          .update(accounts)
          .set({
            externalRefMasked: disambiguatedRef,
            isArchived: true,
            deletedAt: now,
            updatedAt: now,
            revision: srcRev,
          })
          .where(eq(accounts.id, source.id));
        mergedAccountsCount += 1;
      }
    }

    // 6. Disambiguate any soft-deleted account that might already occupy the canonical key
    const conflictingSoftDeleted = await tx
      .select({ id: accounts.id, externalRefMasked: accounts.externalRefMasked })
      .from(accounts)
      .where(
        and(
          eq(accounts.bank, 'revolut'),
          eq(accounts.externalRefMasked, classification.canonicalRef),
          eq(accounts.currency, currency),
          sql`deleted_at IS NOT NULL`,
        ),
      );
    for (const conflictAcc of conflictingSoftDeleted) {
      await tx
        .update(accounts)
        .set({
          externalRefMasked: `${conflictAcc.externalRefMasked.slice(0, 48)}__d_${conflictAcc.id.slice(0, 8)}`.slice(0, 64),
        })
        .where(eq(accounts.id, conflictAcc.id));
    }

    // 7. Update target account with canonical identity & latest balance
    const targetRev = await allocateRevisionInTx(tx);
    latestRevision = targetRev;
    await tx
      .update(accounts)
      .set({
        externalRefMasked: classification.canonicalRef,
        accountType: classification.canonicalAccountType,
        nickname: classification.canonicalNickname,
        detectedName: classification.canonicalNickname,
        currentBalanceCents: bestBalanceCents,
        balanceUpdatedAt: bestBalanceUpdatedAt,
        lastStatementClosingDate: bestClosingDate,
        updatedAt: now,
        revision: targetRev,
      })
      .where(eq(accounts.id, target.id));
  }

  const remainingRows = await tx
    .select({ cnt: sql<number>`count(*)::int` })
    .from(accounts)
    .where(and(eq(accounts.bank, 'revolut'), isNull(accounts.deletedAt)));

  if (latestRevision === 0) {
    latestRevision = await allocateRevisionInTx(tx);
  }

  return {
    groups_consolidated: groupsConsolidated,
    merged_accounts_count: mergedAccountsCount,
    deduplicated_transactions_count: deduplicatedTxCount,
    reassigned_anchors_count: reassignedAnchorsCount,
    remaining_revolut_accounts: remainingRows[0]?.cnt ?? 0,
    latest_revision: toSyncRevision(latestRevision),
  };
}
