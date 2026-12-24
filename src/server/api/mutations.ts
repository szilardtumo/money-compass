import 'server-only';

import { eq, inArray } from 'drizzle-orm';

import { NotFoundError } from '@/lib/api/errors';
import { DbTx, schema } from '@/server/db';

import { pickCategoryColor } from './categories/joins';
import { findMerchantByName, lockMerchants, mergeMerchant } from './merchants/categorize';

const m = schema.merchants;
const c = schema.categories;

export async function setMerchantsCategoryInTx(
  tx: DbTx,
  {
    merchantIds,
    categoryId,
    transactionId,
  }: { merchantIds: string[]; categoryId: string | null; transactionId?: string },
) {
  const updated = await tx
    .update(m)
    .set({ categoryId, autoCheckedAt: new Date() })
    .where(inArray(m.id, merchantIds))
    .returning({ id: m.id, name: m.name });

  if (transactionId) {
    await tx
      .update(schema.transactions)
      .set({ categoryId: null })
      .where(eq(schema.transactions.id, transactionId));
  }

  return updated;
}

export async function setTransactionsCategoryInTx(
  tx: DbTx,
  { transactionIds, categoryId }: { transactionIds: string[]; categoryId: string | null },
) {
  return tx
    .update(schema.transactions)
    .set({ categoryId })
    .where(inArray(schema.transactions.id, transactionIds))
    .returning({ id: schema.transactions.id });
}

/**
 * Renames a merchant under a user-wide advisory lock. If another merchant already has the target
 * name (case-insensitively), merges the source merchant into it.
 */
export async function renameMerchantInTx(
  tx: DbTx,
  userId: string,
  { merchantId, name }: { merchantId: string; name: string },
) {
  await lockMerchants(tx, userId);
  const [merchant] = await tx
    .select({ id: m.id, name: m.name, categoryId: m.categoryId })
    .from(m)
    .where(eq(m.id, merchantId));
  if (!merchant) {
    throw new NotFoundError('merchant', merchantId);
  }

  const other = await findMerchantByName(tx, userId, name);
  if (other && other.id !== merchant.id) {
    await mergeMerchant(tx, merchant, other);
    // The user chose it, so the LLM leaves it alone
    await tx.update(m).set({ autoCheckedAt: new Date() }).where(eq(m.id, other.id));
    return {
      previousName: merchant.name,
      mergedInto: { id: other.id, name: other.name },
    };
  }

  await tx.update(m).set({ name, autoCheckedAt: new Date() }).where(eq(m.id, merchantId));
  return { previousName: merchant.name, mergedInto: null };
}

export async function createCategoryInTx(
  tx: DbTx,
  {
    name,
    kind,
    existingColors,
  }: { name: string; kind: (typeof c.$inferInsert)['kind']; existingColors?: string[] },
) {
  const colors =
    existingColors ?? (await tx.select({ color: c.color }).from(c)).map((item) => item.color);
  const color = pickCategoryColor(colors);
  const [row] = await tx
    .insert(c)
    .values({ name, kind, color })
    .returning({ id: c.id, name: c.name, kind: c.kind });
  return row;
}

export async function setTransactionsTripInTx(
  tx: DbTx,
  { transactionIds, tripId }: { transactionIds: string[]; tripId: string | null },
) {
  return tx
    .update(schema.transactions)
    .set({ tripId })
    .where(inArray(schema.transactions.id, transactionIds))
    .returning({ id: schema.transactions.id });
}

export async function createTripInTx(
  tx: DbTx,
  {
    name,
    startDate,
    endDate,
    categoryId,
    transactionIds,
  }: {
    name: string;
    startDate: string;
    endDate: string;
    categoryId: string | null;
    transactionIds?: string[];
  },
) {
  const [trip] = await tx
    .insert(schema.trips)
    .values({ name, startDate, endDate, categoryId })
    .returning({ id: schema.trips.id, name: schema.trips.name });

  const updated = transactionIds?.length
    ? await setTransactionsTripInTx(tx, { transactionIds, tripId: trip.id })
    : [];

  return { ...trip, assignedCount: updated.length };
}
