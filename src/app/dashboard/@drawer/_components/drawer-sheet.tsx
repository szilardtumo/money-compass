'use client';

import { useSearchParams } from 'next/navigation';
import { ReactNode, useLayoutEffect, useState } from 'react';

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
import { Skeleton } from '@/components/ui/skeleton';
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
  // Closes at once while the URL updates, and resets once searchParams changes so React's
  // <Activity> cache preservation never leaves a reopened drawer stuck closed.
  const [closingParams, setClosingParams] = useState<string>();
  if (closingParams !== undefined && closingParams !== searchParams) {
    setClosingParams(undefined);
  }
  // Reset when unmounted or hidden inside React's <Activity> so reopening the same URL works.
  useLayoutEffect(() => () => setClosingParams(undefined), []);
  const format = (value: number) =>
    formatCurrency(value, mainCurrency, { maximumFractionDigits: 0 });
  const selected = period && parsePeriod(period);

  return (
    <Sheet
      open={closingParams !== searchParams}
      onOpenChange={(open) => {
        if (!open) {
          setClosingParams(searchParams);
          navigate(getDrawerHref(null));
        }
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

/**
 * Shown immediately when a drawer URL param is present while the drawer's server queries stream in.
 */
export function DrawerSheetSkeleton() {
  const navigate = useNavigate();
  const getDrawerHref = useDrawerHref();

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) {
          navigate(getDrawerHref(null));
        }
      }}
    >
      <SheetContent className="w-full gap-0 sm:max-w-xl">
        <SheetHeader className="gap-4 pr-12">
          <div className="flex items-center gap-3">
            <Skeleton className="size-9 shrink-0 rounded-md" />
            <div className="flex-1 space-y-2">
              <SheetTitle className="sr-only">Loading details</SheetTitle>
              <SheetDescription className="sr-only">Loading drawer content</SheetDescription>
              <Skeleton className="h-5 w-40" />
              <Skeleton className="h-3.5 w-56" />
            </div>
          </div>
          <div className="flex gap-6">
            <Skeleton className="h-10 w-28" />
            <Skeleton className="h-10 w-28" />
          </div>
        </SheetHeader>
        <div className="flex flex-col gap-3 px-4 pb-4">
          <Skeleton className="h-9 w-48" />
          <Skeleton className="h-44 w-full" />
          <Skeleton className="h-32 w-full" />
        </div>
      </SheetContent>
    </Sheet>
  );
}
