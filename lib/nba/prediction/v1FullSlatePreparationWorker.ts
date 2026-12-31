import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { withCachedOddsOnly } from '../../odds/client';
import { isValidSlateDate } from '../../dateModel';
import { isNBAFullSlateMarketScope, NBA_FULL_SLATE_MAX_INPUT_GAMES } from '../fullSlateScope';
import { withV1NoPaidDiscoveryTransport } from './v1DiscoveryProducerServer';
import { PreparationEventNotListedError, readV1FullSlatePreparationResult,
  recoverV1FullSlatePreparation } from './v1FullSlateExecutionCoordinator';
import { createV1RunLease, v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';
import { v1SlateWorkerQueueGuard } from './v1SlateWorkerQueue';
import { createV1SavedDiscoveryCheckpoint, readV1SavedDiscoveryCheckpoint, revalidateV1SavedDiscoveryCheckpoint,
  validV1SavedDiscoveryFilter, type V1SavedDiscoveryScope } from './v1SavedResearchDiscoveryCheckpoint';
import type { NBAResearchFilter } from '../researchMarkets';
import { withV1ResearchReadConsistency } from './v1ResearchReadConsistency';

type Scope = { schemaVersion: 2; preparationId: string; date: string; query: string; markets: string[];
  filter: NBAResearchFilter; selectedGameIds?: string[] };
type Status = 'QUEUED' | 'RUNNING' | 'READY' | 'DISCOVERY_READY' | 'FAILED';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const transientRetryDelayMs = 5000;
const maxTransientRetries = 3;
const queue = 'nba:prediction:v1:slate-preparation-worker:queue';
const registry = 'nba:prediction:v1:slate-preparation-worker:queue-registry';
const jobKey = (id: string) => `nba:prediction:v1:slate-preparation-worker:job:${id}`;
const statusKey = (id: string) => `${jobKey(id)}:status`;
const queueGuard = (key: number, registryKey: number) => v1SlateWorkerQueueGuard(key, registryKey,
  ['QUEUED', 'RUNNING'], ['READY', 'DISCOVERY_READY', 'FAILED'], 'V1_PREPARATION_WORKER_QUEUE_INVALID');
const create = `-- nba-v1-preparation-worker:create
${queueGuard(3, 4)}
if redis.call('EXISTS', KEYS[1]) ~= 0 or redis.call('EXISTS', KEYS[2]) ~= 0 then return 'EXISTS' end
if #members >= 1000 or redis.call('ZSCORE', KEYS[3], ARGV[3]) then return 'V1_PREPARATION_WORKER_QUEUE_INVALID' end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('HSET', KEYS[2], 'status', 'QUEUED', 'error', '', 'transientRetries', '0')
redis.call('ZADD', KEYS[3], 'NX', ARGV[2], ARGV[3])
redis.call('HSET', KEYS[4], 'j:' .. ARGV[3], '1')
return 'CREATED'`;
const read = `-- nba-v1-preparation-worker:read
${queueGuard(3, 4)}
local job = redis.call('GET', KEYS[1])
if not job then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('PTTL', KEYS[2]) ~= -1 then return 'INVALID_STATE' end
local status = redis.call('HGET', KEYS[2], 'status')
if status == 'QUEUED' or status == 'RUNNING' then
  if queueTtl == -2 or not redis.call('ZSCORE', KEYS[3], ARGV[1]) then
    return 'V1_PREPARATION_WORKER_QUEUE_INVALID'
  end
end
return {job, status, redis.call('HGET', KEYS[2], 'error'),
  redis.call('HGET', KEYS[2], 'transientRetries') or '0'}`;
const update = `-- nba-v1-preparation-worker:update
${v1RunLeaseGuardLua(3, 4, 5)}
local previous = redis.call('HGET', KEYS[1], 'status')
if not previous or redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
if previous == 'READY' or previous == 'DISCOVERY_READY' or previous == 'FAILED' then return 'TERMINAL' end
${queueGuard(2, 4)}
if queueTtl == -2 or not redis.call('ZSCORE', KEYS[2], ARGV[3]) then
  return 'V1_PREPARATION_WORKER_QUEUE_INVALID'
end
if ARGV[7] == 'TRANSIENT' then
  local retries = redis.call('HGET', KEYS[1], 'transientRetries') or '0'
  if not string.match(retries, '^[0-${maxTransientRetries}]$') then return 'INVALID_STATE' end
  if tonumber(retries) >= ${maxTransientRetries} then
    redis.call('HSET', KEYS[1], 'status', 'FAILED', 'error', 'V1_PREPARATION_WORKER_RETRY_EXHAUSTED')
    redis.call('ZREM', KEYS[2], ARGV[3])
    redis.call('HDEL', KEYS[4], 'j:' .. ARGV[3])
    return 'EXHAUSTED'
  end
  redis.call('HSET', KEYS[1], 'transientRetries', tostring(tonumber(retries) + 1))
end
redis.call('HSET', KEYS[1], 'status', ARGV[1], 'error', ARGV[2])
if ARGV[1] == 'READY' or ARGV[1] == 'DISCOVERY_READY' or ARGV[1] == 'FAILED' then
  redis.call('ZREM', KEYS[2], ARGV[3])
  redis.call('HDEL', KEYS[4], 'j:' .. ARGV[3])
else redis.call('ZADD', KEYS[2], ARGV[6], ARGV[3]) end
return 'UPDATED'`;
const list = `-- nba-v1-preparation-worker:list
${queueGuard(1, 2)}
return redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 20)`;

function secret() {
  const key = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!key || key.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(key)) throw new Error('V1_PREPARATION_WORKER_NOT_CONFIGURED');
  return key;
}

function signature(payload: string) {
  return createHmac('sha256', secret()).update(`nba-v1-preparation-worker:${payload}`).digest('hex');
}

function validate(scope: Scope) {
  if (!scope || scope.schemaVersion !== 2 || !validV1SavedDiscoveryFilter(scope.filter)
    || typeof scope.preparationId !== 'string' || !uuid.test(scope.preparationId)
    || !isValidSlateDate(scope.date) || typeof scope.query !== 'string' || !scope.query.trim() || scope.query.length > 4000
    || !isNBAFullSlateMarketScope(scope.markets)
    || scope.selectedGameIds !== undefined && (!Array.isArray(scope.selectedGameIds) || !scope.selectedGameIds.length
      || scope.selectedGameIds.length > NBA_FULL_SLATE_MAX_INPUT_GAMES
      || new Set(scope.selectedGameIds).size !== scope.selectedGameIds.length
      || scope.selectedGameIds.some(gameId => typeof gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(gameId)))) {
    throw new Error('V1_PREPARATION_WORKER_INVALID');
  }
}

async function load(id: string) {
  if (!uuid.test(id)) throw new Error('V1_PREPARATION_WORKER_INVALID');
  const raw = await kvEval<unknown>(read, [jobKey(id), statusKey(id), queue, registry], [id]);
  if (raw === null || raw === false) return null;
  if (raw === 'V1_PREPARATION_WORKER_QUEUE_INVALID') throw new Error(raw);
  if (!Array.isArray(raw) || raw.length !== 4 || raw.some(value => typeof value !== 'string')) {
    throw new Error('V1_PREPARATION_WORKER_INVALID');
  }
  const [encoded, status, error, transientRetries] = raw as string[];
  const envelope: unknown = JSON.parse(encoded);
  if (!envelope || typeof envelope !== 'object' || !('payload' in envelope) || !('signature' in envelope)
    || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !/^[a-f0-9]{64}$/.test(envelope.signature)
    || !timingSafeEqual(Buffer.from(signature(envelope.payload), 'hex'), Buffer.from(envelope.signature, 'hex'))) {
    throw new Error('V1_PREPARATION_WORKER_INVALID');
  }
  const value: { scope: Scope; leaseId: string } = JSON.parse(envelope.payload);
  validate(value.scope);
  if (value.scope.preparationId !== id || !uuid.test(value.leaseId) || value.leaseId === id
    || !['QUEUED', 'RUNNING', 'READY', 'DISCOVERY_READY', 'FAILED'].includes(status)
    || error && !/^[A-Z0-9_]{1,100}$/.test(error)
    || !/^\d$/.test(transientRetries) || Number(transientRetries) > maxTransientRetries) {
    throw new Error('V1_PREPARATION_WORKER_INVALID');
  }
  return { ...value, status: status as Status, error: error || null };
}

async function setStatus(id: string, leaseId: string, ownership: V1RunLeaseOwnership,
  status: Status, error = '', retryAt = Date.now(), transient = false) {
  const result = await kvEval(update, [statusKey(id), queue, v1RunLeaseKey(leaseId), registry],
    [status, error, id, ownership.owner, ownership.epoch, retryAt, transient ? 'TRANSIENT' : '']);
  if (result !== 'UPDATED' && result !== 'EXHAUSTED') throw new Error(typeof result === 'string' ? result : 'V1_PREPARATION_WORKER_INVALID');
}

function isRetryablePreparationTransport(error: unknown) {
  if (!(error instanceof Error) || 'noRetry' in error && error.noRetry) return false;
  return error.name === 'TimeoutError' || error.name === 'AbortError'
    || error instanceof TypeError && error.message === 'fetch failed'
    || /^Durable KV request failed \((?:408|429|500|502|503|504)\)$/.test(error.message);
}

export async function enqueueV1FullSlatePreparationJob(scope: Scope) {
  validate(scope);
  return withV1ResearchReadConsistency(scope.date, async () => {
    const payload = JSON.stringify({ scope, leaseId: randomUUID() });
    const result = await kvEval(create, [jobKey(scope.preparationId), statusKey(scope.preparationId), queue, registry],
      [JSON.stringify({ payload, signature: signature(payload) }), Date.now(), scope.preparationId]);
    if (result === 'V1_PREPARATION_WORKER_QUEUE_INVALID') throw new Error(result);
    if (result !== 'CREATED' && result !== 'EXISTS') throw new Error('V1_PREPARATION_WORKER_CREATE_FAILED');
    const existing = await load(scope.preparationId);
    if (!existing || JSON.stringify(existing.scope) !== JSON.stringify(scope)) throw new Error('V1_PREPARATION_WORKER_CONFLICT');
    return existing;
  });
}

export async function readV1FullSlatePreparationJob(id: string): Promise<
  (NonNullable<Awaited<ReturnType<typeof load>>> & { plan?: Awaited<ReturnType<typeof readV1FullSlatePreparationResult>> }) | null
> {
  const job = await load(id);
  if (!job) return null;
  if (job.status === 'FAILED') return job;
  return withV1ResearchReadConsistency(job.scope.date, async () => {
    if (job.status === 'READY' || job.status === 'DISCOVERY_READY') {
      if (!await readV1SavedDiscoveryCheckpoint(id, discoveryScope(job.scope))) throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
    }
    if (job.status !== 'READY') return job;
    const { preparationId, schemaVersion: _version, filter: _filter, ...scope } = job.scope;
    void _version; void _filter;
    return { ...job, plan: await readV1FullSlatePreparationResult(preparationId, scope) };
  });
}

export function discoveryScope(scope: Scope): V1SavedDiscoveryScope {
  return { version: 1, date: scope.date, query: scope.query, markets: scope.markets, filter: scope.filter,
    ...(scope.selectedGameIds !== undefined ? { selectedGameIds: scope.selectedGameIds } : {}) };
}

export async function runV1FullSlatePreparationWorkerStep() {
  const ids = await kvEval<unknown>(list, [queue, registry], [Date.now()]);
  if (ids === 'V1_PREPARATION_WORKER_QUEUE_INVALID') throw new Error(ids);
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !uuid.test(id))) {
    throw new Error('V1_PREPARATION_WORKER_INVALID');
  }
  const leases = createV1RunLease();
  for (const id of ids as string[]) {
    const snapshot = await load(id);
    if (!snapshot) throw new Error('V1_PREPARATION_WORKER_INVALID');
    await withV1ResearchReadConsistency(snapshot.scope.date, async () => undefined);
    const ownership = await leases.acquire(snapshot.leaseId, 120000);
    if (!ownership) continue;
    let lost = false;
    let renewal = Promise.resolve();
    const timer = setInterval(() => {
      renewal = renewal.then(async () => { if (!await leases.renew(snapshot.leaseId, ownership, 120000)) lost = true; })
        .catch(() => { lost = true; });
    }, 30000);
    try {
      const job = await load(id);
      if (!job || job.leaseId !== snapshot.leaseId) throw new Error('V1_PREPARATION_WORKER_INVALID');
      if (job.status === 'READY' || job.status === 'DISCOVERY_READY' || job.status === 'FAILED') continue;
      await setStatus(id, job.leaseId, ownership, 'RUNNING');
      const { preparationId, schemaVersion: _version, filter: _filter, ...scope } = job.scope;
      void _version; void _filter;
      try {
        const checkpointScope = discoveryScope(job.scope);
        const checkpoint = await createV1SavedDiscoveryCheckpoint(id, checkpointScope, job.leaseId, ownership);
        if (lost) throw new Error('V1_PREPARATION_WORKER_LEASE_LOST');
        const found = await revalidateV1SavedDiscoveryCheckpoint(id, checkpointScope);
        if (checkpoint.status === 'CLARIFY' || checkpoint.status === 'QUOTE_REFRESH_REQUIRED'
          || checkpoint.status === 'PENDING_RECONCILIATION' || checkpoint.status === 'RECONCILIATION_FAILED') {
          await setStatus(id, job.leaseId, ownership, 'DISCOVERY_READY');
          return load(id);
        }
        void found;
        const plan = await withCachedOddsOnly(() => withV1NoPaidDiscoveryTransport(
          () => recoverV1FullSlatePreparation(preparationId, scope)));
        if (lost) throw new Error('V1_PREPARATION_WORKER_LEASE_LOST');
        if (!plan.executionId || plan.executionId !== id || !plan.planToken || !plan.markets || plan.failures.length) {
          await setStatus(id, job.leaseId, ownership, 'FAILED', 'V1_PREPARATION_WORKER_INCOMPLETE');
        } else {
          await setStatus(id, job.leaseId, ownership, 'READY');
        }
      } catch (error) {
        if (lost) throw error;
        if (error instanceof PreparationEventNotListedError && error.executionId === id
          && Number.isFinite(error.retryAfterSeconds)) {
          const delay = Math.max(1, Math.min(300, Math.ceil(error.retryAfterSeconds))) * 1000;
          await setStatus(id, job.leaseId, ownership, 'QUEUED', 'PREPARATION_EVENT_NOT_LISTED', Date.now() + delay);
        } else if (error instanceof Error && error.message === 'V1_SLATE_EXECUTION_BUSY') {
          await setStatus(id, job.leaseId, ownership, 'QUEUED', 'V1_SLATE_EXECUTION_BUSY', Date.now() + 2000);
        } else if (isRetryablePreparationTransport(error)) {
          await setStatus(id, job.leaseId, ownership, 'QUEUED', 'V1_PREPARATION_WORKER_RETRYABLE',
            Date.now() + transientRetryDelayMs, true);
        } else {
          await setStatus(id, job.leaseId, ownership, 'FAILED', 'V1_PREPARATION_WORKER_FAILED');
          throw error;
        }
      }
      return load(id);
    } finally {
      clearInterval(timer);
      await renewal;
      if (!await leases.release(snapshot.leaseId, ownership)) console.error('[nba-preparation-worker] lease release failed');
    }
  }
  return null;
}
