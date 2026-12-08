import { describe, expect, it } from 'vitest';
import {
  detectCandidateTransferPairs,
  type TransferDetectionTxLike,
} from './transfers.js';

const ACC_BOURSO = '11111111-1111-4111-8111-111111111111';
const ACC_REVOLUT_EUR = '22222222-2222-4222-8222-222222222221';
const ACC_REVOLUT_USD = '22222222-2222-4222-8222-222222222222';

function makeTx(overrides: Partial<TransferDetectionTxLike> & { id: string }): TransferDetectionTxLike {
  return {
    account_id: ACC_BOURSO,
    bank: 'boursobank',
    booking_date: '2026-11-10',
    clean_label: 'Opération test',
    amount_cents: -10000,
    currency: 'EUR',
    amount_eur_cents: -10000,
    is_internal_transfer: false,
    is_manual_transfer_override: false,
    transfer_group_id: null,
    ...overrides,
  };
}

describe('transfers — détection hybride 1-à-1 des virements inter-comptes', () => {
  it('classe en auto_exact une paire BoursoBank <-> Revolut EUR exacte à 4 jours (week-end)', () => {
    const debit = makeTx({
      id: '33333333-3333-4333-8333-333333333001',
      account_id: ACC_BOURSO,
      bank: 'boursobank',
      booking_date: '2026-11-06',
      clean_label: 'Virement vers Revolut',
      amount_cents: -100000,
      amount_eur_cents: -100000,
    });
    const credit = makeTx({
      id: '33333333-3333-4333-8333-333333333002',
      account_id: ACC_REVOLUT_EUR,
      bank: 'revolut',
      booking_date: '2026-11-10',
      clean_label: 'Top up EUR',
      amount_cents: 100000,
      amount_eur_cents: 100000,
    });

    const pairs = detectCandidateTransferPairs([debit, credit]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({
      tier: 'auto_exact',
      match_kind: 'same_currency_exact',
      date_delta_days: 4,
      eur_delta_cents: 0,
    });
  });

  it('classe en ambiguous_review une paire exacte à 6 jours et une paire proche avec mot-clé virement', () => {
    const delayedDebit = makeTx({
      id: '33333333-3333-4333-8333-333333333011',
      account_id: ACC_BOURSO,
      booking_date: '2026-11-01',
      clean_label: 'Virement SEPA',
      amount_cents: -50000,
      amount_eur_cents: -50000,
    });
    const delayedCredit = makeTx({
      id: '33333333-3333-4333-8333-333333333012',
      account_id: ACC_REVOLUT_EUR,
      bank: 'revolut',
      booking_date: '2026-11-07',
      clean_label: 'Crédit compte',
      amount_cents: 50000,
      amount_eur_cents: 50000,
    });

    const feeDebit = makeTx({
      id: '33333333-3333-4333-8333-333333333013',
      account_id: ACC_BOURSO,
      booking_date: '2026-11-20',
      clean_label: 'VIREMENT REVOLUT',
      amount_cents: -100000,
      amount_eur_cents: -100000,
    });
    const feeCredit = makeTx({
      id: '33333333-3333-4333-8333-333333333014',
      account_id: ACC_REVOLUT_EUR,
      bank: 'revolut',
      booking_date: '2026-11-21',
      clean_label: 'Top up Revolut',
      amount_cents: 99700, // 3.00 EUR fee difference (< 2%)
      amount_eur_cents: 99700,
    });

    const pairs = detectCandidateTransferPairs([
      delayedDebit,
      delayedCredit,
      feeDebit,
      feeCredit,
    ]);
    expect(pairs).toHaveLength(2);
    expect(pairs.find((p) => p.debit_tx_id === delayedDebit.id)?.match_kind).toBe(
      'same_currency_delayed',
    );
    expect(pairs.find((p) => p.debit_tx_id === feeDebit.id)?.match_kind).toBe(
      'same_currency_near_amount',
    );
    expect(pairs.every((p) => p.tier === 'ambiguous_review')).toBe(true);
  });

  it('gère les paires cross-currency Revolut auto vs inter-banques EUR<->USD ambiguës', () => {
    const revOut = makeTx({
      id: '33333333-3333-4333-8333-333333333021',
      account_id: ACC_REVOLUT_EUR,
      bank: 'revolut',
      booking_date: '2026-11-12',
      clean_label: 'Exchanged to USD',
      amount_cents: -50000,
      currency: 'EUR',
      amount_eur_cents: -50000,
    });
    const revIn = makeTx({
      id: '33333333-3333-4333-8333-333333333022',
      account_id: ACC_REVOLUT_USD,
      bank: 'revolut',
      booking_date: '2026-11-12',
      clean_label: 'Exchanged from EUR',
      amount_cents: 54000,
      currency: 'USD',
      amount_eur_cents: 49900,
    });

    const crossOut = makeTx({
      id: '33333333-3333-4333-8333-333333333023',
      account_id: ACC_BOURSO,
      bank: 'boursobank',
      booking_date: '2026-11-25',
      clean_label: 'Virement international',
      amount_cents: -20000,
      currency: 'EUR',
      amount_eur_cents: -20000,
    });
    const crossIn = makeTx({
      id: '33333333-3333-4333-8333-333333333024',
      account_id: ACC_REVOLUT_USD,
      bank: 'revolut',
      booking_date: '2026-11-27',
      clean_label: 'Transfer received',
      amount_cents: 21000,
      currency: 'USD',
      amount_eur_cents: 19400,
    });

    const pairs = detectCandidateTransferPairs([revOut, revIn, crossOut, crossIn]);
    expect(pairs).toHaveLength(2);
    expect(pairs.find((p) => p.debit_tx_id === revOut.id)?.tier).toBe('auto_exact');
    expect(pairs.find((p) => p.debit_tx_id === crossOut.id)).toMatchObject({
      tier: 'ambiguous_review',
      match_kind: 'cross_currency_fx',
    });
  });

  it('exclut les opérations protégées/déjà marquées et applique une affectation 1-à-1 sans doublon', () => {
    const manualSkip = makeTx({
      id: '33333333-3333-4333-8333-333333333031',
      account_id: ACC_BOURSO,
      amount_cents: -30000,
      amount_eur_cents: -30000,
      is_manual_transfer_override: true,
    });
    const eligibleDebit = makeTx({
      id: '33333333-3333-4333-8333-333333333032',
      account_id: ACC_BOURSO,
      booking_date: '2026-11-10',
      amount_cents: -30000,
      amount_eur_cents: -30000,
    });
    const singleCredit = makeTx({
      id: '33333333-3333-4333-8333-333333333033',
      account_id: ACC_REVOLUT_EUR,
      bank: 'revolut',
      booking_date: '2026-11-10',
      amount_cents: 30000,
      amount_eur_cents: 30000,
    });

    const pairs = detectCandidateTransferPairs([manualSkip, eligibleDebit, singleCredit]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]?.debit_tx_id).toBe(eligibleDebit.id);
    expect(pairs[0]?.credit_tx_id).toBe(singleCredit.id);
  });
});
