import { createHash } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { previewStoragePrefix } from '../../storage/previewNamespace';
import type { Deepside2LiveResearchResult } from './liveResearchPipeline';

export const DEEPSIDE2_PROSPECTIVE_PENDING_KEY = 'deepside2:{prospective-diagnostic}:pending';
export const DEEPSIDE2_PROSPECTIVE_RECORD_PREFIX = 'deepside2:{prospective-diagnostic}:record:';
const BATCH_SIZE = 50;
const HASH = /^[a-f0-9]{64}$/;

export const DEEPSIDE2_PROSPECTIVE_RECORD_SCRIPT = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local indexType = redis.call('TYPE', KEYS[1]).ok
if indexType ~= 'none' and indexType ~= 'zset' then
  return redis.error_reply('INVALID_PROSPECTIVE_INDEX')
end
local inserted = 0
local existing = 0
local expired = 0
for i = 1, #ARGV do
  local record = cjson.decode(ARGV[i])
  local previous = redis.call('GET', KEYS[i + 1])
  if previous then
    local stored = cjson.decode(previous)
    if stored.id ~= record.id then return redis.error_reply('INVALID_PROSPECTIVE_RECORD') end
    if stored.status == 'PENDING_STATISTICAL_OUTCOME' then
      redis.call('ZADD', KEYS[1], 'NX', stored.tipoffEpochMs, stored.id)
    end
    existing = existing + 1
  elseif now >= record.expiresAtEpochMs or now >= record.tipoffEpochMs
    or now < record.observedAtEpochMs or now < record.researchCapturedAtEpochMs then
    expired = expired + 1
  else
    record.recordedAtEpochMs = now
    redis.call('SET', KEYS[i + 1], cjson.encode(record))
    redis.call('ZADD', KEYS[1], record.tipoffEpochMs, record.id)
    inserted = inserted + 1
  end
end
return {inserted, existing, expired}
`;

export type Deepside2DiagnosticRecord = Readonly<{
  schema: 'deepside2-prospective-research/1';
  id: string;
  status: 'PENDING_STATISTICAL_OUTCOME';
  validationUse: 'DIAGNOSTIC_ONLY';
  targetDate: string;
  gameId: string;
  playerId: number;
  teamId: number;
  market: string;
  line: number;
  direction: 'over' | 'under';
  americanOdds: number;
  oppositeAmericanOdds: number;
  sportsbook: string;
  sportsbookKey: string;
  quoteTimestamp: string;
  receiptHash: string;
  probabilities: { over: number; under: number; push: number };
  expectedValuePercent: number;
  modelBinding: NonNullable<Deepside2LiveResearchResult['games'][number]['playerMarkets'][number]['markets'][number]['modelBinding']>;
  jobId: string;
  computedHash: string;
  expiresAtEpochMs: number;
  tipoffEpochMs: number;
  observedAtEpochMs: number;
  researchCapturedAtEpochMs: number;
}>;

export function deepside2ProspectiveDiagnostics(
  result: Deepside2LiveResearchResult, jobId: string, computedHash: string,
): Deepside2DiagnosticRecord[] {
  if (!HASH.test(jobId) || !HASH.test(computedHash)) throw new Error('DEEPSIDE2_PROSPECTIVE_BINDING_INVALID');
  const records = new Map<string, Deepside2DiagnosticRecord>();
  const capturedAt = Date.parse(result.capturedAt);
  if (!Number.isFinite(capturedAt)) throw new Error('DEEPSIDE2_PROSPECTIVE_CAPTURE_INVALID');
  for (const game of result.games) for (const player of game.playerMarkets) for (const market of player.markets) {
    for (const price of market.pricedResearch ?? []) {
      if (!price.probabilities || price.expectedValuePercent === null || !price.sportsbookKey
        || price.oppositeAmericanOdds == null) continue;
      const tipoff = Date.parse(game.tipoff);
      const expiresAt = Date.parse(price.expiresAt);
      const observedAt = Date.parse(price.observedAt);
      if (![tipoff, expiresAt, observedAt].every(Number.isFinite)
        || !Number.isInteger(price.oppositeAmericanOdds)
        || price.oppositeAmericanOdds > -100 && price.oppositeAmericanOdds < 100) {
        throw new Error('DEEPSIDE2_PROSPECTIVE_QUOTE_INVALID');
      }
      const identity = JSON.stringify([game.gameId, player.playerId, market.market, price.line,
        price.direction, price.sportsbookKey, price.modelBinding.revision, price.modelBinding.sourceHash,
        price.modelBinding.runtimeHash]);
      const id = createHash('sha256').update(identity).digest('hex');
      if (records.has(id)) continue;
      records.set(id, {
        schema: 'deepside2-prospective-research/1', id, status: 'PENDING_STATISTICAL_OUTCOME',
        validationUse: 'DIAGNOSTIC_ONLY', targetDate: result.targetDate, gameId: game.gameId,
        playerId: player.playerId, teamId: player.teamId, market: market.market, line: price.line,
        direction: price.direction, americanOdds: price.americanOdds, oppositeAmericanOdds: price.oppositeAmericanOdds,
        sportsbook: price.sportsbook, sportsbookKey: price.sportsbookKey, quoteTimestamp: price.quoteTimestamp,
        receiptHash: price.receiptHash, probabilities: price.probabilities,
        expectedValuePercent: price.expectedValuePercent, modelBinding: price.modelBinding,
        jobId, computedHash, expiresAtEpochMs: expiresAt, tipoffEpochMs: tipoff,
        observedAtEpochMs: observedAt, researchCapturedAtEpochMs: capturedAt,
      });
    }
  }
  return [...records.values()];
}

export async function recordDeepside2ProspectiveDiagnostics(
  result: Deepside2LiveResearchResult, jobId: string, computedHash: string, signal: AbortSignal,
): Promise<void> {
  if (process.env.VERCEL_ENV !== 'preview' || !previewStoragePrefix()) {
    throw new Error('DEEPSIDE2_PROSPECTIVE_PREVIEW_REQUIRED');
  }
  const records = deepside2ProspectiveDiagnostics(result, jobId, computedHash);
  for (let offset = 0; offset < records.length; offset += BATCH_SIZE) {
    signal.throwIfAborted();
    const batch = records.slice(offset, offset + BATCH_SIZE);
    const response = await kvEval<unknown>(DEEPSIDE2_PROSPECTIVE_RECORD_SCRIPT,
      [DEEPSIDE2_PROSPECTIVE_PENDING_KEY, ...batch.map(record => `${DEEPSIDE2_PROSPECTIVE_RECORD_PREFIX}${record.id}`)],
      batch.map(record => JSON.stringify(record)));
    if (!Array.isArray(response) || response.length !== 3
      || response.some(value => !Number.isSafeInteger(value) || value < 0)
      || response.reduce((sum, value) => sum + value, 0) !== batch.length) {
      throw new Error('DEEPSIDE2_PROSPECTIVE_RECORD_FAILED');
    }
  }
}
