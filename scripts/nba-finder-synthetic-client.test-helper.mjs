import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';

if (process.env.NODE_ENV !== 'test' || process.env.NBA_SYNTHETIC_FINDER_FIXTURE !== '1') {
  throw new Error('NBA_SYNTHETIC_FINDER_DISABLED');
}
const plan = JSON.parse(readFileSync(path.join(process.argv[2], 'plan.json'), 'utf8'));
const source = `
import { appendFileSync } from 'node:fs';
import path from 'node:path';
const games = ${JSON.stringify(plan.games)};
const team = (name, id) => ({ id: String(id), displayName: name, name, abbreviation: 'SYN' });
const record = (endpoint, data) => {
  appendFileSync(path.join(path.dirname(process.argv[5]), 'finder-synthetic-public-fixtures.jsonl'),
    JSON.stringify({ classification: 'SYNTHETIC_TEST_FIXTURE', endpoint, observedAt: new Date().toISOString(), data }) + '\\n');
  return data;
};
export class NBADataUnavailableError extends Error {}
export async function espnNBASiteFetch(path) {
  if (path === 'scoreboard') return record('site/' + path, { events: games.map((game, index) => ({ id: game.gameId, date: game.scheduledStart,
    season: { year: 2027, type: 2, name: 'Regular Season' }, competitions: [{ status: { type: { completed: false } },
      competitors: [{ homeAway: 'home', team: team(game.home, 100 + index * 2) },
        { homeAway: 'away', team: team(game.away, 101 + index * 2) }] }] })) });
  const match = /^teams\\/(\\d+)\\/roster$/.exec(path);
  if (match) {
    const id = Number(match[1]);
    const index = Math.floor((id - 100) / 2);
    const game = games[index];
    if (!game) throw new Error('SYNTHETIC_TEAM_UNKNOWN');
    const name = id % 2 === 0 ? game.home : game.away;
    return record('site/' + path, { team: team(name, id), athletes: id % 2 === 0 ? [{ id: String(1000 + index), fullName: 'Synthetic Player ' + index }]
      : [{ id: String(2000 + index), fullName: 'Synthetic Opponent ' + index }] });
  }
  throw new Error('SYNTHETIC_SITE_DENIED');
}
export async function espnNBAWebFetch(path) {
  const match = /^common\\/v3\\/sports\\/basketball\\/nba\\/athletes\\/(\\d+)(\\/gamelog)?$/.exec(path);
  if (!match) throw new Error('SYNTHETIC_WEB_DENIED');
  const index = Number(match[1]) - 1000;
  const game = games[index];
  if (!game) throw new Error('SYNTHETIC_PLAYER_UNKNOWN');
  if (!match[2]) return record('web/' + path, { athlete: { id: match[1], fullName: 'Synthetic Player ' + index,
    position: { abbreviation: 'G' }, team: team(game.home, 100 + index * 2) } });
  const events = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [String(90000 + i),
    { gameDate: new Date(Date.now() - (i + 2) * 86400000).toISOString(), gameResult: 'W',
      season: { year: 2027, type: 2 }, opponent: { displayName: 'Synthetic Opponent', abbreviation: 'SYN' } }]));
  return record('web/' + path, { names: ['minutes', 'points'], events, seasonTypes: [{ displayName: '2027 Regular Season', categories: [{ type: 'event',
    events: Object.keys(events).map((id, i) => ({ eventId: id, stats: ['30', String(20 + i % 2)] })) }] }] });
}
`;
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/lib/nba/client.ts')) return { format: 'module', source, shortCircuit: true };
    return nextLoad(url, context);
  },
});