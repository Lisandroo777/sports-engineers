import type { PresentedPick } from './presentation/types';
import { bestNBASportsbookSelections, isAllowedNBAAmericanOdds, isSupportedNBAResearchSubject } from './researchMarkets';
import { percentileFactorScores } from './rankingPercentiles';
import { nbaExpectedValuePercent } from './prediction/pricing';

export const NBA_EVIDENCE_QUOTE_MAX_AGE_MS = 5 * 60 * 1000;
export const NBA_EVIDENCE_SCORE_WEIGHTS = { quote: 30, identity: 30, history: 20, context: 10, availability: 10 } as const;
export type NBAEvidenceResearchSort = 'BEST' | 'MOST_LIKELY' | 'BEST_VALUE';

export function nbaResearchIdentityExclusions(pick: PresentedPick, now = Date.now()): string[] {
  if (pick.researchCandidate?.identityStatus === 'CONFLICTED') return ['Player or event identity conflicts with source evidence'];
  if (pick.researchCandidate?.identityStatus === 'UNRESOLVED') return ['Verified player/team/event identity proof unavailable'];
  const matchup = pick.matchup;
  if (pick.subject.kind === 'GAME_LINE') {
    const { home, away } = pick.subject;
    const observed = Date.parse(matchup?.source?.observedAt ?? '');
    const tipoff = Date.parse(matchup?.scheduledTipoffUTC ?? '');
    const candidateTipoff = Date.parse(pick.researchCandidate?.gameTime ?? '');
    if (pick.researchCandidate?.identityStatus === 'VERIFIED' && pick.subject.gameId
      && home.id != null && away.id != null && Number.isSafeInteger(home.id) && Number.isSafeInteger(away.id)
      && home.id > 0 && away.id > 0
      && home.id !== away.id && home.name.trim() && away.name.trim()
      && matchup?.status === 'VERIFIED' && matchup.espnGameId && matchup.providerEventId
      && [matchup.espnGameId, matchup.providerEventId].includes(pick.subject.gameId)
      && matchup.source?.url && /^[a-f0-9]{64}$/.test(matchup.source.sha256)
      && Number.isFinite(observed) && observed <= now && Number.isFinite(tipoff) && observed <= tipoff
      && tipoff === candidateTipoff && matchup.home?.id === home.id && matchup.home.name === home.name
      && matchup.away?.id === away.id && matchup.away.name === away.name
      && pick.researchCandidate.team === home.name && pick.researchCandidate.opponent === away.name) {
      // The matchup currently binds a caller-supplied event, not authenticated receipt bytes.
      return ['Authenticated provider event receipt proof unavailable'];
    }
    return ['Verified team/event identity proof unavailable'];
  }
  const subject = pick.subject;
  const observed = Date.parse(matchup?.source?.observedAt ?? '');
  if (subject.player.id == null || !subject.gameId || matchup?.status !== 'VERIFIED'
    || !matchup.source?.url || !/^[a-f0-9]{64}$/.test(matchup.source.sha256)
    || !Number.isFinite(observed) || observed > now
    || !matchup.home || !matchup.away || matchup.home.id === matchup.away.id
    || ![matchup.espnGameId, matchup.providerEventId].includes(subject.gameId)) {
    return ['Verified player/team/event identity proof unavailable'];
  }
  const home = matchup.playerTeamId === matchup.home.id;
  const team = home ? matchup.home : matchup.away;
  const opponent = home ? matchup.away : matchup.home;
  if (matchup.playerTeamId !== team.id || matchup.opponentTeamId !== opponent.id
    || matchup.homeAway !== (home ? 'HOME' : 'AWAY') || subject.player.team !== team.name
    || pick.researchCandidate && (pick.researchCandidate.team !== team.name
      || pick.researchCandidate.opponent !== opponent.name || pick.researchCandidate.gameTime !== matchup.scheduledTipoffUTC)) {
    return ['Player or event identity conflicts with source evidence'];
  }
  return [];
}

export function nbaEvidenceCandidateExclusions(pick: PresentedPick, now = Date.now()): string[] {
  const reasons = nbaResearchIdentityExclusions(pick, now);
  if (!isAllowedNBAAmericanOdds(pick.pricing.americanOdds)) reasons.push('NBA price must be -600 or better');
  const candidate = pick.researchCandidate;
  if (!candidate) reasons.push('Structured research candidate evidence unavailable');
  const timestamp = Date.parse(pick.pricing.quoteTimestamp ?? '');
  if (pick.pricing.state !== 'PRICED' || !pick.pricing.sportsbook?.trim()
    || !Number.isInteger(pick.pricing.americanOdds) || Math.abs(pick.pricing.americanOdds ?? 0) < 100
    || !['CURRENT', 'FRESH', 'LIVE'].includes(pick.pricing.quoteStatus ?? '')
    || !Number.isFinite(timestamp) || timestamp > now || now - timestamp > NBA_EVIDENCE_QUOTE_MAX_AGE_MS) {
    reasons.push('Current exact sportsbook quote within five minutes required');
  }
  const tipoff = Date.parse(candidate?.gameTime ?? '');
  if (!Number.isFinite(tipoff) || tipoff <= now) reasons.push('Verified future pregame time required');
  if (pick.season.certainty !== 'VERIFIED' || !['REGULAR', 'PLAY_IN', 'POSTSEASON'].includes(pick.season.phase ?? '')) {
    reasons.push('Supported season phase is not verified');
  }
  if (!isSupportedNBAResearchSubject(pick.subject)) reasons.push('Unsupported research market');
  const moneyline = pick.subject.kind === 'GAME_LINE' && pick.subject.market.type === 'MONEYLINE';
  if (!moneyline && (pick.subject.market.line == null || !Number.isFinite(pick.subject.market.line))) reasons.push('Exact market line unavailable');
  if ([candidate?.injuryStatus, pick.researchQuality?.injuryStatus, pick.researchQuality?.roleStatus]
    .some(status => ['OUT', 'DOUBTFUL', 'MINUTES_RESTRICTED', 'RESTRICTED'].includes(status ?? ''))) {
    reasons.push('Availability or minutes restriction excludes active research candidate');
  }
  return [...new Set(reasons)];
}

export function nbaEvidenceScoringBreakdown(pick: PresentedPick, now = Date.now()) {
  const candidate = pick.researchCandidate;
  const stamp = Date.parse(pick.pricing.quoteTimestamp ?? '');
  const descriptive = (details: readonly string[] | undefined) => details?.some(detail => detail.trim()
    && !/unavailable|unverified|\bunknown\b|\bn=0\b|no .*observations/i.test(detail)) === true;
  return {
    quote: pick.pricing.state === 'PRICED' && Number.isFinite(stamp) && stamp <= now
      && now - stamp <= NBA_EVIDENCE_QUOTE_MAX_AGE_MS ? NBA_EVIDENCE_SCORE_WEIGHTS.quote : 0,
    identity: nbaResearchIdentityExclusions(pick, now).length === 0 ? NBA_EVIDENCE_SCORE_WEIGHTS.identity : 0,
    history: descriptive(candidate?.history) ? NBA_EVIDENCE_SCORE_WEIGHTS.history : 0,
    context: descriptive(candidate?.matchup) ? NBA_EVIDENCE_SCORE_WEIGHTS.context : 0,
    availability: ['AVAILABLE', 'REPORTED_AVAILABLE'].includes(candidate?.injuryStatus ?? '') ? NBA_EVIDENCE_SCORE_WEIGHTS.availability : 0,
  };
}

export interface NBAEvidenceCandidateRanking {
  pick: PresentedPick;
  score: number;
  supportingEvidence: number;
  counterEvidence: number;
  limitations: string[];
}

export function hasSupportedProvisionalProbability(pick: PresentedPick, now = Date.now()): boolean {
  const model = pick.provisionalModel;
  const probabilities = model?.probabilities;
  const quoteTimestamp = Date.parse(pick.pricing.quoteTimestamp ?? '');
  const quoteCurrent = pick.pricing.state === 'PRICED' && ['CURRENT', 'FRESH', 'LIVE'].includes(pick.pricing.quoteStatus ?? '')
    && Number.isFinite(quoteTimestamp) && quoteTimestamp <= now && now - quoteTimestamp <= NBA_EVIDENCE_QUOTE_MAX_AGE_MS;
  return quoteCurrent && nbaEvidenceCandidateExclusions(pick, now).length === 0
    && pick.subject.kind === 'PLAYER_PROP'
    && !!model && model.probability != null && Number.isFinite(model.probability)
    && model.probability >= 0 && model.probability <= 1 && model.probabilityBlockedReasons.length === 0
    && !!probabilities && [probabilities.over, probabilities.under, probabilities.push]
      .every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    && Math.abs(probabilities.over + probabilities.under + probabilities.push - 1) <= 1e-8
    && Math.abs(model.probability - probabilities[pick.subject.market.side]) <= 1e-8
    && model.provenance.originalInputReproduced && model.provenance.availableSampleSize >= 8
    && model.provenance.playerId === pick.subject.player.id
    && model.provenance.gameId === pick.subject.gameId
    && model.provenance.market === pick.subject.market.key
    && model.provenance.line === pick.subject.market.line
    && model.provenance.direction === pick.subject.market.side
    && model.provenance.sportsbook === pick.pricing.sportsbook
    && model.provenance.americanOdds === pick.pricing.americanOdds
    && model.provenance.quoteTimestamp === pick.pricing.quoteTimestamp;
}

export function hasSupportedProvisionalValue(pick: PresentedPick, now = Date.now()): boolean {
  if (!hasSupportedProvisionalProbability(pick, now) || pick.subject.kind !== 'PLAYER_PROP') return false;
  const model = pick.provisionalModel!;
  const noVig = model.noVigMarketProbability;
  if (model.evPercent == null || !Number.isFinite(model.evPercent) || noVig == null || !Number.isFinite(noVig)
    || noVig <= 0 || noVig >= 1 || !model.probabilities || pick.pricing.americanOdds == null) return false;
  const expected = nbaExpectedValuePercent({ outcomes: model.probabilities, direction: pick.subject.market.side,
    americanOdds: pick.pricing.americanOdds });
  return expected != null && Math.abs(model.evPercent - expected) <= 1e-8;
}

function comparableModelSupport(pick: PresentedPick): number {
  const score = pick.metrics.researchScore;
  return pick.scoreSource === 'SHARED_RESEARCH_ANALYZER' && score != null && Number.isFinite(score)
    && score >= 0 && score <= 100 ? score : -Infinity;
}

function comparableRisk(pick: PresentedPick): number {
  const risk = pick.researchQuality?.trapRisk;
  return risk != null && Number.isFinite(risk) && risk >= 0 && risk <= 100 ? risk : Infinity;
}

export function rankNBAEvidenceCandidates(picks: readonly PresentedPick[], now = Date.now(), sort: NBAEvidenceResearchSort = 'BEST'): NBAEvidenceCandidateRanking[] {
  const seen = new Set<string>();
  const eligible = picks.flatMap(pick => {
    if (seen.has(pick.candidateId) || nbaEvidenceCandidateExclusions(pick, now).length) return [];
    seen.add(pick.candidateId);
    const candidate = pick.researchCandidate!;
    const breakdown = nbaEvidenceScoringBreakdown(pick, now);
    return [{ pick, score: Object.values(breakdown).reduce((total, value) => total + value, 0),
      supportingEvidence: new Set(pick.researchEvidence.filter(entry => entry.supportable === true
        && entry.stance === 'SUPPORTING' && entry.source?.trim() && entry.detail.trim()
        && !['PROJECTION', 'VERIFIED_QUOTE', 'RISK', 'UNAVAILABLE'].includes(entry.category)).map(entry => entry.category)).size,
      counterEvidence: pick.researchEvidence.filter(entry => entry.stance === 'COUNTER').length,
      limitations: [...new Set([...candidate.missing, ...pick.missing,
        ...(breakdown.history ? [] : ['Descriptive historical observations unavailable']),
        ...(breakdown.context ? [] : ['Descriptive matchup context unavailable']),
        ...(breakdown.availability ? [] : [`Player availability unverified: ${candidate.injuryStatus}`]),
        'Evidence completeness score is not a win probability or betting recommendation',
        ...(pick.publicationEligibility?.reason ? [pick.publicationEligibility.reason] : [])])],
    }];
  }).filter(row => sort === 'BEST' || (sort === 'MOST_LIKELY'
    ? hasSupportedProvisionalProbability(row.pick, now) : hasSupportedProvisionalValue(row.pick, now)));
  const rows = bestNBASportsbookSelections(eligible, row => ({
    subject: row.pick.subject, odds: row.pick.pricing.americanOdds, book: row.pick.pricing.sportsbook,
    status: row.pick.pricing.quoteStatus,
  }));
  const scores = sort === 'BEST' ? percentileFactorScores(rows.map(row => {
    const model = row.pick.provisionalModel;
    const supported = hasSupportedProvisionalProbability(row.pick, now);
    const projection = model?.expectedStat;
    const uncertainty = model?.statUncertainty;
    return [supported ? model!.probability : null,
      hasSupportedProvisionalValue(row.pick, now) ? model!.evPercent : null,
      row.score,
      supported && projection != null && Number.isFinite(projection) && projection > 0
        && uncertainty != null && Number.isFinite(uncertainty) && uncertainty >= 0 ? -uncertainty / projection : null,
      nbaEvidenceScoringBreakdown(row.pick, now).context];
  }), true) : [];
  const overall = new Map(rows.map((row, index) => [row.pick.candidateId, scores[index] ?? 0]));
  return rows.sort((first, second) => {
      if (sort === 'MOST_LIKELY') return (second.pick.provisionalModel!.probability! - first.pick.provisionalModel!.probability!)
        || second.score - first.score || first.pick.candidateId.localeCompare(second.pick.candidateId);
      if (sort === 'BEST_VALUE') return (second.pick.provisionalModel!.evPercent! - first.pick.provisionalModel!.evPercent!)
        || second.score - first.score || first.pick.candidateId.localeCompare(second.pick.candidateId);
      return overall.get(second.pick.candidateId)! - overall.get(first.pick.candidateId)!
        || second.score - first.score
        || comparableModelSupport(second.pick) - comparableModelSupport(first.pick)
        || second.supportingEvidence - first.supportingEvidence
        || comparableRisk(first.pick) - comparableRisk(second.pick)
        || first.counterEvidence - second.counterEvidence
        || first.pick.candidateId.localeCompare(second.pick.candidateId);
    });
}