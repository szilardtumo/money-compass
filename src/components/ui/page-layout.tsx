import { cn } from 'cn';
import * as React from 'react';

import { Separator } from '@/components/ui/separator';

function PageLayout({ className, ...props }: React.ComponentProps<'main'>) {
  return <main className={cn('relative flex flex-col', className)} {...props} />;
}

function PageHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <>
      <div
        className={cn(
          'ml-12 flex h-14 min-w-0 items-center justify-between gap-2 px-4 pr-16 sm:ml-0',
          className,
        )}
        {...props}
      />
      <Separator />
    </>
  );
}

function PageHeaderTitle({ className, ...props }: React.ComponentProps<'h1'>) {
  // eslint-disable-next-line jsx-a11y/heading-has-content
  return <h1 className={cn('mr-auto truncate text-xl font-bold', className)} {...props} />;
}

function PageContent({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('m-4 flex flex-col gap-4', className)} {...props} />;
}

export { PageLayout, PageHeader, PageHeaderTitle, PageContent };
