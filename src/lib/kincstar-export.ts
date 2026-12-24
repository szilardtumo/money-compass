import * as XLSX from 'xlsx';

import { UserError } from '@/lib/api/errors';

const CASH_NAMES = new Set(['MAGYAR FORINT', 'EURO']);
// The ÁKK's short names of the series, longest first
const SHORT_NAMES: [string, string][] = [
  ['Prémium Euró Magyar Állampapír', 'PEMÁP'],
  ['Prémium Magyar Állampapír', 'PMÁP'],
  ['Bónusz Magyar Állampapír', 'BMÁP'],
  ['Fix Magyar Állampapír', 'FixMÁP'],
  ['Magyar Állampapír Plusz', 'MÁP Plusz'],
  ['Diszkont Kincstárjegy', 'DKJ'],
];
// The Pénzszámla rows repeat the cash side of the other rows, so they are left out
const TYPES: Record<string, KincstarEntry['type'] | 'payment' | null> = {
  Vétel: 'buy',
  Eladás: 'sell',
  'Esedékesség fizetés': 'payment',
  Beváltás: 'payment',
  'Bankkártyás fizetés': 'deposit',
  'Utalás érkeztetés': 'deposit',
  'Utalás indítás': 'withdrawal',
  'Pénzszámla befizetés': null,
  'Pénzszámla kifizetés': null,
};

interface KincstarSecurity {
  isin: null;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  kind: 'bond';
}

/** A closed Történet row as a transaction. Quantities and prices are per 1 of face value. */
interface KincstarEntry {
  externalRef: string;
  currency: string;
  type: 'buy' | 'sell' | 'interest' | 'deposit' | 'withdrawal';
  amount: number;
  date: Date;
  description: string;
  trade: { security: KincstarSecurity; quantity: number; price: number } | null;
  /** The bond whose coupon an interest row is */
  security?: KincstarSecurity;
  /** A coupon's rate for its period, like 0.0175 for a quarter at 7% a year */
  couponRate?: number;
}

export interface KincstarAccount {
  accountNumber: string;
  /** Like "Értékpapír nyilvántartási-számla (12345678)" */
  name: string;
  entries: KincstarEntry[];
  /** From the Portfólió export, priced at the Kincstár's buy price of the export day */
  positions: NonNullable<KincstarEntry['trade']>[];
  /** Free cash by currency */
  cash: Record<string, number>;
  /** Rows of types the import doesn't know */
  unsupportedCount: number;
}

type Row = Record<string, string | number>;

const toSecurity = (series: string, currency: string): KincstarSecurity => ({
  isin: null,
  symbol: SHORT_NAMES.reduce((name, [long, short]) => name.replace(long, short), series),
  // Only the Kincstár prices the retail state securities
  exchange: 'KINCSTAR',
  name: series,
  currency,
  kind: 'bond',
});

/** Parses WebKincstár dates sent as "YYYY.MM.DD" text or positive numeric Excel serial dates */
function toDate(value: string | number | undefined) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const parsed = XLSX.SSF.parse_date_code(value);
    if (parsed && parsed.d > 0) {
      return new Date(Date.UTC(parsed.y, parsed.m - 1, parsed.d));
    }
  }
  const iso = String(value ?? '')
    .slice(0, 10)
    .replaceAll('.', '-');
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new UserError(`Couldn't read the date "${value}" from the export.`);
  }
  return date;
}

/** Numbers come as numbers, or as text like "2 000 000" and "99.8741%" */
function toNumber(row: Row, column: string) {
  const value = row[column];
  if (value === undefined) {
    throw new UserError(`The export has no ${column} column.`);
  }
  const number =
    typeof value === 'number' ? value : Number(value.replace(/[\s%]/g, '').replace(',', '.'));
  if (Number.isNaN(number)) {
    throw new UserError(`The ${column} column has "${value}", which isn't a number.`);
  }
  return number;
}

/**
 * Reads WebKincstár's Portfólió (portfolio.xls) and Történet (transaction.xls) exports, recognised by
 * their Hungarian headers. Returns the WebKincstár client code and the accounts.
 */
export function parseKincstarExports(files: { name: string; data: ArrayBuffer }[]) {
  const exports: { portfolio?: Row[]; history?: Row[] } = {};
  for (const file of files) {
    const workbook = XLSX.read(file.data, { type: 'array' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const [header = []] = XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1 });
    const kind = header.includes('Tranzakció azonosítója')
      ? 'history'
      : header.includes('Piaci érték')
        ? 'portfolio'
        : null;
    if (!kind) {
      throw new UserError(
        `${file.name} isn't a Portfólió or Történet export of WebKincstár in Hungarian.`,
      );
    }
    if (exports[kind]) {
      throw new UserError('Choose one Portfólió and one Történet export.');
    }
    exports[kind] = XLSX.utils.sheet_to_json<Row>(sheet, { defval: '' });
  }
  if (!exports.portfolio || !exports.history) {
    throw new UserError(
      `Add the ${exports.portfolio ? 'Történet (transaction.xls)' : 'Portfólió (portfolio.xls)'} export too.`,
    );
  }

  const accounts = new Map<string, KincstarAccount>();
  const getAccount = (name: string | number) => {
    const accountNumber = String(name).match(/\((\d+)\)$/)?.[1];
    if (!accountNumber) {
      throw new UserError(`Couldn't read the account number from "${name}".`);
    }
    if (!accounts.has(accountNumber)) {
      accounts.set(accountNumber, {
        accountNumber,
        name: String(name),
        entries: [],
        positions: [],
        cash: {},
        unsupportedCount: 0,
      });
    }
    return accounts.get(accountNumber)!;
  };

  for (const row of exports.portfolio) {
    const account = getAccount(row['Számla']);
    const name = String(row.Instrumentum);
    const currency = String(row.Devizanem).toLowerCase();
    if (CASH_NAMES.has(name)) {
      account.cash[currency] = (account.cash[currency] ?? 0) + toNumber(row, 'Összeg');
      continue;
    }
    // A series has a row for its free and for its blocked face value
    const position = account.positions.find((item) => item.security.name === name);
    if (position) {
      position.quantity += toNumber(row, 'Névérték');
    } else {
      account.positions.push({
        security: toSecurity(name, currency),
        quantity: toNumber(row, 'Névérték'),
        price: Number((toNumber(row, 'Árfolyam') / 100).toFixed(8)),
      });
    }
  }

  for (const row of exports.history) {
    // A pending row comes again in a later export, once it closes
    if (row['Tranzakció státusza'] !== 'Lezárt') {
      continue;
    }
    const rawType = String(row['Tranzakció típusa']);
    const mapped = TYPES[rawType];
    if (mapped === null) {
      continue;
    }
    const account = getAccount(row['Számla típusa']);
    if (mapped === undefined) {
      account.unsupportedCount++;
      continue;
    }

    const series = String(row.Instrumentum);
    const currency = String(row.Devizanem).toLowerCase();
    const amount = toNumber(row, 'Összeg');
    const externalRef = `kincstar_${row['Tranzakció azonosítója']}`;
    const addEntry = (type: KincstarEntry['type'], value: number, ref: string) => {
      const faceValue = type === 'buy' || type === 'sell' ? toNumber(row, 'Névérték') : 0;
      account.entries.push({
        externalRef: ref,
        currency,
        type,
        amount: type === 'buy' || type === 'withdrawal' ? -value : value,
        date: toDate(row['Értéknap']),
        description: CASH_NAMES.has(series) ? rawType : `${rawType}: ${series}`,
        trade: faceValue
          ? {
              security: toSecurity(series, currency),
              quantity: type === 'buy' ? faceValue : -faceValue,
              price: value / faceValue,
            }
          : null,
        ...(type === 'interest' && {
          security: toSecurity(series, currency),
          couponRate: toNumber(row, 'Névleges kamat') / 100,
        }),
      });
    };

    if (mapped === 'payment') {
      // The part beyond the interest pays back the face value, like at maturity
      const interest = toNumber(row, 'Nettó kamat');
      if (amount > interest) {
        addEntry('sell', amount - interest, externalRef);
      }
      if (interest) {
        addEntry(
          'interest',
          Math.min(amount, interest),
          amount > interest ? `${externalRef}_interest` : externalRef,
        );
      }
    } else {
      addEntry(mapped, amount, externalRef);
    }
  }

  // Like "Minta Ügyfél (UF12345678)". A Portfólió without holdings or cash has no rows.
  const clientId = String(exports.portfolio[0]?.['Ügyfél'] ?? '').match(/\(([^()]+)\)$/)?.[1];
  if (!clientId) {
    throw new UserError(
      "The Portfólió export is empty, so it doesn't show whose WebKincstár the exports are from.",
    );
  }
  const result = [...accounts.values()];
  // The export lists the rows by series
  result.forEach((account) => account.entries.sort((a, b) => a.date.getTime() - b.date.getTime()));
  return { clientId, accounts: result };
}
