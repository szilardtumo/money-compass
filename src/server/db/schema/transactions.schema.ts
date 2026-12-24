import { and, eq, relations, sql } from 'drizzle-orm';
import {
  AnyPgColumn,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { authenticatedRole } from 'drizzle-orm/supabase';

import { accounts } from './accounts.schema';
import { categories } from './categories.schema';
import { merchants } from './merchants.schema';
import { subaccounts } from './subaccounts.schema';
import { trips } from './trips.schema';
import { numericCasted, authUid, authUidDefault } from './utils';

export const transactions = pgTable(
  'transactions',
  {
    id: uuid().notNull().defaultRandom().primaryKey(),
    externalRef: text(),
    amount: numericCasted().notNull(),
    startedDate: timestamp({ withTimezone: true }).notNull(),
    completedDate: timestamp({ withTimezone: true }).notNull(),
    description: text().default('').notNull(),
    type: text().notNull(),
    counterpartyName: text().default('').notNull(),
    dataSource: text({ enum: ['integration', 'manual'] })
      .default('manual')
      .notNull(),
    // The transaction as the bank sent it, for features that need more than the columns above
    bankData: jsonb(),
    // The other leg of an exchange between two subaccounts
    linkedTransactionId: uuid().references((): AnyPgColumn => transactions.id, {
      onDelete: 'set null',
    }),
    // The normalized merchant name (see getMerchantKey), null for types without a merchant. New
    // transactions join the merchant of the other transactions with the same key.
    merchantKey: text(),
    merchantId: uuid().references(() => merchants.id, { onDelete: 'set null' }),
    // The transaction's own category, which overrides the merchant's
    categoryId: uuid().references(() => categories.id, { onDelete: 'set null' }),
    tripId: uuid().references(() => trips.id, { onDelete: 'set null' }),
    subaccountId: uuid()
      .notNull()
      .references(() => subaccounts.id, { onDelete: 'cascade', onUpdate: 'cascade' }),
    userId: uuid().notNull().default(authUidDefault),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    sequence: integer('sequence').generatedAlwaysAsIdentity().notNull().unique(),
  },
  (table) => [
    index().on(table.userId, table.subaccountId, table.startedDate.desc(), table.sequence.desc()),
    index().on(table.userId, table.startedDate.desc(), table.sequence.desc()),
    index().on(table.linkedTransactionId),
    index().on(table.userId, table.merchantKey),
    index('transactions_user_id_unassigned_merchant_key_index')
      .on(table.userId, table.merchantKey)
      .where(sql`${table.merchantId} is null and ${table.merchantKey} is not null`),
    index().on(table.merchantId),
    index().on(table.categoryId),
    index().on(table.tripId),
    index('transactions_user_id_trip_id_index')
      .on(table.userId, table.tripId)
      .where(sql`${table.tripId} is not null`),
    // The sync skips known transactions with "on conflict do nothing". NULL references never conflict.
    uniqueIndex().on(table.subaccountId, table.externalRef),
    pgPolicy('transactions_allow_all_for_owner_policy', {
      as: 'permissive',
      for: 'all',
      to: authenticatedRole,
      using: eq(table.userId, authUid),
      withCheck: sql`${eq(table.userId, authUid)} AND EXISTS (SELECT 1 FROM ${subaccounts} JOIN ${accounts} ON ${eq(accounts.id, subaccounts.accountId)} WHERE ${and(eq(subaccounts.id, table.subaccountId), eq(accounts.userId, authUid))}) AND (${table.categoryId} IS NULL OR EXISTS (SELECT 1 FROM ${categories} WHERE ${categories.id} = ${table.categoryId} AND ${categories.userId} = ${authUid})) AND (${table.merchantId} IS NULL OR EXISTS (SELECT 1 FROM ${merchants} WHERE ${merchants.id} = ${table.merchantId} AND ${merchants.userId} = ${authUid})) AND (${table.tripId} IS NULL OR EXISTS (SELECT 1 FROM ${trips} WHERE ${trips.id} = ${table.tripId} AND ${trips.userId} = ${authUid}))`,
    }),
  ],
);

export const transactionsRelations = relations(transactions, ({ one }) => ({
  subaccount: one(subaccounts),
}));
