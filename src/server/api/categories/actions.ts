'use server';

import { eq, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { returnValidationErrors } from 'next-safe-action';

import { authenticatedActionClient } from '@/lib/api';
import { deleteCategorySchema, saveCategorySchema } from '@/lib/validation/categories';
import { schema } from '@/server/db';
import { isUniqueConstraintError } from '@/server/db/errors';

import { createCategoryInTx } from '../mutations';

const c = schema.categories;

/**
 * Creates a category, or updates the one with the given ID.
 */
export const saveCategory = authenticatedActionClient
  .inputSchema(saveCategorySchema)
  .action(async ({ parsedInput: { id, name, kind }, ctx }) => {
    await ctx.db
      .rls(async (tx) => {
        if (id) {
          await tx.update(c).set({ name, kind }).where(eq(c.id, id));
          // Trips take only spending categories, so clear any trip pointing at this category
          if (kind !== 'expense') {
            await tx
              .update(schema.trips)
              .set({ categoryId: null })
              .where(eq(schema.trips.categoryId, id));
          }
          return;
        }

        await createCategoryInTx(tx, { name, kind });
      })
      .catch((error) => {
        if (isUniqueConstraintError(error)) {
          returnValidationErrors(saveCategorySchema, {
            name: { _errors: ['A category with this name already exists.'] },
          });
        }
        throw error;
      });

    revalidatePath('/dashboard', 'layout');
  });

/**
 * Deletes a category and moves its merchants, trips and transactions to another category.
 */
export const deleteCategory = authenticatedActionClient
  .inputSchema(deleteCategorySchema)
  .action(async ({ parsedInput: { id, replacementId }, ctx }) => {
    if (id === replacementId) {
      returnValidationErrors(deleteCategorySchema, {
        replacementId: { _errors: ['Choose another category.'] },
      });
    }

    await ctx.db.rls(async (tx) => {
      const [replacement] = await tx.select({ id: c.id }).from(c).where(eq(c.id, replacementId));
      if (!replacement) {
        returnValidationErrors(deleteCategorySchema, {
          replacementId: { _errors: ['Replacement category not found.'] },
        });
      }

      await tx
        .update(schema.merchants)
        .set({ categoryId: replacementId })
        .where(eq(schema.merchants.categoryId, id));
      await tx
        .update(schema.transactions)
        .set({ categoryId: replacementId })
        .where(eq(schema.transactions.categoryId, id));
      // Trips take only spending categories, else their transactions keep their merchants'
      await tx
        .update(schema.trips)
        .set({
          categoryId: sql`(select ${c.id} from ${c} where ${c.id} = ${replacementId} and ${c.kind} = 'expense')`,
        })
        .where(eq(schema.trips.categoryId, id));
      await tx.delete(c).where(eq(c.id, id));
    });

    revalidatePath('/dashboard', 'layout');
  });
