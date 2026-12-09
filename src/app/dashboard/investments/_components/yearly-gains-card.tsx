import { cn } from 'cn';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatCurrency, formatPercent } from '@/lib/utils/formatters';
import { getYearlyGains } from '@/server/api/investments/overview';
import { apiQueries } from '@/server/api/queries';

export async function YearlyGainsCard() {
  const [history, accounts, { mainCurrency }] = await Promise.all([
    apiQueries.investments.getPortfolioHistory(),
    apiQueries.investments.getAccountHistories(),
    apiQueries.currencies.getMainCurrencyWithMapper(),
  ]);
  const format = (value: number, options: Intl.NumberFormatOptions = {}) =>
    formatCurrency(value, mainCurrency, { maximumFractionDigits: 0, ...options });
  const tabs = [
    { id: 'all', name: 'All accounts', history },
    ...(accounts.length > 1 ? accounts : []),
  ];

  return (
    <Card>
      <CardHeader>
        <CardTitle>Gains by year</CardTitle>
        <CardDescription>
          The change in value minus the money added, until today for the current year. The return is
          money-weighted and yearly for all time.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="all">
          {tabs.length > 1 && (
            <TabsList>
              {tabs.map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id}>
                  {tab.name}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          {tabs.map((tab) => (
            <TabsContent key={tab.id} value={tab.id}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Year</TableHead>
                    <TableHead className="text-right">Start value</TableHead>
                    <TableHead className="text-right">Money added</TableHead>
                    <TableHead className="text-right">End value</TableHead>
                    <TableHead className="text-right">Gain</TableHead>
                    <TableHead className="text-right">Return</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {getYearlyGains(tab.history).map((row) => (
                    <TableRow
                      key={row.year}
                      className={cn(row.year === 'All time' && 'border-t-2 font-medium')}
                    >
                      <TableCell className="font-medium">{row.year}</TableCell>
                      <TableCell className="text-right">{format(row.startValue)}</TableCell>
                      <TableCell className="text-right">
                        {format(row.added, { signDisplay: 'exceptZero' })}
                      </TableCell>
                      <TableCell className="text-right">{format(row.endValue)}</TableCell>
                      <TableCell
                        className={cn(
                          'text-right',
                          row.gain > 0 && 'text-success',
                          row.gain < 0 && 'text-destructive',
                        )}
                      >
                        {format(row.gain, { signDisplay: 'exceptZero' })}
                      </TableCell>
                      <TableCell className="text-right">
                        <ReturnValue value={row.return} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TabsContent>
          ))}
        </Tabs>
      </CardContent>
    </Card>
  );
}

function ReturnValue({ value }: { value: number | null }) {
  if (value === null) {
    return (
      <Tooltip>
        <TooltipTrigger className="cursor-help text-muted-foreground">–</TooltipTrigger>
        <TooltipContent>
          No return for this period. It needs money put in and a value at the end.
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <span className={cn(value > 0 && 'text-success', value < 0 && 'text-destructive')}>
      {formatPercent(value, { maximumFractionDigits: 1, signDisplay: 'exceptZero' })}
    </span>
  );
}
