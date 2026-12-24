import 'server-only';

import { and, eq } from 'drizzle-orm';

import { UserError } from '@/lib/api/errors';
import { KincstarAccount } from '@/lib/kincstar-export';
import { formatUtcDay } from '@/lib/utils/formatters';
import { type DbTx, schema } from '@/server/db';

import {
  getSecurityKey,
  importBrokerEntries,
  insertPriceMarks,
  reconcilePositions,
  upsertSecurities,
} from './broker';
import type { LinkedIntegrationAccount, ProviderEntry } from '../providers';

/**
 * Returns the writes that import an account of WebKincstár's exports: the Történet rows the
 * subaccount doesn't have yet, a correction that sets the cash to the Portfólió's, and the
 * Portfólió's prices as the day's marks. The positions are compared with the Portfólió's.
 */
export async function importKincstarAccount(
  account: LinkedIntegrationAccount,
  data: KincstarAccount,
) {
  const entries = data.entries.filter((entry) => entry.currency === account.currency);
  const positions = data.positions.filter((item) => item.security.currency === account.currency);
  const securityIds = await upsertSecurities([
    ...entries.flatMap((entry) => entry.trade?.security ?? entry.security ?? []),
    ...positions.map((item) => item.security),
  ]);
  await insertPriceMarks(
    positions.map((item) => ({
      securityId: securityIds.get(getSecurityKey(item.security))!,
      date: formatUtcDay(new Date()),
      close: item.price,
      currency: item.security.currency,
    })),
    'kincstar',
  );

  return async (tx: DbTx) => {
    const warnings: string[] = [];
    const siblings = await tx
      .select({
        currency: schema.integrationAccounts.currency,
        subaccountId: schema.integrationAccounts.subaccountId,
      })
      .from(schema.integrationAccounts)
      .where(
        and(
          eq(schema.integrationAccounts.integrationId, account.integrationId),
          eq(schema.integrationAccounts.externalId, account.externalId),
        ),
      );
    const linkedCurrencies = new Set(
      siblings.flatMap((item) => (item.subaccountId ? item.currency : [])),
    );
    const skippedOther = data.entries.filter((entry) => !linkedCurrencies.has(entry.currency));
    if (skippedOther.length) {
      const skippedCodes = [...new Set(skippedOther.map((e) => e.currency.toUpperCase()))].join(
        ', ',
      );
      warnings.push(
        `Skipped ${skippedOther.length} Kincstár rows in unlinked or unsupported currencies (${skippedCodes}).`,
      );
    }
    if (data.unsupportedCount) {
      warnings.push(`Skipped ${data.unsupportedCount} Kincstár rows of unsupported types.`);
    }

    const result = await importBrokerEntries(tx, {
      subaccountId: account.subaccountId,
      userId: account.userId,
      entries,
      securityIds,
      cash: data.cash[account.currency] ?? 0,
      broker: 'Kincstár',
    });
    const mismatch = await reconcilePositions(
      tx,
      account.subaccountId,
      positions.map((item) => ({
        securityId: securityIds.get(getSecurityKey(item.security))!,
        symbol: item.security.symbol,
        quantity: item.quantity,
      })),
      'the Kincstár',
    );
    if (mismatch) {
      warnings.push(mismatch);
    }
    if (!account.syncedFrom) {
      // Tells the import dialog that the subaccount has the history of the export
      await tx
        .update(schema.integrationAccounts)
        .set({ syncedFrom: formatUtcDay(entries[0]?.date ?? new Date()) })
        .where(eq(schema.integrationAccounts.id, account.id));
    }

    return { ...result, warning: warnings.join(' ') || null };
  };
}

export const kincstarProvider = {
  isBroker: true,
  supportsCronSync: false,
  dailySyncLimit: 10,
  // The imports don't expire
  expiryWarningDays: 0,
  isRevokedError: () => false,
  sync: async () => {
    throw new UserError('Import the WebKincstár exports to update the account.');
  },
} satisfies ProviderEntry;
