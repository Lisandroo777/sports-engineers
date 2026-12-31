import { hasDurableKV } from '../../storage/kv';
import { gradeNBAActual, validateNBAProspectiveSnapshot } from './core';
import type { NBAProspectiveLedgerRepository, NBAProspectivePredictionRecord, NBAProspectivePredictionSnapshot,
  NBAProspectiveSettlementRevision } from './types';
import type { NBAStatisticalGradeRepository, NBAStatisticalGradeRevision } from './statisticalGrading';

const PREFIX = 'nba-v2-prospective:v1';
export const NBA_PROSPECTIVE_CAPTURE_SCRIPT = `
local existing = redis.call('GET', KEYS[1])
if existing then
  return cjson.encode({created=false,record=cjson.decode(redis.call('GET', ARGV[2] .. existing)),snapshotJson=redis.call('GET', ARGV[1] .. existing)})
end
local snapshot = cjson.decode(ARGV[3])
local record = {currentGrade='PENDING',currentActual=cjson.null,currentRevisionId=cjson.null}
redis.call('SET', KEYS[1], snapshot.predictionId)
redis.call('SET', ARGV[1] .. snapshot.predictionId, ARGV[3])
redis.call('SET', ARGV[2] .. snapshot.predictionId, cjson.encode(record))
redis.call('ZADD', KEYS[3], ARGV[4], snapshot.predictionId)
redis.call('SET', KEYS[2], snapshot.predictionId)
return cjson.encode({created=true,record=record,snapshotJson=ARGV[3]})
`;

const STATISTICAL_REVISION_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if current then
  local currentRecord = cjson.decode(current)
  if currentRecord.revision.sourceSignature == ARGV[1] then
    if currentRecord.revision.revisionId == ARGV[2] and currentRecord.revision.snapshotFingerprint == ARGV[3]
      and currentRecord.revision.grade == ARGV[4] and tostring(currentRecord.revision.actual) == ARGV[5]
      and currentRecord.evidence == ARGV[6] then return cjson.encode({created=false,status='UNCHANGED'}) end
    return redis.error_reply('statistical revision conflict')
  end
end
local ids = redis.call('ZRANGE', KEYS[2], 0, -1)
for _, id in ipairs(ids) do
  local raw = redis.call('GET', KEYS[3] .. id)
  if raw then
    local record = cjson.decode(raw)
    if record.revision.sourceSignature == ARGV[1] then
      if record.revision.revisionId == ARGV[2] and record.revision.snapshotFingerprint == ARGV[3]
        and record.revision.grade == ARGV[4] and tostring(record.revision.actual) == ARGV[5]
        and record.evidence == ARGV[6] then return cjson.encode({created=false,status='UNCHANGED'}) end
      return redis.error_reply('statistical revision conflict')
    end
  end
end
local record = cjson.decode(ARGV[7])
redis.call('SET', KEYS[1], ARGV[7])
redis.call('SET', KEYS[3] .. ARGV[2], ARGV[7])
redis.call('ZADD', KEYS[2], ARGV[8], ARGV[2])
return cjson.encode({created=true,status='CREATED'})
`;

const REVISION_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return redis.error_reply('prediction not found') end
local record = cjson.decode(raw)
local revision = cjson.decode(ARGV[2])
if revision.predictionId ~= ARGV[4] then return redis.error_reply('revision prediction mismatch') end
local existing = redis.call('GET', ARGV[1] .. 'revision:' .. revision.revisionId)
if existing then
  local stored = cjson.decode(existing)
  if record.currentRevisionId ~= revision.revisionId or stored.predictionId ~= revision.predictionId
    or stored.sourceSignature ~= revision.sourceSignature or stored.grade ~= revision.grade or stored.actual ~= revision.actual then
    return redis.error_reply('revision ID conflict')
  end
end
if record.currentRevisionId and record.currentRevisionId ~= cjson.null then
  local current = redis.call('GET', ARGV[1] .. 'revision:' .. record.currentRevisionId)
  if current then
    local prior = cjson.decode(current)
    if prior.predictionId ~= revision.predictionId then return redis.error_reply('current revision prediction mismatch') end
    if prior.sourceSignature == revision.sourceSignature and prior.grade == revision.grade and prior.actual == revision.actual then
      return cjson.encode({created=false,record=record})
    end
  end
end
if existing then return redis.error_reply('revision ID conflict') end
revision.supersedesRevisionId = record.currentRevisionId
redis.call('SET', ARGV[1] .. 'revision:' .. revision.revisionId, cjson.encode(revision))
redis.call('ZADD', ARGV[1] .. 'revisions:' .. revision.predictionId, ARGV[3], revision.revisionId)
record.currentGrade = revision.grade
record.currentActual = revision.actual == cjson.null and cjson.null or revision.actual
record.currentRevisionId = revision.revisionId
redis.call('SET', KEYS[1], cjson.encode(record))
return cjson.encode({created=true,record=record})
`;

function config() {
  const url = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.KV_REST_API_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  return url && token ? { url: url.replace(/\/$/, ''), token } : null;
}

async function command<T>(args: Array<string | number>): Promise<T> {
  if (process.env.VERCEL_ENV === 'preview') throw new Error('NBA prospective Redis adapter is disabled in Preview until namespace isolation is verified.');
  const target = config();
  if (!target || !hasDurableKV()) throw new Error('NBA prospective ledger requires shared durable Redis/KV.');
  const response = await fetch(target.url, { method: 'POST', headers: { authorization: `Bearer ${target.token}`, 'content-type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`NBA prospective ledger Redis request failed (${response.status}).`);
  const body = await response.json() as { result?: T; error?: string };
  if (body.error) throw new Error('NBA prospective ledger Redis command failed.');
  return body.result as T;
}

const key = (part: string) => `${PREFIX}:${part}`;
const snapshotKey = (id: string) => key(`snapshot:${id}`);
const recordKey = (id: string) => key(`record:${id}`);
const fingerprintKey = (fingerprint: string) => key(`dedupe:${fingerprint}`);
const lineageKey = (snapshot: NBAProspectivePredictionSnapshot) => key(`lineage:${snapshot.modelRevision ?? 'nba-v2-legacy-v1'}:${snapshot.gameId}:${snapshot.playerId}:${snapshot.market}:${snapshot.direction}`);

function recordFromEncoded(value: string | null): Omit<NBAProspectivePredictionRecord, 'snapshot'> | null {
  return value == null ? null : JSON.parse(value) as Omit<NBAProspectivePredictionRecord, 'snapshot'>;
}

function joinRecord(record: Omit<NBAProspectivePredictionRecord, 'snapshot'> | null, snapshot: NBAProspectivePredictionSnapshot | null): NBAProspectivePredictionRecord | null {
  return record && snapshot ? { ...record, snapshot } : null;
}

export const redisNBAStatisticalGradeRepository: NBAStatisticalGradeRepository = {
  async getSnapshot(predictionId) {
    return (await redisNBAProspectiveLedgerRepository.get(predictionId))?.snapshot ?? null;
  },
  async revisions(predictionId) {
    const ids = await command<string[]>(['ZRANGE', key(`statistical-revisions:${predictionId}`), 0, -1]);
    const values = await Promise.all((ids ?? []).map(id => command<string | null>(['GET', key(`statistical-revision:${predictionId}:${id}`)])));
    return values.filter((value): value is string => value != null)
      .map(value => (JSON.parse(value) as { revision: NBAStatisticalGradeRevision }).revision);
  },
  async appendIfCurrent(revision, evidence) {
    const snapshot = await redisNBAProspectiveLedgerRepository.get(revision.predictionId);
    if (!snapshot) throw new Error('Prediction not found.');
    validateNBAProspectiveSnapshot(snapshot.snapshot);
    if (snapshot.snapshot.contentFingerprint !== revision.snapshotFingerprint) throw new Error('Statistical snapshot mismatch.');
    const encoded = Buffer.from(evidence).toString('base64');
    const record = JSON.stringify({ revision, evidence: encoded });
    const actual = revision.actual == null ? 'null' : String(revision.actual);
    const result = JSON.parse(await command<string>(['EVAL', STATISTICAL_REVISION_SCRIPT, 3,
      key(`statistical-current:${revision.predictionId}`), key(`statistical-revisions:${revision.predictionId}`),
      key(`statistical-revision:${revision.predictionId}:`), revision.sourceSignature, revision.revisionId,
      revision.snapshotFingerprint, revision.grade, actual, encoded, record,
      Date.parse(revision.observedAt)])) as { created: boolean; status: 'CREATED' | 'UNCHANGED' };
    return result.status;
  },
};

export const redisNBAProspectiveLedgerRepository: NBAProspectiveLedgerRepository = {
  async capture(snapshot) {
    validateNBAProspectiveSnapshot(snapshot);
    const result = JSON.parse(await command<string>(['EVAL', NBA_PROSPECTIVE_CAPTURE_SCRIPT, 3, fingerprintKey(snapshot.dedupeFingerprint),
      lineageKey(snapshot), key('recent'), snapshotKey(''), recordKey(''), JSON.stringify(snapshot), Date.parse(snapshot.createdAt)])) as {
        created: boolean; record: Omit<NBAProspectivePredictionRecord, 'snapshot'>; snapshotJson: string;
      };
    const savedSnapshot = JSON.parse(result.snapshotJson) as NBAProspectivePredictionSnapshot;
    validateNBAProspectiveSnapshot(savedSnapshot);
    const record = joinRecord(result.record, savedSnapshot);
    if (!record) throw new Error('Atomic NBA prospective capture returned no record.');
    const readBack = await this.get(savedSnapshot.predictionId);
    if (!readBack) throw new Error('NBA prospective read-back missing; capture integrity unverified.');
    validateNBAProspectiveSnapshot(readBack.snapshot);
    return { created: result.created, record: readBack };
  },
  async get(predictionId) {
    const [record, snapshot] = await Promise.all([command<string | null>(['GET', recordKey(predictionId)]),
      command<string | null>(['GET', snapshotKey(predictionId)])]);
    return joinRecord(recordFromEncoded(record), snapshot == null ? null : JSON.parse(snapshot) as NBAProspectivePredictionSnapshot);
  },
  async list({ offset = 0, limit = 100 } = {}) {
    const ids = await command<string[]>(['ZREVRANGE', key('recent'), Math.max(0, offset), Math.max(0, offset) + Math.max(1, limit) - 1]);
    const records = await Promise.all((ids ?? []).map(id => this.get(id)));
    return records.filter((record): record is NBAProspectivePredictionRecord => record != null);
  },
  async appendRevision(revision: NBAProspectiveSettlementRevision) {
    const before = await this.get(revision.predictionId);
    if (!before) throw new Error('NBA prospective prediction not found.');
    validateNBAProspectiveSnapshot(before.snapshot);
    if (revision.sourceGameId !== before.snapshot.gameId || !/^[a-f0-9]{64}$/.test(revision.sourceSignature)
      || !Number.isFinite(Date.parse(revision.revisedAt)) || !revision.gradingVersion.trim()) {
      throw new Error('NBA prospective settlement revision provenance is invalid.');
    }
    if (revision.grade !== 'VOID' && revision.grade !== 'UNGRADABLE'
      && (revision.actual == null || revision.grade !== gradeNBAActual(revision.actual, before.snapshot.line, before.snapshot.direction))) {
      throw new Error('NBA prospective settlement grade does not match the saved line and actual.');
    }
    const result = JSON.parse(await command<string>(['EVAL', REVISION_SCRIPT, 1, recordKey(revision.predictionId), `${PREFIX}:`,
      JSON.stringify(revision), Date.parse(revision.revisedAt), revision.predictionId])) as {
        created: boolean; record: Omit<NBAProspectivePredictionRecord, 'snapshot'>;
      };
    const current = await this.get(revision.predictionId);
    if (!current) throw new Error('NBA prospective prediction disappeared during settlement.');
    return { created: result.created, record: current };
  },
  async revisions(predictionId) {
    const ids = await command<string[]>(['ZRANGE', key(`revisions:${predictionId}`), 0, -1]);
    const values = await Promise.all((ids ?? []).map(id => command<string | null>(['GET', key(`revision:${id}`)])));
    return values.filter((value): value is string => value != null).map(value => JSON.parse(value) as NBAProspectiveSettlementRevision);
  },
};