import {
  formatMoney,
  parseSignedBudgetInput,
  toCents,
  type BudgetGroup,
  type BudgetPlanItem,
  type BudgetTableOverrunStatus,
  type BudgetTableRow,
  type BudgetTableSnapshot,
  type Currency,
} from '@clairflux/shared';
import { memo, useEffect, useState, type ReactElement } from 'react';
import { BUDGET_GROUP_LABELS } from '../ledger/CategorySelectors';
import { useIsDesktopViewport } from '../../ui/useIsDesktopViewport';

export interface BudgetCategoryTableProps {
  readonly snapshot: BudgetTableSnapshot;
  readonly isOnline: boolean;
  readonly draftMonthlyLimits: ReadonlyMap<string, number>;
  readonly onChangeMonthlyLimit: (categoryId: string, nextMonthlyLimitCents: number) => void;
  readonly onOpenConfigModal?: ((categoryId: string) => void) | undefined;
  readonly onOpenOverrideModal?: ((item: BudgetPlanItem) => void) | undefined;
  readonly onToggleRolloverPopover?: ((item: BudgetPlanItem) => void) | undefined;
  readonly rolloverPopoverId: string;
  readonly openRolloverConfigId: string | null;
  readonly onSelectCategoryForTransactions?: ((row: BudgetTableRow) => void) | undefined;
}

const SECTION_ORDER: readonly BudgetGroup[] = [
  'income',
  'fixed',
  'variable',
  'non_monthly',
  'savings',
];

function formatSignedCurrency(cents: number, currency: Currency): string {
  const normalized = toCents(cents);
  if (cents > 0) return `+${formatMoney(normalized, currency)}`;
  return formatMoney(normalized, currency);
}

function formatEditableNumber(periodSignedCents: number): string {
  if (periodSignedCents === 0) return '0';
  const euros = periodSignedCents / 100;
  return Number.isInteger(euros) ? String(euros) : euros.toFixed(2);
}

export function StatusIcon({
  status,
}: {
  readonly status: BudgetTableOverrunStatus;
}): ReactElement {
  if (status === 'exceeded') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.6" />
        <path
          d="M8 4.2v4.3M8 11.4v.4"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  if (status === 'warning' || status === 'shortfall' || status === 'unbudgeted') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
          d="M8 2L14.5 13.2H1.5L8 2Z"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
        />
        <path
          d="M8 6.2v3.3M8 11.4v.3"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.6" />
      <path d="M5 8.2l2 2 4-4.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function buildStatusLabel(row: BudgetTableRow, currency: Currency): string {
  if (row.is_income) {
    if (row.period_allocated_signed_cents === 0) {
      return row.period_actual_signed_cents > 0 ? 'Revenu constaté' : 'Non planifié';
    }
    if (row.status === 'ok') {
      const surplus = Math.max(0, row.period_variance_signed_cents);
      return surplus > 0
        ? `Atteint (+${formatMoney(toCents(surplus), currency)})`
        : 'Objectif atteint';
    }
    return `Écart −${formatMoney(toCents(row.overrun_cents), currency)}`;
  }

  if (row.status === 'exceeded') {
    return `Dépassé de ${formatMoney(toCents(row.overrun_cents), currency)} (${Math.round(row.usage_percent)} %)`;
  }
  if (row.status === 'warning') {
    return `Vigilance (${Math.round(row.usage_percent)} %)`;
  }
  if (row.status === 'unbudgeted') {
    return `Non budgété (${formatMoney(toCents(Math.abs(row.period_actual_signed_cents)), currency)})`;
  }
  if (row.status === 'neutral') {
    return '0 €';
  }
  const remaining = Math.max(0, row.period_variance_signed_cents);
  return `OK · Reste ${formatMoney(toCents(remaining), currency)}`;
}

interface RowAmountEditorProps {
  readonly row: BudgetTableRow;
  readonly currency: Currency;
  readonly monthMultiplier: number;
  readonly isOnline: boolean;
  readonly isModified: boolean;
  readonly onChangeMonthlyLimit: (categoryId: string, nextMonthlyLimitCents: number) => void;
}

const RowAmountEditor = memo(function RowAmountEditor({
  row,
  currency,
  monthMultiplier,
  isOnline,
  isModified,
  onChangeMonthlyLimit,
}: RowAmountEditorProps): ReactElement {
  const periodSignedCents = row.period_allocated_signed_cents;
  const [textValue, setTextValue] = useState<string>(() =>
    formatEditableNumber(periodSignedCents),
  );
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setTextValue(formatEditableNumber(periodSignedCents));
    }
  }, [focused, periodSignedCents]);

  const maxAbsCents = Math.max(
    Math.round(200000 * monthMultiplier),
    Math.round(Math.abs(row.historical_period_signed_cents) * 2),
    Math.round(Math.abs(row.period_actual_signed_cents) * 1.5),
    Math.round(Math.abs(periodSignedCents) * 1.5),
  );
  const maxAbsEuros = Math.max(500, Math.ceil(maxAbsCents / 100 / 100) * 100);
  const sliderMin = row.is_income ? 0 : -maxAbsEuros;
  const sliderMax = row.is_income ? maxAbsEuros : 0;
  const sliderStep = maxAbsEuros >= 5000 ? 50 : 10;
  const sliderValue = Math.max(
    sliderMin,
    Math.min(sliderMax, Math.round(periodSignedCents / 100)),
  );

  const handleSliderChange = (rawEuros: string): void => {
    const num = Number(rawEuros);
    if (!Number.isFinite(num)) return;
    const parsed = parseSignedBudgetInput({
      rawValue: num,
      isIncome: row.is_income,
      monthMultiplier,
    });
    if (!parsed.ok) return;
    setTextValue(formatEditableNumber(parsed.periodSignedCents));
    onChangeMonthlyLimit(row.category_id, parsed.monthlyLimitCents);
  };

  const handleTextChange = (rawText: string): void => {
    setTextValue(rawText);
    const trimmed = rawText.trim();
    if (trimmed === '' || trimmed === '-' || trimmed === '+') return;
    const parsed = parseSignedBudgetInput({
      rawValue: trimmed,
      isIncome: row.is_income,
      monthMultiplier,
    });
    if (!parsed.ok) return;
    onChangeMonthlyLimit(row.category_id, parsed.monthlyLimitCents);
  };

  const handleBlur = (): void => {
    setFocused(false);
    const trimmed = textValue.trim();
    if (trimmed === '' || trimmed === '-' || trimmed === '+') {
      setTextValue('0');
      onChangeMonthlyLimit(row.category_id, 0);
      return;
    }
    const parsed = parseSignedBudgetInput({
      rawValue: trimmed,
      isIncome: row.is_income,
      monthMultiplier,
    });
    if (parsed.ok) {
      setTextValue(formatEditableNumber(parsed.periodSignedCents));
      onChangeMonthlyLimit(row.category_id, parsed.monthlyLimitCents);
    } else {
      setTextValue(formatEditableNumber(periodSignedCents));
    }
  };

  const monthlyHintCents = row.monthly_allocated_signed_cents;
  const showMonthlySubline = Math.abs(monthMultiplier - 1) > 0.01 && periodSignedCents !== 0;

  return (
    <div className="cf-budget-editor-cell">
      <div className="cf-budget-editor-controls">
        <input
          type="range"
          className="cf-budget-slider"
          min={sliderMin}
          max={sliderMax}
          step={sliderStep}
          value={sliderValue}
          disabled={!isOnline}
          aria-label={`Curseur budget ${row.category_name}`}
          onChange={(event) => handleSliderChange(event.target.value)}
        />
        <input
          type="text"
          inputMode="decimal"
          className="cf-budget-num-input"
          value={textValue}
          disabled={!isOnline}
          pattern="^[+-]?\d+([.,]\d{0,2})?$"
          aria-label={`Montant budget ${row.category_name} (${currency})`}
          onFocus={() => setFocused(true)}
          onChange={(event) => handleTextChange(event.target.value)}
          onBlur={handleBlur}
        />
      </div>
      <div
        className="tabular-amount"
        style={{
          fontSize: '0.75rem',
          color: isModified ? 'var(--accent)' : 'var(--text-secondary)',
          display: 'flex',
          justifyContent: 'space-between',
          gap: '8px',
        }}
      >
        <span>
          {row.is_income ? '+ Revenu prévu' : '− Plafond dépense'}
          {isModified ? ' · Modifié' : ''}
        </span>
        {showMonthlySubline ? (
          <span>soit {formatSignedCurrency(monthlyHintCents, currency)} / mois</span>
        ) : null}
      </div>
    </div>
  );
});

export const BudgetCategoryTable = memo(function BudgetCategoryTable({
  snapshot,
  isOnline,
  draftMonthlyLimits,
  onChangeMonthlyLimit,
  onOpenConfigModal,
  onOpenOverrideModal,
  onToggleRolloverPopover,
  rolloverPopoverId,
  openRolloverConfigId,
  onSelectCategoryForTransactions,
}: BudgetCategoryTableProps): ReactElement {
  const { summary, rows } = snapshot;
  const currency = summary.display_currency;
  const monthMultiplier = summary.period.monthMultiplier;
  const isDesktop = useIsDesktopViewport();

  const groupedSections = SECTION_ORDER.map((group) => ({
    group,
    label: BUDGET_GROUP_LABELS[group],
    items: rows.filter((row) => row.budget_group === group),
  })).filter((entry) => entry.items.length > 0);

  const savingsPlanned = summary.planned_net_savings_cents;
  const savingsActual = summary.actual_net_savings_cents;
  const savingsVariance = savingsActual - savingsPlanned;

  const renderRowTools = (row: BudgetTableRow): ReactElement | null => {
    const planItem = row.plan_item;
    const hasRollover =
      planItem !== null && (planItem.rollover_enabled || planItem.carried_rollover_cents !== 0);
    const showTools = row.has_config || row.level === 0 || row.level === 1;
    if (!showTools) return null;

    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBlockStart: '4px' }}>
        {hasRollover && planItem !== null && onToggleRolloverPopover ? (
          <button
            type="button"
            className="cf-btn tabular-amount"
            style={{ minBlockSize: '44px', padding: '4px 10px', fontSize: '0.75rem' }}
            aria-expanded={openRolloverConfigId === planItem.budget_config_id}
            aria-controls={rolloverPopoverId}
            onClick={() => onToggleRolloverPopover(planItem)}
          >
            Rollover : {formatSignedCurrency(planItem.carried_rollover_cents, currency)}
          </button>
        ) : null}
        {row.has_config && onOpenConfigModal ? (
          <button
            type="button"
            className="cf-btn"
            style={{ minBlockSize: '44px', padding: '4px 10px', fontSize: '0.75rem' }}
            disabled={!isOnline}
            onClick={() => onOpenConfigModal(row.category_id)}
          >
            Options
          </button>
        ) : null}
        {planItem !== null && onOpenOverrideModal ? (
          <button
            type="button"
            className="cf-btn"
            style={{ minBlockSize: '44px', padding: '4px 10px', fontSize: '0.75rem' }}
            disabled={!isOnline}
            onClick={() => onOpenOverrideModal(planItem)}
          >
            Ajuster ce mois
          </button>
        ) : null}
      </div>
    );
  };

  return (
    <div className="cf-budget-table-container">
      {isDesktop !== false ? (
        <div className="cf-budget-desktop-wrap">
        <table className="cf-budget-table" aria-label="Tableau budgétaire par catégorie et sous-catégorie">
          <thead>
            <tr>
              <th scope="col">Catégorie / Sous-catégorie</th>
              <th scope="col" className="cf-num">
                Statistique historique ({summary.period.label})
              </th>
              <th scope="col">Budget alloué (curseur ou +/-)</th>
              <th scope="col" className="cf-num">
                Réel période
              </th>
              <th scope="col">Dépassement / Écart</th>
            </tr>
          </thead>
          <tbody>
            {groupedSections.map((section) => (
              <FragmentGroupDesktop
                key={section.group}
                label={section.label}
                items={section.items}
                currency={currency}
                monthMultiplier={monthMultiplier}
                isOnline={isOnline}
                draftMonthlyLimits={draftMonthlyLimits}
                onChangeMonthlyLimit={onChangeMonthlyLimit}
                renderRowTools={renderRowTools}
                onSelectCategoryForTransactions={onSelectCategoryForTransactions}
              />
            ))}
            <tr className="cf-budget-total-row">
              <td>Épargne prévue (Revenus + − Dépenses −)</td>
              <td className="cf-num tabular-amount">
                {formatSignedCurrency(summary.historical_net_savings_cents, currency)}
              </td>
              <td className="cf-num tabular-amount">
                {formatSignedCurrency(savingsPlanned, currency)}
              </td>
              <td className="cf-num tabular-amount">
                {formatSignedCurrency(savingsActual, currency)}
              </td>
              <td
                className="tabular-amount"
                style={{ color: savingsVariance < 0 ? 'var(--danger)' : 'var(--accent)' }}
              >
                {formatSignedCurrency(savingsVariance, currency)}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      ) : null}

      {isDesktop !== true ? (
      <div className="cf-budget-mobile-list">
        {groupedSections.map((section) => (
          <details key={section.group} open className="cf-cat-group-details">
            <summary className="cf-cat-group-summary">
              <span>{section.label}</span>
              <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                {section.items.length} ligne(s)
              </span>
            </summary>
            <div>
              {section.items.map((row) => {
                const isModified = draftMonthlyLimits.has(row.category_id);
                return (
                  <div
                    key={row.category_id}
                    className={`cf-budget-row ${row.level === 1 ? 'cf-budget-subcap' : ''}`}
                  >
                    <div className="cf-budget-head">
                      <div>
                        {onSelectCategoryForTransactions !== undefined ? (
                          <button
                            type="button"
                            className="cf-link-btn"
                            style={{ fontWeight: row.level === 0 ? 700 : 600 }}
                            onClick={() => onSelectCategoryForTransactions(row)}
                          >
                            {row.level === 1 ? `↳ ${row.category_name}` : row.category_name}
                          </button>
                        ) : (
                          <span style={{ fontWeight: row.level === 0 ? 700 : 600 }}>
                            {row.level === 1 ? `↳ ${row.category_name}` : row.category_name}
                          </span>
                        )}
                        {row.is_subcap_under_budgeted_parent ? (
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                            Sous-plafond interne
                          </div>
                        ) : null}
                      </div>
                      <span className="cf-budget-status" data-level={row.status}>
                        <StatusIcon status={row.status} />
                        <span className="tabular-amount">{buildStatusLabel(row, currency)}</span>
                      </span>
                    </div>

                    <div
                      className="tabular-amount"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: '12px',
                        fontSize: '0.8125rem',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      <span>Statistique : {formatSignedCurrency(row.historical_period_signed_cents, currency)}</span>
                      <span>Réel : {formatSignedCurrency(row.period_actual_signed_cents, currency)}</span>
                    </div>

                    <RowAmountEditor
                      row={row}
                      currency={currency}
                      monthMultiplier={monthMultiplier}
                      isOnline={isOnline}
                      isModified={isModified}
                      onChangeMonthlyLimit={onChangeMonthlyLimit}
                    />

                    {renderRowTools(row)}
                  </div>
                );
              })}
            </div>
          </details>
        ))}

        <div
          className="cf-budget-row"
          style={{ background: 'var(--bg-subtle)', borderBlockStart: '2px solid var(--border-strong)' }}
        >
          <div className="cf-budget-head">
            <span style={{ fontWeight: 700 }}>Épargne prévue (Revenus + − Dépenses −)</span>
            <span
              className="tabular-amount"
              style={{ fontWeight: 700, color: savingsPlanned < 0 ? 'var(--danger)' : 'var(--accent)' }}
            >
              {formatSignedCurrency(savingsPlanned, currency)}
            </span>
          </div>
          <div className="cf-budget-foot tabular-amount">
            <span>Statistique : {formatSignedCurrency(summary.historical_net_savings_cents, currency)}</span>
            <span>Réel : {formatSignedCurrency(savingsActual, currency)}</span>
          </div>
        </div>
      </div>
      ) : null}
    </div>
  );
});

function FragmentGroupDesktop({
  label,
  items,
  currency,
  monthMultiplier,
  isOnline,
  draftMonthlyLimits,
  onChangeMonthlyLimit,
  renderRowTools,
  onSelectCategoryForTransactions,
}: {
  readonly label: string;
  readonly items: readonly BudgetTableRow[];
  readonly currency: Currency;
  readonly monthMultiplier: number;
  readonly isOnline: boolean;
  readonly draftMonthlyLimits: ReadonlyMap<string, number>;
  readonly onChangeMonthlyLimit: (categoryId: string, nextMonthlyLimitCents: number) => void;
  readonly renderRowTools: (row: BudgetTableRow) => ReactElement | null;
  readonly onSelectCategoryForTransactions?: ((row: BudgetTableRow) => void) | undefined;
}): ReactElement {
  return (
    <>
      <tr className="cf-budget-group-row">
        <td colSpan={5}>{label}</td>
      </tr>
      {items.map((row) => {
        const isModified = draftMonthlyLimits.has(row.category_id);
        return (
          <tr
            key={row.category_id}
            className={row.level === 1 ? 'cf-budget-sub-row' : undefined}
          >
            <td>
              <div style={{ fontWeight: row.level === 0 ? 700 : 500 }}>
                {onSelectCategoryForTransactions !== undefined ? (
                  <button
                    type="button"
                    className="cf-link-btn"
                    onClick={() => onSelectCategoryForTransactions(row)}
                  >
                    {row.level === 1 ? `↳ ${row.category_name}` : row.category_name}
                  </button>
                ) : row.level === 1 ? (
                  `↳ ${row.category_name}`
                ) : (
                  row.category_name
                )}
              </div>
              {row.is_subcap_under_budgeted_parent ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  Sous-plafond interne
                </div>
              ) : null}
              {row.period_override_applied ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  Plafond mensuel ajusté
                </div>
              ) : null}
              {row.subcaps_exceed_parent_warning ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--warning)', fontWeight: 600 }}>
                  Les sous-plafonds dépassent le parent
                </div>
              ) : null}
              {renderRowTools(row)}
            </td>
            <td className="cf-num tabular-amount">
              <div>{formatSignedCurrency(row.historical_period_signed_cents, currency)}</div>
              {Math.abs(monthMultiplier - 1) > 0.01 ? (
                <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  {formatSignedCurrency(row.historical_monthly_signed_cents, currency)} / mois
                </div>
              ) : null}
            </td>
            <td>
              <RowAmountEditor
                row={row}
                currency={currency}
                monthMultiplier={monthMultiplier}
                isOnline={isOnline}
                isModified={isModified}
                onChangeMonthlyLimit={onChangeMonthlyLimit}
              />
            </td>
            <td className="cf-num tabular-amount" style={{ fontWeight: 600 }}>
              {formatSignedCurrency(row.period_actual_signed_cents, currency)}
            </td>
            <td>
              <span className="cf-budget-status" data-level={row.status}>
                <StatusIcon status={row.status} />
                <span className="tabular-amount">{buildStatusLabel(row, currency)}</span>
              </span>
            </td>
          </tr>
        );
      })}
    </>
  );
}
