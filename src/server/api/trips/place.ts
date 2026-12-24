import 'server-only';

import { generateText, Output } from 'ai';
import { cacheLife } from 'next/cache';
import { z } from 'zod';

import { AI_MODELS, getAnthropic } from '@/lib/ai';

const SYSTEM_PROMPT = `You get the merchant names and currencies of the card payments of one trip, as a bank statement wrote them. Say where the trip was.

Return place: the city, like "Athens, Greece", or the region when the payments span several towns, like "Lake Como, Italy". Use English names.
- The airport, station or shops of the home city at the start or the end of the trip don't count.
- Online merchants, airlines and booking sites don't count.
- Return null when the names don't show a place.`;

/**
 * Asks Claude where the payments of a trip were, like "Athens, Greece". The answer for the same
 * payments is kept until the next deploy, so a failure throws instead of returning null. It's kept
 * in the platform's remote cache, because serverless instances lose their memory between requests.
 *
 * @param payments Sorted, so the same ones hit the cache
 */
export async function askTripPlace(payments: { name: string; currency: string }[]) {
  'use cache: remote';
  cacheLife('max');

  const anthropic = getAnthropic();
  const response = await generateText({
    model: anthropic(AI_MODELS.fast),
    maxOutputTokens: 2048,
    system: SYSTEM_PROMPT,
    prompt: JSON.stringify(payments),
    output: Output.object({ schema: z.object({ place: z.string().nullable() }) }),
    providerOptions: {
      anthropic: {
        thinking: { type: 'adaptive' },
        effort: 'low',
      },
    },
  });
  return response.output.place?.trim() || null;
}
