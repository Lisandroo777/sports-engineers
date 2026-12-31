import { resolveIdentity } from './identity';
import type { IdentityEntry } from './types';
import type { ParsedOfficialReport } from './adapters/officialInjuries';

export interface OfficialInjuryTarget {
  gameId: string;
  slateDate: string;
  tipoff: string;
  matchup: string;
  teams: readonly { teamId: number; reportName: string }[];
}

export function bindCurrentOfficialInjuries(input: {
  parsed: ParsedOfficialReport;
  observedAt: string;
  targets: readonly OfficialInjuryTarget[];
  identities: IdentityEntry[];
}) {
  const observed = Date.parse(input.observedAt);
  const reported = Date.parse(input.parsed.reportedAt ?? '');
  if (!Number.isFinite(observed) || !Number.isFinite(reported) || input.parsed.issues.length
    || reported > observed || observed - reported >= 6 * 60 * 60_000) throw new Error('NBA_OFFICIAL_INJURY_REPORT_NOT_CURRENT');
  if (new Set(input.targets.map(target => target.gameId)).size !== input.targets.length) throw new Error('NBA_OFFICIAL_INJURY_TARGET_DUPLICATE');
  return input.targets.map(target => {
    const tipoff = Date.parse(target.tipoff);
    if (!target.gameId || !Number.isFinite(tipoff) || tipoff <= observed || target.teams.length !== 2
      || new Set(target.teams.map(team => team.teamId)).size !== 2
      || new Set(target.teams.map(team => team.reportName)).size !== 2) throw new Error('NBA_OFFICIAL_INJURY_TARGET_INVALID');
    const rows = input.parsed.rows.filter(row => row.gameDate === target.slateDate && row.matchup === target.matchup);
    const bound = rows.map(row => {
      const teams = target.teams.filter(team => team.reportName === row.teamName);
      if (teams.length !== 1) return { playerName: row.playerName, teamName: row.teamName, status: row.status,
        teamId: null, playerId: null, identity: 'UNRESOLVED' as const, reason: 'TEAM_NOT_UNIQUE', page: row.page };
      const teamId = teams[0].teamId;
      if (!row.playerName) return { playerName: null, teamName: row.teamName, status: row.status,
        teamId, playerId: null, identity: 'TEAM_SUBMISSION' as const, reason: row.reason, page: row.page };
      const reportName = row.playerName.replace(/\s*-\s*/g, '-');
      const resolved = resolveIdentity(reportName, teamId, target.tipoff, input.identities);
      return { playerName: row.playerName, teamName: row.teamName, status: row.status, teamId,
        playerId: resolved.playerId, identity: resolved.playerId == null ? 'UNRESOLVED' as const : 'MATCHED' as const,
        reason: resolved.reason ?? row.reason, page: row.page };
    });
    const duplicated = new Set<number>();
    const seen = new Set<number>();
    for (const row of bound) if (row.playerId != null) {
      if (seen.has(row.playerId)) duplicated.add(row.playerId);
      seen.add(row.playerId);
    }
    return { gameId: target.gameId, slateDate: target.slateDate, tipoff: target.tipoff, matchup: target.matchup,
      teams: target.teams, observedAt: input.observedAt, reportTime: input.parsed.reportedAt,
      rows: bound.map(row => row.playerId != null && duplicated.has(row.playerId)
        ? { ...row, playerId: null, identity: 'UNRESOLVED' as const, reason: 'DUPLICATE_PLAYER_REPORT_ROW' } : row),
      coverage: rows.length ? 'REPORT_ROWS_PRESENT' as const : 'REPORT_ROWS_MISSING' as const };
  });
}