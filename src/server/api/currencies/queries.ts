import 'server-only';

import { addDays, subDays } from 'date-fns';
import { and, asc, gte, inArray, min } from 'drizzle-orm';
import { cacheLife, cacheTag } from 'next/cache';
import { cache } from 'react';

import { createApiContext, createApiQuery } from '@/lib/api';
import { fetchFxSeries } from '@/lib/market-data';
import { Currency, CurrencyMapper, RateHistory } from '@/lib/types/currencies.types';
import { createDayConverter } from '@/lib/utils/currencies';
import { formatUtcDay } from '@/lib/utils/formatters';
import { getAdminDb, schema } from '@/server/db';

import { getProfile } from '../profiles/queries';

/**
 * Returns all currencies from the database.
 *
 * @returns All currencies from the database.
 */
export const getCurrencies = createApiQuery<void, Currency[]>(async () => {
  'use cache';
  cacheTag('currencies');
  cacheLife('days');

  const db = await getAdminDb();

  return db.admin.query.currencies.findMany();
});

/**
 * Returns a mapper of currency exchange rates from the database.
 *
 * @param toCurrency The currency to map the exchange rates to.
 * @returns A mapper of currency exchange rates from the database.
 */
export const getCurrencyMapper = createApiQuery<string, CurrencyMapper>(
  async ({ input: toCurrency }) => {
    'use cache';
    cacheTag('currencies');
    cacheLife('days');

    const db = await getAdminDb();

    const rates = await db.admin.query.exchangeRates.findMany({
      where: (exchangeRates, { eq }) => eq(exchangeRates.to, toCurrency),
    });

    const mapper = rates.reduce<CurrencyMapper>(
      (acc, rate) => {
        acc[rate.from] = rate.rate;
        return acc;
      },
      { [toCurrency]: 1 },
    );

    return mapper;
  },
);

/**
 * Returns the main currency and its mapper.
 *
 * @returns The main currency and its mapper.
 */
export const getMainCurrencyWithMapper = createApiQuery<
  void,
  {
    mainCurrency: string;
    mapper: CurrencyMapper;
  }
>(async () => {
  const profile = await getProfile();
  const mainCurrencyMapper = await getCurrencyMapper(profile.mainCurrency);

  return { mainCurrency: profile.mainCurrency, mapper: mainCurrencyMapper };
});

const FX_INSERT_CHUNK = 2000;
const ECB_EARLIEST_DATE = '1999-01-04';

/**
 * Backfills missing USD-based historical rates from Frankfurter into Postgres.
 * Tries one batched call first and falls back per-currency only when multiple currencies are needed.
 * Returns whether any rows were inserted.
 */
async function backfillHistoricalFx(currencies: string[], from: string): Promise<boolean> {
  const nonUsd = currencies.filter((currency) => currency !== 'usd');
  if (!nonUsd.length) {
    return false;
  }

  let series: RateHistory = {};
  try {
    series = await fetchFxSeries('usd', nonUsd, new Date(from));
  } catch {
    if (nonUsd.length > 1) {
      const results = await Promise.allSettled(
        nonUsd.map((currency) => fetchFxSeries('usd', [currency], new Date(from))),
      );
      for (const result of results) {
        if (result.status !== 'fulfilled') {
          continue;
        }
        for (const [date, rates] of Object.entries(result.value)) {
          series[date] = { ...series[date], ...rates };
        }
      }
    }
  }

  const rows: { date: string; currency: string; rateToUsd: number }[] = [];
  for (const [date, rates] of Object.entries(series)) {
    for (const [currency, rateToUsd] of Object.entries(rates)) {
      if (Number.isFinite(rateToUsd) && rateToUsd > 0) {
        rows.push({ date, currency, rateToUsd });
      }
    }
  }
  if (!rows.length) {
    return false;
  }

  const { admin } = await getAdminDb();
  for (let start = 0; start < rows.length; start += FX_INSERT_CHUNK) {
    await admin
      .insert(schema.historicalExchangeRates)
      .values(rows.slice(start, start + FX_INSERT_CHUNK))
      .onConflictDoNothing();
  }
  return true;
}

/**
 * Returns daily historical rates from `base` to `quotes` since `from`, backed by Postgres
 * `historical_exchange_rates` with automatic backfill from Frankfurter for head/tail gaps.
 */
export async function fetchCachedFxSeries(
  base: string,
  quotes: string[],
  from: string,
): Promise<RateHistory> {
  'use cache: remote';
  cacheTag('currencies');

  const nonUsd = [...new Set([base, ...quotes])].filter((c) => c !== 'usd').toSorted();
  if (!nonUsd.length) {
    cacheLife('days');
    return {};
  }

  const clampedFrom = from < ECB_EARLIEST_DATE ? ECB_EARLIEST_DATE : from;
  const h = schema.historicalExchangeRates;
  const { admin } = await getAdminDb();

  const loadRows = () =>
    admin
      .select({ date: h.date, currency: h.currency, rateToUsd: h.rateToUsd })
      .from(h)
      .where(and(inArray(h.currency, nonUsd), gte(h.date, clampedFrom)))
      .orderBy(asc(h.date));

  let rows = await loadRows();

  const coverageThreshold = formatUtcDay(addDays(new Date(clampedFrom), 10));
  const today = formatUtcDay(new Date());
  const yesterday = formatUtcDay(subDays(new Date(), 1));
  const tailThreshold = formatUtcDay(subDays(new Date(), 5));
  const headCutoff = coverageThreshold < today ? coverageThreshold : yesterday;

  const getBounds = (items: typeof rows) => {
    const earliest = new Map<string, string>();
    const latest = new Map<string, string>();
    for (const row of items) {
      if (!earliest.has(row.currency)) {
        earliest.set(row.currency, row.date);
      }
      latest.set(row.currency, row.date);
    }
    return { earliest, latest };
  };

  let bounds = getBounds(rows);
  const headMissing = nonUsd.filter((currency) => {
    const earliest = bounds.earliest.get(currency);
    return !earliest || (clampedFrom <= tailThreshold && earliest > headCutoff);
  });
  const tailMissing = nonUsd.filter((currency) => {
    if (headMissing.includes(currency)) {
      return false;
    }
    const latest = bounds.latest.get(currency);
    return !!latest && latest < tailThreshold;
  });

  let inserted = false;
  try {
    if (headMissing.length) {
      inserted = (await backfillHistoricalFx(headMissing, clampedFrom)) || inserted;
    }
    if (tailMissing.length) {
      const oldestTail = tailMissing.map((c) => bounds.latest.get(c)!).toSorted()[0];
      inserted = (await backfillHistoricalFx(tailMissing, oldestTail)) || inserted;
    }
  } catch (error) {
    console.error('Failed to backfill historical exchange rates:', error);
  }

  if (inserted) {
    rows = await loadRows();
    bounds = getBounds(rows);
  }

  // Group stored rateToUsd rows by date, then compute quote/base ratios for createDayConverter
  const usdRatesByDate = new Map<string, Record<string, number>>();
  for (const row of rows) {
    const entry = usdRatesByDate.get(row.date) ?? {};
    entry[row.currency] = row.rateToUsd;
    usdRatesByDate.set(row.date, entry);
  }

  const series: RateHistory = {};
  for (const [date, usdRates] of usdRatesByDate) {
    const baseRate = base === 'usd' ? 1 : usdRates[base];
    if (!baseRate) {
      continue;
    }
    const dayRates: Record<string, number> = {};
    for (const quote of quotes) {
      const quoteRate = quote === 'usd' ? 1 : usdRates[quote];
      if (quoteRate) {
        dayRates[quote] = quoteRate / baseRate;
      }
    }
    if (Object.keys(dayRates).length) {
      series[date] = dayRates;
    }
  }

  // Only cache for 'days' when every requested non-USD currency has complete coverage;
  // partial/failed backfills retry after 'minutes'.
  const hasCompleteCoverage = nonUsd.every((currency) => {
    const earliest = bounds.earliest.get(currency);
    const latest = bounds.latest.get(currency);
    return (
      !!earliest &&
      !!latest &&
      (clampedFrom > tailThreshold || earliest <= headCutoff) &&
      latest >= tailThreshold
    );
  });

  if (hasCompleteCoverage) {
    cacheLife('days');
  } else {
    cacheLife('minutes');
  }
  return series;
}

/**
 * Returns the daily rates from the main currency to the other currencies of the subaccounts, from
 * the first transaction, or none when Frankfurter fails.
 */
export const getRateHistory = createApiQuery<void, RateHistory>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const [{ mainCurrency }, [[{ from }], subaccounts]] = await Promise.all([
    getMainCurrencyWithMapper(),
    db.rls((tx) =>
      Promise.all([
        tx.select({ from: min(schema.transactions.startedDate) }).from(schema.transactions),
        tx.selectDistinct({ currency: schema.subaccounts.currency }).from(schema.subaccounts),
      ]),
    ),
  ]);
  const quotes = subaccounts
    .map((subaccount) => subaccount.currency)
    .filter((currency) => currency !== mainCurrency)
    .toSorted();
  if (!from || !quotes.length) {
    return {};
  }

  // Start 7 days earlier so earliest transactions on a weekend/holiday still find a prior ECB rate
  return fetchCachedFxSeries(mainCurrency, quotes, formatUtcDay(subDays(from, 7)));
});

/**
 * Returns the main currency, its mapper of today's rates, and a converter at the rate of each day.
 */
export const getMainCurrencyWithConverter = cache(async () => {
  const [{ mainCurrency, mapper }, rates] = await Promise.all([
    getMainCurrencyWithMapper(),
    getRateHistory(),
  ]);
  return { mainCurrency, mapper, convert: createDayConverter(rates, mapper) };
});
