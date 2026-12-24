import 'server-only';

import { createAnthropic } from '@ai-sdk/anthropic';

import { env } from '@/lib/env';

/** Shared Claude model IDs chosen for capability, latency, and token cost per workload. */
export const AI_MODELS = {
  /** Balanced speed, reasoning, and cost for interactive multi-tool financial analysis. */
  assistant: 'claude-sonnet-5-6',
  /** Fast, low-cost model for structured classification, cleanup, and extraction. */
  fast: 'claude-haiku-5-5',
} as const;

let anthropicClient: ReturnType<typeof createAnthropic> | null = null;

/** Returns a shared Anthropic AI SDK provider instance. */
export function getAnthropic() {
  anthropicClient ??= createAnthropic({ apiKey: env.ANTHROPIC_API_KEY });
  return anthropicClient;
}
