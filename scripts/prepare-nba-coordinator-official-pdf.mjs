import { createHash } from 'node:crypto';
import { realpathSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const [slateDate, output] = process.argv.slice(2);
if (process.argv.length !== 4 || !/^\d{4}-\d{2}-\d{2}$/.test(slateDate ?? '')
  || !output?.startsWith('/private/tmp/') || realpathSync(output) !== output || readdirSync(output).length) {
  throw new Error('NBA_COORDINATOR_PDF_INPUT_INVALID');
}
const fetchBytes = async (url, accept, limit) => {
  const fetchedAt = new Date().toISOString();
  const response = await fetch(url, { method: 'GET', headers: { accept }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok || response.redirected || !response.body) throw new Error(`NBA_COORDINATOR_PDF_HTTP_${response.status}`);
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > limit) throw new Error('NBA_COORDINATOR_PDF_TOO_LARGE');
    chunks.push(chunk);
  }
  if (!length) throw new Error('NBA_COORDINATOR_PDF_EMPTY');
  return { bytes: Buffer.concat(chunks), fetchedAt };
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const indexUrl = 'https://www.nba.com/players/injury-report';
const index = await fetchBytes(indexUrl, 'text/html', 2_000_000);
const hook = installLocalTypeScriptLoader();
try {
  const { easternTimestamp, extractOfficialPdf, parseOfficialItems } = await import('../lib/nba/intelligence/adapters/officialInjuries.ts');
  const links = [...new Set(index.bytes.toString('utf8').match(/https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf/g) ?? [])];
  const reports = links.flatMap(url => {
    const match = /Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf$/.exec(url);
    if (!match || match[1] !== slateDate) return [];
    const reportedAt = easternTimestamp(match[1], Number(match[2]) % 12 + (match[4] === 'PM' ? 12 : 0), Number(match[3]));
    return reportedAt && Date.parse(reportedAt) <= Date.parse(index.fetchedAt) ? [{ url, reportedAt }] : [];
  }).sort((left, right) => Date.parse(right.reportedAt) - Date.parse(left.reportedAt));
  if (!reports.length) throw new Error('NBA_COORDINATOR_OFFICIAL_REPORT_NOT_DISCOVERED');
  const pdf = await fetchBytes(reports[0].url, 'application/pdf', 5_000_000);
  const parsed = parseOfficialItems(await extractOfficialPdf(pdf.bytes));
  if (parsed.issues.length || parsed.reportedAt !== reports[0].reportedAt) throw new Error('NBA_COORDINATOR_OFFICIAL_REPORT_PARSE_INVALID');
  const sourceSha256 = digest(pdf.bytes);
  const overlay = { sourceOrigin: 'AUTHENTICATED_HTTPS_AT_FETCH', sourceSha256, reportTime: parsed.reportedAt,
    sourceUrl: reports[0].url, fetchedAt: pdf.fetchedAt, indexUrl, indexFetchedAt: index.fetchedAt,
    indexSha256: digest(index.bytes), limitation: 'Player identities and availability are not verified by this metadata.' };
  writeFileSync(path.join(output, 'official-injury-index.html'), index.bytes, { mode: 0o600, flag: 'wx' });
  writeFileSync(path.join(output, 'official-injury-report.pdf'), pdf.bytes, { mode: 0o600, flag: 'wx' });
  writeFileSync(path.join(output, 'injury-overlay.json'), JSON.stringify(overlay, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ status: 'OFFICIAL_PDF_FETCHED_AND_PARSED', output, reportTime: parsed.reportedAt,
    sourceUrl: reports[0].url, sourceSha256, fetchedAt: pdf.fetchedAt, paidRequests: 0 }));
} finally { hook.deregister(); }