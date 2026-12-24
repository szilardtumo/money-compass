'use client';
'use no memo';

import { ReactTable, RowData } from '@tanstack/react-table';
import { cn } from 'cn';
import {
  endOfMonth,
  endOfYear,
  format,
  isSameDay,
  startOfMonth,
  startOfToday,
  startOfYear,
  subDays,
  subMonths,
  subYears,
} from 'date-fns';
import { CalendarIcon } from 'lucide-react';
import { useState } from 'react';
import { DateRange } from 'react-day-picker';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Separator } from '@/components/ui/separator';
import { useBreakpoint } from '@/hooks/useBreakpoint';
import { formatDateRange } from '@/lib/utils/formatters';

import { DataTableFeatures } from './use-data-table';

interface DateRangePreset {
  label: string;
  range: () => { from: Date; to: Date };
}

const PRESETS: DateRangePreset[] = [
  {
    label: 'This month',
    range: () => {
      const today = startOfToday();
      return { from: startOfMonth(today), to: today };
    },
  },
  {
    label: 'Last month',
    range: () => {
      const lastMonth = subMonths(startOfToday(), 1);
      return { from: startOfMonth(lastMonth), to: endOfMonth(lastMonth) };
    },
  },
  {
    label: 'Last 30 days',
    range: () => {
      const today = startOfToday();
      return { from: subDays(today, 29), to: today };
    },
  },
  {
    label: 'This year',
    range: () => {
      const today = startOfToday();
      return { from: startOfYear(today), to: today };
    },
  },
  {
    label: 'Last year',
    range: () => {
      const lastYear = subYears(startOfToday(), 1);
      return { from: startOfYear(lastYear), to: endOfYear(lastYear) };
    },
  },
];

function isSameRange(a: DateRange | undefined, b: { from: Date; to: Date }) {
  return !!a?.from && !!a?.to && isSameDay(a.from, b.from) && isSameDay(a.to, b.to);
}

interface DataTableDateRangeFilterProps<TData extends RowData> {
  table: ReactTable<DataTableFeatures, TData>;
  columnId: string;
  title?: string;
  className?: string;
}

export function DataTableDateRangeFilter<TData extends RowData>({
  table,
  columnId,
  title = 'Date',
  className,
}: DataTableDateRangeFilterProps<TData>) {
  // The column object is stable across state changes, so the compiler would cache its reads.
  // Taking `table` (new on every change) re-renders this component, and 'use no memo' re-reads them.
  const column = table.getColumn(columnId)!;
  const value = column.getFilterValue() as DateRange | undefined;

  const isSm = useBreakpoint('sm');
  const today = startOfToday();
  const [month, setMonth] = useState<Date>(() =>
    value?.from ? startOfMonth(value.from) : subMonths(startOfMonth(today), 1),
  );

  const activePreset = PRESETS.find((preset) => isSameRange(value, preset.range()));

  const setRange = (range: DateRange | undefined) => {
    column.setFilterValue(range?.from || range?.to ? range : undefined);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          icon={CalendarIcon}
          className={cn('border-dashed', className)}
        >
          {title}
          {value?.from && (
            <>
              <Separator orientation="vertical" className="mx-2 h-4" />
              <Badge variant="secondary" className="rounded-sm px-1 font-normal">
                {activePreset?.label ??
                  formatDateRange(
                    format(value.from, 'yyyy-MM-dd'),
                    format(value.to ?? value.from, 'yyyy-MM-dd'),
                  )}
              </Badge>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start">
        <div className="flex flex-col sm:flex-row">
          <div className="flex flex-row flex-wrap gap-1 border-b p-2 sm:w-36 sm:flex-col sm:border-r sm:border-b-0">
            {PRESETS.map((preset) => {
              const range = preset.range();
              const isActive = isSameRange(value, range);
              return (
                <Button
                  key={preset.label}
                  variant={isActive ? 'secondary' : 'ghost'}
                  size="sm"
                  className="justify-start font-normal"
                  onClick={() => {
                    setRange(range);
                    setMonth(startOfMonth(range.from));
                  }}
                >
                  {preset.label}
                </Button>
              );
            })}
            {value?.from && (
              <>
                <Separator className="my-1 hidden sm:block" />
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start font-normal text-muted-foreground"
                  onClick={() => setRange(undefined)}
                >
                  Clear
                </Button>
              </>
            )}
          </div>
          <Calendar
            mode="range"
            numberOfMonths={isSm ? 2 : 1}
            captionLayout="dropdown"
            startMonth={new Date(2000, 0)}
            endMonth={new Date(today.getFullYear() + 1, 11)}
            month={month}
            onMonthChange={setMonth}
            selected={value}
            onSelect={setRange}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
