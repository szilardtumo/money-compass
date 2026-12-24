import 'server-only';

import { max, min, startOfDay, subDays } from 'date-fns';
import { and, eq, gte, inArray, lt, notInArray, or, sql, sum } from 'drizzle-orm';

import * as enableBanking from '@/lib/enable-banking';
import { getMerchantKey } from '@/lib/utils/merchants';
import { assignMerchants } from '@/server/api/merchants/categorize';
import { schema } from '@/server/db';

import type { ProviderEntry } from '../providers';
import { insertBalanceCorrection, linkTransactions } from '../sync';

export const enableBankingProvider = {
  isBroker: false,
  supportsCronSync: true,
  // PSD2 lets banks refuse more than 4 requests a day made without the user, and a sync makes 2
  dailySyncLimit: 2,
  expiryWarningDays: 7,
  onDelete: enableBanking.deleteSession,
  isRevokedError: (error) =>
    error instanceof enableBanking.EnableBankingError &&
    ['EXPIRED_SESSION', 'CLOSED_SESSION', 'REVOKED_SESSION', 'SESSION_DOES_NOT_EXIST'].includes(
      error.code ?? '',
    ),

  /**
   * Imports the new booked and pending transactions of a linked bank account. Pending transactions
   * get the bank's latest data on each sync, and are deleted once the bank stops returning them. If
   * the balance would still differ from the bank's, a correction transaction goes before the new
   * transactions, so the running balance ends at the bank's balance. Inserts set the user
   * explicitly, because the cron job has no user session.
   */
  sync: async (account) => {
    const { subaccountId } = account;

    // Banks can book a transaction days later with an earlier date, so syncs overlap by 5 days.
    // They never go before the link date: the first correction already covers that period.
    const dateFrom = startOfDay(
      max([account.linkedAt, subDays(account.lastSyncedAt ?? account.linkedAt, 5)]),
    );
    const [bankBalance, rawBankTransactions] = await Promise.all([
      enableBanking.getBalance(account.externalId),
      enableBanking.getTransactions(account.externalId, dateFrom),
    ]);
    // Deduplicate by externalRef (preferring booked over pending if a bank sends both in one page)
    // so pending balance math matches what ON CONFLICT DO NOTHING inserts.
    const dedupedByRef = new Map<string, (typeof rawBankTransactions)[number]>();
    for (const item of rawBankTransactions) {
      const existing = dedupedByRef.get(item.externalRef);
      if (!existing || (existing.isPending && !item.isPending)) {
        dedupedByRef.set(item.externalRef, item);
      }
    }
    const bankTransactions = [...dedupedByRef.values()];

    return async (tx) => {
      const refs = bankTransactions.map((item) => item.externalRef);
      const isPending = sql<boolean>`${schema.transactions.bankData}->>'status' = 'PDNG'`;
      const stalePendingCutoff = subDays(new Date(), 14);

      // Delete pending rows that the bank no longer returns (reverted, booked under another ref,
      // or stale >14d auths). Never delete an active hold still present in `refs`.
      await tx
        .delete(schema.transactions)
        .where(
          and(
            eq(schema.transactions.subaccountId, subaccountId),
            isPending,
            refs.length ? notInArray(schema.transactions.externalRef, refs) : undefined,
            or(
              gte(schema.transactions.startedDate, dateFrom),
              lt(schema.transactions.startedDate, stalePendingCutoff),
            ),
          ),
        );

      const known = refs.length
        ? await tx
            .select({
              id: schema.transactions.id,
              externalRef: schema.transactions.externalRef,
              amount: schema.transactions.amount,
              isPending,
            })
            .from(schema.transactions)
            .where(
              and(
                eq(schema.transactions.subaccountId, subaccountId),
                inArray(schema.transactions.externalRef, refs),
              ),
            )
        : [];
      const knownByRef = new Map(known.map((row) => [row.externalRef, row]));
      const imported = bankTransactions.filter((item) => !knownByRef.has(item.externalRef));
      // Known pending transactions take the bank's latest data, like the final amount once booked
      const updated = bankTransactions.flatMap((item) => {
        const row = knownByRef.get(item.externalRef);
        return row?.isPending ? [{ ...item, id: row.id, change: item.amount - row.amount }] : [];
      });

      // Booked balances exclude PDNG rows while the balances view sums all rows. Add the post-sync
      // PDNG total to a booked balance so pending transactions don't trigger ±X balance corrections.
      let targetBalance = bankBalance.amount;
      if (!bankBalance.includesPending) {
        const [untouchedPending] = await tx
          .select({
            total: sql<number>`coalesce(${sum(schema.transactions.amount)}, 0)`.mapWith(Number),
          })
          .from(schema.transactions)
          .where(
            and(
              eq(schema.transactions.subaccountId, subaccountId),
              isPending,
              refs.length ? notInArray(schema.transactions.externalRef, refs) : undefined,
            ),
          );
        const importedPending = imported
          .filter((item) => item.isPending)
          .reduce((total, item) => total + item.amount, 0);
        const updatedPending = updated
          .filter((item) => item.isPending)
          .reduce((total, item) => total + item.amount, 0);
        targetBalance += (untouchedPending?.total ?? 0) + importedPending + updatedPending;
      }

      const correctionAmount = await insertBalanceCorrection(tx, {
        subaccountId,
        userId: account.userId,
        target: targetBalance,
        pending:
          imported.reduce((sum, item) => sum + item.amount, 0) +
          updated.reduce((sum, item) => sum + item.change, 0),
        date: imported.length ? min(imported.map((item) => item.date)) : new Date(),
        description: 'Balance correction from bank sync',
      });

      if (imported.length) {
        await tx
          .insert(schema.transactions)
          .values(
            imported.map((item) => ({
              externalRef: item.externalRef,
              amount: item.amount,
              startedDate: item.date,
              completedDate: item.completedDate,
              description: item.description,
              counterpartyName: item.counterpartyName,
              type: item.type,
              merchantKey: getMerchantKey(item),
              bankData: item.bankData,
              dataSource: 'integration' as const,
              subaccountId,
              userId: account.userId,
            })),
          )
          .onConflictDoNothing();
      }

      await Promise.all(
        updated.map((item) =>
          tx
            .update(schema.transactions)
            .set({
              amount: item.amount,
              completedDate: item.completedDate,
              type: item.type,
              bankData: item.bankData,
            })
            .where(eq(schema.transactions.id, item.id)),
        ),
      );

      await linkTransactions(tx, account.userId);
      await assignMerchants(tx, account.userId);

      return { importedCount: imported.length, correctionAmount };
    };
  },
} satisfies ProviderEntry;
