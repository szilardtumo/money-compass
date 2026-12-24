'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { PlusIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { useFieldArray, useFormContext } from 'react-hook-form';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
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
import { Label } from '@/components/ui/label';
import { Selectbox } from '@/components/ui/selectbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useHookFormActionWithToast } from '@/hooks/useActionWithToast';
import { Account } from '@/lib/types/accounts.types';
import { Currency } from '@/lib/types/currencies.types';
import { createAccountSchema, updateAccountSchema } from '@/lib/validation/accounts';
import { apiActions } from '@/server/api/actions';

const accountCategoryOptions = [
  { label: 'Checking', value: 'checking' },
  { label: 'Investment', value: 'investment' },
] satisfies { label: string; value: Account['category'] }[];

type CreateFormFields = z.infer<typeof createAccountSchema>;
type UpdateFormFields = z.infer<typeof updateAccountSchema>;

interface AccountFormFieldsProps {
  currencies: Currency[];
  onSubmit: React.FormEventHandler<HTMLFormElement>;
}

function AccountFormFields({ currencies, onSubmit }: AccountFormFieldsProps) {
  const {
    control,
    getValues,
    formState: { isSubmitting },
  } = useFormContext<UpdateFormFields>();
  const { fields, append, remove, update } = useFieldArray({
    control,
    name: 'subaccounts',
    keyName: '_id',
  });

  const currencyOptions = currencies.map((currency) => ({
    label: currency.name,
    value: currency.id,
  }));

  function handleRemove(index: number) {
    const subaccount = getValues(`subaccounts.${index}`);
    if (subaccount && 'id' in subaccount) {
      update(index, { ...subaccount, delete: true });
    } else {
      remove(index);
    }
  }

  function handleReinstate(index: number) {
    const subaccount = getValues(`subaccounts.${index}`);
    if (subaccount && 'id' in subaccount) {
      update(index, { ...subaccount, delete: undefined });
    }
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col space-y-8">
      <FormField
        control={control}
        name="name"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Name</FormLabel>
            <FormControl>
              <Input placeholder="ex. Revolut" {...field} />
            </FormControl>
            <FormDescription>This will be displayed throughout the app.</FormDescription>
            <FormMessage />
          </FormItem>
        )}
      />
      <FormField
        control={control}
        name="category"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Category</FormLabel>
            <FormControl>
              <Selectbox
                options={accountCategoryOptions}
                value={field.value}
                onValueChange={field.onChange}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <div className="space-y-2">
        <Label>Subaccounts</Label>
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>Name</TableHead>
              <TableHead className="w-[180px]">Currency</TableHead>
              <TableHead className="sr-only">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!fields.length && (
              <TableRow>
                <TableCell colSpan={3} className="text-center text-muted-foreground">
                  Click on the Add more button to add a subaccount.
                </TableCell>
              </TableRow>
            )}
            {fields.map((subaccount, index) => (
              <TableRow key={subaccount._id} className="hover:bg-transparent">
                <TableCell className="align-top">
                  <FormField
                    control={control}
                    name={`subaccounts.${index}.name`}
                    render={({ field }) => (
                      <FormItem>
                        <FormControl>
                          <Input {...field} disabled={subaccount.delete} />
                        </FormControl>
                        {subaccount.delete && (
                          <FormDescription>This subaccount will be deleted.</FormDescription>
                        )}
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </TableCell>
                <TableCell className="align-top">
                  <FormField
                    control={control}
                    name={`subaccounts.${index}.originalCurrency`}
                    render={({ field }) => (
                      <FormItem>
                        <FormControl>
                          <Combobox
                            options={currencyOptions}
                            value={field.value}
                            onValueChange={field.onChange}
                            disabled={subaccount.delete}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </TableCell>
                <TableCell className="align-top">
                  {subaccount.delete ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => handleReinstate(index)}
                      disabled={isSubmitting}
                      aria-label="Reinstate subaccount"
                    >
                      <RotateCcwIcon className="size-4" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      onClick={() => handleRemove(index)}
                      disabled={isSubmitting}
                      aria-label="Remove subaccount"
                    >
                      <XIcon className="size-4" />
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Button
          type="button"
          className="self-start mx-4"
          icon={PlusIcon}
          onClick={() => append({ name: '', originalCurrency: '' })}
          disabled={isSubmitting}
        >
          Add more
        </Button>
      </div>

      <Button
        type="submit"
        className="self-stretch sm:self-end"
        disabled={isSubmitting}
        isLoading={isSubmitting}
      >
        Submit
      </Button>
    </form>
  );
}

interface CreateAccountFormProps {
  currencies: Currency[];
  defaultValues?: Partial<CreateFormFields>;
  onSuccess?: () => void;
}

export function CreateAccountForm({
  currencies,
  defaultValues,
  onSuccess,
}: CreateAccountFormProps) {
  const { form, handleSubmitWithAction } = useHookFormActionWithToast(
    apiActions.accounts.createAccount,
    zodResolver(createAccountSchema),
    {
      actionProps: {
        loadingToast: 'Creating account...',
        successToast: 'Account created!',
        errorToast: ({ errorMessage }) => ({
          title: 'Failed to create account',
          description: errorMessage,
        }),
        onSuccess,
      },
      formProps: {
        defaultValues: {
          name: '',
          ...defaultValues,
        },
      },
    },
  );

  return (
    <Form {...form}>
      <AccountFormFields currencies={currencies} onSubmit={handleSubmitWithAction} />
    </Form>
  );
}

interface UpdateAccountFormProps {
  currencies: Currency[];
  defaultValues?: Partial<UpdateFormFields>;
  onSuccess?: () => void;
}

export function UpdateAccountForm({
  currencies,
  defaultValues,
  onSuccess,
}: UpdateAccountFormProps) {
  const { form, handleSubmitWithAction } = useHookFormActionWithToast(
    apiActions.accounts.updateAccount,
    zodResolver(updateAccountSchema),
    {
      actionProps: {
        loadingToast: 'Updating account...',
        successToast: 'Account updated!',
        errorToast: ({ errorMessage }) => ({
          title: 'Failed to update account',
          description: errorMessage,
        }),
        onSuccess,
      },
      formProps: {
        defaultValues: {
          name: '',
          ...defaultValues,
        },
      },
    },
  );

  return (
    <Form {...form}>
      <AccountFormFields currencies={currencies} onSubmit={handleSubmitWithAction} />
    </Form>
  );
}
