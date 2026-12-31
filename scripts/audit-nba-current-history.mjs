import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createESPNBoundary, installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sourcePath = `${root}reports/nba-v2/next-live-research-result-2026-11-01.json`;
const plan = JSON.parse(await readFile(`${root}reports/nba-v2/next-live-odds-plan-2026-11-01.json`, 'utf8'));
const result = JSON.parse(await readFile(sourcePath, 'utf8'));
const directory = `${root}reports/nba-v2/current-history-audit-2026-11-02`;
const fullScope = existsSync(`${directory}/full-session-scope.json`)
  ? JSON.parse(await readFile(`${directory}/full-session-scope.json`, 'utf8')) : null;
const rows = [...result.nbaPresentation.picks.flatMap(pick => pick.subject.kind === 'PLAYER_PROP'
  ? [{ id: pick.subject.player.id, name: pick.subject.player.name, gameId: pick.subject.gameId }] : []),
...result.nbaV2Diagnostics.map(row => ({ id: row.playerId, name: row.player,
  gameId: plan.games.find(game => row.candidateId.startsWith(`${game.eventId}|`))?.gameId })),
...(fullScope?.candidates ?? []).map(row => ({ id: row.playerId, name: row.player, gameId: row.gameId }))];
const players = [...new Map(rows.filter(row => Number.isInteger(row.id) && row.id > 0 && row.gameId)
  .map(row => [`${row.id}|${row.gameId}`, row])).values()];
const collect = process.argv.includes('--collect-free-espn');
const replay = process.argv.includes('--replay');
assert.ok(collect !== replay, 'Choose --collect-free-espn or --replay; no paid fallback exists.');
installLocalTypeScriptLoader();
const { getNBAPlayerGameLogs } = await import('../lib/nba/stats.ts');
const { auditNBAHistoryCoverage } = await import('../lib/nba/prediction/historyCoverage.ts');
const transport = globalThis.fetch;
const boundary = createESPNBoundary(transport);
const saved = existsSync(`${directory}/sources.json`) ? JSON.parse(await readFile(`${directory}/sources.json`, 'utf8')) : [];
globalThis.fetch = async input => {
  const url = typeof input === 'string' ? input : input.url;
  const receipt = saved.find(entry => entry.url === url);
  if (!receipt && collect) return boundary.fetch(input);
  assert.ok(receipt, 'Offline receipt missing; network fallback denied');
  return new Response(JSON.stringify(receipt.raw), { status: receipt.status });
};
const audits = [];
const failures = [];
try {
  for (const player of players) {
    const game = plan.games.find(entry => entry.gameId === player.gameId);
    assert.ok(game, 'Target game must match approved saved identity');
    const tipoff = game.scheduledTipoffUTC;
    const targetSeason = new Date(tipoff).getUTCMonth() >= 7 ? new Date(tipoff).getUTCFullYear() + 1 : new Date(tipoff).getUTCFullYear();
    const observations = [];
    for (const season of [targetSeason, targetSeason - 1]) {
      try {
        const logs = await getNBAPlayerGameLogs(player.id, season);
        const source = `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${player.id}/gamelog?season=${season}`;
        for (const log of logs) if (log.season != null && log.phase) observations.push({ log, season: log.season, phase: log.phase, source });
      } catch {
        failures.push({ playerId: player.id, player: player.name, season, reason: 'ESPN_HISTORY_UNAVAILABLE_NO_FALLBACK' });
      }
    }
    for (const market of ['points', 'rebounds', 'assists']) audits.push(auditNBAHistoryCoverage({ playerId: player.id,
      playerName: player.name, teamId: 0, market, injury: 'UNKNOWN', targetGameId: player.gameId,
      targetTipoff: tipoff, targetSeason, targetPhase: 'REGULAR', observations }));
  }
} finally { globalThis.fetch = transport; }
const sources = [...saved, ...boundary.receipts];
const report = { status: failures.length ? 'PARTIAL_FREE_HISTORY_AUDIT' : 'COMPLETED_FREE_HISTORY_AUDIT',
  observedAt: new Date().toISOString(), replay, paidRequests: 0, creditsSpent: 0,
  scope: fullScope ? `Full saved session: ${fullScope.candidates.length} candidates, plus delivered diagnostic identities.`
    : 'Identifiable players in compact saved response only; not the full 947-candidate session pool.',
  sessionId: result.researchSessionId, players: players.length, marketRows: audits.length,
  qualifiedHistoryRows: audits.filter(row => row.sufficient).length, minimumGames: 8,
  independentIdentityVerification: false,
  limitations: ['Player IDs originate from the saved session. New identity verification is not implied.',
    'Prior-season observations never satisfy current-season sample requirements.',
    'Historical minimum passing does not establish availability, EV validation, or publication authorization.'],
  sources: sources.map(source => ({ url: source.url, fetchedAt: source.fetchedAt, status: source.status,
    sha256: createHash('sha256').update(JSON.stringify(source.raw)).digest('hex') })), failures, audits };
await mkdir(directory, { recursive: true });
if (collect) await writeFile(`${directory}/sources.json`, JSON.stringify(sources, null, 2));
await writeFile(`${directory}/${replay ? 'replay' : 'audit'}.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: report.status, players: report.players, marketRows: report.marketRows,
  sufficient: report.qualifiedHistoryRows, failures: failures.length, freeSourceReceipts: sources.length,
  paidRequests: 0, creditsSpent: 0, audit: `reports/nba-v2/current-history-audit-2026-11-02/${replay ? 'replay' : 'audit'}.json` }, null, 2));