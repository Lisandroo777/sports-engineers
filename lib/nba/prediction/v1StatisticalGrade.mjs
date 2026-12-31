import { createHash } from 'node:crypto';

const statLabels = {
  points: ['PTS'], rebounds: ['REB'], assists: ['AST'], '3pm': ['3PM'],
  steals: ['STL'], blocks: ['BLK'], turnovers: ['TO'],
  pra: ['PTS', 'REB', 'AST'], pr: ['PTS', 'REB'], pa: ['PTS', 'AST'], ra: ['REB', 'AST'],
};

export async function fetchNBAV1FinalSummary(game, fetcher = fetch) {
  if (!/^[0-9]+$/.test(game?.gameId ?? '') || !Number.isFinite(Date.parse(game.scheduledStart ?? ''))
    || Date.now() <= Date.parse(game.scheduledStart)) throw new Error('NBA_V1_GRADE_GAME_NOT_STARTED');
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${game.gameId}`;
  const response = await fetcher(url, { method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok || response.redirected || response.url !== url || !response.body) throw new Error('NBA_V1_GRADE_SOURCE_UNAVAILABLE');
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 2000000) throw new Error('NBA_V1_GRADE_SOURCE_TOO_LARGE');
    chunks.push(Buffer.from(chunk));
  }
  if (!length) throw new Error('NBA_V1_GRADE_SOURCE_UNAVAILABLE');
  return { bytes: Buffer.concat(chunks), observedAt: new Date().toISOString(), sourceUrl: url };
}

export function gradeNBAV1StatisticalOutcome({ candidate, game, summaryBytes, observedAt }) {
  if (!candidate || !game || !Buffer.isBuffer(summaryBytes) || summaryBytes.length === 0 || summaryBytes.length > 2000000
    || !/^[0-9]+$/.test(game.gameId ?? '') || candidate.gameId !== game.gameId
    || candidate.eventId !== game.eventId || !Number.isSafeInteger(candidate.playerId) || candidate.playerId <= 0
    || !['over', 'under'].includes(candidate.side) || !Number.isFinite(candidate.line)
    || !statLabels[candidate.market] || !Number.isFinite(Date.parse(observedAt))
    || !Number.isFinite(Date.parse(game.scheduledStart)) || Date.parse(observedAt) <= Date.parse(game.scheduledStart)) {
    throw new Error('NBA_V1_GRADE_IDENTITY_INVALID');
  }
  const summary = JSON.parse(summaryBytes.toString('utf8'));
  const competitions = summary.header?.competitions;
  if (summary.header?.id !== game.gameId || !Array.isArray(competitions) || competitions.length !== 1) throw new Error('NBA_V1_GRADE_GAME_MISMATCH');
  const competition = competitions[0];
  if (competition.id !== game.gameId || Date.parse(competition.date ?? '') !== Date.parse(game.scheduledStart)
    || competition.status?.type?.completed !== true || competition.status.type.state !== 'post'
    || competition.status.type.name !== 'STATUS_FINAL') throw new Error('NBA_V1_GRADE_NOT_FINAL');
  const teams = competition.competitors ?? [];
  const home = teams.filter(row => row.homeAway === 'home');
  const away = teams.filter(row => row.homeAway === 'away');
  if (teams.length !== 2 || home.length !== 1 || away.length !== 1 || home[0].team?.displayName !== game.home
    || away[0].team?.displayName !== game.away || !home[0].team?.id || !away[0].team?.id
    || home[0].team.id === away[0].team.id || ![game.home, game.away].includes(candidate.team)) {
    throw new Error('NBA_V1_GRADE_TEAM_MISMATCH');
  }
  const playerTeam = candidate.team === game.home ? home[0].team : away[0].team;
  const rows = (summary.boxscore?.players ?? []).flatMap(team => (team.statistics ?? []).flatMap(group =>
    (group.athletes ?? []).filter(row => row.athlete?.id === String(candidate.playerId)).map(row => ({ team: team.team, group, row }))));
  if (rows.length !== 1 || rows[0].team?.id !== playerTeam.id || rows[0].team?.displayName !== candidate.team
    || rows[0].row.athlete?.displayName !== candidate.playerName) throw new Error('NBA_V1_GRADE_PLAYER_MISMATCH');
  const { row, group } = rows[0];
  if (row.didNotPlay !== false) return { status: 'UNGRADABLE', reason: 'PARTICIPATION_UNVERIFIED', sportsbookSettlement: 'UNVERIFIED' };
  const labels = group.labels;
  if (!Array.isArray(labels) || !Array.isArray(row.stats) || labels.filter(label => label === 'MIN').length !== 1) {
    throw new Error('NBA_V1_GRADE_STAT_UNAVAILABLE');
  }
  const minutes = row.stats[labels.indexOf('MIN')];
  if (typeof minutes !== 'string' || !/^(?:\d+|\d+:\d{2})$/.test(minutes) || Number(minutes.split(':')[0]) <= 0) {
    return { status: 'UNGRADABLE', reason: 'PARTICIPATION_UNVERIFIED', sportsbookSettlement: 'UNVERIFIED' };
  }
  const values = statLabels[candidate.market].map(label => {
    if (labels.filter(value => value === label).length !== 1) throw new Error('NBA_V1_GRADE_STAT_UNAVAILABLE');
    const raw = row.stats[labels.indexOf(label)];
    if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error('NBA_V1_GRADE_STAT_UNAVAILABLE');
    return Number(raw);
  });
  const actual = values.reduce((sum, value) => sum + value, 0);
  const grade = actual === candidate.line ? 'PUSH' : (candidate.side === 'over' ? actual > candidate.line : actual < candidate.line) ? 'WIN' : 'LOSS';
  return { status: 'GRADED', grade, actual, observedAt, source: 'ESPN_PUBLIC_SUMMARY',
    sourceUrl: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${game.gameId}`,
    sourceSha256: createHash('sha256').update(summaryBytes).digest('hex'), sportsbookSettlement: 'UNVERIFIED' };
}