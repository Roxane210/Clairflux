import {
  DEFAULT_FRENCH_CATEGORY_PACK,
  addMonthsToBudgetMonth,
  buildStatisticalBudgetProposals,
  computeBudgetPlanForMonth,
  computeBudgetTable,
  computeBudgetYearPlan,
  computeSavingsGoalProrataCents,
  formatMoney,
  toCents,
  type Account,
  type BudgetAlertStatus,
  type BudgetConfig,
  type BudgetHistoryWindow,
  type BudgetMonarchGroup,
  type BudgetMonth,
  type BudgetMonthlyOverride,
  type BudgetPeriodMode,
  type BudgetPlanItem,
  type BudgetScope,
  type BudgetSettings,
  type BudgetTableRow,
  type BudgetYearRow,
  type BulkUpsertBudgetConfigsBody,
  type Category,
  type CreateRecurringSeriesBody,
  type Currency,
  type RecurringSeries,
  type Transaction,
  type UpdateBudgetSettingsBody,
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
  type FormEvent,
  type ReactElement,
} from 'react';
import type {
  BudgetActionResult,
  BudgetSettingsActionResult,
  RecurringActionResult,
} from '../../offline/useOfflineStore';
import type { BudgetSubTab, CurrencyViewMode, DashboardBankFilter } from '../dashboard/types';
import { BudgetCategoryTable } from './BudgetCategoryTable';
import { BudgetConfigDialog, type BudgetConfigDialogRequest } from './BudgetConfigDialog';
import { BudgetOverrideDialog, type BudgetOverrideDialogRequest } from './BudgetOverrideDialog';

const RecurringCalendarTab = lazy(() => import('./RecurringCalendarTab'));

export interface BudgetCrossNavigationRequest {
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categoryNames: readonly string[];
  readonly dateFrom: string;
  readonly dateTo: string;
  readonly sourceTab: 'budget' | 'overview';
}

export interface BudgetSectionProps {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly categories?: readonly Category[] | undefined;
  readonly budgetConfigs?: readonly BudgetConfig[] | undefined;
  readonly budgetMonthlyOverrides?: readonly BudgetMonthlyOverride[] | undefined;
  readonly budgetSettings?: BudgetSettings | null | undefined;
  readonly recurringSeries?: readonly RecurringSeries[] | undefined;
  readonly bankFilter: DashboardBankFilter;
  readonly currencyMode: CurrencyViewMode;
  readonly isOnline: boolean;
  readonly pendingTransferPairCount?: number | undefined;
  readonly initialViewMode?: 'month' | 'year' | 'custom' | undefined;
  readonly activeSubTab?: BudgetSubTab | undefined;
  readonly onChangeSubTab?: ((subTab: BudgetSubTab) => void) | undefined;
  readonly onUpsertBudgetConfig: (
    categoryId: string,
    payload: UpsertBudgetConfigBody,
  ) => Promise<BudgetActionResult>;
  readonly onApplyBudgetBatch?:
    | ((payload: BulkUpsertBudgetConfigsBody) => Promise<BudgetActionResult>)
    | undefined;
  readonly onDeleteBudgetConfig: (categoryId: string) => Promise<BudgetActionResult>;
  readonly onUpsertBudgetOverride: (
    categoryId: string,
    month: BudgetMonth,
    payload: UpsertBudgetOverrideBody,
  ) => Promise<BudgetActionResult>;
  readonly onUpdateBudgetSettings?:
    | ((payload: UpdateBudgetSettingsBody) => Promise<BudgetSettingsActionResult>)
    | undefined;
  readonly onNavigateToTransactions?:
    | ((request: BudgetCrossNavigationRequest) => void)
    | undefined;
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

export function resolveCategorySubtreeNames(
  categoryId: string,
  fallbackName: string,
  categories: readonly Category[],
): readonly string[] {
  const target = categories.find((cat) => cat.id === categoryId);
  const names = new Set<string>();
  if (target !== undefined) {
    names.add(target.name);
    for (const child of categories) {
      if (child.parent_id === target.id) {
        names.add(child.name);
      }
    }
  }
  if (names.size === 0 && fallbackName.trim().length > 0) {
    names.add(fallbackName.trim());
  }
  return [...names];
}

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

function monthLastDayIso(ym: BudgetMonth): string {
  const [year, month] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(year ?? 2026, month ?? 1, 0)).getUTCDate();
  return `${ym}-${String(last).padStart(2, '0')}`;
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
  budgetSettings = null,
  recurringSeries = [],
  bankFilter,
  currencyMode,
  isOnline,
  pendingTransferPairCount = 0,
  initialViewMode = 'month',
  activeSubTab,
  onChangeSubTab,
  onUpsertBudgetConfig,
  onApplyBudgetBatch,
  onDeleteBudgetConfig,
  onUpsertBudgetOverride,
  onUpdateBudgetSettings,
  onNavigateToTransactions,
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

  const defaultMonth = useMemo(() => resolveDefaultMonth(transactions), [transactions]);
  const [selectedMonth, setSelectedMonth] = useState<BudgetMonth>(defaultMonth);
  const [periodMode, setPeriodMode] = useState<BudgetPeriodMode>(initialViewMode);
  const [customStartDate, setCustomStartDate] = useState<string>(
    () => `${addMonthsToBudgetMonth(defaultMonth, -2)}-01`,
  );
  const [customEndDate, setCustomEndDate] = useState<string>(() =>
    monthLastDayIso(defaultMonth),
  );
  const [historyWindow, setHistoryWindow] = useState<BudgetHistoryWindow>(6);

  const [draftMonthlyLimits, setDraftMonthlyLimits] = useState<Map<string, number>>(
    () => new Map(),
  );
  const [savingBatch, setSavingBatch] = useState(false);
  const [batchFeedback, setBatchFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  const [configRequest, setConfigRequest] = useState<BudgetConfigDialogRequest | null>(null);
  const [overrideRequest, setOverrideRequest] = useState<BudgetOverrideDialogRequest | null>(null);
  const [openRolloverConfigId, setOpenRolloverConfigId] = useState<string | null>(null);
  const rolloverPopoverId = useId();
  const rolloverPopoverRef = useRef<HTMLDivElement | null>(null);
  const historySelectId = useId();
  const customStartId = useId();
  const customEndId = useId();
  const savingsGoalInputId = useId();

  const savedGoalCents = budgetSettings?.monthly_savings_goal_cents ?? null;
  const [goalInputText, setGoalInputText] = useState<string>(() =>
    savedGoalCents !== null ? (savedGoalCents / 100).toFixed(2) : '',
  );
  const [savingGoal, setSavingGoal] = useState(false);
  const [goalFeedback, setGoalFeedback] = useState<{
    readonly ok: boolean;
    readonly message: string;
  } | null>(null);

  useEffect(() => {
    setGoalInputText(savedGoalCents !== null ? (savedGoalCents / 100).toFixed(2) : '');
  }, [savedGoalCents]);

  const deferredMonth = useDeferredValue(selectedMonth);
  const deferredPeriodMode = useDeferredValue(periodMode);
  const deferredCustomStart = useDeferredValue(customStartDate);
  const deferredCustomEnd = useDeferredValue(customEndDate);
  const selectedYear = deferredMonth.slice(0, 4);

  const effectiveCategories = useMemo(
    () =>
      categories !== undefined && categories.length > 0
        ? categories
        : DEFAULT_FRENCH_CATEGORY_PACK,
    [categories],
  );
  const budgetScope = useMemo(
    () => resolveBudgetScope(bankFilter, currencyMode),
    [bankFilter, currencyMode],
  );
  const deferredBudgetScope = useDeferredValue(budgetScope);
  const displayCurrency: Currency = budgetScope === 'usd_only' ? 'USD' : 'EUR';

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
  }, [selectedMonth, periodMode]);

  const savedConfigByCategoryId = useMemo(
    () =>
      new Map(
        budgetConfigs
          .filter(
            (cfg) =>
              cfg.is_active &&
              cfg.currency === displayCurrency &&
              (cfg.deleted_at === null || cfg.deleted_at === undefined),
          )
          .map((cfg) => [cfg.category_id, cfg]),
      ),
    [budgetConfigs, displayCurrency],
  );

  // Merge pending slider/numeric drafts seamlessly for live preview of overruns & Épargne prévue
  const effectiveConfigs = useMemo((): readonly BudgetConfig[] => {
    if (draftMonthlyLimits.size === 0) return budgetConfigs;
    const nowIso = new Date().toISOString();
    const out: BudgetConfig[] = budgetConfigs.filter((cfg) => {
      if (cfg.currency !== displayCurrency) return true;
      const draft = draftMonthlyLimits.get(cfg.category_id);
      return draft === undefined || draft > 0;
    });

    for (const [catId, limitCents] of draftMonthlyLimits.entries()) {
      if (limitCents <= 0) continue;
      const existing = savedConfigByCategoryId.get(catId);
      if (existing !== undefined) {
        const idx = out.findIndex((c) => c.id === existing.id);
        if (idx >= 0) {
          out[idx] = { ...existing, monthly_limit_cents: limitCents };
        }
      } else {
        out.push({
          id: `00000000-0000-4000-8000-${catId.slice(-12)}`,
          category_id: catId,
          monthly_limit_cents: limitCents,
          currency: displayCurrency,
          rollover_enabled: false,
          rollover_start_month: null,
          rollover_cap_cents: null,
          is_active: true,
          revision: 0,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }
    }
    return out;
  }, [budgetConfigs, displayCurrency, draftMonthlyLimits, savedConfigByCategoryId]);

  const tableSnapshot = useMemo(
    () =>
      computeBudgetTable({
        mode: deferredPeriodMode,
        month: deferredMonth,
        year: selectedYear,
        customStartDate: deferredCustomStart,
        customEndDate: deferredCustomEnd,
        historyWindow,
        scope: deferredBudgetScope,
        categories: effectiveCategories,
        configs: effectiveConfigs,
        overrides: budgetMonthlyOverrides,
        transactions,
        accounts,
      }),
    [
      deferredPeriodMode,
      deferredMonth,
      selectedYear,
      deferredCustomStart,
      deferredCustomEnd,
      historyWindow,
      deferredBudgetScope,
      effectiveCategories,
      effectiveConfigs,
      budgetMonthlyOverrides,
      transactions,
      accounts,
    ],
  );

  const monthPlan = useMemo(
    () =>
      computeBudgetPlanForMonth({
        month: deferredMonth,
        scope: deferredBudgetScope,
        categories: effectiveCategories,
        configs: effectiveConfigs,
        overrides: budgetMonthlyOverrides,
        transactions,
        accounts,
      }),
    [
      deferredMonth,
      deferredBudgetScope,
      effectiveCategories,
      effectiveConfigs,
      budgetMonthlyOverrides,
      transactions,
      accounts,
    ],
  );

  const yearPlan = useMemo(
    () =>
      deferredPeriodMode === 'year'
        ? computeBudgetYearPlan({
            year: selectedYear,
            scope: deferredBudgetScope,
            categories: effectiveCategories,
            configs: effectiveConfigs,
            overrides: budgetMonthlyOverrides,
            transactions,
            accounts,
          })
        : null,
    [
      deferredPeriodMode,
      selectedYear,
      deferredBudgetScope,
      effectiveCategories,
      effectiveConfigs,
      budgetMonthlyOverrides,
      transactions,
      accounts,
    ],
  );

  const statisticalPreview = useMemo(
    () =>
      buildStatisticalBudgetProposals({
        referenceMonth: deferredMonth,
        historyWindow,
        scope: deferredBudgetScope,
        categories: effectiveCategories,
        transactions,
        accounts,
      }),
    [deferredMonth, historyWindow, deferredBudgetScope, effectiveCategories, transactions, accounts],
  );

  const supportsNativePopover =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  const activeRolloverItem = useMemo(
    () =>
      openRolloverConfigId === null
        ? null
        : monthPlan.items.find((it) => it.budget_config_id === openRolloverConfigId) ?? null,
    [monthPlan.items, openRolloverConfigId],
  );

  const categoryNameById = useMemo(
    () => new Map<string, string>(effectiveCategories.map((c) => [c.id, c.name])),
    [effectiveCategories],
  );

  const handleCloseConfigDialog = useCallback((): void => setConfigRequest(null), []);
  const handleCloseOverrideDialog = useCallback((): void => setOverrideRequest(null), []);

  const handleChangeMonthlyLimit = useCallback(
    (categoryId: string, nextMonthlyLimitCents: number): void => {
      setBatchFeedback(null);
      setDraftMonthlyLimits((prev) => {
        const next = new Map(prev);
        const savedLimit = savedConfigByCategoryId.get(categoryId)?.monthly_limit_cents ?? 0;
        if (nextMonthlyLimitCents === savedLimit) {
          next.delete(categoryId);
        } else {
          next.set(categoryId, nextMonthlyLimitCents);
        }
        return next;
      });
    },
    [savedConfigByCategoryId],
  );

  const handlePopulateStatisticalBudget = useCallback((): void => {
    setBatchFeedback(null);
    const next = new Map<string, number>();
    const proposedByCat = new Map(
      statisticalPreview.proposals.map((prop) => [prop.category_id, prop.monthly_limit_cents]),
    );

    for (const [catId, proposedCents] of proposedByCat.entries()) {
      const saved = savedConfigByCategoryId.get(catId)?.monthly_limit_cents ?? 0;
      if (proposedCents !== saved) {
        next.set(catId, proposedCents);
      }
    }

    for (const [catId, savedCfg] of savedConfigByCategoryId.entries()) {
      if (!proposedByCat.has(catId) && savedCfg.monthly_limit_cents > 0) {
        next.set(catId, 0);
      }
    }

    setDraftMonthlyLimits(next);
    if (next.size === 0) {
      setBatchFeedback({
        ok: true,
        message: 'Votre budget actuel correspond déjà exactement aux statistiques historiques.',
      });
    }
  }, [savedConfigByCategoryId, statisticalPreview.proposals]);

  const handleSaveDraftBatch = useCallback(async (): Promise<void> => {
    if (!isOnline || savingBatch || draftMonthlyLimits.size === 0) return;
    setSavingBatch(true);
    setBatchFeedback(null);

    const items = [...draftMonthlyLimits.entries()].map(([categoryId, limitCents]) => {
      const existing = savedConfigByCategoryId.get(categoryId);
      return {
        category_id: categoryId,
        monthly_limit_cents: limitCents,
        rollover_enabled: limitCents > 0 ? (existing?.rollover_enabled ?? false) : false,
        rollover_start_month:
          limitCents > 0 && existing?.rollover_enabled ? existing.rollover_start_month : null,
        rollover_cap_cents:
          limitCents > 0 && existing?.rollover_enabled ? existing.rollover_cap_cents : null,
        is_active: true,
      };
    });

    let outcome: BudgetActionResult;
    if (onApplyBudgetBatch) {
      outcome = await onApplyBudgetBatch({
        currency: displayCurrency,
        items,
      });
    } else {
      let lastOutcome: BudgetActionResult = { ok: true, message: 'Budget enregistré.' };
      for (const item of items) {
        lastOutcome =
          item.monthly_limit_cents === 0
            ? await onDeleteBudgetConfig(item.category_id)
            : await onUpsertBudgetConfig(item.category_id, {
                monthly_limit_cents: item.monthly_limit_cents,
                currency: displayCurrency,
                rollover_enabled: item.rollover_enabled,
                rollover_start_month: item.rollover_start_month,
                rollover_cap_cents: item.rollover_cap_cents,
                is_active: true,
              });
        if (!lastOutcome.ok) break;
      }
      outcome = lastOutcome;
    }

    setSavingBatch(false);
    setBatchFeedback(outcome);
    if (outcome.ok) {
      setDraftMonthlyLimits(new Map());
    }
  }, [
    displayCurrency,
    draftMonthlyLimits,
    isOnline,
    onApplyBudgetBatch,
    onDeleteBudgetConfig,
    onUpsertBudgetConfig,
    savedConfigByCategoryId,
    savingBatch,
  ]);

  const handleOpenConfigModal = useCallback(
    (categoryId: string): void => {
      const cfg = savedConfigByCategoryId.get(categoryId);
      if (!cfg) return;
      setConfigRequest({
        kind: 'edit',
        config: cfg,
        categoryName: categoryNameById.get(categoryId) ?? 'Catégorie',
        defaultMonth: deferredMonth,
      });
    },
    [categoryNameById, deferredMonth, savedConfigByCategoryId],
  );

  const handleOpenOverrideModal = useCallback(
    (item: BudgetPlanItem): void => {
      setOverrideRequest({ item, month: deferredMonth });
    },
    [deferredMonth],
  );

  const handleOpenYearCellOverride = useCallback(
    (row: BudgetYearRow, targetMonth: BudgetMonth): void => {
      const targetPlan = computeBudgetPlanForMonth({
        month: targetMonth,
        scope: deferredBudgetScope,
        categories: effectiveCategories,
        configs: effectiveConfigs,
        overrides: budgetMonthlyOverrides,
        transactions,
        accounts,
      });
      const matchingItem =
        targetPlan.items.find((item) => item.budget_config_id === row.budget_config_id) ??
        targetPlan.items.find((item) => item.category_id === row.category_id);
      if (matchingItem !== undefined) {
        setOverrideRequest({ item: matchingItem, month: targetMonth });
      }
    },
    [
      accounts,
      budgetMonthlyOverrides,
      deferredBudgetScope,
      effectiveCategories,
      effectiveConfigs,
      transactions,
    ],
  );

  const handleSelectRowForTransactions = useCallback(
    (row: Pick<BudgetTableRow | BudgetYearRow, 'category_id' | 'category_name'>): void => {
      if (onNavigateToTransactions === undefined) {
        return;
      }
      const dateFrom =
        deferredPeriodMode === 'year'
          ? `${selectedYear}-01-01`
          : tableSnapshot.summary.period.startDate;
      const dateTo =
        deferredPeriodMode === 'year'
          ? `${selectedYear}-12-31`
          : tableSnapshot.summary.period.endDate;
      onNavigateToTransactions({
        categoryId: row.category_id,
        categoryName: row.category_name,
        categoryNames: resolveCategorySubtreeNames(
          row.category_id,
          row.category_name,
          effectiveCategories,
        ),
        dateFrom,
        dateTo,
        sourceTab: 'budget',
      });
    },
    [
      deferredPeriodMode,
      effectiveCategories,
      onNavigateToTransactions,
      selectedYear,
      tableSnapshot.summary.period.startDate,
      tableSnapshot.summary.period.endDate,
    ],
  );

  const handleSaveSavingsGoal = useCallback(
    async (event: FormEvent<HTMLFormElement>): Promise<void> => {
      event.preventDefault();
      if (onUpdateBudgetSettings === undefined || !isOnline || savingGoal) {
        return;
      }
      const normalized = goalInputText.trim().replace(',', '.');
      let nextGoalCents: number | null = null;
      if (normalized.length > 0) {
        const parsedAmount = Number(normalized);
        if (!Number.isFinite(parsedAmount) || parsedAmount < 0 || parsedAmount > 9_999_999) {
          setGoalFeedback({
            ok: false,
            message: 'Saisissez un montant positif valide en euros (ex. 500 ou 650.00).',
          });
          return;
        }
        nextGoalCents = Math.round(parsedAmount * 100);
      }
      setSavingGoal(true);
      setGoalFeedback(null);
      const outcome = await onUpdateBudgetSettings({
        monthly_savings_goal_cents: nextGoalCents,
      });
      setSavingGoal(false);
      setGoalFeedback({ ok: outcome.ok, message: outcome.message });
    },
    [goalInputText, isOnline, onUpdateBudgetSettings, savingGoal],
  );

  const handleClearSavingsGoal = useCallback(async (): Promise<void> => {
    if (onUpdateBudgetSettings === undefined || !isOnline || savingGoal) {
      return;
    }
    setSavingGoal(true);
    setGoalFeedback(null);
    const outcome = await onUpdateBudgetSettings({ monthly_savings_goal_cents: null });
    setSavingGoal(false);
    if (outcome.ok) {
      setGoalInputText('');
    }
    setGoalFeedback({ ok: outcome.ok, message: outcome.message });
  }, [isOnline, onUpdateBudgetSettings, savingGoal]);

  const handleToggleRolloverPopover = useCallback(
    (item: BudgetPlanItem): void => {
      const isOpen = openRolloverConfigId === item.budget_config_id;
      if (supportsNativePopover) {
        if (isOpen) {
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
    },
    [openRolloverConfigId, supportsNativePopover],
  );

  const fallbackRecurringAction = useCallback(
    async (): Promise<RecurringActionResult> => ({
      ok: false,
      message: 'Action récurrente non initialisée.',
    }),
    [],
  );

  const currency = tableSnapshot.summary.display_currency;
  const totalExpensesAbsCents = Math.abs(
    tableSnapshot.summary.total_expense_actual_signed_cents,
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
                ? 'Tableau ajustable par catégorie & sous-catégorie (+ revenus, − dépenses, statistiques historiques hors virements internes)'
                : 'Coût mensuel lissé, prélèvements à venir & gestion en un geste'}
            </p>
          </div>

          {currentSubTab === 'plan' ? (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
              {periodMode !== 'custom' ? (
                <>
                  <button
                    type="button"
                    className="cf-btn"
                    aria-label={periodMode === 'month' ? 'Mois précédent' : 'Année précédente'}
                    onClick={() =>
                      setSelectedMonth((prev) =>
                        addMonthsToBudgetMonth(prev, periodMode === 'month' ? -1 : -12),
                      )
                    }
                  >
                    ‹
                  </button>
                  <span
                    className="tabular-amount"
                    style={{ fontWeight: 700, minInlineSize: '96px', textAlign: 'center' }}
                  >
                    {periodMode === 'month'
                      ? formatBudgetMonthLabel(deferredMonth)
                      : selectedYear}
                  </span>
                  <button
                    type="button"
                    className="cf-btn"
                    aria-label={periodMode === 'month' ? 'Mois suivant' : 'Année suivante'}
                    onClick={() =>
                      setSelectedMonth((prev) =>
                        addMonthsToBudgetMonth(prev, periodMode === 'month' ? 1 : 12),
                      )
                    }
                  >
                    ›
                  </button>
                </>
              ) : (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                  <label htmlFor={customStartId} style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                    Du
                  </label>
                  <input
                    id={customStartId}
                    type="date"
                    className="cf-field-input"
                    value={customStartDate}
                    onChange={(event) => setCustomStartDate(event.target.value)}
                  />
                  <label htmlFor={customEndId} style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                    au
                  </label>
                  <input
                    id={customEndId}
                    type="date"
                    className="cf-field-input"
                    value={customEndDate}
                    onChange={(event) => setCustomEndDate(event.target.value)}
                  />
                </div>
              )}

              <div className="cf-scope-bar" role="group" aria-label="Mode de période budgétaire">
                <button
                  type="button"
                  className="cf-pill-btn"
                  aria-pressed={periodMode === 'month'}
                  onClick={() => setPeriodMode('month')}
                >
                  Mois
                </button>
                <button
                  type="button"
                  className="cf-pill-btn"
                  aria-pressed={periodMode === 'year'}
                  onClick={() => setPeriodMode('year')}
                >
                  Année (12 mois)
                </button>
                <button
                  type="button"
                  className="cf-pill-btn"
                  aria-pressed={periodMode === 'custom'}
                  onClick={() => setPeriodMode('custom')}
                >
                  Personnalisée
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {currentSubTab === 'plan' ? (
          <>
            {!isOnline ? (
              <p
                role="note"
                style={{
                  padding: '12px 16px',
                  borderBlockEnd: '1px solid var(--border-subtle)',
                  color: 'var(--warning)',
                  fontWeight: 600,
                }}
              >
                Mode hors-ligne : consultation complète du budget et du rollover active. Connexion
                requise pour enregistrer des ajustements.
              </p>
            ) : null}

            {/* Barre constructeur statistique (Revenus + Dépenses hors virements internes) */}
            <div
              style={{
                padding: '14px 16px',
                borderBlockEnd: '1px solid var(--border-subtle)',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: '10px 16px',
              }}
            >
              <div style={{ display: 'grid', gap: '4px' }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px' }}>
                  <label htmlFor={historySelectId} style={{ fontWeight: 600, fontSize: '0.875rem' }}>
                    Statistiques historiques :
                  </label>
                  <select
                    id={historySelectId}
                    className="cf-field-input"
                    style={{ minBlockSize: '44px', paddingBlock: '6px' }}
                    value={String(historyWindow)}
                    onChange={(event) => {
                      const v = event.target.value;
                      setHistoryWindow(v === 'all' ? 'all' : (Number(v) as 3 | 6 | 12));
                    }}
                  >
                    <option value="3">3 derniers mois</option>
                    <option value="6">6 derniers mois</option>
                    <option value="12">12 derniers mois</option>
                    <option value="all">Tout l&apos;historique</option>
                  </select>
                </div>
                <p className="tabular-amount" style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                  Suggestion mensuelle : Revenus{' '}
                  {formatSignedMoney(statisticalPreview.proposed_income_monthly_cents, currency)} ·
                  Dépenses{' '}
                  {formatSignedMoney(statisticalPreview.proposed_expense_monthly_signed_cents, currency)}{' '}
                  · Épargne{' '}
                  <strong>
                    {formatSignedMoney(statisticalPreview.proposed_net_savings_monthly_cents, currency)}
                  </strong>
                  {' · '}
                  {tableSnapshot.summary.excluded_internal_transfer_tx_count} virement(s)
                  inter-comptes exclus
                </p>
                {pendingTransferPairCount > 0 ? (
                  <p role="note" style={{ fontSize: '0.8125rem', color: 'var(--warning)', fontWeight: 600 }}>
                    {pendingTransferPairCount} paire(s) de virements possibles attendent votre
                    confirmation dans Transactions → À réviser (IA) pour fiabiliser les statistiques
                    de revenus.
                  </p>
                ) : null}
              </div>

              <button
                type="button"
                className="cf-btn cf-btn-primary"
                disabled={!isOnline || statisticalPreview.proposals.length === 0}
                onClick={handlePopulateStatisticalBudget}
              >
                {isOnline ? 'Construire depuis l’historique' : 'Connexion requise'}
              </button>
            </div>

            {draftMonthlyLimits.size > 0 ? (
              <div className="cf-budget-pending-bar" role="region" aria-label="Modifications budgétaires en attente">
                <span className="tabular-amount" style={{ fontWeight: 600 }}>
                  {draftMonthlyLimits.size} ligne(s) modifiée(s) · Épargne prévue :{' '}
                  {formatSignedMoney(tableSnapshot.summary.planned_net_savings_cents, currency)}
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                  <button
                    type="button"
                    className="cf-btn"
                    disabled={savingBatch}
                    onClick={() => {
                      setDraftMonthlyLimits(new Map());
                      setBatchFeedback(null);
                    }}
                  >
                    Annuler
                  </button>
                  <button
                    type="button"
                    className="cf-btn cf-btn-primary"
                    disabled={!isOnline || savingBatch}
                    onClick={() => void handleSaveDraftBatch()}
                  >
                    {savingBatch ? 'Enregistrement…' : 'Enregistrer le budget'}
                  </button>
                </div>
              </div>
            ) : null}

            {batchFeedback !== null ? (
              <p
                role="status"
                style={{
                  padding: '10px 16px',
                  borderBlockEnd: '1px solid var(--border-subtle)',
                  color: batchFeedback.ok ? 'var(--accent)' : 'var(--danger)',
                  fontWeight: 600,
                  fontSize: '0.875rem',
                }}
              >
                {batchFeedback.message}
              </p>
            ) : null}

            <div
              style={{
                padding: '14px 16px',
                borderBlockEnd: '1px solid var(--border-subtle)',
                display: 'grid',
                gap: '10px',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  gap: '8px 16px',
                }}
              >
                <span style={{ fontWeight: 600 }}>Revenus − Dépenses = Reste à épargner</span>
                <span className="tabular-amount" style={{ fontSize: '0.875rem' }}>
                  Prévu : {formatSignedMoney(tableSnapshot.summary.planned_net_savings_cents, currency)}{' '}
                  · Réel :{' '}
                  <strong>
                    {formatSignedMoney(tableSnapshot.summary.actual_net_savings_cents, currency)}
                  </strong>{' '}
                  ({formatSignedMoney(tableSnapshot.summary.total_income_actual_cents, currency)} −{' '}
                  {formatMoney(toCents(totalExpensesAbsCents), currency)})
                </span>
              </div>

              {savedGoalCents !== null ? (
                <div
                  className="tabular-amount"
                  style={{
                    fontSize: '0.8125rem',
                    color: 'var(--text-secondary)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '6px 14px',
                    alignItems: 'center',
                  }}
                >
                  {currency !== 'EUR' ? (
                    <span>
                      Objectif d’épargne mensuel :{' '}
                      <strong style={{ color: 'var(--text-primary)' }}>
                        {formatMoney(toCents(savedGoalCents), 'EUR')}
                      </strong>{' '}
                      (suivi comparatif calculé en vue EUR consolidée uniquement)
                    </span>
                  ) : deferredPeriodMode === 'month' ? (
                    (() => {
                      const gap = tableSnapshot.summary.actual_net_savings_cents - savedGoalCents;
                      return (
                        <>
                          <span>
                            Objectif d’épargne mensuel :{' '}
                            <strong style={{ color: 'var(--text-primary)' }}>
                              {formatMoney(toCents(savedGoalCents), 'EUR')}
                            </strong>
                          </span>
                          <span
                            style={{
                              fontWeight: 600,
                              color: gap >= 0 ? 'var(--accent)' : 'var(--warning)',
                            }}
                          >
                            {gap >= 0
                              ? `Objectif atteint (+${formatMoney(toCents(gap), 'EUR')})`
                              : `Manque ${formatMoney(toCents(Math.abs(gap)), 'EUR')}`}
                          </span>
                        </>
                      );
                    })()
                  ) : deferredPeriodMode === 'year' ? (
                    (() => {
                      const annualGoal = savedGoalCents * 12;
                      const gap = tableSnapshot.summary.actual_net_savings_cents - annualGoal;
                      return (
                        <>
                          <span>
                            Objectif annuel (×12) :{' '}
                            <strong style={{ color: 'var(--text-primary)' }}>
                              {formatMoney(toCents(annualGoal), 'EUR')}
                            </strong>{' '}
                            ({formatMoney(toCents(savedGoalCents), 'EUR')} / mois)
                          </span>
                          <span
                            style={{
                              fontWeight: 600,
                              color: gap >= 0 ? 'var(--accent)' : 'var(--warning)',
                            }}
                          >
                            {gap >= 0
                              ? `Objectif annuel atteint (+${formatMoney(toCents(gap), 'EUR')})`
                              : `Manque ${formatMoney(toCents(Math.abs(gap)), 'EUR')}`}
                          </span>
                        </>
                      );
                    })()
                  ) : (
                    (() => {
                      const { daysInclusive, proratedCents } = computeSavingsGoalProrataCents(
                        savedGoalCents,
                        tableSnapshot.summary.period.startDate,
                        tableSnapshot.summary.period.endDate,
                      );
                      const gap = tableSnapshot.summary.actual_net_savings_cents - proratedCents;
                      return (
                        <>
                          <span>
                            Objectif mensuel de référence :{' '}
                            <strong style={{ color: 'var(--text-primary)' }}>
                              {formatMoney(toCents(savedGoalCents), 'EUR')}
                            </strong>
                          </span>
                          <span>
                            À titre indicatif (prorata sur {daysInclusive} jours) :{' '}
                            <strong>{formatMoney(toCents(proratedCents), 'EUR')}</strong> ·{' '}
                            <span
                              style={{
                                fontWeight: 600,
                                color: gap >= 0 ? 'var(--accent)' : 'var(--warning)',
                              }}
                            >
                              {gap >= 0
                                ? `+${formatMoney(toCents(gap), 'EUR')}`
                                : `−${formatMoney(toCents(Math.abs(gap)), 'EUR')}`}
                            </span>
                          </span>
                        </>
                      );
                    })()
                  )}
                </div>
              ) : null}

              {onUpdateBudgetSettings !== undefined ? (
                <form
                  onSubmit={(event) => void handleSaveSavingsGoal(event)}
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: '8px',
                  }}
                >
                  <label htmlFor={savingsGoalInputId} style={{ fontSize: '0.8125rem', fontWeight: 600 }}>
                    Objectif d’épargne mensuel (€) :
                  </label>
                  <input
                    id={savingsGoalInputId}
                    type="text"
                    inputMode="decimal"
                    className="cf-field-input tabular-amount"
                    style={{ inlineSize: '124px' }}
                    placeholder="Ex. 500"
                    value={goalInputText}
                    disabled={!isOnline || savingGoal}
                    onChange={(event) => setGoalInputText(event.target.value)}
                  />
                  <button
                    type="submit"
                    className="cf-btn"
                    disabled={!isOnline || savingGoal}
                  >
                    {savingGoal ? 'Enregistrement…' : 'Enregistrer'}
                  </button>
                  {savedGoalCents !== null ? (
                    <button
                      type="button"
                      className="cf-btn"
                      disabled={!isOnline || savingGoal}
                      onClick={() => void handleClearSavingsGoal()}
                    >
                      Effacer
                    </button>
                  ) : null}
                  {!isOnline ? (
                    <span style={{ fontSize: '0.78rem', color: 'var(--warning)', fontWeight: 600 }}>
                      Connexion requise pour modifier l’objectif
                    </span>
                  ) : null}
                  {goalFeedback ? (
                    <span
                      role={goalFeedback.ok ? 'status' : 'alert'}
                      style={{
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        color: goalFeedback.ok ? 'var(--accent)' : 'var(--danger)',
                      }}
                    >
                      {goalFeedback.message}
                    </span>
                  ) : null}
                </form>
              ) : null}
            </div>

            <div className="cf-budget-pillars-container">
              <div className="cf-budget-pillars-grid">
                {monthPlan.groups.map((grp) => (
                  <div key={grp.budget_group} className="cf-kpi-cell">
                    <span style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                      {PILLAR_LABELS[grp.budget_group]}
                    </span>
                    <span className="tabular-amount" style={{ fontSize: '1.125rem', fontWeight: 700 }}>
                      {formatMoney(toCents(grp.spent_cents), currency)} /{' '}
                      {formatMoney(toCents(grp.budgeted_cents), currency)}
                    </span>
                    <span
                      className="tabular-amount"
                      style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}
                    >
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
      ) : (
        <>
          <section className="cf-surface" aria-label="Tableau détaillé des budgets par catégorie">
            <BudgetCategoryTable
              snapshot={tableSnapshot}
              isOnline={isOnline}
              draftMonthlyLimits={draftMonthlyLimits}
              onChangeMonthlyLimit={handleChangeMonthlyLimit}
              onOpenConfigModal={handleOpenConfigModal}
              onOpenOverrideModal={
                deferredPeriodMode === 'month' ? handleOpenOverrideModal : undefined
              }
              onToggleRolloverPopover={
                deferredPeriodMode === 'month' ? handleToggleRolloverPopover : undefined
              }
              rolloverPopoverId={rolloverPopoverId}
              openRolloverConfigId={openRolloverConfigId}
              onSelectCategoryForTransactions={
                onNavigateToTransactions !== undefined
                  ? handleSelectRowForTransactions
                  : undefined
              }
            />
          </section>

          {yearPlan !== null && yearPlan.rows.length > 0 ? (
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
                      <th>Catégorie</th>
                      {yearPlan.months.map((m, idx) => (
                        <th key={m}>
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
                            onClick={() => {
                              setSelectedMonth(m);
                              setPeriodMode('month');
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
                            {onNavigateToTransactions !== undefined ? (
                              <button
                                type="button"
                                className="cf-link-btn"
                                onClick={() => handleSelectRowForTransactions(row)}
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
                                onClick={() => handleOpenYearCellOverride(row, cell.month)}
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
                                {cell.alert_status === 'warning' ||
                                cell.alert_status === 'exceeded' ? (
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
                            onClick={() => handleOpenYearCellOverride(row, cell.month)}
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
                                  cell.available_cents < 0
                                    ? 'var(--danger)'
                                    : 'var(--text-secondary)',
                              }}
                            >
                              / {formatMoney(toCents(cell.effective_limit_cents), currency)}
                            </span>
                          </button>
                        ))}
                      </div>

                      {onNavigateToTransactions !== undefined ? (
                        <div style={{ padding: '0 16px 14px' }}>
                          <button
                            type="button"
                            className="cf-btn"
                            onClick={() => handleSelectRowForTransactions(row)}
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
          ) : null}
        </>
      )}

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
      ) : activeRolloverItem !== null ? (
        <div id={rolloverPopoverId} role="region" className="cf-popover-fallback">
          <RolloverBreakdownBody item={activeRolloverItem} />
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
