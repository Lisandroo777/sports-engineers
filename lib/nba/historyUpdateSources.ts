import { createHash } from 'node:crypto';

export interface HistorySourceReceipt {
  url: string; fetchedAt: string; completedAt: string; status: number; body: string;
  sha256: string; hashScope: string; httpDate: string | null;
}
export class HistorySourceBackoff extends Error {
  constructor(readonly until: string) { super('FREE_SOURCE_BACKOFF'); }
}
export function freeNBAHistorySourceKind(value: string): 'scoreboard' | 'summary' {
  const url = new URL(value);
  if (url.origin !== 'https://site.api.espn.com' || url.username || url.password || url.hash
    || url.href !== value) throw new Error('FREE_HISTORY_ENDPOINT_DENIED');
  if (url.pathname === '/apis/site/v2/sports/basketball/nba/scoreboard'
    && /^dates=\d{8}&limit=100$/.test(url.search.slice(1))) {
    const raw = url.searchParams.get('dates')!;
    const date = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`;
    if (new Date(`${date}T12:00Z`).toISOString().slice(0, 10) !== date) throw new Error('INVALID_SCOREBOARD_DATE');
    return 'scoreboard';
  }
  if (url.pathname === '/apis/site/v2/sports/basketball/nba/summary' && /^event=[1-9]\d*$/.test(url.search.slice(1))) return 'summary';
  throw new Error('FREE_HISTORY_ENDPOINT_DENIED');
}

export function createFreeNBAHistorySources(options: { fetcher?: typeof fetch; now?: () => number;
  deadline: number; allowedDates: string[] }) {
  const now = options.now ?? Date.now;
  const memo = new Map<string, Promise<HistorySourceReceipt>>();
  const counts = { scoreboard: 0, summary: 0 };
  const allowedGames = new Set<string>();
  let stopped = false;
  const fetchSource = async (url: string): Promise<HistorySourceReceipt> => {
    const kind = freeNBAHistorySourceKind(url);
    if (stopped || now() >= options.deadline) throw new Error('FREE_HISTORY_SOURCE_STOPPED');
    const parsed = new URL(url);
    if (kind === 'scoreboard') {
      if (!options.allowedDates.some(date => date.replaceAll('-', '') === parsed.searchParams.get('dates')))
        throw new Error('UNPLANNED_SCOREBOARD_DATE');
    } else if (!allowedGames.has(parsed.searchParams.get('event')!)) throw new Error('SUMMARY_NOT_BOUND_TO_SCOREBOARD');
    if (!memo.has(url)) {
      if (counts[kind] >= (kind === 'scoreboard' ? 2 : 8)) throw new Error('FREE_HISTORY_REQUEST_CAP');
      counts[kind] += 1;
      memo.set(url, (async () => {
        const fetchedAt = new Date(now()).toISOString();
        try {
          const response = await (options.fetcher ?? fetch)(url, { method: 'GET', redirect: 'error',
            credentials: 'omit', headers: { accept: 'application/json' },
            signal: AbortSignal.timeout(Math.max(1, Math.min(20000, options.deadline - now()))) });
          if (response.status === 429 || response.status === 503) {
            const retry = response.headers.get('retry-after');
            const delay = retry && /^\d+$/.test(retry) ? Number(retry) * 1000
              : retry && Number.isFinite(Date.parse(retry)) ? Math.max(0, Date.parse(retry) - now()) : 300000;
            throw new HistorySourceBackoff(new Date(now() + Math.min(Math.max(delay, 60000), 86400000)).toISOString());
          }
          if (!response.ok || response.redirected || response.url && response.url !== url
            || !response.headers.get('content-type')?.includes('application/json') || !response.body)
            throw new Error('FREE_HISTORY_SOURCE_UNAVAILABLE');
          const reader = response.body.getReader();
          const chunks: Uint8Array[] = [];
          let bytes = 0;
          try {
            while (true) {
              if (now() >= options.deadline) throw new Error('FREE_HISTORY_DEADLINE');
              const next = await reader.read();
              if (now() >= options.deadline) throw new Error('FREE_HISTORY_DEADLINE');
              if (next.done) break;
              bytes += next.value.byteLength;
              if (bytes > 4000000) throw new Error('FREE_HISTORY_BODY_TOO_LARGE');
              chunks.push(next.value);
            }
          } finally { await reader.cancel().catch(() => undefined); }
          const body = Buffer.concat(chunks).toString('utf8');
          const raw = JSON.parse(body);
          if (kind === 'scoreboard') for (const event of raw.events ?? []) {
            if (/^[1-9]\d*$/.test(String(event.id))) allowedGames.add(String(event.id));
          }
          return { url, fetchedAt, completedAt: new Date(now()).toISOString(), status: response.status, body,
            sha256: createHash('sha256').update(body).digest('hex'), hashScope: 'Full transport response text, UTF-8 SHA-256',
            httpDate: response.headers.get('date') };
        } catch (error) { stopped = true; throw error; }
      })());
    }
    return memo.get(url)!;
  };
  return { fetchSource, counts };
}