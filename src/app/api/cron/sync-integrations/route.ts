import { isPast } from 'date-fns';
import { isNotNull } from 'drizzle-orm';
import type { NextRequest } from 'next/server';

import { env } from '@/lib/env';
import { syncAccount } from '@/server/api/integrations/sync';
import { enrichMerchants } from '@/server/api/merchants/categorize';
import { getAdminDb, schema } from '@/server/db';

// IBKR statements take a minute each to generate. 300 seconds is the most the Hobby plan allows.
export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const authHeader = request.headers.get('authorization');
  if (authHeader !== `Bearer ${env.CRON_SECRET}`) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const db = await getAdminDb();
  const accounts = await db.admin.query.integrationAccounts.findMany({
    where: isNotNull(schema.integrationAccounts.subaccountId),
    with: { integration: true },
  });

  const transaction = db.admin.transaction.bind(db.admin);
  const activeAccounts = accounts.filter(
    ({ integration }) =>
      !integration.revokedAt &&
      !isPast(integration.expiresAt) &&
      // The Kincstár accounts update only by importing files
      integration.provider !== 'kincstar',
  );
  const results = await Promise.allSettled(
    activeAccounts.map((account) => syncAccount(account, transaction, 'cron')),
  );
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  errors.forEach((error) => console.error('Integration sync error:', error));
  // Once per user, after all their accounts brought their new merchants
  await Promise.all(
    [...new Set(activeAccounts.map((account) => account.userId))].map((userId) =>
      enrichMerchants(transaction, userId),
    ),
  );

  return Response.json({
    success: !errors.length,
    synced: results.length - errors.length,
    failed: errors.length,
  });
}
