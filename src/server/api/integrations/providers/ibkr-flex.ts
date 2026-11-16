import 'server-only';

import { max, min } from 'date-fns';
import { and, eq, gte, inArray, like, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';

import { decryptSecret } from '@/lib/crypto';
import {
  fetchFlexStatement,
  FlexEntry,
  FlexSecurity,
  FlexStatement,
  IbkrFlexError,
} from '@/lib/ibkr-flex';
import { reducePortfolio } from '@/lib/investments/portfolio';
import { getAdminDb, schema } from '@/server/db';

import type { ProviderEntry } from '../providers';
import { insertBalanceCorrection, linkTransactions } from '../sync';

export interface IbkrCredentials {
  token: string;
  queryId: string;
}

// IBKR serves at most 365 days per statement
const WINDOW_DAYS = 365;
// A window takes at least 12 seconds, because IBKR allows 10 requests a minute
const MAX_WINDOWS_PER_SYNC = 4;
const HISTORY_START_WARNING = "IBKR couldn't build statements before";

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * 86_400_000);

/** One integration account per IBKR account and currency */
export const getIbkrIdentificationHash = (accountId: string, currency: string) =>
  createHash('sha256').update(`${accountId}:${currency}`).digest('hex');

const getSecurityKey = (security: Pick<FlexSecurity, 'isin' | 'symbol' | 'exchange'>) =>
  security.isin ?? `${security.symbol}:${security.exchange}`;

/**
 * Saves the securities to the shared market data and returns their IDs by key. A security keeps
 * the listing it was first saved with, even if another account trades it on another exchange.
 */
async function upsertSecurities(securities: FlexSecurity[]) {
  const unique = [...new Map(securities.map((item) => [getSecurityKey(item), item])).values()];
  const withIsin = unique.filter((item) => item.isin);
  const withoutIsin = unique.filter((item) => !item.isin);
  const { admin } = await getAdminDb();

  // The updates change nothing, so the existing rows are returned too
  const rows = [
    ...(withIsin.length
      ? await admin
          .insert(schema.securities)
          .values(withIsin)
          .onConflictDoUpdate({
            target: schema.securities.isin,
            set: { isin: sql`excluded.isin` },
          })
          .returning()
      : []),
    ...(withoutIsin.length
      ? await admin
          .insert(schema.securities)
          .values(withoutIsin)
          .onConflictDoUpdate({
            target: [schema.securities.symbol, schema.securities.exchange],
            targetWhere: sql`${schema.securities.isin} is null`,
            set: { symbol: sql`excluded.symbol` },
          })
          .returning()
      : []),
  ];

  return new Map(rows.map((row) => [getSecurityKey(row), row.id]));
}

/** Compares the positions from the subaccount's trades with IBKR's open positions */
function findPositionMismatches(
  local: { securityId: string; symbol: string; quantity: number }[],
  ibkr: { securityId: string; symbol: string; quantity: number }[],
) {
  const quantities = new Map<string, { symbol: string; local: number; ibkr: number }>();
  for (const item of local) {
    quantities.set(item.securityId, { symbol: item.symbol, local: item.quantity, ibkr: 0 });
  }
  for (const item of ibkr) {
    const entry = quantities.get(item.securityId) ?? { symbol: item.symbol, local: 0, ibkr: 0 };
    quantities.set(item.securityId, { ...entry, ibkr: item.quantity });
  }

  return [...quantities.values()]
    .filter((item) => Math.abs(item.local - item.ibkr) > 1e-6)
    .map((item) => `${item.symbol} has ${item.local} here and ${item.ibkr} at IBKR`);
}

export const ibkrFlexProvider = {
  label: 'Interactive Brokers',
  // A first sync takes up to 4 statements, and IBKR allows 10 requests a minute
  dailySyncLimit: 3,
  // A new token takes a few steps in IBKR's Client Portal
  expiryWarningDays: 14,
  isRevokedError: (error) => error instanceof IbkrFlexError && error.revoked,

  /**
   * Imports the IBKR activity in the account's currency as transactions, with a trade row for each
   * buy, sell, split and security transfer. The first sync after linking walks back to the account's
   * opening in 365-day windows, a few per sync, and later syncs continue it. A window IBKR can't
   * build ends the history there for good, and the holdings from before it start as opening
   * positions. Every sync also fetches the days since the last one. A correction sets the cash to
   * IBKR's, and once the history is complete, the positions are compared with IBKR's.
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

    const today = new Date(toIsoDate(new Date()));
    const statements: FlexStatement[] = [];
    let syncedFrom = account.syncedFrom ? new Date(account.syncedFrom) : null;
    const { admin } = await getAdminDb();
    // Asking IBKR again for a window it can't build gets the token blocked (code 1025). The sync
    // that hit one logged the warning, and the history since the link starts where it said.
    let isHistoryFinal =
      !!syncedFrom &&
      (
        await admin
          .select({ id: schema.integrationSyncLogs.id })
          .from(schema.integrationSyncLogs)
          .where(
            and(
              eq(schema.integrationSyncLogs.accountId, account.id),
              gte(schema.integrationSyncLogs.createdAt, account.linkedAt),
              like(schema.integrationSyncLogs.warning, `%${HISTORY_START_WARNING}%`),
            ),
          )
          .limit(1)
      ).length > 0;
    let historyStartWarning: string | null = null;
    if (syncedFrom) {
      const lastSyncedDay = new Date(toIsoDate(account.lastSyncedAt ?? today));
      statements.push(
        await fetchStatement(
          max([addDays(today, 1 - WINDOW_DAYS), addDays(lastSyncedDay, -7)]),
          today,
        ),
      );
    }
    while (
      !isHistoryFinal &&
      statements.length < MAX_WINDOWS_PER_SYNC &&
      !(syncedFrom && statements.length && syncedFrom <= statements[0].dateOpened)
    ) {
      const to = syncedFrom ? addDays(syncedFrom, -1) : today;
      const from = addDays(to, 1 - WINDOW_DAYS);
      try {
        statements.push(await fetchStatement(from, to));
      } catch (error) {
        // IBKR keeps failing some older windows, maybe when another account of the query opened
        // later, so the history starts at the oldest window that worked
        if (!statements.length || !(error instanceof IbkrFlexError) || error.revoked) {
          throw error;
        }
        isHistoryFinal = true;
        historyStartWarning = `${HISTORY_START_WARNING} ${toIsoDate(syncedFrom!)}, so holdings from before it start as opening positions at IBKR's cost. ${error.message}`;
        break;
      }
      syncedFrom = from;
    }

    const [latest] = statements;
    const isComplete = isHistoryFinal || syncedFrom! <= latest.dateOpened;
    const entries = [
      ...new Map(
        statements
          .flatMap((item) => item.entries)
          .map((entry) => [entry.externalRef + entry.currency, entry]),
      ).values(),
    ];
    const ownEntries = entries.filter((entry) => entry.currency === account.currency);
    const positions = latest.positions.filter(
      (item) => item.security.currency === account.currency,
    );

    const securityIds = await upsertSecurities([
      ...ownEntries.flatMap((entry) => entry.trade?.security ?? []),
      ...positions.map((item) => item.security),
    ]);
    if (positions.length) {
      await admin
        .insert(schema.securityPrices)
        .values(
          positions.map((item) => ({
            securityId: securityIds.get(getSecurityKey(item.security))!,
            date: item.date,
            close: item.markPrice,
            currency: item.security.currency,
            source: 'ibkr' as const,
          })),
        )
        .onConflictDoNothing();
    }

    return async (tx) => {
      const { subaccountId, userId } = account;
      const warnings = historyStartWarning ? [historyStartWarning] : [];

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
              name: item.currency.toUpperCase(),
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

      const refs = ownEntries.map((entry) => entry.externalRef);
      const known = new Set(
        refs.length
          ? (
              await tx
                .select({ externalRef: schema.transactions.externalRef })
                .from(schema.transactions)
                .where(
                  and(
                    eq(schema.transactions.subaccountId, subaccountId),
                    inArray(schema.transactions.externalRef, refs),
                  ),
                )
            ).map((row) => row.externalRef)
          : [],
      );
      const imported = ownEntries.filter((entry) => !known.has(entry.externalRef));

      const correctionAmount = await insertBalanceCorrection(tx, {
        subaccountId,
        userId,
        target: latest.endingCash[account.currency] ?? 0,
        pending: imported.reduce((sum, entry) => sum + entry.amount, 0),
        date: imported.length ? min(imported.map((entry) => entry.date)) : new Date(),
        description: 'Balance correction from IBKR sync',
      });

      const insertEntries = async (items: FlexEntry[]) => {
        if (!items.length) {
          return 0;
        }
        const inserted = await tx
          .insert(schema.transactions)
          .values(
            items.map((entry) => ({
              externalRef: entry.externalRef,
              amount: entry.amount,
              startedDate: entry.date,
              completedDate: entry.date,
              description: entry.description,
              type: entry.type,
              bankData:
                entry.isin || entry.actionId
                  ? { isin: entry.isin ?? undefined, actionId: entry.actionId }
                  : null,
              dataSource: 'integration' as const,
              subaccountId,
              userId,
            })),
          )
          .onConflictDoNothing()
          .returning({ id: schema.transactions.id, externalRef: schema.transactions.externalRef });

        const tradeByRef = new Map(items.map((entry) => [entry.externalRef, entry.trade]));
        const trades = inserted.flatMap(({ id, externalRef }) => {
          const trade = tradeByRef.get(externalRef!);
          return trade
            ? {
                transactionId: id,
                userId,
                securityId: securityIds.get(getSecurityKey(trade.security))!,
                quantity: trade.quantity,
                price: trade.price,
              }
            : [];
        });
        if (trades.length) {
          await tx.insert(schema.investmentTrades).values(trades);
        }
        return inserted.length;
      };
      await insertEntries(imported);

      await tx
        .update(schema.integrationAccounts)
        .set({ syncedFrom: toIsoDate(syncedFrom!) })
        .where(eq(schema.integrationAccounts.id, account.id));
      await linkTransactions(tx, userId);

      let openedCount = 0;
      if (isComplete) {
        const readPositions = async () => {
          const rows = await tx
            .select({
              type: schema.transactions.type,
              amount: schema.transactions.amount,
              startedDate: schema.transactions.startedDate,
              sequence: schema.transactions.sequence,
              securityId: schema.investmentTrades.securityId,
              quantity: schema.investmentTrades.quantity,
              price: schema.investmentTrades.price,
              symbol: schema.securities.symbol,
            })
            .from(schema.transactions)
            .innerJoin(
              schema.investmentTrades,
              eq(schema.investmentTrades.transactionId, schema.transactions.id),
            )
            .innerJoin(
              schema.securities,
              eq(schema.securities.id, schema.investmentTrades.securityId),
            )
            .where(eq(schema.transactions.subaccountId, subaccountId));
          return {
            symbols: new Map(rows.map((row) => [row.securityId, row.symbol])),
            local: reducePortfolio(
              rows.map((row) => ({
                subaccountId,
                // Only these types have trade rows
                type: row.type as 'buy' | 'sell' | 'split' | 'security_transfer',
                amount: row.amount,
                startedDate: row.startedDate,
                sequence: row.sequence,
                trade: { securityId: row.securityId, quantity: row.quantity, price: row.price },
              })),
            ).positions,
          };
        };
        let { symbols, local } = await readPositions();

        if (historyStartWarning) {
          openedCount = await insertEntries(
            positions.flatMap((item): FlexEntry | [] => {
              const key = getSecurityKey(item.security);
              const held = local.find((position) => position.securityId === securityIds.get(key));
              const quantity = item.quantity - (held?.quantity ?? 0);
              if (quantity < 1e-6) {
                return [];
              }
              const cost = Math.max(item.costBasis - (held?.costBasis ?? 0), 0);
              return {
                externalRef: `ibkr_open_${key}`,
                currency: account.currency,
                type: 'security_transfer',
                amount: 0,
                date: syncedFrom!,
                description: `Opening position of ${quantity} ${item.security.symbol} from IBKR`,
                trade: { security: item.security, quantity, price: cost / quantity },
              };
            }),
          );
          if (openedCount) {
            ({ symbols, local } = await readPositions());
          }
        }

        const mismatches = findPositionMismatches(
          local.map((item) => ({ ...item, symbol: symbols.get(item.securityId)! })),
          positions.map((item) => ({
            securityId: securityIds.get(getSecurityKey(item.security))!,
            symbol: item.security.symbol,
            quantity: item.quantity,
          })),
        );
        if (mismatches.length) {
          warnings.push(`Reconciliation: ${mismatches.join('; ')}.`);
        }
      }

      return {
        // Counted, so the sync revalues the holdings
        importedCount: imported.length + openedCount,
        correctionAmount,
        warning: warnings.join(' ') || null,
      };
    };
  },
} satisfies ProviderEntry;
