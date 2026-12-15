import {
  parseAccountId,
  parseTransactionId,
  toCents,
  toFxRateMicro,
  toSyncRevision,
  type Account,
  type Transaction,
} from '@clairflux/shared';
import { describe, expect, it } from 'vitest';
import { resolveDateBounds } from './periodFilter';
import {
  buildCumulativeBalanceSeries,
  buildMonthlyExpenseSeries,
  computeKpiMetrics,
} from './types';

const ACC_BOURSO_COURANT = parseAccountId('11111111-1111-4111-8111-111111111111');
const ACC_BOURSO_LIVRET = parseAccountId('11111111-1111-4111-8111-111111111112');

const BOURSO_ACCOUNTS: readonly Account[] = [
  {
    id: ACC_BOURSO_COURANT,
    bank: 'boursobank',
    account_type: 'courant',
    nickname: 'Compte Principal BoursoBank',
    external_ref_masked: '•••• 4709',
    currency: 'EUR',
    current_balance_cents: toCents(300000),
    current_balance_eur_cents: toCents(300000),
    balance_updated_at: '2026-11-30T10:00:00.000Z',
    revision: toSyncRevision(10),
    updated_at: '2026-11-30T10:00:00.000Z',
  },
  {
    id: ACC_BOURSO_LIVRET,
    bank: 'boursobank',
    account_type: 'epargne',
    nickname: 'Livret A BoursoBank',
    external_ref_masked: '•••• 1609',
    currency: 'EUR',
    current_balance_cents: toCents(1000000),
    current_balance_eur_cents: toCents(1000000),
    balance_updated_at: '2026-11-30T10:00:00.000Z',
    revision: toSyncRevision(11),
    updated_at: '2026-11-30T10:00:00.000Z',
  },
];

function makeBoursoTx(
  suffix: string,
  accountId: Account['id'],
  bookingDate: string,
  amountCents: number,
  isInternalTransfer = false,
): Transaction {
  return {
    id: parseTransactionId(`33333333-3333-4333-8333-33333333${suffix.padStart(4, '0')}`),
    account_id: accountId,
    bank: 'boursobank',
    account_type: accountId === ACC_BOURSO_COURANT ? 'courant' : 'epargne',
    external_ref_masked: accountId === ACC_BOURSO_COURANT ? '•••• 4709' : '•••• 1609',
    booking_date: bookingDate,
    value_date: bookingDate,
    raw_label: `OP ${bookingDate}`,
    clean_label: `Opération ${bookingDate}`,
    amount_cents: toCents(amountCents),
    currency: 'EUR',
    fx_rate_micro: toFxRateMicro(1_000_000),
    amount_eur_cents: toCents(amountCents),
    category: isInternalTransfer ? 'Transfert interne' : 'Alimentation',
    is_manual_category: false,
    matched_rule_id: null,
    is_internal_transfer: isInternalTransfer,
    is_manual_transfer_override: false,
    transfer_group_id: null,
    source_drive_file_id: '88888888-8888-4888-8888-888888888881',
    revision: toSyncRevision(12),
    updated_at: '2026-11-30T10:00:00.000Z',
  };
}

const SAMPLE_TXS: readonly Transaction[] = [
  makeBoursoTx('1', ACC_BOURSO_COURANT, '2026-11-10', 250000),
  makeBoursoTx('2', ACC_BOURSO_COURANT, '2026-11-15', -45000),
  makeBoursoTx('3', ACC_BOURSO_LIVRET, '2026-11-20', 50000),
  makeBoursoTx('4', ACC_BOURSO_LIVRET, '2026-11-25', -10000),
];

function filterByChecked(checkedIds: ReadonlySet<string>) {
  const accounts = BOURSO_ACCOUNTS.filter((a) => checkedIds.has(a.id));
  const txs = SAMPLE_TXS.filter((t) => checkedIds.has(t.account_id));
  return { accounts, txs };
}

describe('Filtrage des comptes sur la synthèse (cases à cocher)', () => {
  const bounds = resolveDateBounds(
    { preset: 'custom', from: '2026-11-01', to: '2026-11-30' },
    SAMPLE_TXS,
    '2026-11-30',
  );

  it('agrège exactement les 2 comptes BoursoBank lorsque les 2 cases sont cochées', () => {
    const { accounts, txs } = filterByChecked(new Set([ACC_BOURSO_COURANT, ACC_BOURSO_LIVRET]));
    const kpi = computeKpiMetrics(accounts, txs, 'boursobank', 'eur_consolidated', bounds);
    expect(kpi.balanceCents).toBe(1300000);
    expect(kpi.incomeCents).toBe(300000);
    expect(kpi.expensesExclTransfersCents).toBe(55000);

    const balanceSeries = buildCumulativeBalanceSeries(
      accounts,
      txs,
      'boursobank',
      'eur_consolidated',
      bounds,
    );
    expect(balanceSeries.at(-1)?.closing_balance_cents).toBe(1300000);

    const expenseSeries = buildMonthlyExpenseSeries(
      txs,
      'boursobank',
      'eur_consolidated',
      bounds,
    );
    const totalExpenses = expenseSeries.reduce((acc, p) => acc + p.amountCents, 0);
    expect(totalExpenses).toBe(55000);
  });

  it('n’inclut que le compte BoursoBank Principal quand seul celui-ci est coché', () => {
    const { accounts, txs } = filterByChecked(new Set([ACC_BOURSO_COURANT]));
    const kpi = computeKpiMetrics(accounts, txs, 'boursobank', 'eur_consolidated', bounds);
    expect(kpi.balanceCents).toBe(300000);
    expect(kpi.incomeCents).toBe(250000);
    expect(kpi.expensesExclTransfersCents).toBe(45000);
  });

  it('n’inclut que le Livret A BoursoBank quand seul celui-ci est coché', () => {
    const { accounts, txs } = filterByChecked(new Set([ACC_BOURSO_LIVRET]));
    const kpi = computeKpiMetrics(accounts, txs, 'boursobank', 'eur_consolidated', bounds);
    expect(kpi.balanceCents).toBe(1000000);
    expect(kpi.incomeCents).toBe(50000);
    expect(kpi.expensesExclTransfersCents).toBe(10000);
  });

  it('retourne des montants à zéro sans erreur lorsque 0 compte est coché', () => {
    const { accounts, txs } = filterByChecked(new Set());
    const kpi = computeKpiMetrics(accounts, txs, 'boursobank', 'eur_consolidated', bounds);
    expect(kpi.balanceCents).toBe(0);
    expect(kpi.incomeCents).toBe(0);
    expect(kpi.expensesExclTransfersCents).toBe(0);

    const balanceSeries = buildCumulativeBalanceSeries(
      accounts,
      txs,
      'boursobank',
      'eur_consolidated',
      bounds,
    );
    expect(balanceSeries.every((p) => p.closing_balance_cents === 0)).toBe(true);
  });
});
