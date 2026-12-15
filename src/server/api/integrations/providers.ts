import type { IntegrationAccount } from '@/lib/types/integrations.types';
import type { DbTx, schema } from '@/server/db';

import { enableBankingProvider } from './providers/enable-banking';
import { ibkrFlexProvider } from './providers/ibkr-flex';
import { kincstarProvider } from './providers/kincstar';

export type IntegrationProvider = (typeof schema.integrations.provider.enumValues)[number];

export type LinkedIntegrationAccount = IntegrationAccount & {
  subaccountId: string;
  linkedAt: Date;
  integration: Pick<typeof schema.integrations.$inferSelect, 'credentials'>;
};

export interface ProviderEntry {
  dailySyncLimit: number;
  /** How many days before the access expires the integration shows as expiring */
  expiryWarningDays: number;
  isRevokedError: (error: unknown) => boolean;
  /** Fetches from the provider, then returns the writes, which run inside the sync's transaction */
  sync: (account: LinkedIntegrationAccount) => Promise<
    (tx: DbTx) => Promise<{
      importedCount: number;
      correctionAmount: number | null;
      warning?: string | null;
    }>
  >;
}

export const integrationProviders = {
  enable_banking: enableBankingProvider,
  ibkr_flex: ibkrFlexProvider,
  kincstar: kincstarProvider,
} satisfies Record<IntegrationProvider, ProviderEntry>;
