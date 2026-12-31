import { register } from 'node:module';

register('./deepside2-ts-loader.mjs', import.meta.url);

const { installDeepside2WorkerNetworkPolicy } = await import('../lib/nba/deepside2/workerNetworkPolicy.ts');
installDeepside2WorkerNetworkPolicy();

const abort = new AbortController();
process.once('SIGINT', () => abort.abort());
process.once('SIGTERM', () => abort.abort());

function safeCode(error) {
  return error instanceof Error && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)
    ? error.message : 'DEEPSIDE2_WORKER_FAILED';
}

const { runDeepside2LocalHistoricalScheduler } = await import('../lib/nba/deepside2Website.ts');

runDeepside2LocalHistoricalScheduler({
  signal: abort.signal,
  intervalMs: 1000,
  onError(error) {
    console.error('[deepside2-worker]', safeCode(error));
  },
}).catch(error => {
  console.error('[deepside2-worker-startup]', safeCode(error));
  process.exitCode = 1;
});
