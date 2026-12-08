import { describe, expect, it } from 'vitest';
import {
  computeAccountReconciliation,
  computeAnchoredAccountBalanceOnDate,
  computeAnchoredAccountCurrentBalance,
  computeReconciliationSummary,
  parseBalanceAnchorId,
  type BalanceAnchor,
  type BalanceAnchorAccountLike,
  type BalanceAnchorTxLike,
} from './balance-anchors.js';

const ACC_EUR: BalanceAnchorAccountLike = {
  id: '11111111-1111-4111-8111-111111111111',
  bank: 'boursobank',
  currency: 'EUR',
  // Suppose the PDF closing balance was wrong or missing (+999999), anchors must win.
  current_balance_cents: 999999,
  current_balance_eur_cents: 999999,
};

const ACC_USD: BalanceAnchorAccountLike = {
  id: '22222222-2222-4222-8222-222222222222',
  bank: 'revolut',
  currency: 'USD',
  current_balance_cents: 100000,
  current_balance_eur_cents: 92000,
};

const ANCHOR_ID_1 = parseBalanceAnchorId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1');
const ANCHOR_ID_2 = parseBalanceAnchorId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2');
const ANCHOR_ID_USD_1 = parseBalanceAnchorId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3');
const ANCHOR_ID_USD_2 = parseBalanceAnchorId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4');

describe('balance-anchors — multi-date real balance anchoring & reconciliation', () => {
  it('computes balances before, on, and after a single anchor (including internal transfers)', () => {
    const anchor: BalanceAnchor = {
      id: ANCHOR_ID_1,
      account_id: ACC_EUR.id,
      anchor_date: '2026-11-10',
      balance_cents: 200000, // 2000.00 EUR at end of 2026-11-10
      balance_eur_cents: 200000,
      currency: 'EUR',
      note: 'Solde appli Bourso',
      revision: 10,
      updated_at: '2026-11-10T20:00:00.000Z',
    };

    const txs: readonly BalanceAnchorTxLike[] = [
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-05',
        amount_cents: 50000,
        amount_eur_cents: 50000,
        currency: 'EUR',
      },
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-08',
        amount_cents: -10000, // e.g. internal transfer out to Revolut
        amount_eur_cents: -10000,
        currency: 'EUR',
      },
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-12',
        amount_cents: -2500,
        amount_eur_cents: -2500,
        currency: 'EUR',
      },
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-15',
        amount_cents: 30000,
        amount_eur_cents: 30000,
        currency: 'EUR',
      },
    ];

    // Before 2026-11-08 tx -> walk backward from 200000 past -10000 -> 210000
    expect(
      computeAnchoredAccountBalanceOnDate({
        account: ACC_EUR,
        anchors: [anchor],
        transactions: txs,
        targetDate: '2026-11-07',
        currencyMode: 'eur_consolidated',
      }),
    ).toBe(210000);

    // On anchor date 2026-11-10 -> exact 200000
    expect(
      computeAnchoredAccountBalanceOnDate({
        account: ACC_EUR,
        anchors: [anchor],
        transactions: txs,
        targetDate: '2026-11-10',
        currencyMode: 'eur_consolidated',
      }),
    ).toBe(200000);

    // After 2026-11-12 tx -> 200000 - 2500 = 197500
    expect(
      computeAnchoredAccountBalanceOnDate({
        account: ACC_EUR,
        anchors: [anchor],
        transactions: txs,
        targetDate: '2026-11-12',
        currencyMode: 'eur_consolidated',
      }),
    ).toBe(197500);

    // Current balance -> 200000 - 2500 + 30000 = 227500
    expect(
      computeAnchoredAccountCurrentBalance({
        account: ACC_EUR,
        anchors: [anchor],
        transactions: txs,
        currencyMode: 'eur_consolidated',
      }),
    ).toBe(227500);
  });

  it('reconciles two anchors with 0 discrepancy when PDF operations match', () => {
    const anchors: readonly BalanceAnchor[] = [
      {
        id: ANCHOR_ID_2,
        account_id: ACC_EUR.id,
        anchor_date: '2026-11-20',
        balance_cents: 227500,
        balance_eur_cents: 227500,
        currency: 'EUR',
        note: null,
        revision: 12,
        updated_at: '2026-11-20T20:00:00.000Z',
      },
      {
        id: ANCHOR_ID_1,
        account_id: ACC_EUR.id,
        anchor_date: '2026-11-10',
        balance_cents: 200000,
        balance_eur_cents: 200000,
        currency: 'EUR',
        note: null,
        revision: 11,
        updated_at: '2026-11-10T20:00:00.000Z',
      },
    ];

    const txs: readonly BalanceAnchorTxLike[] = [
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-12',
        amount_cents: -2500,
        amount_eur_cents: -2500,
        currency: 'EUR',
      },
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-15',
        amount_cents: 30000,
        amount_eur_cents: 30000,
        currency: 'EUR',
      },
    ];

    const report = computeAccountReconciliation(ACC_EUR, anchors, txs);
    expect(report.anchor_count).toBe(2);
    expect(report.discrepancy_count).toBe(0);
    expect(report.total_abs_discrepancy_cents).toBe(0);
    expect(report.segments).toHaveLength(1);
    expect(report.segments[0]).toMatchObject({
      from_date: '2026-11-10',
      to_date: '2026-11-20',
      transactions_sum_cents: 27500,
      transaction_count: 2,
      expected_balance_cents: 227500,
      actual_balance_cents: 227500,
      discrepancy_cents: 0,
      status: 'reconciled',
    });
  });

  it('detects discrepancy between two dates and re-anchors future dates on the second real balance', () => {
    const anchors: readonly BalanceAnchor[] = [
      {
        id: ANCHOR_ID_1,
        account_id: ACC_EUR.id,
        anchor_date: '2026-11-10',
        balance_cents: 200000,
        balance_eur_cents: 200000,
        currency: 'EUR',
        note: null,
        revision: 11,
        updated_at: '2026-11-10T20:00:00.000Z',
      },
      {
        id: ANCHOR_ID_2,
        account_id: ACC_EUR.id,
        anchor_date: '2026-11-20',
        balance_cents: 190000, // real balance is 1900.00 EUR, missing a -75.00 EUR tx between 11/10 and 11/20
        balance_eur_cents: 190000,
        currency: 'EUR',
        note: null,
        revision: 12,
        updated_at: '2026-11-20T20:00:00.000Z',
      },
    ];

    const txs: readonly BalanceAnchorTxLike[] = [
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-12',
        amount_cents: -2500,
        amount_eur_cents: -2500,
        currency: 'EUR',
      },
      {
        account_id: ACC_EUR.id,
        booking_date: '2026-11-22',
        amount_cents: -1000,
        amount_eur_cents: -1000,
        currency: 'EUR',
      },
    ];

    const report = computeAccountReconciliation(ACC_EUR, anchors, txs);
    expect(report.discrepancy_count).toBe(1);
    expect(report.segments[0]?.expected_balance_cents).toBe(197500);
    expect(report.segments[0]?.actual_balance_cents).toBe(190000);
    expect(report.segments[0]?.discrepancy_cents).toBe(-7500);
    expect(report.segments[0]?.status).toBe('discrepancy');

    // On 2026-11-22, balance uses anchor 2 (190000) - 1000 = 189000 (zero drift propagation)
    expect(
      computeAnchoredAccountBalanceOnDate({
        account: ACC_EUR,
        anchors,
        transactions: txs,
        targetDate: '2026-11-22',
        currencyMode: 'eur_consolidated',
      }),
    ).toBe(189000);
  });

  it('reconciles USD accounts in native USD regardless of FX rate differences', () => {
    const anchors: readonly BalanceAnchor[] = [
      {
        id: ANCHOR_ID_USD_1,
        account_id: ACC_USD.id,
        anchor_date: '2026-11-01',
        balance_cents: 100000, // $1000.00
        balance_eur_cents: 90000, // FX 0.90
        currency: 'USD',
        note: null,
        revision: 1,
        updated_at: '2026-11-01T20:00:00.000Z',
      },
      {
        id: ANCHOR_ID_USD_2,
        account_id: ACC_USD.id,
        anchor_date: '2026-11-15',
        balance_cents: 95000, // $950.00
        balance_eur_cents: 87400, // FX changed to 0.92
        currency: 'USD',
        note: null,
        revision: 2,
        updated_at: '2026-11-15T20:00:00.000Z',
      },
    ];

    const txs: readonly BalanceAnchorTxLike[] = [
      {
        account_id: ACC_USD.id,
        booking_date: '2026-11-10',
        amount_cents: -5000, // -$50.00
        amount_eur_cents: -4750, // different historical FX 0.95
        currency: 'USD',
      },
    ];

    const summary = computeReconciliationSummary(
      [ACC_EUR, ACC_USD],
      anchors,
      txs,
      'all',
      'usd_only',
    );
    expect(summary.anchored_account_count).toBe(1);
    expect(summary.total_segments).toBe(1);
    expect(summary.discrepancy_segments).toBe(0);
    expect(summary.reports[0]?.segments[0]?.discrepancy_cents).toBe(0);
    expect(summary.reports[0]?.segments[0]?.status).toBe('reconciled');
  });

  it('falls back to account.current_balance_cents when no anchor exists', () => {
    const txs: readonly BalanceAnchorTxLike[] = [
      {
        account_id: ACC_USD.id,
        booking_date: '2026-11-20',
        amount_cents: 2500,
        amount_eur_cents: 2300,
        currency: 'USD',
      },
    ];

    expect(
      computeAnchoredAccountBalanceOnDate({
        account: ACC_USD,
        anchors: [],
        transactions: txs,
        targetDate: '2026-11-15',
        currencyMode: 'usd_only',
      }),
    ).toBe(97500);

    expect(
      computeAnchoredAccountCurrentBalance({
        account: ACC_USD,
        anchors: [],
        transactions: txs,
        currencyMode: 'eur_consolidated',
      }),
    ).toBe(92000);
  });
});
