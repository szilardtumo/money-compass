import { connection } from 'next/server';
import { Suspense } from 'react';
import { z } from 'zod';

import { parseSubaccountsParam } from '@/lib/utils/params';
import { formatPeriodParam, isPeriodParam, parsePeriod } from '@/lib/utils/periods';

import { AccountDrawer } from '../_components/account-drawer';
import { CategoryDrawer } from '../_components/category-drawer';
import { DrawerSheetSkeleton } from '../_components/drawer-sheet';
import { HoldingDrawer } from '../_components/holding-drawer';
import { MerchantDrawer } from '../_components/merchant-drawer';
import { TripDrawer } from '../_components/trip-drawer';

/**
 * The drawer of the category, merchant, account, trip or holding in the URL, for its period, on every dashboard page. It
 * matches every path, so it renders again on each navigation and closes when the param is gone.
 */
export default function DrawerPage({ searchParams }: PageProps<'/dashboard/[...path]'>) {
  return (
    <Suspense fallback={null}>
      <Drawer searchParams={searchParams} />
    </Suspense>
  );
}

const uuidSchema = z.uuid();
const parseUuid = (value: unknown) => uuidSchema.safeParse(value).data;

async function Drawer({
  searchParams,
}: {
  searchParams: PageProps<'/dashboard/[...path]'>['searchParams'];
}) {
  const query = await searchParams;
  const accountId = parseUuid(query.account);
  const tripId = parseUuid(query.trip);
  const securityId = parseUuid(query.holding);
  const merchantId = parseUuid(query.merchant);
  const isUncategorized = query.category === 'uncategorized';
  const categoryId = isUncategorized ? null : parseUuid(query.category);

  if (!accountId && !tripId && !securityId && !merchantId && !isUncategorized && !categoryId) {
    return null;
  }

  // Only opt into dynamic current-date evaluation when a drawer is actually open
  await connection();
  const period = isPeriodParam(query.period)
    ? query.period
    : formatPeriodParam(parsePeriod(undefined));
  const subaccountIds = parseSubaccountsParam(query.subaccounts);

  const content = accountId ? (
    <AccountDrawer accountId={accountId} period={period} />
  ) : tripId ? (
    <TripDrawer tripId={tripId} />
  ) : securityId ? (
    <HoldingDrawer securityId={securityId} />
  ) : merchantId ? (
    <MerchantDrawer
      merchantId={merchantId}
      period={period}
      subaccountIds={subaccountIds}
      allTime={query.history === 'all'}
    />
  ) : (
    <CategoryDrawer categoryId={categoryId ?? null} period={period} subaccountIds={subaccountIds} />
  );

  return <Suspense fallback={<DrawerSheetSkeleton />}>{content}</Suspense>;
}
