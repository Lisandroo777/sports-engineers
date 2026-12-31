import { createHash } from 'node:crypto';
import { constants, existsSync, lstatSync, openSync, readFileSync, realpathSync, writeSync, fsyncSync, closeSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const typescript = createRequire(import.meta.url)('typescript');
const supportedMarkets = ['player_points', 'player_rebounds', 'player_assists', 'player_threes', 'player_blocks', 'player_steals',
  'player_turnovers', 'player_points_rebounds_assists', 'player_points_rebounds', 'player_points_assists', 'player_rebounds_assists'];

const fail = () => { throw new Error('LOCAL_NBA_SCOPE_APPROVAL_REJECTED'); };
const args = process.argv.slice(2);
const planArgument = args.find(value => value.startsWith('--plan-dir='));
const scopeArgument = args.find(value => value.startsWith('--approve-paid-scope-sha256='));
if (args.length !== 3 || !planArgument || !scopeArgument || !args.includes('--acknowledge-billing-not-a-cap')
  || process.env.VERCEL || process.env.NODE_ENV === 'production') fail();
const planDirectory = planArgument.slice('--plan-dir='.length);
const approvedScopeSha256 = scopeArgument.slice('--approve-paid-scope-sha256='.length);
if (!planDirectory.startsWith('/private/tmp/') || path.resolve(planDirectory) !== planDirectory
  || realpathSync(planDirectory) !== planDirectory || !/^[a-f0-9]{64}$/.test(approvedScopeSha256)) fail();
const planPath = path.join(planDirectory, 'plan.json');
try { const stat = lstatSync(planPath); if (!stat.isFile() || stat.isSymbolicLink()) fail(); } catch { fail(); }
let plan;
try { plan = JSON.parse(readFileSync(planPath, 'utf8')); } catch { fail(); }
const { planSha256, ...unsigned } = plan ?? {};
if (!/^[a-f0-9]{64}$/.test(planSha256 ?? '') || createHash('sha256').update(JSON.stringify(unsigned)).digest('hex') !== planSha256
  || plan.approvalScope?.scopeSha256 !== approvedScopeSha256 || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH'
  || plan.paidAuthorization !== 'NOT_GRANTED' || !Array.isArray(plan.games) || plan.games.length < 1
  || plan.retries !== 0
  || !Array.isArray(plan.markets) || plan.markets.length < 1 || new Set(plan.markets).size !== plan.markets.length
  || plan.markets.some(market => !supportedMarkets.includes(market))
  || JSON.stringify(plan.regions) !== JSON.stringify(['us', 'us2']) || plan.maximumRequests !== plan.games.length
  || plan.expectedCredits !== plan.games.length * plan.markets.length * plan.regions.length
  || plan.games.some(game => game.expectedCredits !== plan.markets.length * plan.regions.length)) fail();
const operatorSecret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
if (typeof operatorSecret !== 'string' || operatorSecret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(operatorSecret)) {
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

const [{ issueLocalSlateSignedApproval }, { createLocalSlateApprovalScope }] = await Promise.all([
  import('../lib/nba/prediction/localSlateSignedApproval.ts'),
  import('../lib/nba/prediction/localSlateApprovalScope.ts'),
]);
const expectedScope = createLocalSlateApprovalScope({ slateDate: plan.slateDate, games: plan.games,
  markets: plan.markets, regions: plan.regions, oddsFormat: plan.oddsFormat, nowMs: Date.parse(plan.evaluatedAt) });
if (JSON.stringify(expectedScope) !== JSON.stringify(plan.approvalScope)
  || plan.maximumRequests !== expectedScope.requestCount || plan.expectedCredits !== expectedScope.expectedCredits
  || plan.games.some(game => game.expectedCredits !== plan.markets.length * plan.regions.length)) fail();
const approval = issueLocalSlateSignedApproval(plan.approvalScope, operatorSecret, Date.now());
const approvalPath = path.join(planDirectory, 'operator-approval.json');
const approvalBytes = Buffer.from(JSON.stringify(approval));
let approvalFd;
try {
  approvalFd = openSync(approvalPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let offset = 0;
  while (offset < approvalBytes.length) {
    const written = writeSync(approvalFd, approvalBytes, offset, approvalBytes.length - offset);
    if (written <= 0) fail();
    offset += written;
  }
  fsyncSync(approvalFd);
} catch { fail(); }
finally { if (approvalFd !== undefined) closeSync(approvalFd); }
const directoryFd = openSync(planDirectory, constants.O_RDONLY | constants.O_DIRECTORY);
try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
console.log(JSON.stringify({ status: 'SIGNED_SCOPE_APPROVAL_READY', scopeSha256: approval.scopeSha256,
  expiresAt: approval.expiresAt, approvalFile: approvalPath, secretDisplayed: false, dispatchPerformed: false }));