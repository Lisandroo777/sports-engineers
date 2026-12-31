import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { MARKETS, SITE, sha, digest, instant, id, counts, mergeObservation, addSource,
  scoreboardURL, summaryURL, verifyReceipt } from '../lib/nba/historyUpdateCore.mjs';
export { MARKETS, SITE, sha, digest, instant, id, easternDate, scoreboardURL, summaryURL,
  verifyReceipt, counts, mergeObservation, addSource, eventIdentity, aliases, fieldNames,
  summaryObservations, update } from '../lib/nba/historyUpdateCore.mjs';

export const SEED = 'reports/nba-v2/full-slate-history-2026-11-02T20-22-59-704Z';

let parsers;
async function loadParsers() {
  if (!parsers) {
    installLocalTypeScriptLoader();
    parsers = Promise.all([import('../lib/nba/stats.ts')]);
  }
  return parsers;
}

export async function prepare(report, receipts, { preparedAt = new Date().toISOString(), inputHashes = {} } = {}) {
  assert.equal(report.targetSeason, 2027);
  const watch = report.players.filter(player => MARKETS.every(market => player.markets[market].availableSampleSize === 7));
  assert.equal(watch.length, 44, 'Expected exactly 44 seven-game players');
  assert.equal(new Set(watch.map(player => String(player.playerId))).size, 44, 'Duplicate watch identity');
  const state = { schema: 'nba-v1-watchlist/1', revision: 0, previous: null, preparedAt,
    fetchedAsOf: null, availableAsOf: preparedAt, season: 2027, phase: 'REGULAR', minimumGames: 8,
    authorization: 'HISTORY_ONLY_NOT_MODEL_VALIDATION_OR_PUBLICATION', inputHashes,
    watch: watch.map(player => ({ playerId: id(player.playerId), name: player.player, teamId: id(player.teamId),
      team: player.team, targetGameId: id(player.gameId), auditCutoff: player.cutoff })),
    sources: [], observations: [], processedGames: [], pendingGames: [], scoreboardChecks: [],
    contract: { version: 1, originalKnownAt: 'null: cannot reconstruct original historical knowledge',
      knownAt: 'Retained terminal receipt evidence; legacy seeds without terminal evidence use conservative preparedAt, never original fetchedAt',
      availableAt: 'Same as knownAt; require <= forward cutoff and startedAt < cutoff',
      completion: 'Seed result only; incremental requires both scoreboard and summary final',
      eligibility: 'Distinct game IDs; explicit participation; minutes >=5; finite exact market; >=8 is history coverage only',
      corrections: 'Never overwrite. Separate immutable correction review; no automatic adoption.' } };
  const [{ getNBAPlayerGameLogs }] = await loadParsers();
  const originalFetch = globalThis.fetch;
  let allowed;
  let calls = 0;
  globalThis.fetch = async input => {
    assert.equal(String(input), allowed.url, 'Seed boundary denied non-watch history request');
    calls += 1;
    return new Response(allowed.body, { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    for (const player of state.watch) {
      const url = `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${player.playerId}/gamelog?season=2027`;
      const matches = receipts.filter(source => source.url === url);
      assert.equal(matches.length, 1, 'Missing or ambiguous watch history receipt');
      allowed = matches[0];
      verifyReceipt(allowed, preparedAt, true);
      addSource(state, allowed);
      const availableAt = allowed.completedAt ?? preparedAt;
      const logs = await getNBAPlayerGameLogs(player.playerId, 2027);
      for (const log of logs) {
        if (log.season !== 2027 || log.phase !== 'REGULAR' || !log.result
          || instant(log.date) >= instant(player.auditCutoff) || log.gameId === player.targetGameId) continue;
        const stats = { points: log.stats.points ?? null, rebounds: log.stats.totalRebounds ?? null, assists: log.stats.assists ?? null };
        mergeObservation(state, { playerId: player.playerId, teamId: player.teamId, gameId: id(log.gameId),
          startedAt: log.date, completedAt: null, completionEvidence: 'SAVED_GAMELOG_RESULT_NOT_COMPLETION_TIME',
          result: log.result, didNotPlay: false, minutes: log.stats.minutes ?? null, stats,
          observedAt: availableAt, knownAt: availableAt, availableAt,
          availabilityEvidence: allowed.completedAt ? 'ORIGINAL_TERMINAL_RECEIPT' : 'PREPARATION_TIME_ORIGINAL_TERMINAL_UNKNOWN',
          originalKnownAt: null, source: { url, sha256: allowed.sha256, fetchedAt: allowed.fetchedAt, completedAt: allowed.completedAt ?? null },
          identityEvidence: 'SEED_ROSTER_TEAM_NOT_INDEPENDENT_HISTORICAL_TEAM_VERIFICATION' });
      }
      assert.deepEqual(counts(state, player.playerId), { points: 7, rebounds: 7, assists: 7 }, `Seed mismatch ${player.name}`);
    }
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(calls, 44, 'Seed must replay only 44 saved logs');
  state.fetchedAsOf = new Date(Math.max(...state.sources.filter(source => source.completedAt).map(source => instant(source.completedAt)))).toISOString();
  state.pendingGames = report.games.filter(game => game.teams.some(team => state.watch.some(player => player.teamId === String(team.teamId))))
    .map(game => ({ gameId: String(game.gameId), startedAt: game.tipoff, teamIds: game.teams.map(team => String(team.teamId)), reason: 'AWAITING_FINAL_SCOREBOARD' }));
  return state;
}

export function transport({ saved = null, clock = () => new Date().toISOString(), fetchImpl = globalThis.fetch } = {}) {
  const requests = [];
  return { requests, async fetchSource(url) {
    assert.ok(url.startsWith(`${SITE}/scoreboard?dates=`) || url.startsWith(`${SITE}/summary?event=`), 'Endpoint denied');
    const parsed = new URL(url);
    assert.ok(url === (parsed.pathname.endsWith('/scoreboard')
      ? scoreboardURL(`${parsed.searchParams.get('dates').slice(0, 4)}-${parsed.searchParams.get('dates').slice(4, 6)}-${parsed.searchParams.get('dates').slice(6, 8)}`)
      : summaryURL(parsed.searchParams.get('event'))), 'Endpoint query denied');
    requests.push(url);
    if (saved) {
      const matches = saved.filter(source => source.url === url);
      assert.equal(matches.length, 1, 'Offline receipt missing or ambiguous; network denied');
      return matches[0];
    }
    const fetchedAt = clock();
    const response = await fetchImpl(url, { method: 'GET', redirect: 'error', credentials: 'omit',
      headers: { accept: 'application/json' }, signal: AbortSignal.timeout(25000) });
    assert.ok(!response.redirected && (!response.url || response.url === url), 'Redirect denied');
    const body = await response.text();
    const completedAt = clock();
    return { url, fetchedAt, completedAt, status: response.status, body, sha256: sha(body),
      hashScope: 'Full transport response text, UTF-8 SHA-256', httpDate: response.headers.get('date') };
  } };
}

export function correctionReview(state, source, reviewedAt = new Date().toISOString()) {
  const raw = verifyReceipt(source, reviewedAt);
  const gameId = id(raw.header?.id);
  assert.equal(source.url, summaryURL(gameId), 'Correction summary identity mismatch');
  const processed = state.processedGames.find(game => game.gameId === gameId);
  assert.ok(processed, 'Correction requires an already processed game');
  assert.notEqual(source.sha256, processed.summarySha256, 'No changed summary body to review');
  return { status: 'REVIEW_ONLY_NOT_APPLIED', createdAt: reviewedAt, gameId,
    source, existing: state.sources.filter(row => row.url === source.url),
    existingObservations: state.observations.filter(row => row.gameId === gameId),
    policy: 'Original observations and availability remain immutable. Review is not adoption or model authorization.' };
}

export async function writeState(directory, state, previous = null) {
  const payload = structuredClone(state);
  payload.revision = previous ? previous.payload.revision + 1 : 0;
  payload.previous = previous ? { file: basename(previous.path), sha256: previous.sha256 } : null;
  const sha256 = digest(payload);
  const envelope = { sha256, payload };
  const path = resolve(directory, `revision-${String(payload.revision).padStart(4, '0')}-${sha256}.json`);
  await mkdir(directory, { recursive: true });
  await writeFile(path, JSON.stringify(envelope, null, 2) + '\n', { flag: 'wx' });
  return { ...envelope, path };
}

export async function readState(path, visited = new Set()) {
  path = resolve(path);
  assert.ok(!visited.has(path), 'Revision cycle');
  visited.add(path);
  const envelope = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(digest(envelope.payload), envelope.sha256, 'State SHA mismatch');
  assert.equal(basename(path), `revision-${String(envelope.payload.revision).padStart(4, '0')}-${envelope.sha256}.json`, 'Revision filename mismatch');
  for (const source of envelope.payload.sources) verifyReceipt(source,
    envelope.payload.availableAsOf ?? envelope.payload.fetchedAsOf, true);
  if (envelope.payload.previous) {
    const parent = envelope.payload.previous;
    assert.equal(basename(parent.file), parent.file, 'Unsafe parent path');
    const previous = await readState(resolve(dirname(path), parent.file), visited);
    assert.equal(previous.sha256, parent.sha256, 'Previous SHA mismatch');
    assert.equal(previous.payload.revision + 1, envelope.payload.revision, 'Revision order mismatch');
    assert.deepEqual(envelope.payload.watch, previous.payload.watch, 'Watchlist changed');
    assert.deepEqual(envelope.payload.observations.slice(0, previous.payload.observations.length), previous.payload.observations, 'Observation overwrite');
    assert.deepEqual(envelope.payload.sources.slice(0, previous.payload.sources.length), previous.payload.sources, 'Source overwrite');
  } else assert.equal(envelope.payload.revision, 0, 'Missing previous revision');
  return { ...envelope, path };
}

export function output(state) {
  return { schema: state.schema, fetchedAsOf: state.fetchedAsOf, availableAsOf: state.availableAsOf ?? state.fetchedAsOf, watchCount: state.watch.length,
    names: state.watch.map(player => player.name), players: state.watch.map(player => ({ ...player, counts: counts(state, player.playerId) })),
    processedGames: state.processedGames.length, pendingGames: state.pendingGames.length,
    authorization: state.authorization, contract: state.contract };
}