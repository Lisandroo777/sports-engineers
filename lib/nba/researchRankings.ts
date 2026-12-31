import type { PresentedPick } from './presentation/types';
import { nbaEvidenceCandidateExclusions, nbaEvidenceScoringBreakdown, nbaResearchIdentityExclusions, rankNBAEvidenceCandidates, type NBAEvidenceResearchSort } from './evidenceCandidates';
import { bestNBASportsbookSelections, isAllowedNBAAmericanOdds, isSupportedNBAResearchSubject } from './researchMarkets';
import { ELITE_THRESHOLDS } from '../ai/eliteResearchFilter';
import { NBA_SEASONAL_CONTEXT_MAX_AGE_MS, NBA_SEASONAL_RESEARCH_VERSION, type NBASeasonalResearchEvidence } from './seasonalResearch';

export type NBASeasonalRankingEvidence = NonNullable<NonNullable<PresentedPick['researchQuality']>['seasonal']> & {
  contextAsOf?: string | null;
  eligibilityProof?: NBASeasonalResearchEvidence['eligibilityProof'];
};

export const NBA_RESEARCH_QUOTE_MAX_AGE_MS = 5 * 60 * 1000;

export function hasCurrentNBAResearchQuote(pick: PresentedPick, now = Date.now()): boolean {
  const timestamp = Date.parse(pick.pricing.quoteTimestamp ?? '');
  const age = now - timestamp;
  return ['CURRENT', 'FRESH', 'LIVE'].includes(pick.pricing.quoteStatus ?? '')
    && Number.isFinite(timestamp) && age >= 0 && age <= NBA_RESEARCH_QUOTE_MAX_AGE_MS;
}

export function hasExpiredNBAResearchQuote(pick: PresentedPick): boolean {
  const timestamp = Date.parse(pick.pricing.quoteTimestamp ?? '');
  return Number.isFinite(timestamp) && Date.now() - timestamp > NBA_RESEARCH_QUOTE_MAX_AGE_MS;
}

function substantiveEvidence(pick: PresentedPick) {
  return [...new Map(pick.researchEvidence.filter(entry => entry.supportable === true
    && entry.stance === 'SUPPORTING' && entry.source?.trim() && entry.detail.trim()
    && !['VERIFIED_QUOTE', 'RISK', 'UNAVAILABLE'].includes(entry.category))
    .map(entry => [entry.category, entry])).values()];
}

export function researchRankingExclusions(pick: PresentedPick): string[] {
  return researchRankingExclusionsAt(pick, Date.now());
}

export function researchRankingExclusionsAt(pick: PresentedPick, now: number): string[] {
  if (pick.availabilityEvidence?.actionable === false) return [`Availability ${pick.availabilityEvidence.state} excludes actionable ranking`];
  if (pick.researchCandidate) return nbaEvidenceCandidateExclusions(pick, now);
  const reasons: string[] = nbaResearchIdentityExclusions(pick, now);
  if (!isAllowedNBAAmericanOdds(pick.pricing.americanOdds)) reasons.push('NBA price must be -600 or better');
  const score = pick.metrics.researchScore;
  if (score == null || !Number.isFinite(score) || score < 75 || score > 100) reasons.push('Research score must meet the shared WATCH band (75-100)');
  if (pick.scoreSource !== 'SHARED_RESEARCH_ANALYZER') reasons.push('Comparable shared research score provenance unavailable');
  if (!isSupportedNBAResearchSubject(pick.subject)) reasons.push('Unsupported research market');
  if (pick.season.certainty !== 'VERIFIED' || !['REGULAR', 'PLAY_IN', 'POSTSEASON'].includes(pick.season.phase ?? '')) reasons.push('Supported season phase is not verified');
  if (pick.pricing.state !== 'PRICED' || !pick.pricing.sportsbook?.trim()
    || pick.pricing.americanOdds == null || !Number.isInteger(pick.pricing.americanOdds)
    || Math.abs(pick.pricing.americanOdds) < 100) reasons.push('Usable sportsbook quote unavailable');
  if (!hasCurrentNBAResearchQuote(pick, now)) reasons.push('Quote timestamp missing, invalid, future or older than five minutes');
  const quality = pick.researchQuality;
  if (!quality) reasons.push('Structured research quality unavailable');
  else {
    const bounded = (value: number | null, minimum: number, maximum = 100) => value != null && Number.isFinite(value) && value >= minimum && value <= maximum;
    if (!bounded(quality.dataQuality, 70)) reasons.push('Data quality must be at least 70');
    const seasonal = quality.seasonal as NBASeasonalRankingEvidence | undefined;
    if (seasonal) {
      if (seasonal.version !== NBA_SEASONAL_RESEARCH_VERSION || !seasonal.eligibleForResearch || seasonal.blockedReasons.length)
        reasons.push('Seasonal module eligibility unavailable or blocked');
      const zeroCurrent = seasonal.currentGames === 0;
      const mature = seasonal.currentGames >= 10;
      if (!Number.isInteger(seasonal.currentGames) || seasonal.currentGames < 0
        || !Number.isInteger(seasonal.priorGames) || (mature ? seasonal.priorGames !== 0 : seasonal.priorGames < 20)
        || quality.historySampleSize !== seasonal.currentGames
        || quality.sampleSize !== seasonal.currentGames + seasonal.priorGames)
        reasons.push('Seasonal research requires at least 20 baseline games below ten current games, or current-only mature history');
      if (zeroCurrent) {
        const proof = seasonal.eligibilityProof;
        const contextTimestamp = Date.parse(proof?.contextAsOf ?? '');
        const targetTipoff = Date.parse(proof?.targetTipoff ?? '');
        if (!proof || !proof.contextFresh || !proof.stableContinuity || !proof.available
          || !proof.roleEvidence?.some(reference => reference.trim()) || !proof.opponentEvidence?.some(reference => reference.trim())
          || !Number.isFinite(contextTimestamp) || !Number.isFinite(targetTipoff)
          || contextTimestamp > now || now > targetTipoff || now - contextTimestamp > NBA_SEASONAL_CONTEXT_MAX_AGE_MS
          || (seasonal.contextAsOf != null && seasonal.contextAsOf !== proof.contextAsOf)
          || seasonal.continuity.roleStatus !== 'STABLE' || seasonal.continuity.rosterChange !== 'UNCHANGED'
          || seasonal.continuity.coachingChange !== 'UNCHANGED'
          || !['AVAILABLE', 'ACTIVE', 'HEALTHY'].includes(seasonal.continuity.injuryStatus))
          reasons.push('Zero-current seasonal research requires explicit stable available context verified within six hours before tipoff');
      }
      if (!bounded(seasonal.effectiveSampleSize, 3, Infinity) || !bounded(seasonal.weightedEffectiveSampleSize, 3, Infinity)
        || Math.abs(seasonal.effectiveSampleSize - seasonal.weightedEffectiveSampleSize) > 1e-6)
        reasons.push('Seasonal weighted effective sample must be verified and at least 3');
      if (!bounded(seasonal.currentWeight, 0, 1) || !bounded(seasonal.priorWeight, 0, 1)
        || (zeroCurrent ? seasonal.currentWeight !== 0 || seasonal.priorWeight !== 1
          : mature ? seasonal.currentWeight !== 1 || seasonal.priorWeight !== 0
            : seasonal.currentWeight <= 0 || seasonal.priorWeight <= 0)
        || Math.abs(seasonal.currentWeight + seasonal.priorWeight - 1) > 1e-6
        || !bounded(seasonal.expectedMinutes, 5, 60) || !bounded(seasonal.expectedStat, 0, Infinity)
        || !bounded(seasonal.statUncertainty, 0, Infinity) || quality.uncertainty !== seasonal.statUncertainty)
        reasons.push('Seasonal weighting or projection unavailable');
      if ((['CHANGED'].includes(seasonal.continuity.rosterChange) || seasonal.continuity.coachingChange === 'CHANGED'
        || seasonal.continuity.roleStatus === 'CHANGED') && seasonal.currentGames < 3)
        reasons.push('Changed continuity requires at least three current games');
      if (pick.disposition !== 'RESEARCH_ONLY' || pick.publicationEligibility?.publishable === true)
        reasons.push('Seasonal research cannot authorize betting publication');
      reasons.push(...seasonal.blockedReasons);
    } else {
      if (!bounded(quality.sampleSize, ELITE_THRESHOLDS.minSampleSize, Infinity) || !Number.isInteger(quality.sampleSize)) reasons.push('Research sample must contain at least 10 games');
      if (!bounded(quality.historySampleSize, ELITE_THRESHOLDS.minSampleSize, Infinity) || !Number.isInteger(quality.historySampleSize)) reasons.push('Actual historical sample must contain at least 10 games');
    }
    if (!bounded(quality.independentSignals, 3, Infinity) || !Number.isInteger(quality.independentSignals)) reasons.push('At least three independent research signals required');
    if (!bounded(quality.evidenceCoverage, 50)) reasons.push('Supportable evidence coverage must be at least 50');
    if (!bounded(quality.trapRisk, 0)) reasons.push('Finite trap risk required');
    if (!bounded(quality.uncertainty, 0, Infinity)) reasons.push('Finite nonnegative projection uncertainty required');
    if (['OUT', 'DOUBTFUL', 'MINUTES_RESTRICTED'].includes(quality.injuryStatus ?? '')
      || quality.roleStatus === 'MINUTES_RESTRICTED') reasons.push('Player availability or minutes restriction blocks active research');
  }
  if (substantiveEvidence(pick).length < 3) reasons.push('At least three distinct substantive supporting evidence categories required');
  return reasons;
}

export interface NBAResearchRanking {
  pick: PresentedPick;
  score: number;
  supportingEvidence: number;
  counterEvidence: number;
  limitations: string[];
}

export function filterNBAResearchStraights(rows: readonly NBAResearchRanking[]): NBAResearchRanking[] {
  const seen = new Set<string>();
  return rows.filter(({ pick }) => {
    const subject = pick.subject;
    const odds = pick.pricing.americanOdds;
    if (subject.kind !== 'PLAYER_PROP' || subject.player.id == null || !Number.isSafeInteger(subject.player.id)
      || subject.player.id < 1 || odds == null || !isAllowedNBAAmericanOdds(odds) || odds < -180) return false;
    const key = JSON.stringify([subject.gameId, subject.player.id, subject.market.key]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function summarizeNBAResearchRankings(rows: readonly NBAResearchRanking[], now = Date.now()) {
  return rows.map((row, index) => ({
    candidateId: row.pick.candidateId, rank: index + 1, researchScore: row.score,
    scoreKind: row.pick.researchCandidate ? 'EVIDENCE_COMPLETENESS' as const : 'LEGACY_RESEARCH_SCORE' as const,
    scoringBreakdown: row.pick.researchCandidate ? nbaEvidenceScoringBreakdown(row.pick, now) : null,
    label: row.pick.researchQuality?.seasonal && row.pick.researchQuality.seasonal.currentGames < 10
      ? 'UNVALIDATED EARLY-SEASON RESEARCH' as const : 'UNVALIDATED RESEARCH' as const, supportingEvidence: row.supportingEvidence,
    counterEvidence: row.counterEvidence, limitations: row.limitations,
  }));
}

export function nbaResearchRankingSummary(picks: readonly PresentedPick[], now = Date.now(), sort: NBAEvidenceResearchSort = 'BEST') {
  return summarizeNBAResearchRankings(rankNBAResearchCandidates(picks, now, sort), now);
}

export function rankNBAResearchCandidates(picks: readonly PresentedPick[], now = Date.now(), sort: NBAEvidenceResearchSort = 'BEST'): NBAResearchRanking[] {
  const seen = new Set<string>();
  const evidenceRows = rankNBAEvidenceCandidates(picks.filter(pick => pick.researchCandidate && pick.availabilityEvidence?.actionable !== false), now, sort);
  for (const row of evidenceRows) seen.add(row.pick.candidateId);
  const legacyRows = (sort === 'BEST' ? picks.filter(pick => !pick.researchCandidate) : []).flatMap(pick => {
    const score = pick.metrics.researchScore;
    if (seen.has(pick.candidateId) || score == null || researchRankingExclusionsAt(pick, now).length) return [];
    seen.add(pick.candidateId);
    return [{ pick, score,
      supportingEvidence: substantiveEvidence(pick).length,
      counterEvidence: pick.researchEvidence.filter(entry => entry.stance === 'COUNTER').length,
      limitations: [...new Set([...pick.missing, ...(pick.researchQuality?.reasons ?? []), ...(pick.researchQuality?.seasonal?.limitations ?? []), ...(pick.tierDecision?.tierRequirementsFailed ?? []),
        ...(pick.publicationEligibility?.reason ? [pick.publicationEligibility.reason] : [])])],
    }];
  }).sort((first, second) => second.score - first.score
    || second.supportingEvidence - first.supportingEvidence
    || first.counterEvidence - second.counterEvidence
    || first.pick.candidateId.localeCompare(second.pick.candidateId));
  return bestNBASportsbookSelections([...evidenceRows, ...legacyRows], row => ({
    subject: row.pick.subject, odds: row.pick.pricing.americanOdds, book: row.pick.pricing.sportsbook,
    status: row.pick.pricing.quoteStatus,
  }));
}