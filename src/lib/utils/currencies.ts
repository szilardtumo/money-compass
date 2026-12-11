import { MissingExchangeRateError } from '@/lib/api/errors';
import { CurrencyMapper, DayConverter, RateHistory } from '@/lib/types/currencies.types';

/** Converts an amount to the main currency, or throws when its rate is missing */
export function toMainCurrency(
  { amount, currency }: { amount: number; currency: string },
  mapper: CurrencyMapper,
) {
  const rate = mapper[currency];
  if (!rate) {
    throw new MissingExchangeRateError(currency);
  }
  return amount * rate;
}

/**
 * Converts amounts to the main currency at the rate of their day: the last one published on or
 * before it, as the ECB skips weekends and holidays. Today, days before the history and currencies
 * without one take today's rate.
 */
export function createDayConverter(
  rates: RateHistory,
  mapper: CurrencyMapper,
  today = new Date().toISOString().slice(0, 10),
): DayConverter {
  const days = Object.keys(rates).toSorted();
  return (value, date) => {
    const day = typeof date === 'string' ? date.slice(0, 10) : date.toISOString().slice(0, 10);
    let low = 0;
    let high = days.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (days[middle] <= day) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const rate = day < today ? rates[days[low - 1]]?.[value.currency] : undefined;
    return rate ? value.amount / rate : toMainCurrency(value, mapper);
  };
}
