import type {
  Category,
  CreateRecurringSeriesBody,
  Currency,
  RecurringCadence,
  RecurringDirection,
  RecurringSeries,
  UpdateRecurringSeriesBody,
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
import type { RecurringActionResult } from '../../offline/useOfflineStore';
import { useBackdropDismiss } from '../../ui/useBackdropDismiss';
import { CategoryTwoLevelSelect } from '../ledger/CategorySelectors';

export type RecurringSeriesDialogRequest =
  | { readonly kind: 'create'; readonly defaultDate: string; readonly defaultCurrency: Currency }
  | { readonly kind: 'edit'; readonly series: RecurringSeries };

export interface RecurringSeriesDialogProps {
  readonly request: RecurringSeriesDialogRequest | null;
  readonly categories: readonly Category[];
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onCreateSeries: (payload: CreateRecurringSeriesBody) => Promise<RecurringActionResult>;
  readonly onUpdateSeries: (
    id: string,
    payload: UpdateRecurringSeriesBody,
  ) => Promise<RecurringActionResult>;
}

const CADENCE_OPTIONS: readonly { readonly value: RecurringCadence; readonly label: string }[] = [
  { value: 'weekly', label: 'Hebdomadaire (×52/12)' },
  { value: 'monthly', label: 'Mensuelle' },
  { value: 'quarterly', label: 'Trimestrielle (/3)' },
  { value: 'yearly', label: 'Annuelle (/12)' },
];

export const RecurringSeriesDialog = memo(function RecurringSeriesDialog({
  request,
  categories,
  isOnline,
  onClose,
  onCreateSeries,
  onUpdateSeries,
}: RecurringSeriesDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const nameInputId = useId();
  const amountInputId = useId();
  const cadenceSelectId = useId();
  const dateInputId = useId();
  const billingDayInputId = useId();
  const categorySelectId = useId();
  const notesInputId = useId();

  const [displayName, setDisplayName] = useState('');
  const [amountText, setAmountText] = useState('');
  const [currency, setCurrency] = useState<Currency>('EUR');
  const [direction, setDirection] = useState<RecurringDirection>('expense');
  const [cadence, setCadence] = useState<RecurringCadence>('monthly');
  const [nextDate, setNextDate] = useState('');
  const [billingDayText, setBillingDayText] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [notes, setNotes] = useState('');
  const [touched, setTouched] = useState(false);
  const [submittedInvalid, setSubmittedInvalid] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setErrorMessage(null);
    setTouched(false);
    setSubmittedInvalid(false);
    setSubmitting(false);

    if (request === null) return;
    if (request.kind === 'create') {
      setDisplayName('');
      setAmountText('');
      setCurrency(request.defaultCurrency);
      setDirection('expense');
      setCadence('monthly');
      setNextDate(request.defaultDate);
      setBillingDayText(String(Number(request.defaultDate.slice(8, 10)) || 1));
      setCategoryId('');
      setNotes('');
    } else {
      setDisplayName(request.series.display_name);
      setAmountText((Math.abs(request.series.expected_amount_cents) / 100).toFixed(2));
      setCurrency(request.series.currency);
      setDirection(request.series.direction);
      setCadence(request.series.cadence);
      setNextDate(request.series.next_expected_date);
      setBillingDayText(
        request.series.billing_day !== null ? String(request.series.billing_day) : '',
      );
      setCategoryId(request.series.category_id ?? '');
      setNotes(request.series.notes ?? '');
    }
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

  const parsedAmount = Number(amountText.replace(',', '.'));
  const absCents = Number.isFinite(parsedAmount) ? Math.round(parsedAmount * 100) : 0;
  const isNameInvalid = (touched || submittedInvalid) && displayName.trim().length === 0;
  const isAmountInvalid = (touched || submittedInvalid) && absCents <= 0;
  const isDateInvalid =
    (touched || submittedInvalid) && !/^\d{4}-\d{2}-\d{2}$/u.test(nextDate.trim());

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!request || !isOnline || submitting) return;
    setErrorMessage(null);

    const missingName = displayName.trim().length === 0;
    const invalidAmount = absCents <= 0;
    const invalidDate = !/^\d{4}-\d{2}-\d{2}$/u.test(nextDate.trim());

    if (missingName || invalidAmount || invalidDate) {
      setSubmittedInvalid(true);
      const focusTargetId = missingName
        ? nameInputId
        : invalidAmount
          ? amountInputId
          : dateInputId;
      document.getElementById(focusTargetId)?.focus();
      return;
    }

    const rawBillingDay = Number(billingDayText);
    const parsedBillingDay =
      cadence === 'weekly' ||
      billingDayText.trim().length === 0 ||
      !Number.isFinite(rawBillingDay)
        ? null
        : Math.min(31, Math.max(1, Math.trunc(rawBillingDay)));
    const signedCents = direction === 'income' ? absCents : -absCents;
    const trimmedNotes = notes.trim();

    setSubmitting(true);
    const result =
      request.kind === 'create'
        ? await onCreateSeries({
            display_name: displayName.trim(),
            expected_amount_cents: signedCents,
            currency,
            cadence,
            direction,
            billing_day: parsedBillingDay,
            next_expected_date: nextDate.trim(),
            category_id: categoryId.length > 0 ? categoryId : null,
            tolerance_bp: 500,
            notes: trimmedNotes.length > 0 ? trimmedNotes : null,
          })
        : await onUpdateSeries(request.series.id, {
            display_name: displayName.trim(),
            expected_amount_cents: signedCents,
            cadence,
            billing_day: parsedBillingDay,
            next_expected_date: nextDate.trim(),
            category_id: categoryId.length > 0 ? categoryId : null,
            notes: trimmedNotes.length > 0 ? trimmedNotes : null,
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
      className="cf-dialog"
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
              {request.kind === 'create'
                ? 'Nouvelle échéance récurrente'
                : `Ajuster : ${request.series.display_name}`}
            </h3>
            <button type="button" className="cf-btn" onClick={closeSafely}>
              Fermer
            </button>
          </div>

          {!isOnline ? (
            <p role="note" style={{ color: 'var(--warning)', fontWeight: 600 }}>
              Connexion requise pour ajouter ou modifier une échéance.
            </p>
          ) : null}

          <div className="cf-field-group">
            <label htmlFor={nameInputId} className="cf-field-label">Libellé de l&apos;échéance</label>
            <input
              id={nameInputId}
              type="text"
              required
              maxLength={160}
              disabled={!isOnline || submitting}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={isNameInvalid}
              aria-describedby={isNameInvalid ? `${nameInputId}-error` : undefined}
              className={`cf-field-input ${isNameInvalid ? 'user-invalid-fallback' : ''}`}
              placeholder="Ex. Assurance Habitation"
            />
            <span id={`${nameInputId}-error`} className="cf-field-error">Saisissez un libellé valide.</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: '12px' }}>
            <div className="cf-field-group">
              <label htmlFor={amountInputId} className="cf-field-label">Montant attendu</label>
              <input
                id={amountInputId}
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                disabled={!isOnline || submitting}
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={isAmountInvalid}
                aria-describedby={isAmountInvalid ? `${amountInputId}-error` : undefined}
                className={`cf-field-input tabular-amount ${isAmountInvalid ? 'user-invalid-fallback' : ''}`}
                placeholder="Ex. 239.50"
              />
              <span id={`${amountInputId}-error`} className="cf-field-error">Montant strictement positif requis.</span>
            </div>

            <div className="cf-field-group">
              <label htmlFor={`${amountInputId}-cur`} className="cf-field-label">Devise</label>
              <select
                id={`${amountInputId}-cur`}
                disabled={!isOnline || submitting || request.kind === 'edit'}
                value={currency}
                onChange={(e) => setCurrency(e.target.value === 'USD' ? 'USD' : 'EUR')}
                className="cf-field-input"
              >
                <option value="EUR">EUR</option>
                <option value="USD">USD</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
            <div className="cf-field-group">
              <label htmlFor={cadenceSelectId} className="cf-field-label">Cadence</label>
              <select
                id={cadenceSelectId}
                disabled={!isOnline || submitting}
                value={cadence}
                onChange={(e) => {
                  const next = e.target.value;
                  if (
                    next === 'weekly' ||
                    next === 'monthly' ||
                    next === 'quarterly' ||
                    next === 'yearly'
                  ) {
                    setCadence(next);
                  }
                }}
                className="cf-field-input"
              >
                {CADENCE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="cf-field-group">
              <label htmlFor={`${cadenceSelectId}-dir`} className="cf-field-label">Sens</label>
              <select
                id={`${cadenceSelectId}-dir`}
                disabled={!isOnline || submitting || request.kind === 'edit'}
                value={direction}
                onChange={(e) => setDirection(e.target.value === 'income' ? 'income' : 'expense')}
                className="cf-field-input"
              >
                <option value="expense">Dépense</option>
                <option value="income">Revenu récurrent</option>
              </select>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.5fr) minmax(0, 1fr)', gap: '12px' }}>
            <div className="cf-field-group">
              <label htmlFor={dateInputId} className="cf-field-label">Prochaine échéance</label>
              <input
                id={dateInputId}
                type="date"
                required
                disabled={!isOnline || submitting}
                value={nextDate}
                onChange={(e) => setNextDate(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={isDateInvalid}
                aria-describedby={isDateInvalid ? `${dateInputId}-error` : undefined}
                className={`cf-field-input tabular-amount ${isDateInvalid ? 'user-invalid-fallback' : ''}`}
              />
              <span id={`${dateInputId}-error`} className="cf-field-error">Date YYYY-MM-DD requise.</span>
            </div>

            <div className="cf-field-group">
              <label htmlFor={billingDayInputId} className="cf-field-label">Jour du mois</label>
              <input
                id={billingDayInputId}
                type="number"
                min={1}
                max={31}
                disabled={!isOnline || submitting || cadence === 'weekly'}
                value={billingDayText}
                onChange={(e) => setBillingDayText(e.target.value)}
                className="cf-field-input tabular-amount"
                placeholder="1..31"
              />
            </div>
          </div>

          <div className="cf-field-group">
            <label htmlFor={categorySelectId} className="cf-field-label">Catégorie (optionnel)</label>
            <CategoryTwoLevelSelect
              id={categorySelectId}
              categories={categories}
              value={categoryId}
              disabled={!isOnline || submitting}
              onChange={setCategoryId}
            />
          </div>

          <div className="cf-field-group">
            <label htmlFor={notesInputId} className="cf-field-label">Note (optionnel)</label>
            <input
              id={notesInputId}
              type="text"
              maxLength={240}
              disabled={!isOnline || submitting}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="cf-field-input"
              placeholder="Ex. Échéance annuelle avant premier prélèvement"
            />
          </div>

          {errorMessage ? (
            <p role="alert" style={{ color: 'var(--danger)', fontWeight: 600 }}>
              {errorMessage}
            </p>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="cf-btn" onClick={closeSafely}>
              Annuler
            </button>
            <button type="submit" className="cf-btn cf-btn-primary" disabled={!isOnline || submitting}>
              {submitting ? 'Enregistrement…' : 'Enregistrer'}
            </button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
});

export default RecurringSeriesDialog;
