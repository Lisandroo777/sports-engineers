import type { NBAEvidence, NBAResearchContext } from '../context/types';

export function timingContextFixture(input: { playerId: number; teamId: number; gameId: string; asOf: string;
  season?: number; opponentTeamId?: number; sample?: number }): NBAResearchContext {
  const evidence = (id: string, value: NBAEvidence['value'], metric = id): NBAEvidence => ({ id,
    kind: 'FACT', state: 'AVAILABLE', metric, value, units: null, detail: `Synthetic timing test ${id}`,
    direction: 'NEUTRAL', directionBasis: null, markets: ['points'], reliability: 'HIGH', reliabilityReasons: [],
    sourceRefs: [{ id, provider: 'ESPN', url: `https://example.com/synthetic/${id}`, recordId: null,
      publishedAt: input.asOf, updatedAt: input.asOf, fetchedAt: input.asOf, freshness: 'FRESH' }],
    sample: null, missingReasons: [], dependencyIds: [], correlationGroup: id });
  const entries = [evidence('availability.current', 'AVAILABLE', 'reportedAvailability'), evidence('rotation.role', 'STARTER'),
    evidence('opponent.points', 24)];
  const view = { evidenceIds: entries.map(row => row.id), missing: [], correlationGroups: [], groupedEvidence: {} };
  return { schemaVersion: '1', sport: 'nba', playerId: input.playerId, teamId: input.teamId, gameId: input.gameId,
    seasonId: String(input.season ?? 2027), asOf: input.asOf, cutoff: input.asOf,
    sections: { availability: { status: 'AVAILABLE', state: 'AVAILABLE', evidenceIds: ['availability.current'] },
      rotation: { currentStarter: 'UNKNOWN', restriction: 'UNKNOWN', recentRole: 'STARTER', playedGames: input.sample ?? 12,
        dnpGames: 0, missingGames: 0, evidenceIds: ['rotation.role'] }, injuryNetwork: { edges: [], evidenceIds: [] },
      schedule: { homeAway: 'HOME', evidenceIds: [] }, opponent: { opponentTeamId: input.opponentTeamId ?? 20, evidenceIds: ['opponent.points'] },
      season: { phase: 'REGULAR', round: null, progress: 'EARLY', evidenceIds: [] }, news: { evidenceIds: [] } },
    evidence: entries, marketViews: { points: view, rebounds: view, assists: view, '3pm': view, pra: view,
      pr: view, pa: view, ra: view, steals: view, blocks: view, turnovers: view, minutes: view },
    coverage: { priorCompletedGames: input.sample ?? 12, playerTeamGames: input.sample ?? 12, opponentTeamGames: 12, missing: [] } };
}