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
import { formatCurrency } from '@/lib/utils/formatters';
import { getYearlyGains } from '@/server/api/investments/overview';
import { apiQueries } from '@/server/api/queries';

import { ReturnValue } from './returns-card';

export async function YearlyGainsCard() {
  const [history, { mainCurrency }] = await Promise.all([
    apiQueries.investments.getPortfolioHistory(),
    apiQueries.currencies.getMainCurrencyWithMapper(),
  ]);
  const format = (value: number, options: Intl.NumberFormatOptions = {}) =>
    formatCurrency(value, mainCurrency, { maximumFractionDigits: 0, ...options });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Gains by year</CardTitle>
        <CardDescription>
          The change in value minus the money added. The current year runs until today.
        </CardDescription>
      </CardHeader>
      <CardContent>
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
            {getYearlyGains(history).map((row) => (
              <TableRow key={row.year}>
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
      </CardContent>
    </Card>
  );
}
