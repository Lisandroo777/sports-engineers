import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../nba/schedule', () => ({ getNBASchedule: vi.fn() }));
vi.mock('../nba/players', async importOriginal => ({
  ...await importOriginal<typeof import('../nba/players')>(),
  searchNBAPlayers: vi.fn(), getNBAPlayer: vi.fn(), getNBATeamRoster: vi.fn(),
}));
vi.mock('../nba/stats', () => ({ getNBAPlayerGameLogs: vi.fn(async () => []) }));
vi.mock('../nba/injuries', () => ({ getNBAInjuryStatuses: vi.fn(async () => []), classifyNBAInjuryTier: vi.fn() }));
vi.mock('../nba/opponentContext', () => ({ buildNBAOpponentContextCache: vi.fn(async () => new Map()), getNBAOpponentContext: vi.fn(() => null) }));
vi.mock('../nba/context/provider', () => ({ createNBAContextProvider: vi.fn(() => ({})) }));
vi.mock('../odds/client', () => ({
  getOddsEventsForSport: vi.fn(), getDiscoveredEventPlayerProps: vi.fn(),
  getLastOddsCreditInfo: vi.fn(() => null), beginOddsSpendTrackingAsync: vi.fn(),
  getRemainingOddsSearchCredits: vi.fn(() => 100),
  getActiveOddsSpendTracker: vi.fn(() => null), inspectEventPlayerPropsCacheState: vi.fn(),
  isPaidRefreshAllowed: vi.fn(() => false),
  OddsBudgetGuardError: class extends Error {}, OddsRefreshNotAuthorizedError: class extends Error {},
}));

import { matchNBAPlayer, mergeModelObservations, runNBAFinderDeepSearch } from './nbaEngine';
import { fixtureEnvironment, fixtureGame, fixturePlayer, fixtureStats } from '../nba/context/fixtures';
import { getNBASchedule } from '../nba/schedule';
import { getNBAPlayer, getNBATeamRoster, searchNBAPlayers } from '../nba/players';
import type { NBAPlayer, NBATeam } from '../nba/types';
import { getNBAPlayerGameLogs } from '../nba/stats';
import { createNBAContextProvider } from '../nba/context/provider';
import { getOddsEventsForSport, getDiscoveredEventPlayerProps } from '../odds/client';

const teams = [['Boston Celtics', 'New York Knicks'], ['Denver Nuggets', 'Los Angeles Lakers']];
const officialTeams: NBATeam[] = teams.flat().map((displayName, index) => ({
  id: index + 1, name: displayName, displayName, abbreviation: ['BOS', 'NYK', 'DEN', 'LAL'][index], logoUrl: null,
}));
const officialPlayers: NBAPlayer[] = [
  { id: 10, name: 'Available', position: 'G', team: officialTeams[0], jersey: null, headshotUrl: null },
  { id: 20, name: 'Later Player', position: 'G', team: officialTeams[2], jersey: null, headshotUrl: null },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.setSystemTime(new Date('2026-10-18T18:00:00Z'));
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Network forbidden'); }));
  const games = teams.map((_, index) => ({
    id: `g${index}`, gameTime: '2026-10-18T23:00:00Z', completed: false,
    homeTeam: officialTeams[index * 2], awayTeam: officialTeams[index * 2 + 1],
  })) as Awaited<ReturnType<typeof getNBASchedule>>;
  vi.mocked(getNBASchedule).mockImplementation(async (_date, _collector, onStatuses) => {
    onStatuses?.(new Map(games.map(game => [game.id, 'SCHEDULED'])));
    return games;
  });
  vi.mocked(getOddsEventsForSport).mockResolvedValue(teams.map(([home, away], index) => ({
    id: `e${index}`, homeTeam: home, awayTeam: away, commenceTime: '2026-10-18T23:00:00Z',
  })));
  vi.mocked(getDiscoveredEventPlayerProps).mockImplementation(async eventId =>
    (eventId === 'e0' ? ['Unavailable', 'Available'] : ['Later Player']).map(player => ({
      eventId, player, playerId: 999, marketKey: 'player_points', marketLabel: 'Points', line: 20.5,
      sourceMarketKey: 'player_points',
      overOdds: -110, underOdds: null, sportsbookKey: 'fixture', sportsbookName: 'Fixture',
      historicalAnalysisAvailable: true, isAlternate: false, lastUpdate: '2026-10-18T18:00:00Z',
    })));
  vi.mocked(searchNBAPlayers).mockImplementation(async name => {
    if (name === 'Unavailable') throw new Error('Player search unavailable');
    return [{ id: name === 'Available' ? 10 : 20, name, position: 'G', team: null, jersey: null, headshotUrl: null }];
  });
  vi.mocked(getNBAPlayerGameLogs).mockReset().mockResolvedValue([]);
  vi.mocked(getNBATeamRoster).mockImplementation(async teamId =>
    officialPlayers.filter(player => String(player.team?.id) === teamId));
  vi.mocked(getNBAPlayer).mockImplementation(async id => {
    const player = officialPlayers.find(player => player.id === Number(id));
    if (!player) throw new Error('Fixture player unavailable');
    return player;
  });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('NBA player resolution isolation', () => {
  it('quarantines an exact-name player whose resolved team is outside the quoted event before reading history', async () => {
    vi.mocked(getNBAPlayer).mockImplementation(async id => ({
      ...officialPlayers.find(player => player.id === Number(id))!,
      team: { id: 99, name: 'Other', displayName: 'Other', abbreviation: 'OTH', logoUrl: null },
    }));
    const summary = await runNBAFinderDeepSearch('2026-10-18');
    const conflicted = summary.nbaCandidates.filter(row => row.playerName !== 'Unavailable');
    expect(conflicted).toHaveLength(2);
    for (const candidate of conflicted) {
      expect(candidate).toMatchObject({ playerMatch: 'UNMATCHED', playerId: null, teamId: null,
        history: null, projection: null, nbaPrediction: null, eliteAnalysis: null,
        howItLoses: ['PLAYER_IDENTITY_CONFLICTED'] });
    }
    expect(getNBAPlayerGameLogs).not.toHaveBeenCalled();
  });

  it('returns the canonical unmatched shape on a rejected search', async () => {
    await expect(matchNBAPlayer('Unavailable')).resolves.toEqual({ state: 'UNMATCHED', playerId: null, position: null });
  });

  it('retains same-game and later-game players without guessing the failed identity', async () => {
    const summary = await runNBAFinderDeepSearch('2026-10-18');
    expect(summary).toMatchObject({ gamesAnalyzed: 2, rawPropsTotal: 3, propsAnalyzed: 3 });
    expect(createNBAContextProvider).toHaveBeenCalledWith({ maxRequests: 100, maxGamesPerTeam: 15 });
    expect(summary.nbaCandidates).toHaveLength(3);
    expect(summary.nbaCandidates.find(candidate => candidate.playerName === 'Unavailable')).toMatchObject({
      playerId: null, playerMatch: 'UNMATCHED', position: null, history: null, projection: null, eliteAnalysis: null,
      howItLoses: ['PLAYER_IDENTITY_UNRESOLVED'],
    });
    expect(summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED').map(candidate => candidate.playerId)).toEqual([10, 20]);
    expect(vi.mocked(getNBAPlayerGameLogs).mock.calls.map(call => call[0])).toEqual([10, 20]);
  });

  it('resolves the official roster member despite duplicate global search identities', async () => {
    vi.mocked(searchNBAPlayers).mockResolvedValue([
      officialPlayers[0], { ...officialPlayers[0], id: 30 },
    ]);
    const summary = await runNBAFinderDeepSearch('2026-10-18');
    expect(summary.nbaCandidates.find(candidate => candidate.playerName === 'Available')).toMatchObject({
      playerMatch: 'MATCHED', playerId: 10, teamId: 1, position: 'G',
    });
    expect(searchNBAPlayers).not.toHaveBeenCalled();
    expect(getNBATeamRoster).toHaveBeenCalledWith('1', officialTeams[0]);
    expect(getNBAPlayer).toHaveBeenCalledWith(10);
    expect(vi.mocked(getNBAPlayerGameLogs).mock.calls.map(call => call[0])).toEqual([10, 20]);
  });

  it('does not reuse a same-name match in a later game without that roster member', async () => {
    const discoverProps = vi.mocked(getDiscoveredEventPlayerProps).getMockImplementation()!;
    vi.mocked(getDiscoveredEventPlayerProps).mockImplementation(async (eventId, ...args) =>
      (await discoverProps(eventId, ...args)).map(prop => eventId === 'e1' ? { ...prop, player: 'Available' } : prop));
    const summary = await runNBAFinderDeepSearch('2026-10-18');
    const available = summary.nbaCandidates.filter(candidate => candidate.playerName === 'Available');
    expect(available).toHaveLength(2);
    expect(available[0]).toMatchObject({ playerMatch: 'MATCHED', playerId: 10, teamId: 1 });
    expect(available[1]).toMatchObject({ playerMatch: 'UNMATCHED', playerId: null, teamId: null,
      history: null, projection: null, howItLoses: ['PLAYER_IDENTITY_UNRESOLVED'] });
    expect(vi.mocked(getNBAPlayerGameLogs).mock.calls.map(call => call[0])).toEqual([10]);
  });

  it('isolates rejected logs and retains later games without inventing history', async () => {
    vi.mocked(getNBAPlayerGameLogs).mockRejectedValueOnce(new Error('Player logs unavailable'));
    const summary = await runNBAFinderDeepSearch('2026-10-18');
    expect(summary).toMatchObject({ gamesAnalyzed: 2, rawPropsTotal: 3, propsAnalyzed: 3 });
    expect(summary.nbaCandidates.find(candidate => candidate.playerId === 10)).toMatchObject({ projection: null, history: { windows: { season: { total: 0 } } } });
    expect(summary.nbaCandidates.find(candidate => candidate.playerId === 20)).toBeDefined();
    expect(vi.mocked(getNBAPlayerGameLogs).mock.calls.map(call => call[0])).toEqual([10, 20]);
  });
});

describe('NBA model observation merging', () => {
  it('fills partial summaries while preserving game-log stats and ignores season or phase conflicts', () => {
    const gameLog = { gameId: 'shared', date: '2026-01-01T20:00:00.000Z', season: 2026, phase: 'REGULAR' as const,
      opponent: 'Opponent', opponentAbbreviation: 'OPP', homeAway: 'home' as const, result: 'W',
      stats: { points: 18, assists: 6, minutes: 30 } };
    const partialGame = fixtureGame(1, { gameId: 'shared', seasonId: '2026', phase: 'REGULAR' });
    partialGame.teams[0].players = [fixturePlayer(10, { stats: fixtureStats({ points: 20, assists: null, fga: 17 }) })];
    const merged = mergeModelObservations([gameLog], fixtureEnvironment([partialGame]).snapshot, 10, 1);

    expect(merged).toHaveLength(1);
    expect(merged[0].log.stats).toMatchObject({ points: 20, assists: 6, minutes: 30, fieldGoalsAttempted: 17 });

    const conflictingGame = fixtureGame(1, { gameId: 'shared', seasonId: '2025', phase: 'POSTSEASON' });
    conflictingGame.teams[0].players = [fixturePlayer(10)];
    const conflict = mergeModelObservations([gameLog], fixtureEnvironment([conflictingGame]).snapshot, 10, 1);
    expect(conflict).toEqual([{ log: gameLog, season: 2026, phase: 'REGULAR', source: 'ESPN_PLAYER_GAMELOG' }]);
  });
});