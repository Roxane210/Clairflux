import type {
  BudgetMonth,
  BudgetPlanItem,
  UpsertBudgetOverrideBody,
} from '@clairflux/shared';
import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import type { BudgetActionResult } from '../../offline/useOfflineStore';
import { useBackdropDismiss } from '../../ui/useBackdropDismiss';

export interface BudgetOverrideDialogRequest {
  readonly item: BudgetPlanItem;
  readonly month: BudgetMonth;
}

export interface BudgetOverrideDialogProps {
  readonly request: BudgetOverrideDialogRequest | null;
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onUpsertOverride: (
    categoryId: string,
    month: BudgetMonth,
    payload: UpsertBudgetOverrideBody,
  ) => Promise<BudgetActionResult>;
}

export const BudgetOverrideDialog = memo(function BudgetOverrideDialog({
  request,
  isOnline,
  onClose,
  onUpsertOverride,
}: BudgetOverrideDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const limitInputId = useId();
  const adjustmentInputId = useId();
  const noteInputId = useId();

  const [overrideLimitText, setOverrideLimitText] = useState('');
  const [adjustmentText, setAdjustmentText] = useState('0.00');
  const [note, setNote] = useState('');
  const [submittedInvalid, setSubmittedInvalid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setErrorMessage(null);
    setSubmittedInvalid(false);
    setSubmitting(false);

    if (request === null) return;
    setOverrideLimitText(
      request.item.override_limit_cents !== null
        ? (request.item.override_limit_cents / 100).toFixed(2)
        : '',
    );
    setAdjustmentText((request.item.rollover_adjustment_cents / 100).toFixed(2));
    setNote(request.item.override_note ?? '');
  }, [request]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (request !== null && !dialog.open) {
      dialog.returnValue = '';
      dialog.showModal();
    } else if (request === null && dialog.open) {
      dialog.returnValue = '';
      dialog.close();
    }
  }, [request]);

  const closeSafely = (): void => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    onClose();
  };

  const backdropDismiss = useBackdropDismiss(dialogRef, closeSafely);

  const handleResetRolloverToZero = (): void => {
    if (!request) return;
    const baseCarryCents =
      request.item.carried_rollover_cents - request.item.rollover_adjustment_cents;
    setAdjustmentText(baseCarryCents === 0 ? '0.00' : (-baseCarryCents / 100).toFixed(2));
  };

  const parsedOverride =
    overrideLimitText.trim().length > 0
      ? Number(overrideLimitText.replace(',', '.'))
      : null;
  const isOverrideInvalid =
    submittedInvalid &&
    parsedOverride !== null &&
    (!Number.isFinite(parsedOverride) || parsedOverride < 0);

  const parsedAdjustment = Number((adjustmentText.trim() || '0').replace(',', '.'));
  const isAdjustmentInvalid = submittedInvalid && !Number.isFinite(parsedAdjustment);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!request || !isOnline || submitting) return;
    setErrorMessage(null);

    const invalidOverride =
      parsedOverride !== null && (!Number.isFinite(parsedOverride) || parsedOverride < 0);
    const invalidAdjustment = !Number.isFinite(parsedAdjustment);

    if (invalidOverride || invalidAdjustment) {
      setSubmittedInvalid(true);
      document.getElementById(invalidOverride ? limitInputId : adjustmentInputId)?.focus();
      return;
    }

    const trimmedNote = note.trim();
    setSubmitting(true);
    const result = await onUpsertOverride(request.item.category_id, request.month, {
      override_limit_cents: parsedOverride !== null ? Math.round(parsedOverride * 100) : null,
      rollover_adjustment_cents: Math.round(parsedAdjustment * 100),
      note: trimmedNote.length > 0 ? trimmedNote : null,
    });
    setSubmitting(false);

    if (!result.ok) {
      setErrorMessage(result.message);
      return;
    }
    closeSafely();
  };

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
      {request ? (
        <form
          noValidate
          onSubmit={(e) => void handleSubmit(e)}
          style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '16px' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
            <h3 id={titleId} style={{ fontSize: '1.125rem' }}>
              Ajuster {request.item.category_name} ({request.month})
            </h3>
            <button type="button" className="cf-btn" onClick={closeSafely}>Fermer</button>
          </div>

          {!isOnline ? (
            <p role="note" style={{ color: 'var(--warning)', fontWeight: 600 }}>
              Connexion requise pour ajuster ce mois.
            </p>
          ) : null}

          <div className="cf-field-group">
            <label htmlFor={limitInputId} className="cf-field-label">
              Plafond exceptionnel pour {request.month} (laisser vide = défaut{' '}
              {(request.item.monthly_limit_cents / 100).toFixed(2)} {request.item.currency})
            </label>
            <input
              id={limitInputId}
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              disabled={!isOnline || submitting}
              value={overrideLimitText}
              onChange={(e) => setOverrideLimitText(e.target.value)}
              aria-invalid={isOverrideInvalid}
              aria-describedby={isOverrideInvalid ? `${limitInputId}-error` : undefined}
              className={`cf-field-input tabular-amount ${isOverrideInvalid ? 'user-invalid-fallback' : ''}`}
              placeholder="Défaut mensuel conservé si vide"
            />
            <span id={`${limitInputId}-error`} className="cf-field-error">Le plafond doit être positif ou nul.</span>
          </div>

          <div className="cf-field-group">
            <label htmlFor={adjustmentInputId} className="cf-field-label">
              Ajustement manuel du report ({request.item.currency}, signé +/-)
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              <input
                id={adjustmentInputId}
                type="number"
                inputMode="decimal"
                step="0.01"
                disabled={!isOnline || submitting}
                value={adjustmentText}
                onChange={(e) => setAdjustmentText(e.target.value)}
                aria-invalid={isAdjustmentInvalid}
                aria-describedby={isAdjustmentInvalid ? `${adjustmentInputId}-error` : undefined}
                className={`cf-field-input tabular-amount ${isAdjustmentInvalid ? 'user-invalid-fallback' : ''}`}
                style={{ flex: '1 1 140px' }}
              />
              <button
                type="button"
                className="cf-btn"
                disabled={!isOnline || submitting}
                onClick={handleResetRolloverToZero}
              >
                Remettre le report à zéro
              </button>
            </div>
            <span id={`${adjustmentInputId}-error`} className="cf-field-error">Veuillez saisir un nombre valide.</span>
          </div>

          <div className="cf-field-group">
            <label htmlFor={noteInputId} className="cf-field-label">Note justificative (optionnelle)</label>
            <input
              id={noteInputId}
              type="text"
              maxLength={300}
              disabled={!isOnline || submitting}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="cf-field-input"
              placeholder="Ex. Vacances scolaires / régularisation annuelle"
            />
          </div>

          {errorMessage ? (
            <p role="alert" style={{ color: 'var(--danger)', fontWeight: 600 }}>{errorMessage}</p>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="cf-btn" onClick={closeSafely}>Annuler</button>
            <button type="submit" className="cf-btn cf-btn-primary" disabled={!isOnline || submitting}>
              {submitting ? 'Enregistrement…' : 'Appliquer'}
            </button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
});

export default BudgetOverrideDialog;
