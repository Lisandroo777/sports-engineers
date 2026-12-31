import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { historicalRankings, type HistoricalCandidate } from './historicalReplayPresentation.ts';
import { NBA_RESEARCH_MARKETS } from './researchMarkets.ts';
import { NBA_MINIMUM_STAT_GAMES } from './prediction/historyCoverage.ts';

export const DEEPSIDE2_RETAINED_AUDIT_SHA256 =
  'b843eb61b7142098b5a6bfa80a1dd5bac0b8ceba23b2e442e2fb24c122ab1d86';
export const DEEPSIDE2_RETAINED_AUDIT_RUN_ID = '6b116832-5186-498a-bc04-e3c612adccd9';
export const DEEPSIDE2_RETAINED_AUDIT_BYTES = 64 * 1024 * 1024;
export const DEEPSIDE2_RETAINED_AUDIT_COMPRESSED_BYTES = 8 * 1024 * 1024;
export const DEEPSIDE2_HISTORICAL_RESULT_LIMIT = 25;
export const DEEPSIDE2_HISTORICAL_MAX_RESULTS = 575;

const SOURCE_SHA256 = '7482456c6740f204b98c8d29bad72736a30e20b2a5b8a2860132cdbf7f28a602';
const EXPECTED_MARKET_COUNTS = { points: 278, rebounds: 177, assists: 120 } as const;
export const DEEPSIDE2_RETAINED_MARKET_COVERAGE_LIMITATION =
  'The retained 575-row archive contains only Points (278), Rebounds (177), and Assists (120); it contains no candidates for other NBA markets.';
const ESPN_HOSTS = new Set(['site.api.espn.com', 'www.espn.com', 'espn.com']);
const HASH = /^[a-f0-9]{64}$/;
const ALLOWED_MARKETS = new Set(Object.keys(EXPECTED_MARKET_COUNTS));
const AUDIT_MARKET_IDS: Readonly<Record<keyof typeof EXPECTED_MARKET_COUNTS, string>> = {
  points: 'player_points',
  rebounds: 'player_rebounds',
  assists: 'player_assists',
};

type JsonRecord = Record<string, unknown>;

type AuditProbability = Readonly<{ over: number; under: number; push: number }>;
export type Deepside2HistoricalEvidence = Readonly<{
  id: string;
  state: string;
  kind: string;
  metric: string;
  detail: string;
  capturedValue?: string | null;
  missingReasons: string[];
  sourceRefs: Array<Readonly<{ provider: string; url: string | null; updatedAt: string | null }>>;
}>;
type AuditRow = Readonly<{
  gameId: string;
  eventId: string;
  playerId: number;
  playerName: string;
  team: string;
  market: keyof typeof EXPECTED_MARKET_COUNTS;
  side: 'over' | 'under';
  line: number;
  book: string;
  americanOdds: number;
  estimate: Readonly<{
    evaluatedAt: string;
    asOf: string;
    modelVersion: string;
    validationStatus: string;
    expectedStat: number;
    expectedMinutes: number;
    expectedValuePercent: number;
    probabilities: AuditProbability;
    sampleSize: number;
    reliability: string;
    reasons: string[];
    contextMissing: string[];
    contextEvidence: readonly Deepside2HistoricalEvidence[];
  }>;
  result:
    | Readonly<{
      status: 'GRADED';
      actual: number;
      grade: 'WIN' | 'LOSS';
      source: 'ESPN_PUBLIC_SUMMARY';
      sourceUrl: string;
      sourceSha256: string;
      sportsbookSettlement: 'UNVERIFIED';
    }>
    | Readonly<{
      status: 'REJECTED';
      reason: 'NBA_V1_GRADE_PLAYER_MISMATCH';
      sportsbookSettlement: 'UNVERIFIED';
    }>;
}>;

export type Deepside2HistoricalAudit = Readonly<{
  runId: string;
  date: string;
  observedAt: string;
  originalAnalysisAt: string;
  sourceSha256: string;
  rows: readonly AuditRow[];
  limitations: readonly string[];
  teams: readonly [string, string];
  marketCounts: Readonly<Record<keyof typeof EXPECTED_MARKET_COUNTS, number>>;
}>;

export type Deepside2HistoricalSort = 'BEST' | 'MOST_LIKELY' | 'BEST_VALUE' | 'LOW_THRESHOLD' | 'STRAIGHTS';

export type Deepside2HistoricalCard = Readonly<{
  id: string;
  player: string;
  playerId: number;
  team: string;
  opponent: string;
  market: string;
  side: 'over' | 'under';
  line: number;
  book: string;
  americanOdds: number;
  projectedStat: number;
  probability: number;
  pushProbability: number;
  capturedExpectedValuePercent: number;
  hypotheticalExpectedValuePercent: number | null;
  sampleSize: number;
  reliability: string;
  explanations: readonly string[];
  contextMissing: readonly string[];
  evidence: readonly Deepside2HistoricalEvidence[];
  evidenceCount: number;
  evidenceKey: string;
  lowThreshold: boolean;
  result: Readonly<{
    actual: number | null;
    grade: 'WIN' | 'LOSS' | null;
    status: 'GRADED' | 'REJECTED';
    reason: string | null;
    sourceUrl: string | null;
    sourceSha256: string | null;
    sportsbookSettlement: 'UNVERIFIED';
  }>;
}>;

export type Deepside2HistoricalResults = Readonly<{
  status: 'HISTORICAL_ONLY';
  current: false;
  validated: false;
  prospectivePrediction: false;
  oddsExpired: true;
  modelBindingVerified: false;
  quoteReceiptAuthenticated: false;
  sportsbookSettlement: 'UNVERIFIED';
  dataDate: string;
  capturedAt: string;
  candidateCount: number;
  displayedCandidateCount: number;
  excludedByOddsRestriction: number;
  sort: Deepside2HistoricalSort;
  cards: readonly Deepside2HistoricalCard[];
  limitations: readonly string[];
}>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maximum;
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function exactOrNullText(value: unknown, maximum: number): value is string | null {
  return value === null || boundedText(value, maximum);
}

function trustedEspnUrl(value: unknown): string | null {
  if (!boundedText(value, 4096)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ESPN_HOSTS.has(url.hostname) && !url.username && !url.password
      ? url.toString() : null;
  } catch {
    return null;
  }
}

function normalizeEvidence(value: unknown): Deepside2HistoricalEvidence | null {
  if (!isRecord(value) || !boundedText(value.id, 128) || !boundedText(value.state, 32)
    || !boundedText(value.kind, 64) || !boundedText(value.metric, 96)
    || typeof value.detail !== 'string' || value.detail.length > 1000
    || !Array.isArray(value.missingReasons) || value.missingReasons.length > 32
    || !value.missingReasons.every(reason => typeof reason === 'string' && reason.length <= 240)
    || !Array.isArray(value.sourceRefs) || value.sourceRefs.length > 32) return null;
  const capturedValue = value.value == null ? null
    : typeof value.value === 'string' ? value.value : JSON.stringify(value.value);
  if (typeof capturedValue !== 'string' && capturedValue !== null
    || capturedValue !== null && capturedValue.length > 1024) return null;
  const sourceRefs = value.sourceRefs.map(reference => {
    if (!isRecord(reference) || !boundedText(reference.provider, 80)
      || !exactOrNullText(reference.updatedAt, 64)) return null;
    return {
      provider: reference.provider,
      url: trustedEspnUrl(reference.url),
      updatedAt: reference.updatedAt,
    };
  });
  if (sourceRefs.some(reference => reference === null)) return null;
  return {
    id: value.id,
    state: value.state,
    kind: value.kind,
    metric: value.metric,
    detail: value.detail,
    capturedValue,
    missingReasons: [...value.missingReasons],
    sourceRefs: sourceRefs as Array<Deepside2HistoricalEvidence['sourceRefs'][number]>,
  };
}

function readAuditRow(value: unknown): AuditRow | null {
  if (!isRecord(value) || !boundedText(value.gameId, 120) || !boundedText(value.eventId, 120)
    || !Number.isSafeInteger(value.playerId) || !boundedText(value.playerName, 120)
    || !boundedText(value.team, 120) || typeof value.market !== 'string'
    || !ALLOWED_MARKETS.has(value.market) || (value.side !== 'over' && value.side !== 'under')
    || !isFiniteNumber(value.line) || value.line < 0 || !boundedText(value.book, 120)
    || !Number.isSafeInteger(value.americanOdds)
    || (value.americanOdds as number) > -100 && (value.americanOdds as number) < 100
    || !isRecord(value.capturedModelEstimate) || !isRecord(value.result)) return null;
  const estimate = value.capturedModelEstimate;
  const probabilities = estimate.probabilities;
  if (!boundedText(estimate.evaluatedAt, 64) || !boundedText(estimate.asOf, 64)
    || estimate.modelVersion !== 'NBA_MODEL_V1' || estimate.validationStatus !== 'UNVALIDATED'
    || !isFiniteNumber(estimate.expectedStat) || !isFiniteNumber(estimate.expectedMinutes)
    || !isFiniteNumber(estimate.expectedValuePercent) || !isRecord(probabilities)
    || !isFiniteNumber(probabilities.over) || !isFiniteNumber(probabilities.under)
    || !isFiniteNumber(probabilities.push)
    || probabilities.over < 0 || probabilities.under < 0 || probabilities.push < 0
    || Math.abs(probabilities.over + probabilities.under + probabilities.push - 1) > 0.000001
    || !Number.isSafeInteger(estimate.sampleSize) || (estimate.sampleSize as number) < 0
    || !boundedText(estimate.reliability, 64) || !Array.isArray(estimate.reasons)
    || estimate.reasons.length > 32 || !estimate.reasons.every(reason =>
      typeof reason === 'string' && reason.length <= 240)
    || !Array.isArray(estimate.contextMissing) || estimate.contextMissing.length > 64
    || !estimate.contextMissing.every(reason => typeof reason === 'string' && reason.length <= 240)
    || !Array.isArray(estimate.contextEvidence) || estimate.contextEvidence.length > 128
    || estimate.contextEvidence.some(item => normalizeEvidence(item) === null)) return null;
  const result = value.result;
  if (result.sportsbookSettlement !== 'UNVERIFIED') return null;
  let normalizedResult: AuditRow['result'];
  if (result.status === 'GRADED' && (result.grade === 'WIN' || result.grade === 'LOSS')
    && isFiniteNumber(result.actual) && result.source === 'ESPN_PUBLIC_SUMMARY'
    && boundedText(result.observedAt, 64) && Number.isFinite(Date.parse(result.observedAt))
    && boundedText(result.sourceUrl, 4096) && result.sourceSha256 === SOURCE_SHA256
    && Object.keys(result).sort().join(',') ===
      'actual,grade,observedAt,source,sourceSha256,sourceUrl,sportsbookSettlement,status') {
    normalizedResult = {
      status: 'GRADED',
      actual: result.actual,
      grade: result.grade,
      source: 'ESPN_PUBLIC_SUMMARY',
      sourceUrl: result.sourceUrl,
      sourceSha256: result.sourceSha256,
      sportsbookSettlement: 'UNVERIFIED',
    };
  } else if (result.status === 'REJECTED' && result.reason === 'NBA_V1_GRADE_PLAYER_MISMATCH'
    && Object.keys(result).sort().join(',') === 'reason,sportsbookSettlement,status') {
    normalizedResult = {
      status: 'REJECTED',
      reason: 'NBA_V1_GRADE_PLAYER_MISMATCH',
      sportsbookSettlement: 'UNVERIFIED',
    };
  } else {
    return null;
  }
  return {
    gameId: value.gameId,
    eventId: value.eventId,
    playerId: value.playerId as number,
    playerName: value.playerName,
    team: value.team,
    market: value.market as AuditRow['market'],
    side: value.side,
    line: value.line,
    book: value.book,
    americanOdds: value.americanOdds as number,
    estimate: {
      evaluatedAt: estimate.evaluatedAt,
      asOf: estimate.asOf,
      modelVersion: estimate.modelVersion,
      validationStatus: estimate.validationStatus,
      expectedStat: estimate.expectedStat,
      expectedMinutes: estimate.expectedMinutes,
      expectedValuePercent: estimate.expectedValuePercent,
      probabilities: {
        over: probabilities.over,
        under: probabilities.under,
        push: probabilities.push,
      },
      sampleSize: estimate.sampleSize as number,
      reliability: estimate.reliability,
      reasons: [...estimate.reasons],
      contextMissing: [...estimate.contextMissing],
      contextEvidence: estimate.contextEvidence.map(item => normalizeEvidence(item)!),
    },
    result: normalizedResult,
  };
}

export function decodeDeepside2HistoricalAuditGzip(
  compressedBytes: Uint8Array,
  trustedExpectedSha256 = DEEPSIDE2_RETAINED_AUDIT_SHA256,
): Deepside2HistoricalAudit {
  if (!(compressedBytes instanceof Uint8Array) || compressedBytes.byteLength < 1
    || compressedBytes.byteLength > DEEPSIDE2_RETAINED_AUDIT_COMPRESSED_BYTES
    || !HASH.test(trustedExpectedSha256)) throw new Error('DEEPSIDE2_AUDIT_ARTIFACT_INVALID');

  let auditBytes: Buffer;
  try {
    auditBytes = gunzipSync(compressedBytes, { maxOutputLength: DEEPSIDE2_RETAINED_AUDIT_BYTES });
  } catch {
    throw new Error('DEEPSIDE2_AUDIT_DECOMPRESSION_FAILED');
  }
  if (sha256(auditBytes) !== trustedExpectedSha256) throw new Error('DEEPSIDE2_AUDIT_HASH_MISMATCH');

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(auditBytes));
  } catch {
    throw new Error('DEEPSIDE2_AUDIT_JSON_INVALID');
  }
  if (!isRecord(parsed) || parsed.schema !== 'deepside-captured-statistical-audit/1'
    || parsed.runId !== DEEPSIDE2_RETAINED_AUDIT_RUN_ID || parsed.date !== '2026-12-08'
    || parsed.observedAt !== '2026-12-09T18:53:37.898Z'
    || parsed.originalAnalysisAt !== '2026-12-08T15:27:42.967Z'
    || parsed.sourceSha256 !== SOURCE_SHA256 || parsed.validatedModel !== false
    || parsed.prospectiveCohort !== false || parsed.sportsbookSettlement !== 'UNVERIFIED'
    || !Array.isArray(parsed.rows) || parsed.rows.length !== 575
    || !Array.isArray(parsed.limitations) || parsed.limitations.length !== 3
    || !isRecord(parsed.counts) || parsed.counts.WIN !== 203 || parsed.counts.LOSS !== 332
    || parsed.counts.NBA_V1_GRADE_PLAYER_MISMATCH !== 40) {
    throw new Error('DEEPSIDE2_AUDIT_SCOPE_INVALID');
  }

  const rows = parsed.rows.map(readAuditRow);
  if (rows.some(row => row === null)) throw new Error('DEEPSIDE2_AUDIT_ROW_INVALID');
  const validRows = rows as AuditRow[];
  const marketCounts = {
    points: validRows.filter(row => row.market === 'points').length,
    rebounds: validRows.filter(row => row.market === 'rebounds').length,
    assists: validRows.filter(row => row.market === 'assists').length,
  };
  const games = new Set(validRows.map(row => row.gameId));
  const events = new Set(validRows.map(row => row.eventId));
  const teams = [...new Set(validRows.map(row => row.team))].sort();
  const resultCounts = {
    WIN: validRows.filter(row => row.result.status === 'GRADED' && row.result.grade === 'WIN').length,
    LOSS: validRows.filter(row => row.result.status === 'GRADED' && row.result.grade === 'LOSS').length,
    MISMATCH: validRows.filter(row => row.result.status === 'REJECTED'
      && row.result.reason === 'NBA_V1_GRADE_PLAYER_MISMATCH').length,
  };
  if (JSON.stringify(marketCounts) !== JSON.stringify(EXPECTED_MARKET_COUNTS)
    || games.size !== 1 || events.size !== 1 || teams.length !== 2
    || teams[0] !== 'Memphis Grizzlies' || teams[1] !== 'San Antonio Spurs'
    || resultCounts.WIN !== parsed.counts.WIN || resultCounts.LOSS !== parsed.counts.LOSS
    || resultCounts.MISMATCH !== parsed.counts.NBA_V1_GRADE_PLAYER_MISMATCH
    || validRows.some(row => row.result.status === 'GRADED' && (
      row.result.sourceSha256 !== SOURCE_SHA256 || trustedEspnUrl(row.result.sourceUrl) === null))
    || !parsed.limitations.every(value => typeof value === 'string' && value.length <= 500)) {
    throw new Error('DEEPSIDE2_AUDIT_COHORT_INVALID');
  }

  return {
    runId: parsed.runId,
    date: parsed.date,
    observedAt: parsed.observedAt,
    originalAnalysisAt: parsed.originalAnalysisAt,
    sourceSha256: parsed.sourceSha256,
    rows: validRows,
    limitations: [...parsed.limitations] as string[],
    teams: [teams[0], teams[1]],
    marketCounts,
  };
}

function toHistoricalCandidate(row: AuditRow): HistoricalCandidate {
  const opponent = row.team === 'Memphis Grizzlies' ? 'San Antonio Spurs' : 'Memphis Grizzlies';
  return {
    id: [row.gameId, row.eventId, row.playerId, row.market, row.line, row.side, row.book].join('|'),
    playerName: row.playerName,
    playerId: row.playerId,
    team: row.team,
    opponent,
    market: row.market,
    marketLabel: row.market[0].toUpperCase() + row.market.slice(1),
    line: row.line,
    side: row.side,
    book: row.book,
    oddsAmerican: row.americanOdds,
    priceTimestamp: row.estimate.asOf,
    historicalReplay: true,
    currentRecommendation: false,
    prospectivePrediction: false,
    injuryEvidence: 'Historical context is not current availability evidence.',
    howItLoses: [],
    matchupEvidence: [],
    history: null,
    nbaPrediction: {
      expectedStat: row.estimate.expectedStat,
      expectedMinutes: row.estimate.expectedMinutes,
      sampleSize: row.estimate.sampleSize,
      statUncertainty: null,
      probabilities: row.estimate.probabilities,
      expectedValuePercent: null,
      eligibleForReview: false,
      valueQualified: false,
      reasons: row.estimate.reasons,
      contextMissing: row.estimate.contextMissing,
    },
  };
}

function modeSort(mode: Deepside2HistoricalSort) {
  return mode === 'BEST_VALUE' ? 'BEST_VALUE' : 'MOST_LIKELY';
}

function makeCard(row: AuditRow, lowThreshold: boolean, hypotheticalEv: number | null): Deepside2HistoricalCard {
  const predictionProbability = row.estimate.probabilities[row.side];
  const opponent = row.team === 'Memphis Grizzlies' ? 'San Antonio Spurs' : 'Memphis Grizzlies';
  const evidence = row.estimate.contextEvidence;
  return {
    id: sha256(Buffer.from([row.gameId, row.eventId, row.playerId, row.market, row.line, row.side, row.book].join('|'))),
    player: row.playerName,
    playerId: row.playerId,
    team: row.team,
    opponent,
    market: row.market,
    side: row.side,
    line: row.line,
    book: row.book,
    americanOdds: row.americanOdds,
    projectedStat: row.estimate.expectedStat,
    probability: predictionProbability,
    pushProbability: row.estimate.probabilities.push,
    capturedExpectedValuePercent: row.estimate.expectedValuePercent,
    hypotheticalExpectedValuePercent: hypotheticalEv,
    sampleSize: row.estimate.sampleSize,
    reliability: row.estimate.reliability,
    explanations: [...row.estimate.reasons],
    contextMissing: [...row.estimate.contextMissing],
    evidence: evidence.slice(0, 5),
    evidenceCount: evidence.length,
    evidenceKey: sha256(Buffer.from(JSON.stringify(evidence))),
    lowThreshold,
    result: {
      actual: row.result.status === 'GRADED' ? row.result.actual : null,
      grade: row.result.status === 'GRADED' ? row.result.grade : null,
      status: row.result.status,
      reason: row.result.status === 'REJECTED' ? row.result.reason : null,
      sourceUrl: row.result.status === 'GRADED' ? trustedEspnUrl(row.result.sourceUrl) : null,
      sourceSha256: row.result.status === 'GRADED' ? row.result.sourceSha256 : null,
      sportsbookSettlement: 'UNVERIFIED',
    },
  };
}

export function collectDeepside2HistoricalEvidence(
  audit: Deepside2HistoricalAudit,
): Record<string, readonly Deepside2HistoricalEvidence[]> {
  const sets: Record<string, readonly Deepside2HistoricalEvidence[]> = {};
  for (const row of audit.rows) {
    const evidence = row.estimate.contextEvidence;
    sets[sha256(Buffer.from(JSON.stringify(evidence)))] = evidence;
  }
  return sets;
}

export function rankDeepside2HistoricalAudit(
  audit: Deepside2HistoricalAudit,
  sort: Deepside2HistoricalSort,
  requestedLimit = DEEPSIDE2_HISTORICAL_RESULT_LIMIT,
  requestedMarketIds: readonly string[] | null = null,
): Deepside2HistoricalResults {
  if (!['BEST', 'MOST_LIKELY', 'BEST_VALUE', 'LOW_THRESHOLD', 'STRAIGHTS'].includes(sort)
    || !Number.isSafeInteger(requestedLimit) || requestedLimit < 1
    || requestedLimit > DEEPSIDE2_HISTORICAL_MAX_RESULTS
    || requestedMarketIds !== null && (!Array.isArray(requestedMarketIds)
      || requestedMarketIds.some(id => typeof id !== 'string'
        || !NBA_RESEARCH_MARKETS.some(market => market.id === id)))) {
    throw new Error('DEEPSIDE2_HISTORICAL_RANKING_INVALID');
  }
  const scopedRows = requestedMarketIds === null
    ? audit.rows
    : audit.rows.filter(row => requestedMarketIds.includes(AUDIT_MARKET_IDS[row.market]));
  const candidates = scopedRows.map(row => ({ row, candidate: toHistoricalCandidate(row) }));
  const oddsEligible = candidates.filter(({ row }) => row.americanOdds >= -600);
  const researched = oddsEligible.filter(({ row }) => row.estimate.sampleSize >= NBA_MINIMUM_STAT_GAMES
    && ['HIGH', 'MEDIUM', 'LOW'].includes(row.estimate.reliability));
  const distinct = new Map<string, typeof researched[number]>();
  for (const item of researched) {
    const row = item.row;
    const key = JSON.stringify([row.gameId, row.eventId, row.playerId, row.market, row.side, row.line]);
    const previous = distinct.get(key);
    if (!previous || row.americanOdds > previous.row.americanOdds
      || row.americanOdds === previous.row.americanOdds && item.candidate.id < previous.candidate.id) distinct.set(key, item);
  }
  const selected = [...distinct.values()];
  const ranked = selected.length
    ? historicalRankings(selected.map(item => item.candidate), modeSort(sort))
    : [];
  const byId = new Map(selected.map(item => [item.candidate.id, item.row]));
  const sorted = sort === 'BEST'
    ? [...ranked].sort((left, right) => {
      const leftRow = byId.get(left.candidate.id)!;
      const rightRow = byId.get(right.candidate.id)!;
      return rightRow.estimate.expectedValuePercent - leftRow.estimate.expectedValuePercent
        || left.candidate.id.localeCompare(right.candidate.id);
    })
    : ranked;
  const filtered = sorted.filter(item => (sort !== 'LOW_THRESHOLD' || item.lowThreshold)
    && (sort !== 'STRAIGHTS' || item.candidate.oddsAmerican >= -180));
  const cards = filtered.slice(0, requestedLimit).flatMap(item => {
    const row = byId.get(item.candidate.id);
    if (!row) return [];
    return [makeCard(row, item.lowThreshold, item.hypotheticalEv)];
  });
  const availableMarketIds = new Set(Object.values(AUDIT_MARKET_IDS));
  const missingRequestedMarkets = requestedMarketIds?.filter(id => !availableMarketIds.has(id)) ?? [];
  const limitations = [
    ...audit.limitations,
    DEEPSIDE2_RETAINED_MARKET_COVERAGE_LIMITATION,
    ...(missingRequestedMarkets.length
      ? [`No retained candidate rows exist for requested markets: ${missingRequestedMarkets
        .map(id => NBA_RESEARCH_MARKETS.find(market => market.id === id)?.label ?? id).join(', ')}.`]
      : []),
  ];
  return {
    status: 'HISTORICAL_ONLY',
    current: false,
    validated: false,
    prospectivePrediction: false,
    oddsExpired: true,
    modelBindingVerified: false,
    quoteReceiptAuthenticated: false,
    sportsbookSettlement: 'UNVERIFIED',
    dataDate: audit.date,
    capturedAt: audit.observedAt,
    candidateCount: scopedRows.length,
    displayedCandidateCount: cards.length,
    excludedByOddsRestriction: scopedRows.length - oddsEligible.length,
    sort,
    cards,
    limitations,
  };
}
