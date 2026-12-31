import fs from 'node:fs';
import { COMBINATION_MARKETS, summarizeCombination } from './nba-baseline-observations.mjs';

const json = async (url) => {
  const response = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`NBA_BASELINE_HTTP_${response.status}`);
  return response.json();
};

const dateArg = process.argv.find(arg => arg.startsWith('--date='));
const slateDate = dateArg ? dateArg.slice('--date='.length) : new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());
if (!/^\d{4}-\d{2}-\d{2}$/.test(slateDate) || !Number.isFinite(Date.parse(`${slateDate}T00:00:00Z`))
  || new Date(`${slateDate}T00:00:00Z`).toISOString().slice(0, 10) !== slateDate) throw new Error('NBA_BASELINE_DATE_INVALID');
const [year, month] = slateDate.split('-').map(Number);
const season = month >= 10 ? year + 1 : year;
const slate = await json(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${slateDate.replaceAll('-', '')}`);
const schedule = (slate.events ?? []).map(event => {
  const competition = event.competitions?.[0];
  const home = competition?.competitors?.find(row => row.homeAway === 'home')?.team;
  const away = competition?.competitors?.find(row => row.homeAway === 'away')?.team;
  return { gameId: String(event.id), tipoff: event.date,
    status: event.status?.type?.name ?? null, homeTeamId: Number(home?.id), homeTeam: home?.displayName,
    awayTeamId: Number(away?.id), awayTeam: away?.displayName };
}).filter(game => Number.isSafeInteger(game.homeTeamId) && Number.isSafeInteger(game.awayTeamId)
  && game.status === 'STATUS_SCHEDULED' && game.homeTeam && game.awayTeam
  && Date.parse(game.tipoff) > Date.now());

const marketStats = { points: 'points', rebounds: 'totalRebounds', assists: 'assists', '3pm': 'threePointFieldGoalsMade', blocks: 'blocks', steals: 'steals', turnovers: 'turnovers' };
const baselines = [];
const failures = [];
const associations = new Set();
const preparedHistories = [];
const outputArg = process.argv.find(arg => arg.startsWith('--output='));
if (!outputArg || !outputArg.slice('--output='.length).startsWith('/private/tmp/')) {
  throw new Error('NBA_BASELINE_OUTPUT_PRIVATE_PATH_REQUIRED');
}
const outputPath = outputArg.slice('--output='.length);

for (const game of schedule) {
  const teamPairs = [
    [game.homeTeamId, game.homeTeam, game.awayTeamId, game.awayTeam],
    [game.awayTeamId, game.awayTeam, game.homeTeamId, game.homeTeam],
  ];
  for (const [teamId, teamName, opponentTeamId, opponentName] of teamPairs) {
    let roster;
    try { roster = await json(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${teamId}/roster`); }
    catch (error) { failures.push({ gameId: game.gameId, teamId, reason: error instanceof Error ? error.message : 'UNKNOWN' }); continue; }
    const athletes = (roster.athletes ?? []).flatMap(group => Array.isArray(group.items) ? group.items : [group]);
    for (const athlete of athletes) {
      const playerId = Number(athlete.id);
      if (!Number.isSafeInteger(playerId) || playerId <= 0 || typeof athlete.fullName !== 'string') continue;
      associations.add(JSON.stringify([playerId, teamId, opponentTeamId, game.gameId]));
      let logs;
      try { logs = await json(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${playerId}/gamelog?season=${season}`); }
      catch (error) { failures.push({ gameId: game.gameId, playerId, player: athlete.fullName, teamId, reason: error instanceof Error ? error.message : 'UNKNOWN' }); continue; }
      const observedAt = new Date().toISOString();
      const names = logs.names ?? [];
      const rows = [];
      for (const type of logs.seasonTypes ?? []) {
        if (!/regular season/i.test(type.displayName ?? '')) continue;
        for (const category of type.categories ?? []) {
          if (category.type !== 'event') continue;
          for (const event of category.events ?? []) {
            const eventMetadata = logs.events?.[event.eventId];
            const date = eventMetadata?.gameDate;
            if (!date || !event.eventId || !eventMetadata?.gameResult) continue;
            const values = Object.fromEntries(names.flatMap((name, index) => {
              const raw = event.stats?.[index];
              if (typeof raw !== 'string' || !/^\d+(?:\.\d+)?$/.test(raw.trim())) return [];
              return [[name, Number(raw)]];
            }));
            const threeIndex = names.indexOf('threePointFieldGoalsMade-threePointFieldGoalsAttempted');
            const threeRaw = event.stats?.[threeIndex];
            const threeMade = typeof threeRaw === 'string' && /^\d+-\d+$/.test(threeRaw) ? Number(threeRaw.split('-')[0]) : null;
            rows.push({ gameId: String(event.eventId), date, result: eventMetadata.gameResult,
              opponent: eventMetadata.opponent?.displayName ?? 'Data unavailable', opponentAbbreviation: eventMetadata.opponent?.abbreviation ?? '',
              homeAway: eventMetadata.atVs === '@' ? 'away' : 'home', minutes: values.minutes ?? null, points: values.points ?? null, totalRebounds: values.totalRebounds ?? null,
              assists: values.assists ?? null, threePointFieldGoalsMade: values.threePointFieldGoalsMade ?? threeMade,
              blocks: values.blocks ?? null, steals: values.steals ?? null, turnovers: values.turnovers ?? null });
          }
        }
      }
      rows.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
      const cutoff = Math.min(Date.parse(game.tipoff), Date.parse(observedAt));
      const pregame = rows.filter(row => Number.isFinite(Date.parse(row.date)) && Date.parse(row.date) < cutoff);
      const expiry = Math.min(Date.parse(game.tipoff), Date.parse(observedAt) + 5 * 60_000);
      preparedHistories.push({ playerId, teamId, opponentTeamId, gameId: game.gameId, tipoff: game.tipoff, observedAt,
        expiresAt: new Date(expiry).toISOString(), logs: pregame.map(row => ({ gameId: row.gameId, date: row.date,
          season, phase: 'REGULAR', result: row.result, opponent: row.opponent,
          opponentAbbreviation: row.opponentAbbreviation, homeAway: row.homeAway,
          stats: Object.fromEntries(Object.entries({ minutes: row.minutes, points: row.points, totalRebounds: row.totalRebounds,
            assists: row.assists, 'threePointFieldGoalsMade-threePointFieldGoalsAttempted': row.threePointFieldGoalsMade,
            blocks: row.blocks, steals: row.steals, turnovers: row.turnovers }).filter(([, value]) => Number.isFinite(value))) })) });
      for (const [market, stat] of Object.entries(marketStats)) {
        const values = pregame.map(row => row[stat]).filter(Number.isFinite);
        const mean = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
        const variance = values.length > 1 ? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1) : null;
        baselines.push({ playerId, player: athlete.fullName, teamId, teamName, opponentTeamId, opponentName,
          gameId: game.gameId, tipoff: game.tipoff, market, modelVersion: 'INDEPENDENT_ESPN_BASELINE_V1',
          expectedStat: mean, statStandardDeviation: variance == null ? null : Math.sqrt(variance), sampleSize: values.length,
          evidenceSource: 'ESPN_PUBLIC_GAMELOG', observedAt, qualification: 'UNVALIDATED_RESEARCH_ONLY' });
      }
      for (const market of Object.keys(COMBINATION_MARKETS)) {
        const summary = summarizeCombination(pregame, market);
        baselines.push({ playerId, player: athlete.fullName, teamId, teamName, opponentTeamId, opponentName,
          gameId: game.gameId, tipoff: game.tipoff, market, modelVersion: 'INDEPENDENT_ESPN_EMPIRICAL_COMBO_V1',
          expectedStat: summary.mean, statStandardDeviation: summary.variance == null ? null : Math.sqrt(summary.variance),
          sampleSize: summary.sampleSize, empiricalTotals: summary.totals,
          evidenceSource: 'ESPN_PUBLIC_GAMELOG', observedAt, qualification: 'UNVALIDATED_RESEARCH_ONLY' });
      }
    }
  }
}

const keys = new Set();
for (const baseline of baselines) {
  const key = JSON.stringify([baseline.playerId, baseline.teamId, baseline.opponentTeamId, baseline.gameId, baseline.market]);
  if (keys.has(key)) throw new Error('DUPLICATE_INDEPENDENT_BASELINE');
  keys.add(key);
}

const report = { schema: 'deepside-nba-independent-baseline-bundle/1', generatedAt: new Date().toISOString(),
  source: 'Independent ESPN schedule, roster and player game-log requests', slateDate, season, sportsbookRequests: 0,
  replayCandidateProbabilitiesUsed: false, replayCandidateEVUsed: false, scheduleGames: schedule.length,
  rosterPlayerGameAssociations: associations.size, baselineCount: baselines.length, uniqueKeys: keys.size,
  failures, preparedHistories, baselines };
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ report: outputPath, scheduleGames: schedule.length,
  rosterPlayerGameAssociations: associations.size, baselineCount: baselines.length, uniqueKeys: keys.size,
  failures: failures.length, sportsbookRequests: 0, replayCandidateProbabilitiesUsed: false, replayCandidateEVUsed: false }, null, 2));
