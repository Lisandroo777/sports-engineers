import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync,
  readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const ts = require('typescript');
const timestamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-');
const output = `/private/tmp/deepside-nba-release-${timestamp}`;
const source = join(output, 'source');
const flags = Object.fromEntries(['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH',
  'NBA_PROSPECTIVE_COLLECTION_ENABLED', 'NBA_FULL_SLATE_PAID_RESEARCH', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT']
  .map(name => [name, 'false']));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const excluded = path => path.split('/').some(part => /^(?:\.env(?:\..*)?|\.git|\.vercel|\.cache|\.next.*|node_modules|coverage|__tests__|__fixtures__|source-snapshots.*)$/.test(part))
  || /(?:\.(?:test|spec|fixture)\.|\.spec\.helper\.|\.tsbuildinfo$|\.source$|\.pem$|\.key$)/.test(path);
const entries = new Map();
const exclusions = [];
const overlays = [];
mkdirSync(source, { recursive: true });
const write = (path, bytes) => {
  mkdirSync(dirname(join(source, path)), { recursive: true });
  writeFileSync(join(source, path), bytes);
};
function copy(path) {
  if (excluded(path)) { exclusions.push(path); return; }
  const absolute = join(root, path);
  const info = lstatSync(absolute);
  assert(!info.isSymbolicLink(), `Source symlink rejected: ${path}`);
  if (info.isDirectory()) {
    for (const name of readdirSync(absolute).sort()) copy(`${path}/${name}`);
  } else {
    assert(info.isFile(), `Non-regular input: ${path}`);
    const bytes = readFileSync(absolute);
    write(path, bytes);
    entries.set(path, { path, canonicalSha256: hash(bytes) });
  }
}
for (const directory of ['app', 'components', 'lib', 'communication', 'public']) copy(directory);
for (const path of ['package.json', 'package-lock.json', 'tsconfig.json', 'next-env.d.ts', 'next.config.ts',
  'AGENTS.md', 'eslint.config.mjs', 'postcss.config.mjs', 'vercel.json']) copy(path);
for (const path of ['middleware.ts', 'proxy.ts', 'instrumentation.ts', 'instrumentation-client.ts']) {
  if (existsSync(join(root, path))) copy(path);
}
const frozen = ['holdout-freeze.json', 'publication-criteria.json', 'validation.json',
  'price-backtest-2025.json', 'price-backtest-2026.json', 'prospective-freeze-v1.json'];
for (const name of frozen) {
  const path = `reports/nba-v2/${name}`;
  if (existsSync(join(root, path))) copy(path);
}
const dependencyData = [];
write('next-env.d.ts', '/// <reference types="next" />\n/// <reference types="next/image-types/global" />\n');
overlays.push({ path: 'next-env.d.ts', reason: 'Remove canonical verification-build type reference; Next regenerates release-local route declarations.' });
for (const path of entries.keys()) {
  if (!/\.[cm]?[jt]sx?$/.test(path)) continue;
  const text = readFileSync(join(source, path), 'utf8');
  for (const imported of ts.preProcessFile(text, true, true).importedFiles) {
    const specifier = imported.fileName;
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) continue;
    const target = specifier.startsWith('@/') ? resolve(source, specifier.slice(2))
      : resolve(source, dirname(path), specifier);
    assert(target.startsWith(source + sep), `Import escapes bundle: ${path}: ${specifier}`);
    const candidates = [target, ...['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.d.ts']
      .map(extension => target + extension), ...['index.ts', 'index.tsx', 'index.js'].map(name => join(target, name))];
    if (candidates.some(candidate => existsSync(candidate) && lstatSync(candidate).isFile())) continue;
    const local = relative(source, target);
    assert(local.startsWith('reports/nba-v2/') && frozen.includes(local.slice('reports/nba-v2/'.length))
      || local.startsWith('data/') && extname(local) === '.json', `Missing/excluded local import: ${path}: ${specifier}`);
    assert(!local.startsWith('data/'), `Runtime data requires explicit public-data review: ${path}: ${specifier}`);
    copy(local);
    dependencyData.push({ importer: path, path: local });
  }
}

const baseConfig = readFileSync(join(source, 'next.config.ts'));
write('release-next-base.ts', baseConfig);
write('next.config.ts', `import base from './release-next-base';\n\nexport default { ...base, distDir: '.next', env: { ...base.env, ...${JSON.stringify(flags, null, 2)} } };\n`);
overlays.push({ path: 'next.config.ts', reason: 'Compile six public safety flags to false; fixed isolated dist directory.',
  preservedConfig: 'release-next-base.ts' });
const clientPath = 'lib/odds/client.ts';
let client = readFileSync(join(source, clientPath), 'utf8');
const clientAST = ts.createSourceFile(clientPath, client, ts.ScriptTarget.Latest, true);
const replacements = [
  ['isPaidRefreshAllowed', '{\n  return false;\n}'],
  ['reservePaidRequest', "{\n  throw new OddsRefreshNotAuthorizedError('Paid requests disabled in this release.');\n}"],
].map(([name, body]) => {
  const declarations = clientAST.statements.filter(statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name);
  assert.equal(declarations.length, 1, `Paid safety overlay function changed: ${name}`);
  assert(declarations[0].body, `Paid safety overlay missing body: ${name}`);
  return { start: declarations[0].body.getStart(clientAST), end: declarations[0].body.end, body };
});
for (const replacement of replacements.sort((left, right) => right.start - left.start)) {
  client = client.slice(0, replacement.start) + replacement.body + client.slice(replacement.end);
}
write(clientPath, client);
overlays.push({ path: clientPath, reason: 'Unconditional paid-authorization denial and paid reservation rejection, all sports; release copy only.' });
const vercel = JSON.parse(readFileSync(join(source, 'vercel.json'), 'utf8'));
delete vercel.crons;
write('vercel.json', JSON.stringify(vercel, null, 2) + '\n');
overlays.push({ path: 'vercel.json', reason: 'Remove all scheduled crons, release copy only.' });
const pkg = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
pkg.scripts.build = 'next build --webpack';
write('package.json', JSON.stringify(pkg, null, 2) + '\n');
overlays.push({ path: 'package.json', reason: 'Pin release build command to verified webpack path.' });
copyFileSync(join(root, 'scripts/nba-release-safety-preload.mjs'), join(output, 'validation-preload.mjs'));
mkdirSync(join(output, 'validation-home'));
const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: join(output, 'validation-home'),
  TMPDIR: '/private/tmp', LANG: 'en_US.UTF-8', NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
  NODE_OPTIONS: `--import=${join(output, 'validation-preload.mjs')}`, ...flags };
const validations = [];
function run(label, args, cwd = source, extraEnv = {}) {
  const log = join(output, `${label}.log`);
  const descriptor = openSync(log, 'w');
  let result;
  try { result = spawnSync(process.execPath, args, { cwd, env: { ...env, ...extraEnv }, stdio: ['ignore', descriptor, descriptor] }); }
  finally { closeSync(descriptor); }
  validations.push({ label, status: result.status === 0 ? 'PASS' : 'FAIL', exitCode: result.status, log });
  writeFileSync(join(output, 'validation.json'), JSON.stringify(validations, null, 2) + '\n');
  if (result.status !== 0) {
    console.error(readFileSync(log, 'utf8').slice(-16000));
    throw new Error(`${label} failed; evidence retained at ${output}`);
  }
  console.log(`${label}: PASS (${log})`);
}
console.log(`Isolated release: ${output}`);
const transpiled = ts.transpileModule(client, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const exports = {};
const stub = new Proxy({}, { get: (_, name) => name.endsWith('MARKETS') ? [] : () => true });
const sandbox = { exports, process: { env: Object.fromEntries(Object.keys(flags).map(name => [name, 'true'])) },
  require: name => name === 'node:async_hooks' ? require(name) : stub, console, URL, setTimeout, Buffer };
vm.runInNewContext(transpiled, sandbox);
assert.equal(exports.isPaidRefreshAllowed(), false);
await exports.withOneRunPaidRefresh(async () => {
  assert.equal(exports.isPaidRefreshAllowed(), false);
  await assert.rejects(() => exports.withBoundedOddsRequest('/sports/baseball_mlb/odds', { markets: 'h2h', regions: 'us' },
    async () => { throw new Error('Provider operation must not execute.'); }), /Paid requests disabled in this release/);
});
validations.push({ label: 'hostile-production-paid-guard', status: 'PASS' });
symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
try {
  run('canonical-focused-tests', [join(root, 'node_modules/vitest/vitest.mjs'), 'run',
    'lib/nba/savedResearchAccess.test.ts', 'app/api/nba/research/rankings/route.test.ts',
    'app/api/ai/chat/cacheOnly.test.ts'], root, { NODE_ENV: 'test' });
  run('production-build', [join(root, 'node_modules/next/dist/bin/next'), 'build', '--webpack']);
  run('release-typecheck', [join(root, 'node_modules/typescript/bin/tsc'), '--noEmit', '--incremental', 'false']);
} finally {
  rmSync(join(source, 'node_modules'), { force: true });
}
rmSync(join(source, 'tsconfig.tsbuildinfo'), { force: true });
rmSync(join(source, '.next/cache'), { recursive: true, force: true });
const files = [];
function inventory(directory, build = false) {
  for (const name of readdirSync(directory).sort()) {
    const absolute = join(directory, name);
    const path = relative(source, absolute);
    if (!build && path === '.next') continue;
    assert(!excluded(path) || build && (path === '.next' || path.startsWith('.next/')), `Excluded release artifact: ${path}`);
    const info = lstatSync(absolute);
    assert(!info.isSymbolicLink(), `Artifact symlink: ${path}`);
    if (info.isDirectory()) inventory(absolute, build);
    else files.push({ ...entries.get(path), path, bytes: info.size, sha256: hash(readFileSync(absolute)),
      kind: path.startsWith('.next/') ? 'build' : 'source' });
  }
}
inventory(source, true);
for (const entry of entries.values()) {
  assert.equal(hash(readFileSync(join(root, entry.path))), entry.canonicalSha256, `Canonical source changed during validation: ${entry.path}`);
}
const sourceArchive = join(output, 'source.tar.gz');
const buildArchive = join(output, 'production-build.tar.gz');
for (const [archive, args] of [[sourceArchive, ['--exclude=./.next', '.']], [buildArchive, ['.next']]]) {
  const packed = spawnSync('/usr/bin/tar', ['-czf', archive, '-C', source, ...args], { env, encoding: 'utf8' });
  assert.equal(packed.status, 0, packed.stderr);
  const listing = spawnSync('/usr/bin/tar', ['-tzf', archive], { env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(listing.status, 0);
  assert(!listing.stdout.split('\n').some(path => /(?:^|\/)(?:node_modules|\.env(?:\.[^/]*)?|\.vercel|\.git)(?:\/|$)/.test(path)), 'Forbidden archive member');
}
const manifest = { output, source, preparedAt: new Date().toISOString(), origin: 'Current canonical filesystem, not a Git baseline',
  sourceFiles: files.filter(file => file.kind === 'source').length, buildFiles: files.filter(file => file.kind === 'build').length,
  flags, overlays, dependencyData, files, exclusions,
  excludedRoots: ['.env*', '.vercel', '.git', '.cache', '.local-*', 'data (no reviewed runtime imports)',
    'reports except six frozen constants', 'execution evidence', 'source-snapshots*', 'tests and fixtures', 'node_modules'],
  validations, archives: [sourceArchive, buildArchive].map(path => ({ path, sha256: hash(readFileSync(path)) })),
  production: { deployed: false, tokenIssued: false, secretsCopied: false, secretsChanged: false,
    newProductionKeyVerified: false, projectLinked: false,
    instruction: 'Deployment is not authorized. Before any separately approved deployment, explicitly verify the intended Vercel team/project; do not infer it from this unlinked bundle. Runtime storage and credentials must be reviewed separately.' } };
writeFileSync(join(output, 'inventory.json'), JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(join(output, 'validation.json'), JSON.stringify(validations, null, 2) + '\n');
console.log(JSON.stringify({ output, sourceFiles: manifest.sourceFiles, buildFiles: manifest.buildFiles,
  archives: manifest.archives, validations }, null, 2));