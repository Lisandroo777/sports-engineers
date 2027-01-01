import { describe, expect, it } from 'vitest';
import { isNBAMatchupRequest } from './NBAMatchups';

describe('NBA matchup routing', () => {
  it('routes NBA requests and the legacy mock ID to the live NBA schedule', () => {
    expect(isNBAMatchupRequest('nba', '401909877')).toBe(true);
    expect(isNBAMatchupRequest(null, 'nba-1')).toBe(true);
  });

  it('leaves ordinary MLB matchup IDs on the MLB page', () => {
    expect(isNBAMatchupRequest(null, '745123')).toBe(false);
  });
});
