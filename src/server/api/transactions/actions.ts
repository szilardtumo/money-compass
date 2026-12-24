'use server';

import { addDays, isBefore, max } from 'date-fns';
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
import { DbClient, schema } from '@/server/db';

import { assignMerchants } from '../merchants/categorize';
import { setTransactionsCategoryInTx } from '../mutations';

export const createTransaction = authenticatedActionClient
  .inputSchema(createTransactionSchema)
  .action(async ({ parsedInput: params, ctx }) => {
    const merchantKey = getMerchantKey(params);
    await ctx.db.rls(async (tx) => {
      await tx.insert(schema.transactions).values({
        type: params.type,
        amount: params.amount,
        subaccountId: params.subaccountId,
        startedDate: params.date,
        completedDate: params.date,
        description: params.description,
        merchantKey,
      });
      if (merchantKey) {
        await assignMerchants(tx, ctx.userId);
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

export const updateBalances = authenticatedActionClient
  .inputSchema(updateBalancesSchema)
  .action(async ({ parsedInput: { balances, description, date }, ctx }) => {
    const subaccountIds = Object.keys(balances);
    if (!subaccountIds.length) {
      return;
    }

    const now = new Date();

    await ctx.db.rls(async (tx) => {
      const currentRows = await tx
        .select({
          subaccountId: schema.balances.subaccountId,
          cash: schema.balances.balance,
          lastTransactionDate: schema.balances.lastTransactionDate,
        })
        .from(schema.balances)
        .where(inArray(schema.balances.subaccountId, subaccountIds));
      const balancesById = new Map(currentRows.map((row) => [row.subaccountId, row]));

      const candidateTransactions = Object.entries(balances)
        .map(([subaccountId, balance]) => ({
          subaccountId,
          amount: balance - (balancesById.get(subaccountId)?.cash ?? 0),
          lastTransactionDate: balancesById.get(subaccountId)?.lastTransactionDate,
        }))
        .filter((transaction) => transaction.amount !== 0);

      if (!candidateTransactions.length) {
        return;
      }

      const targetDate = date ?? now;
      // Cover the full 24h calendar day starting at client-midnight targetDate across any timezone
      const targetWindowEnd = addDays(targetDate, 1);
      if (
        candidateTransactions.some(
          (transaction) =>
            transaction.lastTransactionDate &&
            !isBefore(transaction.lastTransactionDate, targetWindowEnd),
        )
      ) {
        const latestDates = candidateTransactions.flatMap((transaction) =>
          transaction.lastTransactionDate ? [transaction.lastTransactionDate] : [],
        );
        const earliestDate = max(latestDates);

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

      await tx.insert(schema.transactions).values(
        candidateTransactions.map(({ subaccountId, amount, lastTransactionDate }) => {
          const startedDate =
            lastTransactionDate && isBefore(targetDate, lastTransactionDate)
              ? lastTransactionDate
              : targetDate;
          return {
            subaccountId,
            amount,
            type: 'correction' as const,
            description,
            startedDate,
            completedDate: startedDate,
          };
        }),
      );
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
      if (merchantKey && merchantKey !== transaction.merchantKey) {
        await assignMerchants(tx, ctx.userId);
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

async function _deleteTransactions(db: DbClient, transactionIds: string[]) {
  const traded = await db.rls(async (tx) => {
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
  if (traded.length) {
    after(() => Promise.all(traded.map(({ subaccountId }) => revalueSubaccount(subaccountId))));
  }
  revalidatePath('/dashboard', 'layout');
}

export const deleteTransactions = authenticatedActionClient
  .inputSchema(deleteTransactionsSchema)
  .action(async ({ parsedInput: { transactionIds }, ctx }) => {
    await _deleteTransactions(ctx.db, transactionIds);
  });

export const deleteTransaction = authenticatedActionClient
  .inputSchema(z.uuid())
  .action(async ({ parsedInput: transactionId, ctx }) => {
    await _deleteTransactions(ctx.db, [transactionId]);
  });

/**
 * Sets the transactions' own category, which overrides their merchant's. Null removes it.
 */
export const setTransactionCategory = authenticatedActionClient
  .inputSchema(setTransactionCategorySchema)
  .action(async ({ parsedInput, ctx }) => {
    await ctx.db.rls((tx) => setTransactionsCategoryInTx(tx, parsedInput));

    revalidatePath('/dashboard', 'layout');
  });
