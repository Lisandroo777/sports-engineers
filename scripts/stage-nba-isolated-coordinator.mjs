import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [baselineArg, manifestArg, outputArg] = process.argv.slice(2);
if (!baselineArg || !manifestArg || !outputArg || !isAbsolute(baselineArg)
  || !isAbsolute(manifestArg) || !isAbsolute(outputArg)) {
  throw new Error('Expected absolute baseline, manifest and new output paths.');
}
const baseline = resolve(baselineArg);
const output = resolve(outputArg);
if (!relative(root, output).startsWith('..') || !relative(baseline, output).startsWith('..')) {
  throw new Error('Output must be outside the repository and baseline.');
}
const manifest = JSON.parse(await readFile(manifestArg, 'utf8'));
if (!manifest || !Array.isArray(manifest.files) || manifest.source !== baseline) throw new Error('Invalid baseline manifest.');

const appFiles = new Set([
  'app/api/nba/research/authority/route.ts',
  'app/api/nba/research/preparation/route.ts',
  'app/api/nba/research/hosted-acquisition/route.ts',
  'app/api/nba/research/slate-worker/route.ts',
  'app/research/mockData.ts',
]);
const overlay = [
  'app/api/nba/research/preparation/route.ts',
  'app/api/nba/research/hosted-acquisition/route.ts',
  'app/api/nba/research/coordinator-bridge/route.ts',
  'lib/nba/coordinatorBridge.ts',
  'lib/nba/prediction/v1AcquisitionConsistencyGate.ts',
];
const rootFiles = new Set(['package.json', 'package-lock.json', 'next.config.ts', 'next-env.d.ts']);
const accepted = path => rootFiles.has(path) || appFiles.has(path)
  || ['lib/', 'components/', 'communication/', 'scripts/', 'public/'].some(prefix => path.startsWith(prefix));
const digest = value => createHash('sha256').update(value).digest('hex');
const safePath = path => typeof path === 'string' && path.length > 0 && !isAbsolute(path)
  && !path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('.'));
const seen = new Set();
const files = [];

// Refuse to overwrite any existing candidate or follow links from the sealed source.
await mkdir(output);
async function copy(source, path, expected) {
  if (!safePath(path) || !(await lstat(source)).isFile()) throw new Error('Candidate source path invalid.');
  const bytes = await readFile(source);
  const sha256 = digest(bytes);
  if (expected && sha256 !== expected) throw new Error(`Baseline content mismatch: ${path}`);
  const target = join(output, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes, { flag: 'wx' });
  return { path, sha256 };
}
for (const entry of manifest.files) {
  if (!entry || !safePath(entry.path) || !/^[a-f0-9]{64}$/.test(entry.sha256) || seen.has(entry.path)) {
    // Hidden baseline files are intentionally omitted.
    if (entry && typeof entry.path === 'string' && entry.path.startsWith('.')) continue;
    throw new Error('Invalid baseline file manifest.');
  }
  seen.add(entry.path);
  if (accepted(entry.path) && !overlay.includes(entry.path)) {
    files.push(await copy(join(baseline, entry.path), entry.path, entry.sha256));
  }
}
for (const path of overlay) files.push(await copy(join(root, path), path));
const tsconfig = {
  compilerOptions: { target: 'ES2017', lib: ['dom', 'dom.iterable', 'esnext'], allowJs: true,
    skipLibCheck: true, strict: true, noEmit: true, allowImportingTsExtensions: true,
    esModuleInterop: true, module: 'esnext', moduleResolution: 'bundler', resolveJsonModule: true,
    isolatedModules: true, jsx: 'react-jsx', incremental: true, plugins: [{ name: 'next' }],
    paths: { '@/*': ['./*'] } },
  include: ['next-env.d.ts', 'app/**/*.ts', '.next/types/**/*.ts', '.next/dev/types/**/*.ts'],
  exclude: ['node_modules'],
};
const config = `${JSON.stringify(tsconfig, null, 2)}\n`;
await writeFile(join(output, 'tsconfig.json'), config, { flag: 'wx' });
files.push({ path: 'tsconfig.json', sha256: digest(config) });
files.sort((a, b) => a.path.localeCompare(b.path));
const result = { version: 1, baselineManifestSha256: digest(await readFile(manifestArg)),
  routes: [...appFiles].filter(path => path.endsWith('/route.ts')).concat(overlay[2]), files };
await writeFile(join(output, 'coordinator-manifest.json'), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
console.log(`Staged ${files.length} files and ${result.routes.length} routes at ${output}`);
