import { espnNBASiteFetch, type NBAESPNCollector } from './client';
import type { NBAGame, NBATeam } from './types';

interface RawTeam { id: string; displayName: string; name?: string; abbreviation: string; logo?: string; }
interface RawCompetitor { homeAway: 'home' | 'away'; team: RawTeam; score?: string; }
interface RawStatus { type?: { name?: string; state?: string; completed?: boolean }; }
interface RawEvent {
  id: string;
  date: string;
  season?: { year?: number; type?: number; name?: string };
  week?: { number?: number; text?: string };
  status?: RawStatus;
  competitions: Array<{ competitors: RawCompetitor[]; status?: RawStatus }>;
}

export type NBAScheduleStatus = 'SCHEDULED' | 'IN_PROGRESS' | 'NOT_SCHEDULED' | 'UNKNOWN';

export function normalizeNBAScheduleStatuses(data: { events?: RawEvent[] }): Map<string, NBAScheduleStatus> {
  const statuses = new Map<string, NBAScheduleStatus>();
  for (const event of data.events ?? []) {
    const sources = [event.status?.type, event.competitions?.[0]?.status?.type].filter(source => source != null);
    const normalized = sources.map<NBAScheduleStatus>(source => {
      if (!source.name || !['pre', 'in', 'post'].includes(source.state ?? '') || typeof source.completed !== 'boolean') return 'UNKNOWN';
      if (['STATUS_CANCELED', 'STATUS_CANCELLED', 'STATUS_POSTPONED'].includes(source.name)) return 'NOT_SCHEDULED';
      if (source.name === 'STATUS_SCHEDULED' && source.state === 'pre' && source.completed === false) return 'SCHEDULED';
      if (source.state === 'in' && !source.completed) return 'IN_PROGRESS';
      if (source.completed || source.state === 'post') return 'NOT_SCHEDULED';
      return 'UNKNOWN';
    });
    const status = normalized.length && normalized.every(item => item === normalized[0]) ? normalized[0] : 'UNKNOWN';
    statuses.set(event.id, statuses.has(event.id) ? 'UNKNOWN' : status);
  }
  return statuses;
}

function seasonPhase(event: RawEvent): NonNullable<NBAGame['phase']> {
  const metadata = `${event.season?.name ?? ''} ${event.week?.text ?? ''}`;
  if (event.season?.type === 1 || /preseason/i.test(metadata)) return 'PRESEASON';
  if (/play.?in/i.test(metadata)) return 'PLAY_IN';
  if (event.season?.type === 3 || /postseason|playoffs/i.test(metadata)) return 'POSTSEASON';
  if (event.season?.type === 2 || /regular/i.test(metadata)) return 'REGULAR';
  return 'UNKNOWN';
}

function normalizeTeam(team: RawTeam): NBATeam {
  return { id: Number(team.id), name: team.name ?? team.displayName, displayName: team.displayName, abbreviation: team.abbreviation, logoUrl: team.logo ?? null };
}

export async function getNBASchedule(date?: string, collector?: NBAESPNCollector,
  onStatuses?: (statuses: Map<string, NBAScheduleStatus>) => void): Promise<NBAGame[]> {
  const params: Record<string, string> = date ? { dates: date.replace(/-/g, '') } : {};
  const revalidate = onStatuses ? 0 : 300;
  const data = collector ? await espnNBASiteFetch<{ events?: RawEvent[] }>('scoreboard', params, revalidate, collector)
    : await espnNBASiteFetch<{ events?: RawEvent[] }>('scoreboard', params, revalidate);
  if (onStatuses) onStatuses(normalizeNBAScheduleStatuses(data));
  return normalizeNBASchedule(data);
}

export function normalizeNBASchedule(data: { events?: RawEvent[] }): NBAGame[] {
  return (data.events ?? []).flatMap((event) => {
    const competition = event.competitions?.[0];
    const home = competition?.competitors?.find((team) => team.homeAway === 'home');
    const away = competition?.competitors?.find((team) => team.homeAway === 'away');
    if (!home || !away) return [];
    return [{
      id: event.id,
      gameTime: event.date,
      seasonId: event.season?.year == null ? null : String(event.season.year),
      season: event.season?.year ?? null,
      phase: seasonPhase(event),
      round: event.week?.text ?? null,
      homeTeam: normalizeTeam(home.team),
      awayTeam: normalizeTeam(away.team),
      homeScore: home.score == null ? null : Number(home.score),
      awayScore: away.score == null ? null : Number(away.score),
      completed: Boolean(competition?.status?.type?.completed ?? event.status?.type?.completed),
    }];
  });
}
