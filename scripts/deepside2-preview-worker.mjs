import { register } from 'node:module';
import { Worker } from 'node:worker_threads';
import { safeWorkerCode } from './deepside2-preview-worker-utils.mjs';
import { createWorkerPassRunner } from './deepside2-preview-worker-runner.mjs';
import { pauseUntilProcessShutdown, runPreviewWorkerLoop } from './deepside2-preview-worker-loop.mjs';
import { createHostedCoordinatorWaker, runHostedCoordinatorWakeLoop } from './deepside2-hosted-coordinator-wake.mjs';
import { createFinderWorkerEnvironment, runFinderHandoff } from './deepside2-finder-worker-runner.mjs';

register('./deepside2-ts-loader.mjs', import.meta.url);

const PASS_TIMEOUT_MS = 15 * 60_000;
async function assertRuntime() {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.DEEPSIDE2_LIVE_RESEARCH_ENABLED !== 'true') {
    throw new Error('DEEPSIDE2_PREVIEW_WORKER_DISABLED');
  }
  const { previewStoragePrefix } = await import('../lib/storage/previewNamespace.ts');
  const { hasDurableKV } = await import('../lib/storage/kv.ts');
  previewStoragePrefix();
  if (!hasDurableKV() || !process.env.BLOB_READ_WRITE_TOKEN) {
    throw new Error('DEEPSIDE2_PREVIEW_STORAGE_UNAVAILABLE');
  }
}

async function main() {
  await assertRuntime();
  const shutdown = new AbortController();
  process.once('SIGINT', () => shutdown.abort());
  process.once('SIGTERM', () => shutdown.abort());
  const workerEnv = createFinderWorkerEnvironment(process.env);
  const wake = createHostedCoordinatorWaker(process.env, fetch,
    (handoff, signal) => runFinderHandoff(handoff, signal, workerEnv));
  const runner = createWorkerPassRunner(() => new Worker(new URL('./deepside2-preview-worker-thread.mjs', import.meta.url), {
    execArgv: ['--experimental-transform-types'],
    env: workerEnv,
  }), PASS_TIMEOUT_MS);
  try {
    const research = runPreviewWorkerLoop({
      runner,
      signal: shutdown.signal,
      failureLimit: process.env.VERCEL_TARGET_ENV === 'deepside2-worker' ? 3 : Infinity,
    });
    const coordinator = wake ? runHostedCoordinatorWakeLoop(wake, shutdown.signal) : Promise.resolve();
    await research;
    shutdown.abort();
    await coordinator;
  } finally {
    shutdown.abort();
    await runner.close();
  }
}

main().catch(async error => {
  console.error('[deepside2-preview-worker-startup]', safeWorkerCode(error));
  if (process.env.VERCEL_TARGET_ENV === 'deepside2-worker') await pauseUntilProcessShutdown();
  process.exitCode = 1;
});
