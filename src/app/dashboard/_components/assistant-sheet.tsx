'use client';

import { Maximize2Icon, SparklesIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

// Lazy-loaded so react-markdown, remark-gfm, and the chat UI aren't shipped on every route
const FinanceChat = dynamic(
  () => import('@/app/dashboard/assistant/_components/finance-chat').then((mod) => mod.FinanceChat),
  {
    loading: () => (
      <div className="flex h-full flex-col gap-3">
        <Skeleton className="min-h-0 flex-1" />
        <Skeleton className="h-20 w-full shrink-0" />
      </div>
    ),
  },
);

interface AssistantSheetProps {
  isConfigured: boolean;
}

/**
 * Global AI assistant bubble anchored in the page header so it's 1-click accessible
 * from every dashboard page without floating over page content.
 */
export function AssistantSheet({ isConfigured }: AssistantSheetProps) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);

  if (pathname === '/dashboard/assistant') {
    return null;
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <SheetTrigger asChild>
            <Button
              variant="outline"
              size="icon"
              aria-label="Open AI Assistant"
              className="shrink-0 rounded-full text-primary hover:text-primary"
            >
              <SparklesIcon className="size-4" />
            </Button>
          </SheetTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">AI Assistant</TooltipContent>
      </Tooltip>

      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl">
        <SheetHeader className="flex-row items-center justify-between border-b px-4 py-3 pr-12">
          <div className="flex items-center gap-2">
            <SparklesIcon className="size-4 text-primary" />
            <SheetTitle className="text-base">Assistant</SheetTitle>
            <SheetDescription className="sr-only">
              Ask questions about your finances or categorize transactions.
            </SheetDescription>
          </div>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                asChild
                variant="ghost"
                size="icon-sm"
                aria-label="Open full page"
                onClick={() => setOpen(false)}
              >
                <Link href="/dashboard/assistant">
                  <Maximize2Icon className="size-3.5" />
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Open full page</TooltipContent>
          </Tooltip>
        </SheetHeader>

        <div className="min-h-0 flex-1 p-4">
          <FinanceChat isConfigured={isConfigured} embedded />
        </div>
      </SheetContent>
    </Sheet>
  );
}
