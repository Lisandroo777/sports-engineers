import https from 'node:https';
import { checkServerIdentity, rootCertificates } from 'node:tls';
import { DomUtils, parseDocument } from 'htmlparser2';
import { retryTimedOutRead } from '../../reliability/retry';

export const OFFICIAL_INJURY_INDEX = 'https://www.nba.com/players/injury-report';
export const OFFICIAL_INJURY_INDEX_ALTERNATE = 'https://cdn-uat.nba.com/players/injury-report';
export function isOfficialInjuryIndexURL(url: string): boolean {
  return url === OFFICIAL_INJURY_INDEX || url === OFFICIAL_INJURY_INDEX_ALTERNATE;
}
const MAX_INDEX_BYTES = 2_000_000;
const REPORT_PATTERN = /^https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf$/;
const easternFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric',
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function reportTime(date: string, hour: number, minute: number): string {
  if (hour < 0 || hour > 23 || minute > 59) throw new Error('INJURY_INDEX_MALFORMED');
  const dateTime = `${date}T00:00:00.000Z`;
  const day = Date.parse(dateTime);
  if (!Number.isFinite(day) || new Date(day).toISOString().slice(0, 10) !== date) throw new Error('INJURY_INDEX_MALFORMED');
  const hours = hour;
  const matches = [4, 5].map(offset => day + (hours + offset) * 3600000 + minute * 60000).filter(candidate => {
    const parts = Object.fromEntries(easternFormatter.formatToParts(candidate).map(part => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day}` === date && Number(parts.hour) === hours && Number(parts.minute) === minute;
  });
  if (matches.length !== 1) throw new Error('INJURY_INDEX_AMBIGUOUS_TIME');
  return new Date(matches[0]).toISOString();
}

export function selectLatestOfficialInjuryRevision(html: string, slateDate: string, observedAt: string) {
  const now = Date.parse(observedAt);
  if (!Number.isFinite(now) || !/^\d{4}-\d{2}-\d{2}$/.test(slateDate)
    || slateDate < '2026-07-01' || slateDate >= '2027-07-01'
    || !Number.isFinite(Date.parse(`${slateDate}T00:00:00.000Z`))
    || new Date(`${slateDate}T00:00:00.000Z`).toISOString().slice(0, 10) !== slateDate) throw new Error('INJURY_INDEX_DATE_INVALID');
  if (!/<html(?:\s|>)/i.test(html) || !/<\/html\s*>/i.test(html)) throw new Error('INJURY_INDEX_MALFORMED');
  const document = parseDocument(html);
  const links = DomUtils.getElementsByTagName('a', document.children, true);
  const revisions = new Map<string, { sourceUrl: string; reportTime: string }>();
  for (const link of links) {
    const href = link.attribs.href;
    if (!href || !/injury-report_|referee\/injury/i.test(href)) continue;
    const match = REPORT_PATTERN.exec(href);
    if (!match) throw new Error('INJURY_INDEX_MALFORMED');
    const hour = Number(match[2]) % 12 + (match[4] === 'PM' ? 12 : 0);
    const timestamp = reportTime(match[1], hour, Number(match[3]));
    const url = new URL(href);
    if (url.href !== href) throw new Error('INJURY_INDEX_MALFORMED');
    if (match[1] <= slateDate && Date.parse(timestamp) <= now) revisions.set(href, { sourceUrl: href, reportTime: timestamp });
  }
  const sorted = [...revisions.values()].sort((first, second) => Date.parse(second.reportTime) - Date.parse(first.reportTime));
  if (!sorted.length) throw new Error('INJURY_INDEX_NO_REVISION');
  if (sorted.length > 1 && sorted[0].reportTime === sorted[1].reportTime) throw new Error('INJURY_INDEX_AMBIGUOUS');
  return sorted[0];
}

export async function discoverLatestOfficialInjuryRevision(slateDate: string,
  onValidated?: (bytes: Uint8Array) => void) {
  const startedAt = Date.now();
  const readIndex = (hostname: string) => retryTimedOutRead(() => new Promise<Buffer>((resolve, reject) => {
    const request = https.request({ protocol: 'https:', hostname, port: 443,
      path: '/players/injury-report', method: 'GET', agent: false, ca: [...rootCertificates],
      rejectUnauthorized: true, checkServerIdentity, minVersion: 'TLSv1.2', signal: AbortSignal.timeout(15_000),
      headers: { accept: 'text/html', 'accept-encoding': 'identity', 'cache-control': 'no-cache' } }, response => {
      void (async () => {
        const socket = response.socket;
        if (!socket || !('encrypted' in socket) || !socket.encrypted || !('authorized' in socket) || !socket.authorized) {
          response.destroy(); throw new Error('INJURY_INDEX_UNTRUSTED');
        }
        if (response.statusCode === 403) {
          response.destroy(); throw new Error('INJURY_INDEX_FORBIDDEN');
        }
        if (response.statusCode !== 200 || !/^text\/html(?:\s*;|$)/i.test(response.headers['content-type'] ?? '')
          || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
          response.destroy(); throw new Error('INJURY_INDEX_UNTRUSTED');
        }
        const length = response.headers['content-length'];
        if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > MAX_INDEX_BYTES)) {
          response.destroy(); throw new Error('INJURY_INDEX_TOO_LARGE');
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          const buffer = Buffer.from(chunk);
          size += buffer.length;
          if (size > MAX_INDEX_BYTES) { response.destroy(); throw new Error('INJURY_INDEX_TOO_LARGE'); }
          chunks.push(buffer);
        }
        if (!response.complete || (length !== undefined && size !== Number(length))) throw new Error('INJURY_INDEX_INCOMPLETE');
        return Buffer.concat(chunks);
      })().then(resolve, reject);
    });
    request.once('error', reject);
    request.end();
  }));
  let indexUrl = OFFICIAL_INJURY_INDEX;
  let bytes: Buffer;
  try {
    bytes = await readIndex('www.nba.com');
  } catch (error) {
    if (!(error instanceof Error) || !(error.message === 'INJURY_INDEX_FORBIDDEN'
      || error.name === 'AbortError' && (error as NodeJS.ErrnoException).code === 'ABORT_ERR')) throw error;
    indexUrl = OFFICIAL_INJURY_INDEX_ALTERNATE;
    bytes = await readIndex('cdn-uat.nba.com');
  }
  const observedAt = new Date().toISOString();
  if (Date.parse(observedAt) < startedAt) throw new Error('INJURY_CLOCK_INVALID');
  let html: string;
  try { html = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { throw new Error('INJURY_INDEX_MALFORMED'); }
  const revision = { ...selectLatestOfficialInjuryRevision(html, slateDate, observedAt), observedAt, indexUrl };
  if (onValidated) onValidated(Uint8Array.from(bytes));
  return revision;
}