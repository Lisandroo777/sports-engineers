import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, fsyncSync, openSync, readFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { updateLocalSlateLedger } from './localSlateAcquisitionLedger';
import type { prepareLocalSlateAcquisitionPlan } from './localSlateAcquisitionPlan';
import { assertSyntheticClaimOverride, claimGlobalSlateEvent } from './localSlateGlobalClaims';
import { verifyNBAOperatorGrant } from '../operatorGrant';
import { createLocalSlateApprovalScope } from './localSlateApprovalScope';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { completeLocalSlateScope, getOddsRefreshLimits, reserveDailyCredits, settleDailyCredits } from '../../odds/autoRefreshLedger';
import { assertNotCacheOnlyOddsRequest } from '../../odds/client';
import { assertV1AcquisitionConsistencyProven } from './v1AcquisitionConsistencyGate';

type Plan = ReturnType<typeof prepareLocalSlateAcquisitionPlan>;
type ReadonlyDeep<T> = T extends readonly (infer Item)[] ? readonly ReadonlyDeep<Item>[] : T extends object ? { readonly [Key in keyof T]: ReadonlyDeep<T[Key]> } : T;
type Game = Plan['games'][number];

export type LocalSlateApproval = Readonly<{ kind: 'LOCAL_PAID_NBA_SLATE_APPROVAL'; scopeSha256: string;
  budgetCredits: number; maximumRequests: number; expiresAt: string; operator: string; signedGrant: string }>;
export type LocalSlateStatus = Readonly<{ gameId: string; eventId: string; home: string; away: string;
  scheduledStart: string; observedAt: string; name: string; state: string; completed: boolean }>;
export type LocalSlateDispatchInput = Readonly<{ directory: string; plan: ReadonlyDeep<Plan>; eventId: string;
  approval: LocalSlateApproval; apiKey: string; operatorSecret: string; now: () => number;
  checkStatus: (game: Readonly<Game>, signal: AbortSignal) => Promise<LocalSlateStatus>;
  fetch: typeof fetch; timeoutMs: number }>;

export const LOCAL_SLATE_DISPATCH_LIMITATIONS = "Standalone local-only dispatcher: it is not called by the hosted V1 workflow and does not consume the hosted one-off test-authorization budget. It requires its own HMAC-signed grant bound to a stable, expiring event/request scope, plus its local filesystem ledger, event claims and shared daily credit ledger; do not treat those controls as the hosted cumulative test cap. A refreshed scoreboard does not change the approved scope; its status must still be fresh and pregame. This does not create an individual operator identity or provider-account spending cap. Filesystem ownership and process isolation remain the operator's responsibility. Shared Redis scope and event claims require all processes to use the same durable store and namespace; missing or lost Redis state cannot prove prior spending.";

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const fail = (): never => { throw new Error('NBA_LOCAL_DISPATCH_REJECTED'); };
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const markets = ['player_points', 'player_rebounds', 'player_assists'];

function validatePlan(plan: Plan) {
  if (plan.version !== 1 || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH' || plan.paidAuthorization !== 'NOT_GRANTED'
    || plan.retries !== 0 || plan.oddsFormat !== 'american' || JSON.stringify(plan.markets) !== JSON.stringify(markets)
    || JSON.stringify(plan.regions) !== JSON.stringify(['us', 'us2']) || !Array.isArray(plan.games)
    || plan.games.length < 1 || plan.maximumRequests !== plan.games.length
    || plan.expectedCredits !== plan.games.length * 6) return fail();
  const expectedScope = createLocalSlateApprovalScope({ slateDate: plan.slateDate, games: plan.games,
    markets: plan.markets, regions: plan.regions, oddsFormat: plan.oddsFormat, nowMs: Date.parse(plan.evaluatedAt) });
  if (JSON.stringify(plan.approvalScope) !== JSON.stringify(expectedScope)) return fail();
  const ids = new Set<string>();
  const gameIds = new Set<string>();
  for (const game of plan.games) {
    const scheduled = Date.parse(game.scheduledStart);
    const provider = Date.parse(game.providerStart);
    if (!/^\d+$/.test(game.gameId) || !/^[a-f0-9]{32}$/.test(game.eventId) || ids.has(game.eventId) || gameIds.has(game.gameId)
      || typeof game.home !== 'string' || !game.home.trim() || typeof game.away !== 'string' || !game.away.trim() || sameLocalSlateTeam(game.home, game.away)
      || !Number.isFinite(scheduled) || !Number.isFinite(provider) || Math.abs(scheduled - provider) > 15 * 60_000
      || Date.parse(game.conservativeCutoff) !== Math.min(scheduled, provider) || game.expectedCredits !== 6
      || game.path !== `/v4/sports/basketball_nba/events/${game.eventId}/odds`) return fail();
    ids.add(game.eventId);
    gameIds.add(game.gameId);
  }
}

function initializedBudget(directory: string): number {
  const fd = openSync(join(directory, 'nba-acquisition-ledger.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!fstatSync(fd).isFile()) return fail();
    const first = readFileSync(fd, 'utf8').split('\n', 1)[0];
    const record = JSON.parse(first);
    if (record?.action?.type !== 'init' || !integer(record.action.budget)) return fail();
    return record.action.budget;
  } finally { closeSync(fd); }
}

function validateStatus(status: LocalSlateStatus, game: Game, now: number) {
  const observed = Date.parse(status?.observedAt);
  const scheduledStart = Date.parse(status?.scheduledStart);
  if (!status || status.gameId !== game.gameId || status.eventId !== game.eventId || !sameLocalSlateTeam(status.home, game.home)
    || !sameLocalSlateTeam(status.away, game.away) || !Number.isFinite(scheduledStart)
    || Math.abs(scheduledStart - Date.parse(game.scheduledStart)) > 15 * 60_000
    || status.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || status.completed !== false
    || !Number.isFinite(observed) || observed > now || now - observed > 15 * 60_000) fail();
}

function validatePayload(body: Buffer, game: Game) {
  const payload = JSON.parse(body.toString('utf8'));
  if (!payload || payload.id !== game.eventId || payload.sport_key !== 'basketball_nba'
    || !sameLocalSlateTeam(payload.home_team, game.home) || !sameLocalSlateTeam(payload.away_team, game.away)
    || Date.parse(payload.commence_time) !== Date.parse(game.providerStart) || !Array.isArray(payload.bookmakers)) fail();
  for (const bookmaker of payload.bookmakers) {
    if (!bookmaker || !Array.isArray(bookmaker.markets)) fail();
    for (const market of bookmaker.markets) if (!market || !markets.includes(market.key)) fail();
  }
}

function containsSecret(value: unknown, secret: string): boolean {
  if (typeof value === 'string') return value.includes(secret);
  if (Array.isArray(value)) return value.some(item => containsSecret(item, secret));
  if (value && typeof value === 'object') return Object.entries(value).some(([key, item]) => key.includes(secret) || containsSecret(item, secret));
  return false;
}

async function boundedBody(response: Response): Promise<Buffer> {
  if (!response.body) return fail();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size >= 1_500_000) return fail();
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  if (!size) return fail();
  return Buffer.concat(chunks);
}

async function timed<T>(timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation(controller.signal), new Promise<never>((_, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

function persistRawResponse(directory: string, eventId: string, planSha256: string, requestPath: string,
  observedAt: string, httpStatus: number, actualCredits: number | null, body: Buffer) {
  const record = Buffer.from(JSON.stringify({ version: 1, planSha256, eventId, requestPath, observedAt, httpStatus,
    actualCredits, bodySha256: digest(body), bodyBase64: body.toString('base64') }));
  const fd = openSync(join(directory, `${eventId}.provider-response.json`),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    if (writeSync(fd, record) !== record.length) return fail();
    fsyncSync(fd);
  } finally { closeSync(fd); }
  const directoryFd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
}

export async function dispatchLocalSlateEvent(input: LocalSlateDispatchInput): Promise<Readonly<{ actualCredits: number; stopped: boolean }>> {
  if (process.env.NODE_ENV !== 'test' && process.env.NBA_REAL_PAID_DISPATCH_ENABLED !== 'true') {
    throw new Error('NBA_LOCAL_REAL_DISPATCH_DISABLED');
  }
  // This dispatcher has no cache-only path; block before claims, budget, or I/O.
  assertV1AcquisitionConsistencyProven();
  let claimed = false;
  let plan: Plan | undefined;
  let directory = '';
  let failureStage = 'input-validation';
  try {
    assertNotCacheOnlyOddsRequest();
    if (process.env.NODE_ENV === 'test'
      && (process.env.NBA_REAL_PAID_DISPATCH_ENABLED === 'true' || input.apiKey !== 'synthetic_test_key')) fail();
    const { directory: ledgerDirectory, eventId, apiKey, operatorSecret, timeoutMs, fetch: fetchProvider, checkStatus, now: clock } = input;
    if (process.env.NODE_ENV !== 'test' && apiKey === 'synthetic_test_key') fail();
    directory = ledgerDirectory;
    plan = JSON.parse(JSON.stringify(input.plan)) as Plan;
    const { planSha256, ...unsigned } = plan;
    const approval = { ...input.approval };
    const now = () => { const value = clock(); if (!Number.isSafeInteger(value) || value < 0) return fail(); return value; };
    const evaluatedAt = Date.parse(plan.evaluatedAt);
    failureStage = 'plan-integrity';
    validatePlan(plan);
    if (!/^[a-f0-9]{64}$/.test(planSha256) || digest(JSON.stringify(unsigned)) !== planSha256) fail();
    failureStage = 'approval-scope-binding';
    if (approval.kind !== 'LOCAL_PAID_NBA_SLATE_APPROVAL' || approval.scopeSha256 !== plan.approvalScope.scopeSha256) fail();
    failureStage = 'approval-budget-and-request-binding';
    if (!integer(approval.budgetCredits) || approval.budgetCredits !== plan.expectedCredits
      || !integer(approval.maximumRequests) || approval.maximumRequests !== plan.maximumRequests) fail();
    failureStage = 'approval-expiry-and-signature-fields';
    if (approval.expiresAt !== plan.approvalScope.expiresAt || typeof approval.signedGrant !== 'string') fail();
    failureStage = 'approval-operator-label';
    if (!approval.operator?.trim()) fail();
    failureStage = 'runtime-configuration';
    if (!integer(timeoutMs) || timeoutMs > 30_000 || typeof apiKey !== 'string'
      || !/^[a-zA-Z0-9_-]{8,256}$/.test(apiKey) || typeof operatorSecret !== 'string'
      || typeof fetchProvider !== 'function' || typeof checkStatus !== 'function') fail();
    assertSyntheticClaimOverride(apiKey);
    failureStage = 'ledger-budget-binding';
    if (initializedBudget(directory) !== approval.budgetCredits) fail();
    if (approval.budgetCredits > getOddsRefreshLimits('nba').perSearchCredits) fail();
    failureStage = 'proposal-clock-and-deadline';
    const initialTime = now();
    if (!Number.isFinite(evaluatedAt) || evaluatedAt > initialTime || initialTime >= Date.parse(approval.expiresAt)) fail();
    const game = plan.games.find(item => item.eventId === eventId);
    if (!game) return fail();
    failureStage = 'signed-grant-verification';
    const grant = verifyNBAOperatorGrant(approval.signedGrant, operatorSecret, { date: plan.slateDate, planToken: approval.scopeSha256,
      gameId: game.gameId, eventId: game.eventId, markets, refreshMarkets: markets, regions: ['us', 'us2'],
      maxCredits: game.expectedCredits, maxRequests: 1 }, initialTime);
    if (grant === null) return fail();
    const expires = Math.min(grant.expiresAt, Date.parse(approval.expiresAt));
    const url = new URL(`https://api.the-odds-api.com${game.path}`);
    url.search = new URLSearchParams({ regions: 'us,us2', markets: markets.join(','), oddsFormat: 'american' }).toString();
    if (url.origin !== 'https://api.the-odds-api.com' || url.pathname !== `/v4/sports/basketball_nba/events/${game.eventId}/odds`
      || url.href.includes(apiKey)) fail();
    let dispatchCutoff = Date.parse(game.conservativeCutoff);
    const validTime = () => { const time = now(); if (time >= expires || time >= dispatchCutoff) return fail(); return time; };
    validTime();
    failureStage = 'fresh-espn-status';
    const status = { ...await timed(timeoutMs, signal => checkStatus(Object.freeze({ ...game }), signal)) };
    validateStatus(status, game, validTime());
    dispatchCutoff = Math.min(dispatchCutoff, Date.parse(status.scheduledStart));
    validTime();
    failureStage = 'ledger-reservation';
    updateLocalSlateLedger(directory, plan, { type: 'reserve', eventId: game.eventId, atMs: validTime() });
    validateStatus(status, game, validTime());
    failureStage = 'global-event-claim';
    claimGlobalSlateEvent(game.eventId, planSha256, new Date(validTime()).toISOString(), apiKey);
    claimed = true;
    failureStage = 'ledger-claim';
    updateLocalSlateLedger(directory, plan, { type: 'claim', eventId: game.eventId, atMs: validTime() });
    validateStatus(status, game, validTime());
    failureStage = 'shared-credit-reservation';
    const reservation = await reserveDailyCredits(game.expectedCredits, new Date(), 'nba', undefined, false,
      { scopeSha256: approval.scopeSha256, eventId: game.eventId, maxCredits: approval.budgetCredits, maxRequests: approval.maximumRequests });
    failureStage = 'provider-fetch-and-receipt';
    let actualCredits: number | null = null;
    let result: { status: number; body: Buffer };
    try {
      validTime();
      result = await timed(timeoutMs, async signal => {
        const response = await fetchProvider(url.href, { method: 'GET', headers: { 'x-api-key': apiKey }, redirect: 'manual', signal });
        const body = await boundedBody(response);
        const cost = response.headers.get('x-requests-last');
        const parsed = cost !== null && /^(0|[1-9]\d*)$/.test(cost) ? Number(cost) : null;
        actualCredits = parsed !== null && Number.isSafeInteger(parsed) ? parsed : null;
        return { status: response.status, body };
      });
    } finally {
      failureStage = 'shared-credit-settlement';
      await settleDailyCredits(reservation, actualCredits, true);
    }
    failureStage = 'provider-fetch-and-receipt';
    const sensitive = [apiKey, encodeURIComponent(apiKey), Buffer.from(apiKey).toString('base64')];
    if (sensitive.some(value => result.body.includes(Buffer.from(value)))) fail();
    try { if (containsSecret(JSON.parse(result.body.toString('utf8')), apiKey)) fail(); }
    catch (error) { if (error instanceof Error && error.message === 'NBA_LOCAL_DISPATCH_REJECTED') throw error; }
    const observedAt = new Date(now()).toISOString();
    persistRawResponse(directory, game.eventId, planSha256, game.path, observedAt, result.status, actualCredits, result.body);
    if (result.status === 200) validatePayload(result.body, game);
    const recorded = updateLocalSlateLedger(directory, plan, { type: 'receipt', eventId: game.eventId, actualCredits,
      bodyBase64: result.body.toString('base64'), bodySha256: digest(result.body), observedAt,
      httpStatus: result.status, requestPath: game.path });
    claimed = false;
    if (recorded.stopped || actualCredits === null || result.status !== 200) return fail();
    await completeLocalSlateScope(approval.scopeSha256, reservation);
    return { actualCredits, stopped: false };
  } catch (error) {
    if (process.env.NBA_LOCAL_DISPATCH_DIAGNOSTICS === 'true') {
      const reason = error && typeof error === 'object' && 'reason' in error
        && typeof error.reason === 'string' && /^[A-Z_]+$/.test(error.reason) ? ` REASON=${error.reason}` : '';
      process.stderr.write(`NBA_LOCAL_DISPATCH_STAGE=${failureStage}${reason}\n`);
    }
    if (claimed && plan) {
      try { updateLocalSlateLedger(directory, plan, { type: 'stop', reason: 'dispatch outcome uncertain or rejected' }); } catch { }
    }
    return fail();
  }
}