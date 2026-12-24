import 'server-only';

import { min } from 'date-fns';
import { and, eq, inArray, min as sqlMin, ne, sql } from 'drizzle-orm';

import { reducePortfolio } from '@/lib/investments/portfolio';
import { sumBy } from '@/lib/utils/sum-by';
import { uniqueBy } from '@/lib/utils/unique-by';
import { DbTx, getAdminDb, schema } from '@/server/db';

import { getInvestmentEntries } from '../../investments/valuation';
import { insertBalanceCorrection, linkTransactions } from '../sync';

type BrokerSecurity = Pick<
  typeof schema.securities.$inferInsert,
  'isin' | 'symbol' | 'exchange' | 'name' | 'currency' | 'kind'
>;

/** A broker row as a transaction on the subaccount of its currency */
interface BrokerEntry {
  externalRef: string;
  type: string;
  amount: number;
  date: Date;
  description: string;
  trade: { security: BrokerSecurity; quantity: number; price: number } | null;
  /** The security a cash row is about, like a dividend's, by ISIN or as a security to link */
  isin?: string | null;
  security?: BrokerSecurity;
  /** The broker's ID of a corporate action, shared by its rows */
  actionId?: string;
  couponRate?: number;
}

// The default categories of the rows that have no merchant to take one from. A renamed or deleted
// category leaves its rows uncategorized. The migration investments_category matches these.
// Dividends, coupons and their withholding tax are investment returns, so they stay out of income.
const getCategoryName = (entry: { type: string; amount: number; security?: unknown }) =>
  ({
    dividend: 'Investments',
    interest: entry.security ? 'Investments' : entry.amount > 0 ? 'Other income' : 'Fees',
    broker_fee: 'Fees',
    withholding_tax: 'Investments',
    transfer: 'Own transfers',
  })[entry.type];

export const getSecurityKey = (security: Pick<BrokerSecurity, 'symbol' | 'exchange'>) =>
  `${security.symbol}:${security.exchange}`;

/**
 * Saves the securities to the shared market data and returns their IDs by key. Each listing is
 * its own security, so a fund bought in USD and in GBP shows as two holdings, as at the broker.
 */
export async function upsertSecurities(securities: BrokerSecurity[]) {
  const unique = uniqueBy(securities, getSecurityKey);
  if (!unique.length) return new Map<string, string>();
  const { admin } = await getAdminDb();

  // The update changes nothing, so the existing rows are returned too
  const rows = await admin
    .insert(schema.securities)
    .values(unique)
    .onConflictDoUpdate({
      target: [schema.securities.symbol, schema.securities.exchange],
      set: { symbol: sql`excluded.symbol` },
    })
    .returning();

  return new Map(rows.map((row) => [getSecurityKey(row), row.id]));
}

/** Saves the broker's end of day prices, which a Yahoo close of the same day later replaces */
export async function insertPriceMarks(
  marks: { securityId: string; date: string; close: number; currency: string }[],
  source: 'ibkr' | 'kincstar',
) {
  if (!marks.length) return;
  const { admin } = await getAdminDb();
  await admin
    .insert(schema.securityPrices)
    .values(marks.map((item) => ({ ...item, source })))
    // A later sync of the day replaces the broker's own mark, but not a close from another source
    .onConflictDoUpdate({
      target: [schema.securityPrices.securityId, schema.securityPrices.date],
      set: { close: sql`excluded.close`, currency: sql`excluded.currency` },
      setWhere: eq(schema.securityPrices.source, source),
    });
}

/**
 * Imports the entries the subaccount doesn't have yet, with a trade row for each buy, sell, split
 * and security transfer, after a correction that sets the cash to the broker's. Then links the
 * transfers between the user's subaccounts.
 */
export async function importBrokerEntries(
  tx: DbTx,
  params: {
    subaccountId: string;
    userId: string;
    entries: BrokerEntry[];
    securityIds: Map<string, string>;
    /** The broker's cash at the end of the entries */
    cash: number;
    broker: string;
    /** Replace prior integration balance corrections when backfilling older history */
    replacePriorCorrections?: boolean;
  },
) {
  const { subaccountId, userId, entries, securityIds, replacePriorCorrections } = params;
  const refs = entries.map((entry) => entry.externalRef);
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
  const imported = entries.filter((entry) => !known.has(entry.externalRef));

  // When an IBKR backfill brings older windows, remove prior integration opening corrections and
  // place the single replacement opening balance at the earliest date across existing + imported rows.
  let correctionDate = imported.length ? min(imported.map((entry) => entry.date)) : new Date();
  if (replacePriorCorrections && imported.length) {
    await tx
      .delete(schema.transactions)
      .where(
        and(
          eq(schema.transactions.subaccountId, subaccountId),
          eq(schema.transactions.type, 'correction'),
          eq(schema.transactions.dataSource, 'integration'),
        ),
      );
    const [earliestExisting] = await tx
      .select({ date: sqlMin(schema.transactions.startedDate) })
      .from(schema.transactions)
      .where(
        and(
          eq(schema.transactions.subaccountId, subaccountId),
          ne(schema.transactions.type, 'correction'),
        ),
      );
    if (earliestExisting?.date && earliestExisting.date < correctionDate) {
      correctionDate = earliestExisting.date;
    }
  }

  const correctionAmount = await insertBalanceCorrection(tx, {
    subaccountId,
    userId,
    target: params.cash,
    pending: sumBy(imported, (entry) => entry.amount),
    date: correctionDate,
    description: `Balance correction from ${params.broker} sync`,
  });

  if (imported.length) {
    const categories = await tx
      .select({ id: schema.categories.id, name: schema.categories.name })
      .from(schema.categories)
      .where(eq(schema.categories.userId, userId));
    const inserted = await tx
      .insert(schema.transactions)
      .values(
        imported.map((entry) => ({
          externalRef: entry.externalRef,
          amount: entry.amount,
          startedDate: entry.date,
          completedDate: entry.date,
          description: entry.description,
          type: entry.type,
          categoryId: categories.find((item) => item.name === getCategoryName(entry))?.id,
          bankData:
            entry.isin || entry.actionId || entry.security
              ? {
                  isin: entry.isin ?? undefined,
                  actionId: entry.actionId,
                  securityId: entry.security && securityIds.get(getSecurityKey(entry.security)),
                  couponRate: entry.couponRate,
                }
              : null,
          dataSource: 'integration' as const,
          subaccountId,
          userId,
        })),
      )
      .onConflictDoNothing()
      .returning({ id: schema.transactions.id, externalRef: schema.transactions.externalRef });

    const tradeByRef = new Map(imported.map((entry) => [entry.externalRef, entry.trade]));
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
  }

  await linkTransactions(tx, userId);
  return { importedCount: imported.length, correctionAmount };
}

/**
 * Compares the positions from the subaccount's trades with the broker's open positions.
 *
 * @returns A warning listing the differences, or null when they match
 */
export async function reconcilePositions(
  tx: DbTx,
  subaccountId: string,
  brokerPositions: { securityId: string; symbol: string; quantity: number }[],
  broker: string,
) {
  const local = reducePortfolio(await getInvestmentEntries(tx, subaccountId));
  const symbols = new Map(
    (
      await tx
        .select({ id: schema.securities.id, symbol: schema.securities.symbol })
        .from(schema.securities)
        .where(
          inArray(
            schema.securities.id,
            local.map((item) => item.securityId),
          ),
        )
    ).map((row) => [row.id, row.symbol]),
  );

  const quantities = new Map<string, { symbol: string; local: number; broker: number }>();
  for (const item of local) {
    quantities.set(item.securityId, {
      symbol: symbols.get(item.securityId)!,
      local: item.quantity,
      broker: 0,
    });
  }
  for (const item of brokerPositions) {
    const entry = quantities.get(item.securityId) ?? { symbol: item.symbol, local: 0, broker: 0 };
    quantities.set(item.securityId, { ...entry, broker: item.quantity });
  }

  const mismatches = [...quantities.values()]
    .filter((item) => Math.abs(item.local - item.broker) > 1e-6)
    .map((item) => `${item.symbol} has ${item.local} here and ${item.broker} at ${broker}`);
  return mismatches.length ? `Reconciliation: ${mismatches.join('; ')}.` : null;
}
