import { createHash } from 'node:crypto';
import { deflateSync, inflateSync } from 'node:zlib';
import { kvEval } from '../storage/kv';

export const PREFIX = 'nba:free-history:v1:';
export const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
export const HISTORY_CHUNK_BYTES = 250_000;
export const MAX_HISTORY_CHUNKS = 256;

export type HistoryHead = {
  revision: number;
  hash: string;
  nextDate: string;
  pendingDates: string[];
  lastSuccessAt: string | null;
};

export type HistoryLease = { owner: string; fence: number };
export type HistoryProgress = Pick<HistoryHead, 'nextDate' | 'pendingDates' | 'lastSuccessAt'>;
export type StoredRevision<T = unknown> = HistoryProgress & {
  schemaVersion: 1;
  revision: number;
  parent: string | null;
  payload: T;
  stateHash: string;
  createdAt: string;
};
export type LoadedHistory<T = unknown> = { head: HistoryHead; revision: StoredRevision<T> };

export interface HistoryRedis {
  execute<T = unknown>(script: string, keys: string[], args: Array<string | number>): Promise<T>;
}

type Manifest = {
  schemaVersion: 1;
  hash: string;
  compression: 'deflate-base64';
  chunkCount: number;
  encodedBytes: number;
  rawBytes: number;
};

const verifyLease = `
local lock = redis.call('GET', KEYS[1])
if not lock then return 'LEASE_LOST' end
local lease = cjson.decode(lock)
if lease.owner ~= ARGV[1] or lease.fence ~= tonumber(ARGV[2]) then return 'LEASE_LOST' end
`;

export const HISTORY_SCRIPTS = {
  acquire: `-- history:acquire:v1
if redis.call('GET', KEYS[1]) then return false end
local previous = tonumber(redis.call('GET', KEYS[2]) or '0')
if not previous or previous < 0 or previous >= 9007199254740991 then return redis.error_reply('INVALID_FENCE') end
local fence = redis.call('INCR', KEYS[2])
redis.call('SET', KEYS[1], cjson.encode({owner=ARGV[1], fence=fence}), 'PX', ARGV[2], 'NX')
return fence`,
  release: `-- history:release:v1
${verifyLease}
redis.call('DEL', KEYS[1])
return 'OK'`,
  read: `-- history:read:v1
local head = redis.call('GET', KEYS[1])
if not head then return false end
local decoded = cjson.decode(head)
if type(decoded.hash) ~= 'string' or #decoded.hash ~= 64 or string.find(decoded.hash, '[^0-9a-f]') then
  return redis.error_reply('INVALID_HEAD')
end
return {head, redis.call('GET', '${PREFIX}revision:' .. decoded.hash .. ':manifest')}`,
  chunks: `-- history:chunks:v1
local values = {}
for index, key in ipairs(KEYS) do values[index] = redis.call('GET', key) end
return values`,
  immutable: `-- history:immutable:v1
${verifyLease}
local previous = redis.call('GET', KEYS[2])
if previous and previous ~= ARGV[3] then return 'IMMUTABLE_CONFLICT' end
if not previous then redis.call('SET', KEYS[2], ARGV[3], 'NX') end
return 'OK'`,
  commit: `-- history:commit:v1
${verifyLease}
local current = redis.call('GET', KEYS[2])
local proposed = cjson.decode(ARGV[4])
if current then
  local head = cjson.decode(current)
  if head.hash ~= ARGV[3] then return 'PARENT_CONFLICT' end
  if proposed.revision ~= head.revision + 1 then return 'REVISION_CONFLICT' end
else
  if ARGV[3] ~= '' then return 'PARENT_CONFLICT' end
  if proposed.revision ~= 1 then return 'REVISION_CONFLICT' end
end
if redis.call('GET', KEYS[3]) ~= ARGV[5] then return 'MANIFEST_MISSING' end
redis.call('SET', KEYS[2], ARGV[4])
return 'OK'`,
} as const;

const hashPattern = /^[0-9a-f]{64}$/;
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const revisionKey = (hash: string) => `${PREFIX}revision:${hash}`;

function requireHash(value: unknown): asserts value is string {
  if (typeof value !== 'string' || !hashPattern.test(value)) throw new Error('INVALID_HASH');
}

function requireLease(lease: HistoryLease) {
  if (!lease || typeof lease.owner !== 'string' || !lease.owner.trim() || lease.owner.length > 512
    || !Number.isSafeInteger(lease.fence) || lease.fence < 1) throw new Error('INVALID_LEASE');
}

function requireProgress(value: HistoryProgress) {
  const isDate = (date: unknown) => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;
  if (!value || !isDate(value.nextDate) || !Array.isArray(value.pendingDates)
    || !value.pendingDates.every(isDate)
    || (value.lastSuccessAt !== null && (typeof value.lastSuccessAt !== 'string'
      || !Number.isFinite(Date.parse(value.lastSuccessAt))))) throw new Error('INVALID_PROGRESS');
}

function requireHead(head: HistoryHead) {
  if (!head || !Number.isSafeInteger(head.revision) || head.revision < 1) throw new Error('INVALID_HEAD');
  requireHash(head.hash);
  requireProgress(head);
}

function requireOk(result: string) {
  if (result !== 'OK') throw new Error(result || 'STORE_WRITE_FAILED');
}

export class HistoryUpdateStore<T = unknown> {
  constructor(private readonly redis: HistoryRedis) {}

  async acquire(owner: string, leaseMs = 300_000): Promise<HistoryLease | null> {
    if (typeof owner !== 'string' || !owner.trim() || owner.length > 512
      || !Number.isSafeInteger(leaseMs) || leaseMs < 1) throw new Error('INVALID_LEASE');
    const fence = await this.redis.execute<number | null | false>(HISTORY_SCRIPTS.acquire,
      [`${PREFIX}lock`, `${PREFIX}fence`], [owner, leaseMs]);
    if (fence === null || fence === false) return null;
    const lease = { owner, fence };
    requireLease(lease);
    return lease;
  }

  async release(lease: HistoryLease): Promise<boolean> {
    requireLease(lease);
    const result = await this.redis.execute<string>(HISTORY_SCRIPTS.release,
      [`${PREFIX}lock`], [lease.owner, lease.fence]);
    if (result === 'LEASE_LOST') return false;
    requireOk(result);
    return true;
  }

  async load(): Promise<LoadedHistory<T> | null> {
    const result = await this.redis.execute<[string, string | null | false] | null | false>(
      HISTORY_SCRIPTS.read, [`${PREFIX}head`], []);
    if (result === null || result === false) return null;
    const head = JSON.parse(result[0]) as HistoryHead;
    requireHead(head);
    if (!result[1]) throw new Error('MANIFEST_MISSING');
    const manifest = JSON.parse(result[1]) as Manifest;
    if (!manifest || manifest.schemaVersion !== 1 || manifest.hash !== head.hash
      || manifest.compression !== 'deflate-base64'
      || !Number.isSafeInteger(manifest.chunkCount) || manifest.chunkCount < 1 || manifest.chunkCount > MAX_HISTORY_CHUNKS
      || !Number.isSafeInteger(manifest.encodedBytes) || manifest.encodedBytes < 4
      || manifest.encodedBytes > HISTORY_CHUNK_BYTES * MAX_HISTORY_CHUNKS
      || Math.ceil(manifest.encodedBytes / HISTORY_CHUNK_BYTES) !== manifest.chunkCount
      || !Number.isSafeInteger(manifest.rawBytes) || manifest.rawBytes < 1 || manifest.rawBytes > MAX_HISTORY_BYTES) {
      throw new Error('INVALID_MANIFEST');
    }
    const keys = Array.from({ length: manifest.chunkCount }, (_, index) => `${revisionKey(head.hash)}:chunk:${index}`);
    const chunks = await this.redis.execute<Array<string | null | false>>(HISTORY_SCRIPTS.chunks, keys, []);
    if (!Array.isArray(chunks) || chunks.length !== manifest.chunkCount
      || chunks.some((chunk, index) => typeof chunk !== 'string'
        || chunk.length !== Math.min(HISTORY_CHUNK_BYTES, manifest.encodedBytes - index * HISTORY_CHUNK_BYTES))) {
      throw new Error('INVALID_CHUNKS');
    }
    const encoded = chunks.join('');
    const compressed = Buffer.from(encoded, 'base64');
    if (compressed.toString('base64') !== encoded) {
      throw new Error('INVALID_ENCODING');
    }
    const raw = inflateSync(compressed, { maxOutputLength: MAX_HISTORY_BYTES });
    if (raw.length !== manifest.rawBytes || digest(raw) !== head.hash) throw new Error('REVISION_HASH_MISMATCH');
    const revision = JSON.parse(raw.toString('utf8')) as StoredRevision<T>;
    if (!revision || revision.schemaVersion !== 1 || revision.revision !== head.revision
      || (revision.parent !== null && (typeof revision.parent !== 'string' || !hashPattern.test(revision.parent)))
      || (revision.revision === 1) !== (revision.parent === null)
      || typeof revision.createdAt !== 'string' || !Number.isFinite(Date.parse(revision.createdAt))
      || !Object.hasOwn(revision, 'payload')) throw new Error('INVALID_REVISION');
    requireHash(revision.stateHash);
    requireProgress(revision);
    if (digest(JSON.stringify(revision.payload)) !== revision.stateHash) throw new Error('STATE_HASH_MISMATCH');
    if (revision.nextDate !== head.nextDate || revision.lastSuccessAt !== head.lastSuccessAt
      || JSON.stringify(revision.pendingDates) !== JSON.stringify(head.pendingDates)) throw new Error('HEAD_MISMATCH');
    return { head, revision };
  }

  async bootstrap(lease: HistoryLease, initialPayload: T, nextDate: string): Promise<LoadedHistory<T>> {
    return this.commitHead(lease, null, initialPayload, { nextDate, pendingDates: [], lastSuccessAt: null });
  }

  async commitHead(lease: HistoryLease, expectedParent: HistoryHead | null, payload: T,
    progress: HistoryProgress): Promise<LoadedHistory<T>> {
    requireLease(lease);
    requireProgress(progress);
    if (expectedParent !== null) requireHead(expectedParent);
    const serializedPayload = JSON.stringify(payload);
    if (serializedPayload === undefined) throw new Error('INVALID_PAYLOAD');
    if (Buffer.byteLength(serializedPayload) > MAX_HISTORY_BYTES) throw new Error('STATE_TOO_LARGE');
    const revision: StoredRevision<T> = {
      schemaVersion: 1,
      revision: expectedParent === null ? 1 : expectedParent.revision + 1,
      parent: expectedParent?.hash ?? null,
      payload: JSON.parse(serializedPayload) as T,
      stateHash: digest(serializedPayload),
      createdAt: new Date().toISOString(),
      nextDate: progress.nextDate,
      pendingDates: [...progress.pendingDates],
      lastSuccessAt: progress.lastSuccessAt,
    };
    if (!Number.isSafeInteger(revision.revision)) throw new Error('INVALID_REVISION');
    const raw = Buffer.from(JSON.stringify(revision), 'utf8');
    if (raw.length > MAX_HISTORY_BYTES) throw new Error('STATE_TOO_LARGE');
    const hash = digest(raw);
    const encoded = deflateSync(raw).toString('base64');
    const chunkCount = Math.ceil(encoded.length / HISTORY_CHUNK_BYTES);
    if (chunkCount > MAX_HISTORY_CHUNKS) throw new Error('STATE_TOO_LARGE');
    const manifest: Manifest = { schemaVersion: 1, hash, compression: 'deflate-base64',
      chunkCount, encodedBytes: encoded.length, rawBytes: raw.length };
    for (let index = 0; index < chunkCount; index++) {
      await this.writeImmutable(lease, `${revisionKey(hash)}:chunk:${index}`,
        encoded.slice(index * HISTORY_CHUNK_BYTES, (index + 1) * HISTORY_CHUNK_BYTES));
    }
    const manifestJson = JSON.stringify(manifest);
    await this.writeImmutable(lease, `${revisionKey(hash)}:manifest`, manifestJson);
    const head: HistoryHead = { revision: revision.revision, hash, nextDate: revision.nextDate,
      pendingDates: [...revision.pendingDates], lastSuccessAt: revision.lastSuccessAt };
    requireOk(await this.redis.execute<string>(HISTORY_SCRIPTS.commit,
      [`${PREFIX}lock`, `${PREFIX}head`, `${revisionKey(hash)}:manifest`],
      [lease.owner, lease.fence, revision.parent ?? '', JSON.stringify(head), manifestJson]));
    return { head, revision };
  }

  private async writeImmutable(lease: HistoryLease, key: string, value: string): Promise<void> {
    requireOk(await this.redis.execute<string>(HISTORY_SCRIPTS.immutable,
      [`${PREFIX}lock`, key], [lease.owner, lease.fence, value]));
  }
}

export function createHistoryUpdateStore<T = unknown>(): HistoryUpdateStore<T> {
  return new HistoryUpdateStore<T>({ execute: kvEval });
}