'use server';

import { and, eq, inArray, sql } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { returnValidationErrors } from 'next-safe-action';
import { z } from 'zod';

import { authenticatedActionClient } from '@/lib/api';
import { UserError } from '@/lib/api/errors';
import { createAccountSchema, updateAccountSchema } from '@/lib/validation/accounts';
import { DbTx, schema } from '@/server/db';

interface CreateSubaccountParams {
  accountId: string;
  name: string;
  currency: string;
}

/**
 * Creates new subaccounts
 *
 * @internal
 *
 * @param params A list of parameters to create the subaccounts.
 * @param tx The database transaction to use.
 * @returns
 */
async function _createSubaccounts(params: CreateSubaccountParams[], tx: DbTx): Promise<void> {
  if (!params.length) {
    return;
  }

  await tx.insert(schema.subaccounts).values(
    params.map((item) => ({
      accountId: item.accountId,
      name: item.name,
      currency: item.currency,
    })),
  );

  return;
}

/**
 * Deletes subaccounts with the specified ids belonging to the given account
 *
 * @internal
 * @param accountId The owning account id
 * @param subaccountIds A list of subaccount ids
 * @param tx The database transaction to use.
 */
async function _deleteSubaccounts(
  accountId: string,
  subaccountIds: string[],
  tx: DbTx,
): Promise<void> {
  if (!subaccountIds.length) {
    return;
  }

  await tx
    .delete(schema.subaccounts)
    .where(
      and(
        eq(schema.subaccounts.accountId, accountId),
        inArray(schema.subaccounts.id, subaccountIds),
      ),
    );
}

interface UpdateSubaccountParams {
  id: string;
  name?: string;
  currency?: string;
}

async function _updateSubaccounts(
  accountId: string,
  params: UpdateSubaccountParams[],
  tx: DbTx,
): Promise<void> {
  if (!params.length) {
    return;
  }

  const dbSubaccounts = await tx
    .select()
    .from(schema.subaccounts)
    .where(
      and(
        eq(schema.subaccounts.accountId, accountId),
        inArray(
          schema.subaccounts.id,
          params.map((subaccount) => subaccount.id),
        ),
      ),
    );

  const currencyChangeSubaccounts = params.flatMap((subaccount) => {
    const prevSubaccount = dbSubaccounts.find((item) => item.id === subaccount.id);
    return prevSubaccount && subaccount.currency && subaccount.currency !== prevSubaccount.currency
      ? [{ id: subaccount.id, from: prevSubaccount.currency, to: subaccount.currency }]
      : [];
  });

  await Promise.all([
    // Update existing subaccounts
    ...params.map((subaccount) =>
      tx
        .update(schema.subaccounts)
        .set({ name: subaccount.name, currency: subaccount.currency })
        .where(
          and(
            eq(schema.subaccounts.id, subaccount.id),
            eq(schema.subaccounts.accountId, accountId),
          ),
        ),
    ),
    // Update transactions where the subaccount's currency changed
    ...currencyChangeSubaccounts.map(async ({ id, from, to }) => {
      const [rateRow] = await tx
        .select({ rate: schema.exchangeRates.rate })
        .from(schema.exchangeRates)
        .where(and(eq(schema.exchangeRates.to, to), eq(schema.exchangeRates.from, from)))
        .execute();

      if (!rateRow) {
        throw new UserError(
          `Missing exchange rate from ${from.toUpperCase()} to ${to.toUpperCase()}.`,
        );
      }

      await tx
        .update(schema.transactions)
        .set({
          amount: sql`${schema.transactions.amount} * ${rateRow.rate}`,
        })
        .where(eq(schema.transactions.subaccountId, id));
    }),
  ]);
}

/**
 * Creates a new account with subaccounts.
 */
export const createAccount = authenticatedActionClient
  .inputSchema(createAccountSchema)
  .action(async ({ parsedInput, ctx }) => {
    await ctx.db.rls(async (tx) => {
      const [{ id }] = await tx
        .insert(schema.accounts)
        .values({ name: parsedInput.name, category: parsedInput.category })
        .returning({ id: schema.accounts.id });

      if (parsedInput.subaccounts?.length) {
        await _createSubaccounts(
          parsedInput.subaccounts.map((subaccount) => ({
            accountId: id,
            name: subaccount.name,
            currency: subaccount.originalCurrency,
          })),
          tx,
        );
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

export const updateAccount = authenticatedActionClient
  .inputSchema(updateAccountSchema)
  .action(async ({ parsedInput, ctx }) => {
    const subaccountsToDelete =
      parsedInput.subaccounts?.filter(
        (
          subaccount,
        ): subaccount is { name: string; originalCurrency: string; id: string; delete: true } =>
          'id' in subaccount && 'delete' in subaccount && subaccount.delete === true,
      ) ?? [];

    const newSubaccounts =
      parsedInput.subaccounts?.filter(
        (subaccount): subaccount is { name: string; originalCurrency: string } =>
          !('id' in subaccount),
      ) ?? [];

    const existingSubaccounts =
      parsedInput.subaccounts?.filter(
        (subaccount): subaccount is { id: string; name: string; originalCurrency: string } =>
          'id' in subaccount && !subaccount.delete,
      ) ?? [];

    await ctx.db.rls(async (tx) => {
      const [updated] = await tx
        .update(schema.accounts)
        .set({
          name: parsedInput.name,
          category: parsedInput.category,
        })
        .where(eq(schema.accounts.id, parsedInput.id))
        .returning({ id: schema.accounts.id });

      if (!updated) {
        returnValidationErrors(updateAccountSchema, {
          _errors: ['Account not found'],
        });
      }

      if (parsedInput.subaccounts && parsedInput.subaccounts.length) {
        await Promise.all([
          _deleteSubaccounts(
            parsedInput.id,
            subaccountsToDelete.map((subaccount) => subaccount.id),
            tx,
          ),
          _createSubaccounts(
            newSubaccounts.map((subaccount) => ({
              accountId: parsedInput.id,
              name: subaccount.name,
              currency: subaccount.originalCurrency,
            })),
            tx,
          ),
          _updateSubaccounts(
            parsedInput.id,
            existingSubaccounts.map((subaccount) => ({
              id: subaccount.id,
              name: subaccount.name,
              currency: subaccount.originalCurrency,
            })),
            tx,
          ),
        ]);
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

export const deleteAccount = authenticatedActionClient
  .inputSchema(z.object({ accountId: z.uuid() }))
  .action(async ({ parsedInput, ctx }) => {
    await ctx.db.rls((tx) =>
      tx.delete(schema.accounts).where(eq(schema.accounts.id, parsedInput.accountId)),
    );

    revalidatePath('/dashboard', 'layout');
  });
