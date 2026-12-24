import Link from 'next/link';
import { Suspense } from 'react';

import { buttonVariants } from '@/components/ui/button';
import { PageContent, PageHeader, PageHeaderTitle } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';

import { MerchantsTable } from './_components/merchants-table';

export default function MerchantsPage() {
  return (
    <>
      <PageHeader>
        <PageHeaderTitle>Merchants</PageHeaderTitle>
        <Link
          href="/dashboard/analytics/categories"
          className={buttonVariants({ variant: 'outline' })}
        >
          Categories
        </Link>
      </PageHeader>

      <PageContent>
        <Suspense fallback={<Skeleton className="h-[650px] w-full" />}>
          <MerchantsTable />
        </Suspense>
      </PageContent>
    </>
  );
}
