import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchFlexStatement, IbkrFlexError, parseFlexStatement } from './ibkr-flex';

vi.mock('@/lib/env', () => ({ env: {} }));

const xml = readFileSync(
  new URL('./investments/__fixtures__/flex-statement.xml', import.meta.url),
  'utf8',
);

const flexResponse = (body: string) =>
  `<FlexStatementResponse timestamp="15 November, 2026 06:00 AM EST">${body}</FlexStatementResponse>`;

describe('parseFlexStatement', () => {
  const [statement] = parseFlexStatement(xml);
  const count = (type: string) => statement.entries.filter((entry) => entry.type === type).length;

  it('maps the rows to transactions', () => {
    expect(statement.accountId).toBe('U7000001');
    expect(statement.dateOpened).toEqual(new Date('2024-11-20'));
    expect(statement.endingCash).toEqual({ eur: 2970.12, usd: 204.71 });
    expect(count('buy')).toBe(3);
    expect(count('sell')).toBe(1);
    expect(count('dividend')).toBe(1);
    expect(count('withholding_tax')).toBe(1);
    expect(count('broker_fee')).toBe(5);
    expect(count('deposit')).toBe(1);
    expect(count('split')).toBe(1);
  });

  it('tags a dividend and its tax with the security they are about', () => {
    const isins = statement.entries
      .filter((entry) => entry.type === 'dividend' || entry.type === 'withholding_tax')
      .map((entry) => entry.isin);
    expect(isins).toEqual(['US0378331005', 'US0378331005']);
  });

  it('maps an internal cash transfer to a transfer, not a withdrawal', () => {
    expect(statement.entries.find((entry) => entry.type === 'transfer')).toMatchObject({
      externalRef: 'ibkr_transfer_950001',
      currency: 'eur',
      amount: -500,
    });
  });

  it("keeps a corporate action's ID", () => {
    expect(statement.entries.find((entry) => entry.type === 'split')).toMatchObject({
      externalRef: 'ibkr_ca_800006',
      actionId: '600001',
    });
  });

  it('maps the first trade to a buy with its trade row', () => {
    expect(statement.entries[0]).toEqual({
      externalRef: 'ibkr_trade_700001',
      currency: 'eur',
      type: 'buy',
      amount: -4492,
      date: new Date('2024-12-05'),
      description: 'Buy 40 VWCE @ 112.30',
      trade: {
        security: {
          isin: 'IE00BK5BQT80',
          symbol: 'VWCE',
          exchange: 'IBIS',
          name: 'VANGUARD FTSE ALL-WORLD UCITS',
          currency: 'eur',
          kind: 'etf',
        },
        quantity: 40,
        price: 112.3,
      },
    });
  });

  it('maps a currency conversion to two exchange legs with one reference', () => {
    expect(
      statement.entries
        .filter((entry) => entry.type === 'exchange')
        .map(({ externalRef, currency, amount }) => ({ externalRef, currency, amount })),
    ).toEqual([
      { externalRef: 'ibkr_trade_700002', currency: 'eur', amount: -2000 },
      { externalRef: 'ibkr_trade_700002', currency: 'usd', amount: 2170 },
    ]);
  });
});

describe('fetchFlexStatement', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('polls again while the statement is being generated', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(flexResponse('<Status>Success</Status><ReferenceCode>555</ReferenceCode>')),
      )
      .mockResolvedValueOnce(
        new Response(
          flexResponse(
            '<Status>Warn</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage>',
          ),
        ),
      )
      .mockResolvedValueOnce(new Response(xml));
    vi.stubGlobal('fetch', fetchMock);

    const result = fetchFlexStatement('token-a', '123', {
      from: new Date('2025-11-16'),
      to: new Date('2026-11-15'),
    });
    await vi.runAllTimersAsync();

    expect((await result)[0].entries).toHaveLength(17);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest?t=token-a&q=123&fd=20251116&td=20261115&v=3',
      'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement?t=token-a&q=555&v=3',
      'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement?t=token-a&q=555&v=3',
    ]);
  });

  it('retries a failed SendRequest twice, 15 and then 30 seconds later', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      // A Response reads its body in macrotasks, which the fake timers would skip past
      text: async () =>
        flexResponse(
          '<Status>Fail</Status><ErrorCode>1001</ErrorCode><ErrorMessage>Statement could not be generated at this time. Please try again shortly.</ErrorMessage>',
        ),
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = fetchFlexStatement('token-c', '123').catch((error) => error);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(28_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await vi.runAllTimersAsync();
    expect(await result).toMatchObject({ code: '1001', revoked: false });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('stops at once when IBKR blocks the token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(
          flexResponse(
            '<Status>Fail</Status><ErrorCode>1025</ErrorCode><ErrorMessage>Too many failed attempts. Please review your configuration.</ErrorMessage>',
          ),
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const error = await fetchFlexStatement('token-d', '123').catch((error) => error);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(error).toMatchObject({
      message:
        'IBKR is blocking Flex requests for this token after too many failed attempts. Try again later. (code 1025)',
      code: '1025',
      revoked: false,
    });
  });

  it('shares a finished download for 5 minutes, and requests a failed one again', async () => {
    vi.useFakeTimers();
    const fetchMock = vi
      .fn()
      .mockImplementation(
        async () =>
          new Response(
            flexResponse(
              '<ErrorCode>1003</ErrorCode><ErrorMessage>Statement is not available.</ErrorMessage>',
            ),
          ),
      )
      .mockResolvedValueOnce(
        new Response(
          flexResponse(
            '<ErrorCode>1003</ErrorCode><ErrorMessage>Statement is not available.</ErrorMessage>',
          ),
        ),
      )
      .mockResolvedValueOnce(
        new Response(flexResponse('<Status>Success</Status><ReferenceCode>555</ReferenceCode>')),
      )
      .mockResolvedValueOnce(new Response(xml));
    vi.stubGlobal('fetch', fetchMock);

    const failed = fetchFlexStatement('token-e', '123').catch((error) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await failed).toMatchObject({ code: '1003' });

    const download = fetchFlexStatement('token-e', '123');
    await vi.advanceTimersByTimeAsync(20_000);
    expect((await download)[0].accountId).toBe('U7000001');
    expect(fetchFlexStatement('token-e', '123')).toBe(download);
    expect(fetchMock).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const expired = fetchFlexStatement('token-e', '123');
    expect(expired).not.toBe(download);
    await Promise.all([expired.catch(() => {}), vi.advanceTimersByTimeAsync(1_000)]);
  });

  it('throws a revoked error when the token expired', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            flexResponse(
              '<Status>Fail</Status><ErrorCode>1012</ErrorCode><ErrorMessage>Token has expired.</ErrorMessage>',
            ),
          ),
        ),
    );

    const error = await fetchFlexStatement('token-b', '123').catch((error) => error);

    expect(error).toBeInstanceOf(IbkrFlexError);
    expect(error).toMatchObject({
      message: 'IBKR: Token has expired. (code 1012)',
      code: '1012',
      revoked: true,
    });
  });
});
