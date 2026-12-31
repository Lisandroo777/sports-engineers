import { randomBytes } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import type { V1RegistryRedis } from './v1HostedRegistry';

const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const OWNER = /^[0-9a-f]{64}(?![\s\S])/;
export const V1_RUN_LEASE_MIN_TTL_MS = 50;
export const V1_RUN_LEASE_MAX_TTL_MS = 3_600_000;

export type V1RunLeaseOwnership = { owner: string; epoch: number };

export function v1RunLeaseKey(runId: string): string {
  if (typeof runId !== 'string' || !RUN.test(runId)) throw new Error('INVALID_RUN_ID');
  return `nba:prediction:v1:run-lease:run:${runId}`;
}

const validation = `
local function safe_integer(value, allow_zero)
  if not value or not string.match(value, '^%d+$') or (#value > 1 and string.sub(value, 1, 1) == '0') then return false end
  if #value > 16 or (#value == 16 and value > '9007199254740991') then return false end
  return allow_zero or value ~= '0'
end
local function valid_owner(value)
  return value and #value == 64 and not string.find(value, '[^0-9a-f]')
end
local function read_state(key)
  local kind = redis.call('TYPE', key).ok
  if kind == 'none' then return nil, nil, nil, nil end
  if kind ~= 'hash' then return nil, nil, nil, 'INVALID_STATE' end
  local fields = redis.call('HLEN', key)
  if redis.call('PTTL', key) ~= -1 or (fields ~= 3 and fields ~= 4) then return nil, nil, nil, 'INVALID_STATE' end
  local values = redis.call('HMGET', key, 'epoch', 'owner', 'expiresAt', 'releasedOwner')
  local epoch, owner, expires, releasedOwner = values[1], values[2], values[3], values[4]
  if not safe_integer(epoch, false) or not safe_integer(expires, true) or not owner then return nil, nil, nil, 'INVALID_STATE' end
  if owner == '' then
    if expires ~= '0' then return nil, nil, nil, 'INVALID_STATE' end
  elseif not valid_owner(owner) or expires == '0' then return nil, nil, nil, 'INVALID_STATE' end
  if fields == 3 and releasedOwner or fields == 4 and not valid_owner(releasedOwner) then
    return nil, nil, nil, 'INVALID_STATE'
  end
  return epoch, owner, expires, nil, releasedOwner
end
local function server_time()
  local time = redis.call('TIME')
  if not safe_integer(time[1], true) or not safe_integer(time[2], true) then return nil end
  local seconds, micros = tonumber(time[1]), tonumber(time[2])
  if micros >= 1000000 or seconds > 9007199254740 then return nil end
  local millis = seconds * 1000 + math.floor(micros / 1000)
  if millis > 9007199254740991 then return nil end
  return millis
end`;

function index(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('INVALID_ARGUMENT');
  return value;
}

export function v1RunLeaseGuardLua(keyIndex: number, ownerArgIndex: number, epochArgIndex: number): string {
  return `do
${validation}
local owner, epoch = ARGV[${index(ownerArgIndex)}], ARGV[${index(epochArgIndex)}]
if not valid_owner(owner) or not safe_integer(epoch, false) then return 'INVALID_ARGUMENT' end
local storedEpoch, storedOwner, expires, stateError = read_state(KEYS[${index(keyIndex)}])
if stateError then return stateError end
local now = server_time()
if not now then return 'INVALID_TIME' end
if not storedEpoch or storedOwner ~= owner or storedEpoch ~= epoch or tonumber(expires) <= now then return 'STALE_LEASE' end
end`;
}

export function v1RunLeaseReleasedGuardLua(keyIndex: number, ownerArgIndex: number, epochArgIndex: number): string {
  return `do
${validation}
local owner, epoch = ARGV[${index(ownerArgIndex)}], ARGV[${index(epochArgIndex)}]
if not valid_owner(owner) or not safe_integer(epoch, false) then return 'INVALID_ARGUMENT' end
local storedEpoch, storedOwner, expires, stateError, releasedOwner = read_state(KEYS[${index(keyIndex)}])
if stateError then return stateError end
if not storedEpoch or storedEpoch ~= epoch or storedOwner ~= '' or expires ~= '0' or releasedOwner ~= owner then
  return 'STALE_LEASE'
end
end`;
}

export const V1_RUN_LEASE_SCRIPTS = {
  acquire: `${validation}
local owner, ttl = ARGV[1], ARGV[2]
if not valid_owner(owner) or not safe_integer(ttl, false) or tonumber(ttl) < ${V1_RUN_LEASE_MIN_TTL_MS} or tonumber(ttl) > ${V1_RUN_LEASE_MAX_TTL_MS} then return 'INVALID_ARGUMENT' end
local epoch, currentOwner, expires, stateError = read_state(KEYS[1])
if stateError then return stateError end
local now = server_time()
if not now or now + tonumber(ttl) > 9007199254740991 then return 'INVALID_TIME' end
if epoch and currentOwner ~= '' and tonumber(expires) > now then return 'BUSY' end
if epoch == '9007199254740991' then return 'EPOCH_EXHAUSTED' end
local nextEpoch = string.format('%.0f', (tonumber(epoch) or 0) + 1)
redis.call('HSET', KEYS[1], 'epoch', nextEpoch, 'owner', owner, 'expiresAt', string.format('%.0f', now + tonumber(ttl)))
return {'ACQUIRED', nextEpoch}`,
  renew: `${validation}
local owner, epoch, ttl = ARGV[1], ARGV[2], ARGV[3]
if not valid_owner(owner) or not safe_integer(epoch, false) or not safe_integer(ttl, false) or tonumber(ttl) < ${V1_RUN_LEASE_MIN_TTL_MS} or tonumber(ttl) > ${V1_RUN_LEASE_MAX_TTL_MS} then return 'INVALID_ARGUMENT' end
local storedEpoch, storedOwner, expires, stateError = read_state(KEYS[1])
if stateError then return stateError end
local now = server_time()
if not now or now + tonumber(ttl) > 9007199254740991 then return 'INVALID_TIME' end
if not storedEpoch or storedOwner ~= owner or storedEpoch ~= epoch or tonumber(expires) <= now then return 'STALE_LEASE' end
redis.call('HSET', KEYS[1], 'expiresAt', string.format('%.0f', now + tonumber(ttl)))
return 'RENEWED'`,
  release: `${validation}
local owner, epoch = ARGV[1], ARGV[2]
if not valid_owner(owner) or not safe_integer(epoch, false) then return 'INVALID_ARGUMENT' end
local storedEpoch, storedOwner, expires, stateError = read_state(KEYS[1])
if stateError then return stateError end
local now = server_time()
if not now then return 'INVALID_TIME' end
if not storedEpoch or storedOwner ~= owner or storedEpoch ~= epoch or tonumber(expires) <= now then return 'STALE_LEASE' end
redis.call('HSET', KEYS[1], 'owner', '', 'expiresAt', '0', 'releasedOwner', owner)
return 'RELEASED'`,
  releasedOwnership: `${validation}
local owner, epoch = ARGV[1], ARGV[2]
if not valid_owner(owner) or not safe_integer(epoch, false) then return 'INVALID_ARGUMENT' end
local storedEpoch, storedOwner, expires, stateError, releasedOwner = read_state(KEYS[1])
if stateError then return stateError end
if not storedEpoch or storedEpoch ~= epoch or storedOwner ~= '' or expires ~= '0' or releasedOwner ~= owner then
  return 'STALE_LEASE'
end
return 'MATCH'`,
} as const;

function validateOwnership(ownership: V1RunLeaseOwnership): void {
  if (!ownership || typeof ownership.owner !== 'string' || !OWNER.test(ownership.owner) || !Number.isSafeInteger(ownership.epoch) || ownership.epoch < 1) throw new Error('INVALID_ARGUMENT');
}

function validateTtl(ttlMs: number): void {
  if (!Number.isSafeInteger(ttlMs) || ttlMs < V1_RUN_LEASE_MIN_TTL_MS || ttlMs > V1_RUN_LEASE_MAX_TTL_MS) throw new Error('INVALID_ARGUMENT');
}

function errorResult(result: unknown): never {
  if (typeof result === 'string' && ['INVALID_STATE', 'INVALID_TIME', 'INVALID_ARGUMENT', 'EPOCH_EXHAUSTED'].includes(result)) throw new Error(result);
  throw new Error('INVALID_REDIS_RESULT');
}

export class V1RunLease {
  constructor(private readonly redis: V1RegistryRedis) {}

  async acquire(runId: string, ttlMs: number): Promise<V1RunLeaseOwnership | null> {
    const key = v1RunLeaseKey(runId);
    validateTtl(ttlMs);
    const owner = randomBytes(32).toString('hex');
    const result = await this.redis.execute(V1_RUN_LEASE_SCRIPTS.acquire, [key], [owner, ttlMs]);
    if (result === 'BUSY') return null;
    if (Array.isArray(result) && result.length === 2 && result[0] === 'ACQUIRED' && typeof result[1] === 'string' && /^[1-9][0-9]*$/.test(result[1])) {
      const epoch = Number(result[1]);
      if (Number.isSafeInteger(epoch) && String(epoch) === result[1]) return { owner, epoch };
    }
    return errorResult(result);
  }

  async renew(runId: string, ownership: V1RunLeaseOwnership, ttlMs: number): Promise<boolean> {
    const key = v1RunLeaseKey(runId);
    validateOwnership(ownership);
    validateTtl(ttlMs);
    const result = await this.redis.execute(V1_RUN_LEASE_SCRIPTS.renew, [key], [ownership.owner, ownership.epoch, ttlMs]);
    if (result === 'RENEWED') return true;
    if (result === 'STALE_LEASE') return false;
    return errorResult(result);
  }

  async release(runId: string, ownership: V1RunLeaseOwnership): Promise<boolean> {
    const key = v1RunLeaseKey(runId);
    validateOwnership(ownership);
    const result = await this.redis.execute(V1_RUN_LEASE_SCRIPTS.release, [key], [ownership.owner, ownership.epoch]);
    if (result === 'RELEASED') return true;
    if (result === 'STALE_LEASE') return false;
    return errorResult(result);
  }

  async matchesReleasedOwnership(runId: string, ownership: V1RunLeaseOwnership): Promise<boolean> {
    const key = v1RunLeaseKey(runId);
    validateOwnership(ownership);
    const result = await this.redis.execute(V1_RUN_LEASE_SCRIPTS.releasedOwnership, [key],
      [ownership.owner, ownership.epoch]);
    if (result === 'MATCH') return true;
    if (result === 'STALE_LEASE') return false;
    return errorResult(result);
  }
}

export function createV1RunLease(): V1RunLease {
  return new V1RunLease({ execute: kvEval });
}