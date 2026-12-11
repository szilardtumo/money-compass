import 'server-only';

import { min } from 'drizzle-orm';
import { cacheLife, cacheTag } from 'next/cache';

import { createApiContext, createApiQuery } from '@/lib/api';
import { fetchFxSeries } from '@/lib/market-data';
import { Currency, CurrencyMapper, RateHistory } from '@/lib/types/currencies.types';
import { createDayConverter } from '@/lib/utils/currencies';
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

/** The daily rates from `base` since `from`, or none when Frankfurter fails */
export async function fetchCachedFxSeries(
  base: string,
  quotes: string[],
  from: string,
): Promise<RateHistory> {
  'use cache: remote';
  try {
    const series = await fetchFxSeries(base, quotes, new Date(from));
    cacheLife('days');
    return series;
  } catch (error) {
    console.error('Failed to fetch the historical exchange rates:', error);
    cacheLife('minutes');
    return {};
  }
}

/**
 * Returns the daily rates from the main currency to the other currencies of the subaccounts, from
 * the first transaction, or none when Frankfurter fails.
 */
export const getRateHistory = createApiQuery<void, RateHistory>(async () => {
  'use cache: private';
  const { db } = await createApiContext();
  const [{ mainCurrency }, [{ from }], subaccounts] = await Promise.all([
    getMainCurrencyWithMapper(),
    db.rls((tx) =>
      tx.select({ from: min(schema.transactions.startedDate) }).from(schema.transactions),
    ),
    db.rls((tx) =>
      tx.selectDistinct({ currency: schema.subaccounts.currency }).from(schema.subaccounts),
    ),
  ]);
  const quotes = subaccounts
    .map((subaccount) => subaccount.currency)
    .filter((currency) => currency !== mainCurrency)
    .toSorted();
  if (!from || !quotes.length) {
    return {};
  }

  return fetchCachedFxSeries(mainCurrency, quotes, from.toISOString().slice(0, 10));
});

/**
 * Returns the main currency, its mapper of today's rates, and a converter at the rate of each day.
 */
export async function getMainCurrencyWithConverter() {
  const [{ mainCurrency, mapper }, rates] = await Promise.all([
    getMainCurrencyWithMapper(),
    getRateHistory(),
  ]);
  return { mainCurrency, mapper, convert: createDayConverter(rates, mapper) };
}
