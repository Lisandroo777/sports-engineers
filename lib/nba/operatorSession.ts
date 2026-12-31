import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hasDurableKV, kvDel, kvEval, kvGetJson } from '../storage/kv';

export const NBA_OPERATOR_SESSION_COOKIE = '__Host-deepside_operator';
export const NBA_OPERATOR_BOOTSTRAP_COOKIE = '__Host-deepside_operator_bootstrap';
const SUBJECT = 'F8cWoMql0tqKB80Bpx4ua5Aa';
const USERNAME = 'lisandroo777';
const BOOTSTRAP_TTL_MS = 120_000;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const HEX_32 = /^[a-f0-9]{64}$/;
const KEY_PREFIX = 'nba:operator:{nba-operator-session}:';

export type NBAOperatorSession = {
  version: 1;
  subject: string;
  origin: string;
  issuedAtMs: number;
  expiresAtMs: number;
  permission: 'nba-research-only';
};

export class NBAOperatorSessionError extends Error {
  constructor(public readonly status: number) {
    super('Operator session unavailable or request rejected.');
  }
}

function configuration() {
  if (typeof window !== 'undefined'
    || process.env.NBA_OPERATOR_SESSIONS_ENABLED !== 'true'
    || process.env.VERCEL_ENV !== 'preview'
    || process.env.NBA_OPERATOR_VERCEL_USER_ID !== SUBJECT
    || process.env.NBA_OPERATOR_VERCEL_USERNAME !== USERNAME
    || !process.env.PAID_RESEARCH_OPERATOR_SECRET?.trim()
    || !hasDurableKV()) throw new NBAOperatorSessionError(503);
  return process.env.PAID_RESEARCH_OPERATOR_SECRET;
}

function requestOrigin(request: Request, requireOrigin = true) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  if (url.protocol !== 'https:' || url.username || url.password
    || (requireOrigin ? origin !== url.origin : origin !== null && origin !== url.origin)) {
    throw new NBAOperatorSessionError(403);
  }
  return url.origin;
}

export function requireNBAOperatorOrigin(request: Request) {
  configuration();
  return requestOrigin(request);
}

function cookieValue(request: Request, name: string) {
  const values = (request.headers.get('cookie') ?? '').split(';')
    .map(part => part.trim()).filter(part => part.startsWith(`${name}=`));
  return values.length === 1 ? values[0].slice(name.length + 1) : null;
}

function cookie(name: string, value: string, maxAge: number) {
  return `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearNBAOperatorSessionCookies() {
  return [cookie(NBA_OPERATOR_SESSION_COOKIE, '', 0), cookie(NBA_OPERATOR_BOOTSTRAP_COOKIE, '', 0)];
}

function hash(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function sign(secret: string, value: string) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function equalHex(actual: unknown, expected: string) {
  return typeof actual === 'string' && HEX_32.test(actual)
    && timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(expected, 'hex'));
}

function exactObject(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function validTimes(issued: unknown, expires: unknown, now: number, maxTtl: number): boolean {
  return Number.isSafeInteger(issued) && Number.isSafeInteger(expires)
    && (issued as number) >= 0 && (issued as number) <= now
    && (expires as number) > now && (expires as number) > (issued as number)
    && (expires as number) - (issued as number) <= maxTtl;
}

export async function createNBAOperatorChallenge(request: Request) {
  const secret = configuration();
  const origin = requestOrigin(request);
  const issuedAtMs = Date.now();
  const nonce = randomBytes(32).toString('hex');
  const signature = sign(secret, `deepside-nba-operator-bootstrap-v1:${origin}:${nonce}:${issuedAtMs}`);
  return {
    body: { challenge: hash(nonce), origin, expiresAtMs: issuedAtMs + BOOTSTRAP_TTL_MS },
    cookie: cookie(NBA_OPERATOR_BOOTSTRAP_COOKIE, `${nonce}.${issuedAtMs}.${signature}`, BOOTSTRAP_TTL_MS / 1000),
  };
}

const ACTIVATE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 or redis.call('EXISTS', KEYS[2]) == 1 then
  return 0
end
redis.call('SET', KEYS[1], 'used', 'PX', ARGV[1])
redis.call('SET', KEYS[2], ARGV[2], 'PX', ARGV[3])
return 1
`;

export async function activateNBAOperatorSession(request: Request, grant: unknown) {
  const secret = configuration();
  const origin = requestOrigin(request);
  if (!exactObject(grant, ['payload', 'signature']) || typeof grant.payload !== 'string'
    || grant.payload.length > 4096
    || !equalHex(grant.signature, sign(secret, `deepside-nba-operator-activation-v1:${grant.payload}`))) {
    throw new NBAOperatorSessionError(403);
  }
  let payload: unknown;
  try { payload = JSON.parse(grant.payload); } catch { throw new NBAOperatorSessionError(403); }
  const now = Date.now();
  if (!exactObject(payload, ['version', 'subject', 'username', 'origin', 'challenge', 'issuedAtMs', 'expiresAtMs', 'nonce', 'purpose'])
    || payload.version !== 1 || payload.subject !== SUBJECT || payload.username !== USERNAME
    || payload.origin !== origin || payload.purpose !== 'nba-research-operator'
    || typeof payload.nonce !== 'string' || !HEX_32.test(payload.nonce)
    || !validTimes(payload.issuedAtMs, payload.expiresAtMs, now, BOOTSTRAP_TTL_MS)) {
    throw new NBAOperatorSessionError(403);
  }
  const bootstrap = cookieValue(request, NBA_OPERATOR_BOOTSTRAP_COOKIE)?.split('.');
  const [nonce, issued, signature] = bootstrap ?? [];
  const bootstrapIssuedAtMs = Number(issued);
  if (bootstrap?.length !== 3 || !HEX_32.test(nonce ?? '') || !/^\d+$/.test(issued ?? '')
    || !validTimes(bootstrapIssuedAtMs, bootstrapIssuedAtMs + BOOTSTRAP_TTL_MS, now, BOOTSTRAP_TTL_MS)
    || (payload.issuedAtMs as number) < bootstrapIssuedAtMs
    || !equalHex(signature, sign(secret, `deepside-nba-operator-bootstrap-v1:${origin}:${nonce}:${issued}`))
    || !equalHex(payload.challenge, hash(nonce))) throw new NBAOperatorSessionError(403);

  const token = randomBytes(32).toString('hex');
  const session: NBAOperatorSession = {
    version: 1, subject: SUBJECT, origin, issuedAtMs: now,
    expiresAtMs: now + SESSION_TTL_MS, permission: 'nba-research-only',
  };
  try {
    const result = await kvEval<number>(ACTIVATE_SCRIPT,
      [`${KEY_PREFIX}grant:${hash(payload.nonce)}`, `${KEY_PREFIX}session:${hash(token)}`],
      [SESSION_TTL_MS, JSON.stringify(session), SESSION_TTL_MS]);
    if (result !== 1) throw new NBAOperatorSessionError(403);
  } catch (error) {
    if (error instanceof NBAOperatorSessionError) throw error;
    throw new NBAOperatorSessionError(503);
  }
  return { session, cookie: cookie(NBA_OPERATOR_SESSION_COOKIE, token, SESSION_TTL_MS / 1000) };
}

export async function inspectNBAOperatorSession(request: Request): Promise<NBAOperatorSession | null> {
  configuration();
  const origin = requestOrigin(request, !['GET', 'HEAD'].includes(request.method));
  const token = cookieValue(request, NBA_OPERATOR_SESSION_COOKIE);
  if (!token || !HEX_32.test(token)) return null;
  let record: unknown;
  try {
    record = await kvGetJson<unknown>(`${KEY_PREFIX}session:${hash(token)}`);
  } catch { throw new NBAOperatorSessionError(503); }
  if (!exactObject(record, ['version', 'subject', 'origin', 'issuedAtMs', 'expiresAtMs', 'permission'])
    || record.version !== 1 || record.subject !== SUBJECT || record.origin !== origin
    || record.permission !== 'nba-research-only'
    || !validTimes(record.issuedAtMs, record.expiresAtMs, Date.now(), SESSION_TTL_MS)) return null;
  return record as NBAOperatorSession;
}

export async function readNBAOperatorSession(request: Request): Promise<NBAOperatorSession | null> {
  try { return await inspectNBAOperatorSession(request); } catch { return null; }
}

export async function revokeNBAOperatorSession(request: Request): Promise<void> {
  configuration();
  requestOrigin(request);
  const token = cookieValue(request, NBA_OPERATOR_SESSION_COOKIE);
  if (!token || !HEX_32.test(token)) return;
  try { await kvDel(`${KEY_PREFIX}session:${hash(token)}`); }
  catch { throw new NBAOperatorSessionError(503); }
}

export async function activateNBAOperatorPasskeySession(request: Request) {
  const origin = requireNBAOperatorOrigin(request);
  const now = Date.now();
  const token = randomBytes(32).toString('hex');
  const session: NBAOperatorSession = {
    version: 1, subject: SUBJECT, origin, issuedAtMs: now,
    expiresAtMs: now + SESSION_TTL_MS, permission: 'nba-research-only',
  };
  const saved = await kvEval<number>(
    "if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2]) return 1",
    [`${KEY_PREFIX}session:${hash(token)}`], [JSON.stringify(session), SESSION_TTL_MS]);
  if (saved !== 1) throw new NBAOperatorSessionError(503);
  return { session, cookie: cookie(NBA_OPERATOR_SESSION_COOKIE, token, SESSION_TTL_MS / 1000) };
}