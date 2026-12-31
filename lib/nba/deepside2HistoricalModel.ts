import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DEEPSIDE2_MAX_HISTORICAL_RECEIPT_BYTES, DEEPSIDE2_MAX_HISTORICAL_REPORT_BYTES,
  readDeepSide2Historical } from './deepside2Historical';
import { deriveDeepSide2HistoricalModelDisplay } from './deepside2ModelBinding';
import { predictNBAMarket } from './prediction/engine';
import { decodeFinderArchive } from './prediction/finderArchiveCodec';
import type { NBACandidate } from '../finder/nbaEngine';

type HistoricalRead = ReturnType<typeof readDeepSide2Historical>;
const SHA = /^[a-f0-9]{64}$/;
const MAX_BATCH_BYTES = 8 * 1024 * 1024;
const MAX_BATCH_CANDIDATES = 2000;
const GAME_ID = '401910133';
const TEAM_ID = 25;
const PLAYER = 'Shai Gilgeous-Alexander';
// Retained ESPN schedule time; the separate receipt's provider time is 00:10Z.
// Neither time authenticates a schedule or proves that the game was played.
const SCHEDULED_GAME_TIME = Date.parse('2026-12-19T00:00:00Z');
const MODEL_SCOPES = new Set([
  'strict-archived-finder-v1-quote-provenance-2',
  'strict-provisional-finder-v2-quote-provenance-2',
]);
function invalid(): never { throw new Error('DEEPSIDE2_HISTORICAL_MODEL_INVALID'); }
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
// The retained report is JSON: omit undefined fields exactly as its writer did.
const jsonCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

type BatchScope = {
  runId: string; planKey: string; receiptKey: string; evidenceKey: string; player: string; modelVersion: string;
};
type PlayerPart = { version: number; scope: BatchScope; candidates: NBACandidate[] };
type ReceiptBody = { bookmakers: Array<{ key: string; title: string; markets: Array<{
  key: string; last_update: string; outcomes: Array<{
    name: string; description: string; point: number; price: number;
  }>;
}> }> };

/**
 * Join only an already selected historical read to one independently hash-pinned
 * player part. Re-read the report/receipt so a caller cannot mutate or fabricate
 * the unbranded reader result. Expected digests must be supplied separately from
 * the bytes through a trusted channel; they are not authentication or settlement.
 *
 * This accepts one concrete candidate-bearing part, not a multipart manifest.
 * If the selected records span multiple parts, it fails rather than omit rows.
 */
export function joinDeepSide2HistoricalModel(input: {
  historical: HistoricalRead;
  reportBytes: Uint8Array;
  receiptBytes: Uint8Array;
  trustedExpectedReportSha256: string;
  playerBatchBytes: Uint8Array;
  trustedExpectedBatchSha256: string;
}) {
  const { historical, reportBytes: reportInput, receiptBytes: receiptInput, trustedExpectedReportSha256,
    playerBatchBytes: batchInput, trustedExpectedBatchSha256 } = input;
  if (!(reportInput instanceof Uint8Array) || reportInput.byteLength < 1
    || reportInput.byteLength > DEEPSIDE2_MAX_HISTORICAL_REPORT_BYTES
    || !(receiptInput instanceof Uint8Array) || receiptInput.byteLength < 1
    || receiptInput.byteLength > DEEPSIDE2_MAX_HISTORICAL_RECEIPT_BYTES
    || !(batchInput instanceof Uint8Array) || batchInput.byteLength < 1 || batchInput.byteLength > MAX_BATCH_BYTES
    || typeof trustedExpectedBatchSha256 !== 'string' || !SHA.test(trustedExpectedBatchSha256)) invalid();
  const reportBytes = Buffer.from(reportInput);
  const receiptBytes = Buffer.from(receiptInput);
  const playerBatchBytes = Buffer.from(batchInput);
  if (sha256(playerBatchBytes) !== trustedExpectedBatchSha256) invalid();

  const checked = readDeepSide2Historical({ reportBytes, receiptBytes, trustedExpectedReportSha256 });
  if (!isDeepStrictEqual(historical, checked)) invalid();
  const batch = decodeFinderArchive<PlayerPart>(playerBatchBytes);
  const scope = batch.scope;
  if (![1, 2, 3].includes(batch.version) || !scope || !SHA.test(scope.planKey ?? '')
    || scope.runId !== checked.provenance.runId || scope.receiptKey !== checked.provenance.receiptSha256
    || scope.evidenceKey !== checked.provenance.evidenceSha256 || scope.player !== PLAYER
    || !MODEL_SCOPES.has(scope.modelVersion) || !Array.isArray(batch.candidates)
    || batch.candidates.length < 1 || batch.candidates.length > MAX_BATCH_CANDIDATES) invalid();

  const byId = new Map<string, NBACandidate>();
  for (const candidate of batch.candidates) {
    if (!candidate || typeof candidate.id !== 'string' || !candidate.id || byId.has(candidate.id)
      || candidate.playerName !== scope.player) invalid();
    byId.set(candidate.id, candidate);
  }
  // The reader has already validated this envelope and body against the report.
  const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(receiptBytes)) as { bodyBase64: string };
  const body = JSON.parse(Buffer.from(envelope.bodyBase64, 'base64').toString('utf8')) as ReceiptBody;
  const quotes = new Map<string, number[]>();
  for (const book of body.bookmakers) {
    for (const market of book.markets) {
      if (market.key !== 'player_points') continue;
      for (const outcome of market.outcomes) {
        if (outcome?.description !== PLAYER) continue;
        const key = JSON.stringify([book.key, book.title, market.last_update, outcome.description,
          outcome.name, outcome.point]);
        const prices = quotes.get(key) ?? [];
        prices.push(outcome.price);
        quotes.set(key, prices);
      }
    }
  }
  const seen = new Set<string>();
  const records = checked.records.map(record => {
    if (seen.has(record.id)) invalid();
    seen.add(record.id);
    const candidate = byId.get(record.id);
    if (!candidate || candidate.sport !== 'nba' || candidate.eventId !== checked.event.id
      || candidate.gameId !== GAME_ID || candidate.playerMatch !== 'MATCHED'
      || candidate.playerId !== record.playerId || candidate.playerName !== record.playerName
      || candidate.teamId !== TEAM_ID || candidate.team !== record.team || candidate.opponent !== record.opponent
      || candidate.market !== record.market || candidate.line !== record.line || candidate.side !== record.side
      || candidate.book !== record.book || candidate.oddsAmerican !== record.oddsAmerican
      || candidate.priceTimestamp !== record.priceTimestamp || candidate.isAlternate !== false) invalid();

    const projectionInput = candidate.nbaProjectionInput;
    if (!projectionInput || projectionInput.playerId !== record.playerId || projectionInput.teamId !== candidate.teamId
      || projectionInput.playerName !== record.playerName || projectionInput.market !== record.market
      || projectionInput.targetGameId !== candidate.gameId || projectionInput.line !== record.line
      || typeof projectionInput.targetTipoff !== 'string'
      || Date.parse(projectionInput.targetTipoff) !== SCHEDULED_GAME_TIME || projectionInput.gameCompleted === true
      || projectionInput.direction !== record.side || projectionInput.americanOdds !== record.oddsAmerican
      || projectionInput.sportsbook !== record.book || projectionInput.quoteTimestamp !== record.priceTimestamp
      || projectionInput.evaluatedAt !== checked.provenance.receiptObservedAt) invalid();

    // Both sides must be unambiguous by book, timestamp, player, side and line,
    // even if conflicting duplicate outcomes have different prices.
    const bookKey = record.id.split('|')[5];
    const quotePrices = (direction: 'over' | 'under') => quotes.get(JSON.stringify([
      bookKey, record.book, record.priceTimestamp, record.playerName,
      direction === 'over' ? 'Over' : 'Under', record.line,
    ])) ?? [];
    const primaryPrices = quotePrices(record.side);
    if (primaryPrices.length !== 1 || primaryPrices[0] !== record.oddsAmerican) invalid();

    // A non-null opposite quote must also be present in this same receipt.
    const opposite = projectionInput.oppositeQuote;
    if (opposite) {
      if (opposite.market !== record.market || opposite.line !== record.line || opposite.direction === record.side
        || !['over', 'under'].includes(opposite.direction) || opposite.sportsbook !== record.book
        || opposite.quoteTimestamp !== record.priceTimestamp) invalid();
      const prices = quotePrices(opposite.direction);
      if (prices.length !== 1 || prices[0] !== opposite.americanOdds) invalid();
    }

    let raw: ReturnType<typeof predictNBAMarket>;
    try { raw = predictNBAMarket(projectionInput); } catch { return invalid(); }
    const model = deriveDeepSide2HistoricalModelDisplay(candidate, raw);
    const prediction = candidate.nbaPrediction;
    if (!prediction || !Array.isArray(prediction.reasons) || !Array.isArray(prediction.contextMissing)
      || !Array.isArray(prediction.opportunitiesUsed)) invalid();

    // Reconstruct the entire compact historical record, not just its selected
    // fields. Its model numbers come from the verified display derivation.
    const expected = jsonCopy({
      id: candidate.id, playerName: candidate.playerName, playerId: candidate.playerId,
      team: candidate.team, opponent: candidate.opponent, market: candidate.market,
      marketLabel: candidate.marketLabel, line: candidate.line, side: candidate.side, book: candidate.book,
      oddsAmerican: candidate.oddsAmerican, priceTimestamp: candidate.priceTimestamp ?? '',
      historicalReplay: true, currentRecommendation: false, prospectivePrediction: false,
      injuryEvidence: candidate.injuryEvidence, history: candidate.history, howItLoses: candidate.howItLoses,
      matchupEvidence: (candidate.researchContext?.evidence ?? []).map(item => ({ id: item.id, state: item.state,
        detail: item.detail, sourceRefs: item.sourceRefs, missingReasons: item.missingReasons })),
      nbaPrediction: {
        expectedStat: model.projection.expectedStat, expectedMinutes: model.projection.expectedMinutes,
        minutesUncertainty: model.projection.minutesUncertainty, statUncertainty: model.projection.statUncertainty,
        sampleSize: model.projection.sampleSize, probabilities: model.projection.probabilities,
        validationStatus: model.status, reasons: prediction.reasons, contextMissing: prediction.contextMissing,
        opportunitiesUsed: prediction.opportunitiesUsed, expectedValuePercent: null,
        eligibleForReview: false, valueQualified: false, modelBindingVerified: false, estimatesValidated: false,
      },
      modelBindingVerified: false, estimatesValidated: false,
    });
    if (!isDeepStrictEqual(record, expected)) invalid();
    return { record: structuredClone(record), model };
  });
  if (!records.length || records.length !== checked.records.length) invalid();
  // Within this concrete part, do not silently drop an otherwise selected
  // points candidate from the report. Other parts are not available here.
  for (const candidate of batch.candidates) {
    if (candidate.market !== 'points') continue;
    if (!Number.isSafeInteger(candidate.oddsAmerican)
      || !(candidate.oddsAmerican <= -100 || candidate.oddsAmerican >= 100)) invalid();
    if (candidate.oddsAmerican >= -600 && !seen.has(candidate.id)) invalid();
  }
  return {
    status: 'HISTORICAL_LOCAL_CONSISTENCY_ONLY' as const,
    originalRawBindingLocalConsistency: true as const,
    deterministicDisplayDerived: true as const,
    historicalRedactedDirectlyBound: false as const,
    validated: false as const, current: false as const, prospectivePrediction: false as const,
    acquisitionAuthenticated: false as const, settlementAuthenticated: false as const,
    evidenceAuthenticityVerified: false as const, planLinkIndependentlyVerified: false as const,
    batchCompletenessVerified: false as const,
    eventCompletionVerified: false as const, injuryClearanceVerified: false as const,
    batchSha256: trustedExpectedBatchSha256,
    event: structuredClone(checked.event),
    provenance: structuredClone(checked.provenance),
    records,
  };
}
