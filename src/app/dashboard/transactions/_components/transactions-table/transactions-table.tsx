import { apiQueries } from '@/server/api/queries';

import { TransactionsTableClient } from './transactions-table-client';

export async function TransactionsTable() {
  const [accounts, transactions, categories] = await Promise.all([
    apiQueries.accounts.getAccounts(),
    apiQueries.transactions.getTransactions({ pageSize: null, includeBalance: true }),
    apiQueries.categories.getCategories(),
  ]);

  return (
    <TransactionsTableClient
      accounts={accounts}
      transactions={transactions}
      categories={categories}
    />
  );
}
