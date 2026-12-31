import { createHmac, timingSafeEqual } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { authorizeV1FullSlateSearch, executeV1FullSlateSearch, readV1FullSlateExecutionProgress,
  readV1FullSlateReceiptRuns } from './v1FullSlateExecutionCoordinator';
import { createV1RunLease, v1RunLeaseGuardLua, v1RunLeaseReleasedGuardLua, v1RunLeaseKey,
  type V1RunLeaseOwnership } from './v1RunLease';
import { v1SlateWorkerQueueGuard } from './v1SlateWorkerQueue';
import { assertV1AcquisitionConsistencyProven, withV1HostedCoordinator } from './v1AcquisitionConsistencyGate';
import { readPermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { ensureV1WorkerResultSession } from './v1WorkerResultSession';

type Scope = { executionId: string; date: string; query: string; markets: string[]; selectedGameIds?: string[] };
type JobStatus = 'QUEUED' | 'RUNNING' | 'INTERRUPTED' | 'COMPLETED' | 'FAILED';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const refreshRequiredFailures = new Set([
  'V1_SLATE_EXECUTION_RETAINED_EXPIRED',
  'V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED',
  'V1_SLATE_EXECUTION_PREPARATION_EXPIRED',
  'V1_RECEIPT_NO_FRESH_PROPS',
  'V1_RECEIPT_NO_FRESH_GAME_QUOTES',
  'V1_RECEIPT_EXPIRED',
  'V1_RECEIPT_QUOTES_EXPIRED',
  'V1_RECEIPT_GAME_QUOTES_EXPIRED',
  'V1_PUBLICATION_EVIDENCE_EXPIRED',
  'V1_SNAPSHOT_QUOTE_EXPIRED',
]);
const preparationRefreshFailures = new Set([
  'V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED',
  'V1_SLATE_EXECUTION_PREPARATION_EXPIRED',
]);
const workerBatchSize = 3;
const queue = 'nba:prediction:v1:slate-worker:queue';
const registry = 'nba:prediction:v1:slate-worker:queue-registry';
const jobKey = (id: string) => `nba:prediction:v1:slate-worker:job:${id}`;
const statusKey = (id: string) => `${jobKey(id)}:status`;
const queueGuard = (key: number, registryKey: number) => v1SlateWorkerQueueGuard(key, registryKey,
  ['QUEUED', 'RUNNING', 'INTERRUPTED'], ['COMPLETED', 'FAILED'], 'V1_SLATE_WORKER_QUEUE_INVALID');
const create = `-- nba-v1-slate-worker:create
${queueGuard(3, 4)}
if redis.call('EXISTS', KEYS[1]) ~= 0 or redis.call('EXISTS', KEYS[2]) ~= 0 then return 'EXISTS' end
if #members >= 1000 or redis.call('ZSCORE', KEYS[3], ARGV[3]) then return 'V1_SLATE_WORKER_QUEUE_INVALID' end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('HSET', KEYS[2], 'status', 'QUEUED', 'error', '', 'interruptions', '0', 'failures', '{}')
redis.call('ZADD', KEYS[3], 'NX', ARGV[2], ARGV[3])
redis.call('HSET', KEYS[4], 'j:' .. ARGV[3], '1')
return 'CREATED'`;
const update = `-- nba-v1-slate-worker:update
${v1RunLeaseGuardLua(3, 4, 5)}
if ARGV[8] ~= '' then
${v1RunLeaseReleasedGuardLua(5, 8, 9)}
end
local previous = redis.call('HGET', KEYS[1], 'status')
if not previous or redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
if previous == 'COMPLETED' or previous == 'FAILED' then return 'TERMINAL' end
${queueGuard(2, 4)}
if queueTtl == -2 or not redis.call('ZSCORE', KEYS[2], ARGV[3]) then return 'V1_SLATE_WORKER_QUEUE_INVALID' end
if ARGV[1] == 'INTERRUPTED' then redis.call('HINCRBY', KEYS[1], 'interruptions', 1) end
redis.call('HSET', KEYS[1], 'status', ARGV[1], 'error', ARGV[2])
if ARGV[7] ~= '' then redis.call('HSET', KEYS[1], 'failures', ARGV[7]) end
if ARGV[1] == 'COMPLETED' or ARGV[1] == 'FAILED' then
  redis.call('ZREM', KEYS[2], ARGV[3])
  redis.call('HDEL', KEYS[4], 'j:' .. ARGV[3])
else
  redis.call('ZADD', KEYS[2], ARGV[6], ARGV[3])
end
return 'UPDATED'`;
const read = `-- nba-v1-slate-worker:read
${queueGuard(3, 4)}
local job = redis.call('GET', KEYS[1])
if not job then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('PTTL', KEYS[2]) ~= -1 then return 'INVALID_STATE' end
local status = redis.call('HGET', KEYS[2], 'status')
if (status == 'QUEUED' or status == 'RUNNING' or status == 'INTERRUPTED')
  and not redis.call('ZSCORE', KEYS[3], ARGV[1]) then return 'V1_SLATE_WORKER_QUEUE_INVALID' end
return {job, redis.call('HGET', KEYS[2], 'status'), redis.call('HGET', KEYS[2], 'error'), redis.call('HGET', KEYS[2], 'interruptions'), redis.call('HGET', KEYS[2], 'failures')}`;
const list = `-- nba-v1-slate-worker:list
${queueGuard(1, 2)}
if ARGV[1] ~= '' then
  if redis.call('ZSCORE', KEYS[1], ARGV[1]) then return {ARGV[1]} end
  return {}
end
return redis.call('ZRANGE', KEYS[1], 0, 19)`;

function secret() {
  const key = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!key || key.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(key)) throw new Error('V1_SLATE_WORKER_NOT_CONFIGURED');
  return key;
}

function signature(payload: string) {
  return createHmac('sha256', secret()).update(`nba-v1-slate-worker:${payload}`).digest('hex');
}

function validId(id: string) {
  if (!uuid.test(id)) throw new Error('V1_SLATE_WORKER_INVALID');
}

function transientBeforeExecution(error: unknown) {
  return error instanceof Error && (
    error.name === 'TimeoutError' || error.name === 'AbortError'
    || error instanceof TypeError && error.message === 'fetch failed'
    || /^Durable KV request failed \((?:408|429|500|502|503|504)\)$/.test(error.message));
}

async function load(id: string) {
  validId(id);
  const result = await kvEval<unknown>(read, [jobKey(id), statusKey(id), queue, registry], [id]);
  if (result === null || result === false) return null;
  if (result === 'V1_SLATE_WORKER_QUEUE_INVALID') throw new Error(result);
  if (!Array.isArray(result) || result.length !== 5 || result.some(value => typeof value !== 'string')) {
    throw new Error('V1_SLATE_WORKER_INVALID');
  }
  const [raw, status, error, interruptions, rawFailures] = result as string[];
  const envelope: unknown = JSON.parse(raw);
  if (!envelope || typeof envelope !== 'object' || !('payload' in envelope) || !('signature' in envelope)
    || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw new Error('V1_SLATE_WORKER_INVALID');
  const expected = Buffer.from(signature(envelope.payload), 'hex');
  if (!timingSafeEqual(expected, Buffer.from(envelope.signature, 'hex'))) throw new Error('V1_SLATE_WORKER_INVALID');
  const scope: Scope = JSON.parse(envelope.payload);
  const failures: unknown = JSON.parse(rawFailures);
  if (scope.executionId !== id || !['QUEUED', 'RUNNING', 'INTERRUPTED', 'COMPLETED', 'FAILED'].includes(status)
    || scope.selectedGameIds !== undefined && (!Array.isArray(scope.selectedGameIds)
      || scope.selectedGameIds.length > 100 || new Set(scope.selectedGameIds).size !== scope.selectedGameIds.length
      || scope.selectedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))
    || !/^\d+$/.test(interruptions) || error.length > 100 || !failures || typeof failures !== 'object'
    || Array.isArray(failures) || Object.entries(failures).some(([game, code]) =>
      !/^[a-zA-Z0-9_-]{1,100}$/.test(game) || typeof code !== 'string' || !/^[A-Z0-9_:]{1,100}$/.test(code))) {
    throw new Error('V1_SLATE_WORKER_INVALID');
  }
  return { scope, status: status as JobStatus, error: error || null, interruptions: Number(interruptions),
    failures: failures as Record<string, string> };
}

async function setStatus(id: string, ownership: V1RunLeaseOwnership, status: JobStatus, error = '',
  failures?: Record<string, string>, releasedFinder?: { runId: string; ownership: V1RunLeaseOwnership }) {
  const keys = [statusKey(id), queue, v1RunLeaseKey(id), registry,
    ...(releasedFinder ? [v1RunLeaseKey(releasedFinder.runId)] : [])];
  const result = await kvEval(update, keys,
    [status, error, id, ownership.owner, ownership.epoch, Date.now(), failures ? JSON.stringify(failures) : '',
      releasedFinder?.ownership.owner ?? '', releasedFinder?.ownership.epoch ?? '']);
  if (result !== 'UPDATED') throw new Error(typeof result === 'string' ? result : 'V1_SLATE_WORKER_INVALID');
}

export async function enqueueV1FullSlateJob(scope: Scope, grantToken: string | null) {
  validId(scope.executionId);
  assertV1AcquisitionConsistencyProven();
  const authorized = await authorizeV1FullSlateSearch({ ...scope, grantToken });
  if (authorized.token && authorized.grant?.purpose !== 'nba-slate-batch') throw new Error('V1_SLATE_WORKER_BATCH_GRANT_REQUIRED');
  const payload = JSON.stringify(scope);
  const result = await kvEval(create, [jobKey(scope.executionId), statusKey(scope.executionId), queue, registry],
    [JSON.stringify({ payload, signature: signature(payload) }), Date.now(), scope.executionId]);
  if (result === 'EXISTS') {
    const existing = await load(scope.executionId);
    if (!existing || JSON.stringify(existing.scope) !== payload) throw new Error('V1_SLATE_WORKER_CONFLICT');
    return existing;
  }
  if (result === 'V1_SLATE_WORKER_QUEUE_INVALID') throw new Error(result);
  if (result !== 'CREATED') throw new Error('V1_SLATE_WORKER_CREATE_FAILED');
  return load(scope.executionId);
}

export async function readV1FullSlateJob(id: string) {
  const job = await load(id);
  if (!job) return null;
  return { ...job, progress: await readV1FullSlateExecutionProgress(id) };
}

export function isV1RefreshCandidate(job: NonNullable<Awaited<ReturnType<typeof readV1FullSlateJob>>>) {
  const allowed = new Set(['V1_SLATE_EXECUTION_RETAINED_EXPIRED',
    'V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED', 'V1_SLATE_EXECUTION_PREPARATION_EXPIRED',
    'V1_RECEIPT_NO_FRESH_PROPS', 'V1_RECEIPT_NO_FRESH_GAME_QUOTES', 'V1_RECEIPT_EXPIRED',
    'V1_RECEIPT_QUOTES_EXPIRED', 'V1_RECEIPT_GAME_QUOTES_EXPIRED', 'V1_SNAPSHOT_QUOTE_EXPIRED',
    'NBA_PREPARED_CAPTURE_REQUIRED',
    'NBA_PREPARED_SNAPSHOT_INVALID', 'EVIDENCE_STALE',
    'V1_PUBLICATION_EVIDENCE_EXPIRED', 'STALE']);
  const expiredReceipt = new Set(['V1_RECEIPT_EXPIRED', 'V1_RECEIPT_QUOTES_EXPIRED',
    'V1_RECEIPT_GAME_QUOTES_EXPIRED', 'V1_SNAPSHOT_QUOTE_EXPIRED']);
  const refreshPending = job.progress.games.some(game => refreshRequiredFailures.has(job.failures[game.gameId]));
  const refreshable = (game: { gameId: string; state: string }) => {
    const failure = job.failures[game.gameId];
    return game.state === 'RESEARCH_READY' && allowed.has(failure)
      || game.state === 'RECONCILIATION_REQUIRED' && expiredReceipt.has(failure)
      || game.state === 'READY' && preparationRefreshFailures.has(failure);
  };
  return job.status === 'FAILED' && job.progress.failures.length === 0 && job.progress.games.length > 0
    && job.progress.games.some(refreshable)
    && job.progress.games.every(game => game.state === 'PUBLISHED'
      ? !job.failures[game.gameId]
      : refreshable(game) || refreshPending && !job.failures[game.gameId]
        && (game.state === 'READY' || game.state === 'RESEARCH_READY'))
    && Object.keys(job.failures).every(gameId => job.progress.games.some(game => game.gameId === gameId));
}

export async function runV1FullSlateWorkerStep(executionId?: string, options?: { finderHandoff?: boolean }) {
  if (options?.finderHandoff && process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') {
    throw new Error('V1_FINDER_HANDOFF_SNAPSHOT_REQUIRED');
  }
  if (executionId !== undefined) validId(executionId);
  const ids = await kvEval<unknown>(list, [queue, registry], [executionId ?? '']);
  if (ids === 'V1_SLATE_WORKER_QUEUE_INVALID') throw new Error(ids);
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !uuid.test(id))) throw new Error('V1_SLATE_WORKER_INVALID');
  const leases = createV1RunLease();
  for (const id of ids as string[]) {
    const ownership = await leases.acquire(id, 120000);
    if (!ownership) continue;
    let lost = false;
    let stepFinished = false;
    let executionStarted = false;
    let renewal = Promise.resolve();
    const timer = setInterval(() => {
      renewal = renewal.then(async () => { if (!await leases.renew(id, ownership, 120000)) lost = true; })
        .catch(() => { lost = true; });
    }, 30000);
    try {
      const job = await load(id);
      if (!job) throw new Error('V1_SLATE_WORKER_INVALID');
      if (job.status === 'COMPLETED' || job.status === 'FAILED') continue;
      const progress = await readV1FullSlateExecutionProgress(id);
      const failures = { ...job.failures };
      const available = progress.games.filter(game => game.state !== 'PUBLISHED' && !failures[game.gameId]);
      const readyToPublish = available.filter(game => game.state === 'RESEARCH_READY').slice(0, workerBatchSize);
      const acquisitions = available.filter(game => game.state === 'READY').slice(0, workerBatchSize);
      const hosted = process.env.VERCEL === '1';
      if (options?.finderHandoff && readyToPublish.length) {
        const runs = await readV1FullSlateReceiptRuns(id, job.scope.date);
        for (const game of readyToPublish) {
          const matches = runs.filter(run => run.gameId === game.gameId);
          if (matches.length !== 1) throw new Error('V1_SLATE_WORKER_INVALID');
          const index = await readPermanentPurchasedResearch(matches[0].runId);
          if (!index || index.gameId !== game.gameId || index.eventId !== matches[0].eventId
            || index.acquisitionDate !== job.scope.date) throw new Error('V1_SLATE_WORKER_RECEIPT_INVALID');
          if (index.researchStatus === 'INCOMPLETE') {
            if (job.status === 'RUNNING') {
              await setStatus(id, ownership, 'INTERRUPTED');
              await setStatus(id, ownership, 'QUEUED');
            }
            const current = await readV1FullSlateJob(id);
            if (!current) throw new Error('V1_SLATE_WORKER_INVALID');
            return { ...current, handoff: { executionId: id, runId: matches[0].runId, date: job.scope.date,
              bounded: process.env.NBA_V1_BOUNDED_FRESH_CAPTURE === 'true',
              snapshot: process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true' } };
          }
        }
      }
      if (!readyToPublish.length && acquisitions.length && !hosted) assertV1AcquisitionConsistencyProven();
      const runs = hosted && !readyToPublish.length && acquisitions.length
        ? await readV1FullSlateReceiptRuns(id, job.scope.date) : [];
      if (job.status === 'RUNNING') await setStatus(id, ownership, 'INTERRUPTED');
      await setStatus(id, ownership, 'RUNNING');
      // Publish each already-acquired tranche before spending on the next one.
      const batch = readyToPublish.length ? readyToPublish : acquisitions.length ? acquisitions : available.slice(0, workerBatchSize);
      const execute = async (game: (typeof available)[number]) => {
        if (lost) throw new Error('V1_SLATE_WORKER_LEASE_LOST');
        if (game.state === 'RECONCILIATION_REQUIRED') return { gameId: game.gameId, error: 'V1_SLATE_WORKER_RECONCILIATION_REQUIRED' };
        const perform = async () => {
          if (lost) throw new Error('V1_SLATE_WORKER_LEASE_LOST');
          executionStarted = true;
          return executeV1FullSlateSearch({ ...job.scope, grantToken: null, gameId: game.gameId,
            phase: game.state === 'READY' ? 'ACQUIRE' : 'PUBLISH' });
        };
        let result;
        if (hosted && game.state === 'READY') {
          const matches = runs.filter(run => run.gameId === game.gameId);
          if (matches.length !== 1) throw new Error('V1_SLATE_WORKER_INVALID');
          result = await withV1HostedCoordinator(matches[0].eventId, perform);
        } else {
          result = await perform();
        }

        return { gameId: game.gameId, error: result.games.find(row => row.error)?.error };
      };
      const results: Array<PromiseSettledResult<Awaited<ReturnType<typeof execute>>>> = [];
      if (batch.some(game => game.state === 'READY')) {
        for (const game of batch) {
          try { results.push({ status: 'fulfilled', value: await execute(game) }); }
          catch (reason) { results.push({ status: 'rejected', reason }); break; }
        }
      } else {
        results.push(...await Promise.allSettled(batch.map(execute)));
      }
      for (const result of results) {
        if (result.status === 'rejected') throw result.reason;
        const resumableFinder = result.value.error === 'V1_FINDER_YIELD'
          && batch.some(game => game.gameId === result.value.gameId && game.state === 'RESEARCH_READY');
        if (result.value.error && !resumableFinder
          && !['V1_SLATE_EXECUTION_BUSY', 'V1_SLATE_EXECUTION_RATE_WAIT'].includes(result.value.error)) {
          failures[result.value.gameId] = result.value.error;
        }
      }
      if (lost) throw new Error('V1_SLATE_WORKER_LEASE_LOST');
      const current = await readV1FullSlateExecutionProgress(id);
      const pending = current.games.some(game => game.state !== 'PUBLISHED' && !failures[game.gameId]);
      const refreshPending = Object.values(failures).some(code => refreshRequiredFailures.has(code));
      const status = pending && !refreshPending ? 'QUEUED'
        : current.complete && !Object.keys(failures).length ? 'COMPLETED' : 'FAILED';
      if (status === 'COMPLETED' && options?.finderHandoff) {
        try {
          await ensureV1WorkerResultSession(job.scope);
        } catch (error) {
          const code = error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message)
            ? error.message : 'V1_RESULT_SESSION_UNAVAILABLE';
          console.error('[nba-slate-worker] result session delivery failed', { code });
          await setStatus(id, ownership, 'INTERRUPTED', code, failures);
          stepFinished = true;
          return readV1FullSlateJob(id);
        }
      }
      await setStatus(id, ownership, status, status === 'FAILED' ? 'V1_SLATE_WORKER_INCOMPLETE' : '', failures);
      stepFinished = true;
      return readV1FullSlateJob(id);
    } catch (error) {
      // Only retry known transport failures before calling the coordinator. Once
      // execution starts, an unknown paid dispatch must not be replayed.
      if (!lost && !stepFinished
        && !(error instanceof Error && error.message === 'V1_ACQUISITION_CONSISTENCY_UNPROVEN')
        && (executionStarted || !transientBeforeExecution(error))) {
        await setStatus(id, ownership, 'FAILED', error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message)
        ? error.message : 'V1_SLATE_WORKER_FAILED');
      }
      throw error;
    } finally {
      clearInterval(timer);
      await renewal;
      if (!await leases.release(id, ownership)) console.error('[nba-slate-worker] lease release failed');
    }
  }
  return null;
}

export async function failV1FinderHandoff(input: {
  executionId: string; runId: string; code: string; finderLease: V1RunLeaseOwnership;
}) {
  validId(input.executionId);
  validId(input.runId);
  if (!/^[A-Z][A-Z0-9_]{0,80}$/.test(input.code)
    || ['V1_FINDER_YIELD', 'V1_RECOVERY_BUSY', 'V1_RECOVERY_LEASE_LOST'].includes(input.code)) throw new Error('V1_SLATE_WORKER_INVALID');
  if (!input.finderLease || typeof input.finderLease.owner !== 'string'
    || !/^[a-f0-9]{64}$/.test(input.finderLease.owner)
    || !Number.isSafeInteger(input.finderLease.epoch) || input.finderLease.epoch < 1) {
    throw new Error('V1_SLATE_WORKER_INVALID');
  }
  const leases = createV1RunLease();
  const ownership = await leases.acquire(input.executionId, 120000);
  if (!ownership) throw new Error('V1_SLATE_WORKER_BUSY');
  try {
    const job = await load(input.executionId);
    if (!job || job.status === 'FAILED' || job.status === 'COMPLETED') throw new Error('V1_SLATE_WORKER_INVALID');
    const runs = await readV1FullSlateReceiptRuns(input.executionId, job.scope.date);
    const matches = runs.filter(run => run.runId === input.runId);
    if (matches.length !== 1) throw new Error('V1_SLATE_WORKER_INVALID');
    const progress = await readV1FullSlateExecutionProgress(input.executionId);
    if (!progress.games.some(game => game.gameId === matches[0].gameId && game.state === 'RESEARCH_READY')) {
      throw new Error('V1_SLATE_WORKER_INVALID');
    }
    const index = await readPermanentPurchasedResearch(input.runId);
    if (!index || index.gameId !== matches[0].gameId || index.eventId !== matches[0].eventId
      || index.acquisitionDate !== job.scope.date) throw new Error('V1_SLATE_WORKER_RECEIPT_INVALID');
    if (index.researchStatus === 'PUBLISHED') return;
    await setStatus(input.executionId, ownership, 'FAILED', 'V1_SLATE_WORKER_INCOMPLETE',
      { ...job.failures, [matches[0].gameId]: input.code },
      { runId: input.runId, ownership: input.finderLease });
  } finally {
    if (!await leases.release(input.executionId, ownership)) console.error('[nba-slate-worker] lease release failed');
  }
}
