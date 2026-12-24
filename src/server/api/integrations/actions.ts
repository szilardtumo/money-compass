'use server';

import { addSeconds, isPast, subDays } from 'date-fns';
import { and, eq, getTableColumns } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { after } from 'next/server';
import { returnValidationErrors } from 'next-safe-action';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';

import { authenticatedActionClient } from '@/lib/api';
import { NotFoundError, UserError } from '@/lib/api/errors';
import { encryptSecret } from '@/lib/crypto';
import * as enableBanking from '@/lib/enable-banking';
import { fetchFlexStatement, IbkrFlexError } from '@/lib/ibkr-flex';
import {
  connectIbkrSchema,
  importKincstarSchema,
  setIntegrationAccountLinkSchema,
  startIntegrationAuthSchema,
} from '@/lib/validation/integrations';
import { DbTx, schema } from '@/server/db';

import { AUTH_COOKIE, CALLBACK_PATH } from './auth';
import { integrationProviders } from './providers';
import { IbkrCredentials, getIbkrIdentificationHash } from './providers/ibkr-flex';
import { importKincstarAccount } from './providers/kincstar';
import { getInstitutions } from './queries';
import { getTodaySyncCount, syncAccount } from './sync';
import { getCurrencies } from '../currencies/queries';
import { enrichMerchants } from '../merchants/categorize';

/**
 * Starts connecting a bank, or renewing the access of an integration.
 * The bank redirects to the callback route, which saves the integration.
 *
 * @returns The URL of the bank's authorization page.
 */
export const startIntegrationAuth = authenticatedActionClient
  .inputSchema(startIntegrationAuthSchema)
  .action(async ({ parsedInput: { institution: selected, integrationId }, ctx }) => {
    const institution = (await getInstitutions()).find(
      (item) => item.name === selected.name && item.country === selected.country,
    );
    if (!institution) {
      returnValidationErrors(startIntegrationAuthSchema, {
        institution: { _errors: ['Bank not found.'] },
      });
    }

    if (integrationId) {
      const existing = await ctx.db.rls((tx) =>
        tx.query.integrations.findFirst({
          where: and(
            eq(schema.integrations.id, integrationId),
            eq(schema.integrations.provider, 'enable_banking'),
          ),
          columns: { id: true },
        }),
      );
      if (!existing) {
        throw new NotFoundError('bank integration', integrationId);
      }
    }

    const state = randomUUID();
    (await cookies()).set(
      AUTH_COOKIE,
      JSON.stringify({ state, userId: ctx.userId, integrationId, logoUrl: institution.logoUrl }),
      {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: CALLBACK_PATH,
        maxAge: 60 * 60,
      },
    );

    const origin = (await headers()).get('origin');
    if (!origin) {
      throw new UserError('Missing request origin. Please try again.');
    }

    const url = await enableBanking.startAuthorization({
      institution: selected,
      validUntil: addSeconds(new Date(), institution.maxConsentSeconds),
      state,
      redirectUrl: new URL(CALLBACK_PATH, origin).href,
    });

    return { url };
  });

/**
 * Connects IBKR accounts through an Activity Flex query. A week's statement proves that the token
 * and the query work, and its Cash Report lists the currencies to link. Connecting the same query
 * again renews its token, and its accounts keep their links.
 */
export const connectIbkr = authenticatedActionClient
  .inputSchema(connectIbkrSchema)
  .action(async ({ parsedInput: { token, queryId, expiresAt }, ctx }) => {
    const credentials = encryptSecret(JSON.stringify({ token, queryId } satisfies IbkrCredentials));
    const now = new Date();
    const [statements, currencies] = await Promise.all([
      fetchFlexStatement(token, queryId, { from: subDays(now, 6), to: now }).catch((error) => {
        throw error instanceof IbkrFlexError ? new UserError(error.message) : error;
      }),
      getCurrencies(),
    ]);
    // Subaccounts can only have the app's currencies
    const supported = new Set(currencies.map((currency) => currency.id));

    await ctx.db.rls(async (tx) => {
      const [integration] = await tx
        .insert(schema.integrations)
        .values({
          provider: 'ibkr_flex',
          externalId: queryId,
          institutionName: 'Interactive Brokers',
          institutionCountry: 'IE',
          institutionLogoUrl: '',
          expiresAt,
          credentials,
        })
        .onConflictDoUpdate({
          target: schema.integrations.externalId,
          set: { expiresAt, credentials, revokedAt: null },
        })
        .returning();

      const accounts = statements.flatMap((statement) =>
        Object.keys(statement.endingCash)
          .filter((currency) => supported.has(currency))
          .map((currency) => ({
            integrationId: integration.id,
            externalId: statement.accountId,
            identificationHash: getIbkrIdentificationHash(statement.accountId, currency),
            name: statement.accountId,
            currency,
          })),
      );
      if (accounts.length) {
        await tx.insert(schema.integrationAccounts).values(accounts).onConflictDoNothing();
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

/**
 * Creates one investment account for the integration, with a subaccount per unlinked account and
 * currency, and links them. When a subaccount is already linked, the new ones join its account.
 *
 * @returns The number of accounts linked
 */
async function createInvestmentSubaccounts(
  tx: DbTx,
  integrationId: string,
  accountName: string,
  onlyIds?: string[],
) {
  const integrationAccounts = await tx
    .select({
      ...getTableColumns(schema.integrationAccounts),
      accountId: schema.subaccounts.accountId,
    })
    .from(schema.integrationAccounts)
    .leftJoin(
      schema.subaccounts,
      eq(schema.subaccounts.id, schema.integrationAccounts.subaccountId),
    )
    .where(eq(schema.integrationAccounts.integrationId, integrationId));
  const unlinked = integrationAccounts.filter(
    (account) => !account.subaccountId && (!onlyIds || onlyIds.includes(account.id)),
  );
  if (!unlinked.length) {
    return 0;
  }

  const accountId =
    integrationAccounts.find((item) => item.accountId)?.accountId ??
    (
      await tx
        .insert(schema.accounts)
        .values({ name: accountName, category: 'investment' })
        .returning({ id: schema.accounts.id })
    )[0].id;
  const insertedSubaccounts = await tx
    .insert(schema.subaccounts)
    .values(
      unlinked.map((item) => ({
        accountId,
        name: `${item.externalId} ${item.currency.toUpperCase()}`,
        currency: item.currency,
      })),
    )
    .returning({ id: schema.subaccounts.id });
  await Promise.all(
    unlinked.map((item, index) =>
      tx
        .update(schema.integrationAccounts)
        .set({
          subaccountId: insertedSubaccounts[index].id,
          linkedAt: new Date(),
          syncedFrom: null,
        })
        .where(eq(schema.integrationAccounts.id, item.id)),
    ),
  );
  return unlinked.length;
}

export const createInvestmentAccounts = authenticatedActionClient
  .inputSchema(z.uuid())
  .action(async ({ parsedInput: integrationId, ctx }) => {
    await ctx.db.rls(async (tx) => {
      if (!(await createInvestmentSubaccounts(tx, integrationId, 'Interactive Brokers'))) {
        throw new UserError('Every IBKR account and currency is already linked.');
      }
    });

    revalidatePath('/dashboard', 'layout');
  });

/**
 * Imports WebKincstár's Portfólió and Történet exports into the connection of their WebKincstár
 * login, which the first import creates. A new account of the login is linked to a new subaccount
 * of a "Magyar Államkincstár" investment account. Every import is logged as a sync of its account.
 */
export const importKincstar = authenticatedActionClient
  .inputSchema(importKincstarSchema)
  .action(async ({ parsedInput: { files, integrationId }, ctx }) => {
    // SheetJS is large, and only this action needs it
    const [{ parseKincstarExports }, currencies] = await Promise.all([
      import('@/lib/kincstar-export'),
      getCurrencies(),
    ]);
    const { clientId, accounts: exports } = parseKincstarExports(
      await Promise.all(
        files.map(async (file) => ({ name: file.name, data: await file.arrayBuffer() })),
      ),
    );
    const supported = new Set(currencies.map((currency) => currency.id));

    // Two users may import the same login, and the external IDs are unique across users
    const externalId = `kincstar_${ctx.userId}_${clientId}`;

    const accounts = await ctx.db.rls(async (tx) => {
      if (integrationId) {
        const [chosen] = await tx
          .select({ externalId: schema.integrations.externalId })
          .from(schema.integrations)
          .where(eq(schema.integrations.id, integrationId));
        if (chosen?.externalId !== externalId) {
          throw new UserError(
            'These exports are from another WebKincstár login. Use Connect Államkincstár to add it.',
          );
        }
      }
      const [integration] = await tx
        .insert(schema.integrations)
        .values({
          provider: 'kincstar',
          externalId,
          institutionName: 'Magyar Államkincstár',
          institutionCountry: 'HU',
          institutionLogoUrl: '',
          // The imports don't expire
          expiresAt: new Date('9999-12-31'),
        })
        .onConflictDoUpdate({
          target: schema.integrations.externalId,
          set: { revokedAt: null },
        })
        .returning({ id: schema.integrations.id });

      // Provision one integration account per (accountNumber, currency) found in the exports so
      // EUR bonds (PEMÁP) and EURO cash aren't silently dropped. Keep the legacy hash for HUF.
      const accountRows = exports.flatMap((item) => {
        const itemCurrencies = [
          ...new Set([
            ...Object.keys(item.cash),
            ...item.entries.map((entry) => entry.currency),
            ...item.positions.map((pos) => pos.security.currency),
          ]),
        ].filter((currency) => supported.has(currency));
        const finalCurrencies = itemCurrencies.length ? itemCurrencies : ['huf'];
        return finalCurrencies.map((currency) => ({
          integrationId: integration.id,
          externalId: item.accountNumber,
          identificationHash:
            currency === 'huf' ? item.accountNumber : `${item.accountNumber}:${currency}`,
          name: currency === 'huf' ? item.name : `${item.name} (${currency.toUpperCase()})`,
          currency,
        }));
      });
      const added = accountRows.length
        ? await tx
            .insert(schema.integrationAccounts)
            .values(accountRows)
            .onConflictDoNothing()
            .returning({ id: schema.integrationAccounts.id })
        : [];
      // Only the new accounts, so an account the user unlinked stays unlinked
      await createInvestmentSubaccounts(
        tx,
        integration.id,
        'Magyar Államkincstár',
        added.map((item) => item.id),
      );

      return tx.query.integrationAccounts.findMany({
        where: eq(schema.integrationAccounts.integrationId, integration.id),
        with: { integration: true },
      });
    });

    try {
      for (const item of exports) {
        const matchingAccounts = accounts.filter((row) => row.externalId === item.accountNumber);
        for (const account of matchingAccounts) {
          // The user unlinked it
          if (!account.subaccountId) {
            continue;
          }
          await syncAccount(account, ctx.db.rls, 'manual', (linked) =>
            importKincstarAccount(linked, item),
          );
        }
      }
    } finally {
      revalidatePath('/dashboard', 'layout');
    }
  });

export const deleteIntegration = authenticatedActionClient
  .inputSchema(z.uuid())
  .action(async ({ parsedInput: integrationId, ctx }) => {
    const [integration] = await ctx.db.rls((tx) =>
      tx.delete(schema.integrations).where(eq(schema.integrations.id, integrationId)).returning(),
    );

    const onDelete = integration && integrationProviders[integration.provider].onDelete;
    if (integration && onDelete) {
      after(() =>
        onDelete(integration.externalId).catch((error) =>
          console.error('Failed to close the provider session:', error),
        ),
      );
    }

    revalidatePath('/dashboard', 'layout');
  });

/**
 * Links a bank account to a subaccount with the same currency, or unlinks it.
 * A subaccount can only be linked to one bank account, so it's unlinked from the previous one.
 * Linking a broker account deletes the subaccount's corrections, because the broker's history
 * replaces them, and the next sync imports the history again.
 */
export const setIntegrationAccountLink = authenticatedActionClient
  .inputSchema(setIntegrationAccountLinkSchema)
  .action(async ({ parsedInput: { integrationAccountId, subaccountId }, ctx }) => {
    await ctx.db.rls(async (tx) => {
      if (subaccountId) {
        const [account, subaccount] = await Promise.all([
          tx.query.integrationAccounts.findFirst({
            where: eq(schema.integrationAccounts.id, integrationAccountId),
            with: { integration: { columns: { provider: true } } },
          }),
          tx.query.subaccounts.findFirst({ where: eq(schema.subaccounts.id, subaccountId) }),
        ]);

        if (!account || account.currency !== subaccount?.currency) {
          returnValidationErrors(setIntegrationAccountLinkSchema, {
            subaccountId: {
              _errors: ['The subaccount must have the same currency as the bank account.'],
            },
          });
        }

        await tx
          .update(schema.integrationAccounts)
          .set({ subaccountId: null, linkedAt: null })
          .where(eq(schema.integrationAccounts.subaccountId, subaccountId));

        if (integrationProviders[account.integration.provider].isBroker) {
          await tx
            .delete(schema.transactions)
            .where(
              and(
                eq(schema.transactions.subaccountId, subaccountId),
                eq(schema.transactions.type, 'correction'),
              ),
            );
        }
      }

      await tx
        .update(schema.integrationAccounts)
        .set({ subaccountId, linkedAt: subaccountId ? new Date() : null, syncedFrom: null })
        .where(eq(schema.integrationAccounts.id, integrationAccountId));
    });

    revalidatePath('/dashboard', 'layout');
  });

export const syncIntegrationAccount = authenticatedActionClient
  .inputSchema(z.uuid())
  .action(async ({ parsedInput: integrationAccountId, ctx }) => {
    const account = await ctx.db.rls((tx) =>
      tx.query.integrationAccounts.findFirst({
        where: eq(schema.integrationAccounts.id, integrationAccountId),
        with: { integration: true },
      }),
    );
    if (!account) {
      throw new NotFoundError('bank account', integrationAccountId);
    }

    try {
      await syncAccount(account, ctx.db.rls, 'manual');
      // The LLM can take minutes, the new merchants get their categories by the next page load
      after(() => enrichMerchants(ctx.db.rls, ctx.userId));
    } finally {
      // A failed sync can mark the integration as revoked
      revalidatePath('/dashboard', 'layout');
    }
  });

/** Syncs all linked accounts of an integration that haven't reached their daily sync limit. */
export const syncIntegration = authenticatedActionClient
  .inputSchema(z.uuid())
  .action(async ({ parsedInput: integrationId, ctx }) => {
    const integration = await ctx.db.rls((tx) =>
      tx.query.integrations.findFirst({
        where: eq(schema.integrations.id, integrationId),
        with: { accounts: true },
      }),
    );
    if (!integration) {
      throw new NotFoundError('integration', integrationId);
    }
    const provider = integrationProviders[integration.provider];
    if (!provider.supportsCronSync) {
      throw new UserError('This integration updates by importing files.');
    }
    if (integration.revokedAt || isPast(integration.expiresAt)) {
      throw new UserError('The access to the bank ended. Renew it to sync again.');
    }

    const { dailySyncLimit } = provider;
    const linked = integration.accounts.filter((account) => account.subaccountId);
    if (!linked.length) {
      throw new UserError('Link at least one account before syncing.');
    }
    const syncable = linked.filter((account) => getTodaySyncCount(account) < dailySyncLimit);
    if (!syncable.length) {
      throw new UserError(`Every linked account was already synced ${dailySyncLimit} times today.`);
    }

    try {
      const results = await Promise.allSettled(
        syncable.map((account) => syncAccount({ ...account, integration }, ctx.db.rls, 'manual')),
      );
      const synced = results.filter((result) => result.status === 'fulfilled').length;
      const failed = results.length - synced;

      if (synced > 0) {
        after(() => enrichMerchants(ctx.db.rls, ctx.userId));
      }
      if (!synced) {
        const firstError = results.find(
          (result): result is PromiseRejectedResult => result.status === 'rejected',
        )?.reason;
        throw firstError instanceof Error ? firstError : new UserError('Failed to sync accounts.');
      }

      return { synced, failed };
    } finally {
      revalidatePath('/dashboard', 'layout');
    }
  });
