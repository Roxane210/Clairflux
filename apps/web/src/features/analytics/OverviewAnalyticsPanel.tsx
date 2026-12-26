import {
  computeCashflowAndSankey,
  computeCategoryAnalytics,
  computeTopMerchants,
  formatMoney,
  toCents,
  type Account,
  type AiMonthlyBrief,
  type BudgetScope,
  type Category,
  type Currency,
  type GenerateAiMonthlyBriefBody,
  type RecurringSeries,
  type Transaction,
} from '@clairflux/shared';
import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
} from 'react';
import type { AiBriefActionResult } from '../../offline/useOfflineStore';
import type { CurrencyViewMode, DashboardBankFilter, ResolvedDateBounds } from '../dashboard/types';
import { ForecastSimulatorSection } from './ForecastSimulatorSection';

const CashflowSankeyDesktop = lazy(() => import('./CashflowSankeyDesktop'));

export interface OverviewAnalyticsPanelProps {
  readonly accounts: readonly Account[];
  readonly transactions: readonly Transaction[];
  readonly categories?: readonly Category[] | undefined;
  readonly recurringSeries?: readonly RecurringSeries[] | undefined;
  readonly latestAiBrief?: AiMonthlyBrief | null | undefined;
  readonly bankFilter: DashboardBankFilter;
  readonly currencyMode: CurrencyViewMode;
  readonly dateBounds: ResolvedDateBounds;
  readonly startingBalanceCents: number;
  readonly isOnline: boolean;
  readonly isAiLoading: boolean;
  readonly prefersReducedMotion: boolean;
  readonly forceDesktopSankeyForTest?: boolean | undefined;
  readonly onOpenRecurringCalendar: () => void;
  readonly onGenerateAiMonthlyBrief: (
    payload: GenerateAiMonthlyBriefBody,
  ) => Promise<AiBriefActionResult>;
}

function resolveAnalyticsScope(
  bankFilter: DashboardBankFilter,
  currencyMode: CurrencyViewMode,
): BudgetScope {
  if (currencyMode === 'usd_only') return 'usd_only';
  if (bankFilter === 'boursobank') return 'bank:boursobank';
  if (bankFilter === 'revolut') return 'bank:revolut';
  return 'all_eur';
}

export function filterScopedActiveRecurringSeries(
  series: readonly RecurringSeries[],
  accounts: readonly Account[],
  bankFilter: DashboardBankFilter,
  currencyMode: CurrencyViewMode,
): readonly RecurringSeries[] {
  const accountById = new Map<string, Account>(accounts.map((acc) => [acc.id, acc]));
  return series
    .filter((item) => {
      if (item.status !== 'detected' && item.status !== 'confirmed') {
        return false;
      }
      if (currencyMode === 'usd_only' && item.currency !== 'USD') {
        return false;
      }
      if (bankFilter !== 'all' && item.account_id !== null) {
        const account = accountById.get(item.account_id);
        if (account !== undefined && account.bank !== bankFilter) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => a.next_expected_date.localeCompare(b.next_expected_date));
}

export function doesBriefMatchContext(
  brief: AiMonthlyBrief | null | undefined,
  month: string,
  scope: BudgetScope,
): boolean {
  return (
    brief !== null &&
    brief !== undefined &&
    brief.month === month &&
    brief.scope_key === scope
  );
}

function formatBasisPointsPercent(bp: number): string {
  const pct = bp / 100;
  return `${pct.toFixed(1).replace('.', ',')} %`;
}

function formatSignedDeltaPercent(current: number, baseline: number): string {
  if (baseline <= 0) return 'Réf. nulle';
  const pct = Math.round(((current - baseline) / baseline) * 100);
  return pct >= 0 ? `+${pct} %` : `${pct} %`;
}

export const OverviewAnalyticsPanel = memo(function OverviewAnalyticsPanel({
  accounts,
  transactions,
  categories = [],
  recurringSeries = [],
  latestAiBrief = null,
  bankFilter,
  currencyMode,
  dateBounds,
  startingBalanceCents,
  isOnline,
  isAiLoading,
  prefersReducedMotion,
  forceDesktopSankeyForTest = false,
  onOpenRecurringCalendar,
  onGenerateAiMonthlyBrief,
}: OverviewAnalyticsPanelProps): ReactElement {
  const scope = useMemo(
    () => resolveAnalyticsScope(bankFilter, currencyMode),
    [bankFilter, currencyMode],
  );
  const deferredScope = useDeferredValue(scope);
  const deferredBounds = useDeferredValue(dateBounds);

  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [briefFeedback, setBriefFeedback] = useState<string | null>(null);
  const [isDesktopViewport, setIsDesktopViewport] = useState<boolean>(() => {
    if (forceDesktopSankeyForTest) return true;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(min-width: 1024px)').matches;
  });

  useEffect(() => {
    if (forceDesktopSankeyForTest) {
      setIsDesktopViewport(true);
      return undefined;
    }
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(min-width: 1024px)');
    setIsDesktopViewport(mq.matches);
    const onChange = (event: MediaQueryListEvent): void => setIsDesktopViewport(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [forceDesktopSankeyForTest]);

  const categoryAnalytics = useMemo(
    () =>
      computeCategoryAnalytics({
        scope: deferredScope,
        from: deferredBounds.from,
        to: deferredBounds.to,
        categories,
        transactions,
        accounts,
      }),
    [deferredScope, deferredBounds.from, deferredBounds.to, categories, transactions, accounts],
  );

  const selectedCategory = useMemo(
    () =>
      selectedCategoryId === null
        ? null
        : categoryAnalytics.categories.find((c) => c.category_id === selectedCategoryId) ?? null,
    [categoryAnalytics.categories, selectedCategoryId],
  );

  const cashflow = useMemo(
    () =>
      computeCashflowAndSankey({
        scope: deferredScope,
        from: deferredBounds.from,
        to: deferredBounds.to,
        months: 6,
        categories,
        transactions,
        accounts,
      }),
    [deferredScope, deferredBounds.from, deferredBounds.to, categories, transactions, accounts],
  );

  const topMerchants = useMemo(
    () =>
      computeTopMerchants({
        scope: deferredScope,
        from: deferredBounds.from,
        to: deferredBounds.to,
        limit: 8,
        categories,
        transactions,
        accounts,
      }),
    [deferredScope, deferredBounds.from, deferredBounds.to, categories, transactions, accounts],
  );

  const refMonthRaw = deferredBounds.to.slice(0, 7);
  const referenceMonth = /^\d{4}-\d{2}$/.test(refMonthRaw) ? refMonthRaw : '2026-11';
  const displayCurrency: Currency = cashflow.display_currency;

  const activeRecurringRadar = useMemo(
    () => filterScopedActiveRecurringSeries(recurringSeries, accounts, bankFilter, currencyMode),
    [recurringSeries, accounts, bankFilter, currencyMode],
  );

  const matchesCurrentBrief = doesBriefMatchContext(
    latestAiBrief,
    referenceMonth,
    deferredScope,
  );

  const handleGenerateBrief = useCallback(async (): Promise<void> => {
    if (!isOnline || isAiLoading) return;
    setBriefFeedback(null);
    const result = await onGenerateAiMonthlyBrief({
      month: referenceMonth,
      scope: deferredScope,
      force_regenerate: matchesCurrentBrief,
    });
    setBriefFeedback(result.message);
  }, [
    deferredScope,
    isAiLoading,
    isOnline,
    matchesCurrentBrief,
    onGenerateAiMonthlyBrief,
    referenceMonth,
  ]);

  const flowPoolTotal = Math.max(
    1,
    cashflow.period_summary.income_cents,
    cashflow.period_summary.expenses_cents,
  );
  const mobileFlowGroups = useMemo(() => {
    const sums = new Map<string, number>();
    for (const link of cashflow.sankey_links) {
      if (link.source === 'pool:total') {
        const node = cashflow.sankey_nodes.find((n) => n.id === link.target);
        if (node) {
          sums.set(node.label, (sums.get(node.label) ?? 0) + link.value_cents);
        }
      }
    }
    return [...sums.entries()];
  }, [cashflow.sankey_links, cashflow.sankey_nodes]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <section
        className="cf-surface"
        style={{ padding: '16px', display: 'grid', gap: '12px' }}
        aria-labelledby="analytics-categories-heading"
      >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'space-between',
              alignItems: 'baseline',
              gap: '8px',
            }}
          >
            <div>
              <h2 id="analytics-categories-heading" style={{ fontSize: '1rem' }}>
                {selectedCategory ? `Sous-catégories · ${selectedCategory.name}` : 'Dépenses par catégorie'}
              </h2>
              <p className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                Total : {formatMoney(toCents(categoryAnalytics.total_expenses_cents), displayCurrency)} · Touchez une catégorie pour explorer
              </p>
            </div>
            {selectedCategory ? (
              <button
                type="button"
                className="cf-btn"
                autoFocus
                onClick={() => {
                  const previousId = selectedCategory.category_id;
                  setSelectedCategoryId(null);
                  requestAnimationFrame(() => {
                    const trigger = document.querySelector<HTMLButtonElement>(
                      `button[data-drill-category-id="${previousId}"]`,
                    );
                    trigger?.focus();
                  });
                }}
              >
                ← Toutes les catégories
              </button>
            ) : null}
          </div>

          {categoryAnalytics.categories.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
              Aucune dépense sur la période sélectionnée.
            </p>
          ) : selectedCategory ? (
            <div style={{ display: 'grid', gap: '10px' }}>
              {selectedCategory.subcategories.length === 0 ? (
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                  Aucune sous-catégorie détaillée pour {selectedCategory.name}.
                </p>
              ) : (
                selectedCategory.subcategories.map((sub) => {
                  const pct = Math.min(100, Math.max(0, Math.round(sub.share_bp / 100)));
                  return (
                    <div key={sub.category_id} style={{ display: 'grid', gap: '4px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.875rem' }}>
                        <span style={{ fontWeight: 600 }}>{sub.name}</span>
                        <span className="tabular-amount" style={{ fontWeight: 600 }}>
                          {formatMoney(toCents(sub.spent_cents), displayCurrency)} · {formatBasisPointsPercent(sub.share_bp)} ({sub.transaction_count} op.)
                        </span>
                      </div>
                      <div className="cf-bar-track">
                        <div className="cf-bar-fill" style={{ inlineSize: `${pct}%` }} />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <div style={{ display: 'grid', gap: '6px' }}>
              {categoryAnalytics.categories.map((cat) => {
                const pct = Math.min(100, Math.max(0, Math.round(cat.share_bp / 100)));
                return (
                  <button
                    key={cat.category_id}
                    type="button"
                    data-drill-category-id={cat.category_id}
                    className="cf-tx-trigger"
                    style={{ padding: '8px 6px', borderRadius: 'var(--radius-control)' }}
                    onClick={() => setSelectedCategoryId(cat.category_id)}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', inlineSize: '100%' }}>
                      <span style={{ fontWeight: 600 }}>{cat.name}</span>
                      <span className="tabular-amount" style={{ fontWeight: 600 }}>
                        {formatMoney(toCents(cat.spent_cents), displayCurrency)} ({formatBasisPointsPercent(cat.share_bp)})
                      </span>
                    </div>
                    <div className="cf-bar-track">
                      <div className="cf-bar-fill" style={{ inlineSize: `${pct}%` }} />
                    </div>
                    <span className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
                      {cat.transaction_count} opération(s) · Moy. 3M : {formatMoney(toCents(cat.avg_3m_cents), displayCurrency)} ({formatSignedDeltaPercent(cat.spent_cents, cat.avg_3m_cents)})
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

      <section
        className="cf-surface cf-cashflow-card"
        style={{ padding: '16px', display: 'grid', gap: '12px' }}
        aria-labelledby="analytics-cashflow-heading"
      >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'baseline', gap: '8px' }}>
            <h2 id="analytics-cashflow-heading" style={{ fontSize: '1rem' }}>
              Cash Flow &amp; Taux d&apos;épargne
            </h2>
            <span className="tabular-amount" style={{ fontWeight: 700, color: cashflow.period_summary.net_savings_cents >= 0 ? 'var(--accent)' : 'var(--danger)' }}>
              Taux d&apos;épargne : {formatBasisPointsPercent(cashflow.period_summary.savings_rate_bp)}
            </span>
          </div>

          <div className="tabular-amount" style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
            <span>Revenus : <strong style={{ color: 'var(--text-primary)' }}>{formatMoney(toCents(cashflow.period_summary.income_cents), displayCurrency)}</strong></span>
            <span>Dépenses : <strong style={{ color: 'var(--text-primary)' }}>{formatMoney(toCents(cashflow.period_summary.expenses_cents), displayCurrency)}</strong></span>
            <span>Épargne nette : <strong style={{ color: 'var(--text-primary)' }}>{formatMoney(toCents(cashflow.period_summary.net_savings_cents), displayCurrency)}</strong></span>
          </div>

          {isDesktopViewport ? (
            <Suspense
              fallback={
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                  Chargement du diagramme Sankey…
                </p>
              }
            >
              <CashflowSankeyDesktop cashflow={cashflow} />
            </Suspense>
          ) : (
            <div style={{ display: 'grid', gap: '10px' }} aria-label="Répartition mobile du cash flow">
              <p style={{ fontSize: '0.8125rem', color: 'var(--text-secondary)' }}>
                Ventilation des flux (barres tactiles — diagramme Sankey complet sur écran large)
              </p>
              {mobileFlowGroups.map(([label, cents]) => {
                const widthPct = Math.min(100, Math.max(2, Math.round((cents / flowPoolTotal) * 100)));
                return (
                  <div key={label} style={{ display: 'grid', gap: '4px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.875rem' }}>
                      <span style={{ fontWeight: 600 }}>{label}</span>
                      <span className="tabular-amount">{formatMoney(toCents(cents), displayCurrency)} ({widthPct} %)</span>
                    </div>
                    <div className="cf-bar-track">
                      <div className="cf-bar-fill" style={{ inlineSize: `${widthPct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

      <ForecastSimulatorSection
        scope={deferredScope}
        displayCurrency={displayCurrency}
        referenceMonth={referenceMonth}
        startingBalanceCents={startingBalanceCents}
        categories={categories}
        transactions={transactions}
        accounts={accounts}
        scopedActiveRecurring={activeRecurringRadar}
        allRecurringSeries={recurringSeries}
        prefersReducedMotion={prefersReducedMotion}
      />

      <div className="cf-analytics-grid">
        <section
          className="cf-surface"
          style={{ padding: '16px', display: 'grid', gap: '12px' }}
          aria-labelledby="analytics-recurring-radar-heading"
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <h2 id="analytics-recurring-radar-heading" style={{ fontSize: '1rem' }}>
              Radar des récurrents &amp; Top marchands
            </h2>
            <button
              type="button"
              className="cf-btn cf-btn-primary"
              onClick={onOpenRecurringCalendar}
            >
              Gérer le calendrier →
            </button>
          </div>

          {activeRecurringRadar.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
              Aucune série récurrente active — ajoutez ou détectez vos abonnements dans Budget &gt; Récurrents &amp; Calendrier.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: '8px' }}>
              {activeRecurringRadar.slice(0, 5).map((series) => {
                const hasHike =
                  series.price_change_pct_bp !== null && series.price_change_pct_bp > 0;
                return (
                  <div
                    key={series.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      paddingBlockEnd: '6px',
                      borderBlockEnd: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div style={{ minInlineSize: 0 }}>
                      <p style={{ fontWeight: 600 }}>{series.display_name}</p>
                      <p className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                        Prochaine échéance : {series.next_expected_date}
                        {hasHike && series.price_change_pct_bp !== null
                          ? ` · ▲ Hausse +${formatBasisPointsPercent(series.price_change_pct_bp)}`
                          : ''}
                      </p>
                    </div>
                    <span className="tabular-amount" style={{ fontWeight: 700 }}>
                      {formatMoney(toCents(series.expected_amount_cents), series.currency)}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {topMerchants.merchants.length > 0 ? (
            <div style={{ display: 'grid', gap: '6px', paddingBlockStart: '6px' }}>
              <h3 style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>Top marchands</h3>
              {topMerchants.merchants.slice(0, 5).map((merchant) => (
                <div
                  key={merchant.merchant_key}
                  style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', fontSize: '0.8125rem' }}
                >
                  <span>
                    <strong>{merchant.display_name}</strong> · {merchant.category_name} ({merchant.transaction_count}×)
                  </span>
                  <span className="tabular-amount" style={{ fontWeight: 600 }}>
                    {formatMoney(toCents(merchant.total_spent_cents), displayCurrency)}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <section
          className="cf-surface"
          style={{ padding: '16px', display: 'grid', gap: '12px' }}
          aria-labelledby="analytics-ai-brief-heading"
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div>
              <h2 id="analytics-ai-brief-heading" style={{ fontSize: '1rem' }}>
                Bilan IA Mensuel Gemini
              </h2>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                Déclenchement manuel uniquement · Consultable hors-ligne une fois synchronisé
              </p>
            </div>
            <button
              type="button"
              className="cf-btn cf-btn-primary"
              disabled={!isOnline || isAiLoading}
              onClick={() => void handleGenerateBrief()}
            >
              {!isOnline
                ? 'Connexion requise'
                : isAiLoading
                  ? 'Génération…'
                  : matchesCurrentBrief
                    ? 'Actualiser le bilan IA'
                    : 'Générer le bilan IA du mois'}
            </button>
          </div>

          {briefFeedback ? (
            <p role="status" style={{ color: 'var(--accent)', fontSize: '0.8125rem', fontWeight: 600 }}>
              {briefFeedback}
            </p>
          ) : null}

          {latestAiBrief === null ? (
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
              Aucun bilan IA enregistré pour le moment.
            </p>
          ) : (
            <div style={{ display: 'grid', gap: '10px' }}>
              {!matchesCurrentBrief ? (
                <p role="note" style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                  Aperçu du dernier bilan synchronisé ({latestAiBrief.month} · {latestAiBrief.scope_key}) — générez celui de {referenceMonth} ({deferredScope}) si besoin.
                </p>
              ) : null}
              <p style={{ fontWeight: 700 }}>{latestAiBrief.summary_json.headline}</p>
              {latestAiBrief.summary_json.highlights.length > 0 ? (
                <ul style={{ paddingInlineStart: '18px', display: 'grid', gap: '4px', fontSize: '0.875rem' }}>
                  {latestAiBrief.summary_json.highlights.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              ) : null}
              {latestAiBrief.summary_json.budget_warnings.length > 0 ? (
                <div style={{ display: 'grid', gap: '4px', color: 'var(--warning)', fontSize: '0.875rem' }}>
                  {latestAiBrief.summary_json.budget_warnings.map((warn, i) => (
                    <p key={i} style={{ fontWeight: 600 }}>▲ {warn}</p>
                  ))}
                </div>
              ) : null}
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
                {latestAiBrief.summary_json.savings_note}
              </p>
              <p className="tabular-amount" style={{ color: 'var(--text-secondary)', fontSize: '0.75rem' }}>
                {latestAiBrief.month} · Modèle {latestAiBrief.model_used} · {latestAiBrief.generated_at.slice(0, 10)}
              </p>
            </div>
          )}
        </section>
      </div>
    </div>
  );
});

export default OverviewAnalyticsPanel;
