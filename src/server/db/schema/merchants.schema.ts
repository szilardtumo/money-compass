import { eq, sql } from 'drizzle-orm';
import { index, pgPolicy, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { authenticatedRole } from 'drizzle-orm/supabase';

import { categories } from './categories.schema';
import { authUid, authUidDefault } from './utils';

export const merchants = pgTable(
  'merchants',
  {
    id: uuid().notNull().defaultRandom().primaryKey(),
    userId: uuid().notNull().default(authUidDefault),
    name: text().notNull(),
    categoryId: uuid().references(() => categories.id, { onDelete: 'set null' }),
    // Set once the LLM or the user handled the merchant. The LLM only looks at merchants without it.
    autoCheckedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Names that differ only in case belong to the same merchant
    uniqueIndex('merchants_user_id_lower_name_index').on(table.userId, sql`lower(${table.name})`),
    index().on(table.categoryId),
    index().on(table.userId, table.autoCheckedAt),
    pgPolicy('merchants_allow_all_for_owner_policy', {
      as: 'permissive',
      for: 'all',
      to: authenticatedRole,
      using: eq(table.userId, authUid),
      withCheck: sql`${eq(table.userId, authUid)} AND (${table.categoryId} IS NULL OR EXISTS (SELECT 1 FROM ${categories} WHERE ${categories.id} = ${table.categoryId} AND ${categories.userId} = ${authUid}))`,
    }),
  ],
);
