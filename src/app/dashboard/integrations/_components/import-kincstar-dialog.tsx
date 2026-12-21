'use client';

import { differenceInDays, subDays } from 'date-fns';
import { ExternalLinkIcon } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useActionWithToast } from '@/hooks/useActionWithToast';
import { formatDate } from '@/lib/utils/formatters';
import { apiActions } from '@/server/api/actions';

// WebKincstár keeps its login in the tab's sessionStorage, so every link opens in the same tab. No
// rel="noopener", which would open a new tab on every click. The links change only the hash after
// the login, so the page doesn't reload.
function WebKincstarLink({ path, children }: { path: string; children: React.ReactNode }) {
  return (
    <Button asChild variant="outline" size="sm" icon={ExternalLinkIcon} iconPlacement="right">
      <a href={`https://webkincstar.allamkincstar.gov.hu${path}`} target="webkincstar">
        {children}
      </a>
    </Button>
  );
}

/**
 * Explains how to export the Portfólió and the Történet from WebKincstár, and imports them. The
 * children open the dialog.
 *
 * @param integrationId The connection to import into, or none to connect the exports' login
 * @param lastImportedAt The oldest last import of the connection's accounts, which sets the Történet's
 * start date. Null until every linked account has its history.
 */
export function ImportKincstarDialog({
  children,
  integrationId,
  lastImportedAt,
  open: controlledOpen,
  onOpenChange,
}: {
  integrationId?: string;
  children?: React.ReactNode;
  lastImportedAt?: Date | null;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const open = controlledOpen ?? internalOpen;
  const setOpen = onOpenChange ?? setInternalOpen;
  const [files, setFiles] = useState<File[]>([]);
  const { execute, isPending } = useActionWithToast(apiActions.integrations.importKincstar, {
    loadingToast: 'Importing the WebKincstár exports...',
    successToast: 'WebKincstár exports imported!',
    errorToast: ({ errorMessage }) => ({
      title: 'Failed to import the WebKincstár exports',
      description: errorMessage,
    }),
    onSuccess: () => setOpen(false),
  });

  // A week of overlap catches the rows that closed after the last export
  const from = lastImportedAt && subDays(lastImportedAt, 7);
  const range = !from
    ? 'set the start date to the earliest day the calendar allows'
    : differenceInDays(new Date(), from) < 90
      ? 'keep the default range, Előző 90 nap'
      : `set the start date to ${formatDate(from)} or earlier`;

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setFiles([]);
      }}
    >
      {children && <DialogTrigger asChild>{children}</DialogTrigger>}
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {integrationId ? 'Import from' : 'Connect'} Magyar Államkincstár
          </DialogTitle>
          <DialogDescription>
            Export two files from WebKincstár in Hungarian, on a computer or in your phone&apos;s
            browser. The MobilKincstár app can&apos;t export.
          </DialogDescription>
        </DialogHeader>
        <ol className="flex list-decimal flex-col gap-4 pl-5 text-sm">
          <li className="space-y-2">
            <p>
              Log in to WebKincstár in the tab this button opens. The next buttons open their pages
              in the same tab.
            </p>
            <WebKincstarLink path="/">Open WebKincstár</WebKincstarLink>
          </li>
          <li className="space-y-2">
            <p>
              Open Portfólió részletező on the home page, then click Exportálás. This saves
              portfolio.xls.
            </p>
            <WebKincstarLink path="/#/portfolio">Open Portfólió részletező</WebKincstarLink>
          </li>
          <li className="space-y-2">
            <p>
              Open Történet in the menu, {range}, then click Exportálás. This saves transaction.xls.
            </p>
            <WebKincstarLink path="/#/query_transaction">Open Történet</WebKincstarLink>
          </li>
          <li className="space-y-2">
            <p>Choose both files.</p>
            <Input
              type="file"
              accept=".xls"
              multiple
              aria-label="WebKincstár exports"
              onChange={(event) => setFiles([...(event.target.files ?? [])])}
            />
          </li>
        </ol>
        <DialogFooter>
          <Button
            isLoading={isPending}
            disabled={files.length < 2 || isPending}
            onClick={() => execute({ files, integrationId })}
          >
            Import
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
