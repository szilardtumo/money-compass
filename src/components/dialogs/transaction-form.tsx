'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { isFuture, startOfDay } from 'date-fns';
import { ReactNode } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { CurrencyInput } from '@/components/ui/currency-input';
import { DatePicker } from '@/components/ui/date-picker';
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { Selectbox } from '@/components/ui/selectbox';
import { useHookFormActionWithToast } from '@/hooks/useActionWithToast';
import { Account } from '@/lib/types/accounts.types';
import { TRADE_TYPES, TRANSACTION_TYPE_OPTIONS } from '@/lib/types/transactions.types';
import { createTransactionSchema, updateTransactionSchema } from '@/lib/validation/transactions';
import { apiActions } from '@/server/api/actions';

type CreateFormFields = z.infer<typeof createTransactionSchema>;
type UpdateFormFields = z.infer<typeof updateTransactionSchema>;

const CREATE_TYPE_OPTIONS = TRANSACTION_TYPE_OPTIONS.filter(
  (option) => !TRADE_TYPES.includes(option.value),
);

interface TransactionFormFieldsProps {
  currency?: string;
  typeOptions: typeof TRANSACTION_TYPE_OPTIONS;
  submitLabel: string;
  onSubmit: React.FormEventHandler<HTMLFormElement>;
  leadingFields?: ReactNode;
}

function TransactionFormFields({
  currency,
  typeOptions,
  submitLabel,
  onSubmit,
  leadingFields,
}: TransactionFormFieldsProps) {
  const {
    control,
    formState: { isSubmitting },
  } = useFormContext<UpdateFormFields>();

  return (
    <form onSubmit={onSubmit} className="flex flex-col space-y-8">
      {leadingFields}
      <FormField
        control={control}
        name="type"
        render={({ field: { onChange, ...field } }) => (
          <FormItem>
            <FormLabel>Transaction type</FormLabel>
            <FormControl>
              <Selectbox options={typeOptions} onValueChange={onChange} {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="amount"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Amount</FormLabel>
            <FormControl>
              <CurrencyInput currency={currency} {...field} />
            </FormControl>
            <FormDescription>
              The transaction value. Positive value means income, negative means expense.
            </FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="description"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Description</FormLabel>
            <FormControl>
              <Input {...field} />
            </FormControl>
            <FormDescription>This will be seen in the transaction history.</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="date"
        render={({ field: { onChange, ...field } }) => (
          <FormItem>
            <FormLabel>Date</FormLabel>
            <FormControl>
              <DatePicker disabled={isFuture} onValueChange={onChange} {...field} />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <Button
        type="submit"
        className="self-stretch sm:self-end"
        disabled={isSubmitting}
        isLoading={isSubmitting}
      >
        {submitLabel}
      </Button>
    </form>
  );
}

interface CreateTransactionFormProps {
  accounts: Account[];
  defaultValues?: Partial<CreateFormFields>;
  onSuccess?: () => void;
}

export function CreateTransactionForm({
  accounts,
  defaultValues,
  onSuccess,
}: CreateTransactionFormProps) {
  const { form, handleSubmitWithAction } = useHookFormActionWithToast(
    apiActions.transactions.createTransaction,
    zodResolver(createTransactionSchema),
    {
      actionProps: {
        loadingToast: 'Adding transaction...',
        successToast: 'Transaction added!',
        errorToast: ({ errorMessage }) => ({
          title: 'Failed to add transaction',
          description: errorMessage,
        }),
        onSuccess,
      },
      formProps: {
        defaultValues: {
          amount: 0,
          description: '',
          date: startOfDay(new Date()),
          ...defaultValues,
        },
      },
    },
  );

  const selectedAccountId = useWatch({ control: form.control, name: 'accountId' });
  const selectedSubaccountId = useWatch({ control: form.control, name: 'subaccountId' });
  const selectedAccount = accounts.find((account) => account.id === selectedAccountId);
  const selectedSubaccountCurrency = selectedAccount?.subaccounts.find(
    (subaccount) => subaccount.id === selectedSubaccountId,
  )?.originalCurrency;

  const accountOptions = accounts.map((account) => ({ label: account.name, value: account.id }));
  const subaccountOptions =
    selectedAccount?.subaccounts.map((subaccount) => ({
      label: subaccount.name,
      value: subaccount.id,
    })) ?? [];

  return (
    <Form {...form}>
      <TransactionFormFields
        currency={selectedSubaccountCurrency}
        typeOptions={CREATE_TYPE_OPTIONS}
        submitLabel="Add"
        onSubmit={handleSubmitWithAction}
        leadingFields={
          <>
            <FormField
              control={form.control}
              name="accountId"
              render={({ field: { onChange, ...field } }) => (
                <FormItem>
                  <FormLabel>Account</FormLabel>
                  <FormControl>
                    <Combobox
                      options={accountOptions}
                      onValueChange={(value) => {
                        onChange(value);
                        form.resetField('subaccountId');
                      }}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="subaccountId"
              disabled={!selectedAccountId}
              render={({ field: { onChange, ...field } }) => (
                <FormItem>
                  <FormLabel>Subaccount</FormLabel>
                  <FormControl>
                    <Combobox options={subaccountOptions} onValueChange={onChange} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          </>
        }
      />
    </Form>
  );
}

interface UpdateTransactionFormProps {
  currency: string;
  defaultValues: UpdateFormFields;
  onSuccess?: () => void;
}

export function UpdateTransactionForm({
  currency,
  defaultValues,
  onSuccess,
}: UpdateTransactionFormProps) {
  const { form, handleSubmitWithAction } = useHookFormActionWithToast(
    apiActions.transactions.updateTransaction,
    zodResolver(updateTransactionSchema),
    {
      actionProps: {
        loadingToast: 'Updating transaction...',
        successToast: 'Transaction updated!',
        errorToast: ({ errorMessage }) => ({
          title: 'Failed to update transaction',
          description: errorMessage,
        }),
        onSuccess,
      },
      formProps: {
        defaultValues,
      },
    },
  );

  const typeOptions = TRANSACTION_TYPE_OPTIONS.filter(
    (option) => !TRADE_TYPES.includes(option.value) || option.value === defaultValues.type,
  );

  return (
    <Form {...form}>
      <TransactionFormFields
        currency={currency}
        typeOptions={typeOptions}
        submitLabel="Update"
        onSubmit={handleSubmitWithAction}
      />
    </Form>
  );
}
