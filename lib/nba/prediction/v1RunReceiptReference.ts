import { createHash } from 'node:crypto';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import type { V1DispatchClaimRedis } from './v1AcquisitionDispatchClaim';

export const V1_RUN_REFERENCE_LIMITATIONS = 'Storage only, not authorization: trusted callers must independently authenticate the approved run UUID, plan hash, event and exact sanitized path, and ensure the archive contains authentic captures. The trusted, read-only settlement verifier must independently confirm the actual authoritative ledger settlement for the exact run, receipt and cost; a caller assertion is not evidence. Redis must be durable, non-evicting, access-controlled and protected from deletion, expiry and external writes; the archive must be immutable and access-controlled. Do not expose this API to untrusted callers or wire it to live dispatch until authorization and ledger integration are implemented.';

export type V1ApprovedRunReference = Readonly<{ runId: string; planKey: string; planHash: string; eventId: string; requestPath: string }>;
type Pending = { version: 1; runId: string; planKey: string; planHash: string; eventId: string; pathHash: string; status: 'PENDING' };
type Captured = Omit<Pending, 'status'> & { status: 'CAPTURED'; receiptKey: string; httpStatus: number; cost: number | null };
type Settled = Omit<Captured, 'status' | 'cost'> & { status: 'SETTLED'; cost: number };
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const keyFor = (runId: string) => `nba:prediction:v1:run-receipt:${runId}`;
const candidateKeyFor = (runId: string) => `nba:prediction:v1:run-receipt-candidate:${runId}`;
const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validRunId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

const createScript = `-- nba-v1-run-receipt-create
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
if not redis.call('SET', KEYS[1], ARGV[1], 'NX') then return 'CONFLICT' end
return 'CREATED'`;

const transitionScript = `-- nba-v1-run-receipt-cas
local current = redis.call('GET', KEYS[1])
if not current or redis.call('PTTL', KEYS[1]) ~= -1 or current ~= ARGV[1] then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[2])
return 'UPDATED'`;

const readScript = `-- nba-v1-run-receipt-read
local current = redis.call('GET', KEYS[1])
if not current then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 then return redis.error_reply('V1_RUN_REFERENCE_EXPIRING') end
return current`;

const candidateScript = `-- nba-v1-run-receipt-candidate
if redis.call('GET', KEYS[1]) ~= ARGV[1] or redis.call('PTTL', KEYS[1]) ~= -1 then return 'CONFLICT' end
local current = redis.call('GET', KEYS[2])
if current then
  if current == ARGV[2] and redis.call('PTTL', KEYS[2]) == -1 then return 'EXISTING' end
  return 'CONFLICT'
end
if not redis.call('SET', KEYS[2], ARGV[2], 'NX') then return 'CONFLICT' end
return 'CREATED'`;

async function pendingRecord(archive: V1ReceiptArchive, approved: V1ApprovedRunReference): Promise<Pending> {
  if (typeof window !== 'undefined') throw new Error('V1_SERVER_ONLY');
  if (!approved || !validRunId(approved.runId) || !validHash(approved.planKey) || !validHash(approved.planHash)
    || !/^[a-f0-9]{32}$/.test(approved.eventId) || typeof approved.requestPath !== 'string' || approved.requestPath.length > 4096) throw new Error('V1_RUN_REFERENCE_INVALID');
  const prefix = `/v4/sports/basketball_nba/events/${approved.eventId}/odds?`;
  if (!approved.requestPath.startsWith(prefix)) throw new Error('V1_RUN_REFERENCE_INVALID');
  const query = approved.requestPath.slice(prefix.length);
  const params = new URLSearchParams(query);
  if (params.toString() !== query || [...params.keys()].sort().join(',') !== 'markets,oddsFormat,regions'
    || [...params.values()].some(value => !/^[a-zA-Z0-9_,.-]+$/.test(value))) throw new Error('V1_RUN_REFERENCE_INVALID');
  const bytes = await archive.read(approved.planKey);
  if (!(bytes instanceof Uint8Array) || bytes.length > 1_000_000 || hash(bytes) !== approved.planKey) throw new Error('V1_RUN_PLAN_INVALID');
  let plan: Record<string, unknown>;
  try { plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('V1_RUN_PLAN_INVALID'); }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw new Error('V1_RUN_PLAN_INVALID');
  const { planSha256, ...unsigned } = plan;
  if (planSha256 !== approved.planHash || hash(JSON.stringify(unsigned)) !== approved.planHash
    || !Array.isArray(plan.games) || plan.games.length !== 1 || plan.games[0]?.eventId !== approved.eventId
    || !Array.isArray(plan.markets) || !plan.markets.length || new Set(plan.markets).size !== plan.markets.length
    || plan.markets.some(market => typeof market !== 'string' || !/^[a-zA-Z0-9_]+$/.test(market))
    || params.get('markets') !== plan.markets.join(',') || params.get('regions') !== 'us,us2'
    || params.get('oddsFormat') !== 'american') throw new Error('V1_RUN_PLAN_INVALID');
  const record: Pending = { version: 1, runId: approved.runId, planKey: approved.planKey, planHash: approved.planHash,
    eventId: approved.eventId, pathHash: hash(approved.requestPath), status: 'PENDING' };
  return record;
}

export async function beginV1RunReceipt(redis: V1DispatchClaimRedis, archive: V1ReceiptArchive, approved: V1ApprovedRunReference): Promise<void> {
  approved = Object.freeze({ ...approved });
  const record = await pendingRecord(archive, approved);
  const result = await redis.execute(createScript, [keyFor(approved.runId)], [JSON.stringify(record)]);
  if (result !== 'CREATED') throw new Error(result === 'CONFLICT' ? 'V1_RUN_REFERENCE_CONFLICT' : 'V1_RUN_REFERENCE_UNCERTAIN');
}

export async function recordV1RunReceiptCandidate(redis: V1DispatchClaimRedis, archive: V1ReceiptArchive,
  approved: V1ApprovedRunReference, receiptKey: string): Promise<void> {
  approved = Object.freeze({ ...approved });
  if (!validHash(receiptKey)) throw new Error('V1_RUN_RECEIPT_INVALID');
  const pending = await pendingRecord(archive, approved);
  const result = await redis.execute(candidateScript, [keyFor(approved.runId), candidateKeyFor(approved.runId)],
    [JSON.stringify(pending), receiptKey]);
  if (result !== 'CREATED' && result !== 'EXISTING') throw new Error(result === 'CONFLICT' ? 'V1_RUN_REFERENCE_CONFLICT' : 'V1_RUN_REFERENCE_UNCERTAIN');
}

export async function readV1RunReceiptCandidate(redis: V1DispatchClaimRedis, runId: string): Promise<string | null> {
  if (typeof window !== 'undefined') throw new Error('V1_SERVER_ONLY');
  if (!validRunId(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  const raw = await redis.execute(readScript, [candidateKeyFor(runId)], []);
  if (raw === null || raw === false) return null;
  if (!validHash(raw)) throw new Error('V1_RUN_RECEIPT_INVALID');
  return raw;
}

export function createV1DiscoverableReceiptArchive(redis: V1DispatchClaimRedis, archive: V1ReceiptArchive,
  approved: V1ApprovedRunReference): V1ReceiptArchive {
  const identity = Object.freeze({ ...approved });
  return {
    async save(key, bytes) {
      const snapshot = Uint8Array.from(bytes);
      if (!validHash(key) || hash(snapshot) !== key) throw new Error('V1_RUN_RECEIPT_INVALID');
      await recordV1RunReceiptCandidate(redis, archive, identity, key);
      return archive.save(key, snapshot);
    },
    async read(key) { return archive.read(key); },
  };
}

async function capturedRecord(archive: V1ReceiptArchive, approved: V1ApprovedRunReference, receiptKey: string): Promise<Captured> {
  const pending = await pendingRecord(archive, approved);
  if (!validHash(receiptKey)) throw new Error('V1_RUN_RECEIPT_INVALID');
  const bytes = await archive.read(receiptKey);
  if (!(bytes instanceof Uint8Array) || bytes.length > 2_100_000 || hash(bytes) !== receiptKey) throw new Error('V1_RUN_RECEIPT_INVALID');
  let envelope: Record<string, unknown>;
  try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('V1_RUN_RECEIPT_INVALID'); }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || envelope.version !== 1
    || envelope.eventId !== approved.eventId || envelope.planHash !== approved.planHash || envelope.requestPath !== approved.requestPath
    || !Number.isInteger(envelope.httpStatus) || (envelope.httpStatus as number) < 100 || (envelope.httpStatus as number) > 599
    || typeof envelope.bodyBase64 !== 'string' || !validHash(envelope.bodySha256)
    || typeof envelope.requestStartedAt !== 'string' || typeof envelope.bodyCompletedAt !== 'string'
    || !Number.isFinite(Date.parse(envelope.requestStartedAt)) || !Number.isFinite(Date.parse(envelope.bodyCompletedAt))
    || Date.parse(envelope.requestStartedAt) > Date.parse(envelope.bodyCompletedAt)
    || !envelope.costHeaders || typeof envelope.costHeaders !== 'object' || Array.isArray(envelope.costHeaders)
    || !Array.isArray(envelope.invalidCostHeaders)
    || envelope.invalidCostHeaders.some(value => !['x-requests-last', 'x-requests-used', 'x-requests-remaining'].includes(value))) throw new Error('V1_RUN_RECEIPT_INVALID');
  const body = Buffer.from(envelope.bodyBase64, 'base64');
  if (body.length > 1_500_000 || body.toString('base64') !== envelope.bodyBase64 || hash(body) !== envelope.bodySha256) throw new Error('V1_RUN_RECEIPT_INVALID');
  const headers = envelope.costHeaders as Record<string, unknown>;
  if (Object.entries(headers).some(([name, value]) => !['x-requests-last', 'x-requests-used', 'x-requests-remaining'].includes(name)
    || typeof value !== 'string' || !/^(0|[1-9][0-9]{0,15})$/.test(value))) throw new Error('V1_RUN_RECEIPT_INVALID');
  const last = headers['x-requests-last'];
  const cost = typeof last === 'string' && Number.isSafeInteger(Number(last)) && envelope.invalidCostHeaders.length === 0 ? Number(last) : null;
  const { status: _status, ...identity } = pending;
  void _status;
  return { ...identity, status: 'CAPTURED', receiptKey, httpStatus: envelope.httpStatus as number, cost };
}

async function transition(redis: V1DispatchClaimRedis, runId: string, from: Pending | Captured, to: Captured | Settled): Promise<void> {
  const result = await redis.execute(transitionScript, [keyFor(runId)], [JSON.stringify(from), JSON.stringify(to)]);
  if (result !== 'UPDATED') throw new Error(result === 'CONFLICT' ? 'V1_RUN_REFERENCE_CONFLICT' : 'V1_RUN_REFERENCE_UNCERTAIN');
}

export async function captureV1RunReference(redis: V1DispatchClaimRedis, archive: V1ReceiptArchive,
  approved: V1ApprovedRunReference, receiptKey: string): Promise<void> {
  approved = Object.freeze({ ...approved });
  const captured = await capturedRecord(archive, approved, receiptKey);
  const { status: _status, receiptKey: _receiptKey, httpStatus: _httpStatus, cost: _cost, ...identity } = captured;
  void _status; void _receiptKey; void _httpStatus; void _cost;
  await transition(redis, approved.runId, { ...identity, status: 'PENDING' }, captured);
}

export async function settleV1RunReference(redis: V1DispatchClaimRedis, archive: V1ReceiptArchive,
  approved: V1ApprovedRunReference, receiptKey: string,
  verifySettlement: (binding: Readonly<{ runId: string; planHash: string; eventId: string; receiptKey: string; cost: number }>) => Promise<boolean>): Promise<void> {
  approved = Object.freeze({ ...approved });
  const captured = await capturedRecord(archive, approved, receiptKey);
  if (captured.cost === null || typeof verifySettlement !== 'function') throw new Error('V1_RUN_SETTLEMENT_UNVERIFIED');
  const cost = captured.cost;
  const current = await redis.execute(readScript, [keyFor(approved.runId)], []);
  if (current !== JSON.stringify(captured)) throw new Error('V1_RUN_REFERENCE_CONFLICT');
  if (await verifySettlement(Object.freeze({ runId: approved.runId, planHash: approved.planHash, eventId: approved.eventId, receiptKey, cost })) !== true) {
    throw new Error('V1_RUN_SETTLEMENT_UNVERIFIED');
  }
  await transition(redis, approved.runId, captured, { ...captured, status: 'SETTLED', cost });
}

export async function resolveV1RunReceipt(redis: V1DispatchClaimRedis, archive: V1ReceiptArchive, runId: string): Promise<Readonly<{
  planKey: string; receiptKey: string; status: 'CAPTURED' | 'SETTLED'; cost: number | null;
}> | null> {
  if (typeof window !== 'undefined') throw new Error('V1_SERVER_ONLY');
  if (!validRunId(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  const raw = await redis.execute(readScript, [keyFor(runId)], []);
  if (raw === null || raw === false) return null;
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('V1_RUN_REFERENCE_INVALID');
  let record: Record<string, unknown>;
  try { record = JSON.parse(raw); } catch { throw new Error('V1_RUN_REFERENCE_INVALID'); }
  if (!record || typeof record !== 'object' || Array.isArray(record) || record.runId !== runId) throw new Error('V1_RUN_REFERENCE_INVALID');
  if (record.status === 'PENDING') return null;
  if ((record.status !== 'CAPTURED' && record.status !== 'SETTLED') || !validHash(record.planKey)
    || !validHash(record.planHash) || typeof record.eventId !== 'string' || !validHash(record.receiptKey)) throw new Error('V1_RUN_REFERENCE_INVALID');
  const bytes = await archive.read(record.receiptKey);
  if (!(bytes instanceof Uint8Array) || bytes.length > 2_100_000 || hash(bytes) !== record.receiptKey) throw new Error('V1_RUN_RECEIPT_INVALID');
  let envelope: Record<string, unknown>;
  try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('V1_RUN_RECEIPT_INVALID'); }
  if (!envelope || typeof envelope.requestPath !== 'string') throw new Error('V1_RUN_RECEIPT_INVALID');
  const approved = { runId, planKey: record.planKey, planHash: record.planHash, eventId: record.eventId, requestPath: envelope.requestPath };
  const captured = await capturedRecord(archive, approved, record.receiptKey);
  const expected = record.status === 'SETTLED' && captured.cost !== null ? { ...captured, status: 'SETTLED' } : captured;
  if (JSON.stringify(expected) !== raw) throw new Error('V1_RUN_REFERENCE_INVALID');
  return Object.freeze({ planKey: captured.planKey, receiptKey: captured.receiptKey, status: record.status, cost: captured.cost });
}