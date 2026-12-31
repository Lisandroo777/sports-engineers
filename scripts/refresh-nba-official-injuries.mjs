import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const dateArg = process.argv.find(arg => arg.startsWith('--date='));
const outputArg = process.argv.find(arg => arg.startsWith('--output='));
const slateDate = dateArg?.slice('--date='.length);
const output = outputArg?.slice('--output='.length);
if (!/^\d{4}-\d{2}-\d{2}$/.test(slateDate ?? '') || !output?.startsWith('/private/tmp/')) {
  throw new Error('NBA_INJURY_REFRESH_DATE_AND_PRIVATE_OUTPUT_REQUIRED');
}
const hook = installLocalTypeScriptLoader();
try {
  const { easternTimestamp, extractOfficialPdf, parseOfficialItems } = await import('../lib/nba/intelligence/adapters/officialInjuries.ts');
  const { bindCurrentOfficialInjuries } = await import('../lib/nba/intelligence/currentOfficialInjuries.ts');
  const read = async (url, accept, limit) => {
    const response = await fetch(url, { method: 'GET', headers: { accept }, redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!response.ok || response.redirected) throw new Error(`NBA_PUBLIC_FETCH_FAILED:${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > limit) throw new Error('NBA_PUBLIC_RESPONSE_SIZE_INVALID');
    return bytes;
  };
  const index = await read('https://www.nba.com/players/injury-report', 'text/html', 2_000_000);
  const urls = [...new Set(index.toString('utf8').match(/https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf/g) ?? [])];
  const reports = urls.flatMap(url => {
    const match = /Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf$/.exec(url);
    if (!match || match[1] !== slateDate) return [];
    const time = easternTimestamp(match[1], Number(match[2]) % 12 + (match[4] === 'PM' ? 12 : 0), Number(match[3]));
    return time && Date.parse(time) <= Date.now() ? [{ url, time }] : [];
  }).sort((left, right) => Date.parse(right.time) - Date.parse(left.time));
  if (!reports.length) throw new Error('NBA_OFFICIAL_INJURY_REPORT_NOT_FOUND');
  const pdf = await read(reports[0].url, 'application/pdf', 5_000_000);
  const parsed = parseOfficialItems(await extractOfficialPdf(pdf));
  if (parsed.reportedAt !== reports[0].time || parsed.issues.length) throw new Error('NBA_OFFICIAL_INJURY_PDF_INVALID');
  const scoreboardUrl = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${slateDate.replaceAll('-', '')}`;
  const scoreBytes = await read(scoreboardUrl, 'application/json', 2_000_000);
  const scoreboardObservedAt = new Date().toISOString();
  const scoreboard = JSON.parse(scoreBytes.toString('utf8'));
  const aliases = { NY: 'NYK', SA: 'SAS', UTAH: 'UTA', NO: 'NOP', GS: 'GSW', WSH: 'WAS' };
  const targets = [];
  for (const event of scoreboard.events ?? []) {
    const status = event.status?.type;
    const competitors = event.competitions?.[0]?.competitors ?? [];
    const home = competitors.find(row => row.homeAway === 'home')?.team;
    const away = competitors.find(row => row.homeAway === 'away')?.team;
    if (status?.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || status.completed !== false
      || Date.parse(event.date) <= Date.now() || !home?.id || !away?.id || !home.abbreviation || !away.abbreviation) continue;
    const code = team => aliases[team.abbreviation] ?? team.abbreviation;
    targets.push({ gameId: String(event.id), slateDate, tipoff: event.date, matchup: `${code(away)}@${code(home)}`,
      teams: [{ teamId: Number(away.id), reportName: away.displayName }, { teamId: Number(home.id), reportName: home.displayName }] });
  }
  if (!targets.length) throw new Error('NBA_OFFICIAL_INJURY_NO_PREGAME_TARGETS');
  const teams = new Map(targets.flatMap(target => target.teams.map(team => [team.teamId, team])));
  const identities = [];
  const rosterSources = [];
  for (const team of teams.values()) {
    const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${team.teamId}/roster`;
    const bytes = await read(url, 'application/json', 1_000_000);
    const roster = JSON.parse(bytes.toString('utf8'));
    if (Number(roster.team?.id) !== team.teamId || !Array.isArray(roster.athletes)) throw new Error('NBA_OFFICIAL_INJURY_ROSTER_MISMATCH');
    const observedAt = new Date().toISOString();
    const athletes = roster.athletes.flatMap(item => Array.isArray(item?.items) ? item.items : [item]);
    for (const athlete of athletes) {
      const espnId = Number(athlete.id);
      if (!Number.isSafeInteger(espnId) || espnId <= 0 || !athlete.fullName || !athlete.firstName || !athlete.lastName) continue;
      identities.push({ espnId, nbaId: null, name: athlete.fullName, aliases: [`${athlete.lastName}, ${athlete.firstName}`],
        teamId: team.teamId, validFrom: observedAt, validTo: null });
    }
    rosterSources.push({ teamId: team.teamId, url, observedAt, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  const observedAt = new Date().toISOString();
  const games = bindCurrentOfficialInjuries({ parsed, observedAt, targets, identities });
  const rows = games.flatMap(game => game.rows);
  const unboundReportRows = parsed.rows.filter(row => row.gameDate === slateDate
    && !targets.some(target => target.matchup === row.matchup));
  const report = { schema: 'deepside-current-official-injury-binding/1', slateDate, observedAt,
    source: { url: reports[0].url, reportedAt: parsed.reportedAt, sha256: createHash('sha256').update(pdf).digest('hex') },
    scoreboard: { url: scoreboardUrl, observedAt: scoreboardObservedAt, sha256: createHash('sha256').update(scoreBytes).digest('hex') },
    rosterSources, games, unboundReportRows,
    counts: { games: games.length, namedRows: rows.filter(row => row.playerName).length,
      matched: rows.filter(row => row.identity === 'MATCHED').length,
      unresolved: rows.filter(row => row.identity === 'UNRESOLVED').length,
      teamSubmissions: rows.filter(row => row.identity === 'TEAM_SUBMISSION').length,
      unboundReportRows: unboundReportRows.length },
    limitations: ['Absence from a report does not verify availability.', 'Roster and PDF hashes do not independently authenticate player identity.',
      'Starting lineup and minutes are not confirmed by an injury designation.'] };
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ output, observedAt, reportedAt: parsed.reportedAt, counts: report.counts, paidRequests: 0 }));
} finally { hook.deregister(); }