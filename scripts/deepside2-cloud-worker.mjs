import { assertCloudWorkerConfiguration } from './deepside2-cloud-worker-config.mjs';
import { pauseUntilProcessShutdown } from './deepside2-preview-worker-loop.mjs';

try {
  assertCloudWorkerConfiguration(process.env);
  await import('./deepside2-preview-worker.mjs');
} catch (error) {
  const code = error instanceof Error && /^DEEPSIDE2_[A-Z0-9_]+$/.test(error.message)
    ? error.message : 'DEEPSIDE2_CLOUD_WORKER_STARTUP_FAILED';
  console.error('[deepside2-cloud-worker]', code);
  await pauseUntilProcessShutdown();
  process.exitCode = 1;
}
