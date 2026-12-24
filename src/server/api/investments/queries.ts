import 'server-only';

import { subDays } from 'date-fns';
import { and, desc, eq, inArray, or, sql, sum } from 'drizzle-orm';

import { createApiContext, createApiQuery } from '@/lib/api';
import { reducePortfolio } from '@/lib/investments/portfolio';
import { toMainCurrency } from '@/lib/utils/currencies';
import { formatUtcDay } from '@/lib/utils/formatters';
import { groupBy } from '@/lib/utils/group-by';
import { sumBy } from '@/lib/utils/sum-by';
import { schema } from '@/server/db';

import { getAccounts } from '../accounts/queries';
import { transactionDay } from '../categories/joins';
import { getMainCurrencyWithConverter, getMainCurrencyWithMapper } from '../currencies/queries';
import {
  adjustCloseForSplits,
  BrokerSubaccount,
  collectSplitFactors,
  DividendPayment,
  describeCoupon,
  DividendSummary,
  groupDividends,
  Holding,
  HoldingDetail,
  isPaymentOf,
  MarketGain,
  PortfolioHistoryPoint,
  PortfolioSummary,
  summarizePortfolio,
  sumMarketGains,
  toMainCurrencyEntries,
  toPortfolioHistory,
} from './overview';
import { getInvestmentEntries, selectCloses, selectLatestCloses } from './valuation';

/**
 * Returns the subaccounts of the investment accounts that have broker transactions, with those
 * transactions.
 */
const getBrokerSubaccounts = createApiQuery<void, BrokerSubaccount[]>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const subaccounts = (await getAccounts())
    .filter((account) => account.category === 'investment')
    .flatMap((account) => account.subaccounts.map((subaccount) => ({ account, subaccount })));
  const allEntries = await db.rls((tx) =>
    getInvestmentEntries(
      tx,
      subaccounts.map(({ subaccount }) => subaccount.id),
    ),
  );
  const entriesBySubaccount = groupBy(allEntries, (entry) => entry.subaccountId);
  const brokerAccountIds = new Set(
    subaccounts.flatMap(({ account, subaccount }) =>
      entriesBySubaccount[subaccount.id]?.length ? account.id : [],
    ),
  );

  return subaccounts.flatMap(({ account, subaccount }) =>
    brokerAccountIds.has(account.id)
      ? {
          id: subaccount.id,
          accountId: account.id,
          accountName: account.name,
          currency: subaccount.originalCurrency,
          cash: subaccount.cash,
          marketValue: subaccount.balance.originalValue - subaccount.cash,
          entries: entriesBySubaccount[subaccount.id] ?? [],
        }
      : [],
  );
});

/**
 * Returns the open positions valued at their last close, with their average cost.
 */
export const getHoldings = createApiQuery<void, Holding[]>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const [subaccounts, { mapper, convert }, payments] = await Promise.all([
    getBrokerSubaccounts(),
    getMainCurrencyWithConverter(),
    getDividendPayments(),
  ]);
  const yearStart = `${new Date().getUTCFullYear()}-01-01`;
  const subaccountPositions = subaccounts.flatMap((subaccount) => {
    const mainEntries = toMainCurrencyEntries(subaccount.entries, subaccount.currency, convert);
    // The same positions, in the same order, with the cost at the rate of each trade's day
    const inMain = reducePortfolio(mainEntries);
    const atYearStart = reducePortfolio(
      subaccount.entries.filter((entry) => formatUtcDay(entry.startedDate) < yearStart),
    );
    const yearTrades = mainEntries.flatMap((entry) =>
      'trade' in entry &&
      (entry.type === 'buy' || entry.type === 'sell' || entry.type === 'security_transfer') &&
      formatUtcDay(entry.startedDate) >= yearStart
        ? entry
        : [],
    );
    return (
      reducePortfolio(subaccount.entries)
        .map((position, index) => {
          const trades = yearTrades.filter(
            (entry) => entry.trade.securityId === position.securityId,
          );
          const flowOf = (entry: (typeof trades)[number]) =>
            entry.type === 'security_transfer'
              ? -entry.trade.quantity * entry.trade.price
              : entry.amount;
          return {
            ...position,
            mainCostBasis: inMain[index].costBasis,
            startQuantity: Math.max(
              atYearStart.find((item) => item.securityId === position.securityId)?.quantity ?? 0,
              0,
            ),
            yearFlow: trades.reduce((total, entry) => total + flowOf(entry), 0),
            yearBought: trades.reduce(
              (total, entry) =>
                total +
                (entry.type === 'buy' ||
                (entry.type === 'security_transfer' && entry.trade.quantity > 0)
                  ? -flowOf(entry)
                  : 0),
              0,
            ),
            subaccountIds: [subaccount.id],
            subaccount,
          };
        })
        // Float sums of fractional shares can leave dust after a full sell. A negative quantity
        // means missing history, like a sell synced before its buy, so it holds nothing to value.
        .filter((position) => position.quantity > 1e-9)
    );
  });
  // An account holds a security once, even when several of its subaccounts bought it, like two
  // IBKR accounts under one investment account
  const positions = Object.values(
    groupBy(
      subaccountPositions,
      ({ subaccount, securityId }) =>
        `${subaccount.accountId}:${subaccount.currency}:${securityId}`,
    ),
  ).map((group) =>
    group.reduce((total, position) => ({
      ...total,
      quantity: total.quantity + position.quantity,
      costBasis: total.costBasis + position.costBasis,
      mainCostBasis: total.mainCostBasis + position.mainCostBasis,
      startQuantity: total.startQuantity + position.startQuantity,
      yearFlow: total.yearFlow + position.yearFlow,
      yearBought: total.yearBought + position.yearBought,
      subaccountIds: [...total.subaccountIds, ...position.subaccountIds],
    })),
  );
  const securityIds = [...new Set(positions.map((position) => position.securityId))];
  if (!securityIds.length) {
    return [];
  }

  const s = schema.securities;
  const [securities, closes, latestCloses] = await db.rls(async (tx) => {
    const [secRows, recentCloseRows] = await Promise.all([
      tx.select().from(s).where(inArray(s.id, securityIds)),
      // With the last close of last year, which the year's gain starts from
      selectCloses(tx, securityIds, formatUtcDay(subDays(new Date(yearStart), 10))),
    ]);
    const pricedIds = new Set(recentCloseRows.map((item) => item.securityId));
    const missingIds = securityIds.filter((id) => !pricedIds.has(id));
    const fallbackRows = missingIds.length ? await selectLatestCloses(tx, missingIds) : [];
    return [secRows, recentCloseRows, fallbackRows] as const;
  });
  const securitiesById = new Map(securities.map((security) => [security.id, security]));
  const closesBySecurity = groupBy(closes, (item) => item.securityId);
  const latestCloseBySecurity = new Map(latestCloses.map((item) => [item.securityId, item]));
  const splitFactorsBySecurity = collectSplitFactors(subaccounts);

  return positions.map((position) => {
    const { subaccount, securityId, quantity, costBasis, mainCostBasis } = position;
    const security = securitiesById.get(securityId)!;
    const recentCloses = closesBySecurity[securityId] ?? [];
    const fallbackClose = latestCloseBySecurity.get(securityId);
    const allCloses = recentCloses.length ? recentCloses : fallbackClose ? [fallbackClose] : [];
    const splits = splitFactorsBySecurity.get(securityId);
    const startClose = allCloses.findLast((item) => item.date < yearStart);
    const yearCloses = allCloses.filter((item) => item.date >= yearStart);
    const averageCost = costBasis / quantity;
    const lastItem = allCloses.at(-1);
    const previousItem = allCloses.at(-2);
    const adjustedLast = lastItem
      ? adjustCloseForSplits(splits, lastItem.date, lastItem.close)
      : undefined;
    const lastPrice = adjustedLast ?? averageCost;
    const adjustedPrevious =
      previousItem && lastItem
        ? adjustCloseForSplits(splits, previousItem.date, previousItem.close)
        : undefined;
    const priceCurrency = lastItem?.currency ?? subaccount.currency;
    const inMain = (amount: number) => toMainCurrency({ amount, currency: priceCurrency }, mapper);
    const value = inMain(quantity * lastPrice);
    const ownPayments = payments.filter(
      (payment) =>
        position.subaccountIds.includes(payment.subaccountId) && isPaymentOf(payment, security),
    );
    const yearIncome = sumBy(
      ownPayments.filter((payment) => formatUtcDay(payment.date) >= yearStart),
      (payment) => payment.amount,
    );
    const startValue = convert(
      {
        amount: position.startQuantity * (startClose?.close ?? yearCloses[0]?.close ?? lastPrice),
        currency: priceCurrency,
      },
      startClose?.date ?? yearStart,
    );

    return {
      subaccountId: subaccount.id,
      securityId,
      symbol: security.symbol,
      name: security.name,
      kind: security.kind,
      accountName: subaccount.accountName,
      currency: subaccount.currency,
      isUnpriced: security.priceStatus === 'unpriced',
      quantity,
      averageCost,
      lastPrice,
      priceCurrency,
      value,
      unrealizedGain: value - mainCostBasis,
      coupon: describeCoupon(security.name, ownPayments),
      yearGain: value - startValue + position.yearFlow + yearIncome,
      yearInvested: startValue + position.yearBought,
      dayChange:
        adjustedLast === undefined || adjustedPrevious === undefined
          ? 0
          : inMain(quantity * (adjustedLast - adjustedPrevious)),
      closes: [...(startClose ? [startClose] : []), ...yearCloses].map((item) =>
        adjustCloseForSplits(splits, item.date, item.close),
      ),
      lastPriceDate: lastItem?.date ?? null,
    };
  });
});

/**
 * Returns the totals of the broker accounts, or null without one.
 */
export const getPortfolioSummary = createApiQuery<void, PortfolioSummary | null>(async () => {
  'use cache: private';
  const [subaccounts, holdings, history, { mainCurrency, mapper }] = await Promise.all([
    getBrokerSubaccounts(),
    getHoldings(),
    getPortfolioHistory(),
    getMainCurrencyWithMapper(),
  ]);

  return subaccounts.length
    ? summarizePortfolio({
        subaccounts,
        holdings,
        netInvested: history.at(-1)?.netInvested ?? 0,
        mainCurrency,
        mapper,
      })
    : null;
});

/**
 * Returns the sum of each broker subaccount's transactions per day, and of its deposits and
 * withdrawals, with its daily valuations.
 */
const getDailyRows = createApiQuery<
  void,
  Pick<Parameters<typeof toPortfolioHistory>[0], 'days' | 'valuations'>
>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const ids = (await getBrokerSubaccounts()).map((subaccount) => subaccount.id);
  if (!ids.length) {
    return { days: [], valuations: [] };
  }

  const t = schema.transactions;
  const v = schema.portfolioValuations;
  const [days, valuations] = await db.rls((tx) =>
    Promise.all([
      tx
        .select({
          subaccountId: t.subaccountId,
          date: transactionDay.as('date'),
          amount: sum(t.amount).mapWith(Number),
          contributions:
            sql`coalesce(sum(${t.amount}) filter (where ${inArray(t.type, ['deposit', 'withdrawal'])}), 0)`.mapWith(
              Number,
            ),
        })
        .from(t)
        .where(inArray(t.subaccountId, ids))
        .groupBy(t.subaccountId, sql`date`),
      tx
        .select({ subaccountId: v.subaccountId, date: v.date, marketValue: v.marketValue })
        .from(v)
        .where(inArray(v.subaccountId, ids)),
    ]),
  );

  return { days, valuations };
});

/**
 * Returns the daily value and net invested of the broker accounts, from their first transaction.
 */
export const getPortfolioHistory = createApiQuery<void, PortfolioHistoryPoint[]>(async () => {
  'use cache: private';
  const [subaccounts, rows, { convert }] = await Promise.all([
    getBrokerSubaccounts(),
    getDailyRows(),
    getMainCurrencyWithConverter(),
  ]);

  return toPortfolioHistory({ subaccounts, ...rows, convert, to: formatUtcDay(new Date()) });
});

/**
 * Returns the daily value and net invested of each broker account, like the portfolio history.
 */
export const getAccountHistories = createApiQuery<
  void,
  { id: string; name: string; history: PortfolioHistoryPoint[] }[]
>(async () => {
  'use cache: private';
  const [subaccounts, { days, valuations }, { convert }] = await Promise.all([
    getBrokerSubaccounts(),
    getDailyRows(),
    getMainCurrencyWithConverter(),
  ]);

  return Object.values(groupBy(subaccounts, (subaccount) => subaccount.accountId)).map(
    (accountSubaccounts) => {
      const ids = new Set(accountSubaccounts.map((subaccount) => subaccount.id));
      return {
        id: accountSubaccounts[0].accountId,
        name: accountSubaccounts[0].accountName,
        history: toPortfolioHistory({
          subaccounts: accountSubaccounts,
          days: days.filter((item) => ids.has(item.subaccountId)),
          valuations: valuations.filter((item) => ids.has(item.subaccountId)),
          convert,
          to: formatUtcDay(new Date()),
        }),
      };
    },
  );
});

/**
 * Returns the market gains of the broker accounts by month, like "2026-10", in the main currency.
 */
export const getMarketGains = createApiQuery<void, Record<string, MarketGain>>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const [subaccounts, { convert }] = await Promise.all([
    getBrokerSubaccounts(),
    getMainCurrencyWithConverter(),
  ]);
  if (!subaccounts.length) {
    return {};
  }

  const v = schema.portfolioValuations;
  const month = sql`to_char(${v.date}, 'YYYY-MM')`;
  // The last valuation of each month is enough, as the gains are summed by month
  const valuations = await db.rls((tx) =>
    tx
      .selectDistinctOn([v.subaccountId, month], {
        subaccountId: v.subaccountId,
        date: v.date,
        marketValue: v.marketValue,
      })
      .from(v)
      .where(
        inArray(
          v.subaccountId,
          subaccounts.map((subaccount) => subaccount.id),
        ),
      )
      .orderBy(v.subaccountId, month, desc(v.date)),
  );

  return sumMarketGains({ subaccounts, valuations, convert });
});

/**
 * Returns the dividends, withholding taxes and bond coupons of the broker accounts.
 */
const getDividendPayments = createApiQuery<void, DividendPayment[]>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const [subaccounts, { convert }] = await Promise.all([
    getBrokerSubaccounts(),
    getMainCurrencyWithConverter(),
  ]);
  const currencies = new Map(subaccounts.map((subaccount) => [subaccount.id, subaccount.currency]));
  if (!currencies.size) {
    return [];
  }

  const t = schema.transactions;
  const rows = await db.rls((tx) =>
    tx
      .select({
        transactionId: t.id,
        subaccountId: t.subaccountId,
        date: t.startedDate,
        amount: t.amount,
        isin: sql<string | null>`${t.bankData}->>'isin'`,
        securityId: sql<string | null>`${t.bankData}->>'securityId'`,
        couponRate: sql<number | null>`(${t.bankData}->>'couponRate')::float`,
      })
      .from(t)
      .where(
        and(
          inArray(t.subaccountId, [...currencies.keys()]),
          or(
            inArray(t.type, ['dividend', 'withholding_tax']),
            // A coupon, unlike the interest on the cash
            and(eq(t.type, 'interest'), sql`${t.bankData}->>'securityId' is not null`),
          ),
        ),
      ),
  );

  return rows.map((row) => ({
    ...row,
    amount: convert({ amount: row.amount, currency: currencies.get(row.subaccountId)! }, row.date),
  }));
});

/**
 * Returns the dividends after withholding tax by month and by security.
 */
export const getDividends = createApiQuery<void, DividendSummary>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const [subaccounts, payments] = await Promise.all([
    getBrokerSubaccounts(),
    getDividendPayments(),
  ]);
  const securityIds = [
    ...new Set(
      subaccounts.flatMap((subaccount) =>
        subaccount.entries.flatMap((entry) => ('trade' in entry ? entry.trade.securityId : [])),
      ),
    ),
  ];
  const s = schema.securities;
  const securities = securityIds.length
    ? await db.rls((tx) =>
        tx
          .select({ id: s.id, symbol: s.symbol, name: s.name, isin: s.isin })
          .from(s)
          .where(inArray(s.id, securityIds)),
      )
    : [];

  return groupDividends({ payments, securities, now: new Date() });
});

/**
 * Returns a security's position, open or sold, with its trades and prices, or null when the broker
 * accounts never traded it.
 */
export const getHoldingDetail = createApiQuery<string, HoldingDetail | null>(
  async ({ input: securityId }) => {
    'use cache: private';
    const { db } = await createApiContext();
    const s = schema.securities;
    const [subaccounts, holdings, payments, { mapper, convert }, [[security], prices]] =
      await Promise.all([
        getBrokerSubaccounts(),
        getHoldings(),
        getDividendPayments(),
        getMainCurrencyWithConverter(),
        db.rls((tx) =>
          Promise.all([
            tx.select().from(s).where(eq(s.id, securityId)),
            selectCloses(tx, [securityId]),
          ]),
        ),
      ]);
    // In the main currency at the rate of each trade's day
    const positions = subaccounts.flatMap((subaccount) =>
      reducePortfolio(toMainCurrencyEntries(subaccount.entries, subaccount.currency, convert))
        .filter((position) => position.securityId === securityId)
        .map((position) => ({ ...position, subaccount })),
    );
    if (!security || !positions.length) {
      return null;
    }
    const trades = subaccounts
      .flatMap((subaccount) =>
        subaccount.entries.flatMap((entry) =>
          'trade' in entry && entry.trade.securityId === securityId ? entry : [],
        ),
      )
      .toSorted((a, b) => a.startedDate.getTime() - b.startedDate.getTime());

    const held = holdings.filter((holding) => holding.securityId === securityId);
    const quantity = sumBy(held, (holding) => holding.quantity);
    // Scope dividends to subaccounts that actually traded this listing so multi-listing holdings
    // sharing an ISIN (e.g. EUR VWCE + USD VWRA) don't double-count each other's dividends.
    const tradeSubaccountIds = new Set(trades.map((entry) => entry.subaccountId));
    const dividends = payments.filter(
      (payment) => tradeSubaccountIds.has(payment.subaccountId) && isPaymentOf(payment, security),
    );
    const income = sumBy(dividends, (payment) => payment.amount);
    const subaccountIds = [...new Set([...trades, ...dividends].map((item) => item.subaccountId))];
    const firstTrade = formatUtcDay(trades[0].startedDate);
    const displayCurrency = held[0]?.currency ?? positions[0].subaccount.currency;

    return {
      securityId,
      symbol: security.symbol,
      name: security.name,
      kind: security.kind,
      isUnpriced: security.priceStatus === 'unpriced',
      accountNames: [
        ...new Set(
          subaccounts
            .filter((subaccount) => subaccountIds.includes(subaccount.id))
            .map((subaccount) => subaccount.accountName),
        ),
      ],
      currency: displayCurrency,
      quantity,
      averageCost:
        held.length && quantity > 0
          ? sumBy(held, (holding) => {
              const costInHoldingCurrency = holding.averageCost * holding.quantity;
              if (holding.currency === displayCurrency) {
                return costInHoldingCurrency;
              }
              const displayRate = toMainCurrency({ amount: 1, currency: displayCurrency }, mapper);
              return (
                toMainCurrency(
                  { amount: costInHoldingCurrency, currency: holding.currency },
                  mapper,
                ) / displayRate
              );
            }) / quantity
          : null,
      value: sumBy(held, (holding) => holding.value),
      unrealizedGain: sumBy(held, (holding) => holding.unrealizedGain),
      realizedGain: sumBy(positions, (position) => position.realizedGain) + income,
      dividends: income,
      coupon: describeCoupon(security.name, dividends),
      bought: sumBy(trades, (entry) =>
        entry.type === 'buy'
          ? -convert(
              {
                amount: entry.amount,
                currency: subaccounts.find((subaccount) => subaccount.id === entry.subaccountId)!
                  .currency,
              },
              entry.startedDate,
            )
          : 0,
      ),
      prices: prices
        .filter((price) => price.date >= firstTrade)
        .map(({ date, close }) => ({ date, close })),
      priceCurrency: prices.at(-1)?.currency ?? positions[0].subaccount.currency,
      trades: trades.flatMap((entry) =>
        entry.type === 'buy' || entry.type === 'sell'
          ? {
              date: formatUtcDay(entry.startedDate),
              type: entry.type,
              quantity: Math.abs(entry.trade.quantity),
              price: entry.trade.price,
            }
          : [],
      ),
      subaccountIds,
      transactionIds: [...trades, ...dividends].map((item) => item.transactionId),
    };
  },
);
