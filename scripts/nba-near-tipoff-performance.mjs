import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';
import { privateResults, preserveResult, sha256 } from '../lib/nba/prediction/v1WorkflowPerformance.test.helper.mjs';

const root = resolve(import.meta.dirname, '..');
const test = 'lib/nba/prediction/v1WorkflowPerformance.offline.redis.test.ts';
const directory = privateResults();
const binaryDirectory = process.env.DEEPSIDE_REDIS_TEST_DIR;
if (!binaryDirectory || !existsSync(resolve(binaryDirectory, 'redis-server'))) throw new Error('LOCAL_REDIS_BINARY_REQUIRED');
const dependencies = new Map();
function visit(path) {
  if (dependencies.has(path)) return;
  const bytes = readFileSync(path);
  dependencies.set(path, sha256(bytes));
  const source = ts.createSourceFile(path, bytes.toString(), ts.ScriptTarget.Latest, true);
  function inspect(node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier
      : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword ? node.arguments[0] : null;
    if (specifier && ts.isStringLiteral(specifier) && specifier.text.startsWith('.')) {
      const base = resolve(dirname(path), specifier.text);
      const found = [base, `${base}.ts`, `${base}.tsx`, `${base}.mjs`, `${base}.js`, `${base}/index.ts`]
        .find(candidate => /\.(ts|tsx|mjs|js)$/.test(candidate) && existsSync(candidate));
      if (found && found.startsWith(`${root}/`)) visit(found);
    }
    ts.forEachChild(node, inspect);
  }
  inspect(source);
}
visit(resolve(root, test));
const sourceHashes = Object.fromEntries([...dependencies].map(([path, hash]) => [relative(root, path), hash]));
const localChanges = execFileSync('git', ['status', '--porcelain', '--', ...Object.keys(sourceHashes)], { cwd: root, encoding: 'utf8' });
const samples = [];
for (const sample of [1, 2, 3]) {
  const started = performance.now();
  const output = await new Promise(resolveSample => {
    const child = spawn(process.execPath, [resolve(root, 'node_modules/vitest/vitest.mjs'), 'run', test], {
      cwd: root, detached: true,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: '/private/tmp', NODE_OPTIONS: '', NODE_ENV: 'test',
        DEEPSIDE_REDIS_TEST_DIR: binaryDirectory, DEEPSIDE_WORKFLOW_NEAR_TIPOFF: 'true' },
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid, 'SIGKILL'); } catch {}
    }, 120000);
    child.stdout.on('data', bytes => { stdout += bytes; });
    child.stderr.on('data', bytes => { stderr += bytes; });
    child.once('error', error => { clearTimeout(timer); resolveSample({ stdout, stderr: stderr + String(error), timedOut, exitCode: null }); });
    child.once('exit', exitCode => { clearTimeout(timer); resolveSample({ stdout, stderr, timedOut, exitCode }); });
  });
  const durationMs = performance.now() - started;
  preserveResult(directory, `sample-${sample}-output.json`, output);
  const match = output.stdout.match(/WORKFLOW_PERFORMANCE_RESULT (\{[^\n]+\})/);
  const reference = match ? JSON.parse(match[1]) : null;
  let result = null;
  if (reference) {
    const bytes = readFileSync(reference.path);
    if (sha256(bytes) !== reference.sha256) throw new Error('SAMPLE_REPORT_HASH_MISMATCH');
    result = JSON.parse(bytes);
  }
  const timeline = result?.evidenceSummaries.find(row => row.status === 'BLOCKED_PRODUCTION_PUBLICATION' || row.grantToPublicationMs != null);
  const sourceDrift = [...dependencies].some(([path, hash]) => sha256(readFileSync(path)) !== hash);
  const summary = { sample, durationMs, deadlineMs: 120000, timedOut: output.timedOut, exitCode: output.exitCode, reference,
    timeline, stages: result?.stages, timings: result?.summary, hotspots: result?.summary.filter(row => row.name.startsWith('hotspot.')),
    providerCounts: result?.providerCounts, tcpAttempts: result?.tcpAttempts, sourceDrift };
  samples.push(summary);
  console.log(JSON.stringify({ sample, durationMs, timedOut: output.timedOut, exitCode: output.exitCode, result: reference?.path, status: timeline?.status ?? 'INCOMPLETE' }));
}
const names = [...new Set(samples.flatMap(sample => sample.timings?.map(row => row.name) ?? []))];
const median = values => { const ordered = values.slice().sort((first, second) => first - second); return ordered[Math.floor(ordered.length / 2)]; };
const timingMedians = names.map(name => {
  const rows = samples.map(sample => sample.timings?.find(row => row.name === name)).filter(Boolean);
  return { name, samples: rows.length, medianTotalMs: median(rows.map(row => row.totalMs)), medianCount: median(rows.map(row => row.count)) };
}).sort((first, second) => second.medianTotalMs - first.medianTotalMs);
const report = preserveResult(directory, 'near-tipoff-three-cold-samples.json', {
  label: 'OFFLINE_REAL_PRODUCTION_CODE_SYNTHETIC_SOURCE_BYTES_REAL_REDIS_TIME_NOT_HOSTED',
  wallClock: new Date().toISOString(), sourceHashes, localChanges,
  sourceHashScope: 'Conservative static relative-import dependency graph, including type-only and unused branches; hashes include all local edits.',
  transport: 'Simulated public/provider HTTP, local disk Blob, redis-cli Unix socket per operation with real Redis TIME and AOF fsync always.',
  limitations: ['No real provider latency, hosted writes or deployment.', 'Operator HTTP/cookie route not executed: production pregrant store save/resolve and acquisition are used directly.',
    'Nine-hour original fixture bypassed near-tipoff readiness; this workload does not.', 'Publication-dependent recovery is not claimed when production publication rejects.'],
  timingsOverlap: true, samples, timingMedians,
});
console.log('NEAR_TIPOFF_THREE_COLD_SAMPLES', JSON.stringify(report));
process.exitCode = samples.every(sample => sample.exitCode === 0 && !sample.timedOut && !sample.sourceDrift) ? 0 : 1;