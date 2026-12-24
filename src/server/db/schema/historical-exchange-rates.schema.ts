import { sql } from 'drizzle-orm';
import { date, index, pgPolicy, pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { authenticatedRole } from 'drizzle-orm/supabase';

import { currencies } from './currencies.schema';
import { numericCasted } from './utils';

// Daily USD-based historical exchange rates shared by all users, written only by the admin client.
// Storing 1 USD = rateToUsd units of `currency` keeps storage O(currencies) per day and supports
// any pair via rate(from -> to) = rateToUsd[to] / rateToUsd[from].
export const historicalExchangeRates = pgTable(
  'historical_exchange_rates',
  {
    date: date({ mode: 'string' }).notNull(),
    currency: text()
      .notNull()
      .references(() => currencies.id, { onUpdate: 'cascade', onDelete: 'cascade' }),
    rateToUsd: numericCasted().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.date, table.currency] }),
    index().on(table.currency, table.date.desc()),
    pgPolicy('historical_exchange_rates_allow_select_for_all_policy', {
      as: 'permissive',
      for: 'select',
      to: authenticatedRole,
      using: sql`true`,
    }),
  ],
);
