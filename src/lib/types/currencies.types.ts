export interface Currency {
  id: string;
  name: string;
  country: string;
}

export interface CurrencyValue {
  originalValue: number;
  mainCurrencyValue: number;
}

export type CurrencyMapper = Record<string, number>;

/** The rates from the main currency by day, like { '2026-01-05': { usd: 1.16 } } */
export type RateHistory = Record<string, Record<string, number>>;

/** Converts an amount to the main currency at the rate of its day */
export type DayConverter = (
  value: { amount: number; currency: string },
  date: string | Date,
) => number;
