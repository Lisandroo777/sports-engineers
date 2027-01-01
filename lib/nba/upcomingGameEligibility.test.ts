import { describe, expect, it } from 'vitest';
import { eligibleNBAUpcomingGames, evaluateNBAUpcomingGame, nbaSlateDateForTipoff } from './upcomingGameEligibility';

const game = { gameTime: '2026-12-31T23:00:00Z', completed: false };
const now = Date.parse('2026-12-31T15:00:00-05:00');

describe('shared NBA upcoming-game eligibility', () => {
  it('accepts only an officially scheduled, uncompleted future game on the requested Eastern date', () => {
    expect(evaluateNBAUpcomingGame(game, 'SCHEDULED', '2026-12-31', now)).toEqual({ eligible: true, reason: 'ELIGIBLE' });
  });

  it.each([
    ['unknown status', 'UNKNOWN', game, 'STATUS_UNVERIFIED'],
    ['missing status', undefined, game, 'STATUS_UNVERIFIED'],
    ['canceled status', 'NOT_SCHEDULED', game, 'NOT_SCHEDULED'],
    ['completed flag', 'SCHEDULED', { ...game, completed: true }, 'COMPLETED'],
    ['invalid tipoff', 'SCHEDULED', { ...game, gameTime: 'invalid' }, 'INVALID_START'],
    ['wrong Eastern slate date', 'SCHEDULED', { ...game, gameTime: '2027-01-01T16:00:00Z' }, 'WRONG_SLATE_DATE'],
    ['already started', 'SCHEDULED', game, 'STARTED'],
  ] as const)('rejects %s', (_label, status, candidate, reason) => {
    const checkedAt = reason === 'STARTED' ? Date.parse(game.gameTime) : now;
    expect(evaluateNBAUpcomingGame(candidate, status, '2026-12-31', checkedAt)).toEqual({ eligible: false, reason });
  });

  it('preserves every independently eligible matchup and excludes games from another date', () => {
    const games = [
      { id: 'one', gameTime: '2026-12-31T23:00:00Z', completed: false },
      { id: 'two', gameTime: '2026-12-31T23:30:00Z', completed: false },
      { id: 'tomorrow', gameTime: '2027-01-01T17:00:00Z', completed: false },
      { id: 'unknown', gameTime: '2026-12-31T23:45:00Z', completed: false },
    ];
    expect(eligibleNBAUpcomingGames(games, { one: 'SCHEDULED', two: 'SCHEDULED', tomorrow: 'SCHEDULED' },
      '2026-12-31', now).map(candidate => candidate.id)).toEqual(['one', 'two']);
    expect(eligibleNBAUpcomingGames(games, { tomorrow: 'SCHEDULED' }, '2027-01-01', now)
      .map(candidate => candidate.id)).toEqual(['tomorrow']);
  });

  it('computes the slate date in Eastern time across UTC midnight', () => {
    expect(nbaSlateDateForTipoff('2027-01-01T01:00:00Z')).toBe('2026-12-31');
  });
});
