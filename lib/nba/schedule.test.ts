import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const siteFetch = vi.hoisted(() => vi.fn());
vi.mock('./client', () => ({ espnNBASiteFetch: siteFetch }));

import { getNBASchedule, normalizeNBAScheduleStatuses } from './schedule';
import { verifyNBAUpcomingGame, withNBAEligibilitySnapshot } from './gameEligibility';

const team = (id: string, displayName: string, abbreviation: string) => ({ id, displayName, abbreviation });

function event(id: string, date: string, awayName: string, homeName: string) {
  return {
    id,
    date,
    season: { year: 2027, type: 2, name: 'Regular Season' },
    competitions: [{
      competitors: [
        { homeAway: 'away' as const, team: team('17', awayName, 'AWY') },
        { homeAway: 'home' as const, team: team('2', homeName, 'HME') },
      ],
      status: { type: { completed: false } },
    }],
  };
}

describe('NBA date-specific schedule adapter', () => {
  beforeEach(() => siteFetch.mockReset());
  afterEach(() => vi.useRealTimers());

  it.each([
    ['2026-10-27', '20261027', 'Brooklyn Nets', 'Boston Celtics'],
    ['2026-10-28', '20261028', 'Miami Heat', 'Atlanta Hawks'],
  ])('requests only the selected scoreboard date %s', async (date, espnDate, away, home) => {
    siteFetch.mockResolvedValue({ events: [event('401909877', `${date}T23:30:00Z`, away, home)] });
    const games = await getNBASchedule(date);
    expect(siteFetch).toHaveBeenCalledExactlyOnceWith('scoreboard', { dates: espnDate }, 300);
    expect(games).toMatchObject([{
      id: '401909877',
      gameTime: `${date}T23:30:00Z`,
      phase: 'REGULAR',
      completed: false,
      awayTeam: { displayName: away },
      homeTeam: { displayName: home },
    }]);
  });

  it('uses the event-level completion flag when competition status is absent', async () => {
    const base = event('finished', '2026-10-27T20:00:00Z', 'Brooklyn Nets', 'Boston Celtics');
    siteFetch.mockResolvedValue({ events: [{
      ...base,
      status: { type: { name: 'STATUS_FINAL', state: 'post', completed: true } },
      competitions: [{ competitors: base.competitions[0].competitors }],
    }] });

    expect((await getNBASchedule('2026-10-27'))[0].completed).toBe(true);
  });

  it('keeps valid games when an unrelated scoreboard event is malformed', async () => {
    const valid = event('valid', '2026-10-27T23:30:00Z', 'Brooklyn Nets', 'Boston Celtics');
    siteFetch.mockResolvedValue({ events: [valid, { ...valid, id: 'malformed', competitions: [] }] });
    let statuses = new Map();
    const games = await getNBASchedule('2026-10-27', undefined, value => { statuses = value; });
    expect(games.map(game => game.id)).toEqual(['valid']);
    expect(statuses.get('valid')).toBe('UNKNOWN');
    expect(statuses.get('malformed')).toBe('UNKNOWN');
  });

  it('distinguishes scheduled, in-progress, canceled and unknown status without changing normalized evidence', async () => {
    const base = event('scheduled', '2026-10-27T23:30:00Z', 'Brooklyn Nets', 'Boston Celtics');
    const status = (name: string, state: string, completed: boolean) => ({ type: { name, state, completed } });
    const known = (id: string, name: string, state: string, completed: boolean) => ({
      ...base, id, status: status(name, state, completed),
      competitions: [{ ...base.competitions[0], status: status(name, state, completed) }],
    });
    const data = { events: [
      known('scheduled', 'STATUS_SCHEDULED', 'pre', false),
      known('started', 'STATUS_IN_PROGRESS', 'in', false),
      known('canceled', 'STATUS_CANCELED', 'pre', false),
      { ...base, id: 'unknown' },
      { ...base, id: 'conflict', status: status('STATUS_SCHEDULED', 'pre', false),
        competitions: [{ ...base.competitions[0], status: status('STATUS_CANCELED', 'pre', false) }] },
    ] };
    expect([...normalizeNBAScheduleStatuses(data)]).toEqual([
      ['scheduled', 'SCHEDULED'], ['started', 'IN_PROGRESS'], ['canceled', 'NOT_SCHEDULED'],
      ['unknown', 'UNKNOWN'], ['conflict', 'UNKNOWN'],
    ]);
    siteFetch.mockResolvedValue(data);
    const original = await getNBASchedule('2026-10-27');
    let statuses = new Map();
    const withStatuses = await getNBASchedule('2026-10-27', undefined, value => { statuses = value; });
    expect(withStatuses).toEqual(original);
    expect(statuses.get('canceled')).toBe('NOT_SCHEDULED');
  });

  it('rechecks uncached status, identity and start before acquisition', async () => {
    vi.setSystemTime(new Date('2026-10-27T18:00:00Z'));
    const raw = event('401909877', '2026-10-27T23:30:00Z', 'Brooklyn Nets', 'Boston Celtics');
    const scheduled = { type: { name: 'STATUS_SCHEDULED', state: 'pre', completed: false } };
    const live = { ...raw, status: scheduled, competitions: [{ ...raw.competitions[0], status: scheduled }] };
    siteFetch.mockResolvedValue({ events: [live] });
    const expected = (await getNBASchedule('2026-10-27'))[0];
    expect(await verifyNBAUpcomingGame('2026-10-27', expected)).toBe(true);
    expect(siteFetch).toHaveBeenLastCalledWith('scoreboard', { dates: '20261027' }, 0);
    const canceled = { type: { name: 'STATUS_CANCELED', state: 'pre', completed: false } };
    siteFetch.mockResolvedValue({ events: [{ ...live, status: canceled, competitions: [{ ...live.competitions[0], status: canceled }] }] });
    expect(await verifyNBAUpcomingGame('2026-10-27', expected)).toBe(false);
    siteFetch.mockResolvedValue({ events: [{ ...live, date: '2026-10-28T00:00:00Z' }] });
    expect(await verifyNBAUpcomingGame('2026-10-27', expected)).toBe(false);
  });

  it('shares one official schedule read only within a discovery operation', async () => {
    vi.setSystemTime(new Date('2026-10-27T18:00:00Z'));
    const raw = event('401909877', '2026-10-27T23:30:00Z', 'Brooklyn Nets', 'Boston Celtics');
    const scheduled = { type: { name: 'STATUS_SCHEDULED', state: 'pre', completed: false } };
    const live = { ...raw, status: scheduled, competitions: [{ ...raw.competitions[0], status: scheduled }] };
    siteFetch.mockResolvedValue({ events: [live] });
    const expected = (await getNBASchedule('2026-10-27'))[0];
    siteFetch.mockClear();
    await withNBAEligibilitySnapshot(async () => {
      expect(await Promise.all([verifyNBAUpcomingGame('2026-10-27', expected),
        verifyNBAUpcomingGame('2026-10-27', expected)])).toEqual([true, true]);
    });
    expect(siteFetch).toHaveBeenCalledTimes(1);
    const canceled = { type: { name: 'STATUS_CANCELED', state: 'pre', completed: false } };
    siteFetch.mockResolvedValue({ events: [{ ...live, status: canceled, competitions: [{ ...live.competitions[0], status: canceled }] }] });
    expect(await verifyNBAUpcomingGame('2026-10-27', expected)).toBe(false);
    expect(siteFetch).toHaveBeenCalledTimes(2);
  });
});
