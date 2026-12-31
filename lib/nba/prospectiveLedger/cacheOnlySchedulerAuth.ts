import { timingSafeEqual } from 'node:crypto';

export function cacheOnlySchedulerAuthorized(authorization: string | null): boolean {
  const expected = process.env.NBA_CACHE_ONLY_SCHEDULER_SECRET;
  const supplied = authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
  if (!expected || expected.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(expected) || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}