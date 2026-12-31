import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const typescript = createRequire(import.meta.url)('typescript');

const fail = () => { throw new Error('NBA_LOCAL_PAID_RUN_REJECTED'); };
const args = process.argv.slice(2);
const planArgument = args.find(value => value.startsWith('--plan-dir='));
const approvalFileArgument = args.find(value => value.startsWith('--approval-file='));
const approvalArgument = args.find(value => value.startsWith('--approve-paid-scope-sha256='));
const preflightOnly = args.includes('--preflight-only');
const realPaidDispatch = args.includes('--real-paid-dispatch');
const expectedArgumentCount = 3 + (preflightOnly ? 1 : 0) + (realPaidDispatch ? 1 : 0);
if (args.length !== expectedArgumentCount || !planArgument || !approvalFileArgument || !approvalArgument
  || args.filter(value => value === '--preflight-only').length > 1 || (preflightOnly && realPaidDispatch)
  || args.filter(value => value === '--real-paid-dispatch').length > 1 || process.env.VERCEL || process.env.NODE_ENV === 'production') fail();
const planDirectory = planArgument.slice('--plan-dir='.length);
const approvalFile = approvalFileArgument.slice('--approval-file='.length);
const approvedScopeHash = approvalArgument.slice('--approve-paid-scope-sha256='.length);
if (!planDirectory.startsWith('/private/tmp/') || path.resolve(planDirectory) !== planDirectory
  || !/^[a-f0-9]{64}$/.test(approvedScopeHash) || approvalFile !== path.join(planDirectory, 'operator-approval.json')) fail();
try { if (realpathSync(planDirectory) !== planDirectory) fail(); } catch { fail(); }
const planPath = path.join(planDirectory, 'plan.json');
try {
  const stat = lstatSync(planPath);
  if (!stat.isFile() || stat.isSymbolicLink()) fail();
} catch { fail(); }
const planBytes = readFileSync(planPath);
let plan;
try { plan = JSON.parse(planBytes.toString('utf8')); } catch { fail(); }
const { planSha256, ...unsigned } = plan ?? {};
if (!/^[a-f0-9]{64}$/.test(planSha256 ?? '')
  || createHash('sha256').update(JSON.stringify(unsigned)).digest('hex') !== planSha256
  || plan.approvalScope?.scopeSha256 !== approvedScopeHash || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH'
  || plan.paidAuthorization !== 'NOT_GRANTED' || !Array.isArray(plan.games) || plan.games.length < 1
  || plan.retries !== 0
  || JSON.stringify(plan.markets) !== JSON.stringify(['player_points', 'player_rebounds', 'player_assists'])
  || JSON.stringify(plan.regions) !== JSON.stringify(['us', 'us2'])) fail();

const apiKey = process.env.THE_ODDS_API_KEY;
const operatorSecret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
const syntheticTestDispatch = process.env.NODE_ENV === 'test' && apiKey === 'synthetic_test_key';
if (!preflightOnly && (process.env.NODE_ENV === 'test' ? (!syntheticTestDispatch || realPaidDispatch
  || process.env.NBA_REAL_PAID_DISPATCH_ENABLED === 'true')
  : (!realPaidDispatch || process.env.NBA_REAL_PAID_DISPATCH_ENABLED !== 'true' || apiKey === 'synthetic_test_key'))) {
  throw new Error('NBA_LOCAL_REAL_DISPATCH_DISABLED');
}
if (typeof apiKey !== 'string' || !/^[a-zA-Z0-9_-]{8,256}$/.test(apiKey)
  || typeof operatorSecret !== 'string' || operatorSecret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(operatorSecret)) {
  throw new Error('NBA_LOCAL_OPERATOR_AUTH_UNAVAILABLE');
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.json')) return { format: 'module', shortCircuit: true,
      source: `export default ${JSON.stringify(JSON.parse(readFileSync(fileURLToPath(url), 'utf8')))};` };
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: typescript.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});

const [{ dispatchLocalSlateEvent }, { initializeLocalSlateLedger }, { readLocalSlateEspnStatus },
  { issueNBAOperatorGrant, verifyNBAOperatorGrant }, { verifyLocalSlateSignedApproval },
  { createLocalSlateApprovalScope }, { assertSyntheticClaimOverride, claimGlobalSlateScope },
  { getOddsRefreshLimits, getOddsRefreshRateDelayMs, readOddsSpendAllowance }] = await Promise.all([
  import('../lib/nba/prediction/localSlatePaidDispatcher.ts'),
  import('../lib/nba/prediction/localSlateAcquisitionLedger.ts'),
  import('../lib/nba/prediction/localSlateEspnStatus.ts'),
  import('../lib/nba/operatorGrant.ts'),
  import('../lib/nba/prediction/localSlateSignedApproval.ts'),
  import('../lib/nba/prediction/localSlateApprovalScope.ts'),
  import('../lib/nba/prediction/localSlateGlobalClaims.ts'),
  import('../lib/odds/autoRefreshLedger.ts'),
]);

assertSyntheticClaimOverride(apiKey);

const expectedScope = createLocalSlateApprovalScope({ slateDate: plan.slateDate, games: plan.games,
  markets: plan.markets, regions: plan.regions, oddsFormat: plan.oddsFormat, nowMs: Date.parse(plan.evaluatedAt) });
if (JSON.stringify(expectedScope) !== JSON.stringify(plan.approvalScope)
  || plan.maximumRequests !== expectedScope.requestCount || plan.expectedCredits !== expectedScope.expectedCredits
  || plan.games.some(game => game.expectedCredits !== plan.markets.length * plan.regions.length)) fail();

let signedApproval;
try {
  const approvalStat = lstatSync(approvalFile);
  if (!approvalStat.isFile() || approvalStat.isSymbolicLink() || approvalStat.uid !== process.getuid()
    || approvalStat.nlink !== 1 || (approvalStat.mode & 0o077) !== 0 || realpathSync(approvalFile) !== approvalFile
    || approvalStat.size > 4096) fail();
  signedApproval = JSON.parse(readFileSync(approvalFile, 'utf8'));
} catch { fail(); }
if (!verifyLocalSlateSignedApproval(signedApproval, plan.approvalScope, operatorSecret, Date.now())) fail();

if (preflightOnly) {
  const checks = [];
  for (const game of plan.games) {
    const issuedAt = Date.now();
    const signedGrant = issueNBAOperatorGrant({ date: plan.slateDate, planToken: plan.approvalScope.scopeSha256,
      gameId: game.gameId, eventId: game.eventId, markets: [...plan.markets], refreshMarkets: [...plan.markets],
      regions: [...plan.regions], maxCredits: game.expectedCredits, maxRequests: 1 }, operatorSecret, issuedAt);
    const grantValid = verifyNBAOperatorGrant(signedGrant, operatorSecret, { date: plan.slateDate,
      planToken: plan.approvalScope.scopeSha256, gameId: game.gameId, eventId: game.eventId,
      markets: plan.markets, refreshMarkets: plan.markets, regions: plan.regions,
      maxCredits: game.expectedCredits, maxRequests: 1 }, issuedAt) != null;
    const status = await readLocalSlateEspnStatus({ slateDate: plan.slateDate, game, signal: AbortSignal.timeout(15_000),
      fetch: globalThis.fetch, now: Date.now });
    const cutoff = Math.min(Date.parse(game.conservativeCutoff), Date.parse(status.scheduledStart));
    if (!grantValid || status.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || status.completed
      || Date.now() >= cutoff || Date.now() >= Date.parse(plan.approvalScope.expiresAt)) fail();
    checks.push({ gameId: game.gameId, eventId: game.eventId, status: status.name,
      observedAt: status.observedAt, conservativeCutoff: new Date(cutoff).toISOString(), grantValid });
  }
  console.log(JSON.stringify({ status: 'PREFLIGHT_VALID_NO_DISPATCH', scopeSha256: approvedScopeHash,
    expiresAt: plan.approvalScope.expiresAt, checks, oddsRequests: 0 }, null, 2));
  process.exit(0);
}

const limits = getOddsRefreshLimits('nba');
const allowance = await readOddsSpendAllowance('nba');
if (plan.expectedCredits > limits.perSearchCredits || !allowance.balanceCurrent
  || allowance.dailyAvailable < plan.expectedCredits || allowance.providerAvailable === null
  || allowance.providerAvailable < plan.expectedCredits) fail();
claimGlobalSlateScope(approvedScopeHash, planSha256, new Date().toISOString(), apiKey);
const executionDirectory = path.join(planDirectory, `execution-${randomUUID()}`);
mkdirSync(executionDirectory, { mode: 0o700 });
initializeLocalSlateLedger(executionDirectory, plan, plan.expectedCredits);
const results = [];
for (const game of plan.games) {
  const rateDelayMs = await getOddsRefreshRateDelayMs('nba');
  if (rateDelayMs > 0) await delay(rateDelayMs);
  const issuedAt = Date.now();
  const signedGrant = issueNBAOperatorGrant({ date: plan.slateDate, planToken: plan.approvalScope.scopeSha256,
    gameId: game.gameId, eventId: game.eventId, markets: [...plan.markets], refreshMarkets: [...plan.markets],
    regions: [...plan.regions], maxCredits: game.expectedCredits, maxRequests: 1 }, operatorSecret, issuedAt);
  const approval = { kind: 'LOCAL_PAID_NBA_SLATE_APPROVAL', scopeSha256: plan.approvalScope.scopeSha256,
    budgetCredits: plan.expectedCredits,
    maximumRequests: plan.maximumRequests, expiresAt: plan.approvalScope.expiresAt,
    operator: 'local HMAC grant holder', signedGrant };
  const result = await dispatchLocalSlateEvent({ directory: executionDirectory, plan, eventId: game.eventId,
    approval, apiKey, operatorSecret, now: Date.now, timeoutMs: 15_000, fetch: globalThis.fetch,
    checkStatus: (selectedGame, signal) => readLocalSlateEspnStatus({ slateDate: plan.slateDate,
      game: selectedGame, signal, fetch: globalThis.fetch, now: Date.now }) });
  results.push({ eventId: game.eventId, actualCredits: result.actualCredits, stopped: result.stopped });
}

console.log(JSON.stringify({ status: 'COMPLETED', executionDirectory, planSha256, requests: results.length,
  approvalScopeSha256: plan.approvalScope.scopeSha256, expiresAt: plan.approvalScope.expiresAt,
  expectedCredits: plan.expectedCredits, results, credentialValuesStored: false }, null, 2));