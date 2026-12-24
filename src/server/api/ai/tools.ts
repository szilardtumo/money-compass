import 'server-only';

import { tool } from 'ai';
import { format, startOfMonth, subMonths } from 'date-fns';
import { count, eq, max, min, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { ApiContext } from '@/lib/api';
import { NotFoundError } from '@/lib/api/errors';
import { Transaction } from '@/lib/types/transactions.types';
import { formatUtcDay } from '@/lib/utils/formatters';
import { formatPeriodParam, getPeriodRange, parsePeriod, shiftPeriod } from '@/lib/utils/periods';
import { analyticsSide, joinCategory, transactionMonth } from '@/server/api/categories/joins';
import {
  createCategoryInTx,
  createTripInTx,
  renameMerchantInTx,
  setMerchantsCategoryInTx,
  setTransactionsCategoryInTx,
  setTransactionsTripInTx,
} from '@/server/api/mutations';
import { apiQueries } from '@/server/api/queries';
import { DbTx, schema } from '@/server/db';
import { isUniqueConstraintError } from '@/server/db/errors';

function getTransactionSide(tx: Transaction): 'income' | 'spending' | 'excluded' {
  if (tx.excluded || tx.category?.kind === 'excluded') {
    return 'excluded';
  }
  if (
    tx.category?.kind === 'income' ||
    (!tx.category && tx.amount.mainCurrencyValue > 0 && tx.type !== 'refund')
  ) {
    return 'income';
  }
  return 'spending';
}

async function findCategory(tx: DbTx, categoryId: string) {
  const [category] = await tx
    .select({ id: schema.categories.id, name: schema.categories.name })
    .from(schema.categories)
    .where(eq(schema.categories.id, categoryId));
  return category ?? null;
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function exclusiveEndIso(date: string) {
  const end = new Date(`${date}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  return end.toISOString();
}

function aggregateTotalsByBucket(
  totals: { bucket: string; side: string; amount: number; transactionCount: number }[],
) {
  const byBucket = new Map<string, { income: number; spending: number; count: number }>();
  for (const row of totals) {
    // Skip transfers, exchanges, top-ups, and balance corrections
    if (row.side === 'excluded') {
      continue;
    }
    const entry = byBucket.get(row.bucket) ?? { income: 0, spending: 0, count: 0 };
    if (row.side === 'income') {
      entry.income += row.amount;
    } else {
      // Spending rows are negative; refunds on spending side are positive and reduce spending
      entry.spending += -row.amount;
    }
    entry.count += row.transactionCount;
    byBucket.set(row.bucket, entry);
  }
  return [...byBucket.entries()].sort(([a], [b]) => a.localeCompare(b));
}

function median(values: number[]) {
  if (!values.length) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/**
 * Financial read and safe-write tools backed by the user's RLS-protected queries.
 * Every monetary figure is returned in the user's main currency at each transaction day's rate.
 */
export function createFinanceTools(ctx: ApiContext) {
  const { db, userId } = ctx;
  return {
    getDataCoverage: tool({
      description:
        'Check the actual date range of recorded transactions, monthly transaction counts over the last 24 months, and the latest transaction date per account. Always call this first when doing a yearly, multi-month, or overall review so you know if recent months are incomplete or unsynced.',
      inputSchema: z.object({}),
      execute: async () => {
        const t = schema.transactions;
        const [accounts, subaccountBalances, [[bounds], monthlyRows]] = await Promise.all([
          apiQueries.accounts.getAccounts(),
          apiQueries.accounts.getSubaccountBalances(),
          db.rls((tx) =>
            Promise.all([
              tx
                .select({
                  total: count(),
                  earliest: min(t.startedDate),
                  latest: max(t.startedDate),
                })
                .from(t),
              joinCategory(
                tx
                  .select({
                    month: transactionMonth.as('month'),
                    side: analyticsSide.as('side'),
                    count: count(),
                  })
                  .from(t)
                  .$dynamic(),
              ).groupBy(sql`month`, sql`side`),
            ]),
          ),
        ]);

        if (!bounds?.total || !bounds.earliest || !bounds.latest) {
          return { totalTransactions: 0, earliestDate: null, latestDate: null, monthlyCounts: [] };
        }

        const earliestDate = formatUtcDay(bounds.earliest);
        const latestDate = formatUtcDay(bounds.latest);

        const byMonth = new Map<
          string,
          { total: number; counted: number; income: number; spending: number }
        >();
        for (const row of monthlyRows) {
          const entry = byMonth.get(row.month) ?? { total: 0, counted: 0, income: 0, spending: 0 };
          entry.total += row.count;
          if (row.side !== 'excluded') {
            entry.counted += row.count;
            if (row.side === 'income') {
              entry.income += row.count;
            } else {
              entry.spending += row.count;
            }
          }
          byMonth.set(row.month, entry);
        }

        // Build a contiguous calendar-month sequence up to the current month so zero-transaction months are detected
        const currentPeriod = parsePeriod(undefined);
        const currentMonthParam = formatPeriodParam(currentPeriod);
        const earliestMonthParam = earliestDate.slice(0, 7);
        const windowStartParam = formatPeriodParam(shiftPeriod(currentPeriod, -23));
        const startMonthParam =
          earliestMonthParam > windowStartParam ? earliestMonthParam : windowStartParam;

        const monthlyCounts: {
          month: string;
          total: number;
          counted: number;
          income: number;
          spending: number;
        }[] = [];
        for (let cursor = parsePeriod(startMonthParam); ; cursor = shiftPeriod(cursor, 1)) {
          const month = formatPeriodParam(cursor);
          if (month > currentMonthParam) {
            break;
          }
          const counts = byMonth.get(month) ?? { total: 0, counted: 0, income: 0, spending: 0 };
          monthlyCounts.push({ month, ...counts });
        }

        const medianMonthlyCount = median(monthlyCounts.map((m) => m.counted));
        const sparseRecentMonths = monthlyCounts
          .slice(-6)
          .filter((m) => medianMonthlyCount > 0 && m.counted < medianMonthlyCount * 0.4)
          .map((m) => ({ month: m.month, countedTransactions: m.counted }));

        const accountCoverage = accounts.map((account) => ({
          account: account.name,
          category: account.category,
          subaccounts: account.subaccounts.map((sub) => ({
            name: sub.name,
            currency: sub.originalCurrency,
            latestTransactionDate: subaccountBalances[sub.id]?.lastTransactionDate
              ? formatUtcDay(subaccountBalances[sub.id].lastTransactionDate)
              : null,
          })),
        }));

        return {
          totalTransactions: bounds.total,
          earliestDate,
          latestDate,
          medianMonthlyCountedTransactions: round2(medianMonthlyCount),
          sparseRecentMonths,
          monthlyCounts,
          accountCoverage,
        };
      },
    }),

    getPeriodAnalytics: tool({
      description:
        'Get income, spending, net savings, savings rate, category breakdown, top merchants, and comparison vs. baseline for a specific month ("YYYY-MM") or year ("YYYY"). For yearly periods, also returns active month counts and per-active-month run rates for both the selected year and previous year so partial-year baselines are never misread.',
      inputSchema: z.object({
        period: z
          .string()
          .regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/)
          .describe('Period in "YYYY-MM" format for a month (01-12) or "YYYY" format for a year'),
      }),
      execute: async ({ period }) => {
        const parsed = parsePeriod(period);
        const isYear = parsed.unit === 'year';

        const [analytics, monthlyTotals] = await Promise.all([
          apiQueries.analytics.getAnalytics({ period }),
          isYear
            ? apiQueries.analytics.getTotals({
                from: getPeriodRange({
                  unit: 'year',
                  year: parsed.year - 1,
                  month: 0,
                }).start.toISOString(),
                to: getPeriodRange(parsed).end.toISOString(),
                bucket: 'month',
              })
            : Promise.resolve(null),
        ]);

        // Compute active months per category and overall for yearly periods
        const activeMonthsByYear = { current: new Set<string>(), previous: new Set<string>() };
        const catActiveMonths = new Map<string, { current: Set<string>; previous: Set<string> }>();
        if (monthlyTotals && isYear) {
          const curPrefix = `${parsed.year}-`;
          const prevPrefix = `${parsed.year - 1}-`;
          for (const row of monthlyTotals.totals) {
            if (row.side === 'excluded') {
              continue;
            }
            const target = row.bucket.startsWith(curPrefix)
              ? 'current'
              : row.bucket.startsWith(prevPrefix)
                ? 'previous'
                : null;
            if (!target) {
              continue;
            }
            activeMonthsByYear[target].add(row.bucket);
            if (row.side === 'spending') {
              const catKey = row.category?.id ?? 'uncategorized';
              const entry = catActiveMonths.get(catKey) ?? {
                current: new Set<string>(),
                previous: new Set<string>(),
              };
              entry[target].add(row.bucket);
              catActiveMonths.set(catKey, entry);
            }
          }
        }

        const income = analytics.totals.income.amount;
        const spending = analytics.totals.spending.amount;
        const previousIncome = analytics.totals.income.previousAmount;
        const previousSpending = analytics.totals.spending.previousAmount;
        const savingsRate = income > 0 ? round2(((income - spending) / income) * 100) : null;

        const curMonths = isYear ? activeMonthsByYear.current.size : 1;
        const prevMonths = isYear ? activeMonthsByYear.previous.size : 1;

        return {
          period,
          mainCurrency: analytics.mainCurrency,
          activeMonthsInPeriod: curMonths,
          activeMonthsInPreviousPeriod: prevMonths,
          income: round2(income),
          spending: round2(spending),
          net: round2(income - spending),
          savingsRatePercent: savingsRate,
          monthlyRunRate:
            isYear && curMonths > 0
              ? {
                  incomePerMonth: round2(income / curMonths),
                  spendingPerMonth: round2(spending / curMonths),
                  netPerMonth: round2((income - spending) / curMonths),
                }
              : undefined,
          comparison: {
            baseline: isYear ? 'previous year' : '12-month monthly average before this month',
            previousIncome: round2(previousIncome),
            previousSpending: round2(previousSpending),
            previousNet: round2(previousIncome - previousSpending),
            previousMonthlyRunRate:
              isYear && prevMonths > 0
                ? {
                    incomePerMonth: round2(previousIncome / prevMonths),
                    spendingPerMonth: round2(previousSpending / prevMonths),
                  }
                : undefined,
          },
          spendingByCategory: analytics.categories.spending.slice(0, 20).map((item) => {
            const key = item.category?.id ?? 'uncategorized';
            const months = catActiveMonths.get(key);
            const curCatMonths = months?.current.size ?? (item.amount ? 1 : 0);
            const prevCatMonths = months?.previous.size ?? (item.previousAmount ? 1 : 0);
            return {
              categoryId: item.category?.id ?? null,
              name: item.category?.name ?? 'Uncategorized',
              amount: round2(item.amount),
              previousAmount: round2(item.previousAmount),
              transactionCount: item.transactionCount,
              ...(isYear && {
                activeMonths: curCatMonths,
                previousActiveMonths: prevCatMonths,
                avgPerActiveMonth: curCatMonths > 0 ? round2(item.amount / curCatMonths) : 0,
                previousAvgPerActiveMonth:
                  prevCatMonths > 0 ? round2(item.previousAmount / prevCatMonths) : 0,
              }),
            };
          }),
          incomeByCategory: analytics.categories.income.slice(0, 10).map((item) => ({
            categoryId: item.category?.id ?? null,
            name: item.category?.name ?? 'Uncategorized',
            amount: round2(item.amount),
            previousAmount: round2(item.previousAmount),
            transactionCount: item.transactionCount,
          })),
          topSpendingMerchants: analytics.merchants.spending.slice(0, 15).map((item) => ({
            merchantId: item.merchant.id,
            name: item.merchant.name,
            category: item.category?.name ?? 'Uncategorized',
            amount: round2(item.amount),
            previousAmount: round2(item.previousAmount),
            transactionCount: item.transactionCount,
          })),
        };
      },
    }),

    getSpendingTrend: tool({
      description:
        'Get aggregated income and spending totals (excluding internal transfers, exchanges, and balance corrections) bucketed by month or year over any date range, plus top categories with active month counts. Ideal for multi-month, multi-year, or overall analysis.',
      inputSchema: z.object({
        fromDate: z.iso.date().describe('Start date in YYYY-MM-DD format (inclusive)'),
        toDate: z.iso.date().describe('End date in YYYY-MM-DD format (inclusive)'),
        bucket: z.enum(['month', 'year']).default('month'),
        categoryId: z.uuid().optional().describe('Optional category UUID to filter by'),
        merchantId: z.uuid().optional().describe('Optional merchant UUID to filter by'),
      }),
      execute: async ({ fromDate, toDate, bucket, categoryId, merchantId }) => {
        const { mainCurrency, totals } = await apiQueries.analytics.getTotals({
          from: `${fromDate}T00:00:00.000Z`,
          to: exclusiveEndIso(toDate),
          bucket,
          categoryId,
          merchantId,
        });

        const byCategory = new Map<
          string,
          { name: string; side: string; amount: number; count: number; buckets: Set<string> }
        >();

        for (const row of totals) {
          if (row.side === 'excluded') {
            continue;
          }

          const catKey = `${row.side}:${row.category?.id ?? 'uncategorized'}`;
          const catEntry = byCategory.get(catKey) ?? {
            name: row.category?.name ?? 'Uncategorized',
            side: row.side,
            amount: 0,
            count: 0,
            buckets: new Set<string>(),
          };
          catEntry.amount += row.side === 'income' ? row.amount : -row.amount;
          catEntry.count += row.transactionCount;
          catEntry.buckets.add(row.bucket);
          byCategory.set(catKey, catEntry);
        }

        const series = aggregateTotalsByBucket(totals).map(([period, values]) => ({
          period,
          income: round2(values.income),
          spending: round2(values.spending),
          net: round2(values.income - values.spending),
          savingsRatePercent:
            values.income > 0
              ? round2(((values.income - values.spending) / values.income) * 100)
              : null,
          transactionCount: values.count,
        }));

        const totalIncome = round2(series.reduce((sum, item) => sum + item.income, 0));
        const totalSpending = round2(series.reduce((sum, item) => sum + item.spending, 0));

        return {
          mainCurrency,
          fromDate,
          toDate,
          bucket,
          activeBuckets: series.length,
          totalIncome,
          totalSpending,
          totalNet: round2(totalIncome - totalSpending),
          overallSavingsRatePercent:
            totalIncome > 0 ? round2(((totalIncome - totalSpending) / totalIncome) * 100) : null,
          series,
          topSpendingCategories: [...byCategory.values()]
            .filter((item) => item.side === 'spending')
            .sort((a, b) => b.amount - a.amount)
            .slice(0, 15)
            .map((item) => ({
              name: item.name,
              amount: round2(item.amount),
              transactionCount: item.count,
              activeBuckets: item.buckets.size,
              avgPerActiveBucket:
                item.buckets.size > 0 ? round2(item.amount / item.buckets.size) : 0,
            })),
        };
      },
    }),

    getCategoryOrMerchantHistory: tool({
      description:
        'Get the month-by-month spending/income timeline for a specific category or merchant over the last 24+ months. Use this to verify when a recurring cost (like rent, salary, or a subscription) started, stopped, or genuinely changed price.',
      inputSchema: z.object({
        categoryId: z.uuid().optional().describe('Category UUID'),
        merchantId: z.uuid().optional().describe('Merchant UUID'),
        fromDate: z.iso
          .date()
          .optional()
          .describe('Start date YYYY-MM-DD (defaults to 24 months ago)'),
        toDate: z.iso.date().optional().describe('End date YYYY-MM-DD (defaults to today)'),
      }),
      execute: async ({ categoryId, merchantId, fromDate, toDate }) => {
        if (!categoryId && !merchantId) {
          return { error: 'Provide either categoryId or merchantId.' };
        }
        const defaultFrom = format(startOfMonth(subMonths(new Date(), 23)), 'yyyy-MM-dd');

        const { mainCurrency, totals } = await apiQueries.analytics.getTotals({
          from: `${fromDate ?? defaultFrom}T00:00:00.000Z`,
          to: exclusiveEndIso(toDate ?? formatUtcDay(new Date())),
          bucket: 'month',
          categoryId,
          merchantId,
        });

        const months = aggregateTotalsByBucket(totals).map(([month, v]) => ({
          month,
          spending: round2(v.spending),
          income: round2(v.income),
          transactionCount: v.count,
        }));

        return {
          mainCurrency,
          firstActiveMonth: months[0]?.month ?? null,
          lastActiveMonth: months.at(-1)?.month ?? null,
          activeMonthCount: months.length,
          months,
        };
      },
    }),

    findOutliersAndTransactions: tool({
      description:
        'Find statistical spending outliers (transactions >= 2.5x their category median) and list top or filtered transactions in a date range. Set uncategorizedOnly=true to find uncategorized transactions to clean up. Returns transaction IDs and merchant IDs so you can categorize or tag them.',
      inputSchema: z.object({
        fromDate: z.iso
          .date()
          .optional()
          .describe('Start date YYYY-MM-DD (defaults to 12 months ago)'),
        toDate: z.iso.date().optional().describe('End date YYYY-MM-DD (defaults to today)'),
        categoryId: z.uuid().optional().describe('Optional category UUID'),
        merchantId: z.uuid().optional().describe('Optional merchant UUID'),
        uncategorizedOnly: z
          .boolean()
          .optional()
          .describe('Only return uncategorized transactions that count in analytics'),
        side: z
          .enum(['spending', 'income', 'all'])
          .default('spending')
          .describe('Filter by spending, income, or all'),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      execute: async ({
        fromDate,
        toDate,
        categoryId,
        merchantId,
        uncategorizedOnly,
        side,
        limit,
      }) => {
        const defaultFrom = format(startOfMonth(subMonths(new Date(), 11)), 'yyyy-MM-dd');
        const { data } = await apiQueries.transactions.getTransactions({
          fromDate: `${fromDate ?? defaultFrom}T00:00:00.000Z`,
          toDate: toDate ? `${toDate}T23:59:59.999Z` : undefined,
          categoryId: uncategorizedOnly ? null : categoryId,
          merchantId,
          countedInAnalytics: true,
          includeMerchantCounts: false,
          pageSize: null,
        });

        const filtered = data.filter((tx) => {
          const txSide = getTransactionSide(tx);
          if (side === 'spending') {
            return txSide === 'spending';
          }
          if (side === 'income') {
            return txSide === 'income';
          }
          return txSide !== 'excluded';
        });

        const byCategoryAmounts = new Map<string, number[]>();
        for (const tx of filtered) {
          if (tx.amount.mainCurrencyValue >= 0) {
            continue;
          }
          const key = tx.category?.name ?? 'Uncategorized';
          const list = byCategoryAmounts.get(key) ?? [];
          list.push(Math.abs(tx.amount.mainCurrencyValue));
          byCategoryAmounts.set(key, list);
        }

        const categoryMedians = new Map<string, number>(
          [...byCategoryAmounts.entries()].map(([key, values]) => [key, median(values)]),
        );

        const formatTx = (tx: (typeof filtered)[number]) => ({
          id: tx.id,
          date: formatUtcDay(tx.startedDate),
          merchantId: tx.merchant?.id ?? null,
          merchant: tx.merchant?.name ?? tx.counterpartyName ?? tx.description,
          category: tx.category?.name ?? 'Uncategorized',
          ...(tx.trip && { trip: tx.trip.name }),
          amountMainCurrency: round2(tx.amount.mainCurrencyValue),
          ...(tx.originalCurrency !== tx.mainCurrency && {
            originalAmount: round2(tx.amount.originalValue),
            originalCurrency: tx.originalCurrency,
          }),
          type: tx.type,
        });

        const largest = [...filtered]
          .sort(
            (a, b) => Math.abs(b.amount.mainCurrencyValue) - Math.abs(a.amount.mainCurrencyValue),
          )
          .slice(0, limit)
          .map(formatTx);

        const outliers = filtered
          .filter((tx) => tx.amount.mainCurrencyValue < 0)
          .map((tx) => {
            const catName = tx.category?.name ?? 'Uncategorized';
            const catMedian = categoryMedians.get(catName) ?? 0;
            const absAmount = Math.abs(tx.amount.mainCurrencyValue);
            const ratio = catMedian > 0 ? absAmount / catMedian : 0;
            return { tx, catMedian, ratio, absAmount };
          })
          .filter((item) => item.catMedian > 0 && item.ratio >= 2.5)
          .sort((a, b) => b.absAmount - a.absAmount)
          .slice(0, 15)
          .map(({ tx, catMedian, ratio }) => ({
            ...formatTx(tx),
            categoryMedian: round2(catMedian),
            multipleOfMedian: round2(ratio),
          }));

        return {
          matchedTransactionCount: filtered.length,
          mainCurrency: filtered[0]?.mainCurrency ?? null,
          outliers,
          largestTransactions: largest,
        };
      },
    }),

    getAccountsAndNetWorth: tool({
      description:
        'Get current accounts and subaccounts balances, asset breakdown by account category, and monthly net worth history.',
      inputSchema: z.object({
        months: z
          .number()
          .int()
          .min(3)
          .max(120)
          .default(24)
          .describe('Number of recent months of net worth history to return'),
      }),
      execute: async ({ months }) => {
        const [accounts, history] = await Promise.all([
          apiQueries.accounts.getAccounts(),
          apiQueries.transactions.getTransactionHistory(),
        ]);

        const mainCurrency = accounts[0]?.mainCurrency ?? history[0]?.mainCurrency ?? 'eur';
        const totalNetWorth = round2(
          accounts.reduce((sum, account) => sum + account.totalBalance, 0),
        );

        const recentHistory = history.slice(-months).map((point) => ({
          month: formatUtcDay(point.date).slice(0, 7),
          totalBalance: round2(point.totalBalance),
        }));

        return {
          mainCurrency,
          totalNetWorth,
          accounts: accounts.map((account) => ({
            id: account.id,
            name: account.name,
            category: account.category,
            balanceMainCurrency: round2(account.totalBalance),
            subaccounts: account.subaccounts.map((sub) => ({
              name: sub.name,
              currency: sub.originalCurrency,
              ...(sub.originalCurrency !== mainCurrency && {
                originalBalance: round2(sub.balance.originalValue),
              }),
              balanceMainCurrency: round2(sub.balance.mainCurrencyValue),
            })),
          })),
          monthlyNetWorthHistory: recentHistory,
        };
      },
    }),

    getTrips: tool({
      description: 'Get all recorded trips with their dates, category, and total spending.',
      inputSchema: z.object({}),
      execute: async () => {
        const trips = await apiQueries.trips.getTrips();
        return {
          tripCount: trips.length,
          trips: trips.map((trip) => ({
            id: trip.id,
            name: trip.name,
            startDate: trip.startDate,
            endDate: trip.endDate,
            category: trip.category?.name ?? null,
            totalSpending: round2(Math.abs(trip.total)),
            transactionCount: trip.transactionCount,
          })),
        };
      },
    }),

    getInvestments: tool({
      description:
        'Get investment portfolio summary (value, holdings value, cash, net invested, total gain), open holdings, and last 12 months of dividends.',
      inputSchema: z.object({}),
      execute: async () => {
        const [summary, holdings, dividends] = await Promise.all([
          apiQueries.investments.getPortfolioSummary(),
          apiQueries.investments.getHoldings(),
          apiQueries.investments.getDividends(),
        ]);

        return {
          summary: summary
            ? {
                mainCurrency: summary.mainCurrency,
                totalValue: round2(summary.totalValue),
                holdingsValue: round2(summary.holdingsValue),
                cash: round2(summary.cash),
                netInvested: round2(summary.netInvested),
                totalGain: round2(summary.totalValue - summary.netInvested),
              }
            : null,
          holdings: holdings.slice(0, 30).map((holding) => ({
            name: holding.name,
            symbol: holding.symbol,
            kind: holding.kind,
            account: holding.accountName,
            currency: holding.currency,
            valueMainCurrency: round2(holding.value),
            unrealizedGainMainCurrency: round2(holding.unrealizedGain),
            yearGainMainCurrency: round2(holding.yearGain),
          })),
          dividendsLast12Months: {
            total: round2(dividends.total),
            bySecurity: dividends.bySecurity.slice(0, 10).map((item) => ({
              name: item.security?.name ?? 'Unknown',
              amount: round2(item.amount),
            })),
          },
        };
      },
    }),

    listCategoriesAndMerchants: tool({
      description:
        'List all categories and top merchants with their IDs so you can filter other tools by categoryId or merchantId.',
      inputSchema: z.object({
        merchantLimit: z.number().int().min(10).max(100).default(40),
      }),
      execute: async ({ merchantLimit }) => {
        const [categories, merchants] = await Promise.all([
          apiQueries.categories.getCategories(),
          apiQueries.merchants.getMerchants(),
        ]);

        return {
          categories: categories.map((cat) => ({
            id: cat.id,
            name: cat.name,
            kind: cat.kind,
          })),
          topMerchants: [...merchants]
            .sort((a, b) => Math.abs(b.yearTotal) - Math.abs(a.yearTotal))
            .slice(0, merchantLimit)
            .map((merchant) => ({
              id: merchant.id,
              name: merchant.name,
              category: merchant.category?.name ?? 'Uncategorized',
              yearTotal: round2(merchant.yearTotal),
              transactionCount: merchant.transactionCount,
            })),
        };
      },
    }),

    categorizeMerchants: tool({
      description:
        'Set or clear the category for one or more merchants (applies to all their past and future transactions without an individual override). Only call when the user explicitly asks or confirms.',
      inputSchema: z.object({
        merchantIds: z.array(z.uuid()).min(1).max(50).describe('Merchant UUIDs to categorize'),
        categoryId: z.uuid().nullable().describe('Target category UUID, or null to uncategorize'),
      }),
      execute: async ({ merchantIds, categoryId }) => {
        const result = await db.rls(async (tx) => {
          let categoryName: string | null = null;
          if (categoryId) {
            const cat = await findCategory(tx, categoryId);
            if (!cat) {
              return { error: 'Category not found.' };
            }
            categoryName = cat.name;
          }

          const updated = await setMerchantsCategoryInTx(tx, { merchantIds, categoryId });

          return {
            updatedCount: updated.length,
            merchants: updated.map((m) => m.name),
            category: categoryName ?? 'Uncategorized',
          };
        });

        if (!('error' in result)) {
          revalidatePath('/dashboard', 'layout');
        }
        return result;
      },
    }),

    categorizeTransactions: tool({
      description:
        'Set or clear the individual category override on specific transaction IDs. Prefer categorizeMerchants when all transactions from a merchant belong in the same category. Only call when the user explicitly asks or confirms.',
      inputSchema: z.object({
        transactionIds: z.array(z.uuid()).min(1).max(100).describe('Transaction UUIDs to update'),
        categoryId: z
          .uuid()
          .nullable()
          .describe('Target category UUID, or null to clear the transaction override'),
      }),
      execute: async ({ transactionIds, categoryId }) => {
        const result = await db.rls(async (tx) => {
          let categoryName: string | null = null;
          if (categoryId) {
            const cat = await findCategory(tx, categoryId);
            if (!cat) {
              return { error: 'Category not found.' };
            }
            categoryName = cat.name;
          }

          const updated = await setTransactionsCategoryInTx(tx, { transactionIds, categoryId });

          return {
            updatedCount: updated.length,
            category: categoryName ?? 'Cleared (inherits merchant category)',
          };
        });

        if (!('error' in result)) {
          revalidatePath('/dashboard', 'layout');
        }
        return result;
      },
    }),

    renameMerchant: tool({
      description:
        'Rename a merchant to a cleaner display name. If another merchant already has that name, merges them. Only call when the user explicitly asks or confirms.',
      inputSchema: z.object({
        merchantId: z.uuid().describe('Merchant UUID to rename'),
        name: z.string().trim().min(1).max(100).describe('New merchant display name'),
      }),
      execute: async ({ merchantId, name }) => {
        let result;
        try {
          result = await db.rls(async (tx) => {
            const { previousName, mergedInto } = await renameMerchantInTx(tx, userId, {
              merchantId,
              name,
            });
            return mergedInto
              ? { renamedFrom: previousName, mergedInto: mergedInto.name }
              : { renamedFrom: previousName, renamedTo: name };
          });
        } catch (error) {
          if (error instanceof NotFoundError) {
            return { error: 'Merchant not found.' };
          }
          throw error;
        }

        revalidatePath('/dashboard', 'layout');
        return result;
      },
    }),

    createCategory: tool({
      description:
        'Create a new spending, income, or excluded category. Only call when the user explicitly asks or confirms.',
      inputSchema: z.object({
        name: z.string().trim().min(1).max(50).describe('Category name'),
        kind: z.enum(['expense', 'income', 'excluded']).default('expense'),
      }),
      execute: async ({ name, kind }) => {
        let created;
        try {
          created = await db.rls(async (tx) => {
            const existing = await tx
              .select({
                id: schema.categories.id,
                name: schema.categories.name,
                color: schema.categories.color,
              })
              .from(schema.categories);
            const duplicate = existing.find(
              (item) => item.name.toLowerCase() === name.toLowerCase(),
            );
            if (duplicate) {
              return {
                error: `Category "${duplicate.name}" already exists.`,
                existingId: duplicate.id,
              };
            }

            return createCategoryInTx(tx, {
              name,
              kind,
              existingColors: existing.map((item) => item.color),
            });
          });
        } catch (error) {
          if (isUniqueConstraintError(error)) {
            return { error: `Category "${name}" already exists.` };
          }
          throw error;
        }

        if (!('error' in created)) {
          revalidatePath('/dashboard', 'layout');
        }
        return created;
      },
    }),

    assignTransactionsToTrip: tool({
      description:
        'Assign transactions to an existing trip, or remove them from their trip by passing tripId=null. Only call when the user explicitly asks or confirms.',
      inputSchema: z.object({
        transactionIds: z.array(z.uuid()).min(1).max(200).describe('Transaction UUIDs'),
        tripId: z.uuid().nullable().describe('Trip UUID, or null to remove from trip'),
      }),
      execute: async ({ transactionIds, tripId }) => {
        const result = await db.rls(async (tx) => {
          let tripName: string | null = null;
          if (tripId) {
            const [trip] = await tx
              .select({ id: schema.trips.id, name: schema.trips.name })
              .from(schema.trips)
              .where(eq(schema.trips.id, tripId));
            if (!trip) {
              return { error: 'Trip not found.' };
            }
            tripName = trip.name;
          }

          const updated = await setTransactionsTripInTx(tx, { transactionIds, tripId });

          return {
            updatedCount: updated.length,
            trip: tripName ?? 'Removed from trip',
          };
        });

        if (!('error' in result)) {
          revalidatePath('/dashboard', 'layout');
        }
        return result;
      },
    }),

    createTrip: tool({
      description:
        'Create a new trip and optionally assign transactions to it. Only call when the user explicitly asks or confirms.',
      inputSchema: z
        .object({
          name: z.string().trim().min(1).max(100).describe('Trip name, e.g. "Milano"'),
          startDate: z.iso.date().describe('Start date in YYYY-MM-DD format'),
          endDate: z.iso.date().describe('End date in YYYY-MM-DD format'),
          categoryId: z
            .uuid()
            .nullable()
            .optional()
            .describe('Optional expense category UUID (e.g. Travel)'),
          transactionIds: z
            .array(z.uuid())
            .max(200)
            .optional()
            .describe('Optional transaction UUIDs to assign to this trip'),
        })
        .refine((data) => data.endDate >= data.startDate, {
          message: 'End date must be on or after start date.',
          path: ['endDate'],
        }),
      execute: async ({ name, startDate, endDate, categoryId, transactionIds }) => {
        const result = await db.rls(async (tx) => {
          if (categoryId) {
            const [cat] = await tx
              .select({ kind: schema.categories.kind })
              .from(schema.categories)
              .where(eq(schema.categories.id, categoryId));
            if (cat?.kind !== 'expense') {
              return { error: 'Trip category must be an expense category.' };
            }
          }

          const trip = await createTripInTx(tx, {
            name,
            startDate,
            endDate,
            categoryId: categoryId ?? null,
            transactionIds,
          });
          return {
            id: trip.id,
            name: trip.name,
            startDate,
            endDate,
            assignedCount: trip.assignedCount,
          };
        });

        if (!('error' in result)) {
          revalidatePath('/dashboard', 'layout');
        }
        return result;
      },
    }),
  };
}
