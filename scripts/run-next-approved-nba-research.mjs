import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { assertApprovedNBAResearchInventory } from './nba-approved-integrity.mjs';
import { promptOperatorSecret, restoreOperatorSecret, runtimeEnvironment, validateOperatorSecret } from './local-operator-secret.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const planPath = `${root}reports/nba-v2/next-live-odds-plan-2026-11-01.json`;
const executionPath = `${root}reports/nba-v2/next-live-execution-2026-11-01.json`;
export function validateNextPlan(plan, now = Date.now()) {
  if (plan.status !== 'PROPOSED_NOT_APPROVED_NOT_EXECUTED' || plan.approvalToken !== null
    || plan.strictMaximumCredits !== 12 || plan.maximumPaidRequests !== 2 || plan.games.length !== 2
    || new Set(plan.games.map(game => game.gameId)).size !== 2 || new Set(plan.games.map(game => game.eventId)).size !== 2
    || plan.markets.join(',') !== 'player_points,player_rebounds,player_assists' || plan.regions.join(',') !== 'us,us2'
    || plan.retries !== 0 || plan.recurringRefresh !== false || !Number.isFinite(Date.parse(plan.expiresAt))
    || now >= Date.parse(plan.expiresAt) || plan.games.some(game => !/^[a-f0-9]{32}$/.test(game.eventId)
      || !/^\d+$/.test(game.gameId) || !Number.isFinite(Date.parse(game.scheduledTipoffUTC)) || now >= Date.parse(game.scheduledTipoffUTC))) {
    throw new Error('NEW_PLAN_SCOPE_INVALID_OR_EXPIRED_NO_SPEND');
  }
}

export function preparedPlanStatus(plan, hash, acceptsMarkets) {
  return { status: 'PREPARED_REQUIRES_NEW_APPROVAL_AND_OPERATOR_AUTHORITY', planSHA256: hash,
    maxCredits: plan.strictMaximumCredits, paidRequests: 0, readyToExecute: false,
    actualRouteAcceptsMarkets: acceptsMarkets,
    commandAfterApproval: `node scripts/run-next-approved-nba-research.mjs --approve-new-max-credits=12 --plan-sha256=${hash}`,
    blockers: [...(acceptsMarkets ? [] : ['CURRENT_ROUTE_REJECTS_SELECTED_MARKET_SCOPE']), 'LEGITIMATE_OPERATOR_AUTHORITY_REQUIRED'] };
}

export async function main() {
  if (process.argv.includes('--runtime')) restoreOperatorSecret(process.env);
  if (process.argv.includes('--prompt-operator')) process.env.PAID_RESEARCH_OPERATOR_SECRET = await promptOperatorSecret();
  if (process.argv.includes('--auth-check')) {
    const secret = validateOperatorSecret(process.env.PAID_RESEARCH_OPERATOR_SECRET);
    installLocalTypeScriptLoader();
    const { isPaidResearchRequestAuthorized } = await import('../lib/odds/paidAuthorization.ts');
    const request = bearer => new Request('http://127.0.0.1/api/ai/chat', { method: 'POST',
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {} });
    const matchingBearerAccepted = isPaidResearchRequestAuthorized(request(secret));
    const wrongBearerRejected = !isPaidResearchRequestAuthorized(request(`${secret}-incorrect`));
    const missingBearerRejected = !isPaidResearchRequestAuthorized(request());
    if (!matchingBearerAccepted || !wrongBearerRejected || !missingBearerRejected) throw new Error('LOCAL_OPERATOR_AUTH_CHECK_FAILED_NO_SPEND');
    console.log(JSON.stringify({ status: 'LOCAL_OPERATOR_AUTH_VERIFIED_NO_SPEND', matchingBearerAccepted,
      wrongBearerRejected, missingBearerRejected, providerCalls: 0, productionSecretEqualityVerified: false }));
    delete process.env.PAID_RESEARCH_OPERATOR_SECRET;
    return;
  }
  const raw = readFileSync(planPath, 'utf8');
  const plan = JSON.parse(raw);
  const hash = createHash('sha256').update(raw).digest('hex');
  validateNextPlan(plan);
  installLocalTypeScriptLoader();
  const { isNBAFullSlateMarketScope } = await import('../lib/nba/fullSlateScope.ts');
  if (process.argv.includes('--check')) {
    assertApprovedNBAResearchInventory();
    console.log(JSON.stringify(preparedPlanStatus(plan, hash, isNBAFullSlateMarketScope(plan.markets)), null, 2));
    return;
  }
  if (!process.argv.includes('--approve-new-max-credits=12') || !process.argv.includes(`--plan-sha256=${hash}`)) {
    throw new Error('EXPLICIT_NEW_MATCHING_PLAN_APPROVAL_REQUIRED_NO_SPEND');
  }
  if (!isNBAFullSlateMarketScope(plan.markets)) throw new Error('SHARED_ROUTE_SCOPE_CHANGE_REQUIRED_NO_SPEND');
  assertApprovedNBAResearchInventory();
  if (existsSync(executionPath)) throw new Error('NEW_PLAN_EXECUTION_ALREADY_STARTED_NO_REUSE');
  if (!process.argv.includes('--runtime')) {
    try {
      const result = execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run', '--environment', 'production',
        '--project', plan.project.id, '--scope', 'deepside', '--', process.execPath, fileURLToPath(import.meta.url),
        '--runtime', '--approve-new-max-credits=12', `--plan-sha256=${hash}`],
      { cwd: root, timeout: 600000, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 1048576,
        env: runtimeEnvironment(process.env) });
      console.log(result.replaceAll(process.env.PAID_RESEARCH_OPERATOR_SECRET, '[REDACTED]'));
    } catch { throw new Error('APPROVED_RUNTIME_FAILED_SANITIZED_NO_AUTOMATIC_RETRY'); }
    return;
  }
  const secret = validateOperatorSecret(process.env.PAID_RESEARCH_OPERATOR_SECRET);
  process.env.OPENAI_API_KEY = '';
  for (const name of ['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH']) process.env[name] = 'false';
  process.env.NBA_FULL_SLATE_PAID_RESEARCH = 'true';
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
      if (candidate.pathname.startsWith(root) && existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  } });
  const report = { status: 'STARTED_APPROVED_NEW_PLAN', planSHA256: hash, paidRequests: [], reservedMaximum: 0, creditsSpent: 0 };
  writeFileSync(executionPath, JSON.stringify(report, null, 2), { flag: 'wx' });
  const save = () => writeFileSync(executionPath, JSON.stringify(report, null, 2));
  const transport = globalThis.fetch;
  const storageURL = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const storageOrigin = storageURL ? new URL(storageURL).origin : null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin === 'https://api.the-odds-api.com') {
      if (url.pathname !== '/v4/sports/basketball_nba/events') {
        const game = plan.games.find(entry => url.pathname === `/v4/sports/basketball_nba/events/${entry.eventId}/odds`);
        const markets = (url.searchParams.get('markets') ?? '').split(',');
        validateNextPlan(plan);
        if (!game || !markets.length || new Set(markets).size !== markets.length || markets.some(market => !plan.markets.includes(market))
          || url.searchParams.get('regions') !== 'us,us2' || url.searchParams.get('oddsFormat') !== 'american'
          || report.paidRequests.some(entry => entry.eventId === game.eventId) || report.paidRequests.length >= 2
          || report.reservedMaximum + markets.length * 2 > 12) throw new Error('APPROVED_PAID_NETWORK_SCOPE_DENIED');
        const entry = { eventId: game.eventId, maximumCredits: markets.length * 2, status: 'SENT_NO_RETRY' };
        report.paidRequests.push(entry); report.reservedMaximum += entry.maximumCredits; save();
        const response = await transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(45000) });
        const cost = response.headers.get('x-requests-last');
        if (cost == null || !/^\d+$/.test(cost) || Number(cost) > entry.maximumCredits) throw new Error('UNKNOWN_OR_EXCESS_PROVIDER_COST_STOP');
        entry.credits = Number(cost); entry.status = 'RESPONSE_RECEIVED'; report.creditsSpent += entry.credits; save();
        return response;
      }
    } else if (url.origin !== storageOrigin && !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)) {
      throw new Error('UNRELATED_NETWORK_DENIED');
    }
    return transport(input, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(15000) });
  };
  try {
    const { getNBASchedule } = await import('../lib/nba/schedule.ts');
    const { refreshOddsProviderBalance, getOddsEventsForSport } = await import('../lib/odds/client.ts');
    const { readOddsSpendAllowance } = await import('../lib/odds/autoRefreshLedger.ts');
    const { bindNBAScheduleToOddsEvents, preflightNBAResearch, nbaFullSlatePlanToken } = await import('../lib/nba/prediction/researchPreflight.ts');
    const schedule = await getNBASchedule(plan.slateDate);
    const games = plan.games.map(entry => schedule.find(game => game.id === entry.gameId));
    if (games.some(game => !game || game.completed || Date.parse(game.gameTime) <= Date.now())) throw new Error('APPROVED_GAMES_NOT_PREGAME');
    report.balance = await refreshOddsProviderBalance('basketball_nba');
    report.allowance = await readOddsSpendAllowance('nba');
    if (!report.allowance.balanceCurrent || report.allowance.dailyAvailable < 12 || report.allowance.providerAvailable < 12) throw new Error('APPROVED_BUDGET_UNAVAILABLE');
    const binding = bindNBAScheduleToOddsEvents(games, await getOddsEventsForSport('basketball_nba'), plan.slateDate);
    if (binding.unmatched.length || binding.matched.some(entry => plan.games.find(game => game.gameId === entry.game.id)?.eventId !== entry.event.id)) throw new Error('APPROVED_IDENTITY_CHANGED');
    const fresh = await preflightNBAResearch(binding.matched.map(entry => entry.event), plan.markets, 12);
    if (!fresh.completeWithinBudget || fresh.expectedCredits > 12) throw new Error('APPROVED_PREFLIGHT_EXCEEDED');
    const token = nbaFullSlatePlanToken({ date: plan.slateDate, estimatedCredits: fresh.expectedCredits,
      games: fresh.games.map(game => ({ gameId: binding.matched.find(entry => entry.event.id === game.eventId).game.id,
        eventId: game.eventId, refreshMarkets: game.refreshMarkets })) });
    const { POST } = await import('../app/api/ai/chat/route.ts');
    const response = await POST(new Request('http://127.0.0.1/api/ai/chat', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` }, body: JSON.stringify({
        messages: [{ role: 'user', content: `Best NBA plays ${plan.slateDate}` }], researchSessionId: null,
        refreshApproval: { sport: 'nba', date: plan.slateDate, maxCredits: fresh.expectedCredits, maxGames: games.length,
          selectedGameIds: games.map(game => game.id), planToken: token },
        context: { sport: 'nba', date: plan.slateDate, nbaResearchFilter: { marketIds: plan.markets, sides: ['over', 'under'], ranking: 'BEST' } },
      }) }));
    const payload = await response.json();
    if (!response.ok) throw new Error('ACTUAL_ROUTE_REJECTED_APPROVED_RUN');
    writeFileSync(`${root}reports/nba-v2/next-live-research-result-2026-11-01.json`, JSON.stringify(payload, null, 2));
    report.status = 'COMPLETED_ACTUAL_ROUTE'; report.researchSessionId = payload.researchSessionId;
  } catch { report.status = 'FAILED_STOPPED_SANITIZED_NO_RETRY'; process.exitCode = 1; }
  finally { globalThis.fetch = transport; report.completedAt = new Date().toISOString(); save(); console.log(JSON.stringify(report, null, 2)); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}