import { createHash } from 'node:crypto';
import { normalizeInjuries, normalizeScheduleEvent, normalizeSummary, record, list } from '../context/normalize';
import type { SourceReference } from '../context/types';
import type { NBAMatchupReceipt } from '../presentation/matchup';
import { resolveNBAMatchup } from '../presentation/matchup';
import { validateNBAProspectiveSnapshot } from '../prospectiveLedger/core';
import type { NBAProspectivePredictionSnapshot } from '../prospectiveLedger/types';
import { getNBAHistoricalValue } from '../market';
import { forwardHash, receipt, timestamp, type ForwardCaptureInput, type ForwardContract, type ForwardReceipt } from './v1Forward';
import type { V1EvidencePacket } from './v1EvidencePacketLoader';

function source(raw: NBAMatchupReceipt, path: RegExp, now: number): { body: Record<string, unknown>; reference: SourceReference } {
  const url = new URL(raw.url);
  if (url.protocol !== 'https:' || !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)
    || url.username || url.password || url.port || url.hash || !path.test(url.pathname)
    || timestamp(raw.observedAt) > now || !/^[a-f0-9]{64}$/.test(raw.sha256)
    || createHash('sha256').update(raw.body).digest('hex') !== raw.sha256) throw new Error('V1_PRODUCER_SOURCE_INVALID');
  return { body: record(JSON.parse(raw.body)), reference: { id: raw.sha256, provider: 'ESPN', url: raw.url,
    recordId: null, publishedAt: null, updatedAt: null, fetchedAt: raw.observedAt, freshness: 'UNKNOWN' } };
}

export function requireExactV1EventTime(espnTipoff: string, providerTipoff: string): void {
  const espn = Date.parse(espnTipoff);
  const provider = Date.parse(providerTipoff);
  if (!Number.isFinite(espn) || !Number.isFinite(provider) || espn !== provider) throw new Error('V1_PRODUCER_TIMING_CONFLICT');
}

export interface V1ESPNProducerInput {
  snapshot: NBAProspectivePredictionSnapshot;
  manifestHash: string;
  schedule: NBAMatchupReceipt;
  roster: NBAMatchupReceipt;
  profile: NBAMatchupReceipt;
  injuries: NBAMatchupReceipt;
  summaries: readonly NBAMatchupReceipt[];
  providerEvent: { id: string; tipoff: string; homeTeamId: number; awayTeamId: number };
  contract: ForwardContract;
  quote: ForwardReceipt;
}

export function produceV1ESPNPacket(input: V1ESPNProducerInput, now = new Date()): {
  packet: V1EvidencePacket; receipts: Record<string, ForwardReceipt>; rawSources: readonly NBAMatchupReceipt[];
} {
  const snapshot = input.snapshot;
  validateNBAProspectiveSnapshot(snapshot);
  const clock = now.getTime();
  const created = timestamp(snapshot.createdAt);
  if (!Number.isFinite(clock) || created > clock || clock >= timestamp(snapshot.tipoff) - 3600000) throw new Error('V1_PRODUCER_CUTOFF_CLOSED');
  const schedule = source(input.schedule, /^\/apis\/site\/v2\/sports\/basketball\/nba\/scoreboard$/, created);
  const events = list(schedule.body.events).map(record).filter(event => event.id === snapshot.gameId);
  if (events.length !== 1 || list(events[0].competitions).length !== 1) throw new Error('V1_PRODUCER_SCHEDULE_AMBIGUOUS');
  const game = normalizeScheduleEvent(events[0], schedule.reference);
  if (!game || game.completed || game.phase !== 'REGULAR' || !game.seasonId) throw new Error('V1_PRODUCER_SCHEDULE_INVALID');
  requireExactV1EventTime(game.startsAt, input.providerEvent.tipoff);
  requireExactV1EventTime(game.startsAt, snapshot.tipoff);
  if (input.providerEvent.id !== snapshot.eventId || input.providerEvent.homeTeamId !== game.homeTeamId
    || input.providerEvent.awayTeamId !== game.awayTeamId) throw new Error('V1_PRODUCER_EVENT_IDENTITY_INVALID');
  const profile = source(input.profile, new RegExp(`^/apis/common/v3/sports/basketball/nba/athletes/${snapshot.playerId}$`), created);
  const athlete = record(profile.body.athlete);
  const teamId = Number(record(athlete.team).id);
  if (Number(athlete.id) !== snapshot.playerId || athlete.fullName !== snapshot.player
    || ![game.homeTeamId, game.awayTeamId].includes(teamId)) throw new Error('V1_PRODUCER_PROFILE_INVALID');
  source(input.roster, new RegExp(`^/apis/site/v2/sports/basketball/nba/teams/${teamId}/roster$`), created);
  const injurySource = source(input.injuries, /^\/apis\/site\/v2\/sports\/basketball\/nba\/injuries$/, created);
  const availability = normalizeInjuries(injurySource.body, injurySource.reference)
    .filter(row => row.playerId === snapshot.playerId && row.teamId === teamId);
  const reportedAt = Date.parse(availability[0]?.source.updatedAt ?? '');
  if (availability.length !== 1 || availability[0].status !== 'AVAILABLE' || !Number.isFinite(reportedAt)
    || reportedAt > timestamp(input.injuries.observedAt) || clock - reportedAt > 48 * 3600000) {
    throw new Error('V1_PRODUCER_EXPLICIT_AVAILABILITY_MISSING');
  }
  const completed = input.summaries.map(raw => {
    const parsed = source(raw, /^\/apis\/site\/v2\/sports\/basketball\/nba\/summary$/, created);
    const history = normalizeSummary(parsed.body, parsed.reference);
    if (!history || !history.completed || history.phase !== game.phase || history.seasonId !== game.seasonId
      || history.gameId === game.gameId || Date.parse(history.startsAt) >= timestamp(raw.observedAt)
      || new URL(raw.url).searchParams.get('event') !== history.gameId) throw new Error('V1_PRODUCER_FINAL_HISTORY_INVALID');
    const teams = history.teams.filter(team => team.teamId === teamId);
    const players = teams.flatMap(team => team.players).filter(player => player.playerId === snapshot.playerId);
    if (teams.length !== 1 || players.length !== 1 || players[0].didNotPlay !== false
      || !players[0].stats.minutes || history.homeScore == null || history.awayScore == null
      || history.homeScore === history.awayScore) throw new Error('V1_PRODUCER_PLAYER_HISTORY_INVALID');
    const home = history.homeTeamId === teamId;
    const opponentId = home ? history.awayTeamId : history.homeTeamId;
    const competitors = list(record(list(record(parsed.body.header).competitions)[0]).competitors).map(record);
    const opponent = competitors.filter(row => Number(record(row.team).id) === opponentId);
    if (opponent.length !== 1 || typeof record(opponent[0].team).displayName !== 'string'
      || typeof record(opponent[0].team).abbreviation !== 'string') throw new Error('V1_PRODUCER_OPPONENT_INVALID');
    const stats = players[0].stats;
    const observation = { season: Number(game.seasonId), phase: 'REGULAR' as const, source: 'ESPN_PLAYER_GAMELOG', log: {
      gameId: history.gameId, date: new Date(history.startsAt).toISOString(),
      opponent: String(record(opponent[0].team).displayName), opponentAbbreviation: String(record(opponent[0].team).abbreviation),
      homeAway: home ? 'home' as const : 'away' as const,
      result: (home ? history.homeScore > history.awayScore : history.awayScore > history.homeScore) ? 'W' as const : 'L' as const,
      stats: Object.fromEntries(Object.entries({ minutes: stats.minutes, points: stats.points, totalRebounds: stats.rebounds, assists: stats.assists })
        .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]))),
    } };
    return { observation, status: 'FINAL', completedAt: null, finalObservedAt: raw.observedAt };
  });
  const snapshotHistory = list(snapshot.inputs.currentSeason).map(record);
  completed.sort((first, second) => snapshotHistory.findIndex(row => row.gameId === first.observation.log.gameId)
    - snapshotHistory.findIndex(row => row.gameId === second.observation.log.gameId));
  if (completed.length < 8 || new Set(completed.map(row => row.observation.log.gameId)).size !== completed.length) {
    throw new Error('V1_PRODUCER_EIGHT_UNIQUE_FINAL_GAMES_REQUIRED');
  }
  if (snapshotHistory.length !== completed.length || !completed.every((proof, index) => {
    const row = snapshotHistory[index];
    return row.gameId === proof.observation.log.gameId && typeof row.date === 'string' && Date.parse(row.date) === Date.parse(proof.observation.log.date)
      && row.minutes === proof.observation.log.stats.minutes && row.value === getNBAHistoricalValue(snapshot.market, proof.observation.log.stats);
  })) throw new Error('V1_PRODUCER_SNAPSHOT_HISTORY_MISMATCH');
  const identityEvidence: V1EvidencePacket['identityEvidence'] = {
    kind: 'PLAYER_PROP', espnGameId: game.gameId, playerId: snapshot.playerId, providerEventId: snapshot.eventId,
    schedules: [{ espnGameId: game.gameId, scheduledTipoffUTC: game.startsAt,
      home: { id: game.homeTeamId, name: snapshot.homeTeam }, away: { id: game.awayTeamId, name: snapshot.awayTeam }, receipt: input.schedule }],
    providerEvents: [{ providerEventId: input.providerEvent.id, scheduledTipoffUTC: input.providerEvent.tipoff,
      homeTeamId: game.homeTeamId, awayTeamId: game.awayTeamId }],
    playerTeamFacts: [{ playerId: snapshot.playerId, teamId, validFromUTC: input.roster.observedAt,
      validUntilUTC: new Date(timestamp(snapshot.tipoff) + 1).toISOString(), knownAt: input.roster.observedAt, receipt: input.roster }],
  };
  if (resolveNBAMatchup(identityEvidence).status !== 'VERIFIED') throw new Error('V1_PRODUCER_IDENTITY_UNVERIFIED');
  const quoteRef = { path: 'quote', sha256: forwardHash(input.quote) };
  receipt(quoteRef, 'quote', () => input.quote, clock);
  const data = record(input.quote.data);
  const snapshotQuote = record(snapshot.inputs.quote);
  const snapshotAvailability = record(snapshot.inputs.availability);
  if (JSON.stringify(data.contract) !== JSON.stringify(input.contract) || data.americanOdds !== snapshot.americanOdds
    || typeof data.quoteTimestamp !== 'string' || clock - timestamp(data.quoteTimestamp) > 300000
    || timestamp(data.quoteTimestamp) > timestamp(input.quote.asOf) || timestamp(input.quote.knownAt) > created
    || data.quoteTimestamp !== snapshotQuote.quoteUpdatedAt || snapshotQuote.americanOdds !== snapshot.americanOdds
    || snapshotQuote.oppositeAmericanOdds !== snapshot.oppositeAmericanOdds
    || snapshotAvailability.playerId !== snapshot.playerId || snapshotAvailability.status !== 'REPORTED_AVAILABLE') {
    throw new Error('V1_PRODUCER_ORIGINAL_QUOTE_REQUIRED');
  }
  const forward: ForwardCaptureInput = { schemaVersion: 1, manifestHash: input.manifestHash, contract: input.contract, input: {
    playerId: snapshot.playerId, playerName: snapshot.player, teamId, market: snapshot.market, targetPhase: 'REGULAR',
    targetSeason: Number(game.seasonId), targetGameId: game.gameId, targetTipoff: snapshot.tipoff,
    observations: completed.map(row => row.observation), injury: 'REPORTED_AVAILABLE', line: snapshot.line, direction: snapshot.direction,
    americanOdds: snapshot.americanOdds, sportsbook: snapshot.sportsbook, quoteTimestamp: data.quoteTimestamp,
  }, receipts: {} as ForwardCaptureInput['receipts'] };
  const receipts: Record<string, ForwardReceipt> = {};
  const add = (kind: keyof ForwardCaptureInput['receipts'], raw: ForwardReceipt) => {
    const hash = forwardHash(raw);
    const path = `normalized/${hash}.json`;
    receipts[path] = raw;
    forward.receipts[kind] = { path, sha256: hash };
  };
  const normalized = (kind: string, data: unknown, asOf: string, raw: readonly NBAMatchupReceipt[]): ForwardReceipt => ({
    kind, data, asOf, observedAt: new Date(Math.max(...raw.map(row => timestamp(row.observedAt)))).toISOString(),
    knownAt: now.toISOString(), sourceId: `ESPN_RAW_SHA256:${raw.map(row => row.sha256).join(',')}`,
  });
  add('schedule', normalized('schedule', { gameId: game.gameId, playerId: snapshot.playerId, teamId,
    season: Number(game.seasonId), phase: 'REGULAR', tipoff: snapshot.tipoff, status: 'SCHEDULED' }, input.schedule.observedAt, [input.schedule]));
  add('availability', normalized('availability', { gameId: game.gameId, playerId: snapshot.playerId, status: 'REPORTED_AVAILABLE' },
    new Date(reportedAt).toISOString(), [input.injuries]));
  add('observations', normalized('observations', { playerId: snapshot.playerId, completed },
    new Date(Math.max(...input.summaries.map(raw => timestamp(raw.observedAt)))).toISOString(), input.summaries));
  add('quote', input.quote);
  return { packet: { forward, identityEvidence, profileReceipt: input.profile }, receipts,
    rawSources: [input.schedule, input.roster, input.profile, input.injuries, ...input.summaries] };
}