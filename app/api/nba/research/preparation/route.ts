import { NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { isValidSlateDate, todaySlateDate, tomorrowSlateDate } from '../../../../../lib/dateModel';
import { readNBAOperatorSession } from '../../../../../lib/nba/operatorSession';
import { NBA_FULL_SLATE_MARKETS } from '../../../../../lib/nba/fullSlateScope';
import { readNBAEligibilitySnapshot } from '../../../../../lib/nba/gameEligibility';
import { bindNBAScheduleToOddsEvents, diagnoseNBAUnmatchedEvent, nbaFullSlatePlanToken } from '../../../../../lib/nba/prediction/researchPreflight';
import { PreparationEventNotListedError, PREPARATION_EVENT_NOT_LISTED_RETRY_AFTER_SECONDS,
  recoverV1FullSlatePreparation } from '../../../../../lib/nba/prediction/v1FullSlateExecutionCoordinator';
import { authorizeV1DiscoveryForServerOperator, runV1DiscoveryForServerOperator,
  withV1NoPaidDiscoveryTransport } from '../../../../../lib/nba/prediction/v1DiscoveryProducerServer';
import { readV1DiscoveryEvidence } from '../../../../../lib/nba/prediction/v1DiscoveryEvidence';
import { createNBAV1PrivateBlob } from '../../../../../lib/nba/prediction/v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from '../../../../../lib/nba/prediction/v1ReceiptBlobAdapter';
import { withCachedOddsOnly } from '../../../../../lib/odds/client';
import { readPersistentCache } from '../../../../../lib/odds/persistentCache';
import { inspectNBALocalScopeClaims, readSharedNBAAcquisitionAuthority, recordProviderRemaining } from '../../../../../lib/odds/autoRefreshLedger';
import { getDurableKVStatus, getSharedAcquisitionLedgerStatus, kvEval } from '../../../../../lib/storage/kv';
import { acquisitionNamespace } from '../../../../../lib/storage/acquisitionNamespace';
import { coordinatorBridgeEnabled, coordinatorRequiresBridge, forwardToNBACoordinator,
  safeNBACoordinatorBridgeFailureCode } from '../../../../../lib/nba/coordinatorBridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const headers = { 'Cache-Control': 'private, no-store' };
const query = 'NBA full slate';
const executionIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const eventIdPattern = /^[a-f0-9]{32}$/;
const freeEventsCacheKey = 'https://api.the-odds-api.com/v4/sports/basketball_nba/events';
const mappingMaxAgeMs = 180_000;
const previewEndpoint = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const previewBlobStore = 'Jq6ofPUXTHRKoXx0';
const reply = (body: object, status: number) => NextResponse.json(body, { status, headers });
const safePreparationFailureCodePattern = /^(?:PREPARATION|V1_SLATE)_[A-Z0-9_]{1,80}$/;

function preparationFailureCode(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  return safePreparationFailureCodePattern.test(message) ? message : 'PREPARATION_UNAVAILABLE';
}

type EventMapping = { gameId: string; eventId: string };
class EventNotListed extends Error {
  constructor(readonly retryAfter: number) { super('PREPARATION_EVENT_NOT_LISTED'); }
}
const mappingClaim = `-- nba-one-game-mapping:claim
local kind = redis.call('TYPE', KEYS[1]).ok
if kind == 'none' then
  redis.call('HSET', KEYS[1], 'scope', ARGV[1], 'state', 'PENDING')
  return 'CLAIMED'
end
if kind ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('HGET', KEYS[1], 'scope') ~= ARGV[1] then return 'CONFLICT' end
if redis.call('HGET', KEYS[1], 'state') == 'READY' and redis.call('HLEN', KEYS[1]) == 4 then
  return {'READY', redis.call('HGET', KEYS[1], 'payload'), redis.call('HGET', KEYS[1], 'signature')}
end
if redis.call('HGET', KEYS[1], 'state') == 'MISSING' and redis.call('HLEN', KEYS[1]) == 4 then
  return {'MISSING', redis.call('HGET', KEYS[1], 'payload'), redis.call('HGET', KEYS[1], 'signature')}
end
return 'UNCERTAIN'`;
const mappingComplete = `-- nba-one-game-mapping:complete
if redis.call('TYPE', KEYS[1]).ok ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('HLEN', KEYS[1]) ~= 2 or redis.call('HGET', KEYS[1], 'scope') ~= ARGV[1]
  or redis.call('HGET', KEYS[1], 'state') ~= 'PENDING' then return 'CONFLICT' end
redis.call('HSET', KEYS[1], 'state', 'READY', 'payload', ARGV[2], 'signature', ARGV[3])
return 'READY'`;
const mappingMissing = `-- nba-one-game-mapping:missing
if redis.call('TYPE', KEYS[1]).ok ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('HLEN', KEYS[1]) ~= 2 or redis.call('HGET', KEYS[1], 'scope') ~= ARGV[1]
  or redis.call('HGET', KEYS[1], 'state') ~= 'PENDING' then return 'CONFLICT' end
redis.call('HSET', KEYS[1], 'state', 'MISSING', 'payload', ARGV[2], 'signature', ARGV[3])
return 'MISSING'`;
const mappingRetry = `-- nba-one-game-mapping:retry-missing
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if redis.call('TYPE', KEYS[1]).ok ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('HLEN', KEYS[1]) ~= 4 or redis.call('HGET', KEYS[1], 'scope') ~= ARGV[1]
  or redis.call('HGET', KEYS[1], 'state') ~= 'MISSING'
  or redis.call('HGET', KEYS[1], 'payload') ~= ARGV[2]
  or redis.call('HGET', KEYS[1], 'signature') ~= ARGV[3] or now < tonumber(ARGV[4]) then return 'CONFLICT' end
redis.call('HDEL', KEYS[1], 'payload', 'signature')
redis.call('HSET', KEYS[1], 'state', 'PENDING')
return 'CLAIMED'`;

async function mapSelectedGame(date: string, executionId: string, gameId: string): Promise<EventMapping[]> {
  const [eligibility, cached] = await Promise.all([
    readNBAEligibilitySnapshot(date),
    readPersistentCache<unknown>(freeEventsCacheKey),
  ]);
  const now = Date.now();
  const selected = eligibility.schedule.filter(game => game.id === gameId);
  if (selected.length !== 1 || selected[0].completed || eligibility.statuses.get(gameId) !== 'SCHEDULED'
    || !Number.isFinite(Date.parse(selected[0].gameTime)) || Date.parse(selected[0].gameTime) <= now) {
    throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
  }
  const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '';
  if (secret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(secret)) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
  const key = `nba:prediction:v1:one-game-mapping:${executionId}`;
  const scope = JSON.stringify({ date, gameId });
  const signature = (payload: string) => createHmac('sha256', secret)
    .update(`nba-one-game-mapping:${executionId}:${scope}:${payload}`).digest('hex');
  let claim = await kvEval<unknown>(mappingClaim, [key], [scope]);
  if (Array.isArray(claim) && claim.length === 3 && claim[0] === 'MISSING'
    && typeof claim[1] === 'string' && claim[1].length <= 2000 && typeof claim[2] === 'string'
    && /^[a-f0-9]{64}$/.test(claim[2])
    && timingSafeEqual(Buffer.from(signature(claim[1]), 'hex'), Buffer.from(claim[2], 'hex'))) {
    const saved: unknown = JSON.parse(claim[1]);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)
      || Object.keys(saved).sort().join(',') !== 'discoveryKey,observedAt' || !('observedAt' in saved)
      || !('discoveryKey' in saved) || typeof saved.discoveryKey !== 'string' || !/^[a-f0-9]{64}$/.test(saved.discoveryKey)
      || typeof saved.observedAt !== 'number' || !Number.isSafeInteger(saved.observedAt)
      || saved.observedAt > Date.now()) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    const retryAt = saved.observedAt + mappingMaxAgeMs;
    if (Date.now() < retryAt) throw new EventNotListed(Math.max(1, Math.ceil((retryAt - Date.now()) / 1000)));
    claim = await kvEval<unknown>(mappingRetry, [key], [scope, claim[1], claim[2], retryAt]);
  }
  let raw: unknown;
  let observedAt = NaN;
  let providerRemaining: string | undefined;
  let discoveryKey: string | undefined;
  let payload: string | undefined;
  const discover = async () => {
    const discovery = await withCachedOddsOnly(() => withV1NoPaidDiscoveryTransport(
      () => runV1DiscoveryForServerOperator(authorizeV1DiscoveryForServerOperator())));
    if (typeof discovery.providerRemaining !== 'string' || !/^(0|[1-9]\d*)$/.test(discovery.providerRemaining)
      || !Number.isSafeInteger(Number(discovery.providerRemaining))) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    const evidence = await readV1DiscoveryEvidence(createV1ReceiptBlobAdapter(createNBAV1PrivateBlob()),
      discovery.key, process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '');
    observedAt = Date.parse(evidence.completedAt);
    if (!Number.isSafeInteger(observedAt) || observedAt > Date.now()
      || Date.now() - observedAt >= mappingMaxAgeMs) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    providerRemaining = discovery.providerRemaining;
    discoveryKey = discovery.key;
    raw = evidence.events;
  };
  if (claim === 'CLAIMED') {
    if (cached && (cached.key !== freeEventsCacheKey || !Number.isSafeInteger(cached.cachedAt)
      || cached.cachedAt > now || !Number.isSafeInteger(cached.expiresAt)
      || cached.expiresAt > cached.cachedAt + 300_000)) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    if (cached && cached.expiresAt > now && now - cached.cachedAt < mappingMaxAgeMs) {
      raw = cached.data;
      observedAt = cached.cachedAt;
    } else {
      await discover();
    }
  } else if (Array.isArray(claim) && claim.length === 3 && claim[0] === 'READY'
    && typeof claim[1] === 'string' && claim[1].length <= 2000 && typeof claim[2] === 'string'
    && /^[a-f0-9]{64}$/.test(claim[2])
    && timingSafeEqual(Buffer.from(signature(claim[1]), 'hex'), Buffer.from(claim[2], 'hex'))) {
    payload = claim[1];
    const saved: unknown = JSON.parse(payload);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    const value = saved as Record<string, unknown>;
    if (Object.keys(value).sort().join(',') !== 'event,observedAt' || !Number.isSafeInteger(value.observedAt)) {
      throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    }
    observedAt = value.observedAt as number;
    raw = [value.event];
  } else throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
  if (!Number.isSafeInteger(observedAt) || observedAt > Date.now()
    || Date.now() - observedAt >= mappingMaxAgeMs || !Array.isArray(raw)) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
  const parseEvents = (rows: unknown[]) => {
    const events = rows.map((value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
      const row = value as Record<string, unknown>;
      if (typeof row.id !== 'string' || !eventIdPattern.test(row.id)
        || providerRemaining !== undefined && row.sport_key !== 'basketball_nba'
        || typeof row.home_team !== 'string' || !row.home_team.trim()
        || typeof row.away_team !== 'string' || !row.away_team.trim()
        || typeof row.commence_time !== 'string' || !Number.isFinite(Date.parse(row.commence_time))) {
        throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
      }
      return { id: row.id, homeTeam: row.home_team, awayTeam: row.away_team, commenceTime: row.commence_time };
    });
    if (new Set(events.map(event => event.id)).size !== events.length) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    return events;
  };
  let events = parseEvents(raw);
  let matched = bindNBAScheduleToOddsEvents(eligibility.schedule, events, date).matched.filter(row => row.game.id === gameId);
  if (!payload && !discoveryKey && matched.length !== 1
    && diagnoseNBAUnmatchedEvent(selected[0], eligibility.schedule, events, date) === 'NO_TEAM_MATCH_IN_EVENT_LIST') {
    await discover();
    if (!Array.isArray(raw)) throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    events = parseEvents(raw);
    matched = bindNBAScheduleToOddsEvents(eligibility.schedule, events, date).matched.filter(row => row.game.id === gameId);
  }
  if (matched.length !== 1) {
    if (!payload && discoveryKey && providerRemaining !== undefined
      && diagnoseNBAUnmatchedEvent(selected[0], eligibility.schedule, events, date) === 'NO_TEAM_MATCH_IN_EVENT_LIST') {
      await recordProviderRemaining(providerRemaining);
      const missing = JSON.stringify({ observedAt, discoveryKey });
      if (await kvEval(mappingMissing, [key], [scope, missing, signature(missing)]) !== 'MISSING') {
        throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
      }
      throw new EventNotListed(Math.max(1, Math.ceil((observedAt + mappingMaxAgeMs - Date.now()) / 1000)));
    }
    throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
  }
  if (!payload) {
    if (providerRemaining !== undefined) await recordProviderRemaining(providerRemaining);
    const event = matched[0].event;
    payload = JSON.stringify({ event: { id: event.id, home_team: event.homeTeam,
      away_team: event.awayTeam, commence_time: event.commenceTime }, observedAt });
    if (await kvEval(mappingComplete, [key], [scope, payload, signature(payload)]) !== 'READY') {
      throw new Error('PREPARATION_MAPPING_UNAVAILABLE');
    }
  }
  return [{ gameId, eventId: matched[0].event.id }];
}

function parseMapping(value: unknown): EventMapping[] | null {
  if (!Array.isArray(value) || value.length !== 1) return null;
  const events: EventMapping[] = [];
  for (let index = 0; index < value.length; index++) {
    const row: unknown = value[index];
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || Object.keys(row).sort().join(',') !== 'eventId,gameId') return null;
    const entry = row as Record<string, unknown>;
    if (typeof entry.gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(entry.gameId) || typeof entry.eventId !== 'string'
      || !eventIdPattern.test(entry.eventId)) return null;
    events.push({ gameId: entry.gameId, eventId: entry.eventId });
  }
  return events;
}

function correctPreviewStorage() {
  const app = getDurableKVStatus();
  const ledger = getSharedAcquisitionLedgerStatus();
  const token = process.env.BLOB_READ_WRITE_TOKEN ?? '';
  // Blob SDK prefers OIDC + BLOB_STORE_ID over the read/write token when both exist.
  const sdkStore = process.env.BLOB_STORE_ID?.trim() ?? '';
  return app.configured && !app.bothFamiliesPresent && app.identity?.endpointSHA256 === previewEndpoint
    && app.namespace === 'preview:deepside-nba-research-v1:'
    && ledger.configured && ledger.identity?.endpointSHA256 === previewEndpoint
    && ledger.namespace === acquisitionNamespace()
    && (process.env.NBA_V1_BLOB_PREVIEW_STORE_ID === undefined
      || process.env.NBA_V1_BLOB_PREVIEW_STORE_ID === previewBlobStore)
    && (!sdkStore || sdkStore === previewBlobStore || sdkStore === `store_${previewBlobStore}`)
    && new RegExp(`^vercel_blob_rw_${previewBlobStore}_[^\\s]+$`).test(token)
    && !process.env.VERCEL_BLOB_API_URL && !process.env.NEXT_PUBLIC_VERCEL_BLOB_API_URL
    && !process.env.DEBUG && !process.env.NEXT_PUBLIC_DEBUG && !process.env.NODE_DEBUG;
}

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return reply({ code: 'PREPARATION_PREVIEW_ONLY' }, 403);
  if (coordinatorRequiresBridge()) return reply({ code: 'PREPARATION_OPERATOR_REQUIRED' }, 403);
  if (!await readNBAOperatorSession(request)) return reply({ code: 'PREPARATION_OPERATOR_REQUIRED' }, 403);
  if (request.headers.has('x-deepside-nba-operator-grant') || request.headers.has('authorization')) {
    return reply({ code: 'PREPARATION_GRANT_NOT_ACCEPTED' }, 400);
  }
  if (coordinatorBridgeEnabled()) {
    try { return await forwardToNBACoordinator(request); }
    catch (error) {
      const code = safeNBACoordinatorBridgeFailureCode(error);
      console.error('[nba-preparation] coordinator bridge unavailable', { code });
      return reply({ code, executionStarted: false, grantIssued: false }, 503);
    }
  }
  const initialToday = todaySlateDate();

  let body: unknown;
  try {
    const text = await request.text();
    if (Buffer.byteLength(text) > 10_000) throw new Error('BODY_TOO_LARGE');
    body = JSON.parse(text);
  } catch {
    return reply({ code: 'PREPARATION_REQUEST_INVALID' }, 400);
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !['events,executionId', 'executionId,gameId', 'date,events,executionId', 'date,executionId,gameId']
      .includes(Object.keys(body).sort().join(','))) {
    return reply({ code: 'PREPARATION_REQUEST_INVALID' }, 400);
  }
  const input = body as Record<string, unknown>;
  const date = input.date === undefined ? initialToday : input.date;
  if (typeof input.executionId !== 'string' || !executionIdPattern.test(input.executionId)
    || typeof date !== 'string' || !isValidSlateDate(date)
    || ![initialToday, tomorrowSlateDate()].includes(date)
    || 'gameId' in input && (typeof input.gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(input.gameId))
    || 'events' in input && !parseMapping(input.events)) {
    return reply({ code: 'PREPARATION_REQUEST_INVALID' }, 400);
  }
  const executionId = input.executionId;

  try {
    if (NBA_FULL_SLATE_MARKETS.length !== 15 || !correctPreviewStorage()) throw new Error('PREPARATION_STORAGE_INVALID');
    // The cached free-events response is only a hint. Durable coordinator discovery independently
    // verifies this exact mapping before it can create a complete signed plan.
    const events = 'gameId' in input ? await mapSelectedGame(date, executionId, input.gameId as string) : parseMapping(input.events)!;
    const gameIds = events.map(event => event.gameId);
    const scope = { date, query, markets: [...NBA_FULL_SLATE_MARKETS], selectedGameIds: [...gameIds],
      requiredComplete: { events, maxCredits: 30, maxRequests: 1, eligibilityScope: 'selected-single-game' as const } };
    // This invokes only the coordinator's fenced preparation path, never execution or refresh.
    // The odds client is additionally restricted to its cached/free paths.
    const result = await withCachedOddsOnly(() => withV1NoPaidDiscoveryTransport(
      () => recoverV1FullSlatePreparation(executionId, scope)));
    if (result.executionId !== executionId || result.date !== date || !result.planToken
      || !result.markets || result.markets.length !== 15
      || new Set(result.markets).size !== 15 || result.markets.some(market => !(scope.markets as readonly string[]).includes(market))
      || !result.selectedGameIds || JSON.stringify(result.selectedGameIds) !== JSON.stringify(gameIds)
      || !result.estimateCoversRequestedScope || result.failures.length || result.games.length !== 1
      || !Number.isSafeInteger(result.estimatedCredits) || result.estimatedCredits! < 0 || result.estimatedCredits! > 30
      || !Number.isSafeInteger(result.estimatedRequests) || result.estimatedRequests! < 0 || result.estimatedRequests! > 1
      || result.paidRequests !== 0 || !result.expiresAt || Date.now() >= result.expiresAt
      || result.authorizationExpiresAt !== undefined && Date.now() >= result.authorizationExpiresAt
      || new Set(result.games.map(game => game.gameId)).size !== 1
      || result.games.some(game => !events.some(event => event.gameId === game.gameId && event.eventId === game.eventId)
        || !Array.isArray(game.previouslyPurchasedRefreshes) || game.previouslyPurchasedRefreshes.length !== 0
        || !Array.isArray(game.refreshMarkets) || new Set(game.refreshMarkets).size !== game.refreshMarkets.length
        || game.refreshMarkets.some(market => !(scope.markets as readonly string[]).includes(market)))
      || result.estimatedCredits !== result.games.reduce((sum, game) => sum + game.refreshMarkets.length * 2, 0)
      || result.estimatedRequests !== result.games.filter(game => game.refreshMarkets.length > 0).length
      || nbaFullSlatePlanToken({ date, estimatedCredits: result.estimatedCredits!, markets: result.markets, games: result.games }) !== result.planToken) {
      throw new Error('PREPARATION_INCOMPLETE');
    }

    // Recovery can return an earlier result, so recheck current authority, claims and the selected game.
    const [authority, claims, eligibility] = await Promise.all([
      readSharedNBAAcquisitionAuthority(),
      inspectNBALocalScopeClaims(result.planToken, result.games.map(game => game.eventId)),
      readNBAEligibilitySnapshot(date),
    ]);
    const now = Date.now();
    const upcoming = eligibility.schedule.filter(game => gameIds.includes(game.id) && !game.completed
      && eligibility.statuses.get(game.id) !== 'NOT_SCHEDULED'
      && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > now));
    if (todaySlateDate() !== initialToday || now >= result.expiresAt
      || result.authorizationExpiresAt !== undefined && now >= result.authorizationExpiresAt
      || upcoming.length !== 1 || new Set(upcoming.map(game => game.id)).size !== 1
      || upcoming.some(game => !gameIds.includes(game.id) || eligibility.statuses.get(game.id) !== 'SCHEDULED'
        || !Number.isFinite(Date.parse(game.gameTime)))
      || !authority.accountingReady || !authority.allowance.balanceCurrent
      || result.estimatedCredits! > authority.allowance.dailyAvailable
      || result.estimatedCredits! > authority.allowance.monthlyAvailable
      || authority.allowance.providerAvailable == null || result.estimatedCredits! > authority.allowance.providerAvailable
      || claims.monthlyUnknownCredits !== 0 || claims.scopeClaimed
      || result.games.some(game => game.refreshMarkets.length > 0 && claims.claimedEventIds.includes(game.eventId))) {
      throw new Error('PREPARATION_RECHECK_FAILED');
    }
    return reply({ status: 'PREPARED', ...result, regions: ['us', 'us2'],
      paidRequests: 0, executionStarted: false, grantIssued: false }, 200);
  } catch (error) {
    if (error instanceof EventNotListed) return NextResponse.json({ code: error.message, executionId,
      executionStarted: false, grantIssued: false }, { status: 503,
      headers: { ...headers, 'Retry-After': String(error.retryAfter) } });
    if (error instanceof PreparationEventNotListedError && error.executionId === executionId
      && Number.isSafeInteger(error.retryAfterSeconds) && error.retryAfterSeconds >= 1
      && error.retryAfterSeconds <= PREPARATION_EVENT_NOT_LISTED_RETRY_AFTER_SECONDS) {
      return NextResponse.json({ code: error.code, executionId, executionStarted: false, grantIssued: false },
        { status: 503, headers: { ...headers, 'Retry-After': String(error.retryAfterSeconds) } });
    }
    const code = preparationFailureCode(error);
    console.error('[nba-preparation] preparation failed', { code });
    return reply({ code, executionId,
      executionStarted: false, grantIssued: false }, 503);
  }
}
