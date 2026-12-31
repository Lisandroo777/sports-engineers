import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const workspaceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = process.env.NBA_CURRENT_BROWSER_SOURCE ? resolve(process.env.NBA_CURRENT_BROWSER_SOURCE) : workspaceRoot;
assert.ok(root === workspaceRoot || /^\/private\/tmp\/deepside-private-preview-[A-Za-z0-9-]+\/source$/.test(root),
  'ISOLATED_CANDIDATE_SOURCE_REQUIRED');
const distDir = root === workspaceRoot ? process.env.NEXT_DIST_DIR || '.next-nba-current-verification' : '.next';
assert.ok(/^\.next(?:-[A-Za-z0-9_-]+)?$/.test(distDir), 'ISOLATED_BUILD_DIRECTORY_REQUIRED');
const fixturePath = process.env.NBA_CURRENT_BROWSER_FIXTURE;
assert.ok(fixturePath?.startsWith('/private/tmp/deepside-v1-workflow-performance-'), 'ISOLATED_FIXTURE_REQUIRED');
const fixture = JSON.parse(await readFile(fixturePath, 'utf8'));
const syntheticClockStartMs = fixture.syntheticClockStart ? Date.parse(fixture.syntheticClockStart) : null;
const syntheticClockWallStartMs = syntheticClockStartMs === null ? null : Date.now();
if (fixture.slateStart?.creditCeiling > 300) {
  assert.ok([450, 600, 900].includes(fixture.slateStart.creditCeiling), 'SYNTHETIC_BUDGET_VALUE_INVALID');
  assert.notEqual(root, workspaceRoot, 'SYNTHETIC_BUDGET_REQUIRES_ISOLATED_SOURCE');
  assert.equal(await realpath(root), root, 'SYNTHETIC_BUDGET_SOURCE_MUST_NOT_BE_SYMLINK');
  assert.equal(fixture.redisSocket, join(dirname(fixturePath), 'redis', 'redis.sock'), 'SYNTHETIC_BUDGET_REQUIRES_ISOLATED_LEDGER');
}
const { chromium } = createRequire(import.meta.url)('/private/tmp/deepside-purchase-browser/node_modules/playwright-core');
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
const origin = `https://localhost:${port}`;
const token = createHash('sha256').update('isolated-current-browser-token').digest('hex');
const key = join(dirname(fixturePath), 'browser-key.pem');
const cert = join(dirname(fixturePath), 'browser-cert.pem');
await execute('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-keyout', key, '-out', cert, '-subj', '/CN=localhost'], { timeout: 15000 });
const operatorNow = syntheticClockStartMs ?? Date.now();
assert.ok(Number.isFinite(operatorNow), 'ISOLATED_SYNTHETIC_CLOCK_INVALID');
const operator = { version: 1, subject: 'F8cWoMql0tqKB80Bpx4ua5Aa', origin, issuedAtMs: operatorNow,
  expiresAtMs: operatorNow + 3600000, permission: 'nba-research-only' };
if (!fixture.slateStart) await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'SET',
  `nba:operator:{nba-operator-session}:session:${createHash('sha256').update(token).digest('hex')}`,
  JSON.stringify(operator)], { timeout: 10000 });
const env = { HOME: process.env.HOME, PATH: process.env.PATH, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
  NEXT_DIST_DIR: distDir, NBA_CURRENT_BROWSER_FIXTURE: fixturePath,
  KV_REST_API_URL: 'https://isolated-current-kv.test', KV_REST_API_TOKEN: 'isolated-local-test',
  BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_localtest_isolatedtestonly',
  VERCEL_ENV: 'preview', DEEPSIDE_PREVIEW_STORAGE_NAMESPACE: fixture.storageNamespace ?? 'current-browser-test',
  NBA_OPERATOR_SESSIONS_ENABLED: 'true', NBA_OPERATOR_VERCEL_USER_ID: operator.subject,
  NBA_OPERATOR_VERCEL_USERNAME: 'lisandroo777',
  PAID_RESEARCH_OPERATOR_SECRET: fixture.slate || fixture.slateStart ? 'synthetic-workflow-operator-not-a-live-secret'
    : createHash('sha256').update('isolated-browser-test-only').digest('hex'),
  NBA_MANUAL_SINGLE_GAME_RESEARCH: 'false', NBA_V1_SYNTHETIC_PREVIEW: 'false', NBA_V1_HOSTED_SYNTHETIC_PROOF: 'false' };
if (syntheticClockWallStartMs !== null) env.NBA_SYNTHETIC_CLOCK_WALL_START_MS = String(syntheticClockWallStartMs);
if (process.env.NBA_SYNTHETIC_REDIS_TRACE === 'true') env.NBA_SYNTHETIC_REDIS_TRACE = 'true';
for (const name of ['THE_ODDS_API_KEY', 'ODDS_API_KEY', 'OPENAI_API_KEY', 'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN', 'DEEPSIDE_SHARED_ACQUISITION_REDIS_URL', 'DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN']) env[name] = '';
for (const name of ['ODDS_AUTO_REFRESH', 'NBA_ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_FULL_SLATE_PAID_RESEARCH',
  'NBA_PROSPECTIVE_COLLECTION_ENABLED', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT']) env[name] = 'false';
if (fixture.slate || fixture.slateStart) Object.assign(env, {
  NBA_V1_SLATE_SEARCH: 'true', THE_ODDS_API_KEY: 'syntheticProviderKey123456789',
  V1_DISCOVERY_OPERATOR_SECRET: 'synthetic-discovery-operator-not-a-live-secret',
  V1_DISCOVERY_EVIDENCE_SECRET: 'synthetic-discovery-evidence-not-a-live-secret',
});
if (fixture.slateStart) Object.assign(env, {
  NBA_FULL_SLATE_PAID_RESEARCH: 'true', VERCEL_BLOB_API_URL: 'https://isolated-current-blob.test',
  DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256: createHash('sha256').update('https://isolated-current-kv.test').digest('hex'),
  DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE: 'deepside:odds:auto:v2:',
  ...(fixture.slateStart.creditCeiling > 300 ? {
    DEEPSIDE_SYNTHETIC_WORKFLOW_ONLY: 'true',
    NBA_SYNTHETIC_WORKFLOW_CREDIT_LIMIT: String(fixture.slateStart.creditCeiling),
  } : {}),
  ...(fixture.slateStart.worker ? { NBA_V1_DURABLE_WORKER_SEARCH: 'true', DEEPSIDE_LOCAL_NBA_WORKER: 'true' } : {}),
  ...(fixture.slateStart.snapshot ? { NBA_V1_VERIFIED_RANKING_SNAPSHOT: 'true' } : {}),
  ...(fixture.slateStart.boundedFresh ? { NBA_V1_BOUNDED_FRESH_CAPTURE: 'true' } : {}),
  ...(fixture.slateStart.intelligenceArchiveDirectory
    ? { NBA_GAME_INTELLIGENCE_ARCHIVE: fixture.slateStart.intelligenceArchiveDirectory } : {}),
  ...(fixture.slateStart.checkpointReuse ? { NBA_SYNTHETIC_WORKER_TRACE: 'true' } : {}),
});
if (fixture.slateStart?.boundedFresh) {
  assert.equal(fixture.slateStart.games.length, 1, 'BOUNDED_SINGLE_GAME_FIXTURE_REQUIRED');
  assert.equal(fixture.slateStart.snapshot, true, 'BOUNDED_SNAPSHOT_REQUIRED');
}
if (fixture.slateStart?.creditCeiling > 300) {
  const syntheticBudgetEnv = {
    NBA_CURRENT_BROWSER_FIXTURE: fixturePath,
    DEEPSIDE_SYNTHETIC_WORKFLOW_ONLY: 'true',
    NBA_SYNTHETIC_WORKFLOW_CREDIT_LIMIT: String(fixture.slateStart.creditCeiling),
    THE_ODDS_API_KEY: 'syntheticProviderKey123456789',
    ODDS_API_KEY: '',
    KV_REST_API_URL: 'https://isolated-current-kv.test',
    VERCEL_BLOB_API_URL: 'https://isolated-current-blob.test',
    BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_localtest_isolatedtestonly',
    VERCEL_ENV: 'preview',
  };
  Object.assign(env, syntheticBudgetEnv);
  Object.assign(process.env, syntheticBudgetEnv);
}
const bootstrap = `const next=require('next');const fs=require('node:fs');const https=require('node:https');
console.log('CURRENT_RUNTIME_FLAGS',JSON.stringify({slateSearch:process.env.NBA_V1_SLATE_SEARCH,
durableWorker:process.env.NBA_V1_DURABLE_WORKER_SEARCH,rankingSnapshot:process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT,
operatorSessions:process.env.NBA_OPERATOR_SESSIONS_ENABLED,preview:process.env.VERCEL_ENV}));
const app=next({dev:false,dir:${JSON.stringify(root)},hostname:'localhost',port:${port}});app.prepare().then(()=>{
const handler=app.getRequestHandler();const server=https.createServer({key:fs.readFileSync(${JSON.stringify(key)}),
cert:fs.readFileSync(${JSON.stringify(cert)})},(request,response)=>{
const path=new URL(request.url,'https://localhost').pathname;console.log('CURRENT_HTTP_REQUEST_START',request.method,path);
response.on('finish',()=>console.log('CURRENT_HTTP_RESPONSE_FINISH',request.method,path,response.statusCode));
response.on('close',()=>{if(!response.writableFinished)console.log('CURRENT_HTTP_RESPONSE_CLOSED',request.method,path,response.statusCode)});
return handler(request,response);
});server.listen(${port},'127.0.0.1',()=>console.log('CURRENT_BROWSER_READY'));});`;
let server;
let worker;
let output = '';
async function startWorker() {
  worker = spawn(process.execPath, [...(fixture.slateStart?.boundedFresh ? ['--max-old-space-size=128'] : []),
    '--import', join(workspaceRoot, 'scripts/nba-current-publication-browser-preload.mjs'),
    join(root, 'scripts/run-nba-full-slate-worker.mjs')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  worker.stdout.on('data', chunk => { output = (output + String(chunk)).slice(-16000); });
  worker.stderr.on('data', chunk => { output = (output + String(chunk)).slice(-16000); });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('SYNTHETIC_WORKER_START_TIMEOUT')), 30000);
    worker.stdout.on('data', chunk => {
      if (String(chunk).includes('NBA_LOCAL_WORKER_READY')) { clearTimeout(timer); resolve(); }
    });
    worker.once('error', error => { clearTimeout(timer); reject(error); });
    worker.once('exit', () => { clearTimeout(timer); reject(new Error('SYNTHETIC_WORKER_EXITED')); });
  });
}
async function start() {
  server = spawn(process.execPath, [...(fixture.slateStart?.boundedFresh ? ['--max-old-space-size=128'] : []),
    '--import', join(workspaceRoot, 'scripts/nba-current-publication-browser-preload.mjs'),
    '-e', bootstrap], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CURRENT_BROWSER_START_TIMEOUT')), 60000);
    const inspect = chunk => {
      output = (output + String(chunk)).slice(-16000);
      if (String(chunk).includes('CURRENT_BROWSER_READY')) { clearTimeout(timer); resolve(); }
    };
    server.stdout.on('data', inspect); server.stderr.on('data', inspect);
    server.once('error', error => { clearTimeout(timer); reject(error); });
    server.once('exit', () => { clearTimeout(timer); reject(new Error('CURRENT_BROWSER_SERVER_EXITED')); });
  });
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, 'exit');
  server.kill('SIGTERM');
  const timer = setTimeout(() => server.kill('SIGKILL'), 5000);
  await exited; clearTimeout(timer);
}
async function reportStageTimings() {
  const { stdout } = await execute(fixture.redisCli, ['-s', fixture.redisSocket, '--scan', '--pattern', '*nba:manual:diagnostics:v1:*']);
  const keys = stdout.trim().split('\n').filter(Boolean);
  const summaries = new Map();
  const unmatchedDiagnostics = [];
  const failures = [];
  for (const key of keys) {
    const runId = key.slice(key.lastIndexOf(':') + 1);
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(runId)) {
      throw new Error('INVALID_DIAGNOSTIC_RUN_ID');
    }
    const result = await execute(fixture.redisCli, ['-s', fixture.redisSocket, '--json', 'LRANGE', key, '0', '-1']);
    const entries = JSON.parse(result.stdout);
    const attempts = new Map();
    for (const raw of entries) {
      const event = JSON.parse(raw);
      const attempt = attempts.get(event.attemptId) ?? { start: null, completion: null };
      if (event.state === 'unknown') attempt.start = event;
      else attempt.completion = event;
      attempts.set(event.attemptId, attempt);
    }
    for (const [attemptId, attempt] of attempts) {
      const event = attempt.completion;
      const stage = event?.stage ?? attempt.start?.stage;
      const summary = summaries.get(stage) ?? { stage, succeeded: 0, failed: 0, unknown: 0, totalMs: 0, maxMs: 0 };
      if (!event) {
        const unmatched = { runId, stage, attemptId, timestampMs: attempt.start.timestampMs };
        summary.unknown += 1;
        if (stage === 'PUBLISH') {
          const publication = await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'EXISTS',
            `nba:prediction:v1:durable-publication:run:${runId}`], { timeout: 10000 });
          unmatched.publicationRecordPresent = Number(publication.stdout.trim()) === 1;
        }
        unmatchedDiagnostics.push(unmatched);
      } else {
        summary[event.state] += 1;
        summary.totalMs += event.durationMs;
        summary.maxMs = Math.max(summary.maxMs, event.durationMs);
        if (event.state === 'failed') failures.push({ runId, stage, attemptId, failureCode: event.failureCode ?? null });
      }
      summaries.set(stage, summary);
    }
  }
  const report = { runsWithDiagnostics: keys.length, stages: [...summaries.values()], failures, unmatchedDiagnostics, timingsOverlap: true };
  await writeFile(join(dirname(fixturePath), `browser-stage-timings-${fixture.slateStart.games.length}.json`), JSON.stringify(report, null, 2));
  console.log('SYNTHETIC_BROWSER_STAGE_TIMINGS', JSON.stringify(report));
}
let browser;
let linkedDependencies = false;
function verifyResearch(presentation) {
  const keys = new Set();
  for (const pick of presentation.picks) {
    const odds = pick.pricing.americanOdds;
    assert.ok(Number.isInteger(odds) && (odds >= 100 || odds <= -100 && odds >= -600));
    assert.equal(pick.disposition, 'RESEARCH_ONLY');
    assert.equal(pick.metrics.trueProbability, null);
    assert.equal(pick.metrics.evPercent, null);
    assert.ok(!['NUKE', 'ELITE', 'SHARP', 'EDGE'].includes(pick.tierDecision?.pickTier));
    assert.ok(pick.researchEvidence.some(entry => entry.source?.startsWith('https://')));
    const selection = JSON.stringify([pick.subject.gameId, pick.subject.player?.id, pick.subject.market]);
    assert.ok(!keys.has(selection), 'DUPLICATE_RESEARCH_SELECTION');
    keys.add(selection);
    const model = pick.provisionalModel;
    if (model) {
      assert.equal(model.validationStatus, 'UNVALIDATED');
      assert.equal(model.provenance.originalInputReproduced, true);
      assert.ok(Number.isFinite(model.expectedStat));
      assert.ok(Number.isFinite(model.statUncertainty) && model.statUncertainty >= 0);
      if (model.evPercent != null) {
        const side = pick.subject.market.side;
        const win = model.probabilities[side];
        const loss = model.probabilities[side === 'over' ? 'under' : 'over'];
        const expected = (win * (odds > 0 ? odds / 100 : 100 / -odds) - loss) * 100;
        assert.ok(Math.abs(expected - model.evPercent) < 0.000001, 'PROVISIONAL_EV_PRICE_MISMATCH');
      }
    }
  }
}
try {
  if (root !== workspaceRoot) {
    const dependencies = join(root, 'node_modules');
    try {
      await symlink(join(workspaceRoot, 'node_modules'), dependencies, 'dir');
      linkedDependencies = true;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const actual = await realpath(dependencies);
      const workspaceDependencies = await realpath(join(workspaceRoot, 'node_modules'));
      if (actual !== workspaceDependencies) {
        assert.ok(/^\/private\/tmp\/deepside-private-preview-[A-Za-z0-9-]+\/source\/node_modules-build$/.test(actual),
          'ISOLATED_CANDIDATE_DEPENDENCIES_CONFLICT');
      }
    }
  }
  await start();
  if (fixture.slateStart?.worker) {
    await startWorker();
  }
  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
  if (fixture.syntheticClockStart) {
    await context.addInitScript(({ start, wallStart }) => {
      const NativeDate = Date;
      const simulatedStart = NativeDate.parse(start);
      const wallNow = NativeDate.now.bind(NativeDate);
      const currentTime = () => simulatedStart + wallNow() - wallStart;
      const SyntheticDate = new Proxy(NativeDate, {
        apply: () => new NativeDate(currentTime()).toString(),
        construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [currentTime()], newTarget),
      });
      Object.defineProperty(SyntheticDate, 'now', { value: currentTime });
      globalThis.Date = SyntheticDate;
    }, { start: fixture.syntheticClockStart, wallStart: syntheticClockWallStartMs });
  }
  if (!fixture.slateStart) await context.addCookies([{ name: '__Host-deepside_operator', value: token, url: origin,
    httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const pendingSlate = fixture.slate ?? (fixture.slateStart?.diagnosticExecutionId ? {
    version: 1, executionId: fixture.slateStart.diagnosticExecutionId, input: {
      messages: [{ role: 'user', content: 'Best NBA plays of the day' }], researchSessionId: null,
      context: { sport: 'nba', date: fixture.date,
        nbaResearchFilter: { marketIds: fixture.slateStart.markets, sides: ['over', 'under'], ranking: 'BEST' } },
    },
  } : null);
  if (pendingSlate) {
    await context.addInitScript(pending => {
      if (!sessionStorage.getItem('isolated-slate-recovery-seeded')) {
        sessionStorage.setItem('isolated-slate-recovery-seeded', 'true');
        sessionStorage.setItem('deepside.nba-slate-execution.v1', JSON.stringify(pending));
      }
    }, pendingSlate);
  }
  const page = await context.newPage();
  if (fixture.slateStart) {
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
  }
  let latestRankingsResponse;
  let operatorApprovals = 0;
  const approvedPlanTokens = [];
  const operatorBrokerRequests = [];
  let authenticationPlan;
  const scopedAssertions = [];
  const grantedExecutions = new Map();
  const passkeyVerifications = [];
  let checkingPasskeyReplay = false;
  let rankingQuoteRefreshes = 0;
  let interruptedCheckpoint;
  page.on('pageerror', error => console.error('SYNTHETIC_BROWSER_PAGE_ERROR', error.message));
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/ai/chat' || url.hostname === '127.0.0.1') {
      console.error('SYNTHETIC_BROWSER_REQUEST_FAILED', JSON.stringify({
        method: request.method(), path: url.pathname, error: request.failure()?.errorText ?? null,
      }));
    }
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/ai/chat' && request.method() === 'POST') {
      const payload = request.postDataJSON();
      console.log('SYNTHETIC_CHAT_REQUEST', JSON.stringify({
        executionId: payload?.v1SlateExecutionId ?? null,
        refreshFrom: payload?.v1SlateRefreshFromExecutionId ?? null,
        query: payload?.messages?.at(-1)?.content?.slice(0, 100) ?? null,
        sport: payload?.context?.sport ?? null, date: payload?.context?.date ?? null,
        marketCount: payload?.context?.nbaResearchFilter?.marketIds?.length ?? null,
        cacheOnly: payload?.cacheOnly ?? null, hasRefreshApproval: Boolean(payload?.refreshApproval),
        hasResearchSessionId: Boolean(payload?.researchSessionId),
        operatorGrant: Boolean(request.headers()['x-deepside-nba-operator-grant']),
      }));
      if (request.headers()['x-deepside-nba-operator-grant']) {
        assert.ok(payload?.v1SlateExecutionId, 'GRANT_REQUIRES_EXACT_EXECUTION');
        const count = (grantedExecutions.get(payload.v1SlateExecutionId) ?? 0) + 1;
        grantedExecutions.set(payload.v1SlateExecutionId, count);
        assert.equal(count, 1, 'RECOVERY_MUST_NOT_RESEND_GRANT');
      }
    } else if (url.pathname === '/api/nba/operator-passkey' && request.method() === 'POST') {
      const body = request.postDataJSON();
      if (body.action === 'authenticate-begin') authenticationPlan = body.plan;
      if (body.action === 'authenticate-finish' && authenticationPlan && !checkingPasskeyReplay) scopedAssertions.push(body);
    } else if (url.hostname === '127.0.0.1') {
      operatorBrokerRequests.push(`${request.method()}:${url.pathname}`);
      console.log('SYNTHETIC_OPERATOR_BROKER_REQUEST', `${request.method()}:${url.pathname}`);
    }
  });
  page.on('response', response => {
    const url = new URL(response.url());
    if (fixture.slateStart && !checkingPasskeyReplay && url.pathname === '/api/nba/operator-passkey'
      && response.request().postDataJSON()?.action === 'authenticate-finish') {
      const body = response.request().postDataJSON();
      if (scopedAssertions.some(assertion => assertion.requestId === body.requestId)) {
        const verified = response.json().then(payload => {
          assert.equal(response.status(), 200, 'SCOPED_PASSKEY_SERVER_VERIFICATION_REQUIRED');
          assert.ok(typeof payload.grant === 'string' && payload.grant.length > 0);
        });
        void verified.catch(() => {});
        passkeyVerifications.push(verified);
      }
    }
    if (url.pathname === '/api/nba/operator-session') {
      void response.json().then(payload => console.log('SYNTHETIC_OPERATOR_SESSION',
        JSON.stringify({ status: response.status(), authorized: payload?.authorized === true }))).catch(() => {});
    }
    if (url.pathname === '/api/nba/research/rankings') latestRankingsResponse = response;
    if (url.pathname === '/api/ai/chat' && response.request().method() === 'POST') {
      const request = response.request().postDataJSON();
      void response.json().then(payload => console.log('SYNTHETIC_CHAT_RESPONSE', JSON.stringify({
        status: response.status(), executionId: request?.v1SlateExecutionId ?? null,
        refreshFrom: request?.v1SlateRefreshFromExecutionId ?? null, code: payload?.code ?? null,
        planId: payload?.v1SlatePlan?.executionId ?? null,
        progress: payload?.progress ? { status: payload.progress.status, total: payload.progress.total,
          published: payload.progress.published, researchReady: payload.progress.researchReady,
          failed: payload.progress.failed } : null,
        meta: payload?.meta ? { quoteRefreshRequired: payload.meta.quoteRefreshRequired,
          sport: payload.meta.sport, slateExecutionComplete: payload.meta.slateExecutionComplete,
          partialCoverage: payload.meta.partialCoverage } : null,
        reply: typeof payload?.reply === 'string' ? payload.reply.slice(0, 180) : null,
        error: payload?.error ?? null, failures: payload?.failures ?? null,
        estimatedCredits: payload?.estimatedCredits ?? null, estimatedRequests: payload?.estimatedRequests ?? null,
      }))).catch(() => {});
    }
  });
  if (fixture.slateStart) {
    page.on('dialog', async dialog => {
      try {
        assert.equal(dialog.type(), 'confirm');
        const plan = authenticationPlan;
        assert.ok(plan, 'SCOPED_PASSKEY_PLAN_REQUIRED');
        assert.equal(plan.date, fixture.date);
        assert.equal(plan.games.length, fixture.slateStart.games.length);
        assert.deepEqual([...plan.markets].sort(), [...fixture.slateStart.markets].sort());
        assert.deepEqual([...plan.regions].sort(), ['us', 'us2']);
        assert.deepEqual(plan.games.map(game => game.gameId).sort(),
          fixture.slateStart.games.map(game => game.id).sort());
        assert.equal(plan.estimatedCredits, plan.games.reduce((sum, game) => sum + game.refreshMarkets.length * 2, 0));
        assert.equal(plan.estimatedRequests, plan.games.filter(game => game.refreshMarkets.length).length);
        if (!operatorApprovals && !plan.quoteRefresh) {
          assert.equal(plan.estimatedCredits, fixture.slateStart.games.length * fixture.slateStart.markets.length * 2);
        }
        const message = dialog.message();
        assert.ok(message.includes(`Date: ${plan.date}`));
        assert.ok(message.includes(`Maximum: ${plan.estimatedCredits} credits, ${plan.estimatedRequests} request(s)`));
        assert.ok(message.includes(`Plan: ${plan.planToken}`));
        assert.ok(message.includes(`Markets: ${plan.markets.join(', ')}`));
        assert.ok(message.includes(`Regions: ${plan.regions.join(', ')}`));
        for (const game of plan.games) {
          const expected = fixture.slateStart.games.find(candidate => candidate.id === game.gameId);
          assert.equal(game.eventId, expected.eventId);
          assert.ok(message.includes(`${game.gameId} / ${game.eventId}: ${game.refreshMarkets.join(', ')}`));
          assert.ok(message.includes(game.matchup));
          assert.ok(message.includes(game.commenceTime));
        }
        operatorApprovals++;
        approvedPlanTokens.push(plan.planToken);
        await dialog.accept();
      } catch (error) {
        await dialog.dismiss();
        console.error('SYNTHETIC_PASSKEY_CONSENT_FAILED', error.message);
        throw error;
      }
    });
  }
  if (fixture.slateStart && !fixture.slateStart.diagnosticExecutionId) {
    const workflowTimeoutMs = Math.max(1800000, fixture.slateStart.games.length * 180000);
    await page.goto(`${origin}/ai?sport=nba&date=${fixture.date}`, { waitUntil: 'domcontentloaded' });
    const enrollmentResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/operator-passkey'
      && response.request().postDataJSON()?.action === 'enroll-begin');
    await page.getByRole('button', { name: 'Set up passkey', exact: true }).click();
    const enrollment = await enrollmentResponse;
    assert.equal(enrollment.status(), 200);
    const enrollmentBody = await enrollment.json();
    assert.match(enrollmentBody.code, /^[a-f0-9]{64}$/);
    // The sole out-of-band approval is written only to the fixture's isolated Redis.
    assert.equal(fixture.redisSocket, join(dirname(fixturePath), 'redis', 'redis.sock'));
    await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'SET',
      `nba:passkey:{nba-passkey}:approval:${createHash('sha256').update(enrollmentBody.code).digest('hex')}`,
      origin, 'PX', '600000'], { timeout: 10000 });
    const enrolledResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/operator-passkey'
      && response.request().postDataJSON()?.action === 'enroll-finish');
    await page.getByRole('button', { name: 'Finish passkey setup', exact: true }).click();
    const enrolled = await enrolledResponse;
    assert.equal(enrolled.status(), 200);
    assert.equal((await enrolled.json()).enrolled, true);
    const loginResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/operator-passkey'
      && response.request().postDataJSON()?.action === 'authenticate-finish');
    await page.getByRole('button', { name: 'Activate with passkey', exact: true }).click();
    const login = await loginResponse;
    assert.equal(login.status(), 200);
    assert.equal((await login.json()).authorized, true);
    await page.getByText('Operator session active · research-only', { exact: true }).waitFor();
    if (!fixture.slateStart.diagnosticExecutionId) {
      assert.equal(await page.evaluate(() => sessionStorage.getItem('deepside.nba-slate-execution.v1')), null);
    }
    await page.getByPlaceholder('Ask anything...').fill(`Best NBA plays on ${fixture.date}`);
    const prepared = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ai/chat'
      && response.request().method() === 'POST' && !response.request().postDataJSON()?.v1SlateExecutionId, { timeout: 180000 });
    const finishedExecution = async response => {
      if (new URL(response.url()).pathname !== '/api/ai/chat' || response.request().method() !== 'POST'
        || !response.request().postDataJSON()?.v1SlateExecutionId || response.status() === 202) return false;
      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('Response body is not available for a response that was navigated away from')) throw error;
        console.warn('Synthetic browser navigation interrupted an in-flight response; waiting for its replacement.');
        return false;
      }
      return payload.code !== 'NBA_SLATE_WORKER_IN_PROGRESS'
        && (response.ok() || payload.code !== 'NBA_SLATE_RECOVERY_IN_PROGRESS');
    };
    let initialExecutionId;
    const restartPoint = fixture.slateStart.refreshLifecycle && fixture.slateStart.worker && !fixture.slateStart.expireEvidence
      && !fixture.slateStart.checkpointReuse
      ? page.waitForResponse(async response => {
        if (new URL(response.url()).pathname !== '/api/ai/chat' || response.status() !== 202) return false;
        const progress = (await response.json()).progress;
        return progress?.status === 'RUNNING' && progress.published + progress.researchReady === fixture.slateStart.games.length;
      }, { timeout: workflowTimeoutMs }) : null;
    void restartPoint?.catch(() => {});
    const searchStartedAt = Date.now();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    const preparation = await prepared;
    const timings = { preparationMs: Date.now() - searchStartedAt, rankingsMs: {}, rankingStages: {} };
    const saveTimings = () => writeFile(join(dirname(fixturePath), `browser-delivery-timings-${fixture.slateStart.games.length}.json`),
      JSON.stringify(timings, null, 2));
    await saveTimings();
    const plan = await preparation.json();
    initialExecutionId = plan.v1SlatePlan?.executionId;
    if (fixture.slateStart.games.length * fixture.slateStart.markets.length * 2 > fixture.slateStart.creditCeiling) {
      assert.equal(preparation.status(), 503, JSON.stringify(plan));
      assert.equal(plan.code, 'NBA_SLATE_PREPARATION_INCOMPLETE');
      assert.equal(plan.estimatedCredits, fixture.slateStart.games.length * fixture.slateStart.markets.length * 2);
      assert.equal(await page.evaluate(() => sessionStorage.getItem('deepside.nba-slate-execution.v1')), null);
      await context.close();
      console.log(JSON.stringify({ check: 'SLATE_SYNTHETIC_ALL_MARKET_BUDGET_BLOCK',
        games: fixture.slateStart.games.length, estimatedCredits: plan.estimatedCredits, paidRequests: 0 }));
    } else {
    assert.equal(preparation.status(), 200, JSON.stringify(plan));
    assert.ok(plan.v1SlatePlan?.executionId);
    let firstExecution;
    try {
      firstExecution = await page.waitForRequest(request => new URL(request.url()).pathname === '/api/ai/chat'
        && request.method() === 'POST' && request.postDataJSON()?.v1SlateExecutionId === plan.v1SlatePlan.executionId,
      { timeout: 60000 });
    } catch (error) {
      const alerts = await page.getByRole('alert').allTextContents().catch(() => []);
      throw new Error(`SYNTHETIC_EXECUTION_DISPATCH_FAILED:${JSON.stringify({
        plan: { estimatedCredits: plan.v1SlatePlan.estimatedCredits,
          gameCount: plan.v1SlatePlan.games?.length, marketCount: plan.v1SlatePlan.markets?.length,
          expiresInMs: plan.v1SlatePlan.expiresAt - Date.now() },
        operatorApprovals, operatorBrokerRequests: operatorBrokerRequests.slice(-8),
        alerts: alerts.map(alert => alert.slice(0, 240)),
        timeout: error instanceof Error && error.name === 'TimeoutError',
      })}`);
    }
    assert.equal(firstExecution.postDataJSON()?.v1SlateExecutionId, plan.v1SlatePlan.executionId);
    const executionResponse = page.waitForResponse(finishedExecution, { timeout: workflowTimeoutMs });
    void executionResponse.catch(() => {});
    const refreshedExecution = page.waitForResponse(async response => {
      const request = response.request().postDataJSON();
      if (typeof request?.v1SlateRefreshFromExecutionId === 'string' && response.status() >= 400) return true;
      if (request?.v1SlateExecutionId === initialExecutionId && response.status() >= 400) {
        const payload = await response.json().catch(() => null);
        return payload?.code !== 'NBA_SLATE_QUOTE_REFRESH_CANDIDATE'
          && payload?.code !== 'NBA_SLATE_REFRESH_CANDIDATE';
      }
      if (!await finishedExecution(response) || !response.ok()
        || request?.v1SlateExecutionId === initialExecutionId) return false;
      const payload = await response.json();
      return payload.meta?.slateExecutionComplete === true && payload.meta?.quoteRefreshRequired !== true;
    }, { timeout: workflowTimeoutMs });
    void refreshedExecution.catch(() => {});
    const workerProgress = fixture.slateStart.worker ? page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/ai/chat' && response.request().method() === 'POST'
      && response.request().postDataJSON()?.v1SlateExecutionId === plan.v1SlatePlan.executionId
      && (response.status() === 200 || response.status() === 202 || response.status() >= 400),
    { timeout: 120000 }) : null;
    void workerProgress?.catch(() => {});
    if (workerProgress) {
      const progressResponse = await workerProgress;
      const progress = await progressResponse.json();
      if (progressResponse.status() === 202) {
        assert.equal(progress.code, 'NBA_SLATE_WORKER_IN_PROGRESS');
        assert.equal(progress.progress.total, fixture.slateStart.games.length);
        await page.getByText(new RegExp(`\\d+ of ${fixture.slateStart.games.length} games published;`)).waitFor();
      } else if (progressResponse.status() === 503
        && ['NBA_SLATE_QUOTE_REFRESH_CANDIDATE', 'NBA_SLATE_REFRESH_CANDIDATE'].includes(progress.code)) {
        assert.equal(progressResponse.status(), 503);
      } else {
        assert.equal(progressResponse.status(), 200, JSON.stringify(progress));
        assert.equal(progress.meta?.slateExecutionComplete, true, JSON.stringify(progress.meta));
        assert.equal(progress.meta?.v1Delivery, 'CURRENT_DURABLE_RESEARCH', JSON.stringify(progress.meta));
        assert.equal(progress.meta?.rankingSource, 'VERIFIED_RANKING_SNAPSHOT', JSON.stringify(progress.meta));
      }
    }
    let responsePromise = executionResponse;
    if (fixture.slateStart.interrupt || (fixture.slateStart.refreshLifecycle && !fixture.slateStart.checkpointReuse)) {
      const dispatchFile = join(dirname(fixturePath), 'synthetic-odds-dispatches');
      const deadline = Date.now() + 120000;
      for (;;) {
        try {
          if ((await readFile(dispatchFile, 'utf8')).trim()) break;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (Date.now() >= deadline) throw new Error('ISOLATED_CURRENT_ACQUISITION_TIMEOUT');
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      if (fixture.slateStart.refreshLifecycle && !fixture.slateStart.checkpointReuse) {
        const revision = fixture.slateStart.injuryRevision;
        if (revision) {
          assert.ok(revision.url && revision.body && revision.player, 'SYNTHETIC_INJURY_REVISION_INVALID');
          const overridePath = join(dirname(fixturePath), 'synthetic-public-overrides.json');
          const existingOverrides = await readFile(overridePath, 'utf8').then(JSON.parse).catch(error => {
            if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
            throw error;
          });
          await writeFile(join(dirname(fixturePath), 'synthetic-public-overrides.json'),
            JSON.stringify({ ...existingOverrides, [revision.url]: revision.body }));
        }
      }
      if (fixture.slateStart.interrupt) {
        if (fixture.slateStart.checkpointReuse) {
          assert.equal(fixture.syntheticClockStart, undefined, 'CHECKPOINT_REUSE_REQUIRES_REAL_REDIS_CLOCK');
          const markerPath = join(dirname(fixturePath), 'synthetic-interrupted-checkpoint.json');
          const deadline = Date.now() + 90000;
          let checkpoint;
          while (!checkpoint && Date.now() < deadline) {
            checkpoint = await readFile(markerPath, 'utf8').then(JSON.parse).catch(error => {
              if (error.code === 'ENOENT') return null;
              throw error;
            });
            if (!checkpoint) await new Promise(resolve => setTimeout(resolve, 100));
          }
          assert.ok(checkpoint, 'SYNTHETIC_FINDER_CHECKPOINT_REQUIRED');
          assert.equal(checkpoint.scope.player, '__FINDER_PROGRESS_0__');
          interruptedCheckpoint = checkpoint;
          const initialQuotes = (await readFile(join(dirname(fixturePath), 'synthetic-quote-times'), 'utf8'))
            .trim().split('\n').map(JSON.parse);
          assert.equal(initialQuotes.length, fixture.slateStart.games.length);
          assert.ok(initialQuotes.every(quote => !quote.reacquired && quote.quoteAt + 300000 > checkpoint.savedAt),
            'INITIAL_QUOTES_MUST_BE_VALID_AT_CHECKPOINT');
          assert.deepEqual(initialQuotes.map(quote => quote.eventId).sort(),
            fixture.slateStart.games.map(game => game.eventId).sort());
          const exited = once(worker, 'exit');
          worker.kill('SIGKILL');
          await exited;
          await rm(join(dirname(fixturePath), 'worker-checkpoint-reads'), { force: true });
          await rm(join(dirname(fixturePath), 'worker-checkpoint-read-details'), { force: true });
          const expiration = Math.max(...initialQuotes.map(quote => quote.quoteAt + 300000));
          await new Promise(resolve => setTimeout(resolve, Math.max(0, expiration + 1000 - Date.now())));
          const redisTime = JSON.parse((await execute(fixture.redisCli, ['-s', fixture.redisSocket, '--json', 'TIME'])).stdout);
          assert.ok(Number(redisTime[0]) * 1000 + Math.floor(Number(redisTime[1]) / 1000) > expiration,
            'INITIAL_QUOTES_MUST_EXPIRE_ON_REDIS_CLOCK');
          console.log('SYNTHETIC_CHECKPOINT_INTERRUPTED', JSON.stringify({
            runId: checkpoint.scope.runId, gameId: checkpoint.gameId, savedAt: checkpoint.savedAt,
            expiredAt: expiration, redisTimeMs: Number(redisTime[0]) * 1000 + Math.floor(Number(redisTime[1]) / 1000),
          }));
          await startWorker();
        } else {
          if (restartPoint) {
            await restartPoint;
            const exited = once(worker, 'exit');
            worker.kill('SIGKILL');
            await exited;
            await startWorker();
          }
          const resumed = page.waitForResponse(async response => new URL(response.url()).pathname === '/api/ai/chat'
            && response.request().method() === 'POST'
            && response.request().postDataJSON()?.v1SlateExecutionId === plan.v1SlatePlan.executionId
            && !response.request().headers()['x-deepside-nba-operator-grant']
            && await finishedExecution(response), { timeout: workflowTimeoutMs });
          void resumed.catch(() => {});
          await page.reload({ waitUntil: 'domcontentloaded' });
          responsePromise = resumed;
        }
      }
    }
    const initialResponse = await responsePromise;
    const initialPayload = await initialResponse.json();
    const refreshExpected = fixture.slateStart.refreshLifecycle
      || initialResponse.status() === 503
        && ['NBA_SLATE_QUOTE_REFRESH_CANDIDATE', 'NBA_SLATE_REFRESH_CANDIDATE'].includes(initialPayload.code)
      || initialPayload.meta?.quoteRefreshRequired === true;
    const executed = refreshExpected ? await refreshedExecution : initialResponse;
    timings.executionAndDeliveryMs = Date.now() - searchStartedAt - timings.preparationMs;
    timings.initialStages = executed.headers()['server-timing'] ?? null;
    await saveTimings();
    const body = executed === initialResponse ? initialPayload : await executed.json();
    assert.equal(executed.status(), 200, JSON.stringify(body));
    const didRefresh = executed.request().postDataJSON()?.v1SlateExecutionId !== plan.v1SlatePlan.executionId;
    if (refreshExpected) assert.equal(didRefresh, true, 'REQUIRED_QUOTE_REFRESH_NOT_DELIVERED');
    if (didRefresh) assert.ok(operatorApprovals >= 2, 'SEPARATE_REFRESH_APPROVAL_REQUIRED');
    if (fixture.slateStart.refreshLifecycle) {
      if (fixture.slateStart.expireEvidence) {
        const delayedAt = Number(await readFile(join(dirname(fixturePath), 'synthetic-evidence-expiry-delay'), 'utf8'));
        assert.ok(Number.isSafeInteger(delayedAt) && Date.now() - delayedAt >= 305000, 'EVIDENCE_EXPIRY_DELAY_REQUIRED');
      }
    } else if (!didRefresh) assert.equal(executed.request().postDataJSON()?.v1SlateExecutionId, plan.v1SlatePlan.executionId);
    assert.equal(body.meta.slateExecutionComplete, true, JSON.stringify({ reply: body.reply, meta: body.meta }));
    if (fixture.slateStart.snapshot) {
      assert.equal(body.meta.rankingSource, 'VERIFIED_RANKING_SNAPSHOT');
      if (fixture.slateStart.worker) assert.equal(body.meta.discoverySource, 'VERIFIED_RANKING_SNAPSHOT');
      const marketStates = (body.meta.nbaMarketCoverage ?? []).reduce((counts, row) => {
        counts[row.state] = (counts[row.state] ?? 0) + 1;
        return counts;
      }, {});
      const expectedMarketKeys = fixture.slateStart.games.flatMap(game =>
        fixture.slateStart.markets.map(market => `${game.id}:${market}`)).sort();
      const actualMarketKeys = (body.meta.nbaMarketCoverage ?? []).map(row => `${row.gameId}:${row.market}`).sort();
      assert.equal(actualMarketKeys.length, expectedMarketKeys.length, 'COMPLETE_MARKET_COVERAGE_REQUIRED');
      assert.deepEqual(actualMarketKeys, expectedMarketKeys, 'EVERY_GAME_MARKET_MUST_BE_REPORTED_ONCE');
      assert.equal(body.meta.partialCoverage, Boolean(fixture.slateStart.injuryRevision), JSON.stringify({
        researchComplete: body.meta.researchComplete, partialCoverage: body.meta.partialCoverage,
        snapshotExclusions: body.meta.snapshotExclusions, marketStates,
        incompleteMarkets: (body.meta.nbaMarketCoverage ?? []).filter(row => row.state !== 'RESEARCHED'
          && row.state !== 'NOT_POSTED').map(({ gameId, market, state, reason, quoteExpired, expiresAt, quoteExpiresAt }) =>
          ({ gameId, market, state, reason, quoteExpired, expiresAt, quoteExpiresAt })),
        incompleteGames: (body.meta.nbaGameCoverage ?? []).filter(game => game.state !== 'RESEARCHED'),
        reply: body.reply,
      }));
      if (!fixture.slateStart.injuryRevision) {
        assert.ok(body.meta.nbaMarketCoverage.every(market => market.state === 'RESEARCHED' || market.state === 'NOT_POSTED'),
          'CURRENT_MARKET_COVERAGE_REQUIRED');
      }
      if (fixture.slateStart.injuryRevision) {
        const affectedGame = fixture.slateStart.games[0];
        const incompleteGameMarkets = body.meta.nbaMarketCoverage.filter(row => row.gameId === affectedGame.id
          && ['h2h', 'spreads', 'totals', 'team_totals'].includes(row.market)
          && row.state === 'INCOMPLETE' && row.reason === 'GAME_LINE_EVIDENCE_INCOMPLETE');
        assert.equal(incompleteGameMarkets.length, 4, 'CHANGED_INJURY_MUST_WITHHOLD_UNVERIFIED_GAME_LINES');
      } else {
        assert.doesNotMatch(body.reply, /Complete game and market coverage has not been verified/);
      }
    }
    assert.equal(body.meta.gamesFound, fixture.slateStart.games.length);
    assert.equal(body.meta.nbaGameCoverage.length, fixture.slateStart.games.length);
    if (fixture.slateStart.injuryRevision) {
      assert.ok(body.meta.nbaGameCoverage.every(game => ['RESEARCHED', 'INCOMPLETE_RESEARCH'].includes(game.state)));
      assert.ok(body.meta.nbaGameCoverage.some(game => game.gameId === fixture.slateStart.games[0].id
        && game.state === 'INCOMPLETE_RESEARCH'), 'CHANGED_INJURY_MUST_INVALIDATE_AFFECTED_GAME_COVERAGE');
    } else assert.ok(body.meta.nbaGameCoverage.every(game => game.state === 'RESEARCHED'));
    assert.ok(body.nbaPresentation.picks.length > 0 && body.nbaPresentation.picks.length <= 25,
      JSON.stringify({ reply: body.reply, meta: body.meta, picks: body.nbaPresentation.picks.length }));
    if (fixture.slateStart.refreshLifecycle) {
      assert.ok(body.nbaPresentation.picks.some(pick => pick.pricing.americanOdds === -105),
        'REFRESHED_QUOTE_MUST_REACH_WEBSITE');
      if (fixture.slateStart.injuryRevision && !fixture.slateStart.checkpointReuse) assert.ok(body.nbaPresentation.picks.every(pick => pick.subject.kind !== 'PLAYER_PROP'
        || pick.subject.player.name !== fixture.slateStart.injuryRevision.player), 'INJURED_PLAYER_MUST_NOT_BE_DELIVERED');
      if (interruptedCheckpoint) {
        const reads = (await readFile(join(dirname(fixturePath), 'worker-checkpoint-reads'), 'utf8')).trim().split('\n');
        assert.ok(reads.includes(interruptedCheckpoint.key), 'PREVIOUS_RESEARCH_CHECKPOINT_REUSE_REQUIRED');
        const quoteTimes = (await readFile(join(dirname(fixturePath), 'synthetic-quote-times'), 'utf8')).trim().split('\n').map(JSON.parse);
        const replacementQuote = quoteTimes.find(quote => quote.eventId === interruptedCheckpoint.eventId && quote.reacquired);
        assert.ok(replacementQuote, 'REPLACEMENT_RECEIPT_REQUIRED');
        const details = (await readFile(join(dirname(fixturePath), 'worker-checkpoint-read-details'), 'utf8'))
          .trim().split('\n').map(JSON.parse);
        assert.ok(details.some(read => read.key === interruptedCheckpoint.key && read.at >= replacementQuote.quoteAt
          && read.dispatches.filter(event => event === interruptedCheckpoint.eventId).length >= 2),
        'CROSS_RECEIPT_CHECKPOINT_READ_REQUIRED');
        const replacementId = executed.request().postDataJSON().v1SlateExecutionId;
        const replacementRaw = await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'GET',
          `nba:prediction:v1:slate-execution:${replacementId}`]);
        const replacementPlan = JSON.parse(JSON.parse(replacementRaw.stdout).payload);
        const originalRaw = await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'GET',
          `nba:prediction:v1:slate-execution:${initialExecutionId}`]);
        const originalPlan = JSON.parse(JSON.parse(originalRaw.stdout).payload);
        assert.ok(originalPlan.executions.some(game => game.runId === interruptedCheckpoint.scope.runId
          && game.gameId === interruptedCheckpoint.gameId && game.eventId === interruptedCheckpoint.eventId),
        'CHECKPOINT_MUST_BELONG_TO_INTERRUPTED_EXECUTION');
        const interruptions = await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'HGET',
          `nba:prediction:v1:slate-worker:job:${initialExecutionId}:status`, 'interruptions']);
        assert.ok(Number(interruptions.stdout.trim()) > 0, 'WORKER_INTERRUPTION_RECOVERY_REQUIRED');
        const replacementGame = replacementPlan.executions.find(game => game.gameId === interruptedCheckpoint.gameId);
        assert.ok(replacementGame && replacementGame.runId !== interruptedCheckpoint.scope.runId,
          'CROSS_RECEIPT_RUN_REQUIRED');
        assert.ok(replacementPlan.planToken !== originalPlan.planToken
          && approvedPlanTokens.includes(originalPlan.planToken) && approvedPlanTokens.includes(replacementPlan.planToken)
          && operatorApprovals >= 2,
          'SEPARATE_REFRESH_APPROVAL_REQUIRED');
        const replacementIndex = JSON.parse((await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'GET',
          `nba:purchased-research:run:${replacementGame.runId}`])).stdout);
        assert.notEqual(replacementIndex.receiptKey, interruptedCheckpoint.scope.receiptKey,
          'CROSS_RECEIPT_IDENTITY_REQUIRED');
        console.log('SYNTHETIC_CROSS_RECEIPT_CHECKPOINT_REUSED', JSON.stringify({
          gameId: interruptedCheckpoint.gameId, oldRunId: interruptedCheckpoint.scope.runId,
          newRunId: replacementGame.runId, replacementExecutionId: replacementId, operatorApprovals,
        }));
      }
    }
    verifyResearch(body.nbaPresentation);
    const verifyCoverageDiagnostics = diagnostics => {
      if (!fixture.slateStart.injuryRevision) {
        assert.deepEqual(diagnostics.incompleteGames, []);
        return;
      }
      assert.deepEqual(diagnostics.incompleteGames.map(game => game.gameId), [fixture.slateStart.games[0].id]);
      assert.match(diagnostics.incompleteGames[0].reason, /h2h, spreads, totals, team_totals/);
      assert.equal(diagnostics.researchComplete, false);
      assert.equal(diagnostics.currentCoverageComplete, false);
    };
    const rankings = page.getByRole('region', { name: 'Research Rankings', exact: true }).last();
    try {
      await rankings.locator('article').first().waitFor();
    } catch (error) {
      const diagnostics = { elapsedMs: Date.now() - searchStartedAt, responseMeta: body.meta,
        rankingsResponseStatus: latestRankingsResponse?.status() ?? null,
        rankingsText: await rankings.count() ? await rankings.innerText() : null,
        pending: Boolean(await page.evaluate(() => sessionStorage.getItem('deepside.nba-slate-execution.v1'))) };
      await writeFile(join(dirname(fixturePath), 'browser-delivery-failure.json'), JSON.stringify(diagnostics, null, 2));
      console.error('SYNTHETIC_BROWSER_DELIVERY_FAILURE', JSON.stringify(diagnostics));
      throw error;
    }
    let currentExecutionId = executed.request().postDataJSON()?.v1SlateExecutionId;
    for (const label of ['MOST LIKELY', 'BEST VALUE', 'BEST']) {
      const started = Date.now();
      let requested = false;
      let resolveRefreshResponse;
      const refreshResponse = new Promise(resolve => { resolveRefreshResponse = resolve; });
      const onRefreshResponse = response => {
        if (new URL(response.url()).pathname === '/api/ai/chat' && response.request().method() === 'POST'
          && response.status() !== 202
          && response.request().postDataJSON()?.v1SlateExecutionId !== currentExecutionId) resolveRefreshResponse(response);
      };
      page.on('response', onRefreshResponse);
      const recordRequest = request => {
        if (new URL(request.url()).pathname === '/api/nba/research/rankings' && request.method() === 'POST') requested = true;
      };
      page.on('request', recordRequest);
      let ranked;
      try {
        [ranked] = await Promise.all([
          page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
            && response.request().method() === 'POST'),
          rankings.getByRole('tab', { name: new RegExp(`^${label} \\u00b7 unvalidated$`, 'i') }).click(),
        ]);
      } catch (error) {
        console.error('SYNTHETIC_RANKING_FAILURE', JSON.stringify({ label, requested, elapsedMs: Date.now() - started,
          searchElapsedMs: Date.now() - searchStartedAt, initialGamesFound: body.meta.gamesFound }));
        throw error;
      } finally {
        page.off('request', recordRequest);
      }
      timings.rankingsMs[label] = Date.now() - started;
      timings.rankingStages[label] = ranked.headers()['server-timing'] ?? null;
      await saveTimings();
      const rankedBody = await ranked.json();
      const quoteRefreshRequired = rankedBody.diagnostics?.quoteRefreshRequired === true
        || rankedBody.code === 'NBA_SLATE_QUOTE_REFRESH_CANDIDATE';
      if (quoteRefreshRequired) {
        if (ranked.status() === 503) {
          assert.equal(rankedBody.code, 'NBA_SLATE_QUOTE_REFRESH_CANDIDATE');
        } else {
          assert.equal(ranked.status(), 200);
          assert.equal(rankedBody.diagnostics?.quoteRefreshRequired, true);
          assert.equal(rankedBody.diagnostics?.currentCoverageComplete, false);
        }
        rankingQuoteRefreshes++;
      } else {
        assert.equal(ranked.status(), 200);
        if (fixture.slateStart.snapshot) assert.equal(rankedBody.publicationMode, 'VERIFIED_RANKING_SNAPSHOT');
        verifyCoverageDiagnostics(rankedBody.diagnostics);
        verifyResearch(rankedBody.nbaPresentation);
      }
      if (quoteRefreshRequired) {
        const requestedSort = label === 'MOST LIKELY' ? 'MOST_LIKELY' : label === 'BEST VALUE' ? 'BEST_VALUE' : 'BEST';
        const currentRanking = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
          && response.request().method() === 'POST' && response.request().postDataJSON()?.sort === requestedSort
          && response.request().postDataJSON()?.lowThreshold !== true, { timeout: 90000 });
        const refreshed = await refreshResponse;
        const refreshedBody = await refreshed.json();
        page.off('response', onRefreshResponse);
        currentExecutionId = refreshed.request().postDataJSON()?.v1SlateExecutionId;
        assert.equal(refreshed.status(), 200, JSON.stringify(refreshedBody));
        assert.equal(refreshedBody.meta?.slateExecutionComplete, true);
        assert.equal(refreshedBody.meta?.quoteRefreshRequired, false);
        assert.equal(refreshedBody.meta?.partialCoverage, Boolean(fixture.slateStart.injuryRevision));
        assert.equal(refreshedBody.meta.gamesFound, fixture.slateStart.games.length);
        assert.equal(refreshedBody.meta.nbaGameCoverage.length, fixture.slateStart.games.length);
        assert.equal(refreshedBody.meta.nbaGameCoverage.filter(game => game.state !== 'RESEARCHED').length,
          fixture.slateStart.injuryRevision ? 1 : 0);
        verifyResearch(refreshedBody.nbaPresentation);
        const reloaded = await currentRanking;
        const reloadedBody = await reloaded.json();
        assert.equal(reloaded.status(), 200);
        assert.equal(reloadedBody.diagnostics.quoteRefreshRequired, false);
        assert.equal(reloadedBody.diagnostics.currentCoverageComplete, !fixture.slateStart.injuryRevision);
        verifyCoverageDiagnostics(reloadedBody.diagnostics);
        verifyResearch(reloadedBody.nbaPresentation);
      }
      page.off('response', onRefreshResponse);
    }
    if (fixture.slateStart.snapshot) {
      const expectedWarnings = fixture.slateStart.injuryRevision ? 1 : 0;
      assert.equal(await rankings.getByText('Complete research coverage has not been independently verified.').count(), expectedWarnings);
      assert.equal(await rankings.getByText('Complete current slate coverage has not been independently verified.').count(), expectedWarnings);
    }
    const lowStartedAt = Date.now();
    const [lowPage] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
        && response.request().postDataJSON()?.lowThreshold === true, { timeout: 90000 }),
      rankings.getByRole('checkbox', { name: 'LOW THRESHOLD', exact: true }).check(),
    ]);
    assert.equal(lowPage.status(), 200);
    timings.rankingsMs.LOW_THRESHOLD = Date.now() - lowStartedAt;
    timings.rankingStages.LOW_THRESHOLD = lowPage.headers()['server-timing'] ?? null;
    await saveTimings();
    const low = await lowPage.json();
    if (fixture.slateStart.snapshot) assert.equal(low.publicationMode, 'VERIFIED_RANKING_SNAPSHOT');
    verifyCoverageDiagnostics(low.diagnostics);
    assert.ok(low.exactTotal > 0);
    verifyResearch(low.nbaPresentation);
    await rankings.locator('article').first().waitFor();
    for (const text of await rankings.locator('article').allInnerTexts()) assert.match(text, /LOW THRESHOLD/);
    await page.waitForFunction(() => sessionStorage.getItem('deepside.nba-slate-execution.v1') === null);
    const refreshStartedAt = Date.now();
    const [ranking] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
        && response.request().method() === 'POST', { timeout: 90000 }),
      page.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    timings.refreshMs = Date.now() - refreshStartedAt;
    assert.equal(ranking.status(), 200);
    const refreshedBody = await ranking.json();
    if (fixture.slateStart.snapshot) assert.equal(refreshedBody.publicationMode, 'VERIFIED_RANKING_SNAPSHOT');
    verifyCoverageDiagnostics(refreshedBody.diagnostics);
    verifyResearch(refreshedBody.nbaPresentation);
    await stop(); await start();
    const restartStartedAt = Date.now();
    const [restored] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
        && response.request().method() === 'POST', { timeout: 90000 }),
      page.reload({ waitUntil: 'domcontentloaded' }),
    ]);
    timings.restartRecoveryMs = Date.now() - restartStartedAt;
    assert.equal(restored.status(), 200);
    const restoredBody = await restored.json();
    if (fixture.slateStart.snapshot) assert.equal(restoredBody.publicationMode, 'VERIFIED_RANKING_SNAPSHOT');
    verifyCoverageDiagnostics(restoredBody.diagnostics);
    verifyResearch(restoredBody.nbaPresentation);
    if (fixture.slateStart.snapshot && fixture.slateStart.games.length === 2 && !fixture.slateStart.refreshLifecycle) {
      const target = restoredBody.nbaPresentation.picks.find(pick => pick.subject.kind === 'PLAYER_PROP');
      assert.ok(target, 'SYNTHETIC_REVISION_TARGET_REQUIRED');
      const playerId = target.subject.player.id;
      const other = restoredBody.nbaPresentation.picks.find(pick => pick.subject.kind === 'PLAYER_PROP'
        && pick.subject.player.id !== playerId);
      assert.ok(other, 'SYNTHETIC_REVISION_CONTROL_REQUIRED');
      const sourceUrl = `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${playerId}`;
      const source = fixture.responses.find(([url]) => url === sourceUrl);
      assert.ok(source, 'SYNTHETIC_REVISION_SOURCE_REQUIRED');
      const revised = JSON.parse(Buffer.from(source[1], 'base64').toString('utf8'));
      revised.syntheticRevision = 'changed-after-publication';
      const overridePath = join(dirname(fixturePath), 'synthetic-public-overrides.json');
      const existingOverrides = await readFile(overridePath, 'utf8').then(JSON.parse).catch(error => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return {};
        throw error;
      });
      await writeFile(join(dirname(fixturePath), 'synthetic-public-overrides.json'),
        JSON.stringify({ ...existingOverrides, ...(fixture.slateStart.refreshLifecycle && !fixture.slateStart.checkpointReuse
          && fixture.slateStart.injuryRevision
          ? { [fixture.slateStart.injuryRevision.url]: fixture.slateStart.injuryRevision.body } : {}),
        [sourceUrl]: Buffer.from(JSON.stringify(revised)).toString('base64') }));
      const request = restored.request().postDataJSON();
      const response = await page.evaluate(async body => {
        const result = await fetch('/api/nba/research/rankings', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: result.status, body: await result.json() };
      }, request);
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.ok(response.body.diagnostics.snapshotExclusions > restoredBody.diagnostics.snapshotExclusions);
      assert.ok(response.body.nbaPresentation.picks.every(pick => pick.subject.kind !== 'PLAYER_PROP'
        || pick.subject.player.id !== playerId));
      assert.ok(response.body.nbaPresentation.picks.some(pick => pick.candidateId === other.candidateId));
    }
    const dispatches = (await readFile(join(dirname(fixturePath), 'synthetic-odds-dispatches'), 'utf8')).trim().split('\n');
    if (didRefresh || rankingQuoteRefreshes > 0) {
      assert.ok(dispatches.length > fixture.slateStart.games.length);
      assert.ok(dispatches.length <= fixture.slateStart.games.length * 2, 'DUPLICATE_SYNTHETIC_ACQUISITION');
      for (const game of fixture.slateStart.games) {
        assert.ok(dispatches.filter(eventId => eventId === game.eventId).length <= 2,
          'DUPLICATE_SYNTHETIC_EVENT_ACQUISITION');
      }
    } else assert.equal(dispatches.length, fixture.slateStart.games.length);
    assert.equal(new Set(dispatches).size, fixture.slateStart.games.length);
    assert.ok(operatorApprovals > 0, 'EXACT_PASSKEY_CONSENT_REQUIRED');
    await Promise.all(passkeyVerifications);
    assert.equal(passkeyVerifications.length, operatorApprovals);
    assert.equal(scopedAssertions.length, operatorApprovals);
    assert.equal(operatorBrokerRequests.length, 0, 'LEGACY_BROKER_MUST_NOT_BE_USED');
    assert.equal(grantedExecutions.size, operatorApprovals);
    checkingPasskeyReplay = true;
    const replay = await page.evaluate(async body => {
      const response = await fetch('/api/nba/operator-passkey', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const payload = await response.json();
      return { status: response.status, hasGrant: typeof payload.grant === 'string' };
    }, scopedAssertions[0]);
    assert.equal(replay.status, 403, 'PASSKEY_ASSERTION_REPLAY_MUST_FAIL');
    assert.equal(replay.hasGrant, false);
    assert.deepEqual((await readFile(join(dirname(fixturePath), 'synthetic-odds-dispatches'), 'utf8'))
      .trim().split('\n'), dispatches, 'REPLAY_MUST_NOT_DISPATCH');
    await context.close();
    await saveTimings();
    const acceptance = { check: 'SLATE_SYNTHETIC_ACTUAL_WEBSITE_START', games: fixture.slateStart.games.length,
      markets: fixture.slateStart.markets.length, normalSearch: true, interrupted: Boolean(fixture.slateStart.interrupt),
      elapsedMs: Date.now() - searchStartedAt, timings, refresh: true, rankingQuoteRefreshes, restart: true,
      serverVerifiedPasskey: true, exactConsent: true, assertionReplayDenied: true,
      operatorApprovals, serverVerifiedScopedAssertions: passkeyVerifications.length,
      grantedExecutions: grantedExecutions.size, syntheticDispatches: dispatches.length,
      distinctSyntheticEvents: new Set(dispatches).size,
      rankings: ['BEST', 'MOST_LIKELY', 'BEST_VALUE', 'LOW_THRESHOLD'],
      recoveryNeverResendsGrant: true, brokerSimulated: false, genuineLiveResearch: false };
    await writeFile(join(dirname(fixturePath), `browser-acceptance-${fixture.slateStart.games.length}.json`),
      JSON.stringify(acceptance, null, 2));
    console.log(JSON.stringify(acceptance));
    }
  } else if (fixture.slateStart?.diagnosticExecutionId) {
    const executionId = fixture.slateStart.diagnosticExecutionId;
    const delivery = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ai/chat'
      && response.request().method() === 'POST'
      && response.request().postDataJSON()?.v1SlateExecutionId === executionId
      && response.status() !== 202, { timeout: Math.max(1800000, fixture.slateStart.games.length * 180000) });
    const refreshed = page.waitForResponse(async response => {
      if (new URL(response.url()).pathname !== '/api/ai/chat' || response.request().method() !== 'POST') return false;
      const request = response.request().postDataJSON();
      if (request?.v1SlateRefreshFromExecutionId === executionId && response.status() >= 400) return true;
      if (typeof request?.v1SlateExecutionId !== 'string' || request.v1SlateExecutionId === executionId
        || response.status() === 202 || !response.ok()) return false;
      const payload = await response.json();
      return payload.meta?.slateExecutionComplete === true && payload.meta?.quoteRefreshRequired !== true;
    }, { timeout: Math.max(1800000, fixture.slateStart.games.length * 180000) });
    void refreshed.catch(() => {});
    await page.goto(`${origin}/ai?sport=nba&date=${fixture.date}`, { waitUntil: 'domcontentloaded' });
    const initial = await delivery;
    const initialBody = await initial.json();
    const refreshRequired = initial.status() === 503
      && ['NBA_SLATE_QUOTE_REFRESH_CANDIDATE', 'NBA_SLATE_REFRESH_CANDIDATE'].includes(initialBody.code)
      || initialBody.meta?.quoteRefreshRequired === true;
    const response = refreshRequired ? await refreshed : initial;
    const body = response === initial ? initialBody : await response.json();
    assert.equal(response.status(), 200, JSON.stringify(body));
    assert.equal(body.meta.slateExecutionComplete, true);
    assert.equal(body.meta.gamesFound, fixture.slateStart.games.length);
    assert.equal(body.meta.nbaGameCoverage.length, fixture.slateStart.games.length);
    assert.ok(body.meta.nbaGameCoverage.every(game => game.state === 'RESEARCHED'));
    const expectedMarketKeys = fixture.slateStart.games.flatMap(game =>
      fixture.slateStart.markets.map(market => `${game.id}:${market}`)).sort();
    const actualMarketKeys = body.meta.nbaMarketCoverage.map(market => `${market.gameId}:${market.market}`).sort();
    assert.deepEqual(actualMarketKeys, expectedMarketKeys, 'EVERY_GAME_MARKET_MUST_BE_REPORTED_ONCE');
    assert.ok(body.meta.nbaMarketCoverage.every(market => market.state === 'RESEARCHED' || market.state === 'NOT_POSTED'),
      JSON.stringify({
        incompleteMarkets: body.meta.nbaMarketCoverage.filter(market => market.state !== 'RESEARCHED'
          && market.state !== 'NOT_POSTED').map(({ gameId, market, state, reason, quoteExpired, expiresAt, quoteExpiresAt }) =>
          ({ gameId, market, state, reason, quoteExpired, expiresAt, quoteExpiresAt })),
        snapshotExclusions: body.meta.snapshotExclusions, partialCoverage: body.meta.partialCoverage,
      }));
    assert.ok(body.nbaPresentation.picks.length > 0 && body.nbaPresentation.picks.length <= 25);
    assert.equal(body.meta.rankingSource, 'VERIFIED_RANKING_SNAPSHOT');
    assert.equal(body.meta.discoverySource, 'VERIFIED_RANKING_SNAPSHOT');
    assert.equal(body.meta.partialCoverage, false);
    if (refreshRequired) {
      assert.notEqual(response.request().postDataJSON()?.v1SlateExecutionId, executionId);
      if (fixture.slateStart.expectQuoteRefresh) {
        assert.ok(operatorApprovals > 0, 'SEPARATE_REFRESH_APPROVAL_REQUIRED');
      }
    }
    verifyResearch(body.nbaPresentation);
    const rankings = page.getByRole('region', { name: 'Research Rankings', exact: true }).last();
    await rankings.locator('article').first().waitFor();
    const rankingRefresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
      && response.request().method() === 'POST', { timeout: 90000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const rankingResponse = await rankingRefresh;
    assert.equal(rankingResponse.status(), 200);
    verifyResearch((await rankingResponse.json()).nbaPresentation);
    await rankings.locator('article').first().waitFor();
    console.log('SYNTHETIC_EXISTING_SLATE_DELIVERY', JSON.stringify({
      status: response.status(), code: body.code ?? null, error: body.error ?? null,
      meta: body.meta ? { slateExecutionComplete: body.meta.slateExecutionComplete,
        gamesFound: body.meta.gamesFound, gamesScheduled: body.meta.gamesScheduled,
        candidatesFound: body.meta.candidatesFound, quoteRefreshRequired: body.meta.quoteRefreshRequired,
        partialCoverage: body.meta.partialCoverage, rankingSource: body.meta.rankingSource,
        discoverySource: body.meta.discoverySource } : null,
      gameCoverage: body.meta?.nbaGameCoverage?.map(game => ({ gameId: game.gameId, state: game.state })) ?? null,
      marketCoverageCount: body.meta?.nbaMarketCoverage?.length ?? null, refreshed: refreshRequired,
      operatorApprovals,
    }));
    await context.close();
  } else if (fixture.slate) {
    const resumed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ai/chat'
      && response.request().method() === 'POST'
      && response.request().postDataJSON()?.v1SlateExecutionId === fixture.slate.executionId, { timeout: 90000 });
    await page.goto(`${origin}/ai?sport=nba&date=${fixture.date}`, { waitUntil: 'domcontentloaded' });
    const result = await resumed;
    const body = await result.json();
    assert.equal(result.request().headers()['x-deepside-nba-operator-grant'], undefined);
    assert.equal(result.status(), 200, JSON.stringify(body));
    assert.equal(body.meta.v1Delivery, 'CURRENT_DURABLE_RESEARCH');
    assert.equal(body.meta.slateExecutionComplete, true);
    assert.equal(body.meta.gamesFound, 2);
    assert.ok(body.nbaPresentation.picks.length > 0 && body.nbaPresentation.picks.length <= 25);
    verifyResearch(body.nbaPresentation);
    const rankings = page.getByRole('region', { name: 'Research Rankings', exact: true }).last();
    await rankings.locator('article').first().waitFor();
    await page.waitForFunction(() => sessionStorage.getItem('deepside.nba-slate-execution.v1') === null);
    const refreshed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
      && response.request().method() === 'POST', { timeout: 90000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const refreshedResult = await refreshed;
    assert.equal(refreshedResult.status(), 200);
    verifyResearch((await refreshedResult.json()).nbaPresentation);
    await rankings.locator('article').first().waitFor();
    await stop(); await start();
    const restarted = page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
      && response.request().method() === 'POST', { timeout: 90000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const restartedResult = await restarted;
    assert.equal(restartedResult.status(), 200);
    verifyResearch((await restartedResult.json()).nbaPresentation);
    await rankings.locator('article').first().waitFor();
    await context.close();
    console.log(JSON.stringify({ check: 'SLATE_SYNTHETIC_ACTUAL_WEBSITE_RECOVERY', games: 2,
      markets: fixture.slate.input.context.nbaResearchFilter.marketIds.length,
      refresh: true, nextServerRestart: true, browserResponsesIntercepted: false, genuineLiveResearch: false }));
  } else {
  await page.goto(`${origin}/ai?sport=nba&date=${fixture.date}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => sessionStorage.getItem('deepside.ai-finder.session.v1') !== null);
  await page.getByPlaceholder('Ask anything...').fill('Best NBA plays of the day');
  const searched = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ai/chat'
    && response.request().method() === 'POST', { timeout: 90000 });
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  let response = await searched;
  if (fixture.deferredPublicationKey) {
    assert.equal(fixture.deferredPublicationKey, `nba:prediction:v1:durable-publication:run:${fixture.runId}:isolated-browser-deferred`);
    assert.equal(response.status(), 503);
    assert.equal((await response.json()).code, 'NBA_RESEARCH_RECOVERY_IN_PROGRESS');
    const resumed = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ai/chat'
      && response.request().method() === 'POST' && response.status() === 200, { timeout: 90000 });
    await execute(fixture.redisCli, ['-s', fixture.redisSocket, 'RENAME', fixture.deferredPublicationKey,
      `nba:prediction:v1:durable-publication:run:${fixture.runId}`], { timeout: 10000 });
    response = await resumed;
  }
  const result = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(result));
  assert.equal(result.meta.v1Delivery, 'CURRENT_DURABLE_RESEARCH', JSON.stringify({ meta: result.meta?.status, reply: result.reply }));
  assert.equal(result.nbaV1Publication.runId, fixture.runId);
  assert.ok(result.nbaPresentation.picks.length > 0 && result.nbaPresentation.picks.length <= 25);
  verifyResearch(result.nbaPresentation);
  const rankings = page.getByRole('region', { name: 'Research Rankings', exact: true }).last();
  await rankings.locator('article').first().waitFor();
  assert.match(await rankings.innerText(), /unvalidated|research.only/i);
  for (const label of ['MOST LIKELY', 'BEST VALUE', 'BEST']) {
    const [ranked] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
        && response.request().method() === 'POST'),
      rankings.getByRole('tab', { name: new RegExp(`^${label} \\u00b7 unvalidated$`, 'i') }).click(),
    ]).catch(async error => {
      console.error('CURRENT_BROWSER_RANKING_FAILURE', label, (await rankings.innerText()).slice(0, 1000));
      throw error;
    });
    assert.equal(ranked.status(), 200, await ranked.text());
    verifyResearch((await ranked.json()).nbaPresentation);
  }
  const [secondPage] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
      && response.request().postDataJSON()?.page === 2),
    rankings.getByRole('button', { name: 'Next saved page', exact: true }).click(),
  ]);
  assert.equal(secondPage.status(), 200);
  await page.waitForFunction(() => document.querySelectorAll('section[aria-label="Research Rankings"] article').length === 5);
  assert.equal(await rankings.locator('article').first().getByText('#21', { exact: true }).isVisible(), true);
  assert.equal(await rankings.locator('article').last().getByText('#25', { exact: true }).isVisible(), true);
  assert.equal(await rankings.getByRole('button', { name: 'Next saved page', exact: true }).isDisabled(), true);
  const [lowPage] = await Promise.all([
    page.waitForResponse(response => new URL(response.url()).pathname === '/api/nba/research/rankings'
      && response.request().postDataJSON()?.lowThreshold === true),
    rankings.getByRole('checkbox', { name: 'LOW THRESHOLD', exact: true }).check(),
  ]);
  assert.equal(lowPage.status(), 200);
  const low = await lowPage.json();
  verifyResearch(low.nbaPresentation);
  assert.ok(low.exactTotal > 0);
  await rankings.locator('article').first().waitFor();
  for (const text of await rankings.locator('article').allInnerTexts()) assert.match(text, /LOW THRESHOLD/);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await rankings.locator('article').first().waitFor();
  await stop(); await start();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await rankings.locator('article').first().waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  await page.screenshot({ path: join(dirname(fixturePath), 'current-mobile.png'), fullPage: true });
  const denied = await browser.newContext({ ignoreHTTPSErrors: true });
  const unauthorized = await denied.request.post(`${origin}/api/nba/research/rankings`, {
    data: { researchSessionId: result.researchSessionId, date: fixture.date, page: 1 },
  });
  assert.equal(unauthorized.status(), 403);
  await denied.close(); await context.close();
  console.log(JSON.stringify({ check: 'CURRENT_SYNTHETIC_ACTUAL_WEBSITE', normalSearch: true,
    recoveredRun: fixture.runId, concurrentRecoveryAutomaticallyRetrieved: Boolean(fixture.deferredPublicationKey),
    refresh: true, nextServerRestart: true, unauthorizedDenied: true,
    rankings: ['BEST', 'MOST_LIKELY', 'BEST_VALUE', 'LOW_THRESHOLD'], numericalTop25: true,
    priceRestriction: -600, provisionalEVRecalculated: true, premiumLabelsNotFabricated: true,
    browserResponsesIntercepted: false, externalNetworkAllowed: false, genuineLiveResearch: false }));
  }
} catch (error) {
  console.error(output);
  throw error;
} finally {
  await browser?.close();
  await stop();
  if (worker && worker.exitCode === null && worker.signalCode === null) {
    const exited = once(worker, 'exit');
    worker.kill('SIGTERM');
    await exited;
  }
  try {
    if (fixture.slateStart) await reportStageTimings();
  } finally {
    if (linkedDependencies) await rm(join(root, 'node_modules'));
    await rm(key, { force: true }); await rm(cert, { force: true });
  }
}
