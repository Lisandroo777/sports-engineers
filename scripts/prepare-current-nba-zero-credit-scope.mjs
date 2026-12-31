import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { readLocalOddsApiKey } from './local-nba-credentials.mjs';
import { assessDiscoveryScope, assessEligibleScope, selectUpcomingNBAEvents } from './nba-zero-credit-scope-readiness.mjs';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const requestedSlateDate = args.find(value => /^\d{4}-\d{2}-\d{2}$/.test(value)) ?? null;
const watchEligible = args.includes('--watch-eligible');
const eligibleOnly = watchEligible || args.includes('--eligible-only');
const reconcileOnEligibility = args.includes('--reconcile-on-eligibility');
const priorityMarketsOnly = args.includes('--priority-markets-only');
const now = new Date();
const slateDate = requestedSlateDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric',
  month: '2-digit', day: '2-digit' }).format(now);
const fail = code => { throw new Error(code); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function writeExclusive(directory, name, bytes) {
  const file = path.join(directory, name);
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
}

async function fetchBounded(url, headers = {}, limit = 2_000_000) {
  const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000), headers });
  if (!response.ok || response.redirected || !response.body) return fail('NBA_DISCOVERY_SOURCE_UNAVAILABLE');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > limit) { await response.body.cancel(); return fail('NBA_DISCOVERY_SOURCE_TOO_LARGE'); }
    chunks.push(bytes);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) return fail('NBA_DISCOVERY_SOURCE_EMPTY');
  return { bytes, fetchedAt: new Date().toISOString(), status: response.status,
    contentType: response.headers.get('content-type'), sha256: hash(bytes), byteLength: bytes.length,
    reportedCredits: response.headers.get('x-requests-last'), remainingCredits: response.headers.get('x-requests-remaining') };
}

async function main() {
  const apiKey = readLocalOddsApiKey(root);
  const scoreboardUrl = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${slateDate.replaceAll('-', '')}`;
  const discoveryUrl = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
  discoveryUrl.searchParams.set('apiKey', apiKey);
  const scoreboard = await fetchBounded(scoreboardUrl, { accept: 'application/json' });
  const discovery = await fetchBounded(discoveryUrl, { accept: 'application/json' });
  if (discovery.reportedCredits !== '0') return fail('NBA_EVENT_DISCOVERY_COST_UNVERIFIED');
  const providerEvents = JSON.parse(discovery.bytes.toString('utf8'));
  const scoreboardBody = JSON.parse(scoreboard.bytes.toString('utf8'));
  if (!Array.isArray(providerEvents) || !Array.isArray(scoreboardBody.events)) return fail('NBA_DISCOVERY_SCHEMA_INVALID');
  const evaluatedAtMs = Date.now();
  const { eligible: safeEvents, excluded: cutoffExclusions } = selectUpcomingNBAEvents(scoreboardBody.events, slateDate, evaluatedAtMs);
  let safeScoreboardBytes = Buffer.from(JSON.stringify({ ...scoreboardBody, events: safeEvents }));

  const hook = installLocalTypeScriptLoader();
  let plan;
  let supportedMarkets;
  let limits;
  let publicEvidence;
  let verifyPublicEvidence;
  let publicPreparationUnavailable = false;
  try {
    const { prepareLocalSlateAcquisitionPlan } = await import('../lib/nba/prediction/localSlateAcquisitionPlan.ts');
    const marketScope = await import('../lib/nba/fullSlateScope.ts');
    supportedMarkets = priorityMarketsOnly ? marketScope.NBA_PRIORITY_ACQUISITION_MARKETS : marketScope.NBA_SUPPORTED_PLAYER_PROP_MARKETS;
    const { getOddsRefreshLimits } = await import('../lib/odds/autoRefreshLedger.ts');
    limits = getOddsRefreshLimits('nba');
    plan = prepareLocalSlateAcquisitionPlan({ slateDate, nowMs: evaluatedAtMs, discovery: discovery.bytes,
      discoverySha256: discovery.sha256, scoreboard: safeScoreboardBytes, scoreboardSha256: hash(safeScoreboardBytes),
      markets: supportedMarkets, requireInjuryWindow: eligibleOnly });
    if (eligibleOnly && plan.games.length) {
      const { prepareNBAPublicEvidence, verifyNBAAcquisitionEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
      verifyPublicEvidence = verifyNBAAcquisitionEvidence;
      try { publicEvidence = await prepareNBAPublicEvidence(slateDate, {}, plan.games.map(game => game.gameId)); }
      catch { publicPreparationUnavailable = true; }
      const verified = plan.games.filter(game => {
        try { if (!publicEvidence) return false; verifyNBAAcquisitionEvidence(publicEvidence, { ...plan, games: [game] }); return true; }
        catch { return false; }
      });
      const included = new Set(verified.map(game => game.gameId));
      const blocked = plan.games.filter(game => !included.has(game.gameId)).map(game => ({ gameId: game.gameId,
        reason: 'PUBLIC_EVIDENCE_INCOMPLETE' }));
      safeScoreboardBytes = Buffer.from(JSON.stringify({ ...scoreboardBody, events: safeEvents.filter(event => included.has(String(event.id))) }));
      plan = prepareLocalSlateAcquisitionPlan({ slateDate, nowMs: Date.now(), discovery: discovery.bytes,
        discoverySha256: discovery.sha256, scoreboard: safeScoreboardBytes, scoreboardSha256: hash(safeScoreboardBytes),
        markets: supportedMarkets, requireInjuryWindow: true });
      const unsigned = { ...plan, excluded: [...plan.excluded, ...blocked] };
      delete unsigned.planSha256;
      plan = { ...unsigned, planSha256: hash(Buffer.from(JSON.stringify(unsigned))) };
    }
  } finally { hook.deregister(); }
  if (cutoffExclusions.length) {
    const unsigned = { ...plan };
    delete unsigned.planSha256;
    const nextUnsigned = { ...unsigned, excluded: [...unsigned.excluded, ...cutoffExclusions] };
    plan = { ...nextUnsigned, planSha256: hash(Buffer.from(JSON.stringify(nextUnsigned))) };
  }
  if (!plan.games.length && eligibleOnly) {
    const next = safeEvents.map(event => Date.parse(event.date) - 6 * 3600000).filter(time => time > Date.now()).sort((left, right) => left - right)[0];
    const retry = safeEvents.some(event => Date.parse(event.date) - 6 * 3600000 <= Date.now()) ? Date.now() + 300000 : next;
    console.log(JSON.stringify({ status: 'NO_ELIGIBLE_PUBLIC_EVIDENCE', slateDate, nextWindowAt: next ? new Date(next).toISOString() : null,
      publicPreparationUnavailable, excluded: plan.excluded, paidOddsRequests: 0, operatorApproval: 'NOT_GRANTED' }));
    return retry ?? null;
  }
  if (!plan.games.length || plan.expectedCredits > 300 || plan.games.some(game => game.expectedCredits > 70)
    || plan.paidAuthorization !== 'NOT_GRANTED') {
    return fail('NBA_DISCOVERY_SCOPE_NOT_APPROVABLE');
  }
  let readiness = assessDiscoveryScope(plan, discovery.remainingCredits, limits);
  if (eligibleOnly) {
    const readinessHook = installLocalTypeScriptLoader();
    let allowance = null;
    let sharedClaims = null;
    let localClaims = null;
    let publicEvidenceVerified = false;
    let balanceRefresh = null;
    try {
      const { readOddsSpendAllowance, inspectNBALocalScopeClaims } = await import('../lib/odds/autoRefreshLedger.ts');
      const { inspectGlobalSlateClaims } = await import('../lib/nba/prediction/localSlateGlobalClaims.ts');
      allowance = await readOddsSpendAllowance('nba');
      if (!allowance.balanceCurrent && reconcileOnEligibility) {
        const { refreshOddsProviderBalance } = await import('../lib/odds/client.ts');
        const refreshed = await refreshOddsProviderBalance('basketball_nba');
        balanceRefresh = { lastCost: refreshed.lastCost, remaining: refreshed.remaining, updatedAt: refreshed.updatedAt };
        allowance = await readOddsSpendAllowance('nba');
      }
      const eventIds = plan.games.map(game => game.eventId);
      sharedClaims = await inspectNBALocalScopeClaims(plan.approvalScope.scopeSha256, eventIds);
      localClaims = inspectGlobalSlateClaims(plan.approvalScope.scopeSha256, eventIds, apiKey);
      verifyPublicEvidence(publicEvidence, plan);
      publicEvidenceVerified = true;
    } catch { }
    finally { readinessHook.deregister(); }
    readiness = { ...assessEligibleScope(plan, discovery.remainingCredits, limits, { now: Date.now(),
      discoveryObservedAt: discovery.fetchedAt, scoreboardObservedAt: scoreboard.fetchedAt,
      operatorSigningAvailable: typeof process.env.PAID_RESEARCH_OPERATOR_SECRET === 'string'
        && process.env.PAID_RESEARCH_OPERATOR_SECRET.length >= 32 && !/\s|\[(SENSITIVE|REDACTED)\]/i.test(process.env.PAID_RESEARCH_OPERATOR_SECRET),
      publicEvidenceVerified, allowance, sharedClaims, localClaims }), balanceRefresh };
  }
  const discoveryReceipt = { endpoint: 'https://api.the-odds-api.com/v4/sports/basketball_nba/events',
    fetchedAt: discovery.fetchedAt, status: discovery.status, contentType: discovery.contentType,
    sha256: discovery.sha256, byteLength: discovery.byteLength, reportedCredits: discovery.reportedCredits ?? 'NOT_REPORTED',
    remainingCredits: readiness.observedProviderRemaining,
    costClass: 'ZERO_CREDIT_EVENTS_DISCOVERY', apiKeyLogged: false };
  const scoreboardReceipt = { endpoint: scoreboardUrl, fetchedAt: scoreboard.fetchedAt, status: scoreboard.status,
    contentType: scoreboard.contentType, sha256: scoreboard.sha256, byteLength: scoreboard.byteLength };
  const parent = eligibleOnly ? path.join('/private/tmp', 'nba-eligible-scopes', slateDate)
    : path.join(root, '.cache', 'nba-public-research', slateDate);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (realpathSync(parent) !== parent) return fail('NBA_DISCOVERY_ARCHIVE_PATH_UNSAFE');
  const output = path.join(parent, `authenticated-discovery-${new Date().toISOString().replaceAll(':', '-')}`);
  mkdirSync(output, { mode: 0o700 });
  writeExclusive(output, 'discovery.events.json', discovery.bytes);
  writeExclusive(output, 'scoreboard.json', scoreboard.bytes);
  writeExclusive(output, 'scoreboard.eligible-pregame.json', safeScoreboardBytes);
  writeExclusive(output, 'plan.json', Buffer.from(`${JSON.stringify(plan, null, 2)}\n`));
  writeExclusive(output, 'discovery-receipt.json', Buffer.from(`${JSON.stringify({ discovery: discoveryReceipt,
    scoreboard: scoreboardReceipt, readiness, providerEventIdsVerified: true, paidOddsRequests: 0, operatorApproval: 'NOT_GRANTED' }, null, 2)}\n`));
  console.log(JSON.stringify({ status: readiness.readyForFreshAcquisition ? 'READY_FOR_EXPLICIT_APPROVAL' : 'FRESH_ZERO_CREDIT_SCOPE_MAPPED_RESEARCH_NOT_READY', outputDirectory: output,
    slateDate, games: plan.games.map(({ gameId, eventId, home, away, scheduledStart, providerStart, conservativeCutoff }) => ({
      gameId, providerEventId: eventId, matchup: `${away}@${home}`, scheduledStart, providerStart, conservativeCutoff })),
    maximumRequests: plan.maximumRequests, expectedCredits: plan.expectedCredits, retries: 0, markets: plan.markets, regions: plan.regions,
    remainingCredits: discoveryReceipt.remainingCredits, readiness, planSha256: plan.planSha256,
    expiresAt: plan.approvalScope.expiresAt, scopeSha256: plan.approvalScope.scopeSha256,
    discoveryCredits: discovery.reportedCredits ?? 'NOT_REPORTED', paidOddsRequests: 0,
    operatorApproval: 'NOT_GRANTED', credentialValuePrinted: false }));
  return null;
}

try {
  if (args.some(value => value !== requestedSlateDate && !['--eligible-only', '--watch-eligible', '--reconcile-on-eligibility', '--priority-markets-only'].includes(value))
    || args.filter(value => value === requestedSlateDate).length > 1
    || args.filter(value => value === '--eligible-only').length > 1 || args.filter(value => value === '--watch-eligible').length > 1
    || args.filter(value => value === '--priority-markets-only').length > 1
    || args.filter(value => value === '--reconcile-on-eligibility').length > 1 || reconcileOnEligibility && !eligibleOnly) {
    throw new Error('NBA_DISCOVERY_DATE_INVALID');
  }
  if (requestedSlateDate) {
    const calendar = new Date(`${requestedSlateDate}T00:00:00Z`);
    if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== requestedSlateDate) {
      throw new Error('NBA_DISCOVERY_DATE_INVALID');
    }
  }
  do {
    const next = await main();
    if (!watchEligible || next === null) break;
    const remaining = Date.parse(`${slateDate}T23:59:59-05:00`) - Date.now();
    if (remaining <= 0) break;
    await delay(Math.min(remaining, Math.max(1000, next - Date.now())));
  } while (true);
}
catch (error) {
  const code = error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'NBA_ZERO_CREDIT_DISCOVERY_FAILED';
  process.stderr.write(`${JSON.stringify({ status: 'STOPPED', code, credentialValuePrinted: false, oddsRequests: 0 })}\n`);
  process.exitCode = 1;
}