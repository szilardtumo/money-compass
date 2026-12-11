'use client';

import { endOfMonth, max, subMonths } from 'date-fns';
import { useSearchParams } from 'next/navigation';

import { formatDate } from '@/lib/utils/formatters';

export const HISTORY_RANGES = ['6M', '1Y', 'YTD', 'All'] as const;
export type HistoryRange = (typeof HISTORY_RANGES)[number];

/**
 * The range of the net worth page in the URL. It changes the URL without loading the page again.
 */
export function useHistoryRange() {
  const searchParams = useSearchParams();
  const range = HISTORY_RANGES.find((item) => item === searchParams.get('range')) ?? '1Y';
  const setRange = (value: HistoryRange) => {
    const params = new URLSearchParams(searchParams);
    params.set('range', value);
    window.history.replaceState(null, '', `?${params}`);
  };

  return [range, setRange] as const;
}

const getRangeMonths = (range: HistoryRange) =>
  ({ '6M': 6, '1Y': 12, YTD: new Date().getUTCMonth(), All: Infinity })[range];

/**
 * The monthly points of the range. A point is the balance at the end of its month, so the range
 * starts with the one before it.
 */
export function sliceHistory<T>(history: T[], range: HistoryRange) {
  return history.slice(-(getRangeMonths(range) + 2));
}

/**
 * Like "since 30 Nov 2025": the end of the month before the range, which its change compares with.
 * `firstDate` is the first month of the whole history.
 */
export function getRangeLabel(range: HistoryRange, firstDate: Date | undefined) {
  if (!firstDate) {
    return undefined;
  }
  const start =
    range === 'All'
      ? firstDate
      : max([firstDate, subMonths(new Date(), getRangeMonths(range) + 1)]);
  return `since ${formatDate(endOfMonth(start), 'd MMM yyyy')}`;
}
