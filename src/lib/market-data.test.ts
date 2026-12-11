import { afterEach, describe, expect, it, vi } from 'vitest';

import { fetchDailyCloses, toQuoteSymbol } from './market-data';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('toQuoteSymbol', () => {
  it('adds the Yahoo suffix of the IBKR exchange', () => {
    expect(toQuoteSymbol('VWCE', 'IBIS')).toBe('VWCE.DE');
    expect(toQuoteSymbol('PKO', 'WSE')).toBe('PKO.WA');
    expect(toQuoteSymbol('AAPL', 'NASDAQ')).toBe('AAPL');
  });

  it('returns null for an exchange without a suffix', () => {
    expect(toQuoteSymbol('ABC', 'TSEJ')).toBeNull();
  });
});

describe('fetchDailyCloses', () => {
  it('converts pence to pounds', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          chart: {
            result: [
              {
                meta: { currency: 'GBp', gmtoffset: 0 },
                // 2026-11-13 08:00 UTC
                timestamp: [1794556800],
                indicators: { quote: [{ close: [7500] }] },
              },
            ],
          },
        }),
      ),
    );

    expect(await fetchDailyCloses('VUSA.L', new Date('2026-11-13'))).toEqual([
      { date: '2026-11-13', close: 75, currency: 'gbp' },
    ]);
  });

  it('undoes the split adjustment of the closes before each split', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          chart: {
            result: [
              {
                meta: { currency: 'USD', gmtoffset: -14400 },
                // 2024-06-07, 2024-06-10 and 2024-06-11 13:30 UTC
                timestamp: [1717767000, 1718026200, 1718112600],
                events: {
                  splits: {
                    1718026200: { date: 1718026200, numerator: 10, denominator: 1 },
                    1718112600: { date: 1718112600, numerator: 1, denominator: 4 },
                  },
                },
                indicators: { quote: [{ close: [120.89, 121.79, 120.91] }] },
              },
            ],
          },
        }),
      ),
    );

    expect(await fetchDailyCloses('NVDA', new Date('2024-06-07'))).toEqual([
      { date: '2024-06-07', close: 302.225, currency: 'usd' },
      { date: '2024-06-10', close: 30.4475, currency: 'usd' },
      { date: '2024-06-11', close: 120.91, currency: 'usd' },
    ]);
  });

  it('keeps the last close of a date Yahoo sends twice', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          chart: {
            result: [
              {
                meta: { currency: 'EUR', gmtoffset: 3600 },
                // 2026-11-13 08:00 UTC, then 15:30 UTC on the same day
                timestamp: [1794556800, 1794583800],
                indicators: { quote: [{ close: [140.1, 140.5] }] },
              },
            ],
          },
        }),
      ),
    );

    expect(await fetchDailyCloses('VWCE.DE', new Date('2026-11-13'))).toEqual([
      { date: '2026-11-13', close: 140.5, currency: 'eur' },
    ]);
  });

  it('returns null for a symbol Yahoo does not know', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json({ chart: { result: null, error: { code: 'Not Found' } } }, { status: 404 }),
        ),
    );

    expect(await fetchDailyCloses('NOPE.DE', new Date('2026-11-13'))).toBeNull();
  });
});
