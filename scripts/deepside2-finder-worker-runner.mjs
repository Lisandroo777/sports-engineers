import { Worker } from 'node:worker_threads';
import { safeWorkerCode } from './deepside2-preview-worker-utils.mjs';

function finderLeaseOwnership(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === 'epoch,owner'
    && typeof value.owner === 'string' && /^[a-f0-9]{64}$/.test(value.owner)
    && Number.isSafeInteger(value.epoch) && value.epoch > 0
    ? { owner: value.owner, epoch: value.epoch } : null;
}

export function createFinderWorkerEnvironment(env) {
  const result = { ...env };
  for (const key of ['CRON_SECRET', 'DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS',
    'DEEPSIDE2_COORDINATOR_BRIDGE_SECRET', 'PAID_RESEARCH_OPERATOR_SECRET', 'V1_DISCOVERY_EVIDENCE_SECRET',
    'V1_DISCOVERY_OPERATOR_SECRET', 'THE_ODDS_API_KEY', 'ODDS_API_KEY']) delete result[key];
  return result;
}

export async function runFinderHandoff(handoff, signal, env, createWorker = (data, workerEnv) =>
  new Worker(new URL('./deepside2-finder-worker-thread.mjs', import.meta.url), {
    execArgv: ['--experimental-transform-types'], workerData: data, env: workerEnv,
  })) {
  if (signal.aborted) throw new Error('DEEPSIDE2_PREVIEW_WORKER_STOPPED');
  const worker = createWorker(handoff, env);
  let timeout;
  let onAbort;
  try {
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(new Error('DEEPSIDE2_PREVIEW_WORKER_STOPPED'));
      signal.addEventListener('abort', onAbort, { once: true });
      timeout = setTimeout(() => reject(new Error('DEEPSIDE2_FINDER_WORKER_TIMEOUT')), 15 * 60_000);
      worker.once('error', error => reject(new Error(safeWorkerCode(error))));
      worker.once('exit', code => reject(new Error(`DEEPSIDE2_FINDER_WORKER_EXITED_${code}`)));
      worker.once('message', message => {
        if (message?.status === 'COMPLETED') return resolve();
        if (message?.status === 'ERROR' && typeof message.code === 'string') {
          const error = new Error(safeWorkerCode(new Error(message.code)));
          if (message.finderLease !== undefined) {
            const ownership = finderLeaseOwnership(message.finderLease);
            if (!ownership) return reject(new Error('DEEPSIDE2_FINDER_HANDOFF_INVALID'));
            Object.defineProperty(error, 'finderLease', { value: ownership });
          }
          return reject(error);
        }
        return reject(new Error('DEEPSIDE2_FINDER_WORKER_RESPONSE_INVALID'));
      });
      if (signal.aborted) onAbort();
    });
  } finally {
    clearTimeout(timeout);
    if (onAbort) signal.removeEventListener('abort', onAbort);
    await worker.terminate();
  }
}
