import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const planDir = process.argv[2];
if (!planDir?.startsWith('/private/tmp/') || fs.realpathSync(planDir) !== planDir) throw new Error('NBA_PRE_BUNDLE_PLAN_REQUIRED');
const plan = JSON.parse(fs.readFileSync(path.join(planDir, 'plan.json'), 'utf8'));
const outputDir = path.join(planDir, `pre-acquisition-${new Date().toISOString().replaceAll(':', '-')}`);
fs.mkdirSync(outputDir, { mode: 0o700 });

const dates = plan.slateDate.replaceAll('-', '');
const scoreboard = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${dates}`, {
  headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000),
});
if (!scoreboard.ok) throw new Error('NBA_PRE_BUNDLE_SCOREBOARD_FAILED');
const bytes = Buffer.from(await scoreboard.arrayBuffer());
const body = JSON.parse(bytes.toString('utf8'));

const teams = new Map();
const bindings = plan.games.map(game => {
  const event = (body.events || []).find(item => String(item.id) === String(game.gameId));
  const competition = event?.competitions?.[0];
  const competitors = competition?.competitors || [];
  const home = competitors.find(row => row.homeAway === 'home')?.team;
  const away = competitors.find(row => row.homeAway === 'away')?.team;
  if (!event || !home?.id || !away?.id || home.displayName !== game.home || away.displayName !== game.away) {
    throw new Error(`NBA_PRE_BUNDLE_GAME_UNBOUND:${game.gameId}`);
  }
  teams.set(home.id, { teamId: Number(home.id), name: home.displayName, abbreviation: home.abbreviation });
  teams.set(away.id, { teamId: Number(away.id), name: away.displayName, abbreviation: away.abbreviation });
  return { gameId: game.gameId, eventId: game.eventId, scheduledStart: game.scheduledStart,
    home: { teamId: Number(home.id), name: home.displayName }, away: { teamId: Number(away.id), name: away.displayName } };
});

const rosters = [];
for (const team of teams.values()) {
  const response = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${team.teamId}/roster`, {
    headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`NBA_PRE_BUNDLE_ROSTER_FAILED:${team.teamId}`);
  const rosterBytes = Buffer.from(await response.arrayBuffer());
  const roster = JSON.parse(rosterBytes.toString('utf8'));
  const athletes = (roster.athletes || []).flatMap(group => Array.isArray(group.items) ? group.items : [group]);
  rosters.push({ teamId: team.teamId, name: team.name, observedAt: new Date().toISOString(),
    sha256: crypto.createHash('sha256').update(rosterBytes).digest('hex'),
    athletes: athletes.filter(player => Number.isInteger(Number(player.id)) && typeof player.fullName === 'string')
      .map(player => ({ espnPlayerId: Number(player.id), name: player.fullName, position: player.position?.name || null })) });
}

const lineupResponse = await fetch('https://www.nba.com/players/todays-lineups', {
  headers: { accept: 'text/html' }, redirect: 'error', signal: AbortSignal.timeout(15000),
});
if (!lineupResponse.ok) throw new Error('NBA_PRE_BUNDLE_LINEUP_FAILED');
const lineupBytes = Buffer.from(await lineupResponse.arrayBuffer());
const lineupClassification = 'PROJECTED_NOT_CONFIRMED';

const injuryIndex = await fetch('https://www.nba.com/players/injury-report', {
  headers: { accept: 'text/html' }, redirect: 'error', signal: AbortSignal.timeout(15000),
});
if (!injuryIndex.ok) throw new Error('NBA_PRE_BUNDLE_INJURY_INDEX_FAILED');
const injuryIndexText = await injuryIndex.text();
const injuryUrls = [...new Set(injuryIndexText.match(/https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_2026-11-28_\d{2}_\d{2}(?:AM|PM)\.pdf/g) || [])];
if (!injuryUrls.length) throw new Error('NBA_PRE_BUNDLE_INJURY_REPORT_NOT_FOUND');
const latestUrl = injuryUrls.at(-1);
const injuryPdfResponse = await fetch(latestUrl, {
  headers: { accept: 'application/pdf' }, redirect: 'error', signal: AbortSignal.timeout(15000),
});
if (!injuryPdfResponse.ok || injuryPdfResponse.redirected) throw new Error('NBA_PRE_BUNDLE_INJURY_PDF_FAILED');
const injuryPdf = Buffer.from(await injuryPdfResponse.arrayBuffer());

const bundle = { schema: 'deepside-nba-pre-acquisition-bundle/1', slateDate: plan.slateDate,
  planSha256: plan.planSha256, scopeSha256: plan.approvalScope.scopeSha256,
  observedAt: new Date().toISOString(), bindings, rosters,
  lineup: { classification: lineupClassification, sha256: crypto.createHash('sha256').update(lineupBytes).digest('hex'), bytes: lineupBytes.length,
    limitations: ['Projected lineup is not a confirmed starter or minute assignment', 'No minutes, usage or role claim is inferred'] },
  injury: { status: 'REFRESHED_NOT_YET_IDENTITY_BOUND', url: latestUrl,
    sha256: crypto.createHash('sha256').update(injuryPdf).digest('hex'), bytes: injuryPdf.length,
    confirmedRows: 0, projectedRows: 0, unresolvedRows: 0,
    limitation: 'Official PDF is retained, but exact player identities and team-membership binding require parse-time roster validation' },
  readyForFreshAcquisition: false,
  blockers: ['Official injury report refresh and exact identity binding', 'Player baseline and history preparation', 'Post-acquisition EV and qualification timing instrumentation'],
};
const outPath = path.join(outputDir, 'bundle.json');
fs.writeFileSync(outPath, JSON.stringify(bundle, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ status: 'PRE_ACQUISITION_BUNDLE_CREATED', outPath,
  games: bindings.length, teams: rosters.length, athletes: rosters.reduce((sum, team) => sum + team.athletes.length, 0),
  lineup: lineupClassification, readyForFreshAcquisition: false, paidRequests: 0 }, null, 2));
