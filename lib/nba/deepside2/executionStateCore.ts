import { createHash, randomBytes } from 'node:crypto';

/**
 * Deepside 2.0's first durable control-plane primitive. This owns historical
 * work state only; it is deliberately not an acquisition or publication API.
 */
export const DEEPSIDE2_EXECUTION_NAMESPACE = 'deepside:nba:deepside2:execution:v1:';
/** Shared by all 2.0 control-plane keys to permit future cross-record atomic scripts. */
export const DEEPSIDE2_EXECUTION_HASH_TAG = '{deepside2}';
/** Queue/index keys are bootstrapped only after an external freshness/reconciliation check. */
export const DEEPSIDE2_WORK_QUEUE_KEY =
  `${DEEPSIDE2_EXECUTION_NAMESPACE}${DEEPSIDE2_EXECUTION_HASH_TAG}:work-queue`;
export const DEEPSIDE2_WORK_QUEUE_METADATA_KEY =
  `${DEEPSIDE2_EXECUTION_NAMESPACE}${DEEPSIDE2_EXECUTION_HASH_TAG}:work-queue-meta`;
export const DEEPSIDE2_WORK_QUEUE_ANCHOR_KEY =
  `${DEEPSIDE2_EXECUTION_NAMESPACE}${DEEPSIDE2_EXECUTION_HASH_TAG}:work-queue-anchor`;
export const DEEPSIDE2_LEASE_MIN_MS = 100;
export const DEEPSIDE2_LEASE_MAX_MS = 300_000;
export const DEEPSIDE2_MAX_ATTEMPTS = 64;
export const DEEPSIDE2_MAX_EVENTS = 512;
export const DEEPSIDE2_DISCOVERY_MAX_BATCH = 32;
/** Minimum historical hold only; it is not proof of game completion or event status. */
export const DEEPSIDE2_HISTORICAL_CUTOFF_DELAY_MS = 48 * 60 * 60 * 1000;

const HASH = /^[a-f0-9]{64}$/;
const OWNER = /^[a-f0-9]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PHASES = ['PLANNED', 'INPUTS_VERIFIED', 'COMPUTED', 'RECONCILED'] as const;
const PHASE_OUTPUTS = ['inputsVerified', 'computed', 'reconciled'] as const;
const STATUSES = ['QUEUED', 'RUNNING', 'COMPLETED', 'FAILED'] as const;
const FAILURE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const RECORD_KEYS = [
  'schemaVersion', 'jobId', 'mode', 'targetDate', 'historicalCutoffMs', 'sourceHash',
  'requestHash', 'status', 'phase', 'phaseOutputs', 'attempt', 'revision', 'leaseEpoch',
  'leaseOwner', 'resultHash', 'failureCode', 'paidAcquisition', 'publication', 'events',
  'integrityHash',
];
const EVENT_KEYS = ['revision', 'type', 'phase', 'owner', 'leaseEpoch', 'outputHash', 'failureCode'];

export type Deepside2Phase = typeof PHASES[number];
export type Deepside2Status = typeof STATUSES[number];
export type Deepside2WorkMode = 'HISTORICAL_ONLY' | 'LIVE_RESEARCH';
export type Deepside2Ownership = Readonly<{ owner: string; epoch: number }>;
export type Deepside2Event = Readonly<{
  revision: number;
  type: 'CREATED' | 'CLAIMED' | 'RESUMED' | 'PHASE_ADVANCED' | 'INTERRUPTED' | 'RECOVERED' | 'COMPLETED' | 'FAILED';
  phase: Deepside2Phase;
  owner: string | null;
  leaseEpoch: number;
  outputHash: string | null;
  failureCode: string | null;
}>;

export type Deepside2ExecutionRecord = Readonly<{
  schemaVersion: 1;
  jobId: string;
  mode: Deepside2WorkMode;
  targetDate: string;
  historicalCutoffMs: number;
  sourceHash: string;
  requestHash: string;
  status: Deepside2Status;
  phase: Deepside2Phase;
  phaseOutputs: Readonly<{ inputsVerified: string | null; computed: string | null; reconciled: string | null }>;
  attempt: number;
  revision: number;
  leaseEpoch: number;
  leaseOwner: string | null;
  resultHash: string | null;
  failureCode: string | null;
  paidAcquisition: 'DISABLED';
  publication: 'DISABLED';
  events: readonly Deepside2Event[];
  integrityHash: string;
}>;

export type Deepside2ExecutionSnapshot = Readonly<{
  record: Deepside2ExecutionRecord;
  lease: Readonly<{ owner: string | null; epoch: number; expiresAtMs: number; active: boolean }>;
}>;
export type Deepside2AcquiredWork = Readonly<{
  snapshot: Deepside2ExecutionSnapshot;
  ownership: Deepside2Ownership;
}>;

export type Deepside2HistoricalWorkInput = Readonly<{
  /** Reuse the same key for retries of the same requested historical work. */
  idempotencyKey: string;
  targetDate: string;
  /** Hash of already available inputs; this primitive never fetches them. */
  sourceHash: string;
}>;
export type Deepside2LiveResearchWorkInput = Readonly<{
  mode: 'LIVE_RESEARCH';
  idempotencyKey: string;
  targetDate: string;
  /** Hash of the immutable user search request, not sportsbook data. */
  sourceHash: string;
}>;
export type Deepside2WorkInput = Deepside2HistoricalWorkInput | Deepside2LiveResearchWorkInput;

export interface Deepside2Redis {
  execute(script: string, keys: string[], args: Array<string | number>): Promise<unknown>;
  executeReadOnly?(script: string, keys: string[], args: Array<string | number>): Promise<unknown>;
}

/** Generate one token per worker process; reuse it only for that worker's retries. */
export function createDeepside2OwnerToken(): string {
  return randomBytes(32).toString('hex');
}

const queueMetadataLua = `
local function queue_meta(queueKey, metaKey, anchorKey)
  local queueType = redis.call('TYPE', queueKey).ok
  local metaType = redis.call('TYPE', metaKey).ok
  local anchorType = redis.call('TYPE', anchorKey).ok
  if queueType ~= 'none' and (queueType ~= 'zset' or redis.call('PTTL', queueKey) ~= -1) then
    return nil, false
  end
  if anchorType == 'none' then
    if queueType == 'none' and metaType == 'none' then return 0, false end
    return nil, false
  end
  if anchorType ~= 'string' or redis.call('PTTL', anchorKey) ~= -1
    or redis.call('GET', anchorKey) ~= '1' then return nil, false end
  if metaType == 'none' then
    return nil, false
  end
  if metaType ~= 'hash' or redis.call('PTTL', metaKey) ~= -1
    or redis.call('HLEN', metaKey) ~= 2 then return nil, false end
  local values = redis.call('HMGET', metaKey, 'schemaVersion', 'activeCount')
  if values[1] ~= '1' or not values[2] or not string.match(values[2], '^%d+$') then return nil, false end
  local count = tonumber(values[2])
  if not count or count < 0 or count > 9007199254740991 or count % 1 ~= 0
    or string.format('%.0f', count) ~= values[2] then return nil, false end
  if (count == 0 and queueType ~= 'none' and redis.call('ZCARD', queueKey) ~= 0)
    or (count > 0 and (queueType ~= 'zset' or redis.call('ZCARD', queueKey) ~= count)) then
    return nil, false
  end
  return count, true
end
local function queue_score(queueKey, jobId)
  local raw = redis.call('ZSCORE', queueKey, jobId)
  if not raw then return nil end
  local score = tonumber(raw)
  if not score or score < 0 or score > 9007199254740991 or score % 1 ~= 0 then return false end
  return score
end
`;

const readScript = `
${queueMetadataLua}
local function key_state(key, expected)
  local kind = redis.call('TYPE', key).ok
  if kind ~= 'none' and kind ~= expected then return false end
  if kind ~= 'none' and redis.call('PTTL', key) ~= -1 then return false end
  return kind
end
local jobType = key_state(KEYS[1], 'string')
local leaseType = key_state(KEYS[2], 'hash')
local queueCount = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if not queueCount then return 'CORRUPT_QUEUE' end
if not jobType or not leaseType then return 'CORRUPT_STATE' end
if jobType == 'none' then
  if leaseType ~= 'none' then return 'CORRUPT_STATE' end
  if queue_score(KEYS[3], ARGV[1]) ~= nil then return 'CORRUPT_QUEUE' end
  return 'NOT_FOUND'
end
if leaseType ~= 'hash' or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
local raw = redis.call('GET', KEYS[1])
local ok, state = pcall(cjson.decode, raw)
if not ok or type(state) ~= 'table' or state.schemaVersion ~= 1
  or (state.mode ~= 'HISTORICAL_ONLY' and state.mode ~= 'LIVE_RESEARCH') or state.paidAcquisition ~= 'DISABLED'
  or state.publication ~= 'DISABLED' then return 'CORRUPT_STATE' end
local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
local owner, epoch, expires = values[1], values[2], values[3]
if not owner or not epoch or not expires or tonumber(epoch) ~= state.leaseEpoch
  or (owner == '' and tonumber(expires) ~= 0)
  or (owner ~= '' and owner ~= state.leaseOwner) then return 'CORRUPT_STATE' end
local score = queue_score(KEYS[3], state.jobId)
if score == false then return 'CORRUPT_QUEUE' end
if state.status == 'QUEUED' then
  local last = state.events and state.events[#state.events]
  if score == nil or owner ~= '' or tonumber(expires) ~= 0 or state.leaseOwner ~= cjson.null
    or (tonumber(epoch) ~= 0 and (not last or last.type ~= 'RECOVERED' or state.leaseEpoch ~= tonumber(epoch))) then
    return 'CORRUPT_QUEUE'
  end
elseif state.status == 'RUNNING' then
  if score == nil or owner == '' or score ~= tonumber(expires) then return 'CORRUPT_QUEUE' end
elseif state.status == 'COMPLETED' or state.status == 'FAILED' then
  if score ~= nil or tonumber(expires) ~= 0 then return 'CORRUPT_QUEUE' end
else
  return 'CORRUPT_STATE'
end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
return {'FOUND', raw, owner, epoch, expires, string.format('%.0f', now)}
`;

const createScript = `
${queueMetadataLua}
local function key_state(key, expected)
  local kind = redis.call('TYPE', key).ok
  if kind ~= 'none' and kind ~= expected then return false end
  if kind ~= 'none' and redis.call('PTTL', key) ~= -1 then return false end
  return kind
end
local jobType = key_state(KEYS[1], 'string')
local leaseType = key_state(KEYS[2], 'hash')
local queueCount, queueInitialized = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if queueCount == nil then return 'CORRUPT_QUEUE' end
if not queueInitialized then return 'WORK_QUEUE_INITIALIZATION_REQUIRED' end
if not jobType or not leaseType then return 'CORRUPT_STATE' end
if jobType == 'string' then
  if leaseType ~= 'hash' or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
  local raw = redis.call('GET', KEYS[1])
  local ok, state = pcall(cjson.decode, raw)
  if not ok or type(state) ~= 'table' or state.schemaVersion ~= 1
    or (state.mode ~= 'HISTORICAL_ONLY' and state.mode ~= 'LIVE_RESEARCH') or state.paidAcquisition ~= 'DISABLED'
    or state.publication ~= 'DISABLED' then return 'CORRUPT_STATE' end
  if state.requestHash ~= ARGV[2] then return 'IDEMPOTENCY_CONFLICT' end
  if state.jobId ~= ARGV[3] then return 'CORRUPT_STATE' end
  local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
  if not values[1] or not values[2] or not values[3] or tonumber(values[2]) ~= state.leaseEpoch
    or (values[1] == '' and tonumber(values[3]) ~= 0)
    or (values[1] ~= '' and values[1] ~= state.leaseOwner) then return 'CORRUPT_STATE' end
  local score = queue_score(KEYS[3], state.jobId)
  if score == false then return 'CORRUPT_QUEUE' end
  if state.status == 'QUEUED' or state.status == 'RUNNING' then
    if score == nil or (state.status == 'RUNNING' and score ~= tonumber(values[3])) then
      return 'CORRUPT_QUEUE'
    end
  elseif state.status == 'COMPLETED' or state.status == 'FAILED' then
    if score ~= nil or tonumber(values[3]) ~= 0 then return 'CORRUPT_QUEUE' end
  else
    return 'CORRUPT_STATE'
  end
  local time = redis.call('TIME')
  local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
  return {'EXISTS', raw, values[1], values[2], values[3], string.format('%.0f', now)}
end
if leaseType ~= 'none' then return 'CORRUPT_STATE' end
if queue_score(KEYS[3], ARGV[3]) ~= nil then return 'CORRUPT_QUEUE' end
local ok, state = pcall(cjson.decode, ARGV[1])
if not ok or type(state) ~= 'table' or state.schemaVersion ~= 1
  or state.jobId ~= ARGV[3] or state.requestHash ~= ARGV[2]
  or (state.mode ~= 'HISTORICAL_ONLY' and state.mode ~= 'LIVE_RESEARCH') or state.status ~= 'QUEUED'
  or state.phase ~= 'PLANNED' or state.revision ~= 1 or state.leaseEpoch ~= 0
  or state.paidAcquisition ~= 'DISABLED' or state.publication ~= 'DISABLED'
  or tonumber(state.historicalCutoffMs) ~= tonumber(ARGV[4]) then return 'INVALID_STATE' end
local time = redis.call('TIME')
local seconds, micros = tonumber(time[1]), tonumber(time[2])
if not seconds or not micros or micros < 0 or micros >= 1000000 then return 'INVALID_TIME' end
local now = seconds * 1000 + math.floor(micros / 1000)
if state.mode == 'HISTORICAL_ONLY' and now < tonumber(ARGV[4]) then return 'HISTORICAL_CUTOFF_NOT_PASSED' end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('HSET', KEYS[2], 'owner', '', 'epoch', '0', 'expiresAtMs', '0')
redis.call('ZADD', KEYS[3], now, ARGV[3])
redis.call('HSET', KEYS[4], 'activeCount', string.format('%.0f', queueCount + 1))
return {'CREATED', ARGV[1], '', '0', '0', string.format('%.0f', now)}
`;

const claimScript = `
${queueMetadataLua}
local jobType = redis.call('TYPE', KEYS[1]).ok
local leaseType = redis.call('TYPE', KEYS[2]).ok
local queueCount = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if not queueCount then return 'CORRUPT_QUEUE' end
if jobType == 'none' then
  if leaseType ~= 'none' then return 'CORRUPT_STATE' end
  if queue_score(KEYS[3], ARGV[6]) ~= nil then return 'CORRUPT_QUEUE' end
  return 'NOT_FOUND'
end
if jobType ~= 'string' or leaseType ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('PTTL', KEYS[2]) ~= -1 or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
local current = redis.call('GET', KEYS[1])
if current ~= ARGV[1] then return 'STATE_CONFLICT' end
if #ARGV[3] ~= 64 or string.find(ARGV[3], '[^0-9a-f]') then return 'INVALID_OWNER' end
local ok, old = pcall(cjson.decode, current)
local nextOk, proposed = pcall(cjson.decode, ARGV[2])
if not ok or not nextOk or type(old) ~= 'table' or type(proposed) ~= 'table'
  or old.schemaVersion ~= 1 or (old.mode ~= 'HISTORICAL_ONLY' and old.mode ~= 'LIVE_RESEARCH')
  or old.paidAcquisition ~= 'DISABLED' or old.publication ~= 'DISABLED' then return 'CORRUPT_STATE' end
local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
local owner, epoch, expires = values[1], tonumber(values[2]), tonumber(values[3])
if not owner or not epoch or not expires or epoch ~= old.leaseEpoch
  or (owner == '' and expires ~= 0) or (owner ~= '' and owner ~= old.leaseOwner) then return 'CORRUPT_STATE' end
local score = queue_score(KEYS[3], old.jobId)
if score == false then return 'CORRUPT_QUEUE' end
if old.status == 'QUEUED' then
  local last = old.events and old.events[#old.events]
  if score == nil or owner ~= '' or expires ~= 0
    or (epoch ~= 0 and (not last or last.type ~= 'RECOVERED' or old.leaseEpoch ~= epoch)) then
    return 'CORRUPT_QUEUE'
  end
elseif old.status == 'RUNNING' then
  if score == nil or owner == '' or score ~= expires then return 'CORRUPT_QUEUE' end
else
  if score ~= nil then return 'CORRUPT_QUEUE' end
  return 'JOB_TERMINAL'
end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if score > now and expires <= now then return 'CORRUPT_QUEUE' end
if owner ~= '' and expires > now then
  if owner == ARGV[3] and old.status == 'RUNNING' then
    return {'EXISTS', current, owner, tostring(epoch), tostring(expires), string.format('%.0f', now)}
  end
  return 'JOB_BUSY'
end
if old.status ~= 'QUEUED' and old.status ~= 'RUNNING' then return 'CORRUPT_STATE' end
local attemptLimit = tonumber(ARGV[5])
for _, event in ipairs(old.events) do
  if event.type == 'RECOVERED' then attemptLimit = attemptLimit * 2; break end
end
if old.attempt >= attemptLimit then return 'ATTEMPT_LIMIT' end
if proposed.jobId ~= old.jobId or proposed.mode ~= old.mode or proposed.requestHash ~= old.requestHash
  or proposed.sourceHash ~= old.sourceHash or proposed.targetDate ~= old.targetDate
  or proposed.historicalCutoffMs ~= old.historicalCutoffMs
  or proposed.status ~= 'RUNNING' or proposed.phase ~= old.phase
  or proposed.revision ~= old.revision + 1 or proposed.leaseEpoch ~= old.leaseEpoch + 1
  or proposed.leaseOwner ~= ARGV[3] or proposed.attempt ~= old.attempt + 1
  or proposed.paidAcquisition ~= 'DISABLED' or proposed.publication ~= 'DISABLED' then return 'INVALID_TRANSITION' end
local ttl = tonumber(ARGV[4])
if not ttl or ttl < 100 or ttl > 300000 then return 'INVALID_ARGUMENT' end
local expiresAt = now + ttl
if expiresAt > 9007199254740991 then return 'INVALID_TIME' end
local leaseEpoch = tostring(proposed.leaseEpoch)
redis.call('SET', KEYS[1], ARGV[2])
redis.call('HSET', KEYS[2], 'owner', ARGV[3], 'epoch', leaseEpoch, 'expiresAtMs', string.format('%.0f', expiresAt))
redis.call('ZADD', KEYS[3], expiresAt, old.jobId)
local kind = old.status == 'RUNNING' and 'RESUMED' or 'CLAIMED'
return {kind, ARGV[2], ARGV[3], leaseEpoch, string.format('%.0f', expiresAt), string.format('%.0f', now)}
`;

const discoverCandidatesScript = `
${queueMetadataLua}
local queueCount, queueInitialized = queue_meta(KEYS[1], KEYS[2], KEYS[3])
if queueCount == nil then return 'CORRUPT_QUEUE' end
if not queueInitialized then return 'WORK_QUEUE_INITIALIZATION_REQUIRED' end
local time = redis.call('TIME')
local seconds, micros = tonumber(time[1]), tonumber(time[2])
if not seconds or not micros or micros < 0 or micros >= 1000000 then return 'INVALID_TIME' end
local now = seconds * 1000 + math.floor(micros / 1000)
local limit = tonumber(ARGV[1])
if not limit or limit < 1 or limit > 32 or limit % 1 ~= 0 then return 'INVALID_ARGUMENT' end
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now, 'LIMIT', 0, limit)
return {string.format('%.0f', now), ids}
`;

const exhaustAttemptsScript = `
${queueMetadataLua}
local queueCount = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if not queueCount then return 'CORRUPT_QUEUE' end
if redis.call('TYPE', KEYS[1]).ok ~= 'string' or redis.call('TYPE', KEYS[2]).ok ~= 'hash'
  or redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('PTTL', KEYS[2]) ~= -1
  or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
local raw = redis.call('GET', KEYS[1])
if raw ~= ARGV[1] then return 'STATE_CONFLICT' end
local ok, state = pcall(cjson.decode, raw)
local nextOk, proposed = pcall(cjson.decode, ARGV[2])
local attemptLimit = tonumber(ARGV[4])
if ok and type(state) == 'table' and type(state.events) == 'table' then
  for _, event in ipairs(state.events) do
    if event.type == 'RECOVERED' then attemptLimit = attemptLimit * 2; break end
  end
end
if not ok or not nextOk or type(state) ~= 'table' or type(proposed) ~= 'table'
  or state.schemaVersion ~= 1 or state.jobId ~= ARGV[3]
  or (state.mode ~= 'HISTORICAL_ONLY' and state.mode ~= 'LIVE_RESEARCH')
  or state.status ~= 'RUNNING' or state.attempt < attemptLimit
  or state.paidAcquisition ~= 'DISABLED' or state.publication ~= 'DISABLED' then return 'CORRUPT_STATE' end
local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
local owner, epoch, expires = values[1], tonumber(values[2]), tonumber(values[3])
local score = queue_score(KEYS[3], ARGV[3])
if not owner or owner == '' or not epoch or not expires or state.leaseOwner ~= owner
  or state.leaseEpoch ~= epoch or score == false or score == nil or score ~= expires
  or queueCount < 1 then return 'CORRUPT_QUEUE' end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if expires > now then return 'JOB_BUSY' end
if proposed.jobId ~= state.jobId or proposed.mode ~= state.mode or proposed.requestHash ~= state.requestHash
  or proposed.sourceHash ~= state.sourceHash or proposed.targetDate ~= state.targetDate
  or proposed.historicalCutoffMs ~= state.historicalCutoffMs
  or proposed.status ~= 'FAILED' or proposed.phase ~= state.phase
  or proposed.revision ~= state.revision + 1 or proposed.attempt ~= state.attempt
  or proposed.leaseEpoch ~= state.leaseEpoch or proposed.leaseOwner ~= owner
  or proposed.failureCode ~= 'ATTEMPT_LIMIT' or proposed.paidAcquisition ~= 'DISABLED'
  or proposed.publication ~= 'DISABLED' then return 'INVALID_TRANSITION' end
redis.call('SET', KEYS[1], ARGV[2])
redis.call('HSET', KEYS[2], 'expiresAtMs', '0')
redis.call('ZREM', KEYS[3], state.jobId)
redis.call('HSET', KEYS[4], 'activeCount', string.format('%.0f', queueCount - 1))
return {'UPDATED', ARGV[2], owner, tostring(epoch), '0', string.format('%.0f', now)}
`;

const recoverAttemptLimitScript = `
${queueMetadataLua}
local queueCount = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if not queueCount then return 'CORRUPT_QUEUE' end
if redis.call('TYPE', KEYS[1]).ok ~= 'string' or redis.call('TYPE', KEYS[2]).ok ~= 'hash'
  or redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('PTTL', KEYS[2]) ~= -1
  or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
local raw = redis.call('GET', KEYS[1])
if raw ~= ARGV[1] then return 'STATE_CONFLICT' end
local ok, state = pcall(cjson.decode, raw)
local nextOk, proposed = pcall(cjson.decode, ARGV[2])
if not ok or not nextOk or type(state) ~= 'table' or type(proposed) ~= 'table'
  or state.schemaVersion ~= 1 or state.jobId ~= ARGV[3]
  or state.mode ~= 'LIVE_RESEARCH' or state.status ~= 'FAILED'
  or state.failureCode ~= 'ATTEMPT_LIMIT' or state.phase ~= 'INPUTS_VERIFIED'
  or state.phaseOutputs.inputsVerified == cjson.null
  or state.phaseOutputs.computed ~= cjson.null or state.phaseOutputs.reconciled ~= cjson.null
  or state.paidAcquisition ~= 'DISABLED' or state.publication ~= 'DISABLED' then return 'NOT_RECOVERABLE' end
for _, event in ipairs(state.events) do
  if event.type == 'RECOVERED' then return 'RECOVERY_ALREADY_USED' end
end
if state.events[#state.events].type ~= 'FAILED' then return 'CORRUPT_STATE' end
local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
local owner, epoch, expires = values[1], tonumber(values[2]), tonumber(values[3])
local score = queue_score(KEYS[3], ARGV[3])
if not owner or owner == '' or owner ~= state.leaseOwner or epoch ~= state.leaseEpoch
  or expires ~= 0 or score ~= nil or queueCount > 9007199254740990 then return 'CORRUPT_QUEUE' end
local recovered = proposed.events and proposed.events[#proposed.events]
if proposed.jobId ~= state.jobId or proposed.mode ~= state.mode or proposed.requestHash ~= state.requestHash
  or proposed.sourceHash ~= state.sourceHash or proposed.targetDate ~= state.targetDate
  or proposed.historicalCutoffMs ~= state.historicalCutoffMs
  or proposed.status ~= 'QUEUED' or proposed.phase ~= state.phase
  or proposed.revision ~= state.revision + 1 or proposed.attempt ~= state.attempt
  or proposed.leaseEpoch ~= state.leaseEpoch or proposed.leaseOwner ~= cjson.null
  or proposed.resultHash ~= cjson.null or proposed.failureCode ~= cjson.null
  or proposed.phaseOutputs.inputsVerified ~= state.phaseOutputs.inputsVerified
  or proposed.phaseOutputs.computed ~= state.phaseOutputs.computed
  or proposed.phaseOutputs.reconciled ~= state.phaseOutputs.reconciled
  or proposed.paidAcquisition ~= 'DISABLED' or proposed.publication ~= 'DISABLED'
  or #proposed.events ~= #state.events + 1 or not recovered or recovered.type ~= 'RECOVERED'
  or recovered.phase ~= state.phase or recovered.owner ~= owner or recovered.leaseEpoch ~= epoch
  or recovered.outputHash ~= cjson.null or recovered.failureCode ~= cjson.null then return 'INVALID_TRANSITION' end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
redis.call('SET', KEYS[1], ARGV[2])
redis.call('HSET', KEYS[2], 'owner', '', 'epoch', tostring(epoch), 'expiresAtMs', '0')
redis.call('ZADD', KEYS[3], now, ARGV[3])
redis.call('HSET', KEYS[4], 'activeCount', string.format('%.0f', queueCount + 1))
return {'UPDATED', ARGV[2], '', tostring(epoch), '0', string.format('%.0f', now)}
`;

const renewScript = `
${queueMetadataLua}
if redis.call('TYPE', KEYS[1]).ok ~= 'string' or redis.call('TYPE', KEYS[2]).ok ~= 'hash'
  or redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('PTTL', KEYS[2]) ~= -1
  or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
local queueCount = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if not queueCount then return 'CORRUPT_QUEUE' end
local raw = redis.call('GET', KEYS[1])
local ok, state = pcall(cjson.decode, raw)
if not ok or type(state) ~= 'table' or state.schemaVersion ~= 1
  or (state.mode ~= 'HISTORICAL_ONLY' and state.mode ~= 'LIVE_RESEARCH') or state.paidAcquisition ~= 'DISABLED'
  or state.publication ~= 'DISABLED' then return 'CORRUPT_STATE' end
local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
local owner, epoch, expires = values[1], tonumber(values[2]), tonumber(values[3])
if not owner or not epoch or not expires or state.leaseEpoch ~= epoch or state.leaseOwner ~= owner then return 'CORRUPT_STATE' end
local score = queue_score(KEYS[3], state.jobId)
if score == false or score == nil or score ~= expires or state.status ~= 'RUNNING' then return 'CORRUPT_QUEUE' end
if #ARGV[2] ~= 64 or string.find(ARGV[2], '[^0-9a-f]') then return 'INVALID_OWNER' end
if raw ~= ARGV[1] or owner ~= ARGV[2] or epoch ~= tonumber(ARGV[3]) then return 'STALE_OWNER' end
if state.status ~= 'RUNNING' then return 'JOB_TERMINAL' end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if expires <= now then return 'LEASE_EXPIRED' end
local ttl = tonumber(ARGV[4])
if not ttl or ttl < 100 or ttl > 300000 then return 'INVALID_ARGUMENT' end
local nextExpiry = now + ttl
redis.call('HSET', KEYS[2], 'expiresAtMs', string.format('%.0f', nextExpiry))
redis.call('ZADD', KEYS[3], nextExpiry, state.jobId)
return {string.format('%.0f', nextExpiry), string.format('%.0f', now)}
`;

const transitionScript = `
${queueMetadataLua}
local jobType = redis.call('TYPE', KEYS[1]).ok
local leaseType = redis.call('TYPE', KEYS[2]).ok
local queueCount = queue_meta(KEYS[3], KEYS[4], KEYS[5])
if not queueCount then return 'CORRUPT_QUEUE' end
if jobType == 'none' then
  if leaseType ~= 'none' then return 'CORRUPT_STATE' end
  if queue_score(KEYS[3], ARGV[8]) ~= nil then return 'CORRUPT_QUEUE' end
  return 'NOT_FOUND'
end
if jobType ~= 'string' or leaseType ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('PTTL', KEYS[2]) ~= -1 or redis.call('HLEN', KEYS[2]) ~= 3 then return 'CORRUPT_STATE' end
local current = redis.call('GET', KEYS[1])
local ok, old = pcall(cjson.decode, current)
local nextOk, proposed = pcall(cjson.decode, ARGV[2])
if not ok or not nextOk or type(old) ~= 'table' or type(proposed) ~= 'table'
  or old.schemaVersion ~= 1 or (old.mode ~= 'HISTORICAL_ONLY' and old.mode ~= 'LIVE_RESEARCH')
  or old.paidAcquisition ~= 'DISABLED' or old.publication ~= 'DISABLED' then return 'CORRUPT_STATE' end
if current ~= ARGV[1] then return 'STATE_CONFLICT' end
local values = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
local owner, epoch, expires = values[1], tonumber(values[2]), tonumber(values[3])
if not owner or not epoch or not expires or old.leaseEpoch ~= epoch or old.leaseOwner ~= owner then return 'CORRUPT_STATE' end
local score = queue_score(KEYS[3], old.jobId)
if score == false then return 'CORRUPT_QUEUE' end
if old.status == 'RUNNING' then
  if score == nil or score ~= expires then return 'CORRUPT_QUEUE' end
elseif old.status == 'COMPLETED' or old.status == 'FAILED' then
  if score ~= nil or expires ~= 0 then return 'CORRUPT_QUEUE' end
else
  return 'CORRUPT_STATE'
end
if (ARGV[5] == 'COMPLETE' or ARGV[5] == 'FAIL') and queueCount < 1 then return 'CORRUPT_QUEUE' end
if #ARGV[3] ~= 64 or string.find(ARGV[3], '[^0-9a-f]') then return 'INVALID_OWNER' end
if owner ~= ARGV[3] or epoch ~= tonumber(ARGV[4]) then return 'STALE_OWNER' end
local action = ARGV[5]
if old.status ~= 'RUNNING' then
  if action == 'COMPLETE' and old.status == 'COMPLETED' and old.resultHash == ARGV[6]
    and proposed.status == old.status and proposed.leaseEpoch == old.leaseEpoch then return {'EXISTS', current} end
  if action == 'FAIL' and old.status == 'FAILED' and old.failureCode == ARGV[7]
    and proposed.status == old.status and proposed.leaseEpoch == old.leaseEpoch then return {'EXISTS', current} end
  return 'JOB_TERMINAL'
end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if expires <= now then return 'LEASE_EXPIRED' end
if proposed.jobId ~= old.jobId or proposed.mode ~= old.mode or proposed.requestHash ~= old.requestHash
  or proposed.sourceHash ~= old.sourceHash or proposed.targetDate ~= old.targetDate
  or proposed.historicalCutoffMs ~= old.historicalCutoffMs
  or proposed.revision ~= old.revision + 1 or proposed.leaseEpoch ~= old.leaseEpoch
  or proposed.leaseOwner ~= owner or proposed.attempt ~= old.attempt
  or proposed.paidAcquisition ~= 'DISABLED' or proposed.publication ~= 'DISABLED' then return 'INVALID_TRANSITION' end
if action == 'ADVANCE' then
  if proposed.status ~= 'RUNNING' or proposed.phaseOutputs == nil
    or proposed.phase == old.phase then return 'INVALID_TRANSITION' end
  local prior = old.phase
  local nextPhase = ({PLANNED='INPUTS_VERIFIED', INPUTS_VERIFIED='COMPUTED', COMPUTED='RECONCILED'})[prior]
  if proposed.phase ~= nextPhase then return 'INVALID_TRANSITION' end
elseif action == 'INTERRUPT' then
  if proposed.status ~= 'RUNNING' or proposed.phase ~= old.phase then return 'INVALID_TRANSITION' end
elseif action == 'COMPLETE' then
  if old.phase ~= 'RECONCILED' or proposed.status ~= 'COMPLETED'
    or proposed.phase ~= old.phase or proposed.resultHash ~= ARGV[6] then return 'INVALID_TRANSITION' end
elseif action == 'FAIL' then
  if proposed.status ~= 'FAILED' or proposed.phase ~= old.phase
    or proposed.failureCode ~= ARGV[7] then return 'INVALID_TRANSITION' end
else
  return 'INVALID_ARGUMENT'
end
redis.call('SET', KEYS[1], ARGV[2])
if action == 'INTERRUPT' then
  redis.call('HSET', KEYS[2], 'expiresAtMs', string.format('%.0f', now))
  redis.call('ZADD', KEYS[3], now, old.jobId)
elseif action == 'COMPLETE' or action == 'FAIL' then
  redis.call('HSET', KEYS[2], 'expiresAtMs', '0')
  redis.call('ZREM', KEYS[3], old.jobId)
  redis.call('HSET', KEYS[4], 'activeCount', tostring(queueCount - 1))
end
local finalLease = redis.call('HMGET', KEYS[2], 'owner', 'epoch', 'expiresAtMs')
return {'UPDATED', ARGV[2], finalLease[1], finalLease[2], finalLease[3], string.format('%.0f', now)}
`;

/** Script identities for isolated adapters; production continues to execute these unchanged. */
export const deepside2ExecutionScripts = Object.freeze({
  read: readScript,
  create: createScript,
  claim: claimScript,
  discover: discoverCandidatesScript,
  exhaust: exhaustAttemptsScript,
  recover: recoverAttemptLimitScript,
  renew: renewScript,
  transition: transitionScript,
});

function hash(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function deepside2WorkJobId(mode: Deepside2WorkMode, idempotencyKey: string): string {
  if (typeof idempotencyKey !== 'string' || idempotencyKey.length < 8 || idempotencyKey.length > 256
    || /[\u0000-\u001f\u007f]/.test(idempotencyKey)) throw new Error('INVALID_IDEMPOTENCY_KEY');
  if (mode !== 'HISTORICAL_ONLY' && mode !== 'LIVE_RESEARCH') throw new Error('INVALID_WORK_MODE');
  const namespace = mode === 'HISTORICAL_ONLY'
    ? 'deepside2-historical-work-v1' : 'deepside2-live-research-v1';
  return hash(`${namespace}:${idempotencyKey}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === [...expected].sort()[index]);
}

function validateDate(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !DATE.test(value)) throw new Error('INVALID_HISTORICAL_DATE');
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0, 10) !== value) {
    throw new Error('INVALID_HISTORICAL_DATE');
  }
}

export function deepside2HistoricalCutoffMs(date: string): number {
  validateDate(date);
  // Future processing must independently verify event status after this cutoff.
  return Date.parse(`${date}T00:00:00.000Z`) + DEEPSIDE2_HISTORICAL_CUTOFF_DELAY_MS;
}

function validateHash(value: unknown, code = 'INVALID_HASH'): asserts value is string {
  if (typeof value !== 'string' || !HASH.test(value)) throw new Error(code);
}

function validateLeaseMs(value: number): void {
  if (!Number.isSafeInteger(value) || value < DEEPSIDE2_LEASE_MIN_MS || value > DEEPSIDE2_LEASE_MAX_MS) {
    throw new Error('INVALID_LEASE_DURATION');
  }
}

function validateOwner(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !OWNER.test(value)) throw new Error('INVALID_OWNER');
}

function seal(base: Record<string, unknown>): Deepside2ExecutionRecord {
  return { ...base, integrityHash: hash(JSON.stringify(base)) } as unknown as Deepside2ExecutionRecord;
}

function recordWithoutIntegrity(record: Deepside2ExecutionRecord): Record<string, unknown> {
  const base: Record<string, unknown> = { ...record };
  delete base.integrityHash;
  return base;
}

export function validateDeepside2ExecutionRecord(value: unknown, expectedJobId?: string): Deepside2ExecutionRecord {
  if (!isObject(value) || !exactKeys(value, RECORD_KEYS)) throw new Error('CORRUPT_STATE');
  const record = value as unknown as Deepside2ExecutionRecord;
  validateHash(record.jobId, 'CORRUPT_STATE');
  validateHash(record.requestHash, 'CORRUPT_STATE');
  validateHash(record.sourceHash, 'CORRUPT_STATE');
  validateHash(record.integrityHash, 'CORRUPT_STATE');
  if (expectedJobId && record.jobId !== expectedJobId) throw new Error('CORRUPT_STATE');
  validateDate(record.targetDate);
  const expectedCutoffMs = record.mode === 'HISTORICAL_ONLY' ? deepside2HistoricalCutoffMs(record.targetDate)
    : record.mode === 'LIVE_RESEARCH' ? 0 : -1;
  if (record.schemaVersion !== 1 || !['HISTORICAL_ONLY', 'LIVE_RESEARCH'].includes(record.mode)
    || record.historicalCutoffMs !== expectedCutoffMs
    || !STATUSES.includes(record.status) || !PHASES.includes(record.phase)
    || record.paidAcquisition !== 'DISABLED' || record.publication !== 'DISABLED'
    || !Number.isSafeInteger(record.revision) || record.revision < 1
    || !Number.isSafeInteger(record.leaseEpoch) || record.leaseEpoch < 0
    || !Number.isSafeInteger(record.attempt) || record.attempt < 0 || record.attempt > DEEPSIDE2_MAX_ATTEMPTS * 2
    || record.leaseEpoch !== record.attempt
    || record.leaseOwner !== null && (typeof record.leaseOwner !== 'string' || !OWNER.test(record.leaseOwner))
    || record.resultHash !== null && (typeof record.resultHash !== 'string' || !HASH.test(record.resultHash))
    || record.failureCode !== null && (typeof record.failureCode !== 'string' || !FAILURE_CODE.test(record.failureCode))) {
    throw new Error('CORRUPT_STATE');
  }
  if (!isObject(record.phaseOutputs) || !exactKeys(record.phaseOutputs, PHASE_OUTPUTS)) throw new Error('CORRUPT_STATE');
  for (const key of PHASE_OUTPUTS) {
    const output = record.phaseOutputs[key];
    if (output !== null && (typeof output !== 'string' || !HASH.test(output))) throw new Error('CORRUPT_STATE');
  }
  if (!Array.isArray(record.events) || record.events.length !== record.revision
    || record.events.length > DEEPSIDE2_MAX_EVENTS) throw new Error('CORRUPT_STATE');
  let eventPhase = 0;
  let eventEpoch = 0;
  let claims = 0;
  let recoveries = 0;
  for (let index = 0; index < record.events.length; index++) {
    const event = record.events[index] as unknown as Record<string, unknown>;
    if (!isObject(event) || !exactKeys(event, EVENT_KEYS) || event.revision !== index + 1
      || !['CREATED', 'CLAIMED', 'RESUMED', 'PHASE_ADVANCED', 'INTERRUPTED', 'RECOVERED', 'COMPLETED', 'FAILED'].includes(String(event.type))
      || !PHASES.includes(event.phase as Deepside2Phase) || event.owner !== null && (typeof event.owner !== 'string' || !OWNER.test(event.owner))
      || typeof event.leaseEpoch !== 'number' || !Number.isSafeInteger(event.leaseEpoch) || event.leaseEpoch < 0
      || event.outputHash !== null && (typeof event.outputHash !== 'string' || !HASH.test(event.outputHash))
      || event.failureCode !== null && (typeof event.failureCode !== 'string' || !FAILURE_CODE.test(event.failureCode))) {
      throw new Error('CORRUPT_STATE');
    }
    const phaseIndex = PHASES.indexOf(event.phase as Deepside2Phase);
    if (index === 0) {
      if (event.type !== 'CREATED' || phaseIndex !== 0 || event.owner !== null || event.leaseEpoch !== 0
        || event.outputHash !== null || event.failureCode !== null) throw new Error('CORRUPT_STATE');
    } else if (event.type === 'CLAIMED' || event.type === 'RESUMED') {
      if (phaseIndex !== eventPhase || event.leaseEpoch !== eventEpoch + 1
        || typeof event.owner !== 'string' || event.outputHash !== null || event.failureCode !== null) {
        throw new Error('CORRUPT_STATE');
      }
      eventEpoch++;
      claims++;
    } else {
      if (!['PHASE_ADVANCED', 'INTERRUPTED', 'RECOVERED', 'COMPLETED', 'FAILED'].includes(String(event.type))
        || phaseIndex < eventPhase || event.leaseEpoch !== eventEpoch
        || typeof event.owner !== 'string') throw new Error('CORRUPT_STATE');
      if (event.type === 'PHASE_ADVANCED') {
        if (phaseIndex !== eventPhase + 1 || typeof event.outputHash !== 'string' || event.failureCode !== null) {
          throw new Error('CORRUPT_STATE');
        }
      } else if (phaseIndex !== eventPhase) {
        throw new Error('CORRUPT_STATE');
      } else if (event.type === 'INTERRUPTED'
        && (event.outputHash !== null || event.failureCode !== null)) {
        throw new Error('CORRUPT_STATE');
      } else if (event.type === 'RECOVERED') {
        const previous = record.events[index - 1];
        if (previous?.type !== 'FAILED' || previous.failureCode !== 'ATTEMPT_LIMIT'
          || previous.phase !== event.phase || phaseIndex !== eventPhase
          || previous.owner !== event.owner || event.outputHash !== null || event.failureCode !== null
          || ++recoveries > 1) throw new Error('CORRUPT_STATE');
      } else if (event.type === 'COMPLETED'
        && (event.outputHash !== record.phaseOutputs.reconciled || event.failureCode !== null)) {
        throw new Error('CORRUPT_STATE');
      } else if (event.type === 'FAILED'
        && (event.outputHash !== null || typeof event.failureCode !== 'string')) {
        throw new Error('CORRUPT_STATE');
      }
    }
    eventPhase = phaseIndex;
  }
  const base = recordWithoutIntegrity(record);
  if (hash(JSON.stringify(base)) !== record.integrityHash) throw new Error('CORRUPT_STATE');
  const phaseIndex = PHASES.indexOf(record.phase);
  const outputs = Object.values(record.phaseOutputs);
  if (outputs.some((output, index) => index < phaseIndex ? output === null : output !== null)) {
    throw new Error('CORRUPT_STATE');
  }
  if (hash(JSON.stringify({ mode: record.mode, targetDate: record.targetDate,
    historicalCutoffMs: record.historicalCutoffMs, sourceHash: record.sourceHash })) !== record.requestHash) {
    throw new Error('CORRUPT_STATE');
  }
  const recoveredQueued = record.events.at(-1)?.type === 'RECOVERED';
  if ((record.status === 'QUEUED' && (record.leaseOwner !== null
      || (recoveries === 0 && (record.attempt !== 0 || record.phase !== 'PLANNED'))
      || (recoveries === 1 && (!recoveredQueued || record.phase !== 'INPUTS_VERIFIED'
        || record.phaseOutputs.inputsVerified === null || record.phaseOutputs.computed !== null
        || record.phaseOutputs.reconciled !== null))))
    || (record.status === 'RUNNING' && (!record.leaseOwner || record.leaseEpoch < 1))
    || (record.status === 'COMPLETED' && (record.phase !== 'RECONCILED' || !record.resultHash
      || record.resultHash !== record.phaseOutputs.reconciled))
    || (record.status === 'FAILED' && !record.failureCode)
    || (record.status !== 'FAILED' && record.failureCode !== null)
    || (record.status !== 'COMPLETED' && record.resultHash !== null)
    || eventPhase !== PHASES.indexOf(record.phase) || eventEpoch !== record.leaseEpoch
    || claims !== record.attempt
    || recoveries > 1
    || record.attempt > DEEPSIDE2_MAX_ATTEMPTS * (recoveries + 1)
    || record.status === 'QUEUED' && recoveries === 0 && record.events.length !== 1
    || record.status === 'COMPLETED' && record.events.at(-1)?.type !== 'COMPLETED'
    || record.status === 'FAILED' && record.events.at(-1)?.type !== 'FAILED'
    || record.status === 'COMPLETED' && record.events.at(-1)?.outputHash !== record.resultHash
    || record.status === 'FAILED' && record.events.at(-1)?.failureCode !== record.failureCode
    || record.status === 'RUNNING' && ['COMPLETED', 'FAILED'].includes(String(record.events.at(-1)?.type))) {
    throw new Error('CORRUPT_STATE');
  }
  return record;
}

function decodeResult(value: unknown): never {
  if (typeof value === 'string') throw new Error(value);
  throw new Error('INVALID_REDIS_RESULT');
}

function snapshotFromResult(value: unknown, expectedJobId?: string): Deepside2ExecutionSnapshot {
  if (!Array.isArray(value) || value.length !== 6 || value[0] !== 'FOUND'
    && value[0] !== 'CREATED' && value[0] !== 'EXISTS'
    && value[0] !== 'CLAIMED' && value[0] !== 'RESUMED' && value[0] !== 'UPDATED') {
    decodeResult(value);
  }
  const record = validateDeepside2ExecutionRecord(JSON.parse(String(value[1])), expectedJobId);
  const owner = value[2];
  const epoch = Number(value[3]);
  const expiresAtMs = Number(value[4]);
  const now = Number(value[5]);
  if (typeof owner !== 'string' || !/^(?:|[a-f0-9]{64})$/.test(owner)
    || !Number.isSafeInteger(epoch) || epoch < 0 || epoch !== record.leaseEpoch
    || !Number.isSafeInteger(expiresAtMs) || expiresAtMs < 0
    || !Number.isSafeInteger(now) || now < 0
    || (owner === '' && expiresAtMs !== 0)
    || (owner !== '' && owner !== record.leaseOwner)
    || (record.status === 'RUNNING' && owner === '')
    || (record.status !== 'RUNNING' && expiresAtMs !== 0)) throw new Error('CORRUPT_STATE');
  return { record, lease: { owner: owner || null, epoch, expiresAtMs, active: owner !== '' && expiresAtMs > now } };
}

function appendEvent(record: Deepside2ExecutionRecord, event: Omit<Deepside2Event, 'revision'>): Deepside2Event[] {
  if (record.events.length >= DEEPSIDE2_MAX_EVENTS) throw new Error('EVENT_LIMIT');
  return [...record.events, { ...event, revision: record.revision + 1 }];
}

function nextBase(record: Deepside2ExecutionRecord, updates: Record<string, unknown>,
  event: Omit<Deepside2Event, 'revision'>): Record<string, unknown> {
  const base = recordWithoutIntegrity(record);
  return { ...base, ...updates, revision: record.revision + 1,
    events: appendEvent(record, event) };
}

function leaseKey(jobId: string): string {
  return `${DEEPSIDE2_EXECUTION_NAMESPACE}${DEEPSIDE2_EXECUTION_HASH_TAG}:lease:${jobId}`;
}

function jobKey(jobId: string): string {
  return `${DEEPSIDE2_EXECUTION_NAMESPACE}${DEEPSIDE2_EXECUTION_HASH_TAG}:job:${jobId}`;
}

function workQueueKey(): string {
  return DEEPSIDE2_WORK_QUEUE_KEY;
}

function workQueueMetadataKey(): string {
  return DEEPSIDE2_WORK_QUEUE_METADATA_KEY;
}

function workQueueAnchorKey(): string {
  return DEEPSIDE2_WORK_QUEUE_ANCHOR_KEY;
}

function stateKeys(jobId: string): string[] {
  return [jobKey(jobId), leaseKey(jobId), workQueueKey(), workQueueMetadataKey(), workQueueAnchorKey()];
}

function validateJobId(value: unknown): asserts value is string {
  validateHash(value, 'INVALID_JOB_ID');
}

function validateTransitionResult(value: unknown, jobId: string): Deepside2ExecutionSnapshot {
  return snapshotFromResult(value, jobId);
}

function validateSnapshotLease(snapshot: Deepside2ExecutionSnapshot, ownership: Deepside2Ownership): void {
  if (snapshot.record.status !== 'RUNNING' || snapshot.record.leaseOwner !== ownership.owner
    || snapshot.record.leaseEpoch !== ownership.epoch || snapshot.lease.owner !== ownership.owner
    || snapshot.lease.epoch !== ownership.epoch || !snapshot.lease.active) {
    throw new Error(snapshot.lease.owner === ownership.owner && snapshot.lease.epoch === ownership.epoch
      ? 'LEASE_EXPIRED' : 'STALE_OWNER');
  }
}

export class Deepside2ExecutionStateStore {
  private readonly redis: Deepside2Redis;

  constructor(redis: Deepside2Redis) {
    this.redis = redis;
  }

  /** Enqueues only into preinitialized queue authority; it never creates/reset anchors. */
  async create(input: Deepside2WorkInput): Promise<Deepside2ExecutionSnapshot> {
    if (!input || typeof input !== 'object') throw new Error('INVALID_IDEMPOTENCY_KEY');
    const mode: Deepside2WorkMode = 'mode' in input ? input.mode : 'HISTORICAL_ONLY';
    const jobId = deepside2WorkJobId(mode, input.idempotencyKey);
    validateDate(input.targetDate);
    validateHash(input.sourceHash, 'INVALID_SOURCE_HASH');
    const historicalCutoffMs = mode === 'HISTORICAL_ONLY' ? deepside2HistoricalCutoffMs(input.targetDate) : 0;
    if (!Number.isSafeInteger(historicalCutoffMs)) throw new Error('INVALID_HISTORICAL_DATE');
    const requestHash = hash(JSON.stringify({ mode, targetDate: input.targetDate,
      historicalCutoffMs, sourceHash: input.sourceHash }));
    const base = {
      schemaVersion: 1, jobId, mode, targetDate: input.targetDate,
      historicalCutoffMs, sourceHash: input.sourceHash, requestHash,
      status: 'QUEUED', phase: 'PLANNED',
      phaseOutputs: { inputsVerified: null, computed: null, reconciled: null },
      attempt: 0, revision: 1, leaseEpoch: 0, leaseOwner: null,
      resultHash: null, failureCode: null, paidAcquisition: 'DISABLED', publication: 'DISABLED',
      events: [{ revision: 1, type: 'CREATED', phase: 'PLANNED', owner: null,
        leaseEpoch: 0, outputHash: null, failureCode: null }],
    } as Record<string, unknown>;
    const record = seal(base);
    const result = await this.redis.execute(createScript, stateKeys(jobId),
      [JSON.stringify(record), requestHash, jobId, historicalCutoffMs]);
    return snapshotFromResult(result, jobId);
  }

  async read(jobId: string): Promise<Deepside2ExecutionSnapshot | null> {
    validateJobId(jobId);
    const result = await this.redis.execute(readScript, stateKeys(jobId), [jobId]);
    if (result === 'NOT_FOUND') return null;
    if (result === 'CORRUPT_STATE' || result === 'CORRUPT_QUEUE') throw new Error(result);
    return snapshotFromResult(result, jobId);
  }

  async readRequired(jobId: string): Promise<Deepside2ExecutionSnapshot> {
    const snapshot = await this.read(jobId);
    if (!snapshot) throw new Error('JOB_NOT_FOUND');
    return snapshot;
  }

  async recoverAttemptLimit(jobId: string): Promise<Deepside2ExecutionSnapshot> {
    validateJobId(jobId);
    const snapshot = await this.readRequired(jobId);
    const record = snapshot.record;
    if (record.status === 'QUEUED' && record.events.at(-1)?.type === 'RECOVERED') return snapshot;
    if (record.mode !== 'LIVE_RESEARCH' || record.status !== 'FAILED' || record.failureCode !== 'ATTEMPT_LIMIT'
      || record.phase !== 'INPUTS_VERIFIED' || !record.phaseOutputs.inputsVerified
      || record.phaseOutputs.computed !== null || record.phaseOutputs.reconciled !== null
      || record.events.some(event => event.type === 'RECOVERED') || !record.leaseOwner) {
      throw new Error('JOB_NOT_RECOVERABLE');
    }
    const candidate = seal(nextBase(record, { status: 'QUEUED', leaseOwner: null, failureCode: null },
      { type: 'RECOVERED', phase: record.phase, owner: record.leaseOwner,
        leaseEpoch: record.leaseEpoch, outputHash: null, failureCode: null }));
    const result = await this.redis.execute(recoverAttemptLimitScript, stateKeys(jobId),
      [JSON.stringify(record), JSON.stringify(candidate), jobId]);
    return validateTransitionResult(result, jobId);
  }

  /**
   * Requires initialized queue authority. Bounded due-work discovery performs a
   * separate atomic lease claim per returned job and never initializes missing state.
   */
  async discover(owner: string, limit = 10, leaseMs = 30_000): Promise<Deepside2AcquiredWork[]> {
    validateOwner(owner);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > DEEPSIDE2_DISCOVERY_MAX_BATCH) {
      throw new Error('INVALID_DISCOVERY_LIMIT');
    }
    validateLeaseMs(leaseMs);
    const readOnly = this.redis.executeReadOnly?.bind(this.redis) ?? this.redis.execute.bind(this.redis);
    const result = await readOnly(discoverCandidatesScript,
      [workQueueKey(), workQueueMetadataKey(), workQueueAnchorKey()], [limit]);
    if (!Array.isArray(result) || result.length !== 2 || !Array.isArray(result[1])) decodeResult(result);
    const now = Number(result[0]);
    const jobIds = result[1];
    if (!Number.isSafeInteger(now) || now < 0 || jobIds.length > limit) throw new Error('CORRUPT_QUEUE');
    const acquired: Deepside2AcquiredWork[] = [];
    for (const candidate of jobIds) {
      validateHash(candidate, 'CORRUPT_QUEUE');
      try {
        const work = await this.acquireInternal(candidate, owner, leaseMs, false);
        acquired.push(work);
      } catch (error) {
        const code = error instanceof Error ? error.message : 'DISCOVERY_FAILED';
        if (['ATTEMPT_LIMIT', 'JOB_BUSY', 'JOB_TERMINAL', 'STATE_CONFLICT', 'STALE_OWNER'].includes(code)) continue;
        throw error;
      }
    }
    return acquired;
  }

  async acquire(jobId: string, owner: string, leaseMs = 30_000): Promise<Deepside2AcquiredWork> {
    return this.acquireInternal(jobId, owner, leaseMs, true);
  }

  private async acquireInternal(jobId: string, owner: string, leaseMs: number,
    allowSameOwnerRetry: boolean): Promise<Deepside2AcquiredWork> {
    validateJobId(jobId);
    validateOwner(owner);
    validateLeaseMs(leaseMs);
    const before = await this.readRequired(jobId);
    if (before.record.status === 'COMPLETED' || before.record.status === 'FAILED') throw new Error('JOB_TERMINAL');
    if (before.record.status === 'RUNNING' && before.lease.active && before.lease.owner === owner) {
      if (allowSameOwnerRetry) return { snapshot: before, ownership: { owner, epoch: before.record.leaseEpoch } };
      throw new Error('JOB_BUSY');
    }
    if (before.lease.active) throw new Error('JOB_BUSY');
    const attemptLimit = before.record.events.some(event => event.type === 'RECOVERED')
      ? DEEPSIDE2_MAX_ATTEMPTS * 2 : DEEPSIDE2_MAX_ATTEMPTS;
    if (before.record.attempt >= attemptLimit) {
      await this.exhaustAttemptLimit(jobId, before);
      throw new Error('ATTEMPT_LIMIT');
    }
    const resumed = before.record.status === 'RUNNING';
    const epoch = before.record.leaseEpoch + 1;
    if (epoch > attemptLimit) throw new Error('ATTEMPT_LIMIT');
    const candidate = seal(nextBase(before.record, {
      status: 'RUNNING', attempt: before.record.attempt + 1, leaseEpoch: epoch, leaseOwner: owner,
    }, { type: resumed ? 'RESUMED' : 'CLAIMED', phase: before.record.phase,
      owner, leaseEpoch: epoch, outputHash: null, failureCode: null }));
    const result = await this.redis.execute(claimScript, stateKeys(jobId),
      [JSON.stringify(before.record), JSON.stringify(candidate), owner, leaseMs, DEEPSIDE2_MAX_ATTEMPTS, jobId]);
    if (!Array.isArray(result) || result.length !== 6) decodeResult(result);
    const snapshot = snapshotFromResult(result, jobId);
    return { snapshot, ownership: { owner, epoch: snapshot.record.leaseEpoch } };
  }

  private async exhaustAttemptLimit(jobId: string, before: Deepside2ExecutionSnapshot): Promise<void> {
    const priorOwner = before.record.leaseOwner;
    if (before.record.status !== 'RUNNING' || !priorOwner) throw new Error('CORRUPT_STATE');
    const candidate = seal(nextBase(before.record, { status: 'FAILED', failureCode: 'ATTEMPT_LIMIT' },
      { type: 'FAILED', phase: before.record.phase, owner: priorOwner,
        leaseEpoch: before.record.leaseEpoch, outputHash: null, failureCode: 'ATTEMPT_LIMIT' }));
    try {
      const result = await this.redis.execute(exhaustAttemptsScript, stateKeys(jobId),
        [JSON.stringify(before.record), JSON.stringify(candidate), jobId, DEEPSIDE2_MAX_ATTEMPTS]);
      validateTransitionResult(result, jobId);
    } catch (error) {
      if (!(error instanceof Error) || !['STATE_CONFLICT', 'JOB_BUSY'].includes(error.message)) throw error;
      const latest = await this.readRequired(jobId);
      if (latest.record.status !== 'FAILED' || latest.record.failureCode !== 'ATTEMPT_LIMIT') throw error;
    }
  }

  async renew(jobId: string, ownership: Deepside2Ownership, leaseMs = 30_000): Promise<Deepside2ExecutionSnapshot> {
    validateJobId(jobId);
    validateOwnership(ownership);
    validateLeaseMs(leaseMs);
    const snapshot = await this.readRequired(jobId);
    validateSnapshotLease(snapshot, ownership);
    const result = await this.redis.execute(renewScript, stateKeys(jobId),
      [JSON.stringify(snapshot.record), ownership.owner, ownership.epoch, leaseMs]);
    if (!Array.isArray(result) || result.length !== 2) decodeResult(result);
    const expiresAtMs = Number(result[0]);
    const now = Number(result[1]);
    if (!Number.isSafeInteger(expiresAtMs) || !Number.isSafeInteger(now) || expiresAtMs <= now) {
      throw new Error('INVALID_REDIS_RESULT');
    }
    return { record: snapshot.record, lease: { ...snapshot.lease, expiresAtMs, active: true } };
  }

  async advance(jobId: string, ownership: Deepside2Ownership, expectedRevision: number,
    nextPhase: Exclude<Deepside2Phase, 'PLANNED'>, outputHash: string): Promise<Deepside2ExecutionSnapshot> {
    validateJobId(jobId);
    validateOwnership(ownership);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new Error('INVALID_REVISION');
    validateHash(outputHash, 'INVALID_OUTPUT_HASH');
    const snapshot = await this.readRequired(jobId);
    validateSnapshotLease(snapshot, ownership);
    const record = snapshot.record;
    const slot = PHASE_OUTPUTS[PHASES.indexOf(nextPhase) - 1];
    const requestedIndex = PHASES.indexOf(nextPhase);
    if (slot && PHASES.indexOf(record.phase) >= requestedIndex
      && record.phaseOutputs[slot] === outputHash
      && record.events.some(event => event.type === 'PHASE_ADVANCED' && event.phase === nextPhase
        && event.owner === ownership.owner && event.leaseEpoch === ownership.epoch
        && event.outputHash === outputHash)) return snapshot;
    if (record.revision !== expectedRevision) throw new Error('STATE_CONFLICT');
    const expectedNext = PHASES[PHASES.indexOf(record.phase) + 1];
    if (nextPhase !== expectedNext || !slot) throw new Error('NON_MONOTONIC_PHASE');
    const phaseOutputs = { ...record.phaseOutputs, [slot]: outputHash };
    const candidate = seal(nextBase(record, { phase: nextPhase, phaseOutputs },
      { type: 'PHASE_ADVANCED', phase: nextPhase, owner: ownership.owner,
        leaseEpoch: ownership.epoch, outputHash, failureCode: null }));
    return this.commit(jobId, snapshot, ownership, candidate, 'ADVANCE');
  }

  async interrupt(jobId: string, ownership: Deepside2Ownership, expectedRevision: number): Promise<Deepside2ExecutionSnapshot> {
    validateJobId(jobId);
    validateOwnership(ownership);
    const snapshot = await this.readRequired(jobId);
    if (snapshot.record.status === 'RUNNING' && !snapshot.lease.active
      && snapshot.record.leaseOwner === ownership.owner && snapshot.record.leaseEpoch === ownership.epoch
      && snapshot.record.events.at(-1)?.type === 'INTERRUPTED') return snapshot;
    validateSnapshotLease(snapshot, ownership);
    if (snapshot.record.revision !== expectedRevision) throw new Error('STATE_CONFLICT');
    const candidate = seal(nextBase(snapshot.record, {},
      { type: 'INTERRUPTED', phase: snapshot.record.phase, owner: ownership.owner,
        leaseEpoch: ownership.epoch, outputHash: null, failureCode: null }));
    return this.commit(jobId, snapshot, ownership, candidate, 'INTERRUPT');
  }

  async complete(jobId: string, ownership: Deepside2Ownership, expectedRevision: number,
    resultHash: string): Promise<Deepside2ExecutionSnapshot> {
    validateJobId(jobId);
    validateOwnership(ownership);
    validateHash(resultHash, 'INVALID_RESULT_HASH');
    const snapshot = await this.readRequired(jobId);
    if (snapshot.record.status === 'COMPLETED' && snapshot.record.leaseOwner === ownership.owner
      && snapshot.record.leaseEpoch === ownership.epoch && snapshot.record.resultHash === resultHash) return snapshot;
    validateSnapshotLease(snapshot, ownership);
    if (snapshot.record.revision !== expectedRevision) throw new Error('STATE_CONFLICT');
    if (snapshot.record.phase !== 'RECONCILED' || snapshot.record.phaseOutputs.reconciled !== resultHash) {
      throw new Error('HISTORICAL_RECONCILIATION_REQUIRED');
    }
    const candidate = seal(nextBase(snapshot.record, { status: 'COMPLETED', resultHash },
      { type: 'COMPLETED', phase: snapshot.record.phase, owner: ownership.owner,
        leaseEpoch: ownership.epoch, outputHash: resultHash, failureCode: null }));
    return this.commit(jobId, snapshot, ownership, candidate, 'COMPLETE', resultHash);
  }

  async fail(jobId: string, ownership: Deepside2Ownership, expectedRevision: number,
    failureCode: string): Promise<Deepside2ExecutionSnapshot> {
    validateJobId(jobId);
    validateOwnership(ownership);
    if (typeof failureCode !== 'string' || !FAILURE_CODE.test(failureCode)) throw new Error('INVALID_FAILURE_CODE');
    const snapshot = await this.readRequired(jobId);
    if (snapshot.record.status === 'FAILED' && snapshot.record.leaseOwner === ownership.owner
      && snapshot.record.leaseEpoch === ownership.epoch && snapshot.record.failureCode === failureCode) return snapshot;
    validateSnapshotLease(snapshot, ownership);
    if (snapshot.record.revision !== expectedRevision) throw new Error('STATE_CONFLICT');
    const candidate = seal(nextBase(snapshot.record, { status: 'FAILED', failureCode },
      { type: 'FAILED', phase: snapshot.record.phase, owner: ownership.owner,
        leaseEpoch: ownership.epoch, outputHash: null, failureCode }));
    return this.commit(jobId, snapshot, ownership, candidate, 'FAIL', undefined, failureCode);
  }

  private async commit(jobId: string, snapshot: Deepside2ExecutionSnapshot, ownership: Deepside2Ownership,
    candidate: Deepside2ExecutionRecord, action: 'ADVANCE' | 'INTERRUPT' | 'COMPLETE' | 'FAIL',
    resultHash?: string, failureCode?: string): Promise<Deepside2ExecutionSnapshot> {
    const value = await this.redis.execute(transitionScript, stateKeys(jobId),
      [JSON.stringify(snapshot.record), JSON.stringify(candidate), ownership.owner, ownership.epoch,
        action, resultHash ?? '', failureCode ?? '', jobId]);
    return validateTransitionResult(value, jobId);
  }
}

function validateOwnership(value: Deepside2Ownership): void {
  if (!value || typeof value !== 'object') throw new Error('INVALID_OWNERSHIP');
  validateOwner(value.owner);
  if (!Number.isSafeInteger(value.epoch) || value.epoch < 1) throw new Error('INVALID_OWNERSHIP');
}
