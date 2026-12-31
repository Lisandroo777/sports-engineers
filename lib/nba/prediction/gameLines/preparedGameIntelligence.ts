import { createHash } from 'node:crypto';
import { readNBAPreparedSourceCaptures, readNBAStrictPublicEvidence,
  type NBAPreparedPublicEvidence } from '../../../finder/nbaPreparedPublicEvidence';
import { buildNBAIntelligence } from '../../intelligence/engine';
import { buildCoaching } from '../../intelligence/coaching';
import { digest, freeze } from '../../intelligence/documents';
import { buildLineups } from '../../intelligence/lineups';
import { marketEvidence, marketViews } from '../../intelligence/marketRelevance';
import { INTELLIGENCE_SOURCES } from '../../intelligence/sources';
import { extractOfficialPdf, officialReportClaims, officialReportRevision, parseOfficialItems } from '../../intelligence/adapters/officialInjuries';
import type { IdentityEntry, NBAIntelligenceSnapshot } from '../../intelligence/types';
import { officialInjuryMatchup } from '../localVerifiedInjuries';
import { isOfficialInjuryIndexURL, selectLatestOfficialInjuryRevision } from '../latestOfficialInjuryIndex';
import { loadNBAGameIntelligence } from './intelligenceArchive';

export async function preparedNBAGameIntelligence(token: NBAPreparedPublicEvidence, date: string, gameId: string,
  predictionAt: string): Promise<NBAIntelligenceSnapshot | null> {
  const at = Date.parse(predictionAt);
  const evidence = readNBAStrictPublicEvidence(token, date);
  const game = evidence.schedule.find(row => row.id === gameId);
  const report = evidence.injuries.get(gameId);
  if (!game || !report || !Number.isFinite(at) || at > Date.now() || at < evidence.observedAt
    || game.completed || at >= Date.parse(game.gameTime)) return null;
  const matchup = officialInjuryMatchup(game.awayTeam.displayName, game.homeTeam.displayName);
  if (!matchup || report.bound.gameId !== gameId || report.bound.slateDate !== date
    || Date.parse(report.bound.tipoff) !== Date.parse(game.gameTime) || report.bound.matchup !== matchup
    || report.bound.teams.length !== 2 || [game.homeTeam, game.awayTeam].some(team =>
      report.bound.teams.filter(row => row.teamId === team.id && row.reportName === team.displayName).length !== 1)) {
    throw new Error('V1_GAME_INTELLIGENCE_SCOPE_INVALID');
  }
  const captures = readNBAPreparedSourceCaptures(token, date).officialCaptures;
  const reports = captures.filter(capture => capture.kind === 'INJURY_REPORT'
    && capture.sha256 === report.report.recordId && capture.url === report.report.url
    && capture.observedAt === report.report.fetchedAt);
  if (reports.length !== 1 || !report.reportBytes
    || !Buffer.from(reports[0].body).equals(Buffer.from(report.reportBytes))
    || createHash('sha256').update(reports[0].body).digest('hex') !== reports[0].sha256) {
    throw new Error('V1_GAME_INTELLIGENCE_REPORT_INVALID');
  }
  const indexes = captures.filter(capture => capture.kind === 'INJURY_INDEX' && isOfficialInjuryIndexURL(capture.url)
    && capture.slateDate === date && capture.selectedReportUrl === report.report.url && capture.reportTime === report.bound.reportTime
    && Date.parse(capture.observedAt) <= at);
  if (indexes.length !== 1) throw new Error('V1_GAME_INTELLIGENCE_INDEX_INVALID');
  const selected = selectLatestOfficialInjuryRevision(new TextDecoder('utf-8', { fatal: true }).decode(indexes[0].body),
    date, indexes[0].observedAt);
  if (selected.sourceUrl !== report.report.url || selected.reportTime !== report.bound.reportTime) {
    throw new Error('V1_GAME_INTELLIGENCE_INDEX_INVALID');
  }
  const parsed = parseOfficialItems(await extractOfficialPdf(reports[0].body));
  if (parsed.issues.length || parsed.reportedAt !== report.bound.reportTime
    || Date.parse(report.report.fetchedAt) > at) throw new Error('V1_GAME_INTELLIGENCE_REPORT_INVALID');
  const identities: IdentityEntry[] = report.bound.rows.flatMap(row => {
    if (row.identity !== 'MATCHED' || row.playerId == null || row.teamId == null || !row.playerName) return [];
    const identity = report.identities.get(row.playerId);
    if (!identity || Date.parse(identity.fetchedAt) > at) return [];
    const roster = captures.filter(capture => capture.kind === 'ROSTER_IDENTITY' && capture.gameId === gameId
      && capture.teamId === row.teamId && capture.teamName === row.teamName && capture.sha256 === identity.recordId
      && capture.url === identity.url && capture.observedAt === identity.fetchedAt
      && capture.gameDate === date && Date.parse(capture.tipoff) === Date.parse(game.gameTime));
    if (roster.length !== 1 || createHash('sha256').update(roster[0].body).digest('hex') !== roster[0].sha256) {
      throw new Error('V1_GAME_INTELLIGENCE_IDENTITY_INVALID');
    }
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(roster[0].body));
    if (!data || typeof data !== 'object' || !('team' in data) || !data.team || typeof data.team !== 'object'
      || !('id' in data.team) || Number(data.team.id) !== row.teamId || !('displayName' in data.team)
      || data.team.displayName !== row.teamName || !('athletes' in data) || !Array.isArray(data.athletes)) {
      throw new Error('V1_GAME_INTELLIGENCE_IDENTITY_INVALID');
    }
    const parts = row.playerName.replace(/\s*-\s*/g, '-').split(', ');
    const name = parts.length === 2 ? `${parts[1]} ${parts[0]}` : row.playerName;
    const athletes: Array<{ id?: unknown; fullName?: unknown; displayName?: unknown }> = data.athletes;
    if (athletes.filter(athlete => (athlete.fullName ?? athlete.displayName) === name).length !== 1
      || athletes.filter(athlete => Number(athlete.id) === row.playerId
        && (athlete.fullName ?? athlete.displayName) === name).length !== 1) {
      throw new Error('V1_GAME_INTELLIGENCE_IDENTITY_INVALID');
    }
    return [{ espnId: row.playerId, nbaId: null, name: row.playerName, aliases: [],
      teamId: row.teamId, validFrom: identity.fetchedAt, validTo: null }];
  });
  const target = { gameId, homeTeamId: game.homeTeam.id, awayTeamId: game.awayTeam.id,
    startsAt: game.gameTime, basketballDate: date, matchupAliases: [report.bound.matchup] };
  const document = officialReportRevision(parsed, reports[0].body, report.report.url, report.report.fetchedAt);
  const claims = officialReportClaims(parsed, document, target,
    report.bound.teams.map(team => ({ teamId: team.teamId, names: [team.reportName] })), identities);
  const prepared = buildNBAIntelligence({ target, asOf: predictionAt, documents: [document], claims: claims.claims,
    identities, sources: [...INTELLIGENCE_SOURCES], missing: claims.missing });
  const context = evidence.contexts.get(`${gameId}:${game.homeTeam.id}`);
  if (!context) throw new Error('V1_GAME_INTELLIGENCE_CONTEXT_INVALID');
  const archived = await loadNBAGameIntelligence(context);
  if (!archived) return prepared;
  if (archived.target.gameId !== gameId || archived.target.homeTeamId !== game.homeTeam.id
    || archived.target.awayTeamId !== game.awayTeam.id
    || Date.parse(archived.target.startsAt) !== Date.parse(game.gameTime)
    || Date.parse(archived.asOf) > at || Date.parse(archived.cutoff) > at) {
    throw new Error('V1_GAME_INTELLIGENCE_SCOPE_INVALID');
  }
  const lineups = archived.claims.filter(record => record.claim.topic === 'LINEUP'
    && record.claim.gameId === gameId && [game.homeTeam.id, game.awayTeam.id].includes(record.claim.teamId ?? -1)
    && ['CURRENT', 'STALE', 'UNKNOWN', 'CONFLICTED'].includes(record.state));
  for (const record of lineups) {
    const teamId = record.claim.teamId!;
    const roster = evidence.rosters.get(String(teamId));
    const rosterIds = new Set((roster ?? []).map(player => player.id));
    if (record.claim.playerIds.length !== 5 || new Set(record.claim.playerIds).size !== 5
      || record.claim.playerIds.some(playerId => !rosterIds.has(playerId))) {
      throw new Error('V1_GAME_INTELLIGENCE_LINEUP_IDENTITY_INVALID');
    }
    if (record.claim.documentRevisionId !== record.document.revisionId
      || !/^[a-f0-9]{64}$/.test(record.document.contentHash)
      || Date.parse(record.document.fetchedAt) > at) {
      throw new Error('V1_GAME_INTELLIGENCE_LINEUP_REVISION_INVALID');
    }
  }
  const mergedClaims = [...prepared.claims, ...lineups];
  const evidenceRows = marketEvidence(mergedClaims);
  return freeze({
    ...prepared,
    snapshotId: digest(JSON.stringify([prepared.snapshotId, archived.snapshotId,
      lineups.map(record => [record.claim.id, record.document.contentHash])])),
    claims: mergedClaims,
    lineups: buildLineups(prepared.target, mergedClaims),
    coaching: buildCoaching(mergedClaims),
    evidence: evidenceRows,
    marketViews: marketViews(evidenceRows),
    coverage: { ...prepared.coverage,
      sourceIds: [...new Set([...prepared.coverage.sourceIds, ...lineups.map(record => record.document.sourceId)])] },
  });
}
