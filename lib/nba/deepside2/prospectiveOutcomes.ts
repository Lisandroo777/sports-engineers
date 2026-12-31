import { createHash } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { previewStoragePrefix } from '../../storage/previewNamespace';
import type { NBAESPNResponseCapture } from '../client';
import { getNBAHistoricalValue, NBA_MARKET_LABELS, type NBAAnalyzableMarket } from '../market';
import { getNBASchedule } from '../schedule';
import { getNBAPlayerGameLogs } from '../stats';
import type { NBAGame, NBAGameLogEntry } from '../types';
import { createDeepside2PrivateBlobStore } from './privateArtifacts';
import {
  DEEPSIDE2_PROSPECTIVE_PENDING_KEY,
  DEEPSIDE2_PROSPECTIVE_RECORD_PREFIX,
  type Deepside2DiagnosticRecord,
} from './prospectiveResearch';

const SETTLED_INDEX = 'deepside2:{prospective-diagnostic}:statistical-results';
const OUTCOME_PREFIX = 'deepside2:{prospective-diagnostic}:statistical-result:';
const HASH = /^[a-f0-9]{64}$/;
export const DEEPSIDE2_OUTCOME_CLAIM_SCRIPT = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local ids = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', now, 'LIMIT', 0, 100)
for _, id in ipairs(ids) do redis.call('ZADD', KEYS[1], 'XX', now + 3600000, id) end
return ids
`;
const READ_SCRIPT = `
local values = {}
for i = 1, #KEYS do values[i] = redis.call('GET', KEYS[i]) or false end
return values
`;
export const DEEPSIDE2_OUTCOME_SAVE_SCRIPT = `
local original = redis.call('GET', KEYS[3])
if original ~= ARGV[1] then return redis.error_reply('DIAGNOSTIC_RECORD_CHANGED') end
local existing = redis.call('GET', KEYS[4])
if existing then
  local stored = cjson.decode(existing)
  local candidate = cjson.decode(ARGV[2])
  if stored.recordId ~= candidate.recordId or stored.value ~= candidate.value or stored.outcome ~= candidate.outcome then
    return redis.error_reply('DIAGNOSTIC_OUTCOME_CONFLICT')
  end
else
  redis.call('SET', KEYS[4], ARGV[2])
end
redis.call('ZADD', KEYS[2], 'NX', ARGV[3], ARGV[4])
redis.call('ZREM', KEYS[1], ARGV[4])
return existing and 0 or 1
`;

type RecordedDiagnostic = Deepside2DiagnosticRecord & Readonly<{ recordedAtEpochMs: number }>;
type CaptureReference = Readonly<{ url: string; sha256: string; capturedAt: string }>;
export type Deepside2StatisticalOutcome = Readonly<{
  schema: 'deepside2-statistical-outcome/1';
  recordId: string;
  outcome: 'WIN' | 'LOSS' | 'PUSH';
  value: number;
  conditionalProbability: number | null;
  brierScore: number | null;
  validationUse: 'DIAGNOSTIC_ONLY';
  sportsbookSettlement: 'UNVERIFIED';
  scoreboard: CaptureReference;
  playerGameLog: CaptureReference;
}>;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readRecord(serialized: unknown, id: string): RecordedDiagnostic {
  if (typeof serialized !== 'string') throw new Error('DEEPSIDE2_PROSPECTIVE_RECORD_MISSING');
  const value: unknown = JSON.parse(serialized);
  if (!isObject(value) || value.schema !== 'deepside2-prospective-research/1' || value.id !== id
    || value.status !== 'PENDING_STATISTICAL_OUTCOME' || value.validationUse !== 'DIAGNOSTIC_ONLY'
    || typeof value.gameId !== 'string' || !/^\d+$/.test(value.gameId)
    || typeof value.targetDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.targetDate)
    || !Number.isSafeInteger(value.playerId) || !Number.isSafeInteger(value.teamId)
    || typeof value.market !== 'string' || !Object.hasOwn(NBA_MARKET_LABELS, value.market)
    || typeof value.line !== 'number' || !Number.isFinite(value.line)
    || value.direction !== 'over' && value.direction !== 'under'
    || typeof value.recordedAtEpochMs !== 'number' || typeof value.observedAtEpochMs !== 'number'
    || typeof value.researchCapturedAtEpochMs !== 'number' || typeof value.expiresAtEpochMs !== 'number'
    || typeof value.tipoffEpochMs !== 'number'
    || ![value.recordedAtEpochMs, value.observedAtEpochMs, value.researchCapturedAtEpochMs,
      value.expiresAtEpochMs, value.tipoffEpochMs].every(Number.isFinite)
    || value.recordedAtEpochMs < value.observedAtEpochMs || value.recordedAtEpochMs < value.researchCapturedAtEpochMs
    || value.recordedAtEpochMs >= value.expiresAtEpochMs || value.recordedAtEpochMs >= value.tipoffEpochMs
    || typeof value.receiptHash !== 'string' || !HASH.test(value.receiptHash)
    || typeof value.computedHash !== 'string' || !HASH.test(value.computedHash)) {
    throw new Error('DEEPSIDE2_PROSPECTIVE_RECORD_INVALID');
  }
  if (!isObject(value.probabilities)
    || ![value.probabilities.over, value.probabilities.under, value.probabilities.push]
      .every(item => typeof item === 'number' && Number.isFinite(item) && item >= 0 && item <= 1)
    || Math.abs(Number(value.probabilities.over) + Number(value.probabilities.under)
      + Number(value.probabilities.push) - 1) > 1e-8) {
    throw new Error('DEEPSIDE2_PROSPECTIVE_PROBABILITY_INVALID');
  }
  return value as RecordedDiagnostic;
}

function finalGame(capture: NBAESPNResponseCapture, game: NBAGame): boolean {
  const raw: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(capture.body));
  if (!isObject(raw) || !Array.isArray(raw.events)) throw new Error('DEEPSIDE2_OUTCOME_SCOREBOARD_INVALID');
  const matches = raw.events.filter(event => isObject(event) && event.id === game.id);
  if (matches.length !== 1 || !isObject(matches[0])) return false;
  const event = matches[0];
  if (!Array.isArray(event.competitions) || event.competitions.length !== 1 || !isObject(event.competitions[0])) return false;
  const statuses = [event.status, event.competitions[0].status].filter(status => status !== undefined);
  return statuses.length > 0 && statuses.every(status => isObject(status) && isObject(status.type)
    && status.type.name === 'STATUS_FINAL' && status.type.state === 'post' && status.type.completed === true);
}

export function gradeDeepside2StatisticalOutcome(
  record: RecordedDiagnostic, game: NBAGame, final: boolean, logs: NBAGameLogEntry[],
): Readonly<{ value: number; outcome: 'WIN' | 'LOSS' | 'PUSH' }> | null {
  if (!final || !game.completed || game.id !== record.gameId
    || Date.parse(game.gameTime) !== record.tipoffEpochMs
    || ![game.homeTeam.id, game.awayTeam.id].includes(record.teamId)) return null;
  const matching = logs.filter(log => log.gameId === game.id);
  if (matching.length !== 1 || !(typeof matching[0].stats.minutes === 'number' && matching[0].stats.minutes > 0)) return null;
  const value = getNBAHistoricalValue(record.market as NBAAnalyzableMarket, matching[0].stats);
  if (value === null || !Number.isFinite(value) || value < 0) return null;
  return { value, outcome: value === record.line ? 'PUSH'
    : (value > record.line) === (record.direction === 'over') ? 'WIN' : 'LOSS' };
}

/** Collects source-backed statistical diagnostics, never bookmaker settlement or validation admission. */
export async function collectDeepside2ProspectiveOutcomes(signal: AbortSignal): Promise<number> {
  if (process.env.VERCEL_ENV !== 'preview' || !previewStoragePrefix()) {
    throw new Error('DEEPSIDE2_PROSPECTIVE_PREVIEW_REQUIRED');
  }
  signal.throwIfAborted();
  const claimed = await kvEval<unknown>(DEEPSIDE2_OUTCOME_CLAIM_SCRIPT, [DEEPSIDE2_PROSPECTIVE_PENDING_KEY], []);
  if (!Array.isArray(claimed) || claimed.some(id => typeof id !== 'string' || !HASH.test(id))) {
    throw new Error('DEEPSIDE2_PROSPECTIVE_INDEX_INVALID');
  }
  if (!claimed.length) return 0;
  const raw = await kvEval<unknown>(READ_SCRIPT,
    claimed.map(id => `${DEEPSIDE2_PROSPECTIVE_RECORD_PREFIX}${id}`), []);
  if (!Array.isArray(raw) || raw.length !== claimed.length) throw new Error('DEEPSIDE2_PROSPECTIVE_RECORD_INVALID');
  const records = raw.map((serialized, index) => ({ serialized, record: readRecord(serialized, claimed[index]) }));
  const artifacts = createDeepside2PrivateBlobStore();
  const schedules = new Map<string, { games: NBAGame[]; capture: NBAESPNResponseCapture; ref: CaptureReference }>();
  const logs = new Map<string, { entries: NBAGameLogEntry[]; ref: CaptureReference }>();
  let saved = 0;
  let unavailable = 0;
  const retain = async (capture: NBAESPNResponseCapture): Promise<CaptureReference> => {
    signal.throwIfAborted();
    if (capture.status < 200 || capture.status >= 300
      || createHash('sha256').update(capture.body).digest('hex') !== capture.sha256) {
      throw new Error('DEEPSIDE2_OUTCOME_SOURCE_INVALID');
    }
    if (await artifacts.put(capture.body, signal) !== capture.sha256) throw new Error('DEEPSIDE2_OUTCOME_SOURCE_INVALID');
    return { url: capture.url, sha256: capture.sha256, capturedAt: capture.completedAt };
  };
  for (const { serialized, record } of records) {
    signal.throwIfAborted();
    let schedule = schedules.get(record.targetDate);
    if (!schedule) {
      let capture: NBAESPNResponseCapture | undefined;
      const games = await getNBASchedule(record.targetDate, response => { capture = response; });
      if (!capture) throw new Error('DEEPSIDE2_OUTCOME_SCOREBOARD_MISSING');
      schedule = { games, capture, ref: await retain(capture) };
      schedules.set(record.targetDate, schedule);
    }
    const game = schedule.games.find(item => item.id === record.gameId);
    if (!game || !game.season) { unavailable++; continue; }
    if (!finalGame(schedule.capture, game)) continue;
    const logKey = `${record.playerId}:${game.season}`;
    let playerLogs = logs.get(logKey);
    if (!playerLogs) {
      let capture: NBAESPNResponseCapture | undefined;
      const entries = await getNBAPlayerGameLogs(record.playerId, game.season, {}, response => { capture = response; });
      if (!capture) throw new Error('DEEPSIDE2_OUTCOME_GAMELOG_MISSING');
      playerLogs = { entries, ref: await retain(capture) };
      logs.set(logKey, playerLogs);
    }
    const grade = gradeDeepside2StatisticalOutcome(record, game, true, playerLogs.entries);
    if (!grade) { unavailable++; continue; }
    const actionProbability = record.probabilities[record.direction];
    const conditionalProbability = grade.outcome !== 'PUSH' && record.probabilities.push < 1
      ? actionProbability / (1 - record.probabilities.push) : null;
    const brierScore = conditionalProbability === null ? null
      : (conditionalProbability - (grade.outcome === 'WIN' ? 1 : 0)) ** 2;
    const outcome: Deepside2StatisticalOutcome = {
      schema: 'deepside2-statistical-outcome/1', recordId: record.id, ...grade,
      conditionalProbability, brierScore,
      validationUse: 'DIAGNOSTIC_ONLY', sportsbookSettlement: 'UNVERIFIED',
      scoreboard: schedule.ref, playerGameLog: playerLogs.ref,
    };
    const response = await kvEval<unknown>(DEEPSIDE2_OUTCOME_SAVE_SCRIPT, [
      DEEPSIDE2_PROSPECTIVE_PENDING_KEY, SETTLED_INDEX,
      `${DEEPSIDE2_PROSPECTIVE_RECORD_PREFIX}${record.id}`, `${OUTCOME_PREFIX}${record.id}`,
    ], [String(serialized), JSON.stringify(outcome), record.tipoffEpochMs, record.id]);
    if (response !== 0 && response !== 1) throw new Error('DEEPSIDE2_OUTCOME_WRITE_FAILED');
    saved += response;
  }
  if (unavailable) console.warn('[deepside2-prospective] OUTCOME_EVIDENCE_INCOMPLETE', unavailable);
  return saved;
}
