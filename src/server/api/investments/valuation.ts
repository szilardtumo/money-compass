import { min, subDays } from 'date-fns';
import { and, asc, desc, eq, gt, gte, inArray, lt, ne, or, sql } from 'drizzle-orm';

import { reducePortfolio } from '@/lib/investments/portfolio';
import { DayConverter } from '@/lib/types/currencies.types';
import { InvestmentEntry, InvestmentTrade, Position } from '@/lib/types/investments.types';
import { createDayConverter } from '@/lib/utils/currencies';
import { formatUtcDay } from '@/lib/utils/formatters';
import { groupBy } from '@/lib/utils/group-by';
import { DbTx, getAdminDb, schema } from '@/server/db';

import { fetchCachedFxSeries, getCurrencyMapper } from '../currencies/queries';

const ENTRY_KINDS = {
  buy: 'trade',
  sell: 'trade',
  split: 'trade',
  security_transfer: 'trade',
  deposit: 'cash',
  withdrawal: 'cash',
  dividend: 'cash',
  interest: 'cash',
  withholding_tax: 'cash',
  broker_fee: 'cash',
} satisfies Record<InvestmentEntry['type'], 'trade' | 'cash'>;

type TradeEntry = Extract<InvestmentEntry, { trade: InvestmentTrade }>;
type CashEntry = Exclude<InvestmentEntry, TradeEntry>;

/** A subaccount's holdings at a day's close, in its currency */
interface DailyValuation {
  date: string;
  marketValue: number;
}

interface PriceClose {
  securityId: string;
  date: string;
  close: number;
  currency: string;
}

/** The cash of each subaccount at a month's end, by subaccount ID */
export interface MonthlyBalances {
  month: string;
  balances: Record<string, number>;
}

export const nextDay = (date: string) => formatUtcDay(new Date(Date.parse(date) + 86_400_000));
const round = (value: number) => Number(value.toFixed(2));

/**
 * Returns the broker transactions of one or more subaccounts. Other types, like exchanges and
 * corrections, and trade types without a trade row are left out.
 */
export async function getInvestmentEntries(
  tx: Pick<DbTx, 'select'>,
  subaccountIds: string | string[],
): Promise<InvestmentEntry[]> {
  const ids = Array.isArray(subaccountIds) ? subaccountIds : [subaccountIds];
  if (!ids.length) {
    return [];
  }
  const t = schema.transactions;
  const rows = await tx
    .select({
      transactionId: t.id,
      subaccountId: t.subaccountId,
      type: t.type,
      amount: t.amount,
      startedDate: t.startedDate,
      sequence: t.sequence,
      trade: {
        securityId: schema.investmentTrades.securityId,
        quantity: schema.investmentTrades.quantity,
        price: schema.investmentTrades.price,
      },
      actionId: sql<string | null>`${t.bankData}->>'actionId'`,
    })
    .from(t)
    .leftJoin(schema.investmentTrades, eq(schema.investmentTrades.transactionId, t.id))
    .where(and(inArray(t.subaccountId, ids), inArray(t.type, Object.keys(ENTRY_KINDS))));

  return rows.flatMap(({ type, trade, actionId, ...row }): InvestmentEntry | [] => {
    const kind = ENTRY_KINDS[type as InvestmentEntry['type']];
    if (kind === 'trade') {
      return trade
        ? {
            ...row,
            type: type as TradeEntry['type'],
            trade,
            actionId: actionId ?? undefined,
          }
        : [];
    }
    return { ...row, type: type as CashEntry['type'] };
  });
}

/**
 * Values the holdings at each day's close from the first trade to `to`, in the subaccount's
 * currency. A day without a close, like a holiday, keeps the last price. A security without a close
 * yet keeps the price of its last buy or sell. `convert` takes closes to the subaccount's currency.
 */
export function valuePortfolio({
  entries,
  closes,
  convert,
  to,
}: {
  entries: InvestmentEntry[];
  closes: PriceClose[];
  convert: DayConverter;
  to: string;
}): DailyValuation[] {
  const trades = entries
    .filter((entry) => 'trade' in entry)
    .toSorted(
      (a, b) => a.startedDate.getTime() - b.startedDate.getTime() || a.sequence - b.sequence,
    );
  if (!trades.length) {
    return [];
  }

  const closesByDate = groupBy(closes, (item) => item.date);
  const prices = new Map<string, number>();
  let positions: Position[] = [];
  let traded = 0;
  const valuations: DailyValuation[] = [];

  for (let date = formatUtcDay(trades[0].startedDate); date <= to; date = nextDay(date)) {
    const start = traded;
    while (traded < trades.length && formatUtcDay(trades[traded].startedDate) <= date) {
      const { type, trade } = trades[traded++];
      if (type === 'buy' || type === 'sell') {
        prices.set(trade.securityId, trade.price);
      }
    }
    if (traded > start) {
      positions = reducePortfolio(trades.slice(0, traded));
    }

    for (const item of closesByDate[date] ?? []) {
      prices.set(item.securityId, convert({ amount: item.close, currency: item.currency }, date));
    }

    valuations.push({
      date,
      marketValue: round(
        positions.reduce(
          // A negative quantity means missing history, not shares owed
          (total, item) => total + Math.max(item.quantity, 0) * (prices.get(item.securityId) ?? 0),
          0,
        ),
      ),
    });
  }

  return valuations;
}

/**
 * Adds each subaccount's market value at the month's end, its last valuation on or before it, to
 * its cash.
 */
export function addMarketValue(
  monthly: MonthlyBalances[],
  valuations: { subaccountId: string; date: string; marketValue: number }[],
): MonthlyBalances[] {
  const sorted = valuations.toSorted((a, b) => a.date.localeCompare(b.date));
  const marketValues: Record<string, number> = {};
  let next = 0;

  return monthly.map(({ month, balances }) => {
    while (next < sorted.length && sorted[next].date.slice(0, 7) <= month) {
      marketValues[sorted[next].subaccountId] = sorted[next].marketValue;
      next++;
    }
    const withMarketValue = { ...balances };
    for (const [subaccountId, marketValue] of Object.entries(marketValues)) {
      withMarketValue[subaccountId] = (withMarketValue[subaccountId] ?? 0) + marketValue;
    }
    return { month, balances: withMarketValue };
  });
}

const getCloseColumns = () => ({
  securityId: schema.securityPrices.securityId,
  date: schema.securityPrices.date,
  close: schema.securityPrices.close,
  currency: schema.securityPrices.currency,
});

const usableCloseFilter = (securityIds: string[], from?: string) =>
  and(
    inArray(schema.securityPrices.securityId, securityIds),
    from ? gte(schema.securityPrices.date, from) : undefined,
    // Unpriced securities are valued at the broker's prices only
    or(eq(schema.securities.priceStatus, 'priced'), ne(schema.securityPrices.source, 'yahoo')),
  );

/** The latest close of each security regardless of age, so older marks aren't dropped in January */
export function selectLatestCloses(tx: Pick<DbTx, 'selectDistinctOn'>, securityIds: string[]) {
  const p = schema.securityPrices;
  const s = schema.securities;
  return tx
    .selectDistinctOn([p.securityId], getCloseColumns())
    .from(p)
    .innerJoin(s, eq(s.id, p.securityId))
    .where(usableCloseFilter(securityIds))
    .orderBy(p.securityId, desc(p.date));
}

/** The closes of the securities since `from`, oldest first */
export function selectCloses(tx: Pick<DbTx, 'select'>, securityIds: string[], from?: string) {
  const p = schema.securityPrices;
  const s = schema.securities;
  return tx
    .select(getCloseColumns())
    .from(p)
    .innerJoin(s, eq(s.id, p.securityId))
    .where(usableCloseFilter(securityIds, from))
    .orderBy(asc(p.date));
}

/**
 * Rebuilds the subaccount's daily valuations from its first trade to today. Runs without a user
 * session, through the admin client. Running it again gives the same rows.
 */
export async function revalueSubaccount(subaccountId: string) {
  const { admin } = await getAdminDb();
  await admin.transaction(async (tx) => {
    // The sync and the cron can revalue a subaccount at once. Reading after the lock makes the run
    // that saw the latest transactions write last.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${subaccountId}))`);
    const [subaccount] = await tx
      .select({ currency: schema.subaccounts.currency, userId: schema.accounts.userId })
      .from(schema.subaccounts)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.subaccounts.accountId))
      .where(eq(schema.subaccounts.id, subaccountId));
    if (!subaccount) {
      return;
    }
    const entries = await getInvestmentEntries(tx, subaccountId);
    const securityIds = [
      ...new Set(entries.flatMap((entry) => ('trade' in entry ? entry.trade.securityId : []))),
    ];

    const closes = securityIds.length ? await selectCloses(tx, securityIds) : [];
    const foreignCurrencies = [
      ...new Set(
        closes.map((item) => item.currency).filter((item) => item !== subaccount.currency),
      ),
    ];
    const today = formatUtcDay(new Date());
    const [rates, mapper] = await Promise.all([
      foreignCurrencies.length
        ? fetchCachedFxSeries(
            subaccount.currency,
            foreignCurrencies,
            formatUtcDay(subDays(min(entries.map((entry) => entry.startedDate)), 7)),
          )
        : ({} as Record<string, Record<string, number>>),
      getCurrencyMapper(subaccount.currency),
    ]);

    // Never overwrite historical valuations with today's spot rates if historical FX is missing
    // for any foreign currency that has closes before today.
    const historicalCurrencies = new Set(
      closes
        .filter((item) => item.currency !== subaccount.currency && item.date < today)
        .map((item) => item.currency),
    );
    if (historicalCurrencies.size) {
      const coveredHistoricalCurrencies = new Set<string>();
      for (const [date, dayRates] of Object.entries(rates)) {
        if (date >= today) {
          continue;
        }
        for (const currency of Object.keys(dayRates)) {
          coveredHistoricalCurrencies.add(currency);
        }
      }
      const missingHistorical = [...historicalCurrencies].filter(
        (currency) => !coveredHistoricalCurrencies.has(currency),
      );
      if (missingHistorical.length) {
        throw new Error(
          `Historical FX rates unavailable for ${subaccount.currency} -> ${missingHistorical.join(', ')}; skipping revaluation.`,
        );
      }
    }

    const valuations = valuePortfolio({
      entries,
      closes,
      convert: createDayConverter(rates, mapper),
      to: today,
    });

    const v = schema.portfolioValuations;
    await tx
      .delete(v)
      .where(
        and(
          eq(v.subaccountId, subaccountId),
          valuations.length
            ? or(lt(v.date, valuations[0].date), gt(v.date, valuations.at(-1)!.date))
            : undefined,
        ),
      );
    if (valuations.length) {
      await tx
        .insert(v)
        .values(valuations.map((item) => ({ ...item, subaccountId, userId: subaccount.userId })))
        .onConflictDoUpdate({
          target: [v.subaccountId, v.date],
          set: { marketValue: sql`excluded.market_value` },
        });
    }
  });
}
