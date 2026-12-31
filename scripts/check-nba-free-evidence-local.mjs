import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createESPNBoundary, sanitize } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const site = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
export const targets = [
  { gameId: '401909907', awayId: '25', away: 'Oklahoma City Thunder', homeId: '5', home: 'Cleveland Cavaliers', tipoff: '2026-11-03T00:00:00.000Z' },
  { gameId: '401909908', awayId: '8', away: 'Detroit Pistons', homeId: '30', home: 'Charlotte Hornets', tipoff: '2026-11-03T00:30:00.000Z' },
];
const teamIds = targets.flatMap(game => [game.awayId, game.homeId]);
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function injuryIdentity(athlete) {
  const ids = new Set();
  if (/^\d+$/.test(String(athlete?.id ?? ''))) ids.add(String(athlete.id));
  for (const link of athlete?.links ?? []) {
    try {
      const url = new URL(link.href);
      const match = url.pathname.match(/^\/nba\/player\/(?:[a-z]+\/)?_\/id\/(\d+)(?:\/|$)/);
      if (url.protocol === 'https:' && url.hostname === 'www.espn.com' && !url.port && !url.username && !url.password && match) ids.add(match[1]);
    } catch { continue; }
  }
  return ids.size === 1 ? [...ids][0] : null;
}

export function createEvidenceBoundary(transport, now = () => new Date().toISOString()) {
  const allowed = new Set([`${site}/scoreboard?dates=20261102&limit=100`, `${site}/injuries`,
    ...teamIds.map(id => `${site}/teams/${id}/roster`)]);
  const receipts = [];
  const visited = new Set();
  const guarded = async (input, options) => {
    const url = String(input);
    assert.ok(allowed.has(url), 'Only the six exact free ESPN endpoints are permitted');
    assert.ok(!visited.has(url) && visited.size < 6, 'Request budget exhausted or duplicate request');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { accept: 'application/json' });
    assert.ok(!options.body, 'Bodies denied');
    visited.add(url);
    const receipt = { url, fetchedAt: now(), completedAt: null, status: null, providerTimestamp: null,
      httpDate: null, lastModified: null, sha256: null, raw: null, error: null };
    receipts.push(receipt);
    try {
      const response = await transport(url, options);
      receipt.status = response.status;
      assert.ok(!response.redirected && (!response.url || response.url === url), 'Redirect denied');
      receipt.httpDate = response.headers.get('date');
      receipt.lastModified = response.headers.get('last-modified');
      const text = await response.text();
      assert.ok(Buffer.byteLength(text) <= 4_000_000, 'ESPN response exceeds local size budget');
      receipt.raw = sanitize(JSON.parse(text));
      receipt.providerTimestamp = iso(receipt.raw?.timestamp);
      receipt.sha256 = hash(receipt.raw);
      return Response.json(receipt.raw, { status: response.status });
    } catch (error) {
      receipt.error = error instanceof SyntaxError ? 'INVALID_JSON' : error?.name === 'TimeoutError' ? 'TIMEOUT' : 'SOURCE_UNAVAILABLE';
      throw new Error(receipt.error);
    } finally { receipt.completedAt = now(); }
  };
  const existing = createESPNBoundary(guarded);
  return { receipts, async read(url) {
    try {
      const response = url === `${site}/injuries`
        ? await guarded(url, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(25000) })
        : await existing.fetch(url);
      return response.ok ? await response.json() : null;
    } catch { return null; }
  } };
}

export function summarizeEvidence(receipts, asOf) {
  const good = url => receipts.find(entry => entry.url === url && entry.status === 200 && !entry.error);
  const scoreboard = good(`${site}/scoreboard?dates=20261102&limit=100`);
  const injuries = good(`${site}/injuries`);
  const feed = injuries?.raw;
  const feedTime = iso(feed?.timestamp);
  const age = feedTime ? Date.parse(asOf) - Date.parse(feedTime) : null;
  const feedState = !injuries ? 'UNAVAILABLE' : !Array.isArray(feed?.injuries) || !feedTime ? 'MALFORMED'
    : age < 0 ? 'FUTURE_TIMESTAMP' : age > 6 * 3600000 ? 'STALE' : 'AVAILABLE';
  const teams = teamIds.map(teamId => {
    const roster = good(`${site}/teams/${teamId}/roster`);
    const identityVerified = String(roster?.raw?.team?.id) === teamId;
    const athletes = identityVerified && Array.isArray(roster.raw.athletes)
      ? roster.raw.athletes.flatMap(group => group.items ?? [group]).filter(player => /^\d+$/.test(String(player.id)) && player.displayName) : [];
    const groups = Array.isArray(feed?.injuries) ? feed.injuries.filter(group => String(group.id) === teamId) : [];
    const rows = groups.flatMap(group => Array.isArray(group.injuries) ? group.injuries : []);
    const reports = rows.map(row => {
      const playerId = injuryIdentity(row.athlete);
      const reportedAt = iso(row.date);
      const reportAge = reportedAt ? Date.parse(asOf) - Date.parse(reportedAt) : null;
      const rosterMatched = String(row.athlete?.team?.id) === teamId && athletes.some(player => String(player.id) === playerId
        && player.displayName === row.athlete?.displayName);
      const recognized = ['Out', 'Doubtful', 'Questionable', 'Probable', 'Available'].includes(row.status);
      return { playerId, reportId: row.id ?? null, player: row.athlete?.displayName ?? row.athlete?.fullName ?? null, teamId,
        status: row.status ?? null, reportedAt, rawReportedAt: row.date ?? null,
        reportState: !reportedAt ? 'UNDATED' : reportAge < 0 ? 'FUTURE_TIMESTAMP' : reportAge > 48 * 3600000 ? 'STALE' : 'CURRENT',
        rosterMatched, usableSecondaryReport: feedState === 'AVAILABLE' && reportAge !== null && reportAge >= 0
          && reportAge <= 48 * 3600000 && rosterMatched && recognized,
        comment: row.longComment ?? row.shortComment ?? null, details: row.details ?? null };
    });
    return { teamId, team: roster?.raw?.team?.displayName ?? null, rosterFetchedAt: roster?.fetchedAt ?? null,
      rosterState: identityVerified && athletes.length ? 'IDENTITY_ONLY' : 'UNAVAILABLE_OR_MISMATCH',
      athletes: athletes.map(player => ({ playerId: String(player.id), player: player.displayName,
        rosterActive: player.active ?? null, availability: 'UNKNOWN' })),
      injuryGroupPresent: groups.length > 0, injuryTeamState: feedState !== 'AVAILABLE' ? feedState
        : !groups.length ? 'TEAM_NOT_LISTED_NO_CLEARANCE' : !rows.length ? 'EMPTY_NO_CLEARANCE' : 'REPORTS_PRESENT', reports };
  });
  return { asOf, injuryFeed: { state: feedState, source: `${site}/injuries`, fetchedAt: injuries?.fetchedAt
    ?? receipts.find(entry => entry.url === `${site}/injuries`)?.fetchedAt ?? null, providerTimestamp: feedTime }, teams,
    games: targets.map(target => {
      const event = scoreboard?.raw?.events?.find(event => String(event.id) === target.gameId);
      const competition = event?.competitions?.[0];
      const competitors = competition?.competitors ?? [];
      const identityVerified = iso(competition?.date ?? event?.date) === target.tipoff
        && competitors.length === 2 && [['away', target.awayId, target.away], ['home', target.homeId, target.home]]
          .every(([side, id, name]) => competitors.some(entry => entry.homeAway === side && String(entry.team?.id) === id && entry.team?.displayName === name));
      return { ...target, identityVerified, scoreboardFetchedAt: scoreboard?.fetchedAt ?? null,
        gameState: competition?.status?.type?.name ?? event?.status?.type?.name ?? null,
        observedTipoff: iso(competition?.date ?? event?.date), lineup: 'UNKNOWN', availability: 'UNRESOLVED', clearance: false,
        unresolved: [...(!identityVerified ? ['Current scoreboard does not confirm saved game identity and tipoff.'] : []),
          'No verified current official NBA injury report; official permission/discovery not attempted.',
          'No confirmed game-specific starting lineup or minutes restrictions.',
          'ESPN secondary reports and rosterActive do not establish injury clearance.'] };
    }) };
}

export async function runEvidenceCheck({ transport = globalThis.fetch, replayReceiptsPath = null } = {}) {
  const startedAt = new Date().toISOString();
  assert.equal(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(startedAt)), '2026-11-02', 'Checker is pinned to the saved November 2 slate');
  const historyDirectory = 'reports/nba-v2/current-history-audit-2026-11-02';
  const historySources = JSON.parse(await readFile(`${root}${historyDirectory}/sources.json`, 'utf8'));
  const historyAudit = JSON.parse(await readFile(`${root}${historyDirectory}/replay.json`, 'utf8'));
  assert.equal(historySources.length, 48, 'Expected exactly 48 saved logs');
  assert.equal(historyAudit.sources.length, 48);
  for (const source of historySources) {
    const previous = historyAudit.sources.find(entry => entry.url === source.url);
    assert.ok(previous && previous.sha256 === hash(source.raw) && previous.fetchedAt === source.fetchedAt && previous.status === source.status,
      'Saved history provenance mismatch; no automatic refresh');
  }
  const boundary = createEvidenceBoundary(transport);
  if (replayReceiptsPath) {
    const saved = JSON.parse(await readFile(replayReceiptsPath, 'utf8'));
    const expected = new Set([`${site}/scoreboard?dates=20261102&limit=100`, `${site}/injuries`, ...teamIds.map(id => `${site}/teams/${id}/roster`)]);
    assert.equal(saved.length, 6);
    for (const receipt of saved) {
      assert.ok(expected.delete(receipt.url), 'Unexpected or duplicate replay source');
      assert.ok(iso(receipt.fetchedAt) && Date.parse(receipt.fetchedAt) <= Date.parse(startedAt));
      if (receipt.raw !== null) assert.equal(hash(receipt.raw), receipt.sha256);
      boundary.receipts.push(receipt);
    }
  } else {
    await boundary.read(`${site}/scoreboard?dates=20261102&limit=100`);
    await boundary.read(`${site}/injuries`);
    for (const teamId of teamIds) await boundary.read(`${site}/teams/${teamId}/roster`);
  }
  const completedAt = new Date().toISOString();
  const audit = { status: 'LOCAL_SECONDARY_EVIDENCE_ONLY', startedAt, completedAt,
    replayReceiptsPath, networkRequests: replayReceiptsPath ? 0 : boundary.receipts.length, sourceReceipts: boundary.receipts.length,
    paidRequests: 0, creditsSpent: 0, storageRequests: 0, productionWrites: 0,
    historyRefreshRequests: 0, officialNBARequests: 0, clearance: false,
    history: { reusedResponses: 48, sourcesPath: `${historyDirectory}/sources.json`, auditPath: `${historyDirectory}/replay.json`,
      auditObservedAt: historyAudit.observedAt, players: historyAudit.players, qualifiedHistoryRows: historyAudit.qualifiedHistoryRows,
      sources: historyAudit.sources, limitations: historyAudit.limitations },
    ...summarizeEvidence(boundary.receipts, completedAt) };
  const directory = `${root}reports/nba-v2/free-evidence-local-2026-11-02-${completedAt.replace(/[:.]/g, '-')}`;
  await mkdir(directory, { recursive: false });
  await writeFile(`${directory}/receipts.json`, JSON.stringify(boundary.receipts, null, 2), { flag: 'wx' });
  await writeFile(`${directory}/audit.json`, JSON.stringify(audit, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ directory, ...audit, history: { ...audit.history, sources: '(48 original timestamps/hashes in audit)' },
    teams: audit.teams.map(({ athletes, ...team }) => ({ ...team, rosterPlayers: athletes.length })) }, null, 2));
  return audit;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  assert.ok(args.length === 0 || (args.length === 1 && args[0].startsWith('--replay-receipts=')), 'Only --replay-receipts=path is supported');
  await runEvidenceCheck({ replayReceiptsPath: args[0]?.slice('--replay-receipts='.length) || null });
}