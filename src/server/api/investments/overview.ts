import { differenceInDays, subYears } from 'date-fns';

import { CashFlow, xirr } from '@/lib/investments/xirr';
import { CurrencyMapper, DayConverter } from '@/lib/types/currencies.types';
import { InvestmentEntry } from '@/lib/types/investments.types';
import { toMainCurrency } from '@/lib/utils/currencies';
import { formatPercent, formatUtcDay } from '@/lib/utils/formatters';
import { groupBy } from '@/lib/utils/group-by';
import { getLastDay } from '@/lib/utils/periods';
import { sumBy } from '@/lib/utils/sum-by';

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
  /** Valued at the broker's prices, as the price source doesn't know the security */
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
  /** Like "Fixed, 7% a year, paid quarterly" for a Kincstár bond */
  coupon: string | null;
  /** This year: the change in value minus this year's buys plus its sells and income */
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
}: {
  subaccounts: BrokerSubaccount[];
  holdings: Holding[];
  netInvested: number;
  mainCurrency: string;
  mapper: CurrencyMapper;
}): PortfolioSummary {
  const inMain = (subaccount: BrokerSubaccount, amount: number) =>
    toMainCurrency({ amount, currency: subaccount.currency }, mapper);

  const holdingsValue = sumBy(holdings, (holding) => holding.value);
  const cash = sumBy(subaccounts, (subaccount) => inMain(subaccount, subaccount.cash));

  return {
    mainCurrency,
    totalValue: holdingsValue + cash,
    holdingsValue,
    cash,
    netInvested,
    dayChange: sumBy(holdings, (holding) => holding.dayChange),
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
      if (entry.type === 'buy' || entry.type === 'sell' || entry.type === 'security_transfer') {
        const rawAmount =
          entry.type === 'security_transfer'
            ? -entry.trade.quantity * entry.trade.price
            : entry.amount;
        const amount = convert({ amount: rawAmount, currency }, entry.startedDate);
        add(formatUtcDay(entry.startedDate), 'gain', amount);
        add(formatUtcDay(entry.startedDate), 'bought', -amount);
      }
    }
  }

  return gains;
}

/**
 * Collects deduplicated split ratios per security across subaccounts, handling both single-row
 * forward/reverse splits and 2-row IBKR corporate-action reverse splits sharing an `actionId`.
 */
export function collectSplitFactors(
  subaccounts: Pick<BrokerSubaccount, 'entries'>[],
): Map<string, { date: string; ratio: number }[]> {
  // Deduplicate per securityId + split date so multiple subaccounts holding the same security
  // (even with distinct per-account actionIds) don't multiply the split factor twice.
  const bySecurity = new Map<string, Map<string, { date: string; ratio: number }>>();
  const record = (securityId: string, date: string, ratio: number) => {
    if (!Number.isFinite(ratio) || ratio <= 0 || ratio === 1) {
      return;
    }
    const map = bySecurity.get(securityId) ?? new Map();
    if (!map.has(date)) {
      map.set(date, { date, ratio });
    }
    bySecurity.set(securityId, map);
  };

  for (const subaccount of subaccounts) {
    const sorted = subaccount.entries
      .filter((entry) => 'trade' in entry)
      .toSorted(
        (a, b) => a.startedDate.getTime() - b.startedDate.getTime() || a.sequence - b.sequence,
      );
    const splitActions = groupBy(
      sorted.filter((entry) => entry.type === 'split' && entry.actionId),
      (entry) => entry.actionId!,
    );
    const handledActions = new Set<string>();
    const runningQty = new Map<string, number>();

    for (const entry of sorted) {
      const { securityId, quantity } = entry.trade;
      const before = runningQty.get(securityId) ?? 0;

      if (entry.type === 'split' && entry.actionId && splitActions[entry.actionId].length > 1) {
        if (!handledActions.has(entry.actionId)) {
          handledActions.add(entry.actionId);
          const legs = splitActions[entry.actionId];
          const outgoing = sumBy(
            legs.filter((leg) => leg.trade.quantity < 0),
            (leg) => -leg.trade.quantity,
          );
          const incoming = sumBy(
            legs.filter((leg) => leg.trade.quantity > 0),
            (leg) => leg.trade.quantity,
          );
          if (outgoing > 0 && incoming > 0) {
            const date = formatUtcDay(legs[0].startedDate);
            for (const leg of legs) {
              record(leg.trade.securityId, date, incoming / outgoing);
            }
          }
        }
      } else if (entry.type === 'split' && before > 0 && before + quantity > 0) {
        const date = formatUtcDay(entry.startedDate);
        record(securityId, date, (before + quantity) / before);
      }

      runningQty.set(securityId, before + quantity);
    }
  }

  return new Map([...bySecurity.entries()].map(([id, map]) => [id, [...map.values()]]));
}

/** Adjusts an unadjusted historical close to today's post-split share basis. */
export function adjustCloseForSplits(
  splits: { date: string; ratio: number }[] | undefined,
  date: string,
  close: number,
) {
  if (!splits?.length) {
    return close;
  }
  const factor = splits.reduce(
    (product, split) => (date < split.date ? product * split.ratio : product),
    1,
  );
  return close / factor;
}

/** A security's position in the broker accounts, open or sold, with its trades and prices */
export interface HoldingDetail {
  securityId: string;
  symbol: string;
  name: string;
  kind: Holding['kind'];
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
  /** With the dividends */
  realizedGain: number;
  /** Or a bond's coupons, after withholding tax */
  dividends: number;
  /** What its buys cost, the base of the net gain's percentage */
  bought: number;
  coupon: string | null;
  /** The daily closes from the first trade on, in `priceCurrency` */
  prices: { date: string; close: number }[];
  priceCurrency: string;
  trades: { date: string; type: 'buy' | 'sell'; quantity: number; price: number }[];
  /** The subaccounts of its trades and dividends */
  subaccountIds: string[];
  /** Its trades, dividends and their withholding taxes */
  transactionIds: string[];
}

/** A dividend, its withholding tax or a bond's coupon, in the main currency */
export interface DividendPayment {
  transactionId: string;
  subaccountId: string;
  date: Date;
  amount: number;
  /** Of the security the payment is about, from the broker */
  isin: string | null;
  /** Of the security the import linked the payment to, like a Kincstár coupon's bond */
  securityId: string | null;
  /** A Kincstár coupon's rate for its period */
  couponRate: number | null;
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
export const isPaymentOf = (
  payment: DividendPayment,
  security: Pick<SecurityName, 'id' | 'isin'>,
) => payment.securityId === security.id || (!!payment.isin && payment.isin === security.isin);

/**
 * A Kincstár bond's coupon, like "Fixed, 7% a year, paid quarterly", or null for other securities.
 * The type comes from the series name. The latest coupon gives the rate, and its gap to the one
 * before gives how many coupons a year pay it, so a first, longer period doesn't skew it.
 */
export function describeCoupon(name: string, payments: DividendPayment[]) {
  const type = (
    [
      ['Diszkont ', 'Discount, no coupon'],
      ['Fix ', 'Fixed'],
      ['Bónusz ', 'Variable'],
      ['Prémium ', 'Inflation-linked'],
      ['Magyar Állampapír Plusz', 'Step-up'],
    ] as const
  ).find(([prefix]) => name.startsWith(prefix))?.[1];
  const coupons = payments
    .filter((payment) => payment.couponRate)
    .toSorted((a, b) => a.date.getTime() - b.date.getTime());
  const last = coupons.at(-1);
  if (!last) {
    return type ?? null;
  }
  // Skips the coupons of the same day, which another account holding the series gets
  const previous = coupons.findLast((coupon) => coupon.date < last.date);
  const perYear = previous && Math.round(365 / differenceInDays(last.date, previous.date));
  const frequency =
    perYear &&
    {
      1: 'yearly',
      2: 'half-yearly',
      4: 'quarterly',
      12: 'monthly',
    }[perYear];
  const rate = perYear
    ? `${formatPercent(last.couponRate! * perYear)} a year, paid ${frequency ?? `${perYear} times a year`}`
    : `last coupon ${formatPercent(last.couponRate!)}`;
  return [type, rate].filter(Boolean).join(', ');
}

export function groupDividends({
  payments,
  securities,
  now,
}: {
  payments: DividendPayment[];
  securities: SecurityName[];
  now: Date;
}): DividendSummary {
  const sum = (items: DividendPayment[]) => sumBy(items, (item) => item.amount);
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
