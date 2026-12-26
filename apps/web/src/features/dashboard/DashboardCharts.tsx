import {
  computeReconciliationSummary,
  formatMoney,
  toCents,
  type Account,
  type BalanceAnchor,
  type Currency,
  type Transaction,
  type UpsertBalanceAnchorBody,
} from '@clairflux/shared';
import { memo, useCallback, useMemo, useState, type ReactElement } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { BalanceAnchorActionResult } from '../../offline/useOfflineStore';
import { BalanceAnchorsDialog } from './BalanceAnchorsDialog';
import {
  buildCumulativeBalanceSeries,
  buildMonthlyExpenseSeries,
  type CurrencyViewMode,
  type DashboardBankFilter,
  type ExpenseComparisonMode,
  type ResolvedDateBounds,
} from './types';

export interface DashboardChartsProps {
  readonly accounts: readonly Account[];
  readonly dialogAccounts?: readonly Account[] | undefined;
  readonly dialogTransactions?: readonly Transaction[] | undefined;
  readonly dialogBalanceAnchors?: readonly BalanceAnchor[] | undefined;
  readonly transactions: readonly Transaction[];
  readonly balanceAnchors?: readonly BalanceAnchor[] | undefined;
  readonly bankFilter: DashboardBankFilter;
  readonly currencyMode: CurrencyViewMode;
  readonly comparisonMode: ExpenseComparisonMode;
  readonly dateBounds: ResolvedDateBounds;
  readonly isOnline?: boolean | undefined;
  readonly prefersReducedMotion: boolean;
  readonly onChangeComparisonMode: (mode: ExpenseComparisonMode) => void;
  readonly onUpsertBalanceAnchor?:
    | ((payload: UpsertBalanceAnchorBody) => Promise<BalanceAnchorActionResult>)
    | undefined;
  readonly onDeleteBalanceAnchor?:
    | ((id: string) => Promise<BalanceAnchorActionResult>)
    | undefined;
}

interface TooltipPayloadEntry {
  readonly name?: string | number | undefined;
  readonly value?: number | string | readonly (number | string)[] | undefined;
  readonly color?: string | undefined;
}

interface ChartTooltipProps {
  readonly active?: boolean | undefined;
  readonly label?: string | number | undefined;
  readonly payload?: readonly TooltipPayloadEntry[] | undefined;
  readonly currency: Currency;
}

const ChartTooltip = memo(function ChartTooltip({
  active,
  label,
  payload,
  currency,
}: ChartTooltipProps): ReactElement | null {
  if (!active || !payload || payload.length === 0) {
    return null;
  }

  return (
    <div className="cf-surface" style={{ padding: '10px 12px', minInlineSize: '180px' }}>
      <p style={{ fontWeight: 700, marginBlockEnd: '6px' }}>{String(label ?? '')}</p>
      {payload.map((entry, index) => {
        const numericCents = typeof entry.value === 'number' ? Math.round(entry.value) : 0;
        return (
          <div
            key={`${String(entry.name ?? 'serie')}-${index}`}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: '12px',
              fontSize: '0.8125rem',
            }}
          >
            <span style={{ color: entry.color ?? 'var(--text-secondary)', fontWeight: 500 }}>
              {String(entry.name ?? '')}
            </span>
            <span className="tabular-amount" style={{ fontWeight: 600 }}>
              {formatMoney(toCents(numericCents), currency)}
            </span>
          </div>
        );
      })}
    </div>
  );
});

const COMPARISON_OPTIONS: readonly { readonly value: ExpenseComparisonMode; readonly label: string }[] = [
  { value: 'none', label: 'Sans comparaison' },
  { value: 'prev_month', label: 'Période préc. (M-1)' },
  { value: 'avg_3m', label: 'Moyenne 3 mois' },
];

function formatSignedPercentDelta(current: number, baseline: number): string {
  if (baseline <= 0) {
    return 'Réf. nulle';
  }
  const pct = Math.round(((current - baseline) / baseline) * 100);
  return pct >= 0 ? `+${pct} %` : `${pct} %`;
}

export const DashboardCharts = memo(function DashboardCharts({
  accounts,
  dialogAccounts,
  dialogTransactions,
  dialogBalanceAnchors,
  transactions,
  balanceAnchors = [],
  bankFilter,
  currencyMode,
  comparisonMode,
  dateBounds,
  isOnline = true,
  prefersReducedMotion,
  onChangeComparisonMode,
  onUpsertBalanceAnchor,
  onDeleteBalanceAnchor,
}: DashboardChartsProps): ReactElement {
  const [anchorsDialogOpen, setAnchorsDialogOpen] = useState<boolean>(false);
  const displayCurrency: Currency = currencyMode === 'usd_only' ? 'USD' : 'EUR';
  const isDaily = dateBounds.granularity === 'day';

  const balanceSeries = useMemo(
    () =>
      buildCumulativeBalanceSeries(
        accounts,
        transactions,
        bankFilter,
        currencyMode,
        dateBounds,
        balanceAnchors,
      ),
    [accounts, transactions, bankFilter, currencyMode, dateBounds, balanceAnchors],
  );

  const reconciliationSummary = useMemo(
    () =>
      computeReconciliationSummary(
        accounts,
        balanceAnchors,
        transactions,
        bankFilter,
        currencyMode,
      ),
    [accounts, balanceAnchors, transactions, bankFilter, currencyMode],
  );

  const expenseSeries = useMemo(
    () =>
      buildMonthlyExpenseSeries(
        transactions,
        bankFilter,
        currencyMode,
        dateBounds,
      ),
    [transactions, bankFilter, currencyMode, dateBounds],
  );

  const formatAxisMoney = useCallback(
    (cents: number): string => {
      const symbol = displayCurrency === 'USD' ? '$' : '€';
      return `${Math.round(cents / 100)} ${symbol}`;
    },
    [displayCurrency],
  );

  const latestExpensePoint = expenseSeries[expenseSeries.length - 1];
  const latestBaselineCents =
    comparisonMode === 'prev_month'
      ? (latestExpensePoint?.prevMonthCents ?? 0)
      : comparisonMode === 'avg_3m'
        ? (latestExpensePoint?.avg3mCents ?? 0)
        : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div className="cf-charts-container">
        <div className="cf-charts-grid">
          <section className="cf-surface cf-chart-card" aria-labelledby="chart-balance-title">
            <div className="cf-chart-controls">
              <div>
                <h2 id="chart-balance-title" style={{ fontSize: '1rem' }}>
                  {isDaily
                    ? `Solde bancaire cumulé — jour par jour (${displayCurrency})`
                    : `Solde bancaire cumulé (${displayCurrency})`}
                </h2>
                <p
                  style={{
                    fontSize: '0.75rem',
                    fontWeight: reconciliationSummary.total_anchor_count > 0 ? 600 : 400,
                    color:
                      reconciliationSummary.discrepancy_segments > 0
                        ? 'var(--danger)'
                        : reconciliationSummary.total_segments > 0
                          ? 'var(--accent)'
                          : 'var(--text-secondary)',
                  }}
                >
                  {reconciliationSummary.total_anchor_count === 0
                    ? 'Basé sur les relevés PDF (aucun solde réel saisi)'
                    : reconciliationSummary.discrepancy_segments > 0
                      ? `Écart de réconciliation détecté (${reconciliationSummary.discrepancy_segments} période(s))`
                      : reconciliationSummary.total_segments > 0
                        ? `Ancré sur ${reconciliationSummary.anchored_account_count} compte(s) · Réconcilié`
                        : `Ancré sur ${reconciliationSummary.anchored_account_count} compte(s)`}
                </p>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                  {currencyMode === 'usd_only' ? 'Natifs USD uniquement' : 'Taux historique figé'}
                </span>
                {onUpsertBalanceAnchor !== undefined && onDeleteBalanceAnchor !== undefined ? (
                  <button
                    type="button"
                    className="cf-btn"
                    onClick={() => setAnchorsDialogOpen(true)}
                  >
                    Soldes réels &amp; réconciliation
                  </button>
                ) : null}
              </div>
            </div>

            <div className="cf-chart-frame">
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={[...balanceSeries]} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#dedad0" />
                  <XAxis dataKey="label" tick={{ fill: '#4a515a', fontSize: 12 }} />
                  <YAxis
                    tickFormatter={formatAxisMoney}
                    tick={{ fill: '#4a515a', fontSize: 11 }}
                    width={68}
                  />
                  <Tooltip content={<ChartTooltip currency={displayCurrency} />} />
                  <Area
                    type="monotone"
                    dataKey="closing_balance_cents"
                    name="Solde cumulé"
                    stroke="#0f5c4d"
                    fill="#e6f2ef"
                    fillOpacity={0.75}
                    strokeWidth={2.25}
                    isAnimationActive={!prefersReducedMotion}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <details style={{ fontSize: '0.8125rem' }}>
              <summary className="cf-btn" style={{ display: 'inline-flex', alignItems: 'center', width: 'fit-content' }}>
                Données détaillées du solde cumulé (tableau accessible)
              </summary>
              <div className="cf-table-wrap" style={{ marginBlockStart: '8px' }}>
                <table className="cf-table">
                  <thead>
                    <tr>
                      <th scope="col">Période</th>
                      <th scope="col" style={{ textAlign: 'end' }}>Solde cumulé ({displayCurrency})</th>
                    </tr>
                  </thead>
                  <tbody>
                    {balanceSeries.map((pt) => (
                      <tr key={pt.month}>
                        <td>{pt.label}</td>
                        <td className="tabular-amount" style={{ textAlign: 'end' }}>
                          {formatMoney(pt.closing_balance_cents, displayCurrency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </section>

          <section className="cf-surface cf-chart-card" aria-labelledby="chart-expenses-title">
            <div className="cf-chart-controls">
              <h2 id="chart-expenses-title" style={{ fontSize: '1rem' }}>
                {isDaily
                  ? `Dépenses quotidiennes (${displayCurrency})`
                  : `Dépenses mensuelles (${displayCurrency})`}
              </h2>
              <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                Hors transferts internes
              </span>
            </div>

            <div className="cf-scope-bar" role="group" aria-label="Mode de comparaison des dépenses">
              {COMPARISON_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className="cf-pill-btn"
                  aria-pressed={comparisonMode === opt.value}
                  onClick={() => onChangeComparisonMode(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="cf-chart-frame">
              <ResponsiveContainer width="100%" height={260}>
                <AreaChart data={[...expenseSeries]} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#dedad0" />
                  <XAxis dataKey="label" tick={{ fill: '#4a515a', fontSize: 12 }} />
                  <YAxis
                    tickFormatter={formatAxisMoney}
                    tick={{ fill: '#4a515a', fontSize: 11 }}
                    width={68}
                  />
                  <Tooltip content={<ChartTooltip currency={displayCurrency} />} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Area
                    type="monotone"
                    dataKey="amountCents"
                    name={isDaily ? 'Dépenses du jour' : 'Dépenses du mois'}
                    stroke="#b42318"
                    fill="#fef3f2"
                    fillOpacity={0.75}
                    strokeWidth={2.25}
                    isAnimationActive={!prefersReducedMotion}
                  />
                  {comparisonMode === 'prev_month' ? (
                    <Area
                      type="monotone"
                      dataKey="prevMonthCents"
                      name="Période précédente (M-1)"
                      stroke="#64748b"
                      fill="#64748b"
                      fillOpacity={0.14}
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      isAnimationActive={!prefersReducedMotion}
                    />
                  ) : null}
                  {comparisonMode === 'avg_3m' ? (
                    <Area
                      type="monotone"
                      dataKey="avg3mCents"
                      name="Moyenne 3 mois"
                      stroke="#0f5c4d"
                      fill="#e6f2ef"
                      fillOpacity={0.35}
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      isAnimationActive={!prefersReducedMotion}
                    />
                  ) : null}
                </AreaChart>
              </ResponsiveContainer>
            </div>

            <details style={{ fontSize: '0.8125rem' }}>
              <summary className="cf-btn" style={{ display: 'inline-flex', alignItems: 'center', width: 'fit-content' }}>
                Données détaillées des dépenses (tableau accessible)
              </summary>
              <div className="cf-table-wrap" style={{ marginBlockStart: '8px' }}>
                <table className="cf-table">
                  <thead>
                    <tr>
                      <th scope="col">Période</th>
                      <th scope="col" style={{ textAlign: 'end' }}>Dépenses ({displayCurrency})</th>
                      <th scope="col" style={{ textAlign: 'end' }}>Période M-1</th>
                      <th scope="col" style={{ textAlign: 'end' }}>Moyenne 3M</th>
                    </tr>
                  </thead>
                  <tbody>
                    {expenseSeries.map((pt) => (
                      <tr key={pt.label}>
                        <td>{pt.label}</td>
                        <td className="tabular-amount" style={{ textAlign: 'end' }}>
                          {formatMoney(pt.amountCents, displayCurrency)}
                        </td>
                        <td className="tabular-amount" style={{ textAlign: 'end' }}>
                          {formatMoney(pt.prevMonthCents, displayCurrency)}
                        </td>
                        <td className="tabular-amount" style={{ textAlign: 'end' }}>
                          {formatMoney(pt.avg3mCents, displayCurrency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>

            {latestExpensePoint ? (
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: '8px',
                  paddingBlockStart: '8px',
                  borderBlockStart: '1px solid var(--border-subtle)',
                  fontSize: '0.8125rem',
                }}
              >
                <span style={{ color: 'var(--text-secondary)' }}>
                  {isDaily ? 'Dernier jour' : 'Dernier mois'} ({latestExpensePoint.label}) :{' '}
                  <strong className="tabular-amount" style={{ color: 'var(--text-primary)' }}>
                    {formatMoney(latestExpensePoint.amountCents, displayCurrency)}
                  </strong>
                </span>
                {comparisonMode !== 'none' ? (
                  <span className="tabular-amount" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                    Écart vs {comparisonMode === 'prev_month' ? 'M-1' : 'moy. 3M'} :{' '}
                    {formatSignedPercentDelta(latestExpensePoint.amountCents, latestBaselineCents)}
                  </span>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>
      </div>

      {onUpsertBalanceAnchor !== undefined && onDeleteBalanceAnchor !== undefined ? (
        <BalanceAnchorsDialog
          open={anchorsDialogOpen}
          accounts={dialogAccounts ?? accounts}
          transactions={dialogTransactions ?? transactions}
          balanceAnchors={dialogBalanceAnchors ?? balanceAnchors}
          isOnline={isOnline}
          onClose={() => setAnchorsDialogOpen(false)}
          onUpsertAnchor={onUpsertBalanceAnchor}
          onDeleteAnchor={onDeleteBalanceAnchor}
        />
      ) : null}
    </div>
  );
});

export default DashboardCharts;
