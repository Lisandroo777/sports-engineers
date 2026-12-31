import type { ResearchSession, ResearchCandidateRecord } from '../ai/agent/session';
import { normalizeNBAPlayerName } from './players';
import { auditNBAHistoryCoverage } from './prediction/historyCoverage';
import { buildNBAResearchPresentation } from './prediction/gameLines/presentationBridge';
import { nbaResearchIdentityExclusions, hasSupportedProvisionalProbability, hasSupportedProvisionalValue } from './evidenceCandidates';
import { hasCurrentNBAResearchQuote } from './researchRankings';
import { isNBAPublicationEligible } from './publication';

export function auditSavedNBASession(session: ResearchSession, now = Date.now()) {
  if (session.sport !== 'nba' || !Number.isFinite(now)) throw new Error('NBA_SAVED_AUDIT_INVALID');
  const presentation = buildNBAResearchPresentation(session, session.queryIntent, [], now);
  const records = new Map(session.candidates.map(record => [record.candidateId, record]));
  const groups = new Map<string, { player: string; playerIds: Set<number>; gameId: string; markets: Set<string>;
    outcomes: number; identity: boolean; history: boolean; role: boolean; availability: boolean; matchup: boolean;
    freshQuote: boolean; replay: boolean; probability: boolean; value: boolean; publication: boolean; maximumUsableHistory: number;
    missing: Set<string> }>();
  const coverage = (record: ResearchCandidateRecord | undefined) => {
    if (!record?.nbaProjectionInput) return null;
    try { return auditNBAHistoryCoverage(record.nbaProjectionInput); } catch { return null; }
  };
  for (const pick of presentation.picks) {
    if (pick.subject.kind !== 'PLAYER_PROP') continue;
    const gameId = pick.matchup?.espnGameId ?? pick.subject.gameId;
    const key = `${gameId}:${normalizeNBAPlayerName(pick.subject.player.name)}`;
    if (!groups.has(key)) groups.set(key, { player: pick.subject.player.name, playerIds: new Set(), gameId,
      markets: new Set(), outcomes: 0, identity: false, history: false, role: false, availability: false, matchup: false,
      freshQuote: false, replay: false, probability: false, value: false, publication: false, maximumUsableHistory: 0, missing: new Set() });
    const group = groups.get(key)!;
    group.outcomes++;
    group.markets.add(pick.subject.market.key);
    if (pick.subject.player.id != null) group.playerIds.add(pick.subject.player.id);
    const identity = nbaResearchIdentityExclusions(pick, now).length === 0;
    group.identity ||= identity;
    const record = records.get(pick.candidateId);
    const input = record?.nbaProjectionInput;
    const history = coverage(record);
    group.maximumUsableHistory = Math.max(group.maximumUsableHistory, history?.availableSampleSize ?? 0);
    const historyPass = identity && !!input && input.targetGameId === gameId && input.playerId === pick.subject.player.id
      && history?.sufficient === true && history.usable.every(row => !!row.source);
    group.history ||= historyPass;
    const context = input?.researchContext;
    const contextTime = Date.parse(context?.asOf ?? '');
    const contextCurrent = Number.isFinite(contextTime) && contextTime <= now && now - contextTime <= 300000;
    const sourced = (ids: string[] | undefined) => contextCurrent && ids?.some(id => context?.evidence.some(entry =>
      entry.id === id && entry.state === 'AVAILABLE' && entry.sourceRefs.some(source => source.freshness === 'FRESH'
        && !!source.url && Number.isFinite(Date.parse(source.fetchedAt)) && Date.parse(source.fetchedAt) <= now
        && now - Date.parse(source.fetchedAt) <= 300000))) === true;
    const role = identity && context?.sections.rotation.recentRole != null && context.sections.rotation.recentRole !== 'UNKNOWN'
      && sourced(context.sections.rotation.evidenceIds);
    const matchup = identity && context?.sections.opponent.opponentTeamId != null && sourced(context.sections.opponent.evidenceIds);
    const availability = identity && ['AVAILABLE', 'REPORTED_AVAILABLE'].includes(pick.researchCandidate?.injuryStatus ?? '')
      && pick.researchEvidence.some(entry => /AVAILABILITY|INJURY/.test(entry.category) && entry.supportable === true
        && entry.observedAt != null && Number.isFinite(Date.parse(entry.observedAt)) && Date.parse(entry.observedAt) <= now
        && now - Date.parse(entry.observedAt) <= 300000);
    group.role ||= role;
    group.matchup ||= matchup;
    group.availability ||= availability;
    group.freshQuote ||= identity && hasCurrentNBAResearchQuote(pick, now);
    group.replay ||= identity && !!input && pick.provisionalModel?.provenance.originalInputReproduced === true;
    group.probability ||= hasSupportedProvisionalProbability(pick, now);
    group.value ||= hasSupportedProvisionalValue(pick, now);
    group.publication ||= isNBAPublicationEligible(pick.publicationEligibility);
    for (const reason of pick.provisionalModel?.probabilityBlockedReasons ?? []) group.missing.add(reason);
  }
  const players = [...groups.values()].map(group => ({ ...group, playerIds: [...group.playerIds], markets: [...group.markets],
    missing: [...group.missing], identity: group.identity && group.playerIds.size === 1 }));
  const stages = ['identity', 'history', 'role', 'availability', 'matchup', 'freshQuote', 'replay', 'probability', 'value', 'publication'] as const;
  return { date: session.date, evaluatedAt: new Date(now).toISOString(), sourceGeneratedAt: session.generatedAt,
    counts: { storedModeledCandidates: session.candidates.length, presentationOutcomes: presentation.picks.length,
      uniquePlayerGames: players.length, multipleAthleteIds: players.filter(player => player.playerIds.length > 1).length },
    stageCounts: Object.fromEntries(stages.map(stage => [stage, players.filter(player => player[stage]).length])),
    countMeaning: 'Each stage counts player/game groups with at least one supporting outcome; passes across different markets do not authorize any contract.',
    stagePolicy: 'Evidence must be verified at evaluatedAt. Missing or stale context is not a pass. Publication status is unchanged.',
    players, paidRequests: 0, storageWrites: 0 };
}