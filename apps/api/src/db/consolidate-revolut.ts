import {
  classifyRevolutAccountCanonical,
  normalizeRevolutTxLabel,
  scoreTransactionRichness,
  selectBestTransactionIndex,
  toSyncRevision,
  type CanonicalRevolutClassification,
  type ConsolidateRevolutResult,
  type Currency,
  type RevolutTxScoreInput,
} from '@clairflux/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { NeonClients } from './client.js';
import { computeRevolutDedupHash, mergeAccountsInTx } from './merge-accounts.js';
import { accounts, fxRates, transactions } from './schema.js';

export {
  classifyRevolutAccountCanonical,
  computeRevolutDedupHash,
  normalizeRevolutTxLabel,
  scoreTransactionRichness,
  selectBestTransactionIndex,
  type CanonicalRevolutClassification,
  type RevolutTxScoreInput,
};

type NeonTx = Parameters<Parameters<NeonClients['poolDb']['transaction']>[0]>[0];

async function allocateRevisionInTx(tx: NeonTx): Promise<number> {
  const res = await tx.execute(sql`SELECT nextval('sync_revision_seq')::bigint AS next_rev`);
  const raw = res.rows[0]?.['next_rev'];
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 1;
}

/**
 * Consolidates fragmented Revolut accounts in Neon inside a single ACID transaction:
 * - Locks active Revolut accounts with `FOR UPDATE`
 * - Groups accounts by canonical identity (`REVOLUT-COURANT-EUR`, etc.)
 * - Delegates multi-account merging to `mergeAccountsInTx` (aliases, SHA-256 `DELETED|<id>`,
 *   self-transfer protection, anchors, rules, recurring series)
 * - Normalizes the surviving target account canonical reference, type, and nickname
 */
export async function consolidateRevolutAccountsInTx(
  tx: NeonTx,
): Promise<ConsolidateRevolutResult> {
  const now = new Date();
  const revolutRows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.bank, 'revolut'), isNull(accounts.deletedAt)))
    .orderBy(asc(accounts.id))
    .for('update');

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
  const [txCountsRows, fxRows] = await Promise.all([
    tx
      .select({
        accountId: transactions.accountId,
        cnt: sql<number>`count(*)::int`,
      })
      .from(transactions)
      .where(and(inArray(transactions.accountId, allAccountIds), isNull(transactions.deletedAt)))
      .groupBy(transactions.accountId),
    tx
      .select({ rateMicro: fxRates.rateMicro })
      .from(fxRates)
      .where(and(eq(fxRates.baseCurrency, 'USD'), eq(fxRates.quoteCurrency, 'EUR')))
      .orderBy(sql`${fxRates.rateDate} DESC`)
      .limit(1),
  ]);

  const usdRateMicro = fxRows[0]?.rateMicro ?? 924500;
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

    if (sources.length > 0) {
      const mergeOutcome = await mergeAccountsInTx(
        tx,
        {
          target_account_id: target.id as Parameters<typeof mergeAccountsInTx>[1]['target_account_id'],
          source_account_ids: sources.map(
            (s) => s.id as Parameters<typeof mergeAccountsInTx>[1]['source_account_ids'][number],
          ),
          balance_mode: 'latest_statement',
          target_nickname: classification.canonicalNickname,
          dry_run: false,
        },
        usdRateMicro,
      );
      if (mergeOutcome.ok) {
        mergedAccountsCount += mergeOutcome.data.merged_accounts_count;
        deduplicatedTxCount += mergeOutcome.data.deduplicated_transactions_count;
        reassignedAnchorsCount += mergeOutcome.data.reassigned_anchors_count;
        latestRevision = Math.max(latestRevision, mergeOutcome.data.latest_revision);
      }
    }

    // Disambiguate any soft-deleted account occupying the canonical key before updating target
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

    const targetRev = await allocateRevisionInTx(tx);
    latestRevision = Math.max(latestRevision, targetRev);
    await tx
      .update(accounts)
      .set({
        externalRefMasked: classification.canonicalRef,
        accountType: classification.canonicalAccountType,
        nickname: classification.canonicalNickname,
        detectedName: classification.canonicalNickname,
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
