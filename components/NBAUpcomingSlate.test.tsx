import { describe, expect, it } from 'vitest';
import { getMissingNBASelectedGameIds, getNBAUpcomingGameStatus, getPreferredNBAUpcomingGame } from './NBAUpcomingSlate';
import type { NBAGame } from '../lib/nba/types';

const game: NBAGame = { id: 'game-1', gameTime: '2026-12-16T23:00:00Z', completed: false,
  homeScore: null, awayScore: null,
  homeTeam: { id: 1, name: 'Boston Celtics', displayName: 'Boston Celtics', abbreviation: 'BOS', logoUrl: null },
  awayTeam: { id: 2, name: 'Washington Wizards', displayName: 'Washington Wizards', abbreviation: 'WAS', logoUrl: null } };

describe('NBA upcoming slate selection eligibility', () => {
  const now = Date.parse('2026-12-16T18:00:00Z');

  it('selects only a future, explicitly scheduled game', () => {
    expect(getNBAUpcomingGameStatus(game, 'SCHEDULED', now)).toEqual({ eligible: true, label: 'Scheduled' });
  });

  it('shows an in-progress game without making it selectable', () => {
    expect(getNBAUpcomingGameStatus(game, 'IN_PROGRESS', now)).toEqual({ eligible: false, label: 'In progress' });
  });

  it('does not resolve the old demo game identifier against the verified schedule', () => {
    expect(getMissingNBASelectedGameIds([game], ['nba-1'])).toEqual(['nba-1']);
    expect(getMissingNBASelectedGameIds([game], [game.id])).toEqual([]);
  });

  it.each([
    ['started', { ...game, gameTime: '2026-12-16T17:00:00Z' }, 'NOT_SCHEDULED', 'Started'],
    ['completed', { ...game, completed: true }, 'NOT_SCHEDULED', 'Completed'],
    ['canceled before tipoff', game, 'NOT_SCHEDULED', 'Canceled or postponed'],
    ['unknown status', game, 'UNKNOWN', 'Status unverified'],
  ] as const)('does not make %s selectable', (_label, target, status, label) => {
    expect(getNBAUpcomingGameStatus(target, status, now)).toEqual({ eligible: false, label });
  });

  it('fails closed on malformed start times', () => {
    expect(getNBAUpcomingGameStatus({ ...game, gameTime: 'invalid' }, 'SCHEDULED', now))
      .toEqual({ eligible: false, label: 'Start time unavailable' });
  });

  it('selects the earliest eligible game without a team-specific preference', () => {
    const miami = { ...game, id: 'miami', gameTime: '2026-12-17T01:00:00Z',
      awayTeam: { ...game.awayTeam, abbreviation: 'MIA' }, homeTeam: { ...game.homeTeam, abbreviation: 'MEM' } };
    expect(getPreferredNBAUpcomingGame([game, miami], { [game.id]: 'SCHEDULED', miami: 'SCHEDULED' }, now)).toBe(game);
    expect(getPreferredNBAUpcomingGame([game, miami], { [game.id]: 'SCHEDULED', miami: 'UNKNOWN' }, now)).toBe(game);
    expect(getPreferredNBAUpcomingGame([miami], { miami: 'SCHEDULED' }, Date.parse(miami.gameTime))).toBeUndefined();
    expect(getPreferredNBAUpcomingGame([miami], { miami: 'NOT_SCHEDULED' }, now)).toBeUndefined();
  });
});