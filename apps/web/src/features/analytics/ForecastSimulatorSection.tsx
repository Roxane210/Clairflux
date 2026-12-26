import {
  addMonthsToBudgetMonth,
  computeForecast,
  formatMoney,
  toCents,
  type Account,
  type BudgetScope,
  type Category,
  type Currency,
  type ForecastHorizon,
  type ForecastResponse,
  type RecurringSeries,
  type Transaction,
  type WhatIfScenario,
} from '@clairflux/shared';
import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  ForecastBaselineInput,
  ForecastWorkerResponse,
} from './forecast.worker';

export interface ForecastSimulatorSectionProps {
  readonly scope: BudgetScope;
  readonly displayCurrency: Currency;
  readonly referenceMonth: string;
  readonly startingBalanceCents: number;
  readonly categories: readonly Category[];
  readonly transactions: readonly Transaction[];
  readonly accounts: readonly Account[];
  readonly scopedActiveRecurring: readonly RecurringSeries[];
  readonly allRecurringSeries: readonly RecurringSeries[];
  readonly prefersReducedMotion: boolean;
}

const DEFAULT_WHAT_IF: WhatIfScenario = {
  income_delta_cents: 0,
  expense_delta_cents: 0,
  variable_adjustment_bp: 0,
  one_off_expense_cents: 0,
  one_off_month_index: null,
  disabled_series_ids: [],
};

interface ForecastTooltipPayloadEntry {
  readonly name?: string | number | undefined;
  readonly value?: number | string | readonly (number | string)[] | undefined;
  readonly color?: string | undefined;
}

function ForecastChartTooltip({
  active,
  label,
  payload,
  currency,
}: {
  readonly active?: boolean | undefined;
  readonly label?: string | number | undefined;
  readonly payload?: readonly ForecastTooltipPayloadEntry[] | undefined;
  readonly currency: Currency;
}): ReactElement | null {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="cf-surface" style={{ padding: '10px 12px', minInlineSize: '190px' }}>
      <p style={{ fontWeight: 700, marginBlockEnd: '6px' }}>{String(label ?? '')}</p>
      {payload.map((entry, idx) => {
        const numeric = typeof entry.value === 'number' ? Math.round(entry.value) : 0;
        return (
          <div
            key={`${String(entry.name ?? 'serie')}-${idx}`}
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              gap: '12px',
              fontSize: '0.8125rem',
            }}
          >
            <span style={{ color: entry.color ?? 'var(--text-secondary)' }}>
              {String(entry.name ?? '')}
            </span>
            <span className="tabular-amount" style={{ fontWeight: 600 }}>
              {formatMoney(toCents(numeric), currency)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export const ForecastSimulatorSection = memo(function ForecastSimulatorSection({
  scope,
  displayCurrency,
  referenceMonth,
  startingBalanceCents,
  categories,
  transactions,
  accounts,
  scopedActiveRecurring,
  allRecurringSeries,
  prefersReducedMotion,
}: ForecastSimulatorSectionProps): ReactElement {
  const [horizon, setHorizon] = useState<ForecastHorizon>(6);
  const [whatIf, setWhatIf] = useState<WhatIfScenario>(DEFAULT_WHAT_IF);
  const [isInteractingWhatIf, setIsInteractingWhatIf] = useState(false);

  const deferredHorizon = useDeferredValue(horizon);
  const deferredWhatIf = useDeferredValue(whatIf);

  const lookbackTransactions = useMemo(() => {
    const minLookbackYm = addMonthsToBudgetMonth(referenceMonth, -2);
    return transactions.filter((tx) => {
      if (tx.is_internal_transfer) return false;
      const ym = tx.booking_date.slice(0, 7);
      return ym >= minLookbackYm && ym <= referenceMonth;
    });
  }, [referenceMonth, transactions]);

  const baselineInput = useMemo<ForecastBaselineInput>(
    () => ({
      scope,
      reference_month: referenceMonth,
      starting_balance_cents: startingBalanceCents,
      categories,
      transactions: lookbackTransactions,
      series: allRecurringSeries,
      accounts,
    }),
    [
      scope,
      referenceMonth,
      startingBalanceCents,
      categories,
      lookbackTransactions,
      allRecurringSeries,
      accounts,
    ],
  );

  const [forecast, setForecast] = useState<ForecastResponse>(() =>
    computeForecast({
      ...baselineInput,
      horizon: deferredHorizon,
      whatIf: deferredWhatIf,
    }),
  );

  const workerRef = useRef<Worker | null>(null);
  const workerSeqRef = useRef(0);
  const hasComputedOnceRef = useRef(false);
  const latestBaselineRef = useRef<ForecastBaselineInput>(baselineInput);
  latestBaselineRef.current = baselineInput;

  useEffect(() => {
    if (typeof Worker === 'undefined') {
      return undefined;
    }
    try {
      const worker = new Worker(new URL('./forecast.worker.ts', import.meta.url), {
        type: 'module',
      });
      workerRef.current = worker;

      const handleMessage = (event: MessageEvent<ForecastWorkerResponse>): void => {
        if (event.data.requestId !== workerSeqRef.current) return;
        if (event.data.ok) {
          setForecast(event.data.result);
        } else {
          setForecast(
            computeForecast({
              ...latestBaselineRef.current,
              horizon: deferredHorizon,
              whatIf: deferredWhatIf,
            }),
          );
        }
      };
      worker.addEventListener('message', handleMessage);
      return () => {
        worker.removeEventListener('message', handleMessage);
        worker.terminate();
        workerRef.current = null;
      };
    } catch {
      return undefined;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const worker = workerRef.current;
    if (!worker) return;
    worker.postMessage({ type: 'setBaseline', baseline: baselineInput });
  }, [baselineInput]);

  useEffect(() => {
    if (!hasComputedOnceRef.current) {
      hasComputedOnceRef.current = true;
      return;
    }
    const worker = workerRef.current;
    if (!worker) {
      setForecast(
        computeForecast({
          ...baselineInput,
          horizon: deferredHorizon,
          whatIf: deferredWhatIf,
        }),
      );
      return;
    }
    const reqId = workerSeqRef.current + 1;
    workerSeqRef.current = reqId;
    worker.postMessage({
      type: 'compute',
      requestId: reqId,
      horizon: deferredHorizon,
      whatIf: deferredWhatIf,
    });
  }, [baselineInput, deferredHorizon, deferredWhatIf]);

  const toggleSeriesInWhatIf = useCallback((seriesId: string): void => {
    setIsInteractingWhatIf(true);
    setWhatIf((prev) => {
      const exists = prev.disabled_series_ids.includes(seriesId);
      return {
        ...prev,
        disabled_series_ids: exists
          ? prev.disabled_series_ids.filter((id) => id !== seriesId)
          : [...prev.disabled_series_ids, seriesId],
      };
    });
  }, []);

  const axisFormatter = useCallback(
    (cents: number): string =>
      `${Math.round(cents / 100)} ${displayCurrency === 'USD' ? '$' : '€'}`,
    [displayCurrency],
  );

  const forecastPoints = useMemo(() => [...forecast.points], [forecast.points]);

  const hasWhatIfChanges =
    whatIf.income_delta_cents !== 0 ||
    whatIf.variable_adjustment_bp !== 0 ||
    whatIf.one_off_expense_cents !== 0 ||
    whatIf.disabled_series_ids.length > 0;

  return (
    <section
      className="cf-surface"
      style={{ padding: '16px', display: 'grid', gap: '14px' }}
      aria-labelledby="analytics-forecast-heading"
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '10px',
        }}
      >
        <div>
          <h2 id="analytics-forecast-heading" style={{ fontSize: '1rem' }}>
            Projection {horizon} mois &amp; Simulateur « Et si… » (100 % hors-ligne)
          </h2>
          <p className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
            Solde initial : {formatMoney(toCents(forecast.starting_balance_cents), displayCurrency)} · Base revenus{' '}
            {formatMoney(toCents(forecast.assumptions.baseline_monthly_income_cents), displayCurrency)}/mois · Récurrents{' '}
            {formatMoney(toCents(forecast.assumptions.recurring_monthly_expenses_cents), displayCurrency)}/mois
          </p>
        </div>

        <div className="cf-scope-bar" role="group" aria-label="Horizon de projection">
          {([3, 6, 12] as const).map((h) => (
            <button
              key={h}
              type="button"
              className="cf-pill-btn"
              aria-pressed={horizon === h}
              onClick={() => setHorizon(h)}
            >
              {h}M
            </button>
          ))}
        </div>
      </div>

      <div className="cf-chart-frame">
        <ResponsiveContainer width="100%" height={250}>
          <ComposedChart data={forecastPoints} margin={{ top: 8, right: 8, left: 4, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#dedad0" />
            <XAxis dataKey="label" tick={{ fill: '#4a515a', fontSize: 12 }} />
            <YAxis tickFormatter={axisFormatter} tick={{ fill: '#4a515a', fontSize: 11 }} width={72} />
            <Tooltip content={<ForecastChartTooltip currency={displayCurrency} />} />
            <Legend wrapperStyle={{ fontSize: '12px' }} />
            <Area
              type="monotone"
              dataKey="optimistic_balance_cents"
              name="Optimiste"
              stroke="#15803d"
              fill="#dcfce7"
              fillOpacity={0.35}
              strokeDasharray="4 4"
              isAnimationActive={!prefersReducedMotion && !isInteractingWhatIf}
            />
            <Area
              type="monotone"
              dataKey="prudent_balance_cents"
              name="Prudent"
              stroke="#b45309"
              fill="#fef3c7"
              fillOpacity={0.25}
              strokeDasharray="4 4"
              isAnimationActive={!prefersReducedMotion && !isInteractingWhatIf}
            />
            <Line
              type="monotone"
              dataKey="projected_balance_cents"
              name="Tendanciel"
              stroke="#0f5c4d"
              strokeWidth={2.5}
              dot={{ r: 3 }}
              isAnimationActive={!prefersReducedMotion && !isInteractingWhatIf}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <details style={{ fontSize: '0.8125rem' }}>
        <summary className="cf-btn" style={{ display: 'inline-flex', alignItems: 'center', width: 'fit-content' }}>
          Données détaillées de la projection (tableau accessible)
        </summary>
        <div className="cf-table-wrap" style={{ marginBlockStart: '8px' }}>
          <table className="cf-table">
            <thead>
              <tr>
                <th scope="col">Mois</th>
                <th scope="col" style={{ textAlign: 'end' }}>Tendanciel</th>
                <th scope="col" style={{ textAlign: 'end' }}>Prudent</th>
                <th scope="col" style={{ textAlign: 'end' }}>Optimiste</th>
                <th scope="col" style={{ textAlign: 'end' }}>Revenus</th>
                <th scope="col" style={{ textAlign: 'end' }}>Dépenses</th>
              </tr>
            </thead>
            <tbody>
              {forecastPoints.map((pt) => (
                <tr key={pt.month}>
                  <td>{pt.label}</td>
                  <td className="tabular-amount" style={{ textAlign: 'end' }}>
                    {formatMoney(toCents(pt.projected_balance_cents), displayCurrency)}
                  </td>
                  <td className="tabular-amount" style={{ textAlign: 'end' }}>
                    {formatMoney(toCents(pt.prudent_balance_cents), displayCurrency)}
                  </td>
                  <td className="tabular-amount" style={{ textAlign: 'end' }}>
                    {formatMoney(toCents(pt.optimistic_balance_cents), displayCurrency)}
                  </td>
                  <td className="tabular-amount" style={{ textAlign: 'end' }}>
                    {formatMoney(toCents(pt.projected_income_cents), displayCurrency)}
                  </td>
                  <td className="tabular-amount" style={{ textAlign: 'end' }}>
                    {formatMoney(toCents(pt.projected_expenses_cents), displayCurrency)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <div className="cf-whatif-grid">
        <div className="cf-field-group">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
            <label htmlFor="whatif-income" className="cf-field-label">
              Revenus mensuels ({whatIf.income_delta_cents >= 0 ? '+' : ''}
              {formatMoney(toCents(whatIf.income_delta_cents), displayCurrency)})
            </label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                className="cf-btn"
                aria-label="Diminuer revenus simulés de 100"
                onClick={() => {
                  setIsInteractingWhatIf(true);
                  setWhatIf((prev) => ({
                    ...prev,
                    income_delta_cents: Math.max(-200000, prev.income_delta_cents - 10000),
                  }));
                }}
              >
                −100
              </button>
              <button
                type="button"
                className="cf-btn"
                aria-label="Augmenter revenus simulés de 100"
                onClick={() => {
                  setIsInteractingWhatIf(true);
                  setWhatIf((prev) => ({
                    ...prev,
                    income_delta_cents: Math.min(200000, prev.income_delta_cents + 10000),
                  }));
                }}
              >
                +100
              </button>
            </div>
          </div>
          <input
            id="whatif-income"
            type="range"
            className="cf-range-control"
            min={-200000}
            max={200000}
            step={10000}
            value={whatIf.income_delta_cents}
            aria-valuetext={`${whatIf.income_delta_cents >= 0 ? '+' : ''}${formatMoney(toCents(whatIf.income_delta_cents), displayCurrency)} par mois`}
            onChange={(e) => {
              setIsInteractingWhatIf(true);
              setWhatIf((prev) => ({ ...prev, income_delta_cents: Number(e.target.value) }));
            }}
          />
        </div>

        <div className="cf-field-group">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
            <label htmlFor="whatif-variable" className="cf-field-label">
              Dépenses variables ({whatIf.variable_adjustment_bp >= 0 ? '+' : ''}
              {Math.round(whatIf.variable_adjustment_bp / 100)} %)
            </label>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button
                type="button"
                className="cf-btn"
                aria-label="Réduire dépenses variables de 5 %"
                onClick={() => {
                  setIsInteractingWhatIf(true);
                  setWhatIf((prev) => ({
                    ...prev,
                    variable_adjustment_bp: Math.max(-5000, prev.variable_adjustment_bp - 500),
                  }));
                }}
              >
                −5 %
              </button>
              <button
                type="button"
                className="cf-btn"
                aria-label="Augmenter dépenses variables de 5 %"
                onClick={() => {
                  setIsInteractingWhatIf(true);
                  setWhatIf((prev) => ({
                    ...prev,
                    variable_adjustment_bp: Math.min(5000, prev.variable_adjustment_bp + 500),
                  }));
                }}
              >
                +5 %
              </button>
            </div>
          </div>
          <input
            id="whatif-variable"
            type="range"
            className="cf-range-control"
            min={-5000}
            max={5000}
            step={500}
            value={whatIf.variable_adjustment_bp}
            aria-valuetext={`${whatIf.variable_adjustment_bp >= 0 ? '+' : ''}${Math.round(whatIf.variable_adjustment_bp / 100)} % sur les dépenses variables`}
            onChange={(e) => {
              setIsInteractingWhatIf(true);
              setWhatIf((prev) => ({ ...prev, variable_adjustment_bp: Number(e.target.value) }));
            }}
          />
        </div>

        <div className="cf-field-group">
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
            <label htmlFor="whatif-oneoff" className="cf-field-label">
              Dépense ponctuelle M+1 ({formatMoney(toCents(whatIf.one_off_expense_cents), displayCurrency)})
            </label>
            {hasWhatIfChanges ? (
              <button
                type="button"
                className="cf-btn"
                onClick={() => {
                  setIsInteractingWhatIf(false);
                  setWhatIf(DEFAULT_WHAT_IF);
                }}
              >
                Réinitialiser
              </button>
            ) : null}
          </div>
          <input
            id="whatif-oneoff"
            type="range"
            className="cf-range-control"
            min={0}
            max={300000}
            step={10000}
            value={whatIf.one_off_expense_cents}
            aria-valuetext={`${formatMoney(toCents(whatIf.one_off_expense_cents), displayCurrency)} en dépense ponctuelle M+1`}
            onChange={(e) => {
              const cents = Number(e.target.value);
              setIsInteractingWhatIf(true);
              setWhatIf((prev) => ({
                ...prev,
                one_off_expense_cents: cents,
                one_off_month_index: cents > 0 ? 0 : null,
              }));
            }}
          />
        </div>
      </div>

      {scopedActiveRecurring.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
            Simuler la résiliation de :
          </span>
          {scopedActiveRecurring.slice(0, 6).map((series) => {
            const checked = whatIf.disabled_series_ids.includes(series.id);
            return (
              <label
                key={series.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  minBlockSize: '44px',
                  paddingInline: '8px',
                  border: '1px solid var(--border-subtle)',
                  borderRadius: 'var(--radius-control)',
                  cursor: 'pointer',
                  fontSize: '0.8125rem',
                }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSeriesInWhatIf(series.id)}
                />
                <span>{series.display_name}</span>
              </label>
            );
          })}
        </div>
      ) : null}
    </section>
  );
});

export default ForecastSimulatorSection;
