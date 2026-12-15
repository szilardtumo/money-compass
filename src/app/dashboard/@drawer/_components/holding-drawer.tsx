import { ChartCandlestickIcon } from 'lucide-react';
import { Suspense } from 'react';

import { TransactionDayList } from '@/components/transactions/transaction-day-list';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Account } from '@/lib/types/accounts.types';
import { Category } from '@/lib/types/categories.types';
import { formatCurrency, formatPrice, getChangeRatio } from '@/lib/utils/formatters';
import { HoldingDetail } from '@/server/api/investments/overview';
import { apiQueries } from '@/server/api/queries';

import { DrawerSheet, TAB_CONTENT } from './drawer-sheet';
import { PriceChart } from './holding-drawer-client';

const COLOR = 'var(--chart-1)';

/**
 * The drawer of a security in the broker accounts, with its price and trades, its gains and its
 * transactions. It works for sold securities too.
 */
export async function HoldingDrawer({ securityId }: { securityId: string }) {
  const [holding, accounts, categories, { mainCurrency }] = await Promise.all([
    apiQueries.investments.getHoldingDetail(securityId),
    apiQueries.accounts.getAccounts(),
    apiQueries.categories.getCategories(),
    apiQueries.currencies.getMainCurrencyWithMapper(),
  ]);
  // A security the broker accounts never traded closes the drawer
  if (!holding) {
    return null;
  }

  const lastPrice = holding.prices.at(-1)?.close;
  const cost = holding.value - holding.unrealizedGain;
  const netGain = holding.unrealizedGain + holding.realizedGain;
  const details = [
    {
      label: 'Quantity',
      value: holding.quantity.toLocaleString('en-US', { maximumFractionDigits: 4 }),
    },
    {
      label: 'Average cost',
      value:
        holding.averageCost === null
          ? '–'
          : formatPrice(holding.averageCost, holding.currency, holding.kind),
    },
    {
      label: 'Last price',
      value:
        lastPrice === undefined ? '–' : formatPrice(lastPrice, holding.priceCurrency, holding.kind),
    },
    {
      label: holding.kind === 'bond' ? 'Coupons received' : 'Dividends received',
      value: formatCurrency(holding.dividends, mainCurrency),
    },
    ...(holding.coupon ? [{ label: 'Coupon', value: holding.coupon }] : []),
  ];

  return (
    <DrawerSheet
      icon={<ChartCandlestickIcon className="size-5" style={{ color: COLOR }} />}
      color={COLOR}
      title={holding.symbol}
      description={
        <span className="flex items-center gap-2">
          <span className="truncate">{[holding.name, ...holding.accountNames].join(' · ')}</span>
          {holding.isUnpriced && <Badge variant="outline">Last broker price</Badge>}
        </span>
      }
      stats={[
        { label: 'Market value', value: holding.value },
        {
          label: 'Unrealized gain',
          value: holding.unrealizedGain,
          change: getChangeRatio(holding.unrealizedGain, cost),
        },
        { label: 'Realized gain', value: holding.realizedGain },
        {
          label: 'Net gain',
          value: netGain,
          change: getChangeRatio(netGain, holding.bought),
        },
      ]}
      mainCurrency={mainCurrency}
    >
      <Tabs defaultValue="overview" className="min-h-0 flex-1">
        <TabsList className="mx-4">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="transactions">
            Transactions {holding.transactionIds.length}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className={TAB_CONTENT}>
          <PriceChart holding={holding} />
          <dl className="grid grid-cols-2 gap-4 py-4">
            {details.map((detail) => (
              <div key={detail.label}>
                <dt className="text-xs text-muted-foreground">{detail.label}</dt>
                <dd className="font-semibold">{detail.value}</dd>
              </div>
            ))}
          </dl>
        </TabsContent>
        <TabsContent value="transactions" className={TAB_CONTENT}>
          {/* Streams in, so the chart doesn't wait for the list */}
          <Suspense fallback={<Skeleton className="h-40" />}>
            <HoldingTransactions holding={holding} accounts={accounts} categories={categories} />
          </Suspense>
        </TabsContent>
      </Tabs>
    </DrawerSheet>
  );
}

async function HoldingTransactions({
  holding,
  ...props
}: {
  holding: HoldingDetail;
  accounts: Account[];
  categories: Category[];
}) {
  const transactionIds = new Set(holding.transactionIds);
  const { data } = await apiQueries.transactions.getTransactions({
    subaccountIds: holding.subaccountIds,
    pageSize: 10_000,
  });
  return (
    <TransactionDayList
      transactions={data.filter((transaction) => transactionIds.has(transaction.id))}
      {...props}
    />
  );
}
