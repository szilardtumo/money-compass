import { differenceInDays, subYears } from 'date-fns';

import { CashFlow, xirr } from '@/lib/investments/xirr';
import { CurrencyMapper, DayConverter } from '@/lib/types/currencies.types';
import { InvestmentEntry } from '@/lib/types/investments.types';
import { toMainCurrency } from '@/lib/utils/currencies';
import { formatUtcDay } from '@/lib/utils/formatters';
import { groupBy } from '@/lib/utils/group-by';
import { getLastDay } from '@/lib/utils/periods';

import { nextDay } from './valuation';

/** A subaccount of an investment account with broker transactions */
export interface BrokerSubaccount {
  id: string;
  accountId: string;
  accountName: string;
  currency: string;
  /** In the subaccount's currency */
  cash: number;
  /** The holdings at the latest valuation, in the subaccount's currency */
  marketValue: number;
  entries: InvestmentEntry[];
}

/** A position at its last close. Amounts are in the main currency unless named otherwise. */
export interface Holding {
  subaccountId: string;
  securityId: string;
  symbol: string;
  name: string;
  kind: 'stock' | 'etf' | 'fund' | 'bond' | 'other';
  accountName: string;
  /** The subaccount's currency, which paid for the shares */
  currency: string;
  /** Valued at IBKR's prices, as the price source doesn't know the security */
  isUnpriced: boolean;
  quantity: number;
  /** Per share, in the subaccount's currency */
  averageCost: number;
  /** In `priceCurrency` */
  lastPrice: number;
  priceCurrency: string;
  value: number;
  /** Since bought, against the average cost */
  unrealizedGain: number;
  /** This year: the change in value minus this year's buys plus its sells */
  yearGain: number;
  /** The value at the start of the year plus this year's buys, which `yearGain` compares with */
  yearInvested: number;
  /** Since the previous close */
  dayChange: number;
  /** This year's closes after the last one of last year, oldest first */
  closes: number[];
  /** Of the last close, or null without one since late last year */
  lastPriceDate: string | null;
}

/**
 * Whether a held security's last price is too old to value it. The price source skips weekends
 * and holidays, which leave a gap of up to 5 days.
 */
export const isPriceStale = (lastPriceDate: string | null, now: Date) =>
  !lastPriceDate || differenceInDays(now, lastPriceDate) > 5;

/** Amounts are in the main currency */
export interface PortfolioSummary {
  mainCurrency: string;
  /** The cash and the holdings */
  totalValue: number;
  holdingsValue: number;
  cash: number;
  /** Deposits minus withdrawals, each at the exchange rate of its day */
  netInvested: number;
  /** Of the last 12 months, after withholding tax */
  dividends: number;
  /** Of the holdings since the previous close */
  dayChange: number;
  /** The holdings and the cash, each with what it is grouped by */
  allocation: {
    account: string;
    /** The symbol, or "Cash" */
    holding: string;
    currency: string;
    kind: Holding['kind'] | 'cash';
    value: number;
  }[];
}

/** The value and the net invested at a day's end, in the main currency */
export interface PortfolioHistoryPoint {
  date: string;
  value: number;
  netInvested: number;
}

export function summarizePortfolio({
  subaccounts,
  holdings,
  netInvested,
  mainCurrency,
  mapper,
  now,
}: {
  subaccounts: BrokerSubaccount[];
  holdings: Holding[];
  netInvested: number;
  mainCurrency: string;
  mapper: CurrencyMapper;
  now: Date;
}): PortfolioSummary {
  const yearAgo = subYears(now, 1);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const inMain = (subaccount: BrokerSubaccount, amount: number) =>
    toMainCurrency({ amount, currency: subaccount.currency }, mapper);
  const sumEntries = (predicate: (entry: InvestmentEntry) => boolean) =>
    sum(
      subaccounts.map((subaccount) =>
        inMain(subaccount, sum(subaccount.entries.filter(predicate).map((entry) => entry.amount))),
      ),
    );

  return {
    mainCurrency,
    totalValue: sum(
      subaccounts.map((subaccount) => inMain(subaccount, subaccount.cash + subaccount.marketValue)),
    ),
    holdingsValue: sum(holdings.map((holding) => holding.value)),
    cash: sum(subaccounts.map((subaccount) => inMain(subaccount, subaccount.cash))),
    netInvested,
    dividends: sumEntries(
      (entry) =>
        (entry.type === 'dividend' || entry.type === 'withholding_tax') &&
        entry.startedDate >= yearAgo,
    ),
    dayChange: sum(holdings.map((holding) => holding.dayChange)),
    allocation: [
      ...holdings.map((holding) => ({
        account: holding.accountName,
        holding: holding.symbol,
        currency: holding.currency,
        kind: holding.kind,
        value: holding.value,
      })),
      ...subaccounts.map((subaccount) => ({
        account: subaccount.accountName,
        holding: 'Cash',
        currency: subaccount.currency,
        kind: 'cash' as const,
        value: inMain(subaccount, subaccount.cash),
      })),
    ],
  };
}

/**
 * The value and the net invested of the subaccounts at each day's end, from their first
 * transaction to `to`. Each day is at its exchange rates, and `to` at today's, like the summary.
 *
 * @param days The sum of each subaccount's transactions per day, and of its deposits and
 * withdrawals
 * @param fx The rates from the main currency by date. A day without them, like a weekend, keeps
 * the last ones, and a day before them has today's.
 */
export function toPortfolioHistory({
  subaccounts,
  days,
  valuations,
  convert,
  to,
}: {
  subaccounts: Pick<BrokerSubaccount, 'id' | 'currency'>[];
  days: { subaccountId: string; date: string; amount: number; contributions: number }[];
  valuations: { subaccountId: string; date: string; marketValue: number }[];
  convert: DayConverter;
  to: string;
}): PortfolioHistoryPoint[] {
  const currencies = Object.fromEntries(subaccounts.map((item) => [item.id, item.currency]));
  const rate = (subaccountId: string, date: string) =>
    convert({ amount: 1, currency: currencies[subaccountId] }, date);
  const daysByDate = groupBy(days, (item) => item.date);
  const valuationsByDate = groupBy(valuations, (item) => item.date);
  const cash: Record<string, number> = {};
  const marketValues: Record<string, number> = {};
  let netInvested = 0;
  const points: PortfolioHistoryPoint[] = [];

  const first = days.map((item) => item.date).toSorted()[0];
  for (let date = first; date && date <= to; date = nextDay(date)) {
    for (const item of daysByDate[date] ?? []) {
      cash[item.subaccountId] = (cash[item.subaccountId] ?? 0) + item.amount;
      netInvested += item.contributions * rate(item.subaccountId, date);
    }
    for (const item of valuationsByDate[date] ?? []) {
      marketValues[item.subaccountId] = item.marketValue;
    }
    points.push({
      date,
      value: subaccounts.reduce(
        (total, { id }) => total + ((cash[id] ?? 0) + (marketValues[id] ?? 0)) * rate(id, date),
        0,
      ),
      netInvested,
    });
  }

  return points;
}

/** The entries with their amounts and prices in the main currency, at the rate of their day */
export function toMainCurrencyEntries(
  entries: InvestmentEntry[],
  currency: string,
  convert: DayConverter,
): InvestmentEntry[] {
  return entries.map((entry) => {
    const inMain = (amount: number) => convert({ amount, currency }, entry.startedDate);
    return 'trade' in entry
      ? {
          ...entry,
          amount: inMain(entry.amount),
          trade: { ...entry.trade, price: inMain(entry.trade.price) },
        }
      : { ...entry, amount: inMain(entry.amount) };
  });
}

/** Of a month, in the main currency */
export interface MarketGain {
  /** The change in the value of the holdings, apart from buying and selling them */
  gain: number;
  /** Buys minus sells */
  bought: number;
}

/**
 * Returns the market gains of the subaccounts by month, like "2026-10", in the main currency: the
 * change in their market value plus their buys and sells, so buying shares with cash gains nothing.
 * Valuations are the last of their month.
 */
export function sumMarketGains({
  subaccounts,
  valuations,
  convert,
}: {
  subaccounts: Pick<BrokerSubaccount, 'id' | 'currency' | 'entries'>[];
  valuations: { subaccountId: string; date: string; marketValue: number }[];
  convert: DayConverter;
}): Record<string, MarketGain> {
  const gains: Record<string, MarketGain> = {};
  const valuationsBySubaccount = groupBy(valuations, (item) => item.subaccountId);
  const add = (date: string, key: keyof MarketGain, amount: number) => {
    (gains[date.slice(0, 7)] ??= { gain: 0, bought: 0 })[key] += amount;
  };

  for (const { id, currency, entries } of subaccounts) {
    // At the rate of the month's end, like the net worth, so the gains include the currency's
    let previous = 0;
    for (const { date, marketValue } of (valuationsBySubaccount[id] ?? []).toSorted((a, b) =>
      a.date.localeCompare(b.date),
    )) {
      const value = convert({ amount: marketValue, currency }, getLastDay(date.slice(0, 7)));
      add(date, 'gain', value - previous);
      previous = value;
    }
    for (const entry of entries) {
      if (entry.type === 'buy' || entry.type === 'sell') {
        const amount = convert({ amount: entry.amount, currency }, entry.startedDate);
        add(formatUtcDay(entry.startedDate), 'gain', amount);
        add(formatUtcDay(entry.startedDate), 'bought', -amount);
      }
    }
  }

  return gains;
}

/** A security's position in the broker accounts, open or sold, with its trades and prices */
export interface HoldingDetail {
  securityId: string;
  symbol: string;
  name: string;
  isUnpriced: boolean;
  accountNames: string[];
  /** The subaccount's currency, which paid for the shares */
  currency: string;
  quantity: number;
  /** Per share, in `currency`, or null without shares */
  averageCost: number | null;
  /** In the main currency, like the gains and the dividends */
  value: number;
  unrealizedGain: number;
  realizedGain: number;
  /** After withholding tax */
  dividends: number;
  /** The daily closes from the first trade on, in `priceCurrency` */
  prices: { date: string; close: number }[];
  priceCurrency: string;
  trades: { date: string; type: 'buy' | 'sell'; quantity: number; price: number }[];
  /** The subaccounts of its trades and dividends */
  subaccountIds: string[];
  /** Its trades, dividends and their withholding taxes */
  transactionIds: string[];
}

/** A dividend or its withholding tax, in the main currency */
export interface DividendPayment {
  transactionId: string;
  subaccountId: string;
  date: Date;
  amount: number;
  /** Of the security the payment is about, from the broker */
  isin: string | null;
}

export interface SecurityName {
  id: string;
  symbol: string;
  name: string;
  isin: string | null;
}

/** Dividends after withholding tax, in the main currency */
export interface DividendSummary {
  /** The last 12 months, oldest first, like "2026-11" */
  months: { month: string; amount: number }[];
  /** Of the last 12 months, like the summary's dividends */
  total: number;
  /** Of the last 12 months, the largest first. A payment of an unknown security has none. */
  bySecurity: { security: SecurityName | null; amount: number }[];
}

/** IBKR starts a dividend's description with the security, like "AAPL(US0378331005) CASH DIVIDEND" */
export const isPaymentOf = (payment: DividendPayment, security: Pick<SecurityName, 'isin'>) =>
  !!payment.isin && payment.isin === security.isin;

export function groupDividends({
  payments,
  securities,
  now,
}: {
  payments: DividendPayment[];
  securities: SecurityName[];
  now: Date;
}): DividendSummary {
  const sum = (items: DividendPayment[]) => items.reduce((total, item) => total + item.amount, 0);
  const byMonth = groupBy(payments, (payment) => payment.date.toISOString().slice(0, 7));
  const lastYear = payments.filter((payment) => payment.date >= subYears(now, 1));
  const bySecurity = groupBy(
    lastYear,
    (payment) => securities.find((security) => isPaymentOf(payment, security))?.id ?? '',
  );

  return {
    months: Array.from({ length: 12 }, (_, index) => {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + index))
        .toISOString()
        .slice(0, 7);
      return { month, amount: sum(byMonth[month] ?? []) };
    }),
    total: sum(lastYear),
    bySecurity: Object.entries(bySecurity)
      .map(([id, items]) => ({
        security: securities.find((security) => security.id === id) ?? null,
        amount: sum(items),
      }))
      .toSorted((a, b) => b.amount - a.amount),
  };
}

/**
 * The investor's cash flows from `from` on: the value before it as money put in, the deposits and
 * withdrawals, and the last value as money taken out.
 */
export function toReturnFlows(history: PortfolioHistoryPoint[], from?: string): CashFlow[] {
  const before = from ? history.findLast((point) => point.date < from) : undefined;
  const flows: CashFlow[] = before?.value ? [{ date: new Date(from!), amount: -before.value }] : [];
  let netInvested = before?.netInvested ?? 0;
  for (const point of history) {
    if (from && point.date < from) continue;
    if (point.netInvested !== netInvested) {
      flows.push({ date: new Date(point.date), amount: netInvested - point.netInvested });
      netInvested = point.netInvested;
    }
  }
  const last = history.at(-1);
  if (last) {
    flows.push({ date: new Date(last.date), amount: last.value });
  }
  return flows;
}

/** A calendar year of the history, or all of it, in the main currency */
export interface YearlyGain {
  /** Like "2026", or "All time" */
  year: string;
  startValue: number;
  /** Deposits minus withdrawals */
  added: number;
  endValue: number;
  gain: number;
  /**
   * Money-weighted, like 0.1 for 10%, or null without one. Annual over a year or more, and of the
   * period itself over less.
   */
  return: number | null;
}

/** The gain of each calendar year of the history, the latest first, then of all of it */
export function getYearlyGains(history: PortfolioHistoryPoint[]): YearlyGain[] {
  const years = [...new Set(history.map((point) => point.date.slice(0, 4)))];
  const last = history.at(-1);
  const allTime: YearlyGain[] =
    years.length > 1 && last
      ? [
          {
            year: 'All time',
            startValue: 0,
            added: last.netInvested,
            endValue: last.value,
            gain: last.value - last.netInvested,
            return: xirr(toReturnFlows(history)),
          },
        ]
      : [];
  return [
    ...years
      .map((year) => {
        const before = history.findLast((point) => point.date < `${year}-01-01`);
        const untilEnd = history.filter((point) => point.date <= `${year}-12-31`);
        const end = untilEnd.at(-1)!;
        const startValue = before?.value ?? 0;
        const added = end.netInvested - (before?.netInvested ?? 0);
        return {
          year,
          startValue,
          added,
          endValue: end.value,
          gain: end.value - startValue - added,
          return: xirr(toReturnFlows(untilEnd, `${year}-01-01`)),
        };
      })
      .toReversed(),
    ...allTime,
  ];
}
