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
const adminResults = vi.hoisted(() => [] as unknown[][]);
vi.mock('@/server/db', async () => ({
  schema: await vi.importActual('@/server/db/schema'),
  getAdminDb: async () => ({ admin: fakeDb(adminResults).db }),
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
    adminResults.length = 0;
  });

  const otp = {
    isin: 'HU0000061726',
    symbol: 'OTP',
    exchange: 'BUX',
    name: 'OTP BANK',
    currency: 'huf',
    kind: 'stock' as const,
  };
  const mol = { ...otp, isin: 'HU0000153937', symbol: 'MOL', name: 'MOL' };
  const failedWindow = new IbkrFlexError(
    'IBKR: Statement could not be generated at this time. Please try again shortly. (code 1001)',
    '1001',
  );
  const tradeRow = (securityId: string, symbol: string, quantity: number, price: number) => ({
    type: 'buy',
    amount: -quantity * price,
    startedDate: new Date('2026-03-02'),
    sequence: 1,
    securityId,
    quantity,
    price,
    symbol,
  });

  it('starts the holdings IBKR has from before a window that fails as opening positions', async () => {
    vi.mocked(fetchFlexStatement)
      .mockResolvedValueOnce([
        {
          ...statement,
          positions: [
            {
              security: otp,
              quantity: 30,
              markPrice: 30000,
              costBasis: 600000,
              date: '2026-11-13',
            },
            { security: mol, quantity: 5, markPrice: 3000, costBasis: 14000, date: '2026-11-13' },
          ],
        },
      ])
      .mockRejectedValueOnce(failedWindow);
    adminResults.push(
      [],
      [
        { id: 'security-otp', ...otp },
        { id: 'security-mol', ...mol },
      ],
    );

    const write = await ibkrFlexProvider.sync(account);
    const trades = [
      tradeRow('security-otp', 'OTP', 10, 25000),
      tradeRow('security-mol', 'MOL', 5, 2800),
    ];
    const { db, calls } = fakeDb([
      ...Array(3).fill([]),
      trades,
      [{ id: 'opening-otp', externalRef: 'ibkr_open_HU0000061726' }],
      [],
      [...trades, { ...tradeRow('security-otp', 'OTP', 20, 17500), type: 'security_transfer' }],
    ]);
    const result = await write(db as DbTx);

    expect(vi.mocked(fetchFlexStatement).mock.calls.map(([, , range]) => range)).toEqual([
      { from: new Date('2026-11-07'), to: new Date('2026-11-15') },
      { from: new Date('2024-11-16'), to: new Date('2025-11-15') },
    ]);
    expect(calls.values).toEqual([
      [
        {
          externalRef: 'ibkr_open_HU0000061726',
          amount: 0,
          startedDate: new Date('2025-11-16'),
          completedDate: new Date('2025-11-16'),
          description: 'Opening position of 20 OTP from IBKR',
          type: 'security_transfer',
          bankData: null,
          dataSource: 'integration',
          subaccountId: 'subaccount',
          userId: 'user',
        },
      ],
      [
        {
          transactionId: 'opening-otp',
          userId: 'user',
          securityId: 'security-otp',
          quantity: 20,
          price: 17500,
        },
      ],
    ]);
    expect(calls.set).toContainEqual({ syncedFrom: '2025-11-16' });
    expect(result).toMatchObject({
      importedCount: 1,
      warning:
        "IBKR couldn't build statements before 2025-11-16, so holdings from before it start as opening positions at IBKR's cost. IBKR: Statement could not be generated at this time. Please try again shortly. (code 1001)",
    });
  });

  it("doesn't ask for the windows before the start again, or open the positions twice", async () => {
    vi.mocked(fetchFlexStatement).mockResolvedValueOnce([
      {
        ...statement,
        positions: [
          { security: otp, quantity: 30, markPrice: 30000, costBasis: 600000, date: '2026-11-13' },
        ],
      },
    ]);
    adminResults.push([{ id: 'sync-log' }], [{ id: 'security-otp', ...otp }]);

    const write = await ibkrFlexProvider.sync(account);
    const { db, calls } = fakeDb([
      ...Array(3).fill([]),
      [
        tradeRow('security-otp', 'OTP', 10, 25000),
        { ...tradeRow('security-otp', 'OTP', 20, 17500), type: 'security_transfer' },
      ],
    ]);
    const result = await write(db as DbTx);

    expect(vi.mocked(fetchFlexStatement)).toHaveBeenCalledTimes(1);
    expect(calls.values).toEqual([]);
    expect(result).toMatchObject({ importedCount: 0, warning: null });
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
      [{ accountId: 'account', name: 'GBP', currency: 'gbp' }],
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
