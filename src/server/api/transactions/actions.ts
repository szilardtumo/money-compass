'use server';

import { isBefore, max } from 'date-fns';
import { eq, inArray } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { returnValidationErrors } from 'next-safe-action';
import { z } from 'zod';

import { authenticatedActionClient } from '@/lib/api';
import { UserError } from '@/lib/api/errors';
import { formatDate } from '@/lib/utils/formatters';
import { TYPES_WITHOUT_MERCHANT, getMerchantKey } from '@/lib/utils/merchants';
import { setTransactionCategorySchema } from '@/lib/validation/categories';
import {
  createTransactionSchema,
  deleteTransactionsSchema,
  updateBalancesSchema,
  updateTransactionSchema,
} from '@/lib/validation/transactions';
import { revalueSubaccount } from '@/server/api/investments/valuation';
import { apiQueries } from '@/server/api/queries';
import { schema } from '@/server/db';

import { assignMerchants } from '../merchants/categorize';

export const createTransaction = authenticatedActionClient
  .inputSchema(createTransactionSchema)
  .action(async ({ parsedInput: params, ctx }) => {
    await ctx.db.rls(async (tx) => {
      await tx.insert(schema.transactions).values({
        type: params.type,
        amount: params.amount,
        subaccountId: params.subaccountId,
        startedDate: params.date,
        completedDate: params.date,
        description: params.description,
        merchantKey: getMerchantKey(params),
      });
      await assignMerchants(tx, ctx.userId);
    });

    revalidatePath('/dashboard', 'layout');
  });

export const updateBalances = authenticatedActionClient
  .inputSchema(updateBalancesSchema)
  .action(async ({ parsedInput: { balances, description, date }, ctx }) => {
    const subaccountBalances = await apiQueries.accounts.getSubaccountBalances();
    const now = new Date();

    // Create the transactions for each subaccount
    const newTransactions = Object.entries(balances)
      .map(([subaccountId, balance]) => ({
        subaccountId,
        amount: balance - (subaccountBalances[subaccountId]?.cash ?? 0),
        type: 'correction' as const,
        description,
        startedDate: date ?? now,
        completedDate: date ?? now,
      }))
      // Filter out transactions for subaccounts with no changes
      .filter((transaction) => transaction.amount !== 0);

    // Check if any transaction date is before the latest transaction date for the subaccount
    if (
      newTransactions.some(
        (transaction) =>
          subaccountBalances[transaction.subaccountId]?.lastTransactionDate &&
          isBefore(
            transaction.startedDate,
            subaccountBalances[transaction.subaccountId].lastTransactionDate,
          ),
      )
    ) {
      const earliestDate = max(
        newTransactions.map(
          (transaction) => subaccountBalances[transaction.subaccountId]?.lastTransactionDate,
        ),
      );

      returnValidationErrors(updateBalancesSchema, {
        date: {
          _errors: [
            `The transaction date can't be before the latest already existing ` +
              `transaction from the updated subaccounts. Earliest possible date is: ` +
              `${formatDate(earliestDate)}`,
          ],
        },
      });
    }

    await ctx.db.rls(async (tx) => {
      if (newTransactions.length > 0) {
        await tx.insert(schema.transactions).values(newTransactions);
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

export const updateTransaction = authenticatedActionClient
  .inputSchema(updateTransactionSchema)
  .action(async ({ parsedInput: params, ctx }) => {
    await ctx.db.rls(async (tx) => {
      const [row] = await tx
        .select()
        .from(schema.transactions)
        .leftJoin(
          schema.investmentTrades,
          eq(schema.investmentTrades.transactionId, schema.transactions.id),
        )
        .where(eq(schema.transactions.id, params.id));
      if (!row) {
        returnValidationErrors(updateTransactionSchema, {
          id: { _errors: ['Transaction not found.'] },
        });
      }
      const { transactions: transaction, investment_trades: trade } = row;

      // The holdings are calculated from the trade, so it must stay as the broker reported it
      if (
        trade &&
        (params.amount !== transaction.amount ||
          params.type !== transaction.type ||
          params.date.getTime() !== transaction.startedDate.getTime())
      ) {
        throw new UserError(
          "The amount, type and date of a trade can't be changed. Edit the description only.",
        );
      }

      // A synced transaction keeps the merchant of the bank's text, which an earlier edit may have
      // overwritten, and loses it when its new type has none
      const merchantKey =
        transaction.dataSource === 'manual'
          ? getMerchantKey(params)
          : TYPES_WITHOUT_MERCHANT.includes(params.type)
            ? null
            : (transaction.merchantKey ?? getMerchantKey({ ...transaction, type: params.type }));

      await tx
        .update(schema.transactions)
        .set({
          type: params.type,
          amount: params.amount,
          description: params.description,
          startedDate: params.date,
          completedDate: params.date,
          merchantKey,
          // A new key gets its merchant from assignMerchants
          ...(merchantKey !== transaction.merchantKey && { merchantId: null }),
        })
        .where(eq(schema.transactions.id, params.id));
      await assignMerchants(tx, ctx.userId);
    });

    revalidatePath('/dashboard', 'layout');
  });

export const deleteTransactions = authenticatedActionClient
  .inputSchema(deleteTransactionsSchema)
  .action(async ({ parsedInput: { transactionIds }, ctx }) => {
    const traded = await ctx.db.rls(async (tx) => {
      const rows = await tx
        .selectDistinct({ subaccountId: schema.transactions.subaccountId })
        .from(schema.transactions)
        .innerJoin(
          schema.investmentTrades,
          eq(schema.investmentTrades.transactionId, schema.transactions.id),
        )
        .where(inArray(schema.transactions.id, transactionIds));
      await tx.delete(schema.transactions).where(inArray(schema.transactions.id, transactionIds));
      return rows;
    });

    // The valuations come from the trades
    after(() => Promise.all(traded.map(({ subaccountId }) => revalueSubaccount(subaccountId))));
    revalidatePath('/dashboard', 'layout');
  });

export const deleteTransaction = authenticatedActionClient
  .inputSchema(z.uuid())
  .action(async ({ parsedInput: transactionId }) => {
    await deleteTransactions({ transactionIds: [transactionId] });
  });

/**
 * Sets the transactions' own category, which overrides their merchant's. Null removes it.
 */
export const setTransactionCategory = authenticatedActionClient
  .inputSchema(setTransactionCategorySchema)
  .action(async ({ parsedInput: { transactionIds, categoryId }, ctx }) => {
    await ctx.db.rls((tx) =>
      tx
        .update(schema.transactions)
        .set({ categoryId })
        .where(inArray(schema.transactions.id, transactionIds)),
    );

    revalidatePath('/dashboard', 'layout');
  });
