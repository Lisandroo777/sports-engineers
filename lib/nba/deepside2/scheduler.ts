import { createDeepside2OwnerToken } from './executionStateCore.ts';
import type { Deepside2HistoricalWorkResult } from './historicalWorker.ts';

export type Deepside2SchedulerOptions = Readonly<{
  tick: () => Promise<unknown>;
  signal: AbortSignal;
  intervalMs?: number;
  onError: (error: unknown) => void;
}>;

function waitForNextTick(intervalMs: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(finish, intervalMs);
    const onAbort = () => finish();
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Runs queue polling in a separately managed process; the queue and leases,
 * not this loop, preserve work when the process exits or restarts.
 */
export async function runDeepside2SchedulerLoop(options: Deepside2SchedulerOptions): Promise<void> {
  const intervalMs = options.intervalMs ?? 1_000;
  if (typeof options.tick !== 'function' || typeof options.onError !== 'function'
    || !options.signal || !Number.isSafeInteger(intervalMs) || intervalMs < 100 || intervalMs > 60_000) {
    throw new Error('DEEPSIDE2_SCHEDULER_OPTIONS_INVALID');
  }
  while (!options.signal.aborted) {
    try {
      await options.tick();
    } catch (error) {
      options.onError(error);
    }
    await waitForNextTick(intervalMs, options.signal);
  }
}

export async function runDeepside2HistoricalScheduler(
  controller: Readonly<{
    runWorkerPass: (owner: string, limit?: number, leaseMs?: number) => Promise<readonly Deepside2HistoricalWorkResult[]>;
  }>,
  options: Readonly<{
    signal: AbortSignal;
    onError: (error: unknown) => void;
    intervalMs?: number;
    leaseMs?: number;
  }>,
): Promise<void> {
  const leaseMs = options.leaseMs ?? 30_000;
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 100 || leaseMs > 300_000) {
    throw new Error('DEEPSIDE2_SCHEDULER_OPTIONS_INVALID');
  }
  const owner = createDeepside2OwnerToken();
  await runDeepside2SchedulerLoop({
    tick: async () => {
      const results = await controller.runWorkerPass(owner, 1, leaseMs);
      for (const result of results) {
        if (result.outcome === 'ERROR') options.onError(result.error);
      }
    },
    signal: options.signal,
    intervalMs: options.intervalMs,
    onError: options.onError,
  });
}
