import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync,
  readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = process.argv[2];
assert(cli && isAbsolute(cli) && existsSync(cli), 'Provide the existing Vercel CLI JavaScript entry path.');
assert(process.argv.length === 3 || process.argv.length === 4 && process.argv[3] === '--hosted-synthetic-proof', 'Unexpected candidate option.');
const hostedSyntheticProof = process.argv[3] === '--hosted-synthetic-proof';
const project = JSON.parse(readFileSync(join(root, '.vercel/project.json'), 'utf8'));
assert.equal(project.projectId, 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX');
assert.equal(project.orgId, 'team_Gf1pBKdYCU3m7ej4ZZYJJQTj');
const hash = (bytes, algorithm = 'sha256') => createHash(algorithm).update(bytes).digest('hex');
const dry = JSON.parse(execFileSync(process.execPath, [cli, 'deploy', '--dry', '--json', '--scope', 'deepside',
  '--project', project.projectId], { cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
assert(Array.isArray(dry.files) && dry.files.length > 0);
const output = mkdtempSync('/private/tmp/deepside-private-preview-');
const source = join(output, 'source');
mkdirSync(source);
const policy = 'reports/nba-v1/acceptance-criteria-proposal-2026-11-02.json';
const forbidden = filename => filename.split('/').some(part => part === '..' || part === 'node_modules'
  || /^(?:\.git|\.vercel|\.env.*|\.cache|\.next.*|data|coverage|\.local-.*)$/.test(part))
  || filename.startsWith('reports/') && filename !== policy;
const originals = [];
for (const item of dry.files) {
  assert(typeof item.path === 'string' && !isAbsolute(item.path) && !forbidden(item.path), 'Unsafe upload input.');
  const origin = join(root, item.path);
  const metadata = lstatSync(origin);
  if (metadata.isDirectory()) continue;
  assert(metadata.isFile() && !metadata.isSymbolicLink(), 'Only regular upload files are allowed.');
  const bytes = readFileSync(origin);
  assert.equal(hash(bytes, 'sha1'), item.sha, `Source changed after dry run: ${item.path}`);
  mkdirSync(dirname(join(source, item.path)), { recursive: true });
  copyFileSync(origin, join(source, item.path));
  originals.push({ path: item.path, sha256: hash(bytes) });
}
assert(originals.some(item => item.path === policy));
for (const required of ['lib/nba/prediction/v1RunLease.ts', 'lib/nba/prediction/v1CaptureCheckpoint.ts',
  'lib/nba/prediction/v1HostedStreamingCoordinator.ts', 'lib/nba/prediction/v1PrivateArchive.mjs',
  'lib/nba/prediction/v1HostedRegistry.ts', 'lib/nba/prediction/v1DurablePublication.ts',
  'lib/nba/prediction/v1ArchivedResearch.ts', 'lib/nba/prediction/v1ArchivedResearchBatches.ts',
  'lib/nba/prediction/v1ArchivedBatchCheckpoint.ts', 'lib/finder/nbaPreparedPublicEvidence.ts',
  'lib/nba/prediction/v1SlateWorkerQueue.ts', 'lib/nba/prediction/v1FullSlateWorker.ts',
  'lib/nba/prediction/v1FullSlatePreparationWorker.ts', 'lib/nba/prediction/v1SavedResearchDiscoveryCheckpoint.ts',
  'app/api/nba/research/slate-worker/route.ts',
  'lib/nba/operatorPasskey.ts', 'lib/nba/operatorPasskeyClient.ts', 'lib/nba/operatorBrokerScope.mjs',
  'lib/nba/operatorBrokerScope.d.mts', 'app/api/nba/operator-passkey/route.ts',
  'lib/nba/historicalReplayStore.ts', 'app/api/nba/research/hosted-historical/route.ts',
  'app/research/nba-historical/page.tsx']) {
  assert(originals.some(item => item.path === required), `Missing required recovery source: ${required}`);
}
const historicalRoute = readFileSync(join(source, 'app/api/nba/research/hosted-historical/route.ts'), 'utf8');
assert(historicalRoute.includes('readNBAOperatorSession') && historicalRoute.includes("process.env.VERCEL_ENV !== 'preview'"),
  'Historical route must require Preview and operator authentication.');
const flags = Object.fromEntries(['ODDS_AUTO_REFRESH', 'NBA_ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH',
  'NBA_PROSPECTIVE_COLLECTION_ENABLED', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT', 'NBA_FULL_SLATE_PAID_RESEARCH']
  .map(name => [name, 'false']));
const buildFlags = { ...flags, NBA_V1_HOSTED_SYNTHETIC_PROOF: hostedSyntheticProof ? 'true' : 'false' };
const config = readFileSync(join(source, 'next.config.ts'), 'utf8');
writeFileSync(join(source, 'release-next-base.ts'), config);
writeFileSync(join(source, 'next.config.ts'), `import base from './release-next-base';\nexport default { ...base, distDir: '.next', env: { ...base.env, ...${JSON.stringify(buildFlags)} } };\n`);
const vercel = JSON.parse(readFileSync(join(source, 'vercel.json'), 'utf8'));
delete vercel.crons;
writeFileSync(join(source, 'vercel.json'), `${JSON.stringify(vercel, null, 2)}\n`);
const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
pkg.scripts.build = 'next build --webpack';
writeFileSync(join(source, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
writeFileSync(join(source, 'next-env.d.ts'), '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n');
copyFileSync(join(root, 'scripts/nba-release-safety-preload.mjs'), join(output, 'validation-preload.mjs'));
mkdirSync(join(output, 'validation-home'));
const validations = [];
const env = { PATH: process.env.PATH, HOME: join(output, 'validation-home'), TMPDIR: '/private/tmp',
  NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: `--import=${join(output, 'validation-preload.mjs')}`, ...buildFlags };
symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
try {
  for (const [label, args] of [
    ['build', [join(root, 'node_modules/next/dist/bin/next'), 'build', '--webpack']],
    ['bundled-pdf', [join(root, 'scripts/verify-bundled-nba-pdf.mjs'), source]],
    ['typecheck', [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--incremental', 'false']],
  ]) {
    const descriptor = openSync(join(output, `${label}.log`), 'w', 0o600);
    let result;
    try { result = spawnSync(process.execPath, args, { cwd: source, env, stdio: ['ignore', descriptor, descriptor] }); }
    finally { closeSync(descriptor); }
    validations.push({ label, exitCode: result.status, passed: result.status === 0 });
    writeFileSync(join(output, 'validation.json'), JSON.stringify(validations, null, 2));
    console.log(JSON.stringify({ output, label, passed: result.status === 0 }));
    assert.equal(result.status, 0, `Isolated ${label} failed; inspect ${join(output, `${label}.log`)}`);
  }
} finally {
  rmSync(join(source, 'node_modules'), { force: true });
}
const routes = JSON.parse(readFileSync(join(source, '.next/server/app-paths-manifest.json'), 'utf8'));
for (const route of ['/api/ai/chat/route', '/api/nba/research/authority/route',
  '/api/nba/research/manual-run/route', '/api/nba/research/rankings/route',
  '/api/nba/research/slate-worker/route',
  '/api/nba/research/hosted-historical/route', '/research/nba-historical/page']) assert(routes[route], `Missing route: ${route}`);
for (const action of ['backfill-purchase', 'historical-replay', 'resume', 'purchased', 'recovery', 'archived-research', 'archived-progress']) {
  assert(readFileSync(join(source, 'app/api/nba/research/manual-run/route.ts'), 'utf8').includes(action), `Missing staged route action: ${action}`);
}
const files = [];
const visit = directory => {
  for (const name of readdirSync(directory).sort()) {
    if (name.startsWith('.next') || name.endsWith('.tsbuildinfo')) continue;
    const absolute = join(directory, name);
    const filename = relative(source, absolute);
    const info = lstatSync(absolute);
    assert(!forbidden(filename) || info.isDirectory() && policy.startsWith(`${filename}/`));
    assert(!info.isSymbolicLink());
    if (info.isDirectory()) visit(absolute);
    else files.push({ path: filename, sha256: hash(readFileSync(absolute)), bytes: info.size });
  }
};
visit(source);
const sourceSHA256 = hash(JSON.stringify(files));
const manifest = { schema: 'deepside-private-preview-candidate/1', preparedAt: new Date().toISOString(),
  output, source, project, sourceSHA256, originals, files, validations,
  overlays: ['next.config.ts', 'release-next-base.ts', 'vercel.json', 'package.json', 'next-env.d.ts'],
  safety: { automaticCollectionFlags: flags, hostedSyntheticProof, cronJobs: 0, secretsCopied: false, deployed: false,
    workerSchedulerConfigured: false,
    deploymentProtectionRequired: 'all', productionChanges: false, paidRequests: 0,
    manualOneGameRequiresSeparateFlagAndSignedApproval: true } };
writeFileSync(join(output, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify({ status: 'STAGED_NOT_OPERATIONALLY_VERIFIED', output, source,
  sourceSHA256, fileCount: files.length, deployed: false, paidRequests: 0 }));