import {
  addMonthsToBudgetMonth,
  computeRecurringCalendarForMonth,
  formatMoney,
  toCents,
  type Account,
  type BudgetMonth,
  type BudgetScope,
  type Category,
  type CreateRecurringSeriesBody,
  type Currency,
  type RecurringCadence,
  type RecurringCalendarOccurrence,
  type RecurringSeries,
  type Transaction,
  type UpdateRecurringSeriesBody,
} from '@clairflux/shared';
import {
  memo,
  useCallback,
  useDeferredValue,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import type { RecurringActionResult } from '../../offline/useOfflineStore';
import type { CurrencyViewMode, DashboardBankFilter } from '../dashboard/types';
import {
  RecurringSeriesDialog,
  type RecurringSeriesDialogRequest,
} from './RecurringSeriesDialog';

export interface RecurringCalendarTabProps {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly categories: readonly Category[];
  readonly recurringSeries: readonly RecurringSeries[];
  readonly bankFilter: DashboardBankFilter;
  readonly currencyMode: CurrencyViewMode;
  readonly isOnline: boolean;
  readonly initialMonth?: BudgetMonth | undefined;
  readonly initialIncludeIncome?: boolean | undefined;
  readonly initialSelectedDay?: string | null | undefined;
  readonly onCreateSeries: (payload: CreateRecurringSeriesBody) => Promise<RecurringActionResult>;
  readonly onUpdateSeries: (
    id: string,
    payload: UpdateRecurringSeriesBody,
  ) => Promise<RecurringActionResult>;
  readonly onDeleteSeries: (id: string) => Promise<RecurringActionResult>;
}

const WEEKDAY_HEADERS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'] as const;

const MONTH_SHORT_LABELS = [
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

const CADENCE_LABELS: Readonly<Record<RecurringCadence, string>> = {
  weekly: 'Hebdomadaire',
  monthly: 'Mensuelle',
  quarterly: 'Trimestrielle',
  yearly: 'Annuelle',
};

function resolveScope(bankFilter: DashboardBankFilter, currencyMode: CurrencyViewMode): BudgetScope {
  if (currencyMode === 'usd_only') return 'usd_only';
  if (bankFilter === 'boursobank') return 'bank:boursobank';
  if (bankFilter === 'revolut') return 'bank:revolut';
  return 'all_eur';
}

function resolveInitialMonth(
  transactions: readonly Transaction[],
  series: readonly RecurringSeries[],
): BudgetMonth {
  let latest = '';
  for (const tx of transactions) {
    const ym = tx.booking_date.slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/u.test(ym) && ym > latest) {
      latest = ym;
    }
  }
  if (latest.length === 7) return latest;
  const firstSeries = series[0];
  if (firstSeries) return firstSeries.next_expected_date.slice(0, 7);
  return new Date().toISOString().slice(0, 7);
}

function formatMonthLabel(ym: BudgetMonth): string {
  const idx = Number(ym.slice(5, 7)) - 1;
  return `${MONTH_SHORT_LABELS[idx] ?? ym} ${ym.slice(0, 4)}`;
}

function formatPriceHikePercent(bp: number): string {
  return `+${(bp / 100).toFixed(1).replace('.', ',')} %`;
}

function buildCalendarDays(month: BudgetMonth): {
  readonly leadingBlanks: number;
  readonly days: readonly { readonly day: number; readonly isoDate: string }[];
} {
  const year = Number(month.slice(0, 4));
  const monthNum = Number(month.slice(5, 7));
  const firstDay = new Date(Date.UTC(year, monthNum - 1, 1));
  const mondayBased = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
  const days: Array<{ readonly day: number; readonly isoDate: string }> = [];
  for (let d = 1; d <= daysInMonth; d += 1) {
    days.push({
      day: d,
      isoDate: `${month}-${String(d).padStart(2, '0')}`,
    });
  }
  return { leadingBlanks: mondayBased, days };
}

export const RecurringCalendarTab = memo(function RecurringCalendarTab({
  accounts,
  transactions,
  categories,
  recurringSeries,
  bankFilter,
  currencyMode,
  isOnline,
  initialMonth,
  initialIncludeIncome = false,
  initialSelectedDay = null,
  onCreateSeries,
  onUpdateSeries,
  onDeleteSeries,
}: RecurringCalendarTabProps): ReactElement {
  const [selectedMonth, setSelectedMonth] = useState<BudgetMonth>(
    () => initialMonth ?? resolveInitialMonth(transactions, recurringSeries),
  );
  const [includeIncome, setIncludeIncome] = useState(initialIncludeIncome);
  const [selectedDay, setSelectedDay] = useState<string | null>(initialSelectedDay);
  const [dialogRequest, setDialogRequest] = useState<RecurringSeriesDialogRequest | null>(null);
  const [actionFeedback, setActionFeedback] = useState<string | null>(null);
  const [busySeriesId, setBusySeriesId] = useState<string | null>(null);

  const deferredMonth = useDeferredValue(selectedMonth);
  const deferredIncludeIncome = useDeferredValue(includeIncome);
  const scope = useMemo(() => resolveScope(bankFilter, currencyMode), [bankFilter, currencyMode]);
  const deferredScope = useDeferredValue(scope);

  const calendarData = useMemo(
    () =>
      computeRecurringCalendarForMonth({
        month: deferredMonth,
        scope: deferredScope,
        include_income: deferredIncludeIncome,
        series: recurringSeries,
        transactions,
        accounts,
      }),
    [deferredMonth, deferredScope, deferredIncludeIncome, recurringSeries, transactions, accounts],
  );

  const displayCurrency: Currency = calendarData.display_currency;
  const prevMonth = addMonthsToBudgetMonth(deferredMonth, -1);
  const nextMonth = addMonthsToBudgetMonth(deferredMonth, 1);

  const seriesById = useMemo(
    () => new Map(recurringSeries.map((s) => [s.id, s])),
    [recurringSeries],
  );

  const occurrencesByDate = useMemo(() => {
    const map = new Map<string, RecurringCalendarOccurrence[]>();
    for (const occ of calendarData.occurrences) {
      const list = map.get(occ.date);
      if (list) list.push(occ);
      else map.set(occ.date, [occ]);
    }
    return map;
  }, [calendarData.occurrences]);

  const visibleOccurrences = useMemo(
    () =>
      selectedDay === null
        ? calendarData.occurrences
        : calendarData.occurrences.filter((occ) => occ.date === selectedDay),
    [calendarData.occurrences, selectedDay],
  );

  const inactiveSeries = useMemo(
    () =>
      calendarData.series.filter(
        (s) => s.status === 'cancelled' || s.status === 'dismissed',
      ),
    [calendarData.series],
  );

  const calendarGrid = useMemo(() => buildCalendarDays(deferredMonth), [deferredMonth]);

  const handleCloseDialog = useCallback((): void => setDialogRequest(null), []);

  const runSeriesPatch = useCallback(
    async (id: string, payload: UpdateRecurringSeriesBody): Promise<void> => {
      if (!isOnline || busySeriesId !== null) return;
      setBusySeriesId(id);
      setActionFeedback(null);
      const res = await onUpdateSeries(id, payload);
      setBusySeriesId(null);
      setActionFeedback(res.message);
    },
    [busySeriesId, isOnline, onUpdateSeries],
  );

  const runSeriesDelete = useCallback(
    async (id: string): Promise<void> => {
      if (!isOnline || busySeriesId !== null) return;
      setBusySeriesId(id);
      setActionFeedback(null);
      const res = await onDeleteSeries(id);
      setBusySeriesId(null);
      setActionFeedback(res.message);
    },
    [busySeriesId, isOnline, onDeleteSeries],
  );

  const switchMonth = useCallback((targetMonth: BudgetMonth): void => {
    setSelectedMonth(targetMonth);
    setSelectedDay(null);
  }, []);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <section className="cf-surface" style={{ padding: '16px', display: 'grid', gap: '12px' }} aria-label="Contrôles du calendrier des récurrents">
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
            <button
              type="button"
              className="cf-btn"
              aria-label="Mois précédent"
              onClick={() => switchMonth(prevMonth)}
            >
              ‹ {formatMonthLabel(prevMonth)}
            </button>
            <span className="tabular-amount" style={{ fontWeight: 700, paddingInline: '8px' }}>
              {formatMonthLabel(deferredMonth)}
            </span>
            <button
              type="button"
              className="cf-btn"
              aria-label="Mois suivant"
              onClick={() => switchMonth(nextMonth)}
            >
              {formatMonthLabel(nextMonth)} ›
            </button>
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
            <button
              type="button"
              className="cf-pill-btn"
              aria-pressed={includeIncome}
              onClick={() => setIncludeIncome((prev) => !prev)}
            >
              {includeIncome ? '✓ Inclure revenus récurrents (Inclus)' : '○ Inclure revenus récurrents (Exclus)'}
            </button>

            <button
              type="button"
              className="cf-btn cf-btn-primary"
              disabled={!isOnline}
              onClick={() =>
                setDialogRequest({
                  kind: 'create',
                  defaultDate: `${deferredMonth}-01`,
                  defaultCurrency: displayCurrency,
                })
              }
            >
              {isOnline ? '+ Ajouter une échéance' : 'Connexion requise'}
            </button>
          </div>
        </div>

        {!isOnline ? (
          <p role="note" style={{ color: 'var(--warning)', fontWeight: 600 }}>
            Mode hors-ligne : consultation du calendrier et simulateur actifs. Connexion requise pour modifier les séries récurrentes.
          </p>
        ) : null}

        {actionFeedback ? (
          <p role="status" style={{ color: 'var(--accent)', fontWeight: 600, fontSize: '0.875rem' }}>
            {actionFeedback}
          </p>
        ) : null}
      </section>

      <section className="cf-surface cf-recurring-kpis-container" aria-label="Compteurs mensuels des récurrents">
        <div className="cf-recurring-kpis">
          <div className="cf-kpi-cell">
            <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Total mensuel lissé
            </span>
            <span className="tabular-amount" style={{ fontSize: '1.25rem', fontWeight: 700 }}>
              {formatMoney(toCents(calendarData.summary.monthly_smoothed_cents), displayCurrency)}
            </span>
            <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
              dont {formatMoney(toCents(calendarData.summary.annual_smoothed_part_cents), displayCurrency)} lissés d&apos;échéances annuelles/trimestrielles
            </span>
          </div>

          <div className="cf-kpi-cell">
            <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Déjà prélevé ce mois
            </span>
            <span className="tabular-amount" style={{ fontSize: '1.25rem', fontWeight: 700 }}>
              {formatMoney(toCents(calendarData.summary.paid_this_month_cents), displayCurrency)}
            </span>
          </div>

          <div className="cf-kpi-cell">
            <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Reste à venir d&apos;ici fin de mois
            </span>
            <span className="tabular-amount" style={{ fontSize: '1.25rem', fontWeight: 700 }}>
              {formatMoney(toCents(calendarData.summary.remaining_this_month_cents), displayCurrency)}
            </span>
          </div>
        </div>
      </section>

      <div className="cf-recurring-layout">
        <section className="cf-surface" style={{ padding: '16px', display: 'grid', gap: '12px' }} aria-label="Calendrier mensuel des prélèvements">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <h3 style={{ fontSize: '1rem' }}>Calendrier {formatMonthLabel(deferredMonth)}</h3>
            {selectedDay !== null ? (
              <button
                type="button"
                className="cf-btn"
                onClick={() => setSelectedDay(null)}
              >
                Tout le mois
              </button>
            ) : null}
          </div>

          <div className="cf-cal-scroll">
            <table className="cf-cal-table" aria-label={`Jours de ${formatMonthLabel(deferredMonth)}`}>
              <thead>
                <tr>
                  {WEEKDAY_HEADERS.map((wd) => (
                    <th key={wd} scope="col" className="cf-cal-head">
                      {wd}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(() => {
                  const cells: Array<{ readonly key: string; readonly day: number | null; readonly isoDate: string | null }> = [
                    ...Array.from({ length: calendarGrid.leadingBlanks }).map((_, idx) => ({
                      key: `blank-lead-${idx}`,
                      day: null,
                      isoDate: null,
                    })),
                    ...calendarGrid.days.map((d) => ({
                      key: d.isoDate,
                      day: d.day,
                      isoDate: d.isoDate,
                    })),
                  ];
                  while (cells.length % 7 !== 0) {
                    cells.push({ key: `blank-tail-${cells.length}`, day: null, isoDate: null });
                  }
                  const weeks: typeof cells[] = [];
                  for (let i = 0; i < cells.length; i += 7) {
                    weeks.push(cells.slice(i, i + 7));
                  }
                  return weeks.map((week, wIdx) => (
                    <tr key={`week-${wIdx}`}>
                      {week.map((cell) => {
                        if (cell.isoDate === null || cell.day === null) {
                          return <td key={cell.key} aria-hidden="true" style={{ padding: '2px' }} />;
                        }
                        const dayIso = cell.isoDate;
                        const dayOccs = occurrencesByDate.get(dayIso) ?? [];
                        const isSelected = selectedDay === dayIso;
                        return (
                          <td key={cell.key} style={{ padding: '2px', verticalAlign: 'top' }}>
                            <button
                              type="button"
                              className="cf-cal-day tabular-amount"
                              style={{ inlineSize: '100%' }}
                              aria-pressed={isSelected}
                              aria-label={`${dayIso} (${dayOccs.length} échéance(s))`}
                              onClick={() => setSelectedDay((prev) => (prev === dayIso ? null : dayIso))}
                            >
                              <span style={{ fontWeight: 700 }}>{cell.day}</span>
                              {dayOccs.length > 0 ? (
                                <span className="cf-cal-dot" style={{ fontSize: '0.7rem' }}>
                                  • {dayOccs.length}
                                </span>
                              ) : null}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ));
                })()}
              </tbody>
            </table>
          </div>
        </section>

        <section className="cf-surface" style={{ padding: '16px', display: 'grid', gap: '12px' }} aria-label="Échéances chronologiques">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <h3 style={{ fontSize: '1rem' }}>
              {selectedDay !== null ? `Échéances du ${selectedDay}` : 'Échéances du mois'}
            </h3>
            <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              {visibleOccurrences.length} élément(s)
            </span>
          </div>

          {visibleOccurrences.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
              Aucune échéance prévue pour {selectedDay ?? formatMonthLabel(deferredMonth)}.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: '12px' }}>
              {visibleOccurrences.map((occ, idx) => {
                const series = seriesById.get(occ.series_id);
                const isBusy = busySeriesId === occ.series_id;
                const hasPriceHike =
                  occ.price_change_pct_bp !== null && occ.price_change_pct_bp > 0;

                return (
                  <div
                    key={`${occ.series_id}-${occ.date}-${idx}`}
                    style={{
                      paddingBlockEnd: '12px',
                      borderBlockEnd: '1px solid var(--border-subtle)',
                      display: 'grid',
                      gap: '8px',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap' }}>
                      <div>
                        <span style={{ fontWeight: 700 }}>{occ.display_name}</span>
                        <span className="tabular-amount" style={{ marginInlineStart: '8px', color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                          {occ.date} · {CADENCE_LABELS[occ.cadence]}
                        </span>
                      </div>
                      <span className="tabular-amount" style={{ fontWeight: 700 }}>
                        {formatMoney(toCents(occ.amount_cents), occ.currency)}
                      </span>
                    </div>

                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '0.8125rem', fontWeight: 600 }}>
                      <span style={{ color: occ.status === 'paid' ? 'var(--accent)' : 'var(--text-secondary)' }}>
                        {occ.status === 'paid' ? '✓ Prélevé' : '◷ À venir'}
                      </span>
                      {occ.direction === 'income' ? (
                        <span style={{ color: 'var(--accent)' }}>↗ Revenu</span>
                      ) : null}
                      {occ.source === 'manual' ? (
                        <span style={{ color: 'var(--text-secondary)' }}>✎ Ajout manuel</span>
                      ) : null}
                      {hasPriceHike && occ.price_change_pct_bp !== null ? (
                        <span style={{ color: 'var(--warning)' }}>
                          ▲ Hausse {formatPriceHikePercent(occ.price_change_pct_bp)}
                        </span>
                      ) : null}
                      {series?.status === 'cancelled' ? (
                        <span style={{ color: 'var(--danger)' }}>✕ Résilié</span>
                      ) : null}
                    </div>

                    {series ? (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                        {series.status === 'detected' ? (
                          <button
                            type="button"
                            className="cf-btn"
                            disabled={!isOnline || isBusy}
                            onClick={() => void runSeriesPatch(series.id, { status: 'confirmed' })}
                          >
                            Confirmer
                          </button>
                        ) : null}
                        {series.status === 'detected' || series.status === 'confirmed' ? (
                          <button
                            type="button"
                            className="cf-btn"
                            disabled={!isOnline || isBusy}
                            onClick={() => void runSeriesPatch(series.id, { status: 'dismissed' })}
                          >
                            Ignorer
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className="cf-btn"
                          disabled={!isOnline || isBusy}
                          onClick={() => setDialogRequest({ kind: 'edit', series })}
                        >
                          Ajuster
                        </button>
                        {series.status !== 'cancelled' ? (
                          <button
                            type="button"
                            className="cf-btn"
                            disabled={!isOnline || isBusy}
                            onClick={() => void runSeriesPatch(series.id, { status: 'cancelled' })}
                          >
                            Résilier
                          </button>
                        ) : null}
                        {series.source === 'manual' ? (
                          <button
                            type="button"
                            className="cf-btn"
                            style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }}
                            disabled={!isOnline || isBusy}
                            onClick={() => void runSeriesDelete(series.id)}
                          >
                            Supprimer
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}

          {inactiveSeries.length > 0 ? (
            <details className="cf-cat-group-details" style={{ borderBlockEnd: 0 }}>
              <summary className="cf-cat-group-summary" style={{ paddingInline: 0 }}>
                <span>Séries résiliées ou ignorées</span>
                <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                  {inactiveSeries.length}
                </span>
              </summary>
              <div style={{ display: 'grid', gap: '8px', paddingBlockStart: '8px' }}>
                {inactiveSeries.map((s) => (
                  <div
                    key={s.id}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      fontSize: '0.8125rem',
                    }}
                  >
                    <span>
                      <strong>{s.display_name}</strong> ·{' '}
                      {s.status === 'cancelled' ? '✕ Résilié' : '○ Ignoré'}
                      {s.cancelled_at ? ` (${s.cancelled_at})` : ''}
                    </span>
                    <button
                      type="button"
                      className="cf-btn"
                      disabled={!isOnline || busySeriesId === s.id}
                      onClick={() =>
                        void runSeriesPatch(s.id, { status: 'confirmed', cancelled_at: null })
                      }
                    >
                      Réactiver
                    </button>
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </section>
      </div>

      <RecurringSeriesDialog
        request={dialogRequest}
        categories={categories}
        isOnline={isOnline}
        onClose={handleCloseDialog}
        onCreateSeries={onCreateSeries}
        onUpdateSeries={onUpdateSeries}
      />
    </div>
  );
});

export default RecurringCalendarTab;
