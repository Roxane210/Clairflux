import { describe, expect, it } from 'vitest';
import { parseBankCsvStatement, parseCsvMoneyToCents, parseCsvRows } from './csv-statement.js';
import { PdfUnreadableError } from './drive-pdf.js';
import { checkStatementBalanceCoherence } from './extraction-prompt.js';

const encoder = new TextEncoder();

describe('csv-statement — Revolut FR/EN & BoursoBank FR deterministic CSV parsing', () => {
  it('parseCsvRows gère BOM UTF-8, guillemets RFC 4180, guillemet isolé en milieu de champ et sauts de ligne entre guillemets', () => {
    const csv =
      '\uFEFF"Type","Description","Montant"\r\n' +
      '"Paiement","Café ""Le Central"",\nParis","-12.50"\r\n' +
      'Paiement,ECRAN 24" ASUS,-199.00\r\n' +
      'Virement,Ligne suivante ok,50.00\r\n';
    const rows = parseCsvRows(csv);
    expect(rows).toEqual([
      ['Type', 'Description', 'Montant'],
      ['Paiement', 'Café "Le Central",\nParis', '-12.50'],
      ['Paiement', 'ECRAN 24" ASUS', '-199.00'],
      ['Virement', 'Ligne suivante ok', '50.00'],
    ]);
  });

  it('parseCsvMoneyToCents gère les séparateurs de milliers mixtes (1,234.56 / 1.234,56 / 1 234,56)', () => {
    expect(parseCsvMoneyToCents('1,234.56')).toBe(123456);
    expect(parseCsvMoneyToCents('-1,234.56')).toBe(-123456);
    expect(parseCsvMoneyToCents('1.234,56')).toBe(123456);
    expect(parseCsvMoneyToCents('+2 500,00')).toBe(250000);
    expect(parseCsvMoneyToCents('1,000,000')).toBe(100000000);
    expect(parseCsvMoneyToCents('-0.50')).toBe(-50);
  });

  it('parse un relevé CSV Revolut FR USD (format réel utilisateur), ignore ANNULÉ/EN ATTENTE et vérifie la cohérence comptable', () => {
    const revolutFrCsv = [
      'Type,Produit,Date de début,Date de fin,Description,Montant,Frais,Devise,État,Solde',
      'Virement,Valeur actuelle,2026-07-02 09:18:05,2026-07-02 09:18:05,À partir de USD Fonds monétaires flexibles,150.00,0.00,USD,TERMINÉ,159.24',
      'Paiement par carte,Valeur actuelle,2026-09-03 15:26:48,2026-09-04 11:52:20,E.Leclerc,-100.00,0.00,USD,TERMINÉ,59.24',
      'Paiement par carte,Valeur actuelle,2026-09-05 10:00:00,,Hôtel bloqué,-250.00,0.00,USD,EN ATTENTE,',
      'Paiement par carte,Valeur actuelle,2026-09-06 10:00:00,2026-09-06 10:01:00,Annulation test,-40.00,0.00,USD,ANNULÉ,',
      'Virement,Valeur actuelle,2026-09-07 18:27:20,2026-09-07 18:27:26,Openrouter,-12.50,0.50,USD,TERMINÉ,46.24',
    ].join('\n');

    const statement = parseBankCsvStatement({
      bank: 'revolut',
      fileName: 'account-statement_2026-07-01_2026-09-30.csv',
      csvBytes: encoder.encode(revolutFrCsv),
    });

    expect(statement.statement_period_start).toBe('2026-07-02');
    expect(statement.statement_period_end).toBe('2026-09-07');
    expect(statement.accounts).toHaveLength(1);
    expect(statement.accounts[0]).toEqual({
      detected_name: 'Compte Courant Revolut USD',
      external_ref_masked: 'REVOLUT-COURANT-USD',
      account_type: 'courant',
      currency: 'USD',
      opening_balance_cents: 924,
      closing_balance_cents: 4624,
    });
    expect(statement.transactions).toHaveLength(3);
    expect(statement.transactions[0]?.booking_date).toBe('2026-07-02');
    expect(statement.transactions[0]?.amount_cents).toBe(15000);
    // Date de fin utilisée comme booking_date et Date de début comme value_date
    expect(statement.transactions[1]?.booking_date).toBe('2026-09-04');
    expect(statement.transactions[1]?.value_date).toBe('2026-09-03');
    expect(statement.transactions[1]?.amount_cents).toBe(-10000);
    // Frais 0.50 USD intégrés au net (-12.50 - 0.50 = -13.00 USD)
    expect(statement.transactions[2]?.amount_cents).toBe(-1300);

    // Cohérence comptable exacte : 924 + (15000 - 10000 - 1300) === 4624
    expect(checkStatementBalanceCoherence(statement)).toEqual([]);
  });

  it('parse un relevé CSV Revolut EN EUR et ignore les devises non supportées (GBP) et REVERTED', () => {
    const revolutEnCsv = [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'CARD_PAYMENT,Current,2026-10-01 12:00:00,2026-10-02 08:00:00,Carrefour Market,-42.30,0.00,EUR,COMPLETED,957.70',
      'CARD_PAYMENT,Current,2026-10-03 12:00:00,2026-10-03 12:00:00,London Tube,-5.00,0.00,GBP,COMPLETED,100.00',
      'TRANSFER,Current,2026-10-04 09:00:00,2026-10-04 09:00:00,Cancelled,-10.00,0.00,EUR,REVERTED,957.70',
    ].join('\n');

    const statement = parseBankCsvStatement({
      bank: 'revolut',
      fileName: 'revolut_en_2026_10.csv',
      csvBytes: encoder.encode(revolutEnCsv),
    });

    expect(statement.accounts).toHaveLength(1);
    expect(statement.accounts[0]?.external_ref_masked).toBe('REVOLUT-COURANT-EUR');
    expect(statement.accounts[0]?.opening_balance_cents).toBe(100000);
    expect(statement.accounts[0]?.closing_balance_cents).toBe(95770);
    expect(statement.transactions).toHaveLength(1);
    expect(statement.transactions[0]?.clean_label).toBe('Carrefour Market');
  });

  it('parse un export CSV BoursoBank FR (antichronologique, séparateur ;, virgule décimale, masquage compte)', () => {
    const boursoCsv = [
      'dateOp;dateVal;label;category;categoryParent;supplierFound;amount;comment;accountNum;accountLabel;accountbalance',
      '2026-11-20;2026-11-20;"CARTE 19/11 BOULANGERIE DU COIN";Alimentation;Vie quotidienne;Boulangerie;-14,50;;00040123456;Compte Bancaire;2 485,50',
      '2026-11-15;2026-11-15;"VIR SEPA SALAIRE NOVEMBRE";Revenus;Revenus;Employeur;+2 500,00;;00040123456;Compte Bancaire;2 500,00',
    ].join('\r\n');

    const statement = parseBankCsvStatement({
      bank: 'boursobank',
      fileName: 'export-operations-2026-11.csv',
      csvBytes: encoder.encode(boursoCsv),
    });

    expect(statement.statement_period_start).toBe('2026-11-15');
    expect(statement.statement_period_end).toBe('2026-11-20');
    expect(statement.accounts).toHaveLength(1);
    expect(statement.accounts[0]).toEqual({
      detected_name: 'Compte Bancaire',
      external_ref_masked: '****3456',
      account_type: 'courant',
      currency: 'EUR',
      opening_balance_cents: null,
      closing_balance_cents: 248550,
    });
    expect(statement.transactions).toHaveLength(2);
    // Remis dans l'ordre chronologique
    expect(statement.transactions[0]?.booking_date).toBe('2026-11-15');
    expect(statement.transactions[0]?.amount_cents).toBe(250000);
    expect(statement.transactions[1]?.booking_date).toBe('2026-11-20');
    expect(statement.transactions[1]?.amount_cents).toBe(-1450);
  });

  it('supporte aussi les CSV BoursoBank avec colonnes Débit/Crédit séparées et encodage Windows-1252', () => {
    // Bytes Windows-1252 pour "Date;Libellé;Débit;Crédit;Solde\n10/11/2026;Café Gare;4,20;;995,80"
    const latin1String = 'Date;Libell\u00e9;D\u00e9bit;Cr\u00e9dit;Solde\n10/11/2026;Caf\u00e9 Gare;4,20;;995,80\n';
    const win1252Bytes = Uint8Array.from(
      [...latin1String].map((ch) => ch.charCodeAt(0) & 0xff),
    );

    const statement = parseBankCsvStatement({
      bank: 'boursobank',
      fileName: 'bourso_courant_2026_11.csv',
      csvBytes: win1252Bytes,
    });

    expect(statement.transactions).toHaveLength(1);
    expect(statement.transactions[0]?.booking_date).toBe('2026-11-10');
    expect(statement.transactions[0]?.clean_label).toBe('Café Gare');
    expect(statement.transactions[0]?.amount_cents).toBe(-420);
    expect(statement.accounts[0]?.closing_balance_cents).toBe(99580);
  });

  it('lève PdfUnreadableError sur un CSV vide ou aux en-têtes non reconnus', () => {
    expect(() =>
      parseBankCsvStatement({
        bank: 'revolut',
        fileName: 'empty.csv',
        csvBytes: encoder.encode(''),
      }),
    ).toThrow(PdfUnreadableError);

    expect(() =>
      parseBankCsvStatement({
        bank: 'boursobank',
        fileName: 'unknown.csv',
        csvBytes: encoder.encode('foo,bar,baz\n1,2,3\n'),
      }),
    ).toThrow(PdfUnreadableError);
  });

  it('gère un CSV BoursoBank même-jour antichronologique, préambule métadonnées, milliers 1.234,56 et octets NUL', () => {
    const sameDayBoursoCsv = [
      'Export BoursoBank;Compte Courant',
      'Date export;2026-11-20',
      'dateOp;dateVal;label;amount;accountNum;accountLabel;accountbalance',
      // Plus récente en premier : solde après -20,00 € = 1.214,56 €
      '2026-11-20;2026-11-20;CARTE 20/11 ECRAN 24" ASUS\u0000;-20,00;00040123456;Compte\u0000 Bancaire;1.214,56',
      // Plus ancienne en second : solde après +1.234,56 € = 1.234,56 €
      '2026-11-20;2026-11-20;VIR SEPA PRIME;1.234,56;00040123456;Compte Bancaire;1.234,56',
    ].join('\n');

    const statement = parseBankCsvStatement({
      bank: 'boursobank',
      fileName: 'bourso_same_day.csv',
      csvBytes: encoder.encode(sameDayBoursoCsv),
    });

    expect(statement.accounts).toHaveLength(1);
    expect(statement.accounts[0]?.closing_balance_cents).toBe(121456);
    expect(statement.accounts[0]?.detected_name).toBe('Compte Bancaire');
    expect(statement.transactions).toHaveLength(2);
    expect(statement.transactions[0]?.amount_cents).toBe(123456);
    expect(statement.transactions[1]?.amount_cents).toBe(-2000);
    expect(statement.transactions[1]?.clean_label).toBe('CARTE 20/11 ECRAN 24" ASUS');
    expect(statement.transactions[1]?.clean_label).not.toContain('\u0000');
  });

  it('gère les frais Revolut négatifs (-0.50), séparateurs milliers EN (1,234.56) et produits Pocket', () => {
    const revolutCsv = [
      'Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance',
      'TRANSFER,Pocket Vacances,2026-10-01 09:00:00,2026-10-01 09:00:00,Topup,"1,234.56",-0.50,EUR,COMPLETED,"1,234.06"',
    ].join('\n');

    const statement = parseBankCsvStatement({
      bank: 'revolut',
      fileName: 'revolut_pocket.csv',
      csvBytes: encoder.encode(revolutCsv),
    });

    expect(statement.accounts).toHaveLength(1);
    expect(statement.accounts[0]?.external_ref_masked).toBe('REVOLUT-POCKETS-EUR');
    expect(statement.accounts[0]?.account_type).toBe('coffre');
    expect(statement.accounts[0]?.closing_balance_cents).toBe(123406);
    expect(statement.accounts[0]?.opening_balance_cents).toBe(0);
    expect(statement.transactions[0]?.amount_cents).toBe(123406);
  });
});
