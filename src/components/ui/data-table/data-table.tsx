'use client';

import { ReactTable, RowData, flexRender } from '@tanstack/react-table';
import { cn } from 'cn';
import { ChevronUpIcon, ChevronsUpDownIcon } from 'lucide-react';

import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Toggle } from '@/components/ui/toggle';

import { DataTableFeatures } from './use-data-table';

interface DataTableProps<TData extends RowData> {
  table: ReactTable<DataTableFeatures, TData>;
  emptyMessage?: string;
  enableRowSelection?: boolean;
  onRowClick?: (row: TData) => void;
}

export function DataTable<TData extends RowData>({
  table,
  emptyMessage = 'No results.',
  enableRowSelection = false,
  onRowClick,
}: DataTableProps<TData>) {
  return (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {enableRowSelection && (
                <TableHead className="w-8">
                  <Checkbox
                    checked={
                      table.getIsAllPageRowsSelected() ||
                      (table.getIsSomePageRowsSelected() && 'indeterminate')
                    }
                    onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
                    aria-label="Select all"
                  />
                </TableHead>
              )}
              {headerGroup.headers.map((header) => {
                return (
                  <TableHead
                    key={header.id}
                    className={cn(
                      header.column.columnDef.meta?.align === 'right' && 'text-right *:ml-auto',
                      header.column.columnDef.meta?.align === 'center' && 'text-center *:mx-auto',
                    )}
                  >
                    {header.isPlaceholder ? null : header.column.getCanSort() ? (
                      <Toggle
                        className="flex items-center gap-1 px-2 -mx-2"
                        pressed={!!header.column.getIsSorted()}
                        onPressedChange={() => header.column.toggleSorting()}
                      >
                        {flexRender(header.column.columnDef.header, header.getContext())}
                        {header.column.getIsSorted() ? (
                          <ChevronUpIcon
                            className={cn(
                              'size-4 transition-transform',
                              header.column.getIsSorted() === 'desc' && 'rotate-180',
                            )}
                          />
                        ) : (
                          <ChevronsUpDownIcon className="size-4" />
                        )}
                      </Toggle>
                    ) : (
                      flexRender(header.column.columnDef.header, header.getContext())
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows?.length ? (
            table.getRowModel().rows.map((row) => (
              <TableRow
                key={row.id}
                data-state={row.getIsSelected() && 'selected'}
                tabIndex={onRowClick ? 0 : undefined}
                className={cn(onRowClick && 'cursor-pointer')}
                onClick={
                  onRowClick &&
                  ((event) => {
                    // Clicks on buttons, links and their portals, like menus and dialogs, are theirs
                    const target = event.target as Element;
                    if (
                      event.currentTarget.contains(target) &&
                      !target.closest('a, button, input')
                    ) {
                      onRowClick(row.original);
                    }
                  })
                }
                onKeyDown={
                  onRowClick &&
                  ((event) => {
                    if (
                      (event.key === 'Enter' || event.key === ' ') &&
                      event.target === event.currentTarget
                    ) {
                      event.preventDefault();
                      onRowClick(row.original);
                    }
                  })
                }
              >
                {enableRowSelection && (
                  <TableCell>
                    <Checkbox
                      checked={row.getIsSelected()}
                      onCheckedChange={(value) => row.toggleSelected(!!value)}
                      aria-label="Select row"
                    />
                  </TableCell>
                )}
                {row.getVisibleCells().map((cell) => (
                  <TableCell
                    key={cell.id}
                    className={cn(
                      cell.column.columnDef.meta?.align === 'right' && 'text-right *:ml-auto',
                      cell.column.columnDef.meta?.align === 'center' && 'text-center *:mx-auto',
                    )}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))
          ) : (
            <TableRow>
              <TableCell
                colSpan={table.getAllColumns().length + (enableRowSelection ? 1 : 0)}
                className="h-24 text-center text-muted-foreground"
              >
                {emptyMessage}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
    </div>
  );
}
