import { timingSafeEqual } from 'node:crypto';

export function nbaCronAuthorized(authorization: string | null) {
  const expected = process.env.CRON_SECRET?.trim();
  const supplied = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!expected || expected.length < 32 || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}