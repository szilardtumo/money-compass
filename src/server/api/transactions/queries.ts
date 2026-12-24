import 'server-only';

import { and, count, desc, eq, gte, inArray, isNull, lte, sql, sum } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { createApiContext, createApiQuery } from '@/lib/api';
import { DayConverter } from '@/lib/types/currencies.types';
import { Transaction, TransactionHistory } from '@/lib/types/transactions.types';
import { Paginated } from '@/lib/types/transport.types';
import { groupBy } from '@/lib/utils/group-by';
import {
  formatPeriodParam,
  getLastDay,
  getPeriodRange,
  parsePeriod,
  shiftPeriod,
} from '@/lib/utils/periods';
import { schema } from '@/server/db';

import {
  analyticsSide,
  categoryColumns,
  joinCategory,
  transactionMonth,
} from '../categories/joins';
import { getMainCurrencyWithConverter } from '../currencies/queries';
import { addMarketValue, MonthlyBalances } from '../investments/valuation';

type DbTransactionWithSubaccount = typeof schema.transactions.$inferSelect & {
  balance: number;
  subaccount: typeof schema.subaccounts.$inferSelect;
} & Pick<Transaction, 'linkedTransaction' | 'merchant' | 'trip' | 'category' | 'excluded'>;

/**
 * Maps a database transaction to the Transaction domain model with currency conversion
 *
 * @param data The database transaction with its balance and subaccount
 * @param mainCurrency The main currency of the user
 * @param convert Converts to the main currency at the rate of the transaction's day
 * @returns The mapped Transaction
 */
const mapTransactionData = (
  data: DbTransactionWithSubaccount,
  mainCurrency: string,
  convert: DayConverter,
): Transaction => {
  const originalCurrency = data.subaccount.currency;
  const exchangeRate = convert({ amount: 1, currency: originalCurrency }, data.startedDate);

  return {
    id: data.id,
    accountId: data.subaccount.accountId,
    subaccountId: data.subaccountId,
    type: data.type,
    amount: {
      originalValue: data.amount,
      mainCurrencyValue: data.amount * exchangeRate,
    },
    balance: {
      originalValue: data.balance,
      mainCurrencyValue: data.balance * exchangeRate,
    },
    originalCurrency,
    mainCurrency,
    startedDate: data.startedDate,
    description: data.description,
    counterpartyName: data.counterpartyName,
    dataSource: data.dataSource,
    createdAt: data.createdAt,
    linkedTransaction: data.linkedTransaction,
    merchant: data.merchant,
    category: data.category,
    trip: data.trip,
    categorySource: data.categoryId
      ? 'transaction'
      : data.category && data.category.id === data.trip?.categoryId
        ? 'trip'
        : data.category
          ? 'merchant'
          : null,
    excluded: data.excluded,
  };
};

/**
 * Returns a paginated list of transactions with optional filtering
 *
 * The transactions are converted to the user's main currency for consistent display
 *
 * @param params The parameters for fetching transactions
 * @returns The paginated list of transactions
 */
export const getTransactions = createApiQuery<
  {
    /** Specific transaction IDs to fetch */
    ids?: string[];
    /** The ID of the account to filter by */
    accountId?: string;
    /** The IDs of the subaccounts to filter by */
    subaccountIds?: string[];
    /** The start date of the date range to filter by */
    fromDate?: string;
    /** The end date of the date range to filter by */
    toDate?: string;
    /** The ID of the category to filter by, or null for uncategorized transactions that count in analytics */
    categoryId?: string | null;
    /** The ID of the merchant to filter by */
    merchantId?: string;
    /** The ID of the trip to filter by */
    tripId?: string;
    /** Only the transactions without a trip */
    withoutTrip?: boolean;
    /** The type to filter by, like "transfer" */
    type?: string;
    /** Only the transactions that count in analytics */
    countedInAnalytics?: boolean;
    /** Compute running subaccount balances via the transaction_balances view (expensive full-history window scan) */
    includeBalance?: boolean;
    /** Load total transaction counts per merchant for the category picker */
    includeMerchantCounts?: boolean;
    /** The page number to fetch */
    page?: number;
    /** The number of transactions per page, or null for all */
    pageSize?: number | null;
  } | void,
  Paginated<Transaction>
>(
  async ({
    input: {
      ids,
      accountId,
      subaccountIds,
      fromDate,
      toDate,
      categoryId,
      merchantId,
      tripId,
      withoutTrip,
      type,
      countedInAnalytics,
      includeBalance = false,
      includeMerchantCounts = true,
      page = 0,
      pageSize = 20,
    } = {},
  }) => {
    'use cache: private';
    if (ids && !ids.length) {
      return { data: [], page, pageSize: 0 };
    }
    const { db } = await createApiContext();
    const linked = alias(schema.transactions, 'linked');
    const linkedSubaccount = alias(schema.subaccounts, 'linked_subaccount');

    // Set up the database query
    const query = db.rls(async (tx) => {
      const selected = tx
        .select({
          transaction: schema.transactions,
          balance: includeBalance
            ? schema.transactionBalances.balance
            : sql<number>`0`.mapWith(Number),
          subaccount: schema.subaccounts,
          linkedAmount: linked.amount,
          linkedCurrency: linkedSubaccount.currency,
          merchant: { id: schema.merchants.id, name: schema.merchants.name },
          trip: {
            id: schema.trips.id,
            name: schema.trips.name,
            categoryId: schema.trips.categoryId,
          },
          category: categoryColumns,
          side: analyticsSide,
        })
        .from(schema.transactions)
        .$dynamic();

      const withBalance = includeBalance
        ? selected.innerJoin(
            schema.transactionBalances,
            eq(schema.transactions.id, schema.transactionBalances.transactionId),
          )
        : selected;

      const baseQuery = joinCategory(
        withBalance
          .innerJoin(
            schema.subaccounts,
            eq(schema.transactions.subaccountId, schema.subaccounts.id),
          )
          .leftJoin(linked, eq(schema.transactions.linkedTransactionId, linked.id))
          .leftJoin(linkedSubaccount, eq(linked.subaccountId, linkedSubaccount.id)),
      )
        .where(
          and(
            ids?.length ? inArray(schema.transactions.id, ids) : undefined,
            accountId ? eq(schema.subaccounts.accountId, accountId) : undefined,
            subaccountIds?.length
              ? inArray(schema.transactions.subaccountId, subaccountIds)
              : undefined,
            fromDate ? gte(schema.transactions.startedDate, new Date(fromDate)) : undefined,
            toDate ? lte(schema.transactions.startedDate, new Date(toDate)) : undefined,
            categoryId === null
              ? and(isNull(schema.categories.id), sql`${analyticsSide} <> 'excluded'`)
              : categoryId
                ? eq(schema.categories.id, categoryId)
                : undefined,
            merchantId ? eq(schema.merchants.id, merchantId) : undefined,
            tripId ? eq(schema.transactions.tripId, tripId) : undefined,
            withoutTrip ? isNull(schema.transactions.tripId) : undefined,
            type ? eq(schema.transactions.type, type) : undefined,
            countedInAnalytics ? sql`${analyticsSide} <> 'excluded'` : undefined,
          ),
        )
        .orderBy(desc(schema.transactions.startedDate), desc(schema.transactions.sequence));

      const rows = await (pageSize === null
        ? baseQuery
        : baseQuery.offset(page * pageSize).limit(pageSize));

      // The size of the merchants, for "All 107 from Lidl" in the category picker
      const merchantIds = includeMerchantCounts
        ? [...new Set(rows.flatMap((row) => row.merchant?.id ?? []))]
        : [];
      const merchantCounts = merchantIds.length
        ? await tx
            .select({ merchantId: schema.transactions.merchantId, value: count() })
            .from(schema.transactions)
            .where(inArray(schema.transactions.merchantId, merchantIds))
            .groupBy(schema.transactions.merchantId)
        : [];
      const countsById = new Map(merchantCounts.map((item) => [item.merchantId, item.value]));

      return rows.map((row) => ({
        ...row,
        merchant: row.merchant && {
          ...row.merchant,
          transactionCount: countsById.get(row.merchant.id) ?? 0,
        },
      }));
    });

    // Run the database query and get the main currency in parallel
    const [data, { mainCurrency, convert }] = await Promise.all([
      query,
      getMainCurrencyWithConverter(),
    ]);

    // Map the transactions to the Transaction domain model
    return {
      data: data.map((item) =>
        mapTransactionData(
          {
            ...item.transaction,
            balance: item.balance,
            subaccount: item.subaccount,
            linkedTransaction:
              item.linkedAmount !== null && item.linkedCurrency !== null
                ? { amount: item.linkedAmount, currency: item.linkedCurrency }
                : null,
            merchant: item.merchant,
            trip: item.trip,
            category: item.category,
            excluded: item.side === 'excluded',
          },
          mainCurrency,
          convert,
        ),
      ),
      page,
      pageSize: pageSize ?? data.length,
    };
  },
);

/**
 * Returns the balance of every account and subaccount at the end of each month, in the main
 * currency, from the month before the first transaction, when there was no balance yet, to the
 * current one.
 */
export const getTransactionHistory = createApiQuery<void, TransactionHistory[]>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const t = schema.transactions;
  const v = schema.portfolioValuations;
  const valuationMonth = sql`to_char(${v.date}, 'YYYY-MM')`;

  const [{ mainCurrency, convert }, [accounts, sums, valuations]] = await Promise.all([
    getMainCurrencyWithConverter(),
    db.rls((tx) =>
      Promise.all([
        tx.query.accounts.findMany({ with: { subaccounts: true } }),
        tx
          .select({
            subaccountId: t.subaccountId,
            month: transactionMonth.as('month'),
            amount: sum(t.amount).mapWith(Number),
          })
          .from(t)
          .groupBy(t.subaccountId, sql`month`),
        // The last valuation of each month
        tx
          .selectDistinctOn([v.subaccountId, valuationMonth], {
            subaccountId: v.subaccountId,
            date: v.date,
            marketValue: v.marketValue,
          })
          .from(v)
          .orderBy(v.subaccountId, valuationMonth, desc(v.date)),
      ]),
    ),
  ]);
  if (!sums.length) {
    return [];
  }

  const now = parsePeriod(undefined);
  const firstMonth = formatPeriodParam(
    shiftPeriod(parsePeriod(sums.map((item) => item.month).toSorted()[0]), -1),
  );
  // The balances in the subaccounts' currencies
  const balances: Record<string, number> = {};
  const addMonths = (items: typeof sums) => {
    for (const item of items) {
      balances[item.subaccountId] = (balances[item.subaccountId] ?? 0) + item.amount;
    }
  };
  const sumsByMonth = groupBy(sums, (item) => item.month);

  const monthly: MonthlyBalances[] = [];
  for (let month = parsePeriod(firstMonth); ; month = shiftPeriod(month, 1)) {
    const param = formatPeriodParam(month);
    if (param > formatPeriodParam(now)) {
      break;
    }
    // The current month includes the transactions dated later
    addMonths(
      param === formatPeriodParam(now)
        ? sums.filter((item) => item.month >= param)
        : (sumsByMonth[param] ?? []),
    );
    monthly.push({ month: param, balances: { ...balances } });
  }

  return addMarketValue(monthly, valuations).map(({ month, balances }) => {
    const accountBalances = Object.fromEntries(
      accounts.map((account) => {
        const subaccountBalances = Object.fromEntries(
          account.subaccounts.map((subaccount) => {
            const originalValue = balances[subaccount.id] ?? 0;
            const mainCurrencyValue = convert(
              { amount: originalValue, currency: subaccount.currency },
              getLastDay(month),
            );
            return [subaccount.id, { originalValue, mainCurrencyValue }];
          }),
        );
        const totalBalance = Object.values(subaccountBalances).reduce(
          (total, balance) => total + balance.mainCurrencyValue,
          0,
        );
        return [account.id, { totalBalance, subaccountBalances }];
      }),
    );
    return {
      date: getPeriodRange(parsePeriod(month)).start,
      totalBalance: Object.values(accountBalances).reduce(
        (total, account) => total + account.totalBalance,
        0,
      ),
      accountBalances,
      mainCurrency,
    };
  });
});
