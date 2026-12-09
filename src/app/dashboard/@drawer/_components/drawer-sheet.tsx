'use client';

import { useSearchParams } from 'next/navigation';
import { ReactNode, useState } from 'react';

import { useDrawerHref } from '@/components/drawers/drawer-link';
import { useNavigate } from '@/components/navigation-progress';
import { PeriodPicker } from '@/components/period-picker';
import { PriceChangeBadge } from '@/components/ui/price-change-badge';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Sparkline } from '@/components/ui/sparkline';
import { formatCurrency } from '@/lib/utils/formatters';
import { parsePeriod } from '@/lib/utils/periods';

/** The tabs of a drawer scroll on their own, under its header */
export const TAB_CONTENT = 'min-h-0 overflow-y-auto px-4 pb-4';

interface DrawerSheetProps {
  icon: ReactNode;
  color: string;
  title: string;
  description: ReactNode;
  /** Usually a menu, next to the title */
  actions?: ReactNode;
  /** Like "2026-10" or "2026", for a drawer that follows a period */
  period?: string;
  /** The figures under the period picker, in the main currency, with an optional change like 0.1 */
  stats: { label: string; value: number; change?: number }[];
  /** A bar per month of the period's year, in the main currency */
  chart?: number[];
  mainCurrency: string;
  children: ReactNode;
}

/**
 * The layout of the drawers: the header with the period and its totals, then the content. Closing
 * it removes the drawer from the URL.
 */
export function DrawerSheet({
  icon,
  color,
  title,
  description,
  actions,
  period,
  stats,
  chart,
  mainCurrency,
  children,
}: DrawerSheetProps) {
  const navigate = useNavigate();
  const getDrawerHref = useDrawerHref();
  const searchParams = useSearchParams().toString();
  // Closes at once, while the page renders again without the drawer. Another drawer opened in the
  // meantime has other params, so it shows.
  const [closedAt, setClosedAt] = useState<string>();
  const format = (value: number) =>
    formatCurrency(value, mainCurrency, { maximumFractionDigits: 0 });
  const selected = period && parsePeriod(period);

  return (
    <Sheet
      open={closedAt !== searchParams}
      onOpenChange={() => {
        setClosedAt(searchParams);
        navigate(getDrawerHref(null));
      }}
    >
      <SheetContent className="w-full gap-0 sm:max-w-xl">
        <SheetHeader className="gap-4 pr-12">
          <div className="flex items-center gap-3">
            <span
              className="flex size-9 shrink-0 items-center justify-center rounded-md"
              style={{ backgroundColor: `color-mix(in srgb, ${color} 18%, transparent)` }}
            >
              {icon}
            </span>
            <div className="mr-auto min-w-0">
              <SheetTitle className="truncate">{title}</SheetTitle>
              <SheetDescription asChild>
                <div>{description}</div>
              </SheetDescription>
            </div>
            {actions}
          </div>
          {period && <PeriodPicker period={period} className="justify-between" />}
          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
            {stats.map((stat) => (
              <div key={stat.label}>
                <p className="text-xs text-muted-foreground">{stat.label}</p>
                <p className="flex items-center gap-2 text-xl font-semibold">
                  {format(stat.value)}
                  {stat.change !== undefined && <PriceChangeBadge percent={stat.change} />}
                </p>
              </div>
            ))}
            {chart && selected && (
              <div className="ml-auto">
                <Sparkline
                  values={chart}
                  color={color}
                  width={168}
                  height={40}
                  // The month in its year, else the whole year
                  highlight={selected.unit === 'month' ? selected.month : null}
                />
              </div>
            )}
          </div>
        </SheetHeader>

        {children}
      </SheetContent>
    </Sheet>
  );
}
