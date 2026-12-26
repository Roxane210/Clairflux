import { createHash } from 'node:crypto';
import {
  convertToEurCents,
  normalizeRevolutTxLabel,
  parseAccountId,
  selectBestTransactionIndex,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type Currency,
  type MergeAccountsBody,
  type MergeAccountsResult,
} from '@clairflux/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { NeonClients } from './client.js';
import {
  accountAliases,
  accountBalanceAnchors,
  accounts,
  categorizationRules,
  recurringSeries,
  transactionNotes,
  transactions,
} from './schema.js';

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

type NeonTx = Parameters<Parameters<NeonClients['poolDb']['transaction']>[0]>[0];
type AccountDbRow = typeof accounts.$inferSelect;

export type MergeAccountsOutcome =
  | { readonly ok: true; readonly data: MergeAccountsResult }
  | {
      readonly ok: false;
      readonly reason: 'not_found' | 'validation_error';
      readonly message: string;
    };

/**
 * Computes canonical dedup_hash for a surviving active transaction on `targetAccountId`.
 */
export function computeMergedDedupHash(input: {
  readonly targetAccountId: string;
  readonly currency: Currency;
  readonly bookingDate: string;
  readonly amountCents: number;
  readonly rawLabel: string;
  readonly occurrenceIndex: number;
}): string {
  return computeRevolutDedupHash({
    accountId: input.targetAccountId,
    currency: input.currency,
    bookingDate: input.bookingDate,
    amountCents: input.amountCents,
    rawLabel: input.rawLabel,
    occurrenceIndex: input.occurrenceIndex,
  });
}

/**
 * Computes non-colliding canonical hash for soft-deleted transactions during account merge (`M1`).
 */
export function computeDeletedDedupHash(txId: string): string {
  return createHash('sha256').update(`DELETED|${txId}`, 'utf8').digest('hex');
}

/**
 * Picks the winning statement metadata row under `latest_statement` (`NULLS LAST`, tie -> `target` `m1`).
 */
export function pickLatestStatementAccount<
  T extends { readonly id: string; readonly lastStatementClosingDate: string | null },
>(target: T, members: readonly T[]): T {
  let winner = target;
  for (const candidate of members) {
    if (candidate.lastStatementClosingDate === null) {
      continue;
    }
    if (
      winner.lastStatementClosingDate === null ||
      candidate.lastStatementClosingDate > winner.lastStatementClosingDate
    ) {
      winner = candidate;
    }
  }
  return winner;
}

async function allocateRevisionInTx(tx: NeonTx): Promise<number> {
  const res = await tx.execute(sql`SELECT nextval('sync_revision_seq')::bigint AS next_rev`);
  const raw = res.rows[0]?.['next_rev'];
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error('Failed to allocate sync revision from sync_revision_seq');
  }
  return parsed;
}

function buildMappedTargetAccount(
  row: AccountDbRow,
  overrides: {
    readonly nickname: string;
    readonly currentBalanceCents: number;
    readonly balanceUpdatedAt: Date | null;
    readonly revision: number;
    readonly updatedAt: Date;
  },
  usdRateMicro: number,
) {
  const nativeBalance = toCents(overrides.currentBalanceCents);
  const eurBalance =
    row.currency === 'EUR'
      ? nativeBalance
      : convertToEurCents(nativeBalance, toFxRateMicro(usdRateMicro));

  return {
    id: parseAccountId(row.id),
    bank: row.bank,
    account_type: row.accountType,
    nickname: overrides.nickname,
    external_ref_masked: row.externalRefMasked,
    currency: row.currency,
    current_balance_cents: nativeBalance,
    current_balance_eur_cents: eurBalance,
    balance_updated_at:
      overrides.balanceUpdatedAt !== null ? overrides.balanceUpdatedAt.toISOString() : null,
    revision: toSyncRevision(overrides.revision),
    updated_at: overrides.updatedAt.toISOString(),
  };
}

/**
 * Merges one or more source accounts of identical bank + currency into `target_account_id`.
 * Supports read-only `dry_run` preview and full transactional deduplication, alias routing,
 * self-transfer cleanup (`M1`), and Delta Sync revision updates (`B2`).
 */
export async function mergeAccountsInTx(
  tx: NeonTx,
  input: MergeAccountsBody,
  usdRateMicro: number,
): Promise<MergeAccountsOutcome> {
  const memberIds = [input.target_account_id, ...input.source_account_ids].sort((a, b) =>
    a.localeCompare(b),
  );

  const lockedRows = await tx
    .select()
    .from(accounts)
    .where(and(inArray(accounts.id, memberIds), isNull(accounts.deletedAt)))
    .orderBy(asc(accounts.id))
    .for('update');

  const rowById = new Map(lockedRows.map((r) => [r.id, r]));
  const target = rowById.get(input.target_account_id);
  if (target === undefined) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'Le compte cible sélectionné est introuvable ou a déjà été supprimé.',
    };
  }

  const sources: AccountDbRow[] = [];
  for (const sourceId of input.source_account_ids) {
    const sourceRow = rowById.get(sourceId);
    if (sourceRow === undefined) {
      return {
        ok: false,
        reason: 'not_found',
        message: 'Un ou plusieurs comptes à fusionner sont introuvables ou déjà supprimés.',
      };
    }
    if (sourceRow.bank !== target.bank || sourceRow.currency !== target.currency) {
      return {
        ok: false,
        reason: 'validation_error',
        message:
          'La fusion est limitée aux comptes de la même banque et de la même devise.',
      };
    }
    sources.push(sourceRow);
  }

  const allMembers = [target, ...sources];
  const sourceIds = sources.map((s) => s.id);
  const now = new Date();
  const nextNickname = input.target_nickname ?? target.nickname;

  let nextBalanceCents = target.currentBalanceCents;
  let nextBalanceUpdatedAt = target.balanceUpdatedAt;
  let nextClosingDate = target.lastStatementClosingDate;

  if (input.balance_mode === 'sum_balances') {
    const sumBigInt = allMembers.reduce((acc, m) => acc + BigInt(m.currentBalanceCents), 0n);
    const sumNumeric = Number(sumBigInt);
    if (!Number.isSafeInteger(sumNumeric)) {
      return {
        ok: false,
        reason: 'validation_error',
        message: 'Dépassement de capacité lors de l’addition des soldes.',
      };
    }
    nextBalanceCents = sumNumeric === 0 ? 0 : sumNumeric;
    nextBalanceUpdatedAt = now;
    const latestMeta = pickLatestStatementAccount(target, allMembers);
    nextClosingDate = latestMeta.lastStatementClosingDate;
  } else {
    const latestMeta = pickLatestStatementAccount(target, allMembers);
    nextBalanceCents = latestMeta.currentBalanceCents;
    nextBalanceUpdatedAt = latestMeta.balanceUpdatedAt;
    nextClosingDate = latestMeta.lastStatementClosingDate;
  }

  // Analyze anchors, transactions, notes and self-transfers for both dry_run and live merge
  const allAnchors = await tx
    .select()
    .from(accountBalanceAnchors)
    .where(
      and(
        inArray(accountBalanceAnchors.accountId, memberIds),
        isNull(accountBalanceAnchors.deletedAt),
      ),
    );

  const anchorsByDate = new Map<string, (typeof allAnchors)[number][]>();
  for (const anchor of allAnchors) {
    const list = anchorsByDate.get(anchor.anchorDate) ?? [];
    list.push(anchor);
    anchorsByDate.set(anchor.anchorDate, list);
  }

  let reassignedAnchorsCount = 0;
  for (const sameDateAnchors of anchorsByDate.values()) {
    const sorted = [...sameDateAnchors].sort((a, b) => {
      if (a.accountId === target.id && b.accountId !== target.id) return -1;
      if (b.accountId === target.id && a.accountId !== target.id) return 1;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });
    const keeper = sorted[0];
    if (keeper !== undefined && keeper.accountId !== target.id) {
      reassignedAnchorsCount += 1;
    }
  }

  const allTxs = await tx
    .select()
    .from(transactions)
    .where(inArray(transactions.accountId, memberIds))
    .orderBy(asc(transactions.bookingDate), asc(transactions.createdAt), asc(transactions.id));

  const activeTxs = allTxs.filter((t) => t.deletedAt === null);
  const historicalDeletedTxs = allTxs.filter((t) => t.deletedAt !== null);
  const activeTxIds = activeTxs.map((t) => t.id);

  const noteByTxId = new Map<string, typeof transactionNotes.$inferSelect>();
  if (activeTxIds.length > 0) {
    const noteRows = await tx
      .select()
      .from(transactionNotes)
      .where(
        and(
          inArray(transactionNotes.transactionId, activeTxIds),
          isNull(transactionNotes.deletedAt),
        ),
      );
    for (const n of noteRows) {
      noteByTxId.set(n.transactionId, n);
    }
  }

  // Logical dedup signature preserving intra-account duplicates via (accountId + signature + intraIdx)
  const intraCounterByAccSig = new Map<string, number>();
  const txsByLogicalKey = new Map<string, (typeof activeTxs)[number][]>();
  for (const row of activeTxs) {
    const baseSig = `${row.currency}|${row.bookingDate}|${row.amountCents}|${normalizeRevolutTxLabel(row.rawLabel)}`;
    const intraKey = `${row.accountId}|${baseSig}`;
    const intraIdx = intraCounterByAccSig.get(intraKey) ?? 0;
    intraCounterByAccSig.set(intraKey, intraIdx + 1);

    const bucketKey = `${baseSig}|${intraIdx}`;
    const bucket = txsByLogicalKey.get(bucketKey) ?? [];
    bucket.push(row);
    txsByLogicalKey.set(bucketKey, bucket);
  }

  interface DedupDecision {
    readonly keeper: (typeof activeTxs)[number];
    readonly duplicates: readonly (typeof activeTxs)[number][];
  }

  const decisions: DedupDecision[] = [];
  let deduplicatedCount = 0;
  let reassignedTxCount = 0;

  for (const bucket of txsByLogicalKey.values()) {
    const bestIdx =
      bucket.length === 1
        ? 0
        : selectBestTransactionIndex(
            bucket.map((item) => ({
              hasNote: noteByTxId.has(item.id),
              isManualCategory: item.isManualCategory,
              categorySource: item.categorySource,
              transferGroupId: item.transferGroupId,
              createdAtMs: item.createdAt.getTime(),
            })),
          );
    const keeper = bucket[bestIdx] ?? bucket[0];
    if (keeper === undefined) continue;
    const duplicates = bucket.filter((_, idx) => idx !== bestIdx);
    deduplicatedCount += duplicates.length;
    if (keeper.accountId !== target.id) {
      reassignedTxCount += 1;
    }
    decisions.push({ keeper, duplicates });
  }

  if (input.dry_run) {
    return {
      ok: true,
      data: {
        dry_run: true,
        target_account: buildMappedTargetAccount(
          target,
          {
            nickname: nextNickname,
            currentBalanceCents: nextBalanceCents,
            balanceUpdatedAt: nextBalanceUpdatedAt,
            revision: target.revision,
            updatedAt: target.updatedAt,
          },
          usdRateMicro,
        ),
        merged_accounts_count: sources.length,
        reassigned_transactions_count: reassignedTxCount,
        deduplicated_transactions_count: deduplicatedCount,
        reassigned_anchors_count: reassignedAnchorsCount,
        created_aliases_count: sources.length,
        latest_revision: toSyncRevision(target.revision),
      },
    };
  }

  let latestRevision = target.revision;

  // 1. Re-root any existing aliases pointing to sources, then create aliases for sources
  await tx
    .update(accountAliases)
    .set({ targetAccountId: target.id })
    .where(inArray(accountAliases.targetAccountId, sourceIds));

  for (const source of sources) {
    await tx
      .insert(accountAliases)
      .values({
        bank: source.bank,
        externalRefMasked: source.externalRefMasked,
        currency: source.currency,
        targetAccountId: target.id,
        detectedNameSample: source.detectedName,
        createdAt: now,
      })
      .onConflictDoUpdate({
        target: [accountAliases.bank, accountAliases.externalRefMasked, accountAliases.currency],
        set: {
          targetAccountId: target.id,
          detectedNameSample: source.detectedName,
        },
      });
  }

  // 2. Migrate anchors cleanly without (account_id, anchor_date) conflicts
  for (const sameDateAnchors of anchorsByDate.values()) {
    const sorted = [...sameDateAnchors].sort((a, b) => {
      if (a.accountId === target.id && b.accountId !== target.id) return -1;
      if (b.accountId === target.id && a.accountId !== target.id) return 1;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });
    const keeper = sorted[0];
    if (keeper === undefined) continue;

    for (let idx = 1; idx < sorted.length; idx += 1) {
      const dup = sorted[idx];
      if (dup === undefined) continue;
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
    }
  }

  // 3. Migrate categorization_rules and recurring_series with Delta revision updates
  const rulesRev = await allocateRevisionInTx(tx);
  latestRevision = rulesRev;
  await tx
    .update(categorizationRules)
    .set({ accountIdFilter: target.id, updatedAt: now, revision: rulesRev })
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
    .where(and(inArray(recurringSeries.accountId, sourceIds), isNull(recurringSeries.deletedAt)));

  // 4. Disambiguate existing soft-deleted rows & duplicate losers (M1)
  for (const delRow of historicalDeletedTxs) {
    const deletedHash = computeDeletedDedupHash(delRow.id);
    if (delRow.dedupHash !== deletedHash) {
      await tx
        .update(transactions)
        .set({ dedupHash: deletedHash })
        .where(eq(transactions.id, delRow.id));
    }
  }

  const touchedTransferGroups = new Set<string>();
  for (const { keeper, duplicates } of decisions) {
    if (keeper.transferGroupId !== null) {
      touchedTransferGroups.add(keeper.transferGroupId);
    }
    for (const dup of duplicates) {
      if (dup.transferGroupId !== null) {
        touchedTransferGroups.add(dup.transferGroupId);
      }
      const dupNote = noteByTxId.get(dup.id);
      if (dupNote !== undefined) {
        const noteRev = await allocateRevisionInTx(tx);
        latestRevision = noteRev;
        if (!noteByTxId.has(keeper.id)) {
          await tx
            .update(transactionNotes)
            .set({ transactionId: keeper.id, updatedAt: now, revision: noteRev })
            .where(eq(transactionNotes.id, dupNote.id));
          noteByTxId.set(keeper.id, dupNote);
        } else {
          await tx
            .update(transactionNotes)
            .set({ deletedAt: now, updatedAt: now, revision: noteRev })
            .where(eq(transactionNotes.id, dupNote.id));
        }
      }
      const dupRev = await allocateRevisionInTx(tx);
      latestRevision = dupRev;
      await tx
        .update(transactions)
        .set({
          deletedAt: now,
          dedupHash: computeDeletedDedupHash(dup.id),
          updatedAt: now,
          revision: dupRev,
        })
        .where(eq(transactions.id, dup.id));
    }
  }

  // Pass 1 & 2 planning: canonical 1-based dedup_hash on target_account_id
  const keepersSorted = decisions
    .map((d) => d.keeper)
    .sort((a, b) => {
      const aTarget = a.accountId === target.id ? 0 : 1;
      const bTarget = b.accountId === target.id ? 0 : 1;
      if (aTarget !== bTarget) return aTarget - bTarget;
      if (a.bookingDate !== b.bookingDate) return a.bookingDate.localeCompare(b.bookingDate);
      const createdDiff = a.createdAt.getTime() - b.createdAt.getTime();
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    });

  const targetOccCounter = new Map<string, number>();
  const plannedUpdates: Array<{
    readonly row: (typeof keepersSorted)[number];
    readonly occIndex: number;
    readonly canonicalHash: string;
    readonly needsUpdate: boolean;
  }> = [];

  for (const row of keepersSorted) {
    const sig = `${row.currency}|${row.bookingDate}|${row.amountCents}|${normalizeRevolutTxLabel(row.rawLabel)}`;
    const occIndex = (targetOccCounter.get(sig) ?? 0) + 1;
    targetOccCounter.set(sig, occIndex);

    const canonicalHash = computeMergedDedupHash({
      targetAccountId: target.id,
      currency: row.currency,
      bookingDate: row.bookingDate,
      amountCents: row.amountCents,
      rawLabel: row.rawLabel,
      occurrenceIndex: occIndex,
    });

    const needsUpdate =
      row.accountId !== target.id ||
      row.dedupHash !== canonicalHash ||
      row.statementOccurrenceIndex !== occIndex;

    plannedUpdates.push({ row, occIndex, canonicalHash, needsUpdate });
  }

  // Pass 1 & 2: bulk SQL updates in chunks of 400 to prevent transient UNIQUE collisions & N+1 latency
  const pendingMoves = plannedUpdates.filter((item) => item.needsUpdate);
  const CHUNK_SIZE = 400;
  for (let start = 0; start < pendingMoves.length; start += CHUNK_SIZE) {
    const slice = pendingMoves.slice(start, start + CHUNK_SIZE);
    const tmpValues = slice.map(
      (item) => sql`(${item.row.id}::uuid, ${`tmp_${item.row.id}`.slice(0, 64)})`,
    );
    await tx.execute(
      sql`UPDATE transactions AS t SET dedup_hash = v.tmp_hash FROM (VALUES ${sql.join(tmpValues, sql`, `)}) AS v(id, tmp_hash) WHERE t.id = v.id`,
    );

    const finalValues = slice.map(
      (item) =>
        sql`(${item.row.id}::uuid, ${target.id}::uuid, ${item.occIndex}::integer, ${item.canonicalHash})`,
    );
    const revRes = await tx.execute(
      sql`UPDATE transactions AS t SET account_id = v.target_id, statement_occurrence_index = v.occ_index, dedup_hash = v.canonical_hash, updated_at = ${now}, revision = nextval('sync_revision_seq') FROM (VALUES ${sql.join(finalValues, sql`, `)}) AS v(id, target_id, occ_index, canonical_hash) WHERE t.id = v.id RETURNING t.revision`,
    );
    for (const r of revRes.rows) {
      const revNum = typeof r['revision'] === 'number' ? r['revision'] : Number(r['revision']);
      if (Number.isSafeInteger(revNum) && revNum > latestRevision) {
        latestRevision = revNum;
      }
    }
  }

  // 5. Dissolve intra-account self-transfers created by merge while preserving is_internal_transfer = true (M1)
  if (touchedTransferGroups.size > 0) {
    const groupIds = [...touchedTransferGroups];
    const groupRows = await tx
      .select({
        id: transactions.id,
        accountId: transactions.accountId,
        transferGroupId: transactions.transferGroupId,
      })
      .from(transactions)
      .where(
        and(inArray(transactions.transferGroupId, groupIds), isNull(transactions.deletedAt)),
      );

    const accountsByGroup = new Map<string, Set<string>>();
    for (const gr of groupRows) {
      if (gr.transferGroupId === null) continue;
      const set = accountsByGroup.get(gr.transferGroupId) ?? new Set<string>();
      set.add(gr.accountId);
      accountsByGroup.set(gr.transferGroupId, set);
    }

    const groupsToDissolve: string[] = [];
    for (const [gid, acctSet] of accountsByGroup.entries()) {
      if (acctSet.size === 1 && acctSet.has(target.id)) {
        groupsToDissolve.push(gid);
      }
    }

    if (groupsToDissolve.length > 0) {
      const dissolveRev = await allocateRevisionInTx(tx);
      latestRevision = dissolveRev;
      await tx
        .update(transactions)
        .set({
          transferGroupId: null,
          isManualTransferOverride: true,
          updatedAt: now,
          revision: dissolveRev,
        })
        .where(
          and(
            inArray(transactions.transferGroupId, groupsToDissolve),
            isNull(transactions.deletedAt),
          ),
        );
    }
  }

  // 6. Soft-delete source accounts with disambiguated external_ref_masked and Delta revision (B2)
  for (const source of sources) {
    const srcRev = await allocateRevisionInTx(tx);
    latestRevision = srcRev;
    const disambiguatedRef =
      `MERGED_${source.id.replace(/-/gu, '').slice(0, 10)}_${source.externalRefMasked}`.slice(
        0,
        64,
      );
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
  }

  // 7. Update target account balance, nickname, closing date & Delta revision
  const targetRev = await allocateRevisionInTx(tx);
  latestRevision = targetRev;
  const updatedTargets = await tx
    .update(accounts)
    .set({
      nickname: nextNickname,
      currentBalanceCents: nextBalanceCents,
      balanceUpdatedAt: nextBalanceUpdatedAt,
      lastStatementClosingDate: nextClosingDate,
      updatedAt: now,
      revision: targetRev,
    })
    .where(eq(accounts.id, target.id))
    .returning();

  const updatedTargetRow = updatedTargets[0] ?? target;

  return {
    ok: true,
    data: {
      dry_run: false,
      target_account: buildMappedTargetAccount(
        updatedTargetRow,
        {
          nickname: nextNickname,
          currentBalanceCents: nextBalanceCents,
          balanceUpdatedAt: nextBalanceUpdatedAt,
          revision: targetRev,
          updatedAt: now,
        },
        usdRateMicro,
      ),
      merged_accounts_count: sources.length,
      reassigned_transactions_count: reassignedTxCount,
      deduplicated_transactions_count: deduplicatedCount,
      reassigned_anchors_count: reassignedAnchorsCount,
      created_aliases_count: sources.length,
      latest_revision: toSyncRevision(latestRevision),
    },
  };
}
