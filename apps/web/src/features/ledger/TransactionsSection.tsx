import {
  formatMoney,
  type Account,
  type AiReviewItem,
  type AiRuleSuggestion,
  type CategorizationRule,
  type Category,
  type DetectedTransferPair,
  type ResolveAiReviewDecision,
  type ResolveTransferPairBody,
  type RuleId,
  type Transaction,
  type TransactionId,
  type TransactionNote,
} from '@clairflux/shared';
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import type {
  AiActionResult,
  CategoryActionResult,
  CreateCategoryInput,
  DeleteCategoryInput,
  MergeCategoryInput,
  TransferActionResult,
  UpdateCategoryInput,
} from '../../offline/useOfflineStore';
import {
  ACCOUNT_TYPE_LABELS,
  BANK_LABELS,
  isTransactionInBounds,
  type CurrencyViewMode,
  type DashboardBankFilter,
  type ResolvedDateBounds,
  type TransactionsSubTab,
} from '../dashboard/types';
import { AiReviewTab } from './AiReviewTab';
import { CategoriesTab } from './CategoriesTab';
import { exportTransactionsToCsv } from './csvExport';
import { RulesTab, type SaveRuleInput } from './RulesTab';
import { useIsDesktopViewport } from '../../ui/useIsDesktopViewport';

export interface LedgerCrossNavigationFilter {
  readonly label: string;
  readonly categoryNames: readonly string[];
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly sourceTab: 'overview' | 'budget';
}

export function matchesCrossNavigationFilter(
  tx: Transaction,
  filter: LedgerCrossNavigationFilter,
): boolean {
  if (tx.booking_date < filter.dateFrom || tx.booking_date > filter.dateTo) {
    return false;
  }
  const normalizedTarget = filter.categoryNames.map((name) => name.trim().toLowerCase());
  return normalizedTarget.includes(tx.category.trim().toLowerCase());
}

export interface TransactionsSectionProps {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly notes: readonly TransactionNote[];
  readonly rules: readonly CategorizationRule[];
  readonly categories?: readonly Category[] | undefined;
  readonly aiReviewItems?: readonly AiReviewItem[] | undefined;
  readonly aiRuleSuggestions?: readonly AiRuleSuggestion[] | undefined;
  readonly pendingAiReviewCount?: number | undefined;
  readonly isAiLoading?: boolean | undefined;
  readonly activeSubTab: TransactionsSubTab;
  readonly onChangeSubTab: (subTab: TransactionsSubTab) => void;
  readonly currencyMode: CurrencyViewMode;
  readonly bankFilter: DashboardBankFilter;
  readonly dateBounds?: ResolvedDateBounds | undefined;
  readonly crossNavFilter?: LedgerCrossNavigationFilter | null | undefined;
  readonly onClearCrossNavFilter?: (() => void) | undefined;
  readonly onReturnFromCrossNav?: ((sourceTab: 'overview' | 'budget') => void) | undefined;
  readonly isOnline: boolean;
  readonly rulePrefillPattern: string;
  readonly onSelectTransaction: (transactionId: TransactionId) => void;
  readonly onSaveRule: (input: SaveRuleInput) => void;
  readonly onReorderRule: (ruleId: RuleId, direction: 'up' | 'down') => void;
  readonly onToggleRule: (ruleId: RuleId) => void;
  readonly onReapplyRules: () => void;
  readonly onCreateCategory: (input: CreateCategoryInput) => Promise<CategoryActionResult>;
  readonly onUpdateCategory: (input: UpdateCategoryInput) => Promise<CategoryActionResult>;
  readonly onMergeCategory: (input: MergeCategoryInput) => Promise<CategoryActionResult>;
  readonly onDeleteCategory: (input: DeleteCategoryInput) => Promise<CategoryActionResult>;
  readonly onRefreshAiReviewQueue?: (() => void) | undefined;
  readonly onResolveAiReviewDecisions?:
    | ((decisions: readonly ResolveAiReviewDecision[]) => Promise<AiActionResult>)
    | undefined;
  readonly onAcceptAiRuleSuggestion?: ((id: string) => Promise<AiActionResult>) | undefined;
  readonly onDismissAiRuleSuggestion?: ((id: string) => Promise<AiActionResult>) | undefined;
  readonly pendingTransferPairs?: readonly DetectedTransferPair[] | undefined;
  readonly onReconcileTransfers?: (() => Promise<TransferActionResult>) | undefined;
  readonly onResolveTransferPair?:
    | ((payload: ResolveTransferPairBody) => Promise<TransferActionResult>)
    | undefined;
  readonly onUnmarkTransferGroup?: ((transferGroupId: string) => Promise<TransferActionResult>) | undefined;
}

function formatCategorySourceSuffix(tx: Transaction): string {
  switch (tx.category_source) {
    case 'manual':
      return ' · Manuel';
    case 'rule':
      return ' · Règle';
    case 'ai_auto':
      return ' · IA';
    case 'ai_validated':
      return ' · IA validée';
    case 'uncategorized':
    case undefined:
      return tx.is_manual_category ? ' · Manuel' : '';
  }
}

const BAR_STYLE = {
  padding: '16px',
  borderBlockEnd: '1px solid var(--border-subtle)',
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '12px',
} as const;

export const TransactionsSection = memo(function TransactionsSection({
  accounts,
  transactions,
  notes,
  rules,
  categories,
  aiReviewItems = [],
  aiRuleSuggestions = [],
  pendingAiReviewCount = 0,
  isAiLoading = false,
  activeSubTab,
  onChangeSubTab,
  currencyMode,
  bankFilter,
  dateBounds,
  crossNavFilter = null,
  onClearCrossNavFilter,
  onReturnFromCrossNav,
  isOnline,
  rulePrefillPattern,
  onSelectTransaction,
  onSaveRule,
  onReorderRule,
  onToggleRule,
  onReapplyRules,
  onCreateCategory,
  onUpdateCategory,
  onMergeCategory,
  onDeleteCategory,
  onRefreshAiReviewQueue,
  onResolveAiReviewDecisions,
  onAcceptAiRuleSuggestion,
  onDismissAiRuleSuggestion,
  pendingTransferPairs = [],
  onReconcileTransfers,
  onResolveTransferPair,
  onUnmarkTransferGroup,
}: TransactionsSectionProps): ReactElement {
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyWithNotes, setOnlyWithNotes] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState<number>(150);
  const deferredSearch = useDeferredValue(searchQuery);
  const isDesktop = useIsDesktopViewport();

  useEffect(() => {
    setVisibleLimit(150);
  }, [bankFilter, currencyMode, crossNavFilter, dateBounds, onlyWithNotes, deferredSearch]);

  const accountsById = useMemo(() => new Map(accounts.map((acc) => [acc.id, acc])), [accounts]);
  const notesByTxId = useMemo(() => new Map(notes.map((n) => [n.transaction_id, n])), [notes]);

  const filteredTransactions = useMemo(() => {
    const query = deferredSearch.trim().toLowerCase();
    return transactions.filter((tx) => {
      if (bankFilter !== 'all' && tx.bank !== bankFilter) return false;
      if (currencyMode === 'usd_only' && tx.currency !== 'USD') return false;
      if (crossNavFilter !== null) {
        if (!matchesCrossNavigationFilter(tx, crossNavFilter)) return false;
      } else if (dateBounds !== undefined && !isTransactionInBounds(tx, dateBounds)) {
        return false;
      }
      const note = notesByTxId.get(tx.id);
      if (onlyWithNotes && !note) return false;
      if (query.length === 0) return true;
      const account = accountsById.get(tx.account_id);
      return (
        tx.clean_label.toLowerCase().includes(query) ||
        tx.raw_label.toLowerCase().includes(query) ||
        tx.category.toLowerCase().includes(query) ||
        BANK_LABELS[tx.bank].toLowerCase().includes(query) ||
        (account?.nickname.toLowerCase().includes(query) ?? false) ||
        (note?.content.toLowerCase().includes(query) ?? false)
      );
    });
  }, [
    transactions,
    bankFilter,
    currencyMode,
    crossNavFilter,
    dateBounds,
    onlyWithNotes,
    deferredSearch,
    notesByTxId,
    accountsById,
  ]);

  const visibleTransactions = useMemo(
    () => filteredTransactions.slice(0, visibleLimit),
    [filteredTransactions, visibleLimit],
  );

  const handleExportCsv = useCallback((): void => {
    const csv = exportTransactionsToCsv(filteredTransactions, accounts, notes);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `clairflux-operations-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }, [filteredTransactions, accounts, notes]);

  return (
    <section className="cf-surface cf-ledger-container" aria-labelledby="ledger-heading">
      <div style={BAR_STYLE}>
        <div>
          <h2 id="ledger-heading" tabIndex={-1} style={{ fontSize: '1.125rem' }}>
            Grand livre des opérations
          </h2>
          <p className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
            {filteredTransactions.length} opération(s) affichée(s)
            {crossNavFilter !== null
              ? ` · ${crossNavFilter.label} (${crossNavFilter.dateFrom} → ${crossNavFilter.dateTo})`
              : dateBounds !== undefined
                ? ` · ${dateBounds.label}`
                : ''}
          </p>
        </div>
        <div className="cf-scope-bar" role="group" aria-label="Sous-onglets du grand livre">
          <button type="button" className="cf-pill-btn" aria-pressed={activeSubTab === 'operations'} onClick={() => onChangeSubTab('operations')}>
            Opérations
          </button>
          <button type="button" className="cf-pill-btn" aria-pressed={activeSubTab === 'review'} onClick={() => onChangeSubTab('review')}>
            À réviser (IA){pendingAiReviewCount > 0 ? ` (${pendingAiReviewCount})` : ''}
          </button>
          <button type="button" className="cf-pill-btn" aria-pressed={activeSubTab === 'rules'} onClick={() => onChangeSubTab('rules')}>
            Règles de catégorisation
          </button>
          <button type="button" className="cf-pill-btn" aria-pressed={activeSubTab === 'categories'} onClick={() => onChangeSubTab('categories')}>
            Catégories
          </button>
        </div>
      </div>

      {activeSubTab === 'rules' ? (
        <RulesTab
          accounts={accounts}
          transactions={transactions}
          rules={rules}
          categories={categories}
          isOnline={isOnline}
          rulePrefillPattern={rulePrefillPattern}
          onSaveRule={onSaveRule}
          onReorderRule={onReorderRule}
          onToggleRule={onToggleRule}
          onReapplyRules={onReapplyRules}
        />
      ) : activeSubTab === 'review' ? (
        <AiReviewTab
          items={aiReviewItems}
          suggestions={aiRuleSuggestions}
          accounts={accounts}
          transactions={transactions}
          pendingTransferPairs={pendingTransferPairs}
          categories={categories}
          isOnline={isOnline}
          isAiLoading={isAiLoading}
          onRefreshQueue={onRefreshAiReviewQueue ?? (() => undefined)}
          onResolveDecisions={
            onResolveAiReviewDecisions ??
            (async () => ({ ok: false, message: 'Action IA indisponible.' }))
          }
          onAcceptSuggestion={
            onAcceptAiRuleSuggestion ??
            (async () => ({ ok: false, message: 'Action IA indisponible.' }))
          }
          onDismissSuggestion={
            onDismissAiRuleSuggestion ??
            (async () => ({ ok: false, message: 'Action IA indisponible.' }))
          }
          onReconcileTransfers={onReconcileTransfers}
          onResolveTransferPair={onResolveTransferPair}
          onUnmarkTransferGroup={onUnmarkTransferGroup}
        />
      ) : activeSubTab === 'categories' ? (
        <CategoriesTab
          categories={categories}
          isOnline={isOnline}
          onCreateCategory={onCreateCategory}
          onUpdateCategory={onUpdateCategory}
          onMergeCategory={onMergeCategory}
          onDeleteCategory={onDeleteCategory}
        />
      ) : (
        <>
          {crossNavFilter !== null ? (
            <div
              role="region"
              aria-label="Filtre actif depuis Budget ou Synthèse"
              style={{
                ...BAR_STYLE,
                background: 'var(--bg-canvas)',
              }}
            >
              <div style={{ fontSize: '0.875rem' }}>
                <strong>Filtre actif :</strong> {crossNavFilter.label} (
                <span className="tabular-amount">
                  {crossNavFilter.dateFrom} → {crossNavFilter.dateTo}
                </span>
                )
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                {onReturnFromCrossNav !== undefined ? (
                  <button
                    type="button"
                    className="cf-btn"
                    onClick={() => onReturnFromCrossNav(crossNavFilter.sourceTab)}
                  >
                    {crossNavFilter.sourceTab === 'budget'
                      ? '← Retour Budget'
                      : '← Retour Synthèse'}
                  </button>
                ) : null}
                {onClearCrossNavFilter !== undefined ? (
                  <button type="button" className="cf-btn" onClick={onClearCrossNavFilter}>
                    Effacer
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div style={{ ...BAR_STYLE, alignItems: 'flex-end' }}>
            <label className="cf-field-group" style={{ flex: '1 1 240px', minInlineSize: 0 }}>
              <span className="cf-field-label" style={{ fontSize: '0.8125rem' }}>Rechercher libellé, catégorie ou note</span>
              <input
                type="search"
                className="cf-field-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Ex. Cursor, Biocoop, EDF…"
              />
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button type="button" className="cf-pill-btn" aria-pressed={onlyWithNotes} onClick={() => setOnlyWithNotes((prev) => !prev)}>
                Avec notes
              </button>
              <button type="button" className="cf-btn" disabled={filteredTransactions.length === 0} onClick={handleExportCsv}>
                Export CSV
              </button>
            </div>
          </div>

          {filteredTransactions.length === 0 ? (
            <p style={{ padding: '24px 16px', color: 'var(--text-secondary)' }}>
              Aucune opération ne correspond aux filtres sélectionnés.
            </p>
          ) : (
            <>
              {isDesktop !== false ? (
                <div className="cf-ledger-table-wrap">
                  <table className="cf-table">
                    <thead>
                      <tr>
                        <th scope="col">Date</th>
                        <th scope="col">Banque</th>
                        <th scope="col">Type de compte</th>
                        <th scope="col">Libellé</th>
                        <th scope="col">Catégorie</th>
                        <th scope="col">Note personnalisée</th>
                        <th scope="col" style={{ textAlign: 'end' }}>Montant</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleTransactions.map((tx) => {
                        const account = accountsById.get(tx.account_id);
                        const note = notesByTxId.get(tx.id);
                        const accountDesc = account ? `${account.nickname} (${ACCOUNT_TYPE_LABELS[account.account_type]})` : ACCOUNT_TYPE_LABELS[tx.account_type];
                        return (
                          <tr key={tx.id} onClick={() => onSelectTransaction(tx.id)} style={{ cursor: 'pointer' }}>
                            <td className="tabular-amount">{tx.booking_date}</td>
                            <td>
                              <span className="cf-bank-label" data-bank={tx.bank}>
                                {BANK_LABELS[tx.bank]}
                              </span>
                            </td>
                            <td>{accountDesc}</td>
                            <td>
                              <button
                                type="button"
                                className="cf-touch-target"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectTransaction(tx.id);
                                }}
                                style={{ border: 0, background: 'transparent', color: 'inherit', font: 'inherit', fontWeight: 600, padding: 0, textAlign: 'start', cursor: 'pointer' }}
                              >
                                {tx.clean_label}
                              </button>
                            </td>
                            <td>{tx.category}{formatCategorySourceSuffix(tx)}</td>
                            <td style={{ color: 'var(--text-secondary)' }}>{note ? note.content : '—'}</td>
                            <td style={{ textAlign: 'end' }} className="tabular-amount">
                              <div>{formatMoney(tx.amount_cents, tx.currency)}</div>
                              {tx.currency === 'USD' && currencyMode === 'eur_consolidated' ? (
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>≈ {formatMoney(tx.amount_eur_cents, 'EUR')}</div>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {isDesktop !== true ? (
                <div className="cf-ledger-mobile-list">
                  {visibleTransactions.map((tx, index) => {
                    const account = accountsById.get(tx.account_id);
                    const note = notesByTxId.get(tx.id);
                    const accountLabel = account ? `${account.nickname} · ${ACCOUNT_TYPE_LABELS[account.account_type]}` : ACCOUNT_TYPE_LABELS[tx.account_type];
                    return (
                      <button key={tx.id} type="button" className={`cf-tx-trigger ${index >= 8 ? 'cf-tx-row-deferred' : ''}`} onClick={() => onSelectTransaction(tx.id)}>
                        <span className="cf-row-line">
                          <span className="cf-truncate" style={{ fontWeight: 600 }}>{tx.clean_label}</span>
                          <span className="tabular-amount" style={{ fontWeight: 600, flexShrink: 0 }}>{formatMoney(tx.amount_cents, tx.currency)}</span>
                        </span>
                        <span className="cf-row-line" style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', minInlineSize: 0 }}>
                            <span className="cf-bank-label" data-bank={tx.bank}>
                              {BANK_LABELS[tx.bank]}
                            </span>
                            <span className="cf-truncate">{tx.booking_date} · {accountLabel} · {tx.category}{formatCategorySourceSuffix(tx)}</span>
                          </span>
                          {tx.currency === 'USD' && currencyMode === 'eur_consolidated' ? (
                            <span className="tabular-amount" style={{ flexShrink: 0 }}>≈ {formatMoney(tx.amount_eur_cents, 'EUR')}</span>
                          ) : null}
                        </span>
                        {note ? <span className="cf-truncate" style={{ fontSize: '0.8125rem', color: 'var(--accent)' }}>Note : {note.content}</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {filteredTransactions.length > visibleTransactions.length ? (
                <div style={{ padding: '14px 16px', display: 'flex', justifyContent: 'center' }}>
                  <button
                    type="button"
                    className="cf-btn"
                    onClick={() => setVisibleLimit((prev) => prev + 150)}
                  >
                    Afficher plus ({filteredTransactions.length - visibleTransactions.length} restante(s))
                  </button>
                </div>
              ) : null}
            </>
          )}
        </>
      )}
    </section>
  );
});

export default TransactionsSection;
