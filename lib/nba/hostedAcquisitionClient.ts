import { NBA_FULL_SLATE_MARKETS } from './fullSlateScope';
import { authenticateNBAOperator, readNBAOneOffTestAuthorization } from './operatorPasskeyClient';

type Plan = {
  executionId: string; date: string; planToken: string; expiresAt: number;
  estimatedCredits: number; estimatedRequests: number; regions: string[];
  markets: string[]; selectedGameIds: string[];
  games: Array<{ gameId: string; eventId: string; refreshMarkets: string[]; matchup?: string; commenceTime?: string }>;
  [key: string]: unknown;
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const incompleteWorkerFailure = 'V1_SLATE_WORKER_INCOMPLETE';
const clevelandExecutionId = 'b4ad17a5-2262-4c5b-a2eb-b1430b5b5b66';
const clevelandRunId = '55834e75-0947-41a7-9535-c54cd0a944cc';
const clevelandGameId = '401910208';
const clevelandEventId = 'c8af0d9a043ca46ba977a5446546b950';
const safePreparationFailureCodePattern =
  /^(?:PREPARATION|V1_SLATE|COORDINATOR_BRIDGE)_[A-Z0-9_]{1,80}$/;
const preparationFailureDescriptions: Record<string, string> = {
  PREPARATION_EVENT_NOT_LISTED: 'The selected game is not listed by the sportsbook yet',
  PREPARATION_MAPPING_UNAVAILABLE: 'A current sportsbook event could not be verified for the selected game',
  PREPARATION_STORAGE_INVALID: 'Protected Preview storage failed validation',
  PREPARATION_INCOMPLETE: 'The prepared research scope failed integrity validation',
  PREPARATION_RECHECK_FAILED: 'The game, authority or credit state changed during final checks',
  V1_SLATE_EXECUTION_PREPARATION_EXPIRED: 'The saved preparation expired before it could be recovered',
  V1_SLATE_EXECUTION_BUSY: 'A matching preparation is already in progress',
  V1_SLATE_EXECUTION_AUTHORITY_UNAVAILABLE: 'The acquisition authority could not be verified',
  V1_SLATE_EXECUTION_BALANCE_UNAVAILABLE: 'The provider balance could not be verified',
  V1_SLATE_DISCOVERY_UNCERTAIN: 'Provider discovery could not be confirmed',
  COORDINATOR_BRIDGE_CONFIG_INVALID: 'The secure coordinator configuration failed validation',
  COORDINATOR_BRIDGE_REQUEST_INVALID: 'The coordinator rejected the secure handoff',
  COORDINATOR_BRIDGE_REPLAY: 'The secure handoff was already used or expired',
  COORDINATOR_BRIDGE_RESPONSE_INVALID: 'The coordinator response failed integrity validation',
  COORDINATOR_BRIDGE_UNAVAILABLE: 'The protected coordinator could not complete the request',
};

async function throwPreparationFailure(response: Response): Promise<never> {
  const text = await response.text();
  let code: unknown;
  if (text.length <= 4096) {
    try {
      const payload: unknown = JSON.parse(text);
      if (object(payload)) code = payload.code;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  if (typeof code !== 'string' || !safePreparationFailureCodePattern.test(code) || code === 'PREPARATION_UNAVAILABLE') {
    throw new Error('Game preparation is unavailable. No quote request was made.');
  }
  const description = preparationFailureDescriptions[code] ?? `Game preparation failed (${code})`;
  throw new Error(`${description} (${code}). No quote request was made.`);
}

function reconciliationScope(value: unknown, executionId: string): {
  gameId: string; date: string; runId: string; eventId: string; historicalDelivery: boolean;
} | null {
  if (!object(value) || value.executionId !== executionId || value.status !== 'FAILED'
    || value.error !== incompleteWorkerFailure || !object(value.failures)
    || !object(value.progress) || typeof value.progress.date !== 'string'
    || !/^\d{4}-\d{2}-\d{2}$/.test(value.progress.date) || !Array.isArray(value.progress.games)
    || value.progress.games.length !== 1 || !Array.isArray(value.progress.failures)
    || value.progress.failures.length !== 0) return null;
  const game = value.progress.games[0];
  if (!object(game) || value.progress.complete !== false || Object.keys(value.failures).length !== 1) return null;
  if (executionId === clevelandExecutionId && game.gameId === clevelandGameId
    && value.progress.date === '2026-12-28' && game.state === 'RECONCILIATION_REQUIRED'
    && value.failures[game.gameId] === 'V1_HOSTED_ACQUISITION_FAILED:RECEIPT') {
    return { gameId: game.gameId, date: value.progress.date, runId: clevelandRunId,
      eventId: clevelandEventId, historicalDelivery: true };
  }
  return null;
}

function completedHistoricalDelivery(value: unknown, runId: string, date: string): string | null {
  if (!object(value) || value.status !== 'SAVED_HISTORICAL_RESEARCH' || value.runId !== runId
    || value.date !== date || typeof value.researchSessionId !== 'string' || !uuid.test(value.researchSessionId)
    || typeof value.researchAccess !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value.researchAccess)
    || !Number.isSafeInteger(value.candidates) || (value.candidates as number) < 1
    || value.historical !== true || value.fresh !== false || value.validatedRecommendations !== 0
    || value.paidRequestsMade !== false || value.noRetry !== true) return null;
  return value.researchSessionId;
}

export async function acknowledgeFailedHostedAcquisition(executionId: string,
  transport: typeof fetch = fetch): Promise<{ gameId: string; date: string; runId: string; researchSessionId: string | null }> {
  if (!uuid.test(executionId)) {
    throw new Error('The failed acquisition scope is invalid. Tracking remains in place.');
  }
  if (executionId !== clevelandExecutionId) {
    const query = new URLSearchParams({ acknowledgement: executionId });
    const verified = await transport(`/api/nba/research/manual-run?${query}`, {
      credentials: 'same-origin', cache: 'no-store',
    });
    if (!verified.ok) throw new Error('The failed acquisition could not be verified. Tracking remains in place.');
    let result: unknown;
    try { result = await verified.json(); }
    catch { throw new Error('The failed acquisition could not be verified. Tracking remains in place.'); }
    if (!object(result) || result.status !== 'RECONCILED_FAILURE' || result.executionId !== executionId
      || typeof result.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(result.date)
      || typeof result.gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(result.gameId)
      || typeof result.runId !== 'string' || !uuid.test(result.runId)
      || typeof result.eventId !== 'string' || !/^[a-f0-9]{32}$/.test(result.eventId)
      || typeof result.cost !== 'number' || !Number.isSafeInteger(result.cost) || result.cost < 0
      || typeof result.failure !== 'string' || !/^[A-Z0-9_:]{1,100}$/.test(result.failure)
      || result.ledgerSettlementVerified !== true || result.researchSessionId !== null
      || result.paidRequestsMade !== false || result.noRetry !== true) {
      throw new Error('The receipt or accounting settlement does not match this failure. Tracking remains in place.');
    }
    return { gameId: result.gameId, date: result.date, runId: result.runId, researchSessionId: null };
  }
  const readStatus = async () => {
    const response = await transport(`/api/nba/research/hosted-acquisition?executionId=${encodeURIComponent(executionId)}`,
      { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('The failed acquisition status is unavailable. Tracking remains in place.');
    let value: unknown;
    try { value = await response.json(); }
    catch { throw new Error('The failed acquisition status could not be verified. Tracking remains in place.'); }
    const scope = reconciliationScope(value, executionId);
    if (!scope) throw new Error('This acquisition is not eligible for acknowledgement. Tracking remains in place.');
    return scope;
  };

  const scope = await readStatus();
  const { gameId, date, runId: expectedRunId, eventId: expectedEventId } = scope;
  const recoveryQuery = new URLSearchParams({ 'execution-recovery': executionId, date });
  const recoveryResponse = await transport(`/api/nba/research/manual-run?${recoveryQuery}`, {
    credentials: 'same-origin', cache: 'no-store',
  });
  if (!recoveryResponse.ok) throw new Error('The settled run mapping is unavailable. Tracking remains in place.');
  let recovery: unknown;
  try { recovery = await recoveryResponse.json(); }
  catch { throw new Error('The settled run mapping could not be verified. Tracking remains in place.'); }
  if (!object(recovery) || recovery.executionId !== executionId || recovery.date !== date
    || recovery.paidRequestsMade !== false || !Array.isArray(recovery.runs) || recovery.runs.length !== 1
    || !object(recovery.runs[0]) || recovery.runs[0].gameId !== gameId
    || recovery.runs[0].runId !== expectedRunId || recovery.runs[0].eventId !== expectedEventId) {
    throw new Error('The settled run does not match this failed game. Tracking remains in place.');
  }
  const runId = recovery.runs[0].runId;
  const archiveQuery = new URLSearchParams({ 'archived-progress': runId, date });
  const archiveResponse = await transport(`/api/nba/research/manual-run?${archiveQuery}`, {
    credentials: 'same-origin', cache: 'no-store',
  });
  if (!archiveResponse.ok) throw new Error('The retained receipt and archive could not be verified. Tracking remains in place.');
  let archive: unknown;
  try { archive = await archiveResponse.json(); }
  catch { throw new Error('The retained archive could not be verified. Tracking remains in place.'); }
  if (!object(archive) || archive.status !== 'COMPLETE' || archive.runId !== runId || archive.date !== date
    || archive.historical !== true || archive.fresh !== false || archive.paidRequestsMade !== false
    || !Number.isSafeInteger(archive.totalPlayers) || (archive.totalPlayers as number) < 1
    || archive.completedPlayers !== archive.totalPlayers || !Number.isSafeInteger(archive.candidates)
    || (archive.candidates as number) < 1) {
    throw new Error('The retained archive is incomplete or mismatched. Tracking remains in place.');
  }
  const deliveryResponse = await transport('/api/nba/research/manual-run', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'deliver-completed', runId, date }), credentials: 'same-origin', cache: 'no-store',
  });
  if (!deliveryResponse.ok) throw new Error('Completed historical research is not verified. Tracking remains in place.');
  let delivery: unknown;
  try { delivery = await deliveryResponse.json(); }
  catch { throw new Error('Completed historical research could not be verified. Tracking remains in place.'); }
  const researchSessionId = completedHistoricalDelivery(delivery, runId, date);
  if (!researchSessionId) throw new Error('Completed historical research does not match this run. Tracking remains in place.');
  const finalScope = await readStatus();
  if (finalScope.gameId !== gameId || finalScope.date !== date) {
    throw new Error('The failed acquisition changed during acknowledgement. Tracking remains in place.');
  }
  return { gameId, date, runId, researchSessionId };
}

export async function prepareHostedNBAPricing(date: string, gameId: string, executionId: string,
  transport: typeof fetch = fetch): Promise<Plan> {
  if (!uuid.test(executionId) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)) {
    throw new Error('Invalid game selection. No quote request was made.');
  }
  let response: Response;
  try {
    response = await transport('/api/nba/research/preparation', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date, gameId, executionId }),
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(320_000) });
  } catch { throw new Error('Game preparation is unavailable. No quote request was made.'); }
  if (!response.ok) await throwPreparationFailure(response);
  const plan: unknown = await response.json();
  if (!object(plan) || plan.status !== 'PREPARED' || plan.executionId !== executionId || plan.date !== date
    || typeof plan.planToken !== 'string' || !/^[a-f0-9]{64}$/.test(plan.planToken)
    || typeof plan.expiresAt !== 'number' || !Number.isSafeInteger(plan.expiresAt) || plan.expiresAt <= Date.now()
    || !Number.isSafeInteger(plan.estimatedCredits) || typeof plan.estimatedCredits !== 'number'
    || plan.estimatedCredits < 0 || plan.estimatedCredits > 30
    || !Number.isSafeInteger(plan.estimatedRequests) || (plan.estimatedRequests !== 0 && plan.estimatedRequests !== 1)
    || JSON.stringify(plan.regions) !== '["us","us2"]'
    || !Array.isArray(plan.markets) || plan.markets.length !== NBA_FULL_SLATE_MARKETS.length
    || new Set(plan.markets).size !== NBA_FULL_SLATE_MARKETS.length
    || plan.markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly unknown[]).includes(market))
    || JSON.stringify(plan.selectedGameIds) !== JSON.stringify([gameId])
    || !Array.isArray(plan.games) || plan.games.length !== 1 || !object(plan.games[0])
    || plan.games[0].gameId !== gameId || typeof plan.games[0].eventId !== 'string'
    || !/^[a-f0-9]{32}$/.test(plan.games[0].eventId) || !Array.isArray(plan.games[0].refreshMarkets)
    || new Set(plan.games[0].refreshMarkets).size !== plan.games[0].refreshMarkets.length
    || plan.games[0].refreshMarkets.some((market: unknown) => !(NBA_FULL_SLATE_MARKETS as readonly unknown[]).includes(market))
    || plan.estimatedCredits !== plan.games[0].refreshMarkets.length * 2
    || plan.estimatedRequests !== (plan.estimatedCredits > 0 ? 1 : 0)
    || plan.paidRequests !== 0 || plan.executionStarted !== false || plan.grantIssued !== false) {
    throw new Error('The prepared request did not match the selected game. No quote request was made.');
  }
  return plan as Plan;
}

export const NBA_HOSTED_REVIEW_WINDOW_MS = 60 * 60_000;

export async function refreshHostedNBAPricingForReview(plan: Plan, reviewExpiresAt: number,
  transport: typeof fetch = fetch): Promise<{ plan: Plan; changed: boolean }> {
  if (!Number.isSafeInteger(reviewExpiresAt) || Date.now() >= reviewExpiresAt) {
    throw new Error('The review window expired. Prepare the request again. No quote request was made.');
  }
  const refreshed = await prepareHostedNBAPricing(plan.date, plan.games[0].gameId, crypto.randomUUID(), transport);
  if (Date.now() >= reviewExpiresAt) {
    throw new Error('The review window expired. Prepare the request again. No quote request was made.');
  }
  const sorted = (values: string[]) => JSON.stringify([...values].sort());
  const originalGame = plan.games[0];
  const refreshedGame = refreshed.games[0];
  const changed = refreshed.date !== plan.date || refreshed.estimatedCredits !== plan.estimatedCredits
    || refreshed.estimatedRequests !== plan.estimatedRequests || refreshed.planToken !== plan.planToken
    || sorted(refreshed.regions) !== sorted(plan.regions)
    || sorted(refreshed.markets) !== sorted(plan.markets)
    || refreshedGame.gameId !== originalGame.gameId || refreshedGame.eventId !== originalGame.eventId
    || refreshedGame.matchup !== originalGame.matchup || refreshedGame.commenceTime !== originalGame.commenceTime
    || sorted(refreshedGame.refreshMarkets) !== sorted(originalGame.refreshMarkets);
  return { plan: refreshed, changed };
}

export async function authorizeAndQueueHostedNBAPricing(plan: Plan, remember: (executionId: string) => void, forget: () => void,
  transport: typeof fetch = fetch): Promise<void> {
  if (plan.estimatedCredits === 0) throw new Error('No new quote request is needed for this plan.');
  const authorization = await readNBAOneOffTestAuthorization(transport);
  if (!authorization || authorization.expiresAt <= Date.now()) {
    throw new Error('Approve a one-off passkey budget before requesting prices. No quote request was made.');
  }
  const grant = await authenticateNBAOperator({ ...plan, authorizationWorkflow: 'v1-hosted-test',
    testAuthorizationId: authorization.id }, transport);
  if (!grant || Date.now() >= plan.expiresAt) throw new Error('Approval or preparation expired. No quote request was made.');
  remember(plan.executionId);
  const uncertain = 'The queue outcome is not confirmed. Check saved acquisition status before trying again.';
  let response: Response;
  try {
    response = await transport('/api/nba/research/hosted-acquisition', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-deepside-nba-operator-grant': grant },
      body: JSON.stringify({ date: plan.date, gameId: plan.games[0].gameId, executionId: plan.executionId }),
      credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30_000) });
  } catch { throw new Error(uncertain); }
  let result: unknown;
  try { result = await response.json(); } catch { throw new Error(uncertain); }
  if ([400, 403].includes(response.status) && object(result) && typeof result.code === 'string'
    && ['PREVIEW_ONLY', 'OPERATOR_REQUIRED', 'INVALID_REQUEST', 'EXACT_PASSKEY_GRANT_REQUIRED',
      'TEST_AUTHORIZATION_MISMATCH', 'PLAN_SCOPE_MISMATCH'].includes(result.code)) {
    forget();
    throw new Error('The request was rejected before queueing. No quote request was made.');
  }
  if (response.status !== 202) throw new Error(uncertain);
  if (!object(result) || result.executionId !== plan.executionId || result.status !== 'QUEUED') {
    throw new Error(uncertain);
  }
}
