import { iso } from './evidence';
import { list, normalizeInjuries, normalizeNews, normalizeScheduleEvent, normalizeSummary, record } from './normalize';
import type { ContextGame, NBAContextSnapshot, SourceReference } from './types';

const BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
export const NBA_CONTEXT_PROVIDER_MAX_REQUESTS = 500;
type ContextCollector = (capture: { requestId: string; url: string; startedAt: string; completedAt: string; status: number;
  sha256: string; body: Uint8Array }) => void | Promise<void>;
export interface ProviderOptions {
  fetcher?: typeof fetch;
  now?: () => Date;
  maxRequests?: number;
  maxGamesPerTeam?: number;
  collector?: ContextCollector;
  targetFallback?: ContextGame | null;
}
export interface LoadContextRequest { gameId: string; teamId: number; asOf?: string }
interface Payload { data: unknown; source: SourceReference }

class ContextCapturePersistenceError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : 'NBA_CONTEXT_CAPTURE_PERSISTENCE_FAILED', { cause });
  }
}

function transientContextFailure(error: unknown): 'timeout' | 'network' | null {
  const codes = new Set(['ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND',
    'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT']);
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++, current = current.cause) {
    if (current instanceof ContextCapturePersistenceError) return null;
    if (current.name === 'TimeoutError' || current.name === 'AbortError') return 'timeout';
    if ('code' in current && typeof current.code === 'string' && codes.has(current.code)) return 'network';
  }
  return null;
}

function allowedContextURL(url: URL): boolean {
  return url.protocol === 'https:' && url.hostname === 'site.api.espn.com' && !url.username && !url.password
    && !url.port && !url.hash && url.href.startsWith(BASE_URL)
    && /^(summary\?event=\d+|teams\/\d+\/schedule\?season=\d+&seasontype=[123]|injuries)$/.test(url.href.slice(BASE_URL.length));
}

async function captureContextResponse(url: string, fetcher: typeof fetch, collector: ContextCollector, timeoutMs: number) {
  if (!allowedContextURL(new URL(url))) throw new Error('NBA_ESPN_CAPTURE_URL_NOT_ALLOWED');
  const startedAt = new Date().toISOString();
  const requestId = crypto.randomUUID();
  const response = await fetcher(url, { headers: { accept: 'application/json', 'x-deepside-capture-id': requestId },
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  if (response.redirected || !response.url || response.url !== url || !allowedContextURL(new URL(response.url))) {
    await response.body?.cancel();
    throw new Error('NBA_ESPN_CAPTURE_REDIRECT_OR_URL_INVALID');
  }
  const maxBytes = 2 * 1024 * 1024;
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > maxBytes) {
    await response.body?.cancel();
    throw new Error('NBA_ESPN_CAPTURE_TOO_LARGE');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = response.body?.getReader();
  if (reader) {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > maxBytes) throw new Error('NBA_ESPN_CAPTURE_TOO_LARGE');
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally { reader.releaseLock(); }
  }
  const completedAt = new Date().toISOString();
  if (Date.parse(completedAt) < Date.parse(startedAt)) throw new Error('NBA_ESPN_CAPTURE_CLOCK_INVALID');
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  const digest = await crypto.subtle.digest('SHA-256', body);
  const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  const capture = { requestId, url: response.url, startedAt, completedAt, status: response.status, sha256, body };
  try {
    await collector({ ...capture, body: body.slice() });
  } catch (error) {
    throw new ContextCapturePersistenceError(error);
  }
  return capture;
}

export function createNBAContextProvider(options: ProviderOptions = {}) {
  if (typeof window !== 'undefined') throw new Error('NBA context provider must run on the server.');
  if (options.maxRequests != null && (!Number.isInteger(options.maxRequests) || options.maxRequests < 1
      || options.maxRequests > NBA_CONTEXT_PROVIDER_MAX_REQUESTS)
    || options.maxGamesPerTeam != null && (!Number.isInteger(options.maxGamesPerTeam) || options.maxGamesPerTeam < 1 || options.maxGamesPerTeam > 40)) throw new Error('Provider limits must be bounded positive integers.');
  const fetcher = options.fetcher ?? fetch;
  const now = options.now ?? (() => new Date());
  const maxRequests = Math.max(1, Math.min(NBA_CONTEXT_PROVIDER_MAX_REQUESTS, options.maxRequests ?? 80));
  const maxGames = Math.max(1, Math.min(40, options.maxGamesPerTeam ?? 30));
  const pending = new Map<string, Promise<Payload | null>>();
  const expires = new Map<string, number>();
  const snapshots = new Map<string, Promise<NBAContextSnapshot>>();
  let count = 0;
  let active = 0;
  const waiting: Array<() => void> = [];
  async function bounded(work: () => Promise<Payload | null>): Promise<Payload | null> {
    if (active >= 4) await new Promise<void>(resolve => waiting.push(resolve));
    else active += 1;
    try { return await work(); }
    finally { const next = waiting.shift(); if (next) next(); else active -= 1; }
  }
  function request(path: string, ttl: number, timeoutMs = 10_000): Promise<Payload | null> {
    if (pending.has(path) && now().getTime() < (expires.get(path) ?? 0)) return pending.get(path)!;
    if (count >= maxRequests) return Promise.resolve(null);
    if (!/^(summary\?event=\d+|teams\/\d+\/schedule\?season=\d+&seasontype=[123]|injuries)$/.test(path)) throw new Error('Only allowlisted free ESPN context endpoints are permitted.');
    count += 1;
    expires.set(path, now().getTime() + ttl * 1000);
    const operation = bounded(async () => {
      const url = new URL(path, BASE_URL).toString();
      if (options.collector) {
        const capture = await captureContextResponse(url, fetcher, options.collector, timeoutMs);
        if (capture.status < 200 || capture.status >= 300) return null;
        const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(capture.body));
        const source: SourceReference = { id: path, provider: 'ESPN', url: capture.url, recordId: capture.sha256,
          publishedAt: null, updatedAt: iso(record(data).timestamp), fetchedAt: capture.completedAt, freshness: 'UNKNOWN' };
        return { data, source };
      }
      const response = await fetcher(url, { headers: { accept: 'application/json' }, next: { revalidate: ttl }, signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) throw new Error(`Free context request failed: ${response.status}`);
      const data: unknown = await response.json();
      const source: SourceReference = { id: path, provider: 'ESPN', url, recordId: null, publishedAt: null,
        updatedAt: iso(record(data).timestamp), fetchedAt: now().toISOString(), freshness: 'UNKNOWN' };
      return { data, source };
    });
    pending.set(path, options.collector ? operation : operation.catch(() => null));
    return pending.get(path)!;
  }
  async function load(input: LoadContextRequest): Promise<NBAContextSnapshot> {
    if (!/^\d+$/.test(input.gameId) || !Number.isInteger(input.teamId) || input.teamId <= 0) throw new Error('Numeric ESPN game and team IDs are required.');
    const requestedTime = input.asOf == null ? null : iso(input.asOf);
    if (input.asOf != null && !requestedTime || requestedTime && Date.parse(requestedTime) > now().getTime()) throw new Error('asOf must be a valid observation time, not in the future.');
    const missing: string[] = [];
    async function optionalRequest(path: string, ttl: number, timeoutMs?: number): Promise<Payload | null> {
      const first = request(path, ttl, timeoutMs);
      try {
        return await first;
      } catch (error) {
        if (!transientContextFailure(error)) throw error;
        if (options.collector && count < maxRequests) {
          if (pending.get(path) === first) pending.delete(path);
          try {
            return await request(path, ttl, timeoutMs);
          } catch (retryError) {
            error = retryError;
          }
        }
        const failure = transientContextFailure(error);
        if (!failure) throw error;
        missing.push(failure === 'timeout' ? `Context source timed out: ${path}.`
          : `Context source network unavailable: ${path}.`);
        return null;
      }
    }
    const targetPath = `summary?event=${input.gameId}`;
    const targetRequest = request(targetPath, 120, 45_000);
    let payload: Payload | null;
    let useFallback = false;
    try {
      payload = await targetRequest;
    } catch (error) {
      if (!transientContextFailure(error)) throw error;
      if (pending.get(targetPath) === targetRequest) pending.delete(targetPath);
      try {
        payload = await request(targetPath, 120, 45_000);
        if (!payload) throw error;
      } catch (retryError) {
        if (!transientContextFailure(retryError) || !options.targetFallback) throw retryError;
        payload = null;
        useFallback = true;
      }
    }
    const target = useFallback ? options.targetFallback : payload && normalizeSummary(payload.data, payload.source);
    if (!target || !target.seasonId || ![target.homeTeamId, target.awayTeamId].includes(input.teamId)) throw new Error('Target identity or official season metadata unavailable.');
    if (target.gameId !== input.gameId) throw new Error('Target identity or official season metadata unavailable.');
    if (useFallback) missing.push('Target game summary unavailable; using captured scoreboard metadata.');
    const cutoff = Math.min(Date.parse(requestedTime ?? now().toISOString()), Date.parse(target.startsAt));
    const teamIds = [target.homeTeamId, target.awayTeamId];
    const injuryRequest = optionalRequest('injuries', 120);
    if (options.collector) void injuryRequest.catch(() => undefined);
    const seasonType = target.phase === 'PRESEASON' ? 1 : target.phase === 'REGULAR' ? 2 : target.phase === 'POSTSEASON' ? 3 : null;
    const phases = seasonType === null ? [1, 2, 3] : [seasonType];
    const schedules = await Promise.all(teamIds.flatMap(teamId => phases.map(phase => optionalRequest(`teams/${teamId}/schedule?season=${target.seasonId}&seasontype=${phase}`, 300, 25_000))));
    const calendar = [...new Map(schedules.flatMap(payload => {
      if (!payload) { missing.push('Team/phase schedule unavailable or request budget exhausted.'); return []; }
      if (!Array.isArray(record(payload.data).events)) { missing.push('Team/phase schedule payload has no events array; coverage unknown.'); return []; }
      return list(record(payload.data).events).flatMap(event => {
        const game = normalizeScheduleEvent(event, payload.source);
        return game && game.seasonId === target.seasonId ? [game] : [];
      });
    }).map(game => [game.gameId, game])).values()];
    const eligible = calendar.filter(game => game.gameId !== target.gameId && game.completed && Date.parse(game.startsAt) < cutoff);
    const selected = [...new Map(teamIds.flatMap(teamId => eligible.filter(game => game.homeTeamId === teamId || game.awayTeamId === teamId)
      .sort((first, second) => Number(second.phase === target.phase) - Number(first.phase === target.phase) || second.startsAt.localeCompare(first.startsAt)).slice(0, maxGames)).map(game => [game.gameId, game])).values()];
    if (eligible.length > selected.length) missing.push(`Historical summary coverage bounded to ${maxGames} games per team; other events remain schedule-only.`);
    const extraSeriesEvents = target.seriesEventIds.filter(id => id !== target.gameId && /^\d+$/.test(id) && !selected.some(game => game.gameId === id));
    const seriesLimit = Math.min(7, maxGames);
    const seriesEvents = extraSeriesEvents.slice(0, seriesLimit);
    if (extraSeriesEvents.length > seriesEvents.length) missing.push(`Series summary coverage capped to ${seriesLimit} additional events; stakes may remain incomplete.`);
    const ids = [...selected.map(game => game.gameId), ...seriesEvents];
    const details = await Promise.all(ids.map(id => optionalRequest(`summary?event=${id}`, 3600)));
    const games: ContextGame[] = [];
    const news = payload ? normalizeNews(payload.data, payload.source) : [];
    for (let index = 0; index < details.length; index += 1) {
      const detail = details[index];
      const game = detail && normalizeSummary(detail.data, detail.source);
      if (!game || game.gameId !== ids[index]) { missing.push(`Summary ${ids[index]} unavailable, malformed or outside request budget.`); continue; }
      games.push(game);
      news.push(...normalizeNews(detail!.data, detail!.source));
    }
    const injuries = await injuryRequest;
    const validInjuries = injuries != null && Array.isArray(record(injuries.data).injuries) && iso(record(injuries.data).timestamp) != null;
    if (!validInjuries) missing.push('Current injury feed unavailable, malformed or request budget exhausted.');
    const asOf = requestedTime ?? now().toISOString();
    return { target, asOf, games, calendar, injuries: validInjuries ? normalizeInjuries(injuries!.data, injuries!.source) : [],
      injuryFeed: { state: validInjuries ? 'AVAILABLE' : 'UNAVAILABLE', source: injuries?.source ?? null }, news,
      missing: [...new Set(missing)] };
  }
  return {
    loadSnapshot(input: LoadContextRequest): Promise<NBAContextSnapshot> {
      const key = `${input.gameId}:${input.teamId}:${input.asOf ?? `live-${Math.floor(now().getTime() / 120000)}`}`;
      if (!snapshots.has(key)) snapshots.set(key, load(input));
      return snapshots.get(key)!;
    },
    requestsUsed() { return count; },
  };
}