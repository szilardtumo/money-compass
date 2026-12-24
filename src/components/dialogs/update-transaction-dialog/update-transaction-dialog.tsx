'use client';

import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

import { UpdateTransactionForm } from '../transaction-form';
import { useUpdateTransactionDialog } from './update-transaction-dialog-context';

export function UpdateTransactionDialog() {
  const { isOpen, internal } = useUpdateTransactionDialog();

  if (!internal.defaultValues) {
    return null;
  }

  return (
    <Dialog open={isOpen} onOpenChange={internal.setIsOpen}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Update transaction</DialogTitle>
        </DialogHeader>

        <UpdateTransactionForm
          currency={internal.defaultValues?.currency}
          defaultValues={internal.defaultValues}
          onSuccess={() => internal.setIsOpen(false)}
        />
      </DialogContent>
    </Dialog>
  );
}
