import { nbaArchivedEvidenceAsOf, readNBAArchivedPublicEvidence, readNBAArchivedPublicCaptureReferences,
  readNBAPublicEvidence, readNBAPreparedGameStatuses, readNBAPreparedPublicCaptureReferences, type NBAArchivedPublicEvidence,
  type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { classifyPlayerAvailability, playerAvailabilityExpiry, type AvailabilityFact, type TeamSubmissionState } from './playerAvailability';
import { resolvePreparedFinderHistory } from './preparedFinderHistory';
import type { SourceReference } from '../context/types';

type AvailabilityInput = {
  playerId: number; teamId: number; gameId: string; now: number;
};

export function createPreparedPlayerAvailabilityResolver(token: NBAPreparedPublicEvidence, date: string) {
  const captures = readNBAPreparedPublicCaptureReferences(token, date);
  let statuses: ReturnType<typeof readNBAPreparedGameStatuses> | undefined;
  return createAvailabilityResolver(readNBAPublicEvidence(token, date), captures, undefined,
    gameId => (statuses ??= readNBAPreparedGameStatuses(token, date)).get(gameId) === 'SCHEDULED');
}

export function createArchivedPlayerAvailabilityResolver(token: NBAArchivedPublicEvidence, date: string) {
  const asOf = nbaArchivedEvidenceAsOf(token);
  return createAvailabilityResolver(readNBAArchivedPublicEvidence(token, date), readNBAArchivedPublicCaptureReferences(token, date), asOf);
}

function createAvailabilityResolver(prepared: ReturnType<typeof readNBAPublicEvidence>,
  captures: ReturnType<typeof readNBAPreparedPublicCaptureReferences>, asOf?: number,
  scheduled?: (gameId: string) => boolean) {
  const sources = new Map<string, SourceReference>();
  for (const capture of captures) {
    if (!sources.has(capture.url)) sources.set(capture.url, Object.freeze({ id: capture.sha256, provider: 'ESPN',
      url: capture.url, recordId: capture.sha256, publishedAt: capture.completedAt, updatedAt: null,
      fetchedAt: capture.completedAt, freshness: 'FRESH' }));
  }
  let active = true;
  queueMicrotask(() => { active = false; });
  const requireCurrent = (input: AvailabilityInput) => {
    const now = asOf ?? Date.now();
    if (!active || now < prepared.observedAt || now - prepared.observedAt >= 300000 || asOf !== undefined && input.now !== asOf) {
      throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
    }
  };
  return Object.freeze({ prepared, resolve: (input: AvailabilityInput) => {
    requireCurrent(input);
    return classifyPlayerAvailability(availabilityInput(prepared, sources, input));
  }, expiry: (input: AvailabilityInput & { quoteExpiresAt: number }) => {
    requireCurrent(input);
    const now = asOf ?? Date.now();
    if (!Number.isSafeInteger(input.now) || input.now > now || now - input.now > 1000) {
      throw new Error('NBA_EVIDENCE_EXPIRY_TIME_INVALID');
    }
    const game = prepared.schedule.find(row => row.id === input.gameId);
    const availability = availabilityInput(prepared, sources, input);
    if (!game || game.completed || !scheduled?.(input.gameId) || ![game.homeTeam.id, game.awayTeam.id].includes(input.teamId)) {
      return { status: 'GAME_INELIGIBLE' as const, availability: classifyPlayerAvailability(availability) };
    }
    const opponentTeamId = input.teamId === game.homeTeam.id ? game.awayTeam.id : game.homeTeam.id;
    const histories = prepared.histories.filter(row => row.playerId === input.playerId && row.teamId === input.teamId
      && row.opponentTeamId === opponentTeamId && row.gameId === input.gameId
      && Date.parse(row.tipoff) === Date.parse(game.gameTime));
    const history = resolvePreparedFinderHistory(prepared.histories, { ...input, opponentTeamId, tipoff: game.gameTime });
    const result = playerAvailabilityExpiry({ ...availability, quoteExpiresAt: input.quoteExpiresAt,
      historyExpiresAt: histories.length === 1 && history?.length ? Date.parse(histories[0].expiresAt) : NaN });
    if (result.status !== 'BOUNDED') return result;
    const expiresAt = Math.min(result.expiresAt, prepared.observedAt + 300000);
    return expiresAt > now ? { ...result, expiresAt } : { status: 'MISSING_OR_EXPIRED' as const, availability: result.availability };
  } });
}

export function preparedPlayerAvailability(token: NBAPreparedPublicEvidence, date: string, input: AvailabilityInput) {
  return createPreparedPlayerAvailabilityResolver(token, date).resolve(input);
}

export function archivedPlayerAvailability(token: NBAArchivedPublicEvidence, date: string, input: AvailabilityInput) {
  return createArchivedPlayerAvailabilityResolver(token, date).resolve(input);
}

function availabilityInput(prepared: ReturnType<typeof readNBAPublicEvidence>, sources: Map<string, SourceReference>, input: AvailabilityInput) {
  const game = prepared.schedule.find(item => item.id === input.gameId);
  const report = prepared.injuries.get(input.gameId);
  const rows = report?.bound.rows.filter(row => row.teamId === input.teamId) ?? [];
  const pending = rows.some(row => row.identity === 'TEAM_SUBMISSION' && row.status === 'NOT_SUBMITTED');
  const named = rows.filter(row => row.identity !== 'TEAM_SUBMISSION');
  const conflicted = named.some(row => row.identity !== 'MATCHED') || pending && named.length > 0;
  const teamSubmission: TeamSubmissionState = conflicted ? 'CONFLICTED' : pending ? 'NOT_SUBMITTED' : named.length ? 'SUBMITTED' : 'UNKNOWN';
  const ownRows = rows.filter(row => row.playerId === input.playerId && row.identity === 'MATCHED');
  const officialStatus = ownRows.length === 1 && ['AVAILABLE', 'PROBABLE', 'QUESTIONABLE', 'DOUBTFUL', 'OUT'].includes(ownRows[0].status)
    ? ownRows[0].status as 'AVAILABLE' | 'PROBABLE' | 'QUESTIONABLE' | 'DOUBTFUL' | 'OUT' : null;
  const rosterSource = sources.get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${input.teamId}/roster`) ?? null;
  const historySource = sources.get(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${input.playerId}/gamelog`) ?? null;
  const rosterPlayer = prepared.rosters.get(String(input.teamId))?.find(player => player.id === input.playerId);
  const profile = prepared.profiles.get(input.playerId);
  const history = game ? resolvePreparedFinderHistory(prepared.histories, { ...input,
    opponentTeamId: input.teamId === game.homeTeam.id ? game.awayTeam.id : game.homeTeam.id, tipoff: game.gameTime }) : null;
  const context = prepared.contexts.get(`${input.gameId}:${input.teamId}`);
  const corroboratingFacts: AvailabilityFact[] = context && context.target.gameId === input.gameId
    && Date.parse(context.target.startsAt) === Date.parse(game?.gameTime ?? '')
    && context.injuryFeed.state === 'AVAILABLE' ? context.injuries.flatMap(observation => {
      if (observation.playerId !== input.playerId || observation.teamId !== input.teamId
        || !['AVAILABLE', 'PROBABLE', 'QUESTIONABLE', 'DOUBTFUL', 'OUT'].includes(observation.status)) return [];
      return [{ status: observation.status as AvailabilityFact['status'], source: observation.source,
        gameId: input.gameId, playerId: input.playerId, teamId: input.teamId, tipoff: game!.gameTime }];
    }) : [];
  return { teamSubmission: ownRows.length > 1 ? 'CONFLICTED' as const : teamSubmission, officialStatus,
    gameId: input.gameId, playerId: input.playerId, teamId: input.teamId,
    report: report?.report ?? null, roster: rosterSource, historySource,
    rosterVerified: Boolean(rosterPlayer && profile && rosterPlayer.name === profile.name && profile.team?.id === input.teamId),
    history: history ?? [], tipoff: game?.gameTime ?? '', now: input.now, corroboratingFacts };
}