import type { NBAGame } from '../types';
import type { OddsEvent } from '../../odds/types';

export function exactV1SchedulerEvent(game: NBAGame, events: readonly OddsEvent[]): OddsEvent | null {
  const normalize = (value: string) => value.toLowerCase().replace(/^la /, 'los angeles ').replace(/[^a-z]/g, '');
  const matches = events.filter(event => normalize(event.homeTeam) === normalize(game.homeTeam.displayName)
    && normalize(event.awayTeam) === normalize(game.awayTeam.displayName));
  if (matches.length !== 1 || !/^[a-f0-9]{32}$/.test(matches[0].id)
    || events.filter(event => event.id === matches[0].id).length !== 1
    || !Number.isFinite(Date.parse(game.gameTime))
    || Date.parse(matches[0].commenceTime) !== Date.parse(game.gameTime)) return null;
  return matches[0];
}