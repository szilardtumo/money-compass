import { LandmarkIcon } from 'lucide-react';
import { Suspense } from 'react';

import { ErrorBoundary } from '@/components/ui/error-boundary';
import { PageContent, PageHeader, PageHeaderTitle } from '@/components/ui/page-layout';
import {
  PlaceholderArea,
  PlaceholderAreaDescription,
  PlaceholderAreaTitle,
} from '@/components/ui/placeholder-area';
import { Skeleton } from '@/components/ui/skeleton';
import { apiQueries } from '@/server/api/queries';

import { AddIntegrationDialog } from './_components/add-integration-dialog';
import { AddIntegrationMenu } from './_components/add-integration-menu';
import { IntegrationCard } from './_components/integration-card';
import { IntegrationErrorToaster } from './_components/integration-error-toaster';

// For the server actions on the page: an IBKR sync downloads up to 4 statements
export const maxDuration = 300;

export default function IntegrationsPage() {
  return (
    <>
      <PageHeader>
        <PageHeaderTitle>Integrations</PageHeaderTitle>
        <ErrorBoundary fallback={<AddIntegrationMenu institutions={null} />}>
          <Suspense fallback={<AddIntegrationMenu institutions={undefined} />}>
            <AddIntegrationDialog />
          </Suspense>
        </ErrorBoundary>
      </PageHeader>

      <PageContent>
        <Suspense>
          <IntegrationErrorToaster />
        </Suspense>

        <Suspense fallback={<Skeleton className="h-56 w-full" />}>
          <IntegrationsList />
        </Suspense>
      </PageContent>
    </>
  );
}

async function IntegrationsList() {
  const [integrations, accounts, correctionCounts] = await Promise.all([
    apiQueries.integrations.getIntegrations(),
    apiQueries.accounts.getAccounts(),
    apiQueries.integrations.getCorrectionCounts(),
  ]);

  const linkedSubaccountIds = new Set(
    integrations.flatMap((integration) =>
      integration.accounts.flatMap((account) => account.subaccountId ?? []),
    ),
  );

  if (!integrations.length) {
    return (
      <PlaceholderArea className="h-72">
        <LandmarkIcon className="size-10 text-muted-foreground" />
        <PlaceholderAreaTitle>No integrations.</PlaceholderAreaTitle>
        <PlaceholderAreaDescription>
          Connect a bank or IBKR, or connect Államkincstár, to sync the transactions of your
          accounts.
        </PlaceholderAreaDescription>
      </PlaceholderArea>
    );
  }

  return (
    <>
      {integrations.map((integration) => (
        <IntegrationCard
          key={integration.id}
          integration={integration}
          accounts={accounts}
          linkedSubaccountIds={linkedSubaccountIds}
          correctionCounts={correctionCounts}
        />
      ))}
    </>
  );
}
