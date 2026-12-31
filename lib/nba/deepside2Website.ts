import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  createDeepside2HistoricalExecutionController,
  createDeepside2LiveResearchExecutionController,
} from './deepside2/executionController.ts';
import {
  createDeepside2LocalArtifactStore,
} from './deepside2/localArtifacts.ts';
import {
  createDeepside2LocalExecutionStateStore,
  initializeDeepside2LocalExecutionStateStore,
} from './deepside2/localExecutionState.ts';
import {
  DEEPSIDE2_RETAINED_MARKET_COVERAGE_LIMITATION,
  DEEPSIDE2_HISTORICAL_RESULT_LIMIT,
  DEEPSIDE2_HISTORICAL_MAX_RESULTS,
  DEEPSIDE2_RETAINED_AUDIT_COMPRESSED_BYTES,
  DEEPSIDE2_RETAINED_AUDIT_SHA256,
  DEEPSIDE2_RETAINED_AUDIT_RUN_ID,
  collectDeepside2HistoricalEvidence,
  decodeDeepside2HistoricalAuditGzip,
  rankDeepside2HistoricalAudit,
  type Deepside2HistoricalResults,
  type Deepside2HistoricalSort,
  type Deepside2HistoricalEvidence,
} from './deepside2HistoricalAudit.ts';
import { NBA_RESEARCH_MARKETS, nbaResearchFilterForQuery } from './researchMarkets.ts';
import {
  DEEPSIDE2_MAX_ARTIFACT_BYTES,
  DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES,
  type Deepside2HistoricalPhaseOperations,
  type Deepside2PhaseOperationContext,
} from './deepside2/historicalWorker.ts';
import {
  createDeepside2LiveResearchOperations,
  defaultDeepside2LiveResearchSources,
  DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION,
  encodeDeepside2LiveInput,
  encodeDeepside2RepricingInput,
  parseDeepside2LiveResult,
  readDeepside2LiveInputQuery,
  type Deepside2LiveResearchResult,
} from './deepside2/liveResearchPipeline.ts';
import { DEEPSIDE2_RETAINED_HISTORICAL_RESULT } from './deepside2/retainedHistoricalResult.ts';
import { createDeepside2PreviewReceiptSource } from './deepside2/verifiedReceiptSource.ts';
import { markDeepside2PricingParent, nextDeepside2PricingParents,
  registerDeepside2PricingParent } from './deepside2/pricingParentRegistry.ts';
import { listPermanentPurchasedResearchByDate } from './prediction/purchasedResearchIndexStore.ts';
import { expireDeepside2ResearchPrices } from './deepside2/researchPriceFreshness.ts';
import { recordDeepside2ProspectiveDiagnostics } from './deepside2/prospectiveResearch.ts';
import { runDeepside2HistoricalScheduler } from './deepside2/scheduler.ts';
import { createDeepside2ExecutionStateStore } from './deepside2/executionState.ts';
import { createDeepside2PrivateBlobStore } from './deepside2/privateArtifacts.ts';
import type {
  Deepside2ExecutionSnapshot,
  Deepside2Status,
} from './deepside2/executionStateCore.ts';
import { createDeepside2OwnerToken, deepside2WorkJobId } from './deepside2/executionStateCore.ts';
import { hasDurableKV, kvEval, kvEvalReadOnly } from '../storage/kv.ts';
import { previewStoragePrefix } from '../storage/previewNamespace.ts';

const ARCHIVE_NAME = `retained-nba-audit-${DEEPSIDE2_RETAINED_AUDIT_RUN_ID}.json.gz`;
const ARCHIVE_DIR = 'archives';
const LEGACY_RESULT_SCHEMA = 'deepside2-historical-search-result/1';
const PREVIOUS_RESULT_SCHEMA = 'deepside2-historical-search-result/2';
const RESULT_SCHEMA = 'deepside2-historical-search-result/3';
const MAX_HISTORICAL_RESULT_DECODED_BYTES = 16 * 1024 * 1024;
const INPUT_SCHEMA = 'deepside2-historical-search-input/1';
const HASH = /^[a-f0-9]{64}$/;
const LEGACY_SORTS = ['BEST', 'MOST_LIKELY', 'BEST_VALUE', 'LOW_THRESHOLD'] as const;
const SORTS: readonly Deepside2HistoricalSort[] = [...LEGACY_SORTS, 'STRAIGHTS'];
const MAX_LIVE_SEARCH_GENERATIONS = 4;
const MAX_LIVE_RESEARCH_REFRESHES = 96;
const LIVE_RESEARCH_MAX_AGE_MS = 15 * 60_000;
const encoder = new TextEncoder();
const AUDIT_MARKET_IDS = { points: 'player_points', rebounds: 'player_rebounds', assists: 'player_assists' } as const;
const PRICING_HISTORY_PREFIX = 'deepside:nba:deepside2:pricing-history:';
export const DEEPSIDE2_PRICING_SNAPSHOT_PAGE_SIZE = 8;
// One decoded live result plus a bounded job/archive wrapper and eight metadata entries.
// The artifact's compressed size is not the size of its website JSON response.
export const DEEPSIDE2_WEBSITE_MAX_RESPONSE_BYTES = DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES + 1024 * 1024;

type PricingReceipts = Array<{ gameId: string; receiptHash: string }>;

function pricingKey(jobId: string, inputsHash: string, receipts: PricingReceipts): string {
  return `live-research-reprice-${contentHash(encoder.encode(JSON.stringify([jobId, inputsHash, receipts])))}`;
}

async function rememberPricing(jobId: string, receipts: PricingReceipts): Promise<void> {
  const result = await kvEval<number>(`
local time = redis.call('TIME')
return redis.call('ZADD', KEYS[1], 'NX', tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000), ARGV[1])
`, [`${PRICING_HISTORY_PREFIX}${jobId}`], [JSON.stringify(receipts)]);
  if (result !== 0 && result !== 1) throw new Error('DEEPSIDE2_PRICING_HISTORY_UNAVAILABLE');
}

function parsePricingReceipts(value: unknown): PricingReceipts {
  if (!Array.isArray(value) || value.length < 1 || value.length > 15
    || value.some(item => !item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).sort().join(',') !== 'gameId,receiptHash'
      || typeof item.gameId !== 'string' || !/^\d{1,20}$/.test(item.gameId)
      || typeof item.receiptHash !== 'string' || !HASH.test(item.receiptHash))
    || value.some((item, index) => index > 0 && value[index - 1].gameId >= item.gameId)) {
    throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
  }
  return value as PricingReceipts;
}

async function readPricingHistory(jobId: string, offset = 0): Promise<PricingReceipts[]> {
  const raw = await kvEvalReadOnly<unknown>(
    "return redis.call('ZREVRANGE', KEYS[1], ARGV[1], ARGV[2])",
    [`${PRICING_HISTORY_PREFIX}${jobId}`], [String(offset), String(offset + DEEPSIDE2_PRICING_SNAPSHOT_PAGE_SIZE)],
  );
  if (!Array.isArray(raw) || raw.length > DEEPSIDE2_PRICING_SNAPSHOT_PAGE_SIZE + 1) {
    throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
  }
  return raw.map(value => {
    if (typeof value !== 'string') throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
    let parsed: unknown;
    try { parsed = JSON.parse(value); } catch { throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID'); }
    return parsePricingReceipts(parsed);
  });
}

export type Deepside2HistoricalWebsiteResults = Readonly<{
  schema: typeof RESULT_SCHEMA | typeof PREVIOUS_RESULT_SCHEMA | typeof LEGACY_RESULT_SCHEMA;
  sourceHash: string;
  sourceAuditSha256: string;
  requestedMarketIds: readonly string[] | null;
  views: Readonly<Record<typeof LEGACY_SORTS[number], Deepside2HistoricalResults>
    & Partial<Record<'STRAIGHTS', Deepside2HistoricalResults>>>;
  evidenceSets?: Readonly<Record<string, readonly Deepside2HistoricalEvidence[]>>;
}>;

export type Deepside2WebsiteJob = Readonly<{
  jobId: string;
  mode: 'HISTORICAL_ONLY' | 'LIVE_RESEARCH';
  status: Deepside2Status;
  phase: string;
  revision: number;
  targetDate: string;
  results?: Deepside2HistoricalWebsiteResults;
  liveResearch?: Deepside2LiveResearchResult;
  pricingRefresh?: 'PENDING' | 'FAILED' | 'UNAVAILABLE';
  pricingSnapshots?: Deepside2PricingSnapshotPage;
}>;

export type Deepside2PricingSnapshotPage = Readonly<{
  items: readonly Readonly<{
    snapshotJobId: string;
    status: Deepside2Status | 'SUBMISSION_PENDING';
    resultHash: string | null;
    receipts: PricingReceipts;
  }>[];
  nextOffset: number | null;
}>;

export type Deepside2SavedPricingSnapshot = Readonly<{
  snapshotJobId: string;
  resultHash: string;
  capturedAt: string;
  receipts: PricingReceipts;
  asOf: string;
  freshness: 'EXPIRED' | 'PARTIALLY_EXPIRED' | 'UNEXPIRED_AT_READ' | 'NO_PRICES';
  expiredPriceCount: number;
  unexpiredPriceCount: number;
  ranking: 'DISABLED';
  liveResearch: Deepside2LiveResearchResult;
}>;

function contentHash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function canonicalMarketIds(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.length > NBA_RESEARCH_MARKETS.length
    || value.some(id => typeof id !== 'string' || !NBA_RESEARCH_MARKETS.some(market => market.id === id))) {
    throw new Error('DEEPSIDE2_MARKET_SCOPE_INVALID');
  }
  const canonical = [...new Set(value)].sort();
  if (canonical.length !== value.length || canonical.some((id, index) => id !== value[index])) {
    throw new Error('DEEPSIDE2_MARKET_SCOPE_INVALID');
  }
  return canonical;
}

function encodeSearchInput(archiveBytes: Uint8Array, marketIds: readonly string[] | null): Uint8Array {
  const canonicalIds = marketIds === null ? null : canonicalMarketIds([...marketIds].sort());
  if (archiveBytes.byteLength < 1 || archiveBytes.byteLength > DEEPSIDE2_RETAINED_AUDIT_COMPRESSED_BYTES
    || !(canonicalIds === null || Array.isArray(canonicalIds))) {
    throw new Error('DEEPSIDE2_SEARCH_INPUT_INVALID');
  }
  const bytes = encoder.encode(JSON.stringify({
    schema: INPUT_SCHEMA,
    marketIds: canonicalIds,
    archiveBase64: Buffer.from(archiveBytes).toString('base64'),
  }));
  if (bytes.byteLength > DEEPSIDE2_MAX_ARTIFACT_BYTES) throw new Error('DEEPSIDE2_SEARCH_INPUT_INVALID');
  return bytes;
}

function decodeSearchInput(bytes: Uint8Array): Readonly<{ marketIds: string[] | null; archiveBytes: Uint8Array }> {
  if (bytes.byteLength < 1 || bytes.byteLength > DEEPSIDE2_MAX_ARTIFACT_BYTES) {
    throw new Error('DEEPSIDE2_SEARCH_INPUT_INVALID');
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('DEEPSIDE2_SEARCH_INPUT_INVALID');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'archiveBase64,marketIds,schema'
    || (value as { schema?: unknown }).schema !== INPUT_SCHEMA
    || typeof (value as { archiveBase64?: unknown }).archiveBase64 !== 'string') {
    throw new Error('DEEPSIDE2_SEARCH_INPUT_INVALID');
  }
  const marketIds = canonicalMarketIds((value as { marketIds?: unknown }).marketIds);
  const encoded = (value as { archiveBase64: string }).archiveBase64;
  const archiveBytes = Buffer.from(encoded, 'base64');
  if (archiveBytes.byteLength < 1 || archiveBytes.byteLength > DEEPSIDE2_RETAINED_AUDIT_COMPRESSED_BYTES
    || archiveBytes.toString('base64') !== encoded) {
    throw new Error('DEEPSIDE2_SEARCH_INPUT_INVALID');
  }
  return { marketIds, archiveBytes: new Uint8Array(archiveBytes) };
}

function assertLocalRuntime(): string {
  const rootDir = process.env.DEEPSIDE2_LOCAL_DATA_DIR;
  if (process.env.NODE_ENV !== 'development' || process.env.VERCEL
    || !rootDir || !rootDir.startsWith('/')) {
    throw new Error('DEEPSIDE2_LOCAL_HISTORICAL_RUNTIME_UNAVAILABLE');
  }
  return rootDir;
}

async function loadArchive(rootDir: string): Promise<Uint8Array> {
  const root = await realpath(rootDir);
  const path = join(root, ARCHIVE_DIR, ARCHIVE_NAME);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > DEEPSIDE2_MAX_ARTIFACT_BYTES) {
      throw new Error('DEEPSIDE2_RETAINED_ARCHIVE_INVALID');
    }
    const bytes = await file.readFile();
    if (bytes.byteLength !== info.size) throw new Error('DEEPSIDE2_RETAINED_ARCHIVE_CHANGED');
    return new Uint8Array(bytes);
  } finally {
    await file.close();
  }
}

function initializeLocalState(rootDir: string) {
  try {
    return createDeepside2LocalExecutionStateStore({ rootDir });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'DEEPSIDE2_LOCAL_INITIALIZATION_REQUIRED') throw error;
    try {
      initializeDeepside2LocalExecutionStateStore({ rootDir });
    } catch (initializeError) {
      if (!(initializeError instanceof Error) || !('code' in initializeError)
        || initializeError.code !== 'EEXIST') throw initializeError;
    }
    return createDeepside2LocalExecutionStateStore({ rootDir });
  }
}

function parseComputedResult(bytes: Uint8Array, expectedSourceHash: string): Deepside2HistoricalWebsiteResults {
  if (bytes.byteLength < 1 || bytes.byteLength > DEEPSIDE2_MAX_ARTIFACT_BYTES) {
    throw new Error('DEEPSIDE2_HISTORICAL_RESULT_SIZE_INVALID');
  }
  let value: unknown;
  try {
    const decoded = bytes[0] === 0x1f && bytes[1] === 0x8b
      ? gunzipSync(bytes, { maxOutputLength: MAX_HISTORICAL_RESULT_DECODED_BYTES }) : bytes;
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded));
  } catch {
    throw new Error('DEEPSIDE2_HISTORICAL_RESULT_INVALID');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('DEEPSIDE2_HISTORICAL_RESULT_INVALID');
  }
  const result = value as Partial<Deepside2HistoricalWebsiteResults>;
  const requestedMarketIds = canonicalMarketIds(result.requestedMarketIds);
  const sorts = result.schema === LEGACY_RESULT_SCHEMA ? LEGACY_SORTS : SORTS;
  if (![RESULT_SCHEMA, PREVIOUS_RESULT_SCHEMA, LEGACY_RESULT_SCHEMA].includes(result.schema ?? '') || result.sourceHash !== expectedSourceHash
    || !HASH.test(result.sourceAuditSha256 ?? '')
    || result.sourceAuditSha256 !== DEEPSIDE2_RETAINED_AUDIT_SHA256
    || !result.views || Object.keys(result.views).sort().join(',') !== [...sorts].sort().join(',')) {
    throw new Error('DEEPSIDE2_HISTORICAL_RESULT_INVALID');
  }
  if (result.schema !== LEGACY_RESULT_SCHEMA) {
    if (!result.evidenceSets || typeof result.evidenceSets !== 'object' || Array.isArray(result.evidenceSets)
      || Object.keys(result.evidenceSets).length > DEEPSIDE2_HISTORICAL_MAX_RESULTS
      || Object.entries(result.evidenceSets).some(([key, evidence]) => !HASH.test(key)
        || !Array.isArray(evidence) || evidence.length > 128
        || contentHash(encoder.encode(JSON.stringify(evidence))) !== key
        || evidence.some(item => !item || typeof item.id !== 'string' || typeof item.state !== 'string'
          || typeof item.kind !== 'string' || typeof item.metric !== 'string' || typeof item.detail !== 'string'
          || result.schema === RESULT_SCHEMA && item.capturedValue !== null
            && (typeof item.capturedValue !== 'string' || item.capturedValue.length > 1024)
          || !Array.isArray(item.missingReasons) || item.missingReasons.some((reason: unknown) => typeof reason !== 'string')
          || !Array.isArray(item.sourceRefs) || item.sourceRefs.some((source: Deepside2HistoricalEvidence['sourceRefs'][number]) => !source
            || typeof source.provider !== 'string' || source.url !== null && typeof source.url !== 'string'
            || source.updatedAt !== null && typeof source.updatedAt !== 'string')))) {
      throw new Error('DEEPSIDE2_HISTORICAL_RESULT_INVALID');
    }
  }
  for (const sort of sorts) {
    const view = result.views[sort];
    if (!view || view.sort !== sort || view.status !== 'HISTORICAL_ONLY' || view.current !== false
      || view.validated !== false || view.prospectivePrediction !== false || view.oddsExpired !== true
      || view.modelBindingVerified !== false || view.quoteReceiptAuthenticated !== false
      || view.sportsbookSettlement !== 'UNVERIFIED' || !Number.isSafeInteger(view.candidateCount)
      || view.candidateCount < 0 || view.candidateCount > 575
      || !Array.isArray(view.cards) || view.cards.length > (result.schema === LEGACY_RESULT_SCHEMA
        ? DEEPSIDE2_HISTORICAL_RESULT_LIMIT : DEEPSIDE2_HISTORICAL_MAX_RESULTS)
      || view.displayedCandidateCount !== view.cards.length
      || !Number.isSafeInteger(view.excludedByOddsRestriction) || view.excludedByOddsRestriction < 0
      || view.excludedByOddsRestriction > view.candidateCount
      || !Array.isArray(view.limitations) || view.limitations.length < 4 || view.limitations.length > 5
      || !view.limitations.includes(DEEPSIDE2_RETAINED_MARKET_COVERAGE_LIMITATION)
      || view.cards.some(card => !card || !HASH.test(card.id) || card.americanOdds < -600
        || !Number.isFinite(card.probability) || card.probability < 0 || card.probability > 1
        || !Number.isFinite(card.projectedStat) || !card.result
        || result.schema !== LEGACY_RESULT_SCHEMA && (!result.evidenceSets?.[card.evidenceKey]
          || result.evidenceSets[card.evidenceKey].length !== card.evidenceCount
          || JSON.stringify(result.evidenceSets[card.evidenceKey].slice(0, 5)) !== JSON.stringify(card.evidence))
        || requestedMarketIds !== null && !requestedMarketIds.includes(
          AUDIT_MARKET_IDS[card.market as keyof typeof AUDIT_MARKET_IDS] ?? '')
        || card.result.sportsbookSettlement !== 'UNVERIFIED')) {
      throw new Error('DEEPSIDE2_HISTORICAL_RESULT_INVALID');
    }
  }
  return { ...result, requestedMarketIds } as Deepside2HistoricalWebsiteResults;
}

function createHistoricalOperations(): Deepside2HistoricalPhaseOperations {
  return {
    inputsVerified({ job, artifacts }: Deepside2PhaseOperationContext) {
      if (contentHash(artifacts.source) !== job.sourceHash) throw new Error('DEEPSIDE2_SOURCE_HASH_MISMATCH');
      const input = decodeSearchInput(artifacts.source);
      decodeDeepside2HistoricalAuditGzip(input.archiveBytes);
      return artifacts.source;
    },
    computed({ job, artifacts }: Deepside2PhaseOperationContext) {
      if (!artifacts.inputsVerified || contentHash(artifacts.inputsVerified) !== job.sourceHash) {
        throw new Error('DEEPSIDE2_VERIFIED_INPUTS_MISSING');
      }
      const input = decodeSearchInput(artifacts.inputsVerified);
      const audit = decodeDeepside2HistoricalAuditGzip(input.archiveBytes);
      const views = Object.fromEntries(SORTS.map(sort => [
        sort,
        rankDeepside2HistoricalAudit(audit, sort, DEEPSIDE2_HISTORICAL_MAX_RESULTS, input.marketIds),
      ])) as Record<Deepside2HistoricalSort, Deepside2HistoricalResults>;
      const result = {
        schema: RESULT_SCHEMA,
        sourceHash: job.sourceHash,
        sourceAuditSha256: DEEPSIDE2_RETAINED_AUDIT_SHA256,
        requestedMarketIds: input.marketIds,
        views,
        evidenceSets: collectDeepside2HistoricalEvidence(audit),
      } satisfies Deepside2HistoricalWebsiteResults;
      const serialized = encoder.encode(JSON.stringify(result));
      if (serialized.byteLength > MAX_HISTORICAL_RESULT_DECODED_BYTES) throw new Error('DEEPSIDE2_HISTORICAL_RESULT_SIZE_INVALID');
      return gzipSync(serialized);
    },
    reconciled({ job, artifacts }: Deepside2PhaseOperationContext) {
      if (!artifacts.computed || !artifacts.inputsVerified) throw new Error('DEEPSIDE2_COMPUTED_RESULT_MISSING');
      const result = parseComputedResult(artifacts.computed, job.sourceHash);
      const input = decodeSearchInput(artifacts.inputsVerified);
      if (JSON.stringify(result.requestedMarketIds) !== JSON.stringify(input.marketIds)) {
        throw new Error('DEEPSIDE2_MARKET_SCOPE_MISMATCH');
      }
      return artifacts.computed;
    },
  };
}

async function controllerDependencies(rootDir: string) {
  const state = initializeLocalState(rootDir);
  const artifacts = createDeepside2LocalArtifactStore({ rootDir });
  const historicalOperations = createHistoricalOperations();
  const liveOperations = createDeepside2LiveResearchOperations();
  const operations: Deepside2HistoricalPhaseOperations = {
    inputsVerified(context) {
      return context.job.mode === 'LIVE_RESEARCH'
        ? liveOperations.inputsVerified(context) : historicalOperations.inputsVerified(context);
    },
    computed(context) {
      return context.job.mode === 'LIVE_RESEARCH'
        ? liveOperations.computed(context) : historicalOperations.computed(context);
    },
    reconciled(context) {
      return context.job.mode === 'LIVE_RESEARCH'
        ? liveOperations.reconciled(context) : historicalOperations.reconciled(context);
    },
  };
  return {
    state,
    artifacts: await artifacts,
    operations,
  };
}

async function controllerFor(rootDir: string) {
  const dependencies = await controllerDependencies(rootDir);
  return createDeepside2LiveResearchExecutionController(dependencies);
}

async function historicalControllerFor(rootDir: string) {
  const dependencies = await controllerDependencies(rootDir);
  return createDeepside2HistoricalExecutionController(dependencies);
}

async function previewLiveController() {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.DEEPSIDE2_LIVE_RESEARCH_ENABLED !== 'true'
    || !hasDurableKV() || !process.env.BLOB_READ_WRITE_TOKEN
    || !/^[a-z][a-z0-9-]{7,63}$/.test(process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE ?? '')) {
    throw new Error('DEEPSIDE2_PREVIEW_RUNTIME_UNAVAILABLE');
  }
  previewStoragePrefix();
  return createDeepside2LiveResearchExecutionController({
    state: createDeepside2ExecutionStateStore(),
    artifacts: createDeepside2PrivateBlobStore(),
    operations: createDeepside2LiveResearchOperations({
      ...defaultDeepside2LiveResearchSources,
      getVerifiedReceipt: createDeepside2PreviewReceiptSource(),
      recordProspective: recordDeepside2ProspectiveDiagnostics,
    }),
  });
}

async function liveResearchControllerForRuntime() {
  if (process.env.VERCEL_ENV === 'preview' && process.env.VERCEL) return previewLiveController();
  return controllerFor(assertLocalRuntime());
}

export async function submitDeepside2HistoricalSearch(query: string): Promise<Deepside2WebsiteJob> {
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';
  if (!normalizedQuery || normalizedQuery.length > 240) throw new Error('DEEPSIDE2_QUERY_INVALID');
  const rootDir = assertLocalRuntime();
  const requestedMarketIds = nbaResearchFilterForQuery(normalizedQuery, undefined).marketIds;
  const canonicalIds = requestedMarketIds === null ? null : [...requestedMarketIds].sort();
  const sourceBytes = encodeSearchInput(await loadArchive(rootDir), canonicalIds);
  const scopeHash = contentHash(encoder.encode(JSON.stringify(canonicalIds)));
  const controller = await historicalControllerFor(rootDir);
  const snapshot = await controller.submit({
    idempotencyKey: `retained-audit-v3-${DEEPSIDE2_RETAINED_AUDIT_RUN_ID}-${scopeHash}`,
    targetDate: '2026-12-08',
    sourceBytes,
  }, AbortSignal.timeout(30_000));
  return publicJob(snapshot);
}

function todayInNBAEasternTime(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function liveResearchNeedsRefresh(result: Deepside2LiveResearchResult, targetDate: string, now: number): boolean {
  const capturedAt = Date.parse(result.capturedAt);
  if (result.targetDate !== targetDate || !Number.isFinite(capturedAt) || capturedAt > now) {
    throw new Error('DEEPSIDE2_RESEARCH_FRESHNESS_INVALID');
  }
  if (result.sourceWindowStartedAt == null) return true;
  const startedAt = Date.parse(result.sourceWindowStartedAt);
  if (!Number.isFinite(startedAt) || startedAt > capturedAt) {
    throw new Error('DEEPSIDE2_RESEARCH_FRESHNESS_INVALID');
  }
  if (now - startedAt >= LIVE_RESEARCH_MAX_AGE_MS) return true;
  return result.games.some(game => {
    const tipoff = Date.parse(game.tipoff);
    if (!Number.isFinite(tipoff)) throw new Error('DEEPSIDE2_RESEARCH_FRESHNESS_INVALID');
    return game.status !== 'EXPIRED' && tipoff <= now;
  });
}

export async function submitDeepside2LiveResearchSearch(query: string, requestedDate?: string): Promise<Deepside2WebsiteJob> {
  const normalizedQuery = typeof query === 'string' ? query.trim() : '';
  if (!normalizedQuery || normalizedQuery.length > 240) throw new Error('DEEPSIDE2_QUERY_INVALID');
  const today = todayInNBAEasternTime();
  const targetDate = requestedDate ?? today;
  const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? Date.parse(`${targetDate}T00:00:00Z`) : NaN;
  if (!Number.isFinite(parsedDate) || new Date(parsedDate).toISOString().slice(0, 10) !== targetDate
    || targetDate < today) throw new Error('DEEPSIDE2_TARGET_DATE_INVALID');
  const sourceBytes = encodeDeepside2LiveInput(normalizedQuery, targetDate);
  const scopeHash = contentHash(encoder.encode(JSON.stringify([normalizedQuery, targetDate])));
  const controller = await liveResearchControllerForRuntime();
  let key = `live-research-v${DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION}-${scopeHash}`;
  const signal = AbortSignal.timeout(30_000);
  const prepared = await controller.prepare({ targetDate, sourceBytes }, signal);
  for (let refresh = 0; refresh < MAX_LIVE_RESEARCH_REFRESHES; refresh++) {
    let nextKey: string | null = null;
    for (let generation = 0; generation < MAX_LIVE_SEARCH_GENERATIONS; generation++) {
      const idempotencyKey = generation === 0 ? key : `${key}-retry-${generation}`;
      if (process.env.VERCEL_ENV === 'preview' && process.env.VERCEL) {
        await registerDeepside2PricingParent(targetDate, deepside2WorkJobId('LIVE_RESEARCH', idempotencyKey));
      }
      const snapshot = await prepared.submit(idempotencyKey);
      if (snapshot.record.status !== 'FAILED' && snapshot.record.status !== 'COMPLETED') return publicJob(snapshot);
      if (snapshot.record.paidAcquisition !== 'DISABLED' || snapshot.record.publication !== 'DISABLED') {
        throw new Error('DEEPSIDE2_RESEARCH_RETRY_UNSAFE');
      }
      if (snapshot.record.status === 'COMPLETED') {
        if (!snapshot.record.resultHash || !HASH.test(snapshot.record.resultHash)) {
          throw new Error('DEEPSIDE2_RESULT_HASH_INVALID');
        }
        const candidateKey = `live-research-refresh-${contentHash(encoder.encode(
          `${snapshot.record.jobId}:${snapshot.record.resultHash}`,
        ))}`;
        if (await controller.find(candidateKey)) {
          nextKey = candidateKey;
          break;
        }
        const read = await controller.read(snapshot.record.jobId, signal);
        if (!read?.result) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
        const result = parseDeepside2LiveResult(read.result);
        if (result.status === 'SOURCE_UNAVAILABLE') continue;
        if (!liveResearchNeedsRefresh(result, targetDate, Date.now())) return publicJob(snapshot);
        nextKey = candidateKey;
        break;
      }
    }
    if (!nextKey) throw new Error('DEEPSIDE2_RESEARCH_RETRY_LIMIT');
    key = nextKey;
  }
  throw new Error('DEEPSIDE2_RESEARCH_REFRESH_LIMIT');
}

export async function readDeepside2HistoricalSearch(jobId: string): Promise<Deepside2WebsiteJob | null> {
  if (!HASH.test(jobId)) throw new Error('DEEPSIDE2_JOB_ID_INVALID');
  if (jobId === DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId
    && (process.env.NODE_ENV === 'development'
      || process.env.VERCEL_ENV === 'preview' && Boolean(process.env.VERCEL))) {
    // Replay the immutable completed result; this path never starts historical processing.
    const file = await open(join(process.cwd(), DEEPSIDE2_RETAINED_HISTORICAL_RESULT.artifactPath),
      constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || info.size < 1 || info.size > DEEPSIDE2_RETAINED_AUDIT_COMPRESSED_BYTES) {
        throw new Error('DEEPSIDE2_RETAINED_RESULT_ARTIFACT_INVALID');
      }
      const bytes = await file.readFile();
      if (bytes.byteLength !== info.size || contentHash(bytes) !== DEEPSIDE2_RETAINED_HISTORICAL_RESULT.resultHash) {
        throw new Error('DEEPSIDE2_RETAINED_RESULT_HASH_MISMATCH');
      }
      const results = parseComputedResult(bytes, DEEPSIDE2_RETAINED_HISTORICAL_RESULT.sourceHash);
      if (results.schema !== RESULT_SCHEMA || results.requestedMarketIds !== null
        || results.views.BEST.candidateCount !== 575 || results.views.LOW_THRESHOLD.displayedCandidateCount !== 8
        || results.views.STRAIGHTS?.displayedCandidateCount !== 447) {
        throw new Error('DEEPSIDE2_RETAINED_RESULT_SCOPE_INVALID');
      }
      return {
        jobId,
        mode: 'HISTORICAL_ONLY',
        status: 'COMPLETED',
        phase: 'RECONCILED',
        revision: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.revision,
        targetDate: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate,
        results,
      };
    } finally {
      await file.close();
    }
  }
  const controller = await liveResearchControllerForRuntime();
  const read = await controller.read(jobId, AbortSignal.timeout(30_000));
  if (!read) return null;
  const base = publicJob(read.snapshot);
  if (read.result === null) return base;
  if (read.snapshot.record.mode === 'LIVE_RESEARCH') {
    // Website polling is the receipt trigger; it only queues retained-evidence work.
    if (process.env.VERCEL_ENV === 'preview' && process.env.VERCEL) {
      return refreshPricing(controller, read, AbortSignal.timeout(30_000));
    }
    const result = parseDeepside2LiveResult(read.result);
    return { ...base, liveResearch: expireDeepside2ResearchPrices(result, Date.now()) };
  }
  return { ...base, results: parseComputedResult(read.result, read.snapshot.record.sourceHash) };
}

async function readSavedPricing(
  controller: ReturnType<typeof createDeepside2LiveResearchExecutionController>,
  record: Deepside2ExecutionSnapshot['record'],
  original: Deepside2LiveResearchResult,
  signal: AbortSignal,
  options = { offset: 0, recover: true, includeResult: true },
): Promise<{ result: Deepside2LiveResearchResult | null; pricingRefresh?: Deepside2WebsiteJob['pricingRefresh'];
  pricingSnapshots: Deepside2PricingSnapshotPage }> {
  const originalReceipts = capturedPricingReceipts(original);
  const originalCount = originalReceipts.length ? 1 : 0;
  const history = await readPricingHistory(record.jobId, Math.max(0, options.offset - originalCount));
  const items: Deepside2PricingSnapshotPage['items'][number][] = [];
  if (originalCount && options.offset === 0) {
    if (!record.resultHash || !HASH.test(record.resultHash)) throw new Error('DEEPSIDE2_RESULT_HASH_INVALID');
    items.push({ snapshotJobId: record.jobId, status: 'COMPLETED', resultHash: record.resultHash, receipts: originalReceipts });
  }
  const capacity = DEEPSIDE2_PRICING_SNAPSHOT_PAGE_SIZE - items.length;
  const pricingSnapshots = { items, nextOffset: history.length > capacity
    ? options.offset + DEEPSIDE2_PRICING_SNAPSHOT_PAGE_SIZE : null };
  if (!history.length) return { result: null, pricingSnapshots };
  const inputsHash = record.phaseOutputs.inputsVerified;
  if (!inputsHash || !HASH.test(inputsHash)) throw new Error('DEEPSIDE2_LIVE_EVIDENCE_MANIFEST_MISSING');
  const source = await controller.readSource(record.sourceHash, signal);
  const query = readDeepside2LiveInputQuery(source, original.targetDate);
  const games = new Set(original.games.map(game => game.gameId));
  let pricingRefresh: Deepside2WebsiteJob['pricingRefresh'];
  let latest: Deepside2LiveResearchResult | null = null;
  for (const receipts of history.slice(0, capacity)) {
    if (receipts.some(receipt => !games.has(receipt.gameId))) throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
    const key = pricingKey(record.jobId, inputsHash, receipts);
    const sourceBytes = encodeDeepside2RepricingInput(query, original.targetDate, { inputsHash, receipts });
    // Recover a durable intent interrupted before queue creation. Never retry FAILED jobs.
    let snapshot = await controller.find(key);
    if (!snapshot && options.recover) {
      snapshot = await controller.submit({ idempotencyKey: key, targetDate: original.targetDate, sourceBytes }, signal);
    }
    if (!snapshot) {
      items.push({ snapshotJobId: deepside2WorkJobId('LIVE_RESEARCH', key),
        status: 'SUBMISSION_PENDING', resultHash: null, receipts });
      continue;
    }
    const expectedHash = contentHash(sourceBytes);
    if (snapshot.record.mode !== 'LIVE_RESEARCH' || snapshot.record.targetDate !== original.targetDate
      || snapshot.record.sourceHash !== expectedHash || snapshot.record.paidAcquisition !== 'DISABLED'
      || snapshot.record.publication !== 'DISABLED') throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
    if (snapshot.record.status === 'COMPLETED' && (!snapshot.record.resultHash || !HASH.test(snapshot.record.resultHash))) {
      throw new Error('DEEPSIDE2_RESULT_HASH_INVALID');
    }
    items.push({ snapshotJobId: snapshot.record.jobId, status: snapshot.record.status,
      resultHash: snapshot.record.resultHash ?? null, receipts });
    if (receipts === history[0] && snapshot.record.status !== 'COMPLETED') {
      pricingRefresh = snapshot.record.status === 'FAILED' ? 'FAILED' : 'PENDING';
    }
    if (snapshot.record.status !== 'COMPLETED' || !options.includeResult || latest) continue;
    const updated = await controller.read(snapshot.record.jobId, signal);
    if (!updated?.result) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
    latest = validatedPricingResult(updated.result, original.targetDate, receipts);
  }
  return { result: latest, pricingRefresh, pricingSnapshots };
}

function validatedPricingResult(bytes: Uint8Array, targetDate: string, receipts: PricingReceipts) {
  if (bytes.byteLength > DEEPSIDE2_MAX_ARTIFACT_BYTES) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
  const result = parseDeepside2LiveResult(bytes);
  if (result.targetDate !== targetDate || !Number.isFinite(Date.parse(result.capturedAt))
    || receipts.some(receipt => !result.games.some(game =>
      game.gameId === receipt.gameId && game.receiptHash === receipt.receiptHash))) {
    throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
  }
  return result;
}

function capturedPricingReceipts(result: Deepside2LiveResearchResult): PricingReceipts {
  const receipts = result.games.filter(game => game.receiptHash !== undefined)
    .map(game => ({ gameId: game.gameId, receiptHash: game.receiptHash! }))
    .sort((a, b) => a.gameId.localeCompare(b.gameId));
  return receipts.length ? parsePricingReceipts(receipts) : [];
}

/** Read-only archive listing: never submits or recovers queue work. */
export async function listDeepside2SavedPricingSnapshots(jobId: string, offset = 0) {
  if (!HASH.test(jobId)) throw new Error('DEEPSIDE2_JOB_ID_INVALID');
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000
    || offset % DEEPSIDE2_PRICING_SNAPSHOT_PAGE_SIZE !== 0) throw new Error('DEEPSIDE2_PRICING_OFFSET_INVALID');
  const controller = await liveResearchControllerForRuntime();
  const signal = AbortSignal.timeout(30_000);
  const read = await controller.read(jobId, signal);
  if (!read || read.snapshot.record.mode !== 'LIVE_RESEARCH' || !read.result) return null;
  const record = read.snapshot.record;
  if (record.paidAcquisition !== 'DISABLED' || record.publication !== 'DISABLED') {
    throw new Error('DEEPSIDE2_RESEARCH_RETRY_UNSAFE');
  }
  const original = parseDeepside2LiveResult(read.result);
  const saved = await readSavedPricing(controller, record, original, signal,
    { offset, recover: false, includeResult: false });
  return { jobId, pricingSnapshots: saved.pricingSnapshots };
}

/** One immutable snapshot, bound to this parent's durable intent. No repricing trigger. */
export async function readDeepside2SavedPricingSnapshot(jobId: string, snapshotJobId: string):
Promise<{ jobId: string; pricingSnapshot: Deepside2SavedPricingSnapshot } | null> {
  if (!HASH.test(jobId) || !HASH.test(snapshotJobId)) throw new Error('DEEPSIDE2_JOB_ID_INVALID');
  const controller = await liveResearchControllerForRuntime();
  const signal = AbortSignal.timeout(30_000);
  const parent = await controller.read(jobId, signal);
  if (!parent?.result || parent.snapshot.record.mode !== 'LIVE_RESEARCH') return null;
  const record = parent.snapshot.record;
  if (record.paidAcquisition !== 'DISABLED' || record.publication !== 'DISABLED') {
    throw new Error('DEEPSIDE2_RESEARCH_RETRY_UNSAFE');
  }
  if (snapshotJobId === jobId) {
    const original = parseDeepside2LiveResult(parent.result);
    const receipts = capturedPricingReceipts(original);
    if (!receipts.length) return null;
    return { jobId, pricingSnapshot: describePricingSnapshot(snapshotJobId, record.resultHash!, receipts,
      validatedPricingResult(parent.result, record.targetDate, receipts)) };
  }
  const read = await controller.read(snapshotJobId, signal);
  if (!read?.result || read.snapshot.record.mode !== 'LIVE_RESEARCH') return null;
  const original = parseDeepside2LiveResult(parent.result);
  const query = readDeepside2LiveInputQuery(await controller.readSource(record.sourceHash, signal), record.targetDate);
  const sourceBytes = await controller.readSource(read.snapshot.record.sourceHash, signal);
  let input: { repricing?: { inputsHash?: string; receipts?: unknown } };
  try { input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes)); }
  catch { throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID'); }
  const receipts = parsePricingReceipts(input?.repricing?.receipts);
  const inputsHash = record.phaseOutputs.inputsVerified;
  if (!inputsHash || !HASH.test(inputsHash) || input.repricing?.inputsHash !== inputsHash
    || read.snapshot.record.targetDate !== record.targetDate
    || read.snapshot.record.paidAcquisition !== 'DISABLED' || read.snapshot.record.publication !== 'DISABLED'
    || receipts.some(receipt => !original.games.some(game => game.gameId === receipt.gameId))
    || contentHash(encodeDeepside2RepricingInput(query, record.targetDate, { inputsHash, receipts }))
      !== read.snapshot.record.sourceHash
    || (await controller.find(pricingKey(jobId, inputsHash, receipts)))?.record.jobId !== snapshotJobId) {
    throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
  }
  const member = await kvEvalReadOnly<unknown>("return redis.call('ZSCORE', KEYS[1], ARGV[1])",
    [`${PRICING_HISTORY_PREFIX}${jobId}`], [JSON.stringify(receipts)]);
  if (member === null) return null;
  if ((typeof member !== 'string' && typeof member !== 'number') || !Number.isFinite(Number(member))) {
    throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
  }
  const result = validatedPricingResult(read.result, record.targetDate, receipts);
  return { jobId, pricingSnapshot: describePricingSnapshot(snapshotJobId, read.snapshot.record.resultHash!, receipts, result) };
}

function describePricingSnapshot(
  snapshotJobId: string, resultHash: string, receipts: PricingReceipts, result: Deepside2LiveResearchResult,
): Deepside2SavedPricingSnapshot {
  const now = Date.now();
  let expiredPriceCount = 0, unexpiredPriceCount = 0;
  for (const game of result.games) {
    const prices = [...game.gamePricedResearch ?? [], ...game.playerMarkets.flatMap(player =>
      player.markets.flatMap(market => market.pricedResearch ?? []))];
    for (const price of prices) {
      const expires = Date.parse(price.expiresAt);
      if (!Number.isFinite(expires)) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
      if (expires <= now) expiredPriceCount++; else unexpiredPriceCount++;
    }
  }
  return {
    snapshotJobId, resultHash, capturedAt: result.capturedAt, receipts,
    asOf: new Date(now).toISOString(), expiredPriceCount, unexpiredPriceCount, ranking: 'DISABLED',
    freshness: expiredPriceCount ? unexpiredPriceCount ? 'PARTIALLY_EXPIRED' : 'EXPIRED'
      : unexpiredPriceCount ? 'UNEXPIRED_AT_READ' : 'NO_PRICES',
    liveResearch: result,
  };
}

export async function refreshDeepside2LiveResearchPricing(jobId: string): Promise<Deepside2WebsiteJob | null> {
  if (!HASH.test(jobId)) throw new Error('DEEPSIDE2_JOB_ID_INVALID');
  const controller = await liveResearchControllerForRuntime();
  const signal = AbortSignal.timeout(30_000);
  const read = await controller.read(jobId, signal);
  if (!read) return null;
  return refreshPricing(controller, read, signal);
}

async function refreshPricing(
  controller: ReturnType<typeof createDeepside2LiveResearchExecutionController>,
  read: NonNullable<Awaited<ReturnType<typeof controller.read>>>,
  signal: AbortSignal,
): Promise<Deepside2WebsiteJob> {
  const jobId = read.snapshot.record.jobId;
  const base = publicJob(read.snapshot);
  if (read.snapshot.record.mode !== 'LIVE_RESEARCH' || !read.result) return base;
  const result = parseDeepside2LiveResult(read.result);
  if (process.env.VERCEL_ENV !== 'preview' || !process.env.VERCEL) {
    return { ...base, liveResearch: expireDeepside2ResearchPrices(result, Date.now()) };
  }
  if (read.snapshot.record.paidAcquisition !== 'DISABLED' || read.snapshot.record.publication !== 'DISABLED') {
    throw new Error('DEEPSIDE2_RESEARCH_RETRY_UNSAFE');
  }
  const saved = await readSavedPricing(controller, read.snapshot.record, result, signal);
  let pricingSnapshots = saved.pricingSnapshots;
  const current = () => ({ ...base, liveResearch: expireDeepside2ResearchPrices(saved.result ?? result, Date.now()),
    pricingSnapshots,
    ...(saved.pricingRefresh ? { pricingRefresh: saved.pricingRefresh } : {}) });
  if (result.status === 'SOURCE_UNAVAILABLE' || liveResearchNeedsRefresh(result, result.targetDate, Date.now())) return current();
  const inputsHash = read.snapshot.record.phaseOutputs.inputsVerified;
  if (!inputsHash || !HASH.test(inputsHash)) throw new Error('DEEPSIDE2_LIVE_EVIDENCE_MANIFEST_MISSING');
  let rows: Awaited<ReturnType<typeof listPermanentPurchasedResearchByDate>>;
  try {
    rows = await listPermanentPurchasedResearchByDate(result.targetDate);
  } catch (error) {
    const code = error instanceof Error && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)
      ? error.message : 'INDEX_UNAVAILABLE';
    console.error('[deepside2-pricing-refresh]', code);
    return { ...current(), pricingRefresh: 'UNAVAILABLE' };
  }
  const now = Date.now();
  const receipts: PricingReceipts = [];
  for (const game of result.games) {
    if (game.status === 'EXPIRED' || Date.parse(game.tipoff) <= now) continue;
    const candidates = rows.filter(row => row.gameId === game.gameId
      && Date.parse(row.capturedAt) <= now && now - Date.parse(row.capturedAt) < 300_000);
    if (new Set(candidates.map(row => row.eventId)).size > 1) throw new Error('DEEPSIDE2_RECEIPT_EVENT_AMBIGUOUS');
    const selected = candidates.sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt)
      || a.runId.localeCompare(b.runId))[0];
    if (selected) receipts.push({ gameId: game.gameId, receiptHash: selected.receiptKey });
  }
  receipts.sort((a, b) => a.gameId.localeCompare(b.gameId));
  if (!receipts.some(receipt => result.games.find(game => game.gameId === receipt.gameId)?.receiptHash !== receipt.receiptHash)) {
    return current();
  }
  const key = pricingKey(jobId, inputsHash, receipts);
  const source = await controller.readSource(read.snapshot.record.sourceHash, signal);
  const query = readDeepside2LiveInputQuery(source, result.targetDate);
  const sourceBytes = encodeDeepside2RepricingInput(query, result.targetDate, { inputsHash, receipts });
  let pricing = await controller.find(key);
  if (!pricing) {
    const prepared = await controller.prepare({
      targetDate: result.targetDate,
      sourceBytes,
    }, signal);
    // Persist the parent link before queue creation, closing the crash/orphan window.
    await rememberPricing(jobId, receipts);
    pricing = await prepared.submit(key);
  } else {
    if (pricing.record.mode !== 'LIVE_RESEARCH' || pricing.record.targetDate !== result.targetDate
      || pricing.record.sourceHash !== contentHash(sourceBytes) || pricing.record.paidAcquisition !== 'DISABLED'
      || pricing.record.publication !== 'DISABLED') throw new Error('DEEPSIDE2_PRICING_HISTORY_INVALID');
    await rememberPricing(jobId, receipts);
  }
  pricingSnapshots = (await readSavedPricing(controller, read.snapshot.record, result, signal,
    { offset: 0, recover: false, includeResult: false })).pricingSnapshots;
  if (pricing.record.status === 'FAILED') return { ...current(), pricingRefresh: 'FAILED' };
  if (pricing.record.status !== 'COMPLETED') return { ...current(), pricingRefresh: 'PENDING' };
  const updated = await controller.read(pricing.record.jobId, signal);
  if (!updated?.result) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
  const repriced = validatedPricingResult(updated.result, result.targetDate, receipts);
  return { ...base, pricingSnapshots, liveResearch: expireDeepside2ResearchPrices(repriced, Date.now()) };
}

export async function runDeepside2LocalHistoricalScheduler(
  options: Readonly<{ signal: AbortSignal; onError: (error: unknown) => void; intervalMs?: number }>,
): Promise<void> {
  const rootDir = assertLocalRuntime();
  const controller = await controllerFor(rootDir);
  await runDeepside2HistoricalScheduler(controller, options);
}

async function runPreviewPricingPass(controller: Awaited<ReturnType<typeof previewLiveController>>, date: string) {
  const { revision, jobIds } = await nextDeepside2PricingParents(date);
  for (const jobId of jobIds) {
    const signal = AbortSignal.timeout(30_000);
    const read = await controller.read(jobId, signal);
    if (!read || read.snapshot.record.status !== 'COMPLETED') continue;
    if (read.snapshot.record.mode !== 'LIVE_RESEARCH' || read.snapshot.record.targetDate !== date || !read.result) {
      throw new Error('DEEPSIDE2_PRICING_PARENT_INVALID');
    }
    const refreshed = await refreshPricing(controller, read, signal);
    if (refreshed.pricingRefresh !== 'UNAVAILABLE') await markDeepside2PricingParent(date, jobId, revision);
  }
}

export async function runDeepside2PreviewPricingPass(date: string): Promise<void> {
  await runPreviewPricingPass(await previewLiveController(), date);
}

export async function runDeepside2PreviewWorkerPass(leaseMs = 30_000) {
  const controller = await previewLiveController();
  const results = await controller.runWorkerPass(createDeepside2OwnerToken(), 1, leaseMs);
  try {
    const today = todayInNBAEasternTime();
    const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    for (const date of [today, tomorrow]) await runPreviewPricingPass(controller, date);
  } catch (error) {
    const code = error instanceof Error && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)
      ? error.message : 'DEEPSIDE2_PRICING_WORKER_FAILED';
    console.error('[deepside2-pricing-worker]', code);
  }
  return results;
}

function publicJob(snapshot: Deepside2ExecutionSnapshot): Deepside2WebsiteJob {
  return {
    jobId: snapshot.record.jobId,
    mode: snapshot.record.mode,
    status: snapshot.record.status,
    phase: snapshot.record.phase,
    revision: snapshot.record.revision,
    targetDate: snapshot.record.targetDate,
  };
}
