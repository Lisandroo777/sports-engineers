import { createHash } from 'node:crypto';
import type { NBAPlayerModelBinding } from './prediction/playerModelRevision';
import { inspectNBAPlayerRevisionUse } from './prediction/playerProjectionEvidence';
import { auditNBAHistoryCoverage } from './prediction/historyCoverage';
import { nbaExpectedValuePercent } from './prediction/pricing';
import type { NBAProjectionInput, NBAProjectionResult } from './prediction/types';
import type { NBAMatchup } from './presentation/types';

export interface ProvisionalModelEstimate {
  validationStatus: 'UNVALIDATED';
  rankingEligible: false;
  reliability: NBAProjectionResult['reliability'];
  expectedStat: number | null;
  statUncertainty: number | null;
  expectedMinutes: number | null;
  minutesUncertainty: number | null;
  probability: number | null;
  probabilities: NBAProjectionResult['probabilities'];
  evPercent: number | null;
  noVigMarketProbability: number | null;
  probabilityBlockedReasons: string[];
  provenance: {
    modelBinding?: NBAPlayerModelBinding;
    modelVersion: string;
    source: 'EXISTING_NBA_MODEL_V1_ENGINE';
    gameId: string;
    playerId: number;
    market: string;
    line: number | null;
    direction: 'over' | 'under';
    sportsbook: string | null;
    americanOdds: number | null;
    quoteTimestamp: string | null;
    evaluatedAt: string;
    modelAsOf: string;
    availableSampleSize: number;
    outputSampleSize: number;
    currentSampleSize: number | null;
    priorSampleSize: number | null;
    inputDigest: string | null;
    outputDigest: string;
    originalInputReproduced: boolean;
    method: string;
    citations: string[];
    limitations: string[];
  };
}

export interface NBAProvisionalRecord {
  gameId?: string | null;
  playerId: number | null;
  marketKey: string;
  line: number | null;
  direction: 'over' | 'under';
  book: string | null;
  odds: number | null;
  retrievedAt?: string | null;
  priceCurrent: boolean;
  priceFreshness: string;
  nbaPrediction?: NBAProjectionResult | null;
  nbaProjectionInput?: NBAProjectionInput | null;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(entry => canonical(entry ?? null)).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
  return JSON.stringify(value) ?? 'null';
}

function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function nonnegative(value: number | null): number | null {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

function validProbabilities(value: NBAProjectionResult['probabilities']): boolean {
  return value != null && [value.over, value.under, value.push].every(part => Number.isFinite(part) && part >= 0 && part <= 1)
    && Math.abs(value.over + value.under + value.push - 1) <= 1e-8;
}

function estimate(record: NBAProvisionalRecord, output: NBAProjectionResult, matchup: NBAMatchup | undefined,
  now: number, original?: NBAProjectionInput | null): ProvisionalModelEstimate {
  const blocked: string[] = [];
  const inspection = original ? inspectNBAPlayerRevisionUse(original, output, 'RANKING', now) : null;
  blocked.push(...(inspection?.reasons ?? ['PLAYER_MODEL_ORIGINAL_INPUT_REQUIRED']));
  // Shared rankings/publication must explicitly opt in to a new frozen revision.
  blocked.push('PLAYER_MODEL_REVISION_NOT_ADMITTED');
  const limitations = ['UNVALIDATED player revision; V1 is a family label, not revision or calibration identity.',
    'Excluded from ranking and validated metrics, including LOW reliability outputs.',
    'Uncertainty is the existing model diagnostic, not a confidence interval.',
    'SHA-256 digests are local consistency checks, not source authentication.'];
  const tipoff = Date.parse(matchup?.scheduledTipoffUTC ?? '');
  const quoteTime = Date.parse(record.retrievedAt ?? '');
  const evaluatedAt = Date.parse(output.evaluatedAt ?? '');
  const identity = record.playerId === output.playerId && record.marketKey === output.market
    && matchup?.status === 'VERIFIED' && record.gameId === matchup.espnGameId
    && matchup.playerTeamId != null && matchup.source != null
    && Number.isFinite(tipoff) && Number.isFinite(evaluatedAt) && evaluatedAt <= now
    && Date.parse(output.asOf) === Math.min(tipoff - 1, evaluatedAt);
  if (!identity) blocked.push('MODEL_TARGET_IDENTITY_UNVERIFIED');
  const knownEngine = output.modelVersion === 'NBA_MODEL_V1' && output.validationStatus === 'UNVALIDATED';
  if (!knownEngine) blocked.push('UNSUPPORTED_MODEL');
  const stable = output.availableSampleSize >= 8 && output.sampleSize >= 8 && output.minutesSampleSize >= 8
    && nonnegative(output.expectedStat) != null && nonnegative(output.statUncertainty) != null
    && nonnegative(output.expectedMinutes) != null && nonnegative(output.minutesUncertainty) != null
    && output.reliability !== 'UNRELIABLE';
  if (!stable) blocked.push('INSUFFICIENT_STABLE_MODEL_OUTPUT');
  if (!validProbabilities(output.probabilities)) blocked.push('INVALID_MODEL_PROBABILITIES');
  const validOdds = record.odds != null && Number.isFinite(record.odds) && Math.abs(record.odds) >= 100;
  if (!Number.isFinite(now) || !Number.isFinite(quoteTime) || quoteTime > now || now - quoteTime > 5 * 60000
    || !Number.isFinite(tipoff) || now >= tipoff || !record.priceCurrent || !['FRESH', 'LIVE'].includes(record.priceFreshness)
    || output.quoteStatus !== 'CURRENT' || !record.book || !validOdds || record.line == null || !Number.isFinite(record.line)) {
    blocked.push('CURRENT_PRETIPOFF_QUOTE_REQUIRED');
  }
  const reproduced = inspection?.replayVerified ?? false;
  let currentSampleSize: number | null = null;
  let priorSampleSize: number | null = null;
  if (!original) blocked.push('ORIGINAL_MODEL_INPUT_REQUIRED');
  else {
    const bound = original.targetGameId === record.gameId && original.playerId === record.playerId
      && original.market === record.marketKey && original.line === record.line && original.direction === record.direction
      && original.sportsbook === record.book && original.americanOdds === record.odds
      && original.quoteTimestamp === record.retrievedAt && Date.parse(original.targetTipoff) === tipoff
      && original.teamId === matchup?.playerTeamId && original.playerName === output.playerName
      && original.targetPhase === output.targetPhase && original.targetSeason === output.targetSeason;
    if (!bound) blocked.push('ORIGINAL_MODEL_INPUT_BINDING_MISMATCH');
    try {
      const coverage = auditNBAHistoryCoverage(original);
      currentSampleSize = coverage.usable.length;
      priorSampleSize = original.observations.filter(row => row.season !== original.targetSeason).length;
      if (!reproduced) blocked.push('MODEL_REPRODUCTION_MISMATCH');
      if (coverage.usable.length < 8) blocked.push('INSUFFICIENT_ORIGINAL_INPUT_SAMPLE');
    } catch {
      blocked.push('MODEL_REPRODUCTION_FAILED');
    }
    if (original.observations.some(row => !row.source)) blocked.push('HISTORY_SOURCE_REQUIRED');
  }
  if (output.reasons.includes('PLAYER_REPORTED_OUT')) blocked.push('PLAYER_REPORTED_OUT');
  if (output.reasons.includes('VERIFIED_MINUTES_RESTRICTION_REQUIRES_REVIEW')) blocked.push('MINUTES_RESTRICTION_REQUIRES_REVIEW');
  const availability = original?.availabilityEvidence;
  if (availability?.actionable === false) blocked.push('MATERIAL_AVAILABILITY_RISK');
  if (output.reasons.includes('VERIFIED_PLAYER_AVAILABILITY_REQUIRED')
    && !(availability?.state === 'NOT_LISTED_ON_SUBMITTED_REPORT' && availability.researchEligible && availability.actionable)) {
    blocked.push('VERIFIED_PLAYER_AVAILABILITY_REQUIRED');
  }
  if (availability?.state === 'NOT_LISTED_ON_SUBMITTED_REPORT') limitations.push('Not listed on an observed submitted team report; roster and recent participation corroborated. Participation is not confirmed.');
  if (original?.researchContext) {
    const context = original.researchContext;
    const contextTime = Date.parse(context.asOf);
    if (!Number.isFinite(contextTime) || contextTime > now || now - contextTime > 300000) blocked.push('CURRENT_CONTEXT_REVALIDATION_REQUIRED');
    const sourced = (ids: string[]) => ids.some(id => context.evidence.some(entry => entry.id === id && entry.state === 'AVAILABLE'
      && entry.sourceRefs.some(source => source.freshness === 'FRESH' && source.url
        && Number.isFinite(Date.parse(source.fetchedAt)) && Date.parse(source.fetchedAt) <= now
        && now - Date.parse(source.fetchedAt) <= 300000)));
    if (context.sections.rotation.recentRole === 'UNKNOWN' || !sourced(context.sections.rotation.evidenceIds)) blocked.push('VERIFIED_PLAYER_ROLE_REQUIRED');
    if (context.sections.opponent.opponentTeamId == null || !sourced(context.sections.opponent.evidenceIds)) blocked.push('VERIFIED_MATCHUP_CONTEXT_REQUIRED');
  } else blocked.push('CURRENT_CONTEXT_REVALIDATION_REQUIRED');
  limitations.push(...output.contextMissing);
  if (!original) limitations.push('Original input unavailable: target binding is inferred from record fields; descriptive expectations only.');
  else limitations.push('History source labels are caller supplied; engine replay does not independently authenticate source observations.');
  const descriptive = identity && knownEngine && stable;
  const probabilities = blocked.length === 0 && output.probabilities ? { ...output.probabilities } : null;
  const opposite = original?.oppositeQuote;
  const comparable = original && opposite && opposite.market === original.market && opposite.line === original.line
    && opposite.direction !== original.direction && opposite.sportsbook === original.sportsbook
    && opposite.quoteTimestamp === original.quoteTimestamp && Number.isFinite(opposite.americanOdds) && Math.abs(opposite.americanOdds) >= 100;
  return {
    validationStatus: 'UNVALIDATED', rankingEligible: false, reliability: output.reliability,
    expectedStat: descriptive ? output.expectedStat : null, statUncertainty: descriptive ? output.statUncertainty : null,
    expectedMinutes: descriptive ? output.expectedMinutes : null, minutesUncertainty: descriptive ? output.minutesUncertainty : null,
    probability: probabilities ? probabilities[record.direction] : null, probabilities,
    evPercent: probabilities && validOdds ? nbaExpectedValuePercent({ outcomes: probabilities, direction: record.direction, americanOdds: record.odds! }) : null,
    noVigMarketProbability: probabilities && comparable ? nonnegative(output.noVigMarketProbability) : null,
    probabilityBlockedReasons: [...new Set(blocked)],
    provenance: {
      ...(output.modelBinding ? { modelBinding: { ...output.modelBinding } } : {}),
      modelVersion: output.modelVersion, source: 'EXISTING_NBA_MODEL_V1_ENGINE', gameId: record.gameId ?? '',
      playerId: output.playerId, market: output.market, line: record.line, direction: record.direction,
      sportsbook: record.book, americanOdds: record.odds, quoteTimestamp: record.retrievedAt ?? null,
      evaluatedAt: Number.isFinite(now) ? new Date(now).toISOString() : 'INVALID', modelAsOf: output.asOf,
      availableSampleSize: output.availableSampleSize, outputSampleSize: output.sampleSize, currentSampleSize, priorSampleSize,
      inputDigest: original ? digest(original) : null, outputDigest: digest(output), originalInputReproduced: reproduced,
      method: 'Revision-bound predictNBAMarket minutes/opportunity/distribution output; exact original-input replay required; push-aware pricing. Missing bindings remain legacy/unscoped.',
      citations: ['lib/nba/prediction/engine.ts', 'lib/nba/prediction/minutes.ts', 'lib/nba/prediction/distribution.ts',
        'lib/nba/prediction/pricing.ts', ...new Set(original?.observations.map(row => row.source).filter(Boolean) ?? []),
        ...(matchup?.source ? [matchup.source.url] : [])], limitations,
    },
  };
}

export function createNBAProvisionalEstimate(input: NBAProjectionInput, output: NBAProjectionResult,
  matchup: NBAMatchup, now = Date.now()): ProvisionalModelEstimate {
  return estimate({ gameId: input.targetGameId, playerId: input.playerId, marketKey: input.market,
    line: input.line ?? null, direction: input.direction ?? 'over', book: input.sportsbook ?? null,
    odds: input.americanOdds ?? null, retrievedAt: input.quoteTimestamp, priceCurrent: true, priceFreshness: 'FRESH' }, output, matchup, now, input);
}

export function nbaProvisionalEstimateFromRecord(record: NBAProvisionalRecord, matchup: NBAMatchup | undefined,
  now = Date.now()): ProvisionalModelEstimate | undefined {
  const output = record.nbaPrediction;
  if (!output || !Array.isArray(output.reasons) || !Array.isArray(output.contextMissing)
    || !output.reasons.every(reason => typeof reason === 'string')
    || !output.contextMissing.every(reason => typeof reason === 'string')) return undefined;
  return estimate(record, output, matchup, now, record.nbaProjectionInput);
}