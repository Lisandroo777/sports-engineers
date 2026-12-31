import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { kvEval } from '../storage/kv';

const RUN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_EVENTS = 64;
const WRITE_WAIT_MS = 1000;
const APPEND = `-- nba-manual-diagnostic-append
redis.call('RPUSH', KEYS[1], ARGV[1])
redis.call('LTRIM', KEYS[1], -64, -1)
redis.call('PERSIST', KEYS[1])
return 1`;
const READ = `-- nba-manual-diagnostic-read
return redis.call('LRANGE', KEYS[1], -64, -1)`;

const STAGES = ['acquire', 'publication', 'PUBLIC_RESEARCH_PREPARATION', 'CAPTURE', 'FINDER', 'ARCHIVED_RESEARCH', 'ARCHIVE', 'ARCHIVE_READBACK',
  'REGISTRY_PREFLIGHT', 'CAPTURE_ARCHIVE', 'CAPTURE_READBACK', 'CHECKPOINT_REGISTER', 'CHECKPOINT_READBACK',
  'CANDIDATE_RECOVERY', 'CAPTURE_RECONSTRUCTION', 'COMPLETED_ARCHIVE_READBACK', 'COMPLETED_RECONSTRUCTION',
  'COMPLETED_REGISTER', 'COMPLETED_READBACK',
  'REGISTER', 'REGISTRY_READBACK', 'FINALIZE', 'FRESHNESS', 'PUBLISH', 'DISCOVERY', 'PROVIDER_OBSERVATION',
  'PREFLIGHT', 'MANIFEST', 'REFERENCE', 'RESERVE', 'CLAIM', 'REFERENCE_CAPTURE', 'SETTLEMENT', 'RECEIPT'] as const;
const FAILURE_CODES = ['NBA_PREPARED_PUBLIC_EVIDENCE_INVALID', 'NBA_PREPARED_CAPTURE_REQUIRED',
  'NBA_PREPARED_HISTORY_MISSING_OR_EXPIRED', 'NBA_PREPARED_INJURY_MISSING_OR_EXPIRED',
  'NBA_PREPARED_SNAPSHOT_INVALID', 'STALE_LEASE', 'NBA_V1_ARCHIVE_INVALID', 'NBA_V1_ARCHIVE_INTEGRITY',
  'NBA_V1_BLOB_UNAVAILABLE', 'NBA_V1_BLOB_HASH_MISMATCH', 'INVALID_MANIFEST', 'MANIFEST_CONFLICT', 'CHECKPOINT_MISMATCH',
  'V1_ARCHIVED_BATCH_STALE_LEASE', 'V1_ARCHIVED_BATCH_CONFLICT', 'V1_ARCHIVED_BATCH_INVALID',
  'V1_ARCHIVED_BATCH_ARCHIVE_FAILED', 'V1_ARCHIVED_BATCH_READBACK_FAILED', 'V1_FINDER_PROGRESS_INVALID',
  'V1_FINDER_PROGRESS_CONFLICT', 'V1_FINDER_PROGRESS_LIMIT', 'NBA_FINDER_PROGRESS_SCOPE_INVALID',
  'V1_REFRESH_EVIDENCE_ARCHIVE_FAILED', 'V1_EVIDENCE_REFRESH_CHECKPOINT_INVALID', 'V1_EVIDENCE_REFRESH_CHECKPOINT_LIMIT',
  'NBA_EVIDENCE_REFRESH_GAME_CHANGED', 'NBA_EVIDENCE_REFRESH_SCOPE_INVALID', 'V1_NO_CURRENT_FINDER_CANDIDATES',
  'V1_FINDER_RESULT_INVALID', 'INVALID_ARTIFACTS', 'READBACK_MISMATCH', 'SPOOL_CLOSED', 'SPOOL_INTEGRITY',
  'SAVE_MISMATCH', 'RECONSTRUCTION_UNAVAILABLE', 'CAPTURE_CHECKPOINT_MISSING', 'CAPTURE_CHECKPOINT_MISMATCH',
  'MANIFEST_RESTORATION_UNAVAILABLE', 'INVALID_STATE', 'INVALID_REDIS_RESULT', 'ARCHIVE_MISMATCH',
  'ARCHIVE_LIMIT', 'CANDIDATE_LIMIT', 'CANDIDATE_MISSING', 'CANDIDATE_INVALID', 'CANDIDATE_CLASSIFICATION_INVALID',
  'INVALID_APPROVAL', 'PUBLICATION_SPOOL_CLOSED', 'PUBLICATION_SPOOL_CORRUPT', 'STALE',
  'V1_PUBLICATION_ARTIFACT_MISSING', 'V1_PUBLICATION_ARTIFACT_INVALID', 'V1_PUBLICATION_EVIDENCE_EXPIRED',
  'V1_PUBLICATION_CONTENT_INVALID', 'V1_PUBLICATION_RECEIPT_INVALID', 'V1_PUBLICATION_QUOTE_INVALID',
  'V1_PUBLICATION_WINDOW_CLOSED', 'V1_PUBLICATION_GAME_UNAVAILABLE', 'V1_PUBLICATION_GAME_LINE_INVALID',
  'V1_PUBLICATION_GAME_LINE_QUOTE_INVALID', 'V1_PUBLICATION_MARKET_COVERAGE_INVALID',
  'V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED',
  'V1_SOURCE_INVALID', 'V1_SOURCE_LIMIT', 'V1_RUN_NOT_FOUND', 'V1_PLAN_ARCHIVE_INVALID',
  'V1_SLATE_INVALID', 'V1_PREPARED_EVIDENCE_INVALID', 'V1_PUBLIC_EVIDENCE_INVALID', 'V1_OFFICIAL_CAPTURE_MISSING',
  'V1_CHECKPOINT_ARTIFACT_INVALID', 'V1_CHECKPOINT_REFERENCE_MISMATCH', 'V1_CHECKPOINT_EVIDENCE_INVALID',
  'V1_CHECKPOINT_ELIGIBILITY_MISMATCH', 'V1_MATCHUP_PROOF_INVALID', 'V1_CAPTURE_CHECKPOINT_INVALID',
  'V1_PUBLICATION_REFERENCE_INVALID', 'V1_PUBLICATION_READBACK_FAILED', 'V1_PUBLICATION_MANIFEST_INVALID',
  'V1_PUBLICATION_CANDIDATE_INVALID', 'V1_PUBLICATION_PLAN_INVALID', 'V1_ACQUISITION_MANIFEST_INVALID',
  'V1_ACQUISITION_REFERENCE_MISMATCH', 'V1_ACQUISITION_DATE_INDEX_INVALID',
  'V1_RECEIPT_ARCHIVE_INVALID', 'V1_RECEIPT_INVALID', 'V1_RECEIPT_EVENT_INVALID', 'V1_RECEIPT_NO_FRESH_PROPS',
  'V1_RECEIPT_NO_FRESH_GAME_QUOTES', 'V1_RECEIPT_EXPIRED', 'V1_RECEIPT_QUOTES_EXPIRED',
  'V1_RECEIPT_GAME_QUOTES_EXPIRED',
  'V1_RECOVERY_BUSY', 'V1_RECOVERY_LEASE_LOST',
  'V1_ARCHIVED_RESEARCH_INTEGRITY', 'V1_ARCHIVED_RESEARCH_SCOPE_INVALID',
  'V1_COMPLETED_CAPTURE_MANIFEST_INVALID', 'V1_COMPLETED_CAPTURE_ARTIFACT_INVALID',
  'V1_COMPLETED_CAPTURE_REFERENCE_MISMATCH', 'V1_COMPLETED_CAPTURE_RECEIPT_MISMATCH',
  'V1_COMPLETED_CAPTURE_EVIDENCE_INVALID', 'V1_COMPLETED_CAPTURE_FINDER_INVALID',
  'V1_PREFLIGHT_INVALID', 'V1_RECEIPT_STORAGE_UNAVAILABLE', 'V1_RECEIPT_STORAGE_INVALID',
  'V1_PREFLIGHT_NO_REFRESH_REQUIRED', 'V1_HOSTED_PREFLIGHT_CHANGED', 'V1_PUBLIC_RESEARCH_NOT_READY',
  'V1_SLATE_EXECUTION_STATE_INVALID', 'V1_SLATE_EXECUTION_STATE_CONFLICT', 'V1_SLATE_EXECUTION_LEASE_LOST',
  'V1_SLATE_EXECUTION_AUTHORIZATION_INVALID', 'V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED', 'V1_SLATE_EXECUTION_DISABLED',
  'V1_SLATE_EXECUTION_AUTHORITY_UNAVAILABLE', 'V1_SLATE_EXECUTION_PREPARATION_EXPIRED',
  'V1_SLATE_EXECUTION_GAME_UNAVAILABLE', 'V1_SLATE_EXECUTION_BUDGET_UNAVAILABLE', 'V1_SLATE_EXECUTION_RATE_WAIT',
  'V1_SLATE_EXECUTION_PREPARATION_CHANGED', 'V1_SLATE_EXECUTION_RETAINED_EXPIRED',
  'V1_SLATE_EXECUTION_RECONCILIATION_REQUIRED', 'V1_SLATE_EXECUTION_PUBLICATION_UNAVAILABLE',
  'V1_SLATE_EXECUTION_EVENT_QUARANTINED', 'V1_SLATE_EXECUTION_REQUEST_CAP',
  'V1_SLATE_EXECUTION_MAPPING_CONFLICT', 'V1_SLATE_EXECUTION_RETAINED_COMPOSITE_UNAVAILABLE',
  'LEDGER_DAILY_CAP', 'LEDGER_MONTHLY_CAP', 'LEDGER_CANARY_CAP', 'LEDGER_RESERVE',
  'LEDGER_REMAINING_UNKNOWN', 'LEDGER_STORAGE_UNAVAILABLE', 'LEDGER_RATE_LIMIT',
  'LEDGER_LOCAL_SCOPE', 'LEDGER_NBA_EVENT_CLAIMED', 'LEDGER_CROSS_PATH_LEDGER_UNVERIFIED',
  'LEDGER_PROVIDER_ACCOUNT_UNVERIFIED', 'LEDGER_V1_CONFLICT',
  'PREPARATION_SCOPE_INVALID', 'BALANCE_UNAVAILABLE', 'PREPARED_EVIDENCE_HASH_INVALID',
  'PREPARED_EVIDENCE_READBACK_FAILED', 'PREPARATION_EXPIRED', 'UNKNOWN_COST', 'COST_EXCEEDED'] as const;
export type ManualRunStage = typeof STAGES[number];
type FailureCode = typeof FAILURE_CODES[number] | `V1_MANUAL_PREPARATION_INVALID_${string}` | `V1_${string}`;
function diagnosticFailureCode(error: unknown): FailureCode | undefined {
  if (!(error instanceof Error)) return undefined;
  const tagged = (error as Error & { diagnosticCode?: unknown }).diagnosticCode;
  if (typeof tagged === 'string' && /^V1_MANUAL_PREPARATION_INVALID_[A-Z_]{1,80}$/.test(tagged)) {
    return tagged as FailureCode;
  }
  if (FAILURE_CODES.includes(error.message as typeof FAILURE_CODES[number])) return error.message as typeof FAILURE_CODES[number];
  if (/^V1_[A-Z0-9_]{1,96}$/.test(error.message)) return error.message as `V1_${string}`;
  const ledgerReason = error.message.match(/^Automatic odds refresh blocked \(([A-Z_]+)\)\.$/)?.[1];
  const code = ledgerReason ? `LEDGER_${ledgerReason}` : '';
  return FAILURE_CODES.includes(code as typeof FAILURE_CODES[number]) ? code as typeof FAILURE_CODES[number] : undefined;
}
function diagnosticWriteFailure(error: unknown): 'TIMEOUT' | 'STORAGE' {
  return error instanceof Error && error.message === 'Diagnostic write timed out.' ? 'TIMEOUT' : 'STORAGE';
}

export function manualRunFailureStage(error: unknown): ManualRunStage | null {
  if (!(error instanceof Error)) return null;
  if (['V1_PUBLICATION_EVIDENCE_EXPIRED', 'V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED',
    'V1_PUBLICATION_GAME_UNAVAILABLE'].includes(error.message)) return 'FRESHNESS';
  const matched = error.message.match(/^(?:V1_HOSTED_ACQUISITION_FAILED:|V1_BUNDLE_(?:NO_PUBLISH|PUBLISH_UNCERTAIN)_)([A-Z_]+)$/);
  return matched && STAGES.includes(matched[1] as ManualRunStage) ? matched[1] as ManualRunStage : null;
}
type Stage = ManualRunStage;
type DiagnosticEvent = { version: 1; attemptId: string; stage: Stage; state: 'unknown' | 'succeeded' | 'failed' | 'continued';
  timestampMs: number; durationMs: number | null; failureCode?: FailureCode;
  resources?: { userCpuMicros: number; systemCpuMicros: number; rssBytes: number; maxRssKiB: number } };

function key(runId: string) {
  if (!RUN_ID.test(runId)) throw new Error('Invalid diagnostic run ID.');
  return `nba:manual:diagnostics:v1:${runId.toLowerCase()}`;
}

function validEvent(value: unknown): value is DiagnosticEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  const keys = Object.keys(event).filter(key => key !== 'failureCode' && key !== 'resources').sort().join(',');
  const resources = event.resources as Record<string, unknown> | undefined;
  return keys === 'attemptId,durationMs,stage,state,timestampMs,version'
    && event.version === 1 && typeof event.attemptId === 'string' && RUN_ID.test(event.attemptId)
    && STAGES.includes(event.stage as Stage)
    && (event.state === 'unknown' || event.state === 'succeeded' || event.state === 'failed'
      || event.state === 'continued' && event.stage === 'FINDER')
    && Number.isSafeInteger(event.timestampMs) && (event.timestampMs as number) >= 0
    && (event.state === 'unknown' ? event.durationMs === null
      : Number.isSafeInteger(event.durationMs) && (event.durationMs as number) >= 0)
    && (event.failureCode === undefined || event.state === 'failed'
      && (FAILURE_CODES.includes(event.failureCode as typeof FAILURE_CODES[number])
        || typeof event.failureCode === 'string' && (/^V1_MANUAL_PREPARATION_INVALID_[A-Z_]{1,80}$/.test(event.failureCode)
          || /^V1_[A-Z0-9_]{1,96}$/.test(event.failureCode))))
    && (resources === undefined || event.state !== 'unknown' && resources !== null && typeof resources === 'object'
      && Object.keys(resources).sort().join(',') === 'maxRssKiB,rssBytes,systemCpuMicros,userCpuMicros'
      && Object.values(resources).every(number => Number.isSafeInteger(number) && (number as number) >= 0));
}

function resources(start: NodeJS.CpuUsage): NonNullable<DiagnosticEvent['resources']> {
  const usage = process.cpuUsage(start);
  return { userCpuMicros: usage.user, systemCpuMicros: usage.system,
    rssBytes: process.memoryUsage().rss, maxRssKiB: process.resourceUsage().maxRSS };
}

async function append(runId: string, event: DiagnosticEvent) {
  if (!validEvent(event)) throw new Error('Invalid diagnostic event.');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      kvEval(APPEND, [key(runId)], [JSON.stringify(event)]),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Diagnostic write timed out.')), WRITE_WAIT_MS); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
}

export async function withManualRunStage<T>(runId: string, stage: Stage, operation: () => Promise<T>): Promise<T> {
  let attemptId: string | null = null;
  let started = 0;
  let cpu = process.cpuUsage();
  try {
    if (!STAGES.includes(stage)) throw new Error('Invalid diagnostic stage.');
    attemptId = randomUUID();
    started = performance.now();
    cpu = process.cpuUsage();
    await append(runId, { version: 1, attemptId, stage, state: 'unknown', timestampMs: Date.now(), durationMs: null });
  } catch (error) {
    console.error('[nba-diagnostics] start write failed', {
      stage, ...(RUN_ID.test(runId) ? { runId: runId.toLowerCase() } : {}),
      ...(attemptId ? { attemptId } : {}), reason: diagnosticWriteFailure(error),
    });
    attemptId = null;
  }
  try {
    const result = await operation();
    if (attemptId) {
      try { await append(runId, { version: 1, attemptId, stage, state: result === false ? 'failed' : 'succeeded', timestampMs: Date.now(),
        durationMs: Math.max(0, Math.round(performance.now() - started)), resources: resources(cpu) }); }
      catch (error) {
        console.error('[nba-diagnostics] completion write failed', {
          stage, ...(RUN_ID.test(runId) ? { runId: runId.toLowerCase() } : {}), attemptId,
          reason: diagnosticWriteFailure(error),
        });
      }
    }
    return result;
  } catch (error) {
    if (attemptId) {
      const continued = stage === 'FINDER' && error instanceof Error && error.message === 'V1_FINDER_YIELD';
      const failureCode = continued ? undefined : diagnosticFailureCode(error);
      try { await append(runId, { version: 1, attemptId, stage, state: continued ? 'continued' : 'failed', timestampMs: Date.now(),
        durationMs: Math.max(0, Math.round(performance.now() - started)), resources: resources(cpu),
        ...(failureCode ? { failureCode } : {}) }); }
      catch (writeError) {
        console.error('[nba-diagnostics] failure write failed', {
          stage, ...(RUN_ID.test(runId) ? { runId: runId.toLowerCase() } : {}), attemptId,
          reason: diagnosticWriteFailure(writeError),
        });
      }
    }
    throw error;
  }
}

export async function recordManualRunFailure(runId: string, stage: string, error: unknown): Promise<void> {
  if (!STAGES.includes(stage as Stage)) {
    console.error('[nba-diagnostics] unknown failure stage');
    return;
  }
  const failureCode = diagnosticFailureCode(error) ?? 'UNCLASSIFIED';
  const location = error instanceof Error ? error.stack?.split('\n').slice(1)
    .map(line => line.match(/(?:\/|file:\/\/\/)([^/\s()]+\.(?:[cm]?js|tsx?):\d+:\d+)/)?.[1]).find(Boolean) : undefined;
  console.error('[nba-diagnostics] operation failed', { stage, failureCode, ...(location ? { location } : {}) });
  try { await withManualRunStage(runId, stage as Stage, async () => { throw error; }); }
  catch { /* The coordinator handles the original failure. */ }
}

export async function readManualRunDiagnostics(runId: string): Promise<DiagnosticEvent[]> {
  const entries = await kvEval<unknown>(READ, [key(runId)], []);
  if (!Array.isArray(entries) || entries.length > MAX_EVENTS) throw new Error('Invalid diagnostics.');
  return entries.map(entry => {
    if (typeof entry !== 'string' || entry.length > 512) throw new Error('Invalid diagnostics.');
    let value: unknown;
    try { value = JSON.parse(entry); } catch { throw new Error('Invalid diagnostics.'); }
    if (!validEvent(value)) throw new Error('Invalid diagnostics.');
    return value;
  });
}

export function createManualRunStageTracker(runId: string) {
  let active: { attemptId: string; stage: Stage; started: number } | null = null;
  async function finish(succeeded: boolean) {
    const current = active;
    active = null;
    if (!current) return;
    try { await append(runId, { version: 1, attemptId: current.attemptId, stage: current.stage,
      state: succeeded ? 'succeeded' : 'failed', timestampMs: Date.now(), durationMs: Math.max(0, Math.round(performance.now() - current.started)) }); }
    catch (error) {
      console.error('[nba-diagnostics] completion write failed', {
        stage: current.stage, ...(RUN_ID.test(runId) ? { runId: runId.toLowerCase() } : {}),
        attemptId: current.attemptId, reason: diagnosticWriteFailure(error),
      });
    }
  }
  async function enter(stage: Stage) {
    await finish(true);
    const current = { attemptId: randomUUID(), stage, started: performance.now() };
    try {
      await append(runId, { version: 1, attemptId: current.attemptId, stage, state: 'unknown', timestampMs: Date.now(), durationMs: null });
      active = current;
    } catch (error) {
      console.error('[nba-diagnostics] start write failed', {
        stage, ...(RUN_ID.test(runId) ? { runId: runId.toLowerCase() } : {}), attemptId: current.attemptId,
        reason: diagnosticWriteFailure(error),
      });
    }
  }
  return { enter, finish };
}