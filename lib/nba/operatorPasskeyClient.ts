import { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function readNBAOperatorSessionStatus(transport: typeof fetch = fetch, signal?: AbortSignal): Promise<boolean> {
  const response = await transport('/api/nba/operator-session', { cache: 'no-store', credentials: 'same-origin', signal });
  if (response.status !== 401 && !response.ok) throw new Error('Operator session status is unavailable.');
  let result: unknown;
  try { result = await response.json(); } catch { throw new Error('Operator session status is unavailable.'); }
  if (response.status === 401 && object(result) && result.authorized === false) return false;
  if (response.ok && object(result) && result.authorized === true) return true;
  throw new Error('Operator session status is unavailable.');
}

async function post(body: unknown, transport: typeof fetch = fetch, signal?: AbortSignal): Promise<unknown> {
  const response = await transport('/api/nba/operator-passkey', { method: 'POST', credentials: 'same-origin',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal });
  if (!response.ok) throw new Error('Passkey verification failed. No paid request was made.');
  return response.json();
}

function registrationOptions(value: unknown): value is PublicKeyCredentialCreationOptionsJSON {
  return object(value) && typeof value.challenge === 'string' && object(value.rp) && object(value.user)
    && Array.isArray(value.pubKeyCredParams);
}

function authenticationOptions(value: unknown): value is PublicKeyCredentialRequestOptionsJSON {
  return object(value) && typeof value.challenge === 'string' && typeof value.rpId === 'string';
}

export async function beginPasskeyEnrollment() {
  const result = await post({ action: 'enroll-begin' });
  if (!object(result) || typeof result.code !== 'string' || !/^[a-f0-9]{64}$/.test(result.code)
    || !registrationOptions(result.options)) throw new Error('Passkey enrollment could not be verified.');
  return { code: result.code, options: result.options };
}

export async function finishPasskeyEnrollment(code: string, options: PublicKeyCredentialCreationOptionsJSON) {
  const response = await startRegistration({ optionsJSON: options });
  const result = await post({ action: 'enroll-finish', code, response });
  if (!object(result) || result.enrolled !== true) throw new Error('Passkey enrollment was not confirmed.');
}

export async function authenticateNBAOperator(plan: unknown | null, transport: typeof fetch = fetch,
  signal?: AbortSignal): Promise<string | null> {
  signal?.throwIfAborted();
  const begin = await post({ action: 'authenticate-begin', plan }, transport, signal);
  if (!object(begin) || typeof begin.requestId !== 'string' || !/^[a-f0-9]{64}$/.test(begin.requestId)
    || !authenticationOptions(begin.options)) throw new Error('Passkey challenge could not be verified.');
  if (plan !== null) {
    const summary = begin.summary;
    if (!object(summary) || typeof summary.date !== 'string' || typeof summary.matchup !== 'string'
      || typeof summary.commenceTime !== 'string' || typeof summary.planToken !== 'string'
      || !Array.isArray(summary.markets) || summary.markets.some(market => typeof market !== 'string')
      || !Array.isArray(summary.regions) || summary.regions.some(region => typeof region !== 'string')
      || !Array.isArray(summary.games) || summary.games.some(game => !object(game)
        || typeof game.gameId !== 'string' || typeof game.eventId !== 'string' || !Array.isArray(game.refreshMarkets)
        || game.refreshMarkets.some((market: unknown) => typeof market !== 'string'))
      || !Number.isSafeInteger(summary.maxCredits) || !Number.isSafeInteger(summary.maxRequests)) {
      throw new Error('Paid request scope could not be verified.');
    }
    const games = summary.games.map(game => `${game.gameId} / ${game.eventId}: ${game.refreshMarkets.join(', ')}`).join('\n');
    const testAuthorization = summary.testAuthorization;
    if (testAuthorization !== undefined && (!object(testAuthorization)
      || typeof testAuthorization.id !== 'string' || !/^[0-9a-f-]{36}$/.test(testAuthorization.id)
      || !Number.isSafeInteger(testAuthorization.maxCredits) || !Number.isSafeInteger(testAuthorization.maxRequests)
      || !Number.isSafeInteger(testAuthorization.expiresAt)
      || (testAuthorization.expiresAt as number) <= Date.now())) throw new Error('Cumulative test authorization could not be verified.');
    const rawUsage = summary.testAuthorizationUsage;
    if (testAuthorization !== undefined && (!object(rawUsage)
      || !Number.isSafeInteger(rawUsage.spentCredits) || !Number.isSafeInteger(rawUsage.pendingCredits)
      || !Number.isSafeInteger(rawUsage.spentRequests) || !Number.isSafeInteger(rawUsage.pendingRequests)
      || !Number.isSafeInteger(rawUsage.remainingCredits) || !Number.isSafeInteger(rawUsage.remainingRequests)
      || typeof rawUsage.uncertain !== 'boolean')) {
      throw new Error('Cumulative test authorization usage could not be verified.');
    }
    const usage = rawUsage as { spentCredits: number; pendingCredits: number; spentRequests: number;
      pendingRequests: number; remainingCredits: number; remainingRequests: number; uncertain: boolean } | undefined;
    if (object(plan) && plan.authorizationWorkflow === 'v1-hosted-test'
      && (!object(testAuthorization) || testAuthorization.id !== plan.testAuthorizationId || !usage
        || usage.uncertain || usage.pendingCredits !== 0 || usage.pendingRequests !== 0
        || [usage.spentCredits, usage.spentRequests, usage.remainingCredits, usage.remainingRequests].some(value => value < 0)
        || usage.spentCredits + usage.remainingCredits !== testAuthorization.maxCredits
        || usage.spentRequests + usage.remainingRequests !== testAuthorization.maxRequests
        || usage.remainingCredits < (summary.maxCredits as number)
        || usage.remainingRequests < (summary.maxRequests as number))) {
      throw new Error('The one-off test authorization does not cover this request. No paid request was made.');
    }
    let excluded = '';
    if (object(plan) && plan.excludedGames !== undefined) {
      const { excludedGames, requestedGameIds, selectedGameIds } = plan;
      if (!Array.isArray(excludedGames) || !excludedGames.length || !Array.isArray(requestedGameIds)
        || !Array.isArray(selectedGameIds) || !selectedGameIds.length
        || requestedGameIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id))
        || selectedGameIds.some(id => typeof id !== 'string' || !requestedGameIds.includes(id))
        || new Set(requestedGameIds).size !== requestedGameIds.length
        || new Set(selectedGameIds).size !== selectedGameIds.length
        || excludedGames.some(row => !object(row) || typeof row.gameId !== 'string'
          || row.error !== 'NO_TEAM_MATCH_IN_EVENT_LIST' || !requestedGameIds.includes(row.gameId)
          || selectedGameIds.includes(row.gameId))
        || new Set(excludedGames.map(row => row.gameId)).size !== excludedGames.length
        || requestedGameIds.length !== selectedGameIds.length + excludedGames.length
        || JSON.stringify(summary.games.map(game => game.gameId)) !== JSON.stringify(selectedGameIds)) {
        throw new Error('Excluded NBA games could not be verified. No paid request was made.');
      }
      excluded = `\nPartial slate. Excluded games (not researched):\n${excludedGames.map(row => `${row.gameId}: ${row.error}`).join('\n')}`;
    }
    const cumulative = testAuthorization
      ? `\nOne-off cumulative test authorization: ${testAuthorization.id}; cap ${testAuthorization.maxCredits} credits / ${testAuthorization.maxRequests} requests; expires ${new Date(testAuthorization.expiresAt as number).toISOString()}. Usage: ${usage!.spentCredits} spent + ${usage!.pendingCredits} pending credits; ${usage!.spentRequests} spent + ${usage!.pendingRequests} pending requests. Remaining: ${usage!.remainingCredits} credits / ${usage!.remainingRequests} requests. An in-flight or uncertain outcome blocks every later request for this identity; recovery/replanning never clears it.`
      : '';
    if (!window.confirm(`Authorize this NBA quote request?\nRequested markets may include previously purchased quotes.\nDate: ${summary.date}\n${summary.matchup}\nTipoff: ${summary.commenceTime}\n${games}${excluded}\nMarkets: ${summary.markets.join(', ')}\nRegions: ${summary.regions.join(', ')}\nMaximum: ${summary.maxCredits} credits, ${summary.maxRequests} request(s).${cumulative}\nPlan: ${summary.planToken}`)) {
      throw new Error('Approval cancelled. No paid request was made.');
    }
  }
  signal?.throwIfAborted();
  const response = await startAuthentication({ optionsJSON: begin.options,
    ...(signal ? { overrideGetOptions: options => ({ ...options, signal }) } : {}) });
  signal?.throwIfAborted();
  const finished = await post({ action: 'authenticate-finish', requestId: begin.requestId, response }, transport, signal);
  if (!object(finished)) throw new Error('Passkey authentication was not confirmed.');
  if (plan === null && finished.authorized === true) return null;
  if (plan !== null && typeof finished.grant === 'string' && finished.grant.length <= 16384) return finished.grant;
  throw new Error('Passkey authorization was not confirmed. No paid request was made.');
}

/** Separate approval creates the server-issued identity reused by every plan and recovery grant. */
export async function authorizeNBAOneOffTestBudget(input: { maxCredits: number; maxRequests: number },
  transport: typeof fetch = fetch, signal?: AbortSignal): Promise<{ id: string; maxCredits: number; maxRequests: number; expiresAt: number }> {
  if (!Number.isSafeInteger(input.maxCredits) || input.maxCredits < 1 || input.maxCredits > 1000
    || !Number.isSafeInteger(input.maxRequests) || input.maxRequests < 1 || input.maxRequests > input.maxCredits) {
    throw new Error('One-off test budget is invalid. No paid request was made.');
  }
  signal?.throwIfAborted();
  const begin = await post({ action: 'test-authorization-begin', ...input }, transport, signal);
  if (!object(begin) || typeof begin.requestId !== 'string' || !/^[a-f0-9]{64}$/.test(begin.requestId)
    || !authenticationOptions(begin.options) || !object(begin.summary)
    || begin.summary.maxCredits !== input.maxCredits || begin.summary.maxRequests !== input.maxRequests
    || begin.summary.cumulative !== true || begin.summary.recoveryReusesIdentity !== true
    || begin.summary.newApprovalRequiredToCreateAnother !== true) {
    throw new Error('Cumulative test authorization could not be verified.');
  }
  if (!window.confirm(`Create a one-off NBA test authorization?\nCumulative cap across all plans and recovery: ${input.maxCredits} credits and ${input.maxRequests} requests.\nThe server will create the stable identity. Replanning/recovery grants must reuse it and cannot reset or enlarge the cap. A new cap requires a separate explicit passkey approval.`)) {
    throw new Error('Approval cancelled. No paid request was made.');
  }
  const response = await startAuthentication({ optionsJSON: begin.options,
    ...(signal ? { overrideGetOptions: options => ({ ...options, signal }) } : {}) });
  signal?.throwIfAborted();
  const finished = await post({ action: 'test-authorization-finish', requestId: begin.requestId, response }, transport, signal);
  if (!object(finished) || !object(finished.authorization)
    || typeof finished.authorization.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(finished.authorization.id)
    || finished.authorization.maxCredits !== input.maxCredits || finished.authorization.maxRequests !== input.maxRequests
    || !Number.isSafeInteger(finished.authorization.expiresAt) || (finished.authorization.expiresAt as number) <= Date.now()) {
    throw new Error('Cumulative test authorization was not confirmed.');
  }
  return { id: finished.authorization.id,
    maxCredits: input.maxCredits, maxRequests: input.maxRequests, expiresAt: finished.authorization.expiresAt as number };
}

export async function readNBAOneOffTestAuthorization(transport: typeof fetch = fetch,
  signal?: AbortSignal): Promise<{ id: string; maxCredits: number; maxRequests: number; expiresAt: number } | null> {
  const result = await post({ action: 'test-authorization-status' }, transport, signal);
  if (!object(result) || result.authorization !== null && (!object(result.authorization)
    || typeof result.authorization.id !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(result.authorization.id)
    || !Number.isSafeInteger(result.authorization.maxCredits) || (result.authorization.maxCredits as number) < 1
    || (result.authorization.maxCredits as number) > 1000
    || !Number.isSafeInteger(result.authorization.maxRequests) || (result.authorization.maxRequests as number) < 1
    || (result.authorization.maxRequests as number) > (result.authorization.maxCredits as number)
    || !Number.isSafeInteger(result.authorization.expiresAt) || (result.authorization.expiresAt as number) <= Date.now())) {
    throw new Error('Saved cumulative test authorization could not be verified.');
  }
  if (result.authorization === null) return null;
  const authorization = result.authorization as Record<string, unknown>;
  return { id: authorization.id as string, maxCredits: authorization.maxCredits as number,
    maxRequests: authorization.maxRequests as number, expiresAt: authorization.expiresAt as number };
}
