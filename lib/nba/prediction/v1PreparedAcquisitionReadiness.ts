import { nbaArchivedEvidenceAsOf, type NBAArchivedPublicEvidence, type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { createArchivedPlayerAvailabilityResolver, createPreparedPlayerAvailabilityResolver } from './preparedPlayerAvailability';
import { canResearchPlayerAvailability, type PlayerAvailability } from './playerAvailability';
import { resolvePreparedFinderHistory } from './preparedFinderHistory';
import { NBA_MINIMUM_STAT_GAMES } from './historyCoverage';
import { normalizeNBAPlayerName } from '../players';
import { getNBAHistoricalValue, type NBAAnalyzableMarket } from '../market';
import { getNBAMarketMetadata } from '../oddsTypes';
import { NBA_FULL_SLATE_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import type { NormalizedProp } from '../../odds/types';
import { projectNBAGame } from './gameLines/model';

const COMPONENTS: Partial<Record<NBAAnalyzableMarket, NBAAnalyzableMarket[]>> = {
  pra: ['points', 'rebounds', 'assists'], pr: ['points', 'rebounds'],
  pa: ['points', 'assists'], ra: ['rebounds', 'assists'],
};

export class V1PublicResearchNotReadyError extends Error {
  constructor(readonly reason: 'GAME_OR_MARKET' | 'ROSTER' | 'OFFICIAL_REPORT' | 'NO_ELIGIBLE_MARKET' | 'GAME_LINE_EVIDENCE',
    readonly exclusionCounts: Record<string, number> = {}) {
    super('V1_PUBLIC_RESEARCH_NOT_READY');
  }
}

export function requirePreparedAcquisitionReadiness(token: NBAPreparedPublicEvidence, date: string,
  gameId: string, markets: string[], now = Date.now(), provisional = true) {
  return requireReadiness(createPreparedPlayerAvailabilityResolver(token, date), gameId, markets, now, provisional);
}

export function requireArchivedAcquisitionReadiness(token: NBAArchivedPublicEvidence, date: string,
  gameId: string, markets: string[], provisional = false) {
  return requireReadiness(createArchivedPlayerAvailabilityResolver(token, date), gameId, markets, nbaArchivedEvidenceAsOf(token), provisional);
}

function requireReadiness(availabilityResolver: ReturnType<typeof createPreparedPlayerAvailabilityResolver>,
  gameId: string, markets: string[], now: number, provisional: boolean) {
  const prepared = availabilityResolver.prepared;
  const game = prepared.schedule.find(item => item.id === gameId);
  const playerMarkets = markets.filter(market => (NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market));
  const gameMarkets = markets.filter(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market));
  const modelMarkets = new Map(playerMarkets.map(market => [market, getNBAMarketMetadata(market)?.canonicalMarketKey]));
  if (!game || game.completed || !markets.length || markets.some(market =>
    !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market) && !playerMarkets.includes(market)
      || playerMarkets.includes(market) && !modelMarkets.get(market))
    || now >= Date.parse(game.gameTime)) {
    throw new V1PublicResearchNotReadyError('GAME_OR_MARKET');
  }
  if (gameMarkets.length) {
    const snapshot = prepared.contexts.get(`${game.id}:${game.homeTeam.id}`);
    const scopeMatches = Boolean(snapshot && snapshot.target.gameId === game.id
      && snapshot.target.homeTeamId === game.homeTeam.id && snapshot.target.awayTeamId === game.awayTeam.id
      && Date.parse(snapshot.target.startsAt) === Date.parse(game.gameTime));
    const projectionStatus = snapshot && scopeMatches
      ? projectNBAGame({ snapshot, predictionAt: new Date(now).toISOString() }).status : 'SCOPE_MISMATCH';
    if (!snapshot || !scopeMatches || projectionStatus !== 'AVAILABLE') {
      throw new V1PublicResearchNotReadyError('GAME_LINE_EVIDENCE');
    }
  }
  if ([game.homeTeam, game.awayTeam].some(team => !prepared.rosters.get(String(team.id))?.length)) throw new V1PublicResearchNotReadyError('ROSTER');
  const players = [game.homeTeam, game.awayTeam].flatMap(team => prepared.rosters.get(String(team.id)) ?? []);
  if (!players.length) throw new V1PublicResearchNotReadyError('ROSTER');
  const injury = prepared.injuries.get(gameId);
  const reported = Date.parse(injury?.bound.reportTime ?? '');
  const fetched = Date.parse(injury?.report.fetchedAt ?? '');
  const officialReportCurrent = Boolean(injury && injury.bound.gameId === gameId && Date.parse(injury.bound.tipoff) === Date.parse(game.gameTime)
    && injury.bound.coverage === 'REPORT_ROWS_PRESENT' && Number.isFinite(reported) && Number.isFinite(fetched)
    && reported <= fetched && fetched <= now && now - reported < 6 * 3600000);
  if (!provisional && !officialReportCurrent) throw new V1PublicResearchNotReadyError('OFFICIAL_REPORT');
  const eligible: Array<{ playerId: number; teamId: number; playerName: string; markets: string[]; availability: PlayerAvailability }> = [];
  const excluded: Array<{ playerId: number; market: string; reason: string }> = [];
  for (const player of players) {
    const profile = prepared.profiles.get(player.id);
    const identityValid = player.team && profile?.team?.id === player.team.id
      && normalizeNBAPlayerName(profile.name) === normalizeNBAPlayerName(player.name)
      && players.filter(item => normalizeNBAPlayerName(item.name) === normalizeNBAPlayerName(player.name)).length === 1;
    if (!identityValid) {
      for (const market of playerMarkets) excluded.push({ playerId: player.id, market, reason: 'PLAYER_IDENTITY_UNVERIFIED' });
      continue;
    }
    const teamId = player.team!.id;
    const opponentTeamId = teamId === game.homeTeam.id ? game.awayTeam.id : game.homeTeam.id;
    if (![game.homeTeam.id, game.awayTeam.id].includes(teamId)) {
      for (const market of playerMarkets) excluded.push({ playerId: player.id, market, reason: 'PLAYER_IDENTITY_UNVERIFIED' });
      continue;
    }
    const history = resolvePreparedFinderHistory(prepared.histories, { playerId: player.id, teamId, opponentTeamId,
      gameId, tipoff: game.gameTime, now });
    const availability = availabilityResolver.resolve({ playerId: player.id, teamId, gameId, now });
    const supportedMarkets: string[] = [];
    for (const market of playerMarkets) {
      const canonical = modelMarkets.get(market)!;
      const reason = !(provisional ? canResearchPlayerAvailability(availability) : availability.researchEligible) ? `AVAILABILITY_${availability.state}`
          : !history?.length ? 'PLAYER_HISTORY_MISSING_OR_EXPIRED'
            : history.filter(log => log.season === game.season && log.phase === game.phase
              && log.stats.minutes != null && Number.isFinite(log.stats.minutes) && log.stats.minutes >= 5
              && (COMPONENTS[canonical] ?? [canonical]).every(component => {
                const value = getNBAHistoricalValue(component, log.stats);
                return value != null && Number.isFinite(value) && value >= 0;
              })).length < NBA_MINIMUM_STAT_GAMES ? 'INSUFFICIENT_MARKET_HISTORY' : null;
      if (reason) excluded.push({ playerId: player.id, market, reason });
      else supportedMarkets.push(market);
    }
    if (supportedMarkets.length) eligible.push({ playerId: player.id, teamId, playerName: player.name, markets: supportedMarkets, availability });
  }
  if (playerMarkets.some(market => !eligible.some(player => player.markets.includes(market)))) {
    const exclusionCounts: Record<string, number> = {};
    for (const row of excluded) exclusionCounts[row.reason] = (exclusionCounts[row.reason] ?? 0) + 1;
    throw new V1PublicResearchNotReadyError('NO_ELIGIBLE_MARKET', exclusionCounts);
  }
  return { players: players.length, eligible, excluded,
    ...(provisional ? { limitations: officialReportCurrent ? [] : ['CURRENT_EXACT_GAME_OFFICIAL_AVAILABILITY_UNCONFIRMED'],
      actionablePlayerCount: eligible.filter(player => player.availability.actionable && officialReportCurrent).length } : {}),
    deadlineMs: Math.min(prepared.observedAt + 299999,
    ...prepared.histories.filter(row => row.gameId === gameId && eligible.some(player => player.playerId === row.playerId))
      .map(row => Date.parse(row.expiresAt) - 1), Date.parse(game.gameTime) - 1) };
}

export function selectPreparedReceiptProps(props: NormalizedProp[], selection: ReturnType<typeof requirePreparedAcquisitionReadiness>) {
  const selected = props.filter(prop => selection.eligible.some(player => normalizeNBAPlayerName(player.playerName) === normalizeNBAPlayerName(prop.player)
    && player.markets.includes(prop.sourceMarketKey)));
  if (!selected.length) throw new Error('V1_NO_ELIGIBLE_RECEIPT_CANDIDATES');
  return selected;
}