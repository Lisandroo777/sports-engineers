import { createHash } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, openSync, realpathSync, writeSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { AsyncLocalStorage } from 'node:async_hooks';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const fail = code => { throw new Error(code); };
const args = process.argv.slice(2);
const date = args[0] === '--date' ? args[1] : null;
const output = args[2] === '--output' ? args[3] : null;
let rosterGameIds = [];
let gameLineGameIds = [];
let includeContext = false;
for (let index = 4; index < args.length;) {
  const flag = args[index++];
  if (flag === '--include-context' && !includeContext) includeContext = true;
  else if (flag === '--roster-game-ids' && !rosterGameIds.length && args[index]) {
    rosterGameIds = args[index++].split(',');
  } else if (flag === '--game-line-game-ids' && !gameLineGameIds.length && args[index]) {
    gameLineGameIds = args[index++].split(',');
  } else fail('NBA_PUBLIC_PREPARATION_ARGUMENTS_INVALID');
}
const validGameIds = values => values.length <= 30 && values.every(value => /^\d{1,20}$/.test(value))
  && new Set(values).size === values.length;
if (args.length < 4 || !/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || args[2] !== '--output'
  || !output?.startsWith('/private/tmp/') || !validGameIds(rosterGameIds) || !validGameIds(gameLineGameIds)
  || gameLineGameIds.some(gameId => !rosterGameIds.includes(gameId))
  || (rosterGameIds.length || gameLineGameIds.length) && !includeContext) {
  fail('NBA_PUBLIC_PREPARATION_ARGUMENTS_INVALID');
}
const calendarDate = new Date(`${date}T00:00:00Z`);
if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date) {
  fail('NBA_PUBLIC_PREPARATION_DATE_INVALID');
}
const outputDirectory = path.dirname(output);
if (!outputDirectory.startsWith('/private/tmp/') || !lstatSync(outputDirectory).isDirectory()
  || realpathSync(outputDirectory) !== outputDirectory || path.basename(output) === '.' || path.basename(output) === '..') {
  fail('NBA_PUBLIC_PREPARATION_OUTPUT_INVALID');
}

const allowedQueryKeys = new Set(['dates', 'season', 'seasontype', 'event', 'limit']);
export function isAllowedNBAResearchPublicURL(input) {
  let url;
  try { url = new URL(input instanceof Request ? input.url : input); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  const site = url.hostname === 'site.api.espn.com'
    && /^\/apis\/site\/v2\/sports\/basketball\/nba\/(?:scoreboard|summary|injuries|teams\/\d+\/(?:roster|schedule))$/.test(url.pathname);
  const web = url.hostname === 'site.web.api.espn.com'
    && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(?:\/gamelog)?$/.test(url.pathname);
  return (site || web) && [...url.searchParams].every(([key, value]) => allowedQueryKeys.has(key) && /^\d+$/.test(value));
}

const scope = new AsyncLocalStorage();
const originalFetch = globalThis.fetch;
const originalHttpsRequest = https.request;
const originalSocketConnect = net.Socket.prototype.connect;
const originalNetConnect = net.connect;
const originalNetCreateConnection = net.createConnection;
const originalTlsConnect = tls.connect;
const allowedOfficialUrl = input => {
  let url;
  try { url = new URL(input); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  return url.hostname === 'www.nba.com' && url.pathname === '/players/injury-report' && !url.search
    || url.hostname === 'ak-static.cms.nba.com' && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf$/.test(url.pathname) && !url.search
    || url.hostname === 'site.api.espn.com' && /^\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/\d+\/roster$/.test(url.pathname) && !url.search;
};
const originalHttpRequest = http.request;
const originalHttpGet = http.get;
http.request = http.get = () => fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
globalThis.fetch = (input, init = {}) => {
  const rawUrl = input instanceof Request ? input.url : String(input);
  if (!isAllowedNBAResearchPublicURL(rawUrl)
    || String(init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase() !== 'GET'
    || init.body !== undefined) fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
  return scope.run(true, () => originalFetch(input, { ...init, method: 'GET', redirect: 'error' })).then(response => {
    const requested = new URL(rawUrl);
    if (response.redirected || response.url && response.url !== requested.href) {
      void response.body?.cancel();
      fail('NBA_PUBLIC_PREPARATION_REDIRECT_DENIED');
    }
    return response;
  });
};
https.request = (...parameters) => {
  const first = parameters[0];
  const options = typeof first === 'string' || first instanceof URL ? parameters[1] ?? {} : first;
  const url = typeof first === 'string' || first instanceof URL ? new URL(first)
    : new URL(`https://${options?.hostname ?? options?.host}${options?.path ?? '/'}`);
  if (!allowedOfficialUrl(url.href) || options?.method && options.method !== 'GET'
    || options?.rejectUnauthorized === false || options?.port && Number(options.port) !== 443
    || options?.hostname && options.hostname !== url.hostname || options?.host && options.host !== url.hostname
    || options?.lookup || options?.createConnection) fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
  return scope.run(true, () => originalHttpsRequest(...parameters));
};
https.get = (...parameters) => { const request = https.request(...parameters); request.end(); return request; };
net.Socket.prototype.connect = function (...parameters) {
  if (!scope.getStore()) fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
  return originalSocketConnect.apply(this, parameters);
};
net.connect = (...parameters) => scope.getStore() ? originalNetConnect(...parameters) : fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
net.createConnection = (...parameters) => scope.getStore()
  ? originalNetCreateConnection(...parameters) : fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
tls.connect = (...parameters) => scope.getStore() ? originalTlsConnect(...parameters) : fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
syncBuiltinESMExports();

for (const name of ['THE_ODDS_API_KEY', 'ODDS_API_KEY', 'OPENAI_API_KEY']) process.env[name] = '';
for (const name of ['ODDS_AUTO_REFRESH', 'NBA_ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH',
  'NBA_FULL_SLATE_PAID_RESEARCH', 'NBA_PROSPECTIVE_COLLECTION_ENABLED']) process.env[name] = 'false';

let hook;
try {
  hook = installLocalTypeScriptLoader();
  const { prepareNBAStrictPublicEvidence, readNBAStrictPublicEvidence, readNBAPreparedGameStatuses,
    serializeNBAStrictPublicEvidence, restoreNBAStrictPublicEvidence, readNBAPreparedSourceCaptures } =
    await import('../lib/finder/nbaPreparedPublicEvidence.ts');
  const prepared = await prepareNBAStrictPublicEvidence(date, {}, rosterGameIds, includeContext, gameLineGameIds);
  const now = Date.now();
  const view = readNBAStrictPublicEvidence(prepared, date);
  const statuses = readNBAPreparedGameStatuses(prepared, date);
  const captures = readNBAPreparedSourceCaptures(prepared, date);
  const bytes = serializeNBAStrictPublicEvidence(prepared, date);
  if (!bytes.length || bytes.length > 64 * 1024 * 1024) fail('NBA_PUBLIC_PREPARATION_ARCHIVE_SIZE_INVALID');
  const restored = await restoreNBAStrictPublicEvidence(bytes, date);
  const roundTrip = readNBAStrictPublicEvidence(restored, date);
  if (JSON.stringify(view.schedule) !== JSON.stringify(roundTrip.schedule)
    || view.observedAt !== roundTrip.observedAt || Date.now() - view.observedAt >= 300000) {
    fail('NBA_PUBLIC_PREPARATION_ROUNDTRIP_INVALID');
  }
  const fd = openSync(output, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const upcoming = view.schedule.filter(game => !game.completed && Date.parse(game.gameTime) > now);
  const boundInjuries = [...view.injuries.values()].filter(game => game.bound?.rows?.length);
  const allCaptures = [...captures.publicCaptures, ...captures.officialCaptures];
  const unavailableCaptures = captures.unavailablePublicCaptures;
  const sources = [...new Set(allCaptures.map(capture => new URL(capture.url).hostname))].sort();
  if ([...captures.publicCaptures, ...captures.officialCaptures, ...captures.unavailablePublicCaptures]
    .some(capture => !isAllowedNBAResearchPublicURL(capture.url) && !allowedOfficialUrl(capture.url))) {
    fail('NBA_PUBLIC_PREPARATION_SOURCE_SCOPE_INVALID');
  }
  const requestedGamesMissing = rosterGameIds.filter(gameId => !upcoming.some(game => game.id === gameId));
  const games = upcoming.filter(game => rosterGameIds.length === 0 || rosterGameIds.includes(game.id)).map(game => {
    const teams = [game.awayTeam, game.homeTeam].map(team => {
      const roster = view.rosters.get(String(team.id)) ?? [];
      const histories = view.histories.filter(history => history.gameId === game.id && history.teamId === team.id);
      const missingProfilePlayerIds = roster.filter(player => !view.profiles.has(player.id)).map(player => player.id);
      const missingHistoryPlayerIds = roster.filter(player => !histories.some(history => history.playerId === player.id))
        .map(player => player.id);
      return { teamId: team.id, team: team.displayName, rosterPlayers: roster.length,
        profilesVerified: roster.length - missingProfilePlayerIds.length, historiesCaptured: histories.length,
        historyRecordsWithLogs: histories.filter(history => history.logs.length > 0).length,
        missingProfilePlayerIds, missingHistoryPlayerIds };
    });
    const contexts = [game.awayTeam, game.homeTeam].map(team => {
      const snapshot = view.contexts.get(`${game.id}:${team.id}`);
      return snapshot ? { teamId: team.id, team: team.displayName, asOf: snapshot.asOf,
        targetObservedAt: snapshot.target.source.fetchedAt, historicalGames: snapshot.games.length,
        calendarGames: snapshot.calendar.length, newsItems: snapshot.news.length,
        injuryFeed: snapshot.injuryFeed.state, missingReasons: snapshot.missing } : null;
    });
    return { gameId: game.id, away: game.awayTeam.displayName, home: game.homeTeam.displayName,
      tipoff: game.gameTime, teams, contexts, contextCount: contexts.filter(Boolean).length,
      missingContextReasons: contexts.flatMap((context, index) => !context
        ? [`${index === 0 ? game.awayTeam.displayName : game.homeTeam.displayName}: no snapshot`]
        : context.missingReasons.map(reason => `${index === 0 ? game.awayTeam.displayName : game.homeTeam.displayName}: ${reason}`)) };
  });
  const unavailableSources = unavailableCaptures.map(capture => ({
    endpoint: new URL(capture.url).pathname, status: capture.status, sha256: capture.sha256,
  }));
  console.log(JSON.stringify({
    status: 'LOCAL_PUBLIC_EVIDENCE_ARCHIVED',
    date,
    output,
    sha256,
    bytes: bytes.length,
    observedAt: new Date(view.observedAt).toISOString(),
    validUntil: new Date(view.observedAt + 299999).toISOString(),
    freshnessWindowMs: 300000,
    scheduleGames: view.schedule.length,
    upcomingGames: upcoming.length,
    scheduledUpcomingGames: upcoming.filter(game => statuses.get(game.id) === 'SCHEDULED').length,
    requestedRosterGameIds: rosterGameIds,
    requestedGameLineGameIds: gameLineGameIds,
    includeContext,
    requestedGamesMissing,
    officialInjuryGamesWithRows: boundInjuries.length,
    officialInjuryReportedAt: [...new Set(boundInjuries.map(game => game.bound.reportTime).filter(Boolean))],
    rosterTeamCount: view.rosters.size,
    rosterPlayerCount: [...view.rosters.values()].reduce((sum, roster) => sum + roster.length, 0),
    verifiedProfileCount: view.profiles.size,
    playerHistoryCount: view.histories.length,
    historiesWithLogs: view.histories.filter(history => history.logs.length > 0).length,
    contextCount: view.contexts.size,
    contextRequests: view.contextRequests,
    unavailablePublicCaptureCount: unavailableCaptures.length,
    unavailableSources,
    injuryRows: boundInjuries.map(game => ({ gameId: game.bound.gameId,
      reportTime: game.bound.reportTime, rows: game.bound.rows.length,
      matched: game.bound.rows.filter(row => row.identity === 'MATCHED').length,
      unresolved: game.bound.rows.filter(row => row.identity === 'UNRESOLVED').length,
      teamSubmissions: game.bound.rows.filter(row => row.identity === 'TEAM_SUBMISSION').length })),
    games,
    captureCount: allCaptures.length + unavailableCaptures.length,
    sourceHosts: sources,
    oddsRequests: 0,
    paidRequests: 0,
    durableSharedStorageWrites: 0,
    storageScope: 'LOCAL_PRIVATE_TMP_ONLY',
    scheduleStatuses: Object.fromEntries([...statuses].map(([gameId, status]) => [gameId, status])),
  }));
} catch (error) {
  const code = error instanceof Error && /^[A-Z0-9_]{1,100}$/.test(error.message)
    ? error.message : 'NBA_PUBLIC_PREPARATION_FAILED';
  const errorType = error instanceof Error && /^[A-Za-z]+Error$/.test(error.name) ? error.name : 'Error';
  const causeCode = error instanceof Error && error.cause && typeof error.cause === 'object'
    && typeof error.cause.code === 'string' && /^[A-Z0-9_]{1,100}$/.test(error.cause.code)
    ? error.cause.code : undefined;
  process.stderr.write(`${JSON.stringify({ status: 'BLOCKED', code, errorType, causeCode, oddsRequests: 0, paidRequests: 0 })}\n`);
  process.exitCode = 1;
} finally {
  hook?.deregister();
  // Keep the process boundary deny-only even after the preparation call.
  globalThis.fetch = () => fail('NBA_PUBLIC_PREPARATION_NETWORK_DENIED');
  http.request = originalHttpRequest;
  http.get = originalHttpGet;
}
