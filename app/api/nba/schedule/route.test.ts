import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({ siteFetch: vi.fn() }));
vi.mock('../../../../lib/nba/client', () => ({ espnNBASiteFetch: mock.siteFetch }));

import { GET } from './route';

describe('NBA schedule route status metadata', () => {
  beforeEach(() => mock.siteFetch.mockReset());

  it('returns normalized official statuses alongside scheduled matchups', async () => {
    const raw = [
      ['scheduled', 'STATUS_SCHEDULED', 'pre', false, '2026-12-16T23:00:00Z'],
      ['in-progress', 'STATUS_IN_PROGRESS', 'in', false, '2026-12-16T22:30:00Z'],
      ['canceled', 'STATUS_CANCELED', 'pre', false, '2026-12-16T23:15:00Z'],
      ['finished', 'STATUS_FINAL', 'post', true, '2026-12-16T20:00:00Z'],
    ].map(([id, name, state, completed, date]) => ({ id, date,
      status: { type: { name, state, completed } },
      competitions: [{ competitors: [
        { homeAway: 'home', team: { id: '1', name: 'Celtics', displayName: 'Boston Celtics', abbreviation: 'BOS' } },
        { homeAway: 'away', team: { id: '2', name: 'Wizards', displayName: 'Washington Wizards', abbreviation: 'WSH' } },
      ], status: { type: { name, state, completed } } }],
    }));
    mock.siteFetch.mockResolvedValue({ events: raw });

    const response = await GET(new Request('https://deep.test/api/nba/schedule?date=2026-12-16'));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const body = await response.json();
    expect(body.date).toBe('2026-12-16');
    expect(Number.isFinite(Date.parse(body.fetchedAt))).toBe(true);
    expect(body.data).toHaveLength(4);
    expect(body.statuses).toEqual({
      scheduled: 'SCHEDULED', 'in-progress': 'IN_PROGRESS', canceled: 'NOT_SCHEDULED', finished: 'NOT_SCHEDULED',
    });
    expect(mock.siteFetch).toHaveBeenCalledExactlyOnceWith('scoreboard', { dates: '20261216' }, 0);
  });

  it('rejects an invalid requested date instead of silently returning today', async () => {
    const response = await GET(new Request('https://deep.test/api/nba/schedule?date=2026-02-30'));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'INVALID_DATE' });
    expect(mock.siteFetch).not.toHaveBeenCalled();
  });
});