import { describe, expect, it, vi } from 'vitest';

import { InvestmentEntry } from '@/lib/types/investments.types';
import { createDayConverter } from '@/lib/utils/currencies';

import {
  BrokerSubaccount,
  DividendPayment,
  getYearlyGains,
  groupDividends,
  Holding,
  isPriceStale,
  summarizePortfolio,
  sumMarketGains,
  toPortfolioHistory,
  toReturnFlows,
} from './overview';

vi.mock('@/server/db', () => ({}));

const cash = (
  subaccountId: string,
  type: 'deposit' | 'withdrawal' | 'dividend' | 'withholding_tax',
  date: string,
  amount: number,
): InvestmentEntry => ({ type, amount, subaccountId, startedDate: new Date(date), sequence: 1 });

const holding = (
  subaccountId: string,
  accountName: string,
  currency: string,
  kind: Holding['kind'],
  value: number,
  unrealizedGain: number,
  dayChange: number,
): Holding => ({
  subaccountId,
  securityId: `${subaccountId}-security`,
  symbol: 'SYM',
  name: 'Security',
  kind,
  accountName,
  currency,
  isUnpriced: false,
  quantity: 1,
  averageCost: value - unrealizedGain,
  lastPrice: value,
  priceCurrency: currency,
  value,
  unrealizedGain,
  yearGain: 0,
  yearInvested: 0,
  dayChange,
  closes: [],
  lastPriceDate: null,
});

describe('summarizePortfolio', () => {
  it('totals a EUR and a USD account in the main currency', () => {
    const subaccounts: BrokerSubaccount[] = [
      {
        id: 'eur',
        accountId: 'ibkr',
        accountName: 'IBKR',
        currency: 'eur',
        cash: 200,
        marketValue: 1100,
        entries: [
          cash('eur', 'deposit', '2026-01-10', 1000),
          cash('eur', 'deposit', '2026-02-10', 500),
          cash('eur', 'withdrawal', '2026-03-10', -200),
          cash('eur', 'dividend', '2026-06-01', 30),
          cash('eur', 'withholding_tax', '2026-06-01', -4.5),
          // More than a year before now
          cash('eur', 'dividend', '2025-01-01', 50),
        ],
      },
      {
        id: 'usd',
        accountId: 'broker',
        accountName: 'Broker',
        currency: 'usd',
        cash: 100,
        marketValue: 2000,
        entries: [
          cash('usd', 'deposit', '2025-06-01', 1500),
          cash('usd', 'dividend', '2026-09-01', 20),
          cash('usd', 'withholding_tax', '2026-09-01', -3),
        ],
      },
    ];
    // The USD holding is worth 2000 dollars, 1000 euros
    const holdings = [
      holding('eur', 'IBKR', 'eur', 'etf', 1100, 100, 10),
      holding('usd', 'Broker', 'usd', 'stock', 1000, 150, -4),
    ];

    const summary = summarizePortfolio({
      subaccounts,
      holdings,
      netInvested: 2050,
      mainCurrency: 'eur',
      mapper: { eur: 1, usd: 0.5 },
      now: new Date('2026-11-15'),
    });

    // Value: 200 + 1100 + (100 + 2000) * 0.5.
    // Dividends: 30 - 4.5 + (20 - 3) * 0.5, without the one from 2025-01-01.
    expect(summary).toEqual({
      mainCurrency: 'eur',
      totalValue: 2350,
      holdingsValue: 2100,
      cash: 250,
      netInvested: 2050,
      dividends: 34,
      dayChange: 6,
      allocation: [
        { account: 'IBKR', holding: 'SYM', currency: 'eur', kind: 'etf', value: 1100 },
        { account: 'Broker', holding: 'SYM', currency: 'usd', kind: 'stock', value: 1000 },
        { account: 'IBKR', holding: 'Cash', currency: 'eur', kind: 'cash', value: 200 },
        { account: 'Broker', holding: 'Cash', currency: 'usd', kind: 'cash', value: 50 },
      ],
    });
  });
});

describe('groupDividends', () => {
  const payment = (date: string, amount: number, isin: string | null): DividendPayment => ({
    transactionId: `${date}-${amount}`,
    subaccountId: 'usd',
    date: new Date(date),
    amount,
    isin,
  });
  const aapl = 'US0378331005';
  const ko = 'US1912161007';

  it('sums each month after withholding tax and groups the last 12 months by security', () => {
    const dividends = groupDividends({
      payments: [
        payment('2024-11-14', 99, aapl),
        payment('2025-02-13', 10, aapl),
        payment('2025-02-13', -1.5, aapl),
        payment('2026-08-14', 20, aapl),
        payment('2026-08-14', -3, aapl),
        payment('2026-08-28', 8, ko),
        payment('2026-08-28', -1.2, ko),
        payment('2026-11-02', 4, null),
      ],
      securities: [
        { id: 'aapl', symbol: 'AAPL', name: 'APPLE INC', isin: aapl },
        { id: 'ko', symbol: 'KO', name: 'COCA-COLA CO', isin: ko },
      ],
      now: new Date('2026-11-15'),
    });

    expect(dividends.months).toHaveLength(12);
    expect(dividends.months[0]).toEqual({ month: '2025-12', amount: 0 });
    expect(dividends.months.at(-1)).toEqual({ month: '2026-11', amount: 4 });
    expect(dividends.months.filter((item) => item.amount)).toEqual([
      { month: '2026-08', amount: 23.8 },
      { month: '2026-11', amount: 4 },
    ]);
    // 2025-02 is more than 12 months back
    expect(dividends.total).toBeCloseTo(27.8, 10);
    expect(dividends.bySecurity).toEqual([
      { security: { id: 'aapl', symbol: 'AAPL', name: 'APPLE INC', isin: aapl }, amount: 17 },
      {
        security: { id: 'ko', symbol: 'KO', name: 'COCA-COLA CO', isin: ko },
        amount: expect.closeTo(6.8),
      },
      { security: null, amount: 4 },
    ]);
  });
});

describe('toReturnFlows', () => {
  const history = [
    { date: '2025-01-01', value: 1000, netInvested: 1000 },
    { date: '2025-06-30', value: 1050, netInvested: 1000 },
    { date: '2025-07-01', value: 1550, netInvested: 1500 },
    { date: '2026-01-01', value: 1400, netInvested: 1300 },
    { date: '2026-11-15', value: 1700, netInvested: 1300 },
  ];

  it('counts the deposits as money put in and the last value as money taken out', () => {
    expect(toReturnFlows(history)).toEqual([
      { date: new Date('2025-01-01'), amount: -1000 },
      { date: new Date('2025-07-01'), amount: -500 },
      { date: new Date('2026-01-01'), amount: 200 },
      { date: new Date('2026-11-15'), amount: 1700 },
    ]);
  });

  it('counts the value before the start as money put in at the start', () => {
    expect(toReturnFlows(history, '2025-07-01')).toEqual([
      { date: new Date('2025-07-01'), amount: -1050 },
      { date: new Date('2025-07-01'), amount: -500 },
      { date: new Date('2026-01-01'), amount: 200 },
      { date: new Date('2026-11-15'), amount: 1700 },
    ]);
  });

  it('leaves only the last value without a start value or deposits, so xirr finds none', () => {
    expect(toReturnFlows([{ date: '2026-11-15', value: 0, netInvested: 0 }], '2026-01-01')).toEqual(
      [{ date: new Date('2026-11-15'), amount: 0 }],
    );
  });
});

describe('toPortfolioHistory', () => {
  it("values each day at its exchange rate, a day without one at the last, and today at today's", () => {
    // 1 GBP was 1.25 EUR on January 1 and is 1.2 EUR today
    const history = toPortfolioHistory({
      subaccounts: [{ id: 'gbp', currency: 'gbp' }],
      days: [{ subaccountId: 'gbp', date: '2026-01-01', amount: 100, contributions: 100 }],
      valuations: [],
      convert: createDayConverter(
        { '2026-01-01': { gbp: 0.8 } },
        { eur: 1, gbp: 1.2 },
        '2026-01-03',
      ),
      to: '2026-01-03',
    });
    expect(history).toEqual([
      { date: '2026-01-01', value: 125, netInvested: 125 },
      { date: '2026-01-02', value: 125, netInvested: 125 },
      { date: '2026-01-03', value: 120, netInvested: 125 },
    ]);
  });
});

describe('getYearlyGains', () => {
  it('takes the money added in a year out of its change in value, the latest year first', () => {
    const gains = getYearlyGains([
      { date: '2025-01-01', value: 1000, netInvested: 1000 },
      { date: '2025-07-01', value: 1550, netInvested: 1500 },
      { date: '2026-01-01', value: 1400, netInvested: 1300 },
      { date: '2026-11-15', value: 1700, netInvested: 1300 },
    ]);
    expect(gains).toMatchObject([
      { year: '2026', startValue: 1550, added: -200, endValue: 1700, gain: 350 },
      { year: '2025', startValue: 0, added: 1500, endValue: 1550, gain: 50 },
      { year: 'All time', startValue: 0, added: 1300, endValue: 1700, gain: 400 },
    ]);
    expect(gains[0].return).toBeGreaterThan(0);
  });

  it('returns the gain of the first days of a year without annualizing it', () => {
    // 1000 deposited on December 31 is worth 1037 on January 2
    const [year] = getYearlyGains([
      { date: '2025-12-31', value: 1000, netInvested: 1000 },
      { date: '2026-01-01', value: 1010, netInvested: 1000 },
      { date: '2026-01-02', value: 1037, netInvested: 1000 },
    ]);
    expect(year.return).toBeCloseTo(0.037, 8);
  });
});

describe('isPriceStale', () => {
  const now = new Date('2026-11-15T12:00:00Z');

  it('is not stale 4 days after the last price', () => {
    expect(isPriceStale('2026-11-11', now)).toBe(false);
  });

  it('is stale 6 days after the last price', () => {
    expect(isPriceStale('2026-11-09', now)).toBe(true);
  });

  it('is stale without a price in the last 30 days', () => {
    expect(isPriceStale(null, now)).toBe(true);
  });
});

describe('sumMarketGains', () => {
  it('counts price moves, not buys and sells, by month in the main currency', () => {
    const trade = (type: 'buy' | 'sell', date: string, amount: number): InvestmentEntry => ({
      type,
      amount,
      subaccountId: 'usd',
      startedDate: new Date(date),
      sequence: 1,
      trade: { securityId: 'aapl', quantity: type === 'buy' ? 10 : -5, price: 100 },
    });
    const valuation = (date: string, marketValue: number) => ({
      subaccountId: 'usd',
      date,
      marketValue,
    });

    const gains = sumMarketGains({
      subaccounts: [
        {
          id: 'usd',
          currency: 'usd',
          entries: [
            trade('buy', '2026-01-15', -1000),
            cash('usd', 'dividend', '2026-02-10', 20),
            trade('sell', '2026-03-10', 525),
          ],
        },
      ],
      valuations: [
        valuation('2026-01-15', 1000),
        valuation('2026-01-31', 1100),
        valuation('2026-02-28', 1050),
        valuation('2026-03-10', 525),
        valuation('2026-03-31', 600),
      ],
      convert: createDayConverter({}, { eur: 1, usd: 0.5 }),
    });

    // January: 1100 - 0 - 1000. February: 1050 - 1100. March: 600 - 1050 + 525. Halved to euros.
    expect(gains).toEqual({
      '2026-01': { gain: 50, bought: 500 },
      '2026-02': { gain: -25, bought: 0 },
      '2026-03': { gain: 37.5, bought: -262.5 },
    });
  });
});
