import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { isValidSlateDate } from '../../dateModel';
import { prepareNBAStrictPublicEvidence, type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { kvEval } from '../../storage/kv';
import { getOddsRefreshLimits, getOddsRefreshRateDelayMs, inspectNBALocalScopeClaims, NBA_HISTORICAL_ACQUISITION_QUARANTINE,
  readSharedNBAAcquisitionAuthority, recordProviderRemaining } from '../../odds/autoRefreshLedger';
import { readNBAEligibilitySnapshot } from '../gameEligibility';
import { NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_FULL_SLATE_MARKETS, NBA_FULL_SLATE_MAX_INPUT_GAMES } from '../fullSlateScope';
import { NBA_SLATE_BATCH_GRANT_MAX_TTL_MS, verifyNBAOperatorGrant, verifyNBASlateBatchGrant } from '../operatorGrant';
import { recordManualRunFailure } from '../manualRunDiagnostics';
import { matchesNBARequestScope, parseNBARequestScope } from './gameLines/requestScope';
import { bindNBAScheduleToOddsEvents, diagnoseNBAUnmatchedEvent, nbaFullSlatePlanToken } from './researchPreflight';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from './v1ReceiptBlobAdapter';
import { createV1ManualPreparationStore } from './v1ManualPreparation';
import { createV1SingleGamePreflight } from './v1SingleGamePreflight';
import { readV1AcquisitionHistory, readV1RetainedReceipts } from './v1RetainedReceipts';
import { createV1HostedAcquisition, readV1CachedResearchReceipt } from './v1HostedAcquisition';
import { authorizeV1DiscoveryForServerOperator, runV1DiscoveryForServerOperator } from './v1DiscoveryProducerServer';
import { readV1DiscoveryEvidence, V1_DISCOVERY_EVIDENCE_MAX_AGE_MS } from './v1DiscoveryEvidence';
import { readPermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { recoverV1UnindexedAcquisitions } from './v1AcquisitionRecovery';
import { recoverV1WebsitePublication } from './v1WebsiteResearch';
import { createV1RunLease, v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';
import { NBA_RESEARCH_MINIMUM_QUOTE_VALIDITY_MS, NBA_VERIFIED_RESEARCH_MARKETS,
  nbaResearchMarketDeadlineMs } from './researchReceipt';
import { V1PublicResearchNotReadyError } from './v1PreparedAcquisitionReadiness';
import { assertV1AcquisitionConsistencyProven } from './v1AcquisitionConsistencyGate';

type GamePlan = { gameId: string; eventId: string; refreshMarkets: string[]; custodyDigest?: string };
type GameExecution = { gameId: string; eventId: string; preparationId: string | null; runId: string;
  leaseId: string; mode: 'ACQUIRE' | 'RETAINED' };
type GameFailure = { gameId: string; error: string };
type RequiredCompleteScope = { events: Array<{ gameId: string; eventId: string }>; maxCredits: number; maxRequests: number;
  eligibilityScope?: 'selected-single-game' };
type PreparationInput = { date: string; query: string; markets: string[]; selectedGameIds?: string[];
  requiredComplete?: RequiredCompleteScope };
type PreparedGame = { game: GamePlan; execution: GameExecution; expiresAt: number; cost: number;
  previouslyPurchasedRefreshes?: string[] };
type Plan = { version: 1; date: string; query?: string; markets: string[]; games: GamePlan[]; estimatedCredits: number;
  planToken: string; executions: GameExecution[]; failures: GameFailure[]; expiresAt: number;
  selectedGameIds?: string[]; authorizationExpiresAt?: number;
  requestedGameIds?: string[]; excludedGames?: GameFailure[] };
type State = 'READY' | 'RESEARCH_READY' | 'ACQUIRING' | 'PUBLISHED' | 'RECONCILIATION_REQUIRED';
type EmptyPreparation = { executionId: null; games: never[]; failures: GameFailure[]; paidRequests: number;
  date?: undefined; planToken?: undefined; markets?: undefined; selectedGameIds?: undefined; estimatedCredits?: undefined;
  estimatedRequests?: undefined; expiresAt?: undefined; authorizationExpiresAt?: undefined; budget?: undefined;
  accountingReady?: undefined; estimateCoversRequestedScope?: undefined };
export class PreparationEventNotListedError extends Error {
  readonly code = 'PREPARATION_EVENT_NOT_LISTED';
  readonly status = 503;
  constructor(readonly executionId: string, readonly retryAfterSeconds: number) {
    super('PREPARATION_EVENT_NOT_LISTED');
    this.name = 'PreparationEventNotListedError';
  }
}
const emptyPreparation = (failures: GameFailure[]): EmptyPreparation => ({ executionId: null, games: [], failures, paidRequests: 0 });
const errorCode = (error: unknown) => error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message)
  ? error.message : 'V1_SLATE_EXECUTION_FAILED';
const id = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const NBA_SLATE_QUOTE_PUBLISH_RESERVE_MS = NBA_RESEARCH_MINIMUM_QUOTE_VALIDITY_MS;
const NBA_SLATE_DISCOVERY_PREPARATION_RESERVE_MS = 120_000;
export const PREPARATION_EVENT_NOT_LISTED_RETRY_AFTER_SECONDS = Math.ceil(V1_DISCOVERY_EVIDENCE_MAX_AGE_MS / 1000);
const planKey = (executionId: string) => `nba:prediction:v1:slate-execution:${executionId}`;
const stateKey = (executionId: string, gameId: string) => `${planKey(executionId)}:game:${gameId}`;
const authorizationKey = (executionId: string) => `${planKey(executionId)}:authorization`;
const preparationResultKey = (executionId: string) => `${planKey(executionId)}:preparation-result`;
const discoveryCheckpointKey = (executionId: string) => `${planKey(executionId)}:discovery-checkpoint`;
const discoveryRefreshCheckpointKey = (executionId: string, generation: number) =>
  `${planKey(executionId)}:discovery-refresh-checkpoint:${generation}`;
const missingEventCheckpointKey = (executionId: string, generation: number) =>
  `${planKey(executionId)}:missing-event-checkpoint:${generation}`;
const gamePreparationKey = (executionId: string, gameId: string) => `${planKey(executionId)}:preparation:${gameId}`;
const preparationScopeKey = (executionId: string) => `${planKey(executionId)}:preparation-scope`;
const preparationScopeScript = `-- nba-v1-slate-preparation-scope
${v1RunLeaseGuardLua(2, 1, 2)}
local value = redis.call('GET', KEYS[1])
if value then
  if redis.call('PTTL', KEYS[1]) ~= -1 or value ~= ARGV[3] then return 'CONFLICT' end
  return 'EXISTING'
end
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[3])
return 'CREATED'`;
const discoveryClaimScript = `-- nba-v1-slate-discovery-claim
${v1RunLeaseGuardLua(2, 1, 2)}
local scope = redis.call('HGET', KEYS[1], 'scope')
if scope then
  if redis.call('PTTL', KEYS[1]) ~= -1 or scope ~= ARGV[3] then return 'CONFLICT' end
  local result = redis.call('HGET', KEYS[1], 'result')
  if result then return {'READY', result} end
  return 'UNCERTAIN'
end
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
redis.call('HSET', KEYS[1], 'scope', ARGV[3])
return 'CLAIMED'`;
const discoveryCompleteScript = `-- nba-v1-slate-discovery-complete
${v1RunLeaseGuardLua(2, 1, 2)}
if redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('HGET', KEYS[1], 'scope') ~= ARGV[3]
  or redis.call('HEXISTS', KEYS[1], 'result') ~= 0 then return 'CONFLICT' end
redis.call('HSET', KEYS[1], 'result', ARGV[4])
return 'COMPLETED'`;
const discoveryRefreshClaimScript = `-- nba-v1-slate-discovery-refresh-claim
${v1RunLeaseGuardLua(2, 1, 2)}
local scope = redis.call('HGET', KEYS[1], 'scope')
if scope then
  if redis.call('PTTL', KEYS[1]) ~= -1 or scope ~= ARGV[3] then return 'CONFLICT' end
  local result = redis.call('HGET', KEYS[1], 'result')
  if result then return {'READY', result} end
  return 'UNCERTAIN'
end
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
redis.call('HSET', KEYS[1], 'scope', ARGV[3])
return 'CLAIMED'`;
const discoveryRefreshCompleteScript = `-- nba-v1-slate-discovery-refresh-complete
${v1RunLeaseGuardLua(2, 1, 2)}
if redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('HGET', KEYS[1], 'scope') ~= ARGV[3]
  or redis.call('HEXISTS', KEYS[1], 'result') ~= 0 then return 'CONFLICT' end
redis.call('HSET', KEYS[1], 'result', ARGV[4])
return 'COMPLETED'`;
const discoveryCheckpointStateScript = `-- nba-v1-slate-discovery-checkpoint-state
if redis.call('EXISTS', KEYS[1]) == 0 then return 'EMPTY' end
if redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID' end
if redis.call('HEXISTS', KEYS[1], 'scope') == 0 then return 'INVALID' end
local result = redis.call('HGET', KEYS[1], 'result')
if result then return {'READY', result} end
return 'UNCERTAIN'`;
const missingEventCheckpointWriteScript = `-- nba-v1-slate-missing-event-checkpoint
${v1RunLeaseGuardLua(2, 1, 2)}
local current = redis.call('GET', KEYS[1])
if current then
  if redis.call('PTTL', KEYS[1]) ~= -1 then return 'CONFLICT' end
  if ARGV[3] == '' and current == ARGV[4] then return 'EXISTING' end
  if ARGV[3] ~= '' and current == ARGV[3] then
    redis.call('SET', KEYS[1], ARGV[4])
    return 'UPDATED'
  end
  return 'CONFLICT'
end
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
if ARGV[3] ~= '' then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[4])
return 'CREATED'`;
const gamePreparationWriteScript = `-- nba-v1-slate-game-preparation-create
${v1RunLeaseGuardLua(2, 1, 2)}
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[3])
return 'CREATED'`;
const getScript = `-- nba-v1-slate-execution-read
local value = redis.call('GET', KEYS[1])
if not value then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 then return redis.error_reply('V1_SLATE_EXECUTION_EXPIRING') end
return value`;
const createScript = `-- nba-v1-slate-execution-create
for i = 1, #KEYS do if redis.call('EXISTS', KEYS[i]) ~= 0 then return 'CONFLICT' end end
redis.call('SET', KEYS[1], ARGV[1])
for i = 2, #KEYS do redis.call('SET', KEYS[i], ARGV[i]) end
return 'CREATED'`;
const createDurableScript = `-- nba-v1-slate-execution-create-durable
${v1RunLeaseGuardLua(1, 1, 2)}
for i = 2, #KEYS do if redis.call('EXISTS', KEYS[i]) ~= 0 then return 'CONFLICT' end end
for i = 2, #KEYS do redis.call('SET', KEYS[i], ARGV[i + 1]) end
return 'CREATED'`;
const transitionScript = `-- nba-v1-slate-execution-transition
${v1RunLeaseGuardLua(2, 3, 4)}
local state = redis.call('GET', KEYS[1])
if redis.call('PTTL', KEYS[1]) ~= -1 or state ~= ARGV[1] then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[2])
return 'UPDATED'`;
const authorizationScript = `-- nba-v1-slate-execution-authorization
local existing = redis.call('GET', KEYS[1])
if existing then
  if redis.call('PTTL', KEYS[1]) <= 0 or existing ~= ARGV[1] then return 'CONFLICT' end
  return 'EXISTING'
end
local now = redis.call('TIME')
if tonumber(ARGV[2]) <= tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000) then return 'EXPIRED' end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('PEXPIREAT', KEYS[1], ARGV[2])
return 'CREATED'`;
const readAuthorizationScript = `-- nba-v1-slate-execution-authorization-read
local ttl = redis.call('PTTL', KEYS[1])
if ttl == -2 then return false end
if ttl == 0 then return 'EXPIRED' end
if ttl < 0 then return redis.error_reply('V1_SLATE_EXECUTION_AUTHORIZATION_INVALID') end
local value = redis.call('GET', KEYS[1])
if not value then return false end
return value`;

function signingSecret() {
  const operatorSecret = process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '';
  if (operatorSecret.length < 32) throw new Error('V1_SLATE_EXECUTION_NOT_CONFIGURED');
  return operatorSecret;
}

function config() {
  const operatorSecret = signingSecret();
  const discoverySecret = process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '';
  const discoveryOperatorSecret = process.env.V1_DISCOVERY_OPERATOR_SECRET ?? '';
  const apiKey = process.env.THE_ODDS_API_KEY ?? '';
  if ([operatorSecret, discoverySecret, discoveryOperatorSecret].some(value => value.length < 32)
    || !/^[a-zA-Z0-9_-]{16,256}$/.test(apiKey)) throw new Error('V1_SLATE_EXECUTION_NOT_CONFIGURED');
  return { operatorSecret, discoverySecret, discoveryOperatorSecret, apiKey };
}

async function readPlan(executionId: string): Promise<Plan> {
  if (!id.test(executionId)) throw new Error('V1_SLATE_EXECUTION_INVALID');
  const raw = await kvEval<unknown>(getScript, [planKey(executionId)], []);
  if (typeof raw !== 'string' || raw.length > 200000) throw new Error('V1_SLATE_EXECUTION_NOT_FOUND');
  const envelope: { payload?: unknown; signature?: unknown } = JSON.parse(raw);
  if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw new Error('V1_SLATE_EXECUTION_INVALID');
  const expected = createHmac('sha256', signingSecret())
    .update(`nba-v1-slate-execution:${executionId}:${envelope.payload}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(envelope.signature, 'hex'))) throw new Error('V1_SLATE_EXECUTION_INVALID');
  const plan: Plan = JSON.parse(envelope.payload);
  if (plan.version !== 1 || !isValidSlateDate(plan.date)
    || plan.query !== undefined && (typeof plan.query !== 'string' || !plan.query.trim() || plan.query.length > 4000)
    || !Array.isArray(plan.markets) || !Array.isArray(plan.games)
    || !Array.isArray(plan.executions) || !Array.isArray(plan.failures) || plan.games.length !== plan.executions.length
    || plan.selectedGameIds !== undefined && (!Array.isArray(plan.selectedGameIds)
      || plan.selectedGameIds.length > NBA_FULL_SLATE_MAX_INPUT_GAMES
      || new Set(plan.selectedGameIds).size !== plan.selectedGameIds.length
      || plan.selectedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId))
      || plan.games.some(game => !plan.selectedGameIds?.includes(game.gameId)))
    || (plan.excludedGames !== undefined || plan.requestedGameIds !== undefined)
      && (!Array.isArray(plan.excludedGames) || !plan.excludedGames.length || !Array.isArray(plan.requestedGameIds)
        || !plan.selectedGameIds || plan.selectedGameIds.length !== plan.games.length
        || plan.games.some((game, index) => game.gameId !== plan.selectedGameIds![index])
        || new Set(plan.requestedGameIds).size !== plan.requestedGameIds.length
        || plan.requestedGameIds.length > NBA_FULL_SLATE_MAX_INPUT_GAMES
        || plan.requestedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId))
        || new Set(plan.excludedGames.map(row => row?.gameId)).size !== plan.excludedGames.length
        || plan.excludedGames.some(row => !row || row.error !== 'NO_TEAM_MATCH_IN_EVENT_LIST'
          || !plan.requestedGameIds!.includes(row.gameId) || plan.selectedGameIds!.includes(row.gameId))
        || plan.requestedGameIds.length !== plan.selectedGameIds.length + plan.excludedGames.length
        || plan.selectedGameIds.some(gameId => !plan.requestedGameIds!.includes(gameId)))
    || plan.failures.some(failure => typeof failure.gameId !== 'string' || typeof failure.error !== 'string')
    || nbaFullSlatePlanToken(plan) !== plan.planToken || !Number.isSafeInteger(plan.expiresAt)
    || plan.authorizationExpiresAt !== undefined && (!Number.isSafeInteger(plan.authorizationExpiresAt)
      || plan.authorizationExpiresAt > plan.expiresAt)
    || plan.executions.some((game, index) => !id.test(game.runId)
      || (game.mode === 'ACQUIRE' ? typeof game.preparationId !== 'string' || !id.test(game.preparationId)
        || !plan.games[index]?.refreshMarkets.length
        : game.mode !== 'RETAINED' || game.preparationId !== null || plan.games[index]?.refreshMarkets.length !== 0)
      || !id.test(game.leaseId) || game.leaseId === game.runId
      || game.gameId !== plan.games[index]?.gameId || game.eventId !== plan.games[index]?.eventId)
    || new Set(plan.executions.map(game => game.gameId)).size !== plan.executions.length
    || new Set(plan.executions.map(game => game.eventId)).size !== plan.executions.length
    || new Set(plan.executions.map(game => game.runId)).size !== plan.executions.length) {
    throw new Error('V1_SLATE_EXECUTION_INVALID');
  }
  return plan;
}

async function state(executionId: string, gameId: string): Promise<State> {
  const value = await kvEval<unknown>(getScript, [stateKey(executionId, gameId)], []);
  if (value !== 'READY' && value !== 'RESEARCH_READY' && value !== 'ACQUIRING'
    && value !== 'PUBLISHED' && value !== 'RECONCILIATION_REQUIRED') {
    throw new Error('V1_SLATE_EXECUTION_STATE_INVALID');
  }
  return value;
}

async function transition(executionId: string, game: GameExecution, ownership: V1RunLeaseOwnership, from: State, to: State) {
  const result = await kvEval(transitionScript, [stateKey(executionId, game.gameId), v1RunLeaseKey(game.leaseId)],
    [from, to, ownership.owner, ownership.epoch]);
  if (result === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
  if (result !== 'UPDATED' && result !== 'CONFLICT') throw new Error('V1_SLATE_EXECUTION_STATE_INVALID');
  return result === 'UPDATED';
}

export async function prepareV1FullSlateExecution(input: PreparationInput,
  durable?: { executionId: string; ownership: V1RunLeaseOwnership }) {
  if (durable && !id.test(durable.executionId)) throw new Error('V1_SLATE_EXECUTION_INVALID');
  return prepareSlateExecution(input, !input.requiredComplete, durable);
}

export async function recoverV1FullSlatePreparation(executionId: string,
  input: PreparationInput, precollected?: { gameId: string; evidence: NBAPreparedPublicEvidence }) {
  if (typeof window !== 'undefined' || !id.test(executionId)) throw new Error('V1_SLATE_EXECUTION_INVALID');
  if (precollected && (input.requiredComplete?.eligibilityScope !== 'selected-single-game'
    || input.selectedGameIds?.length !== 1 || input.selectedGameIds[0] !== precollected.gameId)) {
    throw new Error('V1_SLATE_EXECUTION_SCOPE_UNSUPPORTED');
  }
  const leases = createV1RunLease();
  const ownership = await leases.acquire(executionId, 120000);
  if (!ownership) throw new Error('V1_SLATE_EXECUTION_BUSY');
  let lost = false;
  let renewal = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal.then(async () => { if (!await leases.renew(executionId, ownership, 120000)) lost = true; })
      .catch(() => { lost = true; });
  }, 30000);
  try {
    tracePreparationStage('READ_EXISTING');
    try { return await readV1FullSlatePreparationResult(executionId, input); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== 'V1_SLATE_EXECUTION_NOT_FOUND') throw error;
    }
    const result = await prepareSlateExecution(input, !input.requiredComplete, { executionId, ownership }, undefined, precollected);
    if (lost) throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
    return result;
  } finally {
    clearInterval(timer);
    await renewal;
    if (!await leases.release(executionId, ownership)) console.error('[nba-slate-preparation] lease release failed');
  }
}

function tracePreparationStage(stage: string) {
  if (process.env.DEEPSIDE2_COORDINATOR_DIAGNOSTICS === 'true') {
    console.error(JSON.stringify({ diagnostic: 'V1_PREPARATION_STAGE', stage }));
  }
}

export async function prepareV1FullSlateRefresh(input: { executionId: string; date: string; query: string; markets: string[];
  selectedGameIds?: string[] }) {
  const prior = await readPlan(input.executionId);
  if (prior.excludedGames && (input.selectedGameIds === undefined
    || JSON.stringify(prior.selectedGameIds) !== JSON.stringify(input.selectedGameIds))) {
    throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
  }
  const { readV1FullSlateJob, isV1RefreshCandidate } = await import('./v1FullSlateWorker');
  const job = await readV1FullSlateJob(input.executionId);
  if (job && isV1RefreshCandidate(job)) {
    if (job.scope.date !== input.date || job.scope.query !== input.query
      || JSON.stringify([...job.scope.markets].sort()) !== JSON.stringify([...input.markets].sort())
      || input.selectedGameIds !== undefined
        && JSON.stringify(job.scope.selectedGameIds ?? null) !== JSON.stringify(input.selectedGameIds)) {
      throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
    }
  } else {
    await readV1CompletedSlatePublications(input, { revalidateEvidence: false });
  }
  return prepareSlateExecution(input, true, undefined, prior.excludedGames ? {
    requestedGameIds: prior.requestedGameIds!, excludedGames: prior.excludedGames,
    events: prior.games.map(game => ({ gameId: game.gameId, eventId: game.eventId })),
  } : undefined);
}

async function prepareSlateExecution(input: PreparationInput,
  proposeRefreshes: boolean, durable?: { executionId: string; ownership: V1RunLeaseOwnership },
  inheritedPartial?: { requestedGameIds: string[]; excludedGames: GameFailure[];
    events: Array<{ gameId: string; eventId: string }> },
  precollected?: { gameId: string; evidence: NBAPreparedPublicEvidence }) {
  if (typeof window !== 'undefined' || !isValidSlateDate(input.date) || typeof input.query !== 'string'
    || !input.query.trim() || input.query.length > 4000 || !Array.isArray(input.markets) || !input.markets.length
    || !input.markets.some(market => market.startsWith('player_')) || new Set(input.markets).size !== input.markets.length
    || input.markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market)
      || !NBA_VERIFIED_RESEARCH_MARKETS.includes(market))
    || input.selectedGameIds !== undefined && (!Array.isArray(input.selectedGameIds)
      || input.selectedGameIds.length > NBA_FULL_SLATE_MAX_INPUT_GAMES
      || new Set(input.selectedGameIds).size !== input.selectedGameIds.length
      || input.selectedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))) {
    throw new Error('V1_SLATE_EXECUTION_SCOPE_UNSUPPORTED');
  }
  const scope = parseNBARequestScope(input.query);
  if (scope.clarification) throw new Error('V1_SLATE_EXECUTION_SCOPE_UNCLEAR');
  if (input.requiredComplete && (!durable || !input.selectedGameIds
    || !Array.isArray(input.requiredComplete.events)
    || input.requiredComplete.events.length !== input.selectedGameIds.length
    || input.requiredComplete.events.some((event, index) => event.gameId !== input.selectedGameIds![index]
      || !/^[a-f0-9]{32}$/.test(event.eventId))
    || new Set(input.requiredComplete.events.map(event => event.eventId)).size !== input.requiredComplete.events.length
    || input.requiredComplete.eligibilityScope !== undefined
      && (input.requiredComplete.eligibilityScope !== 'selected-single-game' || input.selectedGameIds.length !== 1)
    || !Number.isSafeInteger(input.requiredComplete.maxCredits) || input.requiredComplete.maxCredits < 0
    || !Number.isSafeInteger(input.requiredComplete.maxRequests) || input.requiredComplete.maxRequests < 0)) {
    throw new Error('V1_SLATE_REQUIRED_SCOPE_INVALID');
  }
  if (durable) {
    const scopePayload = JSON.stringify({ date: input.date, query: input.query, markets: input.markets,
      selectedGameIds: input.selectedGameIds ?? null, ...(input.requiredComplete ? { requiredComplete: input.requiredComplete } : {}) });
    const scopeSignature = createHmac('sha256', config().operatorSecret)
      .update(`nba-v1-slate-preparation-scope:${durable.executionId}:${scopePayload}`).digest('hex');
    const bound = await kvEval(preparationScopeScript, [preparationScopeKey(durable.executionId), v1RunLeaseKey(durable.executionId)],
      [durable.ownership.owner, durable.ownership.epoch, JSON.stringify({ payload: scopePayload, signature: scopeSignature })]);
    if (bound === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
    if (bound === 'CONFLICT') throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
    if (bound !== 'CREATED' && bound !== 'EXISTING') throw new Error('V1_SLATE_EXECUTION_INVALID');
  }
  tracePreparationStage('ELIGIBILITY');
  const { schedule, statuses } = await readNBAEligibilitySnapshot(input.date);
  const now = Date.now();
  const requestedGameIds = input.selectedGameIds ?? schedule.filter(game => !game.completed
    && statuses.get(game.id) !== 'NOT_SCHEDULED'
    && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > now)).map(game => game.id);
  const requested = new Set(requestedGameIds);
  if (input.requiredComplete) {
    const allUpcoming = schedule.filter(game => (input.requiredComplete!.eligibilityScope !== 'selected-single-game' || requested.has(game.id))
      && !game.completed && statuses.get(game.id) !== 'NOT_SCHEDULED'
      && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > now));
    if (allUpcoming.length !== requested.size || new Set(allUpcoming.map(game => game.id)).size !== requested.size
      || allUpcoming.some(game => !requested.has(game.id)
      || statuses.get(game.id) !== 'SCHEDULED' || !Number.isFinite(Date.parse(game.gameTime)))) {
      throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
    }
  }
  const queryCandidates = schedule.filter(game => matchesNBARequestScope(scope, [game.homeTeam.displayName, game.awayTeam.displayName])
    && requested.has(game.id));
  const failures: GameFailure[] = queryCandidates.filter(game => statuses.get(game.id) === 'UNKNOWN' || !statuses.has(game.id)
    || !Number.isFinite(Date.parse(game.gameTime)))
    .map(game => ({ gameId: game.id, error: 'V1_SLATE_EXECUTION_ELIGIBILITY_UNVERIFIED' }));
  if (input.selectedGameIds !== undefined) {
    const scheduledIds = new Set(schedule.filter(game => !game.completed && statuses.get(game.id) === 'SCHEDULED'
      && Number.isFinite(Date.parse(game.gameTime)) && Date.parse(game.gameTime) > now).map(game => game.id));
    const queryCandidateIds = new Set(queryCandidates.map(game => game.id));
    for (const gameId of requestedGameIds) {
      if (!schedule.some(game => game.id === gameId)) failures.push({ gameId, error: 'V1_SLATE_EXECUTION_GAME_UNAVAILABLE' });
      else if (queryCandidateIds.has(gameId) && !scheduledIds.has(gameId)
        && !failures.some(failure => failure.gameId === gameId)) {
        const selectedGame = schedule.find(game => game.id === gameId)!;
        failures.push({ gameId, error: statuses.get(gameId) === 'UNKNOWN' || !statuses.has(gameId)
          || !Number.isFinite(Date.parse(selectedGame.gameTime))
          ? 'V1_SLATE_EXECUTION_ELIGIBILITY_UNVERIFIED' : 'V1_SLATE_EXECUTION_GAME_UNAVAILABLE' });
      }
    }
  }
  const games = queryCandidates.filter(game => statuses.get(game.id) === 'SCHEDULED' && !game.completed
    && Number.isFinite(Date.parse(game.gameTime)) && Date.parse(game.gameTime) > now);
  if (!games.length) {
    if (durable) throw new Error('V1_SLATE_EXECUTION_GAME_UNAVAILABLE');
    return emptyPreparation(failures);
  }
  const checkpointScope = JSON.stringify({ date: input.date, query: input.query, markets: input.markets,
    selectedGameIds: input.selectedGameIds ?? null, ...(input.requiredComplete ? { requiredComplete: input.requiredComplete } : {}), requestedGameIds,
    schedule: schedule.map(game => ({ id: game.id, gameTime: game.gameTime, completed: game.completed,
      home: game.homeTeam.displayName, away: game.awayTeam.displayName, status: statuses.get(game.id) ?? null })) });
  const { operatorSecret, discoverySecret } = config();
  const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  tracePreparationStage('AUTHORITY');
  const initialAuthority = await readSharedNBAAcquisitionAuthority();
  if (!initialAuthority.bindingMatches || !initialAuthority.providerCredential.runtimeIdentity
    || initialAuthority.providerCredential.storedIdentity !== null && !initialAuthority.providerCredential.matches
    || initialAuthority.allowance.pendingCredits !== 0 || initialAuthority.allowance.monthlyPendingCredits !== 0) {
    throw new Error('V1_SLATE_EXECUTION_AUTHORITY_UNAVAILABLE');
  }
  const readDiscovery = async (refresh = false, refreshGeneration = 0) => {
    tracePreparationStage('DISCOVERY');
    let discovery: { key: string; providerRemaining?: string };
    let newlyDispatched = true;
    if (durable) {
      const signedScope = refresh ? `${checkpointScope}:refresh:${refreshGeneration}` : checkpointScope;
      const checkpointKeys = [refresh ? discoveryRefreshCheckpointKey(durable.executionId, refreshGeneration)
        : discoveryCheckpointKey(durable.executionId), v1RunLeaseKey(durable.executionId)];
      const checkpointArgs = [durable.ownership.owner, durable.ownership.epoch, signedScope];
      const claim = await kvEval<unknown>(refresh ? discoveryRefreshClaimScript : discoveryClaimScript,
        checkpointKeys, checkpointArgs);
      if (claim === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
      if (claim === 'UNCERTAIN') throw new Error('V1_SLATE_DISCOVERY_UNCERTAIN');
      if (claim === 'CONFLICT') throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
      if (claim === 'CLAIMED') {
        discovery = await runV1DiscoveryForServerOperator(authorizeV1DiscoveryForServerOperator());
        if (discovery.providerRemaining === undefined) throw new Error('V1_SLATE_EXECUTION_BALANCE_UNAVAILABLE');
        const payload = JSON.stringify(discovery);
        const signature = createHmac('sha256', operatorSecret)
          .update(`nba-v1-slate-discovery${refresh ? ':refresh' : ''}:${durable.executionId}:${signedScope}:${payload}`).digest('hex');
        const completed = await kvEval(refresh ? discoveryRefreshCompleteScript : discoveryCompleteScript, checkpointKeys,
          [...checkpointArgs, JSON.stringify({ payload, signature })]);
        if (completed === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
        if (completed !== 'COMPLETED') throw new Error('V1_SLATE_DISCOVERY_UNCERTAIN');
      } else if (Array.isArray(claim) && claim.length === 2 && claim[0] === 'READY' && typeof claim[1] === 'string') {
        newlyDispatched = false;
        const envelope: { payload?: unknown; signature?: unknown } = JSON.parse(claim[1]);
        if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
          || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw new Error('V1_SLATE_DISCOVERY_INVALID');
        const expected = createHmac('sha256', operatorSecret)
          .update(`nba-v1-slate-discovery${refresh ? ':refresh' : ''}:${durable.executionId}:${signedScope}:${envelope.payload}`).digest();
        if (!timingSafeEqual(expected, Buffer.from(envelope.signature, 'hex'))) throw new Error('V1_SLATE_DISCOVERY_INVALID');
        discovery = JSON.parse(envelope.payload);
        if (!discovery || typeof discovery.key !== 'string' || !/^[a-f0-9]{64}$/.test(discovery.key)
          || typeof discovery.providerRemaining !== 'string' || !/^(0|[1-9]\d*)$/.test(discovery.providerRemaining)) {
          throw new Error('V1_SLATE_DISCOVERY_INVALID');
        }
      } else throw new Error('V1_SLATE_DISCOVERY_INVALID');
    } else {
      discovery = await runV1DiscoveryForServerOperator(authorizeV1DiscoveryForServerOperator());
    }
    if (discovery.providerRemaining === undefined) throw new Error('V1_SLATE_EXECUTION_BALANCE_UNAVAILABLE');
    if (newlyDispatched) await recordProviderRemaining(discovery.providerRemaining);
    const evidence = await readV1DiscoveryEvidence(archive, discovery.key, discoverySecret);
    const events = evidence.events.map((row: unknown) => {
    if (!row || typeof row !== 'object') throw new Error('V1_SLATE_EXECUTION_DISCOVERY_INVALID');
    const event = row as Record<string, unknown>;
    if (typeof event.id !== 'string' || !/^[a-f0-9]{32}$/.test(event.id) || event.sport_key !== 'basketball_nba'
      || typeof event.home_team !== 'string' || !event.home_team.trim()
      || typeof event.away_team !== 'string' || !event.away_team.trim()
      || typeof event.commence_time !== 'string' || !Number.isFinite(Date.parse(event.commence_time))) {
      throw new Error('V1_SLATE_EXECUTION_DISCOVERY_INVALID');
    }
    return { id: event.id, homeTeam: event.home_team, awayTeam: event.away_team, commenceTime: event.commence_time };
    });
    if (new Set(events.map(event => event.id)).size !== events.length) throw new Error('V1_SLATE_EXECUTION_DISCOVERY_INVALID');
    return { key: discovery.key, evidence, events };
  };
  const MAX_MISSING_EVENT_REFRESH_GENERATIONS = 2;
  type MissingEventCheckpoint = { version: 1; generation: number; executionId: string; scopeHash: string; discoveryKey: string;
    bodySha256: string; completedAt: string; matched: Array<{ gameId: string; eventId: string }>;
    missing: Array<{ gameId: string; eventId: string | null }> };
  const retryAfterForDiscovery = (completedAt: string) => {
    const expiresAt = Date.parse(completedAt) + V1_DISCOVERY_EVIDENCE_MAX_AGE_MS;
    return Math.max(1, Math.min(PREPARATION_EVENT_NOT_LISTED_RETRY_AFTER_SECONDS,
      Math.ceil((expiresAt - Date.now()) / 1000)));
  };
  const readMissingEventCheckpoint = async (): Promise<MissingEventCheckpoint | null> => {
    if (!durable) return null;
    let raw: unknown = null;
    let storedGeneration = -1;
    for (let generation = MAX_MISSING_EVENT_REFRESH_GENERATIONS; generation >= 0; generation -= 1) {
      raw = await kvEval<unknown>(getScript, [missingEventCheckpointKey(durable.executionId, generation)], []);
      if (raw !== null && raw !== false) { storedGeneration = generation; break; }
    }
    if (raw === null || raw === false) return null;
    if (typeof raw !== 'string' || raw.length > 20000) throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID');
    let envelope: { payload?: unknown; signature?: unknown };
    try { envelope = JSON.parse(raw); } catch { throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID'); }
    if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
      || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID');
    const expected = createHmac('sha256', operatorSecret)
      .update(`nba-v1-slate-missing-event:${durable.executionId}:${checkpointScope}:${envelope.payload}`).digest();
    if (!timingSafeEqual(expected, Buffer.from(envelope.signature, 'hex'))) {
      throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID');
    }
    let value: MissingEventCheckpoint;
    try { value = JSON.parse(envelope.payload); } catch { throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID'); }
    const scheduledGameIds = new Set(games.map(game => game.id));
    const expectedEvents = input.requiredComplete
      ? new Map(input.requiredComplete.events.map(event => [event.gameId, event.eventId])) : null;
    if (!value || value.version !== 1 || !Number.isSafeInteger(value.generation)
      || value.generation !== storedGeneration
      || value.generation < 0 || value.generation > MAX_MISSING_EVENT_REFRESH_GENERATIONS || value.executionId !== durable.executionId
      || value.scopeHash !== createHash('sha256').update(checkpointScope).digest('hex')
      || !/^[a-f0-9]{64}$/.test(value.discoveryKey) || !/^[a-f0-9]{64}$/.test(value.bodySha256)
      || !Number.isFinite(Date.parse(value.completedAt)) || Date.parse(value.completedAt) > Date.now()
      || !Array.isArray(value.matched) || !Array.isArray(value.missing) || !value.missing.length
      || value.matched.some(row => !row || !scheduledGameIds.has(row.gameId) || !/^[a-f0-9]{32}$/.test(row.eventId)
        || expectedEvents !== null && expectedEvents.get(row.gameId) !== row.eventId)
      || new Set(value.matched.map(row => row?.gameId)).size !== value.matched.length
      || new Set(value.matched.map(row => row?.eventId)).size !== value.matched.length
      || new Set(value.missing.map(row => row?.gameId)).size !== value.missing.length
      || value.missing.some(row => !row || !scheduledGameIds.has(row.gameId)
        || expectedEvents !== null && expectedEvents.get(row.gameId) !== row.eventId
        || row.eventId !== null && !/^[a-f0-9]{32}$/.test(row.eventId))
      || value.matched.length + value.missing.length !== games.length
      || games.some(game => !value.matched.some(row => row.gameId === game.id)
        && !value.missing.some(row => row.gameId === game.id))) {
      throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID');
    }
    return value;
  };
  const saveMissingEventCheckpoint = async (discovery: Awaited<ReturnType<typeof readDiscovery>>,
    matched: Array<{ game: (typeof games)[number]; event: { id: string } }>,
    unmatched: typeof games, expectedEventIds: Map<string, string>, generation = 0) => {
    if (!durable) throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
    const marker: MissingEventCheckpoint = { version: 1, generation, executionId: durable.executionId,
      scopeHash: createHash('sha256').update(checkpointScope).digest('hex'), discoveryKey: discovery.key,
      bodySha256: discovery.evidence.bodySha256, completedAt: discovery.evidence.completedAt,
      matched: matched.map(({ game, event }) => ({ gameId: game.id, eventId: event.id })),
      missing: unmatched.map(game => ({ gameId: game.id, eventId: expectedEventIds.get(game.id) ?? null })) };
    if (marker.missing.some(row => input.requiredComplete && row.eventId !== input.requiredComplete.events
      .find(event => event.gameId === row.gameId)?.eventId)) throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
    const payload = JSON.stringify(marker);
    const signature = createHmac('sha256', operatorSecret)
      .update(`nba-v1-slate-missing-event:${durable.executionId}:${checkpointScope}:${payload}`).digest('hex');
    const result = await kvEval(missingEventCheckpointWriteScript,
      [missingEventCheckpointKey(durable.executionId, generation), v1RunLeaseKey(durable.executionId)],
      [durable.ownership.owner, durable.ownership.epoch, '', JSON.stringify({ payload, signature })]);
    if (result === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
    if (result !== 'CREATED' && result !== 'EXISTING') throw new Error('V1_SLATE_MISSING_EVENT_CHECKPOINT_INVALID');
  };
  const readDiscoveryAfterMissingMapping = async (marker: MissingEventCheckpoint,
    expectedEventIds: Map<string, string>) => {
    const earliestRefreshAt = Date.parse(marker.completedAt) + V1_DISCOVERY_EVIDENCE_MAX_AGE_MS;
    const refreshState = await kvEval<unknown>(discoveryCheckpointStateScript,
      [discoveryRefreshCheckpointKey(durable!.executionId, marker.generation)], []);
    if (refreshState === 'UNCERTAIN') throw new Error('V1_SLATE_DISCOVERY_UNCERTAIN');
    const refreshAlreadyCompleted = Array.isArray(refreshState) && refreshState[0] === 'READY'
      && typeof refreshState[1] === 'string';
    if (refreshState !== 'EMPTY' && !refreshAlreadyCompleted) throw new Error('V1_SLATE_DISCOVERY_INVALID');
    if (!refreshAlreadyCompleted && Date.now() < earliestRefreshAt) {
      throw new PreparationEventNotListedError(durable!.executionId, retryAfterForDiscovery(marker.completedAt));
    }
    const refreshed = await readDiscovery(true, marker.generation);
    const refreshedBinding = bindNBAScheduleToOddsEvents(games, refreshed.events, input.date);
    const previousMatches = new Map(marker.matched.map(row => [row.gameId, row.eventId]));
    const previouslyMissing = new Set(marker.missing.map(row => row.gameId));
    const unchanged = refreshedBinding.matched.every(({ game, event }) =>
      (expectedEventIds.has(game.id) ? expectedEventIds.get(game.id) === event.id
        : previousMatches.has(game.id) ? previousMatches.get(game.id) === event.id
          : previouslyMissing.has(game.id)));
    if (!unchanged) throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
    if (refreshedBinding.unmatched.length || refreshedBinding.matched.length !== games.length) {
      const diagnostics = refreshedBinding.unmatched.map(game =>
        diagnoseNBAUnmatchedEvent(game, games, refreshed.events, input.date));
      if (diagnostics.length && diagnostics.every(reason => reason === 'NO_TEAM_MATCH_IN_EVENT_LIST')) {
        if (marker.generation >= MAX_MISSING_EVENT_REFRESH_GENERATIONS) throw new Error('V1_SLATE_PROVIDER_EVENT_STILL_MISSING');
        await saveMissingEventCheckpoint(refreshed, refreshedBinding.matched, refreshedBinding.unmatched,
          expectedEventIds, marker.generation + 1);
        throw new PreparationEventNotListedError(durable!.executionId,
          retryAfterForDiscovery(refreshed.evidence.completedAt));
      }
      if (diagnostics.length) {
        throw new Error('V1_SLATE_PROVIDER_EVENT_STILL_MISSING');
      }
      throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
    }
    const expectedMissing = new Set(marker.missing.map(row => row.gameId));
    if (marker.missing.some(row => input.requiredComplete && expectedEventIds.get(row.gameId) !== row.eventId)
      || [...expectedMissing].some(gameId => !refreshedBinding.matched.some(row => row.game.id === gameId))) {
      throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
    }
    return refreshed;
  };
  const missingCheckpoint = await readMissingEventCheckpoint();
  const initialExpectedEventIds = input.requiredComplete
    ? new Map(input.requiredComplete.events.map(event => [event.gameId, event.eventId]))
    : new Map([
      ...(missingCheckpoint?.matched.map(row => [row.gameId, row.eventId] as const) ?? []),
      ...(missingCheckpoint?.missing.flatMap(row => row.eventId === null
        ? [] : [[row.gameId, row.eventId] as const]) ?? []),
    ]);
  let discovery = missingCheckpoint
    ? await readDiscoveryAfterMissingMapping(missingCheckpoint, initialExpectedEventIds)
    : await readDiscovery();
  let binding = bindNBAScheduleToOddsEvents(games, discovery.events, input.date);
  const diagnoses = new Map(binding.unmatched.map(game => [game.id,
    diagnoseNBAUnmatchedEvent(game, games, discovery.events, input.date)]));
  const exclusions: GameFailure[] = inheritedPartial ? [...inheritedPartial.excludedGames] : [];
  if (input.requiredComplete) {
    const completeMapping = binding.unmatched.length === 0 && binding.matched.length === games.length
      && binding.matched.every(({ game, event }) => initialExpectedEventIds.get(game.id) === event.id)
      && games.length === input.requiredComplete.events.length;
    if (!completeMapping) {
      const onlyVerifiedMissing = !missingCheckpoint && failures.length === 0 && binding.unmatched.length > 0
        && binding.unmatched.every(game => diagnoses.get(game.id) === 'NO_TEAM_MATCH_IN_EVENT_LIST')
        && binding.matched.every(({ game, event }) => initialExpectedEventIds.get(game.id) === event.id)
        && binding.matched.length + binding.unmatched.length === games.length
        && input.requiredComplete.events.length === games.length;
      if (onlyVerifiedMissing && durable) {
        await saveMissingEventCheckpoint(discovery, binding.matched, binding.unmatched, initialExpectedEventIds);
        throw new PreparationEventNotListedError(durable.executionId,
          retryAfterForDiscovery(discovery.evidence.completedAt));
      }
      if (missingCheckpoint && binding.unmatched.length) throw new Error('V1_SLATE_PROVIDER_EVENT_STILL_MISSING');
      throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
    }
  } else {
    if (binding.unmatched.length) {
      const partialNormalSearch = !input.selectedGameIds && !missingCheckpoint && !inheritedPartial
        && failures.length === 0 && binding.matched.length > 0
        && binding.unmatched.every(game => diagnoses.get(game.id) === 'NO_TEAM_MATCH_IN_EVENT_LIST')
        && binding.matched.length + binding.unmatched.length === games.length
        && requestedGameIds.length === games.length;
      if (partialNormalSearch) {
        exclusions.push(...binding.unmatched.map(game => ({ gameId: game.id, error: 'NO_TEAM_MATCH_IN_EVENT_LIST' })));
      } else {
      const onlyVerifiedMissing = !missingCheckpoint && durable && failures.length === 0
        && binding.unmatched.every(game => diagnoses.get(game.id) === 'NO_TEAM_MATCH_IN_EVENT_LIST')
        && binding.matched.length + binding.unmatched.length === games.length;
      if (onlyVerifiedMissing) {
        await saveMissingEventCheckpoint(discovery, binding.matched, binding.unmatched, initialExpectedEventIds);
        throw new PreparationEventNotListedError(durable.executionId,
          retryAfterForDiscovery(discovery.evidence.completedAt));
      }
      for (const game of binding.unmatched) failures.push({ gameId: game.id, error: diagnoses.get(game.id)! });
      return emptyPreparation(failures);
      }
    }
    if (missingCheckpoint && binding.matched.length !== games.length) throw new Error('V1_SLATE_PROVIDER_EVENT_STILL_MISSING');
    if (failures.length) return emptyPreparation(failures);
  }
  if (inheritedPartial && (binding.unmatched.length || binding.matched.length !== inheritedPartial.events.length
    || binding.matched.some(({ game, event }) =>
      !inheritedPartial.events.some(previous => previous.gameId === game.id && previous.eventId === event.id)))) {
    throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
  }
  const matchedIds = new Set(binding.matched.map(({ game }) => game.id));
  const expectedEventIds = input.requiredComplete ? initialExpectedEventIds
    : new Map(binding.matched.map(({ game, event }) => [game.id, event.id]));
  const store = createV1ManualPreparationStore(archive, operatorSecret);
  let preflight = createV1SingleGamePreflight({ evidenceArchive: archive, discoveryKey: discovery.key, discoverySecret,
    readReceipt: readV1CachedResearchReceipt, readRetained: row => readV1RetainedReceipts({ ...row, archive }),
    readHistory: row => readV1AcquisitionHistory({ ...row, archive }) });
  const refreshDiscoveryIfNeeded = async (gameId: string) => {
    const completedAt = Date.parse(discovery.evidence.completedAt);
    if (Date.now() < completedAt + V1_DISCOVERY_EVIDENCE_MAX_AGE_MS - NBA_SLATE_DISCOVERY_PREPARATION_RESERVE_MS) return;
    if (durable) throw new Error('V1_SLATE_EXECUTION_DISCOVERY_EXPIRED');
    const refreshed = await readDiscovery();
    const refreshedBinding = bindNBAScheduleToOddsEvents(games, refreshed.events, input.date);
    const expectedEventId = expectedEventIds.get(gameId);
    const refreshedEventId = refreshedBinding.matched.find(({ game }) => game.id === gameId)?.event.id;
    if (!expectedEventId || refreshedEventId !== expectedEventId
      || exclusions.length && (refreshedBinding.matched.length !== expectedEventIds.size
        || refreshedBinding.matched.some(({ game, event }) => expectedEventIds.get(game.id) !== event.id))) {
      throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
    }
    discovery = refreshed;
    binding = refreshedBinding;
    preflight = createV1SingleGamePreflight({ evidenceArchive: archive, discoveryKey: discovery.key, discoverySecret,
      readReceipt: readV1CachedResearchReceipt, readRetained: row => readV1RetainedReceipts({ ...row, archive }),
      readHistory: row => readV1AcquisitionHistory({ ...row, archive }) });
  };
  const prepared: PreparedGame[] = [];
  const markets = NBA_VERIFIED_RESEARCH_MARKETS.filter(market => input.markets.includes(market));
  const gameSignature = (gameId: string, payload: string) => createHmac('sha256', operatorSecret)
    .update(`nba-v1-slate-game-preparation:${durable!.executionId}:${checkpointScope}:${gameId}:${payload}`).digest();
  const saveGame = async (row: PreparedGame) => {
    if (durable) {
      const payload = JSON.stringify(row);
      let result: unknown;
      try {
        result = await kvEval(gamePreparationWriteScript,
          [gamePreparationKey(durable.executionId, row.game.gameId), v1RunLeaseKey(durable.executionId)],
          [durable.ownership.owner, durable.ownership.epoch, JSON.stringify({ payload, signature: gameSignature(row.game.gameId, payload).toString('hex') })]);
      } catch { throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID'); }
      if (result === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
      if (result !== 'CREATED') throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
    }
    prepared.push(row);
  };
  for (const game of games) {
    if (!matchedIds.has(game.id)) continue;
    if (durable) {
      const raw = await kvEval<unknown>(getScript, [gamePreparationKey(durable.executionId, game.id)], []);
      if (raw !== null && raw !== false) {
        if (typeof raw !== 'string' || raw.length > 200000) throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
        const envelope: { payload?: unknown; signature?: unknown } = JSON.parse(raw);
        if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
          || !/^[a-f0-9]{64}$/.test(envelope.signature)
          || !timingSafeEqual(gameSignature(game.id, envelope.payload), Buffer.from(envelope.signature, 'hex'))) {
          throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
        }
        const row = JSON.parse(envelope.payload) as PreparedGame;
        if (!row || row.game?.gameId !== game.id || row.game.eventId !== expectedEventIds.get(game.id)
          || row.execution?.gameId !== game.id || row.execution.eventId !== row.game.eventId
          || !id.test(row.execution.runId) || !id.test(row.execution.leaseId)
          || !Number.isSafeInteger(row.expiresAt) || Date.now() >= row.expiresAt
          || !Number.isSafeInteger(row.cost) || row.cost < 0 || !Array.isArray(row.game.refreshMarkets)) {
          throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
        }
        if (row.execution.mode === 'ACQUIRE' && row.execution.preparationId && id.test(row.execution.preparationId)) {
          const status = await store.status(row.execution.preparationId);
          if (status.date !== input.date || status.gameId !== game.id || status.expiresAt !== row.expiresAt
            || JSON.stringify([...status.markets].sort()) !== JSON.stringify([...input.markets].sort())
            || status.status !== 'PUBLIC_EVIDENCE_READY') throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
        } else if (row.execution.mode === 'RETAINED' && row.execution.preparationId === null && row.cost === 0
          && row.game.refreshMarkets.length === 0) {
          const retained = await readV1RetainedReceipts({ date: input.date, gameId: game.id, eventId: row.game.eventId, markets, archive });
          if (!retained.receipt || !retained.sources.some(source => source.runId === row.execution.runId
            && markets.every(market => source.markets.includes(market)))) throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
        } else throw new Error('V1_SLATE_GAME_CHECKPOINT_INVALID');
        prepared.push(row);
        continue;
      }
    }
    let preparationStage = 'DISCOVERY';
    try {
      await refreshDiscoveryIfNeeded(game.id);
      preparationStage = 'PREFLIGHT';
      tracePreparationStage(preparationStage);
      const current = await preflight({ date: input.date, gameId: game.id, markets: input.markets,
        ...(proposeRefreshes ? { proposePreviouslyPurchasedRefreshes: true,
          minimumQuoteValidityMs: NBA_SLATE_QUOTE_PUBLISH_RESERVE_MS } : {}) });
      if (exclusions.length && (current.schedule.id !== game.id || current.eventId !== expectedEventIds.get(game.id)
        || current.preflight.games.length !== 1 || current.preflight.games[0].gameId !== game.id
        || current.preflight.games[0].eventId !== current.eventId)) {
        throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
      }
      if (NBA_HISTORICAL_ACQUISITION_QUARANTINE.includes(current.eventId)) throw new Error('V1_SLATE_EXECUTION_EVENT_QUARANTINED');
      if (current.cost > getOddsRefreshLimits('nba').perSearchCredits) throw new Error('V1_SLATE_EXECUTION_REQUEST_CAP');
      preparationStage = 'PUBLIC_EVIDENCE';
      const evidence = precollected?.gameId === game.id ? precollected.evidence
        : await prepareNBAStrictPublicEvidence(input.date, {}, [game.id], true,
          input.markets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market)) ? [game.id] : [], [game.id]);
      const retained = () => readV1RetainedReceipts({ date: input.date, gameId: game.id,
        eventId: current.eventId, markets: input.markets, archive });
      preparationStage = 'SAVE_EVIDENCE';
      tracePreparationStage(preparationStage);
      const saved = await store.save(current, evidence, discovery.key, discoverySecret, async () => {
        const result = await retained();
        return result.receipt ? { status: 'found', receipt: result.receipt } : { status: 'missing' };
      });
      preparationStage = 'CHECKPOINT';
      tracePreparationStage(preparationStage);
      await saveGame({ game: current.preflight.games[0], cost: current.cost, expiresAt: saved.expiresAt,
        previouslyPurchasedRefreshes: current.previouslyPurchasedRefreshes,
        execution: { gameId: current.schedule.id, eventId: current.eventId, preparationId: saved.preparationId,
          runId: randomUUID(), leaseId: randomUUID(), mode: 'ACQUIRE' } });
    } catch (error) {
      if (error instanceof Error && error.message === 'V1_PREFLIGHT_NO_REFRESH_REQUIRED') {
        try {
          const event = binding.matched.find(row => row.game.id === game.id)?.event;
          if (!event) throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
          const retained = await readV1RetainedReceipts({ date: input.date, gameId: game.id, eventId: event.id, markets, archive });
          const source = retained.sources.find(row => markets.every(market => row.markets.includes(market)));
          if (source) {
            const receipt = retained.receipt;
            if (!receipt) throw new Error('V1_SLATE_EXECUTION_RETAINED_COMPOSITE_UNAVAILABLE');
            const quoteDeadlines = markets.map(market => nbaResearchMarketDeadlineMs(receipt, {
              id: event.id, tipoff: event.commenceTime, homeTeam: event.homeTeam, awayTeam: event.awayTeam,
            }, market));
            if (quoteDeadlines.some(deadline => deadline === null)) {
              throw new Error('V1_SLATE_EXECUTION_RETAINED_COMPOSITE_UNAVAILABLE');
            }
            const currentQuoteDeadlines = quoteDeadlines.filter((deadline): deadline is number => deadline !== null);
            const expiresAt = Math.min(Date.now() + 300000, Date.parse(discovery.evidence.completedAt) + 300000,
              Date.parse(receipt.observedAt) + 299_999,
              ...currentQuoteDeadlines, Date.parse(game.gameTime) - 1, Date.parse(event.commenceTime) - 1);
            if (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) {
              throw new Error('V1_SLATE_EXECUTION_RETAINED_COMPOSITE_UNAVAILABLE');
            }
            await saveGame({ game: { gameId: game.id, eventId: event.id, refreshMarkets: [] }, cost: 0,
              expiresAt, execution: { gameId: game.id, eventId: event.id,
                preparationId: null, runId: source.runId, leaseId: randomUUID(), mode: 'RETAINED' } });
            continue;
          }
          error = new Error('V1_SLATE_EXECUTION_RETAINED_COMPOSITE_UNAVAILABLE');
        } catch (retainedError) {
          error = retainedError;
        }
      }
      if (durable && error instanceof Error && (error.message === 'V1_SLATE_EXECUTION_LEASE_LOST'
        || error.message === 'V1_SLATE_GAME_CHECKPOINT_INVALID'
        || error.message === 'V1_SLATE_EXECUTION_DISCOVERY_EXPIRED')) throw error;
      const name = error instanceof Error && ['Error', 'TypeError', 'RangeError', 'TimeoutError',
        'AbortError', 'NBADataUnavailableError'].includes(error.name) ? error.name : 'OTHER';
      console.error(JSON.stringify({ diagnostic: 'V1_PREPARATION_FAILURE', gameId: game.id,
        stage: preparationStage, name, code: errorCode(error) }));
      await recordManualRunFailure(randomUUID(), 'DISCOVERY', error);
      failures.push({ gameId: game.id, error: errorCode(error) });
    }
  }
  if (failures.length) return emptyPreparation(failures);
  if (!prepared.length) return emptyPreparation(failures);
  let authority = await readSharedNBAAcquisitionAuthority();
  if (!authority.allowance.balanceCurrent) {
    if (durable) throw new Error('V1_SLATE_EXECUTION_BALANCE_UNAVAILABLE');
    const balance = await runV1DiscoveryForServerOperator(authorizeV1DiscoveryForServerOperator());
    if (balance.providerRemaining === undefined) throw new Error('V1_SLATE_EXECUTION_BALANCE_UNAVAILABLE');
    await recordProviderRemaining(balance.providerRemaining);
    authority = await readSharedNBAAcquisitionAuthority();
  }
  const budget = authority.allowance;
  const gamePlans: GamePlan[] = prepared.map(row => row.game);
  const estimatedCredits = prepared.reduce((sum, row) => sum + row.cost, 0);
  if (estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) {
    throw new Error('V1_SLATE_EXECUTION_REQUEST_CAP');
  }
  const preflightScope = { date: input.date, markets, games: gamePlans, estimatedCredits };
  if (input.requiredComplete) {
    const required = input.requiredComplete;
    const requests = gamePlans.filter(game => game.refreshMarkets.length > 0).length;
    const expected = new Map(required.events.map(event => [event.gameId, event.eventId]));
    const [claims, finalEligibility] = await Promise.all([
      inspectNBALocalScopeClaims(nbaFullSlatePlanToken(preflightScope), gamePlans.map(game => game.eventId)),
      readNBAEligibilitySnapshot(input.date),
    ]);
    const finalNow = Date.now();
    const finalUpcoming = finalEligibility.schedule.filter(game => (required.eligibilityScope !== 'selected-single-game' || requested.has(game.id))
      && !game.completed
      && finalEligibility.statuses.get(game.id) !== 'NOT_SCHEDULED'
      && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > finalNow));
    if (failures.length || gamePlans.length !== required.events.length
      || new Set(gamePlans.map(game => game.gameId)).size !== required.events.length
      || gamePlans.some(game => expected.get(game.gameId) !== game.eventId)
      || finalUpcoming.length !== requested.size || new Set(finalUpcoming.map(game => game.id)).size !== requested.size
      || finalUpcoming.some(game => {
        const original = games.find(row => row.id === game.id);
        return !original || finalEligibility.statuses.get(game.id) !== 'SCHEDULED'
          || !Number.isFinite(Date.parse(game.gameTime)) || original.gameTime !== game.gameTime
          || original.homeTeam.displayName !== game.homeTeam.displayName || original.awayTeam.displayName !== game.awayTeam.displayName;
      })
      || !Number.isFinite(Date.parse(discovery.evidence.completedAt))
      || finalNow >= Date.parse(discovery.evidence.completedAt) + V1_DISCOVERY_EVIDENCE_MAX_AGE_MS
        - NBA_SLATE_DISCOVERY_PREPARATION_RESERVE_MS
      || prepared.some(row => finalNow >= row.expiresAt)
      || prepared.some(row => row.previouslyPurchasedRefreshes?.length)
      || prepared.some(row => !Number.isSafeInteger(row.cost) || row.cost < 0
        || row.cost > getOddsRefreshLimits('nba').perSearchCredits)
      || requests > required.maxRequests || estimatedCredits > required.maxCredits
      || !authority.accountingReady || !budget.balanceCurrent
      || estimatedCredits > budget.dailyAvailable || estimatedCredits > budget.monthlyAvailable
      || budget.providerAvailable == null || estimatedCredits > budget.providerAvailable
      || claims.monthlyUnknownCredits !== 0 || claims.scopeClaimed
      || prepared.some(row => row.execution.mode === 'ACQUIRE' && claims.claimedEventIds.includes(row.game.eventId))) {
      throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
    }
  }
  const plan: Plan = { version: 1, ...preflightScope, query: input.query,
    selectedGameIds: exclusions.length ? gamePlans.map(game => game.gameId) : requestedGameIds,
    ...(exclusions.length ? { requestedGameIds: inheritedPartial?.requestedGameIds ?? requestedGameIds, excludedGames: exclusions } : {}),
    planToken: nbaFullSlatePlanToken(preflightScope),
    executions: prepared.map(row => row.execution),
    failures,
    expiresAt: Math.min(...prepared.map(row => row.expiresAt)) };
  if (estimatedCredits > 0) plan.authorizationExpiresAt = Math.min(plan.expiresAt, Date.now() + NBA_SLATE_BATCH_GRANT_MAX_TTL_MS);
  if (new Set(plan.games.map(game => game.eventId)).size !== plan.games.length) throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
  const executionId = durable?.executionId ?? randomUUID();
  const displayedGames = plan.games.map(game => {
    const matched = binding.matched.find(row => row.game.id === game.gameId && row.event.id === game.eventId);
    if (!matched) throw new Error('V1_SLATE_EXECUTION_MAPPING_CONFLICT');
    const previous = prepared.find(row => row.game.gameId === game.gameId)?.previouslyPurchasedRefreshes ?? [];
    return { ...game, previouslyPurchasedRefreshes: previous, matchup: `${matched.event.awayTeam} at ${matched.event.homeTeam}`,
      commenceTime: matched.event.commenceTime };
  });
  const output = { executionId, date: plan.date, planToken: plan.planToken, games: displayedGames,
    markets: plan.markets, selectedGameIds: plan.selectedGameIds,
    ...(plan.excludedGames ? { requestedGameIds: plan.requestedGameIds, excludedGames: plan.excludedGames } : {}), estimatedCredits,
    estimatedRequests: plan.games.filter(game => game.refreshMarkets.length > 0).length,
    expiresAt: plan.expiresAt, authorizationExpiresAt: plan.authorizationExpiresAt, failures,
    budget, accountingReady: authority.accountingReady, estimateCoversRequestedScope: failures.length === 0 && !exclusions.length,
    paidRequests: 0 };
  const payload = JSON.stringify(plan);
  const signature = createHmac('sha256', operatorSecret).update(`nba-v1-slate-execution:${executionId}:${payload}`).digest('hex');
  const keys = [planKey(executionId), ...plan.executions.map(game => stateKey(executionId, game.gameId))];
  const values = [JSON.stringify({ payload, signature }), ...plan.executions.map(game => game.mode === 'RETAINED' ? 'RESEARCH_READY' : 'READY')];
  let result;
  if (durable) {
    const resultPayload = JSON.stringify({ scope: input, result: output });
    const resultSignature = createHmac('sha256', operatorSecret)
      .update(`nba-v1-slate-preparation-result:${executionId}:${resultPayload}`).digest('hex');
    result = await kvEval(createDurableScript, [v1RunLeaseKey(executionId), ...keys, preparationResultKey(executionId)],
      [durable.ownership.owner, durable.ownership.epoch, ...values, JSON.stringify({ payload: resultPayload, signature: resultSignature })]);
  } else {
    result = await kvEval(createScript, keys, values);
  }
  if (result === 'STALE_LEASE') throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
  if (result !== 'CREATED') throw new Error('V1_SLATE_EXECUTION_CREATE_FAILED');
  return output;
}

export async function readV1FullSlatePreparationResult(executionId: string, input: PreparationInput) {
  const plan = await readPlan(executionId);
  if (plan.date !== input.date || plan.query !== input.query
    || JSON.stringify([...plan.markets].sort()) !== JSON.stringify([...input.markets].sort())
    || input.selectedGameIds !== undefined && JSON.stringify(plan.selectedGameIds ?? null) !== JSON.stringify(input.selectedGameIds)) {
    throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
  }
  if (Date.now() >= plan.expiresAt || plan.authorizationExpiresAt !== undefined && Date.now() >= plan.authorizationExpiresAt) {
    throw new Error('V1_SLATE_EXECUTION_PREPARATION_EXPIRED');
  }
  const raw = await kvEval<unknown>(getScript, [preparationResultKey(executionId)], []);
  if (typeof raw !== 'string' || raw.length > 200000) throw new Error('V1_SLATE_EXECUTION_INVALID');
  const envelope: { payload?: unknown; signature?: unknown } = JSON.parse(raw);
  if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw new Error('V1_SLATE_EXECUTION_INVALID');
  const expected = createHmac('sha256', config().operatorSecret)
    .update(`nba-v1-slate-preparation-result:${executionId}:${envelope.payload}`).digest();
  if (!timingSafeEqual(expected, Buffer.from(envelope.signature, 'hex'))) throw new Error('V1_SLATE_EXECUTION_INVALID');
  const saved = JSON.parse(envelope.payload) as { scope: typeof input; result: Awaited<ReturnType<typeof prepareSlateExecution>> };
  if (!saved.scope || saved.scope.date !== input.date || saved.scope.query !== input.query
    || !Array.isArray(saved.scope.markets)
    || JSON.stringify([...saved.scope.markets].sort()) !== JSON.stringify([...input.markets].sort())
    || JSON.stringify(saved.scope.selectedGameIds ?? null) !== JSON.stringify(input.selectedGameIds ?? null)
    || JSON.stringify(saved.scope.requiredComplete ?? null) !== JSON.stringify(input.requiredComplete ?? null)) {
    throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
  }
  const result = saved.result;
  if (!result || result.executionId !== executionId || result.planToken !== plan.planToken || result.expiresAt !== plan.expiresAt) {
    throw new Error('V1_SLATE_EXECUTION_INVALID');
  }
  return result;
}

function verifiedGrant(plan: Plan, token: string | null, secret: string) {
  const expected = { date: plan.date, planToken: plan.planToken, gameId: '', eventId: '', markets: plan.markets,
    refreshMarkets: [], regions: ['us', 'us2'], maxCredits: plan.estimatedCredits,
    maxRequests: plan.games.filter(game => game.refreshMarkets.length > 0).length, games: plan.games };
  const batch = verifyNBASlateBatchGrant(token, secret, expected);
  if (batch) return batch.expiresAt === plan.authorizationExpiresAt ? batch : null;
  return verifyNBAOperatorGrant(token, secret, expected);
}

type FullSlateSearchScope = { executionId: string; grantToken: string | null;
  date: string; query: string; markets: string[]; selectedGameIds?: string[] };

async function validateFullSlateSearchScope(input: FullSlateSearchScope) {
  const plan = await readPlan(input.executionId);
  if (plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) throw new Error('V1_SLATE_EXECUTION_REQUEST_CAP');
  if (plan.date !== input.date || plan.query !== input.query
    || JSON.stringify([...plan.markets].sort()) !== JSON.stringify([...input.markets].sort())
    || plan.excludedGames && input.selectedGameIds === undefined
    || input.selectedGameIds !== undefined
      && JSON.stringify(plan.selectedGameIds ?? null) !== JSON.stringify(input.selectedGameIds)) {
    throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
  }
  if (plan.excludedGames && (process.env.NBA_V1_DURABLE_WORKER_SEARCH !== 'true'
    || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true')) {
    throw new Error('V1_SLATE_PARTIAL_DELIVERY_UNAVAILABLE');
  }
  if (plan.failures.length) throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
  return plan;
}

export async function authorizeV1FullSlateSearch(input: FullSlateSearchScope) {
  const plan = await validateFullSlateSearchScope(input);
  const secret = signingSecret();
  const stored = input.grantToken ? null : await kvEval<unknown>(readAuthorizationScript, [authorizationKey(input.executionId)], []);
  if (!input.grantToken && stored === 'EXPIRED') throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED');
  if (stored !== null && stored !== false && typeof stored !== 'string') throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_INVALID');
  const token = input.grantToken ?? (typeof stored === 'string' ? stored : null);
  const grant = token ? verifiedGrant(plan, token, secret) : null;
  if (token && !grant) {
    if (!input.grantToken && plan.authorizationExpiresAt !== undefined && Date.now() >= plan.authorizationExpiresAt) {
      return { token: null, grant: null };
    }
    throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_INVALID');
  }
  if (input.grantToken && grant?.purpose === 'nba-slate-batch') {
    const saved = await kvEval(authorizationScript, [authorizationKey(input.executionId)], [input.grantToken, grant.expiresAt]);
    if (saved !== 'CREATED' && saved !== 'EXISTING') throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_INVALID');
  }
  return { token, grant };
}

export async function readV1FullSlateExecutionProgress(executionId: string) {
  const plan = await readPlan(executionId);
  const games = await Promise.all(plan.executions.map(async game => ({
    gameId: game.gameId, state: await state(executionId, game.gameId),
  })));
  return { date: plan.date, games, failures: plan.failures,
    ...(plan.excludedGames ? { excludedGames: plan.excludedGames } : {}),
    complete: plan.failures.length === 0 && games.every(game => game.state === 'PUBLISHED') };
}

export async function readV1FullSlateReceiptRuns(executionId: string, date: string) {
  const plan = await readPlan(executionId);
  if (plan.date !== date) throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
  return plan.executions.map(({ runId, gameId, eventId }) => ({ runId, gameId, eventId }));
}

export async function readV1CompletedSlatePublications(
  input: { executionId: string; date: string; query: string; markets: string[]; selectedGameIds?: string[] },
  options: { revalidateEvidence?: boolean } = {},
) {
  const plan = await readPlan(input.executionId);
  if (plan.date !== input.date || plan.query !== input.query
    || JSON.stringify([...plan.markets].sort()) !== JSON.stringify([...input.markets].sort())
    || plan.excludedGames && input.selectedGameIds === undefined
    || input.selectedGameIds !== undefined
      && JSON.stringify(plan.selectedGameIds ?? null) !== JSON.stringify(input.selectedGameIds)) {
    throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
  }
  const states = await Promise.all(plan.executions.map(game => state(input.executionId, game.gameId)));
  if (plan.failures.length || states.some(value => value !== 'PUBLISHED')) throw new Error('V1_SLATE_EXECUTION_INCOMPLETE');
  const publications = plan.executions.map(({ runId, gameId, eventId }) => ({ runId, gameId, eventId }));
  if (options.revalidateEvidence === false || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') return publications;
  const { readV1RankingSnapshot } = await import('./v1RankingSnapshot');
  const snapshots = await Promise.all(publications.map(async publication => ({
    publication,
    snapshot: await readV1RankingSnapshot(publication.runId),
  })));
  if (snapshots.some(({ publication, snapshot }) => snapshot
    && (snapshot.date !== input.date || snapshot.game.gameId !== publication.gameId
      || snapshot.game.eventId !== publication.eventId))) throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  const now = Date.now();
  const evidenceRefreshes = snapshots.filter(({ snapshot }) => {
    if (!snapshot) return false;
    const gameStartsAt = Date.parse(snapshot.game.scheduledStart);
    if (!Number.isFinite(gameStartsAt) || gameStartsAt <= now) return false;
    const quoteExpired = snapshot.records.some(record => record.validity.quoteExpiresAt <= now)
      || (snapshot.marketCoverage ?? []).some(record => record.quoteExpired === true
        || record.quoteExpiresAt !== undefined && record.quoteExpiresAt <= now)
      || snapshot.excluded.some(record => 'quoteExpired' in record && record.quoteExpired === true);
    if (quoteExpired) return false;
    return snapshot.records.some(record => record.validity.evidenceExpiresAt <= now)
      || (snapshot.marketCoverage ?? []).some(record => record.state !== 'NOT_POSTED'
        && record.expiresAt <= now && (record.quoteExpiresAt === undefined || record.expiresAt < record.quoteExpiresAt))
      || snapshot.excluded.some(record => record.reason === 'EVIDENCE_OR_QUOTE_EXPIRED'
        && (!('quoteExpired' in record) || record.quoteExpired === false));
  });
  if (evidenceRefreshes.length) {
    const { readV1WebsitePublicationForDiscovery } = await import('./v1WebsiteResearch');
    await Promise.all(evidenceRefreshes.map(async ({ publication }) => {
      const current = await readV1WebsitePublicationForDiscovery(publication.runId);
      if (!current || current.synthetic || current.runId !== publication.runId
        || current.slateDate !== input.date || current.game.gameId !== publication.gameId
        || current.game.eventId !== publication.eventId) {
        throw new Error('V1_SLATE_EVIDENCE_REFRESH_FAILED');
      }
    }));
  }
  return publications;
}

export async function executeV1FullSlateSearch(input: { executionId: string; grantToken: string | null;
  date: string; query: string; markets: string[]; selectedGameIds?: string[]; gameId?: string; phase?: 'ACQUIRE' | 'PUBLISH' }) {
  if (input.phase !== 'PUBLISH') assertV1AcquisitionConsistencyProven();
  let token: string | null;
  let authorizationExpired = false;
  try {
    if (input.phase === 'PUBLISH') {
      await validateFullSlateSearchScope(input);
      token = null;
    } else {
      ({ token } = await authorizeV1FullSlateSearch(input));
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED') throw error;
    token = null;
    authorizationExpired = true;
  }
  return executeV1FullSlateExecution(input.executionId, token, input.gameId, input.phase, authorizationExpired);
}

export async function executeV1FullSlateExecution(executionId: string, grantToken: string | null, gameId?: string,
  phase?: 'ACQUIRE' | 'PUBLISH', authorizationExpired = false) {
  // Do not move READY jobs to ACQUIRING when the downstream transport is gated.
  // Explicit publication-only recovery remains separate from paid acquisition.
  if (phase !== 'PUBLISH') assertV1AcquisitionConsistencyProven();
  const plan = await readPlan(executionId);
  if (plan.failures.length) throw new Error('V1_SLATE_REQUIRED_SCOPE_INCOMPLETE');
  if (plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) throw new Error('V1_SLATE_EXECUTION_REQUEST_CAP');
  if (plan.excludedGames && (process.env.NBA_V1_DURABLE_WORKER_SEARCH !== 'true'
    || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true')) {
    throw new Error('V1_SLATE_PARTIAL_DELIVERY_UNAVAILABLE');
  }
  if (phase && !gameId || gameId !== undefined && !plan.executions.some(game => game.gameId === gameId)) {
    throw new Error('V1_SLATE_EXECUTION_GAME_INVALID');
  }
  const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  const lease = createV1RunLease();
  const outcomes = new Map<string, { gameId: string; state: State; error?: string }>();
  async function processGame(phase: 'ACQUIRE' | 'PUBLISH', game: GameExecution) {
    const ownership = await lease.acquire(game.leaseId, 120000);
    if (!ownership) {
      outcomes.set(game.gameId, { gameId: game.gameId, state: await state(executionId, game.gameId), error: 'V1_SLATE_EXECUTION_BUSY' });
      return;
    }
    let lost = false;
    let renewal: Promise<void> = Promise.resolve();
    const timer = setInterval(() => {
      renewal = renewal.then(async () => {
        if (!lost && !await lease.renew(game.leaseId, ownership, 120000)) lost = true;
      }).catch(() => { lost = true; });
    }, 30000);
    const requireLease = () => { if (lost) throw new Error('V1_SLATE_EXECUTION_LEASE_LOST'); };
    let currentState: State | undefined;
    try {
      currentState = await state(executionId, game.gameId);
      if (phase === 'ACQUIRE' && currentState === 'READY') {
        if (game.mode !== 'ACQUIRE' || !game.preparationId) throw new Error('V1_SLATE_EXECUTION_STATE_INVALID');
        const { operatorSecret, discoverySecret, discoveryOperatorSecret, apiKey } = config();
        const grant = verifiedGrant(plan, grantToken, operatorSecret);
        if (!grant || !grantToken) {
          if (authorizationExpired || plan.authorizationExpiresAt !== undefined && Date.now() >= plan.authorizationExpiresAt) {
            throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED');
          }
          throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_INVALID');
        }
        if (process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true') throw new Error('V1_SLATE_EXECUTION_DISABLED');
        const rateDelay = await getOddsRefreshRateDelayMs('nba');
        if (rateDelay > 0) {
          if (Date.now() + rateDelay >= Math.min(grant.expiresAt, plan.expiresAt)) {
            throw new Error('V1_SLATE_EXECUTION_RATE_WAIT');
          }
          await new Promise<void>(resolve => setTimeout(resolve, rateDelay));
          if (!await lease.renew(game.leaseId, ownership, 120000)) throw new Error('V1_SLATE_EXECUTION_LEASE_LOST');
          if (await getOddsRefreshRateDelayMs('nba') > 0) throw new Error('V1_SLATE_EXECUTION_RATE_WAIT');
        }
        const authority = await readSharedNBAAcquisitionAuthority();
        const claims = await inspectNBALocalScopeClaims(plan.planToken, [game.eventId]);
        if (!authority.accountingReady || claims.monthlyUnknownCredits !== 0
          || NBA_HISTORICAL_ACQUISITION_QUARANTINE.includes(game.eventId)) throw new Error('V1_SLATE_EXECUTION_AUTHORITY_UNAVAILABLE');
        if (Date.now() >= plan.expiresAt) throw new Error('V1_SLATE_EXECUTION_PREPARATION_EXPIRED');
        const { schedule, statuses } = await readNBAEligibilitySnapshot(plan.date);
        const scheduled = schedule.filter(row => row.id === game.gameId && !row.completed
          && statuses.get(row.id) === 'SCHEDULED' && Date.parse(row.gameTime) > Date.now());
        if (scheduled.length !== 1) throw new Error('V1_SLATE_EXECUTION_GAME_UNAVAILABLE');
        const receipt = async () => {
          const retained = await readV1RetainedReceipts({ date: plan.date, gameId: game.gameId,
            eventId: game.eventId, markets: plan.markets, archive });
          return retained.receipt ? { status: 'found' as const, receipt: retained.receipt } : { status: 'missing' as const };
        };
        const store = createV1ManualPreparationStore(archive, operatorSecret);
        const single = await store.resolve(game.preparationId, { date: plan.date, gameId: game.gameId,
          markets: plan.markets, planToken: (await store.status(game.preparationId)).planToken }, discoverySecret, receipt);
        if (single.current.cost > getOddsRefreshLimits('nba').perSearchCredits
          || single.current.cost > authority.allowance.dailyAvailable || single.current.cost > authority.allowance.monthlyAvailable
          || authority.allowance.providerAvailable == null || single.current.cost > authority.allowance.providerAvailable) {
          throw new Error('V1_SLATE_EXECUTION_BUDGET_UNAVAILABLE');
        }
        if (!verifiedGrant(plan, grantToken, operatorSecret)) throw new Error('V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED');
        const expected = plan.games.find(row => row.gameId === game.gameId);
        if (!expected || JSON.stringify(single.current.preflight.games[0]) !== JSON.stringify(expected)
          || single.current.eventId !== game.eventId || JSON.stringify(scheduled[0]) !== JSON.stringify(single.current.schedule)) {
          throw new Error('V1_SLATE_EXECUTION_PREPARATION_CHANGED');
        }
        requireLease();
        const slateCurrent = { ...single.current, preflight: { date: plan.date, games: plan.games,
          markets: plan.markets, estimatedCredits: plan.estimatedCredits }, planToken: plan.planToken };
        if (!await transition(executionId, game, ownership, 'READY', 'ACQUIRING')) {
          outcomes.set(game.gameId, { gameId: game.gameId, state: await state(executionId, game.gameId),
            error: 'V1_SLATE_EXECUTION_STATE_CONFLICT' });
          return;
        }
        currentState = 'ACQUIRING';
        const acquire = createV1HostedAcquisition({ archive, operatorSecret, discoverySecret, discoveryOperatorSecret, apiKey,
          authorize: async () => grantToken, discoveryDispatch: request => fetch(request), dispatch: request => fetch(request),
          preparedPreflight: async () => ({ ...single, current: slateCurrent }), diagnostics: true });
        requireLease();
        await acquire({ runId: game.runId, date: plan.date, gameId: game.gameId, markets: plan.markets,
          ...(single.current.previouslyPurchasedRefreshes?.length
            ? { refreshPreviouslyPurchasedMarkets: single.current.previouslyPurchasedRefreshes } : {}),
          discoveryAuthorization: authorizeV1DiscoveryForServerOperator() });
        requireLease();
        if (!await transition(executionId, game, ownership, 'ACQUIRING', 'RESEARCH_READY')) {
          throw new Error('V1_SLATE_EXECUTION_STATE_CONFLICT');
        }
        currentState = 'RESEARCH_READY';
      }
      if (phase === 'PUBLISH' && currentState !== 'PUBLISHED' && currentState !== 'READY') {
        if (game.mode === 'RETAINED') {
          const retained = await readV1RetainedReceipts({ date: plan.date, gameId: game.gameId, eventId: game.eventId,
            markets: plan.markets, archive });
          if (!retained.sources.some(source => source.runId === game.runId
            && plan.markets.every(market => source.markets.includes(market)))) throw new Error('V1_SLATE_EXECUTION_RETAINED_EXPIRED');
        }
        let index = await readPermanentPurchasedResearch(game.runId);
        if (!index) {
          await recoverV1UnindexedAcquisitions(plan.date);
          index = await readPermanentPurchasedResearch(game.runId);
        }
        if (!index || index.gameId !== game.gameId || index.eventId !== game.eventId || index.acquisitionDate !== plan.date) {
          throw new Error('V1_SLATE_EXECUTION_RECONCILIATION_REQUIRED');
        }
        requireLease();
        const publication = await recoverV1WebsitePublication(game.runId, plan.date);
        if (!publication || publication.game.gameId !== game.gameId || publication.game.eventId !== game.eventId) {
          throw new Error('V1_SLATE_EXECUTION_PUBLICATION_UNAVAILABLE');
        }
        requireLease();
        if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true') {
          const { captureV1RankingSnapshot } = await import('./v1RankingSnapshot');
          await captureV1RankingSnapshot(game.runId);
          requireLease();
        }
        if (!await transition(executionId, game, ownership, currentState, 'PUBLISHED')) throw new Error('V1_SLATE_EXECUTION_STATE_CONFLICT');
        currentState = 'PUBLISHED';
      }
      if (!outcomes.has(game.gameId) || currentState === 'PUBLISHED') {
        outcomes.set(game.gameId, { gameId: game.gameId, state: currentState });
      }
    } catch (error) {
      if (!(phase === 'PUBLISH' && currentState === 'RESEARCH_READY'
        && error instanceof Error && error.message === 'V1_FINDER_YIELD')) {
        await recordManualRunFailure(game.runId, phase === 'ACQUIRE' ? 'acquire' : 'publication', error);
      }
      if (currentState === 'ACQUIRING') {
        try {
          if (await transition(executionId, game, ownership, currentState, 'RECONCILIATION_REQUIRED')) {
            currentState = 'RECONCILIATION_REQUIRED';
          }
        } catch (transitionError) {
          if (!(transitionError instanceof Error) || transitionError.message !== 'V1_SLATE_EXECUTION_LEASE_LOST') throw transitionError;
          await recordManualRunFailure(game.runId, 'DISCOVERY', transitionError);
          currentState = await state(executionId, game.gameId);
        }
      }
      if (!currentState) throw error;
      outcomes.set(game.gameId, { gameId: game.gameId, state: currentState, error: errorCode(error) });
    } finally {
      clearInterval(timer);
      await renewal;
      if (!await lease.release(game.leaseId, ownership)) {
        await recordManualRunFailure(game.runId, 'DISCOVERY', new Error('V1_SLATE_EXECUTION_LEASE_LOST'));
      }
    }
  }
  const publishing = new Set<Promise<void>>();
  const unexpected: unknown[] = [];
  try {
    for (const game of plan.executions.filter(game => gameId === undefined || game.gameId === gameId)) {
      if (unexpected.length) break;
      if (phase !== 'PUBLISH') await processGame('ACQUIRE', game);
      if (phase === 'ACQUIRE') continue;
      if (publishing.size >= 4) await Promise.race(publishing);
      if (unexpected.length) break;
      const task = processGame('PUBLISH', game).catch(error => { unexpected.push(error); })
        .finally(() => { publishing.delete(task); });
      publishing.add(task);
    }
  } finally {
    await Promise.all(publishing);
  }
  if (unexpected.length) throw unexpected[0];
  const games = plan.executions.filter(game => gameId === undefined || game.gameId === gameId).map(game => outcomes.get(game.gameId)!);
  return { date: plan.date, games, failures: plan.failures,
    ...(plan.excludedGames ? { excludedGames: plan.excludedGames } : {}),
    complete: gameId === undefined
      ? plan.failures.length === 0 && games.every(game => game.state === 'PUBLISHED')
      : (await readV1FullSlateExecutionProgress(executionId)).complete };
}
