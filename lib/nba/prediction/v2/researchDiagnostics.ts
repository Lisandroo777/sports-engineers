import type { PriceFreshness } from '../../../ai/eliteResearchFilter';
import { espnNBAWebFetch } from '../../client';
import { buildNBAV2Diagnostics, nbaSeasonYear, type NBAV2CandidateInput, type NBAV2Diagnostic } from './diagnostics';
import { projectNBAEarlySeason, type NBAV2Observation } from './earlySeason';

// Wraps the hash-frozen V2 diagnostics (reports/nba-v2/prospective-freeze-v1.json) without editing it.
const V2_MARKET_STATS: Record<string, string> = { points: 'points', rebounds: 'totalRebounds', assists: 'assists' };

type Log = { gameId: string; date: string; stat: Record<string, number> };
type LogLoader = (playerId: number, season: number) => Promise<Log[]>;

// Mirrors the frozen module's private loader so the same logs feed both outputs.
async function regularSeasonLogs(playerId: number, season: number): Promise<Log[]> {
  const data = await espnNBAWebFetch<{ names?: string[]; events?: Record<string, { gameDate?: string }>;
    seasonTypes?: Array<{ displayName?: string; categories?: Array<{ events?: Array<{ eventId: string; stats?: string[] }> }> }> }>(
    `common/v3/sports/basketball/nba/athletes/${playerId}/gamelog`, { season: String(season) }, 3600);
  const names = data.names ?? [];
  const rows = new Map<string, Log>();
  for (const type of data.seasonTypes ?? []) {
    if (!/regular season/i.test(type.displayName ?? '')) continue;
    for (const category of type.categories ?? []) for (const event of category.events ?? []) {
      const date = data.events?.[event.eventId]?.gameDate;
      if (date) rows.set(event.eventId, { gameId: event.eventId, date, stat: Object.fromEntries(names.map((name, index) => [name, Number(event.stats?.[index])])) });
    }
  }
  return [...rows.values()];
}

export interface NBAV2ResearchCandidateInput extends NBAV2CandidateInput {
  quoteTimestamp?: string | null;
  priceFreshness?: PriceFreshness;
  team?: string | null;
  opponent?: string | null;
  roleEvidence?: string[];
  injuryEvidence?: string[];
  matchupEvidence?: string[];
  missingEvidence?: string[];
}

export interface NBAV2ResearchDiagnostic extends Omit<NBAV2Diagnostic, 'status'> {
  status: NBAV2Diagnostic['status'] | 'STALE_PRICE';
  playerId: number | null;
  quoteTimestamp: string | null;
  priceFreshness: PriceFreshness;
  team: string | null;
  opponent: string | null;
  expectedMinutes: number | null;
  standardDeviation: number | null;
  roleShift: number | null;
  uncertaintyMultiplier: number | null;
  roleEvidence: string[];
  injuryEvidence: string[];
  matchupEvidence: string[];
  missingEvidence: string[];
}

/** NBA receipt quotes use a five-minute live window; older pregame quotes cannot support EV. */
export function classifyPriceFreshnessAt(timestamp: string, now: number): PriceFreshness {
  const updatedAt = Date.parse(timestamp);
  const age = now - updatedAt;
  if (!Number.isFinite(updatedAt) || !Number.isFinite(now) || age < 0) return 'UNKNOWN';
  if (age <= 5 * 60 * 1000) return 'LIVE';
  if (age <= 12 * 60 * 60 * 1000) return 'STALE';
  return 'EXPIRED';
}

export async function buildNBAV2ResearchDiagnostics(candidates: NBAV2ResearchCandidateInput[],
  loadLogs: LogLoader = regularSeasonLogs, evaluatedAt = Date.now()): Promise<NBAV2ResearchDiagnostic[]> {
  const loaded = new Map<string, Log[]>();
  const memoLoader: LogLoader = async (playerId, season) => {
    const rows = await loadLogs(playerId, season);
    loaded.set(`${playerId}:${season}`, rows);
    return rows;
  };
  const frozen = await buildNBAV2Diagnostics(candidates, memoLoader);
  return frozen.map((row, index) => {
    const input = candidates[index];
    const priceFreshness: PriceFreshness = input.quoteTimestamp == null || !Number.isFinite(Date.parse(input.quoteTimestamp))
      ? 'UNKNOWN' : classifyPriceFreshnessAt(input.quoteTimestamp, evaluatedAt);
    const extra = {
      playerId: input.playerId, quoteTimestamp: input.quoteTimestamp ?? null, priceFreshness,
      team: input.team ?? null, opponent: input.opponent ?? null,
      expectedMinutes: null as number | null, standardDeviation: null as number | null,
      roleShift: null as number | null, uncertaintyMultiplier: null as number | null,
      roleEvidence: input.roleEvidence ?? [], injuryEvidence: input.injuryEvidence ?? [],
      matchupEvidence: input.matchupEvidence ?? [], missingEvidence: input.missingEvidence ?? [],
    };
    if (row.status !== 'EVALUATED' && row.status !== 'NO_PRICE') return { ...row, ...extra };
    const statKey = V2_MARKET_STATS[input.marketKey];
    const season = input.tipoff ? nbaSeasonYear(input.tipoff) : null;
    const prior = season != null ? loaded.get(`${input.playerId}:${season - 1}`) : undefined;
    const current = season != null ? loaded.get(`${input.playerId}:${season}`) : undefined;
    if (statKey && prior && current && input.tipoff) {
      const observe = (rows: Log[]): NBAV2Observation[] => rows.map(log => ({ gameId: log.gameId, date: log.date,
        minutes: log.stat.minutes, value: log.stat[statKey] }));
      const projection = projectNBAEarlySeason({ priorSeason: observe(prior), currentSeason: observe(current),
        targetTipoff: input.tipoff, line: input.line });
      Object.assign(extra, { expectedMinutes: projection.expectedMinutes, standardDeviation: projection.standardDeviation,
        roleShift: projection.roleShift, uncertaintyMultiplier: projection.uncertaintyMultiplier });
    }
    if (row.status === 'NO_PRICE') return { ...row, ...extra, reasons: [...row.reasons, 'A valid American price is unavailable.'] };
    const observedAt = input.quoteTimestamp == null ? NaN : Date.parse(input.quoteTimestamp);
    const tipoffAt = input.tipoff ? Date.parse(input.tipoff) : NaN;
    const freshnessAccepted = priceFreshness === 'LIVE' || priceFreshness === 'FRESH';
    const problem = !Number.isFinite(observedAt) ? 'Quote timestamp is missing; hypothetical EV is withheld.'
      : !(observedAt < tipoffAt) ? 'Quote was observed at or after tipoff; hypothetical EV is withheld.'
        : !freshnessAccepted ? `Quote is ${priceFreshness.toLowerCase()}; hypothetical EV is withheld.` : null;
    if (problem) return { ...row, ...extra, status: 'STALE_PRICE' as const, hypotheticalEvPercent: null, reasons: [...row.reasons, problem] };
    return { ...row, ...extra, reasons: [...row.reasons, 'Probability and EV are unvalidated research diagnostics, not recommendations.'] };
  });
}
