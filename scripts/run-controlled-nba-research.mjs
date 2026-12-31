import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertApprovedNBAResearchInventory } from './nba-approved-integrity.mjs';
import { promptOperatorSecret, restoreOperatorSecret, runtimeEnvironment, validateOperatorSecret } from './local-operator-secret.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const PROJECT = 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX';
export const MARKETS = Object.freeze(['player_points', 'player_rebounds', 'player_assists']);
const fail = code => { throw new Error(code); };
const hashOf = raw => createHash('sha256').update(raw).digest('hex');

export function parseArguments(args) {
  const options = {};
  for (const arg of args) {
    const match = /^(--plan|--plan-sha256|--approve-max-credits)=(.+)$/.exec(arg);
    const key = match ? match[1] : arg;
    if (!['--plan', '--plan-sha256', '--approve-max-credits', '--check', '--prompt-operator', '--runtime'].includes(key)
      || Object.hasOwn(options, key) || (!match && ['--plan', '--plan-sha256', '--approve-max-credits'].includes(key))) fail('ARGUMENTS_DENIED_NO_SPEND');
    options[key] = match ? match[2] : true;
  }
  if (!options['--plan'] || (options['--check'] && Object.keys(options).length !== 2)
    || (!options['--check'] && (options['--approve-max-credits'] !== '6' || !/^[a-f0-9]{64}$/.test(options['--plan-sha256'] ?? '')
      || Boolean(options['--runtime']) === Boolean(options['--prompt-operator'])))) fail('EXPLICIT_APPROVAL_REQUIRED_NO_SPEND');
  return options;
}

export function validatePlan(plan, now = Date.now()) {
  const game = plan?.games?.[0];
  const expiry = Date.parse(plan?.expiresAt);
  if (plan?.status !== 'PROPOSED_NOT_APPROVED_NOT_EXECUTED' || plan.approval !== false || plan.execution !== false
    || plan.games?.length !== 1 || !/^\d+$/.test(game?.gameId ?? '') || !/^[a-f0-9]{32}$/.test(game?.eventId ?? '')
    || game.state !== 'pre' || game.pregame !== true || game.matched !== true || game.identityVerified !== true || game.matchCount !== 1
    || !/^\d{4}-\d{2}-\d{2}$/.test(game.slateDate ?? '') || !game.homeTeam || !game.awayTeam || game.homeTeam === game.awayTeam
    || !Number.isFinite(Date.parse(game.scheduledTipoffUTC)) || now >= Date.parse(game.scheduledTipoffUTC)
    || !Number.isFinite(Date.parse(game.providerTipoffUTC)) || now >= Date.parse(game.providerTipoffUTC)
    || Math.abs(Date.parse(game.scheduledTipoffUTC) - Date.parse(game.providerTipoffUTC)) > 15 * 60000
    || JSON.stringify(plan.markets) !== JSON.stringify(MARKETS) || JSON.stringify(plan.regions) !== '["us","us2"]'
    || plan.oddsFormat !== 'american' || plan.explicitBookmakerSelector !== null || Object.hasOwn(plan, 'bookmakers')
    || plan.maximumPaidRequests !== 1 || plan.strictMaximumCredits !== 6 || plan.expectedCredits !== 6 || plan.retries !== 0
    || plan.automaticRefresh !== false || plan.recurringRefresh !== false || plan.freshRecheckRequired !== true
    || !Number.isFinite(expiry) || expiry <= now || expiry > now + 15 * 60000) fail('PLAN_INVALID_OR_EXPIRED_NO_SPEND');
  return game;
}

export function loadPlan(path, now = Date.now(), root = ROOT) {
  root = resolve(root);
  assertDirectory(root);
  const reports = realpathSync(resolve(root, 'reports'));
  assertDirectory(resolve(root, 'reports'));
  const absolute = realpathSync(resolve(root, path));
  const local = relative(reports, absolute);
  if (!local || local.startsWith('..') || isAbsolute(local) || !absolute.endsWith('/proposal.json')) fail('PLAN_PATH_DENIED_NO_SPEND');
  const raw = readFileSync(absolute, 'utf8');
  const plan = JSON.parse(raw);
  const hash = hashOf(raw);
  let valid = true;
  try { validatePlan(plan, now); } catch { valid = false; }
  return { plan, hash, path: absolute, valid, root, stateDirectory: resolve(root, 'reports', '.controlled-nba-executions', hash) };
}

function assertDirectory(path, identity) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path
    || (identity && (stat.dev !== identity.dev || stat.ino !== identity.ino))) fail('STATE_DIRECTORY_DENIED_NO_SPEND');
  return stat;
}

export function createExecution(loaded) {
  const root = resolve(loaded.root ?? ROOT);
  if (!/^[a-f0-9]{64}$/.test(loaded.hash)) fail('STATE_HASH_DENIED_NO_SPEND');
  const stateDirectory = resolve(root, 'reports', '.controlled-nba-executions', loaded.hash);
  if (loaded.stateDirectory !== stateDirectory) fail('STATE_PATH_DENIED_NO_SPEND');
  const directories = new Map([[root, assertDirectory(root)]]);
  for (const directory of [resolve(root, 'reports'), dirname(stateDirectory), stateDirectory]) {
    for (const [parent, identity] of directories) assertDirectory(parent, identity);
    try { mkdirSync(directory, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    directories.set(directory, assertDirectory(directory));
  }
  const verifyParents = () => { for (const [directory, identity] of directories) assertDirectory(directory, identity); };
  const path = resolve(stateDirectory, 'execution.json');
  const report = { status: 'STARTED_APPROVED', planSHA256: loaded.hash, startedAt: new Date().toISOString(),
    priorCredits: 12, maximumAdditionalCredits: 6, combinedMaximum: 18, ceiling: 70, remainingAfterPrior: 58,
    reservedMaximum: 0, creditsSpent: 0, paidRequests: [] };
  let executionIdentity;
  const write = (target, text, identity) => {
    verifyParents();
    const descriptor = openSync(target, constants.O_WRONLY | constants.O_NOFOLLOW
      | (identity ? 0 : constants.O_CREAT | constants.O_EXCL), 0o600);
    let stat;
    try {
      stat = fstatSync(descriptor);
      if (!stat.isFile() || stat.nlink !== 1 || (identity && (stat.dev !== identity.dev || stat.ino !== identity.ino))) fail('STATE_FILE_IDENTITY_DENIED_NO_SPEND');
      verifyParents();
      const current = lstatSync(target);
      if (current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino) fail('STATE_FILE_REPLACED_NO_SPEND');
      if (identity) ftruncateSync(descriptor, 0);
      writeFileSync(descriptor, text);
      fsyncSync(descriptor);
      verifyParents();
    }
    finally { closeSync(descriptor); }
    for (const [parentPath, expected] of [...directories].reverse()) {
      verifyParents();
      const directory = openSync(parentPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_DIRECTORY);
      try {
        const parent = fstatSync(directory);
        if (parent.dev !== expected.dev || parent.ino !== expected.ino) fail('STATE_DIRECTORY_REPLACED_NO_SPEND');
        verifyParents();
        fsyncSync(directory);
      } finally { closeSync(directory); }
    }
    return stat;
  };
  const save = () => write(path, JSON.stringify(report, null, 2), executionIdentity);
  executionIdentity = save();
  const writeResult = text => write(resolve(stateDirectory, 'result.json'), text);
  return { report, save, writeResult };
}

export function createNetworkBoundary({ plan, report, save, transport, storageOrigin, now = Date.now }) {
  let stopped = false;
  let paidEnabled = false;
  let permittedMarkets = [];
  const boundary = async (input, init = {}) => {
    if (stopped) fail('NETWORK_STOPPED_NO_RETRY');
    try {
      validatePlan(plan, now());
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : input);
      const method = (init.method ?? request?.method ?? 'GET').toUpperCase();
      if (url.username || url.password || url.hash || url.protocol !== 'https:') fail('NETWORK_SCOPE_DENIED');
      const send = () => transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(45000) });
      if (storageOrigin && url.origin === storageOrigin) {
        const response = await send();
        if (!response.ok) fail('STORAGE_RESPONSE_FAILED_STOP');
        return response;
      }
      if (method !== 'GET' || init.body != null || request?.body != null) fail('NETWORK_METHOD_DENIED');
      if (['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname) && !url.port) return await send();
      if (url.origin !== 'https://api.the-odds-api.com') fail('NETWORK_HOST_DENIED');
      const free = url.pathname === '/v4/sports/basketball_nba/events';
      const allowedKeys = free ? ['apiKey'] : ['apiKey', 'regions', 'markets', 'oddsFormat'];
      const keys = [...url.searchParams.keys()];
      if (new Set(keys).size !== keys.length || keys.some(key => !allowedKeys.includes(key)) || !url.searchParams.get('apiKey')) fail('NETWORK_QUERY_DENIED');
      if (free) {
        const response = await send();
        if (!response.ok || response.headers.get('x-requests-last') !== '0') fail('FREE_EVENTS_COST_UNKNOWN_STOP');
        return response;
      }
      const markets = (url.searchParams.get('markets') ?? '').split(',');
      const maximumCredits = markets.length * 2;
      if (!paidEnabled || url.pathname !== `/v4/sports/basketball_nba/events/${plan.games[0].eventId}/odds`
        || !markets.length || new Set(markets).size !== markets.length || markets.some(market => !permittedMarkets.includes(market))
        || url.searchParams.get('regions') !== 'us,us2' || url.searchParams.get('oddsFormat') !== 'american'
        || report.paidRequests.length !== 0 || maximumCredits > 6 || report.reservedMaximum + maximumCredits > 6) fail('PAID_NETWORK_SCOPE_DENIED');
      const entry = { eventId: plan.games[0].eventId, markets, maximumCredits, status: 'RESERVED_BEFORE_SEND_NO_RETRY' };
      report.paidRequests.push(entry);
      report.reservedMaximum += maximumCredits;
      save();
      const response = await send();
      const cost = response.headers.get('x-requests-last');
      if (cost == null || !/^\d+$/.test(cost) || Number(cost) > maximumCredits) fail('PROVIDER_COST_UNKNOWN_OR_EXCESS_STOP');
      entry.credits = Number(cost);
      entry.status = 'RESPONSE_RECEIVED_NO_RETRY';
      report.creditsSpent += entry.credits;
      save();
      if (!response.ok) fail('PROVIDER_RESPONSE_FAILED_NO_RETRY');
      return response;
    } catch { stopped = true; fail('NETWORK_DENIED_OR_FAILED_STOP_NO_RETRY'); }
  };
  return { fetch: boundary, enablePaid: (markets = MARKETS) => {
    if (paidEnabled || stopped || !Array.isArray(markets) || markets.some(market => !MARKETS.includes(market))) fail('PAID_GATE_REUSE_DENIED');
    permittedMarkets = [...markets];
    paidEnabled = true;
  }, assertHealthy: () => { if (stopped) fail('NETWORK_FAILED_DESPITE_ROUTE_RESPONSE'); } };
}

export function runtimeBearer(environment) {
  if (!environment.DEEPSIDE_LOCAL_OPERATOR_SECRET) fail('RUNTIME_HANDOFF_REQUIRED_NO_SPEND');
  const transferred = { ...environment };
  restoreOperatorSecret(transferred);
  delete environment.DEEPSIDE_LOCAL_OPERATOR_SECRET;
  return validateOperatorSecret(transferred.PAID_RESEARCH_OPERATOR_SECRET);
}

export function assertAllowance(allowance) {
  if (!allowance?.balanceCurrent || !Number.isSafeInteger(allowance.dailySpent) || allowance.dailySpent < 12
    || !Number.isSafeInteger(allowance.pendingCredits) || allowance.pendingCredits < 0
    || allowance.dailySpent + allowance.pendingCredits + 6 > 70
    || !Number.isFinite(allowance.dailyAvailable) || allowance.dailyAvailable < 6
    || !Number.isFinite(allowance.providerAvailable) || allowance.providerAvailable < 6) fail('FIXED_BUDGET_UNAVAILABLE_NO_SPEND');
}

export async function runCanonicalResearch({ plan, secret, authorize, loadDependencies, enablePaid, assertHealthy, report, save, now = Date.now }) {
  validatePlan(plan, now());
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${secret}` };
  const authRequest = new Request('http://127.0.0.1/api/ai/chat', { method: 'POST', headers });
  if (!authorize(authRequest)
    || authorize(new Request(authRequest.url, { method: 'POST' }))
    || authorize(new Request(authRequest.url, { method: 'POST', headers: { authorization: `Bearer ${secret}-incorrect` } }))) fail('RUNTIME_AUTHENTICATION_FAILED_NO_SPEND');
  const deps = await loadDependencies();
  const selected = plan.games[0];
  const date = selected.slateDate;
  const schedule = await deps.getNBASchedule(date);
  const games = schedule.filter(game => game.id === selected.gameId);
  if (games.length !== 1 || games[0].completed || !Number.isFinite(Date.parse(games[0].gameTime))
    || Date.parse(games[0].gameTime) <= now()
    || Date.parse(games[0].gameTime) !== Date.parse(selected.scheduledTipoffUTC)) fail('APPROVED_GAME_NOT_PREGAME_NO_SPEND');
  await deps.refreshOddsProviderBalance('basketball_nba');
  assertAllowance(await deps.readOddsSpendAllowance('nba'));
  const binding = deps.bindNBAScheduleToOddsEvents(games, await deps.getOddsEventsForSport('basketball_nba'), date);
  if (binding.unmatched.length || binding.matched.length !== 1 || binding.matched[0].event.id !== selected.eventId
    || binding.matched[0].game.id !== selected.gameId
    || binding.matched[0].event.homeTeam !== selected.homeTeam || binding.matched[0].event.awayTeam !== selected.awayTeam
    || Date.parse(binding.matched[0].event.commenceTime) !== Date.parse(selected.providerTipoffUTC)) fail('APPROVED_IDENTITY_CHANGED_NO_SPEND');
  const fresh = await deps.preflightNBAResearch([binding.matched[0].event], [...MARKETS], 6);
  const refresh = fresh.games?.[0];
  if (!fresh.completeWithinBudget || fresh.games.length !== 1 || refresh.eventId !== selected.eventId
    || !Array.isArray(refresh.refreshMarkets) || new Set(refresh.refreshMarkets).size !== refresh.refreshMarkets.length
    || refresh.refreshMarkets.some(market => !MARKETS.includes(market))
    || fresh.expectedCredits !== refresh.refreshMarkets.length * 2 || fresh.expectedCredits > 6) fail('APPROVED_PREFLIGHT_EXCEEDED_NO_SPEND');
  validatePlan(plan, now());
  assertAllowance(await deps.readOddsSpendAllowance('nba'));
  report.preflightCredits = fresh.expectedCredits;
  save();
  const token = deps.nbaFullSlatePlanToken({ date, estimatedCredits: fresh.expectedCredits,
    games: [{ gameId: selected.gameId, eventId: selected.eventId, refreshMarkets: refresh.refreshMarkets }] });
  const body = { messages: [{ role: 'user', content: `Best NBA plays ${date}` }], researchSessionId: null,
    refreshApproval: { sport: 'nba', date, maxCredits: fresh.expectedCredits, maxGames: 1,
      selectedGameIds: [selected.gameId], planToken: token },
    context: { sport: 'nba', date, nbaResearchFilter: { marketIds: [...MARKETS], sides: ['over', 'under'], ranking: 'BEST' } } };
  const request = new Request(authRequest.url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!authorize(request)) fail('ROUTE_AUTHENTICATION_FAILED_NO_SPEND');
  enablePaid(refresh.refreshMarkets);
  const response = await deps.post(request);
  assertHealthy();
  if (!response.ok) fail('ACTUAL_ROUTE_REJECTED_STOP_NO_RETRY');
  const payload = await response.json();
  assertHealthy();
  return payload;
}

export function redact(value, environment) {
  let text = JSON.stringify(value, null, 2);
  for (const [name, secret] of Object.entries(environment)) {
    if (/secret|token|key|password/i.test(name) && typeof secret === 'string' && secret.length >= 4) {
      text = text.replaceAll(JSON.stringify(secret).slice(1, -1), '[REDACTED]');
    }
  }
  return text.replace(/Bearer\s+[^\s"\\]+/gi, 'Bearer [REDACTED]').replace(/([?&]apiKey=)[^&\s"\\]+/gi, '$1[REDACTED]');
}

async function approvedRuntime(loaded) {
  const originalConsole = new Map(Object.keys(console).filter(key => typeof console[key] === 'function').map(key => [key, console[key]]));
  for (const key of originalConsole.keys()) console[key] = () => {};
  const transport = globalThis.fetch;
  const hooks = [];
  let execution;
  try {
    const secret = runtimeBearer(process.env);
    process.env.OPENAI_API_KEY = '';
    process.env.PAID_RESEARCH_PRIVATE_DEPLOYMENT = 'false';
    for (const name of ['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH']) process.env[name] = 'false';
    process.env.NBA_FULL_SLATE_PAID_RESEARCH = 'true';
    for (const [name, cap] of [['ODDS_REFRESH_MAX_NBA_SEARCH_CREDITS', 6], ['ODDS_REFRESH_MAX_DAILY_CREDITS', 70]]) {
      const current = process.env[name];
      if (current && (!/^\d+$/.test(current) || !Number.isSafeInteger(Number(current)) || Number(current) < 1)) fail('INVALID_RUNTIME_BUDGET_NO_SPEND');
      process.env[name] = String(Math.min(Number(current || cap), cap));
    }
    const storageURL = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
    const storage = new URL(storageURL);
    if (storage.protocol !== 'https:' || storage.username || storage.password || storage.search || storage.hash
      || !/^\/?$/.test(storage.pathname) || ['api.the-odds-api.com', 'site.api.espn.com', 'site.web.api.espn.com'].includes(storage.hostname)) fail('EXACT_STORAGE_ORIGIN_REQUIRED_NO_SPEND');
    execution = createExecution(loaded);
    const boundary = createNetworkBoundary({ plan: loaded.plan, ...execution, transport, storageOrigin: storage.origin });
    globalThis.fetch = boundary.fetch;
    const { installLocalTypeScriptLoader } = await import('./verify-nba-seasonal-research.mjs');
    hooks.push(installLocalTypeScriptLoader());
    hooks.push(registerHooks({ resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return nextResolve('next/server.js', context);
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
        if (candidate.pathname.startsWith(ROOT) && existsSync(candidate)) return nextResolve(candidate.href, context);
      }
      return nextResolve(specifier, context);
    } }));
    const { isPaidResearchRequestAuthorized } = await import('../lib/odds/paidAuthorization.ts');
    const payload = await runCanonicalResearch({ plan: loaded.plan, secret, authorize: isPaidResearchRequestAuthorized,
      ...execution, enablePaid: boundary.enablePaid, assertHealthy: boundary.assertHealthy, loadDependencies: async () => {
        const schedule = await import('../lib/nba/schedule.ts');
        const client = await import('../lib/odds/client.ts');
        const ledger = await import('../lib/odds/autoRefreshLedger.ts');
        const preflight = await import('../lib/nba/prediction/researchPreflight.ts');
        return { ...schedule, ...client, ...ledger, ...preflight, post: async request => {
          const { POST } = await import('../app/api/ai/chat/route.ts');
          return POST(request);
        } };
      } });
    execution.writeResult(redact(payload, { ...process.env, operatorSecret: secret }));
    execution.report.status = 'COMPLETED_ACTUAL_ROUTE';
  } catch {
    if (execution) execution.report.status = 'FAILED_STOPPED_SANITIZED_NO_RETRY';
    fail('APPROVED_RUNTIME_FAILED_SANITIZED_NO_RETRY');
  } finally {
    globalThis.fetch = transport;
    for (const hook of hooks.reverse()) hook.deregister();
    try {
      if (execution) { execution.report.completedAt = new Date().toISOString(); execution.save(); }
    } finally { for (const [key, method] of originalConsole) console[key] = method; }
  }
}

export async function main(args = process.argv.slice(2), dependencies = {}) {
  const options = parseArguments(args);
  const loaded = loadPlan(options['--plan']);
  if (options['--check']) {
    let integrity = false;
    try { assertApprovedNBAResearchInventory(); integrity = true; } catch {}
    console.log(JSON.stringify({ status: 'CHECK_ONLY_NOT_APPROVED_NOT_EXECUTED', planSHA256: loaded.hash,
      checkedAt: new Date().toISOString(), expiresAt: loaded.plan.expiresAt,
      planValidNow: loaded.valid, inventoryMatches: integrity, maxCredits: 6, maximumPaidRequests: 1,
      priorCredits: 12, ceiling: 70, remainingAfterPrior: 58, readyToExecute: false,
      blockers: [...(!loaded.valid ? ['PLAN_INVALID_OR_EXPIRED_REFRESH_PROPOSAL_REQUIRED'] : []),
        ...(!integrity ? ['APPROVED_INVENTORY_MISMATCH'] : []), 'EXPLICIT_APPROVAL_AND_OPERATOR_AUTHORITY_REQUIRED'] }, null, 2));
    return;
  }
  validatePlan(loaded.plan);
  if (options['--plan-sha256'] !== loaded.hash) fail('MATCHING_PLAN_APPROVAL_REQUIRED_NO_SPEND');
  assertApprovedNBAResearchInventory();
  if (existsSync(resolve(loaded.stateDirectory, 'execution.json'))) fail('PLAN_ALREADY_USED_NO_RETRY');
  if (options['--runtime']) return approvedRuntime(loaded);
  const prompt = dependencies.prompt ?? promptOperatorSecret;
  const launch = dependencies.launch ?? execFileSync;
  const secret = validateOperatorSecret(await prompt());
  validatePlan(loaded.plan);
  const reread = loadPlan(loaded.path);
  if (reread.hash !== loaded.hash) fail('PLAN_CHANGED_DURING_PROMPT_NO_SPEND');
  try {
    launch('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run', '--environment', 'production',
      '--project', PROJECT, '--scope', 'deepside', '--', process.execPath, fileURLToPath(import.meta.url),
      `--plan=${loaded.path}`, '--runtime', '--approve-max-credits=6', `--plan-sha256=${loaded.hash}`],
    { cwd: ROOT, timeout: 600000, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1048576,
      env: runtimeEnvironment({ ...process.env, PAID_RESEARCH_OPERATOR_SECRET: secret }) });
  } catch { fail('APPROVED_LAUNCH_FAILED_SANITIZED_NO_RETRY'); }
  console.log(JSON.stringify({ status: 'APPROVED_CHILD_FINISHED', planSHA256: loaded.hash }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { await main(); } catch { console.error('CONTROLLED_NBA_RUN_BLOCKED_SANITIZED_NO_RETRY'); process.exitCode = 1; }
}