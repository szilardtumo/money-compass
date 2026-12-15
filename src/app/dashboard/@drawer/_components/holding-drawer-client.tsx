'use client';

import { format, parseISO } from 'date-fns';
import { useId } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, Tooltip, XAxis, YAxis } from 'recharts';

import { ChartContainer, ChartTooltipContent } from '@/components/ui/chart';
import { formatPrice } from '@/lib/utils/formatters';
import { HoldingDetail } from '@/server/api/investments/overview';

const COLOR = 'var(--chart-1)';
const MARKERS = [
  { key: 'Buy', color: 'var(--success)' },
  { key: 'Sell', color: 'var(--destructive)' },
] as const;

type PricePoint = { date: string; Price: number | null; Buy: number | null; Sell: number | null };

/** The daily closes with a dot at each buy and sell, at its price */
export function PriceChart({ holding }: { holding: HoldingDetail }) {
  const gradientId = useId();
  const points = new Map<string, PricePoint>(
    holding.prices.map(({ date, close }) => [date, { date, Price: close, Buy: null, Sell: null }]),
  );
  for (const trade of holding.trades) {
    const point = points.get(trade.date) ?? {
      date: trade.date,
      Price: null,
      Buy: null,
      Sell: null,
    };
    point[trade.type === 'buy' ? 'Buy' : 'Sell'] = trade.price;
    points.set(trade.date, point);
  }
  const data = [...points.values()].toSorted((a, b) => a.date.localeCompare(b.date));

  return (
    <ChartContainer className="h-56 py-2">
      <ComposedChart data={data} margin={{ top: 5, right: 12, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor={COLOR} stopOpacity={0.3} />
            <stop offset="95%" stopColor={COLOR} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="date"
          tickFormatter={(date: string) => format(parseISO(date), 'MMM yyyy')}
          tickLine={false}
          axisLine={false}
          minTickGap={48}
          tick={{ transform: 'translate(0, 6)' }}
          className="text-xs"
        />
        <YAxis
          domain={['auto', 'auto']}
          // A bond's price moves by hundredths of a percent
          tickFormatter={(value) =>
            formatPrice(value, holding.priceCurrency, holding.kind, {
              maximumFractionDigits: holding.kind === 'bond' ? 2 : 0,
            })
          }
          tickLine={false}
          axisLine={false}
          width={64}
          className="text-xs"
        />
        <Tooltip
          wrapperStyle={{ outline: 'none' }}
          content={(props) => (
            <ChartTooltipContent
              {...props}
              payload={props.payload?.filter((item) => item.value !== null)}
              labelFormatter={(date) => format(parseISO(String(date)), 'd MMM yyyy')}
              valueFormatter={(value) =>
                formatPrice(value as number, holding.priceCurrency, holding.kind)
              }
            />
          )}
        />
        <Area
          dataKey="Price"
          stroke={COLOR}
          strokeWidth={2}
          fill={`url(#${gradientId})`}
          connectNulls
          isAnimationActive={false}
        />
        {MARKERS.map((marker) => (
          <Line
            key={marker.key}
            dataKey={marker.key}
            stroke={marker.color}
            strokeWidth={0}
            dot={{ r: 4, fill: marker.color, stroke: 'var(--background)', strokeWidth: 1.5 }}
            activeDot={false}
            isAnimationActive={false}
          />
        ))}
      </ComposedChart>
    </ChartContainer>
  );
}
