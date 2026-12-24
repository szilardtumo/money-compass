import { sql } from 'drizzle-orm';
import { revalidateTag } from 'next/cache';
import type { NextRequest } from 'next/server';

import { isValidCronRequest } from '@/lib/api/cron';
import { formatUtcDay } from '@/lib/utils/formatters';
import { apiQueries } from '@/server/api/queries';
import { getAdminDb, schema } from '@/server/db';

interface ExchangeRatesResponse {
  success: true;
  terms: string;
  privacy: string;
  timestamp: number;
  date: string;
  base: string;
  rates: {
    [currency: string]: number;
  };
}

interface ExchangeRatesError {
  success: false;
  error: string;
  description: string;
}

export async function GET(request: NextRequest) {
  if (!isValidCronRequest(request)) {
    return Response.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const response = await fetch('https://api.fxratesapi.com/latest?base=USD', {
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as Partial<ExchangeRatesError>;
    return Response.json(
      {
        success: false,
        error:
          data.description || data.error || `Failed to fetch exchange rates (${response.status}).`,
      },
      { status: 500 },
    );
  }

  const data = (await response.json().catch(() => null)) as Partial<ExchangeRatesResponse> | null;
  if (!data?.rates || typeof data.rates !== 'object') {
    return Response.json(
      { success: false, error: 'Exchange rates provider returned an invalid payload.' },
      { status: 500 },
    );
  }

  const currencies = await apiQueries.currencies.getCurrencies();
  const rateById = new Map<string, number>();
  const missingCurrencies: string[] = [];
  for (const currency of currencies) {
    const rate = data.rates[currency.id.toUpperCase()];
    if (Number.isFinite(rate) && rate > 0) {
      rateById.set(currency.id, rate);
    } else {
      missingCurrencies.push(currency.id);
    }
  }
  if (missingCurrencies.length) {
    console.warn('Missing exchange rates from provider:', missingCurrencies.join(', '));
  }

  const validCurrencies = [...rateById.entries()];
  const exchangeRates = validCurrencies.flatMap(([from, fromRate]) =>
    validCurrencies.map(([to, toRate]) => ({ from, to, rate: toRate / fromRate })),
  );

  if (!exchangeRates.length) {
    return Response.json(
      { success: false, error: 'No valid exchange rates returned.' },
      { status: 500 },
    );
  }

  const rateDate =
    typeof data.date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(data.date)
      ? data.date.slice(0, 10)
      : formatUtcDay(new Date());
  const historicalRows = validCurrencies
    .filter(([currency]) => currency !== 'usd')
    .map(([currency, rateToUsd]) => ({ date: rateDate, currency, rateToUsd }));

  try {
    const db = await getAdminDb();
    await db.admin.transaction(async (tx) => {
      await tx
        .insert(schema.exchangeRates)
        .values(exchangeRates)
        .onConflictDoUpdate({
          target: [schema.exchangeRates.from, schema.exchangeRates.to],
          set: { rate: sql`EXCLUDED.rate` },
        });
      if (historicalRows.length) {
        await tx
          .insert(schema.historicalExchangeRates)
          .values(historicalRows)
          .onConflictDoUpdate({
            target: [schema.historicalExchangeRates.date, schema.historicalExchangeRates.currency],
            set: { rateToUsd: sql`EXCLUDED.rate_to_usd` },
          });
      }
    });

    revalidateTag('currencies', 'max');
    return Response.json({
      success: true,
      count: exchangeRates.length,
      historicalCount: historicalRows.length,
    });
  } catch (error) {
    console.error('Failed to persist exchange rates:', error);
    return Response.json(
      { success: false, error: 'Failed to save exchange rates.' },
      { status: 500 },
    );
  }
}
