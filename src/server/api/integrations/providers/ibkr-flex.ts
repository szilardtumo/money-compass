import 'server-only';

import { max } from 'date-fns';
import { and, eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import { decryptSecret } from '@/lib/crypto';
import { fetchFlexStatement, FlexStatement, IbkrFlexError } from '@/lib/ibkr-flex';
import { formatUtcDay } from '@/lib/utils/formatters';
import { schema } from '@/server/db';

import type { ProviderEntry } from '../providers';
import {
  getSecurityKey,
  importBrokerEntries,
  insertPriceMarks,
  reconcilePositions,
  upsertSecurities,
} from './broker';

export interface IbkrCredentials {
  token: string;
  queryId: string;
}

// IBKR serves at most 365 days per statement
const WINDOW_DAYS = 365;
// A window takes at least 12 seconds, because IBKR allows 10 requests a minute
const MAX_WINDOWS_PER_SYNC = 4;

const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);

/** One integration account per IBKR account and currency */
export const getIbkrIdentificationHash = (accountId: string, currency: string) =>
  createHash('sha256').update(`${accountId}:${currency}`).digest('hex');

export const ibkrFlexProvider = {
  isBroker: true,
  supportsCronSync: true,
  // A first sync takes up to 4 statements, and IBKR allows 10 requests a minute
  dailySyncLimit: 3,
  // A new token takes a few steps in IBKR's Client Portal
  expiryWarningDays: 14,
  isRevokedError: (error) => error instanceof IbkrFlexError && error.revoked,

  /**
   * Imports the IBKR activity in the account's currency as transactions, with a trade row for each
   * buy, sell, split and security transfer. The first sync after linking walks back to the account's
   * opening in 365-day windows, a few per sync, and later syncs continue it. Every sync also fetches
   * the days since the last one. A correction sets the cash to IBKR's, and once the history is
   * complete, the positions are compared with IBKR's.
   */
  sync: async (account) => {
    if (!account.integration.credentials) {
      throw new Error('The IBKR integration has no credentials.');
    }
    const { token, queryId } = JSON.parse(
      decryptSecret(account.integration.credentials),
    ) as IbkrCredentials;
    const fetchStatement = async (from: Date, to: Date) => {
      const statement = (await fetchFlexStatement(token, queryId, { from, to })).find(
        (item) => item.accountId === account.externalId,
      );
      if (!statement) {
        throw new Error(`The IBKR statement has no account ${account.externalId}.`);
      }
      return statement;
    };

    const today = new Date(formatUtcDay(new Date()));
    const statements: FlexStatement[] = [];
    const previousSyncedFrom = account.syncedFrom ? new Date(account.syncedFrom) : null;
    let syncedFrom = previousSyncedFrom;
    let failedWindowWarning: string | null = null;

    const fetchWindow = async (from: Date, to: Date, allowPartialFailure: boolean) => {
      try {
        statements.push(await fetchStatement(from, to));
        return true;
      } catch (error) {
        if (
          !allowPartialFailure ||
          !statements.length ||
          !(error instanceof IbkrFlexError) ||
          error.revoked
        ) {
          throw error;
        }
        failedWindowWarning = `Couldn't download the IBKR history from ${formatUtcDay(from)} to ${formatUtcDay(to)}. The next sync tries again. ${error.message}`;
        return false;
      }
    };

    if (syncedFrom) {
      const lastSyncedDay = new Date(formatUtcDay(account.lastSyncedAt ?? today));
      const catchupFrom = addDays(lastSyncedDay, -7);
      // Walk backward from today in 365-day windows until reaching lastSyncedDay - 7d. Catch-up
      // must reach catchupFrom without gaps so lastSyncedAt never advances past missed windows.
      let windowTo = today;
      while (windowTo >= catchupFrom) {
        if (statements.length >= MAX_WINDOWS_PER_SYNC) {
          throw new IbkrFlexError(
            `Sync gap exceeds ${MAX_WINDOWS_PER_SYNC} years; re-link the IBKR account to backfill from scratch.`,
          );
        }
        const windowFrom = max([addDays(windowTo, 1 - WINDOW_DAYS), catchupFrom]);
        await fetchWindow(windowFrom, windowTo, false);
        if (windowFrom <= catchupFrom) {
          break;
        }
        windowTo = addDays(windowFrom, -1);
      }
    }
    while (
      statements.length < MAX_WINDOWS_PER_SYNC &&
      !(syncedFrom && statements.length && syncedFrom <= statements[0].dateOpened)
    ) {
      const to = syncedFrom ? addDays(syncedFrom, -1) : today;
      const from = addDays(to, 1 - WINDOW_DAYS);
      if (!(await fetchWindow(from, to, true))) {
        break;
      }
      syncedFrom = from;
    }

    const [latest] = statements;
    const isComplete = syncedFrom! <= latest.dateOpened;
    const entries = [
      ...new Map(
        statements
          .flatMap((item) => item.entries)
          .map((entry) => [entry.externalRef + entry.currency, entry]),
      ).values(),
    ];
    const ownEntries = entries.filter((entry) => entry.currency === account.currency);
    const hasBackfilledOwnEntries = Boolean(
      previousSyncedFrom && ownEntries.some((entry) => entry.date < previousSyncedFrom),
    );
    const positions = latest.positions.filter(
      (item) => item.security.currency === account.currency,
    );

    const securityIds = await upsertSecurities([
      ...ownEntries.flatMap((entry) => entry.trade?.security ?? []),
      ...positions.map((item) => item.security),
    ]);
    await insertPriceMarks(
      positions.map((item) => ({
        securityId: securityIds.get(getSecurityKey(item.security))!,
        date: item.date,
        close: item.markPrice,
        currency: item.security.currency,
      })),
      'ibkr',
    );

    return async (tx) => {
      const { subaccountId, userId } = account;
      const warnings = failedWindowWarning ? [failedWindowWarning] : [];

      const [siblings, currencies] = await Promise.all([
        tx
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
          ),
        tx.select({ id: schema.currencies.id }).from(schema.currencies),
      ]);
      const supported = new Set(currencies.map((item) => item.id));

      // Connecting reads the currencies of the last week's Cash Report, so older ones show up here.
      // They get a subaccount next to this one, and the next sync imports them.
      const missing = [
        ...new Set([
          ...statements.flatMap((item) => [
            ...Object.keys(item.endingCash),
            ...item.entries.map((entry) => entry.currency),
          ]),
          ...latest.positions.map((item) => item.security.currency),
        ]),
      ].filter(
        (currency) =>
          supported.has(currency) && !siblings.some((item) => item.currency === currency),
      );
      const added = missing.length
        ? await tx
            .insert(schema.integrationAccounts)
            .values(
              missing.map((currency) => ({
                // The cron's transaction has no user session
                userId,
                integrationId: account.integrationId,
                externalId: account.externalId,
                identificationHash: getIbkrIdentificationHash(account.externalId, currency),
                name: account.externalId,
                currency,
              })),
            )
            // A concurrent sync of another currency may have added it
            .onConflictDoNothing()
            .returning({
              id: schema.integrationAccounts.id,
              currency: schema.integrationAccounts.currency,
            })
        : [];
      if (added.length) {
        const [{ accountId }] = await tx
          .select({ accountId: schema.subaccounts.accountId })
          .from(schema.subaccounts)
          .where(eq(schema.subaccounts.id, subaccountId));
        const subaccounts = await tx
          .insert(schema.subaccounts)
          .values(
            added.map((item) => ({
              accountId,
              name: `${account.externalId} ${item.currency.toUpperCase()}`,
              currency: item.currency,
            })),
          )
          .returning({ id: schema.subaccounts.id, currency: schema.subaccounts.currency });
        await Promise.all(
          added.map((item) =>
            tx
              .update(schema.integrationAccounts)
              .set({
                subaccountId: subaccounts.find(
                  (subaccount) => subaccount.currency === item.currency,
                )!.id,
                linkedAt: new Date(),
              })
              .where(eq(schema.integrationAccounts.id, item.id)),
          ),
        );
        added.forEach((item) =>
          warnings.push(
            `Added a ${item.currency.toUpperCase()} subaccount for the IBKR account ${account.externalId}. The next sync imports its history.`,
          ),
        );
      }

      const linkedCurrencies = new Set([
        ...siblings.flatMap((item) => (item.subaccountId ? item.currency : [])),
        ...added.map((item) => item.currency),
      ]);
      const skipped = Map.groupBy(
        entries.filter((entry) => !linkedCurrencies.has(entry.currency)),
        (entry) => entry.currency,
      );
      skipped.forEach((items, currency) =>
        warnings.push(
          `Skipped ${items.length} IBKR rows in ${currency.toUpperCase()}, ${supported.has(currency) ? "which isn't linked to a subaccount" : "which the app doesn't support"}.`,
        ),
      );
      const unsupportedCount = statements.reduce((sum, item) => sum + item.unsupportedCount, 0);
      if (unsupportedCount) {
        warnings.push(`Skipped ${unsupportedCount} IBKR rows of unsupported types.`);
      }

      const { importedCount, correctionAmount } = await importBrokerEntries(tx, {
        subaccountId,
        userId,
        entries: ownEntries,
        securityIds,
        cash: latest.endingCash[account.currency] ?? 0,
        broker: 'IBKR',
        replacePriorCorrections: hasBackfilledOwnEntries,
      });

      await tx
        .update(schema.integrationAccounts)
        .set({ syncedFrom: formatUtcDay(syncedFrom!) })
        .where(eq(schema.integrationAccounts.id, account.id));

      if (isComplete) {
        const warning = await reconcilePositions(
          tx,
          subaccountId,
          positions.map((item) => ({
            securityId: securityIds.get(getSecurityKey(item.security))!,
            symbol: item.security.symbol,
            quantity: item.quantity,
          })),
          'IBKR',
        );
        if (warning) {
          warnings.push(warning);
        }
      }

      return {
        importedCount,
        correctionAmount,
        warning: warnings.join(' ') || null,
      };
    };
  },
} satisfies ProviderEntry;
