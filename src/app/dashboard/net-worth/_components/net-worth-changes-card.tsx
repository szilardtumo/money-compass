import { getPeriodRange, parsePeriod } from '@/lib/utils/periods';
import { apiQueries } from '@/server/api/queries';

import { NetWorthChangesCardClient } from './net-worth-changes-card-client';

/**
 * The change of the net worth in each month, split into what was saved, the market gains of the
 * investments and the rest, with the income and the money in the holdings to compare them with.
 */
export async function NetWorthChangesCard({ className }: { className?: string }) {
  const [history, marketGains] = await Promise.all([
    apiQueries.transactions.getTransactionHistory(),
    apiQueries.investments.getMarketGains(),
  ]);
  if (!history.length) {
    return null;
  }

  const months = history.map((item) => new Date(item.date).toISOString().slice(0, 7));
  const { mainCurrency, totals } = await apiQueries.analytics.getTotals({
    from: getPeriodRange(parsePeriod(months[0])).start.toISOString(),
    to: getPeriodRange(parsePeriod(months.at(-1))).end.toISOString(),
    bucket: 'month',
  });
  const saved = new Map<string, number>();
  const income = new Map<string, number>();
  for (const row of totals) {
    if (row.side !== 'excluded') {
      saved.set(row.bucket, (saved.get(row.bucket) ?? 0) + row.amount);
    }
    if (row.side === 'income') {
      income.set(row.bucket, (income.get(row.bucket) ?? 0) + row.amount);
    }
  }
  const items = [];
  let holdings = 0;
  for (const [index, item] of history.entries()) {
    const monthSaved = saved.get(months[index]) ?? 0;
    const { gain = 0, bought = 0 } = marketGains[months[index]] ?? {};
    const change = item.totalBalance - (history[index - 1]?.totalBalance ?? 0);
    items.push({
      month: months[index],
      saved: monthSaved,
      income: income.get(months[index]) ?? 0,
      marketGains: gain,
      holdings,
      bought,
      other: change - monthSaved - gain,
    });
    holdings += gain + bought;
  }

  return (
    <NetWorthChangesCardClient
      className={className}
      mainCurrency={mainCurrency}
      firstDate={history[0].date}
      hasInvestments={Object.keys(marketGains).length > 0}
      months={items}
    />
  );
}
