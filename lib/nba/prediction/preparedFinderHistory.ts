import type { NBAGameLogEntry } from '../types';

export interface PreparedFinderHistory {
  playerId: number;
  teamId: number;
  opponentTeamId: number;
  gameId: string;
  tipoff: string;
  observedAt: string;
  expiresAt: string;
  sourceEvidence?: { url: string; sha256: string; completedAt: string };
  additionalSourceEvidence?: Array<{ url: string; sha256: string; completedAt: string }>;
  logs: NBAGameLogEntry[];
}

export function resolvePreparedFinderHistory(rows: readonly PreparedFinderHistory[], target: {
  playerId: number; teamId: number; opponentTeamId: number; gameId: string; tipoff: string; now: number;
}): NBAGameLogEntry[] | null {
  const matches = rows.filter(row => row.playerId === target.playerId && row.teamId === target.teamId
    && row.opponentTeamId === target.opponentTeamId && row.gameId === target.gameId
    && Date.parse(row.tipoff) === Date.parse(target.tipoff));
  if (matches.length !== 1) return null;
  const row = matches[0];
  const observed = Date.parse(row.observedAt);
  const expires = Date.parse(row.expiresAt);
  const tipoff = Date.parse(target.tipoff);
  if (![target.now, observed, expires, tipoff].every(Number.isFinite) || observed > target.now
    || target.now >= expires || expires <= observed || expires - observed > 5 * 60_000
    || expires > tipoff || observed >= tipoff || !Array.isArray(row.logs)) return null;
  const ids = new Set<string>();
  for (const log of row.logs) {
    const date = Date.parse(log.date);
    if (!log.gameId || log.gameId === target.gameId || ids.has(log.gameId) || !Number.isFinite(date)
      || date >= observed || date >= tipoff || !log.result || !log.stats || typeof log.stats !== 'object') return null;
    ids.add(log.gameId);
  }
  return row.logs;
}