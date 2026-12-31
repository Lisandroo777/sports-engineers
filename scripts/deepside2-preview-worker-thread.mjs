import { register } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { createWorkerRedisDispatcher, safeWorkerCode, safeWorkerLocation } from './deepside2-preview-worker-utils.mjs';

register('./deepside2-ts-loader.mjs', import.meta.url);

if (!parentPort) throw new Error('DEEPSIDE2_WORKER_PARENT_REQUIRED');
const port = parentPort;
const { installDeepside2WorkerNetworkPolicy } = await import('../lib/nba/deepside2/workerNetworkPolicy.ts');
installDeepside2WorkerNetworkPolicy(createWorkerRedisDispatcher());
const { runDeepside2PreviewWorkerPass } = await import('../lib/nba/deepside2Website.ts');
let busy = false;
async function run(message) {
  if (busy || message?.type !== 'run' || typeof message.checkOutcomes !== 'boolean') {
    port.postMessage({ type: 'error', code: 'DEEPSIDE2_WORKER_REQUEST_INVALID' });
    return;
  }
  busy = true;
  let stage = 'RESEARCH_PASS';
  try {
    const results = await runDeepside2PreviewWorkerPass(30_000);
    if (results.length === 0 && message.checkOutcomes) {
      stage = 'OUTCOME_PASS';
      const { collectDeepside2ProspectiveOutcomes } = await import('../lib/nba/deepside2/prospectiveOutcomes.ts');
      await collectDeepside2ProspectiveOutcomes(AbortSignal.timeout(10 * 60_000));
    }
    port.postMessage({
      type: 'complete',
      idle: results.length === 0,
      outcomes: results.map(result => ({
        outcome: result.outcome,
        ...(result.outcome === 'ERROR' ? {
          error: safeWorkerCode(result.error),
          location: safeWorkerLocation(result.error),
        } : {}),
      })),
    });
  } catch (error) {
    const failure = safeWorkerCode(error);
    const code = failure === 'DEEPSIDE2_WORKER_TIMEOUT' ? `DEEPSIDE2_${stage}_TIMEOUT` : failure;
    port.postMessage({ type: 'error', code, location: safeWorkerLocation(error) });
  } finally {
    busy = false;
  }
}
if (typeof workerData?.checkOutcomes === 'boolean') {
  await run({ type: 'run', checkOutcomes: workerData.checkOutcomes });
  port.close();
} else {
  port.on('message', run);
}
