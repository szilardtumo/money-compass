'use client';

import { MenuIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { ResizableHandle, ResizablePanel } from '@/components/ui/resizable';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';

/**
 * Renders a single server-rendered navbar tree in both the desktop resizable panel and the
 * auto-closing mobile sheet, so RSC queries and payload are only executed and serialized once.
 */
export function NavbarShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [openOn, setOpenOn] = useState<string | null>(null);

  if (openOn !== null && openOn !== pathname) {
    setOpenOn(null);
  }
  const open = openOn === pathname;

  return (
    <>
      {/* Mobile */}
      <div className="absolute top-0 left-0 z-10 sm:hidden">
        <Sheet open={open} onOpenChange={(nextOpen) => setOpenOn(nextOpen ? pathname : null)}>
          <SheetTrigger asChild>
            <Button
              size="icon"
              variant="outline"
              aria-label="Open navigation menu"
              className="m-[10px]"
            >
              <MenuIcon className="size-4" />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="p-6">
            <SheetTitle className="sr-only">Navigation</SheetTitle>
            {children}
          </SheetContent>
        </Sheet>
      </div>

      {/* Desktop */}
      <ResizablePanel
        id="navbar-panel"
        defaultSize="20%"
        minSize="15%"
        maxSize="30%"
        className="hidden sm:flex"
      >
        {children}
      </ResizablePanel>
      <ResizableHandle withHandle className="hidden sm:flex" />
    </>
  );
}
