/** Server-only ESPN client for NBA data. Raw ESPN shapes stay inside lib/nba. */
import { createHash, randomUUID } from 'node:crypto';
import { fetchWithReadRetry } from '../reliability/retry';

const SITE_BASE_URL = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const WEB_BASE_URL = 'https://site.web.api.espn.com/apis';
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;

export interface NBAESPNResponseCapture {
  requestId?: string;
  url: string;
  startedAt: string;
  completedAt: string;
  status: number;
  sha256: string;
  body: Uint8Array;
}

export type NBAESPNCollector = (response: NBAESPNResponseCapture) => void | Promise<void>;

function isAllowedCaptureURL(url: URL): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  return url.hostname === 'site.api.espn.com'
    ? /^\/apis\/site\/v2\/sports\/basketball\/nba\/(?:scoreboard|teams\/\d+\/roster)$/.test(url.pathname)
    : url.hostname === 'site.web.api.espn.com'
      && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(?:\/gamelog)?$/.test(url.pathname);
}

async function fetchCapturedJson<T>(url: string, collector: NBAESPNCollector): Promise<T> {
  const parsedURL = new URL(url);
  if (!isAllowedCaptureURL(parsedURL)) throw new Error('NBA_ESPN_CAPTURE_URL_NOT_ALLOWED');
  const startedAt = new Date().toISOString();
  const requestId = randomUUID();
  let response: Response;
  try {
    response = await fetchWithReadRetry(url, { headers: { accept: 'application/json', 'x-deepside-capture-id': requestId },
      cache: 'no-store', redirect: 'error' });
  } catch (error) {
    if (parsedURL.hostname === 'site.web.api.espn.com'
      && error instanceof Error && error.name === 'TimeoutError') {
      throw new NBADataUnavailableError('NBA player source timed out.');
    }
    throw error;
  }
  if (response.redirected || !response.url || response.url !== url || !isAllowedCaptureURL(new URL(response.url))) {
    await response.body?.cancel();
    throw new Error('NBA_ESPN_CAPTURE_REDIRECT_OR_URL_INVALID');
  }
  const length = response.headers.get('content-length');
  if (length && /^\d+$/.test(length) && Number(length) > MAX_CAPTURE_BYTES) {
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
        if (total > MAX_CAPTURE_BYTES) throw new Error('NBA_ESPN_CAPTURE_TOO_LARGE');
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      if (parsedURL.hostname === 'site.web.api.espn.com'
        && error instanceof Error && error.name === 'TimeoutError') {
        throw new NBADataUnavailableError('NBA player source timed out.');
      }
      throw error;
    } finally {
      reader.releaseLock();
    }
  }
  const completedAt = new Date().toISOString();
  if (Date.parse(completedAt) < Date.parse(startedAt)) throw new Error('NBA_ESPN_CAPTURE_CLOCK_INVALID');
  const body = Buffer.concat(chunks, total);
  const sha256 = createHash('sha256').update(body).digest('hex');
  await collector({ requestId, url: response.url, startedAt, completedAt, status: response.status, sha256, body: Uint8Array.from(body) });
  if (!response.ok) throw new NBADataUnavailableError(`NBA request failed (${response.status})`);
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)) as T;
}

export class NBADataUnavailableError extends Error {
  constructor(message = 'NBA data is currently unavailable.') {
    super(message);
    this.name = 'NBADataUnavailableError';
  }
}

async function fetchJson<T>(url: string, revalidate: number, collector?: NBAESPNCollector): Promise<T> {
  if (collector) return fetchCapturedJson<T>(url, collector);
  try {
    const response = await fetchWithReadRetry(url, { headers: { accept: 'application/json' }, next: { revalidate } });
    if (!response.ok) throw new NBADataUnavailableError(`NBA request failed (${response.status})`);
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof NBADataUnavailableError) throw error;
    throw new NBADataUnavailableError('Unable to reach the NBA data provider.');
  }
}

export function espnNBASiteFetch<T>(path: string, params: Record<string, string> = {}, revalidate = 300, collector?: NBAESPNCollector): Promise<T> {
  const url = new URL(`${SITE_BASE_URL}/${path.replace(/^\//, '')}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  return fetchJson<T>(url.toString(), revalidate, collector);
}

export function espnNBAWebFetch<T>(path: string, params: Record<string, string> = {}, revalidate = 300, collector?: NBAESPNCollector): Promise<T> {
  const url = new URL(`${WEB_BASE_URL}/${path.replace(/^\//, '')}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  return fetchJson<T>(url.toString(), revalidate, collector);
}
