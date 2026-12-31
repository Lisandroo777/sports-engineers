import { createHash } from 'node:crypto';
import { isValidSlateDate } from '../../dateModel';
import { withCachedOddsOnly } from '../../odds/client';
import { kvEval } from '../../storage/kv';
import { recordManualRunFailure } from '../manualRunDiagnostics';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from './v1ReceiptBlobAdapter';
import { readPermanentPurchasedResearch, savePermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { resolveV1RunReceipt } from './v1RunReceiptReference';
import { readV1HistoricalSingleGameReceipt, type V1SingleGamePlan } from './v1SingleGameReceipt';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const v1AcquisitionDateKey = (date: string) => `nba:prediction:v1:hosted-acquisition-date:${date}`;
const manifestKey = (runId: string) => `nba:prediction:v1:hosted-acquisition:${runId}`;
const scanScript = `-- nba-v1-acquisition-date-scan
if redis.call('EXISTS', KEYS[1]) == 0 then return {'0', {}} end
if redis.call('PTTL', KEYS[1]) ~= -1 then return redis.error_reply('V1_ACQUISITION_INDEX_EXPIRING') end
return redis.call('SSCAN', KEYS[1], ARGV[1], 'COUNT', 100)`;
const readScript = `-- nba-v1-acquisition-manifest-read
local value = redis.call('GET', KEYS[1])
if not value then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 then return redis.error_reply('V1_ACQUISITION_MANIFEST_EXPIRING') end
return value`;

async function recoverV1UnindexedAcquisitionsInternal(date: string, options: {
  execute?: typeof kvEval; archive?: V1ReceiptArchive;
} = {}) {
  if (typeof window !== 'undefined' || !isValidSlateDate(date)) throw new Error('V1_ACQUISITION_DATE_INVALID');
  const execute = options.execute ?? kvEval;
  const ids = new Set<string>();
  const cursors = new Set<string>();
  let cursor = '0';
  do {
    if (cursors.has(cursor)) throw new Error('V1_ACQUISITION_DATE_INDEX_INVALID');
    cursors.add(cursor);
    const page = await execute<unknown>(scanScript, [v1AcquisitionDateKey(date)], [cursor]);
    if (!Array.isArray(page) || page.length !== 2 || typeof page[0] !== 'string' || !/^\d+$/.test(page[0])
      || !Array.isArray(page[1]) || page[1].some(id => typeof id !== 'string' || !uuid.test(id))) {
      throw new Error('V1_ACQUISITION_DATE_INDEX_INVALID');
    }
    for (const id of page[1]) ids.add(id);
    cursor = page[0];
  } while (cursor !== '0');
  if (!ids.size) return { recovered: 0, pendingGames: [] as string[], failedGames: [] as string[] };

  const archive = options.archive ?? createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  const redis = { execute: (script: string, keys: string[], args: string[]) => execute(script, keys, args) };
  let recovered = 0;
  const pendingGames = new Set<string>();
  const failedGames = new Set<string>();
  for (const runId of [...ids].sort()) {
    if (await readPermanentPurchasedResearch(runId, execute)) continue;
    const raw = await execute<unknown>(readScript, [manifestKey(runId)], []);
    if (typeof raw !== 'string' || raw.length > 4096) throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
    const manifest: unknown = JSON.parse(raw);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
    const row = manifest as Record<string, unknown>;
    if (row.version !== 1 || row.runId !== runId || row.slateDate !== date || typeof row.gameId !== 'string'
      || !/^\d+$/.test(row.gameId) || typeof row.eventId !== 'string' || !/^[a-f0-9]{32}$/.test(row.eventId)
      || typeof row.planKey !== 'string' || !/^[a-f0-9]{64}$/.test(row.planKey)
      || typeof row.planHash !== 'string' || !/^[a-f0-9]{64}$/.test(row.planHash)
      || typeof row.preparedEvidenceKey !== 'string' || !/^[a-f0-9]{64}$/.test(row.preparedEvidenceKey)) {
      throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
    }
    try {
      const reference = await resolveV1RunReceipt(redis, archive, runId);
      if (!reference || reference.status !== 'SETTLED') { pendingGames.add(row.gameId); continue; }
      if (reference.planKey !== row.planKey || reference.cost == null) throw new Error('V1_ACQUISITION_REFERENCE_MISMATCH');
      const planBytes = await archive.read(reference.planKey);
      if (!(planBytes instanceof Uint8Array) || planBytes.length > 1_000_000 || hash(planBytes) !== reference.planKey) {
        throw new Error('V1_PLAN_ARCHIVE_INVALID');
      }
      const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
      if (plan.slateDate !== date || plan.planSha256 !== row.planHash || !Array.isArray(plan.games)
        || plan.games.length !== 1 || plan.games[0]?.gameId !== row.gameId || plan.games[0]?.eventId !== row.eventId) {
        throw new Error('V1_ACQUISITION_REFERENCE_MISMATCH');
      }
      const evidence = await archive.read(row.preparedEvidenceKey);
      if (!(evidence instanceof Uint8Array) || hash(evidence) !== row.preparedEvidenceKey) throw new Error('V1_PREPARED_EVIDENCE_INVALID');
      const receipt = await readV1HistoricalSingleGameReceipt(archive, reference.receiptKey, plan);
      await savePermanentPurchasedResearch({ version: 1, runId, gameId: row.gameId, eventId: row.eventId,
        acquisitionDate: date, planKey: reference.planKey, receiptKey: reference.receiptKey, cost: reference.cost,
        capturedAt: receipt.receipt.observedAt, publicEvidenceKey: row.preparedEvidenceKey, researchStatus: 'INCOMPLETE' }, execute);
      recovered++;
    } catch (error) {
      await recordManualRunFailure(runId, 'DISCOVERY', error);
      failedGames.add(row.gameId);
    }
  }
  return { recovered, pendingGames: [...pendingGames], failedGames: [...failedGames] };
}

export function recoverV1UnindexedAcquisitions(date: string, options: {
  execute?: typeof kvEval; archive?: V1ReceiptArchive;
} = {}) {
  return withCachedOddsOnly(() => recoverV1UnindexedAcquisitionsInternal(date, options));
}
