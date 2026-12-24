import 'server-only';

import { isPast, isToday } from 'date-fns';
import { and, eq, isNull, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { UserError } from '@/lib/api/errors';
import { IntegrationAccount } from '@/lib/types/integrations.types';
import { DbClient, DbTx, schema } from '@/server/db';

import { integrationProviders, ProviderEntry } from './providers';
import { updateSecurityPrices } from '../investments/prices';
import { revalueSubaccount } from '../investments/valuation';

/**
 * Inserts a correction, so the subaccount's balance ends at `target` once the `pending` amount of the
 * transactions about to be inserted is added. Inserted first, it sorts before the new transactions
 * of the same date. Inserts set the user explicitly, because the cron job has no user session.
 *
 * @returns The correction, or null when the balance already matches.
 */
export async function insertBalanceCorrection(
  tx: DbTx,
  params: {
    subaccountId: string;
    userId: string;
    target: number;
    pending: number;
    date: Date;
    description: string;
  },
) {
  const [current] = await tx
    .select({ balance: schema.balances.balance })
    .from(schema.balances)
    .where(eq(schema.balances.subaccountId, params.subaccountId));
  const amount = Number((params.target - (current?.balance ?? 0) - params.pending).toFixed(2));

  if (amount !== 0) {
    await tx.insert(schema.transactions).values({
      amount,
      startedDate: params.date,
      completedDate: params.date,
      description: params.description,
      type: 'correction',
      dataSource: 'integration',
      subaccountId: params.subaccountId,
      userId: params.userId,
    });
  }

  return amount || null;
}

/**
 * Links the two legs of each exchange between the user's subaccounts. The provider gives both legs
 * the same reference, and they can arrive in the syncs of different accounts, so every sync links
 * all unlinked legs.
 */
export async function linkTransactions(tx: DbTx, userId: string) {
  const other = alias(schema.transactions, 'other');

  await tx
    .update(schema.transactions)
    .set({ linkedTransactionId: other.id })
    .from(other)
    .where(
      and(
        eq(schema.transactions.userId, userId),
        isNull(schema.transactions.linkedTransactionId),
        eq(other.userId, userId),
        eq(other.externalRef, schema.transactions.externalRef),
        ne(other.subaccountId, schema.transactions.subaccountId),
      ),
    );
}

export function getTodaySyncCount(account: IntegrationAccount) {
  return account.lastSyncedAt && isToday(account.lastSyncedAt) ? account.syncCount : 0;
}

/**
 * Syncs a linked account through its integration's provider. Every sync that passes the checks is
 * logged, failed ones too. A provider error that means the access ended revokes the integration.
 *
 * @param transaction Runs the database writes, with RLS for a user or without it for the cron job.
 * @param sync Replaces the provider's sync, like with the writes of the files the user uploaded.
 */
export async function syncAccount(
  account: IntegrationAccount & {
    integration: Pick<
      typeof schema.integrations.$inferSelect,
      'provider' | 'revokedAt' | 'expiresAt' | 'credentials'
    >;
  },
  transaction: DbClient['rls'],
  trigger: 'manual' | 'cron',
  sync?: ProviderEntry['sync'],
) {
  const { subaccountId, linkedAt } = account;
  if (!subaccountId || !linkedAt) {
    throw new UserError('The bank account is not linked to a subaccount.');
  }
  if (account.integration.revokedAt || isPast(account.integration.expiresAt)) {
    throw new UserError('The access to the bank ended. Renew it to sync again.');
  }

  const provider = integrationProviders[account.integration.provider];
  const syncCount = getTodaySyncCount(account);
  if (syncCount >= provider.dailySyncLimit) {
    throw new UserError(
      `The bank account was already synced ${provider.dailySyncLimit} times today.`,
    );
  }

  const log = (tx: DbTx, values: Partial<typeof schema.integrationSyncLogs.$inferInsert>) =>
    tx
      .insert(schema.integrationSyncLogs)
      .values({ accountId: account.id, userId: account.userId, trigger, ...values });

  let accountMissing = false;
  try {
    const write = await (sync ?? provider.sync)({ ...account, subaccountId, linkedAt });
    const { importedCount } = await transaction(async (tx) => {
      // Waits for a concurrent sync of the account and re-reads its state so daily limits, links,
      // and syncCount stay consistent under concurrent clicks or cron overlaps.
      const [current] = await tx
        .select({
          subaccountId: schema.integrationAccounts.subaccountId,
          linkedAt: schema.integrationAccounts.linkedAt,
          lastSyncedAt: schema.integrationAccounts.lastSyncedAt,
          syncCount: schema.integrationAccounts.syncCount,
        })
        .from(schema.integrationAccounts)
        .where(eq(schema.integrationAccounts.id, account.id))
        .for('update');
      if (!current) {
        accountMissing = true;
        throw new UserError('The bank account was removed while syncing.');
      }
      if (current.subaccountId !== subaccountId || !current.linkedAt) {
        throw new UserError('The account link changed while syncing. Please try again.');
      }

      const currentSyncCount = getTodaySyncCount({ ...account, ...current });
      if (currentSyncCount >= provider.dailySyncLimit) {
        throw new UserError(
          `The bank account was already synced ${provider.dailySyncLimit} times today.`,
        );
      }

      const result = await write(tx);

      await tx
        .update(schema.integrationAccounts)
        .set({ lastSyncedAt: new Date(), syncCount: currentSyncCount + 1 })
        .where(eq(schema.integrationAccounts.id, account.id));
      await log(tx, result);
      return result;
    });

    // Manual syncs revalue immediately so holdings update without waiting for the morning
    // update-investments cron. Cron syncs leave prices & revaluation to that dedicated job.
    if (trigger === 'manual' && (importedCount || provider.isBroker)) {
      try {
        if (importedCount) {
          await updateSecurityPrices({ subaccountId });
        }
        await revalueSubaccount(subaccountId);
      } catch (error) {
        console.error('Failed to revalue after the sync:', error);
      }
    }
  } catch (error) {
    const revoked = provider.isRevokedError(error);
    if (!accountMissing) {
      const message = (error instanceof Error ? error.message : String(error))
        .replace(/([?&]t=)[^&\s]+/gi, '$1[redacted]')
        .slice(0, 500);
      await transaction(async (tx) => {
        await log(tx, { error: message });
        if (revoked) {
          await tx
            .update(schema.integrations)
            .set({ revokedAt: new Date() })
            .where(eq(schema.integrations.id, account.integrationId));
        }
      });
    }
    throw revoked ? new UserError('The access to the bank ended. Renew it to sync again.') : error;
  }
}
