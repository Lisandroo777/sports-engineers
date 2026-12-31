import { kvEval } from '../../storage/kv';
import type { V1RegistryRedis } from './v1HostedRegistry';
import { v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';

const PREFIX = 'nba:prediction:v1:capture-checkpoint:run:';
const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const HASH = /^[a-f0-9]{64}(?![\s\S])/;

const validation = `
local value = redis.call('GET', KEYS[1])
if value and (#value ~= 64 or string.find(value, '[^0-9a-f]') or redis.call('PTTL', KEYS[1]) ~= -1) then
  return 'INVALID_STATE'
end`;

export const V1_CAPTURE_CHECKPOINT_SCRIPTS = {
  register: `-- nba-v1-capture-checkpoint:register
${validation}
if value then
  if value ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
  return 'EXISTS'
end
redis.call('SET', KEYS[1], ARGV[1])
return 'CREATED'`,
  registerFenced: `-- nba-v1-capture-checkpoint:register-fenced
${v1RunLeaseGuardLua(2, 2, 3)}
${validation}
if value then
  if value ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
  return 'EXISTS'
end
redis.call('SET', KEYS[1], ARGV[1])
return 'CREATED'`,
  candidate: `-- nba-v1-capture-checkpoint:candidate
local value = redis.call('GET', KEYS[1])
if value and redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
if value then
  if value ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
  return 'EXISTS'
end
redis.call('SET', KEYS[1], ARGV[1])
return 'CREATED'`,
  candidateFenced: `-- nba-v1-capture-checkpoint:candidate-fenced
${v1RunLeaseGuardLua(2, 2, 3)}
local value = redis.call('GET', KEYS[1])
if value and redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
if value then
  if value ~= ARGV[1] then return 'MANIFEST_CONFLICT' end
  return 'EXISTS'
end
redis.call('SET', KEYS[1], ARGV[1])
return 'CREATED'`,
  readCandidate: `-- nba-v1-capture-checkpoint:read-candidate
local value = redis.call('GET', KEYS[1])
if value and redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
return value or 'NOT_FOUND'`,
  read: `-- nba-v1-capture-checkpoint:read
${validation}
return value or 'NOT_FOUND'`,
} as const;

function key(runId: string, kind: 'capture' | 'completed'): string {
  if (typeof runId !== 'string' || !RUN.test(runId)) throw new Error('INVALID_RUN_ID');
  return `${kind === 'capture' ? PREFIX : 'nba:prediction:v1:completed-checkpoint:run:'}${runId}`;
}

export class V1CaptureCheckpoint {
  constructor(private readonly redis: V1RegistryRedis, private readonly kind: 'capture' | 'completed' = 'capture') {}

  async register(runId: string, manifestHash: string, lease?: V1RunLeaseOwnership): Promise<'CREATED' | 'EXISTS'> {
    const runKey = key(runId, this.kind);
    if (typeof manifestHash !== 'string' || !HASH.test(manifestHash)) throw new Error('INVALID_HASH');
    const result = lease
      ? await this.redis.execute(V1_CAPTURE_CHECKPOINT_SCRIPTS.registerFenced, [runKey, v1RunLeaseKey(runId)], [manifestHash, lease.owner, lease.epoch])
      : await this.redis.execute(V1_CAPTURE_CHECKPOINT_SCRIPTS.register, [runKey], [manifestHash]);
    if (result === 'CREATED' || result === 'EXISTS') return result;
    if (typeof result === 'string' && ['MANIFEST_CONFLICT', 'INVALID_STATE', 'INVALID_TIME', 'INVALID_ARGUMENT', 'STALE_LEASE'].includes(result)) throw new Error(result);
    throw new Error('INVALID_REDIS_RESULT');
  }

  async read(runId: string): Promise<string | null> {
    const result = await this.redis.execute(V1_CAPTURE_CHECKPOINT_SCRIPTS.read, [key(runId, this.kind)], []);
    if (result === 'NOT_FOUND') return null;
    if (result === 'INVALID_STATE') throw new Error(result);
    if (typeof result !== 'string' || !HASH.test(result)) throw new Error('INVALID_REDIS_RESULT');
    return result;
  }

  async registerCandidate(runId: string, bytes: Uint8Array, lease?: V1RunLeaseOwnership): Promise<void> {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > 128 * 1024) throw new Error('INVALID_MANIFEST');
    const candidateKey = `${key(runId, this.kind)}:candidate`;
    const encoded = Buffer.from(bytes).toString('base64');
    const result = await this.redis.execute(lease ? V1_CAPTURE_CHECKPOINT_SCRIPTS.candidateFenced : V1_CAPTURE_CHECKPOINT_SCRIPTS.candidate,
      lease ? [candidateKey, v1RunLeaseKey(runId)] : [candidateKey], lease ? [encoded, lease.owner, lease.epoch] : [encoded]);
    if (result !== 'CREATED' && result !== 'EXISTS') throw new Error(typeof result === 'string' ? result : 'INVALID_REDIS_RESULT');
  }

  async readCandidate(runId: string): Promise<Uint8Array | null> {
    const value = await this.redis.execute(V1_CAPTURE_CHECKPOINT_SCRIPTS.readCandidate, [`${key(runId, this.kind)}:candidate`], []);
    if (value === 'NOT_FOUND') return null;
    if (typeof value !== 'string' || value.length > Math.ceil(128 * 1024 / 3) * 4) throw new Error('INVALID_STATE');
    const bytes = Buffer.from(value, 'base64');
    if (!bytes.length || bytes.length > 128 * 1024 || bytes.toString('base64') !== value) throw new Error('INVALID_STATE');
    return bytes;
  }
}

export function createV1CaptureCheckpoint(): V1CaptureCheckpoint {
  return new V1CaptureCheckpoint({ execute: kvEval });
}

export function createV1CompletedCheckpoint(): V1CaptureCheckpoint {
  return new V1CaptureCheckpoint({ execute: kvEval }, 'completed');
}