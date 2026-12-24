import { Suspense } from 'react';

import { PageContent, PageHeader, PageHeaderTitle } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';

import { AnalyticsContent } from './_components/analytics-content';

export default function AnalyticsPage({ searchParams }: PageProps<'/dashboard/analytics'>) {
  return (
    <>
      <PageHeader>
        <PageHeaderTitle>Analytics</PageHeaderTitle>
      </PageHeader>

      <PageContent>
        <Suspense fallback={<Skeleton className="h-[720px]" />}>
          <AnalyticsContent searchParams={searchParams} />
        </Suspense>
      </PageContent>
    </>
  );
}
