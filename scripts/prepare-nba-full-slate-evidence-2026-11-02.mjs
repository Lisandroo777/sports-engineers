import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createEvidenceBoundary, injuryIdentity } from './check-nba-free-evidence-local.mjs';

const date = '2026-11-02';
const base = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const scoreboardURL = `${base}/scoreboard?dates=20261102&limit=100`;
const injuriesURL = `${base}/injuries`;
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const eastern = value => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));

export function summarize(scoreboard, injuries, asOf) {
  const feedTime = iso(injuries?.timestamp);
  const age = feedTime ? Date.parse(asOf) - Date.parse(feedTime) : null;
  const feedState = !injuries ? 'UNAVAILABLE' : !Array.isArray(injuries.injuries) || age === null ? 'MALFORMED'
    : age < 0 ? 'FUTURE_TIMESTAMP' : age > 6 * 3600000 ? 'STALE' : 'CURRENT_SECONDARY_ONLY';
  const events = Array.isArray(scoreboard?.events) ? scoreboard.events : [];
  const games = [];
  const excludedEvents = [];
  for (const event of events) {
    const competition = event.competitions?.[0];
    const startsAt = iso(competition?.date ?? event.date);
    if (!startsAt || eastern(startsAt) !== date) {
      excludedEvents.push({ gameId: event.id ?? null, startsAt, reason: 'UNKNOWN_OR_DIFFERENT_EASTERN_DATE' });
      continue;
    }
    const teams = (competition?.competitors ?? []).map(entry => ({
      teamId: /^\d+$/.test(String(entry.team?.id ?? '')) ? String(entry.team.id) : null,
      name: entry.team?.displayName ?? null, side: entry.homeAway ?? null,
    }));
    const identityVerified = /^\d+$/.test(String(event.id ?? '')) && teams.length === 2
      && teams.every(team => team.teamId && team.name) && new Set(teams.map(team => team.teamId)).size === 2
      && ['home', 'away'].every(side => teams.filter(team => team.side === side).length === 1);
    games.push({ gameId: event.id ?? null, name: event.name ?? null, startsAt,
      identityState: identityVerified ? 'SCOREBOARD_CONFIRMED_ESPN_IDS' : 'UNKNOWN',
      state: competition?.status?.type?.name ?? event.status?.type?.name ?? null,
      teams: teams.map(team => {
        const groups = identityVerified && Array.isArray(injuries?.injuries)
          ? injuries.injuries.filter(group => String(group.id) === team.teamId) : [];
        const rows = groups.flatMap(group => Array.isArray(group.injuries) ? group.injuries : []);
        return { ...team, officialInjuryStatus: 'UNCONFIRMED', lineup: 'UNCONFIRMED',
          secondaryCoverage: !identityVerified ? 'TEAM_IDENTITY_UNKNOWN' : feedState !== 'CURRENT_SECONDARY_ONLY' ? feedState
            : !groups.length ? 'TEAM_NOT_LISTED_NO_CLEARANCE' : !rows.length ? 'EMPTY_NO_CLEARANCE' : 'SECONDARY_ROWS_PRESENT',
          secondaryReports: rows.map(row => {
            const reportedAt = iso(row.date);
            const reportAge = reportedAt ? Date.parse(asOf) - Date.parse(reportedAt) : null;
            const playerId = injuryIdentity(row.athlete);
            return { playerId, player: row.athlete?.displayName ?? row.athlete?.fullName ?? null,
              status: row.status ?? null, reportedAt, rawReportedAt: row.date ?? null,
              reportState: reportAge === null ? 'UNDATED' : reportAge < 0 ? 'FUTURE_TIMESTAMP' : reportAge > 48 * 3600000 ? 'STALE' : 'CURRENT_SECONDARY_ONLY',
              identityState: !playerId ? 'UNKNOWN' : 'ESPN_ID_ONLY_NOT_DATED_ROSTER_VERIFIED',
              explicitAthleteTeamId: row.athlete?.team?.id ?? null,
              applicability: 'NOT_VERIFIED_FOR_TARGET_GAME', clearance: false };
          }), clearance: false };
      }), officialReport: 'UNCONFIRMED', confirmedLineup: false, clearance: false });
  }
  const declaredCount = scoreboard?.leagues?.[0]?.calendarType === 'whitelist' ? null : scoreboard?.events?.length ?? null;
  return { asOf, targetEasternDate: date, scoreboardAvailable: Array.isArray(scoreboard?.events),
    scoreboardProviderTimestamp: iso(scoreboard?.timestamp), returnedEventCount: declaredCount,
    fullReturnedSlateInspected: true, upstreamSlateCompleteness: 'NOT_INDEPENDENTLY_VERIFIED',
    injuryFeed: { source: injuriesURL, providerTimestamp: feedTime, state: feedState },
    gameCount: games.length, confirmedOfficialReports: 0, confirmedLineups: 0, games, excludedEvents,
    unresolved: ['No sourced exact official injury-index URL exists in the source registry; the season URL found locally is a test fixture only.',
      'Official robots read-only inspection does not establish permitted retention/use. No AccessGrant created or changed; collector remains disabled.',
      'No official PDF collected; all official injury statuses and game-specific starting lineups remain UNCONFIRMED.',
      'ESPN injuries are secondary, not game-specific by default. Player identities are not dated-roster verified.',
      'A missing team/player, empty feed, roster membership or stale report never establishes availability or medical clearance.'] };
}

function selfTest() {
  const teams = [{ homeAway: 'away', team: { id: '25', displayName: 'Oklahoma City Thunder' } },
    { homeAway: 'home', team: { id: '5', displayName: 'Cleveland Cavaliers' } }];
  const scoreboard = { events: Array.from({ length: 9 }, (_, index) => ({ id: String(100 + index),
    date: '2026-11-03T00:00:00Z', competitions: [{ competitors: teams }] })) };
  const result = summarize(scoreboard, { timestamp: '2026-11-02T20:00:00Z', injuries: [] }, '2026-11-02T20:01:00Z');
  assert.equal(result.gameCount, 9);
  assert.ok(result.games.every(game => game.identityState === 'SCOREBOARD_CONFIRMED_ESPN_IDS' && !game.clearance && !game.confirmedLineup));
  assert.equal(result.games[0].teams[0].secondaryCoverage, 'TEAM_NOT_LISTED_NO_CLEARANCE');
  assert.equal(summarize(scoreboard, null, result.asOf).injuryFeed.state, 'UNAVAILABLE');
  assert.equal(summarize(scoreboard, { timestamp: '2026-11-01T00:00:00Z', injuries: [] }, result.asOf).injuryFeed.state, 'STALE');
  assert.equal(summarize({ events: [{ id: '1', date: '2026-11-03T00:00:00Z' }] }, null, result.asOf).games[0].identityState, 'UNKNOWN');
  console.log('PASS: full returned slate, missing teams, stale/unavailable feed, unknown identities and no clearance');
}

async function run() {
  const startedAt = new Date().toISOString();
  assert.equal(eastern(startedAt), date, 'Run only on the authorized Eastern date');
  const boundary = createEvidenceBoundary(globalThis.fetch);
  const scoreboard = await boundary.read(scoreboardURL);
  const injuries = await boundary.read(injuriesURL);
  const completedAt = new Date().toISOString();
  assert.equal(boundary.receipts.length, 2);
  assert.equal(boundary.receipts.filter(receipt => receipt.url === injuriesURL).length, 1);
  const report = { mode: 'LOCAL_VALIDATION_PREPARATION_ONLY', startedAt, completedAt,
    officialRequestsByThisScript: 0, officialReadOnlyToolInspections: ['https://official.nba.com/robots.txt', 'https://ak-static.cms.nba.com/robots.txt'],
    officialRobotsInspection: { transport: 'fetch_webpage', exactFetchedAt: null,
      note: 'Tool returned robots text but no retrieval timestamps or HTTP metadata; do not substitute script timestamps.',
      wildcardRules: 'Disallows wp-admin, comments/feed, plugins, uploads, related-tags, readme, refer and query paths; Crawl-Delay 1. No explicit wildcard disallow for registered injury index/PDF path prefixes.',
      retainedOfficialDocument: false, termsPermission: 'UNRESOLVED', accessGrantCreated: false },
    networkRequestsByThisScript: 2, espnInjuryRequests: 1, paidRequests: 0, credentialsRead: false,
    productionWrites: 0, officialDocumentStorageWrites: 0, frozenOrCoreFilesChanged: false,
    sources: boundary.receipts.map(({ raw, ...receipt }) => ({ ...receipt, rawRetained: false,
      hashScope: 'Existing boundary SHA-256 of sanitized parsed JSON, not original response bytes' })),
    ...summarize(scoreboard, injuries, completedAt) };
  const directory = fileURLToPath(new URL(`../reports/nba-v2/full-slate-free-preparation-${completedAt.replace(/[:.]/g, '-')}/`, import.meta.url));
  await mkdir(directory, { recursive: false });
  await writeFile(`${directory}/report.json`, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
  console.log(JSON.stringify({ directory, ...report }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.ok(process.argv.length === 2 || process.argv[2] === '--self-test');
  if (process.argv[2] === '--self-test') selfTest();
  else await run();
}