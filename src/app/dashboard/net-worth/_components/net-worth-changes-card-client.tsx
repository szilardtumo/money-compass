'use client';

import { cn } from 'cn';
import { ComponentProps } from 'react';

import {
  getRangeLabel,
  sliceHistory,
  useHistoryRange,
} from '@/components/cards/net-worth-history-card/use-history-range';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BarChart, ChartTooltipContent } from '@/components/ui/chart';
import { formatCurrency, formatPercent } from '@/lib/utils/formatters';
import { formatPeriodLabel, parsePeriod } from '@/lib/utils/periods';

interface NetWorthChangesCardClientProps {
  /** Every month of the history, like "2026-10", the oldest first */
  months: {
    month: string;
    saved: number;
    income: number;
    marketGains: number;
    /** The value of the holdings at the start of the month */
    holdings: number;
    /** Buys minus sells */
    bought: number;
    other: number;
    /** The change of the balances in other currencies with the month-end rates */
    exchangeRates: number;
  }[];
  /** Of the first month of the history */
  firstDate: Date;
  /** Shows the market gains, which are always 0 without investments */
  hasInvestments: boolean;
  mainCurrency: string;
  className?: string;
}

/** `invested` is the value of the holdings at the start plus what was bought */
type Totals = Record<
  'saved' | 'income' | 'marketGains' | 'invested' | 'other' | 'exchangeRates',
  number
>;

const getColor = (value: number) =>
  value > 0 ? 'text-success' : value < 0 ? 'text-destructive' : undefined;

export function NetWorthChangesCardClient({
  months: allMonths,
  firstDate,
  hasInvestments,
  mainCurrency,
  className,
}: NetWorthChangesCardClientProps) {
  const [range] = useHistoryRange();
  // Like the history card, which compares the range's last balance with the one before the range
  const months = sliceHistory(allMonths, range).slice(1);
  const format = (value: number, options: Intl.NumberFormatOptions = {}) =>
    formatCurrency(value, mainCurrency, { maximumFractionDigits: 0, ...options });
  const formatChange = (value: number) => format(value, { signDisplay: 'exceptZero' });
  const percent = (value: number, base: number, options: Intl.NumberFormatOptions = {}) =>
    base > 0 && formatPercent(value / base, { maximumFractionDigits: 1, ...options });
  /** The label, the value, and what it is compared with */
  const getParts = (item: Totals): (readonly [string, number, string | false])[] => [
    [
      'Saved',
      item.saved,
      item.income > 0 && `${percent(item.saved, item.income)} of ${format(item.income)} income`,
    ],
    ...(hasInvestments
      ? ([
          [
            'Market gains',
            item.marketGains,
            item.invested > 0 &&
              `${percent(item.marketGains, item.invested, { signDisplay: 'exceptZero' })} on ${format(item.invested)} in holdings`,
          ],
        ] as const)
      : []),
    ['Transfers and adjustments', item.other, false],
    ['Exchange rates', item.exchangeRates, false],
  ];
  const sum = (key: 'saved' | 'income' | 'marketGains' | 'bought' | 'other' | 'exchangeRates') =>
    months.reduce((total, item) => total + item[key], 0);
  const totals = {
    saved: sum('saved'),
    income: sum('income'),
    marketGains: sum('marketGains'),
    invested: (months[0]?.holdings ?? 0) + sum('bought'),
    other: sum('other'),
    exchangeRates: sum('exchangeRates'),
  };

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Where the change came from</CardTitle>
        <CardDescription>
          The change {getRangeLabel(range, firstDate)}, and each month&apos;s in the chart. Saved is
          income minus spending.{' '}
          {hasInvestments &&
            'Market gains are the change in the value of your holdings, apart from buying and selling them. '}
          Transfers and adjustments are the transactions excluded from analytics, like top-ups from
          accounts you don&apos;t track, currency exchanges and balance corrections. Exchange rates
          is how your cash in other currencies changed as the rates moved, with each month valued at
          its last day&apos;s rate.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <dl
          className={cn(
            'grid gap-4',
            hasInvestments ? 'grid-cols-2 sm:grid-cols-5' : 'grid-cols-2 sm:grid-cols-4',
          )}
        >
          {[
            [
              'Net worth change',
              totals.saved + totals.marketGains + totals.other + totals.exchangeRates,
              false,
            ] as const,
            ...getParts(totals),
          ].map(([label, value, note]) => (
            <div key={label}>
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className={cn('text-lg font-semibold', getColor(value))}>
                {formatChange(value)}
              </dd>
              {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
            </div>
          ))}
        </dl>
        <BarChart
          className="h-56"
          data={months.map((item) => {
            const change = item.saved + item.marketGains + item.other + item.exchangeRates;
            return {
              label: formatPeriodLabel(parsePeriod(item.month), 'short'),
              Increase: change > 0 ? change : null,
              Decrease: change < 0 ? change : null,
              lines: [
                ...getParts({ ...item, invested: item.holdings + item.bought }).map(
                  ([name, value, note]) => [name, formatChange(value), note],
                ),
                ['Net worth change', formatChange(change)],
              ],
            };
          })}
          index="label"
          categories={['Increase', 'Decrease']}
          colors={['var(--success)', 'var(--destructive)']}
          type="stacked"
          valueFormatter={(value) => formatChange(value as number)}
          yAxisWidth={72}
          showGridLines={false}
          showLegend={false}
          customTooltipContent={ChangeTooltip}
        />
      </CardContent>
    </Card>
  );
}

export function ChangeTooltip({
  active,
  payload,
  label,
}: ComponentProps<typeof ChartTooltipContent>) {
  const lines: [string, string, (string | false)?][] | undefined = payload?.[0]?.payload.lines;
  if (!active || !lines) {
    return null;
  }

  return (
    <div className="grid min-w-48 gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <p className="font-medium">{label}</p>
      {lines.map(([name, value, note], index) => (
        <div key={name}>
          <div
            className={cn(
              'flex justify-between gap-3',
              index === lines.length - 1 && 'font-medium',
            )}
          >
            <span className={index < lines.length - 1 ? 'text-muted-foreground' : undefined}>
              {name}
            </span>
            <span className="font-mono tabular-nums">{value}</span>
          </div>
          {note && <p className="text-right text-muted-foreground">{note}</p>}
        </div>
      ))}
    </div>
  );
}
