import { randomUUID } from 'node:crypto';
import { kvEval } from '../storage/kv';
import { NBA_FULL_SLATE_MARKETS, NBA_PRIORITY_ACQUISITION_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS } from './fullSlateScope';

export const preparationProbeIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const stages = ['START', 'AUTHORITY', 'DISCOVERY', 'SOURCE_VERIFICATION', 'SCOPE_VERIFICATION',
  'PUBLIC_PREPARATION', 'READINESS', 'SNAPSHOT_ARCHIVE'] as const;
export type PreparationProbeStage = typeof stages[number];
const codes = ['V1_PUBLIC_RESEARCH_NOT_READY', 'AUTHORITY_NOT_READY', 'BALANCE_UNAVAILABLE',
  'SCOPE_NOT_READY', 'V1_MANUAL_PREPARATION_INVALID', 'V1_PREFLIGHT_RETAINED_MARKETS_UNSUPPORTED',
  'MANUAL_NBA_PREFLIGHT_BLOCKED', 'PROBE_OPERATION_FAILED'] as const;
const markets = NBA_SUPPORTED_PLAYER_PROP_MARKETS.filter(market => (NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market));
function validScopeMarkets(action: unknown, value: unknown): value is string[] {
  const allowed: readonly string[] = action === 'prepare' ? NBA_PRIORITY_ACQUISITION_MARKETS : markets;
  return Array.isArray(value) && value.length > 0 && value.length <= allowed.length
    && new Set(value).size === value.length && value.every(market => allowed.includes(market));
}
const reasons = ['PLAYER_IDENTITY_UNVERIFIED', 'PLAYER_HISTORY_MISSING_OR_EXPIRED', 'INSUFFICIENT_MARKET_HISTORY',
  'AVAILABILITY_OUT', 'AVAILABILITY_DOUBTFUL', 'AVAILABILITY_QUESTIONABLE', 'AVAILABILITY_UNKNOWN',
  'AVAILABILITY_TEAM_REPORT_NOT_SUBMITTED', 'AVAILABILITY_CONFLICTING_EVIDENCE',
  'AVAILABILITY_NOT_LISTED_ON_SUBMITTED_REPORT', 'AVAILABILITY_PROBABLE', 'AVAILABILITY_CONFIRMED_AVAILABLE'];
const key = (id: string) => `nba:prediction:v1:manual-preparation-probe:${id}`;
const startScript = `-- nba-manual-preparation-probe-start
return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', 86400)`;
const updateScript = `-- nba-manual-preparation-probe-update
return redis.call('SET', KEYS[1], ARGV[1], 'XX', 'KEEPTTL')`;
const readScript = `-- nba-manual-preparation-probe-read
return redis.call('GET', KEYS[1])`;
type Scope = { action: 'readiness' | 'prepare'; date: string; gameId: string; markets: string[] };
type Summary = { players?: number; eligible?: unknown[]; excluded?: unknown[]; sourceHash?: string;
  expiresAt?: number; preparationId?: string };
type Probe = Scope & { version: 1; probeId: string; purpose: 'PRIVATE_DIAGNOSTICS_ONLY'; approvalGranted: false;
  stage: PreparationProbeStage; status: 'START' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'; code: string | null;
  startedAt: number; updatedAt: number; recordExpiresAt: number; elapsedMs: number; stageCount: number;
  players: number; eligibleCount: number; eligibleMarketCounts: Record<string, number>;
  excludedCount: number; exclusionCounts: Record<string, number>; sourceHash: string | null;
  expiresAt: number | null; preparationId: string | null };
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  ? Math.min(value, 100000) : 0;
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {};
export function preparationProbeErrorCode(error: unknown) {
  return error instanceof Error && (codes as readonly string[]).includes(error.message) ? error.message : 'PROBE_OPERATION_FAILED';
}
function sanitizedSummary(value: Summary) {
  const eligible = Array.isArray(value.eligible) ? value.eligible.slice(0, 4096) : [];
  const excluded = Array.isArray(value.excluded) ? value.excluded.slice(0, 12288) : [];
  const eligibleMarketCounts: Record<string, number> = {};
  for (const market of markets) eligibleMarketCounts[market] = eligible.filter(player => {
    const selected = object(player).markets;
    return Array.isArray(selected) && selected.includes(market);
  }).length;
  const exclusionCounts: Record<string, number> = {};
  for (const row of excluded) {
    const reason = object(row).reason;
    const safe = typeof reason === 'string' && reasons.includes(reason) ? reason : 'OTHER';
    exclusionCounts[safe] = (exclusionCounts[safe] ?? 0) + 1;
  }
  return { players: count(value.players), eligibleCount: eligible.length, eligibleMarketCounts,
    excludedCount: excluded.length, exclusionCounts,
    sourceHash: typeof value.sourceHash === 'string' && /^[a-f0-9]{64}$/.test(value.sourceHash) ? value.sourceHash : null,
    expiresAt: typeof value.expiresAt === 'number' && Number.isSafeInteger(value.expiresAt) && value.expiresAt > 0 ? value.expiresAt : null,
    preparationId: typeof value.preparationId === 'string' && preparationProbeIdPattern.test(value.preparationId) ? value.preparationId : null };
}
export function createManualPreparationProbeStore(execute: typeof kvEval = kvEval, now = Date.now) {
  if (typeof window !== 'undefined') throw new Error('SERVER_ONLY');
  return {
    async start(scope: Scope) {
      if (!['readiness', 'prepare'].includes(scope.action) || !/^\d{4}-\d{2}-\d{2}$/.test(scope.date)
        || !/^\d{1,20}$/.test(scope.gameId) || !validScopeMarkets(scope.action, scope.markets)) throw new Error('INVALID_PROBE_SCOPE');
      const startedAt = now();
      let record: Probe = { version: 1, probeId: randomUUID(), purpose: 'PRIVATE_DIAGNOSTICS_ONLY',
        action: scope.action, date: scope.date, gameId: scope.gameId, markets: [...scope.markets], approvalGranted: false,
        stage: 'START', status: 'START', code: null, startedAt, updatedAt: startedAt,
        recordExpiresAt: startedAt + 86400000, elapsedMs: 0, stageCount: 0, ...sanitizedSummary({}) };
      let diagnosticsUnavailable = false;
      async function write(script: string) {
        try {
          if (await execute(script, [key(record.probeId)], [JSON.stringify(record)]) !== 'OK') diagnosticsUnavailable = true;
        } catch { diagnosticsUnavailable = true; }
      }
      await write(startScript);
      return {
        get fields() { return { probeId: record.probeId, diagnosticsUnavailable }; },
        async stage(stage: PreparationProbeStage) {
          if (!(stages as readonly string[]).includes(stage) || record.stageCount >= 24) throw new Error('INVALID_PROBE_STAGE');
          record = { ...record, stage, status: 'RUNNING', updatedAt: now(), elapsedMs: Math.max(0, now() - startedAt),
            stageCount: record.stageCount + 1 };
          if (!diagnosticsUnavailable) await write(updateScript);
        },
        async finish(error?: unknown, summary: Summary = {}) {
          record = { ...record, ...sanitizedSummary(summary), status: error === undefined ? 'SUCCEEDED' : 'FAILED',
            code: error === undefined ? null : preparationProbeErrorCode(error), updatedAt: now(), elapsedMs: Math.max(0, now() - startedAt) };
          if (!diagnosticsUnavailable) await write(updateScript);
          return { ...this.fields, failedStage: error === undefined ? null : record.stage, code: record.code };
        },
      };
    },
    async read(id: string): Promise<Probe | null> {
      if (!preparationProbeIdPattern.test(id)) throw new Error('INVALID_PROBE_ID');
      const raw = await execute<unknown>(readScript, [key(id)], []);
      if (raw === null) return null;
      if (typeof raw !== 'string' || raw.length > 8192) throw new Error('INVALID_PROBE_RECORD');
      const value = object(JSON.parse(raw));
      if (value.version !== 1 || value.probeId !== id || !['readiness', 'prepare'].includes(String(value.action))
        || typeof value.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)
        || typeof value.gameId !== 'string' || !/^\d{1,20}$/.test(value.gameId)
        || !validScopeMarkets(value.action, value.markets)
        || !(stages as readonly unknown[]).includes(value.stage)
        || !['START', 'RUNNING', 'SUCCEEDED', 'FAILED'].includes(String(value.status))
        || value.code !== null && !(codes as readonly unknown[]).includes(value.code)
        || !['startedAt', 'updatedAt', 'recordExpiresAt', 'elapsedMs', 'stageCount'].every(field =>
          typeof value[field] === 'number' && Number.isSafeInteger(value[field]) && value[field] >= 0)
        || value.recordExpiresAt !== Number(value.startedAt) + 86400000 || Number(value.stageCount) > 24) throw new Error('INVALID_PROBE_RECORD');
      if (now() >= Number(value.recordExpiresAt)) return null;
      const summary = sanitizedSummary(value);
      const eligibleMarketCounts: Record<string, number> = {};
      for (const market of markets) eligibleMarketCounts[market] = count(object(value.eligibleMarketCounts)[market]);
      const exclusionCounts: Record<string, number> = {};
      for (const reason of [...reasons, 'OTHER']) {
        const total = count(object(value.exclusionCounts)[reason]);
        if (total) exclusionCounts[reason] = total;
      }
      return { version: 1, probeId: id, purpose: 'PRIVATE_DIAGNOSTICS_ONLY', approvalGranted: false,
        action: value.action as Scope['action'], date: value.date, gameId: value.gameId, markets: [...value.markets] as string[],
        stage: value.stage as Probe['stage'], status: value.status as Probe['status'], code: value.code as string | null,
        startedAt: Number(value.startedAt), updatedAt: Number(value.updatedAt), recordExpiresAt: Number(value.recordExpiresAt),
        elapsedMs: Number(value.elapsedMs), stageCount: Number(value.stageCount), ...summary,
        eligibleCount: count(value.eligibleCount), excludedCount: count(value.excludedCount), eligibleMarketCounts, exclusionCounts };
    },
  };
}