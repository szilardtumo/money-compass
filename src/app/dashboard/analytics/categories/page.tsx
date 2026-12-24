import { Suspense } from 'react';

import { PageContent, PageHeader, PageHeaderTitle } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';

import { CategoriesList } from './_components/categories-list';

export default function CategoriesPage() {
  return (
    <>
      <PageHeader>
        <PageHeaderTitle>Categories</PageHeaderTitle>
      </PageHeader>

      <PageContent>
        <Suspense fallback={<Skeleton className="h-[650px] w-full" />}>
          <CategoriesList />
        </Suspense>
      </PageContent>
    </>
  );
}
