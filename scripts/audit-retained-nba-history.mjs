import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGET, sha256 } from './isolated-nba-test-safety.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

export function auditRetainedHistory(checkpoint, { auditNBAHistoryCoverage, nbaObservedGamesFromLogs, mergeModelObservations }) {
  assert.equal(sha256(JSON.stringify(checkpoint.snapshot)), checkpoint.sha256, 'CHECKPOINT_DIGEST_MISMATCH');
  const { inputs, receipts, retainedAt } = checkpoint.snapshot;
  for (const receipt of receipts) assert.equal(sha256(receipt.body), receipt.sha256, 'SOURCE_DIGEST_MISMATCH');
  const rows = inputs.players.filter(row => row.eligible).map(row => {
    const snapshot = inputs.contexts.find(entry => entry.teamId === row.identity.team.id).snapshot;
    const teamId = row.identity.team.id;
    const input = { playerId: row.identity.id, playerName: row.identity.name, teamId, market: 'points',
      targetGameId: TARGET.gameId, targetTipoff: TARGET.tipoff, targetSeason: 2027, targetPhase: 'REGULAR', injury: 'UNKNOWN' };
    const parsed = auditNBAHistoryCoverage({ ...input, observations: nbaObservedGamesFromLogs(row.currentHistory) });
    const merged = auditNBAHistoryCoverage({ ...input, observations: mergeModelObservations(row.currentHistory, snapshot, row.identity.id, teamId) });
    const calendar = snapshot.calendar.filter(game => game.seasonId === '2027' && game.phase === 'REGULAR' && game.completed
      && [game.homeTeamId, game.awayTeamId].includes(teamId) && Date.parse(game.startsAt) < Date.parse(retainedAt));
    const summaries = snapshot.games.filter(game => game.seasonId === '2027' && game.phase === 'REGULAR' && game.completed
      && [game.homeTeamId, game.awayTeamId].includes(teamId));
    const participation = summaries.map(game => ({ gameId: game.gameId,
      player: game.teams.find(team => team.teamId === teamId)?.players.find(player => player.playerId === row.identity.id) }));
    const gamelogReceipts = receipts.filter(receipt => {
      const url = new URL(receipt.url);
      return url.pathname.endsWith(`/athletes/${row.identity.id}/gamelog`) && url.searchParams.get('season') === '2027';
    });
    const rawRegularIds = new Set(gamelogReceipts.flatMap(receipt => (JSON.parse(receipt.body).seasonTypes ?? [])
      .filter(phase => /regular/i.test(`${phase.displayName ?? ''} ${phase.type ?? ''}`))
      .flatMap(phase => (phase.categories ?? []).filter(category => category.type === 'event')
        .flatMap(category => (category.events ?? []).map(event => event.eventId)))));
    return { playerId: row.identity.id, player: row.identity.name, teamId, teamCompletedRegularGames: calendar.length,
      teamRegularSummaries: summaries.length, explicitSeasonReceipts: gamelogReceipts.length,
      rawRegularRows: rawRegularIds.size, parsedRegularRows: parsed.completedGames, usableCurrentGames: parsed.availableSampleSize,
      mergedUsableCurrentGames: merged.availableSampleSize, missingPointsGameIds: parsed.missingMarketGameIds,
      unusableMinutesGameIds: parsed.unusableMinutesGameIds, excludedObservations: parsed.excludedObservations,
      rawRowsMissingFromParsed: [...rawRegularIds].filter(id => !row.currentHistory.some(log => log.gameId === id)),
      completedScheduleGamesMissingSummary: calendar.filter(game => !summaries.some(summary => summary.gameId === game.gameId)).map(game => game.gameId),
      snapshotRecoveredGameIds: merged.usable.filter(game => !parsed.usable.some(existing => existing.gameId === game.gameId)).map(game => game.gameId),
      knownDnpGames: participation.filter(entry => entry.player?.didNotPlay === true).map(entry => entry.gameId),
      absentPlayerSummaryRows: participation.filter(entry => entry.player == null).map(entry => entry.gameId),
      sufficient: merged.sufficient,
      explanation: calendar.length < 8 ? 'TEAM_HAS_FEWER_THAN_EIGHT_COMPLETED_REGULAR_GAMES'
        : merged.sufficient ? 'EXISTING_EIGHT_GAME_COVERAGE_MET'
          : parsed.unusableMinutesGameIds.length > 0 ? 'UNUSABLE_MINUTES_AND_OR_MISSED_PARTICIPATION'
            : 'PLAYER_HAS_FEWER_THAN_EIGHT_QUALIFYING_COMPLETED_ROWS' };
  });
  return { auditedAt: new Date().toISOString(), evidenceRetainedAt: retainedAt, targetGameId: TARGET.gameId,
    playerCount: rows.length, eightGamePlayers: rows.filter(row => row.sufficient).length, players: rows,
    missingRawParsedRows: rows.reduce((count, row) => count + row.rawRowsMissingFromParsed.length, 0),
    missingScheduleSummaries: rows.reduce((count, row) => count + row.completedScheduleGamesMissingSummary.length, 0),
    snapshotRecoveredRows: rows.reduce((count, row) => count + row.snapshotRecoveredGameIds.length, 0),
    sportsbookRequests: 0, productionWrites: 0,
    limitations: ['Prior-season and preseason observations do not satisfy the current-season eight-game gate',
      'Missing player summary rows are not assumed DNP or invented games', 'This audits retained sources, not undiscovered games outside those sources'] };
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.equal(process.argv[2], '--offline');
  globalThis.fetch = async () => { throw new Error('OFFLINE_NETWORK_DENIED'); };
  const directory = process.argv[3];
  assert.ok(directory?.includes('deepside-nba-isolated-'), 'EXACT_LOCAL_CHECKPOINT_DIRECTORY_REQUIRED');
  const hook = installLocalTypeScriptLoader();
  try {
    const { auditNBAHistoryCoverage } = await import('../lib/nba/prediction/historyCoverage.ts');
    const { nbaObservedGamesFromLogs } = await import('../lib/nba/prediction/contextAdapter.ts');
    const { mergeModelObservations } = await import('../lib/finder/nbaEngine.ts');
    const checkpoint = JSON.parse(readFileSync(resolve(directory, 'pre-dispatch-inputs.json')));
    const report = auditRetainedHistory(checkpoint, { auditNBAHistoryCoverage, nbaObservedGamesFromLogs, mergeModelObservations });
    writeFileSync(resolve(directory, 'history-coverage-audit.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(report, null, 2));
  } finally { hook.deregister(); }
}