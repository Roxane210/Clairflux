import {
  detectCandidateTransferPairs,
  formatMoney,
  toCents,
  type Account,
  type DetectedTransferPair,
  type ResolveTransferPairBody,
  type Transaction,
} from '@clairflux/shared';
import { memo, useMemo, useState, type ReactElement } from 'react';
import type { TransferActionResult } from '../../offline/useOfflineStore';
import { BANK_LABELS } from '../dashboard/types';

export interface TransferReconciliationPanelProps {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly pendingTransferPairs: readonly DetectedTransferPair[];
  readonly isOnline: boolean;
  readonly isAiLoading: boolean;
  readonly onReconcileTransfers: () => Promise<TransferActionResult>;
  readonly onResolveTransferPair: (
    payload: ResolveTransferPairBody,
  ) => Promise<TransferActionResult>;
  readonly onUnmarkTransferGroup: (transferGroupId: string) => Promise<TransferActionResult>;
}

const SECTION_HEADER_STYLE = {
  padding: '16px',
  borderBlockStart: '1px solid var(--border-subtle)',
  borderBlockEnd: '1px solid var(--border-subtle)',
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'space-between',
  alignItems: 'center',
  gap: '12px',
} as const;

export const TransferReconciliationPanel = memo(function TransferReconciliationPanel({
  accounts,
  transactions,
  pendingTransferPairs,
  isOnline,
  isAiLoading,
  onReconcileTransfers,
  onResolveTransferPair,
  onUnmarkTransferGroup,
}: TransferReconciliationPanelProps): ReactElement {
  const [feedback, setFeedback] = useState<string | null>(null);
  const [dismissedKeys, setDismissedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const accountById = useMemo(
    () => new Map<string, Account>(accounts.map((acc) => [acc.id, acc])),
    [accounts],
  );

  // Merge server AI-enriched pending pairs with local candidate pairs so pending
  // pairs appear right away even before clicking "Analyser & réconcilier".
  const displayedPairs = useMemo(() => {
    const byKey = new Map<string, DetectedTransferPair>();
    for (const pair of detectCandidateTransferPairs(transactions)) {
      if (!dismissedKeys.has(pair.pair_key)) {
        byKey.set(pair.pair_key, pair);
      }
    }
    for (const serverPair of pendingTransferPairs) {
      if (!dismissedKeys.has(serverPair.pair_key)) {
        byKey.set(serverPair.pair_key, serverPair);
      }
    }
    return [...byKey.values()];
  }, [transactions, pendingTransferPairs, dismissedKeys]);

  const reconciledGroups = useMemo(() => {
    const groups = new Map<string, Transaction[]>();
    for (const tx of transactions) {
      if (tx.is_internal_transfer && tx.transfer_group_id !== null) {
        const list = groups.get(tx.transfer_group_id);
        if (list) list.push(tx);
        else groups.set(tx.transfer_group_id, [tx]);
      }
    }
    return [...groups.entries()].map(([groupId, txs]) => ({
      groupId,
      txs: [...txs].sort((a, b) => a.amount_cents - b.amount_cents),
    }));
  }, [transactions]);

  const isDisabled = !isOnline || isAiLoading;

  const handleAnalyze = async (): Promise<void> => {
    if (isDisabled) return;
    setFeedback(null);
    const res = await onReconcileTransfers();
    setFeedback(res.message);
  };

  const handleResolve = async (
    pair: DetectedTransferPair,
    action: ResolveTransferPairBody['action'],
  ): Promise<void> => {
    if (isDisabled) return;
    setFeedback(null);
    const res = await onResolveTransferPair({
      debit_tx_id: pair.debit_tx_id,
      credit_tx_id: pair.credit_tx_id,
      action,
    });
    if (res.ok) {
      setDismissedKeys((prev) => {
        const next = new Set(prev);
        next.add(pair.pair_key);
        return next;
      });
    }
    setFeedback(res.message);
  };

  const handleUnmark = async (groupId: string): Promise<void> => {
    if (isDisabled) return;
    setFeedback(null);
    const res = await onUnmarkTransferGroup(groupId);
    setFeedback(res.message);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column' }}>
      <div style={SECTION_HEADER_STYLE}>
        <div>
          <h3 style={{ fontSize: '1rem' }}>Virements entre vos comptes</h3>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
            Exclut automatiquement vos virements BoursoBank ↔ Revolut des revenus et dépenses ({displayedPairs.length} à confirmer)
          </p>
        </div>
        <button
          type="button"
          className="cf-btn cf-btn-primary"
          disabled={isDisabled}
          onClick={() => void handleAnalyze()}
        >
          {!isOnline
            ? 'Connexion requise'
            : isAiLoading
              ? 'Analyse…'
              : 'Analyser & réconcilier (IA)'}
        </button>
      </div>

      {feedback ? (
        <p
          role="status"
          style={{
            padding: '10px 16px',
            borderBlockEnd: '1px solid var(--border-subtle)',
            color: 'var(--accent)',
            fontSize: '0.8125rem',
            fontWeight: 600,
          }}
        >
          {feedback}
        </p>
      ) : null}

      {displayedPairs.length === 0 ? (
        <p style={{ padding: '16px', borderBlockEnd: '1px solid var(--border-subtle)', color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
          Aucun virement ambigu en attente de confirmation.
        </p>
      ) : (
        <div>
          {displayedPairs.map((pair) => {
            const debitAccount = accountById.get(pair.debit_account_id);
            const creditAccount = accountById.get(pair.credit_account_id);
            return (
              <article key={pair.pair_key} className="cf-ai-review-row">
                <div style={{ display: 'grid', gap: '6px' }}>
                  <div className="cf-row-line">
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minInlineSize: 0 }}>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Sortie :</span>
                      <span className="cf-bank-label" data-bank={pair.debit_bank}>
                        {BANK_LABELS[pair.debit_bank]}
                      </span>
                      {debitAccount ? (
                        <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                          {debitAccount.nickname}
                        </span>
                      ) : null}
                      <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                        {pair.debit_date}
                      </span>
                      <span style={{ fontWeight: 600 }}>{pair.debit_label}</span>
                    </div>
                    <span className="tabular-amount" style={{ fontWeight: 700, flexShrink: 0 }}>
                      {formatMoney(toCents(pair.debit_amount_cents), pair.debit_currency)}
                    </span>
                  </div>

                  <div className="cf-row-line">
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', minInlineSize: 0 }}>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', fontWeight: 600 }}>Entrée :</span>
                      <span className="cf-bank-label" data-bank={pair.credit_bank}>
                        {BANK_LABELS[pair.credit_bank]}
                      </span>
                      {creditAccount ? (
                        <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                          {creditAccount.nickname}
                        </span>
                      ) : null}
                      <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                        {pair.credit_date}
                      </span>
                      <span style={{ fontWeight: 600 }}>{pair.credit_label}</span>
                    </div>
                    <span className="tabular-amount" style={{ fontWeight: 700, color: 'var(--accent)', flexShrink: 0 }}>
                      {formatMoney(toCents(pair.credit_amount_cents), pair.credit_currency)}
                    </span>
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 14px', fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                  <span className="tabular-amount">
                    Écart : {pair.date_delta_days} j · {formatMoney(toCents(pair.eur_delta_cents), 'EUR')}
                  </span>
                  {pair.ai_confidence_bp !== null ? (
                    <span className="tabular-amount" style={{ color: 'var(--accent)', fontWeight: 600 }}>
                      Confiance IA : {Math.round(pair.ai_confidence_bp / 100)} %
                    </span>
                  ) : null}
                  {pair.ai_model ? <span>Modèle : {pair.ai_model}</span> : null}
                </div>

                {pair.ai_reason ? (
                  <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                    {pair.ai_reason}
                  </p>
                ) : null}

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <button
                    type="button"
                    className="cf-btn cf-btn-primary"
                    disabled={isDisabled}
                    onClick={() => void handleResolve(pair, 'confirm_transfer')}
                  >
                    Confirmer transfert
                  </button>
                  <button
                    type="button"
                    className="cf-btn"
                    disabled={isDisabled}
                    onClick={() => void handleResolve(pair, 'reject_not_transfer')}
                  >
                    C&apos;est un vrai revenu / opération
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {reconciledGroups.length > 0 ? (
        <details style={{ padding: '12px 16px', borderBlockEnd: '1px solid var(--border-subtle)' }}>
          <summary
            style={{
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.875rem',
              minBlockSize: '44px',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            Virements réconciliés ({reconciledGroups.length} paire(s) annulable(s))
          </summary>
          <div style={{ display: 'grid', gap: '8px', marginBlockStart: '6px' }}>
            {reconciledGroups.map(({ groupId, txs }) => (
              <div
                key={groupId}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '8px',
                  paddingBlock: '8px',
                  borderBlockStart: '1px solid var(--border-subtle)',
                  fontSize: '0.8125rem',
                }}
              >
                <div style={{ display: 'grid', gap: '2px' }}>
                  {txs.map((tx) => (
                    <div key={tx.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <span className="cf-bank-label" data-bank={tx.bank}>
                        {BANK_LABELS[tx.bank]}
                      </span>
                      <span className="tabular-amount">{tx.booking_date}</span>
                      <span>{tx.clean_label}</span>
                      <span className="tabular-amount" style={{ fontWeight: 600 }}>
                        {formatMoney(tx.amount_cents, tx.currency)}
                      </span>
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="cf-btn"
                  disabled={isDisabled}
                  onClick={() => void handleUnmark(groupId)}
                >
                  Annuler ce transfert
                </button>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
});

export default TransferReconciliationPanel;
