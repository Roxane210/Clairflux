import {
  formatMoney,
  toCents,
  type Account,
  type AccountId,
  type AccountType,
  type PendingAccountApproval,
  type ResolvePendingAccountApprovalBody,
} from '@clairflux/shared';
import { memo, useId, useMemo, useState, type ReactElement } from 'react';
import type { ResolvePendingApprovalActionResult } from '../../offline/useOfflineStore';
import { ACCOUNT_TYPE_LABELS, BANK_LABELS } from '../dashboard/types';

export interface PendingAccountApprovalsListProps {
  readonly approvals: readonly PendingAccountApproval[];
  readonly accounts: readonly Account[];
  readonly isOnline: boolean;
  readonly onResolve: (
    approvalId: string,
    payload: ResolvePendingAccountApprovalBody,
  ) => Promise<ResolvePendingApprovalActionResult>;
}

const ACCOUNT_TYPE_OPTIONS: readonly AccountType[] = [
  'courant',
  'epargne',
  'carte_differee',
  'multi_devises',
  'coffre',
  'autre',
];

interface ApprovalCardRowProps {
  readonly approval: PendingAccountApproval;
  readonly compatibleAccounts: readonly Account[];
  readonly isOnline: boolean;
  readonly busy: boolean;
  readonly onResolve: (
    approvalId: string,
    payload: ResolvePendingAccountApprovalBody,
  ) => Promise<void>;
}

const ApprovalCardRow = memo(function ApprovalCardRow({
  approval,
  compatibleAccounts,
  isOnline,
  busy,
  onResolve,
}: ApprovalCardRowProps): ReactElement {
  const [selectedTargetId, setSelectedTargetId] = useState<string>(
    () => compatibleAccounts[0]?.id ?? '',
  );
  const [newNickname, setNewNickname] = useState<string>(() => approval.detected_name);
  const [newAccountType, setNewAccountType] = useState<AccountType>(() => approval.account_type);
  const fieldBaseId = useId();
  const targetSelectId = `${fieldBaseId}-target`;
  const nicknameInputId = `${fieldBaseId}-nickname`;
  const typeSelectId = `${fieldBaseId}-type`;

  const effectiveTargetId = useMemo(() => {
    if (compatibleAccounts.some((acc) => acc.id === selectedTargetId)) {
      return selectedTargetId;
    }
    return compatibleAccounts[0]?.id ?? '';
  }, [compatibleAccounts, selectedTargetId]);

  const controlsDisabled = !isOnline || busy;

  return (
    <article
      style={{
        display: 'grid',
        gap: '12px',
        paddingBlock: '14px',
        borderBlockStart: '1px solid var(--border-subtle)',
      }}
      aria-label={`Compte en attente : ${approval.detected_name}`}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          gap: '8px',
        }}
      >
        <div style={{ display: 'grid', gap: '4px', minInlineSize: 0 }}>
          <strong style={{ fontSize: '0.95rem', overflowWrap: 'anywhere' }}>
            {BANK_LABELS[approval.bank]} · {approval.detected_name} ({approval.currency})
          </strong>
          <p
            style={{
              color: 'var(--text-secondary)',
              fontSize: '0.8125rem',
              overflowWrap: 'anywhere',
            }}
          >
            Relevé : <strong>{approval.drive_file_name}</strong> · Période :{' '}
            <span className="tabular-amount">
              {approval.statement_period_start} → {approval.statement_period_end}
            </span>
          </p>
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
            Réf : <code>{approval.external_ref_masked}</code> · Type détecté :{' '}
            {ACCOUNT_TYPE_LABELS[approval.account_type]} ·{' '}
            <span className="tabular-amount">{approval.transaction_count} opération(s)</span>
          </p>
        </div>

        <div style={{ textAlign: 'end' }}>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Solde relevé</div>
          <div className="tabular-amount" style={{ fontWeight: 700, fontSize: '1rem' }}>
            {formatMoney(toCents(approval.closing_balance_cents), approval.currency)}
          </div>
        </div>
      </div>

      {approval.sample_transactions.length > 0 ? (
        <div
          style={{
            paddingBlock: '8px',
            borderBlockStart: '1px dashed var(--border-subtle)',
            display: 'grid',
            gap: '4px',
            fontSize: '0.8rem',
          }}
        >
          <div style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>
            Aperçu d’opérations ({approval.sample_transactions.length} / {approval.transaction_count})
          </div>
          {approval.sample_transactions.map((sample, idx) => (
            <div
              key={`${approval.id}-sample-${idx}`}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '8px',
                minInlineSize: 0,
              }}
            >
              <span style={{ overflowWrap: 'anywhere' }}>
                <span className="tabular-amount" style={{ color: 'var(--text-secondary)' }}>
                  {sample.booking_date}
                </span>{' '}
                · {sample.clean_label}
              </span>
              <span className="tabular-amount" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
                {formatMoney(toCents(sample.amount_cents), approval.currency)}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div style={{ display: 'grid', gap: '12px' }}>
        {/* Action 1 : Joindre à un compte existant */}
        <div style={{ display: 'grid', gap: '6px' }}>
          <label htmlFor={targetSelectId} className="cf-field-label">
            Joindre à un compte existant ({approval.detected_name})
          </label>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '8px',
              alignItems: 'center',
            }}
          >
            <select
              id={targetSelectId}
              className="cf-field-input"
              style={{ flex: '1 1 220px' }}
              disabled={controlsDisabled || compatibleAccounts.length === 0}
              value={effectiveTargetId}
              onChange={(event) => setSelectedTargetId(event.target.value)}
            >
              {compatibleAccounts.length === 0 ? (
                <option value="">Aucun compte compatible</option>
              ) : (
                compatibleAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.nickname} · {acc.external_ref_masked} (
                    {formatMoney(acc.current_balance_cents, acc.currency)})
                  </option>
                ))
              )}
            </select>
            <button
              type="button"
              className="cf-btn"
              disabled={controlsDisabled || compatibleAccounts.length === 0 || effectiveTargetId === ''}
              onClick={() => {
                if (effectiveTargetId !== '') {
                  void onResolve(approval.id, {
                    action: 'merge_existing',
                    target_account_id: effectiveTargetId as AccountId,
                  });
                }
              }}
            >
              Joindre à un compte existant
            </button>
          </div>
        </div>

        {compatibleAccounts.length === 0 ? (
          <p role="note" style={{ fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
            Aucun compte existant compatible ({BANK_LABELS[approval.bank]} · {approval.currency}) —
            créez ce compte ou ignorez-le.
          </p>
        ) : null}

        {/* Action 2 : Créer ce nouveau compte + Action 3 : Ignorer */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            alignItems: 'flex-end',
          }}
        >
          <div className="cf-field-group" style={{ flex: '1 1 180px' }}>
            <label htmlFor={nicknameInputId} className="cf-field-label">
              Nom du nouveau compte
            </label>
            <input
              id={nicknameInputId}
              type="text"
              className="cf-field-input"
              value={newNickname}
              maxLength={80}
              disabled={controlsDisabled}
              onChange={(event) => setNewNickname(event.target.value)}
            />
          </div>
          <div className="cf-field-group">
            <label htmlFor={typeSelectId} className="cf-field-label">
              Type de compte
            </label>
            <select
              id={typeSelectId}
              className="cf-field-input"
              value={newAccountType}
              disabled={controlsDisabled}
              onChange={(event) => setNewAccountType(event.target.value as AccountType)}
            >
              {ACCOUNT_TYPE_OPTIONS.map((typeOption) => (
                <option key={typeOption} value={typeOption}>
                  {ACCOUNT_TYPE_LABELS[typeOption]}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="cf-btn cf-btn-primary"
            disabled={controlsDisabled || newNickname.trim().length === 0}
            onClick={() => {
              void onResolve(approval.id, {
                action: 'create_new',
                nickname: newNickname.trim(),
                account_type: newAccountType,
              });
            }}
          >
            Créer ce nouveau compte
          </button>
          <button
            type="button"
            className="cf-btn"
            style={{ color: 'var(--danger)' }}
            disabled={controlsDisabled}
            onClick={() => {
              void onResolve(approval.id, { action: 'reject' });
            }}
          >
            Ignorer
          </button>
        </div>
      </div>
    </article>
  );
});

export const PendingAccountApprovalsList = memo(function PendingAccountApprovalsList({
  approvals,
  accounts,
  isOnline,
  onResolve,
}: PendingAccountApprovalsListProps): ReactElement | null {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const pendingOnly = useMemo(
    () => approvals.filter((item) => item.status === 'pending'),
    [approvals],
  );

  if (pendingOnly.length === 0) {
    return null;
  }

  const handleResolve = async (
    approvalId: string,
    payload: ResolvePendingAccountApprovalBody,
  ): Promise<void> => {
    setBusyId(approvalId);
    setFeedback(null);
    const outcome = await onResolve(approvalId, payload);
    setBusyId(null);
    setFeedback({ ok: outcome.ok, message: outcome.message });
  };

  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      {!isOnline ? (
        <p role="note" style={{ fontSize: '0.8125rem', fontWeight: 600, color: 'var(--warning)' }}>
          Validation des comptes indisponible hors-ligne — connexion requise.
        </p>
      ) : null}

      {feedback ? (
        <p
          role={feedback.ok ? 'status' : 'alert'}
          style={{
            fontSize: '0.8125rem',
            fontWeight: 600,
            color: feedback.ok ? 'var(--accent)' : 'var(--danger)',
          }}
        >
          {feedback.message}
        </p>
      ) : null}

      {pendingOnly.map((approval) => {
        const compatibleAccounts = accounts.filter(
          (acc) => acc.bank === approval.bank && acc.currency === approval.currency,
        );
        return (
          <ApprovalCardRow
            key={approval.id}
            approval={approval}
            compatibleAccounts={compatibleAccounts}
            isOnline={isOnline}
            busy={busyId === approval.id}
            onResolve={handleResolve}
          />
        );
      })}
    </div>
  );
});
