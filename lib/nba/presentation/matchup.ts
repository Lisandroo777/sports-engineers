import { createHash } from 'node:crypto';
import type { NBAMatchup } from './types';

export interface NBAMatchupReceipt {
  url: string;
  observedAt: string;
  sha256: string;
  body: string;
}

export interface NBAMatchupSchedule {
  espnGameId: string;
  scheduledTipoffUTC: string;
  home: { id: number; name: string };
  away: { id: number; name: string };
  receipt: NBAMatchupReceipt;
}

export interface NBAProviderMatchupEvent {
  providerEventId: string;
  scheduledTipoffUTC: string;
  homeTeamId: number;
  awayTeamId: number;
}

export interface NBAPlayerTeamFact {
  playerId: number;
  teamId: number;
  validFromUTC: string;
  validUntilUTC: string;
  knownAt: string;
  receipt: NBAMatchupReceipt;
}

export interface NBAMatchupEvidence {
  kind: 'PLAYER_PROP' | 'GAME_LINE';
  espnGameId: string;
  schedules: readonly NBAMatchupSchedule[];
  providerEventId?: string;
  providerEvents?: readonly NBAProviderMatchupEvent[];
  playerId?: number;
  playerTeamFacts?: readonly NBAPlayerTeamFact[];
}

export function unresolvedNBAMatchup(reason = 'No original matchup evidence supplied.'): NBAMatchup {
  return { status: 'UNRESOLVED', espnGameId: null, providerEventId: null, scheduledTipoffUTC: null,
    home: null, away: null, playerTeamId: null, opponentTeamId: null, homeAway: null, source: null, reason };
}

export function readNBAMatchup(pick: { matchup?: NBAMatchup }): NBAMatchup {
  return pick.matchup ? structuredClone(pick.matchup) : unresolvedNBAMatchup();
}

function utc(value: string): number {
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(value)) value = value.replace(/Z$/, ':00Z');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value.replace(/(?:\.(\d{1,3}))?Z$/, (_match, fraction: string | undefined) => `.${(fraction ?? '').padEnd(3, '0')}Z`)
    ? parsed : NaN;
}

function identity(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function receiptBody(receipt: NBAMatchupReceipt, path: RegExp): unknown {
  try {
    const url = new URL(receipt.url);
    if (url.protocol !== 'https:' || !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)
      || url.username || url.password || url.port || url.hash || !path.test(url.pathname)
      || !Number.isFinite(utc(receipt.observedAt)) || !/^[a-f0-9]{64}$/.test(receipt.sha256)
      || createHash('sha256').update(receipt.body).digest('hex') !== receipt.sha256) return null;
    return JSON.parse(receipt.body);
  } catch { return null; }
}

function scheduleVerified(schedule: NBAMatchupSchedule): boolean {
  const body = receiptBody(schedule.receipt, /^\/apis\/site\/v2\/sports\/basketball\/nba\/(scoreboard|summary)$/) as {
    events?: { id?: string; date?: string; competitions?: { competitors?: { homeAway?: string; team?: { id?: string; displayName?: string } }[] }[] }[];
    header?: { id?: string; competitions?: { date?: string; competitors?: { homeAway?: string; team?: { id?: string; displayName?: string } }[] }[] };
  } | null;
  if (!body || !/^\d+$/.test(schedule.espnGameId) || !identity(schedule.home.id) || !identity(schedule.away.id)
    || schedule.home.id === schedule.away.id || !schedule.home.name.trim() || !schedule.away.name.trim()
    || !Number.isFinite(utc(schedule.scheduledTipoffUTC))) return false;
  const events = body.events ?? (body.header ? [{ ...body.header, date: body.header.competitions?.[0]?.date }] : []);
  const matches = events.filter(event => event.id === schedule.espnGameId);
  if (matches.length !== 1 || utc(matches[0].date ?? '') !== utc(schedule.scheduledTipoffUTC)
    || matches[0].competitions?.length !== 1) return false;
  const teams = matches[0].competitions[0].competitors ?? [];
  return teams.length === 2 && (['home', 'away'] as const).every(side => {
    const selected = teams.filter(team => team.homeAway === side);
    return selected.length === 1 && Number(selected[0].team?.id) === schedule[side].id
      && selected[0].team?.displayName === schedule[side].name;
  });
}

function rosterVerified(fact: NBAPlayerTeamFact, tipoff: number): boolean {
  const body = receiptBody(fact.receipt, new RegExp(`^/apis/site/v2/sports/basketball/nba/teams/${fact.teamId}/roster$`)) as {
    team?: { id?: string }; athletes?: { id?: string; items?: { id?: string }[] }[];
  } | null;
  const known = utc(fact.knownAt);
  const observed = utc(fact.receipt.observedAt);
  const start = utc(fact.validFromUTC);
  const end = utc(fact.validUntilUTC);
  if (!body || !identity(fact.playerId) || !identity(fact.teamId) || Number(body.team?.id) !== fact.teamId
    || ![known, observed, start, end].every(Number.isFinite) || observed > known || known > tipoff
    || start > observed || observed > tipoff || start > tipoff || tipoff >= end) return false;
  return (body.athletes ?? []).flatMap(athlete => athlete.items ?? [athlete])
    .filter(athlete => Number(athlete.id) === fact.playerId).length === 1;
}

function resolveEvidence(evidence: NBAMatchupEvidence): NBAMatchup {
  const fail = (reason: string) => unresolvedNBAMatchup(reason);
  const schedules = evidence.schedules.filter(schedule => schedule.espnGameId === evidence.espnGameId);
  if (schedules.length !== 1) return fail('Schedule identity missing or ambiguous.');
  const schedule = schedules[0];
  if (!scheduleVerified(schedule)) return fail('Schedule receipt identity, source hash or tipoff invalid.');
  const tipoff = utc(schedule.scheduledTipoffUTC);
  if (evidence.providerEventId !== undefined) {
    const events = evidence.providerEvents ?? [];
    const matches = events.filter(event => event.homeTeamId === schedule.home.id && event.awayTeamId === schedule.away.id
      && event.scheduledTipoffUTC.slice(0, 10) === schedule.scheduledTipoffUTC.slice(0, 10)
      && Math.abs(utc(event.scheduledTipoffUTC) - tipoff) <= 15 * 60_000);
    if (!evidence.providerEventId.trim() || matches.length !== 1 || matches[0].providerEventId !== evidence.providerEventId
      || events.filter(event => event.providerEventId === evidence.providerEventId).length !== 1
      || evidence.schedules.filter(other => other.home.id === matches[0].homeTeamId && other.away.id === matches[0].awayTeamId
        && other.scheduledTipoffUTC.slice(0, 10) === matches[0].scheduledTipoffUTC.slice(0, 10)
        && Math.abs(utc(other.scheduledTipoffUTC) - utc(matches[0].scheduledTipoffUTC)) <= 15 * 60_000).length !== 1) {
      return fail('Provider binding missing, conflicting or ambiguous.');
    }
  }
  let playerTeamId: number | null = null;
  if (evidence.kind === 'PLAYER_PROP') {
    if (evidence.playerId === undefined || !identity(evidence.playerId)) return fail('Exact player identity missing.');
    if ((evidence.playerTeamFacts ?? []).some(fact => fact.playerId === evidence.playerId
      && (!Number.isFinite(utc(fact.validFromUTC)) || !Number.isFinite(utc(fact.validUntilUTC))))) {
      return fail('Dated player/team evidence has invalid validity times.');
    }
    const facts = (evidence.playerTeamFacts ?? []).filter(fact => fact.playerId === evidence.playerId
      && utc(fact.validFromUTC) <= tipoff && tipoff < utc(fact.validUntilUTC));
    if (facts.length !== 1 || !rosterVerified(facts[0], tipoff)
      || ![schedule.home.id, schedule.away.id].includes(facts[0].teamId)) {
      return fail('Dated player/team evidence missing, invalid or ambiguous.');
    }
    playerTeamId = facts[0].teamId;
  }
  const { url, observedAt, sha256 } = schedule.receipt;
  return { status: 'VERIFIED', espnGameId: schedule.espnGameId, providerEventId: evidence.providerEventId ?? null,
    scheduledTipoffUTC: schedule.scheduledTipoffUTC, home: { ...schedule.home }, away: { ...schedule.away },
    playerTeamId, opponentTeamId: playerTeamId == null ? null : playerTeamId === schedule.home.id ? schedule.away.id : schedule.home.id,
    homeAway: playerTeamId == null ? null : playerTeamId === schedule.home.id ? 'HOME' : 'AWAY',
    source: { provider: 'ESPN', url, observedAt, sha256 }, reason: null };
}

export function resolveNBAMatchup(evidence: NBAMatchupEvidence): NBAMatchup {
  try { return resolveEvidence(evidence); }
  catch { return unresolvedNBAMatchup('Malformed matchup source evidence.'); }
}