import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liveNBAOddsClient, operatorOnlyPaidAuthorization } from './nba-live-activation-overlays.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const parent = process.argv[2];
const activation = process.argv[4] === '--activation';
assert(process.argv[4] === undefined || activation, 'Unknown release mode.');
const output = resolve(process.argv[3] ?? join(root, '..', 'DeepSide-release-artifacts', `nba-acquisition-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}`));
assert(parent, 'Usage: node scripts/prepare-nba-acquisition-release.mjs PARENT_DIRECTORY [OUTPUT_DIRECTORY]');
assert(!existsSync(output), 'Release output must be new.');
const hash = data => createHash('sha256').update(data).digest('hex');
const parentManifest = JSON.parse(readFileSync(join(parent, 'inventory.json'), 'utf8'));
const expectedParentHashes = activation ? {
  'source.tar.gz': '8925f79b61a3bffc0e29b52e7527438f3b0c042623a28964bf86ba30123f2775',
  'production-build.tar.gz': '48ad108f670c0013e6c8e91fb50d5ac9fd895b7b8406117b0d48f0fd814146db',
} : {
  'source.tar.gz': '0a51c54b1879bbc011e37192b9f74390243f4b560bac359f21fd73602e450bce',
  'production-build.tar.gz': '9a0d22ac3df18bf13247a248d8cc8466ec565b3aa41938559e424f4391af3c2a',
};
const project = { projectId: 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX', orgId: 'team_Gf1pBKdYCU3m7ej4ZZYJJQTj', projectName: 'deepsidee' };
assert.equal(activation ? parentManifest.project.projectId : parentManifest.targetProjectId, project.projectId);
assert.equal(parentManifest.baselineCommit, '813a394a3b10dc3d0d78215b66b94903a20dce14');
assert.deepEqual(JSON.parse(readFileSync(join(root, '.vercel/project.json'), 'utf8')), project);
for (const [name, expected] of Object.entries(expectedParentHashes)) {
  assert.equal(hash(readFileSync(join(parent, name))), expected, `Sealed parent mismatch: ${name}`);
}
const overlays = activation ? ['app/api/ai/chat/route.ts', 'lib/nba/savedResearchAccess.ts',
  'lib/odds/client.ts', 'lib/odds/paidAuthorization.ts', 'next.config.ts'] : [
  'app/ai/page.tsx', 'app/api/ai/chat/route.ts', 'app/api/nba/research/plan/route.ts',
  'components/NBAPresentationCards.tsx', 'components/NBAResearchPlanConfirmation.tsx', 'components/NBAAcquisitionStatus.tsx',
  'lib/ai/agent/runner.ts', 'lib/finder/nbaEngine.ts', 'lib/nba/fullSlateScope.ts', 'lib/nba/prediction/researchPreflight.ts',
];
const source = join(output, 'source');
mkdirSync(source, { recursive: true });
const forbidden = path => path.split('/').some(part => /^(?:\.env(?:\..*)?|\.git|\.vercel|node_modules|\.cache|\.local.*)$/.test(part));
const listing = execFileSync('/usr/bin/tar', ['-tzf', join(parent, 'source.tar.gz')], { encoding: 'utf8' }).trim().split('\n');
assert(listing.every(path => !path.startsWith('/') && !path.split('/').includes('..') && !forbidden(path)));
execFileSync('/usr/bin/tar', ['-xzf', join(parent, 'source.tar.gz'), '-C', source]);
const parentFiles = new Map(parentManifest.files.map(file => [file.path, file]));
const changed = [];
for (const path of overlays) {
  const fromParent = activation && ['lib/odds/client.ts', 'lib/odds/paidAuthorization.ts', 'next.config.ts'].includes(path);
  const origin = fromParent ? join(source, path) : join(root, path);
  assert(lstatSync(origin).isFile() && !lstatSync(origin).isSymbolicLink(), `Invalid overlay: ${path}`);
  mkdirSync(dirname(join(source, path)), { recursive: true });
  if (!fromParent) copyFileSync(origin, join(source, path));
  let bytes = readFileSync(join(source, path));
  if (activation && path === 'lib/odds/client.ts') bytes = Buffer.from(liveNBAOddsClient(bytes.toString(), readFileSync(join(root, path), 'utf8')));
  if (activation && path === 'lib/odds/paidAuthorization.ts') bytes = Buffer.from(operatorOnlyPaidAuthorization(bytes.toString()));
  if (activation && path === 'next.config.ts') {
    const configFlags = { ...parentManifest.safety.flags };
    delete configFlags.NBA_FULL_SLATE_PAID_RESEARCH;
    bytes = Buffer.from(`import base from './release-next-base';\n\nexport default { ...base, distDir: '.next', env: { ...base.env, ...${JSON.stringify(configFlags, null, 2)} } };\n`);
  }
  writeFileSync(join(source, path), bytes);
  changed.push({ path, sha256: hash(bytes), parentSha256: parentFiles.get(path)?.sha256 ?? null });
}
const flags = parentManifest.safety.flags;
assert(Object.values(flags).every(value => value === 'false'));
const config = readFileSync(join(source, 'next.config.ts'), 'utf8');
for (const name of Object.keys(flags).filter(name => !activation || name !== 'NBA_FULL_SLATE_PAID_RESEARCH')) assert(config.includes(`"${name}": "false"`));
if (activation) assert(!config.includes('NBA_FULL_SLATE_PAID_RESEARCH'));
assert(!JSON.parse(readFileSync(join(source, 'vercel.json'), 'utf8')).crons);
assert.equal(JSON.parse(readFileSync(join(source, 'package.json'), 'utf8')).scripts.build, 'next build --webpack');
for (const path of ['lib/odds/client.ts', 'next.config.ts', 'release-next-base.ts', 'vercel.json', 'package.json', 'package-lock.json'].filter(path => !activation || !overlays.includes(path))) {
  assert.equal(hash(readFileSync(join(source, path))), parentFiles.get(path)?.sha256, `Safety/dependency file changed: ${path}`);
}
const preload = join(output, 'validation-preload.mjs');
copyFileSync(join(root, 'scripts/nba-release-safety-preload.mjs'), preload);
const home = join(output, 'validation-home');
mkdirSync(home);
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, TMPDIR: '/private/tmp', LANG: 'en_US.UTF-8',
  NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: `--import=${preload}`, ...flags };
const validations = [];
function run(name, args) {
  const log = join(output, `${name}.log`);
  const descriptor = openSync(log, 'w');
  let result;
  try { result = spawnSync(process.execPath, args, { cwd: source, env, stdio: ['ignore', descriptor, descriptor] }); }
  finally { closeSync(descriptor); }
  validations.push({ name, result: result.status === 0 ? 'PASS' : 'FAIL', exitCode: result.status, log });
  writeFileSync(join(output, 'validation.json'), JSON.stringify(validations, null, 2) + '\n');
  assert.equal(result.status, 0, `${name} failed: ${readFileSync(log, 'utf8').slice(-12000)}`);
  console.log(`${name}: PASS`);
}
console.log(`Isolated release: ${output}`);
symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
try {
  run('production-build', [join(root, 'node_modules/next/dist/bin/next'), 'build', '--webpack']);
  run('isolated-typecheck', [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--incremental', 'false']);
} finally { rmSync(join(source, 'node_modules'), { force: true }); }
rmSync(join(source, '.next/cache'), { recursive: true, force: true });
rmSync(join(source, 'tsconfig.tsbuildinfo'), { force: true });
const generated = new Set(['next-env.d.ts', 'tsconfig.json']);
const files = [];
function inventory(directory, prefix = '') {
  for (const name of readdirSync(directory).sort()) {
    const path = prefix ? `${prefix}/${name}` : name;
    const absolute = join(directory, name);
    const info = lstatSync(absolute);
    assert(!forbidden(path) && !info.isSymbolicLink(), `Forbidden artifact: ${path}`);
    if (info.isDirectory()) inventory(absolute, path);
    else {
      assert(info.isFile());
      const sha256 = hash(readFileSync(absolute));
      const kind = path.startsWith('.next/') ? 'build' : overlays.includes(path) ? 'nba-acquisition-overlay'
        : generated.has(path) ? 'next-generated' : 'sealed-parent';
      if (kind === 'sealed-parent') assert.equal(sha256, parentFiles.get(path)?.sha256, `Unrelated source drift: ${path}`);
      if (kind === 'nba-acquisition-overlay') assert.equal(sha256, changed.find(file => file.path === path).sha256);
      files.push({ path, sha256, bytes: info.size, kind });
    }
  }
}
inventory(source);
for (const path of [...parentFiles.keys()].filter(path => !path.startsWith('.next/'))) {
  assert(files.some(file => file.path === path), `Parent source file missing: ${path}`);
}
const routes = JSON.parse(readFileSync(join(source, '.next/server/app-paths-manifest.json'), 'utf8'));
for (const route of ['/api/ai/chat/route', '/api/nba/research/plan/route', '/api/nba/research/rankings/route']) assert(routes[route], `Built endpoint missing: ${route}`);
const cards = readFileSync(join(source, 'components/NBAPresentationCards.tsx'), 'utf8');
for (const token of ['LOW THRESHOLD', 'BEST', 'MOST_LIKELY', 'BEST_VALUE', 'Scoring details', 'Evidence and risks']) assert(cards.includes(token));
const sourceFiles = files.filter(file => file.kind !== 'build');
const archives = [];
for (const [name, members] of [['source.tar.gz', ['--exclude=./.next', '.']], ['production-build.tar.gz', ['.next']]]) {
  const path = join(output, name);
  execFileSync('/usr/bin/tar', ['-czf', path, '-C', source, ...members]);
  const membersList = execFileSync('/usr/bin/tar', ['-tzf', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim().split('\n');
  assert(membersList.every(member => !forbidden(member)));
  const extracted = join(output, `verify-${name}`);
  mkdirSync(extracted);
  execFileSync('/usr/bin/tar', ['-xzf', path, '-C', extracted]);
  const selected = name === 'source.tar.gz' ? sourceFiles : files.filter(file => file.kind === 'build');
  for (const file of selected) assert.equal(hash(readFileSync(join(extracted, file.path))), file.sha256, `Archive mismatch: ${file.path}`);
  rmSync(extracted, { recursive: true });
  archives.push({ name, path, sha256: hash(readFileSync(path)), bytes: lstatSync(path).size, verifiedFiles: selected.length });
}
const baseline = parentManifest.baselineCommit;
const status = execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const manifest = { output, source, preparedAt: new Date().toISOString(), baselineCommit: baseline, project,
  parent: { directory: parent, archives: expectedParentHashes }, overlays: changed, sourceFileCount: sourceFiles.length,
  buildFileCount: files.length - sourceFiles.length, files, archives, validations,
  safety: { flags, paidRequestsHardDisabled: !activation, paidAuthorization: activation ? 'server-operator-only; NBA-only; runtime flag and bounded one-run plan required' : 'hard-disabled',
    runtimeActivationFlag: activation ? 'NBA_FULL_SLATE_PAID_RESEARCH (absent defaults disabled)' : null,
    outboundNetworkBlockedDuringBuild: true, secretsCopied: false,
    cronJobs: 0, deploymentProtectionRequired: 'all', deployed: false, productionVariablesChanged: false },
  scope: { strategy: activation ? 'Sealed deployed acquisition fix plus five activation/session overlays' : 'Sealed verified NBA parent plus explicit ten-file acquisition/UI allowlist', unrelatedChangesIncluded: false,
    workspaceStatusSha256: hash(Buffer.from(status)), nextGeneratedFiles: [...generated] },
  rollbackTarget: 'dpl_APmfyNJ1RxNwHzqtEDVHgctZ1SWF' };
writeFileSync(join(output, 'inventory.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ output, sourceFileCount: sourceFiles.length, overlayCount: changed.length, validations, archives }, null, 2));