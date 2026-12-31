import type { NBAEvidence } from '../context/types';

export function hasVerifiedObservedRole(entry: NBAEvidence, asOf?: string | null): boolean {
  if (entry.id !== 'rotation.starts' || entry.kind !== 'FACT' || entry.state !== 'AVAILABLE'
    || entry.direction !== 'NEUTRAL' || !['HIGH', 'MEDIUM'].includes(entry.reliability)
    || entry.missingReasons.length || !entry.sample || entry.sample.measured < 5
    || !entry.value || typeof entry.value !== 'object' || Array.isArray(entry.value)) return false;
  const value = entry.value as Record<string, unknown>;
  const count = entry.sample.measured;
  if (!['STARTER', 'BENCH'].includes(String(value.role)) || value.unknown !== 0
    || !Number.isInteger(value.starts) || !Number.isInteger(value.bench)
    || Number(value.starts) + Number(value.bench) !== count
    || (value.role === 'STARTER' ? value.starts !== count : value.bench !== count)) return false;
  const cutoff = Date.parse(asOf ?? '');
  const end = Date.parse(entry.sample.to ?? '');
  if (!Number.isFinite(cutoff) || !Number.isFinite(end) || end + 6 * 3600000 >= cutoff
    || !entry.sourceRefs.length || new Set(entry.sample.gameIds).size !== count) return false;
  return entry.sourceRefs.every(source => {
    const fetched = Date.parse(source.fetchedAt);
    let url: URL;
    try { url = new URL(source.url); } catch { return false; }
    return source.provider === 'ESPN' && ['FRESH', 'UNKNOWN'].includes(source.freshness)
      && url.protocol === 'https:' && url.hostname === 'site.api.espn.com'
      && url.pathname === '/apis/site/v2/sports/basketball/nba/summary'
      && entry.sample!.gameIds.includes(url.searchParams.get('event') ?? '')
      && Number.isFinite(fetched) && fetched <= cutoff && cutoff - fetched <= 6 * 3600000;
  });
}