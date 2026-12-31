import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { liveNBAOddsClient, operatorOnlyPaidAuthorization } from './nba-live-activation-overlays.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const ts = require('typescript');
const output = resolve(process.argv[2] ?? '');
assert(process.argv[2], 'Usage: node scripts/verify-nba-acquisition-release.mjs RELEASE_DIRECTORY');
const manifest = JSON.parse(readFileSync(join(output, 'inventory.json'), 'utf8'));
const activation = manifest.safety.paidRequestsHardDisabled === false;
const source = join(output, 'source');
const hash = data => createHash('sha256').update(data).digest('hex');
assert.equal(manifest.project.projectId, 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX');
assert.equal(manifest.project.orgId, 'team_Gf1pBKdYCU3m7ej4ZZYJJQTj');
assert.equal(manifest.project.projectName, 'deepsidee');
const allowed = new Set(activation ? ['app/api/ai/chat/route.ts', 'lib/nba/savedResearchAccess.ts',
  'lib/odds/client.ts', 'lib/odds/paidAuthorization.ts', 'next.config.ts'] : [
  'app/ai/page.tsx', 'app/api/ai/chat/route.ts', 'app/api/nba/research/plan/route.ts',
  'components/NBAPresentationCards.tsx', 'components/NBAResearchPlanConfirmation.tsx', 'components/NBAAcquisitionStatus.tsx',
  'lib/ai/agent/runner.ts', 'lib/finder/nbaEngine.ts', 'lib/nba/fullSlateScope.ts', 'lib/nba/prediction/researchPreflight.ts',
]);
assert.equal(manifest.overlays.length, allowed.size);
assert(manifest.overlays.every(file => allowed.has(file.path)));
const expected = new Map(manifest.files.map(file => [file.path, file]));
const actual = [];
function walk(directory, prefix = '') {
  for (const name of readdirSync(directory).sort()) {
    const path = prefix ? `${prefix}/${name}` : name;
    const absolute = join(directory, name);
    const info = lstatSync(absolute);
    assert(!info.isSymbolicLink(), `Symlink present: ${path}`);
    assert(!/^(?:\.env(?:\..*)?|\.vercel|node_modules|\.git|\.cache)$/.test(name), `Forbidden member: ${path}`);
    assert(!/\.(?:test|spec)\.[^.]+$/.test(path), `Test artifact present: ${path}`);
    if (info.isDirectory()) walk(absolute, path);
    else {
      assert(info.isFile());
      assert.equal(hash(readFileSync(absolute)), expected.get(path)?.sha256, `Unsealed file: ${path}`);
      actual.push(path);
    }
  }
}
walk(source);
assert.equal(actual.length, expected.size);
for (const archive of manifest.archives) assert.equal(hash(readFileSync(join(output, archive.name))), archive.sha256, archive.name);
const parent = JSON.parse(readFileSync(join(manifest.parent.directory, 'inventory.json'), 'utf8'));
const parentFiles = new Map(parent.files.map(file => [file.path, file]));
const generatedDifferences = [];
for (const file of manifest.files.filter(entry => entry.kind !== 'build' && !allowed.has(entry.path))) {
  if (file.sha256 !== parentFiles.get(file.path)?.sha256) generatedDifferences.push(file.path);
}
assert.equal(generatedDifferences.length, 0, 'Non-allowlisted source must remain byte-identical to parent.');
for (const file of manifest.overlays) {
  assert.equal(hash(readFileSync(join(source, file.path))), file.sha256);
  if (!activation || ['app/api/ai/chat/route.ts', 'lib/nba/savedResearchAccess.ts'].includes(file.path)) {
    assert.equal(hash(readFileSync(join(root, file.path))), file.sha256, `Canonical fix drifted: ${file.path}`);
  }
}
const flags = manifest.safety.flags;
assert.equal(Object.keys(flags).length, 6);
assert(Object.values(flags).every(value => value === 'false'));
assert(!JSON.parse(readFileSync(join(source, 'vercel.json'), 'utf8')).crons);
const client = readFileSync(join(source, 'lib/odds/client.ts'), 'utf8');
if (activation) {
  assert.equal(client, liveNBAOddsClient(readFileSync(join(manifest.parent.directory, 'source/lib/odds/client.ts'), 'utf8'),
    readFileSync(join(root, 'lib/odds/client.ts'), 'utf8')));
  assert.equal(readFileSync(join(source, 'lib/odds/paidAuthorization.ts'), 'utf8'),
    operatorOnlyPaidAuthorization(readFileSync(join(manifest.parent.directory, 'source/lib/odds/paidAuthorization.ts'), 'utf8')));
  const config = readFileSync(join(source, 'next.config.ts'), 'utf8');
  assert(!config.includes('NBA_FULL_SLATE_PAID_RESEARCH'));
  for (const name of Object.keys(flags).filter(name => name !== 'NBA_FULL_SLATE_PAID_RESEARCH')) assert(config.includes(`"${name}": "false"`));
}
const transpiled = ts.transpileModule(client, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const exports = {};
const stub = new Proxy({}, { get: (_, name) => String(name).endsWith('MARKETS') ? [] : () => true });
const env = { ...Object.fromEntries(Object.keys(flags).map(name => [name, 'true'])),
  PAID_RESEARCH_OPERATOR_SECRET: 'synthetic-only-release-verification-key-at-least-32-characters' };
const authority = {};
if (activation) {
  const authorization = ts.transpileModule(readFileSync(join(source, 'lib/odds/paidAuthorization.ts'), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
  vm.runInNewContext(authorization, { exports: authority, process: { env }, require });
}
vm.runInNewContext(transpiled, { exports, process: { env },
  require: name => name.startsWith('node:') ? require(name) : activation && name === './paidAuthorization' ? authority
    : name === './autoRefreshLedger' ? { ...stub, getOddsRefreshLimits: () => ({ perSearchCredits: 70 }) } : stub,
  console, URL, setTimeout, Buffer });
assert.equal(exports.isPaidRefreshAllowed('nba'), false);
let providerInvoked = false;
await exports.withOneRunPaidRefresh(async () => {
  assert.equal(exports.isPaidRefreshAllowed('nba'), false);
  await assert.rejects(() => exports.withBoundedOddsRequest('/sports/basketball_nba/odds', { markets: 'player_points', regions: 'us,us2' },
    async () => { providerInvoked = true; }), activation ? /verified caller authority required/ : /Paid requests disabled in this release/);
});
if (activation) {
  const browser = new Request('https://candidate.example/api/ai/chat', { method: 'POST', headers: { cookie: 'read-grant=value' } });
  assert.equal(authority.isPaidResearchRequestAuthorized(browser), false);
  const operator = new Request('https://candidate.example/api/ai/chat', { method: 'POST', headers: { authorization: `Bearer ${env.PAID_RESEARCH_OPERATOR_SECRET}` } });
  await authority.withPaidResearchAuthorization(operator, () => exports.withOneRunPaidRefresh(async () => {
    assert.equal(exports.isPaidRefreshAllowed('nba'), true);
    assert.equal(exports.isPaidRefreshAllowed(), false);
    env.NBA_FULL_SLATE_PAID_RESEARCH = 'false';
    assert.equal(exports.isPaidRefreshAllowed('nba'), false);
  }, { sport: 'nba', nbaFullSlate: true, maxCredits: 6, maxRequests: 1 }));
  assert.equal(exports.isPaidRefreshAllowed('nba'), false);
  assert(readFileSync(join(source, 'app/api/ai/chat/route.ts'), 'utf8').includes('savedResearchReadCookie'));
}
assert.equal(providerInvoked, false);
const builtRoutes = JSON.parse(readFileSync(join(source, '.next/server/app-paths-manifest.json'), 'utf8'));
const endpoints = ['/api/ai/chat/route', '/api/nba/research/plan/route', '/api/nba/research/rankings/route'];
assert(endpoints.every(route => builtRoutes[route] && existsSync(join(source, '.next/server', builtRoutes[route]))));
const page = readFileSync(join(source, 'app/ai/page.tsx'), 'utf8');
assert(page.includes('NBA_PRIORITY_ACQUISITION_MARKETS') && page.includes('plan.complete && !plan.estimatedCredits'));
assert(page.includes('NBAResearchPlanConfirmation') && page.includes('Acquisition &amp; market coverage details'));
const cards = readFileSync(join(source, 'components/NBAPresentationCards.tsx'), 'utf8');
for (const feature of ['LOW THRESHOLD', 'BEST', 'MOST_LIKELY', 'BEST_VALUE', 'Scoring details', 'Evidence and risks']) assert(cards.includes(feature));
assert(manifest.validations.every(check => check.result === 'PASS'));
const report = { verifiedAt: new Date().toISOString(), project: manifest.project, sourceFiles: manifest.sourceFileCount,
  buildFiles: manifest.buildFileCount, verifiedInventoryFiles: actual.length, nbaOnlyOverlayFiles: [...allowed],
  unrelatedSourceDifferences: generatedDifferences, archives: manifest.archives,
  endpoints, hostileFlagsPaidGuard: 'PASS', activationAuthorityAndScopeCheck: activation ? 'PASS' : 'not applicable', providerCallbackInvoked: false,
  safety: manifest.safety, validations: manifest.validations, result: 'PASS' };
writeFileSync(join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));