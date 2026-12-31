import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { registerHooks, createRequire, syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';
import workerThreads from 'node:worker_threads';
import net from 'node:net';
import childProcess from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const workspace = path.dirname(here);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const digestFile = filename => sha(fs.readFileSync(filename));
const hashPattern = /^[a-f0-9]{64}$/;

export function parseOptions(args) {
  const options = {};
  const allowed = new Set(['strict', 'strict-sha256', 'transport', 'transport-sha256', 'normalized',
    'normalized-sha256', 'source', 'source-sha256', 'clock', 'game', 'markets', 'runs', 'budget-ms', 'label',
    'compare-source', 'compare-source-sha256', 'compare-manifest', 'compare-manifest-sha256']);
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]?.replace(/^--/, '');
    if (!args[index]?.startsWith('--') || !allowed.has(key) || !args[index + 1] || key in options) {
      throw new Error(`INVALID_OPTION:${args[index]}`);
    }
    options[key] = args[index + 1];
  }
  for (const key of ['strict', 'transport', 'normalized', 'source']) {
    assert(options[key], `REQUIRED:${key}`);
    assert(hashPattern.test(options[`${key}-sha256`] ?? ''), `REQUIRED_SHA256:${key}`);
    options[key] = fs.realpathSync(options[key]);
  }
  assert(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(options.clock ?? '')
    && Number.isFinite(Date.parse(options.clock)), 'EXPLICIT_ISO_CLOCK_REQUIRED');
  assert(options.game, 'EXPLICIT_GAME_REQUIRED');
  options.markets = (options.markets ?? 'player_points,player_rebounds,player_assists').split(',');
  assert(options.markets.length && options.markets.every(market =>
    ['player_points', 'player_rebounds', 'player_assists'].includes(market)), 'INVALID_MARKETS');
  options.runs = Number(options.runs ?? 3);
  options['budget-ms'] = Number(options['budget-ms'] ?? 60000);
  assert(Number.isInteger(options.runs) && options.runs >= 1 && options.runs <= 3, 'INVALID_RUNS');
  assert(Number.isInteger(options['budget-ms']) && options['budget-ms'] >= 1000
    && options['budget-ms'] <= 150000, 'INVALID_BUDGET');
  if (options['compare-source']) {
    for (const key of ['compare-source', 'compare-manifest']) {
      assert(hashPattern.test(options[`${key}-sha256`] ?? ''), `REQUIRED_SHA256:${key}`);
      options[key] = fs.realpathSync(options[key]);
    }
  } else assert(!options['compare-manifest'], 'COMPARE_SOURCE_REQUIRED');
  return options;
}

export function verifyFixtures(options) {
  const hashes = {};
  const parsed = {};
  for (const key of ['strict', 'transport', 'normalized']) {
    const bytes = fs.readFileSync(options[key]);
    hashes[key] = { path: options[key], sha256: sha(bytes), bytes: bytes.length };
    assert.equal(hashes[key].sha256, options[`${key}-sha256`], `FIXTURE_HASH_MISMATCH:${key}`);
    parsed[key] = JSON.parse(bytes.toString('utf8'));
  }
  const { strict, transport, normalized } = parsed;
  assert.equal(strict.version, 1);
  assert.equal(strict.date, options.clock.slice(0, 10));
  const now = Date.parse(options.clock);
  assert(now >= Date.parse(transport.endedAt), 'CLOCK_PRECEDES_TRANSPORT_END');
  assert(now >= strict.snapshot.observedAt && now < strict.snapshot.observedAt + 300000, 'CLOCK_OUTSIDE_SNAPSHOT_WINDOW');
  const bodies = transport.records.map(record => {
    assert(record.bodyFile && path.basename(record.bodyFile) === record.bodyFile, 'UNSAFE_BODY_PATH');
    const filename = fs.realpathSync(path.join(path.dirname(options.transport), record.bodyFile));
    assert.equal(path.dirname(filename), path.dirname(options.transport), 'BODY_ESCAPES_FIXTURE');
    const bytes = fs.readFileSync(filename);
    assert.equal(bytes.length, record.bytes, `BODY_SIZE_MISMATCH:${record.bodyFile}`);
    assert.equal(sha(bytes), record.sha256, `BODY_HASH_MISMATCH:${record.bodyFile}`);
    return { path: filename, sha256: record.sha256, bytes: bytes.length, url: record.url,
      startedAt: record.startedAt, completedAt: record.completedAt, status: record.status };
  });
  assert.equal(bodies.length, transport.requests);
  assert.equal(bodies.reduce((total, body) => total + body.bytes, 0), transport.totalBytes);
  assert.deepEqual(transport.blocked, []);
  const captures = [...strict.publicCaptures, ...strict.officialCaptures, ...(strict.unavailablePublicCaptures ?? [])];
  for (const capture of captures) {
    const bytes = Buffer.from(capture.body.preparedBytes, 'base64');
    assert.equal(sha(bytes), capture.sha256, 'SERIALIZED_BODY_HASH_MISMATCH');
    assert(bodies.some(body => body.url === capture.url && body.sha256 === capture.sha256
      && body.status === (capture.status ?? 200)), 'SERIALIZED_CAPTURE_NOT_IN_TRANSPORT');
  }
  assert(captures.every(capture => Date.parse(capture.completedAt ?? capture.observedAt) <= now), 'CLOCK_PRECEDES_CAPTURE');
  const revive = value => {
    if (Array.isArray(value)) return value.map(revive);
    if (value && typeof value === 'object') {
      if (Object.keys(value).join(',') === 'preparedBytes') return Uint8Array.from(Buffer.from(value.preparedBytes, 'base64'));
      if (Object.keys(value).join(',') === 'preparedMap') return new Map(value.preparedMap.map(([key, entry]) => [key, revive(entry)]));
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, revive(entry)]));
    }
    return value;
  };
  const snapshot = revive(strict.snapshot);
  assert.deepEqual(snapshot.schedule, normalized.schedule);
  for (const key of ['rosters', 'profiles', 'contexts']) assert.deepEqual([...snapshot[key]], normalized[key], `NORMALIZED_MISMATCH:${key}`);
  assert.deepEqual(snapshot.histories, normalized.histories);
  assert.deepEqual([...snapshot.injuries].map(([id, game]) => [id, { bound: game.bound, report: game.report,
    identities: [...game.identities] }]), normalized.injuries, 'NORMALIZED_MISMATCH:injuries');
  return { hashes, bodies, snapshot, metadata: { date: strict.date, digest: strict.digest,
    publicCaptures: strict.publicCaptures.length, officialCaptures: strict.officialCaptures.length,
    unavailableCaptures: strict.unavailablePublicCaptures?.length ?? 0, transportRequests: transport.requests,
    transportBytes: transport.totalBytes, transportStartedAt: transport.startedAt, transportEndedAt: transport.endedAt,
    observedAt: new Date(snapshot.observedAt).toISOString(), expiresAtExclusive: new Date(snapshot.observedAt + 300000).toISOString(),
    histories: snapshot.histories.length, historyObservedTimes: snapshot.histories.map(row => ({ playerId: row.playerId,
      observedAt: row.observedAt, expiresAt: row.expiresAt })), schedule: snapshot.schedule,
    rosters: [...snapshot.rosters].map(([teamId, players]) => ({ teamId, players: players.length })),
    profiles: snapshot.profiles.size, contexts: snapshot.contexts.size, contextRequests: snapshot.contextRequests } };
}

export function sourceIdentity(root) {
  const files = [];
  const walk = directory => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(filename);
      else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|json)$/.test(entry.name) && !/\.(?:test|spec)\./.test(entry.name)) {
        files.push({ path: path.relative(root, filename), sha256: digestFile(filename) });
      }
    }
  };
  walk(path.join(root, 'lib'));
  files.sort((left, right) => left.path.localeCompare(right.path, 'en'));
  return { method: 'SHA256(JSON.stringify(sorted non-test lib source path/SHA256 records)); en locale',
    sha256: sha(JSON.stringify(files)), files };
}

export function installWriteDenial(resultFile = null) {
  const descriptor = resultFile ? fs.openSync(resultFile, 'wx', 0o600) : null;
  const write = fs.writeSync.bind(fs), truncate = fs.ftruncateSync.bind(fs);
  const attempts = [];
  const denied = (...args) => { attempts.push(String(args[0])); throw new Error('BENCHMARK_STORAGE_DENIED'); };
  for (const name of ['writeFile', 'appendFile', 'appendFileSync', 'createWriteStream', 'mkdir', 'mkdirSync',
    'mkdtemp', 'mkdtempSync', 'rename', 'renameSync', 'unlink', 'unlinkSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync',
    'copyFile', 'copyFileSync', 'cp', 'cpSync', 'truncate', 'truncateSync', 'write', 'writeSync', 'writev', 'writevSync',
    'chmod', 'chmodSync', 'chown', 'chownSync', 'link', 'linkSync', 'symlink', 'symlinkSync', 'utimes', 'utimesSync']) fs[name] = denied;
  fs.writeFileSync = denied;
  for (const name of ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rename', 'unlink', 'rm', 'rmdir', 'copyFile',
    'cp', 'truncate', 'chmod', 'chown', 'link', 'symlink', 'utimes']) fs.promises[name] = denied;
  const openSync = fs.openSync.bind(fs), open = fs.open.bind(fs), promiseOpen = fs.promises.open.bind(fs.promises);
  const readable = flags => flags === 'r' || flags === 0;
  fs.openSync = (filename, flags, ...args) => readable(flags) ? openSync(filename, flags, ...args) : denied(filename);
  fs.open = (filename, flags, ...args) => readable(flags) ? open(filename, flags, ...args) : denied(filename);
  fs.promises.open = (filename, flags, ...args) => readable(flags) ? promiseOpen(filename, flags, ...args) : denied(filename);
  syncBuiltinESMExports();
  return { attempts, save: report => {
    assert(descriptor !== null, 'REPORT_WRITER_UNAVAILABLE');
    const bytes = Buffer.from(`${JSON.stringify(report, null, 2)}\n`);
    truncate(descriptor, 0);
    let offset = 0;
    while (offset < bytes.length) offset += write(descriptor, bytes, offset, bytes.length - offset, offset);
  } };
}

async function worker(options, resultFile) {
  await import('./nba-release-safety-preload.mjs');
  const isolation = installWriteDenial(resultFile);
  net.Socket.prototype.connect = () => { throw new Error('BENCHMARK_NETWORK_DENIED'); };
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
    childProcess[name] = () => { throw new Error('BENCHMARK_SUBPROCESS_DENIED'); };
  }
  const OriginalWorker = workerThreads.Worker;
  workerThreads.Worker = class extends OriginalWorker {
    constructor(source, settings) {
      assert(settings?.eval && typeof source === 'string', 'UNGUARDED_WORKER_DENIED');
      const prefix = `(async()=>{await import(${JSON.stringify(pathToFileURL(path.join(here, 'nba-release-safety-preload.mjs')).href)});`
        + `const harness=await import(${JSON.stringify(import.meta.url)});harness.installWriteDenial();`
        + `const net=require('node:net');net.Socket.prototype.connect=()=>{throw Error('BENCHMARK_NETWORK_DENIED')};`
        + `const cp=require('node:child_process');for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[name]=()=>{throw Error('BENCHMARK_SUBPROCESS_DENIED')};`
        + `require('node:module').syncBuiltinESMExports();${source}})();`;
      super(prefix, settings);
    }
  };
  syncBuiltinESMExports();
  const report = { schema: 'deepside.nba.captured-readiness-benchmark.v1', label: options.label ?? 'unlabeled',
    status: 'running', actualStartedAt: new Date().toISOString(), frozenClock: options.clock, executableCommand: options.command,
    method: 'Fresh process, TypeScript transpile hooks, Date-only fake; performance.now wall timings. Strict restore includes source binding and PDF parsing. No acquisition replay.',
    prior171Seconds: { measuredHere: false, preserved: false, usedForComparison: false },
    safety: { environment: 'allowlist; no dotenv', network: 'existing release safety preload; self-tested',
      storage: 'filesystem mutations denied except private result writer; no hosted credentials', attempts: isolation.attempts },
    phases: [], correctness: {}, limitations: ['Captured 2026-12-05 evidence replayed at an explicit frozen clock; not live availability.',
      'No provider acquisition, hosted latency, production readiness, or original 171-second benchmark reproduced.',
      'Decode instrumentation adds overhead. Cold restore means first restore in a fresh process, not cold OS caches.',
      'Guard is in-process denial, not an OS security sandbox. Uncredentialed hosted access also blocked by network guard.'] };
  isolation.save(report);
  try {
    await assert.rejects(fetch('https://example.invalid'), /disabled/);
    assert.throws(() => fs.writeFileSync('/private/tmp/benchmark-forbidden', 'x'), /STORAGE_DENIED/);
    isolation.attempts.length = 0;
    const source = sourceIdentity(options.source);
    assert.equal(source.sha256, options['source-sha256'], 'SOURCE_HASH_MISMATCH');
    report.source = { root: options.source, ...source };
    if (options['compare-source']) {
      const candidate = sourceIdentity(options['compare-source']);
      assert.equal(candidate.sha256, options['compare-source-sha256'], 'COMPARE_SOURCE_HASH_MISMATCH');
      const manifestBytes = fs.readFileSync(options['compare-manifest']);
      assert.equal(sha(manifestBytes), options['compare-manifest-sha256'], 'COMPARE_MANIFEST_HASH_MISMATCH');
      const manifest = JSON.parse(manifestBytes);
      for (const file of candidate.files) assert.equal(file.sha256,
        manifest.files.find(entry => entry.path === file.path)?.sha256, `APPROVED_MANIFEST_MISMATCH:${file.path}`);
      report.comparison = { root: options['compare-source'], sha256: candidate.sha256,
        identicalRuntimeSource: candidate.sha256 === source.sha256, manifestPath: options['compare-manifest'],
        manifestSHA256: sha(manifestBytes), manifestDeclaredSourceSHA256: manifest.sourceSHA256,
        verifiedRuntimeFiles: candidate.files.length, separateTimingRun: false,
        reason: 'Source-SHA-verified comparison; no speedup claim between identical source trees.' };
      assert(report.comparison.identicalRuntimeSource, 'COMPARISON_REQUIRES_SEPARATE_RUN_FOR_DIFFERENT_SOURCE');
    }
    report.harness = ['benchmark-nba-captured-readiness.mjs', 'nba-release-safety-preload.mjs'].map(name => ({ path: path.join(here, name), sha256: digestFile(path.join(here, name)) }));
    report.runtime = { node: process.version, platform: process.platform, arch: process.arch,
      dependencies: ['typescript', 'unpdf', 'next'].map(name => {
        const filename = path.join(workspace, 'node_modules', name, 'package.json');
        return { name, version: JSON.parse(fs.readFileSync(filename, 'utf8')).version, packageSHA256: digestFile(filename) };
      }) };
    const verified = verifyFixtures(options);
    report.fixtures = verified.hashes;
    report.rawBodies = verified.bodies;
    report.capture = verified.metadata;
    const require = createRequire(import.meta.url);
    const ts = require('typescript');
    const loaded = new Map();
    registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
          const filename = fileURLToPath(new URL(specifier, context.parentURL));
          for (const suffix of ['.ts', '.tsx', '/index.ts']) if (fs.existsSync(filename + suffix)) {
            return { url: pathToFileURL(filename + suffix).href, shortCircuit: true };
          }
        }
        try { return nextResolve(specifier, context); }
        catch (error) {
          if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('file:')) {
            return nextResolve(pathToFileURL(require.resolve(specifier)).href, context);
          }
          throw error;
        }
      },
      load(url, context, nextLoad) {
        if (url.startsWith('file:') && /\.tsx?$/.test(url)) {
          const filename = fileURLToPath(url), bytes = fs.readFileSync(filename);
          assert(filename.startsWith(`${options.source}/lib/`), 'RUNTIME_SOURCE_OUTSIDE_SELECTED_LIB');
          loaded.set(path.relative(options.source, filename), sha(bytes));
          return { format: 'module', shortCircuit: true, source: ts.transpileModule(bytes.toString('utf8'), {
            compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX }, fileName: filename,
          }).outputText };
        }
        return nextLoad(url, context);
      },
    });
    mock.timers.enable({ apis: ['Date'], now: Date.parse(options.clock) });
    const runtime = await import(pathToFileURL(path.join(options.source, 'lib/finder/nbaPreparedPublicEvidence.ts')).href);
    const readiness = await import(pathToFileURL(path.join(options.source, 'lib/nba/prediction/v1PreparedAcquisitionReadiness.ts')).href);
    const originalParse = JSON.parse, originalDecode = TextDecoder.prototype.decode;
    const counts = () => ({ jsonParses: 0, jsonParseMs: 0, textDecodes: 0, textDecodeMs: 0,
      captureJsonParses: 0, perCapture: {} });
    let counters = counts();
    const captureBodies = new Map(verified.bodies.filter(body => body.path.endsWith('.json')).map(body => [body.sha256, body.path]));
    const decodedBodies = new Map();
    JSON.parse = function (text, ...args) {
      const start = performance.now();
      try { return originalParse.call(this, text, ...args); }
      finally {
        counters.jsonParses++; counters.jsonParseMs += performance.now() - start;
        const identity = decodedBodies.get(text);
        if (identity) { counters.captureJsonParses++; counters.perCapture[identity] = (counters.perCapture[identity] ?? 0) + 1; }
      }
    };
    TextDecoder.prototype.decode = function (bytes, ...args) {
      const start = performance.now();
      const result = originalDecode.call(this, bytes, ...args);
      counters.textDecodes++; counters.textDecodeMs += performance.now() - start;
      if (bytes && bytes.byteLength < 20 * 1024 * 1024) {
        const identity = captureBodies.get(sha(bytes));
        if (identity) decodedBodies.set(result, identity);
      }
      return result;
    };
    const measure = async (name, action) => {
      counters = counts();
      report.activePhase = name;
      isolation.save(report);
      const start = performance.now();
      try {
        const result = await action();
        report.phases.push({ name, elapsedMs: performance.now() - start, ...counters });
        delete report.activePhase;
        isolation.save(report);
        return result;
      } catch (error) {
        report.phases.push({ name, elapsedMs: performance.now() - start, ...counters, error: error.message });
        throw error;
      }
    };
    const date = verified.metadata.date;
    const token = await measure('coldRestore', () => runtime.restoreNBAStrictPublicEvidence(fs.readFileSync(options.strict), date));
    let selection;
    for (let index = 0; index < options.runs; index++) {
      const next = await measure(`readiness${index + 1}`, () => readiness.requirePreparedAcquisitionReadiness(token, date, options.game, options.markets));
      if (selection) assert.deepEqual(next, selection, 'REPEATED_READINESS_CHANGED');
      selection = next;
      report.selection = { ...selection, eligibleCount: selection.eligible.length,
        excludedCount: selection.excluded.length, deadline: new Date(selection.deadlineMs).toISOString(),
        exclusionReasons: selection.excluded.reduce((totals, row) => ({ ...totals, [row.reason]: (totals[row.reason] ?? 0) + 1 }), {}) };
      isolation.save(report);
    }
    const evidence = await measure('evidenceVerification', () => runtime.readNBAStrictPublicEvidence(token, date));
    assert.deepEqual(evidence, verified.snapshot, 'RESTORED_NORMALIZED_MISMATCH');
    const serialized = await measure('snapshotSerialization', () => runtime.serializeNBAStrictPublicEvidence(token, date));
    report.serialized = { bytes: serialized.length, sha256: sha(serialized), byteIdenticalToInput: sha(serialized) === options['strict-sha256'] };
    report.correctness.repeatedReadinessStable = options.runs > 1 ? true : null;
    report.correctness.readinessInvocations = options.runs;
    report.correctness.normalizedEvidenceExact = true;
    const deadline = Math.min(verified.snapshot.observedAt + 299999,
      ...verified.snapshot.histories.filter(row => row.gameId === options.game && selection.eligible.some(player => player.playerId === row.playerId))
        .map(row => Date.parse(row.expiresAt) - 1), Date.parse(verified.snapshot.schedule.find(game => game.id === options.game).gameTime) - 1);
    assert.equal(selection.deadlineMs, deadline);
    report.correctness.deadlineVerified = true;
    const tampered = structuredClone(verified.snapshot.schedule[0]);
    evidence.schedule[0].homeTeam.displayName = 'BENCHMARK_TAMPER';
    assert.throws(() => runtime.readNBAStrictPublicEvidence(token, date), /NBA_PREPARED_CAPTURE_REQUIRED/);
    evidence.schedule[0] = tampered;
    report.correctness.normalizedMutationRejected = true;
    mock.timers.setTime(verified.snapshot.observedAt + 300000);
    await assert.rejects(runtime.restoreNBAStrictPublicEvidence(fs.readFileSync(options.strict), date), /NBA_PREPARED_SNAPSHOT_INVALID/);
    assert.throws(() => readiness.requirePreparedAcquisitionReadiness(token, date, options.game, options.markets), /NBA_PREPARED_CAPTURE_REQUIRED/);
    report.correctness.expiredRestoreAndReadinessRejected = true;
    JSON.parse = originalParse;
    TextDecoder.prototype.decode = originalDecode;
    report.loadedRuntimeFiles = [...loaded].map(([filename, sha256]) => ({ path: filename, sha256 }));
    assert.equal(sourceIdentity(options.source).sha256, options['source-sha256'], 'SOURCE_CHANGED_DURING_RUN');
    for (const key of ['strict', 'transport', 'normalized']) assert.equal(digestFile(options[key]), options[`${key}-sha256`]);
    assert.equal(isolation.attempts.length, 0, 'UNEXPECTED_STORAGE_ATTEMPT');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.error = { message: error.message, stack: error.stack };
    process.exitCode = 1;
  } finally {
    mock.timers.reset();
    report.actualEndedAt = new Date().toISOString();
    isolation.save(report);
  }
}

function main(args) {
  if (args[0] === '--source-identity') {
    console.log(JSON.stringify(sourceIdentity(fs.realpathSync(args[1])), null, 2));
    return;
  }
  if (args[0] === '--worker') return worker(JSON.parse(args[1]), args[2]);
  const options = parseOptions(args);
  options.command = [process.execPath, fileURLToPath(import.meta.url), ...args];
  const directory = fs.mkdtempSync('/private/tmp/deepside-nba-captured-benchmark-');
  fs.chmodSync(directory, 0o700);
  const resultFile = path.join(directory, 'result.json');
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worker', JSON.stringify(options), resultFile], {
    cwd: workspace, env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: directory, TMPDIR: directory,
      NODE_OPTIONS: '', ODDS_AUTO_REFRESH: 'false', NBA_ODDS_AUTO_REFRESH: 'false', ODDS_ALLOW_PAID_REFRESH: 'false',
      NBA_FULL_SLATE_PAID_RESEARCH: 'false', NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false', PAID_RESEARCH_PRIVATE_DEPLOYMENT: 'false' },
    timeout: options['budget-ms'], killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1024 * 1024,
  });
  const report = fs.existsSync(resultFile) ? JSON.parse(fs.readFileSync(resultFile, 'utf8')) : { phases: [] };
  if (result.error || result.signal) {
    report.status = 'budget-exceeded-or-process-failure';
    report.processFailure = { code: result.error?.code, signal: result.signal, activePhaseNotMeasured: report.activePhase };
  }
  report.process = { exitCode: result.status, stderr: result.stderr, budgetMs: options['budget-ms'] };
  if (!report.status) report.status = 'process-failed-before-report';
  fs.writeFileSync(resultFile, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  console.log(JSON.stringify({ result: resultFile, status: report.status, phases: report.phases.map(({ perCapture, ...phase }) => phase),
    selection: report.selection && { players: report.selection.players, eligibleCount: report.selection.eligibleCount,
      excludedCount: report.selection.excludedCount, exclusionReasons: report.selection.exclusionReasons, deadline: report.selection.deadline },
    correctness: report.correctness, error: report.error?.message }, null, 2));
  process.exitCode = report.status === 'passed' ? 0 : 1;
}

if (process.argv[1] && fs.existsSync(process.argv[1])
  && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));