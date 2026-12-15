import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';

import { parseKincstarExports } from './kincstar-export';

const ACCOUNT = 'Értékpapír nyilvántartási-számla (12345678)';
const FIX = 'Fix Magyar Állampapír 2030/Q4';
const DKJ = 'Diszkont Kincstárjegy D250122';

/** An .xls like WebKincstár's, with its cell types: face values in transactions are text */
function toFile(name: string, rows: (string | number)[][]) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'new sheet');
  return { name, data: XLSX.write(workbook, { type: 'array', bookType: 'biff8' }) as ArrayBuffer };
}

const portfolio = (rows: (string | number)[][]) =>
  toFile('portfolio.xls', [
    [
      'Ügyfél',
      'Számla',
      'Technikai számla típusa',
      'Instrumentum',
      'Devizanem',
      'Névérték',
      'Összeg',
      'Árfolyam',
      'Piaci érték',
      'Arány %',
      'Következő esedékességfizetés időpontja',
      'Esedékességfizetés típusa',
    ],
    ...rows.map(([type, name, faceValue, amount, price]) => [
      'Minta Ügyfél (UF12345678)',
      ACCOUNT,
      type,
      name,
      'HUF',
      faceValue,
      amount,
      price,
      0,
      '',
      '',
      '',
    ]),
  ]);

const history = (rows: (string | number)[][]) =>
  toFile('transaction.xls', [
    [
      'Számlaszám',
      'Számla típusa',
      'Tranzakció típusa',
      'Tranzakció azonosítója',
      'Instrumentum',
      'Tranzakció státusza',
      'Névérték',
      'Összeg',
      'Devizanem',
      'Értéknap',
      'Forgalmazási csatorna',
      'Névleges kamat',
      'Nettó vételi árfolyam',
      'Felhalmozott kamat',
      'Bruttó vételi árfolyam',
      'Nettó kamat',
      'Jövedelemadó összege',
      'Bruttó kamat',
    ],
    ...rows.map(
      ([type, id, name, faceValue, amount, date, interest = '', status = 'Lezárt', rate = '']) => [
        '12345678',
        ACCOUNT,
        type,
        id,
        name,
        status,
        faceValue,
        amount,
        'HUF',
        date,
        'MobilKincstár',
        rate,
        '',
        '',
        '',
        interest,
        '',
        '',
      ],
    ),
  ]);

describe('parseKincstarExports', () => {
  it('reads the trades, payments, cash movements and holdings of an account', () => {
    const {
      clientId,
      accounts: [account, ...others],
    } = parseKincstarExports([
      history([
        [
          'Esedékesség fizetés',
          'ESD1',
          FIX,
          '1 000 000',
          5000,
          '2026.04.24.',
          5000,
          'Lezárt',
          '1.75%',
        ],
        ['Esedékesség fizetés', 'ESD3', FIX, '1 000 000', 1_005_000, '2026.07.24.', 5000],
        ['Bankkártyás fizetés', 'UTL1', 'MAGYAR FORINT', '', 2_000_000, '2026.01.10.'],
        ['Pénzszámla befizetés', 'PUT1', 'MAGYAR FORINT', '', 2_000_000, '2026.01.10.'],
        ['Vétel', 'ADV1', FIX, '1 000 000', 1_003_747, '2026.01.12.'],
        ['Vétel', 'ADV2', DKJ, '980 000', 960_000, '2026.01.12.'],
        ['Esedékesség fizetés', 'ESD2', DKJ, '980 000', 980_000, '2026.03.20.', 0],
        ['Utalás indítás', 'HUB1', 'MAGYAR FORINT', '', 100_000, '2026.05.02.'],
        ['Vétel', 'ADV3', FIX, '50 000', 50_000, '2026.06.01.', '', 'Függő'],
        ['Állampapírcsere', 'CSR1', FIX, '1 000', 1_000, '2026.06.01.'],
      ]),
      portfolio([
        ['Szabad értékpapír egyenleg', FIX, 900_000, '', '99.8741%'],
        ['Zárolt értékpapír egyenleg', FIX, 100_000, '', '99.8741%'],
        ['Szabad pénzegyenleg', 'MAGYAR FORINT', '', 941_253, ''],
      ]),
    ]);

    expect(clientId).toBe('UF12345678');
    expect(others).toEqual([]);
    const security = {
      isin: null,
      symbol: 'FixMÁP 2030/Q4',
      exchange: 'KINCSTAR',
      name: FIX,
      currency: 'huf',
      kind: 'bond',
    };
    expect(account).toEqual({
      accountNumber: '12345678',
      name: ACCOUNT,
      cash: { huf: 941_253 },
      positions: [{ security, quantity: 1_000_000, price: 0.998741 }],
      unsupportedCount: 1,
      entries: [
        {
          externalRef: 'kincstar_UTL1',
          currency: 'huf',
          type: 'deposit',
          amount: 2_000_000,
          date: new Date('2026-01-10'),
          description: 'Bankkártyás fizetés',
          trade: null,
        },
        {
          externalRef: 'kincstar_ADV1',
          currency: 'huf',
          type: 'buy',
          amount: -1_003_747,
          date: new Date('2026-01-12'),
          description: `Vétel: ${FIX}`,
          trade: { security, quantity: 1_000_000, price: 1.003747 },
        },
        expect.objectContaining({
          externalRef: 'kincstar_ADV2',
          trade: expect.objectContaining({ quantity: 980_000 }),
        }),
        {
          externalRef: 'kincstar_ESD2',
          currency: 'huf',
          type: 'sell',
          amount: 980_000,
          date: new Date('2026-03-20'),
          description: `Esedékesség fizetés: ${DKJ}`,
          trade: {
            security: { ...security, symbol: 'DKJ D250122', name: DKJ },
            quantity: -980_000,
            price: 1,
          },
        },
        expect.objectContaining({
          externalRef: 'kincstar_ESD1',
          type: 'interest',
          amount: 5000,
          trade: null,
          security,
          couponRate: 0.0175,
        }),
        expect.objectContaining({
          externalRef: 'kincstar_HUB1',
          type: 'withdrawal',
          amount: -100_000,
        }),
        expect.objectContaining({
          externalRef: 'kincstar_ESD3',
          type: 'sell',
          amount: 1_000_000,
          trade: expect.objectContaining({ quantity: -1_000_000, price: 1 }),
        }),
        expect.objectContaining({
          externalRef: 'kincstar_ESD3_interest',
          type: 'interest',
          amount: 5000,
          trade: null,
        }),
      ],
    });
  });

  it('asks for a Portfólió export with rows', () => {
    expect(() => parseKincstarExports([portfolio([]), history([])])).toThrow(
      "The Portfólió export is empty, so it doesn't show whose WebKincstár the exports are from.",
    );
  });

  it('asks for the missing export', () => {
    expect(() => parseKincstarExports([portfolio([])])).toThrow(
      'Add the Történet (transaction.xls) export too.',
    );
  });

  it('rejects a file that is not a WebKincstár export', () => {
    expect(() => parseKincstarExports([toFile('notes.xls', [['Date', 'Amount']])])).toThrow(
      "notes.xls isn't a Portfólió or Történet export of WebKincstár in Hungarian.",
    );
  });
});
