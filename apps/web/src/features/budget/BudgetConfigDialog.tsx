import type {
  BudgetConfig,
  BudgetMonth,
  Category,
  Currency,
  UpsertBudgetConfigBody,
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
import { CategoryTwoLevelSelect } from '../ledger/CategorySelectors';

export type BudgetConfigDialogRequest =
  | { readonly kind: 'create'; readonly defaultMonth: BudgetMonth; readonly defaultCurrency: Currency }
  | {
      readonly kind: 'edit';
      readonly config: BudgetConfig;
      readonly categoryName: string;
      readonly defaultMonth: BudgetMonth;
    };

export interface BudgetConfigDialogProps {
  readonly request: BudgetConfigDialogRequest | null;
  readonly categories: readonly Category[];
  readonly isOnline: boolean;
  readonly onClose: () => void;
  readonly onUpsertConfig: (
    categoryId: string,
    payload: UpsertBudgetConfigBody,
  ) => Promise<BudgetActionResult>;
  readonly onDeleteConfig: (categoryId: string) => Promise<BudgetActionResult>;
}

function formatCentsInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toFixed(2);
}

export const BudgetConfigDialog = memo(function BudgetConfigDialog({
  request,
  categories,
  isOnline,
  onClose,
  onUpsertConfig,
  onDeleteConfig,
}: BudgetConfigDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const categorySelectId = useId();
  const limitInputId = useId();
  const startMonthInputId = useId();
  const capInputId = useId();

  const [categoryId, setCategoryId] = useState('');
  const [limitText, setLimitText] = useState('');
  const [currency, setCurrency] = useState<Currency>('EUR');
  const [rolloverEnabled, setRolloverEnabled] = useState(false);
  const [rolloverStartMonth, setRolloverStartMonth] = useState('');
  const [rolloverCapText, setRolloverCapText] = useState('');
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
      setCategoryId('');
      setLimitText('');
      setCurrency(request.defaultCurrency);
      setRolloverEnabled(false);
      setRolloverStartMonth(request.defaultMonth);
      setRolloverCapText('');
    } else {
      setCategoryId(request.config.category_id);
      setLimitText(formatCentsInput(request.config.monthly_limit_cents));
      setCurrency(request.config.currency);
      setRolloverEnabled(request.config.rollover_enabled);
      setRolloverStartMonth(request.config.rollover_start_month ?? request.defaultMonth);
      setRolloverCapText(formatCentsInput(request.config.rollover_cap_cents));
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

  const parsedLimitNumber = Number(limitText.replace(',', '.'));
  const limitCents = Number.isFinite(parsedLimitNumber) ? Math.round(parsedLimitNumber * 100) : 0;
  const isCategoryInvalid =
    request?.kind === 'create' && (touched || submittedInvalid) && categoryId.trim().length === 0;
  const isLimitInvalid = (touched || submittedInvalid) && limitCents <= 0;
  const isStartMonthInvalid =
    rolloverEnabled &&
    (touched || submittedInvalid) &&
    !/^\d{4}-(0[1-9]|1[0-2])$/u.test(rolloverStartMonth.trim());

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!request || !isOnline || submitting) return;
    setErrorMessage(null);

    const missingCategory = request.kind === 'create' && categoryId.trim().length === 0;
    const invalidLimit = limitCents <= 0;
    const invalidStartMonth =
      rolloverEnabled && !/^\d{4}-(0[1-9]|1[0-2])$/u.test(rolloverStartMonth.trim());

    if (missingCategory || invalidLimit || invalidStartMonth) {
      setSubmittedInvalid(true);
      const focusTargetId = missingCategory
        ? categorySelectId
        : invalidLimit
          ? limitInputId
          : startMonthInputId;
      document.getElementById(focusTargetId)?.focus();
      return;
    }

    let rolloverCapCents: number | null = null;
    if (rolloverEnabled && rolloverCapText.trim().length > 0) {
      const capNum = Number(rolloverCapText.replace(',', '.'));
      if (!Number.isFinite(capNum) || capNum < 0) {
        setErrorMessage('Le plafond de report doit être un montant positif ou vide.');
        return;
      }
      rolloverCapCents = Math.round(capNum * 100);
    }

    setSubmitting(true);
    const result = await onUpsertConfig(categoryId, {
      monthly_limit_cents: limitCents,
      currency,
      rollover_enabled: rolloverEnabled,
      rollover_start_month: rolloverEnabled ? rolloverStartMonth.trim() : null,
      rollover_cap_cents: rolloverEnabled ? rolloverCapCents : null,
      is_active: true,
    });
    setSubmitting(false);

    if (!result.ok) {
      setErrorMessage(result.message);
      return;
    }
    closeSafely();
  };

  const handleDelete = async (): Promise<void> => {
    if (request?.kind !== 'edit' || !isOnline || submitting) return;
    setSubmitting(true);
    const result = await onDeleteConfig(request.config.category_id);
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
              {request.kind === 'create'
                ? 'Nouvelle enveloppe budgétaire'
                : `Modifier le budget : ${request.categoryName}`}
            </h3>
            <button type="button" className="cf-btn" onClick={closeSafely}>Fermer</button>
          </div>

          {!isOnline ? (
            <p role="note" style={{ color: 'var(--warning)', fontWeight: 600 }}>
              Connexion requise pour modifier le budget.
            </p>
          ) : null}

          {request.kind === 'create' ? (
            <div className="cf-field-group">
              <label htmlFor={categorySelectId} className="cf-field-label">
                Catégorie ou sous-catégorie (sous-plafond interne)
              </label>
              <CategoryTwoLevelSelect
                id={categorySelectId}
                categories={categories}
                value={categoryId}
                disabled={!isOnline || submitting}
                onChange={(selectedId) => {
                  setCategoryId(selectedId);
                  setTouched(true);
                }}
              />
              {isCategoryInvalid ? (
                <span id={`${categorySelectId}-error`} className="cf-field-error" style={{ display: 'flex' }}>
                  Sélectionnez une catégorie ou sous-catégorie.
                </span>
              ) : null}
            </div>
          ) : null}

          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: '12px' }}>
            <div className="cf-field-group">
              <label htmlFor={limitInputId} className="cf-field-label">Plafond mensuel par défaut</label>
              <input
                id={limitInputId}
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0.01"
                required
                disabled={!isOnline || submitting}
                value={limitText}
                onChange={(e) => setLimitText(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={isLimitInvalid}
                aria-describedby={isLimitInvalid ? `${limitInputId}-error` : undefined}
                className={`cf-field-input tabular-amount ${isLimitInvalid ? 'user-invalid-fallback' : ''}`}
                placeholder="Ex. 450.00"
              />
              <span id={`${limitInputId}-error`} className="cf-field-error">Saisissez un montant strictement positif.</span>
            </div>

            <div className="cf-field-group">
              <label htmlFor={`${limitInputId}-cur`} className="cf-field-label">Devise</label>
              <select
                id={`${limitInputId}-cur`}
                disabled={!isOnline || submitting}
                value={currency}
                onChange={(e) => setCurrency(e.target.value === 'USD' ? 'USD' : 'EUR')}
                className="cf-field-input"
              >
                <option value="EUR">EUR</option>
                <option value="USD">USD</option>
              </select>
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '10px', minBlockSize: '44px', cursor: 'pointer' }}>
            <input
              type="checkbox"
              disabled={!isOnline || submitting}
              checked={rolloverEnabled}
              onChange={(e) => setRolloverEnabled(e.target.checked)}
              style={{ inlineSize: '20px', blockSize: '20px' }}
            />
            <span>Activer le report de solde d&apos;un mois à l&apos;autre (Rollover)</span>
          </label>

          {rolloverEnabled ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
              <div className="cf-field-group">
                <label htmlFor={startMonthInputId} className="cf-field-label">Mois de départ (YYYY-MM)</label>
                <input
                  id={startMonthInputId}
                  type="month"
                  required
                  pattern="\d{4}-(0[1-9]|1[0-2])"
                  disabled={!isOnline || submitting}
                  value={rolloverStartMonth}
                  onChange={(e) => setRolloverStartMonth(e.target.value)}
                  onBlur={() => setTouched(true)}
                  aria-invalid={isStartMonthInvalid}
                  aria-describedby={isStartMonthInvalid ? `${startMonthInputId}-error` : undefined}
                  className={`cf-field-input tabular-amount ${isStartMonthInvalid ? 'user-invalid-fallback' : ''}`}
                />
                <span id={`${startMonthInputId}-error`} className="cf-field-error">Format attendu : YYYY-MM.</span>
              </div>

              <div className="cf-field-group">
                <label htmlFor={capInputId} className="cf-field-label">Plafond de report positif (optionnel)</label>
                <input
                  id={capInputId}
                  type="number"
                  inputMode="decimal"
                  step="0.01"
                  min="0"
                  disabled={!isOnline || submitting}
                  value={rolloverCapText}
                  onChange={(e) => setRolloverCapText(e.target.value)}
                  className="cf-field-input tabular-amount"
                  placeholder="Illimité si vide"
                />
              </div>
            </div>
          ) : null}

          {errorMessage ? (
            <p role="alert" style={{ color: 'var(--danger)', fontWeight: 600 }}>{errorMessage}</p>
          ) : null}

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            {request.kind === 'edit' ? (
              <button
                type="button"
                className="cf-btn"
                style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
                disabled={!isOnline || submitting}
                onClick={() => void handleDelete()}
              >
                Supprimer l&apos;enveloppe
              </button>
            ) : <span />}

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button type="button" className="cf-btn" onClick={closeSafely}>Annuler</button>
              <button type="submit" className="cf-btn cf-btn-primary" disabled={!isOnline || submitting}>
                {submitting ? 'Enregistrement…' : 'Enregistrer'}
              </button>
            </div>
          </div>
        </form>
      ) : null}
    </dialog>
  );
});

export default BudgetConfigDialog;
