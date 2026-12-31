import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installLocalTypeScriptLoader, rosterAthletes, easternDate } from './verify-nba-seasonal-research.mjs';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DATE = '2026-11-02';
export const SCORE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261102&limit=100';
export const MARKETS = ['points', 'rebounds', 'assists'];
const rosterURL = id => `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${id}/roster`;
export const historyURL = id => `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${id}/gamelog?season=2027`;
export const hash = text => createHash('sha256').update(text).digest('hex');

export function allowedURL(input) {
  const text = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  const url = new URL(text);
  assert.ok(url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash, 'Unsafe URL');
  if (text === SCORE) return { url: text, kind: 'scoreboard' };
  if (url.origin === 'https://site.api.espn.com' && /^\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/[1-9]\d*\/roster$/.test(url.pathname)
    && !url.search) return { url: url.href, kind: 'roster' };
  if (url.origin === 'https://site.web.api.espn.com' && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/[1-9]\d*\/gamelog$/.test(url.pathname)
    && url.search === '?season=2027') return { url: url.href, kind: 'gamelog' };
  throw new Error('Endpoint or query denied');
}

export function verifySource(source) {
  allowedURL(source.url);
  assert.ok(Number.isFinite(Date.parse(source.fetchedAt)), 'Missing original timestamp');
  const body = source.body ?? JSON.stringify(source.raw);
  assert.equal(hash(body), source.sha256, 'Source hash mismatch');
  return { ...source, body };
}

export function reusableSources(saved, manifest, asOf) {
  const hashes = new Map((manifest.sources ?? []).map(source => [source.url, source]));
  return saved.flatMap(source => {
    if (!source.url.endsWith('/gamelog?season=2027') || source.status !== 200) return [];
    const original = hashes.get(source.url);
    if (!original || original.fetchedAt !== source.fetchedAt || original.sha256 !== hash(JSON.stringify(source.raw))) return [];
    if (easternDate(source.fetchedAt) !== DATE || Date.parse(source.fetchedAt) > Date.parse(asOf)) return [];
    return [verifySource({ ...source, sha256: original.sha256, body: JSON.stringify(source.raw),
      reused: true, hashScope: 'Original audit sanitized parsed JSON; not original transport bytes',
      originalSource: 'reports/nba-v2/current-history-audit-2026-11-02/sources.json',
      originalManifest: 'reports/nba-v2/current-history-audit-2026-11-02/audit.json' })];
  });
}

export function createBoundary({ transport = globalThis.fetch, saved = [], replay = false, limits = {}, concurrency = 3 } = {}) {
  assert.ok(Number.isInteger(concurrency) && concurrency >= 2 && concurrency <= 4);
  const caps = { scoreboard: 1, roster: 30, gamelog: 650, ...limits };
  const counts = { scoreboard: 0, roster: 0, gamelog: 0 };
  const receipts = saved.map(verifySource);
  const cache = new Map(receipts.map(source => [source.url, Promise.resolve(source)]));
  const queue = [];
  let active = 0;
  let stopped = false;
  function pump() {
    while (active < concurrency && queue.length) {
      const { run, accept, reject } = queue.shift();
      if (stopped) { reject(new Error('STOPPED_AFTER_429')); continue; }
      active += 1;
      run().then(accept, reject).finally(() => { active -= 1; pump(); });
    }
  }
  async function fetchSource(input, options = {}) {
    const { url, kind } = allowedURL(input);
    assert.ok((!options.method || options.method === 'GET') && !options.body, 'Only GET without body');
    assert.ok(!(input instanceof Request) || (input.method === 'GET' && !input.body), 'Only GET requests');
    if (!cache.has(url)) {
      if (replay) throw new Error('OFFLINE_SOURCE_UNAVAILABLE');
      cache.set(url, new Promise((accept, reject) => {
        queue.push({ accept, reject, run: async () => {
          assert.ok(counts[kind] < caps[kind], `${kind} request budget exhausted`);
          counts[kind] += 1;
          const fetchedAt = new Date().toISOString();
          let source;
          try {
            const response = await transport(url, { method: 'GET', headers: { accept: 'application/json' },
              redirect: 'error', signal: AbortSignal.timeout(25000) });
            if (response.status === 429) stopped = true;
            assert.ok(!response.redirected && (!response.url || response.url === url), 'Redirect denied');
            const body = await response.text();
            source = { url, fetchedAt, completedAt: new Date().toISOString(), status: response.status,
              httpDate: response.headers.get('date'), lastModified: response.headers.get('last-modified'),
              retryAfter: response.headers.get('retry-after'), body, sha256: hash(body),
              hashScope: 'Full transport response text, UTF-8 SHA-256', reused: false };
          } catch (error) {
            source = { url, fetchedAt, completedAt: new Date().toISOString(), status: null, body: '',
              sha256: hash(''), error: error.message, reused: false };
          }
          receipts.push(source);
          return source;
        } });
        pump();
      }));
    }
    const source = await cache.get(url);
    if (source.status == null) throw new Error(source.error ?? 'SOURCE_UNAVAILABLE');
    let body = source.body;
    if (kind === 'roster' && source.status === 200) {
      const raw = JSON.parse(body);
      const teamId = Number(url.match(/teams\/(\d+)/)[1]);
      body = JSON.stringify({ ...raw, athletes: rosterAthletes(raw, teamId) });
    }
    return new Response(body, { status: source.status, headers: { 'content-type': 'application/json' } });
  }
  return { fetch: fetchSource, receipts, counts, get stopped() { return stopped; } };
}

export function slateFrom(raw) {
  const games = [];
  const excluded = [];
  for (const event of raw.events ?? []) {
    const competition = event.competitions?.[0];
    const tipoff = competition?.date ?? event.date;
    const teams = (competition?.competitors ?? []).map(entry => ({ teamId: String(entry.team?.id),
      name: entry.team?.displayName, side: entry.homeAway }));
    if (!/^\d+$/.test(String(event.id)) || !Number.isFinite(Date.parse(tipoff)) || easternDate(tipoff) !== DATE
      || event.season?.year !== 2027 || event.season?.type !== 2 || teams.length !== 2
      || teams.some(team => !/^[1-9]\d*$/.test(team.teamId) || !team.name)) {
      excluded.push({ gameId: event.id ?? null, reason: 'INVALID_TARGET_GAME_IDENTITY_DATE_OR_SEASON' });
      continue;
    }
    games.push({ gameId: String(event.id), name: event.name, tipoff, teams });
  }
  return { games, excluded, returnedEvents: (raw.events ?? []).length };
}

export function auditPlayer(player, logs, audit, asOf, failure = null, conflict = false) {
  const cutoff = new Date(Math.min(Date.parse(asOf), Date.parse(player.tipoff))).toISOString();
  const observations = logs.map(log => ({ log, season: log.season, phase: log.phase, source: historyURL(player.playerId) }));
  const markets = Object.fromEntries(MARKETS.map(market => {
    if (failure) return [market, { availableSampleSize: null, missingGames: null, sufficient: false,
      reasons: ['SOURCE_UNAVAILABLE'], failure }];
    const coverage = audit({ playerId: Number(player.playerId), playerName: player.player, teamId: Number(player.teamId),
      market, injury: 'UNKNOWN', targetGameId: player.gameId, targetTipoff: cutoff, targetSeason: 2027,
      targetPhase: 'REGULAR', observations });
    const reasons = [];
    if (!coverage.sufficient) reasons.push('FEWER_THAN_8_USABLE_CURRENT_SEASON_GAMES');
    if (coverage.missingMarketGameIds.length) reasons.push('MISSING_OR_NONFINITE_EXACT_MARKET');
    if (coverage.unusableMinutesGameIds.length) reasons.push('MISSING_OR_UNUSABLE_MINUTES_LT_5');
    if (coverage.excludedObservations) reasons.push('ASOF_SEASON_PHASE_RESULT_OR_DUPLICATE_EXCLUSIONS');
    if (conflict) reasons.push('DUPLICATE_PLAYER_ACROSS_TEAMS');
    return [market, { ...coverage, sufficient: coverage.sufficient && !conflict, reasons }];
  }));
  return { ...player, cutoff, identity: conflict ? 'CONFLICT' : 'CURRENT_ESPN_ROSTER_ONLY_NOT_INDEPENDENTLY_VERIFIED',
    injury: 'UNCONFIRMED', lineup: 'UNCONFIRMED', clearance: false, markets };
}

export function summarize(players) {
  return Object.fromEntries(MARKETS.map(market => {
    const rows = players.map(player => player.markets[market]);
    return [market, { zero: rows.filter(row => row.availableSampleSize === 0).length,
      oneToSix: rows.filter(row => row.availableSampleSize >= 1 && row.availableSampleSize <= 6).length,
      seven: rows.filter(row => row.availableSampleSize === 7).length,
      eightPlus: rows.filter(row => row.availableSampleSize >= 8).length,
      sufficient: rows.filter(row => row.sufficient).length,
      unavailable: rows.filter(row => row.availableSampleSize == null).length }];
  }));
}

const csvCell = value => `"${String(value ?? '').replaceAll('"', '""')}"`;
export function renderCSV(players) {
  return [['game_id', 'tipoff', 'cutoff', 'team', 'team_id', 'player', 'player_id',
    'points_usable', 'rebounds_usable', 'assists_usable', 'points_gap', 'rebounds_gap', 'assists_gap', 'blockers'],
  ...players.map(player => [player.gameId, player.tipoff, player.cutoff, player.team, player.teamId, player.player, player.playerId,
    ...MARKETS.map(market => player.markets[market].availableSampleSize),
    ...MARKETS.map(market => player.markets[market].missingGames),
    MARKETS.map(market => `${market}:${player.markets[market].reasons.join('|')}`).join(';')])]
    .map(row => row.map(csvCell).join(',')).join('\n') + '\n';
}

export function renderMarkdown(report) {
  const text = ['# Full Returned NBA Slate History Audit', '', `Status: ${report.status}. Audit as of: ${report.asOf}.`,
    `Returned games: ${report.games.length}; teams: ${report.teams.length}; roster rows: ${report.players.length}; unique players: ${report.uniquePlayers}.`,
    `Requests: ${JSON.stringify(report.requests)}. Reused current-season receipts: ${report.reusedReceipts}.`, '',
    'History only: exact 2027 regular-season stats, completed-result evidence, minutes >=5, minimum 8 unchanged.',
    'Cutoff is min(audit start, target tipoff). Event dates are start times, not independently verified completion timestamps.',
    'Upstream slate completeness and source identities are NOT independently verified. Roster membership is not clearance.',
    'Official injury and lineup evidence: UNCONFIRMED globally. No injury sources fetched.',
    'Unusual team/player observations (including Harden/CLE if returned) are provider observations, not independent identity verification.',
    'Reused same-day receipts retain their original timestamps and sanitized-body hashes, and may lag fresh receipts.',
    'No prior-season fetches, predictions, prices, EV, or publication authorization.', '',
    '## Market Counts', '', '| Market | Zero | 1-6 | Seven | >=8 | Sufficient | Source unavailable |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |'];
  for (const market of MARKETS) {
    const count = report.counts[market];
    text.push(`| ${market} | ${count.zero} | ${count.oneToSix} | ${count.seven} | ${count.eightPlus} | ${count.sufficient} | ${count.unavailable} |`);
  }
  text.push('', '## Team Summary', '', '| Team | Players | Points >=8 eligible | Rebounds >=8 eligible | Assists >=8 eligible | Unavailable |',
    '| --- | ---: | ---: | ---: | ---: | ---: |');
  for (const team of report.teams) {
    const rows = report.players.filter(player => player.teamId === team.teamId);
    const counts = summarize(rows);
    text.push(`| ${team.name} | ${rows.length} | ${counts.points.sufficient} | ${counts.rebounds.sufficient} | ${counts.assists.sufficient} | ${counts.points.unavailable} |`);
  }
  text.push('', '## All Eligible Exact Markets', '');
  const eligible = report.players.flatMap(player => MARKETS.filter(market => player.markets[market].sufficient)
    .map(market => `${player.player} (${player.playerId}), ${player.team}: ${market} = ${player.markets[market].availableSampleSize}`));
  text.push(...(eligible.length ? eligible.map(line => `- ${line}`) : ['None.']));
  text.push('', '## Team Details', '');
  for (const team of report.teams) {
    text.push(`### ${team.name}`, '');
    for (const player of report.players.filter(row => row.teamId === team.teamId)) {
      text.push(`- ${player.player} (${player.playerId}): ${MARKETS.map(market => `${market} ${player.markets[market].availableSampleSize ?? 'SOURCE_UNAVAILABLE'}`).join(', ')}.`);
    }
    text.push('');
  }
  text.push('## Failures', '', ...report.failures.map(failure => `- ${JSON.stringify(failure)}`));
  return text.join('\n') + '\n';
}

async function optionalJSON(path, fallback) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}

export async function main(args = process.argv.slice(2)) {
  const replayArg = args.find(arg => arg.startsWith('--replay='));
  assert.ok((args.includes('--collect-free-espn') ? 1 : 0) + (replayArg ? 1 : 0) === 1,
    'Choose --collect-free-espn or --replay=reports/nba-v2/full-slate-history-...');
  assert.ok(args.every(arg => arg === '--collect-free-espn' || arg.startsWith('--replay=')), 'Unknown argument');
  const replayDirectory = replayArg ? resolve(ROOT, replayArg.slice('--replay='.length)) : null;
  if (replayDirectory) assert.ok(relative(resolve(ROOT, 'reports/nba-v2'), replayDirectory).startsWith('full-slate-history-'), 'Replay directory outside owned reports');
  const prior = replayDirectory ? JSON.parse(await readFile(resolve(replayDirectory, 'report.json'), 'utf8')) : null;
  const asOf = prior?.asOf ?? new Date().toISOString();
  if (!prior) assert.equal(easternDate(asOf), DATE, 'Live collection must run on target Eastern date');
  const directory = replayDirectory ?? resolve(ROOT, `reports/nba-v2/full-slate-history-${asOf.replaceAll(':', '-').replaceAll('.', '-')}`);
  await mkdir(directory, { recursive: true });
  const saved = prior ? JSON.parse(await readFile(resolve(directory, 'transport.source.json'), 'utf8'))
    : reusableSources(await optionalJSON(resolve(ROOT, 'reports/nba-v2/current-history-audit-2026-11-02/sources.json'), []),
      await optionalJSON(resolve(ROOT, 'reports/nba-v2/current-history-audit-2026-11-02/audit.json'), {}), asOf);
  const boundary = createBoundary({ saved, replay: Boolean(prior) });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = boundary.fetch;
  const failures = [];
  const report = { status: 'PARTIAL', asOf, targetDate: DATE, targetSeason: 2027, minimumGames: 8,
    upstreamSlateCompleteness: 'NOT_INDEPENDENTLY_VERIFIED', officialInjury: 'UNCONFIRMED', lineup: 'UNCONFIRMED',
    paidRequests: 0, credentialsRead: false, productionWrites: 0, priorSeasonRequests: 0,
    games: [], teams: [], players: [], failures, injuryAnnotations: [] };
  try {
    installLocalTypeScriptLoader();
    const { getNBAPlayerGameLogs } = await import('../lib/nba/stats.ts');
    const { getNBATeamRoster } = await import('../lib/nba/players.ts');
    const { auditNBAHistoryCoverage } = await import('../lib/nba/prediction/historyCoverage.ts');
    const response = await boundary.fetch(SCORE);
    assert.ok(response.ok, `Scoreboard HTTP ${response.status}`);
    const slate = slateFrom(await response.json());
    Object.assign(report, { games: slate.games, excludedEvents: slate.excluded, returnedEvents: slate.returnedEvents });
    report.teams = [...new Map(slate.games.flatMap(game => game.teams.map(team => [team.teamId,
      { ...team, gameId: game.gameId, tipoff: game.tipoff }]))).values()];
    const rosterRows = [];
    await Promise.all(report.teams.map(async team => {
      try {
        const players = await getNBATeamRoster(team.teamId);
        assert.ok(players.length, 'Empty or identity-mismatched roster');
        const receipt = boundary.receipts.find(source => source.url === rosterURL(team.teamId));
        const rawAthletes = rosterAthletes(JSON.parse(receipt.body), Number(team.teamId));
        team.rosterSource = rosterURL(team.teamId);
        team.rosterPlayers = players.length;
        for (const player of players) rosterRows.push({ playerId: String(player.id), player: player.name,
          gameId: team.gameId, tipoff: team.tipoff, teamId: team.teamId, team: team.name,
          nameEvidence: rawAthletes.find(athlete => String(athlete.id) === String(player.id)) ?? null });
      } catch (error) { failures.push({ teamId: team.teamId, stage: 'roster', reason: error.message }); }
    }));
    const uniqueRows = [...new Map(rosterRows.map(player => [`${player.teamId}|${player.playerId}`, player])).values()];
    const memberships = new Map();
    for (const player of uniqueRows) {
      const teams = memberships.get(player.playerId) ?? new Set();
      teams.add(player.teamId);
      memberships.set(player.playerId, teams);
    }
    const history = new Map();
    await Promise.all([...memberships.keys()].map(async playerId => {
      try { history.set(playerId, { logs: await getNBAPlayerGameLogs(Number(playerId), 2027) }); }
      catch (error) {
        history.set(playerId, { logs: [], failure: error.message });
        failures.push({ playerId, stage: 'history', reason: error.message });
      }
    }));
    report.players = uniqueRows.map(player => auditPlayer(player, history.get(player.playerId).logs,
      auditNBAHistoryCoverage, asOf, history.get(player.playerId).failure, memberships.get(player.playerId).size > 1))
      .sort((first, second) => first.team.localeCompare(second.team) || first.player.localeCompare(second.player));
    report.identityConflicts = [...memberships].filter(([, teams]) => teams.size > 1).map(([playerId, teams]) => ({ playerId, teams: [...teams] }));
    const injuryPath = 'reports/nba-v2/full-slate-free-preparation-2026-11-02T20-19-30-780Z/report.json';
    const injury = prior ? prior.injuryEvidence : await optionalJSON(resolve(ROOT, injuryPath), null);
    report.injuryEvidence = injury;
    report.injuryEvidencePath = injuryPath;
    for (const player of report.players) {
      player.secondaryInjuryReports = (injury?.games ?? []).filter(game => game.gameId === player.gameId)
        .flatMap(game => game.teams).filter(team => String(team.teamId) === player.teamId)
        .flatMap(team => team.secondaryReports ?? []).filter(row => String(row.playerId) === player.playerId
          && String(row.explicitAthleteTeamId) === player.teamId);
    }
    const validFullSlate = slate.games.length === 15 && report.teams.length === 30 && slate.returnedEvents === 15 && !slate.excluded.length;
    report.fullReturnedSlateInspected = validFullSlate && !failures.length;
    report.status = report.fullReturnedSlateInspected ? 'COMPLETE_RETURNED_SLATE_HISTORY_AUDIT' : 'PARTIAL_RETURNED_SLATE_HISTORY_AUDIT';
  } catch (error) { failures.push({ stage: 'collection', reason: error.message }); }
  finally {
    globalThis.fetch = originalFetch;
    report.completedAt = new Date().toISOString();
    report.requests = { ...boundary.counts };
    report.requestTotal = Object.values(boundary.counts).reduce((sum, count) => sum + count, 0);
    report.stoppedAfter429 = boundary.stopped;
    report.reusedReceipts = boundary.receipts.filter(source => source.reused).length;
    report.uniquePlayers = new Set(report.players.map(player => player.playerId)).size;
    report.counts = summarize(report.players);
    report.eligibleExactMarkets = report.players.flatMap(player => MARKETS.filter(market => player.markets[market].sufficient)
      .map(market => ({ playerId: player.playerId, player: player.player, team: player.team, market,
        statField: market === 'rebounds' ? 'totalRebounds' : market, usableGames: player.markets[market].availableSampleSize })));
    report.sources = boundary.receipts.map(({ body, raw, ...metadata }) => metadata);
    report.replay = Boolean(prior);
    if (!prior) await writeFile(resolve(directory, 'transport.source.json'), JSON.stringify(boundary.receipts));
    const prefix = prior ? 'replay' : 'report';
    await writeFile(resolve(directory, `${prefix}.json`), JSON.stringify(report, null, 2));
    await writeFile(resolve(directory, `${prefix}.csv`), renderCSV(report.players));
    await writeFile(resolve(directory, `${prefix}.md`), renderMarkdown(report));
  }
  if (prior) {
    assert.deepEqual(report.players, prior.players, 'Offline player coverage differs');
    assert.deepEqual(report.counts, prior.counts, 'Offline counts differ');
    assert.equal(report.requestTotal, 0, 'Replay must not access network');
  }
  console.log(JSON.stringify({ directory: relative(ROOT, directory), status: report.status,
    requests: report.requests, reused: report.reusedReceipts, games: report.games.length, teams: report.teams.length,
    players: report.players.length, uniquePlayers: report.uniquePlayers, counts: report.counts,
    failures: failures.length, stoppedAfter429: report.stoppedAfter429,
    eligibleSample: report.eligibleExactMarkets.slice(0, 15) }, null, 2));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}