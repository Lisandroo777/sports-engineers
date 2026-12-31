import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { NBAESPNCollector, NBAESPNResponseCapture } from './client';
import { getNBASchedule, normalizeNBASchedule } from './schedule';
import { getNBAPlayer, getNBATeamRoster, normalizeNBAPlayer, normalizeNBATeamRoster } from './players';
import { getNBAPlayerGameLogs, normalizeNBAPlayerGameLogs } from './stats';
import type { NBAGame, NBAGameLogEntry, NBAPlayer, NBATeam } from './types';

export type NBAVerifiedESPNCapture<T> = object & { readonly __value?: T };
type StoredCapture = { source: NBAESPNResponseCapture; value: unknown; url: string; before: number; after: number;
  replay: (data: unknown) => unknown };
const captures = new WeakMap<object, StoredCapture>();

function parseId(value: number | string): string {
  const text = String(value);
  if (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error('NBA_ESPN_VERIFIER_INPUT_INVALID');
  return text;
}

function verify(stored: StoredCapture): void {
  const { source, url, before, after, replay, value } = stored;
  const started = Date.parse(source.startedAt), completed = Date.parse(source.completedAt);
  if (!source.requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(source.requestId)
    || source.url !== url || source.status < 200 || source.status >= 300 || !Number.isInteger(source.status)
    || !Number.isFinite(started) || !Number.isFinite(completed) || started < before || completed < started || completed > after
    || new Date(started).toISOString() !== source.startedAt || new Date(completed).toISOString() !== source.completedAt
    || source.body.byteLength > 2 * 1024 * 1024
    || createHash('sha256').update(source.body).digest('hex') !== source.sha256) {
    throw new Error('NBA_ESPN_VERIFIER_CAPTURE_INVALID');
  }
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.body));
  if (!isDeepStrictEqual(replay(data), value)) throw new Error('NBA_ESPN_VERIFIER_OUTPUT_MISMATCH');
}

async function acquire<T, Raw>(url: string, operation: (collector: NBAESPNCollector) => Promise<T>,
  replay: (data: Raw) => T): Promise<NBAVerifiedESPNCapture<T>> {
  const before = Date.now();
  const sources: NBAESPNResponseCapture[] = [];
  const value = await operation(source => { sources.push({ ...source, body: Uint8Array.from(source.body) }); });
  const after = Date.now();
  if (sources.length !== 1) throw new Error('NBA_ESPN_VERIFIER_CAPTURE_COUNT_INVALID');
  const stored: StoredCapture = { source: sources[0], value: structuredClone(value), url, before, after,
    replay: data => replay(data as Raw) };
  verify(stored);
  const token = Object.freeze({});
  captures.set(token, stored);
  return token;
}

export function readVerifiedNBAESPNCapture<T>(token: NBAVerifiedESPNCapture<T>): { value: T; source: NBAESPNResponseCapture } {
  const stored = captures.get(token);
  if (!stored) throw new Error('NBA_ESPN_VERIFIER_TOKEN_INVALID');
  verify(stored);
  return { value: structuredClone(stored.value) as T, source: structuredClone(stored.source) };
}

export function captureVerifiedNBASchedule(date: string): Promise<NBAVerifiedESPNCapture<NBAGame[]>> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(`${date}T00:00:00.000Z`))
    || new Date(`${date}T00:00:00.000Z`).toISOString().slice(0, 10) !== date) throw new Error('NBA_ESPN_VERIFIER_INPUT_INVALID');
  const url = new URL('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard');
  url.searchParams.set('dates', date.replace(/-/g, ''));
  return acquire<NBAGame[], Parameters<typeof normalizeNBASchedule>[0]>(url.href,
    collector => getNBASchedule(date, collector), normalizeNBASchedule);
}

export function captureVerifiedNBARoster(teamId: number | string, expectedTeam?: NBATeam): Promise<NBAVerifiedESPNCapture<NBAPlayer[]>> {
  const id = parseId(teamId);
  const team = expectedTeam === undefined ? undefined : structuredClone(expectedTeam);
  return acquire<NBAPlayer[], Parameters<typeof normalizeNBATeamRoster>[0]>(
    `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${id}/roster`,
    collector => getNBATeamRoster(id, team, collector), data => normalizeNBATeamRoster(data, id, team));
}

export function captureVerifiedNBAProfile(playerId: number | string): Promise<NBAVerifiedESPNCapture<NBAPlayer>> {
  const id = parseId(playerId);
  return acquire<NBAPlayer, Parameters<typeof normalizeNBAPlayer>[0]>(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${id}`,
    collector => getNBAPlayer(id, collector), data => normalizeNBAPlayer(data, id));
}

export function captureVerifiedNBAGameLogs(playerId: number | string, seasonYear?: number): Promise<NBAVerifiedESPNCapture<NBAGameLogEntry[]>> {
  const id = parseId(playerId);
  if (seasonYear !== undefined && (!Number.isSafeInteger(seasonYear) || seasonYear < 1)) throw new Error('NBA_ESPN_VERIFIER_INPUT_INVALID');
  const url = new URL(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${id}/gamelog`);
  if (seasonYear !== undefined) url.searchParams.set('season', String(seasonYear));
  return acquire<NBAGameLogEntry[], Parameters<typeof normalizeNBAPlayerGameLogs>[0]>(url.href,
    collector => getNBAPlayerGameLogs(id, seasonYear, {}, collector), normalizeNBAPlayerGameLogs);
}