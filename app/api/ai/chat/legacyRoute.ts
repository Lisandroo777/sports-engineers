import { randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { NBAHostedV1CaptureRequiredError, runAgentTurn, toClientResult, crossSportScope, AIUnavailableError,
  NBAScheduleUnavailableError, type AgentRefreshApproval, type AgentTurnMessage } from '../../../../lib/ai/agent/runner';
import { deleteResearchSession, getResearchSession } from '../../../../lib/ai/agent/sessionStore';
import { interpretBettingIntent } from '../../../../communication/intent';
import { issueNFLPresentationReceipt } from '../../../../lib/nfl/predictionLedger/capture';
import { detectSport } from '../../../../lib/ai/sportResearchAdapters';
import { recordResearchOutcome, type ResearchOutcomeInput, type ResearchOutcomeStatus, type ResearchSport } from '../../../../lib/reliability/monitor';
import { getResearchFailureDiagnostic, withResearchStage } from '../../../../lib/reliability/researchFailure';
import { withCachedOddsOnly } from '../../../../lib/odds/client';
import { isPaidResearchRequestAuthorized, withPaidResearchAuthorization } from '../../../../lib/odds/paidAuthorization';
import { normalizeNBAResearchFilter, type NBAResearchFilter } from '../../../../lib/nba/researchMarkets';
import { compactNBAResearchDelivery } from '../../../../lib/nba/researchDelivery';
import { getNBAFullSlateApprovalCreditCap, isNBAFullSlateApprovalScope, isNBAFullSlateMarketScope,
  NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_FULL_SLATE_MARKETS, NBA_FULL_SLATE_MAX_INPUT_GAMES } from '../../../../lib/nba/fullSlateScope';
import { NBAResearchApprovalError } from '../../../../lib/nba/researchRunApproval';
import { savedResearchOperatorAuthorized, savedResearchReadAuthorized, savedResearchReadCookie, savedResearchSigningConfigured } from '../../../../lib/nba/savedResearchAccess';
import { NBA_OPERATOR_GRANT_HEADER, NBA_OPERATOR_GRANT_REGIONS, verifyNBAOperatorGrant,
  verifyNBASlateBatchGrant } from '../../../../lib/nba/operatorGrant';
import { previewQuoteOnlyPresentation } from '../../../../lib/nba/prediction/previewQuoteOnly';
import { isPreviewNBAPropsApproval, isPreviewPointsApproval } from '../../../../lib/nba/prediction/previewPointsScope';
import { withPreviewNBAPropsAuthority } from '../../../../lib/nba/prediction/previewPropsAuthority';
import { verifyV1WebsitePublicationReference } from '../../../../lib/nba/prediction/v1WebsiteResearch';
import { readNBAOperatorSession } from '../../../../lib/nba/operatorSession';
import { readNBAOperatorPasskeyTestAuthorization } from '../../../../lib/nba/operatorPasskey';
import { discoverSavedNBAResearch } from '../../../../lib/nba/discoverSavedResearch';
import { buildNBAResearchPresentation } from '../../../../lib/nba/prediction/gameLines/presentationBridge';
import { resolveDateFromText } from '../../../../lib/ai/dateResolver';
import { isValidSlateDate, todaySlateDate } from '../../../../lib/dateModel';
import { recoverV1FullSlatePreparation, PreparationEventNotListedError, prepareV1FullSlateRefresh,
  executeV1FullSlateSearch, authorizeV1FullSlateSearch,
  readV1FullSlateReceiptRuns } from '../../../../lib/nba/prediction/v1FullSlateExecutionCoordinator';
import { enqueueV1FullSlateJob, readV1FullSlateJob, isV1RefreshCandidate } from '../../../../lib/nba/prediction/v1FullSlateWorker';
import { discoveryScope, enqueueV1FullSlatePreparationJob, readV1FullSlatePreparationJob } from '../../../../lib/nba/prediction/v1FullSlatePreparationWorker';
import { revalidateV1SavedDiscoveryCheckpoint } from '../../../../lib/nba/prediction/v1SavedResearchDiscoveryCheckpoint';
import { assertV1AcquisitionConsistencyProven, withV1HostedCoordinator } from '../../../../lib/nba/prediction/v1AcquisitionConsistencyGate';
import { buildV1SnapshotDelivery } from '../../../../lib/nba/prediction/v1SnapshotDelivery';
import { withV1ResearchReadConsistency } from '../../../../lib/nba/prediction/v1ResearchReadConsistency';
import { discoverV1CompletedSnapshotSlate } from '../../../../lib/nba/prediction/v1SnapshotDiscovery';

export const runtime = 'nodejs';
// Confirmed full-slate NBA runs wait between rate-limited quote batches.
export const maxDuration = 300;

const MAX_HISTORY = 24;
const OUTCOME_STATUSES: readonly ResearchOutcomeStatus[] = [
  'OK', 'SUCCESS', 'COMPLETE', 'PARTIAL', 'NO_QUALIFYING_PICKS', 'NO_PICKS', 'NO_GAMES', 'UNAVAILABLE', 'ERROR',
  'RESEARCH_INCOMPLETE', 'NO_SPORTSBOOK_DATA', 'NO_CACHED_SPORTSBOOK_DATA', 'STALE_SPORTSBOOK_DATA',
  'SPORTSBOOK_DATA_REQUIRED', 'EVENT_LIST_REQUIRED', 'PAID_REFRESH_NOT_AUTHORIZED', 'RESERVE_BLOCKED',
  'NO_CANDIDATES', 'NO_ELITE_RESULTS', 'PROJECTION_UNAVAILABLE', 'BUDGET_LIMITED', 'PROVIDER_ERROR',
  'INVALID_DATE', 'SPORT_UNAVAILABLE', 'SLATE_COMPLETE', 'NOT_FOUND', 'NO_GAMES_SCHEDULED', 'MARKETS_NOT_POSTED',
];

function outcomeSport(value: unknown): ResearchSport | undefined {
  return value === 'nfl' || value === 'nba' || value === 'mlb' || value === 'all' ? value : undefined;
}

function outcomeCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : undefined;
}

function safeResearchFailureCode(error: unknown): string | undefined {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (cause instanceof Error && /^[A-Z][A-Z0-9_:]{1,90}$/.test(cause.message)) return cause.message;
  if (cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
    && /^[A-Z][A-Z0-9_:]{1,90}$/.test(cause.code)) return cause.code;
  return undefined;
}

async function recordOutcome(input: ResearchOutcomeInput): Promise<void> {
  try { await recordResearchOutcome(input); } catch {}
}

/** Reset clears the active research session server-side too, not just the client's ID. */
export async function DELETE(request: Request) {
  if (!savedResearchOperatorAuthorized(request)) return NextResponse.json({ error: 'Session access denied.' }, { status: 403 });
  let body: { researchSessionId?: string | null };
  try {
    body = (await request.json()) as { researchSessionId?: string | null };
  } catch {
    return NextResponse.json({ ok: true });
  }
  await deleteResearchSession(body.researchSessionId ?? null);
  return NextResponse.json({ ok: true });
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  let body: { messages?: AgentTurnMessage[]; researchSessionId?: string | null; refreshApproval?: AgentRefreshApproval | null;
    cacheOnly?: boolean; v1SlatePreparationId?: string; v1SlatePreparationDate?: string;
    v1SlateExecutionId?: string; v1SlateTestAuthorizationId?: string; v1SlateRefreshFromExecutionId?: string;
    context?: { sport?: 'nfl' | 'nba' | 'mlb'; date?: string; nbaResearchFilter?: NBAResearchFilter; selectedGameIds?: unknown;
      cacheOnly?: unknown } };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });
  }
  if (body.context?.cacheOnly !== undefined) {
    return NextResponse.json({ error: 'Set cacheOnly at the top level, not inside context. No research was started.',
      code: 'INVALID_CACHE_ONLY_SCOPE' }, { status: 400 });
  }
  if (body.cacheOnly === true && (body.refreshApproval?.sport === 'nba'
    || request.headers.has(NBA_OPERATOR_GRANT_HEADER))) {
    return NextResponse.json({ error: 'Cache-only requests cannot include NBA paid authorization. No research was started.',
      code: 'CONFLICTING_CACHE_ONLY_AUTHORIZATION' }, { status: 400 });
  }
  if (body.v1SlatePreparationId !== undefined
    && (typeof body.v1SlatePreparationId !== 'string'
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(body.v1SlatePreparationId)
      || body.v1SlateExecutionId !== undefined || body.v1SlateRefreshFromExecutionId !== undefined)) {
    return NextResponse.json({ error: 'An exact NBA slate preparation ID is required.', code: 'INVALID_NBA_SLATE_PREPARATION' },
      { status: 400 });
  }
  if (body.v1SlatePreparationDate !== undefined
    && (typeof body.v1SlatePreparationDate !== 'string' || !isValidSlateDate(body.v1SlatePreparationDate)
      || !body.v1SlatePreparationId
      || body.context?.date !== undefined && body.context.date !== body.v1SlatePreparationDate)) {
    return NextResponse.json({ error: 'A valid pinned NBA preparation date must accompany its preparation ID.',
      code: 'INVALID_NBA_SLATE_PREPARATION' }, { status: 400 });
  }
  const requestedGameIds = body.context?.selectedGameIds;
  if (requestedGameIds !== undefined && (body.context?.sport !== 'nba' || !Array.isArray(requestedGameIds)
    || requestedGameIds.length === 0 || requestedGameIds.length > NBA_FULL_SLATE_MAX_INPUT_GAMES
    || new Set(requestedGameIds).size !== requestedGameIds.length
    || !requestedGameIds.every(gameId => typeof gameId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(gameId)))) {
    return NextResponse.json({ error: 'Select one or more exact, unique upcoming NBA game IDs.' }, { status: 400 });
  }

  const bearerAuthorized = savedResearchOperatorAuthorized(request);
  const lastUserText = Array.isArray(body.messages) ? [...body.messages].reverse().find(message =>
    message?.role === 'user' && typeof message.content === 'string')?.content ?? '' : '';
  const nbaOperator = (body.context?.sport === 'nba' || detectSport(lastUserText) === 'nba')
    && Boolean(await readNBAOperatorSession(request));
  const storedNBA = nbaOperator && body.researchSessionId ? await getResearchSession(body.researchSessionId) : null;
  const operatorAuthorized = bearerAuthorized || nbaOperator && (!body.researchSessionId || storedNBA?.sport === 'nba');
  if (body.researchSessionId && !operatorAuthorized
    && !(body.context?.sport === 'nba' && typeof body.context.date === 'string'
      && savedResearchReadAuthorized(request, body.researchSessionId, body.context.date))) {
    return NextResponse.json({ error: 'Session access denied.' }, { status: 403 });
  }

  const messages = (body.messages ?? [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-MAX_HISTORY);

  if (messages.length === 0) return NextResponse.json({ error: 'At least one message is required.' }, { status: 400 });

  const query = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
  const context = body.context && ['nfl', 'nba', 'mlb'].includes(body.context.sport ?? '') ? { sport: body.context.sport,
    date: typeof body.context.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.context.date) ? body.context.date : undefined,
    ...(body.context.nbaResearchFilter ? { nbaResearchFilter: normalizeNBAResearchFilter(body.context.nbaResearchFilter) } : {}),
    ...(requestedGameIds !== undefined ? { selectedGameIds: requestedGameIds as string[] } : {}) } : undefined;
  const requestedSport = (!context && crossSportScope(query).length > 1 ? 'all' : outcomeSport(detectSport(query)))
    ?? outcomeSport(context?.sport) ?? 'unknown';
  const historicalRun = query.match(/\bNBA\s+V1\s+HISTORY\s+([0-9a-f-]{36})\b/i);
  if (/\bNBA\s+V1\s+(?:SYNTHETIC\s+)?RUN\s+[0-9a-f-]{36}\b/i.test(query) && !operatorAuthorized) {
    return NextResponse.json({ error: 'Operator authorization is required to publish an NBA run.' }, { status: 403 });
  }
  if (historicalRun && !operatorAuthorized
    && !(context?.date && savedResearchReadAuthorized(request, historicalRun[1], context.date))) {
    return NextResponse.json({ error: 'Saved research access denied.' }, { status: 403 });
  }
  const approval = body.refreshApproval;
  const operatorGrantToken = request.headers.get(NBA_OPERATOR_GRANT_HEADER);
  const slateSearch = process.env.NBA_V1_SLATE_SEARCH === 'true' && nbaOperator && requestedSport === 'nba'
    && !approval && !body.cacheOnly && crossSportScope(query).length === 0;
  if (body.v1SlatePreparationDate !== undefined && !slateSearch) {
    return NextResponse.json({ error: 'A pinned preparation date is valid only for an authorized NBA slate retry.',
      code: 'INVALID_NBA_SLATE_PREPARATION' }, { status: 400 });
  }
  const slateMarkets = context?.nbaResearchFilter?.marketIds ?? [...NBA_FULL_SLATE_MARKETS];
  if (body.v1SlateRefreshFromExecutionId !== undefined) {
    if (!slateSearch || process.env.NBA_V1_DURABLE_WORKER_SEARCH !== 'true'
      || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true' || !context?.date
      || typeof body.v1SlateRefreshFromExecutionId !== 'string' || body.v1SlateExecutionId !== undefined
      || operatorGrantToken || !isNBAFullSlateMarketScope(slateMarkets)) {
      return NextResponse.json({ error: 'An authorized completed NBA slate is required. No quote request was made.',
        code: 'INVALID_NBA_SLATE_REFRESH' }, { status: 403 });
    }
    try {
      assertV1AcquisitionConsistencyProven();
      const plan = await prepareV1FullSlateRefresh({ executionId: body.v1SlateRefreshFromExecutionId,
        date: context.date, query, markets: slateMarkets, ...(context.selectedGameIds !== undefined
          ? { selectedGameIds: context.selectedGameIds } : {}) });
      if (!plan.executionId || !plan.planToken || !plan.markets
        || !Number.isSafeInteger(plan.estimatedCredits) || plan.estimatedCredits < 0
        || !Number.isSafeInteger(plan.estimatedRequests) || plan.estimatedRequests < 0
        || plan.failures.length || !plan.accountingReady || !plan.budget
        || plan.estimatedCredits > plan.budget.dailyAvailable || plan.estimatedCredits > plan.budget.monthlyAvailable
        || plan.budget.providerAvailable == null || plan.estimatedCredits > plan.budget.providerAvailable
        || plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP
        || plan.estimatedCredits > getNBAFullSlateApprovalCreditCap()
        || process.env.VERCEL_ENV === 'production' || process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true') {
        return NextResponse.json({ error: 'A complete quote refresh could not be prepared. No quote request was made.',
          code: 'NBA_SLATE_REFRESH_UNAVAILABLE', failures: plan.failures, estimatedCredits: plan.estimatedCredits,
          estimatedRequests: plan.estimatedRequests }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      return NextResponse.json({ v1SlatePlan: { ...plan, refreshRequired: true,
        quoteRefresh: plan.estimatedCredits > 0, regions: [...NBA_OPERATOR_GRANT_REGIONS],
        requestedGameIds: 'requestedGameIds' in plan && plan.requestedGameIds
          ? plan.requestedGameIds : plan.selectedGameIds ?? plan.games.map(game => game.gameId),
        selectedGameIds: plan.games.map(game => game.gameId) } }, { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
      if (error instanceof Error && error.message === 'V1_ACQUISITION_CONSISTENCY_UNPROVEN') {
        return NextResponse.json({ error: 'NBA acquisition consistency cannot be verified. No quote request was made.',
          code: error.message }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      console.error('[nba] slate refresh preparation failed', getResearchFailureDiagnostic(error));
      return NextResponse.json({ error: 'NBA evidence refresh preparation failed. No quote request was made.',
        code: 'NBA_SLATE_REFRESH_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    }
  }
  if (body.v1SlateExecutionId !== undefined) {
    if (process.env.NODE_ENV === 'production' && !savedResearchSigningConfigured()) {
      return NextResponse.json({ error: 'Saved research signing is not configured. No research was started.', code: 'RESEARCH_ACCESS_UNAVAILABLE' }, { status: 503 });
    }
    if (!slateSearch || !context?.date || typeof body.v1SlateExecutionId !== 'string'
      || !isNBAFullSlateMarketScope(slateMarkets) || operatorGrantToken && !isPaidResearchRequestAuthorized(request)
        && !verifyNBASlateBatchGrant(operatorGrantToken, process.env.PAID_RESEARCH_OPERATOR_SECRET, {})) {
      return NextResponse.json({ error: 'An authorized exact NBA slate plan is required. No quote request was made.',
        code: 'INVALID_NBA_SLATE_EXECUTION' }, { status: 403 });
    }
    try {
      const hostedDispatch = Boolean(operatorGrantToken) && process.env.VERCEL === '1'
        && process.env.VERCEL_ENV === 'preview' && process.env.NBA_V1_DURABLE_WORKER_SEARCH === 'true'
        && process.env.NBA_V1_HOSTED_SLATE_WORKER_ENABLED === 'true';
      if (!hostedDispatch && (operatorGrantToken || process.env.NBA_V1_DURABLE_WORKER_SEARCH !== 'true')) {
        assertV1AcquisitionConsistencyProven();
      }
      const scope = { executionId: body.v1SlateExecutionId, date: context.date, query, markets: slateMarkets,
        ...(context.selectedGameIds !== undefined ? { selectedGameIds: context.selectedGameIds } : {}) };
      let hostedEventId: string | undefined;
      if (operatorGrantToken) {
        const signedGrant = verifyNBASlateBatchGrant(operatorGrantToken, process.env.PAID_RESEARCH_OPERATOR_SECRET, {})
          ?? verifyNBAOperatorGrant(operatorGrantToken, process.env.PAID_RESEARCH_OPERATOR_SECRET, {});
        const signedAuthorizationId = signedGrant?.testAuthorization?.id;
        if (!signedGrant || !signedAuthorizationId) {
          return NextResponse.json({ error: 'Legacy or unbound NBA grants cannot authorize a hosted test execution.',
            code: 'NBA_TEST_AUTHORIZATION_REQUIRED' }, { status: 403 });
        }
        if (typeof body.v1SlateTestAuthorizationId !== 'string'
          || body.v1SlateTestAuthorizationId !== signedAuthorizationId) {
          return NextResponse.json({ error: 'The incoming NBA grant does not match the saved one-off test authorization identity.',
            code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 403 });
        }
        const currentAuthorization = await readNBAOperatorPasskeyTestAuthorization(request);
        if (currentAuthorization.authorization?.id !== signedAuthorizationId) {
          return NextResponse.json({ error: 'The current passkey authorization is missing, expired, or belongs to another grant.',
            code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 403 });
        }
        if (hostedDispatch) {
          const paidGame = signedGrant.games?.find(game => game.refreshMarkets.length > 0);
          const runs = await readV1FullSlateReceiptRuns(scope.executionId, scope.date);
          if (!paidGame || runs.filter(run => run.gameId === paidGame.gameId && run.eventId === paidGame.eventId).length !== 1) {
            throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
          }
          hostedEventId = paidGame.eventId;
        }
      }
      const authorize = () => authorizeV1FullSlateSearch({ ...scope, grantToken: operatorGrantToken });
      const executionAuthorization = hostedEventId
        ? await withV1HostedCoordinator(hostedEventId, authorize) : await authorize();
      const boundAuthorizationId = executionAuthorization.grant?.testAuthorization?.id;
      if ((operatorGrantToken || executionAuthorization.grant?.maxCredits !== undefined
        && executionAuthorization.grant.maxCredits > 0) && !boundAuthorizationId) {
        return NextResponse.json({ error: 'Legacy or unbound NBA grants cannot authorize a hosted test execution.',
          code: 'NBA_TEST_AUTHORIZATION_REQUIRED' }, { status: 403 });
      }
      if (body.v1SlateTestAuthorizationId !== undefined
        && (typeof body.v1SlateTestAuthorizationId !== 'string'
          || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.v1SlateTestAuthorizationId))) {
        return NextResponse.json({ error: 'The saved NBA test authorization identity is invalid. No quote request was made.',
          code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 403 });
      }
      if (boundAuthorizationId || body.v1SlateTestAuthorizationId) {
        if (!boundAuthorizationId || body.v1SlateTestAuthorizationId !== boundAuthorizationId) {
          return NextResponse.json({ error: 'The execution is not bound to the current one-off test authorization. No quote request was made.',
            code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 403 });
        }
        const currentAuthorization = await readNBAOperatorPasskeyTestAuthorization(request);
        if (currentAuthorization.authorization?.id !== boundAuthorizationId) {
          return NextResponse.json({ error: 'The current passkey authorization is missing, expired, or belongs to another execution. No quote request was made.',
            code: 'NBA_TEST_AUTHORIZATION_ID_MISMATCH' }, { status: 403 });
        }
      }
      let execution: Awaited<ReturnType<typeof executeV1FullSlateSearch>>;
      if (process.env.NBA_V1_DURABLE_WORKER_SEARCH === 'true') {
        let job = await readV1FullSlateJob(scope.executionId);
        if (!job || operatorGrantToken) {
          if (process.env.VERCEL_ENV === 'preview' && process.env.NBA_V1_HOSTED_SLATE_WORKER_ENABLED !== 'true') {
            return NextResponse.json({ error: 'Hosted NBA worker dispatch is not enabled. No research was started.',
              code: 'NBA_SLATE_WORKER_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
          }
          if (hostedEventId) {
            await withV1HostedCoordinator(hostedEventId, () => enqueueV1FullSlateJob(scope, operatorGrantToken));
          } else {
            await enqueueV1FullSlateJob(scope, operatorGrantToken);
          }
          job = await readV1FullSlateJob(scope.executionId);
        }
        if (!job || job.scope.date !== scope.date || job.scope.query !== scope.query
          || JSON.stringify([...job.scope.markets].sort()) !== JSON.stringify([...scope.markets].sort())
          || JSON.stringify(job.scope.selectedGameIds ?? null) !== JSON.stringify(scope.selectedGameIds ?? null)) {
          throw new Error('V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED');
        }
        if (job.status === 'QUEUED' || job.status === 'RUNNING' || job.status === 'INTERRUPTED') {
          return NextResponse.json({ code: 'NBA_SLATE_WORKER_IN_PROGRESS',
            progress: { status: job.status, total: job.progress.games.length + job.progress.failures.length,
              published: job.progress.games.filter(game => game.state === 'PUBLISHED').length,
              researchReady: job.progress.games.filter(game => game.state === 'RESEARCH_READY' && !job.failures[game.gameId]).length,
              failed: Object.keys(job.failures).length + job.progress.failures.length } },
          { status: 202, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } });
        }
        if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true' && isV1RefreshCandidate(job)) {
          return NextResponse.json({ error: 'NBA authorization, evidence, or quotes require a fresh approved plan.',
            code: 'NBA_SLATE_REFRESH_CANDIDATE' },
          { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
        }
        execution = { ...job.progress, complete: job.status === 'COMPLETED' && job.progress.complete,
          games: job.progress.games.map(game => ({
          ...game, ...(job.failures[game.gameId] ? { error: job.failures[game.gameId] } : {}),
        })) };
      } else {
        execution = await executeV1FullSlateSearch({ executionId: body.v1SlateExecutionId, grantToken: operatorGrantToken,
          date: context.date, query, markets: slateMarkets, ...(context.selectedGameIds !== undefined
            ? { selectedGameIds: context.selectedGameIds } : {}) });
      }
      const unfinishedGames = execution.games.filter(game => game.state !== 'PUBLISHED');
      const excludedGames = execution.excludedGames ?? [];
      if (excludedGames.length && (process.env.NBA_V1_DURABLE_WORKER_SEARCH !== 'true'
        || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true')) {
        throw new Error('V1_SLATE_PARTIAL_DELIVERY_UNAVAILABLE');
      }
      const retryable = execution.failures.length === 0 && unfinishedGames.length > 0
        && unfinishedGames.every(game => game.error === 'V1_SLATE_EXECUTION_BUSY' || game.error === 'V1_RECOVERY_BUSY');
      if (retryable) {
        return NextResponse.json({ error: 'NBA slate research is already in progress.', code: 'NBA_SLATE_RECOVERY_IN_PROGRESS' },
          { status: 503, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } });
      }
      if (excludedGames.length && !execution.complete) {
        return NextResponse.json({ error: 'Partial-slate execution is incomplete; completed games are preserved.',
          code: 'NBA_SLATE_EXECUTION_INCOMPLETE', execution },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      let found;
      let preloadedSnapshots: Parameters<typeof buildV1SnapshotDelivery>[3];
      const discoveryStartedAt = performance.now();
      try {
        const filter = context.nbaResearchFilter ?? normalizeNBAResearchFilter(null);
        found = await withCachedOddsOnly(async () => {
          if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
            && process.env.NBA_V1_DURABLE_WORKER_SEARCH === 'true' && execution.complete) {
            const result = await discoverV1CompletedSnapshotSlate({ executionId: body.v1SlateExecutionId!,
              date: context.date!, query, markets: slateMarkets, filter,
              ...(context.selectedGameIds !== undefined ? { selectedGameIds: context.selectedGameIds } : {}) });
            if (result?.status === 'LEGACY_SNAPSHOT') {
              if (excludedGames.length) throw new Error('V1_SLATE_PARTIAL_DELIVERY_UNAVAILABLE');
              return discoverSavedNBAResearch(query, context.date!, filter);
            }
            if (result?.status === 'CURRENT') preloadedSnapshots = result.snapshots;
            return result;
          }
          return discoverSavedNBAResearch(query, context.date!, filter);
        });
      } catch (error) {
        if (execution.complete && error instanceof Error && error.message === 'V1_RECOVERY_BUSY') {
          return NextResponse.json({ error: 'Completed NBA research is being recovered.', code: 'NBA_SLATE_RECOVERY_IN_PROGRESS' },
            { status: 503, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } });
        }
        throw error;
      }
      const discoveryMs = performance.now() - discoveryStartedAt;
      if (found?.status === 'QUOTE_REFRESH_REQUIRED') {
        return NextResponse.json({ reply: `The available NBA quotes have expired. A separately approved refresh is required.${excludedGames.length ? ` Excluded games: ${excludedGames.map(game => `${game.gameId}: ${game.error}`).join('; ')}.` : ''}`,
          meta: { sport: 'nba', date: context.date, quoteRefreshRequired: true, researchComplete: false } },
        { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (found?.status !== 'CURRENT') {
        return NextResponse.json({ error: 'Slate research is incomplete; completed games are preserved and uncertain acquisitions require reconciliation.',
          code: 'NBA_SLATE_EXECUTION_INCOMPLETE', execution },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      const sort = /best\s+value|highest\s+ev/i.test(query) ? 'BEST_VALUE'
        : /most\s+likely|safest|highest\s+probability/i.test(query) ? 'MOST_LIKELY' : 'BEST';
      const snapshotStartedAt = performance.now();
      const snapshot = process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
        ? await buildV1SnapshotDelivery(found.session, sort, found.intent.linePreference === 'LOW_THRESHOLD', preloadedSnapshots) : null;
      if (excludedGames.length && !snapshot) throw new Error('V1_SLATE_PARTIAL_DELIVERY_UNAVAILABLE');
      const snapshotMs = performance.now() - snapshotStartedAt;
      const presentation = snapshot?.presentation
        ?? buildNBAResearchPresentation(found.session, query, [], Date.now(), undefined, { summarizeRankings: false });
      const unfinished = unfinishedGames.map(game => `${game.gameId}: ${game.error ?? game.state}`);
      const coverage = found.session.toolMeta.nbaGameCoverage ?? [];
      const unavailableDelivery = found.games < execution.games.length || coverage.some(game => game.state !== 'RESEARCHED');
      const incompleteDelivery = excludedGames.length > 0 || !execution.complete || unavailableDelivery || found.session.toolMeta.partialCoverage === true
        || Boolean(snapshot && (!snapshot.researchComplete || !snapshot.currentCoverageComplete));
      const noCurrentSelections = snapshot && presentation.picks.length === 0;
      const delivery = compactNBAResearchDelivery({
        reply: `NBA research for ${context.date} covers ${found.games} game${found.games === 1 ? '' : 's'}. Estimates remain unvalidated and are not betting recommendations.${excludedGames.length ? ` Excluded games: ${excludedGames.map(game => `${game.gameId}: ${game.error}`).join('; ')}.` : ''}${noCurrentSelections ? ' No current selections match this request; required evidence or quotes may be unavailable or expired.' : ''}${!execution.complete ? ` Slate execution is incomplete; completed games are preserved. ${unfinished.join('; ')}` : unavailableDelivery ? ' Some completed games are no longer available as current research; see game coverage.' : incompleteDelivery ? ' Complete game and market coverage has not been verified.' : ''}`,
        results: [], closestMisses: [], toolTrace: [], researchSessionId: found.id, nbaPresentation: presentation,
        nbaV1Publication: found.session.nbaV1Publication,
        meta: { sport: 'nba', date: context.date, status: 'SUCCESS', researchComplete: false,
          partialCoverage: incompleteDelivery, slateExecutionComplete: execution.complete,
          v1SlateExecutionId: body.v1SlateExecutionId,
          v1Delivery: 'CURRENT_DURABLE_RESEARCH', ...(snapshot ? { rankingSource: 'VERIFIED_RANKING_SNAPSHOT',
            snapshotExclusions: snapshot.exclusions.length,
            quoteRefreshRequired: snapshot.quoteRefreshRequired,
            ...(found.session.nbaV1Discovery?.snapshotOnly ? { discoverySource: 'VERIFIED_RANKING_SNAPSHOT' } : {}) } : {}), candidatesFound: found.candidates,
          gamesFound: found.games, gamesScheduled: found.session.toolMeta.gamesScheduled,
          nbaGameCoverage: coverage,
          requestedCount: found.intent.countRequested ? Math.min(found.intent.requestedCount, 25) : 25,
          lowThreshold: found.intent.linePreference === 'LOW_THRESHOLD',
          nbaMarketCoverage: snapshot?.marketCoverage ?? found.session.toolMeta.nbaMarketCoverage ?? [] },
      });
      if (snapshot) await snapshot.verifyCurrent();
      return NextResponse.json(delivery, { headers: { 'Cache-Control': 'private, no-store',
        'Server-Timing': `discovery;dur=${discoveryMs.toFixed(1)}, snapshot-delivery;dur=${snapshotMs.toFixed(1)}` } });
    } catch (error) {
      if (error instanceof Error && error.message === 'V1_ACQUISITION_CONSISTENCY_UNPROVEN') {
        return NextResponse.json({ error: 'NBA acquisition consistency cannot be verified. No quote request was made.',
          code: error.message }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      console.error('[nba] slate execution failed', getResearchFailureDiagnostic(error),
        error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message) ? error.message : 'UNCLASSIFIED',
        error instanceof Error ? error.name : typeof error);
      return NextResponse.json({ error: 'The exact NBA slate execution could not be verified. Do not retry an uncertain acquisition.',
        code: 'NBA_SLATE_EXECUTION_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    }
  }
  const nbaApproval = approval?.sport === 'nba' && context?.sport === 'nba' && approval.date === context.date
    && isNBAFullSlateApprovalScope(approval) && typeof approval.planToken === 'string'
    && /^[a-f0-9]{64}$/.test(approval.planToken)
    && isNBAFullSlateMarketScope(body.context?.nbaResearchFilter?.marketIds)
    && isNBAFullSlateMarketScope(context.nbaResearchFilter?.marketIds)
    && JSON.stringify([...approval.marketIds!].sort()) === JSON.stringify([...context.nbaResearchFilter!.marketIds!].sort())
    && approval.maxCredits <= approval.maxGames! * context.nbaResearchFilter!.marketIds!.length * 2;
  if (approval?.sport === 'nba' && !nbaApproval) return NextResponse.json({ error: 'Refresh approval is not valid for the bounded full-slate NBA scope.', code: 'INVALID_REFRESH_APPROVAL' }, { status: 400 });
  const previewProps = process.env.VERCEL_ENV === 'preview' && approval?.sport === 'nba' && isPreviewNBAPropsApproval(approval);
  if (process.env.VERCEL_ENV === 'preview' && approval?.sport === 'nba'
    && !isPreviewPointsApproval(approval) && !previewProps) {
    return NextResponse.json({ error: 'Preview permits only explicitly approved NBA research scopes.' }, { status: 403 });
  }
  const grantGames = approval?.operatorGrantGames;
  if (grantGames && (!Array.isArray(grantGames) || grantGames.length !== approval?.selectedGameIds?.length
    || grantGames.some(game => !game || !approval!.selectedGameIds!.includes(game.gameId)
      || typeof game.eventId !== 'string' || !Array.isArray(game.refreshMarkets)))) {
    return NextResponse.json({ error: 'Full-slate grant games do not match selected games.', code: 'INVALID_NBA_OPERATOR_GRANT' }, { status: 403 });
  }
  const operatorGrantExpected = nbaApproval ? {
    date: approval!.date,
    planToken: approval!.planToken!,
    gameId: grantGames ? '' : approval!.selectedGameIds!.length === 1 ? approval!.selectedGameIds![0] : '',
    eventId: approval!.eventId ?? '',
    markets: approval!.marketIds!,
    refreshMarkets: approval!.refreshMarkets ?? [],
    regions: [...NBA_OPERATOR_GRANT_REGIONS],
    maxCredits: approval!.maxCredits,
    maxRequests: grantGames ? grantGames.filter(game => game.refreshMarkets.length > 0).length : 1,
    ...(grantGames ? { games: grantGames } : {}),
  } : null;
  const operatorGrant = nbaApproval && operatorGrantToken
    ? grantGames
      ? verifyNBASlateBatchGrant(operatorGrantToken, process.env.PAID_RESEARCH_OPERATOR_SECRET, operatorGrantExpected!)
        ?? verifyNBAOperatorGrant(operatorGrantToken, process.env.PAID_RESEARCH_OPERATOR_SECRET, operatorGrantExpected!)
      : verifyNBAOperatorGrant(operatorGrantToken, process.env.PAID_RESEARCH_OPERATOR_SECRET, operatorGrantExpected!)
    : null;
  if (operatorGrantToken && !operatorGrant) return NextResponse.json({ error: 'NBA operator grant does not match this exact one-run plan.', code: 'INVALID_NBA_OPERATOR_GRANT' }, { status: 403 });
  if (previewProps && !operatorGrant) return NextResponse.json({ error: 'A signed NBA operator grant is required for this Preview scope.', code: 'INVALID_NBA_OPERATOR_GRANT' }, { status: 403 });
  if (nbaApproval && process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true') return NextResponse.json({ error: 'Paid full-slate NBA research is disabled on this server. No quotes were requested.', code: 'FULL_SLATE_DISABLED' }, { status: 403 });
  if (nbaApproval && !isPaidResearchRequestAuthorized(request)) return NextResponse.json({ error: 'Paid research authorization required.', code: 'PAID_RESEARCH_UNAUTHORIZED' }, { status: 403 });
  if (process.env.NODE_ENV === 'production' && (requestedSport === 'nba' || context?.sport === 'nba')
    && !savedResearchSigningConfigured()) {
    return NextResponse.json({ error: 'Saved research signing is not configured. No research was started.', code: 'RESEARCH_ACCESS_UNAVAILABLE' }, { status: 503 });
  }
  try {
    const discoveryIntent = nbaOperator && requestedSport === 'nba'
      ? interpretBettingIntent(query, storedNBA?.candidates ?? [], null, 'nba') : null;
    if (nbaOperator && !approval && requestedSport === 'nba' && crossSportScope(query).length === 0
      && !(storedNBA?.nbaV1Discovery?.snapshotOnly && !slateSearch)
      && !/\bNBA\s+V1\s+(?:HISTORY|(?:SYNTHETIC\s+)?RUN)\b/i.test(query)
      && discoveryIntent && ['PICKS', 'CLARIFY'].includes(discoveryIntent.action)
      && !discoveryIntent.explanationIntent && !discoveryIntent.comparisonIntent && !discoveryIntent.referenceIds.length) {
      const date = body.v1SlatePreparationDate
        ?? resolveDateFromText(query)?.resolvedDate ?? context?.date ?? todaySlateDate();
      if (body.v1SlatePreparationDate && date < todaySlateDate()) {
        return NextResponse.json({ error: 'The pinned NBA preparation date is no longer eligible for retry.',
          code: 'INVALID_NBA_SLATE_PREPARATION' }, { status: 400 });
      }
      const savedFollowup = Boolean(body.researchSessionId && (storedNBA?.nbaV1Publication || storedNBA?.nbaV1Discovery)
        && !body.v1SlatePreparationDate && !body.v1SlatePreparationId);
      const backgroundPreparation = slateSearch && !savedFollowup && date >= todaySlateDate() && process.env.VERCEL_ENV === 'preview'
        && process.env.NBA_V1_DURABLE_WORKER_SEARCH === 'true'
        && process.env.NBA_V1_HOSTED_SLATE_WORKER_ENABLED === 'true';
      if (slateSearch && !savedFollowup && date >= todaySlateDate()) {
        if (backgroundPreparation) await withV1ResearchReadConsistency(date, async () => undefined);
        else assertV1AcquisitionConsistencyProven();
      }
      const preparationScope = { schemaVersion: 2 as const, preparationId: body.v1SlatePreparationId ?? '', date, query, markets: slateMarkets,
        filter: context?.nbaResearchFilter ?? normalizeNBAResearchFilter(null),
        ...(context?.selectedGameIds !== undefined ? { selectedGameIds: context.selectedGameIds } : {}) };
      let existingPreparation = backgroundPreparation && body.v1SlatePreparationId
        ? await readV1FullSlatePreparationJob(body.v1SlatePreparationId) : null;
      if (existingPreparation && JSON.stringify(existingPreparation.scope) !== JSON.stringify(preparationScope)) {
        return NextResponse.json({ error: 'The preparation ID is bound to a different NBA search scope.',
          code: 'INVALID_NBA_SLATE_PREPARATION' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (backgroundPreparation) {
        const scope = { ...preparationScope, preparationId: body.v1SlatePreparationId ?? randomUUID() };
        existingPreparation = existingPreparation ?? await enqueueV1FullSlatePreparationJob(scope);
        if (existingPreparation.status === 'FAILED') {
          return NextResponse.json({ error: 'NBA preparation could not be completed. No quote request was made.',
            code: 'NBA_SLATE_PREPARATION_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
        }
        if (existingPreparation.status !== 'READY' && existingPreparation.status !== 'DISCOVERY_READY') {
          return NextResponse.json({ code: 'NBA_SLATE_PREPARATION_IN_PROGRESS', preparationId: scope.preparationId,
            v1SlatePreparationDate: date, status: existingPreparation.status },
          { status: 202, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } });
        }
      }
      const found = backgroundPreparation && existingPreparation
        ? await revalidateV1SavedDiscoveryCheckpoint(existingPreparation.scope.preparationId, discoveryScope(existingPreparation.scope))
        : await withCachedOddsOnly(() => discoverSavedNBAResearch(query, date,
          context?.nbaResearchFilter ?? normalizeNBAResearchFilter(null)));
      if (found?.status === 'PENDING_RECONCILIATION') {
        return NextResponse.json({ error: 'A prior NBA acquisition is awaiting reconciliation. No duplicate purchase was started.',
          code: 'NBA_ACQUISITION_RECONCILIATION_REQUIRED' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (found?.status === 'RECONCILIATION_FAILED') {
        return NextResponse.json({ error: 'A retained NBA acquisition could not be verified. Diagnostics were recorded; no duplicate purchase was started.',
          code: 'NBA_ACQUISITION_RECONCILIATION_FAILED' },
        { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (found?.status === 'QUOTE_REFRESH_REQUIRED') {
        return NextResponse.json({ reply: 'The available NBA quotes have expired. A separately approved refresh is required.',
          meta: { sport: 'nba', date, quoteRefreshRequired: true, researchComplete: false } },
        { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (slateSearch && !savedFollowup && found?.status !== 'CLARIFY' && date >= todaySlateDate()) {
        if (!isNBAFullSlateMarketScope(slateMarkets)) {
          return NextResponse.json({ error: 'The requested slate is outside the supported NBA market scope. No quote request was made.',
            code: 'NBA_SLATE_SCOPE_UNSUPPORTED' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
        }
        try {
          const preparationId = existingPreparation?.scope.preparationId ?? body.v1SlatePreparationId ?? randomUUID();
          let plan: Awaited<ReturnType<typeof recoverV1FullSlatePreparation>>;
          if (backgroundPreparation) {
            const scope = { ...preparationScope, preparationId };
            const job = existingPreparation ?? await enqueueV1FullSlatePreparationJob(scope);
            if (job.status === 'FAILED') {
              return NextResponse.json({ error: 'NBA preparation could not be completed. No quote request was made.',
                code: 'NBA_SLATE_PREPARATION_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
            }
            if (job.status !== 'READY') {
              return NextResponse.json({ code: 'NBA_SLATE_PREPARATION_IN_PROGRESS', preparationId,
                v1SlatePreparationDate: date, status: job.status },
              { status: 202, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } });
            }
            const ready = existingPreparation ?? await readV1FullSlatePreparationJob(preparationId);
            if (!ready || !('plan' in ready) || !ready.plan) throw new Error('V1_PREPARATION_WORKER_INVALID');
            plan = ready.plan;
          } else {
            plan = await recoverV1FullSlatePreparation(preparationId, { date, query, markets: slateMarkets,
              ...(context?.selectedGameIds !== undefined ? { selectedGameIds: context.selectedGameIds } : {}) });
          }
          if (!plan.executionId || !plan.planToken || !plan.markets || plan.estimatedCredits === undefined || plan.estimatedRequests === undefined
            || plan.failures.length || !plan.accountingReady || !plan.budget
            || 'excludedGames' in plan && Boolean(plan.excludedGames?.length)
              && (process.env.NBA_V1_DURABLE_WORKER_SEARCH !== 'true' || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true')
            || plan.estimatedCredits > plan.budget.dailyAvailable || plan.estimatedCredits > plan.budget.monthlyAvailable
            || plan.budget.providerAvailable == null || plan.estimatedCredits > plan.budget.providerAvailable
            || plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP
            || plan.estimatedCredits > getNBAFullSlateApprovalCreditCap()
            || process.env.VERCEL_ENV === 'production'
            || plan.estimatedCredits > 0 && process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true') {
            const reasons = [
              ...plan.failures.map(failure => `${failure.gameId}: ${failure.error}`),
              ...(plan.accountingReady === false ? ['Shared accounting is not ready'] : []),
              ...(plan.budget && plan.estimatedCredits !== undefined && plan.estimatedCredits > plan.budget.dailyAvailable
                ? [`Estimate exceeds the ${plan.budget.dailyAvailable}-credit daily allowance`] : []),
              ...(plan.estimatedCredits !== undefined && plan.estimatedCredits > getNBAFullSlateApprovalCreditCap()
                ? ['Estimate exceeds the authorized full-slate ceiling'] : []),
              ...(plan.estimatedCredits !== undefined && plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP
                ? [`Estimate exceeds the ${NBA_FULL_SLATE_BATCH_CREDIT_CAP}-credit per-plan cap`] : []),
              ...(process.env.VERCEL_ENV === 'production' ? ['Production paid research is disabled'] : []),
              ...(plan.estimatedCredits && process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true' ? ['Paid research is disabled'] : []),
            ];
            return NextResponse.json({ error: `The complete NBA scope could not be prepared. No quote request was made.${reasons.length ? ` ${reasons.join('; ')}.` : ''}`,
              code: 'NBA_SLATE_PREPARATION_INCOMPLETE', failures: plan.failures, estimatedCredits: plan.estimatedCredits,
              estimatedRequests: plan.estimatedRequests, budget: plan.budget,
              estimateCoversRequestedScope: plan.estimateCoversRequestedScope ?? false },
            { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
          }
          return NextResponse.json({ v1SlatePlan: { ...plan, regions: [...NBA_OPERATOR_GRANT_REGIONS],
            requestedGameIds: 'requestedGameIds' in plan && plan.requestedGameIds
              ? plan.requestedGameIds : plan.selectedGameIds ?? plan.games.map(game => game.gameId),
            selectedGameIds: plan.games.map(game => game.gameId) } },
          { headers: { 'Cache-Control': 'private, no-store' } });
        } catch (error) {
          if (error instanceof PreparationEventNotListedError) {
            const retryAfter = Number.isFinite(error.retryAfterSeconds)
              ? Math.max(1, Math.min(300, Math.floor(error.retryAfterSeconds))) : 300;
            return NextResponse.json({ error: 'A scheduled NBA game is not yet listed by the verified provider. Retry this exact preparation after the indicated delay.',
              code: error.code, preparationId: error.executionId, v1SlatePreparationDate: date,
              retryAfterSeconds: retryAfter },
            { status: 503, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': String(retryAfter) } });
          }
          if (body.v1SlatePreparationId && error instanceof Error
            && error.message === 'V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED') {
            return NextResponse.json({ error: 'The preparation ID is bound to a different NBA date or search scope.',
              code: 'INVALID_NBA_SLATE_PREPARATION' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
          }
          console.error('[nba] slate preparation failed', getResearchFailureDiagnostic(error),
            error instanceof Error && /^(?:V1|NBA)_[A-Z0-9_]{1,90}$/.test(error.message) ? error.message : 'UNCLASSIFIED',
            error instanceof Error ? error.name : typeof error);
          return NextResponse.json({ error: 'NBA slate preparation failed. No quote request was made.',
            code: 'NBA_SLATE_PREPARATION_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
        }
      }
      if (found && (found.status === 'CLARIFY' || found.status === 'NO_MATCH')) {
        return NextResponse.json({ reply: found.status === 'CLARIFY' ? found.message
          : `No completed saved NBA research matches that scope on ${date}. No new research or purchase was started.`,
          results: [], closestMisses: [], toolTrace: [], researchSessionId: null,
          meta: { sport: 'nba', date, status: 'NO_CANDIDATES', researchComplete: false,
            savedDiscoveryStatus: found.status } },
        { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (found?.status === 'CURRENT') {
        const snapshotOnly = found.session.nbaV1Discovery?.snapshotOnly === true;
        if (snapshotOnly && process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') {
          throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
        }
        const sort = /best\s+value|highest\s+ev/i.test(query) ? 'BEST_VALUE'
          : /most\s+likely|safest|highest\s+probability/i.test(query) ? 'MOST_LIKELY' : 'BEST';
        const snapshot = snapshotOnly
          ? await buildV1SnapshotDelivery(found.session, sort, found.intent.linePreference === 'LOW_THRESHOLD') : null;
        const presentation = snapshot?.presentation
          ?? buildNBAResearchPresentation(found.session, query, [], Date.now(), undefined, { summarizeRankings: false });
        const coverage = found.session.toolMeta.nbaGameCoverage ?? [];
        const incomplete = coverage.filter(game => game.state !== 'RESEARCHED');
        const coverageNote = incomplete.length ? ` Incomplete slate coverage: ${incomplete.map(game => game.reason).join(' ')}` : '';
        const result = compactNBAResearchDelivery({ reply: `Current, durably published NBA research for ${date} covers ${found.games} game${found.games === 1 ? '' : 's'}. Estimates remain unvalidated and are not betting recommendations. Complete game and market coverage has not been verified.${coverageNote}`,
          results: [], closestMisses: [], toolTrace: [], researchSessionId: found.id, nbaPresentation: presentation,
          nbaV1Publication: found.session.nbaV1Publication,
          meta: { sport: 'nba', date, status: 'SUCCESS', researchComplete: false, partialCoverage: true,
            v1Delivery: 'CURRENT_DURABLE_RESEARCH', candidatesFound: found.candidates,
            ...(snapshot ? { rankingSource: 'VERIFIED_RANKING_SNAPSHOT', snapshotExclusions: snapshot.exclusions.length,
              quoteRefreshRequired: snapshot.quoteRefreshRequired, nbaMarketCoverage: snapshot.marketCoverage } : {}),
            gamesFound: found.games, gamesScheduled: found.session.toolMeta.gamesScheduled, nbaGameCoverage: coverage,
            requestedCount: found.intent.countRequested ? Math.min(found.intent.requestedCount, 25) : 25,
            lowThreshold: found.intent.linePreference === 'LOW_THRESHOLD' } });
        if (snapshot) await snapshot.verifyCurrent();
        return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (found?.status === 'FOUND') {
        return NextResponse.json({ reply: `Saved NBA research for ${date} covers ${found.games} game${found.games === 1 ? '' : 's'}. Prices are expired and model estimates are unvalidated; these are not current recommendations.`,
          results: [], closestMisses: [], toolTrace: [], researchSessionId: found.id,
          meta: { sport: 'nba', date, status: 'SUCCESS', researchComplete: false, partialCoverage: true,
            v1Delivery: 'SAVED_HISTORICAL_RESEARCH', candidatesFound: found.candidates, gamesFound: found.games,
            historicalSort: found.intent.rankingIntent, lowThreshold: found.intent.linePreference === 'LOW_THRESHOLD',
            requestedCount: found.intent.countRequested ? Math.min(found.intent.requestedCount, 25) : 25 } },
        { headers: { 'Cache-Control': 'private, no-store' } });
      }
    }
    // The client only persists/resends a small session ID; the full research session lives server-side.
    const runnerApproval = approval ? { ...approval,
      operatorGrantGames: operatorGrant?.games,
      operatorGrantEventId: operatorGrant?.games ? undefined : operatorGrant?.eventId,
      operatorGrantRefreshMarkets: operatorGrant?.games ? undefined : operatorGrant?.refreshMarkets } : approval;
    const result = await withPaidResearchAuthorization(request, () => (nbaApproval
      ? previewProps && operatorGrant?.purpose === 'nba-one-run'
        ? withPreviewNBAPropsAuthority(operatorGrant, () => runAgentTurn(messages, body.researchSessionId ?? null, runnerApproval, context))
        : runAgentTurn(messages, body.researchSessionId ?? null, runnerApproval, context)
      : withCachedOddsOnly(() => runAgentTurn(messages, body.researchSessionId ?? null, null, context))));
    if (['preview', 'production'].includes(process.env.VERCEL_ENV ?? '') && result.meta?.sport === 'nba'
      && result.nbaPresentation?.picks.some(pick => pick.provisionalModel != null)) {
      const verified = result.verifyNBASnapshot
        ? await result.verifyNBASnapshot().then(() => true).catch(() => false)
        : result.nbaV1Publication ? await verifyV1WebsitePublicationReference(result.nbaV1Publication).catch(() => false) : false;
      if (!verified) throw new NBAHostedV1CaptureRequiredError();
    }
    const clientResult = await withResearchStage('response-serialization', () => {
      const response = toClientResult(result);
      if (process.env.VERCEL_ENV === 'preview' && response.meta?.sport === 'nba' && !previewProps
        && !response.nbaV1Publication && !result.verifyNBASnapshot) {
        response.results = [];
        response.closestMisses = [];
        response.modeledGames = [];
        response.nbaV2Diagnostics = undefined;
        if (response.nbaPresentation) response.nbaPresentation = previewQuoteOnlyPresentation(response.nbaPresentation);
      }
      return compactNBAResearchDelivery(response);
    });
    let ledgerReceipt: string | null = null;
    if (clientResult.meta?.sport === 'nfl' && clientResult.results.length) {
      try {
        const intent = interpretBettingIntent(query, clientResult.results as never[], null, 'nfl');
        ledgerReceipt = await issueNFLPresentationReceipt({ results: clientResult.results, meta: clientResult.meta,
          researchSessionId: clientResult.researchSessionId, rankingIntent: intent.rankingIntent });
      } catch {
        console.error('[nfl-ledger] presentation receipt unavailable');
      }
    }
    if (result.verifyNBASnapshot) await result.verifyNBASnapshot();
    const response = await withResearchStage('response-serialization', () => NextResponse.json({ ...clientResult, ledgerReceipt }));
    if (process.env.NODE_ENV === 'production' && clientResult.meta?.sport === 'nba'
      && clientResult.researchSessionId && typeof clientResult.meta.date === 'string') {
      response.headers.append('Set-Cookie', savedResearchReadCookie(clientResult.researchSessionId, clientResult.meta.date));
      response.headers.set('Cache-Control', 'private, no-store');
    }
    const meta = clientResult.meta;
    const ledger = meta?.nflLedger as { failedGames?: unknown } | undefined;
    const partialCoverage = meta?.partialCoverage === true || (outcomeCount(ledger?.failedGames) ?? 0) > 0;
    const status = typeof meta?.status === 'string' && OUTCOME_STATUSES.includes(meta.status as ResearchOutcomeStatus)
      ? meta.status : partialCoverage ? 'PARTIAL'
        : meta?.researchComplete === true || clientResult.results.length > 0 ? 'SUCCESS' : 'RESEARCH_INCOMPLETE';
    await recordOutcome({ sport: outcomeSport(meta?.sport) ?? requestedSport, status,
      researchComplete: meta?.researchComplete === true, partialCoverage,
      resultsCount: clientResult.results.length, gamesFound: outcomeCount(meta?.gamesFound),
      gamesScheduled: outcomeCount(meta?.gamesScheduled), durationMs: Date.now() - startedAt });
    return response;
  } catch (error) {
    if (error instanceof Error && ['NBA_ACQUISITION_RECONCILIATION_REQUIRED',
      'NBA_ACQUISITION_RECONCILIATION_FAILED', 'V1_SAVED_DISCOVERY_CHANGED',
      'V1_SAVED_DISCOVERY_CHECKPOINT_INVALID', 'V1_PREPARATION_WORKER_INVALID',
      'V1_ACQUISITION_CONSISTENCY_UNPROVEN'].includes(error.message)) {
      return NextResponse.json({ error: 'NBA saved research could not be safely revalidated. No quote request was made.',
        code: error.message }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (error instanceof Error && error.message === 'V1_RECOVERY_BUSY') {
      await recordOutcome({ sport: requestedSport, status: 'UNAVAILABLE', researchComplete: false,
        partialCoverage: true, resultsCount: 0, durationMs: Date.now() - startedAt });
      return NextResponse.json({ error: 'Retained NBA research is being recovered by another request. Completed checkpoints are preserved; no new purchase was started.',
        code: 'NBA_RESEARCH_RECOVERY_IN_PROGRESS' },
      { status: 503, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '2' } });
    }
    if (error instanceof NBAHostedV1CaptureRequiredError) {
      await recordOutcome({ sport: requestedSport, status: 'UNAVAILABLE', researchComplete: false,
        partialCoverage: false, resultsCount: 0, durationMs: Date.now() - startedAt });
      return NextResponse.json({ error: 'NBA V1 research is unavailable until durable capture is configured.',
        code: error.code }, { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
    }
    if (error instanceof NBAScheduleUnavailableError) {
      await recordOutcome({ sport: requestedSport, status: 'PROVIDER_ERROR', researchComplete: false,
        partialCoverage: false, resultsCount: 0, durationMs: Date.now() - startedAt });
      return NextResponse.json({ error: error.message, code: 'NBA_SCHEDULE_UNAVAILABLE' }, { status: 503 });
    }
    if (error instanceof NBAResearchApprovalError) {
      await recordOutcome({ sport: requestedSport, status: 'UNAVAILABLE', researchComplete: false,
        partialCoverage: false, resultsCount: 0, durationMs: Date.now() - startedAt });
      return NextResponse.json({ error: error.message, code: error.code },
        { status: error.code === 'RESEARCH_PLAN_ALREADY_USED' ? 409 : 503 });
    }
    const diagnostic = getResearchFailureDiagnostic(error);
    if (process.env.NODE_ENV !== 'production' && process.env.NBA_V1_SYNTHETIC_PREVIEW === 'true') {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      const code = cause instanceof Error && /^[A-Z0-9_:]+$/.test(cause.message) ? cause.message : 'SYNTHETIC_UNKNOWN';
      return NextResponse.json({ error: code, code: 'SYNTHETIC_FIXTURE_FAILED' }, { status: 503 });
    }
    const storageUnavailable = diagnostic.stage === 'session-save' || diagnostic.stage === 'session-read'
      || diagnostic.stage === 'nba-receipt-read' || diagnostic.category === 'STORAGE';
    await recordOutcome({ sport: requestedSport, status: error instanceof AIUnavailableError || storageUnavailable ? 'UNAVAILABLE' : 'PROVIDER_ERROR',
      researchComplete: false, partialCoverage: false, resultsCount: 0, durationMs: Date.now() - startedAt });
    if (error instanceof AIUnavailableError) {
      return NextResponse.json({ error: 'The research agent is currently unavailable.', code: 'AI_UNAVAILABLE' }, { status: 503 });
    }
    const code = safeResearchFailureCode(error);
    console.error('[ai] agent turn failed', { ...diagnostic, ...(code ? { code } : {}) });
    if (storageUnavailable) {
      const message = diagnostic.stage === 'session-save'
        ? 'Research was evaluated, but saved research storage is temporarily unavailable. No new request was started automatically.'
        : 'Saved research is temporarily unavailable.';
      return NextResponse.json({ error: message, code: 'RESEARCH_STORAGE_UNAVAILABLE' }, { status: 503 });
    }
    return NextResponse.json({ error: 'The research agent failed to complete this request.', code: 'PROVIDER_ERROR' }, { status: 500 });
  }
}

