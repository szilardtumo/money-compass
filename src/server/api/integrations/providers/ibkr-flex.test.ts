import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchFlexStatement, FlexStatement, IbkrFlexError } from '@/lib/ibkr-flex';
import type { DbTx } from '@/server/db';

import { ibkrFlexProvider } from './ibkr-flex';
import type { LinkedIntegrationAccount } from '../providers';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/env', () => ({ env: {} }));
vi.mock('@/lib/crypto', () => ({ decryptSecret: (value: string) => value }));
vi.mock('@/lib/ibkr-flex', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchFlexStatement: vi.fn(),
}));
vi.mock('@/server/db', async () => ({
  schema: await vi.importActual('@/server/db/schema'),
  getAdminDb: async () => ({ admin: fakeDb().db }),
}));
vi.mock('../sync', () => ({
  insertBalanceCorrection: async () => null,
  linkTransactions: vi.fn(),
}));

/** A query builder whose queries return no rows, recording the values of the updates */
function fakeDb() {
  const updates: unknown[] = [];
  const db: object = new Proxy(
    {},
    {
      get: (_, key) =>
        key === 'then'
          ? (resolve: (rows: unknown[]) => void) => resolve([])
          : (...args: unknown[]) => {
              if (key === 'set') updates.push(args[0]);
              return db;
            },
    },
  );
  return { db, updates };
}

const statement: FlexStatement = {
  accountId: 'U20902729',
  dateOpened: new Date('2020-03-01'),
  endingCash: {},
  positions: [],
  entries: [],
  unsupportedCount: 0,
};

const account = {
  id: 'integration-account',
  integrationId: 'integration',
  externalId: 'U20902729',
  currency: 'huf',
  subaccountId: 'subaccount',
  userId: 'user',
  syncedFrom: '2025-11-16',
  lastSyncedAt: new Date('2026-11-14T06:00:00Z'),
  integration: { credentials: JSON.stringify({ token: 'token', queryId: '123' }) },
} as LinkedIntegrationAccount;

describe('ibkrFlexProvider.sync', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-11-15T12:00:00Z'), toFake: ['Date'] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(fetchFlexStatement).mockReset();
  });

  it('imports the newer windows when an older one fails, and tries it again next time', async () => {
    vi.mocked(fetchFlexStatement)
      .mockResolvedValueOnce([statement])
      .mockRejectedValueOnce(
        new IbkrFlexError(
          'IBKR: Statement could not be generated at this time. Please try again shortly. (code 1001)',
          '1001',
        ),
      );

    const write = await ibkrFlexProvider.sync(account);
    const { db, updates } = fakeDb();
    const result = await write(db as DbTx);

    expect(vi.mocked(fetchFlexStatement).mock.calls.map(([, , range]) => range)).toEqual([
      { from: new Date('2026-11-07'), to: new Date('2026-11-15') },
      { from: new Date('2024-11-16'), to: new Date('2025-11-15') },
    ]);
    expect(result.warning).toBe(
      "Couldn't download the IBKR history from 2024-11-16 to 2025-11-15. The next sync tries again. IBKR: Statement could not be generated at this time. Please try again shortly. (code 1001)",
    );
    expect(updates).toContainEqual({ syncedFrom: '2025-11-16' });
  });

  it('fails when the latest window fails', async () => {
    const error = new IbkrFlexError('IBKR: Statement could not be generated. (code 1001)', '1001');
    vi.mocked(fetchFlexStatement).mockRejectedValueOnce(error);

    await expect(ibkrFlexProvider.sync(account)).rejects.toBe(error);
  });
});
