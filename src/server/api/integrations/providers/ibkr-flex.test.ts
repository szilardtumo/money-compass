import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fetchFlexStatement, FlexStatement, IbkrFlexError } from '@/lib/ibkr-flex';
import type { DbTx } from '@/server/db';

import { getIbkrIdentificationHash, ibkrFlexProvider } from './ibkr-flex';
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

/** A query builder whose queries return the given rows in order, then none */
function fakeDb(results: unknown[][] = []) {
  const calls: Record<string, unknown[]> = { values: [], set: [] };
  const db: object = new Proxy(
    {},
    {
      get: (_, key) =>
        key === 'then'
          ? (resolve: (rows: unknown[]) => void) => resolve(results.shift() ?? [])
          : (...args: unknown[]) => {
              calls[key as string]?.push(args[0]);
              return db;
            },
    },
  );
  return { db, calls };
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
    const { db, calls } = fakeDb();
    const result = await write(db as DbTx);

    expect(vi.mocked(fetchFlexStatement).mock.calls.map(([, , range]) => range)).toEqual([
      { from: new Date('2026-11-07'), to: new Date('2026-11-15') },
      { from: new Date('2024-11-16'), to: new Date('2025-11-15') },
    ]);
    expect(result.warning).toBe(
      "Couldn't download the IBKR history from 2024-11-16 to 2025-11-15. The next sync tries again. IBKR: Statement could not be generated at this time. Please try again shortly. (code 1001)",
    );
    expect(calls.set).toContainEqual({ syncedFrom: '2025-11-16' });
  });

  it('adds a linked subaccount for a currency the Cash Report missed', async () => {
    vi.mocked(fetchFlexStatement).mockResolvedValueOnce([
      {
        ...statement,
        dateOpened: new Date('2025-12-01'),
        endingCash: { huf: 1000 },
        entries: [
          {
            externalRef: 'ibkr_cash_1',
            currency: 'gbp',
            type: 'dividend',
            amount: 12,
            date: new Date('2026-11-10'),
            description: 'Dividend',
            trade: null,
          },
          {
            externalRef: 'ibkr_cash_2',
            currency: 'xau',
            type: 'interest',
            amount: 1,
            date: new Date('2026-11-10'),
            description: 'Interest',
            trade: null,
          },
        ],
      },
    ]);

    const write = await ibkrFlexProvider.sync(account);
    const { db, calls } = fakeDb([
      [{ currency: 'huf', subaccountId: 'subaccount' }],
      [{ id: 'huf' }, { id: 'gbp' }],
      [{ id: 'integration-account-gbp', currency: 'gbp' }],
      [{ accountId: 'account' }],
      [{ id: 'subaccount-gbp', currency: 'gbp' }],
    ]);
    const result = await write(db as DbTx);

    expect(calls.values.slice(0, 2)).toEqual([
      [
        {
          userId: 'user',
          integrationId: 'integration',
          externalId: 'U20902729',
          identificationHash: getIbkrIdentificationHash('U20902729', 'gbp'),
          name: 'U20902729',
          currency: 'gbp',
        },
      ],
      [{ accountId: 'account', name: 'U20902729 GBP', currency: 'gbp' }],
    ]);
    expect(calls.set[0]).toEqual({ subaccountId: 'subaccount-gbp', linkedAt: expect.any(Date) });
    expect(result.warning).toBe(
      "Added a GBP subaccount for the IBKR account U20902729. The next sync imports its history. Skipped 1 IBKR rows in XAU, which the app doesn't support.",
    );
  });

  it('fails when the latest window fails', async () => {
    const error = new IbkrFlexError('IBKR: Statement could not be generated. (code 1001)', '1001');
    vi.mocked(fetchFlexStatement).mockRejectedValueOnce(error);

    await expect(ibkrFlexProvider.sync(account)).rejects.toBe(error);
  });
});
