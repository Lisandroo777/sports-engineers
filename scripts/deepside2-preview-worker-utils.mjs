import { Agent } from 'undici';

export function createWorkerRedisDispatcher() {
  return new Agent({ connections: 2, keepAliveTimeout: 60_000, keepAliveMaxTimeout: 60_000 });
}

export function safeWorkerCode(error, fallback = 'DEEPSIDE2_WORKER_FAILED') {
  let current = error;
  let classified = null;
  for (let depth = 0; current instanceof Error && depth < 5; depth++) {
    if (/^[A-Z][A-Z0-9_]{0,80}$/.test(current.message)) return current.message;
    if (current.name === 'TimeoutError' || current.name === 'AbortError') classified ??= 'DEEPSIDE2_WORKER_TIMEOUT';
    if (current instanceof TypeError && current.message === 'fetch failed') classified ??= 'DEEPSIDE2_WORKER_NETWORK_ERROR';
    current = current.cause;
  }
  return classified ?? fallback;
}

export function parseWorkerPass(message) {
  if (message?.type === 'error' && typeof message.code === 'string') {
    const error = new Error(safeWorkerCode(new Error(message.code)));
    if (typeof message.location === 'string' && /^\/lib\/[a-zA-Z0-9_/-]+\.ts:\d+:\d+$/.test(message.location)) {
      error.location = message.location;
    }
    throw error;
  }
  if (message?.type !== 'complete' || typeof message.idle !== 'boolean'
    || !Array.isArray(message.outcomes)
    || message.idle !== (message.outcomes.length === 0)
    || message.outcomes.some(item => !item || !['ERROR', 'COMPLETED'].includes(item.outcome))) {
    throw new Error('DEEPSIDE2_WORKER_RESPONSE_INVALID');
  }
  const failure = message.outcomes.find(item => item.outcome === 'ERROR');
  if (failure) {
    const error = new Error(safeWorkerCode(new Error(failure.error)));
    if (typeof failure.location === 'string' && /^\/lib\/[a-zA-Z0-9_/-]+\.ts:\d+:\d+$/.test(failure.location)) {
      error.location = failure.location;
    }
    throw error;
  }
  return { idle: message.idle };
}

export function safeWorkerLocation(error) {
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    const match = current.stack?.match(/\/lib\/[a-zA-Z0-9_/-]+\.ts:\d+:\d+/);
    if (match) return match[0];
  }
  return null;
}

export function workerRetryDelay(failures) {
  return Math.min(1_000 * 2 ** Math.min(failures - 1, 6), 60_000);
}
