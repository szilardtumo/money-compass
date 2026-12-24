import 'server-only';

import { createAnthropic } from '@ai-sdk/anthropic';

import { env } from '@/lib/env';

let anthropicClient: ReturnType<typeof createAnthropic> | null = null;

/** Returns a shared Anthropic AI SDK provider instance. */
export function getAnthropic() {
  anthropicClient ??= createAnthropic({ apiKey: env.ANTHROPIC_API_KEY });
  return anthropicClient;
}
