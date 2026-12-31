import { createHmac, timingSafeEqual } from 'node:crypto';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const signature = (payload: string, key: string) => createHmac('sha256', key)
  .update(`deepside-saved-research-v1:${payload}`).digest('base64url');
const validKey = (key: string | undefined): key is string => typeof key === 'string'
  && key.length >= 32 && !/\s|\[(SENSITIVE|REDACTED)\]/i.test(key);

export function savedResearchSigningConfigured(): boolean {
  return validKey(process.env.PAID_RESEARCH_OPERATOR_SECRET);
}

export function issueSavedResearchAccess(input: { sessionId: string; date: string; expiresAt: number },
  key: string, now = Date.now()) {
  if (!validKey(key) || !uuid.test(input.sessionId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)
    || !Number.isSafeInteger(input.expiresAt) || input.expiresAt <= now || input.expiresAt > now + 86400000)
    throw new Error('INVALID_SAVED_RESEARCH_GRANT');
  const payload = Buffer.from(JSON.stringify({ v: 1, sessionId: input.sessionId, date: input.date,
    issuedAt: now, expiresAt: input.expiresAt, permission: 'saved-research-read' })).toString('base64url');
  return `${payload}.${signature(payload, key)}`;
}

export function verifySavedResearchAccess(token: string | null, sessionId: string, date: string,
  key: string | undefined, now = Date.now()): boolean {
  if (!validKey(key) || !token || token.length > 2000) return false;
  try {
    const parts = token.split('.');
    if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9_-]+$/.test(part))) return false;
    const expected = Buffer.from(signature(parts[0], key));
    const received = Buffer.from(parts[1]);
    if (expected.length !== received.length || !timingSafeEqual(expected, received)) return false;
    const grant = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    return grant.v === 1 && uuid.test(sessionId) && grant.sessionId === sessionId && grant.date === date
      && grant.permission === 'saved-research-read' && Number.isSafeInteger(grant.issuedAt)
      && Number.isSafeInteger(grant.expiresAt) && grant.issuedAt <= now && now < grant.expiresAt
      && grant.expiresAt - grant.issuedAt > 0 && grant.expiresAt - grant.issuedAt <= 86400000;
  } catch { return false; }
}

export function savedResearchReadAuthorized(request: Request, sessionId: string, date: string) {
  if (process.env.NODE_ENV !== 'production') return true;
  const cookie = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(`deepside_nba_read_${sessionId}=`))?.split('=').slice(1).join('=') ?? null;
  return [request.headers.get('x-deepside-research-share'), cookie].some(token =>
    verifySavedResearchAccess(token, sessionId, date, process.env.PAID_RESEARCH_OPERATOR_SECRET));
}

export function savedResearchReadCookie(sessionId: string, date: string, now = Date.now()): string {
  const token = issueSavedResearchAccess({ sessionId, date, expiresAt: now + 86400000 },
    process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '', now);
  return `deepside_nba_read_${sessionId}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/api; Max-Age=86400`;
}

export function savedResearchOperatorAuthorized(request: Request): boolean {
  if (process.env.NODE_ENV !== 'production') return true;
  const supplied = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  const key = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!validKey(key) || !supplied) return false;
  const expected = createHmac('sha256', key).update('operator-session-access').digest();
  const received = createHmac('sha256', supplied).update('operator-session-access').digest();
  return timingSafeEqual(expected, received);
}