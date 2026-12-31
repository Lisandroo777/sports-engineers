import type { SourceReference } from '../context/types';
import type { NBAGameLogEntry } from '../types';

export type PlayerAvailabilityState = 'CONFIRMED_AVAILABLE' | 'NOT_LISTED_ON_SUBMITTED_REPORT' | 'PROBABLE'
  | 'QUESTIONABLE' | 'DOUBTFUL' | 'OUT' | 'TEAM_REPORT_NOT_SUBMITTED' | 'CONFLICTING_EVIDENCE' | 'UNKNOWN';
export type TeamSubmissionState = 'SUBMITTED' | 'NOT_SUBMITTED' | 'CONFLICTED' | 'UNKNOWN';
export type PlayerAvailability = {
  state: PlayerAvailabilityState; teamSubmission: TeamSubmissionState; researchEligible: boolean;
  actionable: boolean; participationConfirmed: boolean; uncertaintyPenalty: number; reasons: string[];
  sources: SourceReference[]; recentParticipationGameIds: string[];
};
export type AvailabilityFact = { status: 'AVAILABLE' | 'PROBABLE' | 'QUESTIONABLE' | 'DOUBTFUL' | 'OUT'; source: SourceReference;
  gameId: string; playerId: number; teamId: number; tipoff: string };

export function canResearchPlayerAvailability(availability: PlayerAvailability): boolean {
  return availability.researchEligible || ['UNKNOWN', 'TEAM_REPORT_NOT_SUBMITTED', 'NOT_LISTED_ON_SUBMITTED_REPORT'].includes(availability.state);
}

export function classifyPlayerAvailability(input: {
  teamSubmission: TeamSubmissionState; officialStatus?: AvailabilityFact['status'] | null;
  report: SourceReference | null; roster: SourceReference | null; rosterVerified: boolean;
  history: readonly NBAGameLogEntry[]; historySource: SourceReference | null;
  tipoff: string; now: number; corroboratingFacts?: AvailabilityFact[];
  gameId?: string; playerId?: number; teamId?: number;
}): PlayerAvailability {
  const sources = [input.report, input.roster, input.historySource].filter((source): source is SourceReference => source !== null);
  const recentParticipationGameIds = input.history.filter(log => Boolean(log.result) && Date.parse(log.date) < Math.min(input.now, Date.parse(input.tipoff))
    && input.now - Date.parse(log.date) <= 14 * 86400000 && (log.stats.minutes ?? 0) >= 5).slice(-3).map(log => log.gameId);
  const result = (state: PlayerAvailabilityState, researchEligible: boolean, actionable: boolean, uncertaintyPenalty: number,
    reason: string): PlayerAvailability => ({ state, teamSubmission: input.teamSubmission, researchEligible, actionable,
      participationConfirmed: state === 'CONFIRMED_AVAILABLE', uncertaintyPenalty, reasons: [reason], sources, recentParticipationGameIds });
  const fresh = (source: SourceReference | null, maximumAge: number) => {
    const fetched = Date.parse(source?.fetchedAt ?? '');
    const reported = Date.parse(source?.updatedAt ?? source?.publishedAt ?? '');
    return source !== null && /^[a-f0-9]{64}$/.test(source.recordId ?? '') && Number.isFinite(fetched) && Number.isFinite(reported)
      && reported <= fetched && fetched <= input.now && input.now - reported < maximumAge;
  };
  const facts = (input.corroboratingFacts ?? []).filter(fact => input.gameId && fact.gameId === input.gameId
    && fact.playerId === input.playerId && fact.teamId === input.teamId && Date.parse(fact.tipoff) === Date.parse(input.tipoff)
    && fresh(fact.source, 6 * 3600000));
  if (!Number.isFinite(input.now) || input.now >= Date.parse(input.tipoff)) {
    return result('UNKNOWN', false, false, 0.5, 'CURRENT_EXACT_GAME_REPORT_REQUIRED');
  }
  if (!fresh(input.report, 6 * 3600000)) {
    sources.push(...facts.map(fact => fact.source));
    const statuses = new Set(facts.map(fact => fact.status));
    if (statuses.size > 1) return result('CONFLICTING_EVIDENCE', false, false, 0.5, 'MATERIAL_AVAILABILITY_CONFLICT_UNRESOLVED');
    if (statuses.has('OUT')) return result('OUT', false, false, 1, 'EXPLICIT_MATERIAL_PARTICIPATION_RISK');
    if (statuses.has('DOUBTFUL')) return result('DOUBTFUL', false, false, 0.6, 'EXPLICIT_MATERIAL_PARTICIPATION_RISK');
    if (statuses.has('QUESTIONABLE')) return result('QUESTIONABLE', true, false, 0.3, 'EXPLICIT_QUESTIONABLE_NOT_ACTIONABLE');
    return result('UNKNOWN', false, false, 0.5, 'CURRENT_EXACT_GAME_REPORT_REQUIRED');
  }
  sources.push(...facts.map(fact => fact.source));
  if (input.teamSubmission === 'CONFLICTED' || facts.some(fact => fact.status !== input.officialStatus
    && (input.officialStatus != null || fact.status !== 'AVAILABLE'))) {
    return result('CONFLICTING_EVIDENCE', false, false, 0.5, 'MATERIAL_AVAILABILITY_CONFLICT_UNRESOLVED');
  }
  if (input.teamSubmission === 'NOT_SUBMITTED') return result('TEAM_REPORT_NOT_SUBMITTED', false, false, 0.5, 'TEAM_SUBMISSION_PENDING');
  if (input.teamSubmission !== 'SUBMITTED') return result('UNKNOWN', false, false, 0.5, 'TEAM_SUBMISSION_NOT_ESTABLISHED');
  if (!input.rosterVerified || !fresh(input.roster, 300000)) return result('UNKNOWN', false, false, 0.5, 'CURRENT_ROSTER_IDENTITY_REQUIRED');
  const status = input.officialStatus;
  if (status === 'OUT' || status === 'DOUBTFUL') return result(status, false, false, status === 'OUT' ? 1 : 0.6, 'EXPLICIT_MATERIAL_PARTICIPATION_RISK');
  if (status === 'QUESTIONABLE') return result('QUESTIONABLE', true, false, 0.3, 'EXPLICIT_QUESTIONABLE_NOT_ACTIONABLE');
  if (status === 'PROBABLE') return result('PROBABLE', true, true, 0.12, 'EXPLICIT_PROBABLE_WITH_UNCERTAINTY');
  if (status === 'AVAILABLE') return result('CONFIRMED_AVAILABLE', true, true, 0, 'EXPLICIT_OFFICIAL_AVAILABLE');
  if (facts.some(fact => fact.status === 'AVAILABLE')) return result('CONFIRMED_AVAILABLE', true, true, 0, 'EXPLICIT_CORROBORATING_CLEARANCE');
  if (!fresh(input.historySource, 300000) || !recentParticipationGameIds.length) {
    return result('NOT_LISTED_ON_SUBMITTED_REPORT', false, false, 0.35, 'NOT_LISTED_RECENT_PARTICIPATION_UNVERIFIED');
  }
  return result('NOT_LISTED_ON_SUBMITTED_REPORT', true, true, 0.2, 'NOT_LISTED_ROSTER_AND_RECENT_PARTICIPATION_CORROBORATED_NOT_CLEARANCE');
}

export function playerAvailabilityExpiry(input: Parameters<typeof classifyPlayerAvailability>[0] & {
  quoteExpiresAt: number; historyExpiresAt: number;
}) {
  const availability = classifyPlayerAvailability(input);
  if (!availability.actionable) return { status: 'UNAVAILABLE' as const, availability };
  const sourceDeadline = (source: SourceReference | null, maxAge: number) => {
    if (!source || !/^[a-f0-9]{64}$/.test(source.recordId ?? '')) return null;
    const fetched = Date.parse(source.fetchedAt);
    const reported = Date.parse(source.updatedAt ?? source.publishedAt ?? '');
    if (!Number.isFinite(fetched) || !Number.isFinite(reported) || reported > fetched || fetched > input.now
      || input.now >= reported + maxAge) return null;
    return reported + maxAge;
  };
  const report = sourceDeadline(input.report, 6 * 3600000);
  const roster = sourceDeadline(input.roster, 300000);
  const history = sourceDeadline(input.historySource, 300000);
  const tipoff = Date.parse(input.tipoff);
  if (!input.report || !input.roster || !input.historySource || report === null || roster === null || history === null
    || [tipoff, input.quoteExpiresAt, input.historyExpiresAt]
    .some(deadline => !Number.isSafeInteger(deadline) || deadline <= input.now)) {
    return { status: 'MISSING_OR_EXPIRED' as const, availability };
  }
  const matchingFacts = (input.corroboratingFacts ?? []).filter(fact => fact.gameId === input.gameId
    && fact.playerId === input.playerId && fact.teamId === input.teamId && Date.parse(fact.tipoff) === tipoff);
  const facts = matchingFacts.map(fact => sourceDeadline(fact.source, 6 * 3600000));
  if (facts.some(deadline => deadline === null)) return { status: 'MISSING_OR_EXPIRED' as const, availability };
  const participation = availability.state === 'NOT_LISTED_ON_SUBMITTED_REPORT'
    ? input.history.filter(log => availability.recentParticipationGameIds.includes(log.gameId))
      .map(log => Date.parse(log.date) + 14 * 86400000) : [];
  if (availability.state === 'NOT_LISTED_ON_SUBMITTED_REPORT'
    && (participation.length !== availability.recentParticipationGameIds.length || !participation.length
      || participation.some(deadline => !Number.isSafeInteger(deadline) || deadline <= input.now))) {
    return { status: 'MISSING_OR_EXPIRED' as const, availability };
  }
  const sourceBindings = { report: input.report.recordId, roster: input.roster.recordId, history: input.historySource.recordId,
    facts: matchingFacts.map(fact => ({ status: fact.status, hash: fact.source.recordId }))
      .sort((first, second) => `${first.status}:${first.hash}`.localeCompare(`${second.status}:${second.hash}`)) };
  return { status: 'BOUNDED' as const, availability, sourceBindings, expiresAt: Math.min(report, roster, history, tipoff,
    input.quoteExpiresAt, input.historyExpiresAt, ...facts.filter((deadline): deadline is number => deadline !== null),
    ...participation) };
}