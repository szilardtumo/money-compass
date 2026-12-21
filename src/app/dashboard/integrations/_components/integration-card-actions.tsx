'use client';

import { min } from 'date-fns';
import { RefreshCwIcon, UploadIcon } from 'lucide-react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { useActionWithToast } from '@/hooks/useActionWithToast';
import { Integration } from '@/lib/types/integrations.types';
import { apiActions } from '@/server/api/actions';

import { ConnectIbkrDialog } from './connect-ibkr-dialog';
import { ImportKincstarDialog } from './import-kincstar-dialog';

interface IntegrationCardActionsProps {
  integration: Integration;
  canSyncAll: boolean;
}

export function IntegrationCardActions({ integration, canSyncAll }: IntegrationCardActionsProps) {
  const { execute: executeSyncAll, isPending: isSyncAllPending } = useActionWithToast(
    apiActions.integrations.syncIntegration,
    {
      loadingToast: 'Syncing all accounts...',
      successToast: ({ data }) =>
        data.failed
          ? `Synced ${data.synced} of ${data.synced + data.failed} accounts (${data.failed} failed).`
          : `Synced ${data.synced} account${data.synced === 1 ? '' : 's'}!`,
      errorToast: ({ errorMessage }) => ({
        title: 'Failed to sync accounts',
        description: errorMessage,
      }),
    },
  );
  const { execute: executeRenew, isPending: isRenewPending } = useActionWithToast(
    apiActions.integrations.startIntegrationAuth,
    {
      loadingToast: 'Connecting to the bank...',
      errorToast: ({ errorMessage }) => ({
        title: 'Failed to connect to the bank',
        description: errorMessage,
      }),
      onSuccess: ({ data }) => window.location.assign(data.url),
    },
  );
  const { execute: executeCreate, isPending: isCreatePending } = useActionWithToast(
    apiActions.integrations.createInvestmentAccounts,
    {
      loadingToast: 'Creating investment account...',
      successToast: 'Investment account created!',
      errorToast: ({ errorMessage }) => ({
        title: 'Failed to create the investment account',
        description: errorMessage,
      }),
    },
  );
  const { execute: executeDelete } = useActionWithToast(apiActions.integrations.deleteIntegration, {
    loadingToast: 'Deleting integration...',
    successToast: 'Integration deleted!',
    errorToast: ({ errorMessage }) => ({
      title: 'Failed to delete integration',
      description: errorMessage,
    }),
  });

  // A linked account without syncedFrom doesn't have its history yet
  const linked = integration.accounts.filter((account) => account.subaccountId);
  const lastImportedAt =
    linked.length && linked.every((account) => account.syncedFrom)
      ? min(linked.map((account) => account.lastSyncedAt!))
      : null;

  return (
    <div className="flex w-full flex-wrap items-center gap-2 sm:gap-4">
      {integration.provider !== 'kincstar' && linked.length > 0 && (
        <Button
          variant="outline"
          icon={RefreshCwIcon}
          isLoading={isSyncAllPending}
          disabled={!canSyncAll || isSyncAllPending}
          onClick={() => executeSyncAll(integration.id)}
        >
          Sync all
        </Button>
      )}
      {integration.provider === 'kincstar' && (
        <ImportKincstarDialog integrationId={integration.id} lastImportedAt={lastImportedAt}>
          <Button variant="outline" icon={UploadIcon}>
            Import
          </Button>
        </ImportKincstarDialog>
      )}
      {integration.provider === 'ibkr_flex' &&
        integration.accounts.some((account) => !account.subaccountId) && (
          <Button
            variant="outline"
            isLoading={isCreatePending}
            disabled={isCreatePending}
            onClick={() => executeCreate(integration.id)}
          >
            Create investment account
          </Button>
        )}

      {integration.status !== 'active' && integration.provider === 'ibkr_flex' && (
        <ConnectIbkrDialog>
          <Button>Renew access</Button>
        </ConnectIbkrDialog>
      )}
      {integration.status !== 'active' && integration.provider === 'enable_banking' && (
        <Button
          isLoading={isRenewPending}
          disabled={isRenewPending}
          onClick={() =>
            executeRenew({
              institution: {
                name: integration.institutionName,
                country: integration.institutionCountry,
              },
              integrationId: integration.id,
            })
          }
        >
          Renew access
        </Button>
      )}

      <AlertDialog>
        <AlertDialogTrigger asChild>
          <Button variant="destructive" className="ml-auto">
            Delete
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Are you sure you want to delete this integration?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes the bank&apos;s access and stops syncing transactions. The synced
              transactions stay in your subaccounts.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => executeDelete(integration.id)}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
