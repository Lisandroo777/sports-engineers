import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const MARKETS = ['points', 'rebounds', 'assists'];
export const SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
export const sha = text => createHash('sha256').update(text).digest('hex');
export const digest = value => sha(JSON.stringify(value));
export const instant = value => {
  assert.ok(typeof value === 'string' && Number.isFinite(Date.parse(value)), 'Invalid timestamp');
  return Date.parse(value);
};
export const id = value => {
  assert.ok(/^[1-9]\d*$/.test(String(value)), 'Invalid identity');
  return String(value);
};
export const easternDate = value => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(value));
export function scoreboardURL(date) {
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(date) && new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) === date, 'Invalid date');
  return `${SITE}/scoreboard?dates=${date.replaceAll('-', '')}&limit=100`;
}
export const summaryURL = gameId => `${SITE}/summary?event=${id(gameId)}`;

export function verifyReceipt(source, asOf, allowLegacySeed = false) {
  assert.equal(source.status, 200, 'Source HTTP failure');
  assert.equal(typeof source.body, 'string', 'Missing exact receipt body');
  assert.equal(sha(source.body), source.sha256, 'Source SHA mismatch');
  if (allowLegacySeed && source.completedAt == null) {
    assert.ok(source.reused === true && source.hashScope === 'Original audit sanitized parsed JSON; not original transport bytes'
      && /^https:\/\/site\.web\.api\.espn\.com\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+\/gamelog\?season=2027$/.test(source.url),
    'Only original sanitized seed receipts may lack terminal timestamps');
    assert.ok(instant(source.fetchedAt) <= instant(asOf), 'Future seed receipt');
    return JSON.parse(source.body);
  }
  assert.ok(instant(source.fetchedAt) <= instant(source.completedAt), 'Receipt terminal timestamp required');
  assert.ok(instant(source.completedAt) <= instant(asOf), 'Future receipt');
  return JSON.parse(source.body);
}

export function counts(state, playerId, cutoff = state.availableAsOf ?? state.fetchedAsOf) {
  instant(cutoff);
  return Object.fromEntries(MARKETS.map(market => [market, new Set(state.observations.filter(row =>
    row.playerId === String(playerId) && row.didNotPlay === false && Number.isFinite(row.minutes) && row.minutes >= 5
    && typeof row.stats[market] === 'number' && Number.isFinite(row.stats[market]) && row.stats[market] >= 0
    && instant(row.availableAt) <= instant(cutoff) && instant(row.startedAt) < instant(cutoff))
    .map(row => row.gameId)).size]));
}

export function mergeObservation(state, observation) {
  const previous = state.observations.find(row => row.playerId === observation.playerId && row.gameId === observation.gameId);
  if (previous) {
    const content = row => ({ playerId: row.playerId, gameId: row.gameId, teamId: row.teamId,
      startedAt: row.startedAt, didNotPlay: row.didNotPlay, minutes: row.minutes, stats: row.stats });
    assert.equal(digest(content(previous)), digest(content(observation)), 'CORRECTION_REVIEW_REQUIRED: conflicting game observation');
    return false;
  }
  state.observations.push(observation);
  return true;
}

export function addSource(state, source) {
  const previous = state.sources.find(row => row.url === source.url && row.sha256 === source.sha256
    && row.fetchedAt === source.fetchedAt && row.completedAt === source.completedAt);
  if (!previous) state.sources.push(source);
}

export function eventIdentity(event, date, season, receiptTime) {
  assert.equal((event.competitions ?? []).length, 1, 'Ambiguous competition');
  const competition = event.competitions[0];
  const gameId = id(event.id);
  if (competition.id != null) assert.equal(String(competition.id), gameId, 'Competition ID mismatch');
  const startedAt = competition.date ?? event.date;
  instant(startedAt);
  if (event.date) assert.equal(instant(event.date), instant(startedAt), 'Start mismatch');
  assert.equal(easternDate(startedAt), date, 'Scoreboard date mismatch');
  assert.equal(event.season?.year, season, 'Season mismatch');
  assert.equal(event.season?.type, 2, 'Nonregular game');
  const teamIds = (competition.competitors ?? []).map(team => id(team.team?.id));
  assert.equal(teamIds.length, 2, 'Missing teams');
  assert.equal(new Set(teamIds).size, 2, 'Duplicate teams');
  const status = competition.status?.type;
  const final = status?.completed === true && status.state === 'post' && status.name === 'STATUS_FINAL';
  if (final) assert.ok(instant(startedAt) < instant(receiptTime), 'Future completed event');
  if (event.status) assert.equal(event.status.type?.completed, status?.completed, 'Inconsistent completion');
  return { gameId, startedAt, teamIds, final, status: structuredClone(competition.status) };
}

export const aliases = { minutes: 'minutes', MIN: 'minutes', points: 'points', PTS: 'points',
  totalRebounds: 'totalRebounds', rebounds: 'totalRebounds', REB: 'totalRebounds', assists: 'assists', AST: 'assists' };
export function fieldNames(group) {
  const arrays = [group.keys, group.names, group.labels].filter(Array.isArray);
  assert.ok(arrays.length, 'Missing exact field mapping');
  const length = Math.max(...arrays.map(array => array.length));
  const names = Array.from({ length }, (_, index) => {
    const mapped = [...new Set(arrays.map(array => aliases[array[index]]).filter(Boolean))];
    assert.ok(mapped.length <= 1, 'Conflicting field mapping');
    return mapped[0] ?? `unknown-${index}`;
  });
  const recognized = names.filter(name => !name.startsWith('unknown-'));
  assert.equal(new Set(recognized).size, recognized.length, 'Duplicate exact stat field');
  return names;
}

function normalizeSummaryStats(names, values) {
  const raw = Object.fromEntries(names.map((name, index) => [name, values[index]]));
  const nonnegative = value => {
    if (!(typeof value === 'number' || typeof value === 'string' && value.trim() !== '')) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  const clock = typeof raw.minutes === 'string' && raw.minutes.includes(':');
  const match = clock ? raw.minutes.match(/^(\d+):(\d{2})$/) : null;
  const minutes = clock ? match && Number(match[2]) < 60 ? Number(match[1]) + Number(match[2]) / 60 : null : nonnegative(raw.minutes);
  const stat = value => { const parsed = nonnegative(value); return Number.isInteger(parsed) ? parsed : null; };
  return { minutes, points: stat(raw.points), rebounds: stat(raw.totalRebounds), assists: stat(raw.assists) };
}

export async function summaryObservations(state, event, scoreboard, source, asOf) {
  assert.equal(source.url, summaryURL(event.gameId), 'Summary URL identity mismatch');
  const raw = verifyReceipt(source, asOf);
  const header = raw.header;
  assert.equal(String(header?.id), event.gameId, 'Summary game ID mismatch');
  const summary = eventIdentity({ ...header, date: header.competitions?.[0]?.date }, easternDate(event.startedAt), state.season, source.completedAt);
  assert.ok(summary.final && event.final, 'Uncompleted summary');
  assert.equal(instant(summary.startedAt), instant(event.startedAt), 'Summary start mismatch');
  assert.deepEqual([...summary.teamIds].sort(), [...event.teamIds].sort(), 'Summary team mismatch');
  const competition = header.competitions[0];
  const completedAt = competition.completedAt ?? null;
  if (completedAt != null) assert.ok(instant(completedAt) >= instant(event.startedAt)
    && instant(completedAt) <= instant(source.completedAt), 'Invalid completion time');
  const knownAt = new Date(Math.max(instant(scoreboard.completedAt), instant(source.completedAt))).toISOString();
  const rows = new Map();
  const teams = new Set();
  for (const team of raw.boxscore?.players ?? []) {
    const teamId = id(team.team?.id);
    assert.ok(event.teamIds.includes(teamId) && !teams.has(teamId), 'Invalid or duplicate boxscore team');
    teams.add(teamId);
    for (const group of team.statistics ?? []) {
      const names = fieldNames(group);
      for (const athlete of group.athletes ?? []) {
        const playerId = id(athlete.athlete?.id);
        assert.ok(!rows.has(playerId), 'Duplicate player identity in summary');
        const watch = state.watch.find(player => player.playerId === playerId);
        if (watch) assert.equal(watch.teamId, teamId, 'Watch player on wrong team: correction review required');
        const participation = typeof athlete.didNotPlay === 'boolean' ? athlete.didNotPlay : null;
        const stats = normalizeSummaryStats(names, participation === false ? athlete.stats ?? [] : []);
        rows.set(playerId, { teamId, participation, stats, reason: athlete.reason ?? null });
      }
    }
  }
  return state.watch.filter(player => event.teamIds.includes(player.teamId)).map(player => {
    const row = rows.get(player.playerId);
    return { playerId: player.playerId, teamId: player.teamId, gameId: event.gameId,
      startedAt: event.startedAt, completedAt, observedAt: knownAt, knownAt, availableAt: knownAt, originalKnownAt: null,
      completionEvidence: { scoreboard: event.status, summary: summary.status,
        scoreboardSha256: scoreboard.sha256, summarySha256: source.sha256, observedFinalAt: knownAt },
      didNotPlay: row?.participation ?? null, participation: !row ? 'MISSING_PLAYER_UNKNOWN'
        : row.participation === true ? 'DNP' : row.participation === false ? 'PLAYED' : 'PARTICIPATION_UNKNOWN',
      dnpReason: row?.reason ?? null, minutes: row?.stats.minutes ?? null,
      stats: Object.fromEntries(MARKETS.map(market => [market, row?.stats[market] ?? null])),
      source: { url: source.url, sha256: source.sha256, fetchedAt: source.fetchedAt, completedAt: source.completedAt } };
  });
}

/**
 * @param {*} state
 * @param {object} options
 * @param {string} options.date
 * @param {(url: string) => Promise<*>} options.fetchSource
 * @param {() => string} [options.asOf]
 * @param {number} [options.summaryBudget=8]
 * @param {(event: ReturnType<typeof eventIdentity>) => boolean | Promise<boolean>} [options.onBeforeSummary]
 */
export async function update(state, { date, fetchSource, asOf = () => new Date().toISOString(),
  summaryBudget = 8, onBeforeSummary = () => true }) {
  assert.ok(summaryBudget === Infinity || Number.isSafeInteger(summaryBudget) && summaryBudget >= 0, 'Invalid summary budget');
  assert.equal(typeof onBeforeSummary, 'function', 'Invalid before-summary callback');
  const next = structuredClone(state);
  const url = scoreboardURL(date);
  const scoreboard = await fetchSource(url);
  assert.equal(scoreboard.url, url, 'Scoreboard URL identity mismatch');
  const raw = verifyReceipt(scoreboard, asOf());
  addSource(next, scoreboard);
  const seen = new Set();
  const events = [];
  for (const rawEvent of raw.events ?? []) {
    const event = eventIdentity(rawEvent, date, state.season, scoreboard.completedAt);
    assert.ok(!seen.has(event.gameId), 'Duplicate scoreboard event');
    seen.add(event.gameId);
    if (event.teamIds.some(teamId => state.watch.some(player => player.teamId === teamId))) events.push(event);
  }
  const check = { date, sha256: scoreboard.sha256, fetchedAt: scoreboard.fetchedAt, completedAt: scoreboard.completedAt };
  if (!next.scoreboardChecks.some(row => digest(row) === digest(check))) next.scoreboardChecks.push(check);
  const cutoffs = state.watch.filter(player => player.auditCutoff).map(player => instant(player.auditCutoff));
  const incrementalFrom = cutoffs.length ? Math.min(...cutoffs) : null;
  let summaries = 0;
  let deadlineReached = false;
  for (const event of events) {
    if (incrementalFrom != null && instant(event.startedAt) < incrementalFrom) continue;
    const processed = next.processedGames.find(game => game.gameId === event.gameId);
    if (processed) {
      assert.ok(event.final && instant(processed.startedAt) === instant(event.startedAt)
        && digest([...processed.teamIds].sort()) === digest([...event.teamIds].sort()), 'CORRECTION_REVIEW_REQUIRED: changed processed event');
      continue;
    }
    const historical = next.observations.some(row => row.gameId === event.gameId);
    if (historical) continue;
    if (!event.final) {
      next.pendingGames = next.pendingGames.filter(game => game.gameId !== event.gameId);
      next.pendingGames.push({ ...event, reason: 'AWAITING_FINAL_SCOREBOARD' });
      continue;
    }
    if (summaries < summaryBudget && !deadlineReached) deadlineReached = await onBeforeSummary(event) === false;
    if (summaries >= summaryBudget || deadlineReached) {
      next.pendingGames = next.pendingGames.filter(game => game.gameId !== event.gameId);
      next.pendingGames.push({ ...event, reason: deadlineReached ? 'SUMMARY_DEADLINE_REACHED' : 'SUMMARY_BUDGET_EXHAUSTED' });
      continue;
    }
    summaries += 1;
    const receipt = await fetchSource(summaryURL(event.gameId));
    const observations = await summaryObservations(next, event, scoreboard, receipt, asOf());
    for (const observation of observations) mergeObservation(next, observation);
    addSource(next, receipt);
    next.pendingGames = next.pendingGames.filter(game => game.gameId !== event.gameId);
    next.processedGames.push({ ...event, observedAt: observations[0].observedAt,
      scoreboardSha256: scoreboard.sha256, summarySha256: receipt.sha256 });
  }
  next.fetchedAsOf = new Date(Math.max(instant(state.fetchedAsOf),
    ...next.sources.filter(source => source.completedAt).map(source => instant(source.completedAt)))).toISOString();
  if (state.availableAsOf) next.availableAsOf = new Date(Math.max(instant(state.availableAsOf), instant(next.fetchedAsOf))).toISOString();
  return next;
}