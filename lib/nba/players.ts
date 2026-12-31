import { espnNBAWebFetch, espnNBASiteFetch, type NBAESPNCollector } from './client';
import type { NBAPlayer, NBATeam } from './types';

interface RawSearchEntry { displayName: string; link?: { web?: string }; }
interface RawAthlete { id: string; fullName?: string; displayName?: string; position?: { abbreviation?: string }; team?: { id?: string; displayName?: string; abbreviation?: string; logo?: string }; jersey?: string; headshot?: { href?: string }; }

export function normalizeNBAPlayerName(name: string): string {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
}

function extractId(link?: string) {
  const match = link?.match(/\/id\/(\d+)\//);
  return match ? Number(match[1]) : null;
}

function teamFromAthlete(team: RawAthlete['team']): NBATeam | null {
  if (!team?.id || !team.displayName || !team.abbreviation) return null;
  return { id: Number(team.id), name: team.displayName, displayName: team.displayName, abbreviation: team.abbreviation, logoUrl: team.logo ?? null };
}

export async function getNBAPlayer(playerId: number | string, collector?: NBAESPNCollector): Promise<NBAPlayer> {
  const path = `common/v3/sports/basketball/nba/athletes/${playerId}`;
  const data = collector ? await espnNBAWebFetch<{ athlete?: RawAthlete }>(path, {}, 3600, collector)
    : await espnNBAWebFetch<{ athlete?: RawAthlete }>(path, {}, 3600);
  return normalizeNBAPlayer(data, playerId);
}

export function normalizeNBAPlayer(data: { athlete?: RawAthlete }, playerId: number | string): NBAPlayer {
  const athlete = data.athlete;
  if (!athlete || Number(athlete.id) !== Number(playerId)) throw new Error('NBA player identity not verified.');
  return { id: Number(athlete.id), name: athlete.fullName ?? athlete.displayName ?? 'Unknown player', position: athlete.position?.abbreviation ?? null, team: teamFromAthlete(athlete.team), jersey: athlete.jersey ?? null, headshotUrl: athlete.headshot?.href ?? null };
}

export async function searchNBAPlayers(query: string): Promise<NBAPlayer[]> {
  if (query.trim().length < 2) return [];
  const data = await espnNBAWebFetch<{ results?: Array<{ type: string; contents: RawSearchEntry[] }> }>('search/v2', { query: query.trim(), limit: '10' }, 120);
  const entries = data.results?.find((group) => group.type === 'player')?.contents ?? [];
  const ids = Array.from(new Set(entries.map((entry) => extractId(entry.link?.web)).filter((id): id is number => id != null)));
  const players = await Promise.all(ids.slice(0, 10).map((id) => getNBAPlayer(id).catch(() => null)));
  return players.filter((player): player is NBAPlayer => player != null);
}

/** Free roster helper for future role/availability enrichment. */
export async function getNBATeamRoster(teamId: string, expectedTeam?: NBATeam, collector?: NBAESPNCollector): Promise<NBAPlayer[]> {
  const path = `teams/${teamId}/roster`;
  const data = collector ? await espnNBASiteFetch<{ athletes?: RawAthlete[]; team?: RawAthlete['team'] }>(path, {}, 300, collector)
    : await espnNBASiteFetch<{ athletes?: RawAthlete[]; team?: RawAthlete['team'] }>(path, {}, 300);
  return normalizeNBATeamRoster(data, teamId, expectedTeam);
}

export function normalizeNBATeamRoster(data: { athletes?: RawAthlete[]; team?: RawAthlete['team'] },
  teamId: string, expectedTeam?: NBATeam): NBAPlayer[] {
  if (data.team?.id && data.team.id !== teamId || expectedTeam && String(expectedTeam.id) !== teamId) {
    throw new Error('NBA roster team identity conflicts with requested team.');
  }
  if (!Array.isArray(data.athletes) || data.athletes.length === 0 || data.athletes.some(athlete =>
    !athlete || !Number.isSafeInteger(Number(athlete.id)) || Number(athlete.id) < 1
    || !(athlete.fullName ?? athlete.displayName)?.trim() || athlete.team?.id && athlete.team.id !== teamId)) {
    throw new Error('NBA roster evidence incomplete or conflicting.');
  }
  const rosterTeam = expectedTeam ?? teamFromAthlete(data.team);
  return data.athletes.map((athlete) => ({ id: Number(athlete.id),
      name: athlete.fullName ?? athlete.displayName ?? 'Unknown player', position: athlete.position?.abbreviation ?? null,
      team: teamFromAthlete(athlete.team) ?? rosterTeam, jersey: athlete.jersey ?? null, headshotUrl: athlete.headshot?.href ?? null }));
}

export interface NBAEventPlayerResolution {
  status: 'MATCHED' | 'AMBIGUOUS' | 'UNRESOLVED' | 'CONFLICTED' | 'SOURCE_UNAVAILABLE';
  player: NBAPlayer | null;
}

export async function resolveNBAEventPlayer(name: string, teams: readonly NBATeam[], dependencies = {
  roster: getNBATeamRoster, profile: getNBAPlayer,
}, propagateErrors = false): Promise<NBAEventPlayerResolution> {
  const target = normalizeNBAPlayerName(name);
  if (!target || teams.length !== 2 || teams[0].id === teams[1].id
    || teams.some(team => !Number.isSafeInteger(team.id) || team.id < 1 || !team.displayName.trim())) {
    return { status: 'UNRESOLVED', player: null };
  }
  try {
    const rosters = await Promise.all(teams.map(team => dependencies.roster(String(team.id), team)));
    const matches = rosters.flatMap((roster, index) => [...new Map(roster.filter(player =>
      normalizeNBAPlayerName(player.name) === target).map(player => [player.id, player])).values()]
      .map(player => ({ player, team: teams[index] })));
    if (matches.length !== 1) return { status: matches.length ? 'AMBIGUOUS' : 'UNRESOLVED', player: null };
    const { player: rosterPlayer, team } = matches[0];
    const profile = await dependencies.profile(rosterPlayer.id);
    if (profile.id !== rosterPlayer.id || normalizeNBAPlayerName(profile.name) !== target
      || profile.team?.id !== team.id || profile.team.displayName !== team.displayName
      || rosterPlayer.team?.id !== team.id) return { status: 'CONFLICTED', player: null };
    return { status: 'MATCHED', player: { ...profile, team } };
  } catch (error) {
    if (propagateErrors) throw error;
    return { status: 'SOURCE_UNAVAILABLE', player: null };
  }
}
