import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertApprovedNBAResearchInventory } from './nba-approved-integrity.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

function retireLegacyPilot() {
  throw new Error('LEGACY_NBA_PILOT_RETIRED_NO_SPEND');
}
retireLegacyPilot();

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = `${root}reports/nba-v2/live-pilot-results-2026-11-01`;
const plan = JSON.parse(readFileSync(`${root}reports/nba-v2/live-pilot-plan-2026-11-01.json`, 'utf8'));
const report = { startedAt: new Date().toISOString(), status: 'STARTING', paidRequests: [], freeEventsRequests: 0,
  creditsSpent: 0, reservedWorstCase: 0, errors: [], scope: plan.games.map(game => ({ gameId: game.gameId, eventId: game.eventId })) };
mkdirSync(directory, { recursive: true });
const save = () => writeFileSync(`${directory}/execution.json`, JSON.stringify(report, null, 2));

if (!process.argv.includes('--runtime')) {
  const cli = '/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel';
  try {
    const result = execFileSync(cli, ['env', 'run', '--environment', 'production', '--project', plan.project.id,
      '--scope', 'deepside', '--', process.execPath, fileURLToPath(import.meta.url), '--runtime'], {
      timeout: 600000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], cwd: root,
      env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' }, encoding: 'utf8',
    });
    console.log(result);
  } catch {
    if (readFileSync(`${directory}/execution.json`, 'utf8')) console.log(readFileSync(`${directory}/execution.json`, 'utf8'));
    process.exitCode = 1;
  }
} else {
  const originalFetch = globalThis.fetch;
  try {
    assertApprovedNBAResearchInventory();
    if (Date.now() >= Date.parse(plan.expiresAt)) throw new Error('APPROVED_PLAN_EXPIRED_NO_SPEND');
    if (plan.strictMaximumCredits !== 48 || plan.maximumPaidRequests !== 2 || plan.games.length !== 2 || plan.markets.length !== 12) throw new Error('APPROVED_SCOPE_INVALID');
    process.env.OPENAI_API_KEY = '';
    process.env.ODDS_AUTO_REFRESH = 'false';
    process.env.ODDS_ALLOW_PAID_REFRESH = 'false';
    process.env.NBA_ODDS_AUTO_REFRESH = 'false';
    process.env.NBA_FULL_SLATE_PAID_RESEARCH = 'true';
    const storageURL = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
    const storageOrigin = storageURL ? new URL(storageURL).origin : null;
    globalThis.fetch = async (input, init = {}) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (url.hostname === 'api.the-odds-api.com') {
        const free = url.pathname === '/v4/sports/basketball_nba/events';
        if (!free) {
          const event = plan.games.find(game => url.pathname === `/v4/sports/basketball_nba/events/${game.eventId}/odds`);
          const markets = (url.searchParams.get('markets') ?? '').split(',');
          if (!event || Date.now() >= Date.parse(event.scheduledTipoffUTC) || Date.now() >= Date.parse(plan.expiresAt)
            || report.paidRequests.some(row => row.eventId === event.eventId)
            || report.paidRequests.length >= 2 || report.reservedWorstCase + markets.length * 2 > 48
            || !markets.length || new Set(markets).size !== markets.length || markets.some(market => !plan.markets.includes(market))
            || url.searchParams.get('regions') !== 'us,us2' || url.searchParams.get('oddsFormat') !== 'american') throw new Error('PAID_NETWORK_SCOPE_BLOCKED');
          report.reservedWorstCase += markets.length * 2;
          const entry = { eventId: event.eventId, markets, expectedMaximum: markets.length * 2, startedAt: new Date().toISOString(), status: 'SENT' };
          report.paidRequests.push(entry); save();
          let response;
          try { response = await originalFetch(input, { ...init, redirect: 'error' }); }
          catch { entry.status = 'TRANSPORT_UNKNOWN'; save(); throw new Error('PAID_TRANSPORT_UNKNOWN_NO_RETRY'); }
          const cost = response.headers.get('x-requests-last');
          entry.httpStatus = response.status;
          entry.credits = cost != null && /^\d+$/.test(cost) ? Number(cost) : null;
          entry.remaining = response.headers.get('x-requests-remaining');
          entry.observedAt = new Date().toISOString();
          entry.status = 'RESPONSE_RECEIVED';
          const body = await response.clone().text();
          writeFileSync(`${directory}/odds-${event.eventId}.json`, JSON.stringify({ observedAt: entry.observedAt,
            usage: { cost: entry.credits, remaining: entry.remaining }, data: JSON.parse(body) }, null, 2));
          if (entry.credits != null) report.creditsSpent += entry.credits;
          save();
          if (entry.credits == null || entry.credits > entry.expectedMaximum || report.creditsSpent > 48) throw new Error('PROVIDER_CHARGE_ANOMALY_STOP');
          return response;
        }
        report.freeEventsRequests += 1;
        if (report.freeEventsRequests > 4) throw new Error('FREE_DISCOVERY_BOUND_REACHED');
      } else if (!(url.origin === storageOrigin || ['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname))) {
        throw new Error('UNRELATED_NETWORK_BLOCKED');
      }
      return originalFetch(input, { ...init, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(15000) });
    };
    installLocalTypeScriptLoader();
    registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
        if (candidate.pathname.startsWith(root) && existsSync(candidate)) return nextResolve(candidate.href, context);
      }
      return nextResolve(specifier, context);
    } });
    const { verifyHardenedFreeze } = await import('./nfl-validation/freeze.mjs');
    verifyHardenedFreeze();
    const { getNBASchedule } = await import('../lib/nba/schedule.ts');
    const { getOddsEventsForSport, refreshOddsProviderBalance } = await import('../lib/odds/client.ts');
    const { readOddsSpendAllowance } = await import('../lib/odds/autoRefreshLedger.ts');
    const { bindNBAScheduleToOddsEvents, preflightNBAResearch, nbaFullSlatePlanToken } = await import('../lib/nba/prediction/researchPreflight.ts');
    const { withVerifiedServerPaidResearchAuthority } = await import('../lib/odds/paidAuthorization.ts');
    const { runAgentTurn, toClientResult } = await import('../lib/ai/agent/runner.ts');
    const { compactNBAResearchDelivery } = await import('../lib/nba/researchDelivery.ts');
    const schedule = await getNBASchedule(plan.slateDate);
    const games = plan.games.map(approved => {
      const game = schedule.find(row => row.id === approved.gameId);
      if (!game || game.completed || Date.parse(game.gameTime) <= Date.now()) throw new Error('APPROVED_GAME_NOT_PREGAME');
      return game;
    });
    const binding = bindNBAScheduleToOddsEvents(games, await getOddsEventsForSport('basketball_nba'), plan.slateDate);
    if (binding.unmatched.length || binding.matched.some(row => plan.games.find(game => game.gameId === row.game.id)?.eventId !== row.event.id)) throw new Error('APPROVED_EVENT_BINDING_CHANGED');
    report.balance = await refreshOddsProviderBalance('basketball_nba');
    report.allowance = await readOddsSpendAllowance('nba');
    if (!report.allowance.balanceCurrent || report.allowance.dailyAvailable < 48 || report.allowance.providerAvailable < 48) throw new Error('PILOT_BUDGET_NOT_AVAILABLE');
    const fresh = await preflightNBAResearch(binding.matched.map(row => row.event), plan.markets, 48);
    if (!fresh.completeWithinBudget || fresh.expectedCredits > 48) throw new Error('PILOT_PREFLIGHT_EXCEEDS_APPROVAL');
    const byEvent = new Map(binding.matched.map(row => [row.event.id, row.game.id]));
    const token = nbaFullSlatePlanToken({ date: plan.slateDate, estimatedCredits: fresh.expectedCredits,
      games: fresh.games.map(game => ({ gameId: byEvent.get(game.eventId), eventId: game.eventId, refreshMarkets: game.refreshMarkets })) });
    report.preflight = { expectedCredits: fresh.expectedCredits, games: fresh.games.map(game => ({ eventId: game.eventId, markets: game.refreshMarkets })) };
    report.status = 'EXECUTING_APPROVED_SCOPE'; save();
    const result = await withVerifiedServerPaidResearchAuthority(() => runAgentTurn([{ role: 'user', content: `Best NBA plays ${plan.slateDate}` }], null,
      { sport: 'nba', date: plan.slateDate, maxCredits: fresh.expectedCredits, maxGames: games.length,
        selectedGameIds: games.map(game => game.id), planToken: token },
      { sport: 'nba', date: plan.slateDate, nbaResearchFilter: { marketIds: plan.markets, sides: ['over', 'under'], ranking: 'BEST' } }));
    const client = compactNBAResearchDelivery(toClientResult(result));
    writeFileSync(`${directory}/research-result.json`, JSON.stringify(client, null, 2));
    report.researchSessionId = client.researchSessionId;
    report.candidatesAnalyzed = client.meta?.candidatesFound;
    report.rankingsProduced = client.nbaPresentation?.researchRankings?.length ?? 0;
    report.validatedPicks = client.results.length;
    report.status = 'COMPLETED';
  } catch (error) {
    report.status = 'FAILED_STOPPED';
    report.errors.push(error?.message?.includes(process.env.THE_ODDS_API_KEY ?? '\0') ? 'SANITIZED_EXECUTION_FAILURE' : error instanceof Error ? error.message : 'EXECUTION_FAILURE');
    process.exitCode = 1;
  } finally {
    globalThis.fetch = originalFetch;
    report.completedAt = new Date().toISOString(); save();
    console.log(JSON.stringify(report, null, 2));
  }
}