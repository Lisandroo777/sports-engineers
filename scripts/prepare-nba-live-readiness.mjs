import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { inspectFreeProvider, sanitizeConfiguration } from './nba-live-readonly-preflight.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { assertApprovedNBAResearchInventory } from './nba-approved-integrity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = `${root}reports/nba-v2/next-live-readiness-2026-11-01.json`;
const plan = JSON.parse(readFileSync(`${root}reports/nba-v2/next-live-odds-plan-2026-11-01.json`, 'utf8'));
if (!process.argv.includes('--runtime')) {
  try {
    execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run', '--environment', 'production',
      '--project', plan.project.id, '--scope', 'deepside', '--', process.execPath, fileURLToPath(import.meta.url), '--runtime'],
    { cwd: root, timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
    console.log(readFileSync(output, 'utf8'));
  } catch {
    console.error('FREE_READINESS_FAILED_NO_PAID_REQUEST_AUTHORIZED');
    process.exitCode = 1;
  }
} else {
  const report = { observedAt: new Date().toISOString(), status: 'REQUIRES_NEW_APPROVAL', paidRequests: 0,
    creditsSpent: 0, productionWrites: 0, network: [], blockers: [] };
  const transport = globalThis.fetch;
  const storage = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const storageOrigin = storage ? new URL(storage).origin : null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    let kind;
    if (url.origin === 'https://api.the-odds-api.com' && url.pathname === '/v4/sports/basketball_nba/events'
      && (!init.method || init.method === 'GET') && !init.body) kind = 'FREE_EVENTS';
    else if (url.origin === storageOrigin && url.pathname === '/' && init.method === 'POST') {
      const command = JSON.parse(init.body);
      const budgetScript = "return {redis.call('HGET',KEYS[1],'remaining') or '-1', redis.call('HGET',KEYS[1],'pending') or '0', redis.call('HGET',KEYS[2],'spent') or '0', redis.call('HGET',KEYS[1],'observed') or '0', redis.call('TIME')[1]}";
      if (command[0] === 'GET' && command.length === 2 && /^odds-cache:[a-f0-9]{40}$/.test(command[1])) kind = 'READ_CACHE';
      else if (command[0] === 'EVAL' && command[1].replace(/\s+/g, ' ').trim() === budgetScript
        && command[2] === 2 && command[3] === 'deepside:odds:auto:v2:account'
        && command[4] === `deepside:odds:auto:v2:day:${new Date().toISOString().slice(0, 10)}` && command.length === 5) kind = 'READ_ALLOWANCE';
    }
    if (!kind || report.network.length >= 16) throw new Error('FREE_READONLY_NETWORK_SCOPE_DENIED');
    report.network.push({ kind, observedAt: new Date().toISOString() });
    return transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  };
  try {
    process.env.OPENAI_API_KEY = '';
    for (const name of ['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH']) process.env[name] = 'false';
    installLocalTypeScriptLoader();
    const { readOddsSpendAllowance } = await import('../lib/odds/autoRefreshLedger.ts');
    const { preflightNBAResearch } = await import('../lib/nba/prediction/researchPreflight.ts');
    const { isNBAFullSlateMarketScope } = await import('../lib/nba/fullSlateScope.ts');
    const { hasVerifiedObservedRole } = await import('../lib/nba/presentation/researchEvidence.ts');
    const configuration = sanitizeConfiguration(Object.entries(process.env).map(([key, value]) => ({ key, value, target: ['production'] })));
    report.authority = { operatorSecretPresent: configuration.secretPresence.PAID_RESEARCH_OPERATOR_SECRET,
      vercelBypassSecretPresent: configuration.secretPresence.VERCEL_AUTOMATION_BYPASS_SECRET,
      actualRouteAcceptsMarkets: isNBAFullSlateMarketScope(plan.markets) };
    report.providerObservations = [];
    for (let index = 0; index < 2; index++) report.providerObservations.push(await inspectFreeProvider(process.env.THE_ODDS_API_KEY));
    report.allowance = await readOddsSpendAllowance('nba');
    const latest = report.providerObservations.at(-1);
    report.freeBalanceCurrent = latest.status === 'VERIFIED_ZERO_CREDIT_RESPONSE';
    report.actualProviderAvailable = report.freeBalanceCurrent ? Math.max(0, latest.remaining - report.allowance.minProviderRemaining) : null;
    report.usageUnchanged = report.providerObservations.every(observation => observation.lastCost === 0
      && observation.used === Number(plan.providerObservation.used) && observation.remaining === Number(plan.providerObservation.remaining));
    const events = plan.games.map(game => latest.events?.find(event => event.id === game.eventId));
    if (events.some(event => !event)) throw new Error('CURRENT_EVENT_BINDING_UNAVAILABLE');
    report.preflight = await preflightNBAResearch(events, plan.markets, plan.strictMaximumCredits);
    report.planFresh = Date.now() < Date.parse(plan.expiresAt) && plan.games.length === 2
      && events.every(event => Date.parse(event.commenceTime) > Date.now());
    report.freeBudgetFits = report.freeBalanceCurrent && report.allowance.dailyAvailable >= plan.strictMaximumCredits
      && report.actualProviderAvailable >= plan.strictMaximumCredits && report.preflight.completeWithinBudget;
    try { report.integrity = assertApprovedNBAResearchInventory(); }
    catch (error) { report.integrity = { status: 'BLOCKED', message: error.message, failures: (error.errors ?? []).map(entry => entry.message) }; report.blockers.push('APPROVED_INVENTORY_CHANGED_DO_NOT_REPIN'); }
    const paths = ['lib/nba/presentation/researchEvidence.ts', 'lib/nba/prediction/gameLines/presentationBridge.ts', 'lib/ai/agent/runner.ts', 'app/api/ai/chat/route.ts', 'tsconfig.json'];
    report.runtime = { root, loader: 'scripts/verify-nba-seasonal-research.mjs', helperImported: typeof hasVerifiedObservedRole === 'function',
      sourceHashes: Object.fromEntries(paths.map(path => [path, createHash('sha256').update(readFileSync(`${root}${path}`)).digest('hex')])) };
    const build = `${root}.next-nba-offline-phase`;
    if (existsSync(`${build}/BUILD_ID`)) {
      const metadata = JSON.parse(readFileSync(`${build}/required-server-files.json`, 'utf8'));
      report.build = { directory: build, buildId: readFileSync(`${build}/BUILD_ID`, 'utf8').trim(), appDir: metadata.appDir,
        distDir: metadata.config?.distDir, liveAPIExecuted: false, sourceEqualityProven: false };
    }
    if (!report.authority.actualRouteAcceptsMarkets) report.blockers.push('ACTUAL_CHAT_ROUTE_AND_AGENT_REQUIRE_12_MARKETS_SHARED_CHANGE_NEEDS_COORDINATION');
    if (!report.allowance.balanceCurrent) report.blockers.push('DURABLE_BALANCE_STALE_APPROVED_RUN_MUST_REFRESH_FREE_BALANCE_BEFORE_RESERVATION');
    if (!report.authority.operatorSecretPresent && !report.authority.vercelBypassSecretPresent) report.blockers.push('NO_LOCAL_ROUTE_OPERATOR_AUTHORITY_OBSERVED');
    if (!report.planFresh || !report.freeBudgetFits || !report.usageUnchanged) report.blockers.push('FRESH_PLAN_OR_BUDGET_NOT_CONFIRMED');
    report.rankings = { actualCurrentCardsAcquired: false, bestResearch: 'UNAVAILABLE_UNTIL_FRESH_APPROVED_QUOTES',
      mostLikely: 'UNAVAILABLE_WITHOUT_VALIDATED_PROBABILITY', bestValue: 'UNAVAILABLE_WITHOUT_VALIDATED_EV' };
  } catch {
    report.blockers.push('FREE_READINESS_RUNTIME_CHECK_FAILED_SANITIZED');
    process.exitCode = 1;
  } finally {
    globalThis.fetch = transport;
    report.completedAt = new Date().toISOString();
    writeFileSync(output, JSON.stringify(report, null, 2));
  }
}