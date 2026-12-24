import { Suspense } from 'react';

import { TripSuggestions } from '@/components/trips/trip-suggestions';
import { PageContent, PageHeader, PageHeaderTitle } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';

import { TripsList } from './_components/trips-list';

export default function TripsPage() {
  return (
    <>
      <PageHeader>
        <PageHeaderTitle>Trips</PageHeaderTitle>
      </PageHeader>

      <PageContent>
        <Suspense fallback={null}>
          <TripSuggestions />
        </Suspense>
        <Suspense fallback={<Skeleton className="h-[650px] w-full" />}>
          <TripsList />
        </Suspense>
      </PageContent>
    </>
  );
}
