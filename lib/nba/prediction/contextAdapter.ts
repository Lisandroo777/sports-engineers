import type { NBAResearchContext, AvailabilityStatus, SourceReference } from '../context/types';
import type { NBAGameLogEntry } from '../types';
import type { NBAIntelligenceSnapshot, IntelligenceEvidence, Verification, VerifiedClaim } from '../intelligence/types';
import type { NBAAnalyzableMarket } from '../market';
import type { NBAContextModelEvidence, NBAInjuryEvidence, NBASeasonPhase, NBAObservedGame } from './types';

export const NBA_AGENT2_ADAPTER_VERSION = 'NBA_AGENT2_CONTEXT_ADAPTER_V1' as const;

function currentPlayerClaim(record: VerifiedClaim, at: number, target: number): boolean {
  const { claim, document } = record;
  const times = [claim.statementAt ?? claim.reportedAt, claim.reportedAt, document.publishedAt,
    document.updatedAt ?? document.publishedAt, document.firstSeenAt, document.fetchedAt,
    claim.reviewedAt ?? document.fetchedAt].map(value => Date.parse(value ?? ''));
  return claim.qualifier === 'EXPLICIT' && document.issues.length === 0
    && claim.documentRevisionId === document.revisionId && claim.sourceId === document.sourceId
    && times.every(time => Number.isFinite(time) && time <= at)
    && at - times[0] <= 48 * 3600000
    && times[0] <= times[1] && times[1] <= times[5]
    && times[2] <= times[4] && times[4] <= times[5] && times[3] <= times[5]
    && Date.parse(claim.appliesFrom ?? '') <= target && target < Date.parse(claim.appliesUntil ?? '');
}

function injuryFromStatus(status: AvailabilityStatus): NBAInjuryEvidence {
  switch (status) {
    case 'OUT': return 'OUT';
    case 'DOUBTFUL': return 'DOUBTFUL';
    case 'QUESTIONABLE': return 'QUESTIONABLE';
    case 'PROBABLE': return 'PROBABLE';
    case 'AVAILABLE': return 'REPORTED_AVAILABLE';
    case 'NOT_REPORTED': return 'REPORT_MISSING';
    default: return 'UNKNOWN';
  }
}

export interface AdaptNBAAgent2ContextInput {
  researchContext: NBAResearchContext | null;
  intelligenceSnapshot?: NBAIntelligenceSnapshot | null;
  playerId: number;
  teamId: number;
  gameId: string;
  targetTipoff: string;
  targetSeason: number | null;
  targetPhase: NBASeasonPhase;
  market: NBAAnalyzableMarket;
}

export function adaptNBAAgent2Context(input: AdaptNBAAgent2ContextInput): NBAContextModelEvidence | null {
  const context = input.researchContext;
  if (!context) return null;
  const targetTime = Date.parse(input.targetTipoff);
  const targetPhase = seasonPhaseForAgent2(context.sections.season.phase, context.sections.season.round);
  const contextSeason = seasonNumberFromAgent2(context.seasonId);
  const asOfTime = Date.parse(context.asOf);
  const cutoffTime = Date.parse(context.cutoff);
  if (context.schemaVersion !== '1' || context.sport !== 'nba' || context.playerId !== input.playerId || context.teamId !== input.teamId
    || context.gameId !== input.gameId || !Number.isFinite(targetTime) || !Number.isFinite(asOfTime) || !Number.isFinite(cutoffTime)
    || asOfTime >= targetTime || cutoffTime > targetTime || targetPhase !== input.targetPhase || contextSeason !== input.targetSeason) {
    throw new Error('NBAResearchContext v1 identity, season phase, cutoff, or target validation failed.');
  }

  const marketIds = new Set(context.marketViews[input.market]?.evidenceIds ?? []);
  const contextEvidence = context.evidence.filter((entry) => marketIds.has(entry.id));
  const availabilityEvidence = context.evidence.find((entry) => entry.id === 'availability.current');
  const feedMissing = context.coverage.missing.some((reason) => /current injury feed unavailable/i.test(reason));
  const evidenceTime = Math.min(asOfTime, cutoffTime);
  const availability = context.sections.availability;
  const isCapturedRosterIdentity = (source: SourceReference) =>
    source.provider === 'ESPN' && /^[a-f0-9]{64}$/.test(source.recordId ?? '')
    && source.id === `espn-roster:${source.recordId}`
    && source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${input.teamId}/roster`
    && source.publishedAt === null && source.updatedAt === null;
  const supportedAvailability = availability.evidenceIds.includes('availability.current')
    && availability.state === 'AVAILABLE' && availabilityEvidence?.kind === 'FACT'
    && availabilityEvidence.state === 'AVAILABLE' && availabilityEvidence.metric === 'reportedAvailability'
    && availabilityEvidence.value === availability.status && availabilityEvidence.sourceRefs.length > 0
    && availabilityEvidence.sourceRefs.some(source => !isCapturedRosterIdentity(source))
    && availabilityEvidence.sourceRefs.every(source => {
      const observedAt = Date.parse(source.fetchedAt);
      const reportedAt = Date.parse(source.updatedAt ?? source.publishedAt
        ?? (isCapturedRosterIdentity(source) ? source.fetchedAt : ''));
      return source.id.length > 0 && source.url.length > 0 && source.freshness === 'FRESH'
        && Number.isFinite(observedAt) && Number.isFinite(reportedAt)
        && reportedAt <= observedAt && observedAt <= evidenceTime && evidenceTime - reportedAt <= 48 * 3600000
        && [source.publishedAt, source.updatedAt].every(value => value == null
          || Number.isFinite(Date.parse(value)) && Date.parse(value) <= observedAt);
    });
  let injury: NBAInjuryEvidence = feedMissing ? 'FEED_UNAVAILABLE'
    : supportedAvailability ? injuryFromStatus(availability.status)
      : availability.status === 'NOT_REPORTED' && availabilityEvidence ? 'REPORT_MISSING' : 'UNKNOWN';
  const intelligence = input.intelligenceSnapshot ?? null;
  let intelligenceEvidence: IntelligenceEvidence[] = [];
  let minutesRestricted = false;
  let snapshotId: string | null = null;
  const missing = [...context.coverage.missing];
  if (intelligence) {
    const intelligenceAsOf = Date.parse(intelligence.asOf);
    const intelligenceCutoff = Date.parse(intelligence.cutoff);
    if (intelligence.schemaVersion !== '1' || intelligence.sport !== 'nba' || intelligence.target.gameId !== input.gameId
      || ![intelligence.target.homeTeamId, intelligence.target.awayTeamId].includes(input.teamId)
      || Date.parse(intelligence.target.startsAt) !== targetTime
      || !Number.isFinite(intelligenceAsOf) || intelligenceAsOf >= targetTime
      || !Number.isFinite(intelligenceCutoff) || intelligenceCutoff > targetTime) throw new Error('NBAIntelligenceSnapshot v1 identity, cutoff, or target validation failed.');
    snapshotId = intelligence.snapshotId;
    const intelligenceIds = new Set(intelligence.marketViews[input.market]?.evidenceIds ?? []);
    intelligenceEvidence = intelligence.evidence.filter((entry) => intelligenceIds.has(entry.id));
    const playerClaims = intelligence.claims.filter(record => record.claim.gameId === input.gameId
      && record.claim.teamId === input.teamId && record.claim.playerIds.includes(input.playerId));
    const currentClaims = playerClaims.filter((record) => record.state === 'CURRENT'
      && ['OFFICIAL', 'ATTRIBUTED_REPORT', 'CORROBORATED'].includes(record.verification as Verification)
      && currentPlayerClaim(record, Math.min(evidenceTime, intelligenceAsOf, intelligenceCutoff), targetTime));
    const injuries = new Set<NBAInjuryEvidence>();
    if (supportedAvailability && !feedMissing) injuries.add(injury);
    for (const record of currentClaims) {
      if (record.claim.topic === 'MINUTES_RESTRICTION' && record.claim.value !== 'NO_RESTRICTION') minutesRestricted = true;
      if (record.claim.topic === 'INJURY') {
        const status = record.claim.value.trim().toUpperCase();
        injuries.add(injuryFromStatus(status as AvailabilityStatus));
      }
    }
    if (availability.state === 'CONFLICTED' || availabilityEvidence?.state === 'CONFLICTED'
      || playerClaims.some(record => record.claim.topic === 'INJURY'
        && (record.state === 'CONFLICTED' || record.verification === 'CONFLICTED'))) injury = 'UNKNOWN';
    else if (injuries.has('OUT')) injury = 'OUT';
    else if (injuries.size > 1) injury = 'UNKNOWN';
    else if (injuries.size === 1) injury = [...injuries][0];
    missing.push(...intelligence.coverage.missing);
  }
  return {
    contextSchemaVersion: '1', intelligenceSchemaVersion: intelligence ? '1' : null,
    adapterVersion: NBA_AGENT2_ADAPTER_VERSION, gameId: input.gameId, playerId: input.playerId,
    asOf: context.asOf, cutoff: context.cutoff, injury, minutesRestricted,
    contextEvidence, intelligenceSnapshotId: snapshotId, intelligenceEvidence,
    missing: [...new Set(missing)],
  };
}

export function seasonPhaseForAgent2(phase: string, round: string | null): NBASeasonPhase {
  if (phase === 'PRESEASON') return 'PRESEASON';
  if (phase === 'REGULAR') return 'REGULAR';
  if (phase === 'POSTSEASON') return round != null && /play.?in/i.test(round) ? 'PLAY_IN' : 'POSTSEASON';
  return 'UNKNOWN';
}

export function seasonNumberFromAgent2(seasonId: string | null): number | null {
  if (!seasonId) return null;
  const match = seasonId.match(/(?:^|\D)(\d{4})(?:\D|$)/);
  return match ? Number(match[1]) : null;
}

export function nbaObservedGamesFromLogs(logs: NBAGameLogEntry[]) {
  return logs.flatMap((log) => log.season != null && log.phase != null && log.phase !== 'UNKNOWN'
    ? [{ log, season: log.season, phase: log.phase, source: 'ESPN_PLAYER_GAMELOG' }]
    : []);
}

export function nbaObservedGamesFromAgent2Snapshot(snapshot: import('../context/types').NBAContextSnapshot, playerId: number, teamId: number) {
  const rows: NBAObservedGame[] = [];
  for (const game of snapshot.games) {
    const team = game.teams.find((entry) => entry.teamId === teamId);
    const player = team?.players.find((entry) => entry.playerId === playerId);
    if (!team || !player || player.didNotPlay !== false || !game.completedAt || !game.seasonId) continue;
    const stats = player.stats;
    const sourceStats = { minutes: stats.minutes, points: stats.points, totalRebounds: stats.rebounds, assists: stats.assists,
      steals: stats.steals, blocks: stats.blocks, turnovers: stats.turnovers,
      'threePointFieldGoalsMade-threePointFieldGoalsAttempted': stats.tpm, fieldGoalsAttempted: stats.fga,
      freeThrowsAttempted: stats.fta, threePointFieldGoalsAttempted: stats.tpa };
    const modelStats = Object.fromEntries(Object.entries(sourceStats).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])));
    const season = seasonNumberFromAgent2(game.seasonId);
    if (season == null) continue;
    const opponentName = team.teamId === game.homeTeamId ? String(game.awayTeamId) : String(game.homeTeamId);
    const playerWon = game.homeScore == null || game.awayScore == null ? null
      : team.teamId === game.homeTeamId ? game.homeScore > game.awayScore : game.awayScore > game.homeScore;
    rows.push({ season, phase: seasonPhaseForAgent2(game.phase, game.round), source: game.source.id,
      log: { gameId: game.gameId, date: game.startsAt, opponent: String(game.homeTeamId === teamId ? game.awayTeamId : game.homeTeamId),
        opponentAbbreviation: opponentName, homeAway: game.homeTeamId === teamId ? 'home' as const : 'away' as const,
        result: playerWon == null ? null : playerWon ? 'W' : 'L',
        stats: modelStats } });
  }
  return rows;
}
