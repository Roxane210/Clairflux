import {
  DEFAULT_FRENCH_CATEGORY_PACK,
  addMonthsToBudgetMonth,
  computeBudgetPlanForMonth,
  computeBudgetYearPlan,
  formatMoney,
  toCents,
  type Account,
  type BudgetAlertStatus,
  type BudgetConfig,
  type BudgetGroup,
  type BudgetMonarchGroup,
  type BudgetMonth,
  type BudgetMonthlyOverride,
  type BudgetPlanItem,
  type BudgetScope,
  type BudgetYearRow,
  type Category,
  type CreateRecurringSeriesBody,
  type Currency,
  type RecurringSeries,
  type Transaction,
  type UpdateRecurringSeriesBody,
  type UpsertBudgetConfigBody,
  type UpsertBudgetOverrideBody,
} from '@clairflux/shared';
import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import type { BudgetActionResult, RecurringActionResult } from '../../offline/useOfflineStore';
import type { BudgetSubTab, CurrencyViewMode, DashboardBankFilter } from '../dashboard/types';
import { BUDGET_GROUP_LABELS } from '../ledger/CategorySelectors';
import { BudgetConfigDialog, type BudgetConfigDialogRequest } from './BudgetConfigDialog';
import { BudgetOverrideDialog, type BudgetOverrideDialogRequest } from './BudgetOverrideDialog';

const RecurringCalendarTab = lazy(() => import('./RecurringCalendarTab'));

export interface BudgetSectionProps {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly categories?: readonly Category[] | undefined;
  readonly budgetConfigs?: readonly BudgetConfig[] | undefined;
  readonly budgetMonthlyOverrides?: readonly BudgetMonthlyOverride[] | undefined;
  readonly recurringSeries?: readonly RecurringSeries[] | undefined;
  readonly bankFilter: DashboardBankFilter;
  readonly currencyMode: CurrencyViewMode;
  readonly isOnline: boolean;
  readonly initialViewMode?: 'month' | 'year' | undefined;
  readonly activeSubTab?: BudgetSubTab | undefined;
  readonly onChangeSubTab?: ((subTab: BudgetSubTab) => void) | undefined;
  readonly onUpsertBudgetConfig: (
    categoryId: string,
    payload: UpsertBudgetConfigBody,
  ) => Promise<BudgetActionResult>;
  readonly onDeleteBudgetConfig: (categoryId: string) => Promise<BudgetActionResult>;
  readonly onUpsertBudgetOverride: (
    categoryId: string,
    month: BudgetMonth,
    payload: UpsertBudgetOverrideBody,
  ) => Promise<BudgetActionResult>;
  readonly onCreateRecurringSeries?:
    | ((payload: CreateRecurringSeriesBody) => Promise<RecurringActionResult>)
    | undefined;
  readonly onUpdateRecurringSeries?:
    | ((id: string, payload: UpdateRecurringSeriesBody) => Promise<RecurringActionResult>)
    | undefined;
  readonly onDeleteRecurringSeries?: ((id: string) => Promise<RecurringActionResult>) | undefined;
}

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

const PILLAR_LABELS: Readonly<Record<BudgetMonarchGroup, string>> = {
  fixed: 'Charges fixes',
  variable: 'Dépenses variables',
  non_monthly: 'Non-mensuelles',
};

const ALERT_STATUS_LABELS: Readonly<Record<BudgetAlertStatus, string>> = {
  ok: 'OK',
  warning: 'Vigilance',
  exceeded: 'Dépassé',
};

function formatSignedMoney(cents: number, currency: Currency): string {
  const normalized = toCents(cents);
  return cents > 0 ? `+${formatMoney(normalized, currency)}` : formatMoney(normalized, currency);
}

function formatBudgetMonthLabel(ym: BudgetMonth): string {
  const [year, monthStr] = ym.split('-');
  const idx = Number(monthStr) - 1;
  const label = MONTH_SHORT_LABELS[idx] ?? monthStr;
  return `${label} ${year}`;
}

function resolveDefaultMonth(transactions: readonly Transaction[]): BudgetMonth {
  let latest = '';
  for (const tx of transactions) {
    const ym = tx.booking_date.slice(0, 7);
    if (/^\d{4}-(0[1-9]|1[0-2])$/u.test(ym) && ym > latest) {
      latest = ym;
    }
  }
  if (latest.length === 7) return latest;
  return new Date().toISOString().slice(0, 7);
}

function resolveBudgetScope(
  bankFilter: DashboardBankFilter,
  currencyMode: CurrencyViewMode,
): BudgetScope {
  if (currencyMode === 'usd_only') return 'usd_only';
  if (bankFilter === 'boursobank') return 'bank:boursobank';
  if (bankFilter === 'revolut') return 'bank:revolut';
  return 'all_eur';
}

function GaugeIcon({ status }: { readonly status: BudgetAlertStatus }): ReactElement {
  if (status === 'exceeded') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="7" stroke="currentColor" strokeWidth="1.6" />
        <path d="M8 4.2v4.3M8 11.4v.4" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (status === 'warning') {
    return (
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path d="M8 2L14.5 13.2H1.5L8 2Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
        <path d="M8 6.2v3.3M8 11.4v.3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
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

function computeMonthPacingPercent(month: BudgetMonth): number {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1;
  const currentYm = `${String(currentYear).padStart(4, '0')}-${String(currentMonth).padStart(2, '0')}`;
  if (month < currentYm) return 100;
  if (month > currentYm) return 0;
  const daysInMonth = new Date(currentYear, currentMonth, 0).getDate();
  if (daysInMonth <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((now.getDate() / daysInMonth) * 100)));
}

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

function RolloverBreakdownBody({ item }: { readonly item: BudgetPlanItem }): ReactElement {
  return (
    <div style={{ display: 'grid', gap: '8px' }}>
      <p style={{ fontWeight: 700 }}>Détail du report ({item.category_name})</p>
      {item.rollover_breakdown.length === 0 ? (
        <p style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
          Ajustement ponctuel : {formatSignedMoney(item.rollover_adjustment_cents, item.currency)}
        </p>
      ) : (
        <div style={{ display: 'grid', gap: '6px', fontSize: '0.8125rem' }}>
          {item.rollover_breakdown.map((step) => (
            <div
              key={step.month}
              className="tabular-amount"
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                gap: '6px 12px',
                borderBlockEnd: '1px solid var(--border-subtle)',
                paddingBlockEnd: '4px',
              }}
            >
              <span style={{ fontWeight: 600 }}>{step.month}</span>
              <span>Plafond {formatMoney(toCents(step.effective_limit_cents), item.currency)}</span>
              <span>Report {formatSignedMoney(step.carried_rollover_cents, item.currency)}</span>
              <span>Dépensé {formatMoney(toCents(step.spent_cents), item.currency)}</span>
              <span>Dispo {formatMoney(toCents(step.available_cents), item.currency)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const BudgetSection = memo(function BudgetSection({
  accounts,
  transactions,
  categories,
  budgetConfigs = [],
  budgetMonthlyOverrides = [],
  recurringSeries = [],
  bankFilter,
  currencyMode,
  isOnline,
  initialViewMode = 'month',
  activeSubTab,
  onChangeSubTab,
  onUpsertBudgetConfig,
  onDeleteBudgetConfig,
  onUpsertBudgetOverride,
  onCreateRecurringSeries,
  onUpdateRecurringSeries,
  onDeleteRecurringSeries,
}: BudgetSectionProps): ReactElement {
  const [localSubTab, setLocalSubTab] = useState<BudgetSubTab>('plan');
  const currentSubTab = activeSubTab ?? localSubTab;
  const handleSelectSubTab = useCallback(
    (next: BudgetSubTab): void => {
      if (onChangeSubTab) {
        onChangeSubTab(next);
      } else {
        setLocalSubTab(next);
      }
    },
    [onChangeSubTab],
  );

  const [selectedMonth, setSelectedMonth] = useState<BudgetMonth>(() =>
    resolveDefaultMonth(transactions),
  );
  const [viewMode, setViewMode] = useState<'month' | 'year'>(initialViewMode);
  const [configRequest, setConfigRequest] = useState<BudgetConfigDialogRequest | null>(null);
  const [overrideRequest, setOverrideRequest] = useState<BudgetOverrideDialogRequest | null>(null);
  const [openRolloverConfigId, setOpenRolloverConfigId] = useState<string | null>(null);
  const rolloverPopoverId = useId();
  const rolloverPopoverRef = useRef<HTMLDivElement | null>(null);

  const deferredMonth = useDeferredValue(selectedMonth);
  const deferredViewMode = useDeferredValue(viewMode);
  const selectedYear = deferredMonth.slice(0, 4);
  const effectiveCategories = useMemo(
    () => (categories !== undefined && categories.length > 0 ? categories : DEFAULT_FRENCH_CATEGORY_PACK),
    [categories],
  );
  const budgetScope = useMemo(
    () => resolveBudgetScope(bankFilter, currencyMode),
    [bankFilter, currencyMode],
  );
  const deferredBudgetScope = useDeferredValue(budgetScope);

  useEffect(() => {
    setOpenRolloverConfigId(null);
    const popoverEl = rolloverPopoverRef.current;
    if (
      popoverEl &&
      typeof popoverEl.hidePopover === 'function' &&
      popoverEl.matches(':popover-open')
    ) {
      popoverEl.hidePopover();
    }
  }, [selectedMonth, viewMode]);

  const monthPlan = useMemo(
    () =>
      computeBudgetPlanForMonth({
        month: deferredMonth,
        scope: deferredBudgetScope,
        categories: effectiveCategories,
        configs: budgetConfigs,
        overrides: budgetMonthlyOverrides,
        transactions,
        accounts,
      }),
    [deferredMonth, deferredBudgetScope, effectiveCategories, budgetConfigs, budgetMonthlyOverrides, transactions, accounts],
  );

  const yearPlan = useMemo(
    () =>
      deferredViewMode === 'year'
        ? computeBudgetYearPlan({
            year: selectedYear,
            scope: deferredBudgetScope,
            categories: effectiveCategories,
            configs: budgetConfigs,
            overrides: budgetMonthlyOverrides,
            transactions,
            accounts,
          })
        : null,
    [deferredViewMode, selectedYear, deferredBudgetScope, effectiveCategories, budgetConfigs, budgetMonthlyOverrides, transactions, accounts],
  );

  const supportsNativePopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  const configById = useMemo(
    () => new Map(budgetConfigs.map((cfg) => [cfg.id, cfg])),
    [budgetConfigs],
  );

  const activeRolloverItem = useMemo(
    () =>
      openRolloverConfigId === null
        ? null
        : monthPlan.items.find((it) => it.budget_config_id === openRolloverConfigId) ?? null,
    [monthPlan.items, openRolloverConfigId],
  );

  const handleCloseConfigDialog = useCallback((): void => setConfigRequest(null), []);
  const handleCloseOverrideDialog = useCallback((): void => setOverrideRequest(null), []);

  const groupedItems = useMemo(() => {
    const subcapsByParent = new Map<string, BudgetPlanItem[]>();
    const topItems: BudgetPlanItem[] = [];
    for (const item of monthPlan.items) {
      if (item.is_subcap_under_budgeted_parent && item.parent_id !== null) {
        const list = subcapsByParent.get(item.parent_id);
        if (list !== undefined) list.push(item);
        else subcapsByParent.set(item.parent_id, [item]);
      } else {
        topItems.push(item);
      }
    }

    const order: readonly BudgetGroup[] = ['fixed', 'variable', 'non_monthly', 'savings', 'transfer', 'income'];
    return order
      .map((group) => ({
        group,
        label: BUDGET_GROUP_LABELS[group],
        roots: topItems.filter((item) => item.budget_group === group),
        subcapsByParent,
      }))
      .filter((entry) => entry.roots.length > 0);
  }, [monthPlan.items]);

  const currency = monthPlan.display_currency;
  const totalExpensesCents = monthPlan.summary.total_spent_cents + monthPlan.summary.unbudgeted_spent_cents;
  const monthPacingPercent = useMemo(() => computeMonthPacingPercent(deferredMonth), [deferredMonth]);

  const renderPlanRow = (item: BudgetPlanItem, index: number, isSubcap: boolean): ReactElement => {
    const fillPercent = Math.min(100, Math.max(0, Math.round(item.usage_percent)));
    const hasRolloverDetail = item.rollover_enabled || item.carried_rollover_cents !== 0;
    const isRolloverOpen = openRolloverConfigId === item.budget_config_id;
    const config = configById.get(item.budget_config_id);

    return (
      <div
        key={item.budget_config_id}
        className={`cf-budget-row ${index >= 6 ? 'cf-budget-row-deferred' : ''} ${isSubcap ? 'cf-budget-subcap' : ''}`}
      >
        <div className="cf-budget-head">
          <div style={{ minInlineSize: 0 }}>
            <span style={{ fontWeight: 600 }}>{item.category_name}</span>
            {isSubcap ? (
              <span style={{ marginInlineStart: '8px', color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                Sous-plafond interne
              </span>
            ) : null}
            {item.override_limit_cents !== null ? (
              <span style={{ marginInlineStart: '8px', color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                · Plafond ajusté ce mois
              </span>
            ) : null}
          </div>

          <span className="cf-budget-status" data-level={item.alert_status}>
            <GaugeIcon status={item.alert_status} />
            <span>{ALERT_STATUS_LABELS[item.alert_status]}</span>
            <span className="tabular-amount">({Math.round(item.usage_percent)} %)</span>
          </span>
        </div>

        <div
          className="cf-budget-track"
          role="progressbar"
          aria-label={`Budget ${item.category_name} : ${Math.round(item.usage_percent)} % consommé`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={fillPercent}
        >
          <div className="cf-budget-fill" data-level={item.alert_status} style={{ inlineSize: `${fillPercent}%` }} />
          <span className="cf-budget-threshold" title="Seuil vigilance 80 %" aria-hidden="true" />
          <span className="cf-budget-pacing" style={{ insetInlineStart: `${monthPacingPercent}%` }} title={`Rythme du mois : ${monthPacingPercent} %`} aria-hidden="true" />
        </div>

        <div className="cf-budget-foot">
          <span className="tabular-amount">
            Réel {formatMoney(toCents(item.spent_cents), item.currency)} / Disponible{' '}
            {formatMoney(toCents(item.effective_limit_cents + item.carried_rollover_cents), item.currency)}
          </span>
          <span
            className="tabular-amount"
            style={{ fontWeight: 600, color: item.available_cents < 0 ? 'var(--danger)' : 'var(--text-primary)' }}
          >
            {item.available_cents < 0
              ? `Dépassé de ${formatMoney(toCents(Math.abs(item.available_cents)), item.currency)}`
              : `Reste ${formatMoney(toCents(item.available_cents), item.currency)}`}
          </span>
        </div>

        {item.subcaps_exceed_parent_warning ? (
          <p role="note" style={{ color: 'var(--warning)', fontSize: '0.8125rem', fontWeight: 600 }}>
            La somme des sous-plafonds dépasse le plafond parent ce mois-ci.
          </p>
        ) : null}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
          {hasRolloverDetail ? (
            <button
              type="button"
              className="cf-btn tabular-amount"
              aria-expanded={isRolloverOpen}
              aria-controls={rolloverPopoverId}
              onClick={() => {
                if (supportsNativePopover) {
                  if (isRolloverOpen) {
                    rolloverPopoverRef.current?.hidePopover?.();
                    setOpenRolloverConfigId(null);
                  } else {
                    setOpenRolloverConfigId(item.budget_config_id);
                    rolloverPopoverRef.current?.showPopover?.();
                  }
                } else {
                  setOpenRolloverConfigId((prev) =>
                    prev === item.budget_config_id ? null : item.budget_config_id,
                  );
                }
              }}
            >
              Rollover : {formatSignedMoney(item.carried_rollover_cents, item.currency)}
            </button>
          ) : null}

          {config !== undefined ? (
            <button
              type="button"
              className="cf-btn"
              disabled={!isOnline}
              onClick={() =>
                setConfigRequest({
                  kind: 'edit',
                  config,
                  categoryName: item.category_name,
                  defaultMonth: deferredMonth,
                })
              }
            >
              Modifier
            </button>
          ) : null}

          <button
            type="button"
            className="cf-btn"
            disabled={!isOnline}
            onClick={() => setOverrideRequest({ item, month: deferredMonth })}
          >
            Ajuster ce mois
          </button>
        </div>

        {hasRolloverDetail && !supportsNativePopover && isRolloverOpen ? (
          <div id={rolloverPopoverId} role="region" className="cf-popover-fallback">
            <RolloverBreakdownBody item={item} />
          </div>
        ) : null}
      </div>
    );
  };

  const fallbackRecurringAction = useCallback(
    async (): Promise<RecurringActionResult> => ({
      ok: false,
      message: 'Action récurrente non initialisée.',
    }),
    [],
  );

  return (
    <>
      <section className="cf-surface" aria-labelledby="budget-heading">
        <div className="cf-subtabs" role="tablist" aria-label="Sous-onglets Budget">
          <button
            type="button"
            role="tab"
            className="cf-subtab-btn"
            aria-selected={currentSubTab === 'plan'}
            onClick={() => handleSelectSubTab('plan')}
          >
            Plan budgétaire
          </button>
          <button
            type="button"
            role="tab"
            className="cf-subtab-btn"
            aria-selected={currentSubTab === 'recurring'}
            onClick={() => handleSelectSubTab('recurring')}
          >
            Récurrents &amp; Calendrier
          </button>
        </div>

        <div
          style={{
            padding: '16px',
            borderBlockEnd: currentSubTab === 'plan' ? '1px solid var(--border-subtle)' : 0,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <div>
            <h2 id="budget-heading" tabIndex={-1} style={{ fontSize: '1.125rem' }}>
              {currentSubTab === 'plan' ? 'Plan budgétaire' : 'Récurrents & Calendrier'}
            </h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              {currentSubTab === 'plan'
                ? 'Enveloppes par catégorie, report cumulatif (Rollover) & sous-plafonds sans double-comptage'
                : 'Coût mensuel lissé, prélèvements à venir & gestion en un geste'}
            </p>
          </div>

          {currentSubTab === 'plan' ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              <button
                type="button"
                className="cf-btn"
                aria-label={viewMode === 'month' ? 'Mois précédent' : 'Année précédente'}
                onClick={() =>
                  setSelectedMonth((prev) => addMonthsToBudgetMonth(prev, viewMode === 'month' ? -1 : -12))
                }
              >
                ‹
              </button>
              <span className="tabular-amount" style={{ fontWeight: 700, minInlineSize: '96px', textAlign: 'center' }}>
                {viewMode === 'month' ? formatBudgetMonthLabel(deferredMonth) : selectedYear}
              </span>
              <button
                type="button"
                className="cf-btn"
                aria-label={viewMode === 'month' ? 'Mois suivant' : 'Année suivante'}
                onClick={() =>
                  setSelectedMonth((prev) => addMonthsToBudgetMonth(prev, viewMode === 'month' ? 1 : 12))
                }
              >
                ›
              </button>

              <div className="cf-scope-bar" role="group" aria-label="Mode d'affichage budgétaire">
                <button type="button" className="cf-pill-btn" aria-pressed={viewMode === 'month'} onClick={() => setViewMode('month')}>
                  Vue Mois
                </button>
                <button type="button" className="cf-pill-btn" aria-pressed={viewMode === 'year'} onClick={() => setViewMode('year')}>
                  Vue Année (12 mois)
                </button>
              </div>

              <button
                type="button"
                className="cf-btn cf-btn-primary"
                disabled={!isOnline}
                onClick={() =>
                  setConfigRequest({ kind: 'create', defaultMonth: deferredMonth, defaultCurrency: currency })
                }
              >
                {isOnline ? '+ Nouvelle enveloppe' : 'Connexion requise'}
              </button>
            </div>
          ) : null}
        </div>

        {currentSubTab === 'plan' ? (
          <>
            {!isOnline ? (
              <p role="note" style={{ padding: '12px 16px', borderBlockEnd: '1px solid var(--border-subtle)', color: 'var(--warning)', fontWeight: 600 }}>
                Mode hors-ligne : consultation complète du budget et du rollover active. Connexion requise pour modifier les enveloppes.
              </p>
            ) : null}

            <div
              style={{
                padding: '14px 16px',
                borderBlockEnd: '1px solid var(--border-subtle)',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: '8px 16px',
              }}
            >
              <span style={{ fontWeight: 600 }}>Revenus − Dépenses = Reste à épargner</span>
              <span className="tabular-amount" style={{ fontSize: '0.875rem' }}>
                Prévu : {formatMoney(toCents(monthPlan.summary.planned_savings_cents), currency)} · Réel :{' '}
                <strong>{formatMoney(toCents(monthPlan.summary.actual_savings_cents), currency)}</strong>{' '}
                ({formatMoney(toCents(monthPlan.summary.month_income_cents), currency)} −{' '}
                {formatMoney(toCents(totalExpensesCents), currency)})
              </span>
            </div>

            <div className="cf-budget-pillars-container">
              <div className="cf-budget-pillars-grid">
                {monthPlan.groups.map((grp) => (
                  <div key={grp.budget_group} className="cf-kpi-cell">
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                      {PILLAR_LABELS[grp.budget_group]}
                    </span>
                    <span className="tabular-amount" style={{ fontSize: '1.125rem', fontWeight: 700 }}>
                      {formatMoney(toCents(grp.spent_cents), currency)} / {formatMoney(toCents(grp.budgeted_cents), currency)}
                    </span>
                    <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                      Reste : {formatMoney(toCents(grp.available_cents), currency)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </>
        ) : null}
      </section>

      {currentSubTab === 'recurring' ? (
        <Suspense
          fallback={
            <section className="cf-surface" style={{ padding: '16px' }} aria-busy="true">
              Chargement du calendrier des récurrents…
            </section>
          }
        >
          <RecurringCalendarTab
            accounts={accounts}
            transactions={transactions}
            categories={effectiveCategories}
            recurringSeries={recurringSeries}
            bankFilter={bankFilter}
            currencyMode={currencyMode}
            isOnline={isOnline}
            onCreateSeries={onCreateRecurringSeries ?? fallbackRecurringAction}
            onUpdateSeries={onUpdateRecurringSeries ?? fallbackRecurringAction}
            onDeleteSeries={onDeleteRecurringSeries ?? fallbackRecurringAction}
          />
        </Suspense>
      ) : deferredViewMode === 'month' ? (
        <section className="cf-surface" aria-label="Détail des budgets du mois">
          {groupedItems.length === 0 ? (
            <p style={{ padding: '24px 16px', color: 'var(--text-secondary)' }}>
              Aucune enveloppe budgétaire configurée — cliquez sur « + Nouvelle enveloppe » pour démarrer.
            </p>
          ) : (
            groupedItems.map(({ group, label, roots, subcapsByParent }) => (
              <details key={group} open className="cf-cat-group-details">
                <summary className="cf-cat-group-summary">
                  <span>{label}</span>
                  <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                    {roots.length} enveloppe(s)
                  </span>
                </summary>
                <div className="cf-budget-list">
                  {roots.map((root, index) => {
                    const subcaps = subcapsByParent.get(root.category_id) ?? [];
                    return (
                      <div key={root.budget_config_id}>
                        {renderPlanRow(root, index, false)}
                        {subcaps.map((sub, subIdx) => renderPlanRow(sub, index + subIdx + 1, true))}
                      </div>
                    );
                  })}
                </div>
              </details>
            ))
          )}
        </section>
      ) : yearPlan !== null ? (
        <section className="cf-surface" aria-label={`Matrice budgétaire ${selectedYear}`}>
          <div style={{ padding: '16px', borderBlockEnd: '1px solid var(--border-subtle)' }}>
            <h3 style={{ fontSize: '1rem' }}>Vue Année {selectedYear} (12 mois)</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
              Touchez un mois pour ouvrir son détail complet.
            </p>
          </div>
          {yearPlan.rows.length === 0 ? (
            <p style={{ padding: '24px 16px', color: 'var(--text-secondary)' }}>
              Aucune enveloppe budgétaire configurée pour {selectedYear}.
            </p>
          ) : (
            <div className="cf-budget-year-wrap">
              <table className="cf-table cf-budget-year-table">
                <thead>
                  <tr>
                    <th>Catégorie</th>
                    {yearPlan.months.map((m, idx) => (
                      <th key={m}>
                        <button
                          type="button"
                          className="cf-touch-target"
                          style={{ border: 0, background: 'transparent', font: 'inherit', color: 'inherit', cursor: 'pointer', padding: 0 }}
                          onClick={() => {
                            setSelectedMonth(m);
                            setViewMode('month');
                          }}
                        >
                          {MONTH_SHORT_LABELS[idx] ?? m}
                        </button>
                      </th>
                    ))}
                    <th>Total annuel</th>
                  </tr>
                </thead>
                <tbody>
                  {yearPlan.rows.map((row) => {
                    const annualStatus = computeAnnualAlertStatus(row);
                    return (
                      <tr key={row.budget_config_id}>
                        <td style={{ fontWeight: row.is_subcap_under_budgeted_parent ? 400 : 600 }}>
                          {row.is_subcap_under_budgeted_parent ? `↳ ${row.category_name}` : row.category_name}
                        </td>
                        {row.months.map((cell) => (
                          <td key={cell.month} className="tabular-amount">
                            <div>{formatMoney(toCents(cell.spent_cents), currency)}</div>
                            <div style={{ fontSize: '0.75rem', color: cell.available_cents < 0 ? 'var(--danger)' : 'var(--text-secondary)' }}>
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
                          </td>
                        ))}
                        <td className="tabular-amount" style={{ fontWeight: 700 }}>
                          <div>{formatMoney(toCents(row.annual_spent_cents), currency)}</div>
                          <div style={{ fontSize: '0.75rem', color: row.annual_available_cents < 0 ? 'var(--danger)' : 'var(--text-secondary)' }}>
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
          )}
        </section>
      ) : null}

      {supportsNativePopover ? (
        <div
          ref={rolloverPopoverRef}
          id={rolloverPopoverId}
          popover="auto"
          className="cf-popover"
          onToggle={(event) => {
            if ('newState' in event.nativeEvent && event.nativeEvent.newState === 'closed') {
              setOpenRolloverConfigId(null);
            }
          }}
        >
          {activeRolloverItem ? <RolloverBreakdownBody item={activeRolloverItem} /> : null}
        </div>
      ) : null}

      <BudgetConfigDialog
        request={configRequest}
        categories={effectiveCategories}
        isOnline={isOnline}
        onClose={handleCloseConfigDialog}
        onUpsertConfig={onUpsertBudgetConfig}
        onDeleteConfig={onDeleteBudgetConfig}
      />

      <BudgetOverrideDialog
        request={overrideRequest}
        isOnline={isOnline}
        onClose={handleCloseOverrideDialog}
        onUpsertOverride={onUpsertBudgetOverride}
      />
    </>
  );
});

export default BudgetSection;
