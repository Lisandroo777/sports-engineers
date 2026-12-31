import { parseWorkerPass, safeWorkerCode } from './deepside2-preview-worker-utils.mjs';

export function createWorkerPassRunner(createWorker, timeoutMs) {
  let worker = null;
  let pending = null;
  let idleFailure = null;
  let closed = false;

  async function finish(instance, error, result) {
    if (!pending || pending.worker !== instance || pending.settled) return;
    const request = pending;
    request.settled = true;
    clearTimeout(request.timeout);
    request.signal.removeEventListener('abort', request.onAbort);
    if (error || !result.idle || request.checkOutcomes) {
      if (worker === instance) worker = null;
      try {
        await instance.terminate();
      } catch {
        closed = true;
        error = new Error('DEEPSIDE2_WORKER_TERMINATION_FAILED');
      }
    }
    pending = null;
    if (error) request.reject(error);
    else request.resolve(result);
  }

  function getWorker() {
    if (worker) return worker;
    const instance = createWorker();
    worker = instance;
    instance.on('message', message => {
      if (worker !== instance || !pending) return;
      try {
        const result = parseWorkerPass(message);
        void finish(instance, null, result);
      } catch (error) {
        void finish(instance, error);
      }
    });
    instance.on('error', error => {
      const failure = new Error(safeWorkerCode(error));
      if (pending?.worker === instance) void finish(instance, failure);
      else if (worker === instance) {
        worker = null;
        idleFailure = failure;
      }
    });
    instance.on('exit', code => {
      if (pending?.worker === instance && !pending.settled) {
        void finish(instance, new Error(`DEEPSIDE2_WORKER_EXITED_${code ?? 'UNKNOWN'}`));
      } else if (worker === instance) {
        worker = null;
        idleFailure = new Error(`DEEPSIDE2_WORKER_EXITED_${code ?? 'UNKNOWN'}`);
      }
    });
    return instance;
  }

  function run(signal, checkOutcomes) {
    if (closed || signal.aborted) return Promise.reject(new Error('DEEPSIDE2_PREVIEW_WORKER_STOPPED'));
    if (pending) return Promise.reject(new Error('DEEPSIDE2_WORKER_PASS_IN_PROGRESS'));
    if (idleFailure) {
      const failure = idleFailure;
      idleFailure = null;
      return Promise.reject(failure);
    }
    const instance = getWorker();
    return new Promise((resolve, reject) => {
      const onAbort = () => { void finish(instance, new Error('DEEPSIDE2_PREVIEW_WORKER_STOPPED')); };
      const timeout = setTimeout(() => { void finish(instance, new Error('DEEPSIDE2_WORKER_PASS_TIMEOUT')); }, timeoutMs);
      pending = { worker: instance, signal, checkOutcomes, onAbort, timeout, resolve, reject, settled: false };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) return onAbort();
      try {
        instance.postMessage({ type: 'run', checkOutcomes });
      } catch (error) {
        void finish(instance, new Error(safeWorkerCode(error)));
      }
    });
  }

  async function close() {
    closed = true;
    if (pending) throw new Error('DEEPSIDE2_WORKER_PASS_IN_PROGRESS');
    const instance = worker;
    worker = null;
    if (instance) await instance.terminate();
  }

  return { run, close };
}
