import 'server-only';

import { timingSafeEqual } from 'node:crypto';

import { env } from '@/lib/env';

/**
 * Verifies the Bearer token sent by Vercel Cron using constant-time comparison.
 */
export function isValidCronRequest(request: Request): boolean {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) {
    return false;
  }

  const expected = Buffer.from(`Bearer ${env.CRON_SECRET}`);
  const actual = Buffer.from(authHeader);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
