import { getNBAHistoricalValue } from '../market';
import type { NBAProjectionInput } from './types';
import { selectNBAAsOfHistory } from './history';

export const NBA_MINIMUM_STAT_GAMES = 8;

export function auditNBAHistoryCoverage(input: NBAProjectionInput) {
  const observations = selectNBAAsOfHistory(input);
  const missingMarketGameIds: string[] = [];
  const unusableMinutesGameIds: string[] = [];
  const marketGameIds: string[] = [];
  const usable = observations.flatMap(observation => {
    const value = getNBAHistoricalValue(input.market, observation.log.stats);
    if (value == null || !Number.isFinite(value) || value < 0) {
      missingMarketGameIds.push(observation.log.gameId);
      return [];
    }
    marketGameIds.push(observation.log.gameId);
    const minutes = observation.log.stats.minutes;
    if (minutes == null || !Number.isFinite(minutes) || minutes < 5) {
      unusableMinutesGameIds.push(observation.log.gameId);
      return [];
    }
    return [{ gameId: observation.log.gameId, value, minutes, source: observation.source }];
  });
  return { playerId: input.playerId, player: input.playerName, market: input.market,
    targetGameId: input.targetGameId, targetSeason: input.targetSeason, targetPhase: input.targetPhase,
    targetTipoff: input.targetTipoff, minimumGames: NBA_MINIMUM_STAT_GAMES,
    completedGames: observations.length, marketSampleSize: marketGameIds.length,
    availableSampleSize: usable.length, missingGames: Math.max(0, NBA_MINIMUM_STAT_GAMES - usable.length),
    sufficient: usable.length >= NBA_MINIMUM_STAT_GAMES,
    marketGameIds, missingMarketGameIds, unusableMinutesGameIds, usable,
    excludedObservations: input.observations.length - observations.length };
}