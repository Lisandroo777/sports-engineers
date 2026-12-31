import { createHash } from 'node:crypto';
import { decodeFinderArchive } from './prediction/finderArchiveCodec';
import { validateHistoricalReplay, type HistoricalCandidate } from './historicalReplayPresentation';

const EVENT_ID = 'a62f407f6e1208dcff81d624346911e9';
const HOME = 'Charlotte Hornets';
const AWAY = 'Oklahoma City Thunder';
const TIPOFF = '2026-12-19T00:10:00Z';
const PLAYER = 'Shai Gilgeous-Alexander';
const PLAYER_ID = 4278073;
const QUOTE_TTL_MS = 300_000;
const SHA = /^[a-f0-9]{64}$/;
export const DEEPSIDE2_MAX_HISTORICAL_REPORT_BYTES = 8 * 1024 * 1024;
export const DEEPSIDE2_MAX_HISTORICAL_RECEIPT_BYTES = 2_100_000;
const MAX_BODY_BYTES = 1_500_000;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const invalid = (): never => { throw new Error('DEEPSIDE2_HISTORICAL_INVALID'); };
const timestamp = (value: unknown): number =>
  typeof value === 'string' && value.length <= 40 ? Date.parse(value) : NaN;
const parse = <T>(bytes: Uint8Array): T => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
type ReceiptEnvelope = {
  version: number; httpStatus: number; eventId: string; requestStartedAt: string; bodyCompletedAt: string;
  bodySha256: string; bodyBase64: string;
};
type ReceiptBody = {
  id: string; sport_key: string; home_team: string; away_team: string; commence_time: string;
  bookmakers: Array<{ key: string; title: string; markets: Array<{ key: string; last_update: string;
    outcomes: Array<{ description: string; name: string; point: number; price: number }> }> }>;
};
type HistoricalRecord = Omit<HistoricalCandidate, 'nbaPrediction'> & {
  modelBindingVerified: false; estimatesValidated: false;
  nbaPrediction: (NonNullable<HistoricalCandidate['nbaPrediction']> & {
    modelBindingVerified: false; estimatesValidated: false;
  }) | null;
};

/**
 * The expected report digest MUST be provisioned through a trusted channel independent
 * of the supplied bytes. A digest proves byte integrity, not purchase or settlement.
 * Quote matching does not verify a model binding or validate the retained estimates.
 * The pregame snapshot's expiration does not establish game completion or injury clearance.
 * This function performs no storage, network, authorization, settlement, or live pricing.
 */
export function readDeepSide2Historical(input: {
  reportBytes: Uint8Array;
  receiptBytes: Uint8Array;
  trustedExpectedReportSha256: string;
}) {
  const { reportBytes: reportInput, receiptBytes: receiptInput, trustedExpectedReportSha256 } = input;
  if (!(reportInput instanceof Uint8Array) || reportInput.byteLength < 1
    || reportInput.byteLength > DEEPSIDE2_MAX_HISTORICAL_REPORT_BYTES
    || !(receiptInput instanceof Uint8Array) || receiptInput.byteLength < 1
    || receiptInput.byteLength > DEEPSIDE2_MAX_HISTORICAL_RECEIPT_BYTES
    || typeof trustedExpectedReportSha256 !== 'string' || !SHA.test(trustedExpectedReportSha256)) invalid();
  const reportBytes = Buffer.from(reportInput);
  const receiptBytes = Buffer.from(receiptInput);
  if (hash(reportBytes) !== trustedExpectedReportSha256) invalid();

  const decoded = decodeFinderArchive<Record<string, unknown>>(reportBytes);
  const report = validateHistoricalReplay(decoded, 2000);
  if (!SHA.test(report.receiptSha256) || hash(receiptBytes) !== report.receiptSha256
    || typeof decoded.evidenceSha256 !== 'string' || !SHA.test(decoded.evidenceSha256)
    || typeof report.runId !== 'string' || !/^[a-f0-9-]{36}$/.test(report.runId)
    || !Number.isSafeInteger(report.outcomes) || report.outcomes < 0
    || report.event?.homeTeam !== HOME || report.event?.awayTeam !== AWAY || report.event?.commenceTime !== TIPOFF
    || !Number.isFinite(timestamp(report.generatedAt)) || !Number.isFinite(timestamp(report.receiptObservedAt))
    || timestamp(report.generatedAt) < timestamp(report.receiptObservedAt)
    // Scheduled tipoff is a historical-scope gate, not evidence that the game occurred.
    || Date.now() < Date.parse(TIPOFF)
    || report.preparation.sourceObservations.length > 2000
    || report.preparation.sourceObservations.some(source => !source || typeof source.url !== 'string'
      || source.url.length > 4096 || !Number.isFinite(timestamp(source.observedAt))
      || typeof source.sha256 !== 'string' || !SHA.test(source.sha256))) invalid();

  const envelope = parse<ReceiptEnvelope>(receiptBytes);
  if (!envelope || envelope.version !== 1 || envelope.httpStatus !== 200 || envelope.eventId !== EVENT_ID
    || envelope.bodyCompletedAt !== report.receiptObservedAt || !Number.isFinite(timestamp(envelope.requestStartedAt))
    || timestamp(envelope.requestStartedAt) > timestamp(envelope.bodyCompletedAt)
    || timestamp(envelope.bodyCompletedAt) >= Date.parse(TIPOFF)
    || typeof envelope.bodySha256 !== 'string' || !SHA.test(envelope.bodySha256)
    || typeof envelope.bodyBase64 !== 'string' || envelope.bodyBase64.length > Math.ceil(MAX_BODY_BYTES / 3) * 4) invalid();
  const bodyBytes = Buffer.from(envelope.bodyBase64, 'base64');
  if (!bodyBytes.length || bodyBytes.length > MAX_BODY_BYTES || bodyBytes.toString('base64') !== envelope.bodyBase64
    || hash(bodyBytes) !== envelope.bodySha256) invalid();
  const body = parse<ReceiptBody>(bodyBytes);
  if (!body || body.id !== EVENT_ID || body.id !== envelope.eventId || body.sport_key !== 'basketball_nba'
    || body.home_team !== report.event.homeTeam || body.away_team !== report.event.awayTeam
    || body.commence_time !== report.event.commenceTime || !Array.isArray(body.bookmakers)
    || body.bookmakers.length > 1000) invalid();

  // Match raw receipt fields, not another report-derived representation.
  const quotes = new Map<string, number[]>();
  for (const book of body.bookmakers) {
    if (!book || typeof book.key !== 'string' || typeof book.title !== 'string'
      || !Array.isArray(book.markets) || book.markets.length > 1000) invalid();
    for (const market of book.markets) {
      if (!market || typeof market.key !== 'string' || !Array.isArray(market.outcomes)
        || market.outcomes.length > 10000) invalid();
      if (market.key !== 'player_points') continue;
      for (const outcome of market.outcomes) {
        if (outcome?.description !== PLAYER) continue;
        const key = JSON.stringify([book.key, book.title, market.last_update, outcome.description,
          market.key, outcome.name, outcome.point]);
        const prices = quotes.get(key) ?? [];
        prices.push(outcome.price);
        quotes.set(key, prices);
      }
    }
  }
  const records: HistoricalRecord[] = [];
  const ids = new Set<string>();
  for (const candidate of report.historicalCandidates) {
    if (candidate.playerName !== PLAYER || candidate.market !== 'points') continue;
    if (candidate.playerId !== PLAYER_ID || candidate.team !== AWAY || candidate.opponent !== HOME || typeof candidate.id !== 'string'
      || !Number.isFinite(candidate.line) || candidate.line < 0 || !['over', 'under'].includes(candidate.side)
      || typeof candidate.book !== 'string' || !candidate.book.trim()
      || !Number.isSafeInteger(candidate.oddsAmerican)
      || !(candidate.oddsAmerican <= -100 || candidate.oddsAmerican >= 100)
      || !Number.isFinite(timestamp(candidate.priceTimestamp))
      || timestamp(candidate.priceTimestamp) > timestamp(envelope.bodyCompletedAt)
      || Date.now() - timestamp(candidate.priceTimestamp) <= QUOTE_TTL_MS) invalid();
    const prediction = candidate.nbaPrediction as (NonNullable<HistoricalCandidate['nbaPrediction']>
      & { validationStatus?: unknown }) | null;
    // Fail on collisions rather than overwrite any retained field. A source's validation
    // claim is not model-binding verification, and contradictory claims are not returned.
    if (!Object.hasOwn(candidate, 'nbaPrediction') || Object.hasOwn(candidate, 'modelBindingVerified')
      || Object.hasOwn(candidate, 'estimatesValidated')
      || prediction != null && (prediction.validationStatus !== 'UNVALIDATED'
        || Object.hasOwn(prediction, 'modelBindingVerified') || Object.hasOwn(prediction, 'estimatesValidated'))) invalid();
    const parts = candidate.id.split('|');
    if (parts.length !== 6 || !parts[5] || candidate.id !==
      `${EVENT_ID}|${PLAYER}|points|${candidate.line}|${candidate.side}|${parts[5]}` || ids.has(candidate.id)) invalid();
    ids.add(candidate.id);
    const key = JSON.stringify([parts[5], candidate.book, candidate.priceTimestamp, PLAYER, 'player_points',
      candidate.side === 'over' ? 'Over' : 'Under', candidate.line]);
    const prices = quotes.get(key);
    if (!prices || prices.length !== 1 || prices[0] !== candidate.oddsAmerican) invalid();
    if (candidate.oddsAmerican >= -600) records.push({ ...candidate, modelBindingVerified: false,
      estimatesValidated: false, nbaPrediction: prediction == null ? null : {
        ...prediction, modelBindingVerified: false, estimatesValidated: false,
      } });
  }
  if (!records.length) invalid();
  return {
    historical: true as const, expired: true as const, snapshot: 'EXPIRED_PREGAME' as const,
    eventCompletionVerified: false as const, injuryClearanceVerified: false as const, validated: false as const,
    modelBindingVerified: false as const, estimatesValidated: false as const,
    settlementAuthenticated: false as const, current: false as const, prospectivePrediction: false as const,
    event: { id: EVENT_ID, ...report.event },
    provenance: { reportSha256: trustedExpectedReportSha256, receiptSha256: report.receiptSha256,
      evidenceSha256: decoded.evidenceSha256 as string, evidenceBytesVerified: false as const,
      runId: report.runId, generatedAt: report.generatedAt,
      receiptObservedAt: report.receiptObservedAt, outcomes: report.outcomes, preparation: report.preparation,
      reportCandidateCount: report.historicalCandidates.length },
    records,
  };
}
