import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { NBA_FULL_SLATE_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS, NBA_FULL_SLATE_MAX_INPUT_GAMES,
  NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_DAILY_PROVIDER_CREDIT_LIMIT, getNBAFullSlateApprovalCreditCap } from './fullSlateScope.ts';

export const NBA_OPERATOR_GRANT_HEADER = 'x-deepside-nba-operator-grant';
export const NBA_OPERATOR_GRANT_TTL_MS = 60_000;
export const NBA_SLATE_BATCH_GRANT_MAX_TTL_MS = 180_000;
export const NBA_OPERATOR_GRANT_MARKETS = NBA_SUPPORTED_PLAYER_PROP_MARKETS;
export const NBA_OPERATOR_GRANT_REGIONS = ['us', 'us2'] as const;
export const NBA_OPERATOR_GRANT_MAX_BYTES = 16384;
export const NBA_ONE_OFF_TEST_AUTHORIZATION_MAX_BYTES = 4096;
export const NBA_ONE_OFF_TEST_AUTHORIZATION_TTL_MS = 30 * 24 * 60 * 60_000;
export interface NBAOperatorGrantGame { gameId: string; eventId: string; refreshMarkets: string[] }
export interface VerifiedNBAOneOffTestAuthorization {
  v: 1;
  purpose: 'nba-one-off-test-authorization';
  id: string;
  maxCredits: number;
  maxRequests: number;
  approvedBy: string;
  issuedAt: number;
  expiresAt: number;
}

export interface NBAOperatorGrantScope {
  date: string;
  planToken: string;
  gameId: string;
  eventId: string;
  markets: string[];
  refreshMarkets: string[];
  regions: string[];
  maxCredits: number;
  maxRequests: number;
  games?: NBAOperatorGrantGame[];
  testAuthorization?: Pick<VerifiedNBAOneOffTestAuthorization, 'id' | 'maxCredits' | 'maxRequests' | 'approvedBy' | 'issuedAt' | 'expiresAt'>;
}

export interface VerifiedNBAOperatorGrant extends NBAOperatorGrantScope {
  v: 1;
  purpose: 'nba-one-run';
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}
export interface VerifiedNBASlateBatchGrant extends NBAOperatorGrantScope {
  v: 1;
  purpose: 'nba-slate-batch';
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}
const secretIsValid = (secret: string | undefined): secret is string => typeof secret === 'string'
  && secret.length >= 32 && !/\s|\[(SENSITIVE|REDACTED)\]/i.test(secret);
const signature = (payload: string, secret: string) => createHmac('sha256', secret)
  .update(`deepside-nba-operator-grant-v1:${payload}`).digest('base64url');
const batchSignature = (payload: string, secret: string) => createHmac('sha256', secret)
  .update(`deepside-nba-slate-batch-grant-v1:${payload}`).digest('base64url');
const testAuthorizationSignature = (payload: string, secret: string) => createHmac('sha256', secret)
  .update(`deepside-nba-one-off-test-authorization-v1:${payload}`).digest('base64url');
const same = (left: string, right: string) => {
  const a = Buffer.from(left); const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
const sorted = (values: readonly string[]) => [...values].sort();
const validId = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);

export function validNBAOperatorGrantScope(scope: NBAOperatorGrantScope): boolean {
  if (!scope || typeof scope !== 'object') return false;
  if (scope.testAuthorization !== undefined) {
    const authorization = scope.testAuthorization;
    if (!authorization || typeof authorization !== 'object'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(authorization.id)
      || !Number.isSafeInteger(authorization.maxCredits) || authorization.maxCredits < 1
      || authorization.maxCredits > NBA_DAILY_PROVIDER_CREDIT_LIMIT
      || !Number.isSafeInteger(authorization.maxRequests) || authorization.maxRequests < 1
      || authorization.maxRequests > authorization.maxCredits
      || !Number.isSafeInteger(authorization.issuedAt) || authorization.issuedAt < 1
      || !Number.isSafeInteger(authorization.expiresAt) || authorization.expiresAt < 1
      || !/^[a-f0-9]{64}$/.test(authorization.approvedBy)
      || !Number.isSafeInteger(scope.maxCredits) || scope.maxCredits > authorization.maxCredits
      || !Number.isSafeInteger(scope.maxRequests) || scope.maxRequests > authorization.maxRequests) return false;
  }
  if (scope.games != null) {
    const games = scope.games;
    return /^\d{4}-\d{2}-\d{2}$/.test(scope.date) && /^[a-f0-9]{64}$/.test(scope.planToken)
      && scope.gameId === '' && scope.eventId === '' && Array.isArray(scope.refreshMarkets) && scope.refreshMarkets.length === 0
      && Array.isArray(scope.markets) && scope.markets.length > 0 && new Set(scope.markets).size === scope.markets.length
      && scope.markets.every(market => (NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))
      && Array.isArray(scope.regions) && JSON.stringify(sorted(scope.regions)) === JSON.stringify(sorted(NBA_OPERATOR_GRANT_REGIONS))
      && Array.isArray(games) && games.length > 0 && games.length <= NBA_FULL_SLATE_MAX_INPUT_GAMES
      && new Set(games.map(game => game?.gameId)).size === games.length
      && new Set(games.map(game => game?.eventId)).size === games.length
      && games.every(game => game && validId(game.gameId) && /^[a-f0-9]{32}$/.test(game.eventId)
        && Array.isArray(game.refreshMarkets) && new Set(game.refreshMarkets).size === game.refreshMarkets.length
        && game.refreshMarkets.every(market => scope.markets.includes(market)))
      && Number.isSafeInteger(scope.maxRequests) && scope.maxRequests > 0
      && scope.maxRequests === games.filter(game => game.refreshMarkets.length > 0).length
      && Number.isSafeInteger(scope.maxCredits) && scope.maxCredits > 0 && scope.maxCredits <= getNBAFullSlateApprovalCreditCap()
      && scope.maxCredits === games.reduce((sum, game) => sum + game.refreshMarkets.length * 2, 0);
  }
  return /^\d{4}-\d{2}-\d{2}$/.test(scope.date)
    && /^[a-f0-9]{64}$/.test(scope.planToken)
    && validId(scope.gameId)
    && /^[a-f0-9]{32}$/.test(scope.eventId)
    && Array.isArray(scope.markets) && scope.markets.length > 0 && new Set(scope.markets).size === scope.markets.length
    && scope.markets.every(market => (NBA_OPERATOR_GRANT_MARKETS as readonly string[]).includes(market))
    && Array.isArray(scope.refreshMarkets) && scope.refreshMarkets.length > 0
    && new Set(scope.refreshMarkets).size === scope.refreshMarkets.length
    && scope.refreshMarkets.every(market => scope.markets.includes(market))
    && Array.isArray(scope.regions) && JSON.stringify(sorted(scope.regions)) === JSON.stringify(sorted(NBA_OPERATOR_GRANT_REGIONS))
    && scope.maxRequests === 1 && Number.isSafeInteger(scope.maxCredits) && scope.maxCredits > 0
    && scope.maxCredits <= NBA_OPERATOR_GRANT_MARKETS.length * NBA_OPERATOR_GRANT_REGIONS.length
    && scope.maxCredits === scope.refreshMarkets.length * NBA_OPERATOR_GRANT_REGIONS.length;
}

export function issueNBAOperatorGrant(scope: NBAOperatorGrantScope, secret: string, now = Date.now()): string {
  if (!secretIsValid(secret) || !validNBAOperatorGrantScope(scope)
    || scope.testAuthorization !== undefined && (scope.testAuthorization.expiresAt <= now
      || scope.testAuthorization.issuedAt > now + 5_000)
    || scope.games != null && scope.maxCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) throw new Error('INVALID_NBA_OPERATOR_GRANT_SCOPE');
  const grant: VerifiedNBAOperatorGrant = { ...scope, markets: sorted(scope.markets), refreshMarkets: sorted(scope.refreshMarkets),
    regions: sorted(scope.regions), ...(scope.games ? { games: canonicalNBAOperatorGames(scope.games) } : {}),
    v: 1, purpose: 'nba-one-run', nonce: randomUUID(), issuedAt: now,
    expiresAt: now + NBA_OPERATOR_GRANT_TTL_MS };
  const payload = Buffer.from(JSON.stringify(grant)).toString('base64url');
  const token = `${payload}.${signature(payload, secret)}`;
  if (token.length > NBA_OPERATOR_GRANT_MAX_BYTES) throw new Error('INVALID_NBA_OPERATOR_GRANT_SCOPE');
  return token;
}

/** Issue only after a distinct, explicit operator/passkey approval of the cumulative test caps. */
export function issueNBAOneOffTestAuthorization(input: { maxCredits: number; maxRequests: number; approvedBy: string },
  secret: string, now = Date.now()): string {
  if (!secretIsValid(secret) || !Number.isSafeInteger(now) || now < 0
    || !Number.isSafeInteger(input?.maxCredits) || input.maxCredits < 1
    || input.maxCredits > NBA_DAILY_PROVIDER_CREDIT_LIMIT
    || !Number.isSafeInteger(input?.maxRequests) || input.maxRequests < 1
    || input.maxRequests > input.maxCredits || !/^[a-f0-9]{64}$/.test(input.approvedBy)) {
    throw new Error('INVALID_NBA_ONE_OFF_TEST_AUTHORIZATION');
  }
  const authorization: VerifiedNBAOneOffTestAuthorization = { v: 1, purpose: 'nba-one-off-test-authorization',
    id: randomUUID(), maxCredits: input.maxCredits, maxRequests: input.maxRequests,
    approvedBy: input.approvedBy, issuedAt: now, expiresAt: now + NBA_ONE_OFF_TEST_AUTHORIZATION_TTL_MS };
  const payload = Buffer.from(JSON.stringify(authorization)).toString('base64url');
  const token = `${payload}.${testAuthorizationSignature(payload, secret)}`;
  if (token.length > NBA_ONE_OFF_TEST_AUTHORIZATION_MAX_BYTES) throw new Error('INVALID_NBA_ONE_OFF_TEST_AUTHORIZATION');
  return token;
}

/** A continuation can reuse this signed identity, but cannot select or enlarge its caps. */
export function verifyNBAOneOffTestAuthorization(token: unknown, secret: string | undefined,
  now = Date.now()): VerifiedNBAOneOffTestAuthorization | null {
  if (!secretIsValid(secret) || typeof token !== 'string' || token.length > NBA_ONE_OFF_TEST_AUTHORIZATION_MAX_BYTES
    || !Number.isSafeInteger(now) || now < 0) return null;
  try {
    const [payload, supplied, extra] = token.split('.');
    if (!payload || !supplied || extra != null || !/^[A-Za-z0-9_-]+$/.test(payload)
      || !/^[A-Za-z0-9_-]+$/.test(supplied)
      || !same(testAuthorizationSignature(payload, secret), supplied)) return null;
    const authorization = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VerifiedNBAOneOffTestAuthorization;
    if (authorization.v !== 1 || authorization.purpose !== 'nba-one-off-test-authorization'
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(authorization.id)
      || !Number.isSafeInteger(authorization.issuedAt) || authorization.issuedAt > now + 5_000
      || !Number.isSafeInteger(authorization.maxCredits) || authorization.maxCredits < 1
      || authorization.maxCredits > NBA_DAILY_PROVIDER_CREDIT_LIMIT
      || !Number.isSafeInteger(authorization.maxRequests) || authorization.maxRequests < 1
      || authorization.maxRequests > authorization.maxCredits
      || !/^[a-f0-9]{64}$/.test(authorization.approvedBy)
      || !Number.isSafeInteger(authorization.expiresAt) || authorization.expiresAt <= now
      || authorization.expiresAt <= authorization.issuedAt
      || authorization.expiresAt - authorization.issuedAt > NBA_ONE_OFF_TEST_AUTHORIZATION_TTL_MS) return null;
    return authorization;
  } catch { return null; }
}

export function issueNBASlateBatchGrant(scope: NBAOperatorGrantScope, expiresAt: number, secret: string, now = Date.now()): string {
  if (!secretIsValid(secret) || !validNBAOperatorGrantScope(scope) || !scope.games
    || scope.testAuthorization !== undefined && (scope.testAuthorization.expiresAt <= now
      || scope.testAuthorization.issuedAt > now + 5_000)
    || !Number.isSafeInteger(now) || !Number.isSafeInteger(expiresAt) || expiresAt <= now
    || expiresAt - now > NBA_SLATE_BATCH_GRANT_MAX_TTL_MS) throw new Error('INVALID_NBA_OPERATOR_GRANT_SCOPE');
  const grant: VerifiedNBASlateBatchGrant = { ...scope, markets: sorted(scope.markets), refreshMarkets: [],
    regions: sorted(scope.regions), games: canonicalNBAOperatorGames(scope.games), v: 1, purpose: 'nba-slate-batch',
    nonce: randomUUID(), issuedAt: now, expiresAt };
  const payload = Buffer.from(JSON.stringify(grant)).toString('base64url');
  const token = `${payload}.${batchSignature(payload, secret)}`;
  if (token.length > NBA_OPERATOR_GRANT_MAX_BYTES) throw new Error('INVALID_NBA_OPERATOR_GRANT_SCOPE');
  return token;
}

function readVerifiedGrant(token: string | null, secret: string | undefined, now: number): VerifiedNBAOperatorGrant | null {
  if (!secretIsValid(secret) || !token || token.length > NBA_OPERATOR_GRANT_MAX_BYTES) return null;
  try {
    const [payload, supplied, extra] = token.split('.');
    if (!payload || !supplied || extra != null || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(supplied)
      || !same(signature(payload, secret), supplied)) return null;
    const grant = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VerifiedNBAOperatorGrant;
    if (grant.v !== 1 || grant.purpose !== 'nba-one-run' || !/^[0-9a-f-]{36}$/i.test(grant.nonce)
      || !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt)
      || grant.issuedAt > now + 5_000 || grant.expiresAt <= now
      || grant.testAuthorization !== undefined && (grant.testAuthorization.issuedAt > grant.issuedAt
        || grant.testAuthorization.expiresAt <= now)
      || grant.expiresAt - grant.issuedAt > NBA_OPERATOR_GRANT_TTL_MS || !validNBAOperatorGrantScope(grant)) return null;
    return grant;
  } catch { return null; }
}

function matchesScope(grant: NBAOperatorGrantScope, expected: Partial<NBAOperatorGrantScope>): boolean {
  if (expected.date != null && grant.date !== expected.date
    || expected.planToken != null && grant.planToken !== expected.planToken
    || expected.gameId != null && grant.gameId !== expected.gameId
    || expected.eventId != null && grant.eventId !== expected.eventId
    || expected.maxCredits != null && grant.maxCredits !== expected.maxCredits
    || expected.maxRequests != null && grant.maxRequests !== expected.maxRequests
    || expected.markets != null && JSON.stringify(sorted(grant.markets)) !== JSON.stringify(sorted(expected.markets))
    || expected.refreshMarkets != null && JSON.stringify(sorted(grant.refreshMarkets)) !== JSON.stringify(sorted(expected.refreshMarkets))
    || expected.regions != null && JSON.stringify(sorted(grant.regions)) !== JSON.stringify(sorted(expected.regions))
    || expected.games != null && JSON.stringify(canonicalNBAOperatorGames(grant.games ?? [])) !== JSON.stringify(canonicalNBAOperatorGames(expected.games))) return false;
  return true;
}

export function verifyNBAOperatorGrant(token: string | null, secret: string | undefined,
  expected: Partial<NBAOperatorGrantScope>, now = Date.now()): VerifiedNBAOperatorGrant | null {
  const grant = readVerifiedGrant(token, secret, now);
  return grant && matchesScope(grant, expected) ? grant : null;
}

export function verifyNBASlateBatchGrant(token: string | null, secret: string | undefined,
  expected: Partial<NBAOperatorGrantScope>, now = Date.now()): VerifiedNBASlateBatchGrant | null {
  if (!secretIsValid(secret) || !token || token.length > NBA_OPERATOR_GRANT_MAX_BYTES) return null;
  try {
    const [payload, supplied, extra] = token.split('.');
    if (!payload || !supplied || extra != null || !/^[A-Za-z0-9_-]+$/.test(payload) || !/^[A-Za-z0-9_-]+$/.test(supplied)
      || !same(batchSignature(payload, secret), supplied)) return null;
    const grant = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as VerifiedNBASlateBatchGrant;
    if (grant.v !== 1 || grant.purpose !== 'nba-slate-batch' || !/^[0-9a-f-]{36}$/i.test(grant.nonce)
      || !Number.isSafeInteger(grant.issuedAt) || !Number.isSafeInteger(grant.expiresAt)
      || grant.issuedAt > now + 5_000 || grant.expiresAt <= now
      || grant.testAuthorization !== undefined && (grant.testAuthorization.issuedAt > grant.issuedAt
        || grant.testAuthorization.expiresAt <= now)
      || grant.expiresAt - grant.issuedAt > NBA_SLATE_BATCH_GRANT_MAX_TTL_MS || grant.expiresAt <= grant.issuedAt
      || !grant.games || !validNBAOperatorGrantScope(grant) || !matchesScope(grant, expected)) return null;
    return grant;
  } catch { return null; }
}

export function canonicalNBAOperatorGames(games: readonly NBAOperatorGrantGame[]): NBAOperatorGrantGame[] {
  return games.map(game => ({ gameId: game.gameId, eventId: game.eventId, refreshMarkets: sorted(game.refreshMarkets) }))
    .sort((first, second) => first.gameId.localeCompare(second.gameId));
}

export function hasValidNBAOperatorGrantSignature(request: Request, secret: string | undefined, now = Date.now()): boolean {
  return verifyNBAOperatorGrant(request.headers.get(NBA_OPERATOR_GRANT_HEADER), secret, {}, now) != null;
}
