import { PageContent, PageHeader } from '@/components/ui/page-layout';
import { Skeleton } from '@/components/ui/skeleton';

// Keeps a suspending page inside the main panel, so it doesn't fall back to the root loading
// screen and unmount the resizable panels
export default function Loading() {
  return (
    <>
      <PageHeader>
        <Skeleton className="h-7 w-36" />
      </PageHeader>
      <PageContent>
        <Skeleton className="h-[360px]" />
      </PageContent>
    </>
  );
}
