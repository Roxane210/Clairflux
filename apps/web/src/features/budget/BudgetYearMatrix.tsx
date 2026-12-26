import {
  formatMoney,
  toCents,
  type BudgetAlertStatus,
  type BudgetMonth,
  type BudgetYearPlan,
  type BudgetYearRow,
  type Currency,
} from '@clairflux/shared';
import { memo, type ReactElement } from 'react';

export const MONTH_SHORT_LABELS = [
  'Janv.',
  'Fév.',
  'Mars',
  'Avr.',
  'Mai',
  'Juin',
  'Juil.',
  'Août',
  'Sept.',
  'Oct.',
  'Nov.',
  'Déc.',
] as const;

export const MONTH_FULL_LABELS = [
  'Janvier',
  'Février',
  'Mars',
  'Avril',
  'Mai',
  'Juin',
  'Juillet',
  'Août',
  'Septembre',
  'Octobre',
  'Novembre',
  'Décembre',
] as const;

export function formatYearCellAriaLabel(
  categoryName: string,
  monthIndex: number,
  year: string,
): string {
  const monthLabel = MONTH_FULL_LABELS[monthIndex] ?? String(monthIndex + 1);
  return `${categoryName} — ${monthLabel} ${year} : modifier l'exception mensuelle`;
}

const ALERT_STATUS_LABELS: Readonly<Record<BudgetAlertStatus, string>> = {
  ok: 'OK',
  warning: 'Vigilance',
  exceeded: 'Dépassé',
};

function computeAnnualAlertStatus(row: BudgetYearRow): BudgetAlertStatus {
  if (row.annual_available_cents < 0) return 'exceeded';
  if (
    row.annual_budgeted_cents > 0 &&
    row.annual_spent_cents / row.annual_budgeted_cents >= 0.8
  ) {
    return 'warning';
  }
  return 'ok';
}

function GaugeIcon({ status }: { readonly status: BudgetAlertStatus }): ReactElement {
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
  if (status === 'warning') {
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

export interface BudgetYearMatrixProps {
  readonly yearPlan: BudgetYearPlan;
  readonly selectedYear: string;
  readonly currency: Currency;
  readonly isOnline: boolean;
  readonly onSelectMonthColumn: (month: BudgetMonth) => void;
  readonly onOpenCellOverride: (row: BudgetYearRow, targetMonth: BudgetMonth) => void;
  readonly onSelectRowForTransactions?: ((row: BudgetYearRow) => void) | undefined;
}

export const BudgetYearMatrix = memo(function BudgetYearMatrix({
  yearPlan,
  selectedYear,
  currency,
  isOnline,
  onSelectMonthColumn,
  onOpenCellOverride,
  onSelectRowForTransactions,
}: BudgetYearMatrixProps): ReactElement {
  return (
    <section
      className="cf-surface cf-budget-year-container"
      aria-label={`Matrice budgétaire ${selectedYear}`}
    >
      <div style={{ padding: '16px', borderBlockEnd: '1px solid var(--border-subtle)' }}>
        <h3 style={{ fontSize: '1rem' }}>Vue Année {selectedYear} (12 mois)</h3>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
          Cliquez sur une cellule mensuelle pour éditer directement son exception ou sur une
          catégorie pour voir ses opérations.
        </p>
      </div>
      <div className="cf-budget-year-wrap cf-budget-year-desktop">
        <table className="cf-table cf-budget-year-table">
          <thead>
            <tr>
              <th scope="col">Catégorie</th>
              {yearPlan.months.map((m, idx) => (
                <th key={m} scope="col">
                  <button
                    type="button"
                    className="cf-touch-target"
                    style={{
                      border: 0,
                      background: 'transparent',
                      font: 'inherit',
                      color: 'inherit',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                    onClick={() => onSelectMonthColumn(m)}
                  >
                    {MONTH_SHORT_LABELS[idx] ?? m}
                  </button>
                </th>
              ))}
              <th scope="col">Total annuel</th>
            </tr>
          </thead>
          <tbody>
            {yearPlan.rows.map((row) => {
              const annualStatus = computeAnnualAlertStatus(row);
              const rowLabel = row.is_subcap_under_budgeted_parent
                ? `↳ ${row.category_name}`
                : row.category_name;
              return (
                <tr key={row.budget_config_id}>
                  <td
                    style={{
                      fontWeight: row.is_subcap_under_budgeted_parent ? 400 : 600,
                    }}
                  >
                    {onSelectRowForTransactions !== undefined ? (
                      <button
                        type="button"
                        className="cf-link-btn"
                        onClick={() => onSelectRowForTransactions(row)}
                      >
                        {rowLabel}
                      </button>
                    ) : (
                      rowLabel
                    )}
                  </td>
                  {row.months.map((cell, monthIdx) => (
                    <td key={cell.month} className="tabular-amount">
                      <button
                        type="button"
                        className="cf-budget-year-cell-btn tabular-amount"
                        disabled={!isOnline}
                        aria-label={formatYearCellAriaLabel(
                          row.category_name,
                          monthIdx,
                          selectedYear,
                        )}
                        onClick={() => onOpenCellOverride(row, cell.month)}
                      >
                        <div>{formatMoney(toCents(cell.spent_cents), currency)}</div>
                        <div
                          style={{
                            fontSize: '0.75rem',
                            color:
                              cell.available_cents < 0
                                ? 'var(--danger)'
                                : 'var(--text-secondary)',
                          }}
                        >
                          / {formatMoney(toCents(cell.effective_limit_cents), currency)}
                        </div>
                        {cell.alert_status === 'warning' || cell.alert_status === 'exceeded' ? (
                          <div
                            className="cf-budget-status"
                            data-level={cell.alert_status}
                            style={{ fontSize: '0.7rem', justifyContent: 'flex-end' }}
                          >
                            <GaugeIcon status={cell.alert_status} />
                            <span>{ALERT_STATUS_LABELS[cell.alert_status]}</span>
                          </div>
                        ) : null}
                      </button>
                    </td>
                  ))}
                  <td className="tabular-amount" style={{ fontWeight: 700 }}>
                    <div>{formatMoney(toCents(row.annual_spent_cents), currency)}</div>
                    <div
                      style={{
                        fontSize: '0.75rem',
                        color:
                          row.annual_available_cents < 0
                            ? 'var(--danger)'
                            : 'var(--text-secondary)',
                      }}
                    >
                      / {formatMoney(toCents(row.annual_budgeted_cents), currency)}
                    </div>
                    {annualStatus === 'warning' || annualStatus === 'exceeded' ? (
                      <div
                        className="cf-budget-status"
                        data-level={annualStatus}
                        style={{ fontSize: '0.7rem', justifyContent: 'flex-end' }}
                      >
                        <GaugeIcon status={annualStatus} />
                        <span>{ALERT_STATUS_LABELS[annualStatus]}</span>
                      </div>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="cf-budget-year-mobile">
        {yearPlan.rows.map((row) => {
          const annualStatus = computeAnnualAlertStatus(row);
          const rowLabel = row.is_subcap_under_budgeted_parent
            ? `↳ ${row.category_name}`
            : row.category_name;
          return (
            <details key={`mobile-${row.budget_config_id}`} className="cf-cat-group-details">
              <summary className="cf-cat-group-summary">
                <span style={{ overflowWrap: 'anywhere' }}>{rowLabel}</span>
                <span
                  className="tabular-amount"
                  style={{
                    fontSize: '0.8125rem',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                >
                  <span>
                    {formatMoney(toCents(row.annual_spent_cents), currency)} /{' '}
                    {formatMoney(toCents(row.annual_budgeted_cents), currency)}
                  </span>
                  {annualStatus === 'warning' || annualStatus === 'exceeded' ? (
                    <span className="cf-budget-status" data-level={annualStatus}>
                      <GaugeIcon status={annualStatus} />
                    </span>
                  ) : null}
                </span>
              </summary>

              <div className="cf-budget-year-mobile-grid">
                {row.months.map((cell, monthIdx) => (
                  <button
                    key={`mobile-cell-${row.budget_config_id}-${cell.month}`}
                    type="button"
                    className="cf-budget-year-mobile-btn tabular-amount"
                    disabled={!isOnline}
                    aria-label={formatYearCellAriaLabel(
                      row.category_name,
                      monthIdx,
                      selectedYear,
                    )}
                    onClick={() => onOpenCellOverride(row, cell.month)}
                  >
                    <span style={{ fontWeight: 700, fontSize: '0.78rem' }}>
                      {MONTH_SHORT_LABELS[monthIdx] ?? cell.month}
                    </span>
                    <span style={{ fontSize: '0.78rem' }}>
                      {formatMoney(toCents(cell.spent_cents), currency)}
                    </span>
                    <span
                      style={{
                        fontSize: '0.72rem',
                        color:
                          cell.available_cents < 0 ? 'var(--danger)' : 'var(--text-secondary)',
                      }}
                    >
                      / {formatMoney(toCents(cell.effective_limit_cents), currency)}
                    </span>
                  </button>
                ))}
              </div>

              {onSelectRowForTransactions !== undefined ? (
                <div style={{ padding: '0 16px 14px' }}>
                  <button
                    type="button"
                    className="cf-btn"
                    onClick={() => onSelectRowForTransactions(row)}
                  >
                    Voir les opérations ({selectedYear})
                  </button>
                </div>
              ) : null}
            </details>
          );
        })}
      </div>
    </section>
  );
});
