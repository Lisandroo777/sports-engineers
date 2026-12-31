import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const root = process.cwd();
const baseline = 'c2303cf2310c56f32b691e0aaa3e9483c66d1ca6';
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const changed = new Set([
  ...git('diff', '--name-only', baseline, '--').trim().split('\n'),
  ...git('ls-files', '--others', '--exclude-standard').trim().split('\n'),
].filter(Boolean));
const frozenReports = new Set(['holdout-freeze.json', 'publication-criteria.json', 'validation.json',
  'price-backtest-2025.json', 'price-backtest-2026.json', 'prospective-freeze-v1.json']);
const approved = path => /^(app|components|communication|lib)\//.test(path)
  || ['.gitignore', '.vercelignore', 'eslint.config.mjs', 'vercel.json', '.github/workflows/nba-research-tracking.yml',
    'scripts/nba-collection-approval.mjs', 'scripts/nba-collection-revoke.mjs'].includes(path)
  || path.startsWith('reports/nba-v2/') && (path.endsWith('.md') || frozenReports.has(path.slice('reports/nba-v2/'.length)));
const selected = [...changed].filter(approved).sort();
const output = mkdtempSync(join(tmpdir(), 'deepside-release-'));
const source = join(output, 'source');
mkdirSync(source);
const archive = execFileSync('git', ['archive', baseline], { cwd: root, maxBuffer: 128 * 1024 * 1024 });
const unpack = spawnSync('tar', ['-xf', '-', '-C', source], { input: archive });
if (unpack.status !== 0) throw new Error('Production baseline extraction failed.');
const excluded = path => path === '.git' || path === '.vercel' || path === 'node_modules' || path === 'data'
  || path === '.cache' || path === 'coverage' || path === 'out' || path === 'build'
  || path.startsWith('.next') || path.startsWith('.env') || path.endsWith('.tsbuildinfo');
for (const name of readdirSync(source)) if (excluded(name)) rmSync(join(source, name), { recursive: true, force: true });
for (const path of selected) {
  const destination = join(source, path);
  if (!existsSync(join(root, path))) { rmSync(destination, { force: true }); continue; }
  if (!lstatSync(join(root, path)).isFile()) throw new Error(`Not an approved regular file: ${path}`);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(join(root, path), destination);
}
const files = [];
function inventory(directory) {
  for (const name of readdirSync(directory).sort()) {
    const absolute = join(directory, name);
    const path = relative(source, absolute);
    if (excluded(name)) throw new Error(`Excluded artifact path: ${path}`);
    if (lstatSync(absolute).isDirectory()) inventory(absolute);
    else files.push({ path, sha256: createHash('sha256').update(readFileSync(absolute)).digest('hex') });
  }
}
inventory(source);
const metadata = { targetProject: 'deepsidee', targetDomain: 'deepside-rho.vercel.app', productionBranch: 'main',
  baseline, candidateHead: git('rev-parse', 'HEAD').trim(), selectedChanges: selected,
  excludedChanges: [...changed].filter(path => !approved(path)).sort(), files,
  gates: { NBA_PROSPECTIVE_COLLECTION_ENABLED: false, NBA_ODDS_AUTO_REFRESH: false, ODDS_AUTO_REFRESH: false, ODDS_ALLOW_PAID_REFRESH: false },
  productionCredentials: 'Not read, copied, validated or changed; retain existing deepsidee production KV and Odds credentials.',
  validation: 'Pending exact artifact tests; node_modules symlink is validation-only and not in inventory or archive.' };
writeFileSync(join(output, 'inventory.json'), JSON.stringify(metadata, null, 2) + '\n');
const packaged = spawnSync('tar', ['-czf', join(output, 'source.tar.gz'), '-C', source, '.']);
if (packaged.status !== 0) throw new Error('Source packaging failed.');
symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir');
console.log(JSON.stringify({ output, source, selectedChanges: selected.length, files: files.length,
  archiveSha256: createHash('sha256').update(readFileSync(join(output, 'source.tar.gz'))).digest('hex') }));