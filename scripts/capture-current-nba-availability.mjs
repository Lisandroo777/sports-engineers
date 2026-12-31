import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { createHash } from 'node:crypto';
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const slateDate = '2026-12-05';
const gameIds = ['401909452', '401909453'];
const site = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
const web = 'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/';
const indexUrl = 'https://www.nba.com/players/injury-report';
const analysisMarket = market => ({ player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists' })[market];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const nativeFetch = globalThis.fetch;
const blocked = [];
const records = [];
let totalBytes = 0;

function allowed(value, method = 'GET', body, headers = {}) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port
    || method !== 'GET' || body != null || [...new Headers(headers).keys()].some(name => /authorization|cookie|token|api.key/i.test(name))) return false;
  if (url.href === `${site}scoreboard?dates=20261205` || url.href === indexUrl) return true;
  if (url.search) return false;
  return (url.origin === new URL(site).origin && /^\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/\d+\/roster$/.test(url.pathname))
    || (url.origin === new URL(web).origin && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(?:\/gamelog)?$/.test(url.pathname))
    || (url.origin === 'https://ak-static.cms.nba.com' && /^\/referee\/injury\/Injury-Report_2026-12-05_\d{2}_\d{2}(?:AM|PM)\.pdf$/.test(url.pathname));
}

function deny(code) { blocked.push(code); throw new Error(code); }
globalThis.fetch = () => deny('MODULE_NETWORK_DENIED');
http.request = http.get = https.request = https.get = () => deny('MODULE_NETWORK_DENIED');
const forbiddenRead = value => /(?:^|\/)\.env(?:\.|$)|\.vercel\/|credentials|secrets|keychain/i.test(String(value));
for (const owner of [fs, fsPromises]) {
  for (const method of ['readFileSync', 'readFile', 'openSync', 'open', 'createReadStream']) {
    if (typeof owner[method] !== 'function') continue;
    const original = owner[method].bind(owner);
    owner[method] = (file, ...args) => forbiddenRead(file) ? deny('CREDENTIAL_READ_DENIED') : original(file, ...args);
  }
}
syncBuiltinESMExports();
const typescript = createRequire(import.meta.url)('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/\/storage\/kv$/.test(specifier)) return { url: 'deepside-deny:storage', shortCircuit: true };
    if (specifier === 'node:tls') return { url: 'deepside-deny:tls', shortCircuit: true };
    if (/dotenv|\/storage\/|\/odds\/client|\/paidResearch|redis|@vercel\/blob|child_process|undici|node:(net|tls|http2)$/.test(specifier)) throw new Error('SIDE_EFFECT_MODULE_DENIED');
    if (specifier.startsWith('.') && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (fs.existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'deepside-deny:tls') return { format: 'module', shortCircuit: true,
      source: "export const rootCertificates=[]; export const checkServerIdentity=()=>{throw new Error('TLS_OPERATION_DENIED')};" };
    if (url === 'deepside-deny:storage') return { format: 'module', shortCircuit: true,
      source: "const deny=()=>{throw new Error('STORAGE_OPERATION_DENIED')}; export const hasDurableKV=deny,kvEval=deny,kvGetJson=deny,kvSetJson=deny,kvDel=deny,kvSetNx=deny;" };
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: typescript.transpileModule(fs.readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});
const moduleAt = relative => import(pathToFileURL(`${root}${relative}`).href);

function boundaryTest() {
  for (const url of ['https://api.the-odds-api.com/v4/sports/basketball_nba/events',
    'https://api.the-odds-api.com/v4/sports/basketball_nba/events/123/odds?apiKey=x',
    `${site}teams/2/roster?apiKey=x`, 'http://site.api.espn.com/',
    'https://site.api.espn.com.evil.test/', 'https://x@site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/2/roster']) assert.equal(allowed(url), false);
  assert.equal(allowed(`${site}teams/2/roster`, 'POST'), false);
  assert.equal(allowed(`${site}teams/2/roster`, 'GET', null, { authorization: 'x' }), false);
  assert.equal(allowed(`${site}teams/2/roster`, 'GET', 'x'), false);
  assert.equal(allowed(`${site}scoreboard?dates=20261205`), true);
  assert.equal(allowed(`${web}athletes/123/gamelog`), true);
  assert.throws(() => fs.readFileSync(`${root}.env.local`), /CREDENTIAL_READ_DENIED/);
  assert.throws(() => globalThis.fetch('https://api.the-odds-api.com/v4/sports'), /MODULE_NETWORK_DENIED/);
  assert.throws(() => https.request('https://api.the-odds-api.com'), /MODULE_NETWORK_DENIED/);
  blocked.length = 0;
}

function teamProof(parsed, game, team, roster, normalizeName) {
  const matchup = `${game.awayTeam.abbreviation}@${game.homeTeam.abbreviation}`;
  const rows = parsed.rows.filter(row => row.gameDate === slateDate && row.matchup === matchup && row.teamName === team.displayName);
  const named = rows.filter(row => row.playerName && row.status !== 'NOT_SUBMITTED');
  const pending = rows.some(row => row.status === 'NOT_SUBMITTED');
  const unresolved = named.filter(row => {
    const parts = row.playerName.split(', ');
    const name = parts.length === 2 ? `${parts[1]} ${parts[0]}` : row.playerName;
    return roster.filter(player => normalizeName(player.name) === normalizeName(name)).length !== 1;
  });
  const explicitBlock = named.some(row => row.excerpt.includes(team.displayName));
  const contradictory = named.some(row => named.filter(other => other.playerName === row.playerName).length !== 1);
  const state = parsed.issues.length || unresolved.length || contradictory || pending && named.length ? 'CONFLICTED'
    : pending ? 'NOT_SUBMITTED' : named.length && explicitBlock ? 'SUBMITTED' : 'UNKNOWN';
  return { teamId: team.id, team: team.displayName, matchup, state, namedRows: named.length,
    explicitNamedBlock: explicitBlock, pending, unresolvedRows: unresolved, contradictory,
    explicitNoneVerified: false, noneFixtureStatus: 'NONE_SEMANTICS_UNVERIFIED_NOT_USED', rows };
}

boundaryTest();
const { normalizeNBASchedule } = await moduleAt('lib/nba/schedule.ts');
const { normalizeNBATeamRoster, normalizeNBAPlayer, normalizeNBAPlayerName } = await moduleAt('lib/nba/players.ts');
const { normalizeNBAPlayerGameLogs } = await moduleAt('lib/nba/stats.ts');
const { classifyPlayerAvailability } = await moduleAt('lib/nba/prediction/playerAvailability.ts');
const { auditNBAHistoryCoverage, NBA_MINIMUM_STAT_GAMES } = await moduleAt('lib/nba/prediction/historyCoverage.ts');
const { extractOfficialPdf, parseOfficialItems } = await moduleAt('lib/nba/intelligence/adapters/officialInjuries.ts');
const { selectLatestOfficialInjuryRevision } = await moduleAt('lib/nba/prediction/latestOfficialInjuryIndex.ts');

assert.equal(NBA_MINIMUM_STAT_GAMES, 8);
for (const market of ['player_points', 'player_rebounds', 'player_assists']) {
  const audit = auditNBAHistoryCoverage({ market: analysisMarket(market), targetGameId: 'target',
    targetSeason: 2027, targetPhase: 'REGULAR', targetTipoff: '2026-12-06T00:30:00Z',
    observations: Array.from({ length: 8 }, (_, index) => ({ season: 2027, phase: 'REGULAR', source: 'synthetic',
      log: { gameId: `synthetic-${index}`, date: '2026-12-01T00:00:00Z', result: 'W',
        stats: { minutes: 5, points: 1, totalRebounds: 1, assists: 1 } } })) });
  assert.equal(audit.availableSampleSize, 8);
  assert.equal(audit.sufficient, true);
}
const team = { id: 2, displayName: 'Boston Celtics' };
const fixtureGame = { awayTeam: { abbreviation: 'BOS' }, homeTeam: { abbreviation: 'DET' } };
assert.equal(teamProof({ rows: [], issues: [] }, fixtureGame, team, [], normalizeNBAPlayerName).state, 'UNKNOWN');
assert.equal(teamProof({ rows: [{ gameDate: slateDate, matchup: 'BOS@DET', teamName: team.displayName,
  status: 'NOT_SUBMITTED', playerName: null }], issues: [] }, fixtureGame, team, [], normalizeNBAPlayerName).state, 'NOT_SUBMITTED');
if (process.argv.includes('--self-test')) {
  console.log(JSON.stringify({ status: 'SELF_TEST_PASSED', networkRequests: records.length, minimumGames: NBA_MINIMUM_STAT_GAMES,
    realNormalizersLoaded: true, classifierLoaded: true, providerDiscoveryDenied: true, credentialReadsDenied: true }));
  process.exit(0);
}
const scanLocal = process.argv[2]?.startsWith('--scan-local=') ? process.argv[2].slice('--scan-local='.length) : null;
if (process.argv.length !== 2 && !(process.argv.length === 3 && /^\/private\/tmp\/deepside-current-availability-20261205-[A-Za-z0-9]+$/.test(scanLocal ?? ''))) throw new Error('CAPTURE_ARGUMENTS_DENIED');
const originalTransport = scanLocal ? JSON.parse(fs.readFileSync(`${scanLocal}/transport.json`, 'utf8')) : null;
if (originalTransport) {
  assert.equal(fs.realpathSync(scanLocal), scanLocal);
  assert.equal(originalTransport.blocked.length, 0);
  for (const record of originalTransport.records) {
    assert.equal(allowed(record.url, record.method), true);
    assert.match(record.bodyFile, /^\d{3}\.(json|html|pdf)$/);
    assert.equal(digest(fs.readFileSync(`${scanLocal}/${record.bodyFile}`)), record.sha256);
  }
}

process.umask(0o077);
const directory = fs.mkdtempSync('/private/tmp/deepside-current-availability-20261205-');
const startedAt = new Date().toISOString();
const save = (name, value) => fs.writeFileSync(`${directory}/${name}`, typeof value === 'string' || value instanceof Uint8Array
  ? value : JSON.stringify(value, null, 2), { flag: 'wx', mode: 0o600 });
async function capture(url, allowUnavailable = false) {
  if (!allowed(url)) return deny('PUBLIC_URL_DENIED');
  if (records.length >= 180) throw new Error('PUBLIC_REQUEST_CAP');
  if (originalTransport) {
    const matches = originalTransport.records.filter(record => record.url === url);
    assert.equal(matches.length, 1);
    const record = { ...matches[0], originalBodyPath: `${scanLocal}/${matches[0].bodyFile}` };
    const bytes = fs.readFileSync(record.originalBodyPath);
    records.push(record);
    totalBytes += bytes.length;
    if (totalBytes > 100_000_000) throw new Error('PUBLIC_BODY_CAP');
    save(record.bodyFile, bytes);
    if (!allowUnavailable && record.status !== 200) throw new Error('PUBLIC_SOURCE_UNAVAILABLE');
    return { bytes, record, json: record.status === 200 && record.bodyFile.endsWith('.json') ? JSON.parse(bytes) : null };
  }
  const record = { sequence: records.length + 1, url, method: 'GET', startedAt: new Date().toISOString() };
  records.push(record);
  const response = await nativeFetch(url, { method: 'GET', redirect: 'error', credentials: 'omit',
    headers: { accept: url.endsWith('.pdf') ? 'application/pdf' : url === indexUrl ? 'text/html' : 'application/json' },
    signal: AbortSignal.timeout(15000) });
  const chunks = [];
  let bytesRead = 0;
  for await (const chunk of response.body ?? []) {
    bytesRead += chunk.length;
    totalBytes += chunk.length;
    if (bytesRead > 5_000_000 || totalBytes > 100_000_000) throw new Error('PUBLIC_BODY_CAP');
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const extension = url.endsWith('.pdf') ? 'pdf' : url === indexUrl ? 'html' : 'json';
  Object.assign(record, { completedAt: new Date().toISOString(), status: response.status, bytes: bytes.length,
    sha256: digest(bytes), bodyFile: `${String(record.sequence).padStart(3, '0')}.${extension}`,
    headers: Object.fromEntries(['date', 'age', 'last-modified', 'content-type'].map(name => [name, response.headers.get(name)])) });
  save(record.bodyFile, bytes);
  if (allowUnavailable && !response.ok) return { bytes, record, json: null };
  if (!response.ok || response.redirected || !bytes.length) throw new Error('PUBLIC_SOURCE_UNAVAILABLE');
  return { bytes, record, json: extension === 'json' ? JSON.parse(bytes) : null };
}
const sourceFor = (record, reportedAt = null) => ({ id: `capture-${record.sequence}`, provider: record.url.includes('espn.com') ? 'ESPN' : 'NBA',
  url: record.url, recordId: record.sha256, publishedAt: reportedAt, updatedAt: reportedAt ? null : record.headers.date,
  fetchedAt: record.completedAt, freshness: 'UNKNOWN',
  timestampBasis: reportedAt ? 'OFFICIAL_DOCUMENT_TIMESTAMP' : 'HTTP_DATE_OBSERVATION_NOT_CONTENT_UPDATE' });
let result;
try {
  const scoreboard = await capture(`${site}scoreboard?dates=20261205`);
  const schedule = normalizeNBASchedule(scoreboard.json);
  const remaining = schedule.filter(game => !game.completed && Date.parse(game.gameTime) > Date.now());
  assert.deepEqual(remaining.map(game => game.id).sort(), [...gameIds].sort());
  const rosters = new Map();
  const profiles = new Map();
  const histories = new Map();
  for (const game of remaining) {
    for (const currentTeam of [game.homeTeam, game.awayTeam]) {
      const raw = await capture(`${site}teams/${currentTeam.id}/roster`);
      const roster = normalizeNBATeamRoster(raw.json, String(currentTeam.id), currentTeam);
      assert.equal(String(raw.json.team?.id), String(currentTeam.id));
      assert.equal(raw.json.team?.displayName, currentTeam.displayName);
      rosters.set(currentTeam.id, { roster, record: raw.record });
      for (let offset = 0; offset < roster.length; offset += 4) {
        await Promise.all(roster.slice(offset, offset + 4).map(async player => {
          const profile = await capture(`${web}athletes/${player.id}`);
          profiles.set(player.id, { profile: normalizeNBAPlayer(profile.json, player.id), record: profile.record });
          const history = await capture(`${web}athletes/${player.id}/gamelog`, true);
          histories.set(player.id, { logs: history.json ? normalizeNBAPlayerGameLogs(history.json) : [], record: history.record,
            status: history.json ? 'CAPTURED' : 'PUBLIC_HISTORY_UNAVAILABLE' });
        }));
      }
    }
  }
  const index = await capture(indexUrl);
  const revision = selectLatestOfficialInjuryRevision(index.bytes.toString('utf8'), slateDate, index.record.completedAt);
  const pdf = await capture(revision.sourceUrl);
  const parsed = parseOfficialItems(await extractOfficialPdf(pdf.bytes));
  assert.equal(parsed.reportedAt, revision.reportTime);
  assert.equal(parsed.issues.length, 0);
  save('parsed-official.json', parsed);
  const evaluatedAt = new Date().toISOString();
  const now = Date.parse(evaluatedAt);
  const reportSource = sourceFor(pdf.record, parsed.reportedAt);
  const games = remaining.map(game => {
    const teamCoverage = [game.homeTeam, game.awayTeam].map(currentTeam =>
      teamProof(parsed, game, currentTeam, rosters.get(currentTeam.id).roster, normalizeNBAPlayerName));
    const players = [game.homeTeam, game.awayTeam].flatMap(currentTeam => rosters.get(currentTeam.id).roster.map(player => {
      const roster = rosters.get(currentTeam.id);
      const profile = profiles.get(player.id);
      const history = histories.get(player.id);
      const identityValid = profile.profile.team?.id === currentTeam.id && player.team?.id === currentTeam.id
        && normalizeNBAPlayerName(profile.profile.name) === normalizeNBAPlayerName(player.name)
        && roster.roster.filter(other => normalizeNBAPlayerName(other.name) === normalizeNBAPlayerName(player.name)).length === 1;
      const proof = teamCoverage.find(item => item.teamId === currentTeam.id);
      const officialRows = proof.rows.filter(row => {
        const parts = row.playerName?.split(', ') ?? [];
        const name = parts.length === 2 ? `${parts[1]} ${parts[0]}` : row.playerName ?? '';
        return normalizeNBAPlayerName(name) === normalizeNBAPlayerName(player.name);
      });
      const officialStatus = officialRows.length === 1 ? officialRows[0].status : null;
      const logs = history.logs.filter(log => log.result && Number.isFinite(Date.parse(log.date))
        && Date.parse(log.date) < now && Date.parse(log.date) < Date.parse(game.gameTime) && log.gameId !== game.id);
      const currentPhaseLogs = logs.filter(log => log.season === game.season && log.phase === game.phase);
      const availability = classifyPlayerAvailability({ teamSubmission: proof.state, officialStatus,
        report: reportSource, roster: sourceFor(roster.record), rosterVerified: identityValid,
        history: currentPhaseLogs, historySource: sourceFor(history.record), tipoff: game.gameTime, now });
      const marketCoverage = ['player_points', 'player_rebounds', 'player_assists'].map(market => {
        const audit = auditNBAHistoryCoverage({ playerId: player.id, playerName: player.name, market: analysisMarket(market),
          targetGameId: game.id, targetSeason: game.season, targetPhase: game.phase, targetTipoff: game.gameTime,
          observations: logs.map(log => ({ log, season: log.season, phase: log.phase, source: history.record.url })) });
        return { market, sampleSize: audit.availableSampleSize, minimum: audit.minimumGames, sufficient: audit.sufficient,
          researchEligible: identityValid && availability.researchEligible && audit.sufficient,
          actionableByClassifier: identityValid && availability.actionable && audit.sufficient,
          gameIds: audit.usable.map(item => item.gameId), unusableMinutesGameIds: audit.unusableMinutesGameIds,
          missingMarketGameIds: audit.missingMarketGameIds };
      });
      const recent = currentPhaseLogs.filter(log => Number.isFinite(log.stats.minutes) && log.stats.minutes >= 5)
        .sort((first, second) => Date.parse(second.date) - Date.parse(first.date))[0] ?? null;
      return { playerId: player.id, name: player.name, teamId: currentTeam.id, team: currentTeam.displayName,
        identityValid, officialStatus, officialRows, availability, completedCurrentPhaseGames: currentPhaseLogs.length,
        historyCaptureStatus: history.status,
        recentParticipationDate: recent?.date ?? null, recentParticipationGameId: recent?.gameId ?? null,
        recentParticipationWithin14Days: recent !== null && now - Date.parse(recent.date) <= 14 * 86400000,
        marketCoverage, sourceRecords: { roster: roster.record, profile: profile.record, history: history.record, official: pdf.record } };
    }));
    return { game, teamCoverage, playerCount: players.length, players,
      states: Object.fromEntries([...new Set(players.map(player => player.availability.state))].map(state => [state, players.filter(player => player.availability.state === state).length])),
      counts: ['player_points', 'player_rebounds', 'player_assists'].map(market => ({ market,
        sampleSufficient: players.filter(player => player.marketCoverage.find(row => row.market === market).sufficient).length,
        researchEligible: players.filter(player => player.marketCoverage.find(row => row.market === market).researchEligible).length,
        actionableByClassifier: players.filter(player => player.marketCoverage.find(row => row.market === market).actionableByClassifier).length })) };
  });
  assert.equal(games.find(item => item.game.id === '401909452').playerCount, 35);
  result = { schema: 'deepside-current-public-availability/1', status: 'CAPTURED_AND_SCANNED_NOT_RUNTIME_READINESS',
    startedAt, evaluatedAt, slateDate, clock: 'REAL_WALL_CLOCK_NO_OVERRIDE', revision, reportSource, scheduleSource: scoreboard.record,
    originalCaptureDirectory: scanLocal, networkRequestsThisScan: originalTransport ? 0 : records.length,
    teamSubmissionPolicy: 'EXPLICIT_NAMED_BLOCK_WITH_RESOLVED_ROWS_NO_CONTRADICTION; ABSENT_UNKNOWN; NONE_UNVERIFIED',
    fixtureStatus: { boundary: 'PASSED', realNormalizers: 'USED', parentClassifier: 'USED_LOCAL_IMPLEMENTATION',
      explicitNone: 'UNVERIFIED_NOT_INVENTED', runtimeReadiness: 'NOT_EXECUTED', originalArtifacts: ['qy1dJu', '3evARq', 'rules0NiqpP'] },
    safety: { paidRequests: 0, providerDiscoveryRequests: 0, credentialReads: 0, hostedWrites: 0, picksGenerated: 0 }, games };
  save('normalized.json', { schedule, rosters: [...rosters], profiles: [...profiles], histories: [...histories] });
  const lines = ['# Current NBA Public Availability Capture', '', `Started: ${startedAt}`, `Evaluated: ${evaluatedAt}`,
    `Report: ${revision.sourceUrl}`, `Report time: ${parsed.reportedAt}`, `PDF SHA-256: ${pdf.record.sha256}`, '',
    'Local research diagnostics only. No picks, provider discovery, paid requests, credentials or hosted writes.',
    'P/R/A samples require eight current-season current-phase completed games with finite minutes >= 5.',
    'NOT_LISTED is not confirmed available. QUESTIONABLE is research-only. PROBABLE retains uncertainty.',
    'HTTP Date timestamps describe observation, not verified publisher content-update times.',
    'Explicit None semantics remain unverified; absent team blocks are UNKNOWN.', ''];
  for (const entry of games) {
    lines.push(`## ${entry.game.awayTeam.displayName} at ${entry.game.homeTeam.displayName} (${entry.game.id})`, '',
      `Tipoff: ${entry.game.gameTime}. Players: ${entry.playerCount}.`,
      ...entry.teamCoverage.map(proof => `${proof.team}: ${proof.state}; named rows ${proof.namedRows}; unresolved ${proof.unresolvedRows.length}; pending ${proof.pending}.`), '',
      '| Player (ESPN ID) | Team | Official / Classified | P/R/A Samples | Recent >=5m UTC | Research P/R/A |',
      '| --- | --- | --- | --- | --- | --- |');
    for (const player of entry.players) lines.push(`| ${player.name} (${player.playerId}) | ${player.team} | ${player.officialStatus ?? 'OMITTED'} / ${player.availability.state} | ${player.marketCoverage.map(row => row.sampleSize).join('/')} | ${player.recentParticipationDate ?? 'NONE'} | ${player.marketCoverage.map(row => row.researchEligible ? 'Y' : 'N').join('/')} |`);
    lines.push('', `Counts: ${JSON.stringify(entry.counts)}`, '');
  }
  lines.push('## Source Manifest', '', ...records.map(record => `${record.bodyFile}: ${record.url}; observed ${record.completedAt}; SHA-256 ${record.sha256}`));
  save('research-report.md', lines.join('\n') + '\n');
} catch (error) {
  result = { status: 'BLOCKED', startedAt, failedAt: new Date().toISOString(), code: error.message,
    safety: { paidRequests: 0, providerDiscoveryRequests: 0, hostedWrites: 0, picksGenerated: 0 } };
  process.exitCode = 1;
}
save('result.json', result);
save('transport.json', { startedAt, endedAt: new Date().toISOString(), requests: records.length, totalBytes, blocked, records });
console.log(JSON.stringify({ directory, ...result, games: result.games?.map(({ players, ...game }) => { void players; return game; }) }, null, 2));