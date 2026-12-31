import { kvEval } from '../../storage/kv';
import { createHash } from 'node:crypto';
import { isValidSlateDate } from '../../dateModel';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import { purchasedResearchIndexHash, validatePurchasedResearchIndex, permanentPurchasedRunKey,
  permanentPurchasedGameKey, permanentPurchasedEventKey, permanentPurchasedDateKey,
  type PurchasedResearchIndex } from './purchasedResearchIndex';

const saveScript = `-- nba-permanent-purchased-research-save
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'EXISTS' end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('SADD', KEYS[2], ARGV[2])
redis.call('SADD', KEYS[3], ARGV[2])
redis.call('SADD', KEYS[4], ARGV[2])
return 'CREATED'`;

const readScript = `-- nba-permanent-purchased-research-read
return redis.call('GET', KEYS[1])`;

const dateScanScript = `-- nba-permanent-purchased-research-date-scan
return redis.call('SSCAN', KEYS[1], ARGV[1], 'COUNT', 100)`;

const attachEvidenceScript = `-- nba-permanent-purchased-research-attach-evidence
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[2])
return 'UPDATED'`;

const publishScript = `-- nba-permanent-purchased-research-publish
local time = redis.call('TIME')
local deadline = tonumber(ARGV[3])
if not deadline or tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000) > deadline then return 'STALE' end
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[2])
return 'UPDATED'`;

export async function markPermanentPurchasedPublished(runId: string, publication: {
  runId: string; slateDate: string; synthetic?: boolean; manifestHash: string; candidateHash: string;
  pregameCutoffMs: number; game: { gameId: string; eventId: string };
}, execute: typeof kvEval = kvEval): Promise<PurchasedResearchIndex> {
  if (publication.runId !== runId || publication.synthetic !== false
    || !/^[a-f0-9]{64}$/.test(publication.manifestHash) || !/^[a-f0-9]{64}$/.test(publication.candidateHash)
    || !Number.isSafeInteger(publication.pregameCutoffMs) || Date.now() > publication.pregameCutoffMs) {
    throw new Error('PURCHASED_PUBLICATION_INVALID');
  }
  const saved = await readPermanentPurchasedResearch(runId, execute);
  if (!saved || saved.acquisitionDate !== publication.slateDate || saved.gameId !== publication.game.gameId
    || saved.eventId !== publication.game.eventId || !saved.publicEvidenceKey) throw new Error('PURCHASED_PUBLICATION_INVALID');
  if (saved.researchStatus === 'PUBLISHED') return saved;
  const updated = { ...saved, researchStatus: 'PUBLISHED' as const };
  const result = await execute(publishScript, [permanentPurchasedRunKey(runId)],
    [JSON.stringify(saved), JSON.stringify(updated), publication.pregameCutoffMs]);
  if (result === 'STALE') throw new Error('PURCHASED_PUBLICATION_INVALID');
  if (result !== 'UPDATED' && result !== 'CONFLICT') throw new Error('PURCHASED_PUBLICATION_CONFLICT');
  const confirmed = await readPermanentPurchasedResearch(runId, execute);
  if (!confirmed || JSON.stringify(confirmed) !== JSON.stringify(updated)) {
    throw new Error(result === 'CONFLICT' ? 'PURCHASED_PUBLICATION_CONFLICT' : 'PURCHASED_PUBLICATION_READBACK_FAILED');
  }
  return confirmed;
}

export async function attachPermanentPurchasedEvidence(runId: string, evidenceKey: string, archive: V1ReceiptArchive,
  execute: typeof kvEval = kvEval): Promise<PurchasedResearchIndex> {
  if (!/^[a-f0-9]{64}$/.test(evidenceKey)) throw new Error('PURCHASED_EVIDENCE_INVALID');
  const bytes = await archive.read(evidenceKey);
  if (!(bytes instanceof Uint8Array) || createHash('sha256').update(bytes).digest('hex') !== evidenceKey) {
    throw new Error('PURCHASED_EVIDENCE_INVALID');
  }
  const saved = await readPermanentPurchasedResearch(runId, execute);
  if (!saved) throw new Error('PURCHASED_RESEARCH_INDEX_INVALID');
  if (saved.publicEvidenceKey === evidenceKey) return saved;
  if (saved.publicEvidenceKey !== null) throw new Error('PURCHASED_EVIDENCE_CONFLICT');
  const updated = { ...saved, publicEvidenceKey: evidenceKey };
  const result = await execute(attachEvidenceScript, [permanentPurchasedRunKey(runId)], [JSON.stringify(saved), JSON.stringify(updated)]);
  if (result !== 'UPDATED') throw new Error('PURCHASED_EVIDENCE_CONFLICT');
  const confirmed = await readPermanentPurchasedResearch(runId, execute);
  if (!confirmed || JSON.stringify(confirmed) !== JSON.stringify(updated)) throw new Error('PURCHASED_EVIDENCE_READBACK_FAILED');
  return confirmed;
}

export async function savePermanentPurchasedResearch(index: PurchasedResearchIndex,
  execute: typeof kvEval = kvEval): Promise<PurchasedResearchIndex> {
  if (!validatePurchasedResearchIndex(index)) throw new Error('PURCHASED_RESEARCH_INDEX_INVALID');
  const payload = JSON.stringify(index);
  const hash = purchasedResearchIndexHash(index);
  if (hash.length !== 64) throw new Error('PURCHASED_RESEARCH_INDEX_INVALID');
  const result = await execute(saveScript,
    [permanentPurchasedRunKey(index.runId), permanentPurchasedGameKey(index.gameId),
      permanentPurchasedEventKey(index.eventId), permanentPurchasedDateKey(index.acquisitionDate)],
    [payload, index.runId]);
  if (result !== 'CREATED' && result !== 'EXISTS') throw new Error('PURCHASED_RESEARCH_INDEX_SAVE_FAILED');
  const saved = await readPermanentPurchasedResearch(index.runId, execute);
  if (!saved) throw new Error('PURCHASED_RESEARCH_INDEX_SAVE_FAILED');
  if (saved.gameId !== index.gameId || saved.eventId !== index.eventId || saved.acquisitionDate !== index.acquisitionDate
    || saved.planKey !== index.planKey || saved.receiptKey !== index.receiptKey || saved.cost !== index.cost) {
    throw new Error('PURCHASED_RESEARCH_INDEX_CONFLICT');
  }
  return saved;
}

export async function readPermanentPurchasedResearch(runId: string,
  execute: typeof kvEval = kvEval): Promise<PurchasedResearchIndex | null> {
  const raw = await execute(readScript, [permanentPurchasedRunKey(runId)], []);
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!validatePurchasedResearchIndex(value) || value.runId !== runId) throw new Error('PURCHASED_RESEARCH_INDEX_INVALID');
    return value;
  } catch (error) {
    if (error instanceof Error && error.message === 'PURCHASED_RESEARCH_INDEX_INVALID') throw error;
    throw new Error('PURCHASED_RESEARCH_INDEX_INVALID');
  }
}

export async function listPermanentPurchasedResearchByDate(date: string,
  execute: typeof kvEval = kvEval): Promise<PurchasedResearchIndex[]> {
  if (!isValidSlateDate(date)) throw new Error('PURCHASED_RESEARCH_DATE_INVALID');
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor = '0';
  do {
    if (cursors.has(cursor)) throw new Error('PURCHASED_RESEARCH_DATE_INDEX_INVALID');
    cursors.add(cursor);
    const result = await execute(dateScanScript, [permanentPurchasedDateKey(date)], [cursor]);
    if (!Array.isArray(result) || result.length !== 2 || typeof result[0] !== 'string'
      || !/^\d+$/.test(result[0]) || !Array.isArray(result[1])
      || result[1].some((id: unknown) => typeof id !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id))) {
      throw new Error('PURCHASED_RESEARCH_DATE_INDEX_INVALID');
    }
    for (const id of result[1]) ids.add(id);
    cursor = result[0];
  } while (cursor !== '0');
  const entries = await Promise.all([...ids].sort().map(id => readPermanentPurchasedResearch(id, execute)));
  if (entries.some(entry => !entry || entry.acquisitionDate !== date)) {
    throw new Error('PURCHASED_RESEARCH_DATE_INDEX_INVALID');
  }
  return entries.filter((entry): entry is PurchasedResearchIndex => entry !== null);
}
