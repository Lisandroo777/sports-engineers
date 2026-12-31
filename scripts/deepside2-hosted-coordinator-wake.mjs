import { createHash } from 'node:crypto';
import { safeWorkerCode } from './deepside2-preview-worker-utils.mjs';

class WakeConflictError extends Error {}

function finderLeaseOwnership(error) {
  const value = error instanceof Error && 'finderLease' in error ? error.finderLease : null;
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === 'epoch,owner'
    && typeof value.owner === 'string' && /^[a-f0-9]{64}$/.test(value.owner)
    && Number.isSafeInteger(value.epoch) && value.epoch > 0
    ? { owner: value.owner, epoch: value.epoch } : null;
}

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

async function wakeConflictCode(response, handoffEnabled) {
  const reader = response.body?.getReader();
  if (!reader) return 'DEEPSIDE2_COORDINATOR_WAKE_FAILED';
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 1024) {
        await reader.cancel();
        return 'DEEPSIDE2_COORDINATOR_WAKE_FAILED';
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return 'DEEPSIDE2_COORDINATOR_WAKE_FAILED';
  }
  if (body?.status === 'DISABLED') return 'DEEPSIDE2_COORDINATOR_WORKER_DISABLED';
  if (body?.error === 'Worker handoff configuration mismatch.') {
    return handoffEnabled ? 'DEEPSIDE2_COORDINATOR_HANDOFF_OFF' : 'DEEPSIDE2_WORKER_HANDOFF_OFF';
  }
  return 'DEEPSIDE2_COORDINATOR_WAKE_FAILED';
}

export function createHostedCoordinatorWaker(env, transport = fetch, runFinder) {
  if (env.DEEPSIDE2_COORDINATOR_WAKE_ENABLED !== 'true') return null;
  const secret = env.CRON_SECRET;
  const bypass = env.DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS;
  const handoffEnabled = env.DEEPSIDE2_FINDER_WORKER_HANDOFF === 'true';
  if (handoffEnabled && typeof runFinder !== 'function') throw new Error('DEEPSIDE2_FINDER_HANDOFF_CONFIG_INVALID');
  let url;
  try { url = new URL(env.DEEPSIDE2_COORDINATOR_WAKE_URL); }
  catch { throw new Error('DEEPSIDE2_COORDINATOR_WAKE_CONFIG_INVALID'); }
  const originHash = createHash('sha256').update(url.origin).digest('hex');
  if (env.VERCEL_ENV !== 'preview' || env.VERCEL_TARGET_ENV !== 'deepside2-worker'
    || url.protocol !== 'https:' || !url.hostname.endsWith('.vercel.app')
    || url.username || url.password || url.port || url.search || url.hash
    || url.pathname !== '/api/nba/research/slate-worker'
    || originHash !== env.DEEPSIDE2_COORDINATOR_WAKE_ORIGIN_SHA256
    || typeof secret !== 'string' || secret.length < 32 || /\s/.test(secret)
    || typeof bypass !== 'string' || bypass.length < 16 || /\s/.test(bypass)) {
    throw new Error('DEEPSIDE2_COORDINATOR_WAKE_CONFIG_INVALID');
  }
  return async signal => {
    const headers = { authorization: `Bearer ${secret}`, 'x-vercel-protection-bypass': bypass,
      ...(handoffEnabled ? { 'x-deepside-finder-handoff': '1' } : {}) };
    const response = await transport(url, { method: 'GET', redirect: 'error',
      headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(240_000)]) });
    if (response.status === 409) throw new WakeConflictError(await wakeConflictCode(response, handoffEnabled));
    if (!response.ok) throw new Error('DEEPSIDE2_COORDINATOR_WAKE_FAILED');
    const body = await response.json();
    if (!body || !['IDLE', 'STEPS_FINISHED'].includes(body.status)
      || !Number.isSafeInteger(body.steps) || body.steps < 0 || body.steps > 8) {
      throw new Error('DEEPSIDE2_COORDINATOR_WAKE_RESPONSE_INVALID');
    }
    if (body.handoff !== undefined) {
      const task = body.handoff;
      const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
      if (!handoffEnabled || !task || typeof task !== 'object'
        || Object.keys(task).sort().join(',') !== 'bounded,date,executionId,runId,snapshot'
        || !uuid.test(task.executionId) || !uuid.test(task.runId)
        || typeof task.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(task.date)
        || typeof task.bounded !== 'boolean' || task.snapshot !== true) throw new Error('DEEPSIDE2_FINDER_HANDOFF_INVALID');
      try {
        await runFinder(task, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        const code = safeWorkerCode(error);
        if (['V1_FINDER_YIELD', 'V1_RECOVERY_BUSY', 'V1_RECOVERY_LEASE_LOST', 'DEEPSIDE2_FINDER_WORKER_TIMEOUT',
          'DEEPSIDE2_WORKER_TIMEOUT', 'DEEPSIDE2_WORKER_NETWORK_ERROR'].includes(code)) {
          console.info('[deepside2-finder-worker] CONTINUE', code);
          return;
        }
        console.error('[deepside2-finder-worker] FAILED', code);
        const finderLease = finderLeaseOwnership(error);
        if (!finderLease) throw new Error('DEEPSIDE2_FINDER_FAILURE_LEASE_UNAVAILABLE');
        const report = await transport(url, { method: 'POST', redirect: 'error',
          headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ executionId: task.executionId, runId: task.runId, code, finderLease }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
        if (!report.ok || (await report.json())?.status !== 'RECORDED') {
          throw new Error('DEEPSIDE2_FINDER_REPORT_FAILED');
        }
      }
    }
  };
}

export async function runHostedCoordinatorWakeLoop(wake, signal, sleep = wait) {
  while (!signal.aborted) {
    try { await wake(signal); }
    catch (error) {
      if (!signal.aborted) {
        const code = error instanceof WakeConflictError && [
          'DEEPSIDE2_COORDINATOR_WORKER_DISABLED', 'DEEPSIDE2_COORDINATOR_HANDOFF_OFF',
          'DEEPSIDE2_WORKER_HANDOFF_OFF',
        ].includes(error.message) ? error.message : 'WAKE_FAILED';
        console.error(`[deepside2-coordinator-wake] ${code}`);
      }
    }
    if (!signal.aborted) await sleep(15_000, signal);
  }
}
