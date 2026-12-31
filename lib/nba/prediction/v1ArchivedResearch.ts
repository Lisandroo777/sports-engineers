import { createHash } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { readNBAArchivedSourceCaptures, restoreNBAArchivedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from './v1ReceiptBlobAdapter';
import { readPermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { resolveV1RunReceipt } from './v1RunReceiptReference';
import { readV1HistoricalSingleGameReceipt, type V1SingleGamePlan } from './v1SingleGameReceipt';
import { requireArchivedAcquisitionReadiness, selectPreparedReceiptProps } from './v1PreparedAcquisitionReadiness';
import { createV1RunLease, type V1RunLease } from './v1RunLease';
import { V1ArchivedBatchCheckpoint } from './v1ArchivedBatchCheckpoint';
import { runV1ArchivedResearchBatches, V1_ARCHIVED_REPORT_CHECKPOINT_VERSION } from './v1ArchivedResearchBatches';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import type { V1RegistryRedis } from './v1HostedRegistry';
import { validateHistoricalReplay } from '../historicalReplayPresentation';
import { decodeFinderArchive, encodeFinderArchive } from './finderArchiveCodec';
import { selectFreshFinderReceiptCandidates } from './freshFinderReceipt';
import type { NBACandidate } from '../../finder/nbaEngine';
import type { HistoricalCandidate, HistoricalReplayReport } from '../historicalReplayPresentation';

const RUN = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const REPORT_REFERENCE_SCHEMA = 'deepside-archived-report-reference/1';
const MAX_ARCHIVED_REPORT_CANDIDATES = 10_000;
const MAX_ARCHIVED_REPORT_BYTES = 128 * 1024 * 1024;

function historicalCandidate(candidate: NBACandidate) {
  return { id: candidate.id, playerName: candidate.playerName,
    playerId: candidate.playerId, team: candidate.team, opponent: candidate.opponent, market: candidate.market,
    marketLabel: candidate.marketLabel, line: candidate.line, side: candidate.side, book: candidate.book,
    oddsAmerican: candidate.oddsAmerican, priceTimestamp: candidate.priceTimestamp ?? '', historicalReplay: true as const,
    currentRecommendation: false as const, prospectivePrediction: false as const, injuryEvidence: candidate.injuryEvidence,
    history: candidate.history, howItLoses: candidate.howItLoses,
    matchupEvidence: (candidate.researchContext?.evidence ?? []).map(item => ({ id: item.id, state: item.state,
      detail: item.detail, sourceRefs: item.sourceRefs, missingReasons: item.missingReasons })),
    nbaPrediction: candidate.nbaPrediction ? { expectedStat: candidate.nbaPrediction.expectedStat,
      expectedMinutes: candidate.nbaPrediction.expectedMinutes, minutesUncertainty: candidate.nbaPrediction.minutesUncertainty,
      statUncertainty: candidate.nbaPrediction.statUncertainty, sampleSize: candidate.nbaPrediction.sampleSize,
      probabilities: candidate.nbaPrediction.probabilities, validationStatus: candidate.nbaPrediction.validationStatus,
      reasons: candidate.nbaPrediction.reasons, contextMissing: candidate.nbaPrediction.contextMissing,
      opportunitiesUsed: candidate.nbaPrediction.opportunitiesUsed, expectedValuePercent: null,
      eligibleForReview: false as const, valueQualified: false as const } : null };
}

async function historicalCandidateDigest(candidates: HistoricalCandidate[]) {
  const hash = createHash('sha256');
  let total = 0;
  for (const candidate of candidates) {
    const bytes = Buffer.from(JSON.stringify(candidate));
    total += bytes.length;
    if (total > MAX_ARCHIVED_REPORT_BYTES) throw new Error('V1_ARCHIVED_RESEARCH_LIMIT');
    hash.update(`${bytes.length}:`).update(bytes);
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return hash.digest('hex');
}

type Dependencies = { archive: V1ReceiptArchive; redis: V1RegistryRedis; leaseStore: V1RunLease;
  readIndex: typeof readPermanentPurchasedResearch; onBatch?: () => Promise<void> };

async function prepareArchivedResearch(runId: string, date: string, dependencies?: Pick<Dependencies, 'archive' | 'redis' | 'readIndex'>) {
  if (!RUN.test(runId) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  const archive = dependencies?.archive ?? createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  const redis = dependencies?.redis ?? { execute: (script: string, keys: string[], args: Array<string | number>) => kvEval(script, keys, args) };
  const [index, reference] = await Promise.all([(dependencies?.readIndex ?? readPermanentPurchasedResearch)(runId), resolveV1RunReceipt(redis, archive, runId)]);
  if (!index || !reference || reference.status !== 'SETTLED' || index.acquisitionDate !== date
    || index.planKey !== reference.planKey || index.receiptKey !== reference.receiptKey || !index.publicEvidenceKey
    || index.cost !== reference.cost) throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  const [planBytes, evidenceBytes] = await Promise.all([archive.read(index.planKey), archive.read(index.publicEvidenceKey)]);
  if (!(planBytes instanceof Uint8Array) || sha(planBytes) !== index.planKey || !(evidenceBytes instanceof Uint8Array)
    || sha(evidenceBytes) !== index.publicEvidenceKey) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
  if (plan.slateDate !== date || plan.games?.length !== 1 || plan.games[0].gameId !== index.gameId
    || plan.games[0].eventId !== index.eventId) throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  const receipt = await readV1HistoricalSingleGameReceipt(archive, index.receiptKey, plan);
  const asOf = Date.parse(receipt.receipt.observedAt);
  const evidence = await restoreNBAArchivedPublicEvidence(evidenceBytes, date, asOf);
  const provisionalAvailability = plan.researchPolicy === 'PROVISIONAL_AVAILABILITY_V2';
  const selection = requireArchivedAcquisitionReadiness(evidence, date, index.gameId, plan.markets, provisionalAvailability);
  const props = selectPreparedReceiptProps(receipt.props, selection);
  const input = { runId, date, gameId: index.gameId, eventId: index.eventId, planKey: index.planKey,
    receiptKey: index.receiptKey, evidenceKey: index.publicEvidenceKey, evidence, provisionalAvailability,
    receipt: { sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT' as const, events: [{ id: index.eventId,
      homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam, commenceTime: plan.games[0].providerStart }],
      propsByEventId: { [index.eventId]: props } } };
  return { archive, redis, index, plan, receipt, asOf, evidence, input };
}

export async function inspectV1ArchivedResearch(runId: string, date: string,
  dependencies?: Pick<Dependencies, 'archive' | 'redis' | 'readIndex'>) {
  const prepared = await prepareArchivedResearch(runId, date, dependencies);
  const checkpoint = new V1ArchivedBatchCheckpoint(prepared.archive, prepared.redis.execute as typeof kvEval);
  const result = await runV1ArchivedResearchBatches(prepared.input, checkpoint, null, 0, undefined, false);
  const report = result.status === 'COMPLETE' ? await readV1ArchivedResearchReport(runId, dependencies) : null;
  return { status: report ? 'COMPLETE' as const : 'IN_PROGRESS' as const, runId, date,
    totalPlayers: result.totalPlayers, completedPlayers: result.completedPlayers, candidates: result.candidateCount,
    historical: true as const, fresh: false as const, paidRequestsMade: false as const };
}

export async function resumeV1ArchivedResearch(runId: string, date: string, maximumNewPlayers = 2,
  dependencies?: Dependencies) {
  const { archive, redis, index, plan, receipt, asOf, evidence, input } = await prepareArchivedResearch(runId, date, dependencies);
  const leaseStore = dependencies?.leaseStore ?? createV1RunLease();
  const lease = await leaseStore.acquire(runId, 120000);
  if (!lease) throw new Error('V1_RECOVERY_BUSY');
  let lost = false;
  let renewal: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal.then(async () => { if (!lost && !await leaseStore.renew(runId, lease, 120000)) lost = true; })
      .catch(() => { lost = true; });
  }, 30000);
  try {
    const checkpoint = new V1ArchivedBatchCheckpoint(archive, redis.execute as typeof kvEval);
    const result = await runV1ArchivedResearchBatches(input, checkpoint, lease, maximumNewPlayers, dependencies?.onBatch, false);
    if (lost) throw new Error('V1_RECOVERY_LEASE_LOST');
    if (result.status === 'COMPLETE') {
      const { publicCaptures } = readNBAArchivedSourceCaptures(evidence, date);
      const header = { schema: 'deepside-isolated-historical-replay/1', status: 'UNVALIDATED', current: false,
        prospectivePrediction: false, runId, receiptSha256: index.receiptKey, evidenceSha256: index.publicEvidenceKey,
        generatedAt: new Date().toISOString(), receiptObservedAt: receipt.receipt.observedAt,
        outcomes: (receipt.receipt.data.bookmakers ?? []).flatMap(book => book.markets ?? []).reduce((count, market) => count + (market.outcomes ?? []).length, 0),
        event: { homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam, commenceTime: plan.games[0].providerStart },
        preparation: { sourceObservations: publicCaptures.map(capture => ({ url: capture.url, observedAt: capture.completedAt, sha256: capture.sha256 })) } };
      let historicalCandidates: ReturnType<typeof historicalCandidate>[] | null = [];
      const candidateHash = createHash('sha256');
      let retainedCandidates: NBACandidate[] | null = [];
      let retainedBytes = 0;
      let historicalBytes = 0;
      let historicalCount = 0;
      const completed = await runV1ArchivedResearchBatches(input, checkpoint, null, 0, undefined, false, candidate => {
        const historical = historicalCandidate(candidate);
        validateHistoricalReplay({ ...header, historicalCandidates: [historical] }, MAX_ARCHIVED_REPORT_CANDIDATES);
        const encoded = Buffer.from(JSON.stringify(historical));
        candidateHash.update(`${encoded.length}:`).update(encoded);
        historicalBytes += encoded.length;
        if (++historicalCount > MAX_ARCHIVED_REPORT_CANDIDATES) throw new Error('V1_ARCHIVED_RESEARCH_LIMIT');
        if (historicalCandidates) {
          if (historicalBytes > MAX_ARCHIVED_REPORT_BYTES) historicalCandidates = null;
          else historicalCandidates.push(historical);
        }
        if (retainedCandidates) {
          retainedBytes += Buffer.byteLength(JSON.stringify(candidate));
          if (retainedBytes > 64 * 1024 * 1024 || retainedCandidates.length >= 512) retainedCandidates = null;
          else retainedCandidates.push(candidate);
        }
      });
      if (completed.status !== 'COMPLETE' || !historicalCount || completed.candidateCount !== historicalCount
        || completed.candidateCount !== result.candidateCount) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
      const candidateDigest = candidateHash.digest('hex');
      result.candidates = retainedCandidates ?? [];
      const reportScope = { runId, planKey: index.planKey, receiptKey: index.receiptKey, evidenceKey: input.evidenceKey,
        player: '__REPORT__', modelVersion: V1_ARCHIVED_REPORT_CHECKPOINT_VERSION };
      let bytes = await checkpoint.read(reportScope);
      let verifiedReport: HistoricalReplayReport | null = null;
      if (!bytes) {
        verifiedReport = validateHistoricalReplay({ ...header, historicalCandidates: historicalCandidates ?? [] }, MAX_ARCHIVED_REPORT_CANDIDATES);
        if (historicalCandidates) {
          try { bytes = encodeFinderArchive(verifiedReport); }
          catch (error) {
            if (!(error instanceof Error) || !['FINDER_ARCHIVE_INVALID:EXPANDED_NODES',
              'FINDER_ARCHIVE_INVALID:EXPANDED_BYTES'].includes(error.message)) throw error;
          }
        }
        if (!bytes) bytes = encodeFinderArchive({ schema: REPORT_REFERENCE_SCHEMA, header, candidateCount: historicalCount,
          candidateDigest });
        await checkpoint.save(reportScope, bytes, lease);
        const confirmed = await checkpoint.read(reportScope);
        if (!confirmed || sha(confirmed) !== sha(bytes)) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
      }
      const decoded = decodeFinderArchive<Record<string, unknown>>(bytes);
      if (decoded.schema === REPORT_REFERENCE_SCHEMA) {
        if (Object.keys(decoded).sort().join(',') !== 'candidateCount,candidateDigest,header,schema'
          || decoded.candidateCount !== historicalCount || decoded.candidateDigest !== candidateDigest
          || !decoded.header || typeof decoded.header !== 'object' || Array.isArray(decoded.header)
          || 'historicalCandidates' in decoded.header || !('evidenceSha256' in decoded.header)
          || decoded.header.evidenceSha256 !== index.publicEvidenceKey) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
        verifiedReport = validateHistoricalReplay({ ...decoded.header, historicalCandidates: [] }, MAX_ARCHIVED_REPORT_CANDIDATES);
      }
      const report = verifiedReport ?? (await readArchivedReport(runId,
        { archive, redis, readIndex: dependencies?.readIndex ?? readPermanentPurchasedResearch }))?.report;
      if (!report) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
      if (lost || report.runId !== runId || report.receiptSha256 !== index.receiptKey) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
    }
    return { ...result, candidatesCollected: result.candidates.length === result.candidateCount,
      runId, date, asOf, historical: true as const, fresh: false as const, noRetry: true as const };
  } finally {
    clearInterval(timer);
    await renewal;
    await leaseStore.release(runId, lease).catch(() => false);
  }
}

export async function readV1ArchivedResearchReport(runId: string, dependencies?: Pick<Dependencies, 'archive' | 'redis' | 'readIndex'>) {
  return (await readArchivedReport(runId, dependencies))?.report ?? null;
}

// The visitor must only accumulate temporary data; the reference is authenticated after the final candidate.
export async function visitV1CompletedArchivedResearch(runId: string, date: string,
  visit: (candidate: NBACandidate) => Promise<void> | void,
  dependencies?: Pick<Dependencies, 'archive' | 'redis' | 'readIndex'>) {
  const prepared = await prepareArchivedResearch(runId, date, dependencies);
  const { archive, redis, index, input, receipt, plan } = prepared;
  const checkpoint = new V1ArchivedBatchCheckpoint(archive, redis.execute as typeof kvEval);
  const bytes = await checkpoint.read({ runId, planKey: index.planKey, receiptKey: index.receiptKey,
    evidenceKey: index.publicEvidenceKey!, player: '__REPORT__', modelVersion: V1_ARCHIVED_REPORT_CHECKPOINT_VERSION });
  if (!bytes) return null;
  const decoded = decodeFinderArchive<Record<string, unknown>>(bytes);
  const reference = decoded.schema === REPORT_REFERENCE_SCHEMA;
  let report: HistoricalReplayReport;
  let expectedCount: number;
  let expectedIds: Set<string> | null = null;
  if (reference) {
    if (Object.keys(decoded).sort().join(',') !== 'candidateCount,candidateDigest,header,schema'
      || !Number.isSafeInteger(decoded.candidateCount) || (decoded.candidateCount as number) < 1
      || (decoded.candidateCount as number) > MAX_ARCHIVED_REPORT_CANDIDATES
      || typeof decoded.candidateDigest !== 'string' || !/^[a-f0-9]{64}$/.test(decoded.candidateDigest)
      || !decoded.header || typeof decoded.header !== 'object' || Array.isArray(decoded.header)
      || 'historicalCandidates' in decoded.header) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
    report = validateHistoricalReplay({ ...decoded.header, historicalCandidates: [] }, MAX_ARCHIVED_REPORT_CANDIDATES);
    expectedCount = decoded.candidateCount as number;
  } else {
    report = validateHistoricalReplay(decoded, MAX_ARCHIVED_REPORT_CANDIDATES);
    expectedIds = new Set(report.historicalCandidates.map(candidate => candidate.id));
    expectedCount = report.historicalCandidates.length;
    if (!expectedCount || expectedIds.size !== expectedCount) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  }
  const analyzedAt = Date.parse(report.generatedAt);
  if (report.runId !== runId || report.receiptSha256 !== index.receiptKey
    || !('evidenceSha256' in report) || report.evidenceSha256 !== index.publicEvidenceKey
    || !Number.isFinite(analyzedAt) || analyzedAt < Date.parse(receipt.receipt.observedAt) || analyzedAt > Date.now()) {
    throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  }
  const digest = createHash('sha256');
  const completed = await runV1ArchivedResearchBatches(input, checkpoint, null, 0, undefined, false, async candidate => {
    if (candidate.gameId !== index.gameId || candidate.eventId !== index.eventId
      || candidate.nbaPrediction != null && candidate.nbaPrediction.modelVersion !== 'NBA_MODEL_V1'
      || expectedIds && !expectedIds.delete(candidate.id)) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
    if (reference) {
      const historical = historicalCandidate(candidate);
      validateHistoricalReplay({ ...decoded.header as object, historicalCandidates: [historical] }, MAX_ARCHIVED_REPORT_CANDIDATES);
      const encoded = Buffer.from(JSON.stringify(historical));
      digest.update(`${encoded.length}:`).update(encoded);
    }
    await visit(candidate);
  });
  if (completed.status !== 'COMPLETE' || completed.candidateCount !== expectedCount
    || expectedIds?.size || reference && digest.digest('hex') !== decoded.candidateDigest) {
    throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  }
  return { runId, manifestHash: sha(bytes), plan, receipt, analyzedAt: report.generatedAt,
    candidateCount: completed.candidateCount };
}

async function readArchivedReport(runId: string, dependencies?: Pick<Dependencies, 'archive' | 'redis' | 'readIndex'>) {
  if (!RUN.test(runId)) throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  const index = await (dependencies?.readIndex ?? readPermanentPurchasedResearch)(runId);
  if (!index?.publicEvidenceKey) return null;
  const archive = dependencies?.archive ?? createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  const checkpoint = new V1ArchivedBatchCheckpoint(archive, dependencies?.redis.execute as typeof kvEval | undefined);
  const bytes = await checkpoint.read({ runId, planKey: index.planKey, receiptKey: index.receiptKey,
    evidenceKey: index.publicEvidenceKey, player: '__REPORT__', modelVersion: V1_ARCHIVED_REPORT_CHECKPOINT_VERSION });
  if (!bytes) return null;
  const decoded = decodeFinderArchive<Record<string, unknown>>(bytes);
  let report: HistoricalReplayReport;
  let recovered: { prepared: Awaited<ReturnType<typeof prepareArchivedResearch>> } | undefined;
  if (decoded.schema === REPORT_REFERENCE_SCHEMA) {
    if (Object.keys(decoded).sort().join(',') !== 'candidateCount,candidateDigest,header,schema'
      || !Number.isSafeInteger(decoded.candidateCount) || (decoded.candidateCount as number) < 1
      || (decoded.candidateCount as number) > MAX_ARCHIVED_REPORT_CANDIDATES || typeof decoded.candidateDigest !== 'string'
      || !/^[a-f0-9]{64}$/.test(decoded.candidateDigest) || !decoded.header || typeof decoded.header !== 'object'
      || Array.isArray(decoded.header) || 'historicalCandidates' in decoded.header) {
      throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
    }
    const prepared = await prepareArchivedResearch(runId, index.acquisitionDate, dependencies);
    const historicalCandidates: ReturnType<typeof historicalCandidate>[] = [];
    let historicalBytes = 0;
    const completed = await runV1ArchivedResearchBatches(prepared.input, checkpoint, null, 0, undefined, false, candidate => {
      const historical = historicalCandidate(candidate);
      historicalBytes += Buffer.byteLength(JSON.stringify(historical));
      if (historicalCandidates.length >= MAX_ARCHIVED_REPORT_CANDIDATES || historicalBytes > MAX_ARCHIVED_REPORT_BYTES) {
        throw new Error('V1_ARCHIVED_RESEARCH_LIMIT');
      }
      historicalCandidates.push(historical);
    });
    if (completed.status !== 'COMPLETE' || completed.candidateCount !== decoded.candidateCount) {
      throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
    }
    report = validateHistoricalReplay({ ...decoded.header, historicalCandidates }, MAX_ARCHIVED_REPORT_CANDIDATES);
    if (await historicalCandidateDigest(report.historicalCandidates) !== decoded.candidateDigest) {
      throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
    }
    recovered = { prepared };
  } else {
    report = validateHistoricalReplay(decoded, MAX_ARCHIVED_REPORT_CANDIDATES);
  }
  if (report.runId !== runId || report.receiptSha256 !== index.receiptKey) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  return { report, reportHash: sha(bytes), recovered };
}

export async function readV1CompletedArchivedResearch(runId: string, date: string,
  dependencies?: Pick<Dependencies, 'archive' | 'redis' | 'readIndex'>, mode: 'full' | 'presentation' = 'full') {
  const stored = await readArchivedReport(runId, dependencies);
  if (!stored) return null;
  const { archive, redis, index, plan, receipt, input } = stored.recovered?.prepared
    ?? await prepareArchivedResearch(runId, date, dependencies);
  if (index.acquisitionDate !== date) throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  const checkpoint = new V1ArchivedBatchCheckpoint(archive, redis.execute as typeof kvEval);
  let presentationBytes = 0;
  const presentationCandidates: NBACandidate[] = [];
  const completed = mode === 'full' ? await runV1ArchivedResearchBatches(input, checkpoint, null, 0)
    : await runV1ArchivedResearchBatches(input, checkpoint, null, 0, undefined, false, candidate => {
      // The complete model inputs remain in the authenticated player chunks.
      const presentation = { ...candidate, nbaProjectionInput: null };
      presentationBytes += Buffer.byteLength(JSON.stringify(presentation));
      if (presentationBytes > MAX_ARCHIVED_REPORT_BYTES) throw new Error('V1_ARCHIVED_RESEARCH_LIMIT');
      presentationCandidates.push(presentation);
    });
  const candidates = mode === 'full' ? completed.candidates : presentationCandidates;
  const report = stored.report;
  const analyzedAt = Date.parse(report.generatedAt);
  const reportIds = new Set(report.historicalCandidates.map(candidate => candidate.id));
  if (completed.status !== 'COMPLETE' || completed.candidateCount !== reportIds.size
    || reportIds.size !== report.historicalCandidates.length || !reportIds.size
    || !Number.isFinite(analyzedAt) || analyzedAt < Date.parse(receipt.receipt.observedAt) || analyzedAt > Date.now()
    || !('evidenceSha256' in report) || report.evidenceSha256 !== index.publicEvidenceKey
    || candidates.length !== completed.candidateCount || candidates.some(candidate => !reportIds.delete(candidate.id)
      || candidate.gameId !== index.gameId || candidate.eventId !== index.eventId
      || candidate.nbaPrediction != null && candidate.nbaPrediction.modelVersion !== 'NBA_MODEL_V1') || reportIds.size !== 0) {
    throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  }
  const selected = selectFreshFinderReceiptCandidates(candidates, receipt.receipt, receipt.expected, analyzedAt);
  return { runId, manifestHash: stored.reportHash, artifactFormat: 'ARCHIVED_BATCH_REPORT' as const,
    plan, receipt, finderDocument: { result: { nbaCandidates: candidates } },
    analyzedAt: report.generatedAt, candidatesWithFreshQuotesAtAnalysis: selected.candidates.length,
    expiredQuoteCandidatesAtAnalysis: selected.omitted };
}