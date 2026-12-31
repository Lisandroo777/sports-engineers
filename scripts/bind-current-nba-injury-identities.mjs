import { createHash } from 'node:crypto';
import { closeSync, constants, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [evidenceDirectory, planDirectory] = process.argv.slice(2);
const fail = code => { throw new Error(code); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const teamCodes = { 'Atlanta Hawks': 'ATL', 'Boston Celtics': 'BOS', 'Brooklyn Nets': 'BKN',
  'Charlotte Hornets': 'CHA', 'Chicago Bulls': 'CHI', 'Cleveland Cavaliers': 'CLE', 'Dallas Mavericks': 'DAL',
  'Denver Nuggets': 'DEN', 'Detroit Pistons': 'DET', 'Golden State Warriors': 'GSW', 'Houston Rockets': 'HOU',
  'Indiana Pacers': 'IND', 'LA Clippers': 'LAC', 'Los Angeles Clippers': 'LAC', 'Los Angeles Lakers': 'LAL',
  'Memphis Grizzlies': 'MEM', 'Miami Heat': 'MIA', 'Milwaukee Bucks': 'MIL', 'Minnesota Timberwolves': 'MIN',
  'New Orleans Pelicans': 'NOP', 'New York Knicks': 'NYK', 'Oklahoma City Thunder': 'OKC', 'Orlando Magic': 'ORL',
  'Philadelphia 76ers': 'PHI', 'Phoenix Suns': 'PHX', 'Portland Trail Blazers': 'POR', 'Sacramento Kings': 'SAC',
  'San Antonio Spurs': 'SAS', 'Toronto Raptors': 'TOR', 'Utah Jazz': 'UTA', 'Washington Wizards': 'WAS' };
if (process.argv.length !== 4 || !evidenceDirectory?.startsWith(path.join(root, '.cache/nba-public-research/'))
  || !planDirectory?.startsWith(path.join(root, '.cache/nba-public-research/'))
  || realpathSync(evidenceDirectory) !== evidenceDirectory || realpathSync(planDirectory) !== planDirectory) {
  fail('NBA_IDENTITY_ARCHIVE_PATH_INVALID');
}
const evidence = JSON.parse(readFileSync(path.join(evidenceDirectory, 'research-evidence.json'), 'utf8'));
const plan = JSON.parse(readFileSync(path.join(planDirectory, 'plan.json'), 'utf8'));
if (evidence.slateDate !== plan.slateDate || evidence.officialInjuryReport?.sourceSha256 === undefined
  || plan.paidAuthorization !== 'NOT_GRANTED' || plan.retries !== 0 || !plan.games.length) fail('NBA_IDENTITY_INPUT_INVALID');
const bytesToSave = [];
const fetched = [];
for (const game of plan.games) {
  const score = JSON.parse(readFileSync(path.join(planDirectory, 'scoreboard.json'), 'utf8'));
  const event = score.events.find(item => item.id === game.gameId);
  if (!event || event.status?.type?.name !== 'STATUS_SCHEDULED' || event.status.type.state !== 'pre'
    || event.status.type.completed !== false || Date.parse(event.date) <= Date.now()) fail('NBA_IDENTITY_GAME_NOT_PREGAME');
  const competition = event.competitions?.[0];
  for (const side of ['home', 'away']) {
    const competitor = competition?.competitors?.find(item => item.homeAway === side);
    const team = competitor?.team;
    if (!team?.id || !team.abbreviation || !team.displayName) fail('NBA_IDENTITY_TEAM_UNRESOLVED');
    if (fetched.some(item => item.teamId === Number(team.id))) continue;
    const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${team.abbreviation.toLowerCase()}/roster`;
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/json' } });
    if (!response.ok || response.redirected || !response.body) fail('NBA_IDENTITY_ROSTER_UNAVAILABLE');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > 1_000_000) { await response.body.cancel(); fail('NBA_IDENTITY_ROSTER_TOO_LARGE'); }
      chunks.push(bytes);
    }
    const body = Buffer.concat(chunks);
    const roster = JSON.parse(body.toString('utf8'));
    if (!Array.isArray(roster.athletes) || Number(roster.team?.id) !== Number(team.id)) fail('NBA_IDENTITY_ROSTER_SCHEMA_INVALID');
    const athletes = roster.athletes.flatMap(item => Array.isArray(item?.items) ? item.items : [item]);
    const observedAt = new Date().toISOString();
    const identityEntries = athletes.filter(item => /^\d+$/.test(String(item?.id)) && item.firstName && item.lastName && item.fullName)
      .map(item => ({ espnId: Number(item.id), nbaId: null, name: item.fullName,
        aliases: [`${item.lastName}, ${item.firstName}`], teamId: Number(team.id), validFrom: observedAt, validTo: null }));
    fetched.push({ teamId: Number(team.id), team: team.displayName, abbreviation: team.abbreviation, url,
      observedAt, sha256: hash(body), byteLength: body.length, identities: identityEntries });
    bytesToSave.push({ name: `roster-${team.id}.json`, bytes: body });
  }
}

const hook = installLocalTypeScriptLoader();
let resolveIdentity;
try { ({ resolveIdentity } = await import('../lib/nba/intelligence/identity.ts')); }
finally { hook.deregister(); }
const teamAliases = { 'LA Clippers': 'Los Angeles Clippers' };
const boundGames = plan.games.map(game => {
  const matchup = `${teamCodes[game.away] ?? ''}@${teamCodes[game.home] ?? ''}`;
  const matchupRows = evidence.officialInjuryReport.rowsByMatchup?.[matchup] ?? [];
  const status = [];
  for (const row of matchupRows) {
    const matchingTeam = fetched.filter(item => item.team === row.teamName || teamAliases[item.team] === row.teamName
      || teamAliases[row.teamName] === item.team);
    if (matchingTeam.length !== 1) {
      status.push({ playerName: row.playerName, teamName: row.teamName, officialStatus: row.status,
        identity: 'UNRESOLVED', reason: 'Official team name did not uniquely match a dated roster.' });
      continue;
    }
    const team = matchingTeam[0];
    const resolved = resolveIdentity(row.playerName, team.teamId, plan.games.find(item => item.gameId === game.gameId)?.scheduledStart,
      team.identities);
    status.push({ playerName: row.playerName, teamName: row.teamName, officialStatus: row.status,
      reason: row.reason, reportPage: row.page, teamId: team.teamId,
      identity: resolved.playerId === null ? 'UNRESOLVED' : 'VERIFIED', espnPlayerId: resolved.playerId,
      identityReason: resolved.reason });
  }
  return { espnGameId: game.gameId, oddsProviderEventId: game.eventId, matchup: `${game.away}@${game.home}`,
    slateDate: plan.slateDate, startsAt: game.scheduledStart, observedAt: new Date().toISOString(), injuryRows: status };
});

const outputDirectory = path.join(evidenceDirectory, `identity-binding-${new Date().toISOString().replaceAll(':', '-')}`);
mkdirSync(outputDirectory, { mode: 0o700 });
for (const item of bytesToSave) {
  const fd = openSync(path.join(outputDirectory, item.name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, item.bytes); fsyncSync(fd); } finally { closeSync(fd); }
}
const bound = { schema: 'deepside-nba-injury-identity-binding/1', slateDate: plan.slateDate,
  sourceOrigin: 'NOT_AUTHENTICATED_OFFLINE',
  observedAt: new Date().toISOString(), injurySource: { url: evidence.officialInjuryReport.url,
    reportTime: evidence.officialInjuryReport.reportedAt, sha256: evidence.officialInjuryReport.sourceSha256 },
  rosterSources: fetched.map(source => ({ teamId: source.teamId, team: source.team,
    abbreviation: source.abbreviation, url: source.url, observedAt: source.observedAt,
    sha256: source.sha256, byteLength: source.byteLength })), games: boundGames,
  limitations: ['Only exact dated ESPN roster identities and exact surname-comma-given aliases are accepted.',
    'Unresolved or duplicate names remain unbound; no suffix stripping, fuzzy match, or inferred player identity is used.',
    'Official injury designations do not establish starting lineup, minutes, usage, or model eligibility.'] };
const outputBytes = Buffer.from(`${JSON.stringify(bound, null, 2)}\n`);
const outputFd = openSync(path.join(outputDirectory, 'injury-identity-bindings.json'),
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
try { writeSync(outputFd, outputBytes); fsyncSync(outputFd); } finally { closeSync(outputFd); }
console.log(JSON.stringify({ status: 'INJURY_IDENTITIES_BOUND_OR_EXPLICITLY_UNRESOLVED', outputDirectory,
  teams: fetched.length, games: boundGames.length, injuryRows: boundGames.reduce((sum, game) => sum + game.injuryRows.length, 0),
  verifiedPlayerIds: boundGames.flatMap(game => game.injuryRows).filter(row => row.identity === 'VERIFIED').length,
  unresolvedPlayerIds: boundGames.flatMap(game => game.injuryRows).filter(row => row.identity !== 'VERIFIED').length,
  paidRequests: 0, productionWrites: 0 }));