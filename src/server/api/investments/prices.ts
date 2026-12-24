import 'server-only';

import { min, subDays } from 'date-fns';
import { and, eq, max, ne, sql, sum } from 'drizzle-orm';

import { fetchDailyCloses, toQuoteSymbol } from '@/lib/market-data';
import { getAdminDb, schema } from '@/server/db';

/**
 * Saves Yahoo's daily closes of the traded securities. A security gets its history since its first
 * trade when it has no Yahoo prices yet, or when that trade is over a week older than its first
 * Yahoo price, like after a backfill. A held one gets the last 7 days, or the days since its last
 * price when that is older. A security Yahoo doesn't know is marked unpriced, unless it already
 * has Yahoo prices. Then it counts as failed. A failed fetch writes nothing for its security.
 *
 * @param options.subaccountId Limits the run to the securities traded in this subaccount. Only its
 * own trades then decide what is fetched.
 * @returns The number of securities whose fetch failed
 */
export async function updateSecurityPrices({ subaccountId }: { subaccountId?: string } = {}) {
  const { admin } = await getAdminDb();
  const t = schema.transactions;
  const trades = schema.investmentTrades;
  const prices = schema.securityPrices;

  const positions = admin
    .select({
      securityId: trades.securityId,
      quantity: sum(trades.quantity).mapWith(Number).as('quantity'),
      firstTradeDate: sql<Date>`min(${t.startedDate})`.as('first_trade_date'),
    })
    .from(trades)
    .innerJoin(t, eq(t.id, trades.transactionId))
    .where(subaccountId ? eq(t.subaccountId, subaccountId) : undefined)
    .groupBy(trades.securityId, t.subaccountId)
    .as('positions');
  const securities = await admin
    .select({
      id: schema.securities.id,
      symbol: schema.securities.symbol,
      exchange: schema.securities.exchange,
      quoteSymbol: schema.securities.quoteSymbol,
      priceStatus: schema.securities.priceStatus,
      firstTradeDate: sql`min(${positions.firstTradeDate})`.mapWith(t.startedDate),
      isHeld: sql<boolean>`bool_or(${positions.quantity} <> 0)`,
      firstPriceDate: sql`min(${prices.date})`.mapWith(prices.date),
      lastPriceDate: max(prices.date),
    })
    .from(schema.securities)
    .innerJoin(positions, eq(positions.securityId, schema.securities.id))
    .leftJoin(prices, and(eq(prices.securityId, schema.securities.id), eq(prices.source, 'yahoo')))
    .groupBy(schema.securities.id);

  let failed = 0;
  const weekAgo = subDays(new Date(), 7);
  for (const security of securities) {
    const quoteSymbol = security.quoteSymbol ?? toQuoteSymbol(security.symbol, security.exchange);
    // Skip securities already marked unpriced unless a new quote symbol became available
    // (e.g. a newly mapped exchange in YAHOO_SUFFIXES).
    if (
      security.priceStatus === 'unpriced' &&
      (!quoteSymbol || quoteSymbol === security.quoteSymbol)
    ) {
      continue;
    }
    // The week leaves room for weekends and holidays between the first trade and the first close
    const fromFirstTrade =
      !security.lastPriceDate ||
      security.firstTradeDate < subDays(new Date(security.firstPriceDate), 7);
    if (!fromFirstTrade && !security.isHeld) {
      continue;
    }
    const from = fromFirstTrade
      ? security.firstTradeDate
      : min([new Date(security.lastPriceDate!), weekAgo]);

    try {
      const closes = quoteSymbol ? await fetchDailyCloses(quoteSymbol, from) : null;
      // Marking it unpriced would drop its stored Yahoo prices from the valuations
      if (!closes && security.lastPriceDate) {
        throw new Error('Yahoo found no prices, so the stored ones stay in use.');
      }
      if (closes?.length) {
        await admin
          .insert(prices)
          .values(
            closes.map((item) => ({ ...item, securityId: security.id, source: 'yahoo' as const })),
          )
          .onConflictDoUpdate({
            target: [prices.securityId, prices.date],
            set: {
              close: sql`excluded.close`,
              currency: sql`excluded.currency`,
              source: sql`excluded.source`,
            },
            // A close replaces the broker's end of day mark, but prices entered by hand stay
            setWhere: ne(prices.source, 'manual'),
          });
      }
      await admin
        .update(schema.securities)
        .set({ quoteSymbol, priceStatus: closes ? 'priced' : 'unpriced' })
        .where(eq(schema.securities.id, security.id));
    } catch (error) {
      failed++;
      console.error(`Price update error for ${quoteSymbol}:`, error);
    }
  }

  return failed;
}
