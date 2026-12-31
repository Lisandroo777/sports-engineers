import { createHash } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

const RUN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const HASH = /^[a-f0-9]{64}$/;
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');

const saveScript = `-- nba-v1-archived-batch:save
${v1RunLeaseGuardLua(2, 2, 3)}
local value = redis.call('GET', KEYS[1])
if value then
  if redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
  if value == ARGV[1] then return 'EXISTS' end
  return 'CONFLICT'
end
redis.call('SET', KEYS[1], ARGV[1])
if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('PTTL', KEYS[1]) ~= -1 then return 'READBACK_FAILED' end
return 'CREATED'`;
const readScript = `-- nba-v1-archived-batch:read
local value = redis.call('GET', KEYS[1])
if not value then return 'NOT_FOUND' end
if redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
return value`;

export type V1ArchivedBatchScope = Readonly<{
  runId: string; planKey: string; receiptKey: string; evidenceKey: string; player: string; modelVersion: string;
}>;

function batchKey(scope: V1ArchivedBatchScope): string {
  if (!RUN.test(scope.runId) || ![scope.planKey, scope.receiptKey, scope.evidenceKey].every(value => HASH.test(value))
    || !scope.player.trim() || scope.player.length > 200 || !/^[A-Za-z0-9._-]{1,80}$/.test(scope.modelVersion)) {
    throw new Error('V1_ARCHIVED_BATCH_SCOPE_INVALID');
  }
  return `nba:prediction:v1:archived-batch:run:${scope.runId}:${sha(JSON.stringify(scope))}`;
}

export class V1ArchivedBatchCheckpoint {
  constructor(private readonly archive: V1ReceiptArchive, private readonly execute: typeof kvEval = kvEval) {}

  async read(scope: V1ArchivedBatchScope): Promise<Uint8Array | null> {
    const stored = await this.execute<unknown>(readScript, [batchKey(scope)], []);
    if (stored === 'NOT_FOUND') return null;
    if (typeof stored !== 'string' || !HASH.test(stored)) throw new Error('V1_ARCHIVED_BATCH_INVALID');
    const bytes = await this.archive.read(stored);
    if (!(bytes instanceof Uint8Array) || sha(bytes) !== stored) throw new Error('V1_ARCHIVED_BATCH_INVALID');
    return bytes;
  }

  async save(scope: V1ArchivedBatchScope, bytes: Uint8Array, lease: V1RunLeaseOwnership): Promise<void> {
    const key = batchKey(scope);
    if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > 32 * 1024 * 1024) {
      throw new Error('V1_ARCHIVED_BATCH_INVALID');
    }
    const digest = sha(bytes);
    if (!await this.archive.save(digest, bytes)) throw new Error('V1_ARCHIVED_BATCH_ARCHIVE_FAILED');
    const saved = await this.archive.read(digest);
    if (!(saved instanceof Uint8Array) || sha(saved) !== digest) throw new Error('V1_ARCHIVED_BATCH_ARCHIVE_FAILED');
    const result = await this.execute<unknown>(saveScript, [key, v1RunLeaseKey(scope.runId)], [digest, lease.owner, lease.epoch]);
    if (result !== 'CREATED' && result !== 'EXISTS') throw new Error(`V1_ARCHIVED_BATCH_${String(result)}`);
  }
}