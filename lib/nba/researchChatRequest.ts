import { nbaResearchFilterForQuery, type NBAResearchFilter } from './researchMarkets';
import { requestNBAOneOffTestAuthorizationStatus, requestNBAOperatorGrant } from './operatorBrokerClient';
import { NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_FULL_SLATE_MARKETS } from './fullSlateScope';
import { resolveDateFromText } from '../ai/dateResolver';
import { isValidSlateDate } from '../dateModel';

export type SearchRequest = {
  messages: Array<{ role: string; content: string }>;
  researchSessionId: string | null;
  context: { sport: string; date: string; nbaResearchFilter?: NBAResearchFilter; selectedGameIds?: string[] };
};

export type PendingNBASlateSearch = { version: 1; executionId: string; input: SearchRequest; singleGameOnly?: true;
  testAuthorizationId?: string; phase?: 'PREPARATION'; preparationRetryAtMs?: number;
  preparationRefreshes?: number; preparationDate?: string };
export type NBASlatePlanEstimate = { date: string; games: number; estimatedCredits: number; estimatedRequests: number;
  selectedGameIds?: string[]; excludedGames?: Array<{ gameId: string; error: string }> };
export type NBASlateProgress = { status: 'QUEUED' | 'RUNNING' | 'INTERRUPTED'; total: number;
  published: number; researchReady: number; failed: number };
export const PENDING_NBA_SLATE_SEARCH_KEY = 'deepside.nba-slate-execution.v1';
export const COMPLETED_NBA_SLATE_SEARCH_KEY = 'deepside.nba-slate-completed.v1';
const MAX_NBA_SLATE_REFRESH_ATTEMPTS = 15;
const MAX_PREPARATION_EVENT_REFRESHES = 3;
const MAX_PREPARATION_RETRY_AFTER_SECONDS = 300;

export function readPendingNBASlateSearch(storage: Pick<Storage, 'getItem'>, key = PENDING_NBA_SLATE_SEARCH_KEY): PendingNBASlateSearch | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  const value: unknown = JSON.parse(raw);
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1
    || !('executionId' in value) || typeof value.executionId !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.executionId)
    || !('input' in value) || !value.input || typeof value.input !== 'object') throw new Error('NBA_SLATE_RECOVERY_INVALID');
  const input = value.input as Partial<SearchRequest>;
  if ('singleGameOnly' in value && (value.singleGameOnly !== true || input.context?.selectedGameIds?.length !== 1)) {
    throw new Error('NBA_SLATE_RECOVERY_INVALID');
  }
  if ('phase' in value && (value.phase !== 'PREPARATION'
    || !('singleGameOnly' in value) && (!('preparationRetryAtMs' in value)
      || !Number.isSafeInteger(value.preparationRetryAtMs) || typeof value.preparationRetryAtMs !== 'number'
      || value.preparationRetryAtMs < 0 || value.preparationRetryAtMs > Date.now() + 300_000
      || !('preparationRefreshes' in value) || !Number.isSafeInteger(value.preparationRefreshes)
      || typeof value.preparationRefreshes !== 'number' || value.preparationRefreshes < 0
      || value.preparationRefreshes > MAX_PREPARATION_EVENT_REFRESHES
      || !('preparationDate' in value) || typeof value.preparationDate !== 'string'
      || !isValidSlateDate(value.preparationDate)))) {
    throw new Error('NBA_SLATE_RECOVERY_INVALID');
  }
  if (('preparationRetryAtMs' in value || 'preparationRefreshes' in value || 'preparationDate' in value)
    && (!('phase' in value) || value.phase !== 'PREPARATION' || 'singleGameOnly' in value)) {
    throw new Error('NBA_SLATE_RECOVERY_INVALID');
  }
  if ('testAuthorizationId' in value && (typeof value.testAuthorizationId !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.testAuthorizationId))) {
    throw new Error('NBA_SLATE_RECOVERY_INVALID');
  }
  if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 24
    || input.messages.some(message => !message || !['user', 'assistant'].includes(message.role)
      || typeof message.content !== 'string')
    || !input.messages.some(message => message.role === 'user' && message.content.trim())
    || input.researchSessionId !== null && typeof input.researchSessionId !== 'string'
    || !input.context || input.context.sport !== 'nba' || !/^\d{4}-\d{2}-\d{2}$/.test(input.context.date)
    || input.context.selectedGameIds !== undefined && (!Array.isArray(input.context.selectedGameIds)
      || input.context.selectedGameIds.length === 0 || input.context.selectedGameIds.length > 100
      || new Set(input.context.selectedGameIds).size !== input.context.selectedGameIds.length
      || input.context.selectedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))) {
    throw new Error('NBA_SLATE_RECOVERY_INVALID');
  }
  if ('phase' in value && value.phase === 'PREPARATION' && !('singleGameOnly' in value)
    && 'preparationDate' in value && value.preparationDate !== input.context.date) {
    throw new Error('NBA_SLATE_RECOVERY_INVALID');
  }
  return value as PendingNBASlateSearch;
}

export function retainCompletedNBASlateSearch(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>,
  executionId: string): void {
  const pending = readPendingNBASlateSearch(storage) ?? readPendingNBASlateSearch(storage, COMPLETED_NBA_SLATE_SEARCH_KEY);
  if (!pending || pending.executionId !== executionId) throw new Error('NBA_SLATE_RECOVERY_INVALID');
  storage.setItem(COMPLETED_NBA_SLATE_SEARCH_KEY, JSON.stringify(pending));
  storage.removeItem(PENDING_NBA_SLATE_SEARCH_KEY);
}

function waitForRecovery(signal: AbortSignal, delayMs = 2000) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, delayMs);
    const abort = () => { clearTimeout(timer); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
  });
}

function preparationScope(input: SearchRequest): SearchRequest {
  const filter = input.context.nbaResearchFilter;
  return { messages: input.messages.map(({ role, content }) => ({ role, content })),
    researchSessionId: input.researchSessionId, context: { sport: input.context.sport, date: input.context.date,
      ...(input.context.selectedGameIds ? { selectedGameIds: [...input.context.selectedGameIds] } : {}),
      ...(filter ? { nbaResearchFilter: { marketIds: filter.marketIds ? [...filter.marketIds] : null,
        sides: [...filter.sides], ranking: filter.ranking,
        ...(filter.playerName !== undefined ? { playerName: filter.playerName } : {}),
        ...(filter.minOdds !== undefined ? { minOdds: filter.minOdds } : {}),
        ...(filter.maxOdds !== undefined ? { maxOdds: filter.maxOdds } : {}) } } : {}) } };
}

async function retryDelayForMissingPreparationEvent(response: Response, retries: number): Promise<number | null> {
  if (response.status !== 503 || retries >= MAX_PREPARATION_EVENT_REFRESHES) return null;
  const retryAfter = response.headers.get('retry-after');
  if (!retryAfter || !/^[1-9]\d*$/.test(retryAfter)) return null;
  const seconds = Number(retryAfter);
  if (!Number.isSafeInteger(seconds) || seconds > MAX_PREPARATION_RETRY_AFTER_SECONDS) return null;
  try {
    const payload: unknown = await response.clone().json();
    return payload && typeof payload === 'object' && 'code' in payload
      && payload.code === 'PREPARATION_EVENT_NOT_LISTED' ? seconds * 1000 : null;
  } catch {
    return null;
  }
}

async function executeSlate(input: SearchRequest, executionId: string, signal: AbortSignal, grant: string | null = null,
  onProgress?: (status: 'AWAITING_OPERATOR' | 'EXECUTING', progress?: NBASlateProgress) => void,
  testAuthorizationId?: string) {
  const deadline = Date.now() + 300000;
  const workerDeadline = Date.now() + 45 * 60_000;
  const body = JSON.stringify({ messages: input.messages, researchSessionId: input.researchSessionId,
    context: input.context, v1SlateExecutionId: executionId,
    ...(testAuthorizationId ? { v1SlateTestAuthorizationId: testAuthorizationId } : {}) });
  for (;;) {
    signal.throwIfAborted();
    const response = await fetch('/api/ai/chat', { method: 'POST', signal,
      headers: { 'content-type': 'application/json', ...(grant ? { 'x-deepside-nba-operator-grant': grant } : {}) }, body });
    grant = null;
    if (response.status === 202) {
      const payload: unknown = await response.clone().json();
      if (!payload || typeof payload !== 'object' || !('code' in payload) || payload.code !== 'NBA_SLATE_WORKER_IN_PROGRESS'
        || !('progress' in payload) || !payload.progress || typeof payload.progress !== 'object') {
        return Response.json({ error: 'NBA worker progress could not be verified.', code: 'NBA_SLATE_PROGRESS_INVALID' }, { status: 503 });
      }
      const progress = payload.progress;
      if (!('status' in progress) || !('total' in progress) || !('published' in progress)
        || !('researchReady' in progress) || !('failed' in progress)) {
        return Response.json({ error: 'NBA worker progress could not be verified.', code: 'NBA_SLATE_PROGRESS_INVALID' }, { status: 503 });
      }
      const { status, total, published, researchReady, failed } = progress;
      if (status !== 'QUEUED' && status !== 'RUNNING' && status !== 'INTERRUPTED'
        || typeof total !== 'number' || typeof published !== 'number' || typeof researchReady !== 'number' || typeof failed !== 'number'
        || [total, published, researchReady, failed].some(value => !Number.isSafeInteger(value) || value < 0)
        || published + researchReady + failed > total) {
        return Response.json({ error: 'NBA worker progress could not be verified.', code: 'NBA_SLATE_PROGRESS_INVALID' }, { status: 503 });
      }
      onProgress?.('EXECUTING', { status, total, published, researchReady, failed });
      if (Date.now() + 2000 > workerDeadline) {
        return Response.json({ error: 'NBA research is still running; your browser can resume it after refresh.',
          code: 'NBA_SLATE_WORKER_WAIT_TIMEOUT' }, { status: 503 });
      }
      await response.body?.cancel();
      await waitForRecovery(signal);
      continue;
    }
    if (response.status !== 503 || response.headers.get('retry-after') !== '2') return response;
    const payload: unknown = await response.clone().json();
    const retryable = payload && typeof payload === 'object' && 'code' in payload
      && payload.code === 'NBA_SLATE_RECOVERY_IN_PROGRESS';
    if (!retryable || Date.now() + 2000 > deadline) return response;
    await response.body?.cancel();
    await waitForRecovery(signal);
  }
}

async function executePlan(input: SearchRequest, plan: unknown, signal: AbortSignal,
  onProgress?: (status: 'AWAITING_OPERATOR' | 'EXECUTING', progress?: NBASlateProgress) => void,
  onSlateExecution?: (pending: PendingNBASlateSearch) => void,
  onPlanEstimate?: (estimate: NBASlatePlanEstimate) => void, singleGameOnly = false,
  expectedTestAuthorizationId?: string, onTestAuthorizationIdentity?: (id: string) => void) {
  if (singleGameOnly && (!plan || typeof plan !== 'object'
    || !('date' in plan) || plan.date !== input.context.date
    || !('games' in plan) || !Array.isArray(plan.games) || plan.games.length !== 1
    || plan.games[0]?.gameId !== input.context.selectedGameIds?.[0]
    || !('markets' in plan) || !Array.isArray(plan.markets) || plan.markets.length !== NBA_FULL_SLATE_MARKETS.length
    || new Set(plan.markets).size !== NBA_FULL_SLATE_MARKETS.length
    || plan.markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly unknown[]).includes(market))
    || !('regions' in plan) || !Array.isArray(plan.regions) || JSON.stringify([...plan.regions].sort()) !== '["us","us2"]'
    || !('estimatedCredits' in plan) || typeof plan.estimatedCredits !== 'number' || plan.estimatedCredits > 30
    || !('estimatedRequests' in plan) || !Number.isSafeInteger(plan.estimatedRequests)
    || typeof plan.estimatedRequests !== 'number' || plan.estimatedRequests < 0 || plan.estimatedRequests > 1)) {
    return Response.json({ error: 'The plan must match exactly one selected NBA game and at most one quote request. No quote request was made.',
      code: 'NBA_SINGLE_GAME_SCOPE_MISMATCH' }, { status: 503 });
  }
  if (!plan || typeof plan !== 'object' || !('executionId' in plan) || typeof plan.executionId !== 'string'
    || !('date' in plan) || typeof plan.date !== 'string' || !('expiresAt' in plan)
    || typeof plan.expiresAt !== 'number' || plan.expiresAt <= Date.now()
    || !('estimatedCredits' in plan) || !Number.isSafeInteger(plan.estimatedCredits)
    || typeof plan.estimatedCredits !== 'number' || plan.estimatedCredits < 0
    || plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP
    || 'selectedGameIds' in plan && (!Array.isArray(plan.selectedGameIds)
      || plan.selectedGameIds.length === 0 || plan.selectedGameIds.length > 100
      || new Set(plan.selectedGameIds).size !== plan.selectedGameIds.length
      || plan.selectedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))
    || 'requestedGameIds' in plan && (!Array.isArray(plan.requestedGameIds)
      || plan.requestedGameIds.length === 0 || plan.requestedGameIds.length > 100
      || new Set(plan.requestedGameIds).size !== plan.requestedGameIds.length
      || plan.requestedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))) {
    return Response.json({ error: 'The NBA slate plan could not be verified. No quote request was made.' }, { status: 503 });
  }
  const requestedGameIds = 'requestedGameIds' in plan && Array.isArray(plan.requestedGameIds)
    ? plan.requestedGameIds as string[] : 'selectedGameIds' in plan && Array.isArray(plan.selectedGameIds)
      ? plan.selectedGameIds as string[] : input.context.selectedGameIds;
  const selectedGameIds = 'selectedGameIds' in plan && Array.isArray(plan.selectedGameIds)
    ? plan.selectedGameIds as string[] : undefined;
  const excludedGames = 'excludedGames' in plan ? plan.excludedGames : undefined;
  if (excludedGames !== undefined && (!Array.isArray(excludedGames) || !excludedGames.length
    || !requestedGameIds || !selectedGameIds
    || excludedGames.some(row => !row || typeof row !== 'object'
      || typeof row.gameId !== 'string' || row.error !== 'NO_TEAM_MATCH_IN_EVENT_LIST'
      || !requestedGameIds.includes(row.gameId) || selectedGameIds.includes(row.gameId))
    || new Set(excludedGames.map(row => row.gameId)).size !== excludedGames.length
    || requestedGameIds.length !== selectedGameIds.length + excludedGames.length)) {
    return Response.json({ error: 'The excluded NBA games could not be verified. No quote request was made.',
      code: 'NBA_SLATE_SCOPE_MISMATCH' }, { status: 503 });
  }
  if (requestedGameIds !== undefined && selectedGameIds?.some(gameId => !requestedGameIds.includes(gameId))) {
    return Response.json({ error: 'The NBA slate plan includes games outside the requested selection. No quote request was made.' }, { status: 503 });
  }
  if (selectedGameIds && 'games' in plan && Array.isArray(plan.games)
    && (plan.games.length !== selectedGameIds.length
      || plan.games.some((game, index) => !game || typeof game !== 'object' || !('gameId' in game)
        || game.gameId !== selectedGameIds[index]))) {
    return Response.json({ error: 'The NBA slate plan games could not be verified. No quote request was made.' }, { status: 503 });
  }
  const executionGameIds = excludedGames ? selectedGameIds : requestedGameIds;
  const expectedInputIds = excludedGames && 'refreshRequired' in plan && plan.refreshRequired === true
    ? executionGameIds : requestedGameIds;
  if (input.context.selectedGameIds !== undefined && JSON.stringify(input.context.selectedGameIds) !== JSON.stringify(expectedInputIds)) {
    return Response.json({ error: 'The NBA slate plan does not match the selected games. No quote request was made.' }, { status: 503 });
  }
  const executionInput: SearchRequest = { ...input,
    messages: input.messages.filter(message => ['user', 'assistant'].includes(message.role)
      && typeof message.content === 'string' && message.content.trim()).slice(-24)
      .map(({ role, content }) => ({ role, content })),
    context: { ...input.context, date: plan.date as string,
      ...(executionGameIds !== undefined ? { selectedGameIds: [...executionGameIds] } : {}) } };
  const estimate = plan as { games?: unknown; estimatedRequests?: unknown };
  onPlanEstimate?.({ date: plan.date as string,
    games: Array.isArray(estimate.games) ? estimate.games.length : requestedGameIds?.length ?? 0,
    estimatedCredits: plan.estimatedCredits as number,
    estimatedRequests: Number.isSafeInteger(estimate.estimatedRequests) && (estimate.estimatedRequests as number) >= 0
      ? estimate.estimatedRequests as number : 0,
    ...(requestedGameIds !== undefined ? { selectedGameIds: [...requestedGameIds] } : {}),
    ...(Array.isArray(excludedGames) ? { excludedGames: excludedGames.map(row => ({ gameId: row.gameId, error: row.error })) } : {}) });
  let grant: string | null = null;
  let testAuthorizationId: string | undefined;
  if (plan.estimatedCredits > 0) {
    signal.throwIfAborted();
    let authorization;
    try { authorization = await requestNBAOneOffTestAuthorizationStatus(fetch, signal); }
    catch {
      return Response.json({ error: 'One-off passkey test authorization is unavailable. Explicitly approve or restore it before a paid NBA request.',
        code: 'NBA_TEST_AUTHORIZATION_UNAVAILABLE' }, { status: 503 });
    }
    if (!authorization || Date.now() >= authorization.expiresAt) {
      return Response.json({ error: 'A valid one-off passkey test authorization is required. Recovery will not create a new budget.',
        code: 'NBA_TEST_AUTHORIZATION_REQUIRED' }, { status: 503 });
    }
    if (expectedTestAuthorizationId && authorization.id !== expectedTestAuthorizationId) {
      return Response.json({ error: 'The saved execution belongs to a different or expired test authorization. No new budget was created.',
        code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 503 });
    }
    testAuthorizationId = authorization.id;
    onProgress?.('AWAITING_OPERATOR');
    try {
      grant = await requestNBAOperatorGrant({ ...(plan as Record<string, unknown>),
        authorizationWorkflow: 'v1-hosted-test', testAuthorizationId }, fetch, signal);
      onTestAuthorizationIdentity?.(testAuthorizationId);
    }
    catch (error) {
      signal.throwIfAborted();
      return Response.json({ error: error instanceof Error ? error.message
        : 'Website authorization failed. No quote request was made.' }, { status: 503 });
    }
  }
  signal.throwIfAborted();
  if (plan.expiresAt <= Date.now()) {
    return Response.json({ error: 'The NBA slate preparation expired. No quote request was made.',
      code: 'NBA_SLATE_REFRESH_CANDIDATE' }, { status: 503 });
  }
  const persistedAuthorizationId = testAuthorizationId ?? expectedTestAuthorizationId;
  try {
    const filter = executionInput.context.nbaResearchFilter;
    onSlateExecution?.({ version: 1, executionId: plan.executionId, ...(singleGameOnly ? { singleGameOnly: true as const } : {}),
      ...(persistedAuthorizationId ? { testAuthorizationId: persistedAuthorizationId } : {}),
      input: { messages: executionInput.messages.map(({ role, content }) => ({ role, content })),
        researchSessionId: executionInput.researchSessionId, context: { sport: executionInput.context.sport, date: plan.date,
          ...(executionGameIds !== undefined ? { selectedGameIds: [...executionGameIds] } : {}),
          ...(filter ? { nbaResearchFilter: { marketIds: filter.marketIds, sides: filter.sides, ranking: filter.ranking,
            ...(filter.playerName !== undefined ? { playerName: filter.playerName } : {}),
            ...(filter.minOdds !== undefined ? { minOdds: filter.minOdds } : {}),
            ...(filter.maxOdds !== undefined ? { maxOdds: filter.maxOdds } : {}) } } : {}) } } });
  } catch {
    return Response.json({ error: 'Browser recovery storage is unavailable. No quote request was made.' }, { status: 503 });
  }
  onProgress?.('EXECUTING');
  if (singleGameOnly && grant) {
    const gameId = executionInput.context.selectedGameIds?.[0];
    if (!gameId) return Response.json({ error: 'The selected NBA game could not be verified. No quote request was made.',
      code: 'NBA_SINGLE_GAME_SCOPE_MISMATCH' }, { status: 503 });
    let response: Response;
    try {
      response = await fetch('/api/nba/research/hosted-acquisition', { method: 'POST', signal,
        headers: { 'content-type': 'application/json', 'x-deepside-nba-operator-grant': grant },
        body: JSON.stringify({ executionId: plan.executionId, date: plan.date, gameId }) });
    } catch {
      signal.throwIfAborted();
      return Response.json({ error: 'The queue outcome is not confirmed. Check saved acquisition status before trying again.',
        code: 'NBA_HOSTED_QUEUE_UNCERTAIN' }, { status: 503 });
    }
    let result: unknown;
    try { result = await response.json(); } catch { result = null; }
    if (response.status !== 202 || !result || typeof result !== 'object'
      || !('executionId' in result) || result.executionId !== plan.executionId
      || !('status' in result) || typeof result.status !== 'string'
      || !['QUEUED', 'RUNNING', 'INTERRUPTED', 'COMPLETED', 'FAILED'].includes(result.status)) {
      return Response.json({ error: 'The queue outcome is not confirmed. Check saved acquisition status before trying again.',
        code: 'NBA_HOSTED_QUEUE_UNCERTAIN' }, { status: 503 });
    }
    grant = null;
  }
  return executeSlate(executionInput, plan.executionId, signal, grant, onProgress, persistedAuthorizationId);
}

async function refreshExpiredQuotes(input: SearchRequest, executionId: string, response: Response, signal: AbortSignal,
  onProgress?: (status: 'AWAITING_OPERATOR' | 'EXECUTING', progress?: NBASlateProgress) => void,
  onSlateExecution?: (pending: PendingNBASlateSearch) => void,
  onPlanEstimate?: (estimate: NBASlatePlanEstimate) => void, attempts = 0,
  expectedTestAuthorizationId?: string, onTestAuthorizationIdentity?: (id: string) => void): Promise<Response> {
  if (!response.ok && !response.headers.get('content-type')?.includes('application/json')) return response;
  const payload: unknown = await response.clone().json();
  if (!payload || typeof payload !== 'object') return response;
  const failedCandidate = !response.ok && 'code' in payload
    && ['NBA_SLATE_QUOTE_REFRESH_CANDIDATE', 'NBA_SLATE_REFRESH_CANDIDATE'].includes(String(payload.code));
  const expired = response.ok && 'meta' in payload && payload.meta && typeof payload.meta === 'object'
    && 'quoteRefreshRequired' in payload.meta && payload.meta.quoteRefreshRequired === true;
  if (!failedCandidate && !expired) return response;
  if (attempts >= MAX_NBA_SLATE_REFRESH_ATTEMPTS) return Response.json({
    error: 'NBA evidence and quotes could not remain current after 15 separately approved refreshes.',
    code: 'NBA_SLATE_QUOTE_REFRESH_LIMIT' }, { status: 503 });
  const proposal = await fetch('/api/ai/chat', { method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: input.messages, researchSessionId: input.researchSessionId,
      context: input.context, v1SlateRefreshFromExecutionId: executionId }) });
  if (!proposal.ok) return proposal;
  const planned: unknown = await proposal.json();
  if (!planned || typeof planned !== 'object' || !('v1SlatePlan' in planned)
    || !planned.v1SlatePlan || typeof planned.v1SlatePlan !== 'object'
    || !('refreshRequired' in planned.v1SlatePlan) || planned.v1SlatePlan.refreshRequired !== true) {
    return Response.json({ error: 'The NBA quote refresh plan could not be verified. No quote request was made.' }, { status: 503 });
  }
  let testAuthorizationId = expectedTestAuthorizationId;
  const rememberAuthorization = (id: string) => {
    testAuthorizationId ??= id;
    onTestAuthorizationIdentity?.(id);
  };
  const result = await executePlan(input, planned.v1SlatePlan, signal, onProgress, onSlateExecution,
    onPlanEstimate, false, expectedTestAuthorizationId, rememberAuthorization);
  if (!('executionId' in planned.v1SlatePlan) || typeof planned.v1SlatePlan.executionId !== 'string'
    || !('date' in planned.v1SlatePlan) || typeof planned.v1SlatePlan.date !== 'string') return result;
  const selectedGameIds = 'excludedGames' in planned.v1SlatePlan && Array.isArray(planned.v1SlatePlan.excludedGames)
    && 'selectedGameIds' in planned.v1SlatePlan && Array.isArray(planned.v1SlatePlan.selectedGameIds)
    ? planned.v1SlatePlan.selectedGameIds as string[]
    : 'requestedGameIds' in planned.v1SlatePlan && Array.isArray(planned.v1SlatePlan.requestedGameIds)
    ? planned.v1SlatePlan.requestedGameIds as string[]
    : 'selectedGameIds' in planned.v1SlatePlan && Array.isArray(planned.v1SlatePlan.selectedGameIds)
      ? planned.v1SlatePlan.selectedGameIds as string[] : input.context.selectedGameIds;
  return refreshExpiredQuotes({ ...input, context: { ...input.context, date: planned.v1SlatePlan.date,
    ...(selectedGameIds !== undefined ? { selectedGameIds } : {}) } },
    planned.v1SlatePlan.executionId, result, signal, onProgress, onSlateExecution, onPlanEstimate,
    attempts + 1, testAuthorizationId, onTestAuthorizationIdentity);
}

export async function requestResearchChat(input: SearchRequest, signal: AbortSignal,
  onProgress?: (status: 'AWAITING_OPERATOR' | 'EXECUTING', progress?: NBASlateProgress) => void,
  onSlateExecution?: (pending: PendingNBASlateSearch) => void, resumeExecutionId?: string,
  onPlanEstimate?: (estimate: NBASlatePlanEstimate) => void, singleGameOnly = false,
  resumePreparation = false, preparationRecovery?: PendingNBASlateSearch): Promise<Response> {
  if (input.context.sport === 'nba' && !singleGameOnly && !resumeExecutionId) {
    const query = [...input.messages].reverse().find(message => message.role === 'user')?.content ?? '';
    const filter = nbaResearchFilterForQuery(query, input.context.nbaResearchFilter);
    if (filter.marketIds?.length === 0 && input.context.nbaResearchFilter?.marketIds?.length !== 0) {
      return Response.json({ error: 'The requested NBA market or period is not supported by this research workflow. No quote request was made.',
        code: 'NBA_QUERY_MARKET_UNSUPPORTED' }, { status: 400 });
    }
    if (filter.marketIds !== null) input = { ...input, context: { ...input.context, nbaResearchFilter: filter } };
  }
  let testAuthorizationId: string | undefined;
  const rememberTestAuthorization = (id: string) => {
    testAuthorizationId ??= id;
  };
  if (singleGameOnly && (input.context.sport !== 'nba' || input.context.selectedGameIds?.length !== 1)) {
    return Response.json({ error: 'Select exactly one NBA game for the single-game test.',
      code: 'NBA_SINGLE_GAME_SELECTION_REQUIRED' }, { status: 400 });
  }
  if (input.context.sport === 'nba' && input.context.selectedGameIds?.length === 0) {
    return Response.json({ error: 'Select at least one NBA game before starting research.',
      code: 'NBA_SLATE_SELECTION_EMPTY' }, { status: 400 });
  }
  if (singleGameOnly && (!resumeExecutionId || resumePreparation)) {
    signal.throwIfAborted();
    const executionId = resumeExecutionId ?? crypto.randomUUID();
    // Must match the preparation route's canonical stored query, not chat discovery.
    const preparedInput: SearchRequest = { ...input, messages: [{ role: 'user', content: 'NBA full slate' }] };
    try {
      // A failed/uncertain preparation must recover the same fenced ID, not discover again.
      onSlateExecution?.({ version: 1, executionId, input: preparedInput, singleGameOnly: true, phase: 'PREPARATION' });
    } catch {
      return Response.json({ error: 'Browser recovery storage is unavailable. No preparation was started.' }, { status: 503 });
    }
    let response: Response;
    for (let retries = 0;; retries += 1) {
      response = await fetch('/api/nba/research/preparation', { method: 'POST', signal, cache: 'no-store',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ executionId, gameId: input.context.selectedGameIds![0], date: input.context.date }) });
      const delay = await retryDelayForMissingPreparationEvent(response, retries);
      if (delay === null) break;
      await response.body?.cancel();
      await waitForRecovery(signal, delay);
    }
    if (!response.ok) return response;
    const payload: unknown = await response.json();
    const plan = payload && typeof payload === 'object' && 'v1SlatePlan' in payload ? payload.v1SlatePlan : payload;
    if (!plan || typeof plan !== 'object' || !('executionId' in plan) || plan.executionId !== executionId) {
      return Response.json({ error: 'The prepared NBA execution identity could not be verified. No quote request was made.',
        code: 'NBA_SINGLE_GAME_SCOPE_MISMATCH' }, { status: 503 });
    }
    return executePlan(preparedInput, plan, signal, onProgress, onSlateExecution, onPlanEstimate,
      true, undefined, rememberTestAuthorization);
  }
  // Rechecking publication never resends acquisition approvals or bearer grants.
  let preparationId: string | undefined;
  let preparationRefreshes = 0;
  const query = [...input.messages].reverse().find(message => message.role === 'user')?.content ?? '';
  let preparationDate = resolveDateFromText(query)?.resolvedDate ?? input.context.date;
  if (resumePreparation && !singleGameOnly) {
    if (input.context.sport !== 'nba' || !preparationRecovery || preparationRecovery.phase !== 'PREPARATION'
      || preparationRecovery.singleGameOnly || preparationRecovery.executionId !== resumeExecutionId
      || JSON.stringify(preparationScope(preparationRecovery.input)) !== JSON.stringify(preparationScope(input))
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(resumeExecutionId ?? '')
      || !Number.isSafeInteger(preparationRecovery.preparationRetryAtMs)
      || preparationRecovery.preparationRetryAtMs! < 0 || preparationRecovery.preparationRetryAtMs! > Date.now() + 300_000
      || !Number.isSafeInteger(preparationRecovery.preparationRefreshes)
      || preparationRecovery.preparationRefreshes! < 0
      || preparationRecovery.preparationRefreshes! > MAX_PREPARATION_EVENT_REFRESHES
      || typeof preparationRecovery.preparationDate !== 'string'
      || !isValidSlateDate(preparationRecovery.preparationDate)
      || input.context.date !== preparationRecovery.preparationDate) {
      return Response.json({ error: 'The exact NBA preparation recovery scope could not be verified. No quote request was made.',
        code: 'NBA_SLATE_RECOVERY_INVALID' }, { status: 503 });
    }
    preparationId = resumeExecutionId;
    preparationDate = preparationRecovery.preparationDate;
    preparationRefreshes = preparationRecovery.preparationRefreshes!;
    const delay = preparationRecovery.preparationRetryAtMs! - Date.now();
    if (delay > 0) await waitForRecovery(signal, delay);
    preparationRefreshes = Math.min(preparationRefreshes + 1, MAX_PREPARATION_EVENT_REFRESHES);
    try { onSlateExecution?.({ ...preparationRecovery, input: preparationScope(input), preparationRefreshes }); }
    catch {
      return Response.json({ error: 'Browser recovery storage is unavailable. No preparation was retried.' }, { status: 503 });
    }
  }
  if (resumeExecutionId && !resumePreparation) {
    if (input.context.sport === 'nba') {
      const expectedId = preparationRecovery?.testAuthorizationId;
      if (expectedId) {
        let authorization;
        try { authorization = await requestNBAOneOffTestAuthorizationStatus(fetch, signal); }
        catch {
          return Response.json({ error: 'The saved NBA test authorization is unavailable or expired. No new budget was created.',
            code: 'NBA_TEST_AUTHORIZATION_UNAVAILABLE' }, { status: 503 });
        }
        if (!authorization || authorization.id !== expectedId || Date.now() >= authorization.expiresAt) {
          return Response.json({ error: 'The saved execution does not match the current one-off test authorization. No new budget was created.',
            code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 503 });
        }
      }
    }
    onProgress?.('EXECUTING');
    const resumed = await executeSlate(input, resumeExecutionId, signal, null, onProgress,
      preparationRecovery?.testAuthorizationId);
    if (singleGameOnly) return resumed;
    return refreshExpiredQuotes(input, resumeExecutionId, resumed, signal, onProgress, onSlateExecution, onPlanEstimate,
      0, preparationRecovery?.testAuthorizationId, rememberTestAuthorization);
  }
  const deadline = Date.now() + 300000;
  for (;;) {
    signal.throwIfAborted();
    const body = JSON.stringify({ messages: input.messages, researchSessionId: input.researchSessionId,
      context: preparationId ? { ...input.context, date: preparationDate } : input.context,
      ...(preparationId ? { v1SlatePreparationId: preparationId, v1SlatePreparationDate: preparationDate } : {}) });
    const response = await fetch('/api/ai/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal });
    if (response.status === 202 && input.context.sport === 'nba') {
      const payload: unknown = await response.clone().json().catch(() => null);
      if (!payload || typeof payload !== 'object' || !('code' in payload) || payload.code !== 'NBA_SLATE_PREPARATION_IN_PROGRESS'
        || !('preparationId' in payload) || typeof payload.preparationId !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(payload.preparationId)
        || preparationId && preparationId !== payload.preparationId
        || !('v1SlatePreparationDate' in payload) || payload.v1SlatePreparationDate !== preparationDate
        || !('status' in payload) || !['QUEUED', 'RUNNING'].includes(String(payload.status))
        || response.headers.get('retry-after') !== '2') {
        return Response.json({ error: 'NBA preparation progress could not be verified.', code: 'NBA_SLATE_RECOVERY_INVALID' }, { status: 503 });
      }
      preparationId = payload.preparationId;
      const pending: PendingNBASlateSearch = { version: 1, executionId: preparationId,
        input: preparationScope({ ...input, context: { ...input.context, date: preparationDate } }), phase: 'PREPARATION',
        preparationRetryAtMs: Date.now() + 2000, preparationRefreshes, preparationDate };
      try { onSlateExecution?.(pending); }
      catch {
        return Response.json({ error: 'Browser recovery storage is unavailable. Preparation continues on the server.' }, { status: 503 });
      }
      if (Date.now() + 2000 > deadline) {
        return Response.json({ error: 'NBA preparation is still running; your browser can resume it after refresh.',
          code: 'NBA_SLATE_PREPARATION_WAIT_TIMEOUT' }, { status: 503 });
      }
      await response.body?.cancel();
      await waitForRecovery(signal);
      continue;
    }
    if (response.ok && input.context.sport === 'nba') {
      const payload: unknown = await response.clone().json();
      if (payload && typeof payload === 'object' && 'v1SlatePlan' in payload) {
        const plan = payload.v1SlatePlan;
        if (preparationId && (!plan || typeof plan !== 'object' || !('executionId' in plan)
          || plan.executionId !== preparationId || !('date' in plan) || plan.date !== preparationDate)) {
          return Response.json({ error: 'The prepared NBA plan does not match the retained preparation scope. No quote request was made.',
            code: 'NBA_SLATE_RECOVERY_INVALID' }, { status: 503 });
        }
        const result = await executePlan(preparationId ? { ...input, context: { ...input.context, date: preparationDate } } : input,
          plan, signal, onProgress, onSlateExecution, onPlanEstimate, singleGameOnly,
          undefined, rememberTestAuthorization);
        // A one-game test never proposes another acquisition when prices/evidence expire.
        if (singleGameOnly) return result;
        if (!plan || typeof plan !== 'object' || !('executionId' in plan) || typeof plan.executionId !== 'string'
          || !('date' in plan) || typeof plan.date !== 'string') return result;
        const selectedGameIds = 'excludedGames' in plan && Array.isArray(plan.excludedGames)
          && 'selectedGameIds' in plan && Array.isArray(plan.selectedGameIds) ? plan.selectedGameIds as string[]
          : 'requestedGameIds' in plan && Array.isArray(plan.requestedGameIds)
          ? plan.requestedGameIds as string[]
          : 'selectedGameIds' in plan && Array.isArray(plan.selectedGameIds)
            ? plan.selectedGameIds as string[] : input.context.selectedGameIds;
        return refreshExpiredQuotes({ ...input, context: { ...input.context, date: plan.date,
          ...(selectedGameIds !== undefined ? { selectedGameIds } : {}) } },
          plan.executionId, result, signal, onProgress, onSlateExecution, onPlanEstimate,
          0, testAuthorizationId, rememberTestAuthorization);
      }
    }
    if (input.context.sport === 'nba' && !singleGameOnly) {
      const delay = await retryDelayForMissingPreparationEvent(response, 0);
      if (delay !== null) {
        const payload = await response.clone().json() as { preparationId?: unknown; v1SlatePreparationDate?: unknown };
        if (typeof payload.preparationId !== 'string'
          || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(payload.preparationId)
          || preparationId && preparationId !== payload.preparationId.toLowerCase()
          || payload.v1SlatePreparationDate !== preparationDate || !isValidSlateDate(preparationDate)) return response;
        preparationId = payload.preparationId.toLowerCase();
        const pending: PendingNBASlateSearch = { version: 1, executionId: preparationId,
          input: preparationScope({ ...input, context: { ...input.context, date: preparationDate } }), phase: 'PREPARATION',
          preparationRetryAtMs: Date.now() + delay, preparationRefreshes, preparationDate };
        try { onSlateExecution?.(pending); }
        catch {
          return Response.json({ error: 'Browser recovery storage is unavailable. No preparation was retried.' }, { status: 503 });
        }
        if (preparationRefreshes >= MAX_PREPARATION_EVENT_REFRESHES) return response;
        await response.body?.cancel();
        await waitForRecovery(signal, delay);
        preparationRefreshes += 1;
        try { onSlateExecution?.({ ...pending, preparationRefreshes }); }
        catch {
          return Response.json({ error: 'Browser recovery storage is unavailable. No preparation was retried.' }, { status: 503 });
        }
        continue;
      }
    }
    if (response.status !== 503 || response.headers.get('retry-after') !== '2') return response;
    const payload: unknown = await response.clone().json();
    if (!payload || typeof payload !== 'object' || !('code' in payload)
      || payload.code !== 'NBA_RESEARCH_RECOVERY_IN_PROGRESS' || Date.now() + 2000 > deadline) return response;
    await response.body?.cancel();
    await waitForRecovery(signal);
  }
}
