'use client';

import { cn } from 'cn';
import { ComponentProps } from 'react';

import {
  getRangeLabel,
  sliceHistory,
  useHistoryRange,
} from '@/components/cards/net-worth-history-card/use-history-range';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { BarChart, ChartTooltipContent, chartColors } from '@/components/ui/chart';
import { formatCurrency, formatPercent, getChangeColor } from '@/lib/utils/formatters';
import { formatPeriodLabel, parsePeriod } from '@/lib/utils/periods';
import { sumBy } from '@/lib/utils/sum-by';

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
  const formatCompact = (value: number) =>
    format(value, { notation: 'compact', maximumFractionDigits: 1 });
  const percent = (value: number, base: number, options: Intl.NumberFormatOptions = {}) =>
    base > 0 && formatPercent(value / base, { maximumFractionDigits: 1, ...options });
  /** Each source of the change, with what it is and what it is compared with */
  const getParts = (item: Totals) => [
    {
      label: 'Saved',
      hint: 'Income minus spending',
      value: item.saved,
      note:
        item.income > 0 &&
        `${percent(item.saved, item.income)} of ${formatCompact(item.income)} income`,
    },
    ...(hasInvestments
      ? [
          {
            label: 'Market gains',
            hint: 'Holdings gaining value, apart from buys and sells',
            value: item.marketGains,
            note:
              item.invested > 0 &&
              `${percent(item.marketGains, item.invested, { signDisplay: 'exceptZero' })} on ${formatCompact(item.invested)} held`,
          },
        ]
      : []),
    {
      label: 'Transfers and adjustments',
      hint: "Top-ups from accounts you don't track, exchanges and balance corrections",
      value: item.other,
    },
    {
      label: 'Exchange rates',
      hint: 'Cash in other currencies, revalued at month-end rates',
      value: item.exchangeRates,
    },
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
  const parts = getParts(totals);
  const total = sumBy(parts, (part) => part.value);

  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle>Where the change came from</CardTitle>
        <CardDescription>
          Your net worth change {getRangeLabel(range, firstDate)}, split by source. Hover a month
          for its breakdown.
        </CardDescription>
      </CardHeader>
      <CardContent className="@container flex flex-col gap-6">
        <div>
          <p className="text-xs text-muted-foreground">Net worth change</p>
          <p className={cn('text-3xl font-semibold tabular-nums', getChangeColor(total))}>
            {formatChange(total)}
          </p>
        </div>
        <dl className="grid grid-cols-2 gap-3 @2xl:auto-cols-fr @2xl:grid-flow-col">
          {parts.map((part, index) => (
            <div key={part.label} className="flex flex-col gap-1 rounded-lg border p-3">
              <dt className="flex items-center gap-2 text-xs font-medium">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: chartColors[index] }}
                />
                {part.label}
              </dt>
              <dd className={cn('text-lg font-semibold tabular-nums', getChangeColor(part.value))}>
                {formatChange(part.value)}
              </dd>
              {part.note && <dd className="text-xs">{part.note}</dd>}
              <dd className="text-xs text-muted-foreground">{part.hint}</dd>
            </div>
          ))}
        </dl>
        <BarChart
          className="h-56"
          data={months.map((item) => {
            const monthParts = getParts({ ...item, invested: item.holdings + item.bought });
            const change = sumBy(monthParts, (part) => part.value);
            return {
              label: formatPeriodLabel(parsePeriod(item.month), 'short'),
              Increase: change > 0 ? change : null,
              Decrease: change < 0 ? change : null,
              lines: [
                ...monthParts.map((part, index) => [
                  part.label,
                  formatChange(part.value),
                  part.note,
                  chartColors[index],
                ]),
                ['Net worth change', formatChange(change)],
              ],
            };
          })}
          index="label"
          categories={['Increase', 'Decrease']}
          colors={['var(--success)', 'var(--destructive)']}
          type="stacked"
          valueFormatter={(value) =>
            (value as number).toLocaleString('en-US', {
              notation: 'compact',
              maximumFractionDigits: 1,
            })
          }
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
  const lines: [string, string, (string | false)?, string?][] | undefined =
    payload?.[0]?.payload.lines;
  if (!active || !lines) {
    return null;
  }

  return (
    <div className="grid min-w-48 gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl">
      <p className="font-medium">{label}</p>
      {lines.map(([name, value, note, color], index) => (
        <div key={name}>
          <div
            className={cn(
              'flex justify-between gap-3',
              index === lines.length - 1 && 'font-medium',
            )}
          >
            <span
              className={cn(
                'flex items-center gap-1.5',
                index < lines.length - 1 && 'text-muted-foreground',
              )}
            >
              {color && <span className="size-2 rounded-full" style={{ backgroundColor: color }} />}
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
