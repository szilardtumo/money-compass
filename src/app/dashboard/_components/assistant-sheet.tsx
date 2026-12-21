'use client';

import { Chat } from '@ai-sdk/react';
import { DefaultChatTransport, UIMessage } from 'ai';
import { Maximize2Icon, SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { FinanceChat } from '@/app/dashboard/assistant/_components/finance-chat';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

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
  const [chat] = useState(
    () =>
      new Chat<UIMessage>({
        transport: new DefaultChatTransport({ api: '/api/chat' }),
      }),
  );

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
          <FinanceChat isConfigured={isConfigured} embedded chat={chat} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
