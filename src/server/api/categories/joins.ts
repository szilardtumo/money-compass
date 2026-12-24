import 'server-only';

import { eq, inArray, notInArray, sql } from 'drizzle-orm';
import { PgSelect } from 'drizzle-orm/pg-core';

import { AnalyticsSide } from '@/lib/types/analytics.types';
import { TYPES_WITHOUT_MERCHANT } from '@/lib/utils/merchants';
import { schema } from '@/server/db';

const t = schema.transactions;

/**
 * Left joins the merchant and trip of a transactions query and the transaction's category: its
 * own, else its trip's, else its merchant's. Exchanges, top-ups and corrections don't take their
 * trip's, so they stay out of analytics.
 */
export function joinCategory<T extends PgSelect>(query: T) {
  return query
    .leftJoin(schema.merchants, eq(schema.merchants.id, t.merchantId))
    .leftJoin(schema.trips, eq(schema.trips.id, t.tripId))
    .leftJoin(
      schema.categories,
      eq(
        schema.categories.id,
        sql`coalesce(${t.categoryId}, case when ${notInArray(t.type, TYPES_WITHOUT_MERCHANT)} then ${schema.trips.categoryId} end, ${schema.merchants.categoryId})`,
      ),
    );
}

/** The UTC day of a transaction, like "YYYY-MM-DD" */
export const transactionDay = sql<string>`to_char(${t.startedDate} at time zone 'UTC', 'YYYY-MM-DD')`;

/** The UTC month of a transaction, like "YYYY-MM" */
export const transactionMonth = sql<string>`to_char(date_trunc('month', ${t.startedDate} at time zone 'UTC'), 'YYYY-MM')`;

/**
 * Where a transaction of a joinCategory query counts in analytics. Uncategorized ones count by
 * their direction, except refunds, which lower the spending.
 */
export const analyticsSide = sql<AnalyticsSide | 'excluded'>`case
  when coalesce(${schema.categories.kind} = 'excluded', ${inArray(t.type, TYPES_WITHOUT_MERCHANT)}) then 'excluded'
  when ${schema.categories.kind} = 'income' or (${schema.categories.kind} is null and ${t.amount} > 0 and ${t.type} <> 'refund') then 'income'
  else 'spending' end`;

export const categoryColumns = {
  id: schema.categories.id,
  name: schema.categories.name,
  kind: schema.categories.kind,
  icon: schema.categories.icon,
  color: schema.categories.color,
};

const CATEGORY_COLORS = [
  '#06b6d4',
  '#10b981',
  '#f472b6',
  '#fb923c',
  '#a3e635',
  '#818cf8',
  '#facc15',
  '#2dd4bf',
];

/** Picks the first unused palette color, cycling evenly once all colors are taken. */
export function pickCategoryColor(existingColors: string[]) {
  const used = new Set(existingColors);
  return (
    CATEGORY_COLORS.find((color) => !used.has(color)) ??
    CATEGORY_COLORS[existingColors.length % CATEGORY_COLORS.length]
  );
}
