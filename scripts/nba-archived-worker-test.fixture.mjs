import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { blockTCP } from '../lib/nba/prediction/v1WorkflowPerformance.test.helper.mjs';

const [directory, socket, binaryDirectory] = process.argv.slice(2);
if (!directory?.startsWith('/private/tmp/deepside-v1-workflow-performance-') || !socket?.startsWith(directory)
  || !binaryDirectory?.startsWith('/private/tmp/')) throw new Error('INVALID_TEST_SCOPE');
const typescript = createRequire(import.meta.url)('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../../presentation' && context.parentURL?.endsWith('/lib/nba/prediction/gameLines/presentationBridge.ts')) {
      return { url: new URL('../lib/nba/presentation/index.ts', import.meta.url).href, shortCircuit: true };
    }
    if (specifier.startsWith('.') && context.parentURL) {
      const base = new URL(specifier, context.parentURL);
      for (const candidate of [new URL(`${specifier}.ts`, context.parentURL), new URL('index.ts', base)]) {
        if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: typescript.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});

blockTCP();
globalThis.fetch = async () => { throw new Error('NETWORK_FORBIDDEN'); };
const { V1RunLease } = await import('../lib/nba/prediction/v1RunLease.ts');
const { resumeV1ArchivedResearch } = await import('../lib/nba/prediction/v1ArchivedResearch.ts');
const execute = async (script, keys, args) => {
  const { stdout } = await promisify(execFile)(join(binaryDirectory, 'redis-cli'),
    ['-s', socket, '--json', 'EVAL', script, String(keys.length), ...keys, ...args.map(String)],
    { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' }, timeout: 10000 });
  return JSON.parse(stdout);
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const archive = {
  read: async key => { try { return await readFile(join(directory, 'objects', key)); } catch { return null; } },
  save: async (key, bytes) => {
    if (digest(bytes) !== key) return false;
    try { await writeFile(join(directory, 'objects', key), bytes, { flag: 'wx', mode: 0o600 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    return digest(await archive.read(key)) === key;
  },
};
if (process.env.DEEPSIDE_LIVE_PROGRESS_TEST === 'true') {
  const index = JSON.parse(await readFile(join(directory, 'test-latest-index.json'), 'utf8'));
  const RealDate = Date;
  const originalNow = RealDate.now;
  const researchStart = Date.parse('2026-12-08T01:47:38.000Z');
  const researchNow = () => researchStart + originalNow() - index.testWallStartMs;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [researchNow()])); }
    static now() { return researchNow(); }
  };
  const { restoreNBAStrictPublicEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
  const { readV1SingleGameReceipt } = await import('../lib/nba/prediction/v1SingleGameReceipt.ts');
  const { requirePreparedAcquisitionReadiness, selectPreparedReceiptProps } = await import('../lib/nba/prediction/v1PreparedAcquisitionReadiness.ts');
  const { V1ArchivedBatchCheckpoint } = await import('../lib/nba/prediction/v1ArchivedBatchCheckpoint.ts');
  const { createV1FinderProgress, readV1FinderProgress } = await import('../lib/nba/prediction/v1FinderProgress.ts');
  const { runNBAFinderDeepSearch } = await import('../lib/finder/nbaEngine.ts');
  const plan = JSON.parse(Buffer.from(await archive.read(index.planKey)));
  const receipt = await readV1SingleGameReceipt(archive, index.receiptKey, plan);
  const evidence = await restoreNBAStrictPublicEvidence(await archive.read(index.publicEvidenceKey), plan.slateDate);
  const selection = requirePreparedAcquisitionReadiness(evidence, plan.slateDate, index.gameId, plan.markets, Date.now(), true);
  const props = selectPreparedReceiptProps(receipt.props, selection);
  const store = new V1RunLease({ execute });
  const lease = await store.acquire(index.runId, 120000);
  if (!lease) throw new Error('LIVE_TEST_LEASE_BUSY');
  const checkpoint = new V1ArchivedBatchCheckpoint(archive, execute);
  const input = { runId: index.runId, gameId: index.gameId, eventId: index.eventId, planKey: index.planKey,
    receiptKey: index.receiptKey, evidenceKey: index.publicEvidenceKey };
  const progress = createV1FinderProgress(input, checkpoint, lease);
  const lookup = progress.find;
  let reused = 0;
  progress.find = async id => { const candidate = await lookup(id); if (candidate) reused += 1; return candidate; };
  let count = 0;
  const renewal = setInterval(() => { void store.renew(index.runId, lease, 120000); }, 30000);
  try {
    const result = await runNBAFinderDeepSearch(plan.slateDate, { strictPreparedEvidence: true, provisionalAvailability: true,
      preparedPublicEvidence: evidence, finderProgress: progress, validationGameIds: [index.gameId], validationMaxGames: 1,
      onStrictCandidate: async candidate => {
        await progress.append(candidate);
        count += 1;
        if (count === 8 && process.env.DEEPSIDE_LIVE_PROGRESS_PAUSE === 'true') {
          process.stdout.write('LIVE_CHECKPOINT_SAVED\n');
          await new Promise(() => {});
        }
      }, receiptProps: { sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT', events: [{ id: index.eventId,
        homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam, commenceTime: plan.games[0].providerStart }],
      propsByEventId: { [index.eventId]: props } } });
    await progress.flush();
    const stored = await readV1FinderProgress(input, checkpoint);
    process.stdout.write(`${JSON.stringify({ status: 'COMPLETE', candidates: result.nbaCandidates.length,
      stored: stored.candidates.length, reused, paidRequests: 0 })}\n`);
  } finally {
    clearInterval(renewal);
    await store.release(index.runId, lease).catch(() => false);
  }
} else {
  const index = JSON.parse(await readFile(join(directory, 'test-index.json'), 'utf8'));
  await resumeV1ArchivedResearch(index.runId, index.acquisitionDate, 2, {
    archive, redis: { execute }, leaseStore: new V1RunLease({ execute }), readIndex: async () => index,
    onBatch: async () => { process.stdout.write('CHECKPOINT_SAVED\n'); await new Promise(() => {}); },
  });
}