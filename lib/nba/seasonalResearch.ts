import { getNBAHistoricalValue, type NBAAnalyzableMarket } from './market';
import type { NBAGameLogEntry } from './types';

export const NBA_SEASONAL_RESEARCH_VERSION = 'NBA_SEASONAL_RESEARCH_V1' as const;
export const NBA_SEASONAL_CONTEXT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

type ResearchPhase = 'REGULAR' | 'PLAY_IN' | 'POSTSEASON';
type Continuity = 'CHANGED' | 'UNCHANGED' | 'UNKNOWN';

export interface NBASeasonalResearchInput {
  playerId: number;
  playerName: string;
  market: NBAAnalyzableMarket;
  targetSeason: number;
  targetPhase: ResearchPhase;
  targetTipoff: string;
  currentTeamId: number;
  logs: NBAGameLogEntry[];
  priorLogs: NBAGameLogEntry[];
  expectedMinutes?: number | null;
  injuryStatus?: string;
  roleStatus?: string;
  rosterChange?: Continuity;
  coachingChange?: Continuity;
  opponentEvidence?: string[];
  roleEvidence?: string[];
  contextAsOf?: string;
}

interface Observation {
  log: NBAGameLogEntry;
  value: number;
  minutes: number;
}

export interface NBASeasonalResearchEvidence {
  version: typeof NBA_SEASONAL_RESEARCH_VERSION;
  label: 'UNVALIDATED';
  publishable: false;
  trueProbability: null;
  evPercent: null;
  playerId: number;
  playerName: string;
  market: NBAAnalyzableMarket;
  eligibleForResearch: boolean;
  eligibilityProof: {
    contextAsOf: string | null;
    targetTipoff: string;
    contextFresh: boolean;
    stableContinuity: boolean;
    available: boolean;
    roleEvidence: string[];
    opponentEvidence: string[];
  };
  blockedReasons: string[];
  limitations: string[];
  currentSeason: number;
  currentPhase: ResearchPhase;
  currentGames: number;
  priorSeason: number | null;
  priorPhase: ResearchPhase | null;
  priorGames: number;
  currentWeight: number;
  priorWeight: number;
  effectiveSampleSize: number;
  expectedMinutes: number | null;
  expectedStat: number | null;
  statUncertainty: number | null;
  observedCurrentMean: number | null;
  observedPriorMean: number | null;
  weightedStatSum: number;
  weightedMinutesSum: number;
  weightedPerMinuteRate: number | null;
  provenance: {
    source: 'ESPN historical observations';
    inputOrigin: 'CALLER_SUPPLIED';
    sourceVerified: false;
    cutoff: string;
    completionBufferHours: 6;
    currentTeamId: number;
    rosterChange: Continuity;
    coachingChange: Continuity;
    injuryStatus: string;
    roleStatus: string;
    roleEvidence: string[];
    opponentEvidence: string[];
    contextAsOf: string | null;
    records: {
      cohort: 'CURRENT' | 'PRIOR_BASELINE';
      season: number;
      phase: ResearchPhase;
      games: number;
      statSum: number;
      minutesSum: number;
      observations: { gameId: string; date: string; stat: number; minutes: number; weight: number }[];
    }[];
  };
}

const normalizeStatus = (value?: string) => value?.trim().toUpperCase().replace(/[\s-]+/g, '_') || 'UNKNOWN';
const suppliedEvidence = (values?: string[]) => (values ?? []).map(value => value.trim()).filter(Boolean);

function validStat(log: NBAGameLogEntry, market: NBAAnalyzableMarket): number | null {
  const components: Partial<Record<NBAAnalyzableMarket, string[]>> = {
    pra: ['points', 'totalRebounds', 'assists'], pr: ['points', 'totalRebounds'],
    pa: ['points', 'assists'], ra: ['totalRebounds', 'assists'],
  };
  if (components[market]?.some(key => !Number.isFinite(log.stats[key]) || log.stats[key] < 0)) return null;
  const value = getNBAHistoricalValue(market, log.stats);
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

function selectObservations(logs: NBAGameLogEntry[], season: number, phase: ResearchPhase,
  market: NBAAnalyzableMarket, cutoff: number): Observation[] {
  const grouped = new Map<string, NBAGameLogEntry[]>();
  for (const log of logs) {
    if (!log.gameId.trim()) continue;
    const duplicates = grouped.get(log.gameId) ?? [];
    duplicates.push(log);
    grouped.set(log.gameId, duplicates);
  }
  const observations: Observation[] = [];
  for (const duplicates of grouped.values()) {
    const log = duplicates[0];
    const value = validStat(log, market);
    const minutes = log.stats.minutes;
    if (duplicates.some(duplicate => duplicate.season !== log.season || duplicate.phase !== log.phase
      || duplicate.date !== log.date || duplicate.result !== log.result || duplicate.stats.minutes !== minutes
      || validStat(duplicate, market) !== value)) continue;
    if (log.season !== season || log.phase !== phase || !/^[WL]\b/.test(log.result ?? '')
      || !Number.isFinite(Date.parse(log.date)) || Date.parse(log.date) + 6 * 3600000 >= cutoff
      || !Number.isFinite(minutes) || minutes < 5 || value == null) continue;
    observations.push({ log, value, minutes });
  }
  return observations.sort((first, second) => Date.parse(second.log.date) - Date.parse(first.log.date)
    || first.log.gameId.localeCompare(second.log.gameId));
}

function recencyWeights(observations: Observation[], decay: number): number[] {
  const raw = observations.map((_, index) => Math.exp(-index / decay));
  const total = raw.reduce((sum, weight) => sum + weight, 0);
  return raw.map(weight => weight / total);
}

function mean(observations: Observation[]): number | null {
  return observations.length ? observations.reduce((sum, observation) => sum + observation.value, 0) / observations.length : null;
}

export function buildNBASeasonalResearch(input: NBASeasonalResearchInput): NBASeasonalResearchEvidence {
  const blockedReasons: string[] = [];
  const limitations = [
    'Research only: unvalidated expectation and heuristic stat uncertainty, not calibrated probabilities or an official tier.',
    'Caller-supplied observations are attributed to ESPN but their source is not independently verified here.',
    'Logs have no player/team identity: roster continuity cannot be derived or verified from them.',
    'Context timestamps and references are caller-supplied: timestamp freshness is checked, but source accuracy cannot be independently verified.',
  ];
  const cutoff = Date.parse(input.targetTipoff);
  if (!Number.isFinite(cutoff) || !Number.isInteger(input.targetSeason) || input.targetSeason < 1947
    || !['REGULAR', 'PLAY_IN', 'POSTSEASON'].includes(input.targetPhase)
    || !Number.isInteger(input.playerId) || input.playerId <= 0 || !input.playerName.trim()
    || !Number.isInteger(input.currentTeamId) || input.currentTeamId <= 0) blockedReasons.push('INVALID_TARGET');
  const rosterChange = input.rosterChange ?? 'UNKNOWN';
  const coachingChange = input.coachingChange ?? 'UNKNOWN';
  const injuryStatus = normalizeStatus(input.injuryStatus);
  const roleStatus = normalizeStatus(input.roleStatus);
  const roleEvidence = suppliedEvidence(input.roleEvidence);
  const opponentEvidence = suppliedEvidence(input.opponentEvidence);
  const stableRole = roleStatus === 'STABLE' && roleEvidence.length > 0;
  const stableContinuity = stableRole && rosterChange === 'UNCHANGED' && coachingChange === 'UNCHANGED';
  const contextTimestamp = Date.parse(input.contextAsOf ?? '');
  const now = Date.now();
  const contextFresh = Number.isFinite(contextTimestamp) && Number.isFinite(cutoff)
    && contextTimestamp <= now && now <= cutoff && now - contextTimestamp <= NBA_SEASONAL_CONTEXT_MAX_AGE_MS;
  const available = ['AVAILABLE', 'ACTIVE', 'HEALTHY'].includes(injuryStatus);
  const changed = rosterChange === 'CHANGED' || coachingChange === 'CHANGED' || roleStatus === 'CHANGED';
  const knownInjury = ['AVAILABLE', 'ACTIVE', 'HEALTHY', 'PROBABLE', 'QUESTIONABLE'].includes(injuryStatus);
  if (['OUT', 'DOUBTFUL', 'MINUTES_RESTRICTED'].includes(injuryStatus)
    || roleStatus === 'MINUTES_RESTRICTED') blockedReasons.push('INJURY_OR_MINUTES_RESTRICTION');
  if (!knownInjury) limitations.push('Injury availability is unknown or unrecognized.');
  if (!stableRole) limitations.push('Current role/minutes continuity is not explicitly supported as stable.');
  if (rosterChange === 'UNKNOWN') limitations.push('Roster continuity is unknown; no team history is inferred.');
  if (coachingChange === 'UNKNOWN') limitations.push('Coaching continuity is unknown.');
  if (changed) limitations.push('Changed roster, coach or role reduces baseline influence and requires at least three current-phase games.');
  if (!opponentEvidence.length) limitations.push('No supplied current opponent evidence; matchup context is uncertain.');
  if (injuryStatus === 'QUESTIONABLE') limitations.push('Questionable availability inflates uncertainty and discounts baseline influence.');

  const allLogs = [...input.logs, ...input.priorLogs];
  const current = selectObservations(allLogs, input.targetSeason, input.targetPhase, input.market, cutoff);
  const early = current.length < 10;
  const priorSeason = early ? input.targetPhase === 'REGULAR' ? input.targetSeason - 1 : input.targetSeason : null;
  const priorPhase = early ? 'REGULAR' as const : null;
  const prior = priorSeason != null && priorPhase
    ? selectObservations(allLogs, priorSeason, priorPhase, input.market, cutoff).slice(0, 40) : [];
  if (early) {
    limitations.push(input.targetPhase === 'REGULAR'
      ? 'Early-season history uses only the previous regular season as a discounted supporting baseline.'
      : 'Same-season regular history is an explicit discounted baseline, not pooled playoff/play-in history. Prior years are excluded.');
    if (prior.length < 20) blockedReasons.push('INSUFFICIENT_BASELINE_GAMES');
  }
  if (changed && current.length < 3) blockedReasons.push('INSUFFICIENT_CURRENT_GAMES_AFTER_CHANGE');
  const explicitMinutes = input.expectedMinutes != null;
  const validMinutes = explicitMinutes && Number.isFinite(input.expectedMinutes) && input.expectedMinutes! >= 5
    && input.expectedMinutes! <= 60;
  if (explicitMinutes && !validMinutes) blockedReasons.push('INVALID_EXPECTED_MINUTES');
  if (!current.length && !(stableContinuity && validMinutes && available && opponentEvidence.length && contextFresh)) {
    blockedReasons.push('ZERO_CURRENT_REQUIRES_EXPLICIT_STABLE_FRESH_CONTEXT');
  }
  if (!current.length) limitations.push('No target-season/phase observations; supplied context is not independently verified and baseline-only research is highly uncertain.');

  const currentRecency = recencyWeights(current, 5);
  const priorRecency = recencyWeights(prior, 20);
  let currentWeight = current.length ? prior.length ? Math.max(0.15, current.length / (current.length + 8)) : 1 : 0;
  let priorWeight = prior.length ? 1 - currentWeight : 0;
  const continuityDiscount = changed ? 0.35 : stableContinuity ? 1 : 0.65;
  const injuryDiscount = injuryStatus === 'QUESTIONABLE' ? 0.7 : knownInjury ? 1 : 0.8;
  if (current.length && prior.length) {
    priorWeight *= continuityDiscount * injuryDiscount * (input.targetPhase === 'REGULAR' ? 1 : 0.5);
    const mass = currentWeight + priorWeight;
    currentWeight /= mass;
    priorWeight /= mass;
  }
  const currentWeights = currentRecency.map(weight => weight * currentWeight);
  const priorWeights = priorRecency.map(weight => weight * priorWeight);
  const combined = [...current, ...prior];
  const weights = [...currentWeights, ...priorWeights];
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  const squaredWeightSum = weights.reduce((sum, weight) => sum + weight * weight, 0);
  const effectiveSampleSize = squaredWeightSum > 0 ? weightSum * weightSum / squaredWeightSum : 0;
  const weightedStatSum = combined.reduce((sum, observation, index) => sum + weights[index] * observation.value, 0);
  const weightedMinutesSum = combined.reduce((sum, observation, index) => sum + weights[index] * observation.minutes, 0);
  const weightedPerMinuteRate = weightedMinutesSum > 0 ? weightedStatSum / weightedMinutesSum : null;
  const recentMinutes = current.reduce((sum, observation, index) => sum + currentRecency[index] * observation.minutes, 0);
  const baselineMinutes = prior.reduce((sum, observation, index) => sum + priorRecency[index] * observation.minutes, 0);
  const estimatedMinutes = validMinutes ? input.expectedMinutes! : explicitMinutes ? null
    : current.length ? recentMinutes : stableContinuity && prior.length ? baselineMinutes : null;
  if (estimatedMinutes == null) blockedReasons.push('EXPECTED_MINUTES_UNAVAILABLE');
  if (effectiveSampleSize < 3) blockedReasons.push('INSUFFICIENT_EFFECTIVE_SAMPLE');
  const eligibleForResearch = blockedReasons.length === 0;
  const projected = weightedPerMinuteRate != null && estimatedMinutes != null ? weightedPerMinuteRate * estimatedMinutes : null;
  const variance = projected != null && estimatedMinutes != null ? combined.reduce((sum, observation, index) =>
    sum + weights[index] * (observation.value / observation.minutes * estimatedMinutes - projected) ** 2, 0) : 0;
  const inflation = 1 + (early ? 0.35 : 0) + (!current.length ? 0.75 : 0) + (changed ? 0.5 : 0)
    + (!stableRole ? 0.25 : 0) + (rosterChange === 'UNKNOWN' ? 0.2 : 0)
    + (coachingChange === 'UNKNOWN' ? 0.2 : 0) + (!opponentEvidence.length ? 0.2 : 0)
    + (injuryStatus === 'QUESTIONABLE' ? 0.5 : !knownInjury ? 0.25 : 0)
    + (input.targetPhase !== 'REGULAR' && early ? 0.35 : 0);
  const records: NBASeasonalResearchEvidence['provenance']['records'] = [];
  for (const cohort of [
    { name: 'CURRENT' as const, season: input.targetSeason, phase: input.targetPhase, observations: current, weights: currentWeights },
    { name: 'PRIOR_BASELINE' as const, season: priorSeason, phase: priorPhase, observations: prior, weights: priorWeights },
  ]) {
    if (!cohort.observations.length || cohort.season == null || cohort.phase == null) continue;
    records.push({ cohort: cohort.name, season: cohort.season, phase: cohort.phase, games: cohort.observations.length,
      statSum: cohort.observations.reduce((sum, observation) => sum + observation.value, 0),
      minutesSum: cohort.observations.reduce((sum, observation) => sum + observation.minutes, 0),
      observations: cohort.observations.map((observation, index) => ({ gameId: observation.log.gameId,
        date: observation.log.date, stat: observation.value, minutes: observation.minutes, weight: cohort.weights[index] })) });
  }
  return {
    version: NBA_SEASONAL_RESEARCH_VERSION, label: 'UNVALIDATED', publishable: false, trueProbability: null, evPercent: null,
    playerId: input.playerId, playerName: input.playerName, market: input.market,
    eligibleForResearch, eligibilityProof: { contextAsOf: input.contextAsOf ?? null, targetTipoff: input.targetTipoff,
      contextFresh, stableContinuity, available, roleEvidence, opponentEvidence },
    blockedReasons, limitations, currentSeason: input.targetSeason, currentPhase: input.targetPhase,
    currentGames: current.length, priorSeason, priorPhase, priorGames: prior.length, currentWeight, priorWeight,
    effectiveSampleSize, expectedMinutes: estimatedMinutes, expectedStat: eligibleForResearch ? projected : null,
    statUncertainty: eligibleForResearch && projected != null
      ? Math.sqrt(variance + projected + 1) * (1 + 1 / Math.sqrt(effectiveSampleSize)) * inflation : null,
    observedCurrentMean: mean(current), observedPriorMean: mean(prior), weightedStatSum, weightedMinutesSum, weightedPerMinuteRate,
    provenance: { source: 'ESPN historical observations', inputOrigin: 'CALLER_SUPPLIED', sourceVerified: false,
      cutoff: input.targetTipoff, completionBufferHours: 6, currentTeamId: input.currentTeamId,
      rosterChange, coachingChange, injuryStatus, roleStatus, roleEvidence, opponentEvidence,
      contextAsOf: input.contextAsOf ?? null, records },
  };
}