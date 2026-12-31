import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, closeSync, constants, fstatSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readLocalOddsApiKey } from './local-nba-credentials.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const disabled = () => {
  console.log(JSON.stringify({ status: 'RECURRING_SCHEDULER_DISABLED', networkRequests: 0, paidRequests: 0 }));
};
const fail = code => { throw new Error(code); };
const enabled = ['NBA_RECURRING_SCHEDULER_ENABLED', 'NBA_RECURRING_AUTHORIZATION_ENABLED',
  'NBA_REAL_PAID_DISPATCH_ENABLED', 'ODDS_AUTO_REFRESH', 'NBA_ODDS_AUTO_REFRESH'];

if (process.env.NODE_ENV !== 'development' || process.env.VERCEL || enabled.some(name => process.env[name] !== 'true')) {
  disabled();
  process.exit(0);
}

fail('NBA_RECURRING_WORKFLOW_NOT_INTEGRATED');

const operatorSecret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
if (typeof operatorSecret !== 'string' || operatorSecret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(operatorSecret)) {
  fail('NBA_RECURRING_OPERATOR_AUTH_UNAVAILABLE');
}
const policyFile = process.env.NBA_RECURRING_AUTHORIZATION_POLICY
  ?? path.join(os.homedir(), '.deepside', 'nba-recurring-authorization.json');
if (!path.isAbsolute(policyFile) || path.resolve(policyFile) !== policyFile) fail('NBA_RECURRING_POLICY_PATH_INVALID');
const policyStat = lstatSync(policyFile);
if (!policyStat.isFile() || policyStat.isSymbolicLink() || policyStat.uid !== process.getuid()
  || policyStat.nlink !== 1 || (policyStat.mode & 0o077) !== 0 || realpathSync(policyFile) !== policyFile
  || policyStat.size > 8192) fail('NBA_RECURRING_POLICY_FILE_INVALID');
const policyBytes = readFileSync(policyFile);
let policy;
try { policy = JSON.parse(policyBytes.toString('utf8')); } catch { fail('NBA_RECURRING_POLICY_FILE_INVALID'); }
const hook = installLocalTypeScriptLoader();
try {
  const { verifyRecurringNBAAuthorization } = await import('../lib/nba/prediction/localSlateRecurringAuthorization.ts');
  if (!verifyRecurringNBAAuthorization(policy, operatorSecret, Date.now())) fail('NBA_RECURRING_POLICY_INVALID');
} finally { hook.deregister(); }

const discovery = spawnSync(process.execPath, [path.join(root, 'scripts/prepare-current-nba-zero-credit-scope.mjs')], {
  cwd: root, encoding: 'utf8', env: { ...process.env }, maxBuffer: 1_000_000,
});
if (discovery.status !== 0) fail('NBA_RECURRING_DISCOVERY_FAILED');
let discoveryResult;
try { discoveryResult = JSON.parse(discovery.stdout.trim().split('\n').at(-1)); } catch { fail('NBA_RECURRING_DISCOVERY_FAILED'); }
if (discoveryResult.status !== 'FRESH_ZERO_CREDIT_SCOPE_READY_FOR_OPERATOR_APPROVAL'
  || discoveryResult.operatorApproval !== 'NOT_GRANTED' || discoveryResult.paidOddsRequests !== 0) {
  fail('NBA_RECURRING_DISCOVERY_NOT_READY');
}
const planDirectoryFromSource = path.resolve(discoveryResult.outputDirectory);
const allowedSourceParent = path.join(root, '.cache', 'nba-public-research', discoveryResult.slateDate);
if (!planDirectoryFromSource.startsWith(`${allowedSourceParent}${path.sep}`)
  || realpathSync(planDirectoryFromSource) !== planDirectoryFromSource) fail('NBA_RECURRING_PLAN_SOURCE_INVALID');
const planSource = path.join(planDirectoryFromSource, 'plan.json');
const planStat = lstatSync(planSource);
if (!planStat.isFile() || planStat.isSymbolicLink() || planStat.size > 1_000_000) fail('NBA_RECURRING_PLAN_SOURCE_INVALID');
const planBytes = readFileSync(planSource);
let plan;
try { plan = JSON.parse(planBytes.toString('utf8')); } catch { fail('NBA_RECURRING_PLAN_SOURCE_INVALID'); }
if (plan.approvalScope?.scopeSha256 !== discoveryResult.scopeSha256
  || plan.expectedCredits !== discoveryResult.expectedCredits || Date.now() >= Date.parse(plan.approvalScope.expiresAt)) {
  fail('NBA_RECURRING_PLAN_SCOPE_MISMATCH');
}

const temporaryDirectory = path.join('/private/tmp', `nba-recurring-run-${randomUUID()}`);
mkdirSync(temporaryDirectory, { mode: 0o700 });
if (realpathSync(temporaryDirectory) !== temporaryDirectory) fail('NBA_RECURRING_TEMP_PATH_UNSAFE');
writeFileSync(path.join(temporaryDirectory, 'plan.json'), planBytes, { flag: 'wx', mode: 0o600 });
const temporaryPolicy = path.join(temporaryDirectory, 'recurring-policy.json');
const policyFd = openSync(temporaryPolicy, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
try {
  const stat = fstatSync(policyFd);
  if (!stat.isFile()) fail('NBA_RECURRING_POLICY_COPY_FAILED');
  writeFileSync(policyFd, policyBytes);
} finally { closeSync(policyFd); }

const apiKey = readLocalOddsApiKey(root);
const allowedEnvNames = ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  'ODDS_REFRESH_MAX_NBA_SEARCH_CREDITS', 'ODDS_REFRESH_MAX_DAILY_CREDITS', 'ODDS_REFRESH_MAX_MONTHLY_CREDITS',
  'ODDS_REFRESH_MIN_REMAINING', 'ODDS_REFRESH_MAX_REQUESTS_PER_MINUTE'];
const runnerEnv = Object.fromEntries(allowedEnvNames.filter(name => process.env[name] !== undefined)
  .map(name => [name, process.env[name]]));
Object.assign(runnerEnv, { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: os.homedir(), NODE_ENV: 'development',
  THE_ODDS_API_KEY: apiKey, PAID_RESEARCH_OPERATOR_SECRET: operatorSecret,
  NBA_REAL_PAID_DISPATCH_ENABLED: 'true', NBA_RECURRING_AUTHORIZATION_ENABLED: 'true',
  ODDS_AUTO_REFRESH: 'true', NBA_ODDS_AUTO_REFRESH: 'true' });
const runner = path.join(root, 'scripts/run-local-approved-nba-acquisition.mjs');
const commonArgs = [`--plan-dir=${temporaryDirectory}`, `--recurring-policy-file=${temporaryPolicy}`,
  `--approve-paid-scope-sha256=${plan.approvalScope.scopeSha256}`];
const preflight = spawnSync(process.execPath, [runner, ...commonArgs, '--preflight-only'], {
  cwd: root, encoding: 'utf8', env: runnerEnv, maxBuffer: 1_000_000,
});
if (preflight.status !== 0) fail('NBA_RECURRING_PREFLIGHT_FAILED');
const acquisition = spawnSync(process.execPath, [runner, ...commonArgs, '--real-paid-dispatch'], {
  cwd: root, encoding: 'utf8', env: runnerEnv, maxBuffer: 1_000_000,
});
if (acquisition.status !== 0) {
  console.log(JSON.stringify({ status: 'RECURRING_ACQUISITION_FAILED_NO_RETRY', scopeSha256: plan.approvalScope.scopeSha256,
    planDirectory: temporaryDirectory, dispatchAttempted: true, retry: false }));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ status: 'RECURRING_ACQUISITION_COMPLETED', scopeSha256: plan.approvalScope.scopeSha256,
    planDirectory: temporaryDirectory, paidRequests: plan.maximumRequests, expectedCredits: plan.expectedCredits,
    expiresAt: plan.approvalScope.expiresAt, retry: false }));
}