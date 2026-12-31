import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { runInNewContext } from 'node:vm';

const root = fileURLToPath(new URL('../../', import.meta.url));
const targetSeason = Number(process.argv[2] ?? 2026);
assert([2025, 2026].includes(targetSeason), 'Use ESPN season 2025 or 2026');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => readFileSync(join(root, path), 'utf8');
const original = JSON.parse(read('reports/nba-v2/validation.json'));
const freeze = JSON.parse(read('reports/nba-v2/prospective-freeze-v1.json'));
const historicalFreeze = JSON.parse(read('reports/nba-v2/holdout-freeze.json'));
const protectedPaths = [...new Set([
  ...Object.keys(historicalFreeze.files),
  ...['predictionLogic', 'diagnosticLogic', 'validationConstants', 'publicationCriteria'].map(key => freeze[key].file),
  'scripts/nba-v2/backtest.mjs', 'reports/nba-v2/validation.json',
  'reports/nba-v2/prospective-freeze-v1.json', 'reports/nba-v2/holdout-freeze.json',
])];
const before = Object.fromEntries(protectedPaths.map(path => [path, hash(read(path))]));
const freezeChecks = [
  ...Object.entries(historicalFreeze.files).map(([path, expected]) => ({ manifest: 'holdout-freeze', path, expected, actual: before[path], matches: before[path] === expected })),
  ...['predictionLogic', 'diagnosticLogic', 'validationConstants', 'publicationCriteria'].map(key => {
    const { file: path, sha256: expected } = freeze[key];
    return { manifest: 'prospective-freeze', path, expected, actual: before[path], matches: before[path] === expected };
  }),
];
const logDirectory = 'data/nba-v2/cache/logs';
const names = readdirSync(join(root, logDirectory));
const cohort = names.filter(name => name.endsWith(`-${targetSeason}.json`))
  .map(name => name.slice(0, -`-${targetSeason}.json`.length)).sort((first, second) => Number(first) - Number(second));
const output = join(root, 'reports/nba-v2', `offline-calibration-replay-${new Date().toISOString().replaceAll(':', '-')}-${targetSeason}`);
const evidence = {
  generatedAt: new Date().toISOString(), targetSeason, priorSeason: targetSeason - 1,
  scope: 'Independent offline execution of the existing evaluator, not external review or untouched-holdout certification.',
  cohort: 'Players with retained normalized target-season logs; not a reconstruction of the original 517-player roster.',
  originalReport: { generatedAt: original.generatedAt, metrics: original.metrics, calibrationBins: original.calibrationBins },
  freezeChronology: { calibrationReport: original.generatedAt, historicalFreeze: historicalFreeze.frozenAt,
    prospectiveFreeze: freeze.frozenAt, warning: freeze.holdout },
  protectedHashesBefore: before, freezeChecks, inputs: [], networkRequests: 0, paidRequests: 0,
  externalReview: false, untouchedHoldoutCertified: false, evValidated: false, publishable: false,
};
const sources = new Map();
const audit = { projections: 0, namespaceViolations: 0, targetGameLeakage: 0, currentCountViolations: 0,
  priorGamesCountedAsCurrent: 0, holdoutPlayers: new Set(), developmentPlayers: new Set() };
let replay;
try {
  assert.equal(before[freeze.predictionLogic.file], freeze.predictionLogic.sha256, 'Frozen calibration model hash');
  assert(cohort.length > 0, `MISSING_RETAINED_TARGET_SEASON: ${targetSeason}; original 4509-result replay cannot run without real season-2026 logs and original roster responses`);
  const load = (playerId, season) => {
    const path = `${logDirectory}/${playerId}-${season}.json`;
    assert(names.includes(`${playerId}-${season}.json`), `Missing retained input: ${path}`);
    const bytes = read(path);
    const rows = JSON.parse(bytes);
    assert(Array.isArray(rows), path);
    evidence.inputs.push({ path, sha256: hash(bytes), records: rows.length, season });
    for (const row of rows) {
      assert.equal(String(row.playerId), playerId, `Player namespace: ${path}`);
      assert.equal(row.season, season, `Season namespace: ${path}`);
      const date = Date.parse(row.date);
      assert(date >= Date.parse(`${season - 1}-07-01`) && date < Date.parse(`${season}-07-01`), `Season date: ${path}`);
      assert(Number.isFinite(row.minutes) && ['points', 'totalRebounds', 'assists'].every(key => Number.isFinite(row[key])), `Invalid stats: ${path}`);
    }
    sources.set(`${playerId}:${season}`, rows);
    return rows;
  };
  for (const playerId of cohort) for (const season of [targetSeason - 1, targetSeason]) load(playerId, season);
  const modelSource = stripTypeScriptTypes(read(freeze.predictionLogic.file)).replaceAll('export ', '');
  const model = runInNewContext(`${modelSource}\n;({ projectNBAEarlySeason, NBA_V2_MODEL_VERSION, NBA_V2_PARAMETERS })`);
  const project = input => {
    const result = model.projectNBAEarlySeason(input);
    audit.projections += 1;
    const cutoff = Date.parse(input.targetTipoff);
    if ([...input.priorSeason, ...input.currentSeason].some(row => Date.parse(row.date) >= cutoff)) audit.targetGameLeakage += 1;
    const qualifyingCurrent = input.currentSeason.filter(row => Date.parse(row.date) < cutoff && row.minutes >= model.NBA_V2_PARAMETERS.minimumMinutes && Number.isFinite(row.value));
    if (result.currentSeasonGames !== qualifyingCurrent.length) audit.currentCountViolations += 1;
    const priorIds = new Set(input.priorSeason.map(row => row.gameId));
    if (input.currentSeason.some(row => priorIds.has(row.gameId))) audit.priorGamesCountedAsCurrent += 1;
    return result;
  };
  let source = read('scripts/nba-v2/backtest.mjs');
  const imports = /import .* from .*;\n/g;
  assert.equal((source.match(imports) ?? []).length, 2);
  source = source.replace(imports, '').replace('const TARGET_SEASON = 2026;', `const TARGET_SEASON = ${targetSeason};`)
    .replace('const PRIOR_SEASON = 2025;', `const PRIOR_SEASON = ${targetSeason - 1};`);
  const rosterStart = source.indexOf('const teams =');
  const rosterEnd = source.indexOf('const predictions =');
  assert(rosterStart > 0 && rosterEnd > rosterStart);
  source = source.slice(0, rosterStart) + 'const playerIds = new Set(retainedPlayerIds);\n' + source.slice(rosterEnd);
  assert(source.includes('predictions.push({ market,'));
  source = source.replace('predictions.push({ market,', 'predictions.push({ playerId, gameId: game.gameId, targetTipoff: game.date, currentSeasonGames: projection.currentSeasonGames, priorSeasonGames: projection.priorSeasonGames, market,');
  replay = await runInNewContext(`(async () => { ${source}\nreturn { report, predictions }; })()`, {
    ...model, projectNBAEarlySeason: project, retainedPlayerIds: cohort,
    fetch: async rawUrl => {
      const url = new URL(rawUrl);
      assert.equal(url.hostname, 'site.web.api.espn.com');
      const match = url.pathname.match(/\/athletes\/(\d+)\/gamelog$/);
      assert(match, 'Only retained gamelog reads permitted');
      const rows = sources.get(`${match[1]}:${url.searchParams.get('season')}`);
      assert(rows, 'Missing retained gamelog; network fallback forbidden');
      const keys = ['minutes', 'points', 'totalRebounds', 'assists'];
      return { ok: true, json: async () => ({ names: keys,
        events: Object.fromEntries(rows.map(row => [row.gameId, { gameDate: row.date }])),
        seasonTypes: [{ displayName: 'Regular Season', categories: [{ events: rows.map(row => ({ eventId: row.gameId, stats: keys.map(key => row[key]) })) }] }],
      }) };
    },
    mkdirSync: () => {}, writeFileSync: () => {}, console: { log: () => {} },
  });
  replay.report.sample = `First 10 retained ${targetSeason - 1}-${String(targetSeason).slice(-2)} regular-season games per retained player; preceding season as separate prior.`;
  const dates = [];
  for (const playerId of cohort) {
    const rows = sources.get(`${playerId}:${targetSeason}`);
    const candidates = [...new Map(rows.map(row => [row.gameId, row])).values()].sort((first, second) => Date.parse(first.date) - Date.parse(second.date)).slice(0, 10);
    const eligible = candidates.filter(row => row.minutes >= model.NBA_V2_PARAMETERS.minimumMinutes);
    const prior = sources.get(`${playerId}:${targetSeason - 1}`).filter(row => row.minutes >= model.NBA_V2_PARAMETERS.minimumMinutes);
    if (prior.length >= model.NBA_V2_PARAMETERS.minimumPriorGames && eligible.length) {
      audit[Number(playerId) % 2 ? 'holdoutPlayers' : 'developmentPlayers'].add(playerId);
      dates.push(...eligible.map(row => row.date));
    }
  }
  dates.sort((first, second) => Date.parse(first) - Date.parse(second));
  evidence.targetDates = { first: dates[0], last: dates.at(-1) };
  const heldoutRows = replay.predictions.filter(row => row.holdout);
  evidence.heldoutDates = { first: heldoutRows.map(row => row.targetTipoff).sort()[0], last: heldoutRows.map(row => row.targetTipoff).sort().at(-1) };
  evidence.records = {
    sourceRows: evidence.inputs.reduce((sum, input) => sum + input.records, 0),
    predictions: replay.predictions.length, heldoutPredictions: heldoutRows.length,
    developmentPredictions: replay.predictions.length - heldoutRows.length,
    heldoutPlayerGames: new Set(heldoutRows.map(row => `${row.playerId}:${row.gameId}`)).size,
    heldoutGames: new Set(heldoutRows.map(row => row.gameId)).size,
    currentSeasonCounts: Object.fromEntries([...new Set(heldoutRows.map(row => row.currentSeasonGames))].sort((first, second) => first - second)
      .map(count => [count, heldoutRows.filter(row => row.currentSeasonGames === count).length])),
  };
  assert(heldoutRows.every(row => Number(row.playerId) % 2 === 1 && row.currentSeasonGames <= 9));
  assert(replay.predictions.filter(row => !row.holdout).every(row => Number(row.playerId) % 2 === 0));
  evidence.audit = { ...audit, holdoutPlayers: audit.holdoutPlayers.size, developmentPlayers: audit.developmentPlayers.size };
  assert.equal(audit.targetGameLeakage + audit.currentCountViolations + audit.priorGamesCountedAsCurrent, 0);
  evidence.report = replay.report;
  evidence.status = 'RETAINED_COHORT_DIAGNOSTIC_EXECUTED_NOT_ORIGINAL_REPRODUCTION';
  evidence.reproducesOriginal4509 = false;
} catch (error) {
  evidence.status = 'BLOCKED';
  evidence.blocker = error.message;
  process.exitCode = 1;
}
evidence.protectedHashesAfter = Object.fromEntries(protectedPaths.map(path => [path, hash(read(path))]));
assert.deepEqual(evidence.protectedHashesAfter, before, 'Protected file changed');
evidence.protectedFilesUnchanged = true;
mkdirSync(output, { recursive: false });
writeFileSync(join(output, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`, { flag: 'wx' });
if (replay) writeFileSync(join(output, 'predictions.json'), `${JSON.stringify(replay.predictions, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify({ artifact: relative(root, output), status: evidence.status, blocker: evidence.blocker,
  targetDates: evidence.targetDates, audit: evidence.audit, metrics: evidence.report?.metrics,
  calibrationPassed: evidence.report?.calibrationPassed, protectedFilesUnchanged: true }, null, 2));