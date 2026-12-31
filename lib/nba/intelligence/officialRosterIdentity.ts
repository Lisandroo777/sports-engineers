import { createHash } from 'node:crypto';
import { request } from 'node:https';
import type { TLSSocket } from 'node:tls';
import type { OfficialReportRow } from './adapters/officialInjuries';

const MAX_BYTES = 1_000_000;
const TIMEOUT_MS = 15_000;

export function officialRosterNameCandidates(name: string): string[] {
  const normalized = name.replace(/\s*-\s*/g, '-').trim();
  const parts = normalized.split(', ');
  const candidates = parts.length === 2 && parts.every(Boolean)
    ? [`${parts[1]} ${parts[0]}`, `${parts[0]} ${parts[1]}`]
    : [normalized];
  return [...new Set(candidates.flatMap(candidate => /\b(?:Jr|Sr)\.?$/.test(candidate)
    ? [candidate, candidate.endsWith('.') ? candidate.slice(0, -1) : `${candidate}.`] : [candidate]))];
}

export interface OfficialRosterIdentityResult {
  source: { url: string; sha256: string; observedAt: string; hashScope: 'response bytes' };
  gameDate: string;
  tipoff: string;
  teamId: number;
  teamName: string;
  resolutions: Array<{ rowIndex: number; playerName: string; playerId: number | null; status: 'MATCHED' | 'UNRESOLVED' | 'AMBIGUOUS' }>;
}

function easternDate(timestamp: number): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(timestamp).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

async function fetchRoster(url: string): Promise<{ bytes: Buffer; observedAt: number }> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (error: Error) => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } };
    const req = request(url, { method: 'GET', rejectUnauthorized: true, headers: { accept: 'application/json', 'cache-control': 'no-cache, no-store', 'accept-encoding': 'identity' } }, response => {
      if ((response.socket as TLSSocket | null)?.authorized !== true || response.statusCode !== 200
        || !/^application\/json(?:\s*;|$)/i.test(response.headers['content-type'] ?? '')
        || response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity'
        || response.headers.age && response.headers.age !== '0'
        || response.headers['content-length'] && (!/^\d+$/.test(response.headers['content-length']) || Number(response.headers['content-length']) > MAX_BYTES)) {
        response.destroy(); fail(new Error('ROSTER_RESPONSE_REJECTED')); return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) { response.destroy(); fail(new Error('ROSTER_BODY_TOO_LARGE')); return; }
        chunks.push(chunk);
      });
      response.once('aborted', () => fail(new Error('ROSTER_RESPONSE_ABORTED')));
      response.once('error', fail);
      response.once('end', () => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        resolve({ bytes: Buffer.concat(chunks), observedAt: Date.now() });
      });
    });
    const timer = setTimeout(() => { req.destroy(); fail(new Error('ROSTER_TIMEOUT')); }, TIMEOUT_MS);
    req.once('error', fail);
    req.end();
  });
}

export async function verifyOfficialRosterIdentities(input: {
  teamId: number; gameDate: string; tipoff: string; rows: readonly OfficialReportRow[];
}, onValidated?: (bytes: Uint8Array, result: OfficialRosterIdentityResult) => void): Promise<OfficialRosterIdentityResult> {
  if (!Number.isSafeInteger(input.teamId) || input.teamId < 1
    || !/^\d{4}-\d{2}-\d{2}$/.test(input.gameDate)
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(input.tipoff)
    || !Number.isFinite(Date.parse(input.tipoff))) throw new Error('INVALID_ROSTER_TARGET');
  const tipoffDate = input.tipoff.slice(0, 10);
  const calendarDate = new Date(`${tipoffDate}T00:00:00Z`);
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== tipoffDate) throw new Error('INVALID_ROSTER_TARGET');
  const tipoff = Date.parse(input.tipoff);
  const startedAt = Date.now();
  if (easternDate(tipoff) !== input.gameDate || startedAt >= tipoff
    || !Array.isArray(input.rows) || input.rows.some(row => row.gameDate !== input.gameDate || typeof row.teamName !== 'string'
      || row.playerName !== null && (typeof row.playerName !== 'string' || !row.playerName.trim()))) throw new Error('INVALID_ROSTER_TARGET');
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${input.teamId}/roster`;
  const { bytes, observedAt } = await fetchRoster(url);
  if (observedAt < startedAt || observedAt >= tipoff) throw new Error('ROSTER_OUTSIDE_PREGAME_WINDOW');
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { throw new Error('INVALID_ROSTER_JSON'); }
  if (!payload || typeof payload !== 'object') throw new Error('INVALID_ROSTER_PAYLOAD');
  const roster = payload as { team?: { id?: unknown; displayName?: unknown }; athletes?: unknown };
  if (roster.team?.id !== String(input.teamId) || typeof roster.team.displayName !== 'string' || !roster.team.displayName.trim()
    || !Array.isArray(roster.athletes) || roster.athletes.length === 0 || roster.athletes.length > 100
    || input.rows.some(row => row.teamName !== roster.team!.displayName)) throw new Error('INVALID_ROSTER_TEAM');
  const seenIds = new Set<number>();
  const players = roster.athletes.map((value: unknown) => {
    if (!value || typeof value !== 'object') throw new Error('INVALID_ROSTER_PLAYER');
    const athlete = value as { id?: unknown; fullName?: unknown; displayName?: unknown; team?: { id?: unknown } };
    const id = typeof athlete.id === 'string' && /^[1-9]\d*$/.test(athlete.id) ? Number(athlete.id) : NaN;
    const name = athlete.fullName ?? athlete.displayName;
    if (!Number.isSafeInteger(id) || seenIds.has(id) || typeof name !== 'string' || !name.trim() || name !== name.trim()
      || athlete.team != null && athlete.team.id !== String(input.teamId)) throw new Error('INVALID_ROSTER_PLAYER');
    seenIds.add(id);
    return { id, name };
  });
  if (Date.now() < observedAt || Date.now() >= tipoff) throw new Error('ROSTER_OUTSIDE_PREGAME_WINDOW');
  const result: OfficialRosterIdentityResult = {
    source: { url, sha256: createHash('sha256').update(bytes).digest('hex'), observedAt: new Date(observedAt).toISOString(), hashScope: 'response bytes' },
    gameDate: input.gameDate, tipoff: new Date(tipoff).toISOString(), teamId: input.teamId, teamName: roster.team.displayName,
    resolutions: input.rows.flatMap((row, rowIndex) => {
      if (row.playerName === null) return [];
      const candidates = officialRosterNameCandidates(row.playerName);
      const matches = players.filter(player => candidates.includes(player.name));
      return [{ rowIndex, playerName: matches.length === 1 ? matches[0].name : row.playerName, playerId: matches.length === 1 ? matches[0].id : null,
        status: matches.length === 1 ? 'MATCHED' as const : matches.length ? 'AMBIGUOUS' as const : 'UNRESOLVED' as const }];
    }),
  };
  if (onValidated) onValidated(Uint8Array.from(bytes), { ...result, source: { ...result.source },
    resolutions: result.resolutions.map(resolution => ({ ...resolution })) });
  return result;
}