import '@fontsource/plus-jakarta-sans/latin-600.css';
import '@fontsource/plus-jakarta-sans/latin-700.css';
import '@fontsource/plus-jakarta-sans/latin-ext-600.css';
import '@fontsource/plus-jakarta-sans/latin-ext-700.css';
import '@fontsource/dm-sans/latin-400.css';
import '@fontsource/dm-sans/latin-500.css';
import '@fontsource/dm-sans/latin-600.css';
import '@fontsource/dm-sans/latin-ext-400.css';
import '@fontsource/dm-sans/latin-ext-500.css';
import '@fontsource/dm-sans/latin-ext-600.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-500.css';
import '@fontsource/jetbrains-mono/latin-600.css';
import '@fontsource/jetbrains-mono/latin-ext-400.css';
import '@fontsource/jetbrains-mono/latin-ext-500.css';
import '@fontsource/jetbrains-mono/latin-ext-600.css';
import './styles/app.css';
import {
  CLAIRFLUX_BUILD_VERSION,
  DEFAULT_FRENCH_CATEGORY_PACK,
  buildBudgetAlertsForMonth,
  computeBudgetPlanForMonth,
  type AccountId,
  type BudgetAlertEntry,
  type MergeAccountsBody,
  type TransactionId,
} from '@clairflux/shared';
import {
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from 'react';
import { createRoot } from 'react-dom/client';
import { AuthUnlockScreen } from './features/auth/AuthUnlockScreen';
import {
  checkAuthSession,
  restorePersistedBearerToken,
  submitLogout,
  type AuthSessionState,
  type LoginResponse,
} from './features/auth/authClient';
import {
  BottomTabBar,
  BudgetAlertsPanel,
  ChartsSkeleton,
  DesktopSidebar,
  KpiSummaryCard,
  OfflineStatusBanner,
  SyncDrivePanel,
} from './features/dashboard/DashboardChrome';
import { GlobalFilterBar } from './features/dashboard/GlobalFilterBar';
import {
  assertTabExhaustive,
  computeKpiMetrics,
  DEFAULT_TIME_RANGE,
  EMPTY_LIVE_DATASET,
  resolveDateBounds,
  resolveSelectedTransactionContext,
  runWithViewTransition,
  usePrefersReducedMotion,
  type AppTab,
  type BudgetSubTab,
  type CurrencyViewMode,
  type DashboardBankFilter,
  type ExpenseComparisonMode,
  type TimeRangeFilter,
  type TransactionsSubTab,
} from './features/dashboard/types';
import { resolveCategorySubtreeNames } from './features/budget/budgetNavigation';
import type { BudgetCrossNavigationRequest } from './features/budget/BudgetSection';
import type { LedgerCrossNavigationFilter } from './features/ledger/TransactionsSection';
import { useOfflineStore, type MergeAccountsActionResult } from './offline/useOfflineStore';

const DashboardCharts = lazy(() => import('./features/dashboard/DashboardCharts'));
const OverviewAnalyticsPanel = lazy(
  () => import('./features/analytics/OverviewAnalyticsPanel'),
);
const BudgetSection = lazy(() => import('./features/budget/BudgetSection'));
const TransactionsSection = lazy(() => import('./features/ledger/TransactionsSection'));
const BottomSheetNoteDialog = lazy(() => import('./features/ledger/BottomSheetNoteDialog'));
const SettingsDialog = lazy(() =>
  import('./features/settings/SettingsDialog').then((module) => ({
    default: module.SettingsDialog,
  })),
);

const EXCLUDED_ACCOUNTS_STORAGE_KEY = 'clairflux_overview_excluded_accounts_v1' as const;

function readInitialExcludedAccountIds(): ReadonlySet<string> {
  if (typeof window === 'undefined') {
    return new Set();
  }
  try {
    const raw = window.localStorage.getItem(EXCLUDED_ACCOUNTS_STORAGE_KEY);
    if (raw === null) {
      return new Set();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

const HEADING_BY_TAB: Readonly<Record<AppTab['kind'], string>> = {
  overview: 'overview-heading',
  budget: 'budget-heading',
  transactions: 'ledger-heading',
  sync: 'sync-heading',
};

function ClairFluxApp(): ReactElement {
  const prefersReducedMotion = usePrefersReducedMotion();
  const [authState, setAuthState] = useState<AuthSessionState>({ kind: 'checking' });
  const [loggedOutExplicitly, setLoggedOutExplicitly] = useState(false);

  const handleUnauthorized = useCallback((): void => {
    setAuthState({
      kind: 'unauthenticated',
      message: 'Session expirée ou absente. Veuillez vous reconnecter.',
    });
  }, []);

  const store = useOfflineStore(EMPTY_LIVE_DATASET, {
    onUnauthorized: handleUnauthorized,
  });
  const {
    dataset,
    isOnline,
    isSyncingDrive,
    pendingOutboxCount,
    syncMessage,
    aiBackfillStatus,
    aiReviewItems,
    aiRuleSuggestions,
    isAiLoading,
    flushNow,
    syncFromServer,
    triggerDriveSync,
    refreshAiStatus,
    triggerAiBackfill,
    cancelAiBackfill,
    fetchAiReviewQueue,
    resolveAiReviewDecisions,
    acceptAiRuleSuggestion,
    dismissAiRuleSuggestion,
  } = store;

  const hasCachedData =
    !loggedOutExplicitly &&
    (dataset.revision > 0 || dataset.transactions.length > 0 || dataset.accounts.length > 0);
  const hasCachedDataRef = useRef(hasCachedData);
  hasCachedDataRef.current = hasCachedData;

  useEffect(() => {
    const controller = new AbortController();

    void restorePersistedBearerToken()
      .then(() =>
        checkAuthSession({
          isOnline,
          signal: controller.signal,
        }),
      )
      .then((outcome) => {
      if (controller.signal.aborted) {
        return;
      }
      switch (outcome.kind) {
        case 'authenticated':
          setAuthState({
            kind: 'authenticated',
            clientKind: outcome.session.client_kind,
            sessionId: outcome.session.session_id,
            expiresAt: outcome.session.expires_at,
          });
          void syncFromServer();
          break;
        case 'unauthenticated':
          setAuthState({ kind: 'unauthenticated', message: outcome.message });
          break;
        case 'offline':
          setAuthState(
            hasCachedDataRef.current
              ? { kind: 'offline_cached' }
              : { kind: 'unauthenticated', message: null },
          );
          break;
        case 'error':
          setAuthState({ kind: 'unauthenticated', message: outcome.message });
          break;
      }
    });

    return () => {
      controller.abort();
    };
  }, [isOnline, syncFromServer]);

  const [activeTab, setActiveTab] = useState<AppTab>({ kind: 'overview' });
  const [activeSubTab, setActiveSubTab] = useState<TransactionsSubTab>('operations');
  const [activeBudgetSubTab, setActiveBudgetSubTab] = useState<BudgetSubTab>('plan');
  const [bankFilter, setBankFilter] = useState<DashboardBankFilter>('all');
  const [currencyMode, setCurrencyMode] = useState<CurrencyViewMode>('eur_consolidated');
  const [comparisonMode, setComparisonMode] = useState<ExpenseComparisonMode>('prev_month');
  const [timeRange, setTimeRange] = useState<TimeRangeFilter>(DEFAULT_TIME_RANGE);
  const [selectedTxId, setSelectedTxId] = useState<TransactionId | null>(null);
  const [hasOpenedDialog, setHasOpenedDialog] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [hasOpenedSettings, setHasOpenedSettings] = useState(false);
  const [rulePrefillPattern, setRulePrefillPattern] = useState('');
  const [crossNavFilter, setCrossNavFilter] = useState<LedgerCrossNavigationFilter | null>(null);
  const [excludedAccountIds, setExcludedAccountIds] = useState<ReadonlySet<string>>(
    readInitialExcludedAccountIds,
  );

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      window.localStorage.setItem(
        EXCLUDED_ACCOUNTS_STORAGE_KEY,
        JSON.stringify([...excludedAccountIds]),
      );
    } catch {
      // Ignore storage quota errors cleanly
    }
  }, [excludedAccountIds]);

  const handleOpenSettings = useCallback((): void => {
    setHasOpenedSettings(true);
    setSettingsOpen(true);
  }, []);

  const handleToggleAccountId = useCallback((accountId: AccountId): void => {
    setExcludedAccountIds((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) {
        next.delete(accountId);
      } else {
        next.add(accountId);
      }
      return next;
    });
  }, []);

  const handleSetVisibleAccountsChecked = useCallback(
    (accountIds: readonly AccountId[], checked: boolean): void => {
      setExcludedAccountIds((prev) => {
        const next = new Set(prev);
        for (const id of accountIds) {
          if (checked) {
            next.delete(id);
          } else {
            next.add(id);
          }
        }
        return next;
      });
    },
    [],
  );

  const handleMergeAccounts = useCallback(
    async (payload: MergeAccountsBody): Promise<MergeAccountsActionResult> => {
      const outcome = await store.mergeAccounts(payload);
      if (outcome.ok && !payload.dry_run) {
        const mergedSet = new Set<string>(payload.source_account_ids);
        setExcludedAccountIds((prev) => {
          const next = new Set([...prev].filter((id) => !mergedSet.has(id)));
          return next;
        });
      }
      return outcome;
    },
    [store],
  );

  const pendingApprovals = useMemo(
    () => (dataset.pendingAccountApprovals ?? []).filter((item) => item.status === 'pending'),
    [dataset.pendingAccountApprovals],
  );

  const revolutAccountCount = useMemo(
    () => dataset.accounts.filter((account) => account.bank === 'revolut').length,
    [dataset.accounts],
  );

  const overviewAccounts = useMemo(
    () => dataset.accounts.filter((account) => !excludedAccountIds.has(account.id)),
    [dataset.accounts, excludedAccountIds],
  );

  const overviewAccountIdSet = useMemo<ReadonlySet<string>>(
    () => new Set<string>(overviewAccounts.map((account) => account.id)),
    [overviewAccounts],
  );

  const overviewTransactions = useMemo(
    () => dataset.transactions.filter((tx) => overviewAccountIdSet.has(tx.account_id)),
    [dataset.transactions, overviewAccountIdSet],
  );

  const overviewBalanceAnchors = useMemo(
    () =>
      (dataset.balanceAnchors ?? []).filter((anchor) =>
        overviewAccountIdSet.has(anchor.account_id),
      ),
    [dataset.balanceAnchors, overviewAccountIdSet],
  );

  const overviewRecurringSeries = useMemo(
    () =>
      (dataset.recurringSeries ?? []).filter(
        (series) => series.account_id === null || overviewAccountIdSet.has(series.account_id),
      ),
    [dataset.recurringSeries, overviewAccountIdSet],
  );

  const dateBounds = useMemo(
    () => resolveDateBounds(timeRange, dataset.transactions),
    [timeRange, dataset.transactions],
  );

  const kpiMetrics = useMemo(
    () =>
      activeTab.kind === 'overview'
        ? computeKpiMetrics(
            overviewAccounts,
            overviewTransactions,
            bankFilter,
            currencyMode,
            dateBounds,
            overviewBalanceAnchors,
          )
        : null,
    [
      activeTab.kind,
      overviewAccounts,
      overviewTransactions,
      overviewBalanceAnchors,
      bankFilter,
      currencyMode,
      dateBounds,
    ],
  );

  const { selectedTx, selectedAccount, currentNote } = useMemo(
    () => resolveSelectedTransactionContext(dataset, selectedTxId),
    [dataset, selectedTxId],
  );

  const handleAuthenticated = useCallback(
    (session: LoginResponse): void => {
      setLoggedOutExplicitly(false);
      setAuthState({
        kind: 'authenticated',
        clientKind: session.client_kind,
        sessionId: session.session_id,
        expiresAt: session.expires_at,
      });
      void syncFromServer();
    },
    [syncFromServer],
  );

  const handleContinueOffline = useCallback((): void => {
    if (loggedOutExplicitly) {
      return;
    }
    setAuthState({ kind: 'offline_cached' });
  }, [loggedOutExplicitly]);

  const handleLogout = useCallback(async (): Promise<void> => {
    await submitLogout({});
    setLoggedOutExplicitly(true);
    try {
      await store.clearLocalCache();
    } catch {
      // Ignore IndexedDB wipe errors on restricted private browsers
    }
    setExcludedAccountIds(new Set());
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.removeItem(EXCLUDED_ACCOUNTS_STORAGE_KEY);
      } catch {
        // Ignore storage errors
      }
    }
    setAuthState({ kind: 'unauthenticated', message: 'Vous avez été déconnecté.' });
  }, [store]);

  const handleSelectTab = useCallback(
    (nextTab: AppTab): void => {
      runWithViewTransition(
        () => setActiveTab(nextTab),
        prefersReducedMotion,
        HEADING_BY_TAB[nextTab.kind],
      );
    },
    [prefersReducedMotion],
  );

  const overviewBudgetAlertsSummary = useMemo(() => {
    const categories =
      dataset.categories !== undefined && dataset.categories.length > 0
        ? dataset.categories
        : DEFAULT_FRENCH_CATEGORY_PACK;
    if (activeTab.kind !== 'overview') {
      return {
        monthLabel: '',
        monthStart: '',
        monthEnd: '',
        hasConfiguredBudgets: false,
        monthProgressPercent: 0,
        alerts: [] as ReturnType<typeof buildBudgetAlertsForMonth>['alerts'],
        categories,
      };
    }
    const now = new Date();
    const currentYm = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const lastDay = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
    ).getUTCDate();
    const monthStart = `${currentYm}-01`;
    const monthEnd = `${currentYm}-${String(lastDay).padStart(2, '0')}`;
    const scope =
      currencyMode === 'usd_only'
        ? 'usd_only'
        : bankFilter === 'boursobank'
          ? 'bank:boursobank'
          : bankFilter === 'revolut'
            ? 'bank:revolut'
            : 'all_eur';
    const monthPlan = computeBudgetPlanForMonth({
      month: currentYm,
      scope,
      categories,
      configs: dataset.budgetConfigs ?? [],
      overrides: dataset.budgetMonthlyOverrides ?? [],
      transactions: overviewTransactions,
      accounts: overviewAccounts,
    });
    const built = buildBudgetAlertsForMonth({ monthPlan, referenceDate: now });
    return {
      monthLabel: currentYm,
      monthStart,
      monthEnd,
      hasConfiguredBudgets: monthPlan.items.length > 0,
      monthProgressPercent: built.month_progress_percent,
      alerts: built.alerts,
      categories,
    };
  }, [
    activeTab.kind,
    bankFilter,
    currencyMode,
    dataset.budgetConfigs,
    dataset.budgetMonthlyOverrides,
    dataset.categories,
    overviewAccounts,
    overviewTransactions,
  ]);

  const handleNavigateToTransactions = useCallback(
    (request: BudgetCrossNavigationRequest): void => {
      setCrossNavFilter({
        label: request.categoryName,
        categoryNames: request.categoryNames,
        dateFrom: request.dateFrom,
        dateTo: request.dateTo,
        sourceTab: request.sourceTab,
      });
      setActiveSubTab('operations');
      handleSelectTab({ kind: 'transactions' });
    },
    [handleSelectTab],
  );

  const handleSelectOverviewAlert = useCallback(
    (alert: BudgetAlertEntry): void => {
      const categoryNames = resolveCategorySubtreeNames(
        alert.category_id,
        alert.category_name,
        overviewBudgetAlertsSummary.categories,
      );
      handleNavigateToTransactions({
        categoryId: alert.category_id,
        categoryName: alert.category_name,
        categoryNames,
        dateFrom: overviewBudgetAlertsSummary.monthStart,
        dateTo: overviewBudgetAlertsSummary.monthEnd,
        sourceTab: 'overview',
      });
    },
    [
      handleNavigateToTransactions,
      overviewBudgetAlertsSummary.categories,
      overviewBudgetAlertsSummary.monthEnd,
      overviewBudgetAlertsSummary.monthStart,
    ],
  );

  const handleSelectTransaction = useCallback((transactionId: TransactionId): void => {
    setHasOpenedDialog(true);
    setSelectedTxId(transactionId);
  }, []);

  const handleCreateRuleFromLabel = useCallback(
    (label: string): void => {
      setRulePrefillPattern(label);
      setSelectedTxId(null);
      setActiveSubTab('rules');
      runWithViewTransition(
        () => setActiveTab({ kind: 'transactions' }),
        prefersReducedMotion,
        HEADING_BY_TAB.transactions,
      );
    },
    [prefersReducedMotion],
  );

  const handleFlushOutbox = useCallback((): void => {
    void flushNow();
  }, [flushNow]);

  const handleTriggerDriveSync = useCallback((): void => {
    void triggerDriveSync();
  }, [triggerDriveSync]);

  const handleOpenAiReviewQueue = useCallback((): void => {
    setActiveSubTab('review');
    runWithViewTransition(
      () => setActiveTab({ kind: 'transactions' }),
      prefersReducedMotion,
      HEADING_BY_TAB.transactions,
    );
    if (isOnline) {
      void fetchAiReviewQueue();
    }
  }, [fetchAiReviewQueue, isOnline, prefersReducedMotion]);

  const handleOpenRecurringCalendar = useCallback((): void => {
    setActiveBudgetSubTab('recurring');
    runWithViewTransition(
      () => setActiveTab({ kind: 'budget' }),
      prefersReducedMotion,
      HEADING_BY_TAB.budget,
    );
  }, [prefersReducedMotion]);

  const handleChangeTransactionsSubTab = useCallback(
    (nextSubTab: TransactionsSubTab): void => {
      setActiveSubTab(nextSubTab);
      if (nextSubTab === 'review' && isOnline) {
        void fetchAiReviewQueue();
      }
    },
    [fetchAiReviewQueue, isOnline],
  );

  useEffect(() => {
    if (authState.kind === 'authenticated' && isOnline) {
      void refreshAiStatus();
    }
  }, [authState.kind, isOnline, refreshAiStatus]);

  if (authState.kind === 'checking') {
    return (
      <div className="cf-auth-shell">
        <main className="cf-surface cf-auth-card" aria-busy="true">
          <h1 style={{ fontSize: '1.5rem' }}>ClairFlux</h1>
          <p role="status" style={{ color: 'var(--text-secondary)' }}>
            Vérification de votre session en cours…
          </p>
        </main>
      </div>
    );
  }

  if (authState.kind === 'unauthenticated') {
    return (
      <AuthUnlockScreen
        isOnline={isOnline}
        initialMessage={authState.message}
        hasCachedData={hasCachedData}
        onAuthenticated={handleAuthenticated}
        onContinueOffline={handleContinueOffline}
      />
    );
  }

  const showGlobalFilterBar =
    activeTab.kind === 'overview' ||
    activeTab.kind === 'budget' ||
    activeTab.kind === 'transactions';

  const renderTabContent = (): ReactElement => {
    switch (activeTab.kind) {
      case 'overview':
        return (
          <>
            <h2 id="overview-heading" tabIndex={-1} style={{ fontSize: '1.125rem' }}>
              Synthèse financière
            </h2>
            {kpiMetrics ? <KpiSummaryCard {...kpiMetrics} periodLabel={dateBounds.label} /> : null}
            <Suspense fallback={<ChartsSkeleton />}>
              <DashboardCharts
                accounts={overviewAccounts}
                dialogAccounts={dataset.accounts}
                dialogTransactions={dataset.transactions}
                dialogBalanceAnchors={dataset.balanceAnchors}
                transactions={overviewTransactions}
                balanceAnchors={overviewBalanceAnchors}
                bankFilter={bankFilter}
                currencyMode={currencyMode}
                comparisonMode={comparisonMode}
                dateBounds={dateBounds}
                isOnline={isOnline}
                prefersReducedMotion={prefersReducedMotion}
                onChangeComparisonMode={setComparisonMode}
                onUpsertBalanceAnchor={store.upsertBalanceAnchor}
                onDeleteBalanceAnchor={store.deleteBalanceAnchor}
              />
            </Suspense>
            <Suspense fallback={<ChartsSkeleton />}>
              <OverviewAnalyticsPanel
                accounts={overviewAccounts}
                transactions={overviewTransactions}
                categories={dataset.categories}
                recurringSeries={overviewRecurringSeries}
                latestAiBrief={dataset.latestAiBrief}
                bankFilter={bankFilter}
                currencyMode={currencyMode}
                dateBounds={dateBounds}
                startingBalanceCents={kpiMetrics?.balanceCents ?? 0}
                isOnline={isOnline}
                isAiLoading={isAiLoading}
                prefersReducedMotion={prefersReducedMotion}
                onOpenRecurringCalendar={handleOpenRecurringCalendar}
                onGenerateAiMonthlyBrief={store.generateAiMonthlyBrief}
              />
            </Suspense>
            <BudgetAlertsPanel
              budgets={dataset.budgets}
              realAlerts={overviewBudgetAlertsSummary.alerts}
              monthLabel={overviewBudgetAlertsSummary.monthLabel}
              hasConfiguredBudgets={overviewBudgetAlertsSummary.hasConfiguredBudgets}
              monthProgressPercent={overviewBudgetAlertsSummary.monthProgressPercent}
              onOpenBudget={() => handleSelectTab({ kind: 'budget' })}
              onSelectAlert={handleSelectOverviewAlert}
            />
          </>
        );
      case 'budget':
        return (
          <Suspense fallback={<ChartsSkeleton />}>
            <BudgetSection
              accounts={dataset.accounts}
              transactions={dataset.transactions}
              categories={dataset.categories}
              budgetConfigs={dataset.budgetConfigs}
              budgetMonthlyOverrides={dataset.budgetMonthlyOverrides}
              budgetSettings={dataset.budgetSettings}
              recurringSeries={dataset.recurringSeries}
              bankFilter={bankFilter}
              currencyMode={currencyMode}
              isOnline={isOnline}
              pendingTransferPairCount={store.pendingTransferPairs.length}
              activeSubTab={activeBudgetSubTab}
              onChangeSubTab={setActiveBudgetSubTab}
              onUpsertBudgetConfig={store.upsertBudgetConfig}
              onApplyBudgetBatch={store.applyBudgetConfigsBatch}
              onDeleteBudgetConfig={store.deleteBudgetConfig}
              onUpsertBudgetOverride={store.upsertBudgetOverride}
              onUpdateBudgetSettings={store.updateBudgetSettings}
              onNavigateToTransactions={handleNavigateToTransactions}
              onCreateRecurringSeries={store.createRecurringSeries}
              onUpdateRecurringSeries={store.updateRecurringSeries}
              onDeleteRecurringSeries={store.deleteRecurringSeries}
            />
          </Suspense>
        );
      case 'transactions':
        return (
          <Suspense fallback={<ChartsSkeleton />}>
            <TransactionsSection
              accounts={dataset.accounts}
              transactions={dataset.transactions}
              notes={dataset.notes}
              rules={dataset.rules}
              categories={dataset.categories}
              aiReviewItems={aiReviewItems}
              aiRuleSuggestions={aiRuleSuggestions}
              pendingAiReviewCount={
                aiBackfillStatus?.pending_review_count ??
                dataset.pending_ai_review_count ??
                aiReviewItems.length
              }
              isAiLoading={isAiLoading}
              activeSubTab={activeSubTab}
              onChangeSubTab={handleChangeTransactionsSubTab}
              currencyMode={currencyMode}
              bankFilter={bankFilter}
              dateBounds={dateBounds}
              crossNavFilter={crossNavFilter}
              onClearCrossNavFilter={() => setCrossNavFilter(null)}
              onReturnFromCrossNav={(sourceTab) => {
                setCrossNavFilter(null);
                handleSelectTab({ kind: sourceTab });
              }}
              isOnline={isOnline}
              rulePrefillPattern={rulePrefillPattern}
              onSelectTransaction={handleSelectTransaction}
              onSaveRule={store.saveRule}
              onReorderRule={store.reorderRule}
              onToggleRule={store.toggleRule}
              onReapplyRules={store.reapplyRules}
              onCreateCategory={store.createCategory}
              onUpdateCategory={store.updateCategory}
              onMergeCategory={store.mergeCategory}
              onDeleteCategory={store.deleteCategory}
              onRefreshAiReviewQueue={() => void fetchAiReviewQueue()}
              onResolveAiReviewDecisions={resolveAiReviewDecisions}
              onAcceptAiRuleSuggestion={acceptAiRuleSuggestion}
              onDismissAiRuleSuggestion={dismissAiRuleSuggestion}
              pendingTransferPairs={store.pendingTransferPairs}
              onReconcileTransfers={() => store.reconcileTransfers(true)}
              onResolveTransferPair={store.resolveTransferPair}
              onUnmarkTransferGroup={store.unmarkTransferGroup}
            />
          </Suspense>
        );
      case 'sync':
        return (
          <SyncDrivePanel
            driveFiles={dataset.driveFiles}
            isOnline={isOnline}
            isSyncingDrive={isSyncingDrive}
            pendingOutboxCount={pendingOutboxCount}
            syncMessage={syncMessage}
            aiBackfillStatus={aiBackfillStatus}
            isAiLoading={isAiLoading}
            revolutAccountCount={revolutAccountCount}
            accounts={dataset.accounts}
            pendingApprovals={pendingApprovals}
            onResolvePendingAccountApproval={store.resolvePendingAccountApproval}
            onTriggerDriveSync={handleTriggerDriveSync}
            onFlushOutbox={handleFlushOutbox}
            onTriggerAiBackfill={() => void triggerAiBackfill()}
            onCancelAiBackfill={() => void cancelAiBackfill()}
            onOpenAiReviewQueue={handleOpenAiReviewQueue}
            onOpenSettings={handleOpenSettings}
            onUnauthorized={handleUnauthorized}
          />
        );
      default:
        return assertTabExhaustive(activeTab);
    }
  };

  return (
    <div className="cf-shell">
      <a href="#main-content" className="cf-skip-link">
        Aller au contenu principal
      </a>
      <DesktopSidebar
        activeTab={activeTab}
        isOnline={isOnline}
        revision={dataset.revision}
        pendingOutboxCount={pendingOutboxCount}
        onSelectTab={handleSelectTab}
      />
      <main id="main-content" className="cf-main" tabIndex={-1}>
        <header className="cf-header">
          <div>
            <h1 style={{ fontSize: '1.5rem' }}>ClairFlux</h1>
            <p style={{ color: 'var(--text-secondary)' }}>
              Suivi consolidé BoursoBank &amp; Revolut (EUR / USD) · v{CLAIRFLUX_BUILD_VERSION}
            </p>
          </div>
          <div className="cf-header-actions">
            {authState.kind === 'authenticated' ? (
              <button type="button" className="cf-btn" onClick={handleOpenSettings}>
                Paramètres
              </button>
            ) : null}
            {authState.kind === 'authenticated' && isOnline ? (
              <button type="button" className="cf-btn" onClick={() => void handleLogout()}>
                Déconnexion
              </button>
            ) : authState.kind === 'offline_cached' && isOnline ? (
              <button
                type="button"
                className="cf-btn"
                onClick={() => setAuthState({ kind: 'unauthenticated', message: null })}
              >
                Se connecter
              </button>
            ) : null}
          </div>
        </header>

        <OfflineStatusBanner
          isOnline={isOnline}
          pendingOutboxCount={pendingOutboxCount}
          revision={dataset.revision}
          syncMessage={syncMessage}
          onFlushOutbox={handleFlushOutbox}
        />

        {pendingApprovals.length > 0 ? (
          <section
            aria-label="Validation de nouveaux comptes requise"
            className="cf-surface"
            style={{
              padding: '12px 16px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '10px',
              borderColor: 'var(--warning)',
            }}
          >
            <p style={{ fontSize: '0.875rem', fontWeight: 600 }}>
              {pendingApprovals.length} nouveau(x) compte(s) bancaire(s) détecté(s) dans vos
              relevés PDF en attente de validation.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="cf-btn cf-btn-primary"
                onClick={() => handleSelectTab({ kind: 'sync' })}
              >
                Valider dans Synchro
              </button>
              <button type="button" className="cf-btn" onClick={handleOpenSettings}>
                Ouvrir Paramètres
              </button>
            </div>
          </section>
        ) : null}

        {showGlobalFilterBar ? (
          <GlobalFilterBar
            bankFilter={bankFilter}
            currencyMode={currencyMode}
            timeRange={timeRange}
            dateBounds={dateBounds}
            showTimeRange={activeTab.kind !== 'budget'}
            accounts={activeTab.kind === 'overview' ? dataset.accounts : undefined}
            excludedAccountIds={excludedAccountIds}
            onToggleAccountId={handleToggleAccountId}
            onSetVisibleAccountsChecked={handleSetVisibleAccountsChecked}
            isOnline={isOnline}
            isSyncingDrive={isSyncingDrive}
            onChangeBankFilter={setBankFilter}
            onChangeCurrencyMode={setCurrencyMode}
            onChangeTimeRange={setTimeRange}
            onTriggerDriveSync={handleTriggerDriveSync}
          />
        ) : null}

        {renderTabContent()}

        <div
          aria-live="polite"
          style={{
            position: 'absolute',
            inlineSize: '1px',
            blockSize: '1px',
            overflow: 'hidden',
            clipPath: 'inset(50%)',
          }}
        >
          {syncMessage ?? ''}
        </div>
      </main>
      <BottomTabBar
        activeTab={activeTab}
        pendingOutboxCount={pendingOutboxCount}
        onSelectTab={handleSelectTab}
      />
      {hasOpenedDialog || selectedTx ? (
        <Suspense fallback={null}>
          <BottomSheetNoteDialog
            transaction={selectedTx}
            account={selectedAccount}
            categories={dataset.categories}
            currentNote={currentNote}
            isOnline={isOnline}
            onClose={() => setSelectedTxId(null)}
            onSaveQuickNote={store.saveQuickNote}
            onUpdateCategory={store.updateManualCategory}
            onCreateRuleFromLabel={handleCreateRuleFromLabel}
          />
        </Suspense>
      ) : null}
      {hasOpenedSettings ? (
        <Suspense fallback={null}>
          <SettingsDialog
            open={settingsOpen}
            accounts={dataset.accounts}
            pendingApprovals={pendingApprovals}
            isOnline={isOnline}
            onClose={() => setSettingsOpen(false)}
            onGetGeminiKeyStatus={store.getGeminiKeyStatus}
            onUpdateGeminiKey={store.updateGeminiKey}
            onResetGeminiKey={store.resetGeminiKey}
            onTestGeminiKey={store.testGeminiKey}
            onGetGeminiModelSettings={store.getGeminiModelSettings}
            onUpdateGeminiModelSettings={store.updateGeminiModelSettings}
            onResetGeminiModelSettings={store.resetGeminiModelSettings}
            onConsolidateRevolut={store.consolidateRevolutAccounts}
            onMergeAccounts={handleMergeAccounts}
            onResolvePendingAccountApproval={store.resolvePendingAccountApproval}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

const rootElement = document.getElementById('root');
if (!rootElement) throw new Error('Élément #root introuvable dans index.html');
createRoot(rootElement).render(
  <StrictMode>
    <ClairFluxApp />
  </StrictMode>,
);
