import { safeWorkerCode, workerRetryDelay } from './deepside2-preview-worker-utils.mjs';

function wait(ms, signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

function waitForShutdown(signal) {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setInterval(() => {}, 60_000);
    signal.addEventListener('abort', () => {
      clearInterval(timer);
      resolve();
    }, { once: true });
  });
}

export async function pauseUntilProcessShutdown() {
  const shutdown = new AbortController();
  const stop = () => shutdown.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await waitForShutdown(shutdown.signal);
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

export async function runPreviewWorkerLoop({ runner, signal, failureLimit = Infinity, sleep = wait }) {
  let failures = 0;
  let lastReadyAt = 0;
  let lastOutcomeCheck = 0;
  while (!signal.aborted) {
    try {
      const checkOutcomes = Date.now() - lastOutcomeCheck >= 5 * 60_000;
      const result = await runner.run(signal, checkOutcomes);
      if (result.idle && checkOutcomes) lastOutcomeCheck = Date.now();
      const recovered = failures > 0 && (!result.idle || failureLimit === Infinity);
      if (!result.idle || failureLimit === Infinity) failures = 0;
      if (!failures && (!lastReadyAt || recovered || Date.now() - lastReadyAt >= 60_000)) {
        console.info('[deepside2-preview-worker] READY', new Date().toISOString());
        lastReadyAt = Date.now();
      }
      if (result.idle) await sleep(5_000, signal);
    } catch (error) {
      if (signal.aborted) break;
      if (error?.message === 'DEEPSIDE2_WORKER_TERMINATION_FAILED') throw error;
      console.error('[deepside2-preview-worker]', new Date().toISOString(), safeWorkerCode(error), error?.location ?? '');
      failures++;
      if (failures >= failureLimit) {
        console.error('[deepside2-preview-worker] PAUSED_AFTER_FAILURES', failures);
        await waitForShutdown(signal);
        break;
      }
      await sleep(workerRetryDelay(failures), signal);
    }
  }
}
