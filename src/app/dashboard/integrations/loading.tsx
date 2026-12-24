import { PageContent, PageHeader } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';

export default function Loading() {
  return (
    <>
      <PageHeader>
        <Skeleton className="h-7 w-36" />
      </PageHeader>
      <PageContent>
        <Skeleton className="h-[300px]" />
        <Skeleton className="h-[300px]" />
      </PageContent>
    </>
  );
}
