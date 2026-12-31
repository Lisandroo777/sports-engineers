import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { gzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { runNBAFinderDeepSearch, type NBAFinderSummary, type NBACandidate } from '../../finder/nbaEngine';
import { hasNBAPreparedOfficialCapture, prepareNBAStrictPublicEvidence, readNBAPreparedSourceCaptures,
  nbaArchivedEvidenceAsOf, readNBAArchivedPublicEvidence, readNBAArchivedSourceCaptures,
  readNBAPreparedGameParticipation, readNBAStrictPublicEvidence, serializeNBAStrictPublicEvidence,
  restoreNBAStrictPublicEvidence,
  restoreNBAArchivedPublicEvidence, isNBAArchivedPublicEvidence,
  type NBAArchivedPublicEvidence, type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { type OfficialInjuryEvidenceCapture } from './finderOfficialInjuries';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { resolvePreparedFinderHistory } from './preparedFinderHistory';
import { nbaResearchReceiptToProps, nbaResearchSlateDate } from './researchReceipt';
import type { V1SingleGamePlan } from './v1SingleGameReceipt';
import { readV1MixedGameReceipt } from './v1RetainedReceipts';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import { V1HostedStreamingCoordinator, disposeStreamingArtifacts, verifiedSpool, type V1HostedStreamingArchive, type V1HostedStreamingArtifact,
  type V1HostedStreamingDependencies } from './v1HostedStreamingCoordinator';
import type { V1HostedRegistry } from './v1HostedRegistry';
import type { V1CaptureCheckpoint } from './v1CaptureCheckpoint';
import type { V1RunLeaseOwnership } from './v1RunLease';
import type { V1DurableStreamingPublication, V1PublicationBinding, V1PublicationStreamArtifact } from './v1DurablePublication';
import { resolveNBAMatchup } from '../presentation/matchup';
import type { NBAMatchup } from '../presentation/types';
import { withManualRunStage } from '../manualRunDiagnostics';
import { requireArchivedAcquisitionReadiness, requirePreparedAcquisitionReadiness, selectPreparedReceiptProps } from './v1PreparedAcquisitionReadiness';
import { createArchivedPlayerAvailabilityResolver, createPreparedPlayerAvailabilityResolver } from './preparedPlayerAvailability';
import { canResearchPlayerAvailability } from './playerAvailability';
import { encodeFinderResearchDocument, readFinderResearchDocument, type FinderResearchDocument } from './finderResearchDocument';
import { appendV1FinderProgressHistory, createV1FinderProgress, iterateV1FinderProgressBatches,
  readV1FinderProgressHistory, summarizeV1FinderProgress, type V1FinderProgress } from './v1FinderProgress';
import type { V1ArchivedBatchCheckpoint } from './v1ArchivedBatchCheckpoint';
import { NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import { createSpooledFinderCandidateFrames, visitFinderCandidateFrames, type FinderCandidateFrameDescriptor } from './finderCandidateFrames';
import { updateFinderCandidateBatchDigests } from './finderCandidateDigest';
import { compareNBAEvidenceRefresh, createNBAEvidenceRefreshReuse, createNBAEvidenceRefreshReuseFromPublication,
  type NBAEvidenceRefreshReuse } from './evidenceRefreshComparison';
import { appendV1EvidenceRefreshRevision, readV1EvidenceRefreshRevisions } from './v1EvidenceRefreshCheckpoint';
import { createFreshFinderReceiptSelector, repriceFreshFinderReceiptCandidates, selectFreshFinderReceiptCandidates } from './freshFinderReceipt';
import { researchV1ReceiptGameLines } from './gameLines/receiptResearch';
import { preparedNBAGameIntelligence } from './gameLines/preparedGameIntelligence';
import { buildV1MarketCoverage } from './v1MarketCoverage';
import type { V1CandidateValidity } from './v1EvidenceValidity';
import { verifyV1LedgerSettlement, type V1SettledLedgerBinding } from '../../odds/autoRefreshLedger';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const RUN_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_PREPARED_EVIDENCE_BYTES = 64 * 1024 * 1024;
export const MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES = Math.ceil(MAX_PREPARED_EVIDENCE_BYTES / 3) * 4 + 2 * 1024 * 1024;
type WithoutBody<T> = T extends unknown ? Omit<T, 'body'> : never;
export type V1ApprovedFinderReadback = { plan: V1SingleGamePlan; document: FinderResearchDocument | V1FramedFinderDocument;
  validity?: { records: V1CandidateValidity[]; excluded: Array<{ candidateId: string; reason: string }> } };
export type V1FramedFinderDocument = {
  version: 'finder-framed-v1';
  classification: 'RESEARCH_ONLY'; validation: 'UNVALIDATED'; capturedAt: string;
  scope: { runId: string; gameId: string; eventId: string; planKey: string; receiptKey: string; evidenceKey: string;
    reuseManifestHash?: string; generation?: number };
  result: NBAFinderSummary;
  candidateFrames: FinderCandidateFrameDescriptor & { name: 'finder-candidates.bin' };
  progress: { count: number; digest: string };
  matchupProofsByPlayer: Record<string, NBAMatchup>;
};
/** Candidate visits and enclosing callbacks are provisional until they resolve. */
export type V1FramedFinderRead = {
  runId: string; manifestHash: string; plan: V1SingleGamePlan;
  receipt: Awaited<ReturnType<typeof readV1MixedGameReceipt>>;
  document: V1FramedFinderDocument;
  analyzedAt: string; evidenceObservedAt: string; candidates: number;
  candidatesWithFreshQuotesAtAnalysis: number; expiredQuoteCandidatesAtAnalysis: number;
  /** Valid only inside the enclosing callback. Do not persist partial visits. */
  visitCandidates: (visit: (candidate: NBACandidate) => Promise<void> | void) => Promise<void>;
};
export type V1FramedPublishedFinderRead = V1FramedFinderRead & { binding: V1PublicationBinding; rootBinding: V1PublicationBinding;
  validity: NonNullable<V1ApprovedFinderReadback['validity']> };

function artifact(type: V1HostedStreamingArtifact['type'], name: string, value: Uint8Array): V1HostedStreamingArtifact {
  const bytes = Buffer.from(value);
  return { type, name, size: bytes.length, sha256: hash(bytes), bytes: async function* () {
    for (let offset = 0; offset < bytes.length; offset += 4 * 1024 * 1024) yield bytes.subarray(offset, offset + 4 * 1024 * 1024);
  } };
}

async function readResearchArtifact(artifacts: V1HostedStreamingArtifact[], name: string): Promise<Buffer> {
  const entry = artifacts.find(item => item.name === name && item.type === 'records');
  if (!entry || entry.size < 1 || entry.size > 32 * 1024 * 1024) throw new Error('V1_FINDER_RESULT_INVALID');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of entry.bytes()) {
    size += part.length;
    if (size > entry.size) throw new Error('V1_FINDER_RESULT_INVALID');
    parts.push(Buffer.from(part));
  }
  const bytes = Buffer.concat(parts);
  if (size !== entry.size || hash(bytes) !== entry.sha256) throw new Error('V1_FINDER_RESULT_INVALID');
  return bytes;
}

type Capture = { plan: V1SingleGamePlan; planKey: string; receiptKey: string; originalEvidenceKey: string; evidenceKey: string;
  evidenceBytes: Buffer; evidenceAsOf: number; refresh?: { previousBytes: Buffer; previousAsOf: number; selection: unknown };
  previousFinderDocument?: FinderResearchDocument;
  receipt: Awaited<ReturnType<typeof readV1MixedGameReceipt>>;
  token: NBAPreparedPublicEvidence | NBAArchivedPublicEvidence; startedAt: number; eligibleProps: Awaited<ReturnType<typeof readV1MixedGameReceipt>>['props'] };
type CaptureEvidence = { runId: string; preparedPublicEvidence?: NBAPreparedPublicEvidence | NBAArchivedPublicEvidence };
function requireCaptureReadiness(token: NBAPreparedPublicEvidence | NBAArchivedPublicEvidence,
  date: string, gameId: string, markets: string[], now = Date.now(), provisional = true) {
  return isNBAArchivedPublicEvidence(token)
    ? requireArchivedAcquisitionReadiness(token as NBAArchivedPublicEvidence, date, gameId,
      provisional ? markets.filter(market => (NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market)) : markets,
      provisional)
    : requirePreparedAcquisitionReadiness(token as NBAPreparedPublicEvidence, date, gameId, markets, now, provisional);
}

function capturePolicyRequiresOfficialReport(plan: V1SingleGamePlan): boolean {
  return plan.researchPolicy !== 'PROVISIONAL_AVAILABILITY_V2';
}
function currentMarketCoverage(capture: Capture, receipt: Awaited<ReturnType<typeof readV1MixedGameReceipt>>,
  result: Parameters<typeof buildV1MarketCoverage>[0]['result'], now = Date.now()): ReturnType<typeof buildV1MarketCoverage> {
  const game = capture.plan.games[0];
  const selection = capturePolicyRequiresOfficialReport(capture.plan) && Date.parse(game.scheduledStart) - Date.now() > 6 * 3600000
    ? null : requireCaptureReadiness(capture.token, capture.plan.slateDate, game.gameId,
      receipt.receipt.requestedMarkets, now, !capturePolicyRequiresOfficialReport(capture.plan));
  const eligibleProps = selection ? selectPreparedReceiptProps(receipt.props, selection) : receipt.props;
  return buildV1MarketCoverage({ markets: receipt.receipt.requestedMarkets, receipt: receipt.receipt,
    expected: receipt.expected, eligibleProps, result, evidence: capture.token, date: capture.plan.slateDate,
    gameId: game.gameId, gameStart: Date.parse(game.scheduledStart), evidenceDeadlineMs: selection?.deadlineMs, now,
    receiptHash: hash(Buffer.from(JSON.stringify({ planKey: capture.planKey, receiptKey: capture.receiptKey }))),
    evidenceHash: capture.evidenceKey });
}
function settledBinding(value: unknown): value is V1SettledLedgerBinding {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return typeof record.runId === 'string' && RUN_ID.test(record.runId) && record.reservationId === record.runId
    && validHash(record.planHash) && typeof record.eventId === 'string' && /^[a-f0-9]{32}$/.test(record.eventId)
    && validHash(record.pathHash) && validHash(record.receiptKey)
    && typeof record.cost === 'number' && Number.isSafeInteger(record.cost) && record.cost >= 0;
}
export function isPreparedFinderFresh(token: NBAPreparedPublicEvidence, date: string, finder: {
  nbaCandidates: ReadonlyArray<Pick<NBACandidate, 'gameId' | 'playerId' | 'teamId'>>;
  provisionalAvailability?: boolean;
}) {
  try {
    const now = Date.now();
    const availabilityResolver = isNBAArchivedPublicEvidence(token)
      ? createArchivedPlayerAvailabilityResolver(token as NBAArchivedPublicEvidence, date)
      : createPreparedPlayerAvailabilityResolver(token as NBAPreparedPublicEvidence, date);
    const prepared = availabilityResolver.prepared;
    const checkedPlayers = new Set<string>();
    for (const candidate of finder.nbaCandidates) {
      if (candidate.playerId == null || candidate.teamId == null) continue;
      const playerKey = `${candidate.gameId}:${candidate.teamId}:${candidate.playerId}`;
      if (checkedPlayers.has(playerKey)) continue;
      const game = prepared.schedule.find(item => item.id === candidate.gameId);
      if (!game || game.completed || ![game.homeTeam.id, game.awayTeam.id].includes(candidate.teamId)) return false;
      const opponentTeamId = candidate.teamId === game.homeTeam.id ? game.awayTeam.id : game.homeTeam.id;
      if (!resolvePreparedFinderHistory(prepared.histories, { playerId: candidate.playerId, teamId: candidate.teamId,
        opponentTeamId, gameId: game.id, tipoff: game.gameTime, now })?.length) return false;
      const availability = availabilityResolver.resolve({ playerId: candidate.playerId, teamId: candidate.teamId, gameId: game.id, now });
      if ((finder.provisionalAvailability || Date.parse(game.gameTime) - now <= 6 * 3600000)
        && !(finder.provisionalAvailability ? canResearchPlayerAvailability(availability) : availability.researchEligible)) return false;
      checkedPlayers.add(playerKey);
    }
    return true;
  } catch { return false; }
}
export function createV1SingleGameResearchBundle(deps: {
  onError?: (stage: string, error: unknown, runId: string) => void | Promise<void>;
  diagnostics?: boolean;
  resolveRun: (runId: string) => Promise<{ planKey: string; receiptKey: string; preparedEvidenceKey?: string } | null>;
  evidenceArchive: V1ReceiptArchive;
  bundleArchive: V1HostedStreamingArchive;
  registry: V1HostedRegistry;
  checkpoint: V1CaptureCheckpoint;
  completedCheckpoint: V1CaptureCheckpoint;
  progressCheckpoint?: V1ArchivedBatchCheckpoint;
  syntheticRefreshProbe?: boolean;
  /** Opt-in to bounded, framed fresh capture and publication. */
  experimentalBoundedFreshCapture?: boolean;
  publication: Pick<V1DurableStreamingPublication<V1ApprovedFinderReadback>, 'publish' | 'read' | 'withVerifiedRead'>
    & Partial<Pick<V1DurableStreamingPublication<V1ApprovedFinderReadback>, 'publishRevision'>>;
}) {
  if (typeof window !== 'undefined') throw new Error('V1_SERVER_ONLY');
  if (deps.syntheticRefreshProbe && (process.env.VERCEL_ENV !== 'preview' || process.env.NBA_V1_HOSTED_SYNTHETIC_PROOF !== 'true')) {
    throw new Error('V1_SYNTHETIC_PROBE_FORBIDDEN');
  }
  const readReceipt = (receiptKey: string, plan: V1SingleGamePlan, historical = false) =>
    readV1MixedGameReceipt({ archive: deps.evidenceArchive, receiptKey, plan, historical });
  const readPartialPublicationReceipt = (receiptKey: string, plan: V1SingleGamePlan) =>
    readV1MixedGameReceipt({ archive: deps.evidenceArchive, receiptKey, plan, partialPublication: true });
  function requireExpiredOmissions(candidates: ReadonlyArray<{ id: string }>,
    selected: { candidates: ReadonlyArray<{ id: string }>; expiredCandidateIds: string[]; omitted: number }) {
    const selectedIds = new Set(selected.candidates.map(candidate => candidate.id));
    const expiredIds = new Set(selected.expiredCandidateIds);
    const omitted = candidates.filter(candidate => !selectedIds.has(candidate.id));
    if (omitted.length !== selected.omitted || omitted.some(candidate => !expiredIds.has(candidate.id))) {
      throw new Error('V1_PUBLICATION_QUOTE_INVALID');
    }
  }
  type FramedQuote = Pick<NBACandidate, 'id' | 'eventId' | 'playerName' | 'playerMatch' | 'market' | 'line' | 'side'
    | 'book' | 'oddsAmerican' | 'priceTimestamp' | 'gameId' | 'playerId' | 'teamId'>;
  const finalizedFrames = new WeakMap<NBAFinderSummary, { runId: string; quotes: FramedQuote[] }>();
  async function saveGeneratedArtifacts(output: V1HostedStreamingArtifact[]) {
    try {
      return await deps.bundleArchive.save(output.map(({ type, name, size, sha256, bytes }) =>
        ({ type, name, size, sha256, bytes: bytes() })));
    } finally { await disposeStreamingArtifacts(output); }
  }
  async function createBoundedFinderArtifacts(capture: Capture, runId: string, finder: NBAFinderSummary,
      checkpoint: V1ArchivedBatchCheckpoint, reuseManifestHash?: string, refreshedArtifact?: V1HostedStreamingArtifact,
      generation?: number, expiryRebuilds = 0, allowedIds?: ReadonlySet<string>) {
      const game = capture.plan.games[0];
      if (finder.researchComplete !== false || finder.results.length || finder.gamesAnalyzed !== 1
        || finder.nbaCandidates.length || !Number.isSafeInteger(finder.streamedCandidateCount)
        || !finder.streamedCandidateCount || !validHash(finder.streamedCandidateDigest)) throw new Error('V1_FINDER_RESULT_INVALID');
      const scope = { runId, gameId: game.gameId, eventId: game.eventId, planKey: capture.planKey,
        receiptKey: capture.receiptKey, evidenceKey: capture.evidenceKey, ...(reuseManifestHash ? { reuseManifestHash } : {}),
        ...(generation ? { generation } : {}) };
      type QuoteIdentity = Pick<NBACandidate, 'id' | 'eventId' | 'playerName' | 'playerMatch' | 'market' | 'line' | 'side'
        | 'book' | 'oddsAmerican' | 'priceTimestamp'>;
      const currentReceipt = await readReceipt(capture.receiptKey, capture.plan);
      const select = createFreshFinderReceiptSelector(currentReceipt.receipt, currentReceipt.expected);
      const selected: { candidates: QuoteIdentity[]; omitted: number } = { candidates: [], omitted: 0 };
      const selectedIds = new Set<string>();
      let identityBytes = 0;
      let inputCount = 0;
      const inputDigest = createHash('sha256');
      capture.receipt = currentReceipt;
      const selectedDigest = createHash('sha256');
      const prepared = isNBAArchivedPublicEvidence(capture.token)
        ? readNBAArchivedPublicEvidence(capture.token as NBAArchivedPublicEvidence, capture.plan.slateDate)
        : readNBAStrictPublicEvidence(capture.token as NBAPreparedPublicEvidence, capture.plan.slateDate);
      const { publicCaptures } = isNBAArchivedPublicEvidence(capture.token)
        ? readNBAArchivedSourceCaptures(capture.token as NBAArchivedPublicEvidence, capture.plan.slateDate)
        : readNBAPreparedSourceCaptures(capture.token as NBAPreparedPublicEvidence, capture.plan.slateDate);
      const scheduled = prepared.schedule.find(item => item.id === game.gameId);
      const scheduleSource = publicCaptures.find(source =>
        source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${capture.plan.slateDate.replaceAll('-', '')}`);
      if (!scheduled || !scheduleSource) throw new Error('V1_MATCHUP_PROOF_INVALID');
      const matchupProofsByPlayer: Record<string, NBAMatchup> = Object.create(null);
      const compactCandidates: Array<Pick<NBACandidate, 'market' | 'gameId' | 'playerId' | 'teamId' | 'playerName' | 'playerMatch'>> = [];
      let selectedCount = 0;
      let completedSummary: { count: number; digest: string } | undefined;
      const open = async function* () {
      for await (const batch of iterateV1FinderProgressBatches(scope, checkpoint)) {
        const batchSelection = select(batch);
        requireExpiredOmissions(batch, batchSelection);
        const keep = new Set(batchSelection.candidates.map(candidate => candidate.id));
        selected.omitted += batchSelection.omitted;
        const kept: NBACandidate[] = [];
        updateFinderCandidateBatchDigests(batch.map(candidate => ({ candidate,
          hashes: keep.has(candidate.id) ? [inputDigest, selectedDigest] : [inputDigest] })));
        for (const candidate of batch) {
        if (candidate.gameId !== game.gameId || candidate.eventId !== game.eventId || candidate.historicalReplay
          || candidate.nbaPrediction?.eligibleForReview === true || candidate.nbaPrediction?.valueQualified === true
          || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
          || candidate.eliteAnalysis?.researchQualified === true) throw new Error('V1_FINDER_RESULT_INVALID');
        inputCount += 1;
        const { id, eventId, playerName, playerMatch, market, line, side, book, oddsAmerican, priceTimestamp } = candidate;
        identityBytes += Buffer.byteLength(JSON.stringify([id, eventId, playerName, playerMatch, market, line, side, book, oddsAmerican, priceTimestamp]));
        if (identityBytes > 8 * 1024 * 1024) throw new Error('V1_FINDER_IDENTITY_LIMIT');
        if (!keep.has(id)) continue;
        if (allowedIds && !allowedIds.has(id)) throw new Error('V1_FINDER_PROGRESS_MISMATCH');
        selectedIds.add(id);
        kept.push(candidate);
        selected.candidates.push({ id, eventId, playerName, playerMatch, market, line, side, book, oddsAmerican, priceTimestamp });
        selectedCount += 1;
        compactCandidates.push({ market: candidate.market, gameId: candidate.gameId, playerId: candidate.playerId,
          teamId: candidate.teamId, playerName: candidate.playerName, playerMatch: candidate.playerMatch });
        if (candidate.playerId == null || candidate.teamId == null) continue;
        const key = `${candidate.teamId}:${candidate.playerId}`;
        if (matchupProofsByPlayer[key]) continue;
        const rosterSource = publicCaptures.find(source =>
          source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${candidate.teamId}/roster`);
        if (!rosterSource) continue;
        const proof = resolveNBAMatchup({ kind: 'PLAYER_PROP', espnGameId: game.gameId, providerEventId: game.eventId,
          playerId: candidate.playerId, providerEvents: [{ providerEventId: game.eventId, scheduledTipoffUTC: game.providerStart,
            homeTeamId: scheduled.homeTeam.id, awayTeamId: scheduled.awayTeam.id }],
          schedules: [{ espnGameId: game.gameId, scheduledTipoffUTC: scheduled.gameTime,
            home: { id: scheduled.homeTeam.id, name: scheduled.homeTeam.displayName },
            away: { id: scheduled.awayTeam.id, name: scheduled.awayTeam.displayName },
            receipt: { url: scheduleSource.url, observedAt: scheduleSource.completedAt,
              sha256: scheduleSource.sha256, body: Buffer.from(scheduleSource.body).toString('utf8') } }],
          playerTeamFacts: [{ playerId: candidate.playerId, teamId: candidate.teamId,
            validFromUTC: rosterSource.completedAt, knownAt: rosterSource.completedAt,
            validUntilUTC: new Date(Date.parse(scheduled.gameTime) + 1).toISOString(),
            receipt: { url: rosterSource.url, observedAt: rosterSource.completedAt,
              sha256: rosterSource.sha256, body: Buffer.from(rosterSource.body).toString('utf8') } }] });
        if (proof.status !== 'VERIFIED') throw new Error('V1_MATCHUP_PROOF_INVALID');
        matchupProofsByPlayer[key] = proof;
        }
        if (kept.length) yield kept;
      }
      if (inputCount !== finder.streamedCandidateCount || inputDigest.digest('hex') !== finder.streamedCandidateDigest) {
        throw new Error('V1_FINDER_PROGRESS_MISMATCH');
      }
      if (!selectedCount) throw new Error('V1_NO_CURRENT_FINDER_CANDIDATES');
      if (selectedCount !== selectedIds.size) throw new Error('V1_FINDER_PROGRESS_MISMATCH');
      completedSummary = { count: selectedCount, digest: selectedDigest.digest('hex') };
      };
      const frames = await createSpooledFinderCandidateFrames(open, () => {
        if (!completedSummary) throw new Error('V1_FINDER_PROGRESS_MISMATCH');
        return completedSummary;
      });
      const summary = { count: frames.descriptor.count, digest: frames.descriptor.digest };
      try {
      let result: NBAFinderSummary = { ...finder, nbaCandidates: [],
        streamedCandidateCount: summary.count, streamedCandidateDigest: summary.digest,
        ...(selected.omitted ? { staleQuoteOmissions: selected.omitted } : {}) };
      if (currentReceipt.receipt.requestedMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market))) {
        const snapshot = prepared.contexts.get(`${game.gameId}:${scheduled.homeTeam.id}`);
        if (!snapshot) throw new Error('V1_GAME_LINE_EVIDENCE_INVALID');
        const predictionAt = new Date().toISOString();
        const intelligence = process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
          ? await preparedNBAGameIntelligence(capture.token, capture.plan.slateDate, game.gameId, predictionAt) : null;
        const gameLines = researchV1ReceiptGameLines({ snapshot, receipt: currentReceipt.receipt, expected: currentReceipt.expected,
          gameId: game.gameId, homeTeamId: scheduled.homeTeam.id, awayTeamId: scheduled.awayTeam.id,
          scheduledStart: game.scheduledStart, predictionAt, intelligence, omitExpiredMarkets: true,
          participationEvidence: readNBAPreparedGameParticipation(capture.token, capture.plan.slateDate,
            game.gameId, Date.parse(predictionAt)) });
        result = { ...result, gameCandidates: gameLines.recommendations, modeledGames: [gameLines.modeled] };
      }
      // These functions inspect only the listed compact fields, not the
      // candidate evidence retained exclusively in the framed archive.
      const compact = { nbaCandidates: compactCandidates, provisionalAvailability: result.provisionalAvailability,
        gameCandidates: result.gameCandidates, modeledGames: result.modeledGames };
      if (!isPreparedFinderFresh(capture.token, capture.plan.slateDate, compact)) throw new Error('V1_PUBLICATION_EVIDENCE_EXPIRED');
      result = { ...result, marketCoverage: currentMarketCoverage(capture, currentReceipt, compact, Date.parse(result.analyzedAt)) };
      const lastReceipt = await readPartialPublicationReceipt(capture.receiptKey, capture.plan);
      const finalQuotes = selectFreshFinderReceiptCandidates(selected.candidates, lastReceipt.receipt, lastReceipt.expected);
      if (finalQuotes.omitted || finalQuotes.candidates.length !== summary.count) {
        requireExpiredOmissions(selected.candidates, finalQuotes);
        if (!finalQuotes.candidates.length || expiryRebuilds >= 3) throw new Error('V1_RECEIPT_QUOTES_EXPIRED');
        await frames.artifact.dispose?.();
        return createBoundedFinderArtifacts(capture, runId, finder, checkpoint, reuseManifestHash, refreshedArtifact,
          generation, expiryRebuilds + 1, allowedIds);
      }
      const cutoff = Math.min(Date.parse(game.scheduledStart), Date.parse(game.providerStart));
      if (!Number.isFinite(cutoff) || Date.now() >= cutoff
        || !isPreparedFinderFresh(capture.token, capture.plan.slateDate, compact)) throw new Error('V1_PUBLICATION_EVIDENCE_EXPIRED');
      const document: V1FramedFinderDocument = { version: 'finder-framed-v1', classification: 'RESEARCH_ONLY',
        validation: 'UNVALIDATED', capturedAt: new Date().toISOString(), scope, result,
        candidateFrames: { name: 'finder-candidates.bin', ...frames.descriptor },
        progress: { count: finder.streamedCandidateCount, digest: finder.streamedCandidateDigest }, matchupProofsByPlayer };
      const bytes = Buffer.from(JSON.stringify(document));
      if (bytes.length > 32 * 1024 * 1024) throw new Error('V1_FINDER_RESULT_INVALID');
      return { value: result, artifacts: [...(refreshedArtifact ? [refreshedArtifact] : []),
        artifact('records', 'finder.json', bytes), frames.artifact] };
      } catch (error) {
        await frames.artifact.dispose?.();
        throw error;
      }
  }
  async function readValidatedFramedFinder(runId: string, capture: Capture, artifacts: V1HostedStreamingArtifact[]) {
    if (!deps.experimentalBoundedFreshCapture) throw new Error('V1_BOUNDED_FINDER_SCOPE_UNSUPPORTED');
    const document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
      await readResearchArtifact(artifacts, 'finder.json'))) as V1FramedFinderDocument;
    const frames = artifacts.find(item => item.name === 'finder-candidates.bin' && item.type === 'records');
    const game = capture.plan.games[0];
    if (document.version !== 'finder-framed-v1' || document.classification !== 'RESEARCH_ONLY'
      || document.validation !== 'UNVALIDATED' || !document.scope || document.scope.runId !== runId
      || document.scope.gameId !== game.gameId || document.scope.eventId !== game.eventId
      || document.scope.planKey !== capture.planKey || document.scope.receiptKey !== capture.receiptKey
      || document.scope.evidenceKey !== capture.evidenceKey || document.scope.reuseManifestHash !== undefined
      || document.scope.generation !== undefined && (!Number.isSafeInteger(document.scope.generation)
        || document.scope.generation < 1 || document.scope.generation >= 1250)
      || !document.candidateFrames
      || document.candidateFrames.name !== 'finder-candidates.bin' || !frames
      || frames.size !== document.candidateFrames.size || frames.sha256 !== document.candidateFrames.sha256
      || !document.result || document.result.researchComplete !== false || document.result.gamesAnalyzed !== 1
      || !Array.isArray(document.result.results) || document.result.results.length
      || !Array.isArray(document.result.nbaCandidates) || document.result.nbaCandidates.length
      || document.result.streamedCandidateCount !== document.candidateFrames.count
      || document.result.streamedCandidateDigest !== document.candidateFrames.digest
      || !document.progress || !Number.isSafeInteger(document.progress.count)
      || document.progress.count < document.candidateFrames.count || document.progress.count > 10_000
      || !validHash(document.progress.digest)
      || document.progress.count - document.candidateFrames.count !== (document.result.staleQuoteOmissions ?? 0)
      || document.progress.count === document.candidateFrames.count && document.progress.digest !== document.candidateFrames.digest
      || !Number.isFinite(Date.parse(document.capturedAt)) || Date.parse(document.capturedAt) > Date.now()
      || !document.matchupProofsByPlayer || typeof document.matchupProofsByPlayer !== 'object'
      || Array.isArray(document.matchupProofsByPlayer)) throw new Error('V1_FINDER_RESULT_INVALID');
    const quotes: FramedQuote[] = [];
    let identityBytes = 0;
    await visitFinderCandidateFrames(frames.bytes(), document.candidateFrames, candidate => {
      if (candidate.gameId !== game.gameId || candidate.eventId !== game.eventId || candidate.historicalReplay
        || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
        || candidate.nbaPrediction.eligibleForReview !== false || candidate.nbaPrediction.valueQualified !== false
        || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
        || candidate.eliteAnalysis?.researchQualified === true) {
        throw new Error('V1_FINDER_RESULT_INVALID');
      }
      const { id, eventId, playerName, playerMatch, market, line, side, book, oddsAmerican, priceTimestamp,
        gameId, playerId, teamId } = candidate;
      const quote = { id, eventId, playerName, playerMatch, market, line, side, book, oddsAmerican,
        priceTimestamp, gameId, playerId, teamId };
      identityBytes += Buffer.byteLength(JSON.stringify(quote));
      if (identityBytes > 8 * 1024 * 1024) throw new Error('V1_FINDER_IDENTITY_LIMIT');
      quotes.push(quote);
    });
    return { document, quotes };
  }
  async function finalizeFramed(capture: Capture, finder: NBAFinderSummary, artifacts: V1HostedStreamingArtifact[],
    evidence: CaptureEvidence, lease?: V1RunLeaseOwnership) {
    finalizedFrames.delete(finder);
    if (!deps.experimentalBoundedFreshCapture || !lease || !deps.progressCheckpoint) return { notFresh: true } as const;
    const { document, quotes } = await readValidatedFramedFinder(evidence.runId, capture, artifacts);
    if (!isDeepStrictEqual(document.result, finder)) throw new Error('V1_FINDER_RESULT_INVALID');
    const compact = { ...finder, nbaCandidates: quotes };
    const now = Date.now();
    const game = capture.plan.games[0];
    const analyzedAt = Date.parse(finder.analyzedAt);
    const capturedAt = Date.parse(document.capturedAt);
    const scheduled = Date.parse(game.scheduledStart);
    const provider = Date.parse(game.providerStart);
    if (!Number.isSafeInteger(capture.startedAt) || !Number.isFinite(analyzedAt) || !Number.isFinite(capturedAt)
      || !Number.isFinite(scheduled) || !Number.isFinite(provider)
      || analyzedAt < Date.parse(capture.receipt.receipt.observedAt) || capturedAt < analyzedAt || capturedAt > now
      || now < capture.startedAt || analyzedAt < capture.startedAt || analyzedAt > now || now >= Math.min(scheduled, provider)
      || !isPreparedFinderFresh(capture.token, capture.plan.slateDate, compact)) return { notFresh: true } as const;
    const receipt = await readPartialPublicationReceipt(capture.receiptKey, capture.plan);
    const selected = selectFreshFinderReceiptCandidates(quotes, receipt.receipt, receipt.expected, capturedAt);
    requireExpiredOmissions(quotes, selected);
    if (!selected.candidates.length) return { notFresh: true } as const;
    const coverage = currentMarketCoverage(capture, receipt, { ...compact, nbaCandidates: selected.candidates }, capturedAt);
    if (!selected.omitted && isDeepStrictEqual(coverage, finder.marketCoverage)) {
      finalizedFrames.set(finder, { runId: evidence.runId, quotes });
      return null;
    }
    // Rebuild only from the authenticated original checkpoint prefix. An
    // expired quote may disappear, but no previously omitted row may re-enter.
    const allowed = new Set(selected.candidates.map(item => item.id));
    const replacement = await createBoundedFinderArtifacts(capture, evidence.runId, {
      ...finder, streamedCandidateCount: document.progress.count, streamedCandidateDigest: document.progress.digest,
    }, deps.progressCheckpoint, document.scope.reuseManifestHash, undefined, document.scope.generation, 0, allowed);
    return { finder: replacement.value, artifacts: [
      ...artifacts.filter(item => item.name !== 'finder.json' && item.name !== 'finder-candidates.bin'),
      ...replacement.artifacts,
    ] };
  }
  const coordinatorDeps: V1HostedStreamingDependencies<CaptureEvidence, Capture, NBAFinderSummary> = {
    onError: deps.onError,
    measure: (runId, name, operation) => deps.diagnostics ? withManualRunStage(runId, name, operation) : operation(),
    archive: deps.bundleArchive, registry: deps.registry, checkpoint: deps.checkpoint, completedCheckpoint: deps.completedCheckpoint,
    capture: async (evidence, lease) => stage(evidence.runId, 'CAPTURE', async () => {
      const runId = evidence.runId;
      const startedAt = Date.now();
      const reference = await deps.resolveRun(runId);
      if (!reference || !validHash(reference.planKey) || !validHash(reference.receiptKey)) throw new Error('V1_RUN_NOT_FOUND');
      const planBytes = await deps.evidenceArchive.read(reference.planKey);
      if (!(planBytes instanceof Uint8Array) || planBytes.length > 1_000_000 || hash(planBytes) !== reference.planKey) throw new Error('V1_PLAN_ARCHIVE_INVALID');
      const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
      const receipt = await readReceipt(reference.receiptKey, plan);
      const game = plan.games[0];
      if (nbaResearchSlateDate(game.scheduledStart) !== plan.slateDate) throw new Error('V1_SLATE_INVALID');
      let restoredEvidence: NBAPreparedPublicEvidence | NBAArchivedPublicEvidence | undefined;
      let originalEvidenceBytes: Buffer | undefined;
      if (!evidence.preparedPublicEvidence && reference.preparedEvidenceKey) {
        if (!validHash(reference.preparedEvidenceKey)) throw new Error('V1_PREPARED_EVIDENCE_INVALID');
        const bytes = await deps.evidenceArchive.read(reference.preparedEvidenceKey);
        if (!(bytes instanceof Uint8Array) || hash(bytes) !== reference.preparedEvidenceKey) throw new Error('V1_PREPARED_EVIDENCE_INVALID');
        originalEvidenceBytes = Buffer.from(bytes);
        try {
          restoredEvidence = await restoreNBAStrictPublicEvidence(bytes, plan.slateDate);
        } catch (error) {
          if (!(error instanceof Error) || error.message !== 'NBA_PREPARED_SNAPSHOT_INVALID') throw error;
          restoredEvidence = await restoreNBAArchivedPublicEvidence(bytes, plan.slateDate);
        }
      } else if (reference.preparedEvidenceKey) {
        if (!validHash(reference.preparedEvidenceKey)) throw new Error('V1_PREPARED_EVIDENCE_INVALID');
        const bytes = await deps.evidenceArchive.read(reference.preparedEvidenceKey);
        if (!(bytes instanceof Uint8Array) || hash(bytes) !== reference.preparedEvidenceKey) throw new Error('V1_PREPARED_EVIDENCE_INVALID');
        originalEvidenceBytes = Buffer.from(bytes);
      }
      const reusableEvidence = evidence.preparedPublicEvidence ?? restoredEvidence;
      let token = reusableEvidence ?? await prepareNBAStrictPublicEvidence(plan.slateDate,
        { [game.gameId]: [...new Set(receipt.props.map(prop => prop.player))] }, [], true,
        receipt.receipt.requestedMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market)) ? [game.gameId] : []);
      let prepared: ReturnType<typeof readNBAStrictPublicEvidence> | undefined;
      let evidenceBytes: Buffer | undefined;
      let refresh: Capture['refresh'];
      let originalEvidenceKey = reference.preparedEvidenceKey;
      let evidenceExpired = false;
      if (originalEvidenceBytes) {
        const archived = await restoreNBAArchivedPublicEvidence(originalEvidenceBytes, plan.slateDate);
        evidenceExpired = nbaArchivedEvidenceAsOf(archived) + 300000 <= Date.now();
      }
      if (isNBAArchivedPublicEvidence(token)) {
        prepared = readNBAArchivedPublicEvidence(token as NBAArchivedPublicEvidence, plan.slateDate);
        evidenceBytes = originalEvidenceBytes;
        if (!evidenceBytes || reference.preparedEvidenceKey && hash(evidenceBytes) !== reference.preparedEvidenceKey) {
          throw new Error('V1_PREPARED_EVIDENCE_INVALID');
        }
      } else try {
        prepared = readNBAStrictPublicEvidence(token, plan.slateDate);
        evidenceBytes = serializeNBAStrictPublicEvidence(token, plan.slateDate);
        if (reference.preparedEvidenceKey && hash(evidenceBytes) !== reference.preparedEvidenceKey) {
          throw new Error('V1_PREPARED_EVIDENCE_INVALID');
        }
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'NBA_PREPARED_CAPTURE_REQUIRED'
          && error.message !== 'NBA_PREPARED_SNAPSHOT_INVALID') throw error;
        evidenceExpired = true;
      }
      if (evidenceExpired) {
        if (!lease && originalEvidenceBytes) throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
        if (originalEvidenceBytes && !deps.progressCheckpoint) throw new Error('V1_REFRESH_CHECKPOINT_REQUIRED');
        const previousAsOf = originalEvidenceBytes
          ? nbaArchivedEvidenceAsOf(await restoreNBAArchivedPublicEvidence(originalEvidenceBytes, plan.slateDate))
          : undefined;
        token = await prepareNBAStrictPublicEvidence(plan.slateDate,
          { [game.gameId]: [...new Set(receipt.props.map(prop => prop.player))] }, [], true,
          receipt.receipt.requestedMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market)) ? [game.gameId] : []);
        prepared = readNBAStrictPublicEvidence(token, plan.slateDate);
        evidenceBytes = serializeNBAStrictPublicEvidence(token, plan.slateDate);
        if (originalEvidenceBytes && originalEvidenceKey && previousAsOf !== undefined && lease && deps.progressCheckpoint) {
          const currentReceipt = await readReceipt(reference.receiptKey, plan);
          const selection = !capturePolicyRequiresOfficialReport(plan)
            || Date.parse(game.scheduledStart) - Date.now() <= 6 * 3600000
            ? requireCaptureReadiness(token, plan.slateDate, game.gameId, currentReceipt.receipt.requestedMarkets,
              Date.now(), !capturePolicyRequiresOfficialReport(plan)) : null;
          const evidenceKey = hash(evidenceBytes);
          if (!await deps.evidenceArchive.save(evidenceKey, evidenceBytes)) throw new Error('V1_REFRESH_EVIDENCE_ARCHIVE_FAILED');
          const verified = await deps.evidenceArchive.read(evidenceKey);
          if (!(verified instanceof Uint8Array) || hash(verified) !== evidenceKey) throw new Error('V1_REFRESH_EVIDENCE_ARCHIVE_FAILED');
          await appendV1EvidenceRefreshRevision({ version: 1, scope: { runId, gameId: game.gameId, eventId: game.eventId,
            planKey: reference.planKey, receiptKey: reference.receiptKey, originalEvidenceKey },
          previousEvidenceKey: originalEvidenceKey, evidenceKey, previousAsOf, refreshedAt: prepared.observedAt },
          deps.progressCheckpoint, lease);
          refresh = { previousBytes: originalEvidenceBytes, previousAsOf, selection };
        }
      }
      if (!prepared || !evidenceBytes) throw new Error('V1_PUBLICATION_EVIDENCE_INVALID');
      originalEvidenceKey ??= hash(evidenceBytes);
      const sourceStartedAt = reusableEvidence ? prepared.observedAt : startedAt;
      const { publicCaptures, officialCaptures, unavailablePublicCaptures } = isNBAArchivedPublicEvidence(token)
        ? readNBAArchivedSourceCaptures(token as NBAArchivedPublicEvidence, plan.slateDate)
        : readNBAPreparedSourceCaptures(token as NBAPreparedPublicEvidence, plan.slateDate);
      const lines: string[] = [];
      const officialRecords: Array<WithoutBody<OfficialInjuryEvidenceCapture>> = [];
      let total = 0;
      for (const record of [...publicCaptures, ...officialCaptures]) {
        const now = Date.now();
        const body = Buffer.from(record.body);
        const observed = 'completedAt' in record ? record.completedAt : record.observedAt;
        const time = Date.parse(observed);
        const url = new URL(record.url);
        if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
          || !['site.api.espn.com', 'site.web.api.espn.com', 'ak-static.cms.nba.com', 'www.nba.com', 'cdn-uat.nba.com'].includes(url.hostname)
          || !Number.isFinite(time) || time < sourceStartedAt || time > now || hash(body) !== record.sha256
          || ('status' in record && (!Number.isInteger(record.status) || record.status < 200 || record.status >= 300
            || !Number.isFinite(Date.parse(record.startedAt)) || Date.parse(record.startedAt) < sourceStartedAt || Date.parse(record.startedAt) > time))) throw new Error('V1_SOURCE_INVALID');
        total += body.length;
        if (total > MAX_SOURCE_BYTES || lines.length >= 1000) throw new Error('V1_SOURCE_LIMIT');
        const { body: _body, ...metadata } = record;
        void _body;
        lines.push(JSON.stringify({ ...metadata, status: 'status' in record ? record.status : 200, bodyBase64: body.toString('base64') }));
        if ('kind' in record) {
          const { body: _officialBody, ...officialMetadata } = record;
          void _officialBody;
          officialRecords.push(officialMetadata);
        }
      }
      const matches = prepared.schedule.filter(item => item.id === game.gameId && !item.completed
        && Date.parse(item.gameTime) === Date.parse(game.scheduledStart)
        && sameLocalSlateTeam(item.homeTeam.displayName, game.home) && sameLocalSlateTeam(item.awayTeam.displayName, game.away));
      const archivedEvidence = isNBAArchivedPublicEvidence(token);
      if (matches.length !== 1 || !lines.length
        || (!archivedEvidence && !hasNBAPreparedOfficialCapture(token as NBAPreparedPublicEvidence)
          || archivedEvidence && officialCaptures.length === 0)) throw new Error('V1_PUBLIC_EVIDENCE_INVALID');
      if (capturePolicyRequiresOfficialReport(plan) && Date.parse(game.scheduledStart) - Date.now() <= 6 * 3600000) {
        const injury = prepared.injuries.get(game.gameId);
        const report = officialRecords.find(record => record.kind === 'INJURY_REPORT' && record.sha256 === injury?.report.recordId
          && record.url === injury.report.url && record.observedAt === injury.report.fetchedAt);
        const index = officialRecords.find(record => record.kind === 'INJURY_INDEX' && record.selectedReportUrl === report?.url);
        if (!injury || !report || !index || [...injury.identities.values()].some(identity => !officialRecords.some(record =>
          record.kind === 'ROSTER_IDENTITY' && record.gameId === game.gameId && record.sha256 === identity.recordId
          && record.url === identity.url && record.observedAt === identity.fetchedAt))) throw new Error('V1_OFFICIAL_CAPTURE_MISSING');
      }
      const sourceBytes = gzipSync(Buffer.from(lines.join('\n') + '\n'));
      const selection = !capturePolicyRequiresOfficialReport(plan) || Date.parse(game.scheduledStart) - Date.now() <= 6 * 3600000
        ? requireCaptureReadiness(token, plan.slateDate, game.gameId, receipt.receipt.requestedMarkets, Date.now(), !capturePolicyRequiresOfficialReport(plan)) : null;
      const eligibleProps = selection ? selectPreparedReceiptProps(receipt.props, selection) : receipt.props;
      return { value: { plan, planKey: reference.planKey, receiptKey: reference.receiptKey, originalEvidenceKey,
        evidenceKey: hash(evidenceBytes), evidenceBytes, evidenceAsOf: prepared.observedAt, ...(refresh ? { refresh } : {}),
        receipt, token, startedAt, eligibleProps }, artifacts: [
        artifact('plan', 'plan.json', planBytes), artifact('receipts', 'receipt.json', receipt.bytes),
        artifact('sources', 'sources.jsonl.gz', sourceBytes),
        artifact('report', 'candidate-eligibility.json', Buffer.from(JSON.stringify({ selection,
          suppliedQuoteContracts: receipt.props.length, eligibleQuoteContracts: eligibleProps.length,
          excludedQuoteContracts: receipt.props.length - eligibleProps.length }))),
        artifact('report', 'unavailable-player-sources.json', Buffer.from(JSON.stringify(unavailablePublicCaptures.map(record => ({
          ...record, body: undefined, bodyBase64: Buffer.from(record.body).toString('base64'),
        }))))),
        artifact('sources', 'prepared-evidence.json', Buffer.from(JSON.stringify({ startedAt,
          evidenceBase64: (refresh?.previousBytes ?? evidenceBytes).toString('base64') }))),
      ] };
    }),
    reconstructCapture: async (runId, artifacts, lease) => stage(runId, 'CAPTURE', async () => {
      async function read(name: string, type: V1HostedStreamingArtifact['type'], maximum: number) {
        const entry = artifacts.find(item => item.name === name && item.type === type);
        if (!entry || entry.size < 1 || entry.size > maximum) throw new Error('V1_CHECKPOINT_ARTIFACT_INVALID');
        const parts: Buffer[] = [];
        let size = 0;
        for await (const part of entry.bytes()) {
          size += part.length;
          if (size > entry.size) throw new Error('V1_CHECKPOINT_ARTIFACT_INVALID');
          parts.push(Buffer.from(part));
        }
        const bytes = Buffer.concat(parts);
        if (size !== entry.size || hash(bytes) !== entry.sha256) throw new Error('V1_CHECKPOINT_ARTIFACT_INVALID');
        return bytes;
      }
      const reference = await deps.resolveRun(runId);
      if (!reference || !validHash(reference.planKey) || !validHash(reference.receiptKey)) throw new Error('V1_RUN_NOT_FOUND');
      const planBytes = await read('plan.json', 'plan', 1_000_000);
      const receiptBytes = await read('receipt.json', 'receipts', 2_100_000);
      if (hash(planBytes) !== reference.planKey || hash(receiptBytes) !== reference.receiptKey) throw new Error('V1_CHECKPOINT_REFERENCE_MISMATCH');
      const originalPlan = await deps.evidenceArchive.read(reference.planKey);
      if (!(originalPlan instanceof Uint8Array) || originalPlan.length > 1_000_000 || hash(originalPlan) !== reference.planKey
        || !Buffer.from(originalPlan).equals(planBytes)) throw new Error('V1_CHECKPOINT_REFERENCE_MISMATCH');
      const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
      const receipt = await readReceipt(reference.receiptKey, plan);
      if (!Buffer.from(receipt.bytes).equals(receiptBytes)) throw new Error('V1_CHECKPOINT_REFERENCE_MISMATCH');
      const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read('prepared-evidence.json', 'sources', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES)));
      if (!Number.isSafeInteger(snapshot.startedAt) || snapshot.startedAt > Date.now() || typeof snapshot.evidenceBase64 !== 'string') {
        throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
      }
      const originalEvidenceBytes = Buffer.from(snapshot.evidenceBase64, 'base64');
      if (originalEvidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || originalEvidenceBytes.toString('base64') !== snapshot.evidenceBase64
        || reference.preparedEvidenceKey !== undefined && (!validHash(reference.preparedEvidenceKey) || hash(originalEvidenceBytes) !== reference.preparedEvidenceKey)) {
        throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
      }
      let evidenceBytes: Buffer = originalEvidenceBytes;
      let refreshedSelection: unknown;
      let refreshPrevious: { bytes: Buffer; asOf: number } | undefined;
      let evidenceAsOf = snapshot.startedAt;
      const originalEvidenceKey = hash(originalEvidenceBytes);
      const refreshScope = { runId, gameId: plan.games[0].gameId, eventId: plan.games[0].eventId,
        planKey: reference.planKey, receiptKey: reference.receiptKey, originalEvidenceKey };
      if (artifacts.some(item => item.name === 'refreshed-evidence.json')) {
        const refresh = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read('refreshed-evidence.json', 'sources', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES)));
        if (refresh.startedAt !== snapshot.startedAt || typeof refresh.evidenceBase64 !== 'string'
          || refresh.originalEvidenceKey !== hash(originalEvidenceBytes) || !validHash(refresh.previousEvidenceKey)
          || !validHash(refresh.evidenceKey)) throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
        evidenceBytes = Buffer.from(refresh.evidenceBase64, 'base64');
        if (evidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || evidenceBytes.toString('base64') !== refresh.evidenceBase64
          || hash(evidenceBytes) !== refresh.evidenceKey) {
          throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
        }
        refreshedSelection = refresh.selection;
      } else if (deps.progressCheckpoint) {
        const revisions = await readV1EvidenceRefreshRevisions(refreshScope, deps.progressCheckpoint);
        const revision = revisions.at(-1);
        if (revision) {
          if (revision.refreshedAt > Date.now()) throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
          const currentBytes = await deps.evidenceArchive.read(revision.evidenceKey);
          const priorBytes = revision.previousEvidenceKey === originalEvidenceKey ? originalEvidenceBytes
            : await deps.evidenceArchive.read(revision.previousEvidenceKey);
          if (!(currentBytes instanceof Uint8Array) || hash(currentBytes) !== revision.evidenceKey
            || !(priorBytes instanceof Uint8Array) || hash(priorBytes) !== revision.previousEvidenceKey) throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
          evidenceBytes = Buffer.from(currentBytes);
          refreshPrevious = { bytes: Buffer.from(priorBytes), asOf: revision.previousAsOf };
          evidenceAsOf = revision.refreshedAt;
        }
      }
      let token: NBAPreparedPublicEvidence;
      try {
        token = await restoreNBAStrictPublicEvidence(evidenceBytes, plan.slateDate);
        evidenceAsOf = readNBAStrictPublicEvidence(token, plan.slateDate).observedAt;
      }
      catch (error) {
        if (!(error instanceof Error) || error.message !== 'NBA_PREPARED_SNAPSHOT_INVALID' || !lease || !deps.progressCheckpoint
          || refreshedSelection !== undefined) throw error;
        const archived = await restoreNBAArchivedPublicEvidence(evidenceBytes, plan.slateDate);
        const previousBytes = evidenceBytes;
        const previousAsOf = nbaArchivedEvidenceAsOf(archived);
        token = await prepareNBAStrictPublicEvidence(plan.slateDate,
          { [plan.games[0].gameId]: [...new Set(receipt.props.map(prop => prop.player))] }, [], true,
          receipt.receipt.requestedMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market))
            ? [plan.games[0].gameId] : []);
        await readReceipt(reference.receiptKey, plan);
        evidenceBytes = serializeNBAStrictPublicEvidence(token, plan.slateDate);
        const evidenceKey = hash(evidenceBytes);
        if (!await deps.evidenceArchive.save(evidenceKey, evidenceBytes)) throw new Error('V1_REFRESH_EVIDENCE_ARCHIVE_FAILED');
        const verified = await deps.evidenceArchive.read(evidenceKey);
        if (!(verified instanceof Uint8Array) || hash(verified) !== evidenceKey) throw new Error('V1_REFRESH_EVIDENCE_ARCHIVE_FAILED');
        const refreshedAt = readNBAStrictPublicEvidence(token, plan.slateDate).observedAt;
        evidenceAsOf = refreshedAt;
        await appendV1EvidenceRefreshRevision({ version: 1, scope: refreshScope, previousEvidenceKey: hash(previousBytes),
          evidenceKey, previousAsOf, refreshedAt }, deps.progressCheckpoint, lease);
        refreshPrevious = { bytes: previousBytes, asOf: previousAsOf };
      }
      const prepared = readNBAStrictPublicEvidence(token, plan.slateDate);
      if ((refreshedSelection !== undefined || refreshPrevious) && prepared.observedAt < Date.parse(receipt.receipt.observedAt)) throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
      const game = plan.games[0];
      const matches = prepared.schedule.filter(item => item.id === game.gameId && !item.completed
        && Date.parse(item.gameTime) === Date.parse(game.scheduledStart)
        && sameLocalSlateTeam(item.homeTeam.displayName, game.home) && sameLocalSlateTeam(item.awayTeam.displayName, game.away));
      if (nbaResearchSlateDate(game.scheduledStart) !== plan.slateDate || matches.length !== 1
        || (!isNBAArchivedPublicEvidence(token) && !hasNBAPreparedOfficialCapture(token as NBAPreparedPublicEvidence))) {
        throw new Error('V1_CHECKPOINT_EVIDENCE_INVALID');
      }
      const selection = !capturePolicyRequiresOfficialReport(plan) || Date.parse(game.scheduledStart) - Date.now() <= 6 * 3600000
        ? requireCaptureReadiness(token, plan.slateDate, game.gameId, receipt.receipt.requestedMarkets, Date.now(), !capturePolicyRequiresOfficialReport(plan)) : null;
      const eligibleProps = selection ? selectPreparedReceiptProps(receipt.props, selection) : receipt.props;
      const eligibility = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await read('candidate-eligibility.json', 'report', 8 * 1024 * 1024)));
      const capturedProps = nbaResearchReceiptToProps(receipt.receipt, receipt.expected, snapshot.startedAt);
      const originallyEligible = selection ? selectPreparedReceiptProps(capturedProps, selection) : capturedProps;
      if (refreshedSelection !== undefined ? JSON.stringify(refreshedSelection) !== JSON.stringify(selection)
        : refreshPrevious ? false
        : JSON.stringify(eligibility) !== JSON.stringify({ selection, suppliedQuoteContracts: capturedProps.length,
          eligibleQuoteContracts: originallyEligible.length, excludedQuoteContracts: capturedProps.length - originallyEligible.length })) {
        throw new Error('V1_CHECKPOINT_ELIGIBILITY_MISMATCH');
      }
      return { evidence: { runId }, capture: { plan, planKey: reference.planKey, receiptKey: reference.receiptKey,
        originalEvidenceKey, evidenceKey: hash(evidenceBytes), evidenceBytes, evidenceAsOf,
        ...(refreshPrevious ? { refresh: { previousBytes: refreshPrevious.bytes, previousAsOf: refreshPrevious.asOf, selection } } : {}),
        ...(artifacts.some(item => item.name === 'finder.json' && item.type === 'records')
          && !artifacts.some(item => item.name === 'finder-candidates.bin')
          ? { previousFinderDocument: await readFinderResearchDocument(await read('finder.json', 'records', 32 * 1024 * 1024),
            name => readResearchArtifact(artifacts, name)) } : {}),
        receipt, token, startedAt: snapshot.startedAt, eligibleProps } };
    }),
    reconstructFinder: async (runId, capture, artifacts) => {
      if (artifacts.some(item => item.name === 'finder-candidates.bin')) {
        return (await readValidatedFramedFinder(runId, capture, artifacts)).document.result;
      }
      const document = await readFinderResearchDocument(await readResearchArtifact(artifacts, 'finder.json'),
        name => readResearchArtifact(artifacts, name));
      const result = document.result;
      if (document.classification !== 'RESEARCH_ONLY' || document.validation !== 'UNVALIDATED'
        || !result || result.researchComplete !== false || !Array.isArray(result.results) || result.results.length
        || result.gamesAnalyzed !== 1 || !Array.isArray(result.nbaCandidates) || !result.nbaCandidates.length
        || result.nbaCandidates.some(candidate => candidate.gameId !== capture.plan.games[0].gameId
          || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
          || candidate.nbaPrediction?.eligibleForReview === true || candidate.nbaPrediction?.valueQualified === true
          || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
          || candidate.eliteAnalysis?.researchQualified === true)) throw new Error('V1_FINDER_RESULT_INVALID');
      return result;
    },
    finder: async (capture, evidence, lease) => stage(evidence.runId, 'FINDER', async () => {
      const yieldAfter = performance.now() + 90_000;
      const game = capture.plan.games[0];
      const bounded = deps.experimentalBoundedFreshCapture === true;
      if (bounded && (!lease || !deps.progressCheckpoint || deps.syntheticRefreshProbe || capture.previousFinderDocument)) {
        throw new Error('V1_BOUNDED_FINDER_SCOPE_UNSUPPORTED');
      }
      const originalEvidenceKey = capture.originalEvidenceKey;
      let priorReuse: NBAEvidenceRefreshReuse | undefined;
      let priorPublication: Awaited<ReturnType<typeof readCompletedCapture>> | null = null;
      let priorManifestHash: string | undefined;
      let verifyPrior: (() => Promise<void>) | undefined;
      let reusePrevious: ((token: NBAPreparedPublicEvidence) => Promise<NBAEvidenceRefreshReuse>) | undefined;
      if (lease && deps.progressCheckpoint && capture.plan.previousAcquisition !== undefined) {
        const previousRun = capture.plan.previousAcquisition;
        const custody = capture.plan.custody;
        const previous = custody && typeof custody === 'object' && 'previous' in custody ? custody.previous : null;
        if (typeof previousRun !== 'string' || previousRun === evidence.runId || !settledBinding(previous)
          || previous.runId !== previousRun || previous.eventId !== game.eventId
          || !await verifyV1LedgerSettlement(previous)) throw new Error('V1_REUSE_SETTLEMENT_INVALID');
        if (!bounded) {
        const snapshots = await import('./v1RankingSnapshot');
        const snapshot = await snapshots.readV1RankingSnapshot(previousRun);
        if (snapshot) {
          if (snapshot.date !== capture.plan.slateDate || snapshot.game.gameId !== game.gameId
            || snapshot.game.eventId !== game.eventId || Date.parse(snapshot.game.scheduledStart) !== Date.parse(game.scheduledStart)
            || !sameLocalSlateTeam(snapshot.game.home, game.home) || !sameLocalSlateTeam(snapshot.game.away, game.away)) {
            throw new Error('V1_REUSE_PUBLICATION_SCOPE_INVALID');
          }
          const prior = await readCompletedCapture(previousRun, snapshot.manifestHash);
          if (!prior || prior.plan.planSha256 !== previous.planHash || hash(prior.receipt.bytes) !== previous.receiptKey
            || prior.plan.slateDate !== capture.plan.slateDate || prior.plan.games[0]?.gameId !== game.gameId
            || prior.plan.games[0]?.eventId !== game.eventId || Date.parse(prior.analyzedAt) > capture.startedAt
            || Date.parse(prior.receipt.receipt.observedAt) > Date.parse(capture.receipt.receipt.observedAt)) {
            throw new Error('V1_REUSE_PUBLICATION_SCOPE_INVALID');
          }
          priorPublication = prior;
          snapshots.revalidateV1SnapshotEvidence(snapshot, capture.token);
          await snapshots.verifyV1SnapshotPublicationBinding(snapshot);
          priorManifestHash = snapshot.manifestHash;
          verifyPrior = () => snapshots.verifyV1SnapshotPublicationBinding(snapshot);
          reusePrevious = current => createNBAEvidenceRefreshReuseFromPublication({ previousBytes: prior.evidenceBytes,
            previousAsOf: Date.parse(prior.analyzedAt), current, date: capture.plan.slateDate,
            gameId: game.gameId, eventId: game.eventId, candidates: prior.finderDocument.result.nbaCandidates });
        } else {
          const reference = await deps.resolveRun(previousRun);
          if (reference?.preparedEvidenceKey !== undefined) {
            if (!validHash(reference.planKey) || reference.receiptKey !== previous.receiptKey
              || !validHash(reference.preparedEvidenceKey)) throw new Error('V1_REUSE_CHECKPOINT_SCOPE_INVALID');
            const planBytes = await deps.evidenceArchive.read(reference.planKey);
            if (!(planBytes instanceof Uint8Array) || planBytes.length > 1_000_000 || hash(planBytes) !== reference.planKey) {
              throw new Error('V1_REUSE_CHECKPOINT_SCOPE_INVALID');
            }
            const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
            const priorGame = plan.games?.[0];
            if (plan.planSha256 !== previous.planHash || plan.slateDate !== capture.plan.slateDate
              || plan.games?.length !== 1 || priorGame?.gameId !== game.gameId || priorGame.eventId !== game.eventId
              || Date.parse(priorGame.scheduledStart) !== Date.parse(game.scheduledStart)
              || !sameLocalSlateTeam(priorGame.home, game.home) || !sameLocalSlateTeam(priorGame.away, game.away)) {
              throw new Error('V1_REUSE_CHECKPOINT_SCOPE_INVALID');
            }
            const priorReceipt = await readReceipt(reference.receiptKey, plan, true);
            const receiptTime = Date.parse(priorReceipt.receipt.observedAt);
            if (!Number.isFinite(receiptTime) || receiptTime > capture.startedAt
              || receiptTime > Date.parse(capture.receipt.receipt.observedAt)) throw new Error('V1_REUSE_CHECKPOINT_SCOPE_INVALID');
            const revisions = await readV1EvidenceRefreshRevisions({ runId: previousRun, gameId: game.gameId, eventId: game.eventId,
              planKey: reference.planKey, receiptKey: reference.receiptKey, originalEvidenceKey: reference.preparedEvidenceKey },
            deps.progressCheckpoint);
            const revision = revisions.at(-1);
            const evidenceKey = revision?.evidenceKey ?? reference.preparedEvidenceKey;
            const asOf = revision?.refreshedAt ?? receiptTime;
            if (asOf > capture.startedAt) throw new Error('V1_REUSE_CHECKPOINT_SCOPE_INVALID');
            const bytes = await deps.evidenceArchive.read(evidenceKey);
            if (!(bytes instanceof Uint8Array) || hash(bytes) !== evidenceKey) throw new Error('V1_REUSE_CHECKPOINT_SCOPE_INVALID');
            const previousScope = { runId: previousRun, gameId: game.gameId, eventId: game.eventId,
              planKey: reference.planKey, receiptKey: reference.receiptKey, evidenceKey };
            const previousHistory = await readV1FinderProgressHistory(previousScope, deps.progressCheckpoint);
            let previousProgress = createV1FinderProgress(previousScope, deps.progressCheckpoint, lease);
            for (let generation = 1; generation < previousHistory.length; generation += 1) {
              const summary = await summarizeV1FinderProgress({ ...previousScope, generation: generation - 1 }, deps.progressCheckpoint,
                previousHistory[generation].previous?.algorithm);
              if (!isDeepStrictEqual(summary, previousHistory[generation].previous)) throw new Error('V1_FINDER_HISTORY_INVALID');
              previousProgress = createV1FinderProgress({ ...previousScope, generation }, deps.progressCheckpoint, lease,
                { fallback: previousProgress });
            }
            verifyPrior = async () => {
              if (!await verifyV1LedgerSettlement(previous)) throw new Error('V1_REUSE_SETTLEMENT_INVALID');
            };
            reusePrevious = current => createNBAEvidenceRefreshReuse({ previousBytes: bytes, previousAsOf: asOf,
              current, date: capture.plan.slateDate, gameId: game.gameId, eventId: game.eventId, progress: previousProgress });
          }
        }
        priorReuse = await reusePrevious?.(capture.token);
        }
      }
      const progressInput = (evidenceKey: string, generation = 0) => ({ runId: evidence.runId, gameId: game.gameId,
        eventId: game.eventId, planKey: capture.planKey, receiptKey: capture.receiptKey, evidenceKey,
        ...(priorManifestHash ? { reuseManifestHash: priorManifestHash } : {}), generation });
      const progressFor = (evidenceKey: string, generation = 0, fallback?: V1FinderProgress,
        replaySequences?: readonly (readonly string[])[]) => lease && deps.progressCheckpoint
        ? createV1FinderProgress(progressInput(evidenceKey, generation), deps.progressCheckpoint, lease,
          { shouldYield: () => performance.now() >= yieldAfter, ...(fallback ? { fallback } : {}),
            ...(replaySequences ? { replaySequences } : {}) }) : null;
      const openHistory = async (evidenceKey: string, migrate: boolean) => {
        if (!lease || !deps.progressCheckpoint) return { progress: null, generation: 0 };
        const checkpoint = deps.progressCheckpoint;
        const base = progressInput(evidenceKey);
        let history = await readV1FinderProgressHistory(base, checkpoint);
        const select = migrate ? createFreshFinderReceiptSelector(capture.receipt.receipt, capture.receipt.expected) : null;
        const sequences: string[][] = [];
        let fallback: V1FinderProgress | undefined;
        const inspect = async (generation: number, requireProof: boolean, algorithm?: 'json-v1') => {
          const ids: string[] = [];
          let expired = false;
          let invalid = false;
          const summary = await summarizeV1FinderProgress(progressInput(evidenceKey, generation), checkpoint, algorithm, batch => {
            if (!select) return;
            const selected = select(batch);
            const selectedIds = new Set(selected.candidates.map(candidate => candidate.id));
            const expiredIds = new Set(selected.expiredCandidateIds);
            const omitted = batch.filter(candidate => !selectedIds.has(candidate.id));
            invalid ||= omitted.length !== selected.omitted || omitted.some(candidate => !expiredIds.has(candidate.id));
            expired ||= selected.expiredCandidateIds.length > 0;
            ids.push(...selected.candidates.map(candidate => candidate.id));
          });
          if (requireProof && invalid) throw new Error('V1_PUBLICATION_QUOTE_INVALID');
          return { ids, expired, invalid, summary };
        };
        let legacy: Awaited<ReturnType<typeof inspect>> | undefined;
        if (!history.length && migrate) {
          legacy = await inspect(0, false, 'json-v1');
          if (legacy.expired) {
            if (legacy.invalid) throw new Error('V1_PUBLICATION_QUOTE_INVALID');
            await appendV1FinderProgressHistory(base, null, null, checkpoint, lease);
            history = await readV1FinderProgressHistory(base, checkpoint);
          }
        }
        if (!history.length) return { progress: progressFor(evidenceKey), generation: 0 };
        for (let generation = 0; generation < history.length - 1; generation += 1) {
          const inspected = await inspect(generation, migrate, history[generation + 1].previous?.algorithm);
          if (!isDeepStrictEqual(inspected.summary, history[generation + 1].previous)) throw new Error('V1_FINDER_HISTORY_INVALID');
          if (migrate) sequences.push(inspected.ids);
          fallback = progressFor(evidenceKey, generation, fallback) ?? undefined;
        }
        let generation = history.length - 1;
        if (migrate) {
          const selectionHash = createHash('sha256').update(JSON.stringify({ version: 'finder-receipt-selection-v1',
            props: capture.eligibleProps })).digest('hex');
          const previous = generation === 0 && legacy ? legacy : await inspect(generation, true, 'json-v1');
          if (history[generation].selectionHash !== selectionHash
            && (history[generation].selectionHash !== null || previous.expired)) {
            await appendV1FinderProgressHistory(base, selectionHash, previous.summary, checkpoint, lease);
            sequences.push(previous.ids);
            fallback = progressFor(evidenceKey, generation, fallback) ?? undefined;
            generation += 1;
          }
        }
        return { progress: progressFor(evidenceKey, generation, fallback, sequences), generation };
      };
      let { progress, generation } = await openHistory(capture.evidenceKey, true);
      let reuse: NBAEvidenceRefreshReuse | undefined = priorReuse;
      if (capture.refresh && progress && lease && deps.progressCheckpoint) {
        reuse = await createNBAEvidenceRefreshReuse({ previousBytes: capture.refresh.previousBytes,
          previousAsOf: capture.refresh.previousAsOf, current: capture.token,
          date: capture.plan.slateDate, gameId: game.gameId, eventId: game.eventId,
          progress: (await openHistory(hash(capture.refresh.previousBytes), false)).progress!, fallback: priorReuse });
        const refreshedEvidence = readNBAStrictPublicEvidence(capture.token, capture.plan.slateDate);
        const currentEvidenceBytes = serializeNBAStrictPublicEvidence(capture.token, capture.plan.slateDate);
        const currentEvidenceKey = hash(currentEvidenceBytes);
        if (currentEvidenceKey !== capture.evidenceKey) throw new Error('V1_EVIDENCE_REFRESH_SCOPE_INVALID');
        reuse = await createNBAEvidenceRefreshReuse({ previousBytes: currentEvidenceBytes,
          previousAsOf: refreshedEvidence.observedAt, current: capture.token,
          date: capture.plan.slateDate, gameId: game.gameId, eventId: game.eventId,
          progress, fallback: reuse });
      }
      let refreshedArtifact: V1HostedStreamingArtifact | undefined = capture.refresh
        ? artifact('sources', 'refreshed-evidence.json', Buffer.from(JSON.stringify({ startedAt: capture.startedAt,
          evidenceBase64: capture.evidenceBytes.toString('base64'), evidenceKey: capture.evidenceKey, originalEvidenceKey,
          previousEvidenceKey: hash(capture.refresh.previousBytes), selection: capture.refresh.selection }))) : undefined;
      const prepareCurrentEvidence = () => prepareNBAStrictPublicEvidence(capture.plan.slateDate,
        { [game.gameId]: [...new Set(capture.receipt.props.map(prop => prop.player))] }, [], true,
        capture.receipt.receipt.requestedMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market)) ? [game.gameId] : []);
      let refreshCount = 0;
      const adoptEvidence = async (token: NBAPreparedPublicEvidence) => {
        if (!progress || !lease || !deps.progressCheckpoint) throw new Error('V1_REFRESH_CHECKPOINT_REQUIRED');
        if (refreshCount >= 3) throw new Error('V1_EVIDENCE_REFRESH_LIMIT');
        const previousBytes = capture.evidenceBytes;
        const previousAsOf = capture.evidenceAsOf;
        const previousProgress = (await openHistory(capture.evidenceKey, false)).progress!;
        const receipt = await readReceipt(capture.receiptKey, capture.plan);
        const selection = !capturePolicyRequiresOfficialReport(capture.plan) || Date.parse(game.scheduledStart) - Date.now() <= 6 * 3600000
          ? requireCaptureReadiness(token, capture.plan.slateDate, game.gameId, receipt.receipt.requestedMarkets,
            Date.now(), !capturePolicyRequiresOfficialReport(capture.plan)) : null;
        const bytes = serializeNBAStrictPublicEvidence(token, capture.plan.slateDate);
        const evidenceKey = hash(bytes);
        await verifyPrior?.();
        const fallback = capture.previousFinderDocument
          ? await createNBAEvidenceRefreshReuseFromPublication({ previousBytes, previousAsOf,
            current: token, date: capture.plan.slateDate, gameId: game.gameId, eventId: game.eventId,
            candidates: capture.previousFinderDocument.result.nbaCandidates })
          : await reusePrevious?.(token);
        reuse = await createNBAEvidenceRefreshReuse({ previousBytes, previousAsOf, current: token, date: capture.plan.slateDate,
          gameId: game.gameId, eventId: game.eventId, progress: previousProgress, fallback });
        if (!await deps.evidenceArchive.save(evidenceKey, bytes)) throw new Error('V1_REFRESH_EVIDENCE_ARCHIVE_FAILED');
        const verified = await deps.evidenceArchive.read(evidenceKey);
        if (!(verified instanceof Uint8Array) || hash(verified) !== evidenceKey) throw new Error('V1_REFRESH_EVIDENCE_ARCHIVE_FAILED');
        await appendV1EvidenceRefreshRevision({ version: 1, scope: { runId: evidence.runId, gameId: game.gameId, eventId: game.eventId,
          planKey: capture.planKey, receiptKey: capture.receiptKey, originalEvidenceKey }, previousEvidenceKey: hash(previousBytes),
        evidenceKey, previousAsOf, refreshedAt: Date.now() }, deps.progressCheckpoint, lease);
        refreshCount += 1;
        capture.token = token;
        capture.evidenceBytes = bytes;
        capture.evidenceKey = evidenceKey;
        capture.evidenceAsOf = readNBAStrictPublicEvidence(token, capture.plan.slateDate).observedAt;
        capture.refresh = { previousBytes, previousAsOf, selection };
        capture.receipt = receipt;
        capture.eligibleProps = selection ? selectPreparedReceiptProps(receipt.props, selection) : receipt.props;
        ({ progress, generation } = await openHistory(evidenceKey, true));
        refreshedArtifact = artifact('sources', 'refreshed-evidence.json', Buffer.from(JSON.stringify({ startedAt: capture.startedAt,
          evidenceBase64: bytes.toString('base64'), evidenceKey, originalEvidenceKey, previousEvidenceKey: hash(previousBytes), selection })));
      };
      if (!capture.refresh && capture.previousFinderDocument && progress && lease
        && hasNBAPreparedOfficialCapture(capture.token)) {
        await adoptEvidence(await prepareCurrentEvidence());
      }
      let result: NBAFinderSummary | null = null;
      let syntheticRefreshTriggered = false;
      let reusedPublishedResearch = false;
      if (capture.refresh && capture.previousFinderDocument) {
        const previousDocument = capture.previousFinderDocument;
        const previousResult = previousDocument.result;
        if (previousResult.researchComplete !== false || previousResult.results.length
          || previousResult.gamesAnalyzed !== 1 || !previousResult.nbaCandidates.length
          || previousResult.nbaCandidates.some(candidate => candidate.gameId !== game.gameId
            || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
            || candidate.nbaPrediction?.eligibleForReview === true || candidate.nbaPrediction?.valueQualified === true
            || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
            || candidate.eliteAnalysis?.researchQualified === true)) throw new Error('V1_FINDER_RESULT_INVALID');
        const previousEvidence = await restoreNBAArchivedPublicEvidence(capture.refresh.previousBytes,
          capture.plan.slateDate, capture.refresh.previousAsOf);
        const changes = compareNBAEvidenceRefresh(previousEvidence, capture.token, capture.plan.slateDate, game.gameId);
        if (!changes.sharedChanged && changes.changedPlayers.length === 0) {
          const repriced = repriceFreshFinderReceiptCandidates(previousResult.nbaCandidates,
            capture.receipt.receipt, capture.receipt.expected, Date.now(), capture.eligibleProps);
          if (repriced.candidates.length && repriced.unmatchedQuotes === 0) {
            result = { ...previousResult, results: [], nbaCandidates: repriced.candidates,
              analyzedAt: new Date().toISOString(),
              staleQuoteOmissions: (previousResult.staleQuoteOmissions ?? 0) + repriced.omitted };
            if (capture.receipt.receipt.requestedMarkets.some(market =>
              ['h2h', 'spreads', 'totals', 'team_totals'].includes(market))) {
              const prepared = readNBAStrictPublicEvidence(capture.token, capture.plan.slateDate);
              const scheduled = prepared.schedule.find(item => item.id === game.gameId);
              const snapshot = scheduled && prepared.contexts.get(`${game.gameId}:${scheduled.homeTeam.id}`);
              if (!scheduled || !snapshot) throw new Error('V1_GAME_LINE_EVIDENCE_INVALID');
              const predictionAt = new Date().toISOString();
              const intelligence = process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
                ? await preparedNBAGameIntelligence(capture.token, capture.plan.slateDate, game.gameId, predictionAt) : null;
              const gameLines = researchV1ReceiptGameLines({ snapshot, receipt: capture.receipt.receipt,
                expected: capture.receipt.expected, gameId: game.gameId, homeTeamId: scheduled.homeTeam.id,
                awayTeamId: scheduled.awayTeam.id, scheduledStart: game.scheduledStart, predictionAt, intelligence, omitExpiredMarkets: true,
                participationEvidence: readNBAPreparedGameParticipation(capture.token, capture.plan.slateDate,
                  game.gameId, Date.parse(predictionAt)) });
              result = { ...result, gameCandidates: gameLines.recommendations, modeledGames: [gameLines.modeled] };
            }
            result = { ...result, marketCoverage: currentMarketCoverage(capture, capture.receipt, result, Date.parse(result.analyzedAt)) };
            const previousProofs = previousDocument.matchupProofs ?? {};
            const previousByPlayer = new Map(previousResult.nbaCandidates.flatMap(candidate => {
              if (candidate.playerId == null || candidate.teamId == null || !previousProofs[candidate.id]) return [];
              return [[`${candidate.teamId}:${candidate.playerId}`, previousProofs[candidate.id]] as const];
            }));
            const matchupProofs = Object.fromEntries(repriced.candidates.flatMap(candidate => {
              if (candidate.playerId == null || candidate.teamId == null) return [];
              const proof = previousByPlayer.get(`${candidate.teamId}:${candidate.playerId}`);
              return proof ? [[candidate.id, proof]] : [];
            }));
            await progress?.flush();
            return { value: result, artifacts: [...(refreshedArtifact ? [refreshedArtifact] : []),
              ...(await encodeFinderResearchDocument({ ...previousDocument, capturedAt: new Date().toISOString(),
                result, matchupProofs })).map(item => artifact('records', item.name, item.bytes))] };
          }
        }
      }
      if (priorPublication && priorReuse && priorManifestHash && hasNBAPreparedOfficialCapture(capture.token)) {
        const previousEvidence = await restoreNBAArchivedPublicEvidence(priorPublication.evidenceBytes,
          capture.plan.slateDate, Date.parse(priorPublication.analyzedAt));
        const changes = compareNBAEvidenceRefresh(previousEvidence, capture.token, capture.plan.slateDate, game.gameId);
        if (!changes.sharedChanged && changes.changedPlayers.length === 0) {
          const repriced = repriceFreshFinderReceiptCandidates(priorPublication.finderDocument.result.nbaCandidates,
            capture.receipt.receipt, capture.receipt.expected, Date.now(), capture.eligibleProps);
          if (repriced.candidates.length && repriced.unmatchedQuotes === 0) {
            await verifyPrior?.();
            result = { ...priorPublication.finderDocument.result, results: [], nbaCandidates: repriced.candidates,
              analyzedAt: new Date().toISOString(),
              staleQuoteOmissions: (priorPublication.finderDocument.result.staleQuoteOmissions ?? 0) + repriced.omitted,
              researchReuse: { sourceRunId: priorPublication.runId, sourceManifestHash: priorManifestHash,
                sourceAnalyzedAt: priorPublication.analyzedAt } };
            await verifyPrior?.();
            await progress?.flush();
            reusedPublishedResearch = true;
          }
        }
      }
      while (!reusedPublishedResearch) {
        try {
          try {
            result = await runNBAFinderDeepSearch(capture.plan.slateDate, { strictPreparedEvidence: true,
              provisionalAvailability: capture.plan.researchPolicy === 'PROVISIONAL_AVAILABILITY_V2',
              preparedPublicEvidence: capture.token, validationGameIds: [game.gameId], validationMaxGames: 1,
              ...(progress && bounded ? { onStrictCandidate: progress.append, finderProgress: progress,
                streamFreshCandidates: true } : progress ? { onStrictCandidate: async candidate => {
                await progress!.append(candidate);
                if (deps.syntheticRefreshProbe && !syntheticRefreshTriggered) {
                  syntheticRefreshTriggered = true;
                  throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
                }
                await verifyPrior?.();
              }, finderProgress: progress } : {}),
              ...(reuse ? { evidenceRefreshReuse: reuse } : {}),
              receiptProps: { sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT', events: [{ id: game.eventId,
                homeTeam: capture.receipt.expected.homeTeam, awayTeam: capture.receipt.expected.awayTeam,
                commenceTime: game.providerStart }], propsByEventId: { [game.eventId]: capture.eligibleProps } } });
            progress?.assertReplayComplete();
          } finally { await progress?.flush(); }
          if (progress && lease && hasNBAPreparedOfficialCapture(capture.token)) {
            const current = await prepareCurrentEvidence();
            const previous = await restoreNBAArchivedPublicEvidence(capture.evidenceBytes, capture.plan.slateDate, capture.evidenceAsOf);
            const changes = compareNBAEvidenceRefresh(previous, current, capture.plan.slateDate, game.gameId);
            if (changes.sharedChanged || changes.changedPlayers.length) {
              await adoptEvidence(current);
              continue;
            }
          }
          break;
        } catch (error) {
          const expiredPreparedEvidence = error instanceof Error && error.message === 'NBA_PREPARED_PUBLIC_EVIDENCE_INVALID'
            && Date.now() >= capture.evidenceAsOf + 300000;
          if (!(error instanceof Error) || !expiredPreparedEvidence
            && !['NBA_PREPARED_CAPTURE_REQUIRED', 'NBA_PREPARED_HISTORY_MISSING_OR_EXPIRED',
              'NBA_PREPARED_INJURY_MISSING_OR_EXPIRED'].includes(error.message) || !progress || !lease) throw error;
          if (!hasNBAPreparedOfficialCapture(capture.token)) throw error;
          await readReceipt(capture.receiptKey, capture.plan);
          await adoptEvidence(await prepareCurrentEvidence());
        }
      }
      if (!result) throw new Error('V1_FINDER_RESULT_INVALID');
      if (bounded) {
        if (!lease || !deps.progressCheckpoint || !progress) throw new Error('V1_BOUNDED_FINDER_SCOPE_UNSUPPORTED');
        return createBoundedFinderArtifacts(capture, evidence.runId, result, deps.progressCheckpoint,
          priorManifestHash, refreshedArtifact, generation);
      }
      if (result.researchComplete !== false || result.results.length || result.gamesAnalyzed !== 1
        || !result.nbaCandidates.length || result.nbaCandidates.some(candidate => candidate.gameId !== game.gameId
          || candidate.nbaPrediction?.eligibleForReview === true || candidate.nbaPrediction?.valueQualified === true
          || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
          || candidate.eliteAnalysis?.researchQualified === true)) throw new Error('V1_FINDER_RESULT_INVALID');
          const currentReceipt = await readReceipt(capture.receiptKey, capture.plan);
          const current = selectFreshFinderReceiptCandidates(result.nbaCandidates, currentReceipt.receipt, currentReceipt.expected);
          if (!current.candidates.length) throw new Error('V1_NO_CURRENT_FINDER_CANDIDATES');
          if (current.omitted) result = { ...result, nbaCandidates: current.candidates, staleQuoteOmissions: current.omitted };
          capture.receipt = currentReceipt;
      const prepared = isNBAArchivedPublicEvidence(capture.token)
        ? readNBAArchivedPublicEvidence(capture.token as NBAArchivedPublicEvidence, capture.plan.slateDate)
        : readNBAStrictPublicEvidence(capture.token as NBAPreparedPublicEvidence, capture.plan.slateDate);
      const { publicCaptures } = isNBAArchivedPublicEvidence(capture.token)
        ? readNBAArchivedSourceCaptures(capture.token as NBAArchivedPublicEvidence, capture.plan.slateDate)
        : readNBAPreparedSourceCaptures(capture.token as NBAPreparedPublicEvidence, capture.plan.slateDate);
      const scheduled = prepared.schedule.find(item => item.id === game.gameId)!;
      if (currentReceipt.receipt.requestedMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market))) {
        const snapshot = prepared.contexts.get(`${game.gameId}:${scheduled.homeTeam.id}`);
        if (!snapshot) throw new Error('V1_GAME_LINE_EVIDENCE_INVALID');
        const predictionAt = new Date().toISOString();
        const intelligence = process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
          ? await preparedNBAGameIntelligence(capture.token, capture.plan.slateDate, game.gameId, predictionAt) : null;
        const gameLines = researchV1ReceiptGameLines({ snapshot, receipt: currentReceipt.receipt, expected: currentReceipt.expected,
          gameId: game.gameId, homeTeamId: scheduled.homeTeam.id, awayTeamId: scheduled.awayTeam.id,
          scheduledStart: game.scheduledStart, predictionAt, intelligence, omitExpiredMarkets: true,
          participationEvidence: readNBAPreparedGameParticipation(capture.token, capture.plan.slateDate,
            game.gameId, Date.parse(predictionAt)) });
        result = { ...result, gameCandidates: gameLines.recommendations, modeledGames: [gameLines.modeled] };
      }
      result = { ...result, marketCoverage: currentMarketCoverage(capture, currentReceipt, result, Date.parse(result.analyzedAt)) };
      const scheduleSource = publicCaptures.find(source => source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${capture.plan.slateDate.replaceAll('-', '')}`)!;
      const matchupProofs: Record<string, NBAMatchup> = {};
      const playerProofs = new Map<string, NBAMatchup>();
      for (const [candidateIndex, candidate] of result.nbaCandidates.entries()) {
        if (candidateIndex > 0 && candidateIndex % 8 === 0) {
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        const rosterSource = publicCaptures.find(source => source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${candidate.teamId}/roster`);
        if (!rosterSource || candidate.playerId == null || candidate.teamId == null) continue;
        const proofKey = `${candidate.teamId}:${candidate.playerId}`;
        const cachedProof = playerProofs.get(proofKey);
        if (cachedProof) {
          matchupProofs[candidate.id] = cachedProof;
          continue;
        }
        const proof = resolveNBAMatchup({ kind: 'PLAYER_PROP', espnGameId: game.gameId,
          providerEventId: game.eventId, playerId: candidate.playerId,
          providerEvents: [{ providerEventId: game.eventId, scheduledTipoffUTC: game.providerStart,
            homeTeamId: scheduled.homeTeam.id, awayTeamId: scheduled.awayTeam.id }],
          schedules: [{ espnGameId: game.gameId, scheduledTipoffUTC: scheduled.gameTime,
            home: { id: scheduled.homeTeam.id, name: scheduled.homeTeam.displayName },
            away: { id: scheduled.awayTeam.id, name: scheduled.awayTeam.displayName },
            receipt: { url: scheduleSource.url, observedAt: scheduleSource.completedAt,
              sha256: scheduleSource.sha256, body: Buffer.from(scheduleSource.body).toString('utf8') } }],
          playerTeamFacts: [{ playerId: candidate.playerId, teamId: candidate.teamId,
            validFromUTC: rosterSource.completedAt, knownAt: rosterSource.completedAt,
            validUntilUTC: new Date(Date.parse(scheduled.gameTime) + 1).toISOString(),
            receipt: { url: rosterSource.url, observedAt: rosterSource.completedAt,
              sha256: rosterSource.sha256, body: Buffer.from(rosterSource.body).toString('utf8') } }],
        });
        if (proof.status !== 'VERIFIED') throw new Error('V1_MATCHUP_PROOF_INVALID');
        playerProofs.set(proofKey, proof);
        matchupProofs[candidate.id] = proof;
      }
      return { value: result, artifacts: [...(refreshedArtifact ? [refreshedArtifact] : []), ...(await encodeFinderResearchDocument({
        classification: 'RESEARCH_ONLY', validation: 'UNVALIDATED', capturedAt: new Date().toISOString(), result, matchupProofs,
      })).map(item => artifact('records', item.name, item.bytes))] };
    }),
    finalize: async (capture, finder, artifacts, evidence, lease) => {
      if (artifacts.some(item => item.name === 'finder-candidates.bin')) {
        return finalizeFramed(capture, finder, artifacts, evidence, lease);
      }
      if (Date.now() - Date.parse(capture.receipt.receipt.observedAt) > 300000) {
        await readReceipt(capture.receiptKey, capture.plan);
        return { notFresh: true };
      }
      if (capture.refresh && !artifacts.some(item => item.name === 'refreshed-evidence.json')) {
        const refreshed = await coordinatorDeps.finder(capture, evidence, lease);
        const original = artifacts.filter(item => item.name !== 'finder.json' && !/^finder-batch-\d{3}\.json$/.test(item.name));
        capture.refresh = undefined;
        return { capture, evidence, finder: refreshed.value, artifacts: [...original, ...refreshed.artifacts] };
      }
      if (!isPreparedFinderFresh(capture.token, capture.plan.slateDate, finder)) {
        try { readNBAStrictPublicEvidence(capture.token, capture.plan.slateDate); return { notFresh: true }; }
        catch {
          if (!lease || !deps.progressCheckpoint || !hasNBAPreparedOfficialCapture(capture.token)) return { notFresh: true };
          const original = artifacts.filter(item => item.name !== 'refreshed-evidence.json' && item.name !== 'finder.json'
            && !/^finder-batch-\d{3}\.json$/.test(item.name));
          const restored = await coordinatorDeps.reconstructCapture!(evidence.runId, original, lease);
          const refreshed = await coordinatorDeps.finder(restored.capture, restored.evidence, lease);
          return { capture: restored.capture, evidence: restored.evidence, finder: refreshed.value,
            artifacts: [...original, ...refreshed.artifacts] };
        }
      }
      const currentReceipt = await readPartialPublicationReceipt(capture.receiptKey, capture.plan);
      const selected = selectFreshFinderReceiptCandidates(finder.nbaCandidates, currentReceipt.receipt, currentReceipt.expected, Date.parse(finder.analyzedAt));
      if (!selected.candidates.length) return { notFresh: true };
      requireExpiredOmissions(finder.nbaCandidates, selected);
      const currentResult = { ...finder, nbaCandidates: selected.candidates,
        ...(selected.omitted ? { staleQuoteOmissions: (finder.staleQuoteOmissions ?? 0) + selected.omitted } : {}) };
      const result = { ...currentResult, marketCoverage: currentMarketCoverage(capture, currentReceipt, currentResult, Date.parse(finder.analyzedAt)) };
      if (!selected.omitted && isDeepStrictEqual(result.marketCoverage, finder.marketCoverage)) return null;
      const document = await readFinderResearchDocument(await readResearchArtifact(artifacts, 'finder.json'),
        name => readResearchArtifact(artifacts, name));
      if (JSON.stringify(document.result.nbaCandidates.map(candidate => candidate.id))
        !== JSON.stringify(finder.nbaCandidates.map(candidate => candidate.id))) throw new Error('V1_FINDER_RESULT_INVALID');
      const selectedIds = new Set(selected.candidates.map(candidate => candidate.id));
      const matchupProofs = Object.fromEntries(Object.entries(document.matchupProofs).filter(([id]) => selectedIds.has(id)));
      const output = await encodeFinderResearchDocument({ ...document, result, matchupProofs });
      return { finder: result, artifacts: [...artifacts.filter(item => item.name !== 'finder.json' && !/^finder-batch-\d{3}\.json$/.test(item.name)),
        ...output.map(item => artifact('records', item.name, item.bytes))] };
    },
    fresh: async (evidence, capture, finder) => stage(evidence.runId, 'FRESHNESS', async () => {
      const current = await readPartialPublicationReceipt(capture.receiptKey, capture.plan);
      const framed = finalizedFrames.get(finder);
      if (finder.nbaCandidates.length === 0 && (!framed || framed.runId !== evidence.runId)) return false;
      const candidates = framed?.quotes ?? finder.nbaCandidates;
      const compact = { ...finder, nbaCandidates: candidates };
      if (!isPreparedFinderFresh(capture.token, capture.plan.slateDate, compact)) return false;
      const now = Date.now();
      const selected = selectFreshFinderReceiptCandidates(candidates, current.receipt, current.expected, Date.parse(finder.analyzedAt));
      const game = capture.plan.games[0];
      return now >= capture.startedAt && Date.parse(finder.analyzedAt) >= capture.startedAt
        && Date.parse(finder.analyzedAt) <= now
        && (!framed || now < Math.min(Date.parse(game.scheduledStart), Date.parse(game.providerStart)))
        && selected.omitted === 0 && selected.candidates.length > 0
        && (!framed || isDeepStrictEqual(finder.marketCoverage, currentMarketCoverage(capture, current, compact, Date.parse(finder.analyzedAt))));
    }),
    publish: async ({ runId, manifestHash, lease }) => stage(runId, 'PUBLISH', async () => { await deps.publication.publish(runId, manifestHash, lease); }),
    readPublished: async runId => deps.publication.read(runId),
  };
  const coordinator = new V1HostedStreamingCoordinator(coordinatorDeps);
  function stage<T>(runId: string, name: 'CAPTURE' | 'FINDER' | 'FRESHNESS' | 'PUBLISH', operation: () => Promise<T>) {
    return deps.diagnostics ? withManualRunStage(runId, name, operation) : operation();
  }
  async function readPublishedFinder(runId: string) {
    return deps.publication.withVerifiedRead(runId, toPublishedFinder);
  }
  async function toPublishedFinder(binding: V1PublicationBinding, artifacts: V1PublicationStreamArtifact[],
    readback: V1ApprovedFinderReadback | undefined) {
    if (readback && 'version' in readback.document && readback.document.version === 'finder-framed-v1') {
      throw new Error('V1_FRAMED_PUBLICATION_USE_SCOPED_READER');
    }
    const entry = artifacts.find(artifact => artifact.name === binding.candidateName);
    if (!entry || entry.name !== 'finder.json' || entry.type !== 'records' || entry.sha256 !== binding.candidateHash
      || !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > 32 * 1024 * 1024) {
      throw new Error('V1_PUBLICATION_CANDIDATE_INVALID');
    }
    let document: { classification?: string; validation?: string; result?: NBAFinderSummary; matchupProofs?: Record<string, NBAMatchup> };
    if (readback) document = readback.document;
    else {
      const parts: Buffer[] = [];
      let size = 0;
      const digest = createHash('sha256');
      for await (const part of entry.bytes()) {
        if (!(part instanceof Uint8Array) || part.byteLength < 1 || part.byteLength > 4 * 1024 * 1024
          || part.byteLength > entry.size - size) throw new Error('V1_PUBLICATION_CANDIDATE_INVALID');
        const bytes = Buffer.from(part);
        digest.update(bytes);
        size += bytes.length;
        parts.push(bytes);
      }
      if (size !== entry.size || digest.digest('hex') !== binding.candidateHash) throw new Error('V1_PUBLICATION_CANDIDATE_INVALID');
      try { document = await readFinderResearchDocument(Buffer.concat(parts), name => readResearchArtifact(artifacts, name)); }
      catch { throw new Error('V1_PUBLICATION_CANDIDATE_INVALID'); }
    }
    if (document.classification !== 'RESEARCH_ONLY' || document.validation !== 'UNVALIDATED'
      || !document.result || !Array.isArray(document.result.nbaCandidates) || document.result.nbaCandidates.length === 0
      || document.result.nbaCandidates.some(candidate => candidate.gameId !== document.result!.nbaCandidates[0].gameId
        || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
        || candidate.nbaPrediction?.eligibleForReview === true || candidate.nbaPrediction?.valueQualified === true)) {
      throw new Error('V1_PUBLICATION_CANDIDATE_INVALID');
    }
    const planEntry = artifacts.find(artifact => artifact.name === 'plan.json' && artifact.type === 'plan');
    if (!planEntry || planEntry.size < 1 || planEntry.size > 1_000_000) throw new Error('V1_PUBLICATION_PLAN_INVALID');
    let plan: V1SingleGamePlan;
    if (readback) plan = readback.plan;
    else {
      const planParts: Buffer[] = [];
      const planDigest = createHash('sha256');
      let planSize = 0;
      for await (const part of planEntry.bytes()) {
        if (!(part instanceof Uint8Array) || part.byteLength < 1 || part.byteLength > 4 * 1024 * 1024
          || part.byteLength > planEntry.size - planSize) throw new Error('V1_PUBLICATION_PLAN_INVALID');
        const bytes = Buffer.from(part);
        planDigest.update(bytes);
        planSize += bytes.length;
        planParts.push(bytes);
      }
      if (planSize !== planEntry.size || planDigest.digest('hex') !== planEntry.sha256) throw new Error('V1_PUBLICATION_PLAN_INVALID');
      try { plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(planParts))); }
      catch { throw new Error('V1_PUBLICATION_PLAN_INVALID'); }
    }
    const game = plan.games?.length === 1 ? plan.games[0] : null;
    if (!game || !/^\d{4}-\d{2}-\d{2}$/.test(plan.slateDate)
      || document.result.nbaCandidates.some(candidate => candidate.gameId !== game.gameId)) {
      throw new Error('V1_PUBLICATION_PLAN_INVALID');
    }
    return { runId: binding.runId, manifestHash: binding.manifestHash, candidateHash: binding.candidateHash,
      scheduledTipoffMs: binding.scheduledTipoffMs, pregameCutoffMs: binding.pregameCutoffMs,
      quoteExpiresAtMs: binding.quoteExpiresAtMs, slateDate: plan.slateDate,
      game: { gameId: game.gameId, eventId: game.eventId, home: game.home, away: game.away, scheduledStart: game.scheduledStart },
      result: document.result, matchupProofs: document.matchupProofs ?? {},
      ...(readback?.validity ? { validity: readback.validity } : {}) };
  }
  async function withFramedArtifacts<T>(runId: string, manifestHash: string, artifacts: V1PublicationStreamArtifact[],
    consume: (read: V1FramedFinderRead) => Promise<T>): Promise<T> {
    const reference = await deps.resolveRun(runId);
    if (!reference || !validHash(reference.planKey) || !validHash(reference.receiptKey)) throw new Error('V1_RUN_NOT_FOUND');
    async function read(name: string, type: V1PublicationStreamArtifact['type'], maximum: number) {
      const entries = artifacts.filter(item => item.name === name && item.type === type);
      if (entries.length !== 1 || entries[0].size < 1 || entries[0].size > maximum) {
        throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
      }
      const entry = entries[0];
      const parts: Buffer[] = [];
      let size = 0;
      const digest = createHash('sha256');
      for await (const part of entry.bytes()) {
        if (!(part instanceof Uint8Array) || part.byteLength < 1 || part.byteLength > 4 * 1024 * 1024
          || part.byteLength > entry.size - size) throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
        size += part.byteLength;
        digest.update(part);
        parts.push(Buffer.from(part));
      }
      if (size !== entry.size || digest.digest('hex') !== entry.sha256) throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
      return Buffer.concat(parts);
    }
    const planBytes = await read('plan.json', 'plan', 1_000_000);
    const receiptBytes = await read('receipt.json', 'receipts', 2_100_000);
    if (hash(planBytes) !== reference.planKey || hash(receiptBytes) !== reference.receiptKey) {
      throw new Error('V1_COMPLETED_CAPTURE_REFERENCE_MISMATCH');
    }
    const originalPlan = await deps.evidenceArchive.read(reference.planKey);
    if (!(originalPlan instanceof Uint8Array) || hash(originalPlan) !== reference.planKey
      || !Buffer.from(originalPlan).equals(planBytes)) throw new Error('V1_COMPLETED_CAPTURE_REFERENCE_MISMATCH');
    const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
    const game = plan.games?.length === 1 ? plan.games[0] : null;
    if (!game || !/^\d{4}-\d{2}-\d{2}$/.test(plan.slateDate)
      || nbaResearchSlateDate(game.scheduledStart) !== plan.slateDate) throw new Error('V1_COMPLETED_CAPTURE_FINDER_INVALID');
    const receipt = await readReceipt(reference.receiptKey, plan, true);
    if (!Buffer.from(receipt.bytes).equals(receiptBytes)) throw new Error('V1_COMPLETED_CAPTURE_RECEIPT_MISMATCH');
    const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
      await read('prepared-evidence.json', 'sources', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES))) as { startedAt?: unknown; evidenceBase64?: unknown };
    if (!Number.isSafeInteger(snapshot.startedAt) || typeof snapshot.evidenceBase64 !== 'string') {
      throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
    }
    const original = Buffer.from(snapshot.evidenceBase64, 'base64');
    if (original.length > MAX_PREPARED_EVIDENCE_BYTES || original.toString('base64') !== snapshot.evidenceBase64
      || reference.preparedEvidenceKey !== undefined && hash(original) !== reference.preparedEvidenceKey) {
      throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
    }
    let evidenceBytes = original;
    if (artifacts.some(item => item.name === 'refreshed-evidence.json')) {
      const refresh = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
        await read('refreshed-evidence.json', 'sources', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES))) as {
        startedAt?: unknown; evidenceBase64?: unknown; originalEvidenceKey?: unknown; previousEvidenceKey?: unknown; evidenceKey?: unknown;
      };
      if (refresh.startedAt !== snapshot.startedAt || typeof refresh.evidenceBase64 !== 'string'
        || refresh.originalEvidenceKey !== hash(original) || !validHash(refresh.previousEvidenceKey) || !validHash(refresh.evidenceKey)) {
        throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
      }
      evidenceBytes = Buffer.from(refresh.evidenceBase64, 'base64');
      if (evidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || evidenceBytes.toString('base64') !== refresh.evidenceBase64
        || hash(evidenceBytes) !== refresh.evidenceKey) {
        throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
      }
    }
    const finderBytes = await read('finder.json', 'records', 32 * 1024 * 1024);
    const document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(finderBytes)) as V1FramedFinderDocument;
    const frames = artifacts.filter(item => item.name === 'finder-candidates.bin' && item.type === 'records');
    const analyzedAt = Date.parse(document.result?.analyzedAt ?? '');
    const descriptor = document.candidateFrames;
    if (document.version !== 'finder-framed-v1' || document.classification !== 'RESEARCH_ONLY'
      || document.validation !== 'UNVALIDATED' || !document.scope || document.scope.runId !== runId
      || document.scope.gameId !== game.gameId || document.scope.eventId !== game.eventId
      || document.scope.planKey !== reference.planKey || document.scope.receiptKey !== reference.receiptKey
      || document.scope.evidenceKey !== hash(evidenceBytes)
      || document.scope.reuseManifestHash !== undefined && !validHash(document.scope.reuseManifestHash)
      || document.scope.generation !== undefined && (!Number.isSafeInteger(document.scope.generation)
        || document.scope.generation < 1 || document.scope.generation >= 1250)
      || !descriptor || descriptor.name !== 'finder-candidates.bin' || frames.length !== 1
      || frames[0].size !== descriptor.size || frames[0].sha256 !== descriptor.sha256
      || !document.result || document.result.researchComplete !== false || document.result.gamesAnalyzed !== 1
      || !Array.isArray(document.result.results) || document.result.results.length
      || !Array.isArray(document.result.nbaCandidates) || document.result.nbaCandidates.length
      || document.result.streamedCandidateCount !== descriptor.count || document.result.streamedCandidateDigest !== descriptor.digest
      || !document.progress || !Number.isSafeInteger(document.progress.count) || document.progress.count > 10_000
      || document.progress.count < descriptor.count || !validHash(document.progress.digest)
      || document.progress.count - descriptor.count !== (document.result.staleQuoteOmissions ?? 0)
      || document.progress.count === descriptor.count && document.progress.digest !== descriptor.digest
      || !document.matchupProofsByPlayer || typeof document.matchupProofsByPlayer !== 'object'
      || Array.isArray(document.matchupProofsByPlayer)
      || !Number.isFinite(analyzedAt) || analyzedAt < Number(snapshot.startedAt)
      || analyzedAt < Date.parse(receipt.receipt.observedAt) || analyzedAt > Date.now()
      || !Number.isFinite(Date.parse(document.capturedAt)) || Date.parse(document.capturedAt) < analyzedAt
      || Date.parse(document.capturedAt) > Date.now()
      || !Number.isFinite(Date.parse(game.scheduledStart)) || !Number.isFinite(Date.parse(game.providerStart))
      || analyzedAt >= Math.min(Date.parse(game.scheduledStart), Date.parse(game.providerStart))) {
      throw new Error('V1_COMPLETED_CAPTURE_FINDER_INVALID');
    }
    const archived = await restoreNBAArchivedPublicEvidence(evidenceBytes, plan.slateDate, analyzedAt);
    const prepared = readNBAArchivedPublicEvidence(archived, plan.slateDate);
    const scheduled = prepared.schedule.find(item => item.id === game.gameId && !item.completed
      && Date.parse(item.gameTime) === Date.parse(game.scheduledStart)
      && sameLocalSlateTeam(item.homeTeam.displayName, game.home) && sameLocalSlateTeam(item.awayTeam.displayName, game.away));
    if (!scheduled || !Number.isSafeInteger(prepared.observedAt) || prepared.observedAt > analyzedAt) {
      throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
    }
    type Quote = Pick<NBACandidate, 'id' | 'eventId' | 'playerName' | 'market' | 'line' | 'side'
      | 'book' | 'oddsAmerican' | 'priceTimestamp'>;
    const quotes: Quote[] = [];
    let identityBytes = 0;
    const fixedDescriptor = { ...descriptor };
    await visitFinderCandidateFrames(frames[0].bytes(), fixedDescriptor, candidate => {
      if (candidate.gameId !== game.gameId || candidate.eventId !== game.eventId || candidate.historicalReplay
        || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
        || candidate.nbaPrediction.eligibleForReview !== false || candidate.nbaPrediction.valueQualified !== false
        || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
        || candidate.eliteAnalysis?.researchQualified === true) throw new Error('V1_COMPLETED_CAPTURE_FINDER_INVALID');
      const { id, eventId, playerName, market, line, side, book, oddsAmerican, priceTimestamp } = candidate;
      const row = { id, eventId, playerName, market, line, side, book, oddsAmerican, priceTimestamp };
      identityBytes += Buffer.byteLength(JSON.stringify(row));
      if (identityBytes > 8 * 1024 * 1024) throw new Error('V1_FINDER_IDENTITY_LIMIT');
      quotes.push(row);
    });
    const selected = selectFreshFinderReceiptCandidates(quotes, receipt.receipt, receipt.expected, analyzedAt);
    const retainedIds = new Set(selected.candidates.map(candidate => candidate.id));
    const expiredIds = new Set(selected.expiredCandidateIds);
    const omitted = quotes.filter(candidate => !retainedIds.has(candidate.id));
    if (omitted.length !== selected.omitted || omitted.some(candidate => !expiredIds.has(candidate.id))) {
      throw new Error('V1_PUBLICATION_QUOTE_INVALID');
    }
    let active = true;
    try {
      return await consume({ runId, manifestHash, plan, receipt, document, analyzedAt: new Date(analyzedAt).toISOString(),
        evidenceObservedAt: new Date(prepared.observedAt).toISOString(), candidates: quotes.length,
        candidatesWithFreshQuotesAtAnalysis: selected.candidates.length, expiredQuoteCandidatesAtAnalysis: selected.omitted,
        visitCandidates: async visit => {
          if (!active || typeof visit !== 'function') throw new Error('V1_FRAMED_READER_CLOSED');
          await visitFinderCandidateFrames(frames[0].bytes(), fixedDescriptor, async candidate => {
            if (!active) throw new Error('V1_FRAMED_READER_CLOSED');
            await visit(candidate);
          });
          if (!active) throw new Error('V1_FRAMED_READER_CLOSED');
        } });
    } finally { active = false; }
  }
  async function withFramedCompletedCapture<T>(runId: string, consume: (read: V1FramedFinderRead) => Promise<T>) {
    if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
    const manifestHash = await deps.completedCheckpoint.read(runId);
    if (!manifestHash) return null;
    const spool = await verifiedSpool(deps.bundleArchive, manifestHash);
    try {
      const value = await withFramedArtifacts(runId, manifestHash, spool.artifacts, consume);
      if (await deps.completedCheckpoint.read(runId) !== manifestHash) throw new Error('V1_COMPLETED_CAPTURE_CHANGED');
      return value;
    } finally { await spool.close(); }
  }
  async function withFramedPublishedFinder<T>(runId: string,
    consume: (read: V1FramedPublishedFinderRead) => Promise<T>): Promise<T | null> {
    if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
    return deps.publication.withVerifiedRead(runId, async (binding, artifacts, readback, rootBinding) => {
      const state = await deps.registry.read(runId);
      const candidate = artifacts.find(item => item.name === 'finder.json' && item.type === 'records');
      if (!state || state.manifestHash !== rootBinding.manifestHash || rootBinding.runId !== runId
        || (state.headHash ?? state.manifestHash) !== binding.manifestHash || binding.runId !== runId
        || binding.candidateName !== 'finder.json' || candidate?.sha256 !== binding.candidateHash
        || !Number.isSafeInteger(binding.deadlineMs) || Date.now() > binding.deadlineMs) {
        throw new Error('V1_PUBLICATION_CANDIDATE_INVALID');
      }
      const value = await withFramedArtifacts(runId, binding.manifestHash, artifacts, async read => {
        if (!readback || !('version' in readback.document) || readback.document.version !== 'finder-framed-v1'
          || !readback.validity || !Array.isArray(readback.validity.records) || !Array.isArray(readback.validity.excluded)
          || !isDeepStrictEqual(readback.plan, read.plan) || !isDeepStrictEqual(readback.document, read.document)
          || Date.parse(read.plan.games[0].scheduledStart) !== binding.scheduledTipoffMs) {
          throw new Error('V1_PUBLICATION_CANDIDATE_INVALID');
        }
        return consume({ ...read, binding: { ...binding }, rootBinding: { ...rootBinding }, validity: readback.validity });
      });
      const confirmed = await deps.registry.read(runId);
      if (!confirmed || confirmed.manifestHash !== state.manifestHash || confirmed.headHash !== state.headHash
        || Date.now() > binding.deadlineMs) throw new Error('V1_PUBLICATION_CANDIDATE_CHANGED');
      return value;
    });
  }
  async function readCompletedCapture(runId: string, publishedManifestHash?: string) {
    if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
    if (publishedManifestHash !== undefined && !validHash(publishedManifestHash)) throw new Error('V1_RUN_REFERENCE_INVALID');
    const [reference, manifestHash] = await Promise.all([deps.resolveRun(runId),
      publishedManifestHash ? Promise.resolve(publishedManifestHash) : deps.completedCheckpoint.read(runId)]);
    if (!reference || !manifestHash) return null;
    const spool = await verifiedSpool(deps.bundleArchive, manifestHash);
    try {
      const artifacts = spool.artifacts;
      if (artifacts.some(entry => entry.name === 'finder-candidates.bin')) {
        throw new Error('V1_FRAMED_COMPLETED_READBACK_NOT_READY');
      }
      if (artifacts.some(entry => entry.size < 1 || entry.size > (entry.type === 'sources'
        && ['prepared-evidence.json', 'refreshed-evidence.json'].includes(entry.name)
        ? MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES : (entry.type === 'sources' ? 64 : 32) * 1024 * 1024))) {
        throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
      }
      async function read(name: string, type: V1HostedStreamingArtifact['type'], maximum: number) {
        const entry = artifacts.find(item => item.name === name && item.type === type);
        if (!entry || entry.size < 1 || entry.size > maximum) throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of entry.bytes()) {
          size += chunk.byteLength;
          if (chunk.byteLength < 1 || chunk.byteLength > 4 * 1024 * 1024 || size > entry.size) {
            throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
          }
          chunks.push(Buffer.from(chunk));
        }
        const bytes = Buffer.concat(chunks);
        if (size !== entry.size || hash(bytes) !== entry.sha256) throw new Error('V1_COMPLETED_CAPTURE_ARTIFACT_INVALID');
        return bytes;
      }
      const planBytes = await read('plan.json', 'plan', 1_000_000);
      const receiptBytes = await read('receipt.json', 'receipts', 2_100_000);
      if (hash(planBytes) !== reference.planKey || hash(receiptBytes) !== reference.receiptKey) {
        throw new Error('V1_COMPLETED_CAPTURE_REFERENCE_MISMATCH');
      }
      const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as V1SingleGamePlan;
      const receipt = await readReceipt(reference.receiptKey, plan, true);
      if (!Buffer.from(receipt.bytes).equals(receiptBytes)) throw new Error('V1_COMPLETED_CAPTURE_RECEIPT_MISMATCH');
      const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
        await read('prepared-evidence.json', 'sources', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES))) as { startedAt?: unknown; evidenceBase64?: unknown };
      if (!Number.isSafeInteger(snapshot.startedAt) || typeof snapshot.evidenceBase64 !== 'string') {
        throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
      }
      const originalEvidenceBytes = Buffer.from(snapshot.evidenceBase64, 'base64');
      if (originalEvidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || originalEvidenceBytes.toString('base64') !== snapshot.evidenceBase64
        || reference.preparedEvidenceKey !== undefined && hash(originalEvidenceBytes) !== reference.preparedEvidenceKey) {
        throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
      }
      let evidenceBytes = originalEvidenceBytes;
      const refreshedEntry = artifacts.find(item => item.name === 'refreshed-evidence.json');
      if (refreshedEntry) {
        const refresh = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(
          await read('refreshed-evidence.json', 'sources', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES))) as {
          startedAt?: unknown; evidenceBase64?: unknown; originalEvidenceKey?: unknown; evidenceKey?: unknown; previousEvidenceKey?: unknown;
        };
        if (refresh.startedAt !== snapshot.startedAt || typeof refresh.evidenceBase64 !== 'string'
          || refresh.originalEvidenceKey !== hash(originalEvidenceBytes) || !validHash(refresh.evidenceKey)
          || !validHash(refresh.previousEvidenceKey)) throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
        evidenceBytes = Buffer.from(refresh.evidenceBase64, 'base64');
        if (evidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || evidenceBytes.toString('base64') !== refresh.evidenceBase64
          || hash(evidenceBytes) !== refresh.evidenceKey) {
          throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
        }
      }
      const finderDocument = await readFinderResearchDocument(await readResearchArtifact(artifacts, 'finder.json'),
        name => readResearchArtifact(artifacts, name));
      const analyzedAt = Date.parse(finderDocument.result?.analyzedAt ?? '');
      const game = plan.games?.length === 1 ? plan.games[0] : null;
      if (!game || !Number.isFinite(analyzedAt) || analyzedAt < Date.parse(receipt.receipt.observedAt)
        || finderDocument.classification !== 'RESEARCH_ONLY' || finderDocument.validation !== 'UNVALIDATED'
        || !Array.isArray(finderDocument.result?.nbaCandidates) || finderDocument.result.nbaCandidates.length < 1
        || finderDocument.result.nbaCandidates.some(candidate => candidate.gameId !== game.gameId || candidate.historicalReplay
          || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
          || candidate.nbaPrediction?.eligibleForReview !== false || candidate.nbaPrediction?.valueQualified !== false
          || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
          || candidate.eliteAnalysis?.researchQualified === true)) throw new Error('V1_COMPLETED_CAPTURE_FINDER_INVALID');
      const archived = await restoreNBAArchivedPublicEvidence(evidenceBytes, plan.slateDate, analyzedAt);
      const prepared = readNBAArchivedPublicEvidence(archived, plan.slateDate);
      const scheduled = prepared.schedule.find(item => item.id === game.gameId && !item.completed
        && Date.parse(item.gameTime) === Date.parse(game.scheduledStart)
        && sameLocalSlateTeam(item.homeTeam.displayName, game.home) && sameLocalSlateTeam(item.awayTeam.displayName, game.away));
      if (!scheduled || !Number.isSafeInteger(prepared.observedAt) || prepared.observedAt > analyzedAt) {
        throw new Error('V1_COMPLETED_CAPTURE_EVIDENCE_INVALID');
      }
      const selected = selectFreshFinderReceiptCandidates(finderDocument.result.nbaCandidates, receipt.receipt,
        receipt.expected, analyzedAt);
      return { runId, manifestHash, plan, receipt, finderDocument, evidenceBytes, analyzedAt: new Date(analyzedAt).toISOString(),
        evidenceObservedAt: new Date(prepared.observedAt).toISOString(), candidates: finderDocument.result.nbaCandidates.length,
        candidatesWithFreshQuotesAtAnalysis: selected.candidates.length, expiredQuoteCandidatesAtAnalysis: selected.omitted };
    } finally { await spool.close(); }
  }
  // The return value deliberately contains no candidates. Callers must use
  // withFramedPublishedFinder while the authenticated spool is alive.
  async function resumeFramedPublication(runId: string, lease: V1RunLeaseOwnership):
    Promise<{ runId: string; manifestHash: string } | null> {
    if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
    if (!deps.experimentalBoundedFreshCapture || !lease || !deps.progressCheckpoint) {
      throw new Error('V1_BOUNDED_FINDER_SCOPE_UNSUPPORTED');
    }
    const state = await deps.registry.read(runId);
    if (state?.headHash) throw new Error('V1_FRAMED_PUBLICATION_REVISION_NOT_READY');
    if (state) {
      const existing = await withFramedPublishedFinder(runId, async read => ({ runId, manifestHash: read.manifestHash }));
      if (existing) return existing;
    }
    const originalHash = state?.manifestHash ?? await deps.completedCheckpoint.read(runId);
    if (!originalHash) return null;
    const captureHash = await deps.checkpoint.read(runId);
    if (!captureHash) throw new Error('V1_CAPTURE_CHECKPOINT_MISSING');
    const registered = await verifiedSpool(deps.bundleArchive, originalHash);
    try {
      const captured = { artifacts: await registered.capturePrefix(captureHash) };
      {
        const old = await withFramedArtifacts(runId, originalHash, registered.artifacts,
          async read => ({ document: read.document }));
        const restored = await coordinatorDeps.reconstructCapture!(runId, captured.artifacts, lease);
        let capture = restored.capture;
        let evidence = restored.evidence;
        let finder: NBAFinderSummary;
        let working = registered;
        let workingHash = originalHash;
        let replacementSpool: Awaited<ReturnType<typeof verifiedSpool>> | undefined;
        try {
          if (old.document.scope.evidenceKey !== capture.evidenceKey) {
            const refreshed = await coordinatorDeps.finder(capture, evidence, lease);
            const output = [...captured.artifacts, ...refreshed.artifacts];
            const saved = await saveGeneratedArtifacts(output);
            replacementSpool = await verifiedSpool(deps.bundleArchive, saved.sha256, output, saved.size);
            working = replacementSpool;
            workingHash = saved.sha256;
            finder = refreshed.value;
          } else {
            finder = old.document.result;
          }
          for (let attempts = 0; ; attempts++) {
            const finalized = await coordinatorDeps.finalize!(capture, finder, working.artifacts, evidence, lease);
            if (!finalized) break;
            if ('notFresh' in finalized) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
            if (attempts >= 3) {
              await disposeStreamingArtifacts(finalized.artifacts);
              throw new Error('V1_FINALIZATION_LIMIT');
            }
            const output = finalized.artifacts;
            const saved = await saveGeneratedArtifacts(output);
            const next = await verifiedSpool(deps.bundleArchive, saved.sha256, output, saved.size);
            if (replacementSpool) await replacementSpool.close();
            replacementSpool = next;
            working = next;
            workingHash = saved.sha256;
            capture = finalized.capture ?? capture;
            evidence = finalized.evidence ?? evidence;
            finder = finalized.finder;
          }
          if (!await coordinatorDeps.fresh(evidence, capture, finder)) {
            throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
          }
          if (!state) {
            await deps.registry.register(runId, workingHash, lease);
          } else if (workingHash !== originalHash) {
            await deps.registry.replaceUnpublished(runId, originalHash, workingHash, lease);
          }
          const confirmed = await deps.registry.read(runId);
          if (!confirmed || confirmed.manifestHash !== workingHash || confirmed.headHash !== null
            || !await coordinatorDeps.fresh(evidence, capture, finder)) {
            throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
          }
          await deps.publication.publish(runId, workingHash, lease);
          const result = await withFramedPublishedFinder(runId, async read => ({ runId, manifestHash: read.manifestHash }));
          if (!result || result.manifestHash !== workingHash) throw new Error('V1_PUBLICATION_READBACK_FAILED');
          return result;
        } finally { if (replacementSpool) await replacementSpool.close(); }
      }
    } finally { await registered.close(); }
  }
  async function reviseFramedPublishedEvidence(runId: string, lease: V1RunLeaseOwnership):
    Promise<{ runId: string; manifestHash: string } | null> {
    if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
    if (!deps.experimentalBoundedFreshCapture || !lease || !deps.progressCheckpoint || !deps.publication.publishRevision) {
      throw new Error('V1_PUBLICATION_REVISION_UNAVAILABLE');
    }
    const state = await deps.registry.read(runId);
    if (!state) return null;
    const previousHash = state.headHash ?? state.manifestHash;
    const captureHash = await deps.checkpoint.read(runId);
    if (!captureHash) throw new Error('V1_CAPTURE_CHECKPOINT_MISSING');
    const previous = await verifiedSpool(deps.bundleArchive, previousHash);
    try {
      const captured = { artifacts: await previous.capturePrefix(captureHash) };
      {
        const old = await withFramedArtifacts(runId, previousHash, previous.artifacts, async read => read.document);
        const restored = await coordinatorDeps.reconstructCapture!(runId, captured.artifacts, lease);
        const refreshed = await coordinatorDeps.finder(restored.capture, restored.evidence, lease);
        const refresh = refreshed.artifacts.find(item => item.name === 'refreshed-evidence.json' && item.type === 'sources');
        if (!refresh || restored.capture.evidenceKey === old.scope.evidenceKey) {
          await disposeStreamingArtifacts(refreshed.artifacts);
          throw new Error('V1_PUBLICATION_EVIDENCE_UNCHANGED');
        }
        const receipt = captured.artifacts.find(item => item.name === 'receipt.json' && item.type === 'receipts');
        if (!receipt || receipt.sha256 !== restored.capture.receiptKey) {
          await disposeStreamingArtifacts(refreshed.artifacts);
          throw new Error('V1_PUBLICATION_RECEIPT_INVALID');
        }
        const revision = artifact('report', 'publication-revision.json', Buffer.from(JSON.stringify({
          version: 1, rootManifestHash: state.manifestHash, previousRevisionHash: state.headHash,
          receiptHash: receipt.sha256, evidenceHash: restored.capture.evidenceKey, createdAt: Date.now(),
        })));
        let output = [...captured.artifacts, ...refreshed.artifacts, revision];
        let finder = refreshed.value;
        let capture = restored.capture;
        let evidence = restored.evidence;
        let spool: Awaited<ReturnType<typeof verifiedSpool>> | undefined;
        let manifestHash = '';
        try {
          for (let attempts = 0; ; attempts++) {
            const saved = await saveGeneratedArtifacts(output);
            const next = await verifiedSpool(deps.bundleArchive, saved.sha256, output, saved.size);
            if (spool) await spool.close();
            spool = next;
            manifestHash = saved.sha256;
            const finalized = await coordinatorDeps.finalize!(capture, finder, spool.artifacts, evidence, lease);
            if (!finalized) break;
            if ('notFresh' in finalized) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
            if (attempts >= 3) {
              await disposeStreamingArtifacts(finalized.artifacts);
              throw new Error('V1_FINALIZATION_LIMIT');
            }
            output = finalized.artifacts;
            finder = finalized.finder;
            capture = finalized.capture ?? capture;
            evidence = finalized.evidence ?? evidence;
          }
          if (!await coordinatorDeps.fresh(evidence, capture, finder)) {
            throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
          }
          await deps.publication.publishRevision(runId, manifestHash, lease);
          const result = await withFramedPublishedFinder(runId, async read => ({ runId, manifestHash: read.manifestHash }));
          if (!result || result.manifestHash !== manifestHash) throw new Error('V1_PUBLICATION_READBACK_FAILED');
          return result;
        } finally { if (spool) await spool.close(); }
      }
    } finally { await previous.close(); }
  }
  async function resumePublication(runId: string, lease?: V1RunLeaseOwnership): Promise<Awaited<ReturnType<typeof readPublishedFinder>>> {
    let state = await deps.registry.read(runId);
    if (!state) return null;
    let manifest = await deps.bundleArchive.loadManifest(state.manifestHash);
    if (hash(Buffer.from(JSON.stringify(manifest))) !== state.manifestHash) throw new Error('V1_PUBLICATION_MANIFEST_INVALID');
    if (manifest.artifacts.some(item => item.name === 'finder-candidates.bin')) {
      throw new Error('V1_FRAMED_PUBLICATION_RECOVERY_NOT_READY');
    }
    async function readBytes(name: string, maximum: number) {
      const entry = manifest.artifacts.find(item => item.name === name);
      if (!entry || entry.size > maximum) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of deps.bundleArchive.readArtifactUnverifiedUntilComplete(manifest, name)) {
        size += part.length;
        if (size > entry.size) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
        parts.push(Buffer.from(part));
      }
      const bytes = Buffer.concat(parts);
      if (bytes.length !== entry.size || hash(bytes) !== entry.sha256) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      return bytes;
    }
    async function read(name: string, maximum: number) {
      const bytes = await readBytes(name, maximum);
      return name === 'finder.json' ? await readFinderResearchDocument(bytes, batch => readBytes(batch, 32 * 1024 * 1024))
        : JSON.parse(bytes.toString('utf8'));
    }
    const plan = await read('plan.json', 1_000_000) as V1SingleGamePlan;
    const snapshot = await read('prepared-evidence.json', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES);
    let document = await read('finder.json', 32 * 1024 * 1024);
    const reference = await deps.resolveRun(runId);
    if (!reference) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
    if (typeof snapshot.evidenceBase64 !== 'string') throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
    const originalEvidenceBytes = Buffer.from(snapshot.evidenceBase64, 'base64');
    if (originalEvidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || originalEvidenceBytes.toString('base64') !== snapshot.evidenceBase64
      || reference.preparedEvidenceKey !== undefined && (!validHash(reference.preparedEvidenceKey) || hash(originalEvidenceBytes) !== reference.preparedEvidenceKey)) {
      throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
    }
    let evidenceBytes = originalEvidenceBytes;
    let token: NBAPreparedPublicEvidence;
    let currentManifestHash = state.manifestHash;
    const refreshUnpublishedManifest = async (): Promise<NBAPreparedPublicEvidence> => {
      if (!lease || !deps.progressCheckpoint) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      const streamingArtifacts = manifest.artifacts.map(item => ({ ...item,
        bytes: () => deps.bundleArchive.readArtifactUnverifiedUntilComplete(manifest, item.name) }));
      const restored = await coordinatorDeps.reconstructCapture!(runId, streamingArtifacts, lease);
      const refreshed = await coordinatorDeps.finder(restored.capture, restored.evidence, lease);
      const hasRefreshedEvidence = refreshed.artifacts.some(item => item.name === 'refreshed-evidence.json');
      const retained = streamingArtifacts.filter(item => (!hasRefreshedEvidence || item.name !== 'refreshed-evidence.json')
        && item.name !== 'finder.json' && !/^finder-batch-\d{3}\.json$/.test(item.name))
        .map(({ type, name, size, sha256, bytes }) => ({ type, name, size, sha256, bytes: bytes() }));
      const replacement = await deps.bundleArchive.save([...retained, ...refreshed.artifacts.map(item => ({
        type: item.type, name: item.name, size: item.size, sha256: item.sha256, bytes: item.bytes(),
      }))]);
      if ((await coordinator.inspectManifest(replacement.sha256)).status !== 'VERIFIED') throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      await deps.registry.replaceUnpublished(runId, currentManifestHash, replacement.sha256, lease);
      currentManifestHash = replacement.sha256;
      state = { manifestHash: replacement.sha256, headHash: null };
      manifest = await deps.bundleArchive.loadManifest(state.manifestHash);
      if (hash(Buffer.from(JSON.stringify(manifest))) !== state.manifestHash) throw new Error('V1_PUBLICATION_MANIFEST_INVALID');
      document = await read('finder.json', 32 * 1024 * 1024);
      const refreshedEvidence = await read('refreshed-evidence.json', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES);
      evidenceBytes = Buffer.from(refreshedEvidence.evidenceBase64, 'base64');
      if (evidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES
        || evidenceBytes.toString('base64') !== refreshedEvidence.evidenceBase64) {
        throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      }
      return restored.capture.token;
    };
    if (manifest.artifacts.some(item => item.name === 'refreshed-evidence.json')) {
      const refresh = await read('refreshed-evidence.json', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES);
      if (refresh.startedAt !== snapshot.startedAt || typeof refresh.evidenceBase64 !== 'string'
        || refresh.originalEvidenceKey !== hash(originalEvidenceBytes) || !validHash(refresh.previousEvidenceKey)
        || !validHash(refresh.evidenceKey)) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      evidenceBytes = Buffer.from(refresh.evidenceBase64, 'base64');
      if (evidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES || evidenceBytes.toString('base64') !== refresh.evidenceBase64
        || hash(evidenceBytes) !== refresh.evidenceKey) {
        throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      }
    }
    try {
      token = await restoreNBAStrictPublicEvidence(evidenceBytes, plan.slateDate);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'NBA_PREPARED_SNAPSHOT_INVALID') throw error;
      token = await refreshUnpublishedManifest();
    }
    const originalPlan = await deps.evidenceArchive.read(reference.planKey);
    if (!(originalPlan instanceof Uint8Array) || hash(originalPlan) !== reference.planKey
      || manifest.artifacts.find(item => item.name === 'plan.json')?.sha256 !== reference.planKey
      || manifest.artifacts.find(item => item.name === 'receipt.json')?.sha256 !== reference.receiptKey) {
      throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
    }
    await read('receipt.json', 2_100_000);
    while (true) {
      const current = await readPartialPublicationReceipt(reference.receiptKey, plan);
      const currentSelection = capturePolicyRequiresOfficialReport(plan) && Date.parse(plan.games[0].scheduledStart) - Date.now() > 6 * 3600000
        ? null : requireCaptureReadiness(token, plan.slateDate, plan.games[0].gameId,
          current.receipt.requestedMarkets, Date.now(), !capturePolicyRequiresOfficialReport(plan));
      const currentCapture: Capture = { plan, planKey: reference.planKey, receiptKey: reference.receiptKey,
        originalEvidenceKey: hash(originalEvidenceBytes), evidenceKey: hash(evidenceBytes), evidenceBytes,
        evidenceAsOf: Date.now(), receipt: current, token, startedAt: snapshot.startedAt,
        eligibleProps: currentSelection ? selectPreparedReceiptProps(current.props, currentSelection) : current.props };
      const analyzedAt = Date.parse(document.result?.analyzedAt);
      if (!Number.isSafeInteger(snapshot.startedAt) || snapshot.startedAt > Date.now() || !Number.isFinite(analyzedAt) || analyzedAt < snapshot.startedAt
        || analyzedAt > Date.now() || !isPreparedFinderFresh(token, plan.slateDate, document.result)) {
        token = await refreshUnpublishedManifest();
        continue;
      }
      const selected = selectFreshFinderReceiptCandidates(document.result.nbaCandidates, current.receipt, current.expected, Date.parse(document.result.analyzedAt));
      if (!selected.candidates.length) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      requireExpiredOmissions(document.result.nbaCandidates, selected);
      const currentResult = { ...document.result, nbaCandidates: selected.candidates,
        ...(selected.omitted ? { staleQuoteOmissions: (document.result.staleQuoteOmissions ?? 0) + selected.omitted } : {}) };
      const marketCoverage = currentMarketCoverage(currentCapture, current, currentResult, Date.parse(document.result.analyzedAt));
      if (!selected.omitted && isDeepStrictEqual(document.result.marketCoverage, marketCoverage)) break;
      if (!lease) throw new Error('V1_PUBLICATION_FRESHNESS_REVALIDATION_REQUIRED');
      const selectedIds = new Set(selected.candidates.map(candidate => candidate.id));
      document = { ...document, result: { ...currentResult, marketCoverage },
        matchupProofs: Object.fromEntries(Object.entries(document.matchupProofs ?? {}).filter(([id]) => selectedIds.has(id))) };
      const output = await encodeFinderResearchDocument(document);
      const retained = manifest.artifacts.filter(item => item.name !== 'finder.json' && !/^finder-batch-\d{3}\.json$/.test(item.name))
        .map(item => ({ type: item.type, name: item.name, size: item.size, sha256: item.sha256,
          bytes: deps.bundleArchive.readArtifactUnverifiedUntilComplete(manifest, item.name) }));
      const replacement = await deps.bundleArchive.save([...retained, ...output.map(item => {
        const descriptor = artifact('records', item.name, item.bytes);
        return { ...descriptor, bytes: descriptor.bytes() };
      })]);
      if ((await coordinator.inspectManifest(replacement.sha256)).status !== 'VERIFIED') throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      await deps.registry.replaceUnpublished(runId, state.manifestHash, replacement.sha256, lease);
      state = { manifestHash: replacement.sha256, headHash: null };
      manifest = await deps.bundleArchive.loadManifest(state.manifestHash);
      if (hash(Buffer.from(JSON.stringify(manifest))) !== state.manifestHash) throw new Error('V1_PUBLICATION_MANIFEST_INVALID');
    }
    await deps.publication.publish(runId, state.manifestHash, lease);
    const publication = await readPublishedFinder(runId);
    if (!publication || publication.manifestHash !== state.manifestHash) throw new Error('V1_PUBLICATION_READBACK_FAILED');
    return publication;
  }
  async function revisePublishedEvidence(runId: string, lease: V1RunLeaseOwnership) {
    if (!deps.publication.publishRevision || !deps.progressCheckpoint) throw new Error('V1_PUBLICATION_REVISION_UNAVAILABLE');
    const state = await deps.registry.read(runId);
    if (!state) return null;
    const previousManifestHash = state.headHash ?? state.manifestHash;
    const manifest = await deps.bundleArchive.loadManifest(previousManifestHash);
    if (hash(Buffer.from(JSON.stringify(manifest))) !== previousManifestHash) throw new Error('V1_PUBLICATION_MANIFEST_INVALID');
    if (manifest.artifacts.some(item => item.name === 'finder-candidates.bin')) {
      throw new Error('V1_FRAMED_PUBLICATION_REVISION_NOT_READY');
    }
    const streamingArtifacts = manifest.artifacts.map(item => ({ ...item,
      bytes: () => deps.bundleArchive.readArtifactUnverifiedUntilComplete(manifest, item.name) }));
    const restored = await coordinatorDeps.reconstructCapture!(runId, streamingArtifacts, lease);
    const refreshed = await coordinatorDeps.finder(restored.capture, restored.evidence, lease);
    const refresh = refreshed.artifacts.find(item => item.name === 'refreshed-evidence.json');
    if (!refresh) {
      const current = await readPublishedFinder(runId);
      if (current) return current;
      throw new Error('V1_PUBLICATION_EVIDENCE_UNCHANGED');
    }
    const receipt = manifest.artifacts.find(item => item.name === 'receipt.json');
    if (!receipt) throw new Error('V1_PUBLICATION_RECEIPT_INVALID');
    const refreshParts: Buffer[] = [];
    let refreshSize = 0;
    for await (const part of refresh.bytes()) {
      refreshSize += part.byteLength;
      if (refreshSize > refresh.size || refreshSize > MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      refreshParts.push(Buffer.from(part));
    }
    const refreshBytes = Buffer.concat(refreshParts);
    if (refreshSize !== refresh.size || hash(refreshBytes) !== refresh.sha256) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
    const refreshRecord = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(refreshBytes)) as { evidenceKey?: unknown };
    if (!validHash(refreshRecord.evidenceKey)) throw new Error('V1_PUBLICATION_EVIDENCE_INVALID');
    const revision = { version: 1 as const, rootManifestHash: state.manifestHash,
      previousRevisionHash: state.headHash, receiptHash: receipt.sha256, evidenceHash: refreshRecord.evidenceKey,
      createdAt: Date.now() };
    const retained = streamingArtifacts.filter(item => item.name !== 'finder.json'
      && !/^finder-batch-\d{3}\.json$/.test(item.name) && item.name !== 'publication-revision.json'
      && item.name !== 'refreshed-evidence.json')
      .map(({ type, name, size, sha256, bytes }) => ({ type, name, size, sha256, bytes: bytes() }));
    const revisionArtifact = artifact('report', 'publication-revision.json', Buffer.from(JSON.stringify(revision)));
    const replacement = await deps.bundleArchive.save([...retained, ...refreshed.artifacts.map(item => ({
      type: item.type, name: item.name, size: item.size, sha256: item.sha256, bytes: item.bytes(),
    })), { type: revisionArtifact.type, name: revisionArtifact.name, size: revisionArtifact.size,
      sha256: revisionArtifact.sha256, bytes: revisionArtifact.bytes() }]);
    if ((await coordinator.inspectManifest(replacement.sha256)).status !== 'VERIFIED') {
      throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
    }
    await deps.publication.publishRevision(runId, replacement.sha256, lease);
    const publication = await readPublishedFinder(runId);
    if (!publication || publication.manifestHash !== replacement.sha256) throw new Error('V1_PUBLICATION_READBACK_FAILED');
    return publication;
  }
  return { prepareCapture: (runId: string, preparedPublicEvidence?: NBAPreparedPublicEvidence, lease?: V1RunLeaseOwnership) => coordinator.prepareCapture(runId, { runId, preparedPublicEvidence }, lease),
    resumeCapture: (runId: string, lease?: V1RunLeaseOwnership) => coordinator.resumeCapture(runId, lease),
    inspectCapture: (runId: string) => coordinator.inspectCapture(runId), readCompletedCapture: async (runId: string) => {
      const completed = await readCompletedCapture(runId);
      if (!completed) return null;
      const { evidenceBytes: _evidenceBytes, ...result } = completed;
      void _evidenceBytes;
      return result;
    },
    publishPrepared: (runId: string, manifestHash: string, lease?: V1RunLeaseOwnership) => coordinator.publishPrepared(runId, manifestHash, lease),
    discardPrepared: (runId: string, lease: V1RunLeaseOwnership) => coordinator.discardPrepared(runId, lease),
    readPublication: (runId: string) => deps.publication.read(runId), readPublishedFinder,
    withFramedCompletedCapture, withFramedPublishedFinder, resumePublication, resumeFramedPublication,
    revisePublishedEvidence, reviseFramedPublishedEvidence };
}