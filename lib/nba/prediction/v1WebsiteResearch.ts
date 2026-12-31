import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { withCachedOddsOnly } from '../../odds/client';
import { createV1ReceiptBlobAdapter } from './v1ReceiptBlobAdapter';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createNBAV1PrivateStreamingArchive } from './v1PrivateArchive.mjs';
import { isV1FramedApprovalVisitor, V1DurableStreamingPublication, type V1PublicationStreamArtifact } from './v1DurablePublication';
import { createV1HostedRegistry } from './v1HostedRegistry';
import { createV1RunLease, type V1RunLeaseOwnership } from './v1RunLease';
import { createV1CaptureCheckpoint, createV1CompletedCheckpoint } from './v1CaptureCheckpoint';
import { resolveV1RunReceipt } from './v1RunReceiptReference';
import { createV1SingleGameResearchBundle, isPreparedFinderFresh, MAX_PREPARED_EVIDENCE_BYTES, MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES,
  type V1FramedFinderDocument, type V1FramedPublishedFinderRead } from './v1SingleGameResearchBundle';
import { restoreNBAStrictPublicEvidence, readNBAPreparedGameParticipation, readNBAPreparedGameStatuses,
  readNBAPreparedSourceCaptures, readNBAStrictPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { verifyNBAUpcomingGame } from '../gameEligibility';
import type { NBAGame } from '../types';
import { kvEval } from '../../storage/kv';
import type { V1SingleGamePlan } from './v1SingleGameReceipt';
import { buildResearchSessionFromCandidates, type NBAHistoricalSummary, type ResearchCandidateRecord } from '../../ai/agent/session';
import type { NBACandidate } from '../../finder/nbaEngine';
import type { PickPresentationInput } from '../presentation';
import { nbaArchivedFinderCandidateToGeneric, nbaFinderCandidateToGeneric } from '../../ai/agent/tools';
import { unclassifiedNBAPropResearch } from './gameLines/presentationBridge';
import { readFinderResearchDocument } from './finderResearchDocument';
import { visitFinderCandidateFrames } from './finderCandidateFrames';
import { resolveNBAMatchup } from '../presentation/matchup';
import { V1ArchivedBatchCheckpoint } from './v1ArchivedBatchCheckpoint';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { selectFreshFinderReceiptCandidates } from './freshFinderReceipt';
import { recordManualRunFailure } from '../manualRunDiagnostics';
import { markPermanentPurchasedPublished, readPermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { visitV1CompletedArchivedResearch } from './v1ArchivedResearch';
import { readV1MixedGameReceipt } from './v1RetainedReceipts';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import { expiredNBAResearchMarkets, nbaResearchMarketCoverage, nbaResearchReceiptToProps } from './researchReceipt';
import { researchV1ReceiptGameLines } from './gameLines/receiptResearch';
import { preparedNBAGameIntelligence } from './gameLines/preparedGameIntelligence';
import { boundV1PublicationEvidence } from './v1EvidenceValidity';
import { buildV1MarketCoverage } from './v1MarketCoverage';
import { requirePreparedAcquisitionReadiness, selectPreparedReceiptProps } from './v1PreparedAcquisitionReadiness';
import { resolveV1BoundedFreshCapture } from './v1BoundedFreshCapture';

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function v1FinderFailureReportOwnership(error: unknown): V1RunLeaseOwnership | null {
  if (!(error instanceof Error) || !('finderLease' in error)) return null;
  const ownership: unknown = error.finderLease;
  return ownership && typeof ownership === 'object' && !Array.isArray(ownership)
    && 'owner' in ownership && typeof ownership.owner === 'string' && /^[a-f0-9]{64}$/.test(ownership.owner)
    && 'epoch' in ownership && typeof ownership.epoch === 'number'
    && Number.isSafeInteger(ownership.epoch) && ownership.epoch > 0
    ? { owner: ownership.owner, epoch: ownership.epoch } : null;
}

function throwWithFinderLease(error: unknown, lease: V1RunLeaseOwnership): never {
  if (error instanceof Error) Object.defineProperty(error, 'finderLease', { value: lease });
  throw error;
}
const redis = { execute: (script: string, keys: string[], args: Array<string | number>) => kvEval(script, keys, args) };
let bundle: ReturnType<typeof createV1SingleGameResearchBundle> | null = null;
let framedRecoveryBundle: ReturnType<typeof createV1SingleGameResearchBundle> | null = null;
let syntheticFixture: Promise<import('./v1WebsiteSyntheticFixture').V1WebsiteSyntheticFixture> | null = null;

function syntheticPreviewEnabled() {
  return process.env.NODE_ENV !== 'production' && process.env.NBA_V1_SYNTHETIC_PREVIEW === 'true';
}

async function getSyntheticFixture() {
  if (!syntheticFixture) syntheticFixture = import('./v1WebsiteSyntheticFixture').then(module => module.createV1WebsiteSyntheticFixture());
  return syntheticFixture;
}

async function readArtifact(artifacts: V1PublicationStreamArtifact[], name: string, limit: number): Promise<Buffer> {
  const artifact = artifacts.find(item => item.name === name);
  if (!artifact) throw new Error('V1_PUBLICATION_ARTIFACT_MISSING');
  const chunks: Buffer[] = [];
  let size = 0;
  const hash = createHash('sha256');
  for await (const chunk of artifact.bytes()) {
    if (!(chunk instanceof Uint8Array) || chunk.byteLength < 1 || chunk.byteLength > 4 * 1024 * 1024
      || chunk.byteLength > limit - size) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
    chunks.push(Buffer.from(chunk));
    size += chunk.byteLength;
    hash.update(chunk);
  }
  if (size !== artifact.size || hash.digest('hex') !== artifact.sha256) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
  return Buffer.concat(chunks);
}

function parseJson<Document extends object>(bytes: Buffer): Document {
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
  return value as Document;
}

type ApprovalCandidate = Pick<NBACandidate, 'id' | 'eventId' | 'gameId' | 'playerId' | 'teamId' | 'playerName' | 'playerMatch'
  | 'market' | 'line' | 'side' | 'book' | 'oddsAmerican' | 'priceTimestamp'> & {
    nbaPrediction: Pick<NonNullable<NBACandidate['nbaPrediction']>, 'modelVersion'> | null;
  };

export async function approveV1WebsiteArtifacts({ artifacts, runId, visitFramedCandidates }: {
  artifacts: V1PublicationStreamArtifact[]; runId?: string;
  visitFramedCandidates?: (visit: (candidate: NBACandidate) => Promise<void> | void) => Promise<void>;
},
  verifyCurrent?: (date: string, game: NBAGame) => Promise<boolean>, mixedArchive?: V1ReceiptArchive) {
      const planBytes = await readArtifact(artifacts, 'plan.json', 1_000_000);
      const plan = parseJson<V1SingleGamePlan>(planBytes);
      const receiptBytes = await readArtifact(artifacts, 'receipt.json', 2_100_000);
      const receipt = parseJson<{ bodyBase64: string; bodySha256: string; bodyCompletedAt: string; eventId: string; httpStatus: number }>(receiptBytes);
      const finderBytes = await readArtifact(artifacts, 'finder.json', 32 * 1024 * 1024);
      const framed = (() => {
        const header = parseJson<{ version?: string }>(finderBytes);
        return header.version === 'finder-framed-v1' ? header as V1FramedFinderDocument : null;
      })();
      if (!framed && artifacts.some(item => item.name === 'finder-candidates.bin')) throw new Error('V1_PUBLICATION_CONTENT_INVALID');
      const legacy = framed ? null : await readFinderResearchDocument(finderBytes,
        name => readArtifact(artifacts, name, 32 * 1024 * 1024));
      const finderDocument = framed ?? legacy!;
      const game = plan.games?.length === 1 ? plan.games[0] : null;
      const snapshot = parseJson<{ startedAt: number; evidenceBase64: string }>(await readArtifact(artifacts, 'prepared-evidence.json', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES));
      if (typeof snapshot.evidenceBase64 !== 'string') throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      const original = Buffer.from(snapshot.evidenceBase64, 'base64');
      if (original.length > MAX_PREPARED_EVIDENCE_BYTES || original.toString('base64') !== snapshot.evidenceBase64) {
        throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      }
      const refreshEntry = artifacts.find(artifact => artifact.name === 'refreshed-evidence.json');
      let evidenceBytes = original;
      if (refreshEntry) {
        const refresh = parseJson<{ startedAt: number; evidenceBase64: string; evidenceKey: string; originalEvidenceKey: string; previousEvidenceKey: string }>(
          await readArtifact(artifacts, 'refreshed-evidence.json', MAX_PREPARED_EVIDENCE_ENVELOPE_BYTES));
        if (typeof refresh.evidenceBase64 !== 'string') throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
        evidenceBytes = Buffer.from(refresh.evidenceBase64, 'base64');
        const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
        if (refresh.startedAt !== snapshot.startedAt || evidenceBytes.length > MAX_PREPARED_EVIDENCE_BYTES
          || evidenceBytes.toString('base64') !== refresh.evidenceBase64
          || sha(original) !== refresh.originalEvidenceKey || sha(evidenceBytes) !== refresh.evidenceKey
          || !/^[a-f0-9]{64}$/.test(refresh.previousEvidenceKey)) throw new Error('V1_PUBLICATION_ARTIFACT_INVALID');
      }
      const token = await restoreNBAStrictPublicEvidence(evidenceBytes, plan.slateDate);
      const preparedEvidence = readNBAStrictPublicEvidence(token, plan.slateDate);
      const scheduled = game && preparedEvidence.schedule.find(item => item.id === game.gameId && !item.completed
        && Date.parse(item.gameTime) === Date.parse(game.scheduledStart)
        && sameLocalSlateTeam(item.homeTeam.displayName, game.home) && sameLocalSlateTeam(item.awayTeam.displayName, game.away));
      const compact: ApprovalCandidate[] = [];
      if (framed) {
        const frames = artifacts.filter(item => item.name === 'finder-candidates.bin');
        const descriptor = framed.candidateFrames;
        const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
        const hash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
        if (!game || !runId || !RUN_ID.test(runId) || !framed.scope || framed.scope.runId !== runId
          || framed.scope.gameId !== game.gameId || framed.scope.eventId !== game.eventId
          || framed.scope.planKey !== sha(planBytes) || framed.scope.receiptKey !== sha(receiptBytes)
          || framed.scope.evidenceKey !== sha(evidenceBytes)
          || framed.scope.reuseManifestHash !== undefined && !hash(framed.scope.reuseManifestHash)
          || framed.scope.generation !== undefined && (!Number.isSafeInteger(framed.scope.generation)
            || framed.scope.generation < 1 || framed.scope.generation >= 1250)
          || !descriptor || descriptor.name !== 'finder-candidates.bin' || frames.length !== 1
          || frames[0].type !== 'records' || frames[0].size !== descriptor.size || frames[0].sha256 !== descriptor.sha256
          || !framed.progress || !Number.isSafeInteger(framed.progress.count) || framed.progress.count > 10_000
          || framed.progress.count < descriptor.count
          || !hash(framed.progress.digest) || framed.progress.count === descriptor.count && framed.progress.digest !== descriptor.digest
          || !framed.result || framed.result.researchComplete !== false || framed.result.gamesAnalyzed !== 1
          || !Array.isArray(framed.result.results) || framed.result.results.length
          || !Array.isArray(framed.result.nbaCandidates) || framed.result.nbaCandidates.length
          || framed.result.streamedCandidateCount !== descriptor.count || framed.result.streamedCandidateDigest !== descriptor.digest
          || framed.progress.count - descriptor.count !== (framed.result.staleQuoteOmissions ?? 0)
          || !Number.isSafeInteger(snapshot.startedAt) || !Number.isFinite(Date.parse(framed.result.analyzedAt))
          || Date.parse(framed.result.analyzedAt) < snapshot.startedAt
          || Date.parse(framed.result.analyzedAt) > Date.now() || preparedEvidence.observedAt > Date.parse(framed.result.analyzedAt)
          || !Number.isFinite(Date.parse(framed.capturedAt)) || Date.parse(framed.capturedAt) < Date.parse(framed.result.analyzedAt)
          || Date.parse(framed.capturedAt) > Date.now()
          || !Number.isFinite(Date.parse(game.scheduledStart)) || !Number.isFinite(Date.parse(game.providerStart))
          || Date.parse(framed.result.analyzedAt) >= Math.min(Date.parse(game.scheduledStart), Date.parse(game.providerStart))
          || !framed.matchupProofsByPlayer || typeof framed.matchupProofsByPlayer !== 'object'
          || Array.isArray(framed.matchupProofsByPlayer)) throw new Error('V1_PUBLICATION_CONTENT_INVALID');
        let compactBytes = 0;
        let priced = 0;
        // All visitor results remain provisional until the frame verifier returns.
        if (visitFramedCandidates && !isV1FramedApprovalVisitor(visitFramedCandidates, artifacts, descriptor)) {
          throw new Error('V1_PUBLICATION_VISITOR_INVALID');
        }
        const visitFrames = visitFramedCandidates
          ?? ((visit: (candidate: NBACandidate) => Promise<void> | void) =>
            visitFinderCandidateFrames(frames[0].bytes(), descriptor, visit));
        await visitFrames(candidate => {
          if (candidate.gameId !== game.gameId || candidate.eventId !== game.eventId || candidate.historicalReplay
            || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
            || candidate.nbaPrediction.eligibleForReview !== false || candidate.nbaPrediction.valueQualified !== false
            || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
            || candidate.eliteAnalysis?.researchQualified === true) throw new Error('V1_PUBLICATION_CONTENT_INVALID');
          const prediction = candidate.nbaPrediction;
          if (prediction.probabilities !== null || prediction.expectedValuePercent !== null) {
            if (!prediction.probabilities || Object.values(prediction.probabilities).some(probability =>
              !Number.isFinite(probability) || probability < 0 || probability > 1)
              || !Number.isFinite(prediction.expectedValuePercent)) throw new Error('V1_PUBLICATION_CONTENT_INVALID');
            priced++;
          }
          const { id, eventId, gameId, playerId, teamId, playerName, playerMatch, market, line, side, book, oddsAmerican, priceTimestamp } = candidate;
          const row: ApprovalCandidate = { id, eventId, gameId, playerId, teamId, playerName, playerMatch, market, line, side,
            book, oddsAmerican, priceTimestamp, nbaPrediction: { modelVersion: prediction.modelVersion } };
          compactBytes += Buffer.byteLength(JSON.stringify(row));
          if (compactBytes > 8 * 1024 * 1024) throw new Error('V1_PUBLICATION_IDENTITY_LIMIT');
          compact.push(row);
        });
        if (!priced || compact.length !== descriptor.count) throw new Error('V1_PUBLICATION_CONTENT_INVALID');
      }
      const candidates: ApprovalCandidate[] = framed ? compact : legacy!.result.nbaCandidates;
      if (!isPreparedFinderFresh(token, plan.slateDate, { ...finderDocument.result, nbaCandidates: candidates })) {
        throw new Error('V1_PUBLICATION_EVIDENCE_EXPIRED');
      }
      if (!game || finderDocument.classification !== 'RESEARCH_ONLY' || finderDocument.validation !== 'UNVALIDATED'
        || !scheduled || readNBAPreparedGameStatuses(token, plan.slateDate).get(game.gameId) !== 'SCHEDULED'
        || refreshEntry && (!Number.isFinite(Date.parse(receipt.bodyCompletedAt))
          || preparedEvidence.observedAt < Date.parse(receipt.bodyCompletedAt))
        || !Array.isArray(candidates) || candidates.length < 1
        || legacy && legacy.result.nbaCandidates.some(candidate => candidate.gameId !== game.gameId
          || candidate.historicalReplay || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1'
          || candidate.nbaPrediction?.eligibleForReview !== false || candidate.nbaPrediction?.valueQualified !== false
          || candidate.eliteAnalysis?.eliteQualified === true || candidate.eliteAnalysis?.valueQualified === true
          || candidate.eliteAnalysis?.researchQualified === true)) {
        throw new Error('V1_PUBLICATION_CONTENT_INVALID');
      }
      if (framed) {
        const { publicCaptures } = readNBAPreparedSourceCaptures(token, plan.slateDate);
        const scheduleSource = publicCaptures.find(source =>
          source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${plan.slateDate.replaceAll('-', '')}`);
        if (!scheduleSource) throw new Error('V1_MATCHUP_PROOF_INVALID');
        const pairs = new Map<string, { playerId: number; teamId: number }>();
        for (const candidate of candidates) if (candidate.playerId != null && candidate.teamId != null) {
          pairs.set(`${candidate.teamId}:${candidate.playerId}`, { playerId: candidate.playerId, teamId: candidate.teamId });
        }
        for (const [key, proof] of Object.entries(framed.matchupProofsByPlayer)) {
          const pair = pairs.get(key);
          const rosterSource = pair && publicCaptures.find(source =>
            source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${pair.teamId}/roster`);
          if (!pair || !rosterSource) throw new Error('V1_MATCHUP_PROOF_INVALID');
          const expectedProof = resolveNBAMatchup({ kind: 'PLAYER_PROP', espnGameId: game.gameId, providerEventId: game.eventId,
            playerId: pair.playerId, providerEvents: [{ providerEventId: game.eventId, scheduledTipoffUTC: game.providerStart,
              homeTeamId: scheduled!.homeTeam.id, awayTeamId: scheduled!.awayTeam.id }],
            schedules: [{ espnGameId: game.gameId, scheduledTipoffUTC: scheduled!.gameTime,
              home: { id: scheduled!.homeTeam.id, name: scheduled!.homeTeam.displayName },
              away: { id: scheduled!.awayTeam.id, name: scheduled!.awayTeam.displayName },
              receipt: { url: scheduleSource.url, observedAt: scheduleSource.completedAt,
                sha256: scheduleSource.sha256, body: Buffer.from(scheduleSource.body).toString('utf8') } }],
            playerTeamFacts: [{ playerId: pair.playerId, teamId: pair.teamId,
              validFromUTC: rosterSource.completedAt, knownAt: rosterSource.completedAt,
              validUntilUTC: new Date(Date.parse(scheduled!.gameTime) + 1).toISOString(),
              receipt: { url: rosterSource.url, observedAt: rosterSource.completedAt,
                sha256: rosterSource.sha256, body: Buffer.from(rosterSource.body).toString('utf8') } }] });
          if (expectedProof.status !== 'VERIFIED' || !isDeepStrictEqual(expectedProof, proof)) throw new Error('V1_MATCHUP_PROOF_INVALID');
        }
        for (const [key, pair] of pairs) {
          if (publicCaptures.some(source => source.url
            === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${pair.teamId}/roster`)
            && !Object.hasOwn(framed.matchupProofsByPlayer, key)) throw new Error('V1_MATCHUP_PROOF_INVALID');
        }
      }
      if (verifyCurrent && !await verifyCurrent(plan.slateDate, scheduled)) throw new Error('V1_PUBLICATION_GAME_UNAVAILABLE');
      const body = Buffer.from(String(receipt.bodyBase64 ?? ''), 'base64');
      if (!body.length || body.length > 1_500_000 || body.toString('base64') !== receipt.bodyBase64
        || createHash('sha256').update(body).digest('hex') !== receipt.bodySha256) {
        throw new Error('V1_PUBLICATION_RECEIPT_INVALID');
      }
      const odds = parseJson<import('./researchReceipt').NBAResearchReceipt['data']>(body);
      if (receipt.eventId !== game.eventId || receipt.httpStatus !== 200 || odds.id !== game.eventId
        || odds.sport_key !== 'basketball_nba' || !Array.isArray(odds.bookmakers)
        || !sameLocalSlateTeam(odds.home_team, game.home) || !sameLocalSlateTeam(odds.away_team, game.away)
        || Date.parse(odds.commence_time) !== Date.parse(game.providerStart)) throw new Error('V1_PUBLICATION_RECEIPT_INVALID');
      const mixed = plan.retainedReceipts === undefined ? null : await readV1MixedGameReceipt({
        archive: mixedArchive ?? createV1ReceiptBlobAdapter(createNBAV1PrivateBlob()),
        receiptKey: createHash('sha256').update(receiptBytes).digest('hex'), plan,
      });
      if (mixed && !Buffer.from(mixed.bytes).equals(receiptBytes)) throw new Error('V1_PUBLICATION_RECEIPT_INVALID');
      const publicationNow = Date.parse(framed?.result.analyzedAt ?? finderDocument.result.analyzedAt ?? finderDocument.capturedAt);
      if (!Number.isFinite(publicationNow) || publicationNow > Date.now()) throw new Error('V1_PUBLICATION_CONTENT_INVALID');
      const selected = selectFreshFinderReceiptCandidates(candidates,
        mixed?.receipt ?? { observedAt: receipt.bodyCompletedAt, regions: ['us', 'us2'], requestedMarkets: plan.markets, data: odds },
        mixed?.expected ?? { id: game.eventId, tipoff: game.providerStart, homeTeam: odds.home_team, awayTeam: odds.away_team },
        publicationNow);
      if (selected.omitted || !selected.candidates.length) {
        const selectedIds = new Set(selected.candidates.map(candidate => candidate.id));
        const omitted = candidates.filter(candidate => !selectedIds.has(candidate.id));
        const expiredIds = new Set(selected.expiredCandidateIds);
        const onlyVerifiedExpired = omitted.length > 0 && omitted.length === selected.omitted
          && expiredIds.size === omitted.length && omitted.every(candidate => expiredIds.has(candidate.id));
        throw new Error(onlyVerifiedExpired ? 'V1_RECEIPT_QUOTES_EXPIRED' : 'V1_PUBLICATION_QUOTE_INVALID');
      }
      const combinedReceipt = mixed?.receipt ?? { observedAt: receipt.bodyCompletedAt, regions: ['us', 'us2'] as ['us', 'us2'],
        requestedMarkets: plan.markets, data: odds };
      if (framed && (!Number.isFinite(Date.parse(combinedReceipt.observedAt))
        || Date.parse(framed.result.analyzedAt) < Date.parse(combinedReceipt.observedAt))) {
        throw new Error('V1_PUBLICATION_CONTENT_INVALID');
      }
      const expected = mixed?.expected ?? { id: game.eventId, tipoff: game.providerStart, homeTeam: odds.home_team, awayTeam: odds.away_team };
      const gameMarkets = combinedReceipt.requestedMarkets.filter(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market));
      let quoteExpiresAtMs = selected.quoteExpiresAtMs;
      if (gameMarkets.length) {
        const modeled = finderDocument.result.modeledGames;
        const predictionAt = modeled?.length === 1 ? modeled[0].projection?.predictionAt : null;
        const snapshot = preparedEvidence.contexts.get(`${game.gameId}:${scheduled.homeTeam.id}`);
        if (!snapshot || !predictionAt || !Number.isFinite(Date.parse(predictionAt))
          || !Number.isFinite(Date.parse(finderDocument.capturedAt))
          || Date.parse(predictionAt) > Date.now() || Date.parse(predictionAt) > Date.parse(finderDocument.capturedAt)
          || Date.parse(predictionAt) < Date.parse(combinedReceipt.observedAt)) throw new Error('V1_PUBLICATION_GAME_LINE_INVALID');
        const intelligence = process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
          ? await preparedNBAGameIntelligence(token, plan.slateDate, game.gameId, predictionAt) : null;
        const recomputed = researchV1ReceiptGameLines({ snapshot, receipt: combinedReceipt, expected, gameId: game.gameId,
          homeTeamId: scheduled.homeTeam.id, awayTeamId: scheduled.awayTeam.id, scheduledStart: game.scheduledStart,
          predictionAt, intelligence, omitExpiredMarkets: true,
          participationEvidence: readNBAPreparedGameParticipation(token, plan.slateDate, game.gameId, Date.parse(predictionAt)) });
        if (!isDeepStrictEqual(modeled, [recomputed.modeled])
          || !isDeepStrictEqual(finderDocument.result.gameCandidates ?? [], recomputed.recommendations)) {
          throw new Error('V1_PUBLICATION_GAME_LINE_INVALID');
        }
        const current = nbaResearchMarketCoverage(combinedReceipt, expected, gameMarkets);
        const staleMarkets = current.filter(market => market.needsRefresh).map(market => market.id);
        const expiredMarkets = new Set(expiredNBAResearchMarkets(combinedReceipt, expected, staleMarkets));
        if (staleMarkets.some(market => !expiredMarkets.has(market))) throw new Error('V1_PUBLICATION_GAME_LINE_QUOTE_INVALID');
        if (recomputed.modeled.quotes!.some(quote => expiredMarkets.has(quote.market === 'MONEYLINE' ? 'h2h'
          : quote.market === 'SPREAD' ? 'spreads' : quote.market === 'TOTAL' ? 'totals' : 'team_totals'))) {
          throw new Error('V1_RECEIPT_GAME_QUOTES_EXPIRED');
        }
        for (const market of current.filter(item => !item.needsRefresh)) {
          const observed = Date.parse(combinedReceipt.marketObservedAt?.[market.id] ?? combinedReceipt.observedAt);
          quoteExpiresAtMs = Math.min(quoteExpiresAtMs, observed + (market.state === 'NOT_POSTED' ? 60000 : 300000),
            ...recomputed.modeled.quotes!.filter(quote => {
              const key = quote.market === 'MONEYLINE' ? 'h2h' : quote.market === 'SPREAD' ? 'spreads'
                : quote.market === 'TOTAL' ? 'totals' : 'team_totals';
              return key === market.id;
            }).map(quote => Date.parse(quote.updatedAt) + 300000));
        }
      } else if (finderDocument.result.gameCandidates?.length || finderDocument.result.modeledGames?.length) {
        throw new Error('V1_PUBLICATION_GAME_LINE_INVALID');
      }
      const allProps = mixed?.props ?? nbaResearchReceiptToProps(combinedReceipt, expected, Date.now());
      const selection = plan.researchPolicy !== 'PROVISIONAL_AVAILABILITY_V2' && Date.parse(game.scheduledStart) - Date.now() > 6 * 3600000
        ? null : requirePreparedAcquisitionReadiness(token, plan.slateDate, game.gameId, combinedReceipt.requestedMarkets,
          Date.now(), plan.researchPolicy === 'PROVISIONAL_AVAILABILITY_V2');
      const eligibleProps = selection ? selectPreparedReceiptProps(allProps, selection) : allProps;
      const marketCoverage = buildV1MarketCoverage({ markets: combinedReceipt.requestedMarkets, receipt: combinedReceipt,
        expected, eligibleProps, result: { ...finderDocument.result, nbaCandidates: candidates }, evidence: token, date: plan.slateDate,
        gameId: game.gameId, gameStart: Date.parse(game.scheduledStart), now: publicationNow,
        evidenceDeadlineMs: selection?.deadlineMs,
        receiptHash: createHash('sha256').update(JSON.stringify({ planKey: createHash('sha256').update(planBytes).digest('hex'),
          receiptKey: createHash('sha256').update(receiptBytes).digest('hex') })).digest('hex'),
        evidenceHash: createHash('sha256').update(evidenceBytes).digest('hex') });
      if (!isDeepStrictEqual(finderDocument.result.marketCoverage, marketCoverage)) {
        throw new Error('V1_PUBLICATION_MARKET_COVERAGE_INVALID');
      }
      const scheduledTipoffMs = Date.parse(game.scheduledStart);
      const validity = framed || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true'
        ? boundV1PublicationEvidence({ token, date: plan.slateDate, gameId: game.gameId,
          evidenceHash: createHash('sha256').update(evidenceBytes).digest('hex'),
          playerCandidates: selected.candidates, gameCandidates: finderDocument.result.gameCandidates ?? [],
          quoteDeadlines: selected.quoteDeadlines, now: Date.now() })
        : undefined;
      const evidenceDeadline = validity?.records.length
        ? Math.min(...validity.records.map(record => record.expiresAt))
        : preparedEvidence.observedAt + 299_999;
      const pregameCutoffMs = Math.min(scheduledTipoffMs - 1, quoteExpiresAtMs - 1,
        preparedEvidence.observedAt + 299_999, evidenceDeadline);
      if (!Number.isSafeInteger(quoteExpiresAtMs) || !Number.isSafeInteger(scheduledTipoffMs)
        || !Number.isSafeInteger(pregameCutoffMs) || Date.now() > pregameCutoffMs) {
        throw new Error('V1_PUBLICATION_WINDOW_CLOSED');
      }
      return { candidateName: 'finder.json', quoteExpiresAtMs, scheduledTipoffMs, pregameCutoffMs,
        readback: { plan, document: finderDocument, ...(validity ? { validity } : {}) } };
}

function createBundle(framedRecovery = false) {
  const blob = createNBAV1PrivateBlob();
  const evidenceArchive = createV1ReceiptBlobAdapter(blob);
  const bundleArchive = createNBAV1PrivateStreamingArchive();
  const registry = createV1HostedRegistry();
  const publication = new V1DurableStreamingPublication({ redis, archive: bundleArchive,
    registry,
    approveArtifacts: input => approveV1WebsiteArtifacts(input, verifyNBAUpcomingGame) });
  return createV1SingleGameResearchBundle({
    diagnostics: true,
    ...(framedRecovery ? { experimentalBoundedFreshCapture: true } : {}),
    onError: (stage, error, runId) => recordManualRunFailure(runId, stage, error),
    resolveRun: async runId => {
      const reference = await resolveV1RunReceipt(redis, evidenceArchive, runId);
      if (!reference || reference.status !== 'SETTLED') return null;
      const raw = await kvEval<unknown>("return redis.call('GET', KEYS[1])", [`nba:prediction:v1:hosted-acquisition:${runId}`], []);
      let preparedEvidenceKey: string | undefined;
      if (raw !== null && raw !== false) {
        if (typeof raw !== 'string' || raw.length > 4096) throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
        const manifest = JSON.parse(raw);
        if (manifest.runId !== runId || manifest.planKey !== reference.planKey) throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
        if (manifest.preparedEvidenceKey !== undefined) {
          if (!/^[a-f0-9]{64}$/.test(manifest.preparedEvidenceKey)) throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
          preparedEvidenceKey = manifest.preparedEvidenceKey;
        }
      }
      return { planKey: reference.planKey, receiptKey: reference.receiptKey, preparedEvidenceKey };
    },
    evidenceArchive, bundleArchive, registry, checkpoint: createV1CaptureCheckpoint(), completedCheckpoint: createV1CompletedCheckpoint(),
    progressCheckpoint: new V1ArchivedBatchCheckpoint(evidenceArchive, redis.execute as typeof kvEval), publication,
  });
}

function getBundle() {
  if (resolveV1BoundedFreshCapture()) return getFramedRecoveryBundle();
  if (!bundle) bundle = createBundle();
  return bundle;
}

function getFramedRecoveryBundle() {
  if (!framedRecoveryBundle) framedRecoveryBundle = createBundle(true);
  return framedRecoveryBundle;
}

// The callback and any candidate visits are provisional until this promise
// resolves; callers must not persist or publish partial results inside it.
export async function withV1WebsiteFramedPublication<T>(runId: string,
  consume: (read: V1FramedPublishedFinderRead) => Promise<T>): Promise<T | null> {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  if (syntheticPreviewEnabled()) throw new Error('V1_SYNTHETIC_PROBE_FORBIDDEN');
  return getBundle().withFramedPublishedFinder(runId, consume);
}

export async function readV1WebsiteFramedReference(runId: string) {
  return withV1WebsiteFramedPublication(runId, async read => {
    const game = read.plan.games[0];
    if (!game || read.plan.games.length !== 1) throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    return { format: 'FRAMED_SNAPSHOT' as const, synthetic: false as const, runId: read.runId,
      manifestHash: read.manifestHash, candidateHash: read.binding.candidateHash, slateDate: read.plan.slateDate,
      quoteExpiresAtMs: read.binding.quoteExpiresAtMs, pregameCutoffMs: read.binding.pregameCutoffMs,
      game: { gameId: game.gameId, eventId: game.eventId, home: game.home, away: game.away,
        scheduledStart: game.scheduledStart } };
  });
}

export async function readV1WebsitePublicationForDiscovery(runId: string) {
  try { return await readV1WebsitePublication(runId); }
  catch (error) {
    if (!(error instanceof Error) || !['V1_FRAMED_PUBLICATION_USE_SCOPED_READER',
      'V1_FRAMED_PUBLICATION_EVIDENCE_REFRESH_REQUIRED'].includes(error.message)) throw error;
    if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
    if (error.message === 'V1_FRAMED_PUBLICATION_EVIDENCE_REFRESH_REQUIRED') return reviseV1WebsiteFramedEvidence(runId);
    try { return await readV1WebsiteFramedReference(runId); }
    catch (readError) {
      if (!isEvidenceRefreshFailure(readError)) throw readError;
      return reviseV1WebsiteFramedEvidence(runId);
    }
  }
}

function isEvidenceRefreshFailure(error: unknown) {
  return error instanceof Error && ['NBA_PREPARED_CAPTURE_REQUIRED', 'NBA_PREPARED_SNAPSHOT_INVALID',
    'V1_PUBLICATION_EVIDENCE_EXPIRED', 'V1_PUBLICATION_GAME_LINE_INVALID', 'EVIDENCE_STALE'].includes(error.message);
}

async function isFramedCompletedCapture(runId: string) {
  try { await getBundle().readCompletedCapture(runId); return false; }
  catch (error) {
    if (error instanceof Error && error.message === 'V1_FRAMED_COMPLETED_READBACK_NOT_READY') return true;
    throw error;
  }
}

// Only an already identified framed publication can enter bounded evidence
// revision. Candidate and root/head checks remain inside the scoped reader.
export async function reviseV1WebsiteFramedEvidence(runId: string) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  if (syntheticPreviewEnabled() || process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') {
    throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
  }
  if (!await isFramedCompletedCapture(runId)) throw new Error('V1_FRAMED_CAPTURE_REQUIRED');
  const service = getFramedRecoveryBundle();
  const store = createV1RunLease();
  const lease = await store.acquire(runId, 120000);
  if (!lease) throw new Error('V1_RECOVERY_BUSY');
  let lost = false;
  let renewal: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal.then(async () => { if (!lost && !await store.renew(runId, lease, 120000)) lost = true; })
      .catch(() => { lost = true; });
  }, 30000);
  const requireLease = () => { if (lost) throw new Error('V1_RECOVERY_LEASE_LOST'); };
  try {
    const revised = await service.reviseFramedPublishedEvidence(runId, lease);
    await renewal;
    requireLease();
    if (!revised || revised.runId !== runId) throw new Error('V1_PUBLICATION_READBACK_FAILED');
    const reference = await readV1WebsiteFramedReference(runId);
    await renewal;
    requireLease();
    if (!reference || reference.manifestHash !== revised.manifestHash) throw new Error('V1_PUBLICATION_READBACK_FAILED');
    await (await import('./v1RankingSnapshot')).captureV1RankingSnapshot(runId);
    await renewal;
    requireLease();
    const confirmed = await readV1WebsiteFramedReference(runId);
    await renewal;
    requireLease();
    if (!confirmed || confirmed.manifestHash !== reference.manifestHash
      || confirmed.candidateHash !== reference.candidateHash || confirmed.slateDate !== reference.slateDate
      || confirmed.game.gameId !== reference.game.gameId || confirmed.game.eventId !== reference.game.eventId) {
      throw new Error('V1_PUBLICATION_READBACK_FAILED');
    }
    return confirmed;
  } finally {
    clearInterval(timer);
    await renewal;
    await store.release(runId, lease).catch(() => false);
  }
}

function historicalPresentation(candidate: NBACandidate, analyzedAt: string | null, receiptObservedAt: string | null): PickPresentationInput {
  const prediction = candidate.nbaPrediction;
  const percent = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? 'unavailable' : `${(value * 100).toFixed(1)}%`;
  const expectedValue = prediction?.expectedValuePercent;
  const expectedValueText = expectedValue == null || !Number.isFinite(expectedValue) ? 'unavailable' : `${expectedValue.toFixed(1)}%`;
  const revision = prediction?.modelBinding?.revision ?? 'LEGACY_UNSCOPED';
  const modelEvidence = prediction ? `Captured NBA_MODEL_V1 estimate, revision ${revision}, UNVALIDATED: projection ${prediction.expectedStat ?? 'unavailable'} ${candidate.marketLabel}${prediction.statUncertainty == null ? '' : ` (uncertainty ${prediction.statUncertainty})`}; model probabilities over ${percent(prediction.probabilities?.over)}, under ${percent(prediction.probabilities?.under)}, push ${percent(prediction.probabilities?.push)}; expected value at the captured line and price ${expectedValueText}; sample ${prediction.availableSampleSize}/${prediction.sampleSize}; analyzed ${prediction.evaluatedAt ?? prediction.asOf}. This is historical output, not a validated recommendation or current EV.`
    : 'Captured model output unavailable; no prediction is inferred.';
  const sources: Array<NonNullable<PickPresentationInput['researchEvidence']>[number]> = [];
  for (const [index, item] of (candidate.researchEvidence?.context.evidence ?? []).entries()) {
    for (const [sourceIndex, source] of item.sourceRefs.slice(0, 2).entries()) {
      sources.push({ id: `${candidate.id}.source.${index}.${sourceIndex}`, category: item.metric, source: source.url,
        observedAt: source.fetchedAt, detail: `${item.state}/${item.reliability}: ${item.detail}`, stance: item.direction === 'HELPS'
          ? 'SUPPORTING' : item.direction === 'HURTS' ? 'COUNTER' : 'CONTEXT' });
      if (sources.length === 6) break;
    }
    if (sources.length === 6) break;
  }
  const evidence: NonNullable<PickPresentationInput['researchEvidence']> = [
    { id: `${candidate.id}.model`, category: 'PROJECTION', source: null,
      observedAt: prediction?.evaluatedAt ?? prediction?.asOf ?? analyzedAt, detail: modelEvidence, stance: 'CONTEXT' },
    { id: `${candidate.id}.quote`, category: 'VERIFIED_QUOTE', source: null, observedAt: receiptObservedAt,
      detail: `Archived sportsbook quote: ${candidate.book} ${candidate.oddsAmerican > 0 ? '+' : ''}${candidate.oddsAmerican}, line ${candidate.line}, quote updated ${candidate.priceTimestamp ?? 'timestamp unavailable'}. EXPIRED; not a current price.`,
      stance: 'CONTEXT' },
    ...sources,
    ...candidate.howItLoses.slice(0, 2).map((reason, index) => ({ id: `${candidate.id}.risk.${index}`,
      category: 'RISK', source: null, observedAt: prediction?.evaluatedAt ?? analyzedAt,
      detail: reason, stance: 'COUNTER' as const }))];
  return { candidateId: candidate.id, quoteTimestamp: candidate.priceTimestamp,
    subject: { kind: 'PLAYER_PROP', gameId: candidate.gameId,
      player: { id: candidate.playerId, name: candidate.playerName, team: candidate.team },
      market: { key: candidate.market, label: candidate.marketLabel, line: candidate.line, side: candidate.side } },
    tierDecision: null, sportsbook: candidate.book, americanOdds: candidate.oddsAmerican, quoteStatus: 'EXPIRED',
    trueProbability: null, modelProbability: null, evPercent: null, researchScore: null,
    seasonPhase: prediction?.targetPhase ?? null,
    seasonPhaseCertainty: prediction?.targetPhase && prediction.targetPhase !== 'UNKNOWN' ? 'VERIFIED' : 'MISSING',
    researchEvidence: evidence, missing: [...(prediction?.reasons ?? []),
      'Historical saved research only; odds expired and model outputs remain unvalidated.'] };
}

const HISTORICAL_SESSION_MAX_BYTES = 64 * 1024 * 1024;
const HISTORICAL_SESSION_MAX_CANDIDATES = 10_000;
const HISTORICAL_QUOTE_BATCH = 128;

async function createArchivedHistoricalSession(runId: string, slateDate: string) {
  const records: ResearchCandidateRecord[] = [];
  const presentation: PickPresentationInput[] = [];
  const quotes: Array<Pick<NBACandidate, 'id' | 'eventId' | 'playerName' | 'market' | 'line' | 'side'
    | 'book' | 'oddsAmerican' | 'priceTimestamp'>> = [];
  const books = new Set<string>();
  let bytes = 0;
  const baseMeta = { gamesFound: 1, gamesScheduled: 1, propsFound: 0, booksFound: 0, candidatesFound: 0,
    cached: true, dataFreshnessSeconds: null, budgetLimited: false, partialCoverage: false, researchComplete: false };
  const completed = await visitV1CompletedArchivedResearch(runId, slateDate, candidate => {
    if (records.length >= HISTORICAL_SESSION_MAX_CANDIDATES) throw new Error('V1_HISTORICAL_SESSION_LIMIT');
    const prediction = candidate.nbaPrediction;
    const summary: NBAHistoricalSummary = { prediction: prediction ? {
      expectedStat: prediction.expectedStat, statUncertainty: prediction.statUncertainty,
      expectedMinutes: prediction.expectedMinutes, minutesUncertainty: prediction.minutesUncertainty,
      sampleSize: prediction.sampleSize, availableSampleSize: prediction.availableSampleSize,
      probabilities: prediction.probabilities ? { over: prediction.probabilities.over, under: prediction.probabilities.under,
        push: prediction.probabilities.push } : null, expectedValuePercent: prediction.expectedValuePercent,
      evaluatedAt: prediction.evaluatedAt, asOf: prediction.asOf, targetPhase: prediction.targetPhase,
      reliability: prediction.reliability, ...(prediction.modelBinding ? { modelBinding: prediction.modelBinding } : {}),
    } : null, opponentEvidenceGroups: null };
    const groups = new Set<string>();
    for (const entry of candidate.researchEvidence?.context.evidence ?? []) {
      if (entry.id.startsWith('opponent.') && !['UNKNOWN', 'UNAVAILABLE', 'CONFLICTED'].includes(entry.state)
        && entry.sourceRefs.length) groups.add(entry.correlationGroup);
    }
    summary.opponentEvidenceGroups = groups.size || null;
    const generic = nbaArchivedFinderCandidateToGeneric(candidate);
    // The full model inputs, research context, history and evidence remain in the authenticated archive.
    generic.nbaPrediction = null;
    generic.nbaProjectionInput = null;
    generic.nbaResearchEvidence = null;
    generic.nbaHistory = null;
    generic.nbaInjuryEvidence = undefined;
    generic.nbaSeasonalResearch = undefined;
    generic.nbaSeasonalAnalysis = undefined;
    generic.roleContext = null;
    generic.opponentContext = null;
    generic.injuryContext = null;
    generic.crossBookThreshold = null;
    generic.marketMovement = null;
    const record = buildResearchSessionFromCandidates({ sport: 'nba', date: slateDate, queryIntent: '',
      candidates: [generic], toolMeta: baseMeta }).candidates[0];
    record.eventId = candidate.eventId;
    record.nbaHistoricalSummary = summary;
    const shown = historicalPresentation(candidate, null, null);
    bytes += Buffer.byteLength(JSON.stringify([record, shown]));
    if (bytes > HISTORICAL_SESSION_MAX_BYTES) throw new Error('V1_HISTORICAL_SESSION_LIMIT');
    records.push(record);
    presentation.push(shown);
    quotes.push({ id: candidate.id, eventId: candidate.eventId, playerName: candidate.playerName,
      market: candidate.market, line: candidate.line, side: candidate.side, book: candidate.book,
      oddsAmerican: candidate.oddsAmerican, priceTimestamp: candidate.priceTimestamp });
    if (candidate.book) books.add(candidate.book);
  });
  if (!completed) return null;
  if (completed.plan.slateDate !== slateDate || completed.candidateCount !== records.length) throw new Error('V1_ARCHIVED_RESEARCH_INTEGRITY');
  let fresh = 0;
  for (let offset = 0; offset < quotes.length; offset += HISTORICAL_QUOTE_BATCH) {
    fresh += selectFreshFinderReceiptCandidates(quotes.slice(offset, offset + HISTORICAL_QUOTE_BATCH), completed.receipt.receipt, completed.receipt.expected,
      Date.parse(completed.analyzedAt)).candidates.length;
  }
  const expired = records.length - fresh;
  for (const item of presentation) for (const evidence of item.researchEvidence ?? []) {
    if (evidence.id === `${item.candidateId}.quote`) evidence.observedAt = completed.receipt.receipt.observedAt;
    else if (evidence.observedAt == null && (evidence.id === `${item.candidateId}.model`
      || evidence.id.startsWith(`${item.candidateId}.risk.`))) evidence.observedAt = completed.analyzedAt;
  }
  records.sort((a, b) => b.researchScore - a.researchScore);
  records.forEach((record, index) => { record.rank = index + 1; });
  const session = buildResearchSessionFromCandidates({ sport: 'nba', date: slateDate,
    queryIntent: `Completed NBA research snapshot ${runId}`, candidates: [],
    toolMeta: { ...baseMeta, propsFound: records.length, booksFound: books.size, candidatesFound: records.length,
      partialCoverage: expired > 0 } });
  session.candidates = records;
  session.toolMeta.eliteFound = records.filter(record => record.eliteQualified).length;
  session.scopeGameIds = [completed.plan.games[0].gameId];
  session.nbaHistoricalCapture = { runId, manifestHash: completed.manifestHash, artifactFormat: 'ARCHIVED_BATCH_REPORT',
    analyzedAt: completed.analyzedAt, receiptObservedAt: completed.receipt.receipt.observedAt, candidateCount: records.length,
    freshQuoteCandidatesAtAnalysis: fresh, expiredQuoteCandidatesAtAnalysis: expired };
  session.nbaPresentationResearch = presentation;
  return { session, candidateCount: records.length, analyzedAt: completed.analyzedAt,
    receiptObservedAt: completed.receipt.receipt.observedAt, freshQuoteCandidatesAtAnalysis: fresh,
    expiredQuoteCandidatesAtAnalysis: expired };
}

export async function createV1CompletedHistoricalSession(runId: string, slateDate: string) {
  const completed = await getBundle().readCompletedCapture(runId);
  if (!completed) return createArchivedHistoricalSession(runId, slateDate);
  if (!completed || completed.plan.slateDate !== slateDate) return null;
  const candidates = completed.finderDocument.result.nbaCandidates;
  const books = new Set(candidates.map(candidate => candidate.book).filter(Boolean));
  const session = buildResearchSessionFromCandidates({ sport: 'nba', date: slateDate,
    queryIntent: `Completed NBA research snapshot ${runId}`, candidates: candidates.map(nbaFinderCandidateToGeneric),
    toolMeta: { gamesFound: 1, gamesScheduled: 1, propsFound: candidates.length, booksFound: books.size,
      candidatesFound: candidates.length, cached: true, dataFreshnessSeconds: null, budgetLimited: false,
      partialCoverage: completed.expiredQuoteCandidatesAtAnalysis > 0, researchComplete: false } });
  session.generatedAt = new Date().toISOString();
  session.scopeGameIds = [completed.plan.games[0].gameId];
  session.nbaHistoricalCapture = { runId, manifestHash: completed.manifestHash, analyzedAt: completed.analyzedAt,
    receiptObservedAt: completed.receipt.receipt.observedAt, candidateCount: candidates.length,
    freshQuoteCandidatesAtAnalysis: completed.candidatesWithFreshQuotesAtAnalysis,
    expiredQuoteCandidatesAtAnalysis: completed.expiredQuoteCandidatesAtAnalysis };
  session.nbaPresentationResearch = candidates.map(candidate =>
    historicalPresentation(candidate, completed.analyzedAt, completed.receipt.receipt.observedAt));
  return { session, candidateCount: candidates.length, analyzedAt: completed.analyzedAt,
    receiptObservedAt: completed.receipt.receipt.observedAt,
    freshQuoteCandidatesAtAnalysis: completed.candidatesWithFreshQuotesAtAnalysis,
    expiredQuoteCandidatesAtAnalysis: completed.expiredQuoteCandidatesAtAnalysis };
}

export async function inspectV1WebsiteCapture(runId: string) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  return getBundle().inspectCapture(runId);
}

export async function recoverV1WebsitePublication(runId: string, slateDate: string, options?: { deferSnapshotSigning?: boolean }) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  try { return await withCachedOddsOnly(() => recoverCompletedPublication(runId, slateDate, options)); }
  catch (error) {
    if (!(error instanceof Error && error.message === 'V1_FINDER_YIELD')) {
      await recordManualRunFailure(runId, 'DISCOVERY', error);
    }
    throw error;
  }
}

// Recovery may omit only receipt-bound quotes that have individually expired.
// The bundle finalizer performs the actual omission and retains its audit trail.
function requireRecoverableQuoteSelection<T extends { id: string }>(candidates: readonly T[],
  selection: { candidates: readonly T[]; omitted: number; expiredCandidateIds: string[] },
  freshAtAnalysis: number) {
  const selectedIds = new Set(selection.candidates.map(candidate => candidate.id));
  const expiredIds = new Set(selection.expiredCandidateIds);
  const omitted = candidates.filter(candidate => !selectedIds.has(candidate.id));
  if (omitted.length !== selection.omitted || expiredIds.size !== omitted.length
    || omitted.some(candidate => !expiredIds.has(candidate.id))) throw new Error('V1_PUBLICATION_QUOTE_INVALID');
  if (!selection.candidates.length) {
    if (omitted.length) throw new Error('V1_RECEIPT_QUOTES_EXPIRED');
    if (freshAtAnalysis > 0) throw new Error('V1_RECEIPT_NO_FRESH_PROPS');
    return false;
  }
  return true;
}

async function recoverFramedCompletedPublication(runId: string, slateDate: string) {
  if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
  const completed = await getBundle().withFramedCompletedCapture(runId, async read => {
    const game = read.plan.games[0];
    if (!game || read.plan.games.length !== 1 || read.plan.slateDate !== slateDate) {
      throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    }
    const now = Date.now();
    if (now >= Math.min(Date.parse(game.scheduledStart), Date.parse(read.receipt.expected.tipoff))) return null;
    const quotes: Array<Pick<NBACandidate, 'id' | 'eventId' | 'playerName' | 'market' | 'line' | 'side'
      | 'book' | 'oddsAmerican' | 'priceTimestamp'>> = [];
    let bytes = 0;
    await read.visitCandidates(candidate => {
      const { id, eventId, playerName, market, line, side, book, oddsAmerican, priceTimestamp } = candidate;
      const quote = { id, eventId, playerName, market, line, side, book, oddsAmerican, priceTimestamp };
      bytes += Buffer.byteLength(JSON.stringify(quote));
      if (bytes > 8 * 1024 * 1024 || quotes.length >= 10000) throw new Error('V1_PUBLICATION_IDENTITY_LIMIT');
      quotes.push(quote);
    });
    const current = selectFreshFinderReceiptCandidates(quotes, read.receipt.receipt, read.receipt.expected, now);
    if (!requireRecoverableQuoteSelection(quotes, current, read.candidatesWithFreshQuotesAtAnalysis)) return null;
    return { gameId: game.gameId, eventId: game.eventId };
  });
  if (!completed) return null;
  const service = getFramedRecoveryBundle();
  const store = createV1RunLease();
  const lease = await store.acquire(runId, 120000);
  if (!lease) throw new Error('V1_RECOVERY_BUSY');
  let lost = false;
  let renewal: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal.then(async () => { if (!lost && !await store.renew(runId, lease, 120000)) lost = true; })
      .catch(() => { lost = true; });
  }, 30000);
  try {
    const result = await service.resumeFramedPublication(runId, lease);
    if (lost) throw new Error('V1_RECOVERY_LEASE_LOST');
    if (!result) return null;
    const publication = await readV1WebsiteFramedReference(runId);
    if (lost) throw new Error('V1_RECOVERY_LEASE_LOST');
    if (!publication || publication.runId !== runId || publication.slateDate !== slateDate
      || publication.manifestHash !== result.manifestHash || publication.game.gameId !== completed.gameId
      || publication.game.eventId !== completed.eventId) throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    await markPermanentPurchasedPublished(runId, publication);
    return publication;
  } catch (error) {
    throwWithFinderLease(error, lease);
  } finally {
    clearInterval(timer);
    await renewal;
    await store.release(runId, lease).catch(() => false);
  }
}

async function recoverCompletedPublication(runId: string, slateDate: string, options?: { deferSnapshotSigning?: boolean }) {
  if (syntheticPreviewEnabled()) throw new Error('V1_SYNTHETIC_PROBE_FORBIDDEN');
  let completed: Awaited<ReturnType<ReturnType<typeof getBundle>['readCompletedCapture']>>;
  try { completed = await getBundle().readCompletedCapture(runId); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_FRAMED_COMPLETED_READBACK_NOT_READY') throw error;
    return recoverFramedCompletedPublication(runId, slateDate);
  }
  const now = Date.now();
  let game: { gameId: string; eventId: string };
  if (completed) {
    if (completed.plan.slateDate !== slateDate) throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    game = completed.plan.games[0];
    if (now >= Math.min(Date.parse(completed.plan.games[0].scheduledStart),
      Date.parse(completed.receipt.expected.tipoff))) return null;
    const current = selectFreshFinderReceiptCandidates(completed.finderDocument.result.nbaCandidates,
      completed.receipt.receipt, completed.receipt.expected, now);
    if (!requireRecoverableQuoteSelection(completed.finderDocument.result.nbaCandidates, current,
      completed.candidatesWithFreshQuotesAtAnalysis)) return null;
  } else {
    const index = await readPermanentPurchasedResearch(runId);
    if (!index) return null;
    const capturedAt = Date.parse(index.capturedAt);
    if (!Number.isFinite(capturedAt)) throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    if (now - capturedAt > 300000) throw new Error('V1_RECEIPT_EXPIRED');
    if (index.acquisitionDate !== slateDate) throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    const checkpoint = await getBundle().inspectCapture(runId);
    if (checkpoint.status === 'FAILED') throw new Error('V1_CAPTURE_CHECKPOINT_INVALID');
    if (checkpoint.status === 'NOT_FOUND') {
      if (!index.publicEvidenceKey) return null;
      const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
      const reference = await resolveV1RunReceipt(redis, archive, runId);
      if (!reference || reference.status !== 'SETTLED' || reference.planKey !== index.planKey
        || reference.receiptKey !== index.receiptKey || reference.cost !== index.cost) {
        throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
      }
      const raw = await kvEval<unknown>("return redis.call('GET', KEYS[1])", [`nba:prediction:v1:hosted-acquisition:${runId}`], []);
      if (typeof raw !== 'string' || raw.length > 4096) throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
      const manifest: unknown = JSON.parse(raw);
      if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)
        || (manifest as Record<string, unknown>).runId !== runId
        || (manifest as Record<string, unknown>).planKey !== index.planKey
        || (manifest as Record<string, unknown>).eventId !== index.eventId
        || (manifest as Record<string, unknown>).preparedEvidenceKey !== index.publicEvidenceKey) {
        throw new Error('V1_ACQUISITION_MANIFEST_INVALID');
      }
    } else if (checkpoint.status !== 'VERIFIED') return null;
    game = index;
  }
  // Resume only retained, verified inputs; publication cannot acquire odds.
  let publication: Awaited<ReturnType<typeof publishV1WebsiteResearch>>;
  try {
    publication = await withCachedOddsOnly(() => publishV1WebsiteResearchInternal(runId, slateDate, false, undefined, options));
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_FRAMED_PUBLICATION_USE_SCOPED_READER') throw error;
    const framed = await readV1WebsiteFramedReference(runId);
    if (!framed || framed.runId !== runId || framed.slateDate !== slateDate
      || framed.game.gameId !== game.gameId || framed.game.eventId !== game.eventId) {
      throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
    }
    await markPermanentPurchasedPublished(runId, framed);
    return framed;
  }
  if (publication.synthetic || publication.runId !== runId || publication.slateDate !== slateDate || publication.game.gameId !== game.gameId
    || publication.game.eventId !== game.eventId) throw new Error('V1_PUBLICATION_REFERENCE_INVALID');
  await markPermanentPurchasedPublished(runId, publication);
  return publication;
}

async function publishV1WebsiteResearchInternal(runId: string, slateDate?: string, hostedSynthetic = false,
  preparedPublicEvidence?: import('../../finder/nbaPreparedPublicEvidence').NBAPreparedPublicEvidence,
  options?: { deferSnapshotSigning?: boolean }) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  if (syntheticPreviewEnabled() || hostedSynthetic && process.env.VERCEL_ENV === 'preview'
    && process.env.NBA_V1_HOSTED_SYNTHETIC_PROOF === 'true') {
    if (!slateDate || !/^\d{4}-\d{2}-\d{2}$/.test(slateDate)) throw new Error('SYNTHETIC_FIXTURE_DATE_REQUIRED');
    return (await getSyntheticFixture()).publish(runId, slateDate);
  }
  const service = getBundle();
  const leaseStore = createV1RunLease();
  const lease = await leaseStore.acquire(runId, 120000);
  if (!lease) throw new Error('V1_RECOVERY_BUSY');
  let lost = false;
  let renewal: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    renewal = renewal.then(async () => {
      if (!lost && !await leaseStore.renew(runId, lease, 120000)) lost = true;
    }).catch(() => { lost = true; });
  }, 30000);
  const requireLease = () => { if (lost) throw new Error('V1_RECOVERY_LEASE_LOST'); };
  try {
    let result: Awaited<ReturnType<typeof service.readPublishedFinder>>;
    try { result = await service.readPublishedFinder(runId); }
    catch (error) {
      if (!(error instanceof Error) || !['NBA_PREPARED_CAPTURE_REQUIRED', 'NBA_PREPARED_SNAPSHOT_INVALID',
        'V1_PUBLICATION_EVIDENCE_EXPIRED', 'V1_PUBLICATION_GAME_LINE_INVALID', 'EVIDENCE_STALE'].includes(error.message)) {
        throw error;
      }
      requireLease();
      result = await service.revisePublishedEvidence(runId, lease);
      if (result) {
        if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true' && !options?.deferSnapshotSigning) {
          await (await import('./v1RankingSnapshot')).captureV1RankingSnapshot(runId);
        }
        return { ...result, synthetic: false };
      }
    }
    if (result) return { ...result, synthetic: false };
    requireLease();
    result = await service.resumePublication(runId, lease);
    if (result) return { ...result, synthetic: false };
    requireLease();
    const checkpoint = await service.inspectCapture(runId);
    if (checkpoint.status === 'FAILED') throw new Error('V1_CAPTURE_CHECKPOINT_INVALID');
    requireLease();
    const prepared = checkpoint.status === 'VERIFIED'
      ? await service.resumeCapture(runId, lease) : await service.prepareCapture(runId, preparedPublicEvidence, lease);
    if (prepared.status === 'IN_PROGRESS') throw new Error('V1_FINDER_YIELD');
    if (prepared.status !== 'PREPARED') {
      result = await service.readPublishedFinder(runId);
      if (result) return { ...result, synthetic: false };
      if (prepared.failureCode) throw new Error(prepared.failureCode);
      throw new Error(`V1_BUNDLE_${prepared.status}_${prepared.stage}`);
    }
    requireLease();
    const published = await service.publishPrepared(runId, prepared.manifestHash, lease);
    if (published.status !== 'PUBLISHED') {
      result = await service.readPublishedFinder(runId);
      if (result) return { ...result, synthetic: false };
      if (published.failureCode) throw new Error(published.failureCode);
      throw new Error(`V1_BUNDLE_${published.status}_${published.stage}`);
    }
    result = await service.readPublishedFinder(runId);
    if (!result || result.manifestHash !== published.manifestHash) throw new Error('V1_PUBLICATION_READBACK_FAILED');
    return { ...result, synthetic: false };
  } catch (error) {
    throwWithFinderLease(error, lease);
  } finally {
    clearInterval(timer);
    await renewal;
    service.discardPrepared(runId, lease);
    await leaseStore.release(runId, lease).catch(() => false);
  }
}

export function publishV1WebsiteResearch(runId: string, slateDate?: string, hostedSynthetic = false,
  preparedPublicEvidence?: import('../../finder/nbaPreparedPublicEvidence').NBAPreparedPublicEvidence) {
  return withCachedOddsOnly(() => publishV1WebsiteResearchInternal(runId, slateDate, hostedSynthetic, preparedPublicEvidence));
}

// Explicit run delivery dispatches framed checkpoints before invoking the
// legacy publisher; it never creates another capture for a framed run.
export async function publishV1WebsiteResearchForDiscovery(runId: string, slateDate: string, hostedSynthetic = false) {
  if (hostedSynthetic || syntheticPreviewEnabled()) return publishV1WebsiteResearch(runId, slateDate, hostedSynthetic);
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  const existing = await readV1WebsitePublicationForDiscovery(runId);
  if (existing) return existing;
  if (await isFramedCompletedCapture(runId)) return recoverV1WebsitePublication(runId, slateDate);
  try { return await publishV1WebsiteResearch(runId, slateDate); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_FRAMED_PUBLICATION_USE_SCOPED_READER') throw error;
    return recoverV1WebsitePublication(runId, slateDate);
  }
}

export async function readV1WebsitePublication(runId: string) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  if (!RUN_ID.test(runId)) throw new Error('V1_RUN_REFERENCE_INVALID');
  if (syntheticPreviewEnabled()) return (await getSyntheticFixture()).read(runId);
  if (process.env.VERCEL_ENV === 'preview' && process.env.NBA_V1_HOSTED_SYNTHETIC_PROOF === 'true') {
    const synthetic = await (await getSyntheticFixture()).read(runId);
    if (synthetic) return synthetic;
  }
  try {
    const result = await getBundle().readPublishedFinder(runId);
    return result ? { ...result, synthetic: false } : null;
  } catch (error) {
    if (!isEvidenceRefreshFailure(error)) throw error;
    if (await isFramedCompletedCapture(runId)) throw new Error('V1_FRAMED_PUBLICATION_EVIDENCE_REFRESH_REQUIRED');
    return publishV1WebsiteResearch(runId);
  }
}

export async function verifyV1WebsitePublicationReference(reference: NonNullable<import('../../ai/agent/session').ResearchSession['nbaV1Publication']>) {
  const publication = await readV1WebsitePublication(reference.runId);
  return Boolean(publication && publication.manifestHash === reference.manifestHash
    && publication.candidateHash === reference.candidateHash && publication.slateDate === reference.slateDate
    && publication.game.gameId === reference.gameId && publication.game.eventId === reference.eventId);
}

export function v1WebsiteSessionFromPublication(hosted: NonNullable<Awaited<ReturnType<typeof readV1WebsitePublication>>> & { synthetic?: boolean }, query: string) {
  const finder = hosted.result;
  const session = buildResearchSessionFromCandidates({ sport: 'nba', date: hosted.slateDate, queryIntent: query,
    candidates: finder.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null)
      .map(nbaFinderCandidateToGeneric),
    toolMeta: { gamesFound: finder.gamesAnalyzed, gamesScheduled: finder.gamesScheduled,
      propsFound: finder.propsAnalyzed, booksFound: finder.booksAnalyzed, candidatesFound: finder.nbaCandidates.length,
      cached: false, dataFreshnessSeconds: null, budgetLimited: false, partialCoverage: (finder.staleQuoteOmissions ?? 0) > 0, researchComplete: false,
      nbaGameCoverage: finder.nbaGameCoverage, slateComplete: finder.slateComplete,
      blockReason: finder.blockReason, oddsSpend: finder.oddsSpend } });
  session.gameCandidates = finder.gameCandidates ?? [];
  session.modeledGames = finder.modeledGames ?? [];
  session.nbaPresentationResearch = unclassifiedNBAPropResearch(finder.nbaCandidates);
  for (const candidate of session.candidates) {
    const matchup = hosted.matchupProofs[candidate.candidateId];
    if (matchup) session.nbaPresentationResearch.push({ candidateId: candidate.candidateId, matchup,
      subject: { kind: 'PLAYER_PROP', gameId: candidate.gameId ?? '',
        player: { id: candidate.playerId, name: candidate.player, team: candidate.team },
        market: { key: candidate.marketKey, label: candidate.market, line: candidate.line, side: candidate.direction } },
      seasonPhase: candidate.nbaPrediction?.targetPhase ?? null, seasonPhaseCertainty: 'VERIFIED' });
  }
  session.nbaV1Publication = { runId: hosted.runId, manifestHash: hosted.manifestHash, candidateHash: hosted.candidateHash,
    gameId: hosted.game.gameId, eventId: hosted.game.eventId, slateDate: hosted.slateDate, synthetic: hosted.synthetic === true };
  return session;
}