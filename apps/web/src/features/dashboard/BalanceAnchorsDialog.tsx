import {
  computeAccountReconciliation,
  formatMoney,
  toCents,
  type Account,
  type BalanceAnchor,
  type Currency,
  type Transaction,
  type UpsertBalanceAnchorBody,
} from '@clairflux/shared';
import {
  memo,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import type { BalanceAnchorActionResult } from '../../offline/useOfflineStore';
import { useBackdropDismiss } from '../../ui/useBackdropDismiss';
import { BANK_LABELS } from './types';

export interface BalanceAnchorsDialogProps {
  readonly open: boolean;
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly balanceAnchors: readonly BalanceAnchor[];
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onUpsertAnchor: (
    payload: UpsertBalanceAnchorBody,
  ) => Promise<BalanceAnchorActionResult>;
  readonly onDeleteAnchor: (id: string) => Promise<BalanceAnchorActionResult>;
}

/**
 * Parses a decimal monetary string (with `,` or `.`, optional leading `-`)
 * strictly into integer cents without floating-point arithmetic drift.
 */
export function parseDecimalMoneyToCents(raw: string): number | null {
  const cleaned = raw.replace(/\s+/g, '').replace(',', '.');
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (match === null) {
    return null;
  }
  const sign = match[1] === '-' ? -1 : 1;
  const wholePart = Number(match[2]);
  const fracRaw = (match[3] ?? '').padEnd(2, '0');
  const fracPart = Number(fracRaw);
  if (!Number.isSafeInteger(wholePart) || !Number.isSafeInteger(fracPart)) {
    return null;
  }
  const total = sign * (wholePart * 100 + fracPart);
  return Number.isSafeInteger(total) ? (total === 0 ? 0 : total) : null;
}

function formatSignedDiscrepancy(cents: number, currency: Currency): string {
  const normalized = toCents(cents);
  return cents > 0 ? `+${formatMoney(normalized, currency)}` : formatMoney(normalized, currency);
}

export const BalanceAnchorsDialog = memo(function BalanceAnchorsDialog({
  open,
  accounts,
  transactions,
  balanceAnchors,
  isOnline,
  onClose,
  onUpsertAnchor,
  onDeleteAnchor,
}: BalanceAnchorsDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const accountSelectId = useId();
  const dateInputId = useId();
  const amountInputId = useId();
  const noteInputId = useId();
  const feedbackId = useId();

  const [selectedAccountId, setSelectedAccountId] = useState<string>(accounts[0]?.id ?? '');
  const [anchorDate, setAnchorDate] = useState<string>(() => new Date().toISOString().slice(0, 10));
  const [amountText, setAmountText] = useState<string>('');
  const [noteText, setNoteText] = useState<string>('');
  const [invalidField, setInvalidField] = useState<'account' | 'date' | 'amount' | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ readonly ok: boolean; readonly message: string } | null>(
    null,
  );

  useEffect(() => {
    if (selectedAccountId.length === 0 && accounts[0] !== undefined) {
      setSelectedAccountId(accounts[0].id);
    } else if (
      selectedAccountId.length > 0 &&
      accounts.length > 0 &&
      !accounts.some((acc) => acc.id === selectedAccountId)
    ) {
      setSelectedAccountId(accounts[0]?.id ?? '');
    }
  }, [accounts, selectedAccountId]);

  useEffect(() => {
    if (!open) {
      setFeedback(null);
      setSubmitting(false);
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.returnValue = '';
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.returnValue = '';
      dialog.close();
    }
  }, [open]);

  const closeSafely = (): void => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    onClose();
  };

  const backdropDismiss = useBackdropDismiss(dialogRef, closeSafely);

  const accountById = useMemo(
    () => new Map<string, Account>(accounts.map((acc) => [acc.id, acc])),
    [accounts],
  );

  const accountReconciliations = useMemo(
    () =>
      accounts
        .map((account) => ({
          account,
          report: computeAccountReconciliation(account, balanceAnchors, transactions),
          anchors: balanceAnchors
            .filter((a) => a.account_id === account.id)
            .sort((left, right) => right.anchor_date.localeCompare(left.anchor_date)),
        }))
        .filter((entry) => entry.anchors.length > 0),
    [accounts, balanceAnchors, transactions],
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!isOnline || submitting) return;
    setFeedback(null);
    setInvalidField(null);

    if (selectedAccountId.trim().length === 0) {
      setInvalidField('account');
      setFeedback({ ok: false, message: 'Sélectionnez un compte bancaire.' });
      document.getElementById(accountSelectId)?.focus();
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(anchorDate)) {
      setInvalidField('date');
      setFeedback({ ok: false, message: 'Date invalide (format AAAA-MM-JJ requis).' });
      document.getElementById(dateInputId)?.focus();
      return;
    }
    const parsedCents = parseDecimalMoneyToCents(amountText);
    if (parsedCents === null) {
      setInvalidField('amount');
      setFeedback({
        ok: false,
        message: 'Montant invalide. Exemple : 2450,50 ou -642,10.',
      });
      document.getElementById(amountInputId)?.focus();
      return;
    }

    setSubmitting(true);
    const result = await onUpsertAnchor({
      account_id: selectedAccountId,
      anchor_date: anchorDate,
      balance_cents: parsedCents,
      note: noteText.trim().length > 0 ? noteText.trim() : null,
    });
    setSubmitting(false);

    setFeedback({ ok: result.ok, message: result.message });
    if (result.ok) {
      setAmountText('');
      setNoteText('');
    }
  };

  const handleDelete = async (anchor: BalanceAnchor): Promise<void> => {
    if (!isOnline || submitting) return;
    setSubmitting(true);
    const result = await onDeleteAnchor(anchor.id);
    setSubmitting(false);
    setFeedback({ ok: result.ok, message: result.message });
  };

  const selectedAccount = accountById.get(selectedAccountId);

  return (
    <dialog
      ref={dialogRef}
      className="cf-dialog cf-dialog--modal"
      style={{ padding: 0 }}
      aria-labelledby={titleId}
      {...backdropDismiss}
      onCancel={(e) => {
        e.preventDefault();
        closeSafely();
      }}
      onClose={closeSafely}
    >
      {open ? (
        <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '18px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
            <div>
              <h3 id={titleId} style={{ fontSize: '1.125rem' }}>
                Soldes réels de référence &amp; réconciliation
              </h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem', marginBlockStart: '4px' }}>
                Saisissez un ou plusieurs soldes exacts datés par compte pour ancrer la courbe et vérifier l&apos;exhaustivité de vos relevés PDF.
              </p>
            </div>
            <button type="button" className="cf-btn" onClick={closeSafely}>
              Fermer
            </button>
          </div>

          {!isOnline ? (
            <p role="note" style={{ color: 'var(--warning)', fontWeight: 600, fontSize: '0.875rem' }}>
              Mode hors-ligne : consultation locale uniquement. Connexion requise pour modifier les soldes réels.
            </p>
          ) : null}

          <form
            noValidate
            onSubmit={(e) => void handleSubmit(e)}
            style={{
              display: 'grid',
              gap: '12px',
              paddingBlock: '12px',
              borderBlockStart: '1px solid var(--border-subtle)',
              borderBlockEnd: '1px solid var(--border-subtle)',
            }}
          >
            <div className="cf-field-group">
              <label htmlFor={accountSelectId} className="cf-field-label">
                Compte bancaire
              </label>
              <select
                id={accountSelectId}
                className="cf-field-input"
                value={selectedAccountId}
                disabled={!isOnline || submitting || accounts.length === 0}
                aria-invalid={invalidField === 'account'}
                aria-describedby={invalidField === 'account' ? feedbackId : undefined}
                onChange={(e) => setSelectedAccountId(e.target.value)}
              >
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {BANK_LABELS[acc.bank]} · {acc.nickname} ({acc.currency})
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
              <div className="cf-field-group">
                <label htmlFor={dateInputId} className="cf-field-label">
                  Date du solde réel (fin de journée)
                </label>
                <input
                  id={dateInputId}
                  type="date"
                  className="cf-field-input tabular-amount"
                  value={anchorDate}
                  disabled={!isOnline || submitting}
                  aria-invalid={invalidField === 'date'}
                  aria-describedby={invalidField === 'date' ? feedbackId : undefined}
                  onChange={(e) => setAnchorDate(e.target.value)}
                />
              </div>

              <div className="cf-field-group">
                <label htmlFor={amountInputId} className="cf-field-label">
                  Solde exact ({selectedAccount?.currency ?? 'EUR'})
                </label>
                <input
                  id={amountInputId}
                  type="text"
                  inputMode="decimal"
                  className="cf-field-input tabular-amount"
                  placeholder="Ex. 2450,50 ou -642,10"
                  value={amountText}
                  disabled={!isOnline || submitting}
                  aria-invalid={invalidField === 'amount'}
                  aria-describedby={invalidField === 'amount' ? feedbackId : undefined}
                  onChange={(e) => setAmountText(e.target.value)}
                />
              </div>
            </div>

            <div className="cf-field-group">
              <label htmlFor={noteInputId} className="cf-field-label">
                Note (facultatif)
              </label>
              <input
                id={noteInputId}
                type="text"
                maxLength={240}
                className="cf-field-input"
                placeholder="Ex. Relevé mensuel novembre"
                value={noteText}
                disabled={!isOnline || submitting}
                onChange={(e) => setNoteText(e.target.value)}
              />
            </div>

            {feedback ? (
              <p
                id={feedbackId}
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

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="submit"
                className="cf-btn cf-btn-primary"
                disabled={!isOnline || submitting || accounts.length === 0}
              >
                {!isOnline
                  ? 'Connexion requise'
                  : submitting
                    ? 'Enregistrement…'
                    : 'Enregistrer ce solde réel'}
              </button>
            </div>
          </form>

          {accountReconciliations.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
              Aucun point de contrôle saisi pour le moment. La courbe s&apos;appuie uniquement sur le dernier solde lu dans vos relevés PDF.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: '14px' }}>
              <h4 style={{ fontSize: '0.9375rem' }}>
                Réconciliation &amp; points de contrôle enregistrés
              </h4>
              {accountReconciliations.map(({ account, report, anchors }) => (
                <section
                  key={account.id}
                  style={{
                    borderBlockStart: '1px solid var(--border-subtle)',
                    paddingBlockStart: '12px',
                    display: 'grid',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                      <span className="cf-bank-label" data-bank={account.bank}>
                        {BANK_LABELS[account.bank]}
                      </span>
                      <strong>{account.nickname}</strong>
                      <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                        ({account.currency})
                      </span>
                    </div>
                    <span className="tabular-amount" style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                      {anchors.length} point(s)
                    </span>
                  </div>

                  {report.segments.length === 0 ? (
                    <p style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                      Ajoutez une 2e date sur ce compte pour activer le contrôle d&apos;écart entre deux dates.
                    </p>
                  ) : (
                    <div style={{ display: 'grid', gap: '6px' }}>
                      {report.segments.map((segment) => (
                        <div
                          key={`${segment.from_anchor_id}-${segment.to_anchor_id}`}
                          className="tabular-amount"
                          style={{
                            paddingBlock: '6px',
                            borderBlockStart: '1px dashed var(--border-subtle)',
                            display: 'grid',
                            gap: '4px',
                            fontSize: '0.8125rem',
                          }}
                        >
                          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '6px' }}>
                            <span style={{ fontWeight: 600 }}>
                              Du {segment.from_date} au {segment.to_date} ({segment.transaction_count} op.)
                            </span>
                            <span
                              style={{
                                fontWeight: 700,
                                color: segment.status === 'reconciled' ? 'var(--accent)' : 'var(--danger)',
                              }}
                            >
                              {segment.status === 'reconciled'
                                ? `Réconcilié (${formatMoney(toCents(0), account.currency)} d'écart)`
                                : `Écart : ${formatSignedDiscrepancy(segment.discrepancy_cents, account.currency)}`}
                            </span>
                          </div>
                          <div style={{ color: 'var(--text-secondary)', display: 'flex', flexWrap: 'wrap', gap: '6px 14px' }}>
                            <span>Calculé : {formatMoney(toCents(segment.expected_balance_cents), account.currency)}</span>
                            <span>Réel : {formatMoney(toCents(segment.actual_balance_cents), account.currency)}</span>
                          </div>
                          {segment.status === 'discrepancy' ? (
                            <p style={{ color: 'var(--danger)', fontSize: '0.75rem' }}>
                              Relevé PDF manquant ou opération non extraite sur cette période. La courbe se recalibre automatiquement sur le solde réel du {segment.to_date}.
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  )}

                  <div style={{ display: 'grid', gap: '6px' }}>
                    {anchors.map((anchor) => (
                      <div
                        key={anchor.id}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          paddingBlockStart: '6px',
                          borderBlockStart: '1px solid var(--border-subtle)',
                          fontSize: '0.8125rem',
                        }}
                      >
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', alignItems: 'baseline' }}>
                          <span className="tabular-amount" style={{ fontWeight: 600 }}>
                            {anchor.anchor_date}
                          </span>
                          <span className="tabular-amount" style={{ fontWeight: 700 }}>
                            {formatMoney(toCents(anchor.balance_cents), anchor.currency)}
                          </span>
                          {anchor.note ? (
                            <span style={{ color: 'var(--text-secondary)' }}>· {anchor.note}</span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="cf-btn"
                          disabled={!isOnline || submitting}
                          onClick={() => void handleDelete(anchor)}
                        >
                          Supprimer
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </dialog>
  );
});

export default BalanceAnchorsDialog;
