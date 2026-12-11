import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Metric } from '@/components/ui/metric';
import { PriceChangeBadge } from '@/components/ui/price-change-badge';
import { formatCurrency, getChangeRatio } from '@/lib/utils/formatters';
import { PortfolioSummary } from '@/server/api/investments/overview';

export function PortfolioMetrics({ summary }: { summary: PortfolioSummary }) {
  const format = (value: number, signed = false) =>
    formatCurrency(value, summary.mainCurrency, signed ? { signDisplay: 'exceptZero' } : {});
  const totalGain = summary.totalValue - summary.netInvested;
  const metrics = [
    {
      label: 'Total value',
      value: format(summary.totalValue),
      caption: `${format(summary.holdingsValue)} in holdings, ${format(summary.cash)} in cash`,
    },
    {
      label: 'Net invested',
      value: format(summary.netInvested),
      caption: 'Deposits minus withdrawals, at the exchange rate of each day',
    },
    {
      label: 'Total gain',
      value: format(totalGain, true),
      change: getChangeRatio(totalGain, summary.netInvested),
      caption: 'Total value minus net invested',
    },
    {
      label: 'Since previous close',
      value: format(summary.dayChange, true),
      change: getChangeRatio(summary.dayChange, summary.holdingsValue - summary.dayChange),
      caption: 'Of the holdings',
    },
  ];

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {metrics.map((metric) => (
        <Card key={metric.label}>
          <CardHeader>
            <CardTitle className="text-sm font-medium text-muted-foreground">
              {metric.label}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-wrap items-center gap-2">
              <Metric>{metric.value}</Metric>
              {metric.change !== undefined && <PriceChangeBadge percent={metric.change} />}
            </div>
            <p className="text-xs text-muted-foreground">{metric.caption}</p>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}
