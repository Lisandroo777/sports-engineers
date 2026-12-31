import { createHash } from 'node:crypto';
import { bindCurrentOfficialInjuries, type OfficialInjuryTarget } from '../intelligence/currentOfficialInjuries';
import { verifyOfficialRosterIdentities } from '../intelligence/officialRosterIdentity';
import type { IdentityEntry } from '../intelligence/types';
import type { AvailabilityStatus, NBAContextSnapshot, SourceReference } from '../context/types';
import { discoverLatestOfficialInjuryRevision } from './latestOfficialInjuryIndex';
import { fetchAuthenticatedOfficialReport } from './localVerifiedInjuries';

type BoundGame = ReturnType<typeof bindCurrentOfficialInjuries>[number];
export type FinderOfficialGame = { bound: BoundGame; report: SourceReference; identities: Map<number, SourceReference>; reportBytes?: Uint8Array };
type OfficialCaptureBase = { url: string; observedAt: string; sha256: string; body: Uint8Array };
export type OfficialInjuryEvidenceCapture = OfficialCaptureBase & (
  | { kind: 'INJURY_INDEX'; slateDate: string; selectedReportUrl: string; reportTime: string }
  | { kind: 'INJURY_REPORT'; reportTime: string }
  | { kind: 'ROSTER_IDENTITY'; gameId: string; gameDate: string; tipoff: string; teamId: number; teamName: string; hashScope: 'response bytes' }
);
export type OfficialInjuryEvidenceCollector = (record: OfficialInjuryEvidenceCapture) => void | Promise<void>;
type OfficialStatus = Extract<AvailabilityStatus, 'OUT' | 'DOUBTFUL' | 'QUESTIONABLE' | 'PROBABLE' | 'AVAILABLE'>;

function temporarySourceFailure(error: unknown): boolean {
  const codes = new Set(['ABORT_ERR', 'ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH',
    'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++, current = current.cause) {
    if (current.name === 'AbortError' || current.name === 'TimeoutError'
      || 'code' in current && typeof current.code === 'string' && codes.has(current.code)) return true;
  }
  return false;
}

export async function loadFinderOfficialInjuries(slateDate: string, targets: OfficialInjuryTarget[],
  collector?: OfficialInjuryEvidenceCollector): Promise<Map<string, FinderOfficialGame>> {
  const now = Date.now();
  const eligible = targets.filter(target => Date.parse(target.tipoff) > now);
  if (!eligible.length) return new Map();
  let indexBytes: Uint8Array | undefined;
  let revision: Awaited<ReturnType<typeof discoverLatestOfficialInjuryRevision>>;
  try {
    revision = collector ? await discoverLatestOfficialInjuryRevision(slateDate, bytes => { indexBytes = bytes; })
      : await discoverLatestOfficialInjuryRevision(slateDate);
  } catch (error) {
    if (error instanceof Error && error.message === 'INJURY_INDEX_NO_REVISION') return new Map();
    if (temporarySourceFailure(error)) {
      console.warn('[nba-preparation] official injury index unavailable');
      return new Map();
    }
    throw error;
  }
  if (collector && !indexBytes) throw new Error('INJURY_INDEX_CAPTURE_MISSING');
  let report: Awaited<ReturnType<typeof fetchAuthenticatedOfficialReport>>;
  try {
    report = await fetchAuthenticatedOfficialReport(revision.sourceUrl);
  } catch (error) {
    if (!temporarySourceFailure(error)) throw error;
    console.warn('[nba-preparation] official injury report unavailable');
    return new Map();
  }
  const staged: OfficialInjuryEvidenceCapture[] = [];
  if (collector && indexBytes) staged.push({ kind: 'INJURY_INDEX', url: revision.indexUrl, observedAt: revision.observedAt,
    sha256: createHash('sha256').update(indexBytes).digest('hex'), body: indexBytes, slateDate,
    selectedReportUrl: revision.sourceUrl, reportTime: revision.reportTime });
  if (collector) staged.push({ kind: 'INJURY_REPORT', url: report.sourceUrl, observedAt: report.observedAt,
    sha256: report.sourceSha256, body: Uint8Array.from(report.bytes), reportTime: report.parsed.reportedAt! });
  const identities: IdentityEntry[] = [];
  const sources = new Map<string, SourceReference>();
  for (const target of eligible) {
    for (const team of target.teams) {
      const rows = report.parsed.rows.filter(row => row.gameDate === target.slateDate && row.matchup === target.matchup && row.teamName === team.reportName);
      if (!rows.length) continue;
      try {
        const rosterInput = { teamId: team.teamId, gameDate: target.slateDate,
          tipoff: new Date(target.tipoff).toISOString(), rows };
        const roster = collector ? await verifyOfficialRosterIdentities(rosterInput, (bytes, result) => {
          staged.push({ kind: 'ROSTER_IDENTITY', url: result.source.url, observedAt: result.source.observedAt,
            sha256: result.source.sha256, body: bytes, hashScope: result.source.hashScope, gameId: target.gameId,
            gameDate: result.gameDate, tipoff: result.tipoff, teamId: result.teamId, teamName: result.teamName });
        }) : await verifyOfficialRosterIdentities(rosterInput);
        const source: SourceReference = { id: `espn-roster:${roster.source.sha256}`, provider: 'ESPN', url: roster.source.url,
          recordId: roster.source.sha256, publishedAt: roster.source.observedAt, updatedAt: roster.source.observedAt,
          fetchedAt: roster.source.observedAt, freshness: 'FRESH' };
        for (const resolution of roster.resolutions) {
          if (resolution.status !== 'MATCHED' || resolution.playerId == null) continue;
          const original = rows[resolution.rowIndex].playerName;
          if (!original) continue;
          identities.push({ espnId: resolution.playerId, nbaId: null, name: resolution.playerName, aliases: [original.replace(/\s*-\s*/g, '-')],
            teamId: team.teamId, validFrom: roster.source.observedAt, validTo: null });
          sources.set(`${target.gameId}:${team.teamId}:${resolution.playerId}`, source);
        }
      } catch { continue; }
    }
  }
  const observedAt = new Date().toISOString();
  const validTargets = eligible.filter(target => Date.parse(target.tipoff) > Date.parse(observedAt));
  const bound = bindCurrentOfficialInjuries({ parsed: report.parsed, observedAt, targets: validTargets, identities });
  const reportSource: SourceReference = { id: `nba-official-injuries:${report.sourceSha256}`, provider: 'NBA', url: report.sourceUrl,
    recordId: report.sourceSha256, publishedAt: report.parsed.reportedAt, updatedAt: report.parsed.reportedAt,
    fetchedAt: report.observedAt, freshness: 'FRESH' };
  const games = new Map(bound.map(game => [game.gameId, { bound: game, report: reportSource, reportBytes: report.bytes,
    identities: new Map(game.rows.flatMap(row => {
      const source = row.playerId != null && row.teamId != null ? sources.get(`${game.gameId}:${row.teamId}:${row.playerId}`) : null;
      return source && row.playerId != null ? [[row.playerId, source] as const] : [];
    })) }]));
  if (collector) for (const record of staged) await collector(record);
  return games;
}

export function finderOfficialPlayer(input: { game: FinderOfficialGame | undefined; playerId: number; teamId: number;
  gameId: string; tipoff: string; evaluatedAt: string }): { status: OfficialStatus; report: SourceReference; identity: SourceReference } | null {
  const game = input.game;
  if (!game || game.bound.gameId !== input.gameId || Date.parse(game.bound.tipoff) !== Date.parse(input.tipoff)
    || !game.bound.teams.some(team => team.teamId === input.teamId)) return null;
  const at = Date.parse(input.evaluatedAt);
  const reported = Date.parse(game.bound.reportTime ?? '');
  const fetched = Date.parse(game.report.fetchedAt);
  const identity = game.identities.get(input.playerId);
  const identityAt = Date.parse(identity?.fetchedAt ?? '');
  if (![at, reported, fetched, identityAt].every(Number.isFinite) || reported > fetched || fetched > at
    || identityAt > at || at >= Date.parse(input.tipoff) || at - reported >= 6 * 3600000) return null;
  const rows = game.bound.rows.filter(row => row.identity === 'MATCHED' && row.playerId === input.playerId && row.teamId === input.teamId);
  if (rows.length !== 1 || !identity || !['OUT', 'DOUBTFUL', 'QUESTIONABLE', 'PROBABLE', 'AVAILABLE'].includes(rows[0].status)) return null;
  return { status: rows[0].status as OfficialStatus, report: game.report, identity };
}

export function withFinderOfficialInjury(snapshot: NBAContextSnapshot, playerId: number, teamId: number,
  evidence: ReturnType<typeof finderOfficialPlayer>, evaluatedAt: string): NBAContextSnapshot {
  return { ...snapshot, asOf: evaluatedAt,
    injuries: evidence ? [{ playerId, teamId, status: evidence.status, rawStatus: evidence.status, comment: null,
      source: evidence.report, identitySource: evidence.identity }] : [],
    injuryFeed: evidence ? { state: 'AVAILABLE', source: evidence.report } : { state: 'UNAVAILABLE', source: null },
    missing: evidence ? snapshot.missing.filter(reason => !/current injury feed unavailable/i.test(reason))
      : [...snapshot.missing, 'Current injury feed unavailable or exact official player, team and game binding not verified.'],
  };
}