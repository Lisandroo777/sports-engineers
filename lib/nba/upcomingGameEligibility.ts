import { isValidSlateDate, SPORTS_TIME_ZONE } from '../dateModel';
import type { NBAGame } from './types';

export type NBAUpcomingGameReason = 'ELIGIBLE' | 'STATUS_UNVERIFIED' | 'NOT_SCHEDULED'
  | 'IN_PROGRESS' | 'COMPLETED' | 'INVALID_START' | 'WRONG_SLATE_DATE' | 'STARTED';
export type NBAUpcomingGameDecision = Readonly<{ eligible: boolean; reason: NBAUpcomingGameReason }>;
export type NBAUpcomingGameInput = Pick<NBAGame, 'gameTime' | 'completed'>;
export type NBAOfficialGameStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'NOT_SCHEDULED' | 'UNKNOWN' | undefined;
export type NBAUpcomingGameRecord = Pick<NBAGame, 'id' | 'gameTime' | 'completed'>;

export function nbaSlateDateForTipoff(tipoff: string): string | null {
  const timestamp = Date.parse(tipoff);
  if (!Number.isFinite(timestamp)) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SPORTS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function evaluateNBAUpcomingGame(game: NBAUpcomingGameInput, status: NBAOfficialGameStatus,
  targetDate: string, now = Date.now()): NBAUpcomingGameDecision {
  if (!isValidSlateDate(targetDate)) return { eligible: false, reason: 'WRONG_SLATE_DATE' };
  if (game.completed) return { eligible: false, reason: 'COMPLETED' };
  const start = Date.parse(game.gameTime);
  if (!Number.isFinite(start)) return { eligible: false, reason: 'INVALID_START' };
  if (nbaSlateDateForTipoff(game.gameTime) !== targetDate) return { eligible: false, reason: 'WRONG_SLATE_DATE' };
  if (status === 'IN_PROGRESS') return { eligible: false, reason: 'IN_PROGRESS' };
  if (!Number.isFinite(now) || start <= now) return { eligible: false, reason: 'STARTED' };
  if (status === 'UNKNOWN' || status === undefined) return { eligible: false, reason: 'STATUS_UNVERIFIED' };
  if (status !== 'SCHEDULED') return { eligible: false, reason: 'NOT_SCHEDULED' };
  return { eligible: true, reason: 'ELIGIBLE' };
}

export function eligibleNBAUpcomingGames<T extends NBAUpcomingGameRecord>(games: readonly T[],
  statuses: Readonly<Record<string, NBAOfficialGameStatus>> | ReadonlyMap<string, NBAOfficialGameStatus>,
  targetDate: string, now = Date.now()): T[] {
  return games.filter(game => {
    const status = statuses instanceof Map
      ? (statuses as ReadonlyMap<string, NBAOfficialGameStatus>).get(game.id)
      : (statuses as Readonly<Record<string, NBAOfficialGameStatus>>)[game.id];
    return evaluateNBAUpcomingGame(game, status, targetDate, now).eligible;
  });
}
