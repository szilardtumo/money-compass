'use client';

import { FileSpreadsheetIcon, LandmarkIcon, PlusIcon, TrendingUpIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import { AddIntegrationDialogClient, InstitutionOption } from './add-integration-dialog-client';
import { ConnectIbkrDialog } from './connect-ibkr-dialog';
import { ImportKincstarDialog } from './import-kincstar-dialog';

interface AddIntegrationMenuProps {
  /** Undefined while loading, null when loading failed */
  institutions?: InstitutionOption[] | null;
}

export function AddIntegrationMenu({ institutions }: AddIntegrationMenuProps) {
  const [dialog, setDialog] = useState<'bank' | 'ibkr' | 'kincstar' | null>(null);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button icon={PlusIcon}>Add integration</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem
            disabled={!institutions}
            onSelect={() => setDialog('bank')}
            className="items-start gap-2.5 py-2"
          >
            <LandmarkIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="flex flex-col">
              <span className="font-medium">Bank account</span>
              <span className="text-xs text-muted-foreground">
                {institutions === undefined
                  ? 'Loading banks...'
                  : institutions === null
                    ? "Couldn't load the bank list"
                    : 'Sync via Open Banking'}
              </span>
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog('ibkr')} className="items-start gap-2.5 py-2">
            <TrendingUpIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="flex flex-col">
              <span className="font-medium">Interactive Brokers</span>
              <span className="text-xs text-muted-foreground">Sync via Flex Query</span>
            </div>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => setDialog('kincstar')}
            className="items-start gap-2.5 py-2"
          >
            <FileSpreadsheetIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <div className="flex flex-col">
              <span className="font-medium">Magyar Államkincstár</span>
              <span className="text-xs text-muted-foreground">Import WebKincstár exports</span>
            </div>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {institutions && (
        <AddIntegrationDialogClient
          institutions={institutions}
          open={dialog === 'bank'}
          onOpenChange={(open) => !open && setDialog(null)}
        />
      )}
      <ConnectIbkrDialog
        open={dialog === 'ibkr'}
        onOpenChange={(open) => !open && setDialog(null)}
      />
      <ImportKincstarDialog
        open={dialog === 'kincstar'}
        onOpenChange={(open) => !open && setDialog(null)}
      />
    </>
  );
}
