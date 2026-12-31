import { kvEval } from '../../storage/kv';
import { v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';

const PREFIX = 'nba:prediction:v1:hosted-registry:run:';
const HASH = /^[0-9a-f]{64}$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ROOT = 'ROOT';

export interface V1RegistryRedis {
  execute(script: string, keys: string[], args: Array<string | number>): Promise<unknown>;
}

export type V1RegistryState = { manifestHash: string; headHash: string | null };

const validateState = `
local function valid_hash(value)
  return value and #value == 64 and not string.find(value, '[^0-9a-f]')
end
if not valid_hash(manifest) then return 'INVALID_STATE' end
if head then
  if not valid_hash(head) then return 'INVALID_STATE' end
  local parent = redis.call('HGET', KEYS[1], 'revision:' .. head)
  if not parent or (parent ~= 'ROOT' and not valid_hash(parent)) or parent == head then return 'INVALID_STATE' end
end`;

export const V1_REGISTRY_SCRIPTS = {
  register: `-- nba-v1-hosted-registry:register
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
if not manifest then
  if redis.call('HLEN', KEYS[1]) ~= 0 then return 'INVALID_STATE' end
  redis.call('HSET', KEYS[1], 'manifest', ARGV[1])
  return 'CREATED'
end
${validateState}
if manifest ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
return 'EXISTS'`,
  registerFenced: `-- nba-v1-hosted-registry:register-fenced
${v1RunLeaseGuardLua(2, 2, 3)}
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
if not manifest then
  if redis.call('HLEN', KEYS[1]) ~= 0 then return 'INVALID_STATE' end
  redis.call('HSET', KEYS[1], 'manifest', ARGV[1])
  return 'CREATED'
end
${validateState}
if manifest ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
return 'EXISTS'`,
  replaceUnpublishedFenced: `-- nba-v1-hosted-registry:replace-unpublished-fenced
${v1RunLeaseGuardLua(3, 3, 4)}
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
if not manifest then return 'RUN_NOT_FOUND' end
${validateState}
if redis.call('EXISTS', KEYS[2]) ~= 0 then return 'ALREADY_PUBLISHED' end
if head then return 'HEAD_CONFLICT' end
if manifest ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
redis.call('HSET', KEYS[1], 'manifest', ARGV[2])
return 'REPLACED'`,
  append: `-- nba-v1-hosted-registry:append
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
local receipt = redis.call('HGET', KEYS[1], 'revision:' .. ARGV[2])
if not manifest then
  if redis.call('HLEN', KEYS[1]) ~= 0 then return 'INVALID_STATE' end
  return 'RUN_NOT_FOUND'
end
${validateState}
if receipt then
  if not head then return 'INVALID_STATE' end
  if (receipt ~= 'ROOT' and not valid_hash(receipt)) or receipt == ARGV[2] then return 'INVALID_STATE' end
  if receipt ~= ARGV[1] then return 'REVISION_CONFLICT' end
  return 'EXISTS'
end
if (head or 'ROOT') ~= ARGV[1] then return 'HEAD_CONFLICT' end
redis.call('HSET', KEYS[1], 'head', ARGV[2], 'revision:' .. ARGV[2], ARGV[1])
return 'APPENDED'`,
  appendFenced: `-- nba-v1-hosted-registry:append-fenced
${v1RunLeaseGuardLua(2, 3, 4)}
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
local receipt = redis.call('HGET', KEYS[1], 'revision:' .. ARGV[2])
if not manifest then
  if redis.call('HLEN', KEYS[1]) ~= 0 then return 'INVALID_STATE' end
  return 'RUN_NOT_FOUND'
end
${validateState}
if receipt then
  if not head then return 'INVALID_STATE' end
  if (receipt ~= 'ROOT' and not valid_hash(receipt)) or receipt == ARGV[2] then return 'INVALID_STATE' end
  if receipt ~= ARGV[1] then return 'REVISION_CONFLICT' end
  return 'EXISTS'
end
if (head or 'ROOT') ~= ARGV[1] then return 'HEAD_CONFLICT' end
redis.call('HSET', KEYS[1], 'head', ARGV[2], 'revision:' .. ARGV[2], ARGV[1])
return 'APPENDED'`,
  readRevisionParent: `-- nba-v1-hosted-registry:read-revision-parent
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
if not manifest then
  if redis.call('HLEN', KEYS[1]) ~= 0 then return 'INVALID_STATE' end
  return 'NOT_FOUND'
end
${validateState}
local parent = redis.call('HGET', KEYS[1], 'revision:' .. ARGV[1])
if not parent or (parent ~= 'ROOT' and not valid_hash(parent)) or parent == ARGV[1] then return 'INVALID_STATE' end
return {manifest, head or '', parent}`,
  read: `-- nba-v1-hosted-registry:read
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
if not manifest then
  if redis.call('HLEN', KEYS[1]) ~= 0 then return 'INVALID_STATE' end
  return 'NOT_FOUND'
end
${validateState}
return {manifest, head or ''}`,
} as const;

function runKey(runId: string): string {
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) throw new Error('INVALID_RUN_ID');
  return `${PREFIX}${runId}`;
}

function requireHash(hash: unknown): asserts hash is string {
  if (typeof hash !== 'string' || !HASH.test(hash)) throw new Error('INVALID_HASH');
}

function requireResult(result: unknown, allowed: readonly string[]): string {
  if (typeof result !== 'string') throw new Error('INVALID_REDIS_RESULT');
  if (allowed.includes(result)) return result;
  if (['INVALID_STATE', 'MANIFEST_CONFLICT', 'RUN_NOT_FOUND', 'REVISION_CONFLICT', 'HEAD_CONFLICT', 'STALE_LEASE', 'INVALID_TIME', 'INVALID_ARGUMENT', 'ALREADY_PUBLISHED'].includes(result)) {
    throw new Error(result);
  }
  throw new Error('INVALID_REDIS_RESULT');
}

export class V1HostedRegistry {
  constructor(private readonly redis: V1RegistryRedis) {}

  async register(runId: string, manifestHash: string, lease?: V1RunLeaseOwnership): Promise<'CREATED' | 'EXISTS'> {
    const key = runKey(runId);
    requireHash(manifestHash);
    return requireResult(await this.redis.execute(lease ? V1_REGISTRY_SCRIPTS.registerFenced : V1_REGISTRY_SCRIPTS.register,
      lease ? [key, v1RunLeaseKey(runId)] : [key], lease ? [manifestHash, lease.owner, lease.epoch] : [manifestHash]),
      ['CREATED', 'EXISTS']) as 'CREATED' | 'EXISTS';
  }

  async append(runId: string, expectedPreviousHash: string | null, revisionHash: string,
    lease?: V1RunLeaseOwnership): Promise<'APPENDED' | 'EXISTS'> {
    const key = runKey(runId);
    if (expectedPreviousHash !== null) requireHash(expectedPreviousHash);
    requireHash(revisionHash);
    if (expectedPreviousHash === revisionHash) throw new Error('INVALID_REVISION');
    const result = await this.redis.execute(lease ? V1_REGISTRY_SCRIPTS.appendFenced : V1_REGISTRY_SCRIPTS.append,
      lease ? [key, v1RunLeaseKey(runId)] : [key],
      lease ? [expectedPreviousHash ?? ROOT, revisionHash, lease.owner, lease.epoch]
        : [expectedPreviousHash ?? ROOT, revisionHash]);
    return requireResult(result, ['APPENDED', 'EXISTS']) as 'APPENDED' | 'EXISTS';
  }

  async readRevisionParent(runId: string, revisionHash: string) {
    requireHash(revisionHash);
    const result = await this.redis.execute(V1_REGISTRY_SCRIPTS.readRevisionParent, [runKey(runId)], [revisionHash]);
    if (result === 'NOT_FOUND') return null;
    if (result === 'INVALID_STATE') throw new Error('INVALID_STATE');
    if (!Array.isArray(result) || result.length !== 3 || typeof result[0] !== 'string' || !HASH.test(result[0])
      || typeof result[1] !== 'string' || result[1] !== '' && !HASH.test(result[1])
      || typeof result[2] !== 'string' || result[2] !== ROOT && !HASH.test(result[2])) {
      throw new Error('INVALID_REDIS_RESULT');
    }
    return { manifestHash: result[0], headHash: result[1] || null,
      parentHash: result[2] === ROOT ? null : result[2] };
  }

  async replaceUnpublished(runId: string, expectedManifestHash: string, newManifestHash: string, lease: V1RunLeaseOwnership): Promise<void> {
    const key = runKey(runId);
    requireHash(expectedManifestHash);
    requireHash(newManifestHash);
    if (expectedManifestHash === newManifestHash) throw new Error('INVALID_REVISION');
    requireResult(await this.redis.execute(V1_REGISTRY_SCRIPTS.replaceUnpublishedFenced,
      [key, `nba:prediction:v1:durable-publication:run:${runId}`, v1RunLeaseKey(runId)],
      [expectedManifestHash, newManifestHash, lease.owner, lease.epoch]), ['REPLACED']);
  }

  async read(runId: string): Promise<V1RegistryState | null> {
    const result = await this.redis.execute(V1_REGISTRY_SCRIPTS.read, [runKey(runId)], []);
    if (result === 'NOT_FOUND') return null;
    if (result === 'INVALID_STATE') throw new Error('INVALID_STATE');
    if (!Array.isArray(result) || result.length !== 2 || typeof result[0] !== 'string'
      || !HASH.test(result[0]) || typeof result[1] !== 'string' || (result[1] !== '' && !HASH.test(result[1]))) {
      throw new Error('INVALID_REDIS_RESULT');
    }
    return { manifestHash: result[0], headHash: result[1] || null };
  }
}

export function createV1HostedRegistry(): V1HostedRegistry {
  return new V1HostedRegistry({ execute: kvEval });
}

const TIMESTAMPED_PREFIX = 'nba:prediction:v1:hosted-timestamped-registry:run:';
const MAX_TIMESTAMP_MS = 253402300799999;

export type V1TimestampedRegistryState = {
  manifestHash: string;
  capturedAtMs: number;
  pregameCutoffMs: number;
  scheduledTipoffMs: number;
};

const timestampedValidation = `
local function valid_hash(value)
  return value and #value == 64 and not string.find(value, '[^0-9a-f]')
end
local function valid_timestamp(value)
  if not value or not string.match(value, '^[1-9][0-9]*$') or #value > 15 then return false end
  local number = tonumber(value)
  return number and number <= 253402300799999
end
local function valid_state(manifest, captured, cutoff, tipoff)
  return valid_hash(manifest) and valid_timestamp(captured) and valid_timestamp(cutoff)
    and valid_timestamp(tipoff) and tonumber(captured) < tonumber(cutoff)
    and tonumber(cutoff) <= tonumber(tipoff)
    and redis.call('HLEN', KEYS[1]) == 4 and redis.call('PTTL', KEYS[1]) == -1
end`;

export const V1_TIMESTAMPED_REGISTRY_SCRIPTS = {
  register: `-- nba-v1-hosted-timestamped-registry:register
${timestampedValidation}
if not valid_hash(ARGV[1]) or not valid_timestamp(ARGV[2]) or not valid_timestamp(ARGV[3])
  or tonumber(ARGV[2]) > tonumber(ARGV[3]) then return 'INVALID_ARGUMENT' end
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local captured = redis.call('HGET', KEYS[1], 'capturedAtMs')
local cutoff = redis.call('HGET', KEYS[1], 'pregameCutoffMs')
local tipoff = redis.call('HGET', KEYS[1], 'scheduledTipoffMs')
if manifest or captured or cutoff or tipoff or redis.call('HLEN', KEYS[1]) ~= 0 then
  if not valid_state(manifest, captured, cutoff, tipoff) then return 'INVALID_STATE' end
  if manifest ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
  if cutoff ~= ARGV[2] or tipoff ~= ARGV[3] then return 'SCHEDULE_CONFLICT' end
  return {'EXISTS', manifest, captured, cutoff, tipoff}
end
local time = redis.call('TIME')
if not time or not time[1] or not time[2] or not string.match(time[1], '^[0-9]+$')
  or not string.match(time[2], '^[0-9]+$') then return 'INVALID_TIME' end
local seconds = tonumber(time[1])
local microseconds = tonumber(time[2])
if not seconds or not microseconds or seconds < 0 or microseconds < 0 or microseconds >= 1000000
  or seconds > 253402300799 then return 'INVALID_TIME' end
captured = string.format('%.0f', seconds * 1000 + math.floor(microseconds / 1000))
if not valid_timestamp(captured) then return 'INVALID_TIME' end
if tonumber(captured) >= tonumber(ARGV[2]) then return 'CUTOFF_PASSED' end
redis.call('HSET', KEYS[1], 'manifest', ARGV[1], 'capturedAtMs', captured,
  'pregameCutoffMs', ARGV[2], 'scheduledTipoffMs', ARGV[3])
return {'CREATED', ARGV[1], captured, ARGV[2], ARGV[3]}`,
  read: `-- nba-v1-hosted-timestamped-registry:read
${timestampedValidation}
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local captured = redis.call('HGET', KEYS[1], 'capturedAtMs')
local cutoff = redis.call('HGET', KEYS[1], 'pregameCutoffMs')
local tipoff = redis.call('HGET', KEYS[1], 'scheduledTipoffMs')
if not manifest and not captured and not cutoff and not tipoff and redis.call('HLEN', KEYS[1]) == 0 then
  return 'NOT_FOUND'
end
if not valid_state(manifest, captured, cutoff, tipoff) then return 'INVALID_STATE' end
return {manifest, captured, cutoff, tipoff}`,
} as const;

function timestampedKey(runId: string): string {
  runKey(runId);
  return `${TIMESTAMPED_PREFIX}${runId}`;
}

function requireTimestamp(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0 || value > MAX_TIMESTAMP_MS) {
    throw new Error('INVALID_TIMESTAMP');
  }
}

function parseTimestampedState(result: unknown): V1TimestampedRegistryState {
  if (!Array.isArray(result) || result.length !== 4 || typeof result[0] !== 'string' || !HASH.test(result[0])
    || result.slice(1).some(value => typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value))) {
    throw new Error('INVALID_REDIS_RESULT');
  }
  const [manifestHash, captured, cutoff, tipoff] = result;
  const capturedAtMs = Number(captured);
  const pregameCutoffMs = Number(cutoff);
  const scheduledTipoffMs = Number(tipoff);
  try {
    requireTimestamp(capturedAtMs);
    requireTimestamp(pregameCutoffMs);
    requireTimestamp(scheduledTipoffMs);
  } catch { throw new Error('INVALID_REDIS_RESULT'); }
  if (capturedAtMs >= pregameCutoffMs || pregameCutoffMs > scheduledTipoffMs) throw new Error('INVALID_REDIS_RESULT');
  return { manifestHash, capturedAtMs, pregameCutoffMs, scheduledTipoffMs };
}

export class V1HostedTimestampedRegistry {
  constructor(private readonly redis: V1RegistryRedis) {}

  async register(runId: string, manifestHash: string, pregameCutoffMs: number, scheduledTipoffMs: number): Promise<{
    status: 'CREATED' | 'EXISTS'; state: V1TimestampedRegistryState;
  }> {
    const key = timestampedKey(runId);
    requireHash(manifestHash);
    requireTimestamp(pregameCutoffMs);
    requireTimestamp(scheduledTipoffMs);
    if (pregameCutoffMs > scheduledTipoffMs) throw new Error('INVALID_SCHEDULE');
    const result = await this.redis.execute(V1_TIMESTAMPED_REGISTRY_SCRIPTS.register, [key],
      [manifestHash, pregameCutoffMs, scheduledTipoffMs]);
    if (typeof result === 'string' && ['INVALID_STATE', 'INVALID_ARGUMENT', 'INVALID_TIME', 'CUTOFF_PASSED',
      'MANIFEST_CONFLICT', 'SCHEDULE_CONFLICT'].includes(result)) throw new Error(result);
    if (!Array.isArray(result) || result.length !== 5 || (result[0] !== 'CREATED' && result[0] !== 'EXISTS')) {
      throw new Error('INVALID_REDIS_RESULT');
    }
    const state = parseTimestampedState(result.slice(1));
    if (state.manifestHash !== manifestHash || state.pregameCutoffMs !== pregameCutoffMs
      || state.scheduledTipoffMs !== scheduledTipoffMs) throw new Error('INVALID_REDIS_RESULT');
    return { status: result[0], state };
  }

  async read(runId: string): Promise<V1TimestampedRegistryState | null> {
    const result = await this.redis.execute(V1_TIMESTAMPED_REGISTRY_SCRIPTS.read, [timestampedKey(runId)], []);
    if (result === 'NOT_FOUND') return null;
    if (result === 'INVALID_STATE') throw new Error('INVALID_STATE');
    return parseTimestampedState(result);
  }
}

export function createV1HostedTimestampedRegistry(): V1HostedTimestampedRegistry {
  return new V1HostedTimestampedRegistry({ execute: kvEval });
}