import { createHash } from 'node:crypto';
import { extractOfficialPdf, parseOfficialItems } from '../intelligence/adapters/officialInjuries';
import { officialRosterNameCandidates } from '../intelligence/officialRosterIdentity';
import { officialInjuryMatchup } from '../prediction/localVerifiedInjuries';
import { OFFICIAL_INJURY_INDEX, selectLatestOfficialInjuryRevision } from '../prediction/latestOfficialInjuryIndex';
import type { SourceBoundInjuryObservation } from '../context/availability';
import type { AvailabilityStatus, NBAContextSnapshot, SourceReference } from '../context/types';
import type { NBAGame, NBAPlayer } from '../types';

type Capture = {
  url: string; startedAt: string; completedAt: string; status: number; sha256: string; body: Uint8Array;
};
export type Deepside2OfficialInjury = {
  playerId: number;
  teamId: number;
  status: Extract<AvailabilityStatus, 'OUT' | 'DOUBTFUL' | 'QUESTIONABLE' | 'PROBABLE' | 'AVAILABLE'>;
  report: SourceReference;
  identity: SourceReference;
  feedPolicy?: 'SOURCE_BOUND_V1';
};

const MAX_SOURCE_BYTES = 2 * 1024 * 1024;
const FALLBACK_INJURY_INDEX = 'https://cdn-uat.nba.com/players/injury-report';
const allowedStatus = new Set(['OUT', 'DOUBTFUL', 'QUESTIONABLE', 'PROBABLE', 'AVAILABLE']);

export function mergeDeepside2OfficialInjuries(
  snapshot: NBAContextSnapshot, rows: readonly Deepside2OfficialInjury[], observedAt: string,
): NBAContextSnapshot {
  if (!rows.length) return snapshot;
  if (rows.some(row => row.feedPolicy !== undefined && row.feedPolicy !== 'SOURCE_BOUND_V1')) {
    throw new Error('OFFICIAL_INJURY_FEED_POLICY_UNSUPPORTED');
  }
  const cutoff = Math.min(Date.parse(observedAt), Date.parse(snapshot.target.startsAt));
  const conflicted = new Set(rows.filter(row => snapshot.injuries.some(existing =>
    existing.playerId === row.playerId && existing.teamId === row.teamId && existing.status !== 'UNKNOWN'
    && existing.status !== 'NOT_REPORTED' && existing.status !== row.status
    && Number.isFinite(Date.parse(existing.source.fetchedAt))
    && Date.parse(existing.source.fetchedAt) <= cutoff
    && Date.parse(existing.source.updatedAt ?? existing.source.publishedAt ?? '') <= cutoff
    && cutoff - Date.parse(existing.source.updatedAt ?? existing.source.publishedAt ?? '') < 48 * 3600000,
  )).map(row => `${row.teamId}:${row.playerId}`));
  const replaced = new Set(rows.map(row => `${row.teamId}:${row.playerId}`));
  if (rows.some(row => row.feedPolicy === 'SOURCE_BOUND_V1')) {
    // Keep each observation tied to its own feed. Conflicts retain both original
    // rows, rather than borrowing either provider's freshness or discarding evidence.
    const previous: SourceBoundInjuryObservation[] = snapshot.injuries
      .filter(row => !replaced.has(`${row.teamId}:${row.playerId}`)
        || conflicted.has(`${row.teamId}:${row.playerId}`))
      .map(row => ({
        ...row,
        availabilityFeed: (row as SourceBoundInjuryObservation).availabilityFeed ?? snapshot.injuryFeed,
        ...(conflicted.has(`${row.teamId}:${row.playerId}`) ? { availabilityConflict: true as const } : {}),
      }));
    return {
      ...snapshot,
      asOf: observedAt,
      injuryFeed: { state: 'AVAILABLE', source: rows[0].report },
      injuries: [
        ...previous,
        ...rows.map(row => ({
          playerId: row.playerId, teamId: row.teamId, status: row.status, rawStatus: row.status,
          comment: null, source: row.report, identitySource: row.identity,
          availabilityFeed: { state: 'AVAILABLE' as const, source: row.report },
          ...(conflicted.has(`${row.teamId}:${row.playerId}`) ? { availabilityConflict: true as const } : {}),
        })),
      ],
      missing: [...snapshot.missing.map(reason => /current injury feed unavailable/i.test(reason)
        ? 'ESPN injury feed unavailable, malformed or request budget exhausted; the official report covers only explicitly matched players.'
        : reason),
      ...[...conflicted].map(id => `Conflicting current injury reports for ${id}; availability unresolved.`)],
    };
  }
  // Unmarked retained inputs use the original merge for exact historical replay.
  return {
    ...snapshot,
    asOf: observedAt,
    injuryFeed: { state: 'AVAILABLE', source: rows[0].report },
    injuries: [
      ...snapshot.injuries.filter(row => !replaced.has(`${row.teamId}:${row.playerId}`)),
      ...rows.filter(row => !conflicted.has(`${row.teamId}:${row.playerId}`)).map(row => ({
        playerId: row.playerId, teamId: row.teamId, status: row.status, rawStatus: row.status,
        comment: null, source: row.report, identitySource: row.identity,
      })),
    ],
    missing: [...snapshot.missing.map(reason => /current injury feed unavailable/i.test(reason)
      ? 'ESPN injury feed unavailable, malformed or request budget exhausted; the official report covers only explicitly matched players.'
      : reason),
    ...[...conflicted].map(id => `Conflicting current injury reports for ${id}; availability unresolved.`)],
  };
}

export async function collectDeepside2OfficialInjuries(input: {
  slateDate: string;
  games: readonly NBAGame[];
  rosters: readonly { teamId: number; players: readonly NBAPlayer[]; source: SourceReference }[];
  signal: AbortSignal;
  collect: (capture: Capture) => Promise<void>;
}): Promise<Map<string, Deepside2OfficialInjury[]>> {
  async function read(url: string, accept: string): Promise<Capture> {
    const startedAt = new Date().toISOString();
    const response = await fetch(url, {
      method: 'GET', redirect: 'error', cache: 'no-store', headers: { accept, 'cache-control': 'no-cache' },
      signal: AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]),
    });
    const contentType = response.headers.get('content-type') ?? '';
    const age = response.headers.get('age');
    if (response.status !== 200) throw new Error(`OFFICIAL_INJURY_HTTP_${response.status}`);
    if (response.redirected || !response.body
      || !new RegExp(`^${accept.replace('/', '\\/')}\\s*(?:;|$)`, 'i').test(contentType)
      || age !== null && age !== '0') throw new Error('OFFICIAL_INJURY_SOURCE_UNAVAILABLE');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > MAX_SOURCE_BYTES) {
          await reader.cancel();
          throw new Error('OFFICIAL_INJURY_SOURCE_TOO_LARGE');
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    if (!length) throw new Error('OFFICIAL_INJURY_SOURCE_UNAVAILABLE');
    const body = Buffer.concat(chunks, length);
    const capture = { url, startedAt, completedAt: new Date().toISOString(), status: response.status,
      sha256: createHash('sha256').update(body).digest('hex'), body };
    await input.collect(capture);
    return capture;
  }

  let index: Capture;
  try {
    index = await read(OFFICIAL_INJURY_INDEX, 'text/html');
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'OFFICIAL_INJURY_HTTP_403') throw error;
    index = await read(FALLBACK_INJURY_INDEX, 'text/html');
  }
  const revision = selectLatestOfficialInjuryRevision(
    new TextDecoder('utf-8', { fatal: true }).decode(index.body), input.slateDate, index.completedAt,
  );
  const report = await read(revision.sourceUrl, 'application/pdf');
  const parsed = parseOfficialItems(await extractOfficialPdf(report.body));
  const at = Date.parse(report.completedAt);
  const reported = Date.parse(revision.reportTime);
  if (parsed.issues.length || parsed.reportedAt !== revision.reportTime || reported > at
    || at - reported >= 6 * 3600000) throw new Error('OFFICIAL_INJURY_REPORT_INVALID');

  const reportSource: SourceReference = {
    id: `nba-official-injuries:${report.sha256}`, provider: 'NBA', url: report.url, recordId: report.sha256,
    publishedAt: revision.reportTime, updatedAt: revision.reportTime, fetchedAt: report.completedAt, freshness: 'FRESH',
  };
  const result = new Map<string, Deepside2OfficialInjury[]>();
  for (const game of input.games) {
    const matchup = officialInjuryMatchup(game.awayTeam.displayName, game.homeTeam.displayName);
    const tipoff = Date.parse(game.gameTime);
    if (!matchup || !Number.isFinite(tipoff) || tipoff <= at) continue;
    const matched: Deepside2OfficialInjury[] = [];
    for (const row of parsed.rows.filter(row => row.gameDate === input.slateDate && row.matchup === matchup
      && row.playerName && allowedStatus.has(row.status))) {
      const teams = [game.homeTeam, game.awayTeam].filter(team => team.displayName === row.teamName);
      if (teams.length !== 1 || !row.playerName) continue;
      const roster = input.rosters.filter(entry => entry.teamId === teams[0].id);
      if (roster.length !== 1 || !Number.isFinite(Date.parse(roster[0].source.fetchedAt))
        || Date.parse(roster[0].source.fetchedAt) > at) continue;
      const names = officialRosterNameCandidates(row.playerName);
      const players = roster[0].players.filter(player => player.team?.id === teams[0].id && names.includes(player.name));
      if (players.length !== 1) continue;
      matched.push({ playerId: players[0].id, teamId: teams[0].id,
        status: row.status as Deepside2OfficialInjury['status'], report: reportSource, identity: roster[0].source,
        feedPolicy: 'SOURCE_BOUND_V1' });
    }
    const counts = new Map<number, number>();
    for (const row of matched) counts.set(row.playerId, (counts.get(row.playerId) ?? 0) + 1);
    result.set(game.id, matched.filter(row => counts.get(row.playerId) === 1));
  }
  return result;
}
