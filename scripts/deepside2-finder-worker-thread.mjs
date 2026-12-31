import { register } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { createWorkerRedisDispatcher, safeWorkerCode } from './deepside2-preview-worker-utils.mjs';

register('./deepside2-ts-loader.mjs', import.meta.url);

if (!parentPort) throw new Error('DEEPSIDE2_WORKER_PARENT_REQUIRED');
const { runId, date, bounded, snapshot } = workerData ?? {};
if (typeof runId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId)
  || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
  || typeof bounded !== 'boolean' || snapshot !== true) {
  throw new Error('DEEPSIDE2_FINDER_HANDOFF_INVALID');
}
process.env.NBA_V1_BOUNDED_FRESH_CAPTURE = String(bounded);
process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT = String(snapshot);
const { installDeepside2WorkerNetworkPolicy } = await import('../lib/nba/deepside2/workerNetworkPolicy.ts');
installDeepside2WorkerNetworkPolicy(createWorkerRedisDispatcher(), { allowV1Artifacts: true });
let reportFinderLease;
try {
  const website = await import('../lib/nba/prediction/v1WebsiteResearch.ts');
  reportFinderLease = website.v1FinderFailureReportOwnership;
  const { recoverV1WebsitePublication } = website;
  const result = await recoverV1WebsitePublication(runId, date, { deferSnapshotSigning: true });
  if (!result) throw new Error('V1_SLATE_EXECUTION_PUBLICATION_UNAVAILABLE');
  parentPort.postMessage({ status: 'COMPLETED' });
} catch (error) {
  const finderLease = reportFinderLease?.(error);
  parentPort.postMessage({ status: 'ERROR', code: safeWorkerCode(error),
    ...(finderLease ? { finderLease } : {}) });
}
parentPort.close();
